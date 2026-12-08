export interface OpenRouterSettings {
  model: string;
  temperature: number;
  maxTokens: number;
  topP: number;
  systemPrompt: string;
  stream: boolean;
}

export const DEFAULT_OPENROUTER_SETTINGS: OpenRouterSettings = {
  model: 'openai/gpt-4o-mini',
  temperature: 0.7,
  maxTokens: 4096,
  topP: 1,
  systemPrompt: '',
  stream: true,
};

export interface OpenRouterApiKeyStatus {
  configured: boolean;
  source: 'custom' | 'env' | 'none';
  maskedKey: string;
  label?: string;
  isFreeTier?: boolean;
}

export interface OpenRouterModelInfo {
  id: string;
  name: string;
  description: string;
  contextLength: number;
  maxCompletionTokens?: number;
  promptPricePerMillion: number;
  completionPricePerMillion: number;
  modality: string;
  inputModalities: string[];
  outputModalities: string[];
  free: boolean;
  provider: string;
}

export interface OpenRouterModelsPayload {
  models: OpenRouterModelInfo[];
  fetchedAt: string;
  total: number;
}

export interface OpenRouterChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface OpenRouterUsage {
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
}

export interface OpenRouterToolCallEvent {
  step?: number;
  id: string;
  name: string;
  input?: Record<string, unknown>;
  status: 'running' | 'completed' | 'error';
  output?: string;
}

export interface OpenRouterSseCallbacks {
  onSessionStart?: (data: {
    requestId: string;
    model: string;
    temperature: number;
    maxTokens: number;
    topP: number;
    systemPromptUsed: boolean;
    startedAt: string;
    toolsCount?: number;
  }) => void;
  onTextDelta?: (text: string) => void;
  onReasoningDelta?: (text: string) => void;
  onToolCall?: (event: OpenRouterToolCallEvent) => void;
  onToolResult?: (event: OpenRouterToolCallEvent) => void;
  onUsage?: (usage: OpenRouterUsage) => void;
  onError?: (err: { code?: string; message: string }) => void;
  onDone?: (summary: {
    requestId: string;
    model?: string;
    finishReason?: string | null;
    textLength?: number;
    totalDurationMs: number;
    finishedAt: string;
  }) => void;
}

const OPENROUTER_DIRECT_BASE = 'https://openrouter.ai/api/v1';
const LOCAL_KEY_STORAGE = 'midad_openrouter_api_key_v1';
const LOCAL_SETTINGS_STORAGE = 'midad_openrouter_settings_v1';

type TransportMode = 'server' | 'direct';

let resolvedMode: TransportMode | null = null;
let modeProbe: Promise<TransportMode> | null = null;

function maskKey(key: string): string {
  const clean = key.trim();
  if (!clean) return '';
  if (clean.length <= 8) return `${clean.slice(0, 2)}••••`;
  return `${clean.slice(0, 8)}••••••${clean.slice(-4)}`;
}

async function detectTransportMode(): Promise<TransportMode> {
  if (resolvedMode) return resolvedMode;
  if (modeProbe) return modeProbe;
  modeProbe = (async () => {
    try {
      const resp = await fetch('/api/openrouter/settings', {
        credentials: 'include',
        cache: 'no-store',
        headers: { Accept: 'application/json' },
      });
      const contentType = resp.headers.get('content-type') || '';
      if (resp.ok && contentType.includes('application/json')) {
        const json = await resp.json();
        if (json && json.ok) {
          resolvedMode = 'server';
          return resolvedMode;
        }
      }
    } catch {
      // fall through to direct mode
    }
    resolvedMode = 'direct';
    return resolvedMode;
  })();
  return modeProbe;
}

function readLocalKey(): string {
  try {
    return String(localStorage.getItem(LOCAL_KEY_STORAGE) || '').trim();
  } catch {
    return '';
  }
}

function writeLocalKey(key: string): void {
  try {
    if (key) localStorage.setItem(LOCAL_KEY_STORAGE, key);
    else localStorage.removeItem(LOCAL_KEY_STORAGE);
  } catch {
    // ignore storage errors
  }
}

function localKeyStatus(key: string, label?: string, isFreeTier?: boolean): OpenRouterApiKeyStatus {
  if (!key) return { configured: false, source: 'none', maskedKey: '' };
  return { configured: true, source: 'custom', maskedKey: maskKey(key), label, isFreeTier };
}

