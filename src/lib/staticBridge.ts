const GEMINI_BASE = 'https://generativelanguage.googleapis.com/v1beta';
const DEFAULT_BACKEND_CANDIDATES = [
  'http://127.0.0.1:3002',
  'http://localhost:3002',
  'http://127.0.0.1:3000',
  'http://localhost:3000',
  'http://127.0.0.1:3001',
  'http://127.0.0.1:3003',
  'http://127.0.0.1:3004',
];
const BACKEND_STORAGE_KEY = 'midad_backend_url';
const GEMINI_KEY_STORAGE = 'midad_gemini_api_key_v1';
const GEMINI_SETTINGS_STORAGE = 'midad_gemini_settings_v1';
const CHAT_LOGS_STORAGE = 'midad_static_chat_logs_v1';
const SHARED_BOARD_STORAGE = 'midad_static_shared_board_v1';

const DEFAULT_GEMINI_SETTINGS = {
  taskExecutionModel: 'gemini-flash-lite-latest',
  ttsPrimaryModel: 'gemini-3.8-flash-tts',
  ttsFallbackModel: 'gemini-3.8-flash-lite-tts',
  ttsVoice: 'Kore',
  liveChatModel: 'gemini-4-live',
  liveTranslateModel: 'gemini-4-live-translate',
  liveChatVoice: 'Zephyr',
  liveTranslateVoice: 'mirror',
};

const FALLBACK_MODELS = [
  'gemini-flash-lite-latest',
  'gemini-2.5-flash',
  'gemini-2.5-pro',
  'gemini-2.0-flash',
  'gemini-3-flash-preview',
];

const DEFAULT_VOICES = [
  { id: 'Kore', displayName: 'Kore', gender: 'FEMALE' },
  { id: 'Zephyr', displayName: 'Zephyr', gender: 'FEMALE' },
  { id: 'Puck', displayName: 'Puck', gender: 'MALE' },
  { id: 'Charon', displayName: 'Charon', gender: 'MALE' },
  { id: 'Fenrir', displayName: 'Fenrir', gender: 'MALE' },
  { id: 'Aoede', displayName: 'Aoede', gender: 'FEMALE' },
];

const originalFetch = typeof window !== 'undefined' ? window.fetch.bind(window) : null;

let backendBase: string | null = null;
let discovery: Promise<string | null> | null = null;

export function isStaticDeployment(): boolean {
  if (typeof window === 'undefined') return false;
  return /\.github\.io$/i.test(window.location.hostname);
}

function readConfiguredBackend(): string {
  try {
    return (localStorage.getItem(BACKEND_STORAGE_KEY) || '').trim().replace(/\/+$/, '');
  } catch {
    return '';
  }
}

export function getBackendBase(): string | null {
  return backendBase || readConfiguredBackend() || DEFAULT_BACKEND_CANDIDATES[0] || null;
}

export function apiAsset(path: string): string {
  if (!isStaticDeployment()) return path;
  const base = getBackendBase();
  if (!base) return path;
  return base + (path.startsWith('/') ? path : `/${path}`);
}

