import { useEffect, useMemo, useRef, useState } from 'react';
import Hls from 'hls.js';
import {
  AlertCircle,
  CheckCircle2,
  ExternalLink,
  Link2,
  ListMusic,
  ListVideo,
  Loader2,
  Maximize2,
  Minimize2,
  Music,
  Pause,
  PictureInPicture2,
  Play,
  Radio,
  RefreshCw,
  Search,
  Shield,
  SkipBack,
  SkipForward,
  Tv,
  Volume2,
  VolumeX,
  X,
  XCircle,
} from 'lucide-react';
import {
  checkM3uStream,
  isM3uHlsUrl,
  loadM3uPlaylist,
  M3U_DEMO_URL,
  m3uProxyUrl,
  type M3uPlaylistItem,
  type M3uPlaylistResponse,
} from '../services/m3uPlaylistService';

const LAST_URL_KEY = 'midad_m3u_last_playlist_url';
const VOLUME_KEY = 'midad_m3u_volume';
const PAGE_SIZE = 300;

type PlayerStatus = 'idle' | 'loading' | 'playing' | 'paused' | 'error';
type CheckState = { state: 'checking' | 'ok' | 'fail'; detail: string; isHls?: boolean };

interface M3UPlaylistPlayerViewProps {
  focusMode?: boolean;
  isActive?: boolean;
  miniDock?: boolean;
  onMiniDockChange?: (v: boolean) => void;
}

function loadStoredVolume(): number {
  try {
    const raw = Number(localStorage.getItem(VOLUME_KEY));
    if (Number.isFinite(raw) && raw >= 0 && raw <= 1) return raw;
  } catch {
    // ignore
  }
  return 0.9;
}

