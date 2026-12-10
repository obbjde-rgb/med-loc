/**
 * Mirli (formerly Soundbox) local music/SFX generation.
 * Runs on your own machine/GPU: https://github.com/HamSanders/soundbox
 * Default base URL: http://127.0.0.1:17494
 *
 * API (see docs/API.md): POST /api/generate -> {job_id}, poll GET /api/jobs/:id,
 * download GET /files/<sound_id>.wav
 */

const DEFAULT_BASE = 'http://127.0.0.1:17494';

export type MirliGenerateOptions = {
  prompt: string;
  lyrics?: string;
  instrumental?: boolean;
  durationSec?: number;
  fullTrack?: boolean;
  model?: string;
};

export type MirliGenerateResult = {
  provider: 'mirli';
  model: string;
  mimeType: string;
  audioBase64: string;
  audioUrl: string;
  lyrics?: string;
  soundId: string;
};

export function getMirliBaseUrl(): string {
  return (process.env.MIRLI_BASE_URL || process.env.SOUNDBOX_BASE_URL || '').trim().replace(/\/$/, '');
}

export function isMirliConfigured(): boolean {
  return Boolean(getMirliBaseUrl());
}

async function apiJson(base: string, url: string, options: RequestInit & { timeoutMs?: number } = {}): Promise<any> {
  const res = await fetch(url, {
    ...options,
    signal: options.signal ?? AbortSignal.timeout(options.timeoutMs ?? 120_000),
  });
  const text = await res.text();
  let body: any;
  try { body = JSON.parse(text); } catch { body = { raw: text }; }
  if (!res.ok) {
    const msg = body?.detail || body?.error?.message || body?.message || text.slice(0, 400);
    throw new Error(`Mirli HTTP ${res.status}: ${typeof msg === 'string' ? msg : JSON.stringify(msg).slice(0, 400)}`);
  }
  return body;
}

export async function generateMusicViaMirli(options: MirliGenerateOptions): Promise<MirliGenerateResult> {
  const base = getMirliBaseUrl() || DEFAULT_BASE;
  const prompt = String(options.prompt || '').trim();
  if (!prompt) throw new Error('وصف المقطوعة الموسيقية مطلوب.');

  // Pick a model: prefer explicit, else ACE-Step for lyric/vocal songs, else stable-audio SFX/music.
  const explicit = String(options.model || process.env.MIRLI_MODEL || '').trim();
  const hasLyrics = typeof options.lyrics === 'string' && options.lyrics.trim().length > 0 && !options.instrumental;
  const model = explicit || (hasLyrics ? 'audiocpp-ace-step' : 'audiocpp-stable-audio-3-sfx');

  const duration = options.durationSec && options.durationSec > 0
    ? Math.min(300, Math.round(options.durationSec))
    : options.fullTrack ? 60 : 20;

  const body: Record<string, unknown> = {
    model,
    prompt,
    duration_s: duration,
    variations: 1,
  };
  if (hasLyrics) body.lyrics = String(options.lyrics).slice(0, 4000);
  if (options.instrumental && model.startsWith('audiocpp-ace-step')) {
    // ACE-Step uses lyrics for vocals; instrumental means no lyrics.
  }

  const submit = await apiJson(base, `${base}/api/generate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Soundbox': '1' },
    body: JSON.stringify(body),
  });
  const jobId = String(submit?.job_id || '');
  if (!jobId) throw new Error(`Mirli لم يُرجع job_id: ${JSON.stringify(submit).slice(0, 300)}`);

  const deadline = Date.now() + 15 * 60 * 1000;
  let job: any = null;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 3000));
    try {
      job = await apiJson(base, `${base}/api/jobs/${encodeURIComponent(jobId)}`, {
        method: 'GET',
        headers: { 'X-Soundbox': '1' },
        timeoutMs: 30_000,
      });
    } catch {
      continue;
    }
    const status = String(job?.status || '');
    if (status === 'done' || status === 'succeeded') break;
    if (status === 'error' || status === 'cancelled' || status === 'failed') {
      const err = job?.error || job?.failure?.message || JSON.stringify(job?.failure || job || {}).slice(0, 400);
      throw new Error(`فشلت مهمة Mirli: ${err}`);
    }
  }

  const finalStatus = String(job?.status || '');
  if (finalStatus !== 'done' && finalStatus !== 'succeeded') {
    throw new Error(`انتهت مهلة انتظار Mirli (job ${jobId}, status=${finalStatus || 'unknown'}).`);
  }

  const soundId = String(job?.result?.sounds?.[0]?.id || job?.result?.sounds?.[0] || job?.result?.sound_id || '');
  if (!soundId) throw new Error(`Mirli أنهى المهمة دون sound id: ${JSON.stringify(job?.result || {}).slice(0, 400)}`);

  const fileUrl = `${base}/files/${encodeURIComponent(soundId)}.wav`;
  const audioRes = await fetch(fileUrl, { headers: { 'X-Soundbox': '1' }, signal: AbortSignal.timeout(300_000) });
  if (!audioRes.ok) throw new Error(`تعذر تنزيل صوت Mirli (HTTP ${audioRes.status}).`);
  const buffer = Buffer.from(await audioRes.arrayBuffer());
  if (buffer.length === 0) throw new Error('ملف الصوت من Mirli فارغ.');

  return {
    provider: 'mirli',
    model,
    mimeType: 'audio/wav',
    audioBase64: buffer.toString('base64'),
    audioUrl: fileUrl,
    lyrics: hasLyrics ? String(options.lyrics) : undefined,
    soundId,
  };
}
