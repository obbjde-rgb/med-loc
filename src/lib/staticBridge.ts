import { handleStaticIslamic } from './staticIslamic';
import { handleStaticOpenCode, readStaticOpenCodeBaseOverride } from './staticOpencode';
import { publicAsset } from './publicAsset';
import {
  buildIslamicFunctionDeclarations,
  executeQuranSunnahTool,
  isIslamicToolFunction,
  ISLAMIC_TOOL_LABELS_AR,
} from '../../server/quranSunnahTools';

const GEMINI_BASE = 'https://generativelanguage.googleapis.com/v1beta';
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
let discoveryInFlight = false;
let discoveryRetryAt = 0;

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
  // Deliberately no dead default: assuming 127.0.0.1:3002 before discovery
  // rewrote media/EventSource/WebSocket URLs to a stopped server.
  return backendBase || readConfiguredBackend() || null;
}

/** True only after a med-loc backend was actually probed and verified alive. */
export function hasLiveBackend(): boolean {
  return backendBase !== null;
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
  const timer = setTimeout(() => controller.abort(), 900);
  try {
    const res = await originalFetch(`${base}/api/health`, {
      method: 'GET',
      cache: 'no-store',
      signal: controller.signal,
    });
    if (!res.ok) return false;
    // Verify this is really med-loc, not another local app whose SPA
    // fallback returns 200 HTML for any path. med-loc /api/health always
    // returns JSON with a numeric cacheEpoch and settings.selectedModel.
    const data = await res.json().catch(() => null);
    return (
      !!data &&
      typeof data.cacheEpoch === 'number' &&
      !!data.settings &&
      typeof data.settings.selectedModel === 'string'
    );
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

function discoverBackend(): Promise<string | null> {
  if (backendBase) return Promise.resolve(backendBase);
  // Static hosting (GitHub Pages): never probe loopback automatically. The
  // built-in static handlers cover the interface with zero local servers.
  // A backend is used only when the user explicitly configured one.
  const configuredNow = readConfiguredBackend();
  if (!configuredNow) return Promise.resolve(null);
  if (discoveryInFlight && discovery) return discovery;
  if (discovery && Date.now() < discoveryRetryAt) return discovery;
  discoveryInFlight = true;
  discovery = (async () => {
    try {
      const configured = configuredNow;
      const candidates = [configured];
      // Probe in parallel (bounded by the 900ms per-probe timeout) instead of
      // sequentially, so a stopped backend never stalls the page for ~10s.
      const results = await Promise.all(candidates.map((candidate) => probeBackend(candidate)));
      const foundIndex = results.findIndex(Boolean);
      if (foundIndex >= 0) {
        backendBase = candidates[foundIndex];
        discoveryRetryAt = 0;
        return backendBase;
      }
      // No backend: serve everything locally and only re-probe periodically
      // (e.g. after the user starts the local servers, a reload also works).
      discoveryRetryAt = Date.now() + 30000;
      return null;
    } finally {
      discoveryInFlight = false;
    }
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

function resolveThinkingLevel(model: string, level?: unknown): string | undefined {
  const lower = String(model || '').toLowerCase();
  if (!lower.includes('gemini-4') && !lower.includes('gemini-3')) return undefined;
  const raw = String(level || '').toLowerCase();
  if (!raw || raw === 'auto' || raw === 'none') return undefined;
  const upper = raw.toUpperCase();
  if (upper === 'XHIGH') {
    return lower.includes('gemini-4-neon') || lower.includes('gemini-4-hydrogen') ? 'XHIGH' : 'HIGH';
  }
  if (upper === 'HIGH') return 'HIGH';
  if (upper === 'MEDIUM') return 'MEDIUM';
  if (upper === 'LOW') return 'LOW';
  if (upper === 'MINIMAL') return 'MINIMAL';
  return undefined;
}

function buildClientToolDeclarations(enabledTools: Record<string, boolean>): any[] {
  const decls: any[] = [];
  if (enabledTools?.googleSearch) {
    decls.push({
      name: 'google_search_grounding',
      description:
        'Search the live web using Google Search grounding for recent events, facts, news, prices, or citations.',
      parameters: {
        type: 'OBJECT',
        properties: {
          query: { type: 'STRING', description: 'Clear web search query.' },
        },
        required: ['query'],
      },
    });
  }
  if (enabledTools?.googleMaps) {
    decls.push({
      name: 'google_maps_grounding',
      description:
        'Search real-world places, restaurants, landmarks, addresses, distances, and reviews via Google Maps grounding.',
      parameters: {
        type: 'OBJECT',
        properties: {
          query: { type: 'STRING', description: 'Natural language places/geography search query.' },
          latitude: { type: 'NUMBER', description: 'Optional latitude near user.' },
          longitude: { type: 'NUMBER', description: 'Optional longitude near user.' },
        },
        required: ['query'],
      },
    });
  }
  if (enabledTools?.urlContext) {
    decls.push({
      name: 'fetch',
      description:
        'Fetch an http:// or https:// web page, API endpoint, or JSON/text resource and return its extracted readable content and status.',
      parameters: {
        type: 'OBJECT',
        properties: {
          url: { type: 'STRING', description: 'Full http:// or https:// URL to fetch.' },
          method: { type: 'STRING', description: 'Optional HTTP method: GET (default) or HEAD.' },
          maxChars: { type: 'INTEGER', description: 'Maximum characters to return (default 12000, max 30000).' },
        },
        required: ['url'],
      },
    });
  }
  if (enabledTools?.codeExecution) {
    decls.push({
      name: 'code_execution',
      description:
        'Run Python code or perform precise calculations and data processing using Gemini server-side code execution.',
      parameters: {
        type: 'OBJECT',
        properties: {
          task: { type: 'STRING', description: 'What to compute, analyze, or execute, with any needed data.' },
          code: { type: 'STRING', description: 'Optional Python code to run when it is already known.' },
        },
        required: ['task'],
      },
    });
  }
  decls.push({
    name: 'get_current_time',
    description: 'Get the current date and time in ISO, UTC, and requested IANA time zone.',
    parameters: {
      type: 'OBJECT',
      properties: {
        timeZone: { type: 'STRING', description: 'Optional IANA time zone such as Asia/Riyadh or UTC.' },
      },
    },
  });
  return decls;
}

interface StaticToolResult {
  responsePayload: Record<string, unknown>;
  summary: string;
  webSources?: Array<{ title: string; uri: string }>;
  searchQueries?: string[];
  mapPlaces?: Array<{ title: string; uri: string; snippet?: string }>;
  artifact?: {
    id: string;
    kind: 'image' | 'audio' | 'video' | 'decision' | 'embedding' | 'map' | 'research';
    title: string;
    mimeType?: string;
    dataUrl?: string;
    text?: string;
    meta?: Record<string, unknown>;
  };
}

async function executeClientTool(
  name: string,
  args: Record<string, unknown>,
  model: string,
  key: string,
  userLocation?: { latitude: number; longitude: number },
): Promise<StaticToolResult> {
  if (name === 'get_current_time') {
    const now = new Date();
    const timeZone =
      typeof args.timeZone === 'string' && args.timeZone.trim()
        ? args.timeZone.trim()
        : Intl.DateTimeFormat().resolvedOptions().timeZone;
    let local: string;
    try {
      local = new Intl.DateTimeFormat('ar', {
        dateStyle: 'full',
        timeStyle: 'long',
        timeZone,
      }).format(now);
    } catch {
      throw new Error(`المنطقة الزمنية غير صالحة: ${timeZone}`);
    }
    return {
      responsePayload: {
        ok: true,
        iso: now.toISOString(),
        utc: now.toUTCString(),
        timeZone,
        local,
      },
      summary: `الوقت الآن: ${local}`,
    };
  }

  if (name === 'fetch') {
    const target = String(args.url || '').trim();
    if (!/^https?:\/\//i.test(target)) {
      throw new Error('يرجى تمرير رابط http:// أو https:// صالح.');
    }
    const method = String(args.method || 'GET').toUpperCase() === 'HEAD' ? 'HEAD' : 'GET';
    const maxChars = Math.max(1, Math.min(30000, Number(args.maxChars || 12000)));
    const resp = await originalFetch!(target, { method });
    const contentType = resp.headers.get('content-type') || '';
    const raw = method === 'HEAD' ? '' : await resp.text();
    const readable = /html/i.test(contentType)
      ? raw
          .replace(/<script[\s\S]*?<\/script>/gi, ' ')
          .replace(/<style[\s\S]*?<\/style>/gi, ' ')
          .replace(/<[^>]+>/g, ' ')
          .replace(/&nbsp;/gi, ' ')
          .replace(/&amp;/gi, '&')
          .replace(/&lt;/gi, '<')
          .replace(/&gt;/gi, '>')
          .replace(/\s+/g, ' ')
          .trim()
      : raw;
    return {
      responsePayload: {
        ok: resp.ok,
        status: resp.status,
        url: resp.url || target,
        contentType,
        text: readable.slice(0, maxChars),
        truncated: readable.length > maxChars,
      },
      summary: `جلب ${target} (HTTP ${resp.status})`,
    };
  }

  if (name === 'code_execution') {
    const task = String(args.task || '').trim();
    if (!task) throw new Error('يرجى تحديد المهمة أو الكود المطلوب تنفيذه.');
    const code = typeof args.code === 'string' && args.code.trim() ? args.code.trim() : '';
    const payload: any = {
      contents: [{ role: 'user', parts: [{ text: code ? `${task}\n\n\`\`\`python\n${code}\n\`\`\`` : task }] }],
      tools: [{ codeExecution: {} }],
    };
    const resp = await geminiFetch(`models/${encodeURIComponent(model)}:generateContent`, key, payload, false);
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) {
      throw new Error(data?.error?.message || `Gemini error ${resp.status}`);
    }
    const parts: any[] = data?.candidates?.[0]?.content?.parts || [];
    const answer = parts
      .map((p) => (typeof p?.text === 'string' ? p.text : ''))
      .join('')
      .trim();
    const executable = parts.find((p) => p?.executableCode);
    const outcome = parts.find((p) => p?.codeExecutionResult)?.codeExecutionResult;
    return {
      responsePayload: {
        ok: outcome?.outcome !== 'OUTCOME_FAILED',
        answer,
        language: executable?.executableCode?.language || 'PYTHON',
        code: executable?.executableCode?.code || code,
        outcome: outcome?.outcome || 'OUTCOME_OK',
        output: outcome?.output || '',
      },
      summary: `تنفيذ الكود (${outcome?.outcome || 'OUTCOME_OK'})`,
    };
  }

  if (name === 'google_search_grounding' || name === 'google_maps_grounding') {
    const query = String(args.query || '').trim();
    if (!query) throw new Error('يرجى تحديد نص البحث.');
    const isMaps = name === 'google_maps_grounding';
    const latitude = typeof args.latitude === 'number' ? args.latitude : userLocation?.latitude;
    const longitude = typeof args.longitude === 'number' ? args.longitude : userLocation?.longitude;
    const payload: any = {
      contents: [{ role: 'user', parts: [{ text: query }] }],
      tools: [isMaps ? { googleMaps: {} } : { googleSearch: {} }],
    };
    if (isMaps && typeof latitude === 'number' && typeof longitude === 'number') {
      payload.toolConfig = { retrievalConfig: { latLng: { latitude, longitude } } };
    }
    const resp = await geminiFetch(`models/${encodeURIComponent(model)}:generateContent`, key, payload, false);
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) {
      throw new Error(data?.error?.message || `Gemini error ${resp.status}`);
    }
    const candidate = data?.candidates?.[0];
    const answer = String(
      candidate?.content?.parts?.map((p: any) => (typeof p?.text === 'string' ? p.text : '')).join('') || '',
    ).trim();
    const grounding = candidate?.groundingMetadata;
    const chunks: any[] = Array.isArray(grounding?.groundingChunks) ? grounding.groundingChunks : [];
    if (isMaps) {
      const mapPlaces: Array<{ title: string; uri: string; snippet?: string }> = [];
      for (const c of chunks) {
        if (!c?.maps?.uri) continue;
        const snippet = c.maps.placeAnswerSources?.reviewSnippets?.[0]?.content;
        mapPlaces.push({
          title: String(c.maps.title || 'موقع على الخريطة'),
          uri: String(c.maps.uri),
          snippet: snippet ? String(snippet) : undefined,
        });
      }
      return {
        responsePayload: { answer, places: mapPlaces },
        summary: `نتائج خرائط Google (${mapPlaces.length} موقعاً)`,
        mapPlaces,
      };
    }
    const webSources: Array<{ title: string; uri: string }> = [];
    for (const c of chunks) {
      if (!c?.web?.uri) continue;
      webSources.push({ title: String(c.web.title || c.web.uri), uri: String(c.web.uri) });
    }
    const searchQueries = Array.isArray(grounding?.webSearchQueries)
      ? grounding.webSearchQueries.map(String)
      : [query];
    return {
      responsePayload: { answer, sources: webSources },
      summary: `نتائج Google Search (${webSources.length} مصدراً)`,
      webSources,
      searchQueries,
    };
  }

  throw new Error(`الأداة غير مدعومة في النسخة الثابتة: ${name}`);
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
  const systemInstruction = String(body?.systemInstruction || '').trim();
  const thinkingLevel = resolveThinkingLevel(model, body?.thinkingLevel);
  const enabledTools = body?.enabledTools || {};
  const enabledIslamicTools = body?.enabledIslamicTools || {};
  const declarations = [
    ...buildIslamicFunctionDeclarations(enabledIslamicTools),
    ...buildClientToolDeclarations(enabledTools),
  ];
  const tools: any[] = [];
  if (declarations.length) {
    tools.push({ functionDeclarations: declarations });
  }
  const encoder = new TextEncoder();
  const MAX_TURNS = 6;
  const streamBody = new ReadableStream({
    async start(controller) {
      const push = (event: string, data: unknown) => {
        try {
          controller.enqueue(encoder.encode(sseFrame(event, data)));
        } catch {
          // stream already closed by the client
        }
      };
      let textLength = 0;
      let thoughtLength = 0;
      let toolCallsCount = 0;
      push('session_start', {
        requestId,
        model,
        startedAt,
        enabledTools: Object.keys(enabledTools).filter((k) => enabledTools[k] === true),
        enabledIslamicTools: Object.keys(enabledIslamicTools).filter((k) => enabledIslamicTools[k] === true),
        fallbackTools: [],
      });
      try {
        for (let turn = 1; turn <= MAX_TURNS; turn += 1) {
          push('turn_start', { requestId, model, step: turn });
          const payload: any = { contents };
          if (systemInstruction) {
            // REST API expects systemInstruction at the payload root, not inside
            // generationConfig (the SDK's `config.systemInstruction` maps here).
            payload.systemInstruction = { parts: [{ text: systemInstruction }] };
          }
          if (thinkingLevel) {
            payload.generationConfig = { thinkingConfig: { thinkingLevel } };
          }
          if (tools.length) {
            // `tools` is a root-level field of GenerateContentRequest, not a
            // generationConfig field.
            payload.tools = tools;
          }

          const response = await geminiFetch(
            `models/${encodeURIComponent(model)}:streamGenerateContent`,
            key,
            payload,
            true,
          );
          if (!response.ok) {
            const text = await response.text().catch(() => '');
            let message = text;
            try {
              message = JSON.parse(text)?.error?.message || text;
            } catch {
              // keep text
            }
            push('error', { message: message || `Gemini error ${response.status}` });
            try {
              controller.close();
            } catch {
              // ignore
            }
            return;
          }
          const reader = response.body?.getReader();
          if (!reader) {
            push('error', { message: 'Gemini stream unavailable' });
            try {
              controller.close();
            } catch {
              // ignore
            }
            return;
          }

          const decoder = new TextDecoder();
          let buffer = '';
          const functionCalls: Array<{ name: string; args: Record<string, unknown> }> = [];
          const modelParts: any[] = [];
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
              const parts = chunk?.candidates?.[0]?.content?.parts || [];
              for (const part of parts) {
                if (part?.functionCall?.name) {
                  functionCalls.push({
                    name: String(part.functionCall.name),
                    args: part.functionCall.args || {},
                  });
                  modelParts.push(part);
                  continue;
                }
                if (typeof part?.text !== 'string') continue;
                modelParts.push(part);
                if (part.thought) {
                  thoughtLength += part.text.length;
                  push('thought_delta', { text: part.text });
                } else {
                  textLength += part.text.length;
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

          if (functionCalls.length === 0) {
            push('done', {
              requestId,
              totalDurationMs: Date.now() - startedAt,
              toolCallsCount,
              textLength,
              thoughtLength,
            });
            try {
              controller.close();
            } catch {
              // ignore
            }
            return;
          }

          contents.push({ role: 'model', parts: modelParts });
          const responseParts: any[] = [];
          for (const call of functionCalls) {
            toolCallsCount += 1;
            const callId = `call-${Date.now()}-${toolCallsCount}`;
            const clientLabel =
              {
                google_search_grounding: 'بحث Google المباشر',
                google_maps_grounding: 'خرائط Google',
                get_current_time: 'الوقت والتاريخ الحالي',
                fetch: 'جلب محتوى رابط',
                code_execution: 'تنفيذ Python (Gemini)',
              }[call.name] || '';
            const label = ISLAMIC_TOOL_LABELS_AR[call.name] || clientLabel || call.name;
            push('tool_call', { callId, name: call.name, label, args: call.args });
            const toolStartedAt = Date.now();
            try {
              const result: StaticToolResult = isIslamicToolFunction(call.name)
                ? await executeQuranSunnahTool(call.name, call.args, body?.userLocation)
                : await executeClientTool(call.name, call.args, model, key, body?.userLocation);
              push('tool_result', {
                callId,
                name: call.name,
                label,
                status: 'done',
                durationMs: Date.now() - toolStartedAt,
                summary: result.summary,
              });
              if (result.webSources?.length || result.mapPlaces?.length) {
                push('grounding', {
                  webSources: result.webSources || [],
                  searchQueries: result.searchQueries || [],
                  urlContexts: [],
                  mapPlaces: result.mapPlaces || [],
                });
              }
              if (result.artifact) {
                push('artifact', result.artifact);
              }
              responseParts.push({
                functionResponse: { name: call.name, response: result.responsePayload },
              });
            } catch (error: any) {
              const message = error?.message || 'تعذر تنفيذ الأداة.';
              push('tool_result', {
                callId,
                name: call.name,
                label,
                status: 'error',
                durationMs: Date.now() - toolStartedAt,
                summary: message,
              });
              responseParts.push({
                functionResponse: { name: call.name, response: { error: message } },
              });
            }
          }
          contents.push({ role: 'user', parts: responseParts });
        }
        push('done', {
          requestId,
          totalDurationMs: Date.now() - startedAt,
          toolCallsCount,
          textLength,
          thoughtLength,
        });
        try {
          controller.close();
        } catch {
          // ignore
        }
      } catch (error: any) {
        push('error', { message: error?.message || 'تعذر إكمال البث.' });
        try {
          controller.close();
        } catch {
          // ignore
        }
      }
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
      icons: [
        publicAsset('icon.svg'),
        publicAsset('pwa-192x192.png'),
        publicAsset('pwa-512x512.png'),
        publicAsset('pwa-maskable-512x512.png'),
        publicAsset('apple-touch-icon.png'),
        publicAsset('favicon.ico'),
      ],
      ogBanner: publicAsset('og-banner.jpg'),
      screenshots: [
        { title: 'بيئة OpenCode والبث المباشر SSE', url: publicAsset('screenshots/opencode-cockpit.png'), kind: 'desktop' },
        { title: 'واجهة الهاتف الداكنة (حقيقية)', url: publicAsset('screenshots/mobile-dark.jpg'), kind: 'mobile' },
        { title: 'واجهة الهاتف الفاتحة (حقيقية)', url: publicAsset('screenshots/mobile-light.jpg'), kind: 'mobile' },
        ...Array.from({ length: 11 }, (_, i) => ({
          title: `لقطة حقيقية من التطبيق — ${i + 1}`,
          url: publicAsset(`screenshots/app-${String(i + 1).padStart(2, '0')}.jpg`),
          kind: 'mobile',
        })),
      ],
    },
  });

async function handleGeminiTts(init?: RequestInit): Promise<Response> {
  const key = readGeminiKey();
  if (!key) {
    return jsonResponse(
      { ok: false, error: 'مفتاح Gemini API غير مضبوط. يرجى إضافته من الإعدادات أو ضبط GEMINI_API_KEY.' },
      401,
    );
  }
  const body = await readJsonBody(init);
  const text = String(body?.text || '')
    .replace(/```[\s\S]*?```/g, ' مقطع برمجي ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/[#*_~>|]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!text) return jsonResponse({ ok: false, error: 'النص مطلوب لتشغيل القارئ الصوتي.' }, 400);

  const settings = readGeminiSettings();
  const voiceName = typeof body?.voiceName === 'string' && body.voiceName.trim() ? body.voiceName.trim() : settings.ttsVoice || 'Kore';
  const primaryModel =
    typeof body?.model === 'string' && body.model.trim() ? body.model.trim() : settings.ttsPrimaryModel || 'gemini-3.8-flash-tts';
  const fallbackModel = settings.ttsFallbackModel || 'gemini-3.8-flash-lite-tts';

  const generate = async (model: string) => {
    const response = await geminiFetch(`models/${encodeURIComponent(model)}:generateContent`, key, {
      contents: [{ role: 'user', parts: [{ text }] }],
      generationConfig: {
        responseModalities: ['AUDIO'],
        speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName } } },
      },
    });
    if (!response.ok) {
      const msg = await response.text().catch(() => '');
      throw new Error(msg || `Gemini error ${response.status}`);
    }
    const data = await response.json().catch(() => ({}));
    const audioPart = (data?.candidates?.[0]?.content?.parts || []).find((p: any) => Boolean(p?.inlineData?.data));
    if (!audioPart?.inlineData?.data) throw new Error(`النموذج ${model} لم يرجع بيانات صوتية.`);
    return {
      ok: true,
      audioBase64: audioPart.inlineData.data as string,
      mimeType: (audioPart.inlineData.mimeType as string) || 'audio/wav',
      model,
      voiceName,
    };
  };

  try {
    try {
      return jsonResponse(await generate(primaryModel));
    } catch (primaryErr) {
      if (fallbackModel && fallbackModel !== primaryModel) return jsonResponse(await generate(fallbackModel));
      throw primaryErr;
    }
  } catch (err) {
    const rawMessage = err instanceof Error ? err.message : 'فشل توليد الصوت من Gemini TTS.';
    const isAuthError =
      rawMessage.includes('PERMISSION_DENIED') || rawMessage.includes('API_KEY_INVALID') || rawMessage.includes('401') || rawMessage.includes('403');
    return jsonResponse(
      {
        ok: false,
        error: isAuthError
          ? 'تم رفض مفتاح Gemini API أو أنه غير صالح. يرجى التحقق من GEMINI_API_KEY في Settings > Secrets.'
          : rawMessage,
      },
      isAuthError ? 403 : 500,
    );
  }
}

const STATIC_OPENCODE_SYSTEM_PROMPT = [
  'أنت وكيل OpenCode داخل منصة «مداد الرحمن» في وضع GitHub Pages الثابت (بدون خادم).',
  'أجب بالعربية الفصحى بإيجاز ووضوح، وقدم خطوات عملية عند الحاجة.',
  'لا تدّعي تنفيذ أدوات أو أوامر طرفية أو الوصول لملفات المستخدم؛ هذا الوضع محادثة ذكية فقط.',
].join(' ');

async function handleStaticOpenCodeStream(init?: RequestInit): Promise<Response> {
  const key = readGeminiKey();
  if (!key) {
    return jsonResponse(
      { error: 'أدخل مفتاح Gemini API من إعدادات المنصة (أيقونة الترس) لتشغيل محادثة OpenCode في نسخة GitHub Pages الثابتة.' },
      401,
    );
  }
  const body = await readJsonBody(init);
  const requestId = `static-oc-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const sessionId = String(body?.sessionId || requestId);
  const settings = readGeminiSettings();
  const model = settings.taskExecutionModel;
  const contents = toContents(body?.messages);
  if (!contents.length) {
    return jsonResponse({ error: 'لا توجد رسائل لإرسالها.' }, 400);
  }
  const payload: any = {
    contents,
    systemInstruction: { parts: [{ text: STATIC_OPENCODE_SYSTEM_PROMPT }] },
  };
  if (body?.enableWebSearch) payload.tools = [{ googleSearch: {} }];
  if (body?.enableDeepThinking) {
    const level = resolveThinkingLevel(model, 'HIGH');
    if (level) payload.generationConfig = { thinkingConfig: { thinkingLevel: level } };
  }

  const upstream = await geminiFetch(`models/${encodeURIComponent(model)}:streamGenerateContent`, key, payload, true).catch((err) => {
    return new Response(JSON.stringify({ error: String(err?.message || err) }), { status: 502 });
  });
  if (!upstream.ok) {
    const text = await upstream.text().catch(() => '');
    let message = text;
    try {
      message = JSON.parse(text)?.error?.message || text;
    } catch {
      // keep text
    }
    return jsonResponse({ error: message || `Gemini error ${upstream.status}` }, upstream.status);
  }

  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  const reader = upstream.body?.getReader();
  if (!reader) return jsonResponse({ error: 'Gemini stream unavailable' }, 502);

  const streamBody = new ReadableStream({
    async start(controller) {
      const push = (data: unknown) => controller.enqueue(encoder.encode(`data: ${JSON.stringify(data)}\n\n`));
      push({ type: 'meta', sessionId, serverUrl: 'static-pages', agent: body?.agent || 'build', model });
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
              if (part.thought) push({ type: 'thinkingDelta', text: part.text });
              else push({ type: 'text', text: part.text });
            }
            const grounding = chunk?.candidates?.[0]?.groundingMetadata;
            if (grounding) {
              push({
                type: 'sources',
                sources: (grounding.groundingChunks || [])
                  .map((item: any) => item?.web)
                  .filter(Boolean)
                  .map((web: any) => ({ title: web.title || web.uri, url: web.uri })),
              });
            }
          }
        }
        push({ type: 'done', sessionId });
      } catch (error: any) {
        push({ type: 'error', message: error?.message || 'تعذر إكمال البث.' });
        push({ type: 'done', sessionId, error: error?.message || 'stream_failed' });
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
  '/api/gemini/tts': async (_path, init) => handleGeminiTts(init),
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
  '/api/opencode/stream': async (_path, init) => handleStaticOpenCodeStream(init),
  '/api/shared-space': async (path, init) => handleSharedSpace(path, init),
};

// --- OpenCode serve discovery (bridge 4098 preferred, then direct 4096) ---
let opencodeBase: string | null = null;
let opencodeInFlight = false;
let opencodeRetryAt = 0;
let opencodeDiscovery: Promise<string | null> | null = null;

function resetOpencodeBase() {
  opencodeBase = null;
  opencodeDiscovery = null;
  opencodeRetryAt = Date.now() + 15000;
}

async function probeOpenCodeCandidate(base: string, healthPath: string, validate: (d: any) => boolean): Promise<boolean> {
  if (!originalFetch) return false;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 900);
  try {
    const res = await originalFetch(`${base}${healthPath}`, { method: 'GET', cache: 'no-store', signal: controller.signal });
    if (!res.ok) return false;
    const data = await res.json().catch(() => null);
    return validate(data);
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

function discoverOpenCodeBase(): Promise<string | null> {
  if (opencodeBase) return Promise.resolve(opencodeBase);
  const override = readStaticOpenCodeBaseOverride();
  // No explicit OpenCode server on static hosting: stay offline without
  // hammering loopback ports (no local servers are required to browse).
  if (!override) return Promise.resolve(null);
  if (opencodeInFlight && opencodeDiscovery) return opencodeDiscovery;
  if (opencodeDiscovery && Date.now() < opencodeRetryAt) return opencodeDiscovery;
  const candidates: Array<{ base: string; path: string; validate: (d: any) => boolean }> = [];
  candidates.push({ base: override, path: '/global/health', validate: (d) => !!d && d.healthy === true });
  opencodeInFlight = true;
  opencodeDiscovery = (async () => {
    try {
      const results = await Promise.all(candidates.map((c) => probeOpenCodeCandidate(c.base, c.path, c.validate)));
      const idx = results.findIndex(Boolean);
      if (idx >= 0) {
        opencodeBase = candidates[idx].base;
        opencodeRetryAt = 0;
        return opencodeBase;
      }
      opencodeRetryAt = Date.now() + 20000;
      return null;
    } finally {
      opencodeInFlight = false;
    }
  })();
  return opencodeDiscovery;
}

async function handleLocal(path: string, init?: RequestInit): Promise<Response> {
  const clean = path.split('?')[0];
  if (clean.startsWith('/api/opencode/') && originalFetch) {
    // connect-local must work even before any base is discovered (probing is
    // its whole job), so try it against the configured/default serve URL.
    if (clean === '/api/opencode/connect-local') {
      const direct = await handleStaticOpenCode(path, init, {
        base: readStaticOpenCodeBaseOverride() || 'http://127.0.0.1:4096',
        fetchFn: originalFetch,
        invalidateBase: resetOpencodeBase,
      }).catch(() => null);
      if (direct) return direct;
    } else {
      const base = await discoverOpenCodeBase().catch(() => null);
      if (base) {
        const direct = await handleStaticOpenCode(path, init, {
          base,
          fetchFn: originalFetch,
          invalidateBase: resetOpencodeBase,
        }).catch(() => null);
        if (direct) return direct;
      }
    }
  }
  const handler = handlers[clean];
  if (handler) return handler(path, init);
  if (clean.startsWith('/api/islamic/') && originalFetch) {
    return handleStaticIslamic(path, init, originalFetch);
  }
  if (clean.startsWith('/api/shared-space/')) return handleSharedSpace(clean, init);
  if (clean.startsWith('/api/chat-logs')) return handleChatLogs(clean, init);
  return jsonResponse(
    {
      error: 'هذه الميزة (OpenCode/مساحة العمل) تحتاج إلى تشغيل الخادم المحلي للمنصة (المنفذ 3002). بقية أقسام الموقع تعمل مباشرةً دون خادم محلي.',
      code: 'backend_required',
      hint: 'شغّل start-all-3001-3004.sh أو npm run dev ثم أعد تحميل الصفحة.',
    },
    503,
  );
}

function rewriteToBackend(url: string, protocol: 'http' | 'ws'): string {
  // Only rewrite to a backend that was actually discovered and verified.
  const base = backendBase;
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
    // Deferred EventSource: waits for backend discovery instead of instantly
    // hammering a possibly-dead http://127.0.0.1:3002 (browser auto-retries
    // forever, spamming the console and draining battery on mobile).
    // Without a verified backend it stays inert and never reconnects;
    // with one it forwards all events to listeners registered early.
    class DeferredEventSource {
      onmessage: ((ev: MessageEvent) => void) | null = null;
      onerror: ((ev: Event) => void) | null = null;
      onopen: ((ev: Event) => void) | null = null;
      readyState = 0;
      url = '';
      withCredentials = false;
      private real: EventSource | null = null;
      private closed = false;
      private listeners = new Map<string, Set<EventListener>>();

      constructor(url: string, options?: EventSourceInit) {
        this.url = url;
        this.withCredentials = Boolean(options?.withCredentials);
        void (async () => {
          const base = await discoverBackend().catch(() => null);
          if (this.closed || !base) {
            this.readyState = 2;
            return;
          }
          const real = new NativeEventSource(rewriteToBackend(this.url, 'http'), options);
          this.real = real;
          real.onopen = (ev) => {
            this.readyState = 1;
            this.onopen?.(ev);
          };
          real.onerror = (ev) => {
            if (real.readyState === 2) this.readyState = 2;
            this.onerror?.(ev);
          };
          real.onmessage = (ev) => {
            this.onmessage?.(ev);
          };
          for (const [name, fns] of this.listeners) {
            for (const fn of fns) real.addEventListener(name, fn);
          }
        })();
      }

      addEventListener(type: string, listener: EventListener) {
        if (!this.listeners.has(type)) this.listeners.set(type, new Set());
        this.listeners.get(type)!.add(listener);
        this.real?.addEventListener(type, listener);
      }

      removeEventListener(type: string, listener: EventListener) {
        this.listeners.get(type)?.delete(listener);
        this.real?.removeEventListener(type, listener);
      }

      dispatchEvent(_event: Event): boolean {
        return false;
      }

      close() {
        this.closed = true;
        this.readyState = 2;
        this.real?.close();
        this.real = null;
      }
    }
    // NOTE: class prototypes are read-only — assign the class itself.
    (window as any).EventSource = DeferredEventSource;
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
        // Backend just died (e.g. local servers stopped): fall back to the
        // built-in static handlers immediately instead of hanging.
        backendBase = null;
        discoveryRetryAt = Date.now() + 15000;
      }
    }

    try {
      return await handleLocal(apiPath, init);
    } catch (error: any) {
      return jsonResponse({ error: error?.message || 'فشل الاتصال بالمحرك الذكي.' }, 500);
    }
  };
}
