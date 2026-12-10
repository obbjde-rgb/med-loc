/**
 * Free music generation via the public ACE-Step v1.5 Hugging Face Space.
 *
 * Uses the Gradio "generation_wrapper" endpoint in "simple" mode so we only need
 * a text prompt. A free HF account token is required because the Space runs on
 * ZeroGPU (anonymous GPU calls are rejected). Set HF_TOKEN (or
 * HUGGINGFACE_API_KEY) in `.env` or the process environment.
 */

const SPACE_BASE = 'https://ace-music-ace-step-v1-5.hf.space';
const ENDPOINT = 'generation_wrapper';
const INFO_TTL_MS = 30 * 60 * 1000;
const POLL_TIMEOUT_MS = 300 * 1000;

export type AceStepMusicOptions = {
  prompt: string;
  lyrics?: string;
  instrumental?: boolean;
  durationSec?: number;
  vocalLanguage?: string;
  fullTrack?: boolean;
};

export type AceStepMusicResult = {
  provider: 'huggingface' | 'pollinations';
  model: string;
  mimeType: string;
  audioBase64: string;
  audioUrl: string;
  lyrics?: string;
};

export function getPollinationsApiKey(): string {
  return (
    process.env.POLLINATIONS_API_KEY ||
    process.env.POLLINATIONS_TOKEN ||
    ''
  ).trim();
}

type EndpointInfo = {
  parameters: Array<{ parameter_name?: string; label?: string; parameter_default?: unknown }>;
};

export function getHfToken(): string {
  return (
    process.env.HF_TOKEN ||
    process.env.HUGGINGFACE_API_KEY ||
    process.env.HF_API_TOKEN ||
    ''
  ).trim();
}

export function isAceStepConfigured(): boolean {
  return Boolean(getHfToken());
}

let cachedInfo: EndpointInfo | null = null;
let cachedInfoAt = 0;

function authHeaders(token: string): Record<string, string> {
  return token ? { Authorization: `Bearer ${token}` } : {};
}

