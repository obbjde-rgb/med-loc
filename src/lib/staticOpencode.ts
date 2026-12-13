/**
 * Direct-to-OpenCode implementation of `/api/opencode/*` for the static
 * (GitHub Pages) deployment, used when med-loc's own backend (3002) is down
 * but `opencode serve` (4096) is alive — reached either directly or through
 * the standalone PNA bridge on 127.0.0.1:4098 (scripts/opencode-bridge.mjs).
 *
 * It mirrors the shapes produced by server/opencodeRuntime.ts so the existing
 * UI (models, status, sessions, streaming chat, permissions, questions,
 * server-sessions, transcripts) works unchanged. Session/settings state is
 * kept in localStorage; the real work (including native tools) runs inside
 * opencode serve itself.
 */

type FetchFn = typeof fetch;

export interface StaticOpenCodeContext {
  base: string;
  fetchFn: FetchFn;
  invalidateBase: () => void;
}

const SETTINGS_KEY = 'midad_static_opencode_settings_v1';
const SESSIONS_KEY = 'midad_static_opencode_sessions_v1';
const ALWAYS_RULES_KEY = 'midad_static_always_rules_v1';
const BASE_OVERRIDE_KEY = 'midad_opencode_base_v1';

interface StaticSettings {
  selectedModel: string;
  agent: string;
  serverUrl: string;
  requireToolApproval: boolean;
  enableWebSearch: boolean;
  enableDeepThinking: boolean;
  enableTools: boolean;
}

const DEFAULT_SETTINGS: StaticSettings = {
  selectedModel: 'big-pickle',
  agent: 'build',
  serverUrl: 'http://127.0.0.1:4096',
  requireToolApproval: true,
  enableWebSearch: true,
  enableDeepThinking: false,
  enableTools: true,
};

function readSettings(): StaticSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (raw) return { ...DEFAULT_SETTINGS, ...JSON.parse(raw) };
  } catch {
    // ignore
  }
  return { ...DEFAULT_SETTINGS };
}

function writeSettings(patch: Partial<StaticSettings>): StaticSettings {
  const next = { ...readSettings(), ...patch };
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(next));
  } catch {
    // ignore
  }
  return next;
}

interface StoredSession {
  id: string;
  title: string;
  agent: string;
  model: string;
  status: 'idle' | 'streaming' | 'error';
  messages: any[];
  todos: any[];
  createdAt: string;
  updatedAt: string;
  lastError?: string;
  remoteId?: string | null;
}

