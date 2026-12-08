import dns from 'node:dns/promises';
import net from 'node:net';
import { Readable } from 'node:stream';
import type { ReadableStream as NodeWebReadableStream } from 'node:stream/web';
import { Router } from 'express';

export interface M3uPlaylistItem {
  id: string;
  index: number;
  name: string;
  url: string;
  group: string;
  logo: string;
  duration: number;
  tvgId: string;
  tvgName: string;
}

export interface M3uPlaylistGroup {
  name: string;
  count: number;
}

const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
const MAX_PLAYLIST_BYTES = 12 * 1024 * 1024;
const MAX_HLS_PLAYLIST_BYTES = 6 * 1024 * 1024;
const ALLOW_PRIVATE_HOSTS = /^(1|true|yes)$/i.test(String(process.env.M3U_ALLOW_PRIVATE_HOSTS || ''));

const PRIVATE_V4_RANGES: Array<[string, string]> = [
  ['0.0.0.0', '0.255.255.255'],
  ['10.0.0.0', '10.255.255.255'],
  ['100.64.0.0', '100.127.255.255'],
  ['127.0.0.0', '127.255.255.255'],
  ['169.254.0.0', '169.254.255.255'],
  ['172.16.0.0', '172.31.255.255'],
  ['192.0.0.0', '192.0.0.255'],
  ['192.168.0.0', '192.168.255.255'],
  ['198.18.0.0', '198.19.255.255'],
  ['224.0.0.0', '239.255.255.255'],
  ['240.0.0.0', '255.255.255.255'],
];

function ipv4ToInt(ip: string): number {
  const parts = ip.split('.').map((p) => Number(p) || 0);
  return (((parts[0] << 24) >>> 0) + (parts[1] << 16) + (parts[2] << 8) + parts[3]) >>> 0;
}

function isPrivateIp(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const value = ipv4ToInt(ip);
    return PRIVATE_V4_RANGES.some(([start, end]) => value >= ipv4ToInt(start) && value <= ipv4ToInt(end));
  }
  if (net.isIPv6(ip)) {
    const low = ip.toLowerCase();
    if (low === '::' || low === '::1') return true;
    if (low.startsWith('fc') || low.startsWith('fd')) return true;
    if (/^fe[89ab]/.test(low)) return true;
    if (low.startsWith('::ffff:')) {
      const mapped = low.slice(7);
      if (net.isIPv4(mapped)) return isPrivateIp(mapped);
    }
  }
  return false;
}

const dnsSafetyCache = new Map<string, { expiresAt: number; safe: boolean; reason?: string }>();

async function assertSafeRemoteUrl(target: URL): Promise<void> {
  if (target.protocol !== 'http:' && target.protocol !== 'https:') {
    throw new Error('يُسمح فقط بروابط http أو https.');
  }

  const host = target.hostname.toLowerCase();
  const blockedNames = ['localhost', 'metadata.google.internal', 'metadata', 'instance-data'];
  const blockedHost =
    blockedNames.includes(host) ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host.endsWith('.localhost');

  if (blockedHost && !ALLOW_PRIVATE_HOSTS) {
    throw new Error('هذا المضيف محجوب لأسباب أمنية (شبكة داخلية). يمكن السماح به عبر M3U_ALLOW_PRIVATE_HOSTS=1.');
  }
  if (ALLOW_PRIVATE_HOSTS) return;

  if (net.isIP(host)) {
    if (isPrivateIp(host)) {
      throw new Error('عناوين الشبكة الداخلية/الخاصة محجوبة في وكيل M3U.');
    }
    return;
  }

  const cached = dnsSafetyCache.get(host);
  if (cached && cached.expiresAt > Date.now()) {
    if (!cached.safe) throw new Error(cached.reason || 'المضيف محجوب.');
    return;
  }

  let records: Array<{ address: string }>;
  try {
    records = await dns.lookup(host, { all: true, verbatim: true });
  } catch (err) {
    throw new Error(`تعذر التحقق من المضيف ${host}: ${err instanceof Error ? err.message : 'خطأ DNS'}`);
  }
  const unsafe = records.find((r) => isPrivateIp(r.address));
  if (unsafe) {
    const reason = 'المضيف يُحل إلى عنوان شبكة داخلية/خاصة، وقد يكون محاولة وصول غير مصرح به.';
    dnsSafetyCache.set(host, { expiresAt: Date.now() + 5 * 60 * 1000, safe: false, reason });
    throw new Error(reason);
  }
  dnsSafetyCache.set(host, { expiresAt: Date.now() + 5 * 60 * 1000, safe: true });
}

