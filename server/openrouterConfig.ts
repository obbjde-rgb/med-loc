import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';

const PROJECT_ROOT = path.resolve(process.cwd());
const SHARED_DIR = path.join(PROJECT_ROOT, '.midad-shared');

export const OPENROUTER_SETTINGS_PATH = path.join(SHARED_DIR, 'openrouter-settings.json');
export const OPENROUTER_API_KEY_SECRET_PATH = path.join(SHARED_DIR, 'openrouter-api-key.secret.json');
export const OPENROUTER_BASE_URL = 'https://openrouter.ai/api/v1';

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

function ensureSharedDir(): void {
  if (!fs.existsSync(SHARED_DIR)) {
    fs.mkdirSync(SHARED_DIR, { recursive: true });
  }
}

function maskApiKey(key: string): string {
  const clean = key.trim();
  if (!clean) return '';
  if (clean.length <= 8) return `${clean.slice(0, 2)}••••`;
  return `${clean.slice(0, 8)}••••••${clean.slice(-4)}`;
}

function getEnvOpenRouterApiKey(): string {
  return String(process.env.OPENROUTER_API_KEY || '').trim();
}

let customRuntimeApiKey: string | null = null;
let cachedKeyLabel: string | undefined;
let cachedKeyFreeTier: boolean | undefined;

function loadStoredCustomApiKey(): string {
  if (customRuntimeApiKey !== null) return customRuntimeApiKey;
  try {
    if (fs.existsSync(OPENROUTER_API_KEY_SECRET_PATH)) {
      const parsed = JSON.parse(fs.readFileSync(OPENROUTER_API_KEY_SECRET_PATH, 'utf8')) as {
        apiKey?: string;
        label?: string;
        isFreeTier?: boolean;
      };
      customRuntimeApiKey = typeof parsed?.apiKey === 'string' ? parsed.apiKey.trim() : '';
      cachedKeyLabel = typeof parsed?.label === 'string' ? parsed.label : undefined;
      cachedKeyFreeTier = typeof parsed?.isFreeTier === 'boolean' ? parsed.isFreeTier : undefined;
      return customRuntimeApiKey;
    }
  } catch {
    // ignore read error
  }
  customRuntimeApiKey = '';
  return customRuntimeApiKey;
}

export function getEffectiveOpenRouterApiKey(): string {
  const custom = loadStoredCustomApiKey();
  if (custom) return custom;
  return getEnvOpenRouterApiKey();
}

export function getOpenRouterApiKeyStatus(): OpenRouterApiKeyStatus {
  const custom = loadStoredCustomApiKey();
  if (custom) {
    return {
      configured: true,
      source: 'custom',
      maskedKey: maskApiKey(custom),
      label: cachedKeyLabel,
      isFreeTier: cachedKeyFreeTier,
    };
  }
  const envKey = getEnvOpenRouterApiKey();
  if (envKey) {
    return { configured: true, source: 'env', maskedKey: maskApiKey(envKey) };
  }
  return { configured: false, source: 'none', maskedKey: '' };
}

function buildOpenRouterHeaders(apiKey: string): Record<string, string> {
  const appUrl = String(process.env.APP_URL || 'http://127.0.0.1:3000').trim();
  return {
    Authorization: `Bearer ${apiKey}`,
    'Content-Type': 'application/json',
    Accept: 'application/json',
    'HTTP-Referer': appUrl,
    'X-Title': 'Midad Al-Rahman',
  };
}

export async function verifyOpenRouterApiKey(
  apiKey: string,
): Promise<{ ok: boolean; label?: string; isFreeTier?: boolean; error?: string }> {
  let resp: Response;
  try {
    resp = await fetch(`${OPENROUTER_BASE_URL}/key`, {
      method: 'GET',
      headers: buildOpenRouterHeaders(apiKey),
      signal: AbortSignal.timeout(15000),
    });
  } catch (err) {
    return { ok: false, error: `تعذر الاتصال بخادم OpenRouter: ${err instanceof Error ? err.message : String(err)}` };
  }

  if (!resp.ok) {
    if (resp.status === 401 || resp.status === 403) {
      return { ok: false, error: 'تم رفض مفتاح OpenRouter. تأكد من صحة المفتاح وصلاحياته.' };
    }
    return { ok: false, error: `فشل التحقق من مفتاح OpenRouter (HTTP ${resp.status}).` };
  }

  try {
    const json = (await resp.json()) as {
      data?: { label?: string; is_free_tier?: boolean };
    };
    return {
      ok: true,
      label: typeof json?.data?.label === 'string' ? json.data.label : undefined,
      isFreeTier: typeof json?.data?.is_free_tier === 'boolean' ? json.data.is_free_tier : undefined,
    };
  } catch {
    return { ok: true };
  }
}

