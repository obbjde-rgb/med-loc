/**
 * ACE Music API (https://acemusic.ai) - official hosted generation.
 * Requires ACE_API_KEY. Docs: https://acemusic.ai/api-docs/quickstart
 */

import { randomUUID } from 'node:crypto';

const BASE = (process.env.ACE_API_BASE_URL || 'https://api.acemusic.ai').replace(/\/$/, '');

export type AceMusicGenerateOptions = {
  prompt: string;
  lyrics?: string;
  instrumental?: boolean;
  durationSec?: number;
  vocalLanguage?: string;
  fullTrack?: boolean;
};

export type AceMusicGenerateResult = {
  provider: 'acemusic';
  model: string;
  mimeType: string;
  audioBase64: string;
  audioUrl: string;
  lyrics?: string;
  taskId: string;
};

export function getAceApiKey(): string {
  return (process.env.ACE_API_KEY || '').trim();
}

export function isAceMusicConfigured(): boolean {
  return Boolean(getAceApiKey());
}

async function apiJson(url: string, options: RequestInit & { timeoutMs?: number } = {}): Promise<any> {
  const res = await fetch(url, {
    ...options,
    signal: options.signal ?? AbortSignal.timeout(options.timeoutMs ?? 120_000),
  });
  const text = await res.text();
  let body: any;
  try { body = JSON.parse(text); } catch { body = { raw: text }; }
  if (!res.ok) {
    const msg = body?.error?.message || body?.message || text.slice(0, 400);
    throw new Error(`ACE Music API HTTP ${res.status}: ${msg}`);
  }
  return body;
}

export async function generateMusicViaAceMusicApi(
  options: AceMusicGenerateOptions,
): Promise<AceMusicGenerateResult> {
  const apiKey = getAceApiKey();
  if (!apiKey) throw new Error('ACE_API_KEY غير مضبوط.');
  const prompt = String(options.prompt || '').trim();
  if (!prompt) throw new Error('وصف المقطوعة الموسيقية مطلوب.');

  const instrumental = Boolean(options.instrumental);
  const lyrics = typeof options.lyrics === 'string' && options.lyrics.trim()
    ? options.lyrics.trim()
    : instrumental
      ? '[inst]'
      : `[Verse]\n${prompt}\n\n[Chorus]\n${prompt}`;

  const model = 'acemusic1.0';
  const idempotencyKey = randomUUID();
  const submitBody = {
    capability: 'song_generate',
    params: {
      model,
      caption: prompt,
      lyrics,
      formats: ['mp3'],
    },
  };

  const task = await apiJson(`${BASE}/v1/tasks`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
      'Idempotency-Key': idempotencyKey,
    },
    body: JSON.stringify(submitBody),
  });

  const taskId = String(task?.task_id || '');
  if (!taskId) throw new Error(`ACE Music API لم يُرجع task_id: ${JSON.stringify(task).slice(0, 300)}`);

  const deadline = Date.now() + 15 * 60 * 1000;
  let current = task;
  while (current?.status === 'queued' || current?.status === 'running') {
    if (Date.now() >= deadline) {
      throw new Error(`انتهت مهلة انتظار ACE Music API. استأنف بالمهمة: ${taskId}`);
    }
    await new Promise((r) => setTimeout(r, 5000));
    try {
      current = await apiJson(`${BASE}/v1/tasks/${encodeURIComponent(taskId)}`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${apiKey}` },
        timeoutMs: 30_000,
      });
    } catch {
      // transient poll error; retry next loop
    }
  }

  if (current?.status !== 'succeeded') {
    const errMsg = current?.error?.message || JSON.stringify(current?.error || current || {}).slice(0, 400);
    throw new Error(`فشلت مهمة ACE Music API: ${errMsg}`);
  }

  const audioUrl = String(current?.result?.songs?.[0]?.audio_url || '');
  if (!audioUrl) {
    throw new Error('لم تُرجع ACE Music API رابط صوت (songs[0].audio_url).');
  }

  const audioRes = await fetch(audioUrl, { signal: AbortSignal.timeout(300_000) });
  if (!audioRes.ok) {
    throw new Error(`تعذر تنزيل صوت ACE Music API (HTTP ${audioRes.status}).`);
  }
  const buffer = Buffer.from(await audioRes.arrayBuffer());
  if (buffer.length === 0) throw new Error('ملف الصوت من ACE Music API فارغ.');

  return {
    provider: 'acemusic',
    model,
    mimeType: 'audio/mpeg',
    audioBase64: buffer.toString('base64'),
    audioUrl,
    lyrics: typeof current?.result?.songs?.[0]?.lyrics === 'string' ? current.result.songs[0].lyrics : lyrics,
    taskId,
  };
}