function parseAttributes(raw: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const re = /([A-Za-z0-9_-]+)\s*=\s*"([^"]*)"/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(raw))) {
    attrs[match[1].toLowerCase()] = match[2];
  }
  return attrs;
}

function splitExtinf(line: string): { duration: number; attrsRaw: string; title: string } {
  const body = line.slice(line.indexOf(':') + 1);
  let commaIndex = -1;
  let inQuotes = false;
  for (let i = 0; i < body.length; i += 1) {
    const ch = body[i];
    if (ch === '"') {
      inQuotes = !inQuotes;
    } else if (ch === ',' && !inQuotes) {
      commaIndex = i;
      break;
    }
  }
  const head = commaIndex >= 0 ? body.slice(0, commaIndex) : body;
  const title = commaIndex >= 0 ? body.slice(commaIndex + 1).trim() : '';
  const durationMatch = head.match(/^\s*(-?\d+(?:\.\d+)?)/);
  const duration = durationMatch ? Number(durationMatch[1]) : -1;
  const attrsRaw = head.replace(/^\s*-?\d+(?:\.\d+)?/, '').trim();
  return { duration: Number.isFinite(duration) ? duration : -1, attrsRaw, title };
}

function fallbackName(rawUrl: string): string {
  try {
    const pathname = new URL(rawUrl).pathname.split('/').filter(Boolean).pop();
    if (!pathname) return rawUrl;
    return decodeURIComponent(pathname);
  } catch {
    return rawUrl;
  }
}

function resolveStreamUrl(rawLine: string, baseUrl: string): string {
  const cleaned = rawLine.replace(/^\s+|\s+$/g, '');
  if (!cleaned) return '';
  try {
    const resolved = new URL(cleaned, baseUrl);
    if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') return '';
    return resolved.toString();
  } catch {
    return '';
  }
}

export function parseM3uPlaylist(text: string, baseUrl: string): {
  items: M3uPlaylistItem[];
  groups: M3uPlaylistGroup[];
} {
  const lines = String(text || '')
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/);
  const items: M3uPlaylistItem[] = [];
  let pending: { duration: number; attrs: Record<string, string>; title: string } | null = null;
  let currentGroup = 'عام';
  let index = 0;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    if (line.startsWith('#')) {
      const upper = line.toUpperCase();
      if (upper.startsWith('#EXTINF')) {
        const { duration, attrsRaw, title } = splitExtinf(line);
        pending = { duration, attrs: parseAttributes(attrsRaw), title };
      } else if (upper.startsWith('#EXTGRP')) {
        const value = line.slice(line.indexOf(':') + 1).trim();
        if (value) currentGroup = value;
      }
      continue;
    }

    const resolved = resolveStreamUrl(line, baseUrl);
    if (!resolved) {
      pending = null;
      continue;
    }

    const attrs = pending?.attrs || {};
    const name =
      (pending?.title || attrs['tvg-name'] || attrs['tvg-id'] || '').trim() || fallbackName(resolved);
    const group = (attrs['group-title'] || currentGroup || 'عام').trim() || 'عام';
    index += 1;
    items.push({
      id: `item-${index}`,
      index,
      name,
      url: resolved,
      group,
      logo: (attrs['tvg-logo'] || attrs['logo'] || attrs['logo-small'] || '').trim(),
      duration: pending?.duration ?? -1,
      tvgId: attrs['tvg-id'] || '',
      tvgName: attrs['tvg-name'] || '',
    });
    pending = null;
  }

  const groupCounts = new Map<string, number>();
  for (const item of items) {
    groupCounts.set(item.group, (groupCounts.get(item.group) || 0) + 1);
  }
  const groups = Array.from(groupCounts.entries())
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'ar'));

  return { items, groups };
}