function readLocalSettings(): OpenRouterSettings {
  try {
    const raw = localStorage.getItem(LOCAL_SETTINGS_STORAGE);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<OpenRouterSettings>;
      return { ...DEFAULT_OPENROUTER_SETTINGS, ...parsed };
    }
  } catch {
    // ignore
  }
  return { ...DEFAULT_OPENROUTER_SETTINGS };
}

function writeLocalSettings(patch: Partial<OpenRouterSettings>): OpenRouterSettings {
  const next = { ...readLocalSettings(), ...patch };
  try {
    localStorage.setItem(LOCAL_SETTINGS_STORAGE, JSON.stringify(next));
  } catch {
    // ignore
  }
  return next;
}

function directHeaders(apiKey?: string): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
    'HTTP-Referer': typeof window !== 'undefined' ? window.location.origin : 'http://127.0.0.1:3000',
    'X-Title': 'Midad Al-Rahman',
  };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
  return headers;
}

function extractText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) {
    return value
      .map((part) => {
        if (typeof part === 'string') return part;
        if (part && typeof part === 'object' && typeof (part as { text?: unknown }).text === 'string') {
          return (part as { text: string }).text;
        }
        return '';
      })
      .join('');
  }
  if (value && typeof value === 'object' && typeof (value as { text?: unknown }).text === 'string') {
    return (value as { text: string }).text;
  }
  return '';
}

function toPerMillion(raw: unknown): number {
  const n = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isFinite(n)) return 0;
  return Math.round(n * 1_000_000 * 10000) / 10000;
}

function mapDirectModels(rawModels: Array<Record<string, unknown>>): OpenRouterModelInfo[] {
  const models = rawModels
    .map((raw) => {
      const id = String(raw.id || '').trim();
      if (!id) return null;
      const pricing = (raw.pricing || {}) as Record<string, unknown>;
      const architecture = (raw.architecture || {}) as Record<string, unknown>;
      const topProvider = (raw.top_provider || {}) as Record<string, unknown>;
      const promptPrice = toPerMillion(pricing.prompt);
      const completionPrice = toPerMillion(pricing.completion);
      const model: OpenRouterModelInfo = {
        id,
        name: String(raw.name || id),
        description: String(raw.description || ''),
        contextLength: Number(raw.context_length || 0),
        maxCompletionTokens:
          typeof topProvider.max_completion_tokens === 'number' ? topProvider.max_completion_tokens : undefined,
        promptPricePerMillion: promptPrice,
        completionPricePerMillion: completionPrice,
        modality: String(architecture.modality || ''),
        inputModalities: Array.isArray(architecture.input_modalities)
          ? architecture.input_modalities.map((m) => String(m))
          : [],
        outputModalities: Array.isArray(architecture.output_modalities)
          ? architecture.output_modalities.map((m) => String(m))
          : [],
        free: promptPrice === 0 && completionPrice === 0,
        provider: id.includes('/') ? id.split('/')[0] : 'openrouter',
      };
      return model;
    })
    .filter((m): m is OpenRouterModelInfo => Boolean(m));

  models.sort((a, b) => {
    if (a.free !== b.free) return a.free ? -1 : 1;
    return a.id.localeCompare(b.id);
  });
  return models;
}

function directErrorMessage(status: number, bodyText: string): string {
  try {
    const json = JSON.parse(bodyText) as { error?: { message?: string } | string; message?: string };
    const fromError =
      typeof json?.error === 'string' ? json.error : json?.error?.message || json?.message || '';
    if (fromError) return fromError;
  } catch {
    // ignore
  }
  if (status === 401 || status === 403) return 'تم رفض مفتاح OpenRouter أو أنه لا يملك صلاحية الوصول.';
  if (status === 402) return 'رصيد حساب OpenRouter غير كافٍ لإتمام الطلب.';
  if (status === 429) return 'تم تجاوز حد الطلبات المسموح لدى OpenRouter. يرجى المحاولة لاحقاً.';
  return `فشل طلب OpenRouter (HTTP ${status}).`;
}

async function verifyDirectKey(apiKey: string): Promise<{ label?: string; isFreeTier?: boolean }> {
  const resp = await fetch(`${OPENROUTER_DIRECT_BASE}/key`, {
    method: 'GET',
    headers: directHeaders(apiKey),
  });
  if (!resp.ok) {
    let text = '';
    try {
      text = await resp.text();
    } catch {
      // ignore
    }
    throw new Error(directErrorMessage(resp.status, text));
  }
  try {
    const json = (await resp.json()) as { data?: { label?: string; is_free_tier?: boolean } };
    return {
      label: typeof json?.data?.label === 'string' ? json.data.label : undefined,
      isFreeTier: typeof json?.data?.is_free_tier === 'boolean' ? json.data.is_free_tier : undefined,
    };
  } catch {
    return {};
  }
}

