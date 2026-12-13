import { hasLiveBackend, isStaticDeployment } from '../lib/staticBridge';
import { publicAsset } from '../lib/publicAsset';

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

export interface M3uPlaylistResponse {
  ok: boolean;
  requestedUrl: string;
  sourceUrl: string;
  fetchedAt: string;
  contentType: string;
  total: number;
  groups: M3uPlaylistGroup[];
  items: M3uPlaylistItem[];
  demo?: boolean;
  error?: string;
}

export interface M3uCheckResult {
  ok: boolean;
  reachable: boolean;
  status: number;
  latencyMs: number;
  contentType?: string;
  finalUrl?: string;
  isHls?: boolean;
  acceptRanges?: string | null;
  error?: string;
}

export const M3U_DEMO_URL = 'demo://haramain';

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

function isDemoUrl(rawUrl: string): boolean {
  return /^demo(\:\/\/haramain)?$/i.test(rawUrl.trim()) || /\/api\/m3u\/demo$/i.test(rawUrl.trim());
}

function attr(source: string, key: string): string {
  const match = source.match(new RegExp(`${key}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s,]+))`, 'i'));
  return match ? match[2] ?? match[3] ?? match[4] ?? '' : '';
}

function resolveM3uUrl(raw: string, base: string): string | null {
  try {
    if (/^(https?:|rtmp:|rtsp:|udp:|file:)/i.test(raw)) return raw;
    return new URL(raw, base).toString();
  } catch {
    return null;
  }
}

function summarizeGroups(items: M3uPlaylistItem[]): M3uPlaylistGroup[] {
  const counts = new Map<string, number>();
  for (const item of items) counts.set(item.group, (counts.get(item.group) || 0) + 1);
  return [...counts.entries()]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
}

function buildDemoResponse(requestedUrl: string): M3uPlaylistResponse {
  const items: M3uPlaylistItem[] = DEMO_STREAMS.map((stream, index) => ({
    id: `demo-${index}`,
    index,
    name: stream.name,
    url: stream.url,
    group: stream.group,
    logo: publicAsset('icon.svg'),
    duration: -1,
    tvgId: 'midad-demo',
    tvgName: stream.name,
  }));
  return {
    ok: true,
    requestedUrl,
    sourceUrl: requestedUrl,
    fetchedAt: new Date().toISOString(),
    contentType: 'application/x-mpegURL',
    total: items.length,
    groups: summarizeGroups(items),
    items,
    demo: true,
  };
}