function readSessions(): StoredSession[] {
  try {
    const raw = localStorage.getItem(SESSIONS_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeSessions(sessions: StoredSession[]) {
  try {
    localStorage.setItem(SESSIONS_KEY, JSON.stringify(sessions.slice(0, 50)));
  } catch {
    // quota: trim history and retry once
    try {
      const trimmed = sessions.slice(0, 10).map((s) => ({ ...s, messages: (s.messages || []).slice(-20) }));
      localStorage.setItem(SESSIONS_KEY, JSON.stringify(trimmed));
    } catch {
      // ignore
    }
  }
}

function publicSession(s: StoredSession) {
  const { remoteId: _r, ...rest } = s as StoredSession & { remoteId?: string | null };
  return rest;
}

interface AlwaysRule {
  id: string;
  tool: string;
  scopePattern: string;
  label: string;
  createdAt: string;
}

function readAlwaysRules(): AlwaysRule[] {
  try {
    const raw = localStorage.getItem(ALWAYS_RULES_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeAlwaysRules(rules: AlwaysRule[]) {
  try {
    localStorage.setItem(ALWAYS_RULES_KEY, JSON.stringify(rules));
  } catch {
    // ignore
  }
}

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  });
}

async function readJsonBody(init?: RequestInit): Promise<any> {
  if (!init?.body) return {};
  if (typeof init.body === 'string') {
    try {
      return JSON.parse(init.body);
    } catch {
      return {};
    }
  }
  return {};
}

function uuid(): string {
  try {
    return crypto.randomUUID();
  } catch {
    return `id-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  }
}

const isGeminiModel = (m?: string | null) => String(m || '').toLowerCase().includes('gemini');

let providerCache: { at: number; data: any } | null = null;

async function fetchProviders(ctx: StaticOpenCodeContext, force = false): Promise<any> {
  if (!force && providerCache && Date.now() - providerCache.at < 60000) return providerCache.data;
  const resp = await ctx.fetchFn(`${ctx.base}/provider`, { signal: AbortSignal.timeout(12000) });
  if (!resp.ok) throw new Error(`HTTP ${resp.status} from /provider`);
  const data = await resp.json();
  providerCache = { at: Date.now(), data };
  return data;
}

function mapModels(data: any): { models: any[]; excludedGeminiCount: number } {
  const collected = new Map<string, any>();
  let excluded = 0;
  const all = Array.isArray(data?.all) ? data.all : [];
  const priority = ['opencode', 'freemodel'];
  const ordered = [
    ...all.filter((p: any) => p.id && priority.includes(p.id)),
    ...all.filter((p: any) => !p.id || !priority.includes(p.id)),
  ];
  for (const prov of ordered) {
    const provId = prov.id || 'opencode';
    for (const [key, val] of Object.entries<any>(prov.models || {})) {
      const id = val.id || key;
      if (isGeminiModel(id) || isGeminiModel(val.name) || isGeminiModel(provId)) {
        excluded += 1;
        continue;
      }
      const free =
        provId === 'opencode' || provId === 'freemodel' || (val.cost?.input ?? 1) === 0 || String(key).endsWith('-free');
      collected.set(id, {
        id,
        name: val.name || key,
        provider: provId,
        contextLength: val.limit?.context,
        free,
        reasoning: val.reasoning,
        source: 'live-local-4096',
      });
    }
  }
  const models = Array.from(collected.values()).sort((a, b) => {
    const aScore = (a.provider === 'opencode' ? 4 : 0) + (a.free ? 2 : 0);
    const bScore = (b.provider === 'opencode' ? 4 : 0) + (b.free ? 2 : 0);
    return bScore - aScore;
  });
  return { models, excludedGeminiCount: excluded };
}

function platformSessionIdForRemote(remoteId: string): string {
  const found = readSessions().find((s) => s.remoteId === remoteId);
  return found ? found.id : remoteId;
}

function permissionRulesFor(settings: StaticSettings): Array<{ permission: string; pattern: string; action: string }> {
  const alwaysRules = readAlwaysRules();
  if (!settings.requireToolApproval) {
    return [
      { permission: 'bash', pattern: '*', action: 'allow' },
      { permission: 'edit', pattern: '*', action: 'allow' },
      { permission: 'webfetch', pattern: '*', action: 'allow' },
    ];
  }
  return [
    { permission: 'bash', pattern: '*', action: 'ask' },
    { permission: 'edit', pattern: '*', action: 'ask' },
    { permission: 'external_directory', pattern: '*', action: 'ask' },
    { permission: 'webfetch', pattern: '*', action: 'ask' },
    ...alwaysRules.map((r) => ({
      permission: r.tool === 'write' || r.tool === 'multi_edit' ? 'edit' : r.tool,
      pattern: r.scopePattern || '*',
      action: 'allow' as const,
    })),
  ];
}

async function ensureRemoteSession(ctx: StaticOpenCodeContext, session: StoredSession): Promise<string | null> {
  if (session.remoteId) {
    const probe = await ctx.fetchFn(`${ctx.base}/session/${encodeURIComponent(session.remoteId)}`, {
      signal: AbortSignal.timeout(5000),
    }).catch(() => null);
    if (probe && probe.ok) return session.remoteId;
    session.remoteId = null;
  }
  const settings = readSettings();
  const resp = await ctx.fetchFn(`${ctx.base}/session`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title: session.title || undefined, permission: permissionRulesFor(settings) }),
    signal: AbortSignal.timeout(10000),
  }).catch(() => null);
  if (!resp || !resp.ok) return null;
  const created = (await resp.json().catch(() => null)) as { id?: string } | null;
  if (!created?.id) return null;
  session.remoteId = created.id;
  return created.id;
}

function mapToolPart(p: any, prev?: { startedAt?: string; startedMs?: number }): any {
  const st = p?.state?.status;
  const mappedStatus = st === 'completed' ? 'completed' : st === 'error' ? 'error' : 'running';
  const rawOutput = p?.state?.output ?? p?.state?.error ?? p?.state?.metadata?.output;
  const rawName = String(p?.tool || 'tool').replace(/^midad_tools_/, '');
  const startedMs = prev?.startedMs || (typeof p?.time?.start === 'number' ? p.time.start : Date.now());
  const finished =
    mappedStatus === 'completed' || mappedStatus === 'error'
      ? new Date(typeof p?.time?.end === 'number' ? p.time.end : Date.now()).toISOString()
      : undefined;
  return {
    id: String(p?.id || uuid()),
    tool: rawName,
    label: p?.state?.title ? `${rawName}: ${p.state.title}` : rawName,
    status: mappedStatus,
    input: p?.state?.input || {},
    output: rawOutput !== undefined && rawOutput !== null ? String(rawOutput) : undefined,
    startedAt: prev?.startedAt || new Date(startedMs).toISOString(),
    finishedAt: finished,
    durationMs: finished ? Math.max(0, (typeof p?.time?.end === 'number' ? p.time.end : Date.now()) - startedMs) : undefined,
  };
}

function messagesFromRemote(rawList: any): any[] {
  const list = Array.isArray(rawList) ? rawList : Array.isArray(rawList?.messages) ? rawList.messages : [];
  return list.map((entry: any) => {
    const info = entry?.info || entry || {};
    const role = info.role === 'user' ? 'user' : info.role === 'assistant' ? 'assistant' : 'system';
    const parts = Array.isArray(entry?.parts) ? entry.parts : [];
    const content = parts.filter((p: any) => p?.type === 'text').map((p: any) => String(p.text || '')).join('\n');
    const thinking = parts
      .filter((p: any) => p?.type === 'reasoning')
      .map((p: any) => String(p.text || p.thinking || ''))
      .join('\n');
    const toolParts = parts.filter((p: any) => p?.type === 'tool').map((p: any) => mapToolPart(p));
    return {
      id: String(info.id || entry?.id || uuid()),
      role,
      content,
      thinking: thinking || undefined,
      model: info.modelID ? String(info.modelID) : undefined,
      agent: info.agent || undefined,
      parts: toolParts.length ? toolParts : undefined,
      createdAt: info.time?.created ? new Date(info.time.created).toISOString() : new Date().toISOString(),
    };
  });
}

async function syncSessionFromRemote(ctx: StaticOpenCodeContext, session: StoredSession): Promise<StoredSession> {
  if (!session.remoteId) return session;
  const resp = await ctx.fetchFn(`${ctx.base}/session/${encodeURIComponent(session.remoteId)}/message`, {
    signal: AbortSignal.timeout(12000),
  }).catch(() => null);
  if (!resp || !resp.ok) return session;
  const raw = await resp.json().catch(() => []);
  const messages = messagesFromRemote(raw);
  if (messages.length) {
    session.messages = messages;
    session.updatedAt = new Date().toISOString();
  }
  return session;
}

function mapUpstreamPermission(raw: any): any {
  const tool = String(raw?.permission || raw?.type || 'bash');
  const patterns: string[] = Array.isArray(raw?.patterns) ? raw.patterns.map((x: unknown) => String(x)) : raw?.pattern ? [String(raw.pattern)] : [];
  const always: string[] = Array.isArray(raw?.always) ? raw.always.map((x: unknown) => String(x)) : [];
  const commandOrPath =
    patterns[0] || String(raw?.metadata?.command || raw?.metadata?.filepath || raw?.title || tool);
  const remoteSessionId = String(raw?.sessionID || '');
  return {
    id: String(raw?.id || ''),
    sessionId: remoteSessionId ? platformSessionIdForRemote(remoteSessionId) : '',
    tool,
    title: String(raw?.title || `موافقة مطلوبة (${tool})`),
    detail: String(raw?.message || raw?.metadata?.description || raw?.title || `يطلب الوكيل إذنك لتشغيل الأداة ${tool}.`),
    commandOrPath,
    pattern: always[0] || patterns[0] || commandOrPath,
    status: 'pending',
    source: 'external-4096',
    createdAt: new Date().toISOString(),
    __remoteSessionId: remoteSessionId,
  };
}

async function fetchUpstreamPermissions(ctx: StaticOpenCodeContext): Promise<any[]> {
  const resp = await ctx.fetchFn(`${ctx.base}/permission`, { signal: AbortSignal.timeout(8000) }).catch(() => null);
  if (!resp || !resp.ok) return [];
  const raw = await resp.json().catch(() => []);
  const list = Array.isArray(raw) ? raw : [];
  return list.map(mapUpstreamPermission).filter((p) => p.id);
}

async function fetchUpstreamQuestions(ctx: StaticOpenCodeContext): Promise<any[]> {
  const resp = await ctx.fetchFn(`${ctx.base}/question`, { signal: AbortSignal.timeout(8000) }).catch(() => null);
  if (!resp || !resp.ok) return [];
  const raw = await resp.json().catch(() => []);
  const list = Array.isArray(raw) ? raw : [];
  return list.map((q: any) => ({
    id: String(q?.id || ''),
    sessionID: q?.sessionID ? platformSessionIdForRemote(String(q.sessionID)) : '',
    questions: Array.isArray(q?.questions) ? q.questions : [],
    tool: q?.tool && typeof q.tool === 'object' ? q.tool : undefined,
    status: 'pending',
    createdAt: new Date().toISOString(),
    source: 'external-4096',
    __remoteSessionId: String(q?.sessionID || ''),
  })).filter((q) => q.id);
}

function stripInternal(obj: any): any {
  if (!obj || typeof obj !== 'object') return obj;
  const { __remoteSessionId: _x, ...rest } = obj;
  return rest;
}

async function forwardPermissionReply(ctx: StaticOpenCodeContext, remoteSessionId: string, permId: string, reply: string) {
  const attempts: Array<[string, any]> = [
    [`/api/session/${encodeURIComponent(remoteSessionId)}/permission/${encodeURIComponent(permId)}/reply`, { reply }],
    [`/permission/${encodeURIComponent(permId)}/reply`, { response: reply }],
    [`/session/${encodeURIComponent(remoteSessionId)}/permissions/${encodeURIComponent(permId)}`, { response: reply }],
  ];
  for (const [path, body] of attempts) {
    const resp = await ctx.fetchFn(`${ctx.base}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(8000),
    }).catch(() => null);
    if (resp && resp.ok) return true;
  }
  return false;
}

/** Splits embedded <think>…</think> sections out of a text delta stream. */
class ThinkSplitter {
  private buf = '';
  private inThink = false;
  push(delta: string): { text: string; thinking: string } {
    this.buf += delta;
    let text = '';
    let thinking = '';
    for (;;) {
      const open = '<think>';
      const close = '</think>';
      const marker = this.inThink ? close : open;
      const idx = this.buf.indexOf(marker);
      if (idx >= 0) {
        const before = this.buf.slice(0, idx);
        if (this.inThink) thinking += before;
        else text += before;
        this.buf = this.buf.slice(idx + marker.length);
        this.inThink = !this.inThink;
        continue;
      }
      // Hold back a possible partial marker at the end.
      const hold = Math.min(this.buf.length, marker.length - 1);
      const flushPart = this.buf.slice(0, this.buf.length - hold);
      if (this.inThink) thinking += flushPart;
      else text += flushPart;
      this.buf = this.buf.slice(this.buf.length - hold);
      break;
    }
    return { text, thinking };
  }
  flush(): { text: string; thinking: string } {
    const rest = this.buf;
    this.buf = '';
    return this.inThink ? { text: '', thinking: rest } : { text: rest, thinking: '' };
  }
}

function friendlyUpstreamError(raw: string): string {
  const s = String(raw || '');
  if (/free usage limit|usage limit reached|subscribe to opencode go/i.test(s)) {
    return 'تم استهلاك الحد المجاني لنموذج OpenCode («big-pickle»). Free usage limit reached — اختر نموذجاً آخر متاحاً أو اشترك في OpenCode Go (https://opencode.ai/go) لمواصلة الاستخدام.';
  }
  if (/rate limit|too many requests|\b429\b/i.test(s)) return 'تجاوز النموذج حدّ المعدل مؤقتاً (429). أعد المحاولة بعد لحظات أو اختر نموذجاً آخر.';
  if (/fetch failed|econnreset|socket hang up|network|terminated/i.test(s)) return 'انقطع الاتصال بالنموذج قبل اكتمال الرد. أعد المحاولة.';
  if (/^aborted$|messageaborted/i.test(s.trim())) return 'تم إيقاف الطلب قبل اكتماله. أعد المحاولة.';
  if (/providermodelnotfound|model not found/i.test(s)) return 'النموذج المحدد غير متاح على خادم OpenCode. اختر نموذجاً آخر من القائمة.';
  return s || 'تعذّر إكمال الطلب عبر النموذج.';
}

/**
 * Streams one OpenCode turn and translates upstream /event + message POST
 * into the med-loc SSE protocol the frontend already speaks.
 */
function buildStreamResponse(
  ctx: StaticOpenCodeContext,
  body: any,
  clientSignal?: AbortSignal | null,
): Response {
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  let controllerRef: ReadableStreamDefaultController | null = null;
  let settled = false;
  let eventAbort: AbortController | null = null;
  let heartbeat: ReturnType<typeof setInterval> | null = null;

  const stream = new ReadableStream({
    start(controller) {
      controllerRef = controller;
    },
    cancel() {
      settled = true;
      try { eventAbort?.abort(); } catch { /* ignore */ }
      if (heartbeat) clearInterval(heartbeat);
    },
  });

  const send = (event: string, data: unknown) => {
    if (settled || !controllerRef) return;
    try {
      controllerRef.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
    } catch {
      // stream closed by reader
    }
  };

  const closeStream = () => {
    if (heartbeat) clearInterval(heartbeat);
    try { eventAbort?.abort(); } catch { /* ignore */ }
    try { controllerRef?.close(); } catch { /* ignore */ }
  };

  void (async () => {
    const settings = readSettings();
    const selectedModelRaw = String(body?.model || settings.selectedModel || 'big-pickle');
    if (isGeminiModel(selectedModelRaw)) {
      send('error', { type: 'error', status: 400, message: 'تم رفض الطلب: نماذج Gemini محظورة نهائياً ولا يُسمح باستخدامها أو التحويل إليها.' });
      send('done', { type: 'done', sessionId: String(body?.sessionId || ''), error: 'gemini_forbidden' });
      settled = true;
      closeStream();
      return;
    }
    const agent = String(body?.agent || settings.agent || 'build');
    writeSettings({ selectedModel: selectedModelRaw, agent });

    const sessions = readSessions();
    let session = body?.sessionId ? sessions.find((s) => s.id === String(body.sessionId)) : undefined;
    if (!session) {
      session = {
        id: body?.sessionId ? String(body.sessionId) : uuid(),
        title: '',
        agent,
        model: selectedModelRaw,
        status: 'streaming',
        messages: [],
        todos: [],
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        remoteId: null,
      };
      sessions.unshift(session);
    }
    session.agent = agent as any;
    session.model = selectedModelRaw;
    session.status = 'streaming';
    session.lastError = undefined;

    const messages: Array<{ role: string; content: string }> = Array.isArray(body?.messages) ? body.messages : [];
    const lastUserMsg = [...messages].reverse().find((m) => m.role === 'user');
    const lastUserText = String(lastUserMsg?.content || '');
    if (lastUserMsg) {
      session.messages.push({
        id: uuid(),
        role: 'user',
        content: lastUserText,
        model: selectedModelRaw,
        agent,
        createdAt: new Date().toISOString(),
      });
      if (session.messages.length === 1) session.title = lastUserText.slice(0, 48);
    }
    const assistantMsg: any = {
      id: uuid(),
      role: 'assistant',
      content: '',
      thinking: '',
      model: selectedModelRaw,
      agent,
      parts: [],
      createdAt: new Date().toISOString(),
    };
    session.messages.push(assistantMsg);
    writeSessions(sessions);

    let lastPersist = Date.now();
    const persist = (force = false) => {
      const now = Date.now();
      if (!force && now - lastPersist < 800) return;
      lastPersist = now;
      session!.updatedAt = new Date().toISOString();
      writeSessions(readSessions().map((s) => (s.id === session!.id ? session! : s)));
    };

    send('meta', { type: 'meta', sessionId: session.id, serverUrl: settings.serverUrl, mode: 'external-serve', agent, model: selectedModelRaw });
    send('step', { type: 'step', step: 0, label: 'Thought: أفهم طلبك وأحلل المطلوب...' });
    heartbeat = setInterval(() => send('ping', { type: 'ping', ts: Date.now() }), 10000);

    const finalizeSuccess = () => {
      if (settled) return;
      settled = true;
      const flushed = splitter.flush();
      if (flushed.thinking) {
        assistantMsg.thinking = (assistantMsg.thinking || '') + flushed.thinking;
        send('thinkingDelta', { type: 'thinkingDelta', text: flushed.thinking });
      }
      if (flushed.text) {
        assistantMsg.content += flushed.text;
        send('text', { type: 'text', text: flushed.text });
      }
      session!.status = 'idle';
      session!.updatedAt = new Date().toISOString();
      persist(true);
      send('done', { type: 'done', sessionId: session!.id, message: assistantMsg, todos: [] });
      closeStream();
    };

    const finalizeError = (raw: string, status = 502) => {
      if (settled) return;
      settled = true;
      const msgText = friendlyUpstreamError(raw);
      session!.status = 'error';
      session!.lastError = msgText;
      if (!String(assistantMsg.content || '').trim()) assistantMsg.content = msgText;
      persist(true);
      send('error', { type: 'error', status, message: msgText, model: selectedModelRaw, serverUrl: settings.serverUrl });
      send('done', { type: 'done', sessionId: session!.id, message: assistantMsg, todos: [], error: msgText });
      closeStream();
    };

    const remoteId = await ensureRemoteSession(ctx, session).catch(() => null);
    if (!remoteId) {
      finalizeError(`تعذّر إنشاء جلسة على خادم OpenCode المحلي (${settings.serverUrl}). تأكد أن opencode serve يعمل على 4096.`);
      return;
    }
    persist(true);

    const splitter = new ThinkSplitter();
    const userMessageIds = new Set<string>();
    const assistantMessageIds = new Set<string>();
    const relatedSessionIds = new Set<string>([remoteId]);
    const partsSeen = new Map<string, { textLen: number; thinkLen: number; startedAt: string; startedMs: number }>();
    let stepCounter = 0;

    const abortController = new AbortController();
    const onClientAbort = () => {
      try { abortController.abort(); } catch { /* ignore */ }
      void ctx.fetchFn(`${ctx.base}/session/${encodeURIComponent(remoteId)}/abort`, { method: 'POST', signal: AbortSignal.timeout(3000) }).catch(() => null);
      if (!settled) {
        session!.status = 'idle';
        persist(true);
        settled = true;
        closeStream();
      }
    };
    if (clientSignal) {
      if (clientSignal.aborted) onClientAbort();
      else clientSignal.addEventListener('abort', onClientAbort, { once: true });
    }

    eventAbort = new AbortController();
    const pump = (async () => {
      let retryDelay = 500;
      while (!settled && !eventAbort!.signal.aborted) {
        try {
          const evResp = await ctx.fetchFn(`${ctx.base}/event`, {
            headers: { Accept: 'text/event-stream' },
            signal: eventAbort!.signal,
          });
          if (!evResp.ok || !evResp.body) {
            await new Promise((r) => setTimeout(r, retryDelay));
            retryDelay = Math.min(retryDelay * 2, 5000);
            continue;
          }
          const reader = evResp.body.getReader();
          let buf = '';
          while (!settled) {
            const { value, done } = await reader.read();
            if (done) break;
            buf += decoder.decode(value, { stream: true });
            const blocks = buf.split(/\r?\n\r?\n/);
            buf = blocks.pop() || '';
            for (const blk of blocks) {
              const lines = blk.split(/\r?\n/);
              let evType = 'message';
              const dataLines: string[] = [];
              for (const l of lines) {
                if (l.startsWith('event:')) evType = l.slice(6).trim();
                else if (l.startsWith('data:')) dataLines.push(l.slice(5).trim());
              }
              if (!dataLines.length) continue;
              let ev: any;
              try {
                ev = JSON.parse(dataLines.join('\n'));
              } catch {
                continue;
              }
              const kind = String(ev?.type || evType);
              const props = ev?.properties || ev || {};
              const sid = props.sessionID || props.part?.sessionID || props.info?.sessionID;
              if (sid && !relatedSessionIds.has(String(sid))) {
                const parent = props.parentID || props.info?.parentID || props.parentSessionID;
                if (parent && relatedSessionIds.has(String(parent))) relatedSessionIds.add(String(sid));
                else continue;
              }
              if (sid) relatedSessionIds.add(String(sid));

              if (kind === 'session.error') {
                const er = props.error || props;
                const em = String(er?.data?.message || er?.message || er?.name || 'خطأ من خادم OpenCode');
                if (/^aborted$|messageaborted/i.test(em.trim()) && !abortController.signal.aborted) {
                  if (String(assistantMsg.content || '').trim() || String(assistantMsg.thinking || '').trim()) finalizeSuccess();
                  else finalizeError('تم إيقاف الطلب قبل اكتماله من جانب النموذج. أعد المحاولة.');
                } else {
                  finalizeError(em);
                }
              } else if (kind === 'session.idle') {
                setTimeout(() => { if (!settled) finalizeSuccess(); }, 1500);
              } else if (kind === 'session.status') {
                const st = props.status || props;
                if (String(st?.type || '') === 'retry') {
                  const msg = String(st?.message || '');
                  const next = typeof st?.next === 'number' ? st.next : 0;
                  const waitSec = next > Date.now() ? Math.ceil((next - Date.now()) / 1000) : 0;
                  if (/free usage|usage limit|subscribe|quota|rate limit|too many requests/i.test(msg) || waitSec > 90) {
                    void ctx.fetchFn(`${ctx.base}/session/${encodeURIComponent(remoteId)}/abort`, { method: 'POST', signal: AbortSignal.timeout(3000) }).catch(() => null);
                    session!.remoteId = null;
                    finalizeError(msg || 'تم الوصول لحد الاستخدام.');
                  }
                }
              } else if (kind === 'message.updated' && props.info?.id) {
                if (props.info.role === 'user') userMessageIds.add(String(props.info.id));
                else if (props.info.role === 'assistant') assistantMessageIds.add(String(props.info.id));
              } else if (kind === 'question.asked') {
                const qid = String(props.id || '');
                if (qid) {
                  const question: any = {
                    id: qid,
                    sessionID: session!.id,
                    questions: Array.isArray(props.questions) ? props.questions : [],
                    tool: props.tool && typeof props.tool === 'object' ? props.tool : undefined,
                    status: 'pending',
                    createdAt: new Date().toISOString(),
                    source: 'external-4096',
                  };
                  send('question', { type: 'question', question });
                }
              } else if (kind === 'permission.updated' || kind === 'permission.asked') {
                const perm = mapUpstreamPermission({ ...props, sessionID: props.sessionID || remoteId });
                perm.sessionId = session!.id;
                if (!settings.requireToolApproval) {
                  void forwardPermissionReply(ctx, remoteId, perm.id, 'once');
                  continue;
                }
                const rule = readAlwaysRules().find(
                  (r) => (r.tool === perm.tool || (r.tool === 'write' && perm.tool === 'edit')) &&
                    (r.scopePattern === '*' || perm.commandOrPath.startsWith(r.scopePattern.replace(/\*$/, ''))),
                );
                if (rule) {
                  void forwardPermissionReply(ctx, remoteId, perm.id, 'always');
                  continue;
                }
                send('permission', { type: 'permission', permission: stripInternal(perm) });
              } else if (kind === 'message.part.delta') {
                const msgId = String(props.messageID || '');
                if (!msgId || userMessageIds.has(msgId) || !assistantMessageIds.has(msgId)) continue;
                const pid = String(props.partID || '');
                const field = String(props.field || 'text');
                const delta = typeof props.delta === 'string' ? props.delta : '';
                if (!delta) continue;
                const seen = partsSeen.get(pid) || { textLen: 0, thinkLen: 0, startedAt: new Date().toISOString(), startedMs: Date.now() };
                if (seen.thinkLen === 0 && seen.textLen === 0) partsSeen.set(pid, seen);
                if (field === 'reasoning' || field === 'thinking') {
                  seen.thinkLen += delta.length;
                  assistantMsg.thinking = (assistantMsg.thinking || '') + delta;
                  send('thinkingDelta', { type: 'thinkingDelta', text: delta });
                } else if (field === 'text') {
                  seen.textLen += delta.length;
                  const split = splitter.push(delta);
                  if (split.thinking) {
                    assistantMsg.thinking = (assistantMsg.thinking || '') + split.thinking;
                    send('thinkingDelta', { type: 'thinkingDelta', text: split.thinking });
                  }
                  if (split.text) {
                    assistantMsg.content += split.text;
                    send('text', { type: 'text', text: split.text });
                  }
                }
                persist();
              } else if (kind === 'message.part.updated' && props.part) {
                const p = props.part;
                const msgId = String(p.messageID || props.messageID || '');
                if (!msgId || userMessageIds.has(msgId) || !assistantMessageIds.has(msgId)) continue;
                const pid = String(p.id || uuid());
                const prev = partsSeen.get(pid) || { textLen: 0, thinkLen: 0, startedAt: new Date().toISOString(), startedMs: Date.now() };
                partsSeen.set(pid, prev);
                if (p.type === 'step-start') {
                  stepCounter += 1;
                  send('step', { type: 'step', step: stepCounter, label: `جولة تنفيذ الوكيل (${stepCounter}) · ${selectedModelRaw}` });
                } else if (p.type === 'reasoning') {
                  const full = String(p.text || p.thinking || '');
                  if (full.length > prev.thinkLen) {
                    const delta = full.slice(prev.thinkLen);
                    prev.thinkLen = full.length;
                    assistantMsg.thinking = (assistantMsg.thinking || '') + delta;
                    send('thinkingDelta', { type: 'thinkingDelta', text: delta });
                    persist();
                  }
                } else if (p.type === 'tool' && p.tool) {
                  const toolPart = mapToolPart(p, prev);
                  const existingIdx = (assistantMsg.parts || []).findIndex((x: any) => x.id === toolPart.id);
                  if (existingIdx >= 0) assistantMsg.parts[existingIdx] = toolPart;
                  else assistantMsg.parts.push(toolPart);
                  send('event', { type: 'event', part: toolPart, todos: [] });
                  persist(true);
                } else if (p.type === 'text' && typeof p.text === 'string') {
                  if (p.text.length > prev.textLen) {
                    const delta = p.text.slice(prev.textLen);
                    prev.textLen = p.text.length;
                    const split = splitter.push(delta);
                    if (split.thinking) {
                      assistantMsg.thinking = (assistantMsg.thinking || '') + split.thinking;
                      send('thinkingDelta', { type: 'thinkingDelta', text: split.thinking });
                    }
                    if (split.text) {
                      assistantMsg.content += split.text;
                      send('text', { type: 'text', text: split.text });
                    }
                    persist();
                  }
                }
              }
            }
          }
        } catch {
          // stream ended / aborted; retry while turn is live
        }
        if (settled || eventAbort!.signal.aborted) break;
        await new Promise((r) => setTimeout(r, retryDelay));
        retryDelay = Math.min(retryDelay * 2, 5000);
      }
    })();
    void pump;

    const userWantsArabic = /[؀-ۿ]/.test(lastUserText);
    const systemPrompt = [
      `أنت وكيل «مداد الرحمن» المتقدم في بيئة OpenCode المحلية (الوكيل: ${agent} | النموذج: ${selectedModelRaw}).`,
      'أجب باللغة العربية الفصحى الواضحة وبأسلوب هندسي احترافي.',
      body?.enableDeepThinking ? 'فعّل التفكير التحليلي العميق واشرح خطوات التحقق والمنطق قبل النتيجة النهائية.' : '',
      userWantsArabic
        ? 'قاعدة لغوية ثابتة وملزمة (أولوية عليا): لغة المستخدم عربية. يجب أن يكون كل مخرجاتك بالعربية الفصحى الواضحة فقط، ويشمل ذلك التفكير العميق والاستدلال الداخلي وخطوات التحليل والتخطيط وملخصات الأدوات والأحداث والحالات ورسائل التقدم والملاحظات. ممنوع كتابة التفكير أو التحليل بالإنجليزية في السياق العربي. الاستثناء الحرفي فقط لأسماء الملفات/المسارات/الأوامر/المعرفات/رموز الكود كما هي.'
        : '',
      body?.enableTools !== false
        ? 'لديك وصول فعلي ومباشر إلى أدوات OpenCode المحلية: قراءة/تعديل/بحث ملفات المشروع، git، طرفية bash، جلب الويب والبحث. استخدم الأدوات الفعلية ولا تخمّن محتوى الملفات أبداً.'
        : '',
    ].filter(Boolean).join(' ');

    const slashIdx = selectedModelRaw.indexOf('/');
    const providerID = slashIdx > 0 ? selectedModelRaw.slice(0, slashIdx) : 'opencode';
    const modelID = slashIdx > 0 ? selectedModelRaw.slice(slashIdx + 1) : selectedModelRaw;

    const msgBody: Record<string, unknown> = {
      model: { providerID, modelID },
      agent,
      system: systemPrompt,
      parts: [{ type: 'text', text: lastUserText }],
    };
    if (body?.enableTools === false) {
      msgBody.tools = { bash: false, read: false, write: false, edit: false, glob: false, grep: false, list: false, webfetch: false, websearch: false };
    } else if (body?.enableWebSearch) {
      msgBody.tools = { webfetch: true, websearch: true };
    }

    await new Promise((r) => setTimeout(r, 120));
    send('step', { type: 'step', step: 1, label: `تشغيل الوكيل عبر ${settings.serverUrl}` });

    let msgResp: Response | null = null;
    try {
      msgResp = await ctx.fetchFn(`${ctx.base}/session/${encodeURIComponent(remoteId)}/message`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(msgBody),
        signal: abortController.signal,
      });
    } catch (e) {
      if (settled) return;
      if (abortController.signal.aborted) return;
      try {
        await new Promise((r) => setTimeout(r, 800));
        if (settled) return;
        msgResp = await ctx.fetchFn(`${ctx.base}/session/${encodeURIComponent(remoteId)}/message`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(msgBody),
          signal: abortController.signal,
        });
      } catch (e2) {
        if (settled || abortController.signal.aborted) return;
        session!.remoteId = null;
        finalizeError(e2 instanceof Error ? e2.message : String(e2));
        return;
      }
    }
    if (settled || !msgResp) return;
    if (!msgResp.ok) {
      const errBody = await msgResp.text().catch(() => '');
      let parsedMsg = errBody;
      try {
        const j = JSON.parse(errBody);
        parsedMsg = j?.error?.message || j?.error || j?.message || errBody;
      } catch {
        // raw
      }
      finalizeError(String(parsedMsg || msgResp.statusText || `HTTP ${msgResp.status}`), msgResp.status);
      return;
    }
    const data: any = await msgResp.json().catch(() => null);
    if (settled) return;
    if (data?.info?.error) {
      const errMsg = String(data.info.error.data?.message || data.info.error.message || data.info.error.name || 'خطأ من خادم OpenCode المحلي');
      const isAbort = /^aborted$|messageaborted/i.test(errMsg.trim());
      if (!(isAbort && (String(assistantMsg.content || '').trim() || String(assistantMsg.thinking || '').trim()))) {
        finalizeError(errMsg, 500);
        return;
      }
    }
    // Append any final text that streaming may have missed (suffix diff).
    const finalParts: any[] = Array.isArray(data?.parts) ? data.parts : [];
    const finalText = finalParts.filter((p) => p?.type === 'text').map((p) => String(p.text || '')).join('');
    if (finalText && finalText.length > String(assistantMsg.content || '').length) {
      const current = String(assistantMsg.content || '');
      if (finalText.startsWith(current)) {
        const extra = finalText.slice(current.length);
        if (extra) {
          const split = splitter.push(extra);
          if (split.thinking) {
            assistantMsg.thinking = (assistantMsg.thinking || '') + split.thinking;
            send('thinkingDelta', { type: 'thinkingDelta', text: split.thinking });
          }
          if (split.text) {
            assistantMsg.content += split.text;
            send('text', { type: 'text', text: split.text });
          }
        }
      }
    }
    await new Promise((r) => setTimeout(r, 80));
    finalizeSuccess();
  })().catch((err) => {
    if (!settled) {
      send('error', { type: 'error', status: 500, message: err instanceof Error ? err.message : 'فشل البث.' });
      settled = true;
      closeStream();
    }
  });

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
    },
  });
}