export async function fetchOpenRouterSettings(): Promise<{
  configured: boolean;
  keyStatus: OpenRouterApiKeyStatus;
  settings: OpenRouterSettings;
}> {
  const mode = await detectTransportMode();
  if (mode === 'direct') {
    const key = readLocalKey();
    return { configured: Boolean(key), keyStatus: localKeyStatus(key), settings: readLocalSettings() };
  }
  const resp = await fetch('/api/openrouter/settings', { credentials: 'include', cache: 'no-store' });
  const json = await resp.json();
  if (!resp.ok || !json.ok) {
    throw new Error(json.error || 'تعذر قراءة إعدادات OpenRouter.');
  }
  return {
    configured: Boolean(json.configured),
    keyStatus: json.keyStatus as OpenRouterApiKeyStatus,
    settings: { ...DEFAULT_OPENROUTER_SETTINGS, ...(json.settings || {}) },
  };
}

export async function saveOpenRouterSettings(patch: Partial<OpenRouterSettings>): Promise<OpenRouterSettings> {
  const mode = await detectTransportMode();
  if (mode === 'direct') return writeLocalSettings(patch);

  const resp = await fetch('/api/openrouter/settings', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include',
    body: JSON.stringify(patch),
  });
  const json = await resp.json();
  if (!resp.ok || !json.ok) {
    throw new Error(json.error || 'تعذر حفظ إعدادات OpenRouter.');
  }
  return { ...DEFAULT_OPENROUTER_SETTINGS, ...(json.settings || {}) };
}

export async function resetOpenRouterSettings(): Promise<OpenRouterSettings> {
  const mode = await detectTransportMode();
  if (mode === 'direct') {
    try {
      localStorage.removeItem(LOCAL_SETTINGS_STORAGE);
    } catch {
      // ignore
    }
    return { ...DEFAULT_OPENROUTER_SETTINGS };
  }
  const resp = await fetch('/api/openrouter/settings/reset', { method: 'POST', credentials: 'include' });
  const json = await resp.json();
  if (!resp.ok || !json.ok) {
    throw new Error(json.error || 'تعذر إعادة تعيين إعدادات OpenRouter.');
  }
  return { ...DEFAULT_OPENROUTER_SETTINGS, ...(json.settings || {}) };
}

export async function saveOpenRouterApiKey(apiKey: string): Promise<{
  configured: boolean;
  keyStatus: OpenRouterApiKeyStatus;
}> {
  const clean = apiKey.trim();
  if (!clean || !clean.startsWith('sk-or-')) {
    throw new Error('صيغة مفتاح OpenRouter غير صالحة. يجب أن يبدأ المفتاح بـ sk-or-.');
  }

  const mode = await detectTransportMode();
  if (mode === 'direct') {
    const probe = await verifyDirectKey(clean);
    writeLocalKey(clean);
    return { configured: true, keyStatus: localKeyStatus(clean, probe.label, probe.isFreeTier) };
  }

  const resp = await fetch('/api/openrouter/api-key', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include',
    body: JSON.stringify({ apiKey: clean }),
  });
  const json = await resp.json();
  if (!resp.ok || !json.ok) {
    throw new Error(json.error || 'تعذر التحقق من مفتاح OpenRouter واعتماده.');
  }
  return {
    configured: Boolean(json.configured),
    keyStatus: json.keyStatus as OpenRouterApiKeyStatus,
  };
}

export async function clearOpenRouterApiKey(): Promise<{
  configured: boolean;
  keyStatus: OpenRouterApiKeyStatus;
}> {
  const mode = await detectTransportMode();
  if (mode === 'direct') {
    writeLocalKey('');
    return { configured: false, keyStatus: localKeyStatus('') };
  }
  const resp = await fetch('/api/openrouter/api-key', { method: 'DELETE', credentials: 'include' });
  const json = await resp.json();
  if (!resp.ok || !json.ok) {
    throw new Error(json.error || 'تعذر إزالة مفتاح OpenRouter المخصص.');
  }
  return {
    configured: Boolean(json.configured),
    keyStatus: json.keyStatus as OpenRouterApiKeyStatus,
  };
}