async function readLimitedText(resp: Response, maxBytes: number): Promise<string> {
  const declaredLength = Number(resp.headers.get('content-length') || 0);
  if (declaredLength > maxBytes) {
    throw new Error(`حجم اللائحة (${Math.round(declaredLength / 1024)}KB) يتجاوز الحد المسموح.`);
  }
  if (!resp.body) return '';
  const reader = resp.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      const remaining = maxBytes - total;
      if (remaining <= 0) break;
      const slice = value.length > remaining ? value.subarray(0, remaining) : value;
      chunks.push(slice);
      total += slice.length;
      if (total >= maxBytes) break;
    }
  } finally {
    try {
      await reader.cancel();
    } catch {
      // ignore stream cancel errors
    }
  }
  return Buffer.concat(chunks.map((chunk) => Buffer.from(chunk))).toString('utf8');
}

async function readPreview(resp: Response, maxBytes = 2048): Promise<string> {
  if (!resp.body) return '';
  const reader = resp.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (total < maxBytes) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      const remaining = maxBytes - total;
      const slice = value.length > remaining ? value.subarray(0, remaining) : value;
      chunks.push(slice);
      total += slice.length;
      if (value.length > slice.length) break;
    }
  } finally {
    try {
      await reader.cancel();
    } catch {
      // ignore
    }
  }
  return Buffer.concat(chunks.map((chunk) => Buffer.from(chunk))).toString('utf8');
}

const DEMO_STREAMS = [
  {
    name: 'قناة القرآن الكريم — المسجد الحرام (مكة المكرمة)',
    group: 'الحرمين الشريفين',
    url: 'https://cdn-globecast.akamaized.net/live/eds/saudi_quran/hls_roku/index.m3u8',
  },
  {
    name: 'قناة السنة النبوية — المسجد النبوي (المدينة المنورة)',
    group: 'الحرمين الشريفين',
    url: 'https://cdn-globecast.akamaized.net/live/eds/saudi_sunnah/hls_roku/index.m3u8',
  },
  {
    name: 'إذاعة القرآن الكريم السعودية — بث مباشر',
    group: 'إذاعات قرآنية',
    url: 'https://live.kwikmotion.com/sbrksaquranradiolive/srpksaquranradio/playlist.m3u8',
  },
];

function buildDemoPlaylist(baseUrl: string): string {
  const lines = ['#EXTM3U'];
  for (const stream of DEMO_STREAMS) {
    const logo = new URL('/icon.svg', baseUrl).toString();
    lines.push(
      `#EXTINF:-1 tvg-id="midad-demo" tvg-name="${stream.name}" tvg-logo="${logo}" group-title="${stream.group}",${stream.name}`,
    );
    lines.push(stream.url);
  }
  return `${lines.join('\n')}\n`;
}

function detectHls(url: string, contentType: string): boolean {
  return (
    /mpegurl/i.test(contentType) ||
    /\.m3u8?(\?|#|$)/i.test(url) ||
    /[?&](?:type|format)=m3u8/i.test(url)
  );
}

function rewriteHlsPlaylist(text: string, baseUrl: string): string {
  return text
    .split('\n')
    .map((line) => {
      const trimmed = line.trim();
      if (!trimmed) return line;
      if (trimmed.startsWith('#')) {
        return line.replace(/URI="([^"]+)"/g, (_match, uri: string) => {
          try {
            const absolute = new URL(uri, baseUrl).toString();
            return `URI="/api/m3u/proxy?url=${encodeURIComponent(absolute)}"`;
          } catch {
            return `URI="${uri}"`;
          }
        });
      }
      try {
        const absolute = new URL(trimmed, baseUrl).toString();
        return `/api/m3u/proxy?url=${encodeURIComponent(absolute)}`;
      } catch {
        return line;
      }
    })
    .join('\n');
}

