import express from 'express';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(process.env.MIDAD_PROJECT_ROOT || process.env.PROJECT_ROOT || path.join(__dirname, '..'));


const OPENCODE = process.env.OPENCODE_SERVER_URL || 'http://127.0.0.1:4096';
const DEFAULT_MODEL = { providerID: 'opencode', modelID: 'big-pickle' };
const DEFAULT_AGENT = 'build';
const PORT = Number(process.env.CHAT_PORT || 8787);
const HOST = process.env.CHAT_HOST || '0.0.0.0';
const TOKEN = process.env.CHAT_TOKEN || crypto.randomBytes(9).toString('hex');

const log = (...a) => console.log('[chatui]', ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ------------------------------------------------------------------ *
 *  Platform identity — injected as an extra system prompt on every
 *  /message turn so ANY selected model/agent knows it is part of
 *  «مداد الرحمن» from the very first reply.
 * ------------------------------------------------------------------ */
const IDENTITY_PATH = process.env.MIDAD_IDENTITY_FILE || path.join(__dirname, 'midad-identity.md');
let MIDAD_IDENTITY = '';
try {
  MIDAD_IDENTITY = fs.readFileSync(IDENTITY_PATH, 'utf8').trim();
} catch (e) {
  log('identity file not found:', IDENTITY_PATH);
}
if (process.env.MIDAD_SYSTEM_PROMPT) MIDAD_IDENTITY = process.env.MIDAD_SYSTEM_PROMPT.trim();

function isArabicText(s) {
  return /[\u0600-\u06FF]/.test(String(s || ''));
}

/* ------------------------------------------------------------------ *
 *  Live Arabic reasoning translator (best-effort, non-blocking)
 *  When the user writes Arabic but a model still emits its deep-thinking
 *  in English, we translate reasoning chunks to Arabic on the fly and
 *  stream them back, so the thinking panel stays Arabic like the reply.
 * ------------------------------------------------------------------ */
const arabicReasoningSessions = new Set();
const _translateCache = new Map();

function maskCodeForTranslation(s) {
  const store = [];
  let masked = String(s).replace(/```[\s\S]*?```/g, (m) => {
    store.push(m);
    return ` __MIDAD_CODE_${store.length - 1}__ `;
  });
  masked = masked.replace(/`[^`]*`/g, (m) => {
    store.push(m);
    return ` __MIDAD_CODE_${store.length - 1}__ `;
  });
  const restore = (t) => String(t).replace(/__MIDAD_CODE_(\d+)__/g, (_, i) => store[Number(i)] ?? '');
  return { masked, restore };
}

function splitForTranslate(src, max = 1500) {
  const parts = [];
  let rest = String(src || '');
  while (rest.length > max) {
    let cut = rest.lastIndexOf('\n', max);
    if (cut < max * 0.5) cut = rest.lastIndexOf(' ', max);
    if (cut < max * 0.5) cut = max;
    parts.push(rest.slice(0, cut));
    rest = rest.slice(cut);
  }
  if (rest) parts.push(rest);
  return parts;
}

async function translateChunk(chunk) {
  const { masked, restore } = maskCodeForTranslation(chunk);
  const url = new URL('https://translate.googleapis.com/translate_a/single');
  url.searchParams.set('client', 'gtx');
  url.searchParams.set('sl', 'auto');
  url.searchParams.set('tl', 'ar');
  url.searchParams.set('dt', 't');
  url.searchParams.set('q', masked);
  const r = await fetch(url, { signal: AbortSignal.timeout(7000), headers: { 'user-agent': 'Mozilla/5.0' } });
  if (!r.ok) throw new Error('translate-http-' + r.status);
  const j = await r.json();
  const segs = Array.isArray(j?.[0]) ? j[0] : [];
  return restore(segs.map((x) => (Array.isArray(x) ? String(x[0] || '') : '')).join(''));
}

async function translateToArabic(text) {
  const src = String(text || '');
  if (!src.trim()) return '';
  const letters = (src.match(/[A-Za-z\u0600-\u06FF]/g) || []).length;
  const arabicLetters = (src.match(/[\u0600-\u06FF]/g) || []).length;
  if (letters > 6 && arabicLetters / letters > 0.35) return src;
  const cached = _translateCache.get(src);
  if (cached != null) return cached;
  const outs = [];
  for (const chunk of splitForTranslate(src)) {
    outs.push(await translateChunk(chunk));
  }
  const out = outs.join('');
  if (_translateCache.size > 600) {
    let n = 0;
    for (const k of _translateCache.keys()) { _translateCache.delete(k); if (++n >= 200) break; }
  }
  if (out.trim()) _translateCache.set(src, out);
  return out;
}

function createArabicReasoner(send, enabled) {
  if (!enabled) return null;
  const parts = new Map();
  let stopped = false;

  const emit = (s) => {
    if (stopped) return;
    const part = Object.assign({}, s.base, { id: s.id, type: 'reasoning', text: s.out, _ar: true });
    send({ kind: 'part', part });
  };

  const flush = async (s, force = false) => {
    if (stopped || s.busy || s.passthrough) return;
    let q = s.queue || '';
    if (!q.trim()) return;
    // Never translate a half-written word: keep the trailing token in the queue
    // until it is completed (a space/punctuation arrives or the turn ends).
    let tail = '';
    if (!force) {
      const m = q.match(/([A-Za-z0-9][A-Za-z0-9'’_-]*)$/);
      if (m) {
        tail = m[1];
        q = q.slice(0, m.index);
      }
      if (!q.trim()) return; // only an unfinished trailing word so far
    }
    s.queue = tail; // retain the unfinished word for the next round
    s.busy = true;
    try {
      const tr = await translateToArabic(q);
      if (tr && tr.trim()) {
        const joiner = s.out && !/\s$/.test(s.out) ? ' ' : '';
        s.out += joiner + tr.trim();
      } else {
        s.out += q;
      }
    } catch {
      s.out += q;
    } finally {
      s.busy = false;
      if (stopped) return;
      emit(s);
      // Flush again only if new deltas arrived while we were translating
      // (the retained tail alone must wait for the next delta).
      if (s.queue.length > tail.length) schedule(s, 0);
    }
  };

  const schedule = (s, delay = 120) => {
    if (stopped || s.timer || s.passthrough) return;
    s.timer = setTimeout(() => {
      s.timer = null;
      void flush(s);
    }, delay);
    if (s.timer.unref) s.timer.unref();
  };

  const ensure = (part) => {
    const id = part?.id || part?.partID;
    if (!id) return null;
    let s = parts.get(id);
    if (!s) {
      s = { id, base: {}, src: '', out: '', queue: '', busy: false, timer: null, passthrough: false, decided: false };
      parts.set(id, s);
    }
    s.base = Object.assign({}, s.base, part);
    delete s.base.text;
    return s;
  };

  return {
    onPart(part) {
      if (!part || part.type !== 'reasoning') return part;
      const s = ensure(part);
      if (!s) return part;
      const src = String(part.text || '');
      if (!s.decided) {
        s.decided = true;
        const letters = (src.match(/[A-Za-z\u0600-\u06FF]/g) || []).length;
        const arabic = (src.match(/[\u0600-\u06FF]/g) || []).length;
        s.passthrough = letters > 8 && arabic / Math.max(1, letters) > 0.35;
        if (s.passthrough) { s.src = src; return part; }
      }
      if (s.passthrough) { s.src = src; return part; }
      if (src.length > s.src.length) s.queue += src.slice(s.src.length);
      s.src = src;
      if (s.queue.trim()) schedule(s);
      return null;
    },
    onDelta(p) {
      if (!p || typeof p.delta !== 'string' || !p.delta) return p;
      const s = parts.get(p.partID);
      if (!s || s.passthrough) return p;
      if (p.field && p.field !== 'text') return p;
      s.src += p.delta;
      s.queue += p.delta;
      schedule(s);
      return null;
    },
    isManaged(id) { return parts.has(id); },
    async flushAll() {
      const list = [...parts.values()];
      await Promise.all(list.map(async (s) => {
        if (s.timer) { clearTimeout(s.timer); s.timer = null; }
        let guard = 0;
        while (s.busy && guard++ < 200) await new Promise((r) => setTimeout(r, 30));
        if (s.queue.trim()) await flush(s, true);
      }));
    },
    async finalizeParts(list) {
      if (!Array.isArray(list)) return list;
      const out = [];
      for (const p of list) {
        if (p && p.type === 'reasoning') {
          const s = parts.get(p.id);
          if (s && s.passthrough) { out.push(p); continue; }
          if (s) {
            if (s.timer) { clearTimeout(s.timer); s.timer = null; }
            let guard = 0;
            while (s.busy && guard++ < 200) await new Promise((r) => setTimeout(r, 30));
            if (s.queue.trim()) await flush(s, true);
            out.push(Object.assign({}, p, { text: s.out || '', _ar: true }));
            continue;
          }
          try {
            const tr = await translateToArabic(String(p.text || ''));
            out.push(Object.assign({}, p, { text: tr || p.text, _ar: true }));
          } catch {
            out.push(p);
          }
          continue;
        }
        out.push(p);
      }
      return out;
    },
    stop() {
      stopped = true;
      for (const s of parts.values()) { if (s.timer) clearTimeout(s.timer); }
    },
  };
}

function midadSystem(model, agent, userText) {
  if (!MIDAD_IDENTITY) return undefined;
  const modelId = model ? `${model.providerID}/${model.modelID}` : 'غير محدد';
  const forceArabic = userText ? isArabicText(userText) : true;
  const langRule = forceArabic ? `

قاعدة لغوية ثابتة وملزمة (أولوية عليا):
- لغة المستخدم عربية؛ لذلك يجب أن يكون كل مخرجاتك بالعربية الفصحى الواضحة فقط.
- يشمل ذلك إجبارياً: التفكير العميق، والاستدلال الداخلي، وخطوات التحليل، والتخطيط، وملخصات الأدوات، والأحداث، والحالات، ورسائل التقدم، والملاحظات.
- ممنوع تماماً كتابة التفكير أو التحليل باللغة الإنجليزية عندما يكون سياق المستخدم عربيًا.
- الاستثناء الوحيد المسموح حرفياً: أسماء الملفات/المسارات/الأوامر/المعرفات/رموز الكود كما هي.
- إن احتجت إلى مصطلح تقني إنجليزي فاذكره بين قوسين بعد المقابل العربي.` : '';
  return `${MIDAD_IDENTITY}

- النموذج المختار الآن: ${modelId}.
- الوكيل الحالي: ${agent || DEFAULT_AGENT}.${langRule}`;
}

/* ------------------------------------------------------------------ *
 *  Upstream OpenCode event bus (single long-lived SSE connection)
 * ------------------------------------------------------------------ */
const listeners = new Map(); // sessionID -> Set<fn>
const msgRole = new Map(); // messageID -> role
let busConnected = false;
let resolveBusReady;
const busReady = new Promise((r) => (resolveBusReady = r));

function subscribe(sessionID, fn) {
  let set = listeners.get(sessionID);
  if (!set) { set = new Set(); listeners.set(sessionID, set); }
  set.add(fn);
  return () => {
    const s = listeners.get(sessionID);
    if (!s) return;
    s.delete(fn);
    if (s.size === 0) listeners.delete(sessionID);
  };
}

function sessionIdOf(ev) {
  const p = ev?.properties || ev?.data || {};
  return p.sessionID || p.part?.sessionID || p.info?.sessionID || null;
}

function dispatchRaw(raw) {
  for (const line of raw.split('\n')) {
    if (!line.startsWith('data:')) continue;
    let ev;
    try {
      ev = JSON.parse(line.slice(5).trim());
    } catch {
      continue;
    }
    const p = ev?.properties || ev?.data || {};
    // track message roles so we can ignore user-message parts
    if (ev.type === 'message.updated') {
      const info = p.info || p;
      if (info?.id && info?.role) {
        msgRole.set(info.id, info.role);
        if (msgRole.size > 1200) {
          let n = 0;
          for (const k of msgRole.keys()) { msgRole.delete(k); if (++n >= 400) break; }
        }
      }
    }
    if (ev.type === 'message.part.delta') {
      const role = p?.messageID ? msgRole.get(p.messageID) : null;
      if (role === 'user') continue;
    }
    if (ev.type === 'message.part.updated') {
      const part = p.part || p;
      const mid = part?.messageID;
      const role = mid ? msgRole.get(mid) : null;
      // drop user-echo parts; only forward assistant/unknown
      if (role === 'user') continue;
      // also drop obvious user-text echo when role unknown but part mirrors common user text patterns? no, unsafe
    }
    const sid = sessionIdOf(ev);
    if (!sid) continue;
    const set = listeners.get(sid);
    if (!set) continue;
    for (const fn of [...set]) {
      try {
        fn(ev);
      } catch (e) {
        log('listener error', e?.message || e);
      }
    }
  }
}

async function pumpEvents() {
  let backoff = 1000;
  while (true) {
    try {
      const res = await fetch(`${OPENCODE}/event`, {
        headers: { accept: 'text/event-stream' },
      });
      if (!res.ok || !res.body) throw new Error(`event stream HTTP ${res.status}`);
      if (!busConnected) {
        busConnected = true;
        resolveBusReady?.();
        log('upstream event bus connected');
      }
      backoff = 1000;
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = '';
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        const frames = buf.split('\n\n');
        buf = frames.pop() ?? '';
        for (const raw of frames) dispatchRaw(raw);
        if (buf.length > 512 * 1024) { log('event buffer overflow, reset'); buf = ''; }
      }
    } catch (e) {
      busConnected = false;
      log('event bus dropped:', e?.message || e);
    }
    await sleep(backoff);
    backoff = Math.min(backoff * 1.6, 8000);
  }
}
pumpEvents();

/* ------------------------------------------------------------------ *
 *  Helpers
 * ------------------------------------------------------------------ */
async function oc(pathname, opts = {}) {
  const res = await fetch(`${OPENCODE}${pathname}`, {
    ...opts,
    headers: { 'content-type': 'application/json', ...(opts.headers || {}) },
  });
  return res;
}

async function ocJson(pathname, opts = {}) {
  const timeoutMs = opts.timeoutMs ?? 8000;
  const { timeoutMs: _t, ...rest } = opts;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await oc(pathname, { ...rest, signal: rest.signal || ctrl.signal });
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = text; }
    return { ok: res.ok, status: res.status, data };
  } catch (e) {
    return { ok: false, status: 0, data: null, error: String(e?.message || e) };
  } finally {
    clearTimeout(timer);
  }
}

function normalizeModel(m) {
  if (!m) return null;
  if (typeof m === 'string') {
    const [providerID, ...rest] = m.split('/');
    if (providerID && rest.length) return { providerID, modelID: rest.join('/') };
    return null;
  }
  if (m.providerID && (m.modelID || m.id)) {
    return { providerID: m.providerID, modelID: m.modelID || m.id, ...(m.variant ? { variant: m.variant } : {}) };
  }
  return null;
}

function modelKey(m) {
  const n = normalizeModel(m);
  return n ? `${n.providerID}/${n.modelID}` : '';
}

async function createSession(body = {}) {
  const model = normalizeModel(body.model) || DEFAULT_MODEL;
  const agent = typeof body.agent === 'string' && body.agent ? body.agent : DEFAULT_AGENT;
  const title = typeof body.title === 'string' && body.title.trim() ? body.title.trim() : 'دردشة مداد الرحمن';
  const payload = {
    title,
    agent,
    model: { id: model.modelID, providerID: model.providerID, variant: model.variant || 'default' },
    permission: body.permission || [
      { permission: '*', pattern: '*', action: 'ask' },
      { permission: 'read', pattern: '*', action: 'allow' },
      { permission: 'grep', pattern: '*', action: 'allow' },
      { permission: 'glob', pattern: '*', action: 'allow' },
      { permission: 'list', pattern: '*', action: 'allow' },
      { permission: 'webfetch', pattern: '*', action: 'allow' },
      { permission: 'websearch', pattern: '*', action: 'allow' },
      { permission: 'todowrite', pattern: '*', action: 'allow' },
      { permission: 'question', pattern: '*', action: 'allow' },
    ],
  };
  const res = await oc('/session', { method: 'POST', body: JSON.stringify(payload) });
  if (!res.ok) throw new Error(`create session failed HTTP ${res.status}: ${await res.text()}`);
  return res.json();
}

function shapeParts(parts) {
  const out = [];
  for (const p of parts || []) {
    if (!p) continue;
    if (p.type === 'text') out.push({ type: 'text', id: p.id, text: p.text || '' });
    else if (p.type === 'reasoning') out.push({ type: 'reasoning', id: p.id, text: p.text || '' });
    else if (p.type === 'tool')
      out.push({
        type: 'tool',
        callID: p.callID,
        id: p.id,
        tool: p.tool,
        status: p.state?.status || 'pending',
        title: p.state?.title || p.tool,
        state: p.state || null,
      });
    else if (p.type === 'subtask')
      out.push({
        type: 'subtask',
        id: p.id,
        description: p.description || '',
        prompt: p.prompt || '',
        agent: p.agent || '',
        ...(p.model ? { model: p.model } : {}),
      });
    else if (p.type === 'agent') out.push({ type: 'agent', id: p.id, name: p.name || '' });
    else if (p.type === 'step-start' || p.type === 'step-finish') out.push({ type: p.type });
    else if (p.type === 'file') out.push({ type: 'file', mime: p.mime, filename: p.filename, url: p.url });
  }
  return out;
}

function shapeMessage(m) {
  return {
    info: m.info || null,
    role: m.info?.role,
    agent: m.info?.agent,
    model: m.info?.modelID ? { providerID: m.info?.providerID, modelID: m.info?.modelID } : null,
    cost: m.info?.cost,
    tokens: m.info?.tokens,
    time: m.info?.time,
    parts: shapeParts(m.parts),
  };
}

/* ------------------------------------------------------------------ *
 *  Express app
 * ------------------------------------------------------------------ */
const app = express();

// Lightweight token gate for the API surface (protects the public tunnel).
// Keep this ahead of body parsing so unauthorized uploads/JSON never buffer.
app.use('/api', (req, res, next) => {
  const provided = req.get('x-chat-token') || req.query.t;
  if (provided === TOKEN) return next();
  res.status(401).json({ error: 'unauthorized' });
});

app.use(express.json({ limit: '64mb' }));

/* ------------------------------------------------------------------ *
 *  Local file streaming — lets the UI render images/audio/video/PDF
 *  inline automatically, including files that live on this machine.
 * ------------------------------------------------------------------ */
const CHAT_PROJECT_ROOT = path.resolve(__dirname, '..');
const CHAT_UPLOADS_DIR = path.join(CHAT_PROJECT_ROOT, '.midad-shared', 'uploads');
const MEDIA_CONTENT_TYPES = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif',
  '.webp': 'image/webp', '.avif': 'image/avif', '.bmp': 'image/bmp', '.svg': 'image/svg+xml', '.ico': 'image/x-icon',
  '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.oga': 'audio/ogg', '.m4a': 'audio/mp4',
  '.aac': 'audio/aac', '.flac': 'audio/flac', '.opus': 'audio/opus', '.weba': 'audio/webm',
  '.mp4': 'video/mp4', '.webm': 'video/webm', '.ogv': 'video/ogg', '.mov': 'video/quicktime',
  '.m4v': 'video/x-m4v', '.mkv': 'video/x-matroska', '.m3u8': 'application/vnd.apple.mpegurl',
  '.pdf': 'application/pdf',
};

function uploadMime(filename, fallback) {
  const type = String(fallback || '').split(';')[0].trim().toLowerCase();
  if (/^[a-z0-9.+-]+\/[a-z0-9.+-]+$/.test(type)) return type;
  return MEDIA_CONTENT_TYPES[path.extname(filename).toLowerCase()] || 'application/octet-stream';
}

/* ------------------------------------------------------------------ *
 *  Uploads — any file type and any size, streamed straight to disk
 *  under .midad-shared/uploads so agents can read/analyze the files.
 * ------------------------------------------------------------------ */
app.post('/api/upload', (req, res) => {
  const rawName = String(req.query.filename || req.get('x-file-name') || '').trim() || `upload_${Date.now()}.bin`;
  const cleaned = path.basename(rawName).replace(/[^\p{L}\p{N}._()\- ]+/gu, '_').trim().slice(0, 140);
  const safeName = cleaned || `upload_${Date.now()}.bin`;
  const mime = uploadMime(safeName, req.query.mime || req.get('x-file-mime') || req.get('content-type'));
  let done = false;
  let target = '';

  const fail = (status, message) => {
    if (done) return;
    done = true;
    try { req.unpipe(); } catch {}
    if (target) fs.unlink(target, () => {});
    if (!res.headersSent && !res.writableEnded) {
      try { res.status(status).json({ error: message }); } catch {}
    }
  };

  try {
    fs.mkdirSync(CHAT_UPLOADS_DIR, { recursive: true });
    target = path.join(CHAT_UPLOADS_DIR, `${Date.now()}_${crypto.randomBytes(4).toString('hex')}_${safeName}`);
    if (!target.startsWith(CHAT_UPLOADS_DIR + path.sep)) {
      return res.status(400).json({ error: 'اسم ملف غير صالح.' });
    }
    const out = fs.createWriteStream(target);
    let size = 0;
    req.on('data', (chunk) => { size += chunk.length; });
    req.on('aborted', () => fail(499, 'أُلغي رفع الملف.'));
    req.on('error', () => fail(500, 'تعذر استلام الملف.'));
    out.on('error', (err) => fail(500, err?.message || 'تعذر حفظ الملف.'));
    out.on('finish', () => {
      if (done) return;
      done = true;
      if (res.headersSent || res.writableEnded) return;
      res.json({
        ok: true,
        filename: rawName,
        name: safeName,
        path: path.relative(CHAT_PROJECT_ROOT, target),
        absolutePath: target,
        mime,
        size,
      });
    });
    req.pipe(out);
  } catch (err) {
    fail(500, String(err?.message || err));
  }
});

app.get('/api/media', (req, res) => {
  try {
    const rawPath = String(req.query.path || '').trim();
    if (!rawPath) return res.status(400).json({ error: 'المسار مطلوب.' });
    let target;
    if (path.isAbsolute(rawPath)) {
      target = path.resolve(rawPath);
    } else {
      target = path.resolve(CHAT_PROJECT_ROOT, rawPath);
      if (target !== CHAT_PROJECT_ROOT && !target.startsWith(CHAT_PROJECT_ROOT + path.sep)) {
        return res.status(403).json({ error: 'المسار خارج مجلد المشروع.' });
      }
    }
    const real = fs.realpathSync(target);
    const allowedRoots = [CHAT_PROJECT_ROOT, CHAT_UPLOADS_DIR, os.homedir(), os.tmpdir()].map((root) => {
      try { return fs.realpathSync(root); } catch { return path.resolve(root); }
    });
    const inScope = allowedRoots.some((root) => real === root || real.startsWith(root + path.sep));
    if (!inScope) return res.status(403).json({ error: 'المسار خارج النطاق المسموح.' });

    const baseName = path.basename(real).toLowerCase();
    const lowerReal = real.toLowerCase();
    const isProtected =
      baseName.startsWith('.env') ||
      baseName.includes('secret') ||
      baseName === 'id_rsa' ||
      baseName === 'id_ed25519' ||
      /\.(pem|key)$/.test(baseName) ||
      lowerReal.includes(`${path.sep}.ssh${path.sep}`) ||
      lowerReal.includes(`${path.sep}.gnupg${path.sep}`);
    if (isProtected) return res.status(403).json({ error: 'ملف محمي لا يمكن عرضه.' });

    const stat = fs.statSync(real);
    if (!stat.isFile()) return res.status(400).json({ error: 'المسار ليس ملفًا.' });

    const contentType = MEDIA_CONTENT_TYPES[path.extname(real).toLowerCase()] || 'application/octet-stream';
    res.setHeader('Content-Type', contentType);
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Cache-Control', 'private, max-age=86400');

    const range = req.headers.range;
    const rangeMatch = range ? /^bytes=(\d*)-(\d*)$/.exec(range) : null;
    if (rangeMatch) {
      const total = stat.size;
      let start = rangeMatch[1] ? Number.parseInt(rangeMatch[1], 10) : 0;
      let end = rangeMatch[2] ? Number.parseInt(rangeMatch[2], 10) : total - 1;
      if (Number.isNaN(start)) start = 0;
      if (Number.isNaN(end)) end = total - 1;
      if (start > end || start >= total) {
        res.status(416).setHeader('Content-Range', `bytes */${total}`);
        res.end();
        return;
      }
      end = Math.min(end, total - 1);
      res.status(206);
      res.setHeader('Content-Range', `bytes ${start}-${end}/${total}`);
      res.setHeader('Content-Length', String(end - start + 1));
      fs.createReadStream(real, { start, end }).pipe(res);
      return;
    }
    res.setHeader('Content-Length', String(stat.size));
    fs.createReadStream(real).pipe(res);
  } catch (err) {
    res.status(404).json({ error: err instanceof Error ? err.message : 'تعذر فتح الملف.' });
  }
});

const publicDir = path.join(__dirname, 'public');
app.use(express.static(publicDir, { index: false }));

app.get('/api/health', async (_req, res) => {
  let upstream = { healthy: false };
  try {
    const r = await fetch(`${OPENCODE}/global/health`);
    upstream = await r.json();
  } catch {}
  res.json({
    ok: true,
    upstream,
    defaultModel: DEFAULT_MODEL,
    defaultAgent: DEFAULT_AGENT,
    busConnected,
    opencode: OPENCODE,
  });
});

app.get('/api/bootstrap', async (_req, res) => {
  try {
    const [healthR, providersR, providerListR, providerAuthR, agentsR, commandsR, configR, pathR, projectR, mcpR, statusR] = await Promise.all([
      fetch(`${OPENCODE}/global/health`).then(r => r.json()).catch(() => ({ healthy: false })),
      ocJson('/config/providers'),
      ocJson('/provider'),
      ocJson('/provider/auth'),
      ocJson('/agent'),
      ocJson('/command'),
      ocJson('/config'),
      ocJson('/path'),
      ocJson('/project/current'),
      ocJson('/mcp'),
      ocJson('/session/status'),
    ]);
    const providers = providersR.data || { providers: [], default: {} };
    const agents = Array.isArray(agentsR.data) ? agentsR.data : [];
    res.json({
      ok: true,
      health: healthR,
      providers,
      providerList: providerListR.data || { all: [], connected: [], default: {} },
      providerAuth: providerAuthR.data || {},
      agents,
      commands: Array.isArray(commandsR.data) ? commandsR.data : [],
      config: configR.data || {},
      path: pathR.data || null,
      project: projectR.data || null,
      mcp: mcpR.data || {},
      sessionStatus: statusR.data || {},
      defaults: { model: DEFAULT_MODEL, agent: DEFAULT_AGENT },
      busConnected,
    });
  } catch (e) {
    res.status(500).json({ error: String(e?.message || e) });
  }
});

app.get('/api/providers', async (_req, res) => {
  const r = await ocJson('/config/providers');
  res.status(r.status).json(r.data);
});
app.get('/api/providers/all', async (_req, res) => {
  const r = await ocJson('/provider');
  res.status(r.status).json(r.data);
});
app.get('/api/provider/auth', async (_req, res) => {
  const r = await ocJson('/provider/auth');
  res.status(r.status).json(r.data);
});
app.post('/api/provider/:id/connect', async (req, res) => {
  // Simple API-key connect: PUT /auth/{providerID} {type:'api', key:'...'}
  const providerID = req.params.id;
  const key = typeof req.body?.key === 'string' ? req.body.key.trim() : '';
  if (!key) return res.status(400).json({ error: 'API key مطلوب' });
  const r = await ocJson(`/auth/${encodeURIComponent(providerID)}`, {
    method: 'PUT',
    body: JSON.stringify({ type: 'api', key }),
  });
  // refresh provider state (opencode picks up auth; dispose forces reload)
  try { await oc('/global/dispose', { method: 'POST', body: '{}' }); } catch {}
  try { await oc('/instance/dispose', { method: 'POST', body: '{}' }); } catch {}
  res.status(r.ok ? 200 : r.status).json({ ok: r.ok, data: r.data });
});
app.post('/api/provider/:id/disconnect', async (req, res) => {
  const providerID = req.params.id;
  const r = await ocJson(`/auth/${encodeURIComponent(providerID)}`, { method: 'DELETE' });
  try { await oc('/global/dispose', { method: 'POST', body: '{}' }); } catch {}
  try { await oc('/instance/dispose', { method: 'POST', body: '{}' }); } catch {}
  res.status(r.ok ? 200 : r.status).json({ ok: r.ok, data: r.data });
});

app.post('/api/provider/:id/oauth/authorize', async (req, res) => {
  const providerID = req.params.id;
  const method = Number(req.body?.method ?? 0);
  const inputs = req.body?.inputs;
  const r = await ocJson(`/provider/${encodeURIComponent(providerID)}/oauth/authorize`, {
    method: 'POST',
    body: JSON.stringify({ method, ...(inputs ? { inputs } : {}) }),
  });
  res.status(r.status).json(r.data);
});
app.post('/api/provider/:id/oauth/callback', async (req, res) => {
  const providerID = req.params.id;
  const method = Number(req.body?.method ?? 0);
  const code = typeof req.body?.code === 'string' ? req.body.code : undefined;
  const r = await ocJson(`/provider/${encodeURIComponent(providerID)}/oauth/callback`, {
    method: 'POST',
    body: JSON.stringify({ method, ...(code ? { code } : {}) }),
  });
  try { await oc('/global/dispose', { method: 'POST', body: '{}' }); } catch {}
  try { await oc('/instance/dispose', { method: 'POST', body: '{}' }); } catch {}
  res.status(r.status).json(r.data);
});
app.get('/api/agents', async (_req, res) => {
  const r = await ocJson('/agent');
  res.status(r.status).json(r.data);
});
app.get('/api/commands', async (_req, res) => {
  const r = await ocJson('/command');
  res.status(r.status).json(r.data);
});
app.get('/api/config', async (_req, res) => {
  const r = await ocJson('/config');
  res.status(r.status).json(r.data);
});
app.patch('/api/config', async (req, res) => {
  const r = await ocJson('/config', { method: 'PATCH', body: JSON.stringify(req.body || {}) });
  res.status(r.status).json(r.data);
});
app.get('/api/mcp', async (_req, res) => {
  const r = await ocJson('/mcp');
  res.status(r.status).json(r.data);
});
app.post('/api/mcp/:name/connect', async (req, res) => {
  const r = await ocJson(`/mcp/${encodeURIComponent(req.params.name)}/connect`, { method: 'POST', body: '{}' });
  res.status(r.status).json(r.data);
});
app.post('/api/mcp/:name/disconnect', async (req, res) => {
  const r = await ocJson(`/mcp/${encodeURIComponent(req.params.name)}/disconnect`, { method: 'POST', body: '{}' });
  res.status(r.status).json(r.data);
});
app.get('/api/path', async (_req, res) => {
  const r = await ocJson('/path');
  res.status(r.status).json(r.data);
});
app.get('/api/project', async (_req, res) => {
  const r = await ocJson('/project/current');
  res.status(r.status).json(r.data);
});
let _statusCache = { t: 0, data: null, status: 200 };
app.get('/api/session/status', async (_req, res) => {
  const now = Date.now();
  if (_statusCache.data && (now - _statusCache.t) < 1000) return res.status(_statusCache.status).json(_statusCache.data);
  const r = await ocJson('/session/status', { timeoutMs: 4000 });
  _statusCache = { t: Date.now(), data: r.data || {}, status: r.status || 500 };
  res.status(_statusCache.status).json(_statusCache.data);
});

/* ---------- sessions ---------- */
app.get('/api/sessions', async (_req, res) => {
  const r = await ocJson('/session');
  if (!r.ok) return res.status(r.status).json(r.data);
  const list = Array.isArray(r.data) ? r.data : [];
  list.sort((a, b) => (b?.time?.updated || 0) - (a?.time?.updated || 0));
  res.json(list);
});

app.post('/api/session', async (req, res) => {
  try {
    const s = await createSession(req.body || {});
    res.json({ session: s });
  } catch (e) {
    res.status(500).json({ error: String(e?.message || e) });
  }
});

app.get('/api/session/:id', async (req, res) => {
  const r = await ocJson(`/session/${encodeURIComponent(req.params.id)}`);
  res.status(r.status).json(r.data);
});

app.patch('/api/session/:id', async (req, res) => {
  const body = {};
  if (typeof req.body?.title === 'string') body.title = req.body.title;
  if (req.body?.model) body.model = normalizeModel(req.body.model);
  if (typeof req.body?.agent === 'string') body.agent = req.body.agent;
  const r = await ocJson(`/session/${encodeURIComponent(req.params.id)}`, {
    method: 'PATCH',
    body: JSON.stringify(body),
  });
  res.status(r.status).json(r.data);
});

app.delete('/api/session/:id', async (req, res) => {
  const r = await ocJson(`/session/${encodeURIComponent(req.params.id)}`, { method: 'DELETE' });
  res.status(r.status).json(r.data);
});

app.get('/api/session/:id/messages', async (req, res) => {
  try {
    const limit = req.query.limit ? `?limit=${encodeURIComponent(String(req.query.limit))}` : '';
    const r = await fetch(`${OPENCODE}/session/${encodeURIComponent(req.params.id)}/message${limit}`);
    if (!r.ok) return res.status(r.status).json({ error: await r.text() });
    const data = await r.json();
    const messages = (Array.isArray(data) ? data : []).map(shapeMessage);
    let wantArabicReasoning = arabicReasoningSessions.has(req.params.id);
    if (!wantArabicReasoning) {
      const lastUserMsg = [...messages].reverse().find((m) => m.role === 'user');
      const lastUserText = (lastUserMsg?.parts || []).filter((p) => p.type === 'text').map((p) => p.text || '').join(' ');
      if (isArabicText(lastUserText)) {
        wantArabicReasoning = true;
        arabicReasoningSessions.add(req.params.id);
      }
    }
    if (wantArabicReasoning) {
      for (const m of messages) {
        for (const p of (m.parts || [])) {
          if (p && p.type === 'reasoning' && p.text) {
            try { p.text = await translateToArabic(p.text); p._ar = true; } catch {}
          }
        }
      }
    }
    res.json({ messages });
  } catch (e) {
    res.status(500).json({ error: String(e?.message || e) });
  }
});

app.get('/api/session/:id/diff', async (req, res) => {
  const r = await ocJson(`/session/${encodeURIComponent(req.params.id)}/diff`);
  res.status(r.status).json(r.data);
});

app.get('/api/session/:id/todo', async (req, res) => {
  const r = await ocJson(`/session/${encodeURIComponent(req.params.id)}/todo`);
  res.status(r.status).json(r.data);
});

app.post('/api/session/:id/compact', async (req, res) => {
  const r = await ocJson(`/session/${encodeURIComponent(req.params.id)}/summarize`, {
    method: 'POST',
    body: JSON.stringify(req.body || {}),
  });
  res.status(r.status).json(r.data);
});

// Revert/restore helpers (exposed for UI)
app.post('/api/session/:id/revert', async (req, res) => {
  const r = await ocJson(`/session/${encodeURIComponent(req.params.id)}/revert`, {
    method: 'POST',
    body: JSON.stringify(req.body || {}),
  });
  res.status(r.status).json(r.data);
});
app.post('/api/session/:id/unrevert', async (req, res) => {
  const r = await ocJson(`/session/${encodeURIComponent(req.params.id)}/unrevert`, { method: 'POST', body: '{}' });
  res.status(r.status).json(r.data);
});

// Attach to an already-running session stream (no new prompt). Used for resume/reload.
app.get('/api/session/:id/stream', async (req, res) => {
  const sessionId = req.params.id;
  if (!sessionId) return res.status(400).json({ error: 'sessionId مطلوب' });

  res.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache, no-transform',
    connection: 'keep-alive',
    'x-accel-buffering': 'no',
  });
  if (typeof res.flushHeaders === 'function') res.flushHeaders();
  try { res.write(':ok\n\n'); } catch {}

  let finished = false;
  let sawBusy = false;
  let backpressured = false;
  res.on('drain', () => { backpressured = false; });
  const send = (obj) => {
    if (finished) return;
    if (backpressured && obj.kind === 'delta') return;
    try {
      const ok = res.write(`data: ${JSON.stringify(obj)}\n\n`);
      if (!ok) backpressured = true;
    } catch {}
  };
  const ping = setInterval(() => {
    if (!finished) { try { res.write(': ping\n\n'); } catch {} }
  }, 15000);

  let unsub = () => {};
  let idleCheck = null;
  let pendingError = null;
  let errorTimer = null;
  let arReasoner = null;
  const cleanup = () => { clearInterval(ping); unsub(); for (const u of childUnsubs.values()) { try { u(); } catch {} } childUnsubs.clear(); if (idleCheck) clearInterval(idleCheck); if (errorTimer) clearTimeout(errorTimer); if (arReasoner) { try { arReasoner.stop(); } catch {} } };
  const finish = () => {
    if (finished) return;
    finished = true;
    cleanup();
    try { res.end(); } catch {}
  };
  const sendIdleAndFinish = () => {
    if (pendingError) { const e = pendingError; pendingError = null; send({ kind: 'error', error: e }); }
    send({ kind: 'idle' });
    finish();
  };
  arReasoner = createArabicReasoner(send, arabicReasoningSessions.has(sessionId));
  const finishSoon = () => {
    if (!arReasoner) return sendIdleAndFinish();
    Promise.race([
      arReasoner.flushAll().catch(() => {}),
      new Promise((r) => setTimeout(r, 1600)),
    ]).then(() => sendIdleAndFinish(), () => sendIdleAndFinish());
  };

  const watched = new Set([sessionId]);
  const childUnsubs = new Map();
  const maybeWatchChild = (part) => {
    try {
      if (!part || part.type !== 'tool' || part.tool !== 'task') return;
      const child = part?.state?.metadata?.sessionId || part?.metadata?.sessionId;
      const out = typeof part?.state?.output === 'string' ? part.state.output : '';
      const m = out.match(/<task\s+id=\"(ses_[^\"]+)\"/);
      const ids = [child, m ? m[1] : null].filter((x) => typeof x === 'string' && x.startsWith('ses_'));
      for (const sid of ids) watchSession(sid);
    } catch {}
  };
  const watchSession = (sid) => {
    if (!sid || watched.has(sid) || finished) return;
    watched.add(sid);
    const u = subscribe(sid, (ev) => handleEvent(ev, sid));
    childUnsubs.set(sid, u);
  };
  const handleEvent = (ev, ownerSessionId) => {
    const t = ev.type;
    const p = ev.properties || ev.data || {};
    const isChild = ownerSessionId !== sessionId;
    if (t === 'message.part.updated') maybeWatchChild(p.part);
    if (isChild) {
      if (t === 'question.asked' || t === 'question.v2.asked') {
        sawBusy = true;
        send({ kind: 'question', sessionId: p.sessionID || ownerSessionId, requestId: p.id, questions: p.questions || [], tool: p.tool });
      } else if (t === 'permission.asked' || t === 'permission.v2.asked') {
        sawBusy = true;
        send({ kind: 'permission', sessionId: p.sessionID || ownerSessionId, permissionId: p.id, permission: p.permission || p.action, patterns: p.patterns || p.resources || [], metadata: p.metadata || {} });
      } else if (t === 'permission.replied' || t === 'permission.v2.replied') {
        send({ kind: 'permissionReplied', requestID: p.requestID || p.id, reply: p.reply, sessionId: ownerSessionId });
      } else if (t === 'question.replied' || t === 'question.v2.replied' || t === 'question.rejected' || t === 'question.v2.rejected') {
        send({ kind: 'questionResolved', requestID: p.requestID || p.id, rejected: /rejected/.test(t), sessionId: ownerSessionId });
      } else if (t === 'session.status') {
        if (p.status?.type === 'busy' || p.status?.type === 'retry') { sawBusy = true; send({ kind: 'status', status: p.status, sessionId: ownerSessionId }); }
      } else if (t === 'session.idle' || t === 'session.error') {
        const u = childUnsubs.get(ownerSessionId);
        if (u) { try { u(); } catch {} childUnsubs.delete(ownerSessionId); watched.delete(ownerSessionId); }
      }
      return;
    }
    if (t === 'message.part.updated') {
      const outPart = arReasoner ? arReasoner.onPart(p.part) : p.part;
      if (outPart) send({ kind: 'part', part: outPart });
    } else if (t === 'message.updated') {
      const info = p.info || p;
      if (info?.role === 'assistant') { sawBusy = true; send({ kind: 'status', status: { type: 'busy' } }); }
    } else if (t === 'question.asked' || t === 'question.v2.asked') {
      sawBusy = true;
      send({ kind: 'question', sessionId: p.sessionID || sessionId, requestId: p.id, questions: p.questions || [], tool: p.tool });
    } else if (t === 'permission.asked' || t === 'permission.v2.asked') {
      sawBusy = true;
      send({
        kind: 'permission',
        sessionId: p.sessionID || sessionId,
        permissionId: p.id,
        permission: p.permission || p.action,
        patterns: p.patterns || p.resources || [],
        metadata: p.metadata || {},
      });
    } else if (t === 'session.error') {
      const msg = (p.error?.message || p.error?.data?.message || p.error?.name || JSON.stringify(p.error||'') || '').toString();
      const aborted = /abort|cancel|interrupt/i.test(msg);
      sawBusy = true;
      if (aborted) {
        finishSoon();
      } else {
        pendingError = p.error || { message: 'حدث خطأ.' };
        if (errorTimer) clearTimeout(errorTimer);
        errorTimer = setTimeout(async () => {
          errorTimer = null;
          if (finished || !pendingError) return;
          try {
            const sr = await ocJson('/session/status');
            const st = sr.data?.[sessionId];
            if (st && (st.type === 'busy' || st.type === 'retry')) { pendingError = null; return; }
          } catch {}
          if (!finished && pendingError) finishSoon();
        }, 1800);
      }
    } else if (t === 'session.idle') {
      finishSoon();
    } else if (t === 'session.status') {
      if (p.status?.type === 'busy' || p.status?.type === 'retry') {
        sawBusy = true;
        pendingError = null;
        if (errorTimer) { clearTimeout(errorTimer); errorTimer = null; }
      }
      send({ kind: 'status', status: p.status });
    } else if (t === 'message.part.delta') {
      const d = arReasoner ? arReasoner.onDelta(p) : p;
      if (d && d.delta) send({ kind: 'delta', messageID: d.messageID, partID: d.partID, field: d.field, delta: d.delta });
    } else if (t === 'session.updated') {
      send({ kind: 'session', info: p.info || p });
    } else if (t === 'todo.updated') {
      send({ kind: 'todo', todos: p.todos || [] });
    } else if (t === 'session.diff') {
      send({ kind: 'diff', diff: p.diff || [] });
    } else if (t === 'message.part.removed') {
      send({ kind: 'partRemoved', messageID: p.messageID, partID: p.partID });
    } else if (t === 'message.removed') {
      send({ kind: 'messageRemoved', messageID: p.messageID });
    } else if (t === 'permission.replied' || t === 'permission.v2.replied') {
      send({ kind: 'permissionReplied', requestID: p.requestID || p.id, reply: p.reply });
    } else if (t === 'question.replied' || t === 'question.v2.replied' || t === 'question.rejected' || t === 'question.v2.rejected') {
      send({ kind: 'questionResolved', requestID: p.requestID || p.id, rejected: /rejected/.test(t) });
    } else if (t === 'file.edited') {
      send({ kind: 'fileEdited', file: p.file });
    } else {
      send({ kind: 'event', type: t, properties: p });
    }
  };

  unsub = subscribe(sessionId, (ev) => handleEvent(ev, sessionId));

  // Tell client current known status immediately.
  try {
    const sr = await ocJson('/session/status');
    const st = sr.data?.[sessionId];
    if (st) { if (st.type !== 'idle') sawBusy = true; send({ kind: 'status', status: st }); }
  } catch {}

  // Re-emit pending permissions/questions so a reloaded UI can still act on them.
  try {
    const pr = await ocJson('/permission');
    const all = pr.data;
    for (const q of (Array.isArray(all) ? all : [])) {
      if (q.sessionID && q.sessionID !== sessionId) continue;
      send({ kind: 'permission', sessionId: q.sessionID || sessionId, permissionId: q.id, permission: q.permission || q.action, patterns: q.patterns || q.resources || [], metadata: q.metadata || {} });
    }
  } catch {}
  try {
    const qr = await fetch(`${OPENCODE}/question`).then((r) => r.json()).catch(() => []);
    for (const q of (Array.isArray(qr) ? qr : [])) {
      if (q.sessionID && q.sessionID !== sessionId) continue;
      send({ kind: 'question', sessionId: q.sessionID || sessionId, requestId: q.id, questions: q.questions || [], tool: q.tool });
    }
  } catch {}

  // If session is idle and never became busy, close after grace period.
  idleCheck = setInterval(async () => {
    if (finished) return;
    try {
      const sr = await ocJson('/session/status', { timeoutMs: 4000 });
      const st = sr.data?.[sessionId];
      const busy = st && st.type !== 'idle';
      if (busy) { sawBusy = true; return; }
      if (!busy && sawBusy) { clearInterval(idleCheck); finishSoon(); }
    } catch {}
  }, 4000);

  // grace for "not busy now" (race on new prompt)
  setTimeout(async () => {
    if (finished || sawBusy) return;
    try {
      const sr = await ocJson('/session/status');
      const st = sr.data?.[sessionId];
      if (st && st.type !== 'idle') { sawBusy = true; return; }
    } catch {}
    if (!sawBusy && !finished) { finishSoon(); }
  }, 4000);

  res.on('close', () => {
    if (!finished) { finished = true; cleanup(); }
  });
});

/* ---------- chat (SSE) ---------- */
app.post('/api/chat', async (req, res) => {
  const { sessionId, text, model, agent, command, arguments: args, files, subtask } = req.body || {};
  if (!sessionId) return res.status(400).json({ error: 'sessionId مطلوب' });

  const useCommand = typeof command === 'string' && command.trim();
  const stAgent = typeof subtask?.agent === 'string' ? subtask.agent.trim() : '';
  const stPrompt = typeof subtask?.prompt === 'string' ? subtask.prompt.trim() : '';
  const stDesc = typeof subtask?.description === 'string' ? subtask.description.trim() : '';
  const hasSubtask = !!(stAgent && stPrompt);
  if (!useCommand && !hasSubtask && (typeof text !== 'string' || !text.trim())) {
    return res.status(400).json({ error: 'text مطلوب' });
  }

  const resolvedModel = normalizeModel(model) || DEFAULT_MODEL;
  const resolvedAgent = typeof agent === 'string' && agent ? agent : DEFAULT_AGENT;

  res.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache, no-transform',
    connection: 'keep-alive',
    'x-accel-buffering': 'no',
  });
  if (typeof res.flushHeaders === 'function') res.flushHeaders();
  try { res.write(':ok\n\n'); } catch {}

  let finished = false;
  let backpressured = false;
  res.on('drain', () => { backpressured = false; });
  const send = (obj) => {
    if (finished) return;
    if (backpressured && obj.kind === 'delta') return;
    try {
      const ok = res.write(`data: ${JSON.stringify(obj)}\n\n`);
      if (!ok) backpressured = true;
    } catch {}
  };
  const ping = setInterval(() => {
    if (!finished) { try { res.write(': ping\n\n'); } catch {} }
  }, 15000);

  let unsub = () => {};
  let idleFallback = null;
  let pendingError = null;
  let errorTimer = null;
  let arReasoner = null;
  const pendingPermIds = new Set();
  const pendingQuestionIds = new Set();
  const cleanup = () => { clearInterval(ping); unsub(); for (const u of childUnsubs.values()) { try { u(); } catch {} } childUnsubs.clear(); if (idleFallback) clearTimeout(idleFallback); if (errorTimer) clearTimeout(errorTimer); if (arReasoner) { try { arReasoner.stop(); } catch {} } };
  const finish = () => {
    if (finished) return;
    finished = true;
    cleanup();
    try { res.end(); } catch {}
  };
  const sendIdleAndFinish = () => {
    if (pendingError) { const e = pendingError; pendingError = null; send({ kind: 'error', error: e }); }
    send({ kind: 'idle' });
    finish();
  };
  const langSource = [text, args, command, stDesc, stPrompt].filter((x) => typeof x === 'string').join('\n');
  const wantArabicReasoning = isArabicText(langSource);
  if (wantArabicReasoning) arabicReasoningSessions.add(sessionId);
  arReasoner = createArabicReasoner(send, wantArabicReasoning);
  const finishSoon = () => {
    if (!arReasoner) return sendIdleAndFinish();
    Promise.race([
      arReasoner.flushAll().catch(() => {}),
      new Promise((r) => setTimeout(r, 1600)),
    ]).then(() => sendIdleAndFinish(), () => sendIdleAndFinish());
  };

  const watched = new Set([sessionId]);
  const childUnsubs = new Map();
  const maybeWatchChild = (part) => {
    try {
      if (!part || part.type !== 'tool' || part.tool !== 'task') return;
      const child = part?.state?.metadata?.sessionId || part?.metadata?.sessionId;
      const out = typeof part?.state?.output === 'string' ? part.state.output : '';
      const m = out.match(/<task\s+id=\"(ses_[^\"]+)\"/);
      const ids = [child, m ? m[1] : null].filter((x) => typeof x === 'string' && x.startsWith('ses_'));
      for (const sid of ids) watchSession(sid);
    } catch {}
  };
  const watchSession = (sid) => {
    if (!sid || watched.has(sid) || finished) return;
    watched.add(sid);
    const u = subscribe(sid, (ev) => handleEvent(ev, sid));
    childUnsubs.set(sid, u);
  };
  const handleEvent = (ev, ownerSessionId) => {
    const t = ev.type;
    const p = ev.properties || ev.data || {};
    const isChild = ownerSessionId !== sessionId;

    // Learn child/grandchild task sessions from task tool parts.
    if (t === 'message.part.updated') maybeWatchChild(p.part);

    // Child session internals (text/reasoning/tool parts) do not belong to the
    // parent message DOM; forwarding them would pollute the transcript.
    // We only forward child permissions/questions (and replies) so the user can
    // unblock subagents from the parent chat.
    if (isChild) {
      if (t === 'question.asked' || t === 'question.v2.asked') {
        if (p.id) pendingQuestionIds.add(p.id);
        send({ kind: 'question', sessionId: p.sessionID || ownerSessionId, requestId: p.id, questions: p.questions || [], tool: p.tool });
      } else if (t === 'permission.asked' || t === 'permission.v2.asked') {
        if (p.id) pendingPermIds.add(p.id);
        send({ kind: 'permission', sessionId: p.sessionID || ownerSessionId, permissionId: p.id, permission: p.permission || p.action, patterns: p.patterns || p.resources || [], metadata: p.metadata || {} });
      } else if (t === 'permission.replied' || t === 'permission.v2.replied') {
        if (p.requestID) pendingPermIds.delete(p.requestID);
        send({ kind: 'permissionReplied', requestID: p.requestID || p.id, reply: p.reply, sessionId: ownerSessionId });
      } else if (t === 'question.replied' || t === 'question.v2.replied' || t === 'question.rejected' || t === 'question.v2.rejected') {
        if (p.requestID) pendingQuestionIds.delete(p.requestID);
        send({ kind: 'questionResolved', requestID: p.requestID || p.id, rejected: /rejected/.test(t), sessionId: ownerSessionId });
      } else if (t === 'session.status') {
        // Keep UI "busy" while a subagent is working, but never finish parent on child idle.
        if (p.status?.type === 'busy' || p.status?.type === 'retry') send({ kind: 'status', status: p.status, sessionId: ownerSessionId });
      } else if (t === 'session.idle' || t === 'session.error') {
        const u = childUnsubs.get(ownerSessionId);
        if (u) { try { u(); } catch {} childUnsubs.delete(ownerSessionId); watched.delete(ownerSessionId); }
      }
      return;
    }

    if (t === 'message.part.updated') {
      const outPart = arReasoner ? arReasoner.onPart(p.part) : p.part;
      if (outPart) send({ kind: 'part', part: outPart, sessionId: ownerSessionId });
    } else if (t === 'message.updated') {
      const info = p.info || p;
      if (info?.role === 'assistant') send({ kind: 'status', status: { type: 'busy' }, sessionId: ownerSessionId });
    } else if (t === 'question.asked' || t === 'question.v2.asked') {
      if (p.id) pendingQuestionIds.add(p.id);
      send({ kind: 'question', sessionId: p.sessionID || ownerSessionId, requestId: p.id, questions: p.questions || [], tool: p.tool });
    } else if (t === 'permission.asked' || t === 'permission.v2.asked') {
      if (p.id) pendingPermIds.add(p.id);
      send({
        kind: 'permission',
        sessionId: p.sessionID || ownerSessionId,
        permissionId: p.id,
        permission: p.permission || p.action,
        patterns: p.patterns || p.resources || [],
        metadata: p.metadata || {},
      });
    } else if (t === 'session.error') {
      const msg = (p.error?.message || p.error?.data?.message || p.error?.name || JSON.stringify(p.error||'') || '').toString();
      const aborted = /abort|cancel|interrupt/i.test(msg);
      if (aborted) {
        finishSoon();
      } else {
        pendingError = p.error || { message: 'حدث خطأ.' };
        if (errorTimer) clearTimeout(errorTimer);
        errorTimer = setTimeout(async () => {
          errorTimer = null;
          if (finished || !pendingError) return;
          try {
            const sr = await ocJson('/session/status');
            const st = sr.data?.[sessionId];
            if (st && (st.type === 'busy' || st.type === 'retry')) { pendingError = null; return; }
          } catch {}
          if (!finished && pendingError) finishSoon();
        }, 1800);
      }
    } else if (t === 'session.idle') {
      if (!finished && !idleFallback) {
        idleFallback = setTimeout(() => { finishSoon(); }, 600);
      }
    } else if (t === 'session.status') {
      if (p.status?.type === 'busy' || p.status?.type === 'retry') {
        pendingError = null;
        if (errorTimer) { clearTimeout(errorTimer); errorTimer = null; }
      }
      send({ kind: 'status', status: p.status, sessionId: ownerSessionId });
    } else if (t === 'message.part.delta') {
      const d = arReasoner ? arReasoner.onDelta(p) : p;
      if (d && d.delta) send({ kind: 'delta', messageID: d.messageID, partID: d.partID, field: d.field, delta: d.delta, sessionId: ownerSessionId });
    } else if (t === 'session.updated') {
      send({ kind: 'session', info: p.info || p, sessionId: ownerSessionId });
    } else if (t === 'todo.updated') {
      send({ kind: 'todo', todos: p.todos || [], sessionId: ownerSessionId });
    } else if (t === 'session.diff') {
      send({ kind: 'diff', diff: p.diff || [], sessionId: ownerSessionId });
    } else if (t === 'message.part.removed') {
      send({ kind: 'partRemoved', messageID: p.messageID, partID: p.partID, sessionId: ownerSessionId });
    } else if (t === 'message.removed') {
      send({ kind: 'messageRemoved', messageID: p.messageID, sessionId: ownerSessionId });
    } else if (t === 'permission.replied' || t === 'permission.v2.replied') {
      if (p.requestID) pendingPermIds.delete(p.requestID);
      send({ kind: 'permissionReplied', requestID: p.requestID || p.id, reply: p.reply, sessionId: ownerSessionId });
    } else if (t === 'question.replied' || t === 'question.v2.replied' || t === 'question.rejected' || t === 'question.v2.rejected') {
      if (p.requestID) pendingQuestionIds.delete(p.requestID);
      send({ kind: 'questionResolved', requestID: p.requestID || p.id, rejected: /rejected/.test(t), sessionId: ownerSessionId });
    } else if (t === 'file.edited') {
      send({ kind: 'fileEdited', file: p.file, sessionId: ownerSessionId });
    } else {
      send({ kind: 'event', type: t, properties: p, sessionId: ownerSessionId });
    }
  };

  const _unsubMain = subscribe(sessionId, (ev) => handleEvent(ev, sessionId));
  unsub = () => { _unsubMain(); for (const u of childUnsubs.values()) { try { u(); } catch {} } childUnsubs.clear(); };

  // let client show activity immediately
  send({ kind: 'status', status: { type: 'busy' } });

  res.on('close', () => {
    // Client disconnected (e.g. page refresh). Keep the run alive: the session
    // continues on OpenCode and the UI re-attaches via /api/session/:id/stream.
    // Do NOT reject pending permissions/questions here or the reloaded page
    // would receive a spurious abort error while work is still in progress.
    if (!finished) { finished = true; cleanup(); }
  });

  // Persist selected model/agent in background (do not block first token)
  oc(`/session/${encodeURIComponent(sessionId)}`, {
    method: 'PATCH',
    body: JSON.stringify({ model: resolvedModel, agent: resolvedAgent }),
  }).catch(() => {});

  // Don't block sending on bus warmup; the POST carries the final answer too.

  (async () => {
    try {
      let r;
      if (useCommand) {
        const cmdArgs = typeof args === 'string' ? args : (text || '');
        const sys = midadSystem(resolvedModel, resolvedAgent, cmdArgs);
        r = await fetch(`${OPENCODE}/session/${encodeURIComponent(sessionId)}/command`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            command: command.trim(),
            arguments: sys ? `[تعليم إلزامي: فكّر وحلّل وأجب بالعربية الفصحى لأن سياق المستخدم عربي. الاستثناء الحرفي فقط للمسارات/الأوامر/المعرفات/الكود.]\n\n${cmdArgs}` : cmdArgs,
            agent: resolvedAgent,
            model: `${resolvedModel.providerID}/${resolvedModel.modelID}`,
          }),
        });
      } else {
        const parts = [];
        if (Array.isArray(files)) {
          for (const f of files) {
            if (f && f.type === 'file' && f.url) parts.push({ type: 'file', mime: f.mime || 'application/octet-stream', url: f.url, ...(f.filename ? { filename: f.filename } : {}) });
          }
        }
        if (hasSubtask) {
          const subModel = normalizeModel(subtask?.model);
          parts.push({
            type: 'subtask',
            description: stDesc || 'مهمة فرعية',
            prompt: stPrompt,
            agent: stAgent,
            ...(subModel ? { model: subModel } : {}),
          });
        }
        if (typeof text === 'string' && text.trim()) parts.push({ type: 'text', text });
        if (!parts.length) parts.push({ type: 'text', text: text || '' });
        const userForLang = hasSubtask ? `${stDesc}\n${stPrompt}` : (typeof text === 'string' ? text : '');
        const system = midadSystem(resolvedModel, resolvedAgent, userForLang);
        r = await fetch(`${OPENCODE}/session/${encodeURIComponent(sessionId)}/message`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ model: resolvedModel, agent: resolvedAgent, parts, ...(system ? { system } : {}) }),
        });
      }
      if (!r.ok) {
        const body = await r.text().catch(() => '');
        pendingError = { message: `فشل الطلب (HTTP ${r.status}): ${body}` };
        if (!finished) finishSoon();
        return;
      }
      const data = await r.json().catch(() => null);
      if (!finished) {
        if (data?.parts?.length) {
          pendingError = null; // turn completed successfully
          for (const part of data.parts) maybeWatchChild(part);
          let finalParts = data.parts;
          if (arReasoner) {
            try { finalParts = await arReasoner.finalizeParts(data.parts); } catch {}
          }
          send({ kind: 'final', parts: shapeParts(finalParts) });
        }
        finishSoon();
      }
    } catch (e) {
      // The HTTP read may fail while the turn is actually still executing on
      // OpenCode; verify before reporting a terminal error.
      let active = false;
      try {
        const sr = await ocJson('/session/status');
        const st = sr.data?.[sessionId];
        active = !!(st && (st.type === 'busy' || st.type === 'retry'));
      } catch {}
      if (!active && !finished) {
        pendingError = { message: String(e?.message || e) };
        finishSoon();
      }
    }
  })();
});

app.post('/api/permission', async (req, res) => {
  const { sessionId, permissionId, response } = req.body || {};
  if (!sessionId || !permissionId || !['once', 'always', 'reject'].includes(response)) {
    return res.status(400).json({ error: 'معطيات غير صحيحة' });
  }
  try {
    const r = await oc(`/session/${encodeURIComponent(sessionId)}/permissions/${encodeURIComponent(permissionId)}`, {
      method: 'POST', body: JSON.stringify({ response }),
    });
    if (!r.ok) return res.status(r.status).json({ error: await r.text() });
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: String(e?.message || e) });
  }
});

app.get('/api/permissions', async (req, res) => {
  const { sessionId } = req.query;
  try {
    const r = await fetch(`${OPENCODE}/permission`);
    if (!r.ok) return res.status(r.status).json({ error: await r.text() });
    const all = await r.json();
    const list = (Array.isArray(all) ? all : [])
      .filter((p) => !sessionId || p.sessionID === sessionId)
      .map((p) => ({ sessionId: p.sessionID || null, permissionId: p.id, permission: p.permission || p.action, patterns: p.patterns || p.resources || [], metadata: p.metadata || {} }));
    res.json({ permissions: list });
  } catch (e) {
    res.status(500).json({ error: String(e?.message || e) });
  }
});

app.get('/api/questions', async (req, res) => {
  const { sessionId } = req.query;
  try {
    const r = await fetch(`${OPENCODE}/question`);
    if (!r.ok) return res.status(r.status).json({ error: await r.text() });
    const all = await r.json();
    const list = (Array.isArray(all) ? all : [])
      .filter((q) => !sessionId || q.sessionID === sessionId)
      .map((q) => ({ sessionId: q.sessionID || null, requestId: q.id, questions: q.questions || [], tool: q.tool }));
    res.json({ questions: list });
  } catch (e) {
    res.status(500).json({ error: String(e?.message || e) });
  }
});

app.post('/api/question', async (req, res) => {
  const { requestId, answers, reject } = req.body || {};
  if (!requestId) return res.status(400).json({ error: 'requestId مطلوب' });
  try {
    const r = reject
      ? await oc(`/question/${encodeURIComponent(requestId)}/reject`, { method: 'POST', body: '{}' })
      : await oc(`/question/${encodeURIComponent(requestId)}/reply`, { method: 'POST', body: JSON.stringify({ answers: Array.isArray(answers) ? answers : [] }) });
    if (!r.ok) return res.status(r.status).json({ error: await r.text() });
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: String(e?.message || e) });
  }
});

app.post('/api/abort', async (req, res) => {
  const { sessionId } = req.body || {};
  if (!sessionId) return res.status(400).json({ error: 'sessionId مطلوب' });
  try {
    const r = await oc(`/session/${encodeURIComponent(sessionId)}/abort`, { method: 'POST' });
    res.json({ ok: r.ok });
  } catch (e) {
    res.status(500).json({ error: String(e?.message || e) });
  }
});

app.get('/token', (req, res) => {
  if (req.query.t !== TOKEN) return res.status(401).send('unauthorized');
  res.type('text/plain').send(TOKEN);
});

app.get('/', (req, res) => {
  if (req.query.t && req.query.t !== TOKEN) return res.status(401).send('unauthorized');
  res.sendFile(path.join(publicDir, 'index.html'));
});

const server = app.listen(PORT, HOST, () => {
  log(`listening on http://${HOST}:${PORT}`);
  log(`opencode upstream: ${OPENCODE}  default=${DEFAULT_MODEL.providerID}/${DEFAULT_MODEL.modelID}`);
});
// Allow very large / slow uploads without Node's 5-minute request timeout.
server.requestTimeout = 0;

export { TOKEN };