export async function fetchOpenRouterModels(force = false): Promise<OpenRouterModelsPayload> {
  const mode = await detectTransportMode();
  if (mode === 'direct') {
    let resp: Response;
    try {
      resp = await fetch(`${OPENROUTER_DIRECT_BASE}/models`, {
        method: 'GET',
        headers: { Accept: 'application/json' },
      });
    } catch (err) {
      throw new Error(`تعذر جلب نماذج OpenRouter: ${err instanceof Error ? err.message : String(err)}`);
    }
    if (!resp.ok) throw new Error(`فشل جلب نماذج OpenRouter (HTTP ${resp.status}).`);
    const json = (await resp.json()) as { data?: Array<Record<string, unknown>> };
    const models = mapDirectModels(Array.isArray(json?.data) ? json.data : []);
    return { models, fetchedAt: new Date().toISOString(), total: models.length };
  }

  const resp = await fetch(`/api/openrouter/models${force ? '?refresh=1' : ''}`, {
    credentials: 'include',
    cache: 'no-store',
  });
  const json = await resp.json();
  if (!resp.ok || !json.ok) {
    throw new Error(json.error || 'تعذر جلب نماذج OpenRouter.');
  }
  return {
    models: Array.isArray(json.models) ? (json.models as OpenRouterModelInfo[]) : [],
    fetchedAt: json.fetchedAt || new Date().toISOString(),
    total: Number(json.total || 0),
  };
}

async function consumeServerSse(resp: Response, callbacks: OpenRouterSseCallbacks): Promise<void> {
  const reader = resp.body!.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';

  const dispatchFrame = (rawFrame: string) => {
    let eventName = 'message';
    const dataLines: string[] = [];

    for (const rawLine of rawFrame.split('\n')) {
      const line = rawLine.replace(/\r$/, '');
      if (!line || line.startsWith(':')) continue;
      if (line.startsWith('event:')) {
        eventName = line.slice(6).trim();
      } else if (line.startsWith('data:')) {
        dataLines.push(line.slice(5).trimStart());
      }
    }

    if (dataLines.length === 0) return;
    let parsed: any;
    try {
      parsed = JSON.parse(dataLines.join('\n'));
    } catch {
      return;
    }

    switch (eventName) {
      case 'session_start':
        callbacks.onSessionStart?.(parsed);
        break;
      case 'text_delta':
        if (parsed?.text) callbacks.onTextDelta?.(String(parsed.text));
        break;
      case 'reasoning_delta':
        if (parsed?.text) callbacks.onReasoningDelta?.(String(parsed.text));
        break;
      case 'tool_call':
        if (parsed?.name) callbacks.onToolCall?.({ step: parsed.step, id: String(parsed.id||''), name: String(parsed.name), input: parsed.input, status: 'running' });
        break;
      case 'tool_result':
        if (parsed?.name) callbacks.onToolResult?.({ step: parsed.step, id: String(parsed.id||''), name: String(parsed.name), status: parsed.status === 'error' ? 'error' : 'completed', output: parsed.output });
        break;
      case 'usage':
        callbacks.onUsage?.(parsed);
        break;
      case 'error':
        callbacks.onError?.(parsed);
        break;
      case 'done':
        callbacks.onDone?.(parsed);
        break;
      default:
        break;
    }
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    let sepIdx = buffer.indexOf('\n\n');
    while (sepIdx !== -1) {
      const frame = buffer.slice(0, sepIdx);
      buffer = buffer.slice(sepIdx + 2);
      if (frame.trim()) dispatchFrame(frame);
      sepIdx = buffer.indexOf('\n\n');
    }
  }

  if (buffer.trim()) dispatchFrame(buffer);
}