export async function setRuntimeOpenRouterApiKey(rawKey: string): Promise<OpenRouterApiKeyStatus> {
  const cleaned = String(rawKey || '').trim();
  if (!cleaned || cleaned.length < 16 || !cleaned.startsWith('sk-or-')) {
    throw new Error('صيغة مفتاح OpenRouter غير صالحة. يجب أن يبدأ المفتاح بـ sk-or-.');
  }

  const probe = await verifyOpenRouterApiKey(cleaned);
  if (!probe.ok) {
    throw new Error(probe.error || 'تم رفض مفتاح OpenRouter من المزوّد.');
  }

  customRuntimeApiKey = cleaned;
  cachedKeyLabel = probe.label;
  cachedKeyFreeTier = probe.isFreeTier;

  try {
    ensureSharedDir();
    fs.writeFileSync(
      OPENROUTER_API_KEY_SECRET_PATH,
      JSON.stringify(
        { apiKey: cleaned, label: probe.label, isFreeTier: probe.isFreeTier, updatedAt: new Date().toISOString() },
        null,
        2,
      ),
      { encoding: 'utf8', mode: 0o600 },
    );
  } catch {
    // keep active in memory if fs write fails
  }

  return getOpenRouterApiKeyStatus();
}

export function clearRuntimeOpenRouterApiKey(): OpenRouterApiKeyStatus {
  customRuntimeApiKey = '';
  cachedKeyLabel = undefined;
  cachedKeyFreeTier = undefined;
  try {
    if (fs.existsSync(OPENROUTER_API_KEY_SECRET_PATH)) {
      fs.unlinkSync(OPENROUTER_API_KEY_SECRET_PATH);
    }
  } catch {
    // ignore
  }
  return getOpenRouterApiKeyStatus();
}

let cachedSettings: OpenRouterSettings | null = null;

function clampNumber(value: unknown, fallback: number, min: number, max: number): number {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

export function getOpenRouterSettings(): OpenRouterSettings {
  if (cachedSettings) return { ...cachedSettings };
  try {
    if (fs.existsSync(OPENROUTER_SETTINGS_PATH)) {
      const parsed = JSON.parse(fs.readFileSync(OPENROUTER_SETTINGS_PATH, 'utf8')) as Partial<OpenRouterSettings>;
      cachedSettings = {
        model:
          typeof parsed.model === 'string' && parsed.model.trim()
            ? parsed.model.trim()
            : DEFAULT_OPENROUTER_SETTINGS.model,
        temperature: clampNumber(parsed.temperature, DEFAULT_OPENROUTER_SETTINGS.temperature, 0, 2),
        maxTokens: Math.round(clampNumber(parsed.maxTokens, DEFAULT_OPENROUTER_SETTINGS.maxTokens, 1, 128000)),
        topP: clampNumber(parsed.topP, DEFAULT_OPENROUTER_SETTINGS.topP, 0, 1),
        systemPrompt: typeof parsed.systemPrompt === 'string' ? parsed.systemPrompt : '',
        stream: parsed.stream !== false,
      };
      return { ...cachedSettings };
    }
  } catch {
    // fallback to defaults
  }
  cachedSettings = { ...DEFAULT_OPENROUTER_SETTINGS };
  return { ...cachedSettings };
}

export function updateOpenRouterSettings(patch: Partial<OpenRouterSettings>): OpenRouterSettings {
  const current = getOpenRouterSettings();
  const next: OpenRouterSettings = {
    model:
      typeof patch.model === 'string' && patch.model.trim() ? patch.model.trim() : current.model,
    temperature: clampNumber(patch.temperature, current.temperature, 0, 2),
    maxTokens: Math.round(clampNumber(patch.maxTokens, current.maxTokens, 1, 128000)),
    topP: clampNumber(patch.topP, current.topP, 0, 1),
    systemPrompt: typeof patch.systemPrompt === 'string' ? patch.systemPrompt : current.systemPrompt,
    stream: typeof patch.stream === 'boolean' ? patch.stream : current.stream,
  };
  cachedSettings = next;
  try {
    ensureSharedDir();
    fs.writeFileSync(OPENROUTER_SETTINGS_PATH, JSON.stringify(next, null, 2), 'utf8');
  } catch {
    // keep in memory if fs write fails
  }
  return { ...next };
}

export function resetOpenRouterSettings(): OpenRouterSettings {
  cachedSettings = { ...DEFAULT_OPENROUTER_SETTINGS };
  try {
    ensureSharedDir();
    fs.writeFileSync(OPENROUTER_SETTINGS_PATH, JSON.stringify(cachedSettings, null, 2), 'utf8');
  } catch {
    // ignore
  }
  return { ...cachedSettings };
}

function toPerMillion(raw: unknown): number {
  const n = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isFinite(n)) return 0;
  return Math.round(n * 1_000_000 * 10000) / 10000;
}