export function M3UPlaylistPlayerView({
  focusMode = false,
  isActive = true,
  miniDock = false,
  onMiniDockChange,
}: M3UPlaylistPlayerViewProps) {
  const [playlistUrl, setPlaylistUrl] = useState('');
  const [loadingPlaylist, setLoadingPlaylist] = useState(false);
  const [playlistError, setPlaylistError] = useState<string | null>(null);
  const [playlist, setPlaylist] = useState<M3uPlaylistResponse | null>(null);

  const [filterQuery, setFilterQuery] = useState('');
  const [groupFilter, setGroupFilter] = useState('all');
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);

  const [nowPlaying, setNowPlaying] = useState<M3uPlaylistItem | null>(null);
  const [playerStatus, setPlayerStatus] = useState<PlayerStatus>('idle');
  const [streamError, setStreamError] = useState<string | null>(null);
  const [useProxy, setUseProxy] = useState(false);
  const [reloadNonce, setReloadNonce] = useState(0);
  const [isAudioOnly, setIsAudioOnly] = useState(false);
  const [checks, setChecks] = useState<Record<string, CheckState>>({});
  const [bulkChecking, setBulkChecking] = useState(false);
  const [muted, setMuted] = useState(false);
  const [volume, setVolume] = useState(loadStoredVolume);
  const [pipActive, setPipActive] = useState(false);
  const [dockPos, setDockPos] = useState<{ x: number; y: number } | null>(null);
  const [draggingDock, setDraggingDock] = useState(false);
  const isMiniDock = miniDock;
  const setMiniDock = (next: boolean | ((v: boolean) => boolean)) => {
    const value = typeof next === 'function' ? next(isMiniDock) : next;
    onMiniDockChange?.(value);
  };

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const playerShellRef = useRef<HTMLDivElement | null>(null);
  const dockRef = useRef<HTMLDivElement | null>(null);
  const dragOffsetRef = useRef({ x: 0, y: 0 });
  const mutedRef = useRef(muted);
  const volumeRef = useRef(volume);

  const filteredItems = useMemo(() => {
    if (!playlist) return [] as M3uPlaylistItem[];
    const q = filterQuery.trim().toLowerCase();
    return playlist.items.filter((item) => {
      if (groupFilter !== 'all' && item.group !== groupFilter) return false;
      if (!q) return true;
      return (
        item.name.toLowerCase().includes(q) ||
        item.group.toLowerCase().includes(q) ||
        item.tvgName.toLowerCase().includes(q)
      );
    });
  }, [playlist, filterQuery, groupFilter]);

  const visibleItems = useMemo(() => filteredItems.slice(0, visibleCount), [filteredItems, visibleCount]);

  const handleLoad = async (targetUrl?: string) => {
    const target = String(targetUrl ?? playlistUrl).trim();
    if (!target) {
      setPlaylistError('أدخل رابط لائحة M3U أولاً.');
      return;
    }
    if (!/^(https?:\/\/|demo:\/\/|demo$|\/api\/)/i.test(target)) {
      setPlaylistError('الرابط يجب أن يبدأ بـ http:// أو https://، أو استخدم القائمة التجريبية.');
      return;
    }
    setLoadingPlaylist(true);
    setPlaylistError(null);
    try {
      const data = await loadM3uPlaylist(target);
      setPlaylist(data);
      setPlaylistUrl(target);
      setFilterQuery('');
      setGroupFilter('all');
      setVisibleCount(PAGE_SIZE);
      setChecks({});
      setNowPlaying(null);
      setPlayerStatus('idle');
      setStreamError(null);
      try {
        localStorage.setItem(LAST_URL_KEY, target);
      } catch {
        // ignore storage quota
      }
    } catch (err) {
      setPlaylistError(err instanceof Error ? err.message : 'تعذر تحميل لائحة M3U.');
    } finally {
      setLoadingPlaylist(false);
    }
  };

  useEffect(() => {
    let saved = '';
    try {
      saved = localStorage.getItem(LAST_URL_KEY) || '';
    } catch {
      saved = '';
    }
    const initial = saved || M3U_DEMO_URL;
    setPlaylistUrl(initial);
    void handleLoad(initial);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    setVisibleCount(PAGE_SIZE);
  }, [filterQuery, groupFilter, playlist?.sourceUrl]);

  useEffect(() => {
    mutedRef.current = muted;
    volumeRef.current = volume;
    const video = videoRef.current;
    if (video) {
      video.muted = muted;
      video.volume = volume;
    }
  }, [muted, volume]);

  useEffect(() => {
    try {
      localStorage.setItem(VOLUME_KEY, String(volume));
    } catch {
      // ignore
    }
  }, [volume]);

  useEffect(() => {
    if (!miniDock) return;
    const onResize = () => {
      const w = dockRef.current?.offsetWidth || 340;
      const h = dockRef.current?.offsetHeight || 240;
      setDockPos((p) => {
        const fallback = { x: Math.max(8, window.innerWidth - w - 12), y: Math.max(8, window.innerHeight - h - 12) };
        const base = p || fallback;
        return {
          x: Math.min(Math.max(8, base.x), Math.max(8, window.innerWidth - w - 8)),
          y: Math.min(Math.max(8, base.y), Math.max(8, window.innerHeight - h - 8)),
        };
      });
    };
    onResize();
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [miniDock]);

  useEffect(() => {
    if (!draggingDock) return;
    const onMove = (e: PointerEvent) => {
      const w = dockRef.current?.offsetWidth || 340;
      const h = dockRef.current?.offsetHeight || 240;
      setDockPos({
        x: Math.min(Math.max(8, e.clientX - dragOffsetRef.current.x), Math.max(8, window.innerWidth - w - 8)),
        y: Math.min(Math.max(8, e.clientY - dragOffsetRef.current.y), Math.max(8, window.innerHeight - h - 8)),
      });
    };
    const onUp = () => setDraggingDock(false);
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
  }, [draggingDock]);

  const startDockDrag = (e: React.PointerEvent) => {
    const rect = dockRef.current?.getBoundingClientRect();
    if (!rect) return;
    dragOffsetRef.current = { x: e.clientX - rect.left, y: e.clientY - rect.top };
    setDraggingDock(true);
  };

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    const onEnter = () => setPipActive(true);
    const onLeave = () => setPipActive(false);
    video.addEventListener('enterpictureinpicture', onEnter);
    video.addEventListener('leavepictureinpicture', onLeave);
    return () => {
      video.removeEventListener('enterpictureinpicture', onEnter);
      video.removeEventListener('leavepictureinpicture', onLeave);
    };
  }, []);

  useEffect(() => {
    const video = videoRef.current;
    if (!video || !nowPlaying) return;

    let cancelled = false;
    let hls: Hls | null = null;
    let nativeTriedHls = false;

    const target = useProxy ? m3uProxyUrl(nowPlaying.url) : nowPlaying.url;

    const destroyHls = () => {
      if (hls) {
        hls.destroy();
        hls = null;
      }
    };

    const fail = (message: string) => {
      if (cancelled) return;
      setPlayerStatus('error');
      setStreamError(message);
    };

    const startPlayback = () => {
      if (cancelled) return;
      video.muted = mutedRef.current;
      video.volume = volumeRef.current;
      video
        .play()
        .then(() => {
          if (!cancelled) setPlayerStatus('playing');
        })
        .catch(() => {
          if (!cancelled) setPlayerStatus('paused');
        });
    };

    const attachHls = () => {
      if (!Hls.isSupported()) {
        if (video.canPlayType('application/vnd.apple.mpegurl')) {
          video.src = target;
          video.load();
        } else {
          fail('المتصفح الحالي لا يدعم تشغيل بث HLS / m3u8.');
        }
        return;
      }
      destroyHls();
      hls = new Hls({
        enableWorker: true,
        lowLatencyMode: true,
        backBufferLength: 30,
        maxBufferLength: 30,
      });
      hls.on(Hls.Events.MANIFEST_PARSED, () => startPlayback());
      hls.on(Hls.Events.ERROR, (_event, data) => {
        if (!data.fatal) return;
        if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
          if (!useProxy) {
            setUseProxy(true);
            return;
          }
          fail('تعذر تحميل البث عبر الشبكة (مصدر البث أو قيود CORS). جرّب رابطاً آخر أو افتحه في تبويب جديد.');
        } else if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
          hls?.recoverMediaError();
        } else {
          fail('تعذر تشغيل البث بصيغة HLS. قد يكون الرابط غير صالح أو منتهي الصلاحية.');
        }
      });
      hls.loadSource(target);
      hls.attachMedia(video);
    };

    setPlayerStatus('loading');
    setStreamError(null);
    setIsAudioOnly(false);
    destroyHls();
    try {
      video.pause();
    } catch {
      // ignore
    }
    video.removeAttribute('src');
    video.load();

    const hint = checks[nowPlaying.url]?.isHls;
    const looksHls = hint === true || isM3uHlsUrl(nowPlaying.url) || /\bhls\b/i.test(nowPlaying.url);

    let onLoadedMetadata: (() => void) | null = null;
    let onNativeError: (() => void) | null = null;

    if (looksHls) {
      attachHls();
    } else {
      video.src = target;
      video.muted = mutedRef.current;
      video.volume = volumeRef.current;
      onLoadedMetadata = () => {
        if (cancelled) return;
        setIsAudioOnly(video.videoWidth === 0 && video.videoHeight === 0);
        startPlayback();
      };
      onNativeError = () => {
        if (cancelled || nativeTriedHls) return;
        nativeTriedHls = true;
        if (Hls.isSupported()) {
          attachHls();
        } else if (!useProxy) {
          setUseProxy(true);
        } else {
          fail('تعذر تشغيل هذا الرابط. قد يكون محمياً أو غير متاح.');
        }
      };
      video.addEventListener('loadedmetadata', onLoadedMetadata);
      video.addEventListener('error', onNativeError);
      video.load();
    }

    return () => {
      cancelled = true;
      if (onLoadedMetadata) video.removeEventListener('loadedmetadata', onLoadedMetadata);
      if (onNativeError) video.removeEventListener('error', onNativeError);
      destroyHls();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nowPlaying?.url, useProxy, reloadNonce]);

  const handlePlayItem = (item: M3uPlaylistItem) => {
    setNowPlaying(item);
    setUseProxy(false);
    setStreamError(null);
    setReloadNonce(0);
  };

  const playRelative = (delta: number) => {
    if (!playlist || playlist.items.length === 0) return;
    const list = playlist.items;
    const currentIndex = nowPlaying ? list.findIndex((entry) => entry.id === nowPlaying.id) : -1;
    const baseIndex = currentIndex < 0 ? 0 : currentIndex;
    const nextIndex = (baseIndex + delta + list.length) % list.length;
    handlePlayItem(list[nextIndex]);
  };

  const handleTogglePlay = () => {
    const video = videoRef.current;
    if (!video) return;
    if (video.paused) {
      video.play().catch(() => undefined);
    } else {
      video.pause();
    }
  };

  const handleCheckItem = async (item: M3uPlaylistItem) => {
    setChecks((prev) => ({ ...prev, [item.url]: { state: 'checking', detail: 'جاري الفحص...' } }));
    const result = await checkM3uStream(item.url);
    setChecks((prev) => ({
      ...prev,
      [item.url]: result.ok
        ? {
            state: 'ok',
            detail: `${result.status} · ${result.latencyMs}ms${result.isHls ? ' · HLS' : ''}`,
            isHls: result.isHls,
          }
        : {
            state: 'fail',
            detail: result.error || `HTTP ${result.status || '—'}`,
            isHls: result.isHls,
          },
    }));
  };

  const handleCheckVisible = async () => {
    if (bulkChecking) return;
    const pending = visibleItems.filter((item) => checks[item.url]?.state !== 'ok');
    if (pending.length === 0) return;
    setBulkChecking(true);
    let cursor = 0;
    const worker = async () => {
      for (;;) {
        const current = cursor;
        cursor += 1;
        if (current >= pending.length) return;
        const item = pending[current];
        setChecks((prev) => ({ ...prev, [item.url]: { state: 'checking', detail: 'جاري الفحص...' } }));
        const result = await checkM3uStream(item.url);
        setChecks((prev) => ({
          ...prev,
          [item.url]: result.ok
            ? {
                state: 'ok',
                detail: `${result.status} · ${result.latencyMs}ms${result.isHls ? ' · HLS' : ''}`,
                isHls: result.isHls,
              }
            : {
                state: 'fail',
                detail: result.error || `HTTP ${result.status || '—'}`,
                isHls: result.isHls,
              },
        }));
      }
    };
    await Promise.all(Array.from({ length: Math.min(4, pending.length) }, () => worker()));
    setBulkChecking(false);
  };

  const handleFullscreen = () => {
    const element = playerShellRef.current;
    if (!element) return;
    if (document.fullscreenElement) {
      document.exitFullscreen().catch(() => undefined);
    } else {
      element.requestFullscreen?.().catch(() => undefined);
    }
  };

  const handleTogglePiP = async () => {
    const video = videoRef.current;
    if (!video || !document.pictureInPictureEnabled) return;
    try {
      if (document.pictureInPictureElement) {
        await document.exitPictureInPicture();
      } else {
        await video.requestPictureInPicture();
      }
    } catch {
      // ignore unsupported PiP state
    }
  };

  const totalItems = playlist?.total ?? 0;
  const groupsCount = playlist?.groups.length ?? 0;
  const checkedOk = Object.values(checks).filter((entry) => entry.state === 'ok').length;
  const checkedFail = Object.values(checks).filter((entry) => entry.state === 'fail').length;
  const sourceHost = (() => {
    if (!playlist) return '';
    if (playlist.demo) return 'قائمة تجريبية داخلية';
    try {
      return new URL(playlist.sourceUrl).host;
    } catch {
      return playlist.sourceUrl;
    }
  })();
  const supportsPiP = typeof document !== 'undefined' && Boolean(document.pictureInPictureEnabled);
  const activeCheck = nowPlaying ? checks[nowPlaying.url] : undefined;

  return (
    <div className={focusMode ? 'flex-1 min-h-0 overflow-y-auto p-2 sm:p-3' : 'flex-1 min-h-0 overflow-y-auto p-2.5 sm:p-3.5'}>
      <div className="w-full max-w-[1600px] mx-auto space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="space-y-0.5">
            <h1 className="inline-flex items-center gap-1.5 text-sm font-bold text-slate-900 dark:text-white">
              <ListVideo className="w-4 h-4 text-emerald-500" />
              <span>مشغل قوائم M3U / IPTV</span>
            </h1>
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              حمّل لائحة M3U من رابط مباشر، تصفّح كامل القائمة، وشغّل القنوات عبر HLS أو الصوت المباشر مع فحص سريع
              للروابط.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
            <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/40 bg-emerald-500/10 px-2 py-0.5 font-semibold text-emerald-700 dark:text-emerald-300">
              <ListMusic className="w-3 h-3" />
              <span>{totalItems.toLocaleString('ar-EG')} عنصر</span>
            </span>
            <span className="inline-flex items-center gap-1 rounded-full border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 px-2 py-0.5 text-slate-600 dark:text-slate-300">
              <Tv className="w-3 h-3" />
              <span>{groupsCount} مجموعة</span>
            </span>
            {checkedOk > 0 && (
              <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-emerald-700 dark:text-emerald-300">
                <CheckCircle2 className="w-3 h-3" />
                <span>{checkedOk} تعمل</span>
              </span>
            )}
            {checkedFail > 0 && (
              <span className="inline-flex items-center gap-1 rounded-full border border-red-500/30 bg-red-500/10 px-2 py-0.5 text-red-600 dark:text-red-400">
                <XCircle className="w-3 h-3" />
                <span>{checkedFail} متعذرة</span>
              </span>
            )}
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111827] p-2.5 space-y-2">
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void handleLoad();
            }}
            className="flex flex-col lg:flex-row lg:items-center gap-2"
          >
            <div className="relative flex-1">
              <Link2 className="w-3.5 h-3.5 text-slate-400 absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={playlistUrl}
                onChange={(event) => setPlaylistUrl(event.target.value)}
                placeholder="https://example.com/playlist.m3u — أو استخدم القائمة التجريبية"
                dir="ltr"
                className="w-full h-9 pr-8 pl-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 font-mono text-[11px] text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-1 focus:ring-emerald-500/60"
              />
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="submit"
                disabled={loadingPlaylist}
                className="inline-flex items-center gap-1 h-9 px-3 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-60 text-white text-[11px] font-semibold transition-colors cursor-pointer"
              >
                {loadingPlaylist ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <ListMusic className="w-3.5 h-3.5" />}
                <span>{loadingPlaylist ? 'جاري التحميل...' : 'تحميل اللائحة'}</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setPlaylistUrl(M3U_DEMO_URL);
                  void handleLoad(M3U_DEMO_URL);
                }}
                disabled={loadingPlaylist}
                className="inline-flex items-center gap-1 h-9 px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-60 text-slate-700 dark:text-slate-200 text-[11px] font-medium transition-colors cursor-pointer"
              >
                <Radio className="w-3.5 h-3.5 text-emerald-500" />
                <span>قائمة تجريبية</span>
              </button>
              <button
                type="button"
                onClick={() => void handleLoad(playlistUrl)}
                disabled={loadingPlaylist || !playlistUrl}
                className="inline-flex items-center justify-center w-9 h-9 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50 text-slate-600 dark:text-slate-300 transition-colors cursor-pointer"
                title="إعادة تحميل اللائحة الحالية"
                aria-label="إعادة تحميل اللائحة"
              >
                <RefreshCw className="w-3.5 h-3.5" />
              </button>
            </div>
          </form>

          {playlistError && (
            <div className="flex items-start gap-1.5 rounded-lg border border-red-500/30 bg-red-500/10 px-2.5 py-1.5 text-[11px] text-red-700 dark:text-red-300">
              <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
              <span className="leading-relaxed">{playlistError}</span>
            </div>
          )}

          {playlist && (
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[10px] text-slate-500 dark:text-slate-400">
              <span>
                المصدر:{' '}
                <span className="font-mono text-slate-700 dark:text-slate-200" dir="ltr">
                  {sourceHost}
                </span>
              </span>
              <span>
                آخر تحديث:{' '}
                <span className="font-mono tabular-nums" dir="ltr">
                  {new Date(playlist.fetchedAt).toLocaleString('ar-EG')}
                </span>
              </span>
              <span>
                النوع:{' '}
                <span className="font-mono" dir="ltr">
                  {playlist.contentType || 'm3u'}
                </span>
              </span>
              {playlist.demo && <span className="text-amber-600 dark:text-amber-400">قائمة تجريبية للاختبار</span>}
            </div>
          )}
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-3">
          <section className="lg:col-span-7 xl:col-span-8 space-y-2.5 min-w-0">
            {miniDock && (
              <div className="rounded-xl border border-dashed border-emerald-500/40 bg-emerald-500/5 p-4 text-center text-[11px] text-emerald-700 dark:text-emerald-300">
                المشغل في وضع مصغّر عائم — يمكنك سحبه لأي مكان ومتابعة استخدام المنصة.
                <button type="button" onClick={() => setMiniDock(false)} className="mr-2 underline cursor-pointer font-semibold">إرجاع المشغل</button>
              </div>
            )}
            <div
              ref={(el) => {
                (playerShellRef as any).current = el;
                (dockRef as any).current = el;
              }}
              className={
                miniDock
                  ? 'fixed z-[220] overflow-hidden rounded-xl border border-slate-700 bg-black shadow-2xl flex flex-col'
                  : 'rounded-xl overflow-hidden border border-slate-300 dark:border-slate-800 bg-black flex flex-col'
              }
              style={
                miniDock
                  ? {
                      left: dockPos?.x ?? Math.max(8, (typeof window !== 'undefined' ? window.innerWidth : 400) - 360),
                      top: dockPos?.y ?? Math.max(8, (typeof window !== 'undefined' ? window.innerHeight : 400) - 260),
                      width: 'min(340px, calc(100vw - 16px))',
                    }
                  : undefined
              }
            >
              {miniDock && (
                <div
                  onPointerDown={startDockDrag}
                  className={`flex items-center justify-between gap-2 px-2 py-1.5 bg-[#0D131F] border-b border-slate-800 text-[10px] text-slate-200 select-none ${draggingDock ? 'cursor-grabbing' : 'cursor-grab'}`}
                  title="اسحب لتحريك المشغل"
                >
                  <div className="min-w-0 flex items-center gap-1.5">
                    <Radio className="w-3 h-3 text-emerald-400 shrink-0" />
                    <span className="truncate">{nowPlaying?.name || 'مشغل M3U'}</span>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    <button type="button" onPointerDown={(e) => e.stopPropagation()} onClick={() => setMiniDock(false)} className="w-6 h-6 inline-flex items-center justify-center rounded hover:bg-slate-800 cursor-pointer" title="تكبير/إرجاع">
                      <Maximize2 className="w-3 h-3" />
                    </button>
                    <button type="button" onPointerDown={(e) => e.stopPropagation()} onClick={() => { setMiniDock(false); }} className="w-6 h-6 inline-flex items-center justify-center rounded hover:bg-slate-800 cursor-pointer" title="إغلاق الوضع المصغر">
                      <X className="w-3 h-3" />
                    </button>
                  </div>
                </div>
              )}
              <div className={`relative ${miniDock ? 'aspect-video w-full' : 'aspect-video w-full'} bg-black flex items-center justify-center overflow-hidden`}>
                <video
                  ref={videoRef}
                  playsInline
                  controls
                  onPlay={() => setPlayerStatus('playing')}
                  onPause={() => setPlayerStatus('paused')}
                  onEnded={() => playRelative(1)}
                  onLoadedMetadata={(event) => {
                    const el = event.currentTarget;
                    setIsAudioOnly(el.videoWidth === 0 && el.videoHeight === 0);
                  }}
                  className="w-full h-full object-contain bg-black"
                />

                {!nowPlaying && (
                  <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-slate-950/85 text-center text-slate-300 p-4 pointer-events-none">
                    <ListVideo className="w-8 h-8 text-emerald-500" />
                    <p className="text-xs max-w-sm leading-relaxed">
                      اختر قناة من اللائحة على اليسار لبدء التشغيل، أو حمّل لائحة M3U جديدة من الأعلى.
                    </p>
                  </div>
                )}

                {nowPlaying && isAudioOnly && playerStatus !== 'error' && (
                  <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-gradient-to-b from-slate-950/90 to-slate-900/95 text-center text-slate-200 pointer-events-none">
                    <Music className={`w-10 h-10 text-emerald-400 ${playerStatus === 'playing' ? 'animate-pulse' : ''}`} />
                    <p className="text-xs font-semibold max-w-md px-4 truncate">{nowPlaying.name}</p>
                    <span className="inline-flex items-center gap-1 text-[10px] text-emerald-400">
                      <Volume2 className="w-3 h-3" />
                      بث صوتي مباشر
                    </span>
                  </div>
                )}

                {nowPlaying && playerStatus === 'loading' && (
                  <div className="absolute inset-0 bg-black/55 flex flex-col items-center justify-center gap-2 text-white pointer-events-none">
                    <Loader2 className="w-7 h-7 animate-spin text-emerald-400" />
                    <span className="text-xs px-4 text-center">جاري الاتصال بالبث...</span>
                  </div>
                )}

                {nowPlaying && playerStatus === 'error' && streamError && (
                  <div className="absolute inset-0 bg-slate-950/92 flex flex-col items-center justify-center gap-2.5 p-4 text-center text-white">
                    <AlertCircle className="w-7 h-7 text-amber-400" />
                    <p className="text-xs max-w-md text-slate-200 leading-relaxed">{streamError}</p>
                    <div className="flex flex-wrap items-center justify-center gap-2">
                      <button
                        type="button"
                        onClick={() => setReloadNonce((value) => value + 1)}
                        className="h-7 px-3 rounded-md bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold cursor-pointer"
                      >
                        إعادة المحاولة
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setUseProxy((value) => !value);
                          setReloadNonce((value) => value + 1);
                        }}
                        className="h-7 px-3 rounded-md border border-slate-600 hover:bg-slate-800 text-xs cursor-pointer"
                      >
                        {useProxy ? 'تعطيل الوكيل' : 'تشغيل عبر الوكيل'}
                      </button>
                    </div>
                  </div>
                )}
              </div>

              <div className="px-2.5 py-2 bg-[#0D131F] text-slate-200 border-t border-slate-800 flex flex-wrap items-center justify-between gap-2 text-[11px]">
                <div className="flex items-center gap-1.5 min-w-0">
                  <button
                    type="button"
                    onClick={() => playRelative(-1)}
                    disabled={!playlist}
                    className="inline-flex items-center justify-center w-7 h-7 rounded-md border border-slate-700 hover:bg-slate-800 disabled:opacity-40 cursor-pointer"
                    title="السابق"
                    aria-label="السابق"
                  >
                    <SkipBack className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={handleTogglePlay}
                    disabled={!nowPlaying}
                    className="inline-flex items-center justify-center w-8 h-7 rounded-md bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white cursor-pointer"
                    title={playerStatus === 'playing' ? 'إيقاف مؤقت' : 'تشغيل'}
                    aria-label={playerStatus === 'playing' ? 'إيقاف مؤقت' : 'تشغيل'}
                  >
                    {playerStatus === 'playing' ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                  </button>
                  <button
                    type="button"
                    onClick={() => playRelative(1)}
                    disabled={!playlist}
                    className="inline-flex items-center justify-center w-7 h-7 rounded-md border border-slate-700 hover:bg-slate-800 disabled:opacity-40 cursor-pointer"
                    title="التالي"
                    aria-label="التالي"
                  >
                    <SkipForward className="w-3.5 h-3.5" />
                  </button>

                  <button
                    type="button"
                    onClick={() => setMuted((value) => !value)}
                    className="inline-flex items-center justify-center w-7 h-7 rounded-md border border-slate-700 hover:bg-slate-800 cursor-pointer"
                    title={muted ? 'إلغاء الكتم' : 'كتم الصوت'}
                    aria-label={muted ? 'إلغاء الكتم' : 'كتم الصوت'}
                  >
                    {muted ? <VolumeX className="w-3.5 h-3.5 text-amber-400" /> : <Volume2 className="w-3.5 h-3.5 text-emerald-400" />}
                  </button>
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.05}
                    value={muted ? 0 : volume}
                    onChange={(event) => {
                      setMuted(false);
                      setVolume(Number(event.target.value));
                    }}
                    className="w-16 accent-emerald-500 cursor-pointer"
                    aria-label="مستوى الصوت"
                  />
                  <span className="hidden sm:inline text-slate-400 truncate max-w-[220px]">
                    {nowPlaying ? nowPlaying.name : 'لا يوجد بث محدد'}
                  </span>
                </div>

                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      setUseProxy((value) => !value);
                      setReloadNonce((value) => value + 1);
                    }}
                    className={`inline-flex items-center gap-1 h-7 px-2 rounded-md border text-[11px] cursor-pointer ${
                      useProxy
                        ? 'border-emerald-500/60 bg-emerald-500/15 text-emerald-300'
                        : 'border-slate-700 text-slate-300 hover:bg-slate-800'
                    }`}
                    title="تمرير البث عبر وكيل المنصة عند حجب CORS"
                  >
                    <Shield className="w-3 h-3" />
                    <span>{useProxy ? 'وكيل مفعّل' : 'مباشر'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setReloadNonce((value) => value + 1)}
                    className="inline-flex items-center justify-center w-7 h-7 rounded-md border border-slate-700 hover:bg-slate-800 cursor-pointer"
                    title="إعادة تحميل البث"
                    aria-label="إعادة تحميل البث"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setMiniDock((v) => !v);
                      if (!dockPos && typeof window !== 'undefined') {
                        setDockPos({ x: Math.max(8, window.innerWidth - 360), y: Math.max(8, window.innerHeight - 260) });
                      }
                    }}
                    className={`inline-flex items-center justify-center w-7 h-7 rounded-md border cursor-pointer ${
                      miniDock
                        ? 'border-emerald-500/60 bg-emerald-500/15 text-emerald-300'
                        : 'border-slate-700 hover:bg-slate-800'
                    }`}
                    title={miniDock ? 'إرجاع المشغل للوضع العادي' : 'تصغير المشغل وجعله عائمًا'}
                    aria-label={miniDock ? 'إرجاع المشغل للوضع العادي' : 'تصغير المشغل وجعله عائمًا'}
                  >
                    {miniDock ? <Maximize2 className="w-3.5 h-3.5" /> : <Minimize2 className="w-3.5 h-3.5" />}
                  </button>
                  {supportsPiP && (
                    <button
                      type="button"
                      onClick={() => void handleTogglePiP()}
                      className={`inline-flex items-center justify-center w-7 h-7 rounded-md border cursor-pointer ${
                        pipActive
                          ? 'border-emerald-500/60 bg-emerald-500/15 text-emerald-300'
                          : 'border-slate-700 hover:bg-slate-800'
                      }`}
                      title="صورة داخل صورة (PiP)"
                      aria-label="صورة داخل صورة"
                    >
                      <PictureInPicture2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={handleFullscreen}
                    className="inline-flex items-center justify-center w-7 h-7 rounded-md border border-slate-700 hover:bg-slate-800 cursor-pointer"
                    title="ملء الشاشة"
                    aria-label="ملء الشاشة"
                  >
                    <Maximize2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            </div>

            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111827] p-2.5 space-y-1.5">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0 space-y-0.5">
                  <div className="text-xs font-bold text-slate-900 dark:text-white truncate">
                    {nowPlaying ? nowPlaying.name : 'لم يتم اختيار بث بعد'}
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5 text-[10px] text-slate-500 dark:text-slate-400">
                    {nowPlaying ? (
                      <>
                        <span className="inline-flex items-center gap-1 rounded bg-slate-100 dark:bg-slate-800 px-1.5 py-0.5">
                          <Tv className="w-2.5 h-2.5" />
                          {nowPlaying.group}
                        </span>
                        <span className="font-mono" dir="ltr">
                          {nowPlaying.url.length > 70 ? `${nowPlaying.url.slice(0, 70)}…` : nowPlaying.url}
                        </span>
                      </>
                    ) : (
                      <span>اختر عنصراً من اللائحة لعرض تفاصيله هنا.</span>
                    )}
                  </div>
                </div>
                {nowPlaying && (
                  <div className="flex items-center gap-1 shrink-0">
                    {activeCheck && (
                      <span
                        className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-medium ${
                          activeCheck.state === 'ok'
                            ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                            : activeCheck.state === 'fail'
                              ? 'bg-red-500/10 text-red-600 dark:text-red-400'
                              : 'bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400'
                        }`}
                      >
                        {activeCheck.state === 'ok' ? (
                          <CheckCircle2 className="w-2.5 h-2.5" />
                        ) : activeCheck.state === 'fail' ? (
                          <XCircle className="w-2.5 h-2.5" />
                        ) : (
                          <Loader2 className="w-2.5 h-2.5 animate-spin" />
                        )}
                        <span>{activeCheck.detail}</span>
                      </span>
                    )}
                    <button
                      type="button"
                      onClick={() => void handleCheckItem(nowPlaying)}
                      disabled={activeCheck?.state === 'checking'}
                      className="inline-flex items-center gap-1 h-6 px-1.5 rounded border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-[10px] text-slate-600 dark:text-slate-300 cursor-pointer disabled:opacity-50"
                    >
                      <Shield className="w-3 h-3" />
                      <span>فحص</span>
                    </button>
                    <a
                      href={nowPlaying.url}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center justify-center w-6 h-6 rounded border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-500 dark:text-slate-300"
                      title="فتح رابط البث في تبويب جديد"
                      aria-label="فتح رابط البث في تبويب جديد"
                    >
                      <ExternalLink className="w-3 h-3" />
                    </a>
                  </div>
                )}
              </div>
            </div>
          </section>

          <aside className="lg:col-span-5 xl:col-span-4 min-w-0">
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111827] overflow-hidden flex flex-col">
              <div className="px-2.5 py-2 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2">
                <div className="inline-flex items-center gap-1.5 text-xs font-bold text-slate-900 dark:text-white">
                  <ListMusic className="w-3.5 h-3.5 text-emerald-500" />
                  <span>اللائحة الكاملة</span>
                  <span className="text-[10px] font-medium text-slate-500 dark:text-slate-400">
                    ({filteredItems.length.toLocaleString('ar-EG')})
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => void handleCheckVisible()}
                  disabled={bulkChecking || visibleItems.length === 0}
                  className="inline-flex items-center gap-1 h-7 px-2 rounded-md border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50 text-[10px] font-medium text-slate-600 dark:text-slate-300 cursor-pointer"
                  title="فحص الروابط المعروضة حالياً"
                >
                  {bulkChecking ? <Loader2 className="w-3 h-3 animate-spin" /> : <Shield className="w-3 h-3" />}
                  <span>{bulkChecking ? 'فحص...' : 'فحص الظاهر'}</span>
                </button>
              </div>

              <div className="p-2 space-y-1.5 border-b border-slate-200 dark:border-slate-800">
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute right-2 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={filterQuery}
                    onChange={(event) => setFilterQuery(event.target.value)}
                    placeholder="ابحث باسم القناة أو المجموعة..."
                    className="w-full h-8 pr-7 pl-2.5 rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-[11px] text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-1 focus:ring-emerald-500/50"
                  />
                </div>
                <select
                  value={groupFilter}
                  onChange={(event) => setGroupFilter(event.target.value)}
                  className="w-full h-8 px-2 rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-[11px] text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-1 focus:ring-emerald-500/50 cursor-pointer"
                >
                  <option value="all">كل المجموعات ({totalItems.toLocaleString('ar-EG')})</option>
                  {playlist?.groups.map((group) => (
                    <option key={group.name} value={group.name}>
                      {group.name} ({group.count.toLocaleString('ar-EG')})
                    </option>
                  ))}
                </select>
              </div>

              <div className="max-h-[58vh] overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800/80">
                {loadingPlaylist && !playlist ? (
                  <div className="p-4 flex items-center justify-center gap-2 text-xs text-slate-500">
                    <Loader2 className="w-4 h-4 animate-spin text-emerald-500" />
                    <span>جاري تحميل اللائحة...</span>
                  </div>
                ) : !playlist ? (
                  <div className="p-4 text-center text-xs text-slate-500 leading-relaxed">
                    لم تُحمّل أي لائحة بعد. ألصق رابط M3U في الأعلى واضغط «تحميل اللائحة».
                  </div>
                ) : visibleItems.length === 0 ? (
                  <div className="p-4 text-center text-xs text-slate-500">لا توجد نتائج مطابقة للبحث أو المجموعة.</div>
                ) : (
                  visibleItems.map((item) => {
                    const active = nowPlaying?.id === item.id;
                    const check = checks[item.url];
                    return (
                      <div
                        key={item.id}
                        role="button"
                        tabIndex={0}
                        onClick={() => handlePlayItem(item)}
                        onKeyDown={(event) => {
                          if (event.key === 'Enter' || event.key === ' ') {
                            event.preventDefault();
                            handlePlayItem(item);
                          }
                        }}
                        className={`w-full text-right px-2 py-1.5 flex items-center gap-2 cursor-pointer transition-colors ${
                          active
                            ? 'bg-emerald-500/10 dark:bg-emerald-500/10'
                            : 'hover:bg-slate-50 dark:hover:bg-slate-800/60'
                        }`}
                      >
                        <span className={`w-6 shrink-0 text-center text-[10px] tabular-nums ${active ? 'text-emerald-600 dark:text-emerald-400 font-bold' : 'text-slate-400'}`}>
                          {item.index}
                        </span>
                        {item.logo ? (
                          <img
                            src={item.logo}
                            alt=""
                            loading="lazy"
                            referrerPolicy="no-referrer"
                            onError={(event) => {
                              event.currentTarget.style.display = 'none';
                            }}
                            className="w-7 h-7 rounded object-contain bg-slate-100 dark:bg-slate-800 shrink-0"
                          />
                        ) : (
                          <span className="w-7 h-7 rounded bg-slate-100 dark:bg-slate-800 inline-flex items-center justify-center shrink-0">
                            <Tv className="w-3.5 h-3.5 text-slate-400" />
                          </span>
                        )}
                        <div className="min-w-0 flex-1">
                          <div className={`text-[11px] font-semibold truncate ${active ? 'text-emerald-700 dark:text-emerald-300' : 'text-slate-900 dark:text-slate-100'}`}>
                            {item.name}
                          </div>
                          <div className="flex items-center gap-1.5 text-[10px] text-slate-500 dark:text-slate-400 min-w-0">
                            <span className="truncate">{item.group}</span>
                            {check && (
                              <span
                                className={`inline-flex items-center gap-0.5 shrink-0 ${
                                  check.state === 'ok'
                                    ? 'text-emerald-600 dark:text-emerald-400'
                                    : check.state === 'fail'
                                      ? 'text-red-500'
                                      : 'text-slate-400'
                                }`}
                              >
                                {check.state === 'ok' ? (
                                  <CheckCircle2 className="w-2.5 h-2.5" />
                                ) : check.state === 'fail' ? (
                                  <XCircle className="w-2.5 h-2.5" />
                                ) : (
                                  <Loader2 className="w-2.5 h-2.5 animate-spin" />
                                )}
                                <span className="tabular-nums" dir="ltr">
                                  {check.detail}
                                </span>
                              </span>
                            )}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={(event) => {
                            event.stopPropagation();
                            void handleCheckItem(item);
                          }}
                          disabled={check?.state === 'checking'}
                          className={`shrink-0 inline-flex items-center justify-center w-6 h-6 rounded border cursor-pointer disabled:opacity-50 ${
                            check?.state === 'ok'
                              ? 'border-emerald-500/40 text-emerald-600 dark:text-emerald-400'
                              : check?.state === 'fail'
                                ? 'border-red-500/40 text-red-500'
                                : 'border-slate-200 dark:border-slate-700 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200'
                          }`}
                          title="فحص صلاحية الرابط"
                          aria-label="فحص صلاحية الرابط"
                        >
                          {check?.state === 'checking' ? (
                            <Loader2 className="w-3 h-3 animate-spin" />
                          ) : (
                            <Shield className="w-3 h-3" />
                          )}
                        </button>
                        <span className={`shrink-0 ${active ? 'text-emerald-600 dark:text-emerald-400' : 'text-slate-300 dark:text-slate-600'}`}>
                          <Play className="w-3.5 h-3.5" />
                        </span>
                      </div>
                    );
                  })
                )}
              </div>

              {filteredItems.length > visibleItems.length && (
                <div className="p-2 border-t border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0D131F]">
                  <button
                    type="button"
                    onClick={() => setVisibleCount((value) => value + PAGE_SIZE)}
                    className="w-full h-7 rounded-md border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-[11px] font-medium text-slate-600 dark:text-slate-300 cursor-pointer"
                  >
                    عرض المزيد ({Math.max(filteredItems.length - visibleItems.length, 0).toLocaleString('ar-EG')} متبقٍ)
                  </button>
                </div>
              )}
            </div>
          </aside>
        </div>
      </div>
    </div>
  );
}
