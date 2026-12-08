import express from 'express';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const OPENCODE = process.env.OPENCODE_SERVER_URL || 'http://127.0.0.1:4096';
const MODEL = { providerID: 'opencode', modelID: 'big-pickle' };
const AGENT = 'build';
const PORT = Number(process.env.CHAT_PORT || 8787);
const HOST = process.env.CHAT_HOST || '0.0.0.0';
const TOKEN = process.env.CHAT_TOKEN || crypto.randomBytes(9).toString('hex');

const log = (...a) => console.log('[chatui]', ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ------------------------------------------------------------------ *
 *  Upstream OpenCode event bus (single long-lived SSE connection)
 * ------------------------------------------------------------------ */
const listeners = new Map(); // sessionID -> Set<fn>
let busConnected = false;
let resolveBusReady;
const busReady = new Promise((r) => (resolveBusReady = r));

function subscribe(sessionID, fn) {
  if (!listeners.has(sessionID)) listeners.set(sessionID, new Set());
  listeners.get(sessionID).add(fn);
  return () => listeners.get(sessionID)?.delete(fn);
}

function sessionIdOf(ev) {
  const p = ev?.properties || {};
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
        let idx;
        while ((idx = buf.indexOf('\n\n')) !== -1) {
          const raw = buf.slice(0, idx);
          buf = buf.slice(idx + 2);
          dispatchRaw(raw);
        }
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

async function createSession(title) {
  const res = await oc('/session', {
    method: 'POST',
    body: JSON.stringify({
      title: title || 'دردشة مداد الرحمن',
      agent: AGENT,
      model: { id: MODEL.modelID, providerID: MODEL.providerID, variant: 'default' },
      permission: [
        { permission: '*', pattern: '*', action: 'ask' },
        { permission: 'read', pattern: '*', action: 'allow' },
        { permission: 'grep', pattern: '*', action: 'allow' },
        { permission: 'glob', pattern: '*', action: 'allow' },
        { permission: 'list', pattern: '*', action: 'allow' },
        { permission: 'webfetch', pattern: '*', action: 'allow' },
        { permission: 'websearch', pattern: '*', action: 'allow' },
        { permission: 'todowrite', pattern: '*', action: 'allow' },
      ],
    }),
  });
  if (!res.ok) throw new Error(`create session failed HTTP ${res.status}: ${await res.text()}`);
  return res.json();
}

function shapeParts(parts) {
  const out = [];
  for (const p of parts || []) {
    if (!p) continue;
    if (p.type === 'text') out.push({ type: 'text', text: p.text || '' });
    else if (p.type === 'reasoning') out.push({ type: 'reasoning', text: p.text || '' });
    else if (p.type === 'tool')
      out.push({
        type: 'tool',
        callID: p.callID,
        id: p.id,
        tool: p.tool,
        status: p.state?.status || 'pending',
        title: p.state?.title || p.tool,
      });
  }
  return out;
}

/* ------------------------------------------------------------------ *
 *  Express app
 * ------------------------------------------------------------------ */
const app = express();
app.use(express.json({ limit: '2mb' }));

// Lightweight token gate for the API surface (protects the public tunnel)
app.use('/api', (req, res, next) => {
  const provided = req.get('x-chat-token') || req.query.t;
  if (provided === TOKEN) return next();
  res.status(401).json({ error: 'unauthorized' });
});

const publicDir = path.join(__dirname, 'public');
app.use(express.static(publicDir, { index: 'index.html' }));

app.get('/api/health', async (_req, res) => {
  let upstream = { healthy: false };
  try {
    const r = await fetch(`${OPENCODE}/global/health`);
    upstream = await r.json();
  } catch {}
  res.json({
    ok: true,
    upstream,
    model: MODEL,
    agent: AGENT,
    busConnected,
    version: '1.0.0',
  });
});

app.post('/api/session', async (req, res) => {
  try {
    const s = await createSession(req.body?.title);
    res.json({ session: s });
  } catch (e) {
    res.status(500).json({ error: String(e?.message || e) });
  }
});

app.get('/api/session/:id/messages', async (req, res) => {
  try {
    const r = await fetch(`${OPENCODE}/session/${encodeURIComponent(req.params.id)}/message`);
    if (!r.ok) return res.status(r.status).json({ error: await r.text() });
    const data = await r.json();
    const messages = (data || []).map((m) => ({
      role: m.info?.role,
      parts: shapeParts(m.parts),
    }));
    res.json({ messages });
  } catch (e) {
    res.status(500).json({ error: String(e?.message || e) });
  }
});

// Streaming chat turn (SSE)
app.post('/api/chat', async (req, res) => {
  const { sessionId, text } = req.body || {};
  if (!sessionId || typeof text !== 'string' || !text.trim()) {
    return res.status(400).json({ error: 'sessionId و text مطلوبان' });
  }

  res.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache, no-transform',
    connection: 'keep-alive',
    'x-accel-buffering': 'no',
  });
  if (typeof res.flushHeaders === 'function') res.flushHeaders();
  // send initial SSE bytes so clients/proxies don't hang waiting for headers
  try { res.write(':ok\n\n'); } catch {}

  let finished = false;
  const send = (obj) => {
    if (finished) return;
    try {
      res.write(`data: ${JSON.stringify(obj)}\n\n`);
    } catch {}
  };
  const ping = setInterval(() => {
    if (!finished) {
      try {
        res.write(': ping\n\n');
      } catch {}
    }
  }, 15000);

  let unsub = () => {};
  const pendingPermIds = new Set();
  const cleanup = () => {
    clearInterval(ping);
    clearTimeout(hardTimeout);
    unsub();
  };
  const finish = (reason) => {
    if (finished) return;
    finished = true;
    cleanup();
    try {
      res.end();
    } catch {}
  };
  const hardTimeout = setTimeout(() => {
    send({ kind: 'error', error: { message: 'انتهت المهلة بدون رد.' } });
    finish('timeout');
  }, 10 * 60 * 1000);

  unsub = subscribe(sessionId, (ev) => {
    const t = ev.type;
    const p = ev.properties || {};
    if (t === 'message.part.updated') {
      send({ kind: 'part', part: p.part });
    } else if (t === 'permission.asked' || t === 'permission.v2.asked') {
      if (p.id) pendingPermIds.add(p.id);
      send({
        kind: 'permission',
        permissionId: p.id,
        permission: p.permission || p.action,
        patterns: p.patterns || p.resources || [],
        metadata: p.metadata || {},
      });
    } else if (t === 'session.error') {
      send({ kind: 'error', error: p.error || { message: 'حدث خطأ.' } });
      finish('error');
    } else if (t === 'session.idle') {
      send({ kind: 'idle' });
      finish('idle');
    }
  });

  res.on('close', () => {
    if (!finished) {
      finished = true;
      cleanup();
      // Client went away mid-turn (closed tab / pressed stop). Reject any
      // permissions we forwarded so the upstream session isn't left blocked.
      for (const pid of pendingPermIds) {
        oc(`/session/${encodeURIComponent(sessionId)}/permissions/${encodeURIComponent(pid)}`, {
          method: 'POST',
          body: JSON.stringify({ response: 'reject' }),
        }).catch(() => {});
      }
    }
  });

  try {
    await Promise.race([busReady, sleep(4000)]);
  } catch {}

  // Fire the prompt asynchronously; turn progress is streamed via the event bus.
  // POST /message resolves only when the turn completes, so we must NOT await it.
  (async () => {
    try {
      const r = await fetch(`${OPENCODE}/session/${encodeURIComponent(sessionId)}/message`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          model: MODEL,
          agent: AGENT,
          parts: [{ type: 'text', text }],
        }),
      });
      if (!r.ok) {
        const body = await r.text().catch(() => '');
        send({ kind: 'error', error: { message: `فشل الطلب (HTTP ${r.status}): ${body}` } });
        finish('http-error');
        return;
      }
      const data = await r.json().catch(() => null);
      if (!finished && data?.parts) {
        send({ kind: 'final', parts: shapeParts(data.parts) });
        send({ kind: 'idle' });
        finish('final');
      }
    } catch (e) {
      send({ kind: 'error', error: { message: String(e?.message || e) } });
      finish('exception');
    }
  })();
});

app.post('/api/permission', async (req, res) => {
  const { sessionId, permissionId, response } = req.body || {};
  if (!sessionId || !permissionId || !['once', 'always', 'reject'].includes(response)) {
    return res.status(400).json({ error: 'معطيات غير صحيحة' });
  }
  try {
    const r = await oc(
      `/session/${encodeURIComponent(sessionId)}/permissions/${encodeURIComponent(permissionId)}`,
      { method: 'POST', body: JSON.stringify({ response }) },
    );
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

app.get('/api/config', (_req, res) => res.json({ model: MODEL, agent: AGENT }));

// The token is injected into the HTML on first load so the page can call the API.
app.get('/', (req, res, next) => {
  if (req.query.t && req.query.t !== TOKEN) return res.status(401).send('unauthorized');
  res.sendFile(path.join(publicDir, 'index.html'));
});
app.get('/token', (req, res) => {
  if (req.query.t !== TOKEN) return res.status(401).send('unauthorized');
  res.type('text/plain').send(TOKEN);
});

app.listen(PORT, HOST, () => {
  log(`listening on http://${HOST}:${PORT}`);
  log(`opencode upstream: ${OPENCODE}  model=${MODEL.providerID}/${MODEL.modelID}`);
});

export { TOKEN };