let modelsCache: { payload: OpenRouterModelsPayload; expiresAt: number } | null = null;

export async function fetchOpenRouterModels(force = false): Promise<OpenRouterModelsPayload> {
  const now = Date.now();
  if (!force && modelsCache && modelsCache.expiresAt > now) {
    return modelsCache.payload;
  }

  let resp: Response;
  try {
    resp = await fetch(`${OPENROUTER_BASE_URL}/models`, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(20000),
    });
  } catch (err) {
    throw new Error(`تعذر جلب نماذج OpenRouter: ${err instanceof Error ? err.message : String(err)}`);
  }

  if (!resp.ok) {
    throw new Error(`فشل جلب نماذج OpenRouter (HTTP ${resp.status}).`);
  }

  const json = (await resp.json()) as {
    data?: Array<Record<string, unknown>>;
  };
  const rawModels = Array.isArray(json?.data) ? json.data : [];

  const models: OpenRouterModelInfo[] = rawModels
    .map((raw): OpenRouterModelInfo | null => {
      const id = String(raw.id || '').trim();
      if (!id) return null;
      const pricing = (raw.pricing || {}) as Record<string, unknown>;
      const architecture = (raw.architecture || {}) as Record<string, unknown>;
      const topProvider = (raw.top_provider || {}) as Record<string, unknown>;
      const inputModalities = Array.isArray(architecture.input_modalities)
        ? architecture.input_modalities.map((m) => String(m))
        : [];
      const outputModalities = Array.isArray(architecture.output_modalities)
        ? architecture.output_modalities.map((m) => String(m))
        : [];
      const promptPrice = toPerMillion(pricing.prompt);
      const completionPrice = toPerMillion(pricing.completion);
      return {
        id,
        name: String(raw.name || id),
        description: String(raw.description || ''),
        contextLength: Number(raw.context_length || 0),
        maxCompletionTokens:
          typeof topProvider.max_completion_tokens === 'number' ? topProvider.max_completion_tokens : undefined,
        promptPricePerMillion: promptPrice,
        completionPricePerMillion: completionPrice,
        modality: String(architecture.modality || ''),
        inputModalities,
        outputModalities,
        free: promptPrice === 0 && completionPrice === 0,
        provider: id.includes('/') ? id.split('/')[0] : 'openrouter',
      };
    })
    .filter((m): m is OpenRouterModelInfo => Boolean(m));

  models.sort((a, b) => {
    if (a.free !== b.free) return a.free ? -1 : 1;
    return a.id.localeCompare(b.id);
  });

  const payload: OpenRouterModelsPayload = {
    models,
    fetchedAt: new Date().toISOString(),
    total: models.length,
  };
  modelsCache = { payload, expiresAt: now + 5 * 60 * 1000 };
  return payload;
}