async function consumeDirectStream(
  resp: Response,
  model: string,
  callbacks: OpenRouterSseCallbacks,
): Promise<void> {
  const startedAt = Date.now();
  const requestId = `ordirect-${startedAt}-${Math.random().toString(36).slice(2, 7)}`;
  callbacks.onSessionStart?.({
    requestId,
    model,
    temperature: 0,
    maxTokens: 0,
    topP: 0,
    systemPromptUsed: false,
    startedAt: new Date(startedAt).toISOString(),
  });

  const reader = resp.body!.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  let aggregatedText = '';
  let finishReason: string | null = null;
  let resolvedModel = model;
  let usage: OpenRouterUsage | undefined;

  const handleDataLine = (dataLine: string) => {
    const trimmed = dataLine.trim();
    if (!trimmed || trimmed === '[DONE]') return;
    let chunk: any;
    try {
      chunk = JSON.parse(trimmed);
    } catch {
      return;
    }
    if (chunk?.error) {
      callbacks.onError?.({
        code: String(chunk.error.code || 'UPSTREAM_ERROR'),
        message: String(chunk.error.message || 'خطأ غير معروف من مزوّد OpenRouter.'),
      });
      return;
    }
    if (chunk?.model) resolvedModel = String(chunk.model);
    if (chunk?.usage) {
      usage = {
        promptTokens: chunk.usage.prompt_tokens,
        completionTokens: chunk.usage.completion_tokens,
        totalTokens: chunk.usage.total_tokens,
      };
    }
    const choice = chunk?.choices?.[0];
    if (choice?.finish_reason) finishReason = choice.finish_reason;
    const reasoning =
      extractText(choice?.delta?.reasoning) || extractText(choice?.delta?.reasoning_content);
    if (reasoning) callbacks.onReasoningDelta?.(reasoning);
    const content = extractText(choice?.delta?.content);
    if (content) {
      aggregatedText += content;
      callbacks.onTextDelta?.(content);
    }
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let sepIdx = buffer.indexOf('\n\n');
    while (sepIdx !== -1) {
      const frame = buffer.slice(0, sepIdx);
      buffer = buffer.slice(sepIdx + 2);
      for (const rawLine of frame.split('\n')) {
        const line = rawLine.replace(/\r$/, '');
        if (line.startsWith('data:')) handleDataLine(line.slice(5));
      }
      sepIdx = buffer.indexOf('\n\n');
    }
  }
  if (buffer.trim()) {
    for (const rawLine of buffer.split('\n')) {
      const line = rawLine.replace(/\r$/, '');
      if (line.startsWith('data:')) handleDataLine(line.slice(5));
    }
  }

  if (usage) callbacks.onUsage?.(usage);
  callbacks.onDone?.({
    requestId,
    model: resolvedModel,
    finishReason,
    textLength: aggregatedText.length,
    totalDurationMs: Date.now() - startedAt,
    finishedAt: new Date().toISOString(),
  });
}

async function streamDirect(
  params: {
    model: string;
    temperature?: number;
    maxTokens?: number;
    topP?: number;
    systemPrompt?: string;
    messages: OpenRouterChatMessage[];
  },
  callbacks: OpenRouterSseCallbacks,
  signal?: AbortSignal,
): Promise<void> {
  const key = readLocalKey();
  if (!key) {
    callbacks.onError?.({
      code: 'MISSING_API_KEY',
      message: 'مفتاح OpenRouter API غير مضبوط. يرجى إضافته من لوحة إعدادات القسم.',
    });
    return;
  }

  const messages: OpenRouterChatMessage[] = [];
  if (params.systemPrompt?.trim()) messages.push({ role: 'system', content: params.systemPrompt.trim() });
  messages.push(...params.messages);

  const resp = await fetch(`${OPENROUTER_DIRECT_BASE}/chat/completions`, {
    method: 'POST',
    headers: directHeaders(key),
    body: JSON.stringify({
      model: params.model,
      messages,
      temperature: params.temperature,
      max_tokens: params.maxTokens,
      top_p: params.topP,
      stream: true,
      stream_options: { include_usage: true },
    }),
    signal,
  });

  if (!resp.ok || !resp.body) {
    let text = '';
    try {
      text = await resp.text();
    } catch {
      // ignore
    }
    throw new Error(directErrorMessage(resp.status, text));
  }

  await consumeDirectStream(resp, params.model, callbacks);
}

export async function streamOpenRouterChat(
  params: {
    model: string;
    temperature?: number;
    maxTokens?: number;
    topP?: number;
    systemPrompt?: string;
    messages: OpenRouterChatMessage[];
  },
  callbacks: OpenRouterSseCallbacks,
  signal?: AbortSignal,
): Promise<void> {
  const mode = await detectTransportMode();
  if (mode === 'direct') {
    await streamDirect(params, callbacks, signal);
    return;
  }

  const resp = await fetch('/api/openrouter/chat/stream', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
    credentials: 'include',
    body: JSON.stringify(params),
    signal,
  });

  const contentType = resp.headers.get('content-type') || '';
  if (!resp.ok || !resp.body || !contentType.includes('text/event-stream')) {
    // The server route may be unavailable (e.g. server not restarted yet): fall back to direct mode.
    if (resp.status === 404 || !contentType.includes('text/event-stream')) {
      resolvedMode = 'direct';
      await streamDirect(params, callbacks, signal);
      return;
    }
    let msg = `فشل فتح قناة البث SSE (HTTP ${resp.status}).`;
    try {
      const json = await resp.json();
      if (json?.error) msg = json.error;
    } catch {
      // ignore
    }
    throw new Error(msg);
  }

  await consumeServerSse(resp, callbacks);
}