async function getEndpointInfo(token: string): Promise<EndpointInfo> {
  if (cachedInfo && Date.now() - cachedInfoAt < INFO_TTL_MS) return cachedInfo;
  const res = await fetch(`${SPACE_BASE}/gradio_api/info`, {
    headers: authHeaders(token),
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) {
    throw new Error(`تعذر جلب معلومات مساحة ACE-Step (HTTP ${res.status}).`);
  }
  const data: any = await res.json();
  const endpoint = data?.named_endpoints?.[`/${ENDPOINT}`];
  if (!endpoint?.parameters?.length) {
    throw new Error('لم يتم العثور على نقطة التوليد في مساحة ACE-Step.');
  }
  cachedInfo = endpoint as EndpointInfo;
  cachedInfoAt = Date.now();
  return cachedInfo;
}

function buildPayload(info: EndpointInfo, options: AceStepMusicOptions): unknown[] {
  const duration = options.durationSec && options.durationSec > 0
    ? Math.min(600, Math.round(options.durationSec))
    : options.fullTrack
      ? 90
      : 30;

  return info.parameters.map((param) => {
    const name = String(param.parameter_name || '');
    const label = String(param.label || '');

    if (name === 'generation_mode') return 'simple';
    if (name === 'simple_query_input') return options.prompt;
    if (name === 'simple_vocal_language') return options.vocalLanguage || 'unknown';
    if (name === 'param_4') return options.prompt;
    if (name === 'param_5') return options.lyrics ?? '';
    if (label === 'Audio Duration (seconds)') return duration;
    if (label === 'batch size') return 1;
    if (label === 'Instrumental') return Boolean(options.instrumental);
    return param.parameter_default ?? null;
  });
}

function toAbsoluteUrl(url: string): string {
  if (/^https?:\/\//i.test(url)) return url;
  if (url.startsWith('/')) return `${SPACE_BASE}${url}`;
  return `${SPACE_BASE}/${url}`;
}

function extractAudio(outputs: unknown[]): { url: string; mimeType?: string } | null {
  for (const item of outputs) {
    if (!item) continue;
    const candidates = Array.isArray(item) ? item : [item];
    for (const candidate of candidates) {
      if (typeof candidate === 'string') {
        if (/\.zip(\?|$)/i.test(candidate)) continue;
        if (
          candidate.includes('/gradio_api/file=') ||
          /^https?:\/\/.+\.(mp3|wav|flac|ogg|m4a)(\?|$)/i.test(candidate)
        ) {
          return { url: toAbsoluteUrl(candidate) };
        }
        continue;
      }
      if (candidate && typeof candidate === 'object') {
        const obj = candidate as Record<string, any>;
        const rawUrl = typeof obj.url === 'string'
          ? obj.url
          : typeof obj.path === 'string' && obj.path.includes('gradio_api')
            ? obj.path
            : '';
        if (!rawUrl || /\.zip(\?|$)/i.test(rawUrl)) continue;
        const mime = typeof obj.mime_type === 'string'
          ? obj.mime_type
          : typeof obj.mimeType === 'string'
            ? obj.mimeType
            : undefined;
        if (
          mime?.startsWith('audio') ||
          /\.(mp3|wav|flac|ogg|m4a)(\?|$)/i.test(rawUrl) ||
          rawUrl.includes('/gradio_api/file=')
        ) {
          return { url: toAbsoluteUrl(rawUrl), mimeType: mime };
        }
      }
    }
  }
  return null;
}

function extractLyrics(outputs: unknown[]): string | undefined {
  let best = '';
  for (const item of outputs) {
    if (typeof item === 'string' && /\[(verse|chorus|bridge|intro|outro)\b/i.test(item)) {
      if (item.length > best.length) best = item;
    }
  }
  return best ? best.slice(0, 4000) : undefined;
}

function mimeFromUrl(url: string, fallback?: string): string {
  if (fallback?.startsWith('audio')) return fallback;
  const lower = url.toLowerCase();
  if (lower.includes('.wav')) return 'audio/wav';
  if (lower.includes('.flac')) return 'audio/flac';
  if (lower.includes('.ogg')) return 'audio/ogg';
  if (lower.includes('.m4a')) return 'audio/mp4';
  return 'audio/mpeg';
}

async function readSse(
  res: Response,
  onEvent: (event: string, data: string) => boolean,
): Promise<void> {
  const reader = res.body?.getReader();
  if (!reader) throw new Error('تعذر قراءة استجابة ACE-Step.');
  const decoder = new TextDecoder();
  let buffer = '';

  const handleBlock = (raw: string): boolean => {
    const lines = raw.split('\n');
    let event = 'message';
    const dataLines: string[] = [];
    for (const line of lines) {
      if (line.startsWith('event:')) event = line.slice(6).trim();
      else if (line.startsWith('data:')) dataLines.push(line.slice(5).replace(/^ /, ''));
    }
    return dataLines.length > 0 && onEvent(event, dataLines.join('\n'));
  };

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let idx: number;
    while ((idx = buffer.indexOf('\n\n')) >= 0) {
      const raw = buffer.slice(0, idx);
      buffer = buffer.slice(idx + 2);
      if (handleBlock(raw)) return;
    }
  }
  if (buffer.trim().length > 0) handleBlock(buffer);
}

export async function generateMusicViaAceStepSpace(
  options: AceStepMusicOptions,
): Promise<AceStepMusicResult> {
  const token = getHfToken();
  if (!token) {
    throw new Error('HF_TOKEN غير مضبوط. أضف توكن Hugging Face مجاني في .env لتشغيل ACE-Step.');
  }
  const prompt = String(options.prompt || '').trim();
  if (!prompt) throw new Error('وصف المقطوعة الموسيقية مطلوب.');

  const info = await getEndpointInfo(token);
  const data = buildPayload(info, { ...options, prompt });

  const submitRes = await fetch(`${SPACE_BASE}/gradio_api/call/${ENDPOINT}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authHeaders(token) },
    body: JSON.stringify({ data }),
    signal: AbortSignal.timeout(60_000),
  });
  if (!submitRes.ok) {
    const text = (await submitRes.text().catch(() => '')).slice(0, 300);
    throw new Error(`فشل إرسال طلب ACE-Step (HTTP ${submitRes.status}). ${text}`.trim());
  }
  const submission: any = await submitRes.json();
  const eventId = String(submission?.event_id || '');
  if (!eventId) throw new Error('لم تُرجع مساحة ACE-Step معرّف الحدث.');

  const pollRes = await fetch(`${SPACE_BASE}/gradio_api/call/${ENDPOINT}/${eventId}`, {
    headers: { Accept: 'text/event-stream', ...authHeaders(token) },
    signal: AbortSignal.timeout(POLL_TIMEOUT_MS),
  });
  if (!pollRes.ok) {
    throw new Error(`فشل متابعة طلب ACE-Step (HTTP ${pollRes.status}).`);
  }

  let completeData: string | null = null;
  let errorData: string | null = null;
  await readSse(pollRes, (event, payload) => {
    if (event === 'error') {
      errorData = payload;
      return true;
    }
    if (event === 'complete') {
      completeData = payload;
      return true;
    }
    return false;
  });

  if (errorData !== null) {
    const detail = errorData && errorData !== 'null' ? `: ${String(errorData).slice(0, 300)}` : '';
    const hint = !detail
      ? ' (غالباً نفدت حصة ZeroGPU المجانية لحساب Hugging Face أو أن المساحة مشغولة/مقيّدة حالياً).'
      : '';
    throw new Error(
      `رفضت مساحة ACE-Step الطلب${detail}.${hint} جرّب لاحقاً، أو استخدم Pollinations/OpenRouter/Gemini كمسار بديل.`,
    );
  }
  if (completeData === null) {
    throw new Error('انتهى اتصال ACE-Step دون نتيجة توليد.');
  }

  let outputs: unknown;
  try {
    outputs = JSON.parse(completeData);
  } catch {
    throw new Error('تعذر تحليل نتيجة ACE-Step.');
  }
  if (!Array.isArray(outputs)) {
    throw new Error('نتيجة ACE-Step غير صالحة.');
  }

  const audio = extractAudio(outputs);
  if (!audio) {
    throw new Error('لم تُرجع مساحة ACE-Step ملفاً صوتياً.');
  }

  const fileRes = await fetch(audio.url, {
    headers: authHeaders(token),
    signal: AbortSignal.timeout(120_000),
  });
  if (!fileRes.ok) {
    throw new Error(`تعذر تنزيل الصوت من ACE-Step (HTTP ${fileRes.status}).`);
  }
  const buffer = Buffer.from(await fileRes.arrayBuffer());
  if (buffer.length === 0) {
    throw new Error('ملف الصوت من ACE-Step فارغ.');
  }

  return {
    provider: 'huggingface',
    model: 'ACE-Step v1.5',
    mimeType: mimeFromUrl(audio.url, audio.mimeType),
    audioBase64: buffer.toString('base64'),
    audioUrl: audio.url,
    lyrics: extractLyrics(outputs),
  };
}