function parseM3uText(text: string, baseUrl: string): M3uPlaylistItem[] {
  const items: M3uPlaylistItem[] = [];
  let pending: Partial<M3uPlaylistItem> | null = null;

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;

    if (/^#EXTINF:/i.test(line)) {
      const comma = line.indexOf(',');
      const meta = comma >= 0 ? line.slice(0, comma) : line;
      const name = comma >= 0 ? line.slice(comma + 1).trim() : '';
      const durationMatch = meta.match(/#EXTINF:\s*(-?\d+(?:\.\d+)?)/i);
      const duration = durationMatch ? Number(durationMatch[1]) : -1;
      pending = {
        duration: Number.isFinite(duration) ? duration : -1,
        name,
        group: attr(meta, 'group-title'),
        logo: attr(meta, 'tvg-logo'),
        tvgId: attr(meta, 'tvg-id'),
        tvgName: attr(meta, 'tvg-name'),
      };
      continue;
    }

    if (line.startsWith('#')) {
      const extGrp = line.match(/^#EXTGRP:(.*)$/i);
      if (extGrp && pending && !pending.group) pending.group = extGrp[1].trim();
      continue;
    }

    if (!pending) continue;
    const url = resolveM3uUrl(line, baseUrl);
    if (url) {
      const index = items.length;
      items.push({
        id: `item-${index}`,
        index,
        name: pending.name || `قناة ${index + 1}`,
        url,
        group: pending.group || 'غير مصنف',
        logo: pending.logo || '',
        duration: pending.duration ?? -1,
        tvgId: pending.tvgId || '',
        tvgName: pending.tvgName || '',
      });
    }
    pending = null;
  }

  return items;
}

export function m3uProxyUrl(rawUrl: string): string {
  // On the static (GitHub Pages) deployment without a verified local backend
  // there is no proxy to route through — play the stream directly.
  if (isStaticDeployment() && !hasLiveBackend()) return rawUrl;
  return `/api/m3u/proxy?url=${encodeURIComponent(rawUrl)}`;
}

export function isM3uHlsUrl(rawUrl: string): boolean {
  return /\.m3u8?(\?|#|$)/i.test(rawUrl) || /[?&](?:type|format|output)=m3u8/i.test(rawUrl);
}

export async function loadM3uPlaylist(rawUrl: string): Promise<M3uPlaylistResponse> {
  const tryDirect = async (): Promise<M3uPlaylistResponse | null> => {
    if (isDemoUrl(rawUrl)) return buildDemoResponse(rawUrl);
    try {
      const direct = await fetch(rawUrl, {
        headers: { Accept: 'application/x-mpegURL, audio/x-mpegurl, text/plain, */*' },
      });
      if (direct.ok) {
        const text = await direct.text();
        if (/#EXTM3U/i.test(text)) {
          const items = parseM3uText(text, rawUrl);
          return {
            ok: true,
            requestedUrl: rawUrl,
            sourceUrl: rawUrl,
            fetchedAt: new Date().toISOString(),
            contentType: direct.headers.get('content-type') || 'application/x-mpegURL',
            total: items.length,
            groups: summarizeGroups(items),
            items,
          };
        }
      }
    } catch {
      // CORS or network failure on the direct fallback.
    }
    return null;
  };

  let res: Response | null = null;
  try {
    res = await fetch(`/api/m3u/playlist?url=${encodeURIComponent(rawUrl)}`, {
      headers: { Accept: 'application/json' },
    });
  } catch {
    res = null;
  }

  const contentType = res?.headers.get('content-type') || '';
  if (!res || !contentType.includes('application/json')) {
    const direct = await tryDirect();
    if (direct) return direct;
    throw new Error('مسارات M3U غير مفعّلة على الخادم الحالي. أعد تشغيل المنصة (start.sh) لتفعيلها.');
  }

  let payload: M3uPlaylistResponse | { ok: false; error?: string; code?: string };
  try {
    payload = (await res.json()) as M3uPlaylistResponse;
  } catch {
    const direct = await tryDirect();
    if (direct) return direct;
    throw new Error(`تعذر قراءة استجابة الخادم (HTTP ${res.status}).`);
  }
  if (!res.ok || payload.ok === false || (payload as { code?: string }).code === 'backend_required') {
    // Static deployment without a local backend: fall back to direct
    // fetch / built-in demo list instead of surfacing the 503 as a dead end.
    const direct = await tryDirect();
    if (direct) return direct;
    throw new Error(('error' in payload && payload.error) || `تعذر تحميل اللائحة (HTTP ${res.status}).`);
  }
  return payload as M3uPlaylistResponse;
}

async function checkM3uStreamDirect(rawUrl: string): Promise<M3uCheckResult> {
  const start = Date.now();
  try {
    const res = await fetch(rawUrl, { method: 'GET', headers: { Accept: '*/*' } });
    const latencyMs = Date.now() - start;
    return {
      ok: res.ok,
      reachable: res.ok,
      status: res.status,
      latencyMs,
      contentType: res.headers.get('content-type') || undefined,
      finalUrl: res.url || rawUrl,
      acceptRanges: res.headers.get('accept-ranges'),
    };
  } catch (err) {
    return {
      ok: false,
      reachable: false,
      status: 0,
      latencyMs: Date.now() - start,
      error: err instanceof Error ? err.message : 'تعذر فحص الرابط مباشرةً.',
    };
  }
}

export async function checkM3uStream(rawUrl: string): Promise<M3uCheckResult> {
  try {
    const res = await fetch(`/api/m3u/check?url=${encodeURIComponent(rawUrl)}`, {
      headers: { Accept: 'application/json' },
    });
    const contentType = res.headers.get('content-type') || '';
    if (!contentType.includes('application/json')) {
      return checkM3uStreamDirect(rawUrl);
    }
    const payload = (await res.json().catch(() => null)) as (M3uCheckResult & { code?: string }) | null;
    if (!payload || payload.code === 'backend_required') {
      return checkM3uStreamDirect(rawUrl);
    }
    return payload;
  } catch (err) {
    return checkM3uStreamDirect(rawUrl).catch(() => ({
      ok: false,
      reachable: false,
      status: 0,
      latencyMs: 0,
      error: err instanceof Error ? err.message : 'تعذر فحص الرابط.',
    }));
  }
}