async function probeBackend(base: string): Promise<boolean> {
  if (!originalFetch) return false;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 1500);
  try {
    const res = await originalFetch(`${base}/api/health`, {
      method: 'GET',
      cache: 'no-store',
      signal: controller.signal,
    });
    return res.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

function discoverBackend(): Promise<string | null> {
  if (discovery) return discovery;
  discovery = (async () => {
    const configured = readConfiguredBackend();
    const candidates = configured ? [configured, ...DEFAULT_BACKEND_CANDIDATES] : DEFAULT_BACKEND_CANDIDATES;
    for (const candidate of Array.from(new Set(candidates))) {
      if (await probeBackend(candidate)) {
        backendBase = candidate;
        return candidate;
      }
    }
    return null;
  })();
  return discovery;
}

function resolveRequestUrl(input: RequestInfo | URL): string {
  if (typeof input === 'string') return input;
  if (input instanceof URL) return input.toString();
  return input.url;
}

function toApiPath(url: string): string | null {
  try {
    const parsed = new URL(url, window.location.href);
    if (parsed.origin !== window.location.origin) return null;
    if (!parsed.pathname.startsWith('/api/')) return null;
    return `${parsed.pathname}${parsed.search}`;
  } catch {
    return null;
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

const readGeminiKey = (): string => {
  try {
    return (localStorage.getItem(GEMINI_KEY_STORAGE) || '').trim();
  } catch {
    return '';
  }
};

function maskKey(key: string): string {
  const clean = key.trim();
  if (!clean) return '';
  if (clean.length <= 8) return `${clean.slice(0, 2)}••••`;
  return `${clean.slice(0, 8)}••••••${clean.slice(-4)}`;
}

const keyStatus = (key: string) =>
  key
    ? { configured: true, source: 'custom' as const, maskedKey: maskKey(key) }
    : { configured: false, source: 'none' as const, maskedKey: null };

function readGeminiSettings(): typeof DEFAULT_GEMINI_SETTINGS {
  try {
    const raw = localStorage.getItem(GEMINI_SETTINGS_STORAGE);
    if (raw) return { ...DEFAULT_GEMINI_SETTINGS, ...JSON.parse(raw) };
  } catch {
    // ignore
  }
  return { ...DEFAULT_GEMINI_SETTINGS };
}

function writeGeminiSettings(patch: Partial<typeof DEFAULT_GEMINI_SETTINGS>) {
  const next = { ...readGeminiSettings(), ...patch };
  try {
    localStorage.setItem(GEMINI_SETTINGS_STORAGE, JSON.stringify(next));
  } catch {
    // ignore
  }
  return next;
}

function toContents(messages: any[]) {
  return (Array.isArray(messages) ? messages : []).map((message) => {
    const parts: any[] = [];
    if (Array.isArray(message?.attachments)) {
      for (const attachment of message.attachments) {
        if (attachment?.dataBase64) {
          parts.push({
            inlineData: {
              mimeType: attachment.mimeType || 'application/octet-stream',
              data: attachment.dataBase64,
            },
          });
        }
      }
    }
    if (message?.content) parts.push({ text: String(message.content) });
    return {
      role: message?.role === 'assistant' ? 'model' : 'user',
      parts: parts.length ? parts : [{ text: '' }],
    };
  });
}

async function geminiFetch(
  path: string,
  apiKey: string,
  body: unknown,
  stream = false,
): Promise<Response> {
  const url = `${GEMINI_BASE}/${path}${stream ? '?alt=sse&' : '?'}key=${encodeURIComponent(apiKey)}`;
  return originalFetch!(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

async function listGeminiModels(apiKey: string): Promise<any[]> {
  const response = await originalFetch!(`${GEMINI_BASE}/models?key=${encodeURIComponent(apiKey)}`);
  if (!response.ok) return [];
  const data = await response.json().catch(() => ({}));
  return Array.isArray(data.models) ? data.models : [];
}

function classifyModel(id: string) {
  if (/tts|audio|speech/i.test(id)) return { category: 'audio', subCategory: 'text-to-speech' };
  if (/gemma|robotics/i.test(id)) return { category: 'gemma_robotics', subCategory: 'gemma' };
  if (/image|vision|embedding|live/i.test(id)) return { category: 'multimodal_other', subCategory: 'multimodal' };
  return { category: 'text', subCategory: 'language' };
}

async function handleGeminiModels(): Promise<Response> {
  const key = readGeminiKey();
  const rawModels = key ? await listGeminiModels(key) : [];
  const models = (rawModels.length ? rawModels : FALLBACK_MODELS.map((id) => ({ name: `models/${id}` })))
    .map((raw: any) => {
      const id = String(raw?.name || '').replace(/^models\//, '');
      if (!id) return null;
      const { category, subCategory } = classifyModel(id);
      return {
        id,
        rawName: String(raw?.name || `models/${id}`),
        displayName: String(raw?.displayName || id),
        description: String(raw?.description || ''),
        category,
        subCategory,
        supportedActions: Array.isArray(raw?.supportedActions) ? raw.supportedActions.map(String) : [],
        inputTokenLimit: typeof raw?.inputTokenLimit === 'number' ? raw.inputTokenLimit : undefined,
        outputTokenLimit: typeof raw?.outputTokenLimit === 'number' ? raw.outputTokenLimit : undefined,
      };
    })
    .filter(Boolean)
    .sort((a: any, b: any) => a.id.localeCompare(b.id));

  const counts = {
    total: models.length,
    audio: models.filter((m: any) => m.category === 'audio').length,
    text: models.filter((m: any) => m.category === 'text').length,
    gemma_robotics: models.filter((m: any) => m.category === 'gemma_robotics').length,
    multimodal_other: models.filter((m: any) => m.category === 'multimodal_other').length,
  };

  return jsonResponse({
    ok: true,
    models,
    voices: DEFAULT_VOICES,
    counts,
    fetchedAt: new Date().toISOString(),
    settings: readGeminiSettings(),
  });
}

async function handleGeminiSettings(init?: RequestInit): Promise<Response> {
  const key = readGeminiKey();
  if (init?.method === 'POST') {
    const patch = await readJsonBody(init);
    return jsonResponse({ ok: true, settings: writeGeminiSettings(patch) });
  }
  return jsonResponse({ ok: true, configured: Boolean(key), keyStatus: keyStatus(key), settings: readGeminiSettings() });
}

async function handleGeminiApiKey(init?: RequestInit): Promise<Response> {
  if (init?.method === 'DELETE') {
    try {
      localStorage.removeItem(GEMINI_KEY_STORAGE);
    } catch {
      // ignore
    }
    return jsonResponse({ ok: true, configured: false, keyStatus: keyStatus('') });
  }
  const body = await readJsonBody(init);
  const key = String(body?.apiKey || '').trim();
  if (!key) return jsonResponse({ ok: false, error: 'أدخل مفتاح Gemini API أولاً.' }, 400);
  const models = await listGeminiModels(key);
  if (!models.length) {
    return jsonResponse({ ok: false, error: 'تم رفض مفتاح Gemini API أو أنه غير صالح.' }, 403);
  }
  try {
    localStorage.setItem(GEMINI_KEY_STORAGE, key);
  } catch {
    // ignore
  }
  return jsonResponse({ ok: true, configured: true, keyStatus: keyStatus(key) });
}

async function handleTaskTest(init?: RequestInit): Promise<Response> {
  const key = readGeminiKey();
  const body = await readJsonBody(init);
  if (!key) return jsonResponse({ ok: false, error: 'مفتاح Gemini API غير مضبوط. أدخله من الإعدادات.' }, 401);
  const model = String(body?.model || readGeminiSettings().taskExecutionModel);
  const prompt = String(body?.prompt || 'أجب بجملة عربية قصيرة تؤكد جاهزية النموذج.');
  const response = await geminiFetch(`models/${encodeURIComponent(model)}:generateContent`, key, {
    contents: [{ role: 'user', parts: [{ text: prompt }] }],
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    return jsonResponse({ ok: false, error: data?.error?.message || 'فشل اختبار النموذج.' }, response.status);
  }
  const text = (data?.candidates?.[0]?.content?.parts || []).map((p: any) => p?.text || '').join('');
  return jsonResponse({ ok: true, model, text });
}

function sseFrame(event: string, data: unknown): string {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

async function handleToolsChatStream(init?: RequestInit): Promise<Response> {
  const key = readGeminiKey();
  if (!key) {
    return jsonResponse({ error: 'مفتاح Gemini API غير مضبوط. أدخله من إعدادات Gemini داخل المنصة.' }, 401);
  }
  const body = await readJsonBody(init);
  const requestId = `static-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const startedAt = Date.now();
  const settings = readGeminiSettings();
  const model = String(body?.model || settings.taskExecutionModel);
  const contents = toContents(body?.messages);
  const config: any = {};
  if (body?.systemInstruction) {
    config.systemInstruction = { parts: [{ text: String(body.systemInstruction) }] };
  }
  if (body?.thinkingLevel && String(body.thinkingLevel).toLowerCase() !== 'none') {
    config.thinkingConfig = { thinkingLevel: String(body.thinkingLevel).toUpperCase() };
  }
  if (body?.enabledTools?.googleSearch) {
    config.tools = [{ googleSearch: {} }];
  }
  const payload: any = { contents };
  if (Object.keys(config).length) payload.generationConfig = config;

  const response = await geminiFetch(`models/${encodeURIComponent(model)}:streamGenerateContent`, key, payload, true);
  if (!response.ok) {
    const text = await response.text().catch(() => '');
    let message = text;
    try {
      message = JSON.parse(text)?.error?.message || text;
    } catch {
      // keep text
    }
    return jsonResponse({ error: message || `Gemini error ${response.status}` }, response.status);
  }

  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  const reader = response.body?.getReader();
  if (!reader) return jsonResponse({ error: 'Gemini stream unavailable' }, 502);

  let textAccumulator = '';
  let thoughtAccumulator = '';
  const streamBody = new ReadableStream({
    async start(controller) {
      const push = (event: string, data: unknown) => controller.enqueue(encoder.encode(sseFrame(event, data)));
      push('session_start', { requestId, model, startedAt });
      push('turn_start', { requestId, model });
      let buffer = '';
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split('\n');
          buffer = lines.pop() || '';
          for (const line of lines) {
            if (!line.startsWith('data: ')) continue;
            let chunk: any;
            try {
              chunk = JSON.parse(line.slice(6));
            } catch {
              continue;
            }
            for (const part of chunk?.candidates?.[0]?.content?.parts || []) {
              if (typeof part?.text !== 'string') continue;
              if (part.thought) {
                thoughtAccumulator += part.text;
                push('thought_delta', { text: part.text });
              } else {
                textAccumulator += part.text;
                push('text_delta', { text: part.text });
              }
            }
            const grounding = chunk?.candidates?.[0]?.groundingMetadata;
            if (grounding) {
              push('grounding', {
                webSources: (grounding.groundingChunks || [])
                  .map((item: any) => item?.web)
                  .filter(Boolean)
                  .map((web: any) => ({ title: web.title || web.uri, uri: web.uri })),
                searchQueries: grounding.webSearchQueries || [],
                urlContexts: [],
                mapPlaces: [],
              });
            }
            const usage = chunk?.usageMetadata;
            if (usage) {
              push('usage', {
                inputTokens: usage.promptTokenCount,
                outputTokens: usage.candidatesTokenCount,
                thoughtTokens: usage.thoughtsTokenCount,
                totalTokens: usage.totalTokenCount,
              });
            }
          }
        }
        push('done', {
          requestId,
          totalDurationMs: Date.now() - startedAt,
          toolCallsCount: 0,
          textLength: textAccumulator.length,
          thoughtLength: thoughtAccumulator.length,
        });
      } catch (error: any) {
        push('error', { message: error?.message || 'تعذر إكمال البث.' });
      } finally {
        controller.close();
      }
    },
    cancel() {
      reader.cancel().catch(() => {});
    },
  });

  return new Response(streamBody, {
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
    },
  });
}

function readChatLogs(): any[] {
  try {
    const raw = localStorage.getItem(CHAT_LOGS_STORAGE);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeChatLogs(logs: any[]) {
  try {
    localStorage.setItem(CHAT_LOGS_STORAGE, JSON.stringify(logs.slice(0, 300)));
  } catch {
    // ignore
  }
}

async function handleChatLogs(path: string, init?: RequestInit): Promise<Response> {
  const logs = readChatLogs();
  const id = path.startsWith('/api/chat-logs/') ? decodeURIComponent(path.split('/').pop() || '') : '';
  if (!init?.method || init.method === 'GET') {
    return jsonResponse({ ok: true, logs });
  }
  if (init.method === 'POST') {
    const body = await readJsonBody(init);
    const now = new Date().toISOString();
    const existingIndex = body?.id ? logs.findIndex((log) => log.id === body.id) : -1;
    const existing = existingIndex >= 0 ? logs[existingIndex] : null;
    const messages = Array.isArray(body?.messages) ? body.messages : existing?.messages || [];
    const record = {
      id: body?.id || existing?.id || `log-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      workspace: body?.workspace || existing?.workspace || 'gemini-chat',
      title: body?.title || existing?.title || 'محادثة محفوظة',
      customTitle: body?.customTitle ?? existing?.customTitle ?? false,
      pinned: body?.pinned ?? existing?.pinned ?? false,
      model: body?.model || existing?.model || '',
      agent: body?.agent || existing?.agent,
      contextLabel: body?.contextLabel || existing?.contextLabel,
      messagesCount: messages.length,
      totalTokens: Number(body?.totalTokens || existing?.totalTokens || 0),
      toolCallsCount: Number(body?.toolCallsCount || existing?.toolCallsCount || 0),
      createdAt: existing?.createdAt || now,
      updatedAt: now,
      messages,
    };
    const next = existingIndex >= 0 ? logs.map((log, index) => (index === existingIndex ? record : log)) : [record, ...logs];
    writeChatLogs(next);
    return jsonResponse({ ok: true, log: record });
  }
  if (init.method === 'PATCH' && id) {
    const patch = await readJsonBody(init);
    const next = logs.map((log) => (log.id === id ? { ...log, ...patch, updatedAt: new Date().toISOString() } : log));
    writeChatLogs(next);
    const record = next.find((log) => log.id === id);
    return jsonResponse({ ok: true, log: record });
  }
  if (init.method === 'DELETE') {
    if (id) {
      const next = logs.filter((log) => log.id !== id);
      writeChatLogs(next);
      return jsonResponse({ ok: true, deleted: true, remaining: next.length });
    }
    const params = new URL(path, window.location.href).searchParams;
    const workspace = params.get('workspace');
    const next = workspace && workspace !== 'all' ? logs.filter((log) => log.workspace !== workspace) : [];
    writeChatLogs(next);
    return jsonResponse({ ok: true, deletedCount: logs.length - next.length, remaining: next.length });
  }
  return jsonResponse({ ok: true, logs });
}

function readSharedBoard(): any {
  const fallback = { version: 1, updatedAt: new Date().toISOString(), markers: [], messages: [] };
  try {
    const raw = localStorage.getItem(SHARED_BOARD_STORAGE);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw);
    return {
      version: Number(parsed?.version || 1),
      updatedAt: parsed?.updatedAt || fallback.updatedAt,
      markers: Array.isArray(parsed?.markers) ? parsed.markers : [],
      messages: Array.isArray(parsed?.messages) ? parsed.messages : [],
    };
  } catch {
    return fallback;
  }
}

function writeSharedBoard(board: any) {
  try {
    localStorage.setItem(SHARED_BOARD_STORAGE, JSON.stringify(board));
  } catch {
    // ignore
  }
}

async function handleSharedSpace(path: string, init?: RequestInit): Promise<Response> {
  const board = readSharedBoard();
  if (!init?.method || init.method === 'GET') return jsonResponse(board);
  if (path === '/api/shared-space/messages' && init.method === 'POST') {
    const body = await readJsonBody(init);
    board.messages = [
      {
        id: `msg-${Date.now()}`,
        author: body?.author || 'المستخدم',
        role: body?.role || 'user',
        model: body?.model || '',
        content: body?.content || '',
        tags: Array.isArray(body?.tags) ? body.tags : [],
        createdAt: new Date().toISOString(),
      },
      ...board.messages,
    ].slice(0, 200);
  } else if (path === '/api/shared-space/markers' && init.method === 'POST') {
    const body = await readJsonBody(init);
    const marker = {
      id: body?.id || `marker-${Date.now()}`,
      title: body?.title || 'مؤشر',
      status: body?.status || 'active',
      owner: body?.owner || 'المستخدم',
      note: body?.note || '',
    };
    board.markers = [marker, ...board.markers.filter((item: any) => item.id !== marker.id)];
  } else if (path.startsWith('/api/shared-space/markers/') && init.method === 'DELETE') {
    const id = decodeURIComponent(path.split('/').pop() || '');
    board.markers = board.markers.filter((item: any) => item.id !== id);
  }
  board.updatedAt = new Date().toISOString();
  writeSharedBoard(board);
  return jsonResponse(board);
}

const offlineStatus = () => ({
  healthy: false,
  port: 0,
  mode: 'offline',
  localServerUrl: '',
  configuredServerUrl: 'http://127.0.0.1:4096',
  localServeAlive: false,
  externalCliDetected: false,
  geminiDisabled: false,
  modelsCount: 0,
  modelsSource: 'offline',
  sessionsCount: 0,
  pendingPermissionsCount: 0,
  settings: {
    selectedModel: 'big-pickle',
    agent: 'build',
    serverUrl: 'http://127.0.0.1:4096',
    requireToolApproval: true,
    enableWebSearch: true,
    enableDeepThinking: false,
    enableTools: true,
  },
});

const platformMeta = () =>
  jsonResponse({
    ok: true,
    name: 'مداد الرحمن',
    version: '2.0.0-static',
    environment: 'static',
    startedAt: new Date().toISOString(),
    cacheEpoch: Date.now(),
    lastCachePurgedAt: null,
    distBuilt: true,
    urls: {
      local: '',
      opencodeServe: 'http://127.0.0.1:4096',
      dev: '',
      pre: '',
    },
    probes: { dev: null, pre: null },
    assets: {
      icons: ['icon.svg', 'pwa-192x192.png', 'pwa-512x512.png', 'pwa-maskable-512x512.png', 'apple-touch-icon.png', 'favicon.ico'],
      ogBanner: 'og-banner.jpg',
      screenshots: [],
    },
  });

const handlers: Record<string, (path: string, init?: RequestInit) => Promise<Response>> = {
  '/api/health': async () => jsonResponse({ ok: true, status: 'ok', mode: 'static' }),
  '/api/platform/meta': async () => platformMeta(),
  '/api/cache/purge': async () => jsonResponse({ ok: true, cacheEpoch: Date.now() }),
  '/api/gemini/settings': async (_path, init) => handleGeminiSettings(init),
  '/api/gemini/settings/reset': async () => {
    try {
      localStorage.removeItem(GEMINI_SETTINGS_STORAGE);
    } catch {
      // ignore
    }
    return jsonResponse({ ok: true, settings: { ...DEFAULT_GEMINI_SETTINGS } });
  },
  '/api/gemini/api-key': async (_path, init) => handleGeminiApiKey(init),
  '/api/gemini/models': async () => handleGeminiModels(),
  '/api/gemini/task-test': async (_path, init) => handleTaskTest(init),
  '/api/gemini/tools-chat/stream': async (_path, init) => handleToolsChatStream(init),
  '/api/gemini/live/status': async () =>
    jsonResponse({
      ok: true,
      configured: Boolean(readGeminiKey()),
      keyStatus: keyStatus(readGeminiKey()),
      models: {
        chat: readGeminiSettings().liveChatModel,
        translate: readGeminiSettings().liveTranslateModel,
      },
      settings: readGeminiSettings(),
    }),
  '/api/opencode/status': async () => jsonResponse(offlineStatus()),
  '/api/opencode/settings': async () => jsonResponse({ ok: true, settings: offlineStatus().settings }),
  '/api/opencode/models': async () => jsonResponse({ models: [], source: 'offline', fetchedAt: new Date().toISOString(), selectedModel: 'big-pickle' }),
  '/api/opencode/sessions': async () => jsonResponse({ sessions: [] }),
  '/api/opencode/permissions': async () => jsonResponse({ permissions: [], alwaysRules: [] }),
  '/api/opencode/permissions/always': async () => jsonResponse({ rules: [] }),
  '/api/opencode/questions': async () => jsonResponse({ questions: [] }),
  '/api/opencode/tools/catalog': async () => jsonResponse({ tools: [] }),
  '/api/opencode/apps': async () => jsonResponse({ apps: [] }),
  '/api/opencode/events': async () => jsonResponse({ events: [] }),
  '/api/shared-space': async (path, init) => handleSharedSpace(path, init),
};

async function handleLocal(path: string, init?: RequestInit): Promise<Response> {
  const clean = path.split('?')[0];
  const handler = handlers[clean];
  if (handler) return handler(path, init);
  if (clean.startsWith('/api/shared-space/')) return handleSharedSpace(clean, init);
  if (clean.startsWith('/api/chat-logs')) return handleChatLogs(clean, init);
  return jsonResponse(
    {
      error: 'هذه الميزة تحتاج إلى تشغيل الخادم المحلي للمنصة (المنفذ 3002) لتشغيل OpenCode والأدوات.',
      code: 'backend_required',
      hint: 'شغّل start-all-3001-3004.sh أو npm run dev ثم أعد تحميل الصفحة.',
    },
    503,
  );
}

function rewriteToBackend(url: string, protocol: 'http' | 'ws'): string {
  const base = getBackendBase();
  if (!base) return url;
  try {
    const parsed = new URL(url, window.location.href);
    if (parsed.origin === window.location.origin && parsed.pathname.startsWith('/api/')) {
      const target = new URL(base);
      const scheme = protocol === 'ws' ? (target.protocol === 'https:' ? 'wss:' : 'ws:') : target.protocol;
      return `${scheme}//${target.host}${parsed.pathname}${parsed.search}`;
    }
  } catch {
    // ignore
  }
  return url;
}

function patchRealtime() {
  if (typeof window === 'undefined') return;
  const NativeEventSource = window.EventSource;
  if (NativeEventSource) {
    const Wrapped = function (this: any, url: string, options?: EventSourceInit) {
      return new NativeEventSource(rewriteToBackend(url, 'http'), options);
    } as any;
    Wrapped.prototype = NativeEventSource.prototype;
    (window as any).EventSource = Wrapped;
  }

  const NativeWebSocket = window.WebSocket;
  if (NativeWebSocket) {
    const Wrapped = function (this: any, url: string | URL, protocols?: string | string[]) {
      return new NativeWebSocket(rewriteToBackend(String(url), 'ws'), protocols);
    } as any;
    Wrapped.prototype = NativeWebSocket.prototype;
    Wrapped.CONNECTING = 0;
    Wrapped.OPEN = 1;
    Wrapped.CLOSING = 2;
    Wrapped.CLOSED = 3;
    (window as any).WebSocket = Wrapped;
  }
}

export function installStaticBridge(): void {
  if (!isStaticDeployment() || !originalFetch) return;

  patchRealtime();
  discoverBackend().catch(() => {});

  window.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = resolveRequestUrl(input);
    const apiPath = toApiPath(url);

    if (!apiPath) {
      return originalFetch(input, init);
    }

    if (!backendBase) await discoverBackend();
    if (backendBase) {
      try {
        return await originalFetch(`${backendBase}${apiPath}`, init);
      } catch {
        backendBase = null;
      }
    }

    try {
      return await handleLocal(apiPath, init);
    } catch (error: any) {
      return jsonResponse({ error: error?.message || 'فشل الاتصال بالمحرك الذكي.' }, 500);
    }
  };
}