export async function generateLyriaMusicViaOpenRouter(options: {
  prompt: string;
  fullTrack?: boolean;
}): Promise<{ ok: true; model: string; mimeType: string; audioBase64: string; lyrics?: string; provider: 'openrouter' }> {
  const apiKey = getEffectiveOpenRouterApiKey();
  if (!apiKey) {
    throw new Error('مفتاح OpenRouter API غير مضبوط. أضفه من إعدادات OpenRouter لاستخدام مسار Lyria المجاني.');
  }
  const prompt = String(options.prompt || '').trim();
  if (!prompt) throw new Error('وصف المقطوعة الموسيقية مطلوب.');
  const model = options.fullTrack ? 'google/lyria-3-pro-preview' : 'google/lyria-3-clip-preview';

  let resp: Response;
  try {
    resp = await fetch(`${OPENROUTER_BASE_URL}/chat/completions`, {
      method: 'POST',
      headers: buildOpenRouterHeaders(apiKey),
      body: JSON.stringify({
        model,
        messages: [{ role: 'user', content: prompt }],
        modalities: ['text', 'audio'],
        audio: { format: 'mp3' },
        stream: false,
      }),
      signal: AbortSignal.timeout(180000),
    });
  } catch (err) {
    throw new Error(`تعذر الاتصال بـ OpenRouter لتوليد موسيقى Lyria: ${err instanceof Error ? err.message : String(err)}`);
  }

  const rawText = await resp.text().catch(() => '');
  let json: any = null;
  try { json = rawText ? JSON.parse(rawText) : null; } catch { /* ignore */ }
  if (!resp.ok) {
    const msg = json?.error?.message || json?.message || rawText || `HTTP ${resp.status}`;
    if (resp.status === 402) {
      throw new Error(
        `مسار Lyria المجاني عبر OpenRouter يحتاج رصيداً لا يقل عن 0.50$ في حسابك لإخراج الصوت. أضف رصيداً من https://openrouter.ai/settings/credits ثم أعد المحاولة. (تفاصيل: ${msg})`,
      );
    }
    throw new Error(`فشل توليد Lyria عبر OpenRouter (${resp.status}): ${msg}`);
  }

  const choice = json?.choices?.[0] || {};
  const message = choice?.message || {};
  const content = message?.content;
  let lyrics = '';
  const audioChunks: Buffer[] = [];
  let mimeType = 'audio/mpeg';

  const pushAudio = (data: any, mime?: any) => {
    if (typeof data !== 'string' || !data.trim()) return;
    const clean = data.replace(/^data:[^;]+;base64,/, '').trim();
    if (!clean) return;
    if (typeof mime === 'string' && mime.trim()) mimeType = mime.trim();
    try { audioChunks.push(Buffer.from(clean, 'base64')); } catch { /* ignore */ }
  };

  // OpenAI-style audio field
  if (message?.audio && typeof message.audio === 'object') {
    pushAudio(message.audio.data || message.audio.audio_data || message.audio.b64_json, message.audio.mime_type || message.audio.format ? `audio/${String(message.audio.format).replace(/^audio\//,'')}` : undefined);
    if (typeof message.audio.transcript === 'string') lyrics += message.audio.transcript;
  }

  // content as string
  if (typeof content === 'string') {
    lyrics += content;
  }

  // content as array parts
  if (Array.isArray(content)) {
    for (const part of content) {
      if (!part || typeof part !== 'object') continue;
      const t = String((part as any).type || '').toLowerCase();
      if (t === 'text' && typeof (part as any).text === 'string') lyrics += (part as any).text;
      if (t === 'audio' || t === 'output_audio' || t === 'audio_url' || t === 'input_audio') {
        const a = (part as any).audio || (part as any).audio_url || part;
        if (typeof a === 'string') pushAudio(a);
        else if (a && typeof a === 'object') {
          pushAudio((a as any).data || (a as any).b64_json || (a as any).url, (a as any).mime_type || (a as any).mimeType || (a as any).format);
          if (typeof (a as any).transcript === 'string') lyrics += (a as any).transcript;
        }
      }
      if ((part as any).inline_data?.data) pushAudio((part as any).inline_data.data, (part as any).inline_data.mime_type || (part as any).inline_data.mimeType);
      if ((part as any).inlineData?.data) pushAudio((part as any).inlineData.data, (part as any).inlineData.mimeType || (part as any).inlineData.mime_type);
      if ((part as any).file_data?.file_uri && String((part as any).file_data.file_uri).startsWith('data:audio')) pushAudio((part as any).file_data.file_uri);
    }
  }

  // Some providers return data at choice-level
  if (choice?.audio && typeof choice.audio === 'object') {
    pushAudio(choice.audio.data || choice.audio.b64_json, choice.audio.mime_type || choice.audio.format);
  }

  if (audioChunks.length === 0) {
    // Surface useful debug info without the full payload
    const keys = json && typeof json === 'object' ? Object.keys(json).slice(0, 12) : [];
    const msgKeys = message && typeof message === 'object' ? Object.keys(message).slice(0, 12) : [];
    throw new Error(`OpenRouter أعاد استجابة بدون بيانات صوتية من نموذج ${model}. (keys=${keys.join(',')} messageKeys=${msgKeys.join(',')})`);
  }

  return {
    ok: true,
    model,
    mimeType,
    audioBase64: Buffer.concat(audioChunks).toString('base64'),
    lyrics: lyrics.trim() || undefined,
    provider: 'openrouter',
  };
}

export { buildOpenRouterHeaders };