export function createM3uPlaylistRouter(): Router {
  const router = Router();

  router.get('/demo', (_req, res) => {
    const baseUrl = `${_req.protocol}://${_req.get('host') || 'localhost'}/`;
    res.setHeader('Content-Type', 'application/vnd.apple.mpegurl; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.send(buildDemoPlaylist(baseUrl));
  });

  router.get('/playlist', async (req, res) => {
    try {
      const rawUrl = String(req.query.url || '').trim();
      if (!rawUrl) {
        res.status(400).json({ ok: false, error: 'رابط لائحة M3U مطلوب.' });
        return;
      }

      const isDemo =
        rawUrl === 'demo' ||
        rawUrl === 'demo://haramain' ||
        rawUrl === '/api/m3u/demo' ||
        rawUrl.endsWith('/api/m3u/demo');
      if (isDemo) {
        const baseUrl = `${req.protocol}://${req.get('host') || 'localhost'}/`;
        const text = buildDemoPlaylist(baseUrl);
        const parsed = parseM3uPlaylist(text, baseUrl);
        res.json({
          ok: true,
          requestedUrl: 'demo://haramain',
          sourceUrl: `${baseUrl}api/m3u/demo`,
          fetchedAt: new Date().toISOString(),
          contentType: 'application/vnd.apple.mpegurl',
          total: parsed.items.length,
          groups: parsed.groups,
          items: parsed.items,
          demo: true,
        });
        return;
      }

      let target: URL;
      try {
        target = new URL(rawUrl);
      } catch {
        res.status(400).json({ ok: false, error: 'صيغة الرابط غير صحيحة. استخدم رابطاً كاملاً يبدأ بـ http أو https.' });
        return;
      }
      await assertSafeRemoteUrl(target);

      const upstream = await fetch(target.toString(), {
        redirect: 'follow',
        headers: {
          'User-Agent': USER_AGENT,
          Accept: 'application/x-mpegURL, application/vnd.apple.mpegurl, audio/x-mpegurl, text/plain, */*',
        },
        signal: AbortSignal.timeout(25000),
      });

      if (!upstream.ok) {
        res.status(502).json({
          ok: false,
          error: `تعذر جلب اللائحة (HTTP ${upstream.status}). تحقق من الرابط أو من صلاحية الوصول.`,
          status: upstream.status,
        });
        return;
      }

      const text = await readLimitedText(upstream, MAX_PLAYLIST_BYTES);
      const contentType = upstream.headers.get('content-type') || '';
      const baseUrl = upstream.url || target.toString();
      const parsed = parseM3uPlaylist(text, baseUrl);

      if (parsed.items.length === 0) {
        res.status(422).json({
          ok: false,
          error: 'لم يتم العثور على أي روابط بث داخل الملف. تأكد أن الرابط يعيد قائمة M3U صالحة.',
          contentType,
        });
        return;
      }

      res.json({
        ok: true,
        requestedUrl: rawUrl,
        sourceUrl: baseUrl,
        fetchedAt: new Date().toISOString(),
        contentType,
        total: parsed.items.length,
        groups: parsed.groups,
        items: parsed.items,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'تعذر تحميل لائحة M3U.';
      res.status(502).json({ ok: false, error: message });
    }
  });

  router.get('/check', async (req, res) => {
    const startedAt = Date.now();
    let timeout: NodeJS.Timeout | null = null;
    try {
      const rawUrl = String(req.query.url || '').trim();
      if (!rawUrl) {
        res.status(400).json({ ok: false, reachable: false, status: 0, latencyMs: 0, error: 'رابط البث مطلوب.' });
        return;
      }
      let target: URL;
      try {
        target = new URL(rawUrl);
      } catch {
        res.status(400).json({ ok: false, reachable: false, status: 0, latencyMs: 0, error: 'رابط غير صالح.' });
        return;
      }
      await assertSafeRemoteUrl(target);

      const controller = new AbortController();
      timeout = setTimeout(() => controller.abort(), 13000);
      const upstream = await fetch(target.toString(), {
        redirect: 'follow',
        headers: {
          'User-Agent': USER_AGENT,
          Accept: '*/*',
          Range: 'bytes=0-2047',
        },
        signal: controller.signal,
      });
      if (timeout) {
        clearTimeout(timeout);
        timeout = null;
      }

      const contentType = upstream.headers.get('content-type') || '';
      let preview = '';
      try {
        preview = await readPreview(upstream, 2048);
      } catch {
        preview = '';
      }
      const finalUrl = upstream.url || target.toString();
      const isHls = detectHls(finalUrl, contentType) || preview.includes('#EXTM3U');
      res.json({
        ok: upstream.ok,
        reachable: upstream.ok || (upstream.status >= 200 && upstream.status < 400),
        status: upstream.status,
        latencyMs: Date.now() - startedAt,
        contentType,
        finalUrl,
        isHls,
        acceptRanges: upstream.headers.get('accept-ranges'),
      });
    } catch (err) {
      const aborted = err instanceof Error && err.name === 'AbortError';
      res.json({
        ok: false,
        reachable: false,
        status: 0,
        latencyMs: Date.now() - startedAt,
        error: aborted ? 'انتهت مهلة الاتصال بالبث.' : err instanceof Error ? err.message : 'فشل فحص البث.',
      });
    } finally {
      if (timeout) clearTimeout(timeout);
    }
  });

  router.get('/proxy', async (req, res) => {
    try {
      const rawUrl = String(req.query.url || '').trim();
      if (!rawUrl) {
        res.status(400).json({ ok: false, error: 'رابط البث مطلوب.' });
        return;
      }
      let target: URL;
      try {
        target = new URL(rawUrl);
      } catch {
        res.status(400).json({ ok: false, error: 'رابط غير صالح.' });
        return;
      }
      await assertSafeRemoteUrl(target);

      const forwardedHeaders: Record<string, string> = {
        'User-Agent': USER_AGENT,
        Accept: '*/*',
      };
      if (req.headers.range) forwardedHeaders.Range = String(req.headers.range);
      if (req.headers['if-none-match']) forwardedHeaders['If-None-Match'] = String(req.headers['if-none-match']);

      const upstream = await fetch(target.toString(), {
        redirect: 'follow',
        headers: forwardedHeaders,
        signal: AbortSignal.timeout(30000),
      });

      if (!upstream.ok && upstream.status !== 206 && upstream.status !== 304) {
        res.status(upstream.status).json({ ok: false, error: `تعذر جلب البث (HTTP ${upstream.status}).` });
        return;
      }

      const contentType = upstream.headers.get('content-type') || '';
      const effectiveUrl = upstream.url || target.toString();

      if (detectHls(effectiveUrl, contentType)) {
        const text = await readLimitedText(upstream, MAX_HLS_PLAYLIST_BYTES);
        res.setHeader('Content-Type', 'application/vnd.apple.mpegurl; charset=utf-8');
        res.setHeader('Cache-Control', 'no-store');
        res.send(rewriteHlsPlaylist(text, effectiveUrl));
        return;
      }

      const passThroughHeaders = ['content-type', 'content-length', 'content-range', 'accept-ranges', 'cache-control', 'etag'];
      for (const headerName of passThroughHeaders) {
        const value = upstream.headers.get(headerName);
        if (value) res.setHeader(headerName, value);
      }
      res.status(upstream.status);
      if (!upstream.body) {
        res.end();
        return;
      }
      const nodeStream = Readable.fromWeb(upstream.body as unknown as NodeWebReadableStream);
      nodeStream.on('error', () => {
        if (!res.headersSent) res.status(502);
        res.end();
      });
      req.on('close', () => {
        nodeStream.destroy();
      });
      nodeStream.pipe(res);
    } catch (err) {
      if (!res.headersSent) {
        res.status(502).json({ ok: false, error: err instanceof Error ? err.message : 'تعذر تمرير البث.' });
      } else {
        res.end();
      }
    }
  });

  return router;
}