export async function handleStaticOpenCode(
  rawPath: string,
  init: RequestInit | undefined,
  ctx: StaticOpenCodeContext,
): Promise<Response | null> {
  const url = new URL(rawPath, 'http://static.local');
  const clean = url.pathname;
  const method = (init?.method || 'GET').toUpperCase();
  const settings = readSettings();

  try {
    if (clean === '/api/opencode/status' && method === 'GET') {
      let modelsCount = 0;
      let modelsSource = 'offline';
      try {
        const data = await fetchProviders(ctx);
        const mapped = mapModels(data);
        modelsCount = mapped.models.length;
        modelsSource = 'live-local-4096';
      } catch {
        // keep zero counts; status still reports alive via discovered base
      }
      const perms = await fetchUpstreamPermissions(ctx).catch(() => []);
      return jsonResponse({
        healthy: true,
        port: 0,
        mode: 'external-serve',
        localServerUrl: settings.serverUrl,
        configuredServerUrl: settings.serverUrl,
        localServeAlive: true,
        externalCliDetected: true,
        geminiDisabled: true,
        modelsCount,
        modelsSource,
        sessionsCount: readSessions().length,
        pendingPermissionsCount: perms.length,
        pendingQuestionsCount: 0,
        settings,
      });
    }

    if (clean === '/api/opencode/models' && method === 'GET') {
      const force = url.searchParams.get('refresh') === '1' || url.searchParams.get('force') === 'true';
      const data = await fetchProviders(ctx, force);
      const mapped = mapModels(data);
      let selectedModel = settings.selectedModel;
      if (isGeminiModel(selectedModel) || !mapped.models.some((m) => m.id === selectedModel)) {
        selectedModel = mapped.models[0]?.id || 'big-pickle';
      }
      return jsonResponse({
        models: mapped.models,
        source: 'live-local-4096',
        fetchedAt: new Date().toISOString(),
        excludedGeminiCount: mapped.excludedGeminiCount,
        selectedModel,
      });
    }

    if (clean === '/api/opencode/settings' && method === 'GET') {
      return jsonResponse({ settings });
    }
    if (clean === '/api/opencode/settings' && method === 'POST') {
      const patch = await readJsonBody(init);
      if (patch?.selectedModel && isGeminiModel(String(patch.selectedModel))) {
        return jsonResponse({ error: 'تم رفض النموذج: نماذج Gemini محظورة نهائياً في هذه المنصة.' }, 400);
      }
      const updated = writeSettings(patch || {});
      return jsonResponse({ ok: true, settings: updated });
    }

    if (clean === '/api/opencode/connect-local' && method === 'POST') {
      const body = await readJsonBody(init);
      const serverUrl = String(body?.serverUrl || settings.serverUrl || 'http://127.0.0.1:4096').replace(/\/+$/, '');
      const probe = await ctx.fetchFn(`${serverUrl}/global/health`, { signal: AbortSignal.timeout(5000) }).catch(() => null);
      if (!probe || !probe.ok) {
        return jsonResponse({ ok: false, connected: false, serverUrl, mode: 'offline', error: `تعذّر الاتصال بخادم OpenCode على ${serverUrl}` }, 502);
      }
      writeSettings({ serverUrl });
      try {
        localStorage.setItem(BASE_OVERRIDE_KEY, serverUrl);
      } catch {
        // ignore
      }
      ctx.invalidateBase();
      let modelsCount = 0;
      try {
        const data = await ctx.fetchFn(`${serverUrl}/provider`, { signal: AbortSignal.timeout(8000) }).then((r) => r.json());
        modelsCount = mapModels(data).models.length;
      } catch {
        // ignore count failure
      }
      return jsonResponse({ ok: true, connected: true, serverUrl, mode: 'external-serve', modelsCount });
    }

    if (clean === '/api/opencode/sessions' && method === 'GET') {
      return jsonResponse({ sessions: readSessions().map(publicSession) });
    }

    if (clean === '/api/opencode/sessions' && method === 'POST') {
      const body = await readJsonBody(init);
      const sessions = readSessions();
      const existing = body?.sessionId ? sessions.find((s) => s.id === String(body.sessionId)) : undefined;
      if (existing) {
        if (body?.agent) existing.agent = String(body.agent);
        if (body?.model && !isGeminiModel(String(body.model))) existing.model = String(body.model);
        writeSessions(sessions.map((s) => (s.id === existing.id ? existing : s)));
        return jsonResponse({ session: publicSession(existing) });
      }
      const session: StoredSession = {
        id: body?.sessionId ? String(body.sessionId) : uuid(),
        title: '',
        agent: String(body?.agent || settings.agent || 'build'),
        model: isGeminiModel(String(body?.model || '')) ? settings.selectedModel : String(body?.model || settings.selectedModel || 'big-pickle'),
        status: 'idle',
        messages: [],
        todos: [],
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        remoteId: null,
      };
      sessions.unshift(session);
      writeSessions(sessions);
      return jsonResponse({ session: publicSession(session) });
    }

    const sessionMatch = clean.match(/^\/api\/opencode\/sessions\/([^/]+)$/);
    if (sessionMatch && method === 'GET') {
      const id = decodeURIComponent(sessionMatch[1]);
      const sessions = readSessions();
      let session = sessions.find((s) => s.id === id);
      if (!session) {
        // Adopt-by-id: treat id as remote session id if serve knows it.
        const remote = await ctx.fetchFn(`${ctx.base}/session/${encodeURIComponent(id)}`, { signal: AbortSignal.timeout(5000) }).catch(() => null);
        if (!remote || !remote.ok) return jsonResponse({ error: 'الجلسة غير موجودة.' }, 404);
        const info = await remote.json().catch(() => ({}));
        session = {
          id,
          title: String(info?.title || ''),
          agent: String(info?.agent || settings.agent || 'build'),
          model: String(info?.model?.id || settings.selectedModel || 'big-pickle'),
          status: 'idle',
          messages: [],
          todos: [],
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          remoteId: id,
        };
        sessions.unshift(session);
        writeSessions(sessions);
      }
      session = await syncSessionFromRemote(ctx, session).catch(() => session);
      writeSessions(readSessions().map((s) => (s.id === session!.id ? session! : s)));
      return jsonResponse({ session: publicSession(session!) });
    }

    if (clean === '/api/opencode/server-sessions' && method === 'GET') {
      const resp = await ctx.fetchFn(`${ctx.base}/session`, { signal: AbortSignal.timeout(6000) }).catch(() => null);
      if (!resp || !resp.ok) {
        return jsonResponse({ ok: false, status: resp?.status || 0, serverUrl: settings.serverUrl, sessions: [], error: resp ? `HTTP ${resp.status}` : 'تعذر الاتصال بالخادم' }, 502);
      }
      const raw = await resp.json().catch(() => []);
      const arr = Array.isArray(raw) ? raw : [];
      const list = arr.slice(0, 100).map((s: any) => ({
        id: String(s?.id || ''),
        title: typeof s?.title === 'string' ? s.title : undefined,
        model: s?.model?.id || s?.modelID || (typeof s?.model === 'string' ? s.model : undefined),
        updated: typeof s?.time?.updated === 'number' ? s.time.updated : undefined,
      })).filter((s) => s.id);
      return jsonResponse({ ok: true, status: 200, serverUrl: settings.serverUrl, sessions: list });
    }

    if (clean === '/api/opencode/server-sessions/adopt' && method === 'POST') {
      const body = await readJsonBody(init);
      const remoteSessionId = String(body?.remoteSessionId || '').trim();
      if (!remoteSessionId) return jsonResponse({ error: 'معرّف جلسة الخادم مطلوب.' }, 400);
      const infoResp = await ctx.fetchFn(`${ctx.base}/session/${encodeURIComponent(remoteSessionId)}`, { signal: AbortSignal.timeout(8000) }).catch(() => null);
      const info = infoResp && infoResp.ok ? await infoResp.json().catch(() => ({})) : {};
      const sessions = readSessions();
      const existing = sessions.find((s) => s.remoteId === remoteSessionId);
      const session: StoredSession = existing || {
        id: uuid(),
        title: String(info?.title || ''),
        agent: String(body?.agent || info?.agent || settings.agent || 'build'),
        model: isGeminiModel(String(body?.model || '')) ? settings.selectedModel : String(body?.model || info?.model?.id || settings.selectedModel || 'big-pickle'),
        status: 'idle',
        messages: [],
        todos: [],
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        remoteId: remoteSessionId,
      };
      if (body?.agent) session.agent = String(body.agent);
      if (body?.model && !isGeminiModel(String(body.model))) session.model = String(body.model);
      await syncSessionFromRemote(ctx, session).catch(() => undefined);
      if (!existing) sessions.unshift(session);
      writeSessions(sessions.map((s) => (s.id === session.id ? session : s)));
      return jsonResponse({ ok: true, session: publicSession(session) });
    }

    const transcriptMatch = clean.match(/^\/api\/opencode\/remote-sessions\/([^/]+)\/transcript$/);
    if (transcriptMatch && method === 'GET') {
      const remoteId = decodeURIComponent(transcriptMatch[1]);
      const [infoResp, msgResp] = await Promise.all([
        ctx.fetchFn(`${ctx.base}/session/${encodeURIComponent(remoteId)}`, { signal: AbortSignal.timeout(8000) }).catch(() => null),
        ctx.fetchFn(`${ctx.base}/session/${encodeURIComponent(remoteId)}/message`, { signal: AbortSignal.timeout(8000) }).catch(() => null),
      ]);
      const info = infoResp && infoResp.ok ? await infoResp.json().catch(() => null) : null;
      const rawMessages = msgResp && msgResp.ok ? await msgResp.json().catch(() => []) : [];
      const list = Array.isArray(rawMessages) ? rawMessages : [];
      const messages = list.map((entry: any) => {
        const inf = entry?.info || entry || {};
        const parts = Array.isArray(entry?.parts) ? entry.parts : [];
        return {
          id: String(inf.id || entry?.id || uuid()),
          role: inf.role === 'user' ? 'user' : inf.role === 'assistant' ? 'assistant' : 'system',
          parts: parts.map((p: any) => ({
            id: p?.id,
            type: p?.type,
            text: typeof p?.text === 'string' ? p.text : undefined,
            tool: p?.tool,
            status: p?.state?.status,
          })),
        };
      });
      return jsonResponse({
        sessionId: remoteId,
        agent: info?.agent ? String(info.agent) : undefined,
        title: info?.title ? String(info.title) : undefined,
        messages,
      });
    }

    if (clean === '/api/opencode/stream' && method === 'POST') {
      const body = await readJsonBody(init);
      return buildStreamResponse(ctx, body, init?.signal || null);
    }

    if (clean === '/api/opencode/permissions' && method === 'GET') {
      const perms = await fetchUpstreamPermissions(ctx).catch(() => []);
      const questions = await fetchUpstreamQuestions(ctx).catch(() => []);
      return jsonResponse({
        permissions: perms.map(stripInternal),
        questions: questions.map(stripInternal),
        alwaysRules: readAlwaysRules(),
      });
    }

    if (clean === '/api/opencode/permissions/always' && method === 'GET') {
      return jsonResponse({ ok: true, rules: readAlwaysRules() });
    }

    const alwaysDelete = clean.match(/^\/api\/opencode\/permissions\/always\/([^/]+)$/);
    if (alwaysDelete && method === 'DELETE') {
      const id = decodeURIComponent(alwaysDelete[1]);
      const rules = readAlwaysRules().filter((r) => r.id !== id);
      writeAlwaysRules(rules);
      return jsonResponse({ ok: true, removed: true, rules });
    }

    const permResolve = clean.match(/^\/api\/opencode\/permissions\/([^/]+)\/resolve$/);
    if (permResolve && method === 'POST') {
      const id = decodeURIComponent(permResolve[1]);
      const body = await readJsonBody(init);
      const decision = String(body?.decision || 'denied');
      const reply = decision === 'always' ? 'always' : decision === 'denied' ? 'reject' : 'once';
      const perms = await fetchUpstreamPermissions(ctx).catch(() => []);
      const perm = perms.find((p) => p.id === id);
      const remoteSessionId = String(perm?.__remoteSessionId || '');
      const forwarded = remoteSessionId ? await forwardPermissionReply(ctx, remoteSessionId, id, reply) : false;
      let addedRule: AlwaysRule | undefined;
      let alwaysRules = readAlwaysRules();
      if (decision === 'always' && perm) {
        addedRule = {
          id: uuid(),
          tool: String(perm.tool || 'bash'),
          scopePattern: String(perm.pattern || perm.commandOrPath || '*'),
          label: String(perm.commandOrPath || perm.tool || ''),
          createdAt: new Date().toISOString(),
        };
        alwaysRules = [...alwaysRules.filter((r) => !(r.tool === addedRule!.tool && r.scopePattern === addedRule!.scopePattern)), addedRule];
        writeAlwaysRules(alwaysRules);
      }
      return jsonResponse({
        ok: true,
        permission: perm ? { ...stripInternal(perm), status: decision === 'denied' ? 'denied' : 'approved', decision } : { id, status: decision === 'denied' ? 'denied' : 'approved' },
        autoApprovedIds: [],
        addedRule,
        alwaysRules,
        forwarded,
      });
    }

    if (clean === '/api/opencode/questions' && method === 'GET') {
      const questions = await fetchUpstreamQuestions(ctx).catch(() => []);
      return jsonResponse({ questions: questions.map(stripInternal) });
    }

    const questionReply = clean.match(/^\/api\/opencode\/questions\/([^/]+)\/(reply|reject)$/);
    if (questionReply && method === 'POST') {
      const id = decodeURIComponent(questionReply[1]);
      const action = questionReply[2];
      const body = await readJsonBody(init);
      const resp = await ctx.fetchFn(`${ctx.base}/question/${encodeURIComponent(id)}/${action}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(action === 'reply' ? { answers: body?.answers || [] } : {}),
        signal: AbortSignal.timeout(8000),
      }).catch(() => null);
      const questions = await fetchUpstreamQuestions(ctx).catch(() => []);
      return jsonResponse({
        ok: true,
        question: { id, status: action === 'reply' ? 'answered' : 'rejected' },
        forwarded: Boolean(resp && resp.ok),
        questions: questions.map(stripInternal),
      });
    }

    if (clean === '/api/opencode/events' && method === 'GET') {
      return jsonResponse({ events: [], permissions: [], questions: [], alwaysRules: readAlwaysRules() });
    }

    return null;
  } catch (err) {
    // Network failure against the discovered base: forget it and let the
    // caller fall back to offline handlers instead of hanging the UI.
    ctx.invalidateBase();
    void err;
    return null;
  }
}

export function readStaticOpenCodeBaseOverride(): string | null {
  try {
    return (localStorage.getItem(BASE_OVERRIDE_KEY) || '').trim().replace(/\/+$/, '') || null;
  } catch {
    return null;
  }
}
