#!/usr/bin/env node
/**
 * Generate a song with ACE Music API.
 *
 * Usage:
 *   ACE_API_KEY=... node scripts/ace-music-generate.mjs \
 *     --style "lo-fi hip hop, mellow male vocal, warm Rhodes" \
 *     --lyrics "[Verse]\nCoffee on the window sill\n[Chorus]\nTake it slow" \
 *     --out song.mp3
 *
 * Or pass --caption/--lyrics; defaults are provided for a quick smoke test.
 * The key is read from ACE_API_KEY (or .env when run via: node --env-file=.env ...).
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

const BASE = (process.env.ACE_API_BASE_URL || 'https://api.acemusic.ai').replace(/\/$/, '');
const API_KEY = process.env.ACE_API_KEY;
if (!API_KEY) {
  console.error('Missing ACE_API_KEY. Set it in the environment or .env.');
  process.exit(1);
}

function arg(name, fallback = '') {
  const i = process.argv.indexOf(`--${name}`);
  if (i === -1) return fallback;
  const v = process.argv[i + 1];
  return v == null || v.startsWith('--') ? fallback : v;
}

const caption = arg('caption', '') || arg('style', '') || 'Lo-fi hip hop, mellow male vocal, dusty drums, warm Rhodes, 90bpm';
const lyrics = arg(
  'lyrics',
  '[Verse]\nCoffee on the window sill\nMorning light, the world stands still\n\n[Chorus]\nTake it slow, take it slow\nLet the quiet feelings grow',
);
const outPath = path.resolve(arg('out', 'ace-song.mp3'));
const model = arg('model', 'acemusic1.0');
const pollEveryMs = 5000;
const maxWaitMs = 15 * 60 * 1000;

const headers = {
  Authorization: `Bearer ${API_KEY}`,
  'Content-Type': 'application/json',
};

async function apiJson(url, options = {}) {
  const res = await fetch(url, { ...options, signal: options.signal ?? AbortSignal.timeout(120_000) });
  const text = await res.text();
  let body;
  try { body = JSON.parse(text); } catch { body = { raw: text }; }
  if (!res.ok) {
    const msg = body?.error?.message || body?.message || text.slice(0, 400);
    const err = new Error(`HTTP ${res.status}: ${msg}`);
    err.status = res.status;
    err.body = body;
    throw err;
  }
  return body;
}

async function main() {
  const idempotencyKey = process.env.ACE_IDEMPOTENCY_KEY || randomUUID();
  console.log('Idempotency-Key:', idempotencyKey);

  const submitBody = {
    capability: 'song_generate',
    params: {
      model,
      caption,
      lyrics,
      formats: ['mp3'],
    },
  };

  console.log('Submitting song generation task...');
  const task = await apiJson(`${BASE}/v1/tasks`, {
    method: 'POST',
    headers: { ...headers, 'Idempotency-Key': idempotencyKey },
    body: JSON.stringify(submitBody),
  });

  const taskId = task.task_id;
  if (!taskId) throw new Error(`No task_id in response: ${JSON.stringify(task)}`);
  console.log('Task:', taskId, 'status:', task.status);

  const deadline = Date.now() + maxWaitMs;
  let current = task;
  while (current.status === 'queued' || current.status === 'running') {
    if (Date.now() >= deadline) {
      throw new Error(`Timed out waiting. Resume with ACE_TASK_ID=${taskId}`);
    }
    await new Promise((r) => setTimeout(r, pollEveryMs));
    try {
      current = await apiJson(`${BASE}/v1/tasks/${encodeURIComponent(taskId)}`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${API_KEY}` },
        signal: AbortSignal.timeout(30_000),
      });
      console.log('  status:', current.status);
    } catch (e) {
      // transient poll error: retry on next loop
      console.warn('  poll error (will retry):', e.message);
    }
  }

  if (current.status !== 'succeeded') {
    throw new Error(`Task failed: ${JSON.stringify(current.error || current, null, 2)}`);
  }

  const result = current.result;
  await fs.writeFile('ace-result.json', JSON.stringify(result, null, 2), 'utf8');
  console.log('Saved metadata: ace-result.json');

  const audioUrl = result?.songs?.[0]?.audio_url;
  if (!audioUrl) {
    throw new Error('No songs[0].audio_url in result. See ace-result.json');
  }

  console.log('Downloading audio...');
  const audioRes = await fetch(audioUrl, { signal: AbortSignal.timeout(300_000) });
  if (!audioRes.ok) {
    throw new Error(`Download failed: HTTP ${audioRes.status} ${await audioRes.text().catch(() => '')}`);
  }
  const buf = Buffer.from(await audioRes.arrayBuffer());
  await fs.writeFile(outPath, buf);
  console.log(`Saved audio: ${outPath} (${buf.length} bytes)`);
  console.log('Done. (Download link expires; result.expires_at =', result?.expires_at || 'see ace-result.json', ')');
}

main().catch((e) => {
  console.error('ERROR:', e.message);
  if (e.body) console.error(JSON.stringify(e.body, null, 2).slice(0, 800));
  process.exit(1);
});
