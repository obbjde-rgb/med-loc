import { useMemo, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { Check, Copy, Download, ExternalLink, FileText, Play } from 'lucide-react';
import { apiAsset } from '../lib/staticBridge';

interface RichMediaPreviewProps {
  content: string;
}

type MediaKind = 'image' | 'audio' | 'video' | 'pdf' | 'file';

interface InlineMedia {
  kind: MediaKind;
  src: string;
  label: string;
}

const EXT_KIND: Record<string, MediaKind> = {
  png: 'image', jpg: 'image', jpeg: 'image', gif: 'image', webp: 'image', bmp: 'image', avif: 'image', svg: 'image', ico: 'image', apng: 'image', jfif: 'image',
  heic: 'file', heif: 'file', tif: 'file', tiff: 'file',
  mp3: 'audio', wav: 'audio', ogg: 'audio', oga: 'audio', m4a: 'audio', aac: 'audio', flac: 'audio', opus: 'audio', weba: 'audio', amr: 'audio', aiff: 'audio', aif: 'audio',
  wma: 'file', mid: 'file', midi: 'file',
  mp4: 'video', webm: 'video', ogv: 'video', mov: 'video', m4v: 'video', mkv: 'video', m3u8: 'video', ts: 'video', mts: 'video', m2ts: 'video', '3gp': 'video',
  mpg: 'file', mpeg: 'file', avi: 'file', wmv: 'file', flv: 'file',
  pdf: 'pdf',
};

const LOCAL_ROOT = /^\/(?:root|home|tmp|var|mnt|media|Users|app|workspace|content|data|opt|srv|etc)\//;

function mediaEndpoint(pathValue: string): string {
  return apiAsset(`/api/media?path=${encodeURIComponent(pathValue)}`);
}

function stripTrailing(raw: string): string {
  return raw.replace(/[)\]}>.,;!؟?]+$/, '');
}

function baseName(raw: string): string {
  const s = stripTrailing(raw).split(/[?#]/)[0].replace(/[\\/]+$/, '');
  const i = Math.max(s.lastIndexOf('/'), s.lastIndexOf('\\'));
  return s.slice(i + 1) || s || 'file';
}

function pathFromFileUrl(raw: string): string {
  let p = raw.slice('file://'.length);
  try {
    p = decodeURIComponent(p);
  } catch {
    /* ignore malformed escapes */
  }
  return p;
}

function isLocalRef(raw: string): boolean {
  return raw.startsWith('file://') || /^[A-Za-z]:[\\/]/.test(raw) || LOCAL_ROOT.test(raw);
}

function mediaKindOf(raw: string): MediaKind | null {
  const clean = raw.split('#')[0].split('?')[0].toLowerCase();
  const match = clean.match(/\.([a-z0-9]+)$/);
  return match ? EXT_KIND[match[1]] || null : null;
}

function toEmbedSrc(raw: string): string | null {
  const url = stripTrailing(raw);
  if (!url) return null;
  if (url.startsWith('file://')) return mediaEndpoint(pathFromFileUrl(url));
  if (/^[A-Za-z]:[\\/]/.test(url) || LOCAL_ROOT.test(url)) return mediaEndpoint(url);
  if (url.startsWith('//')) return `https:${url}`;
  if (/^https?:\/\//i.test(url) || url.startsWith('data:')) return url;
  if (url.startsWith('/')) return url;
  if (url.startsWith('public/')) return `/${url.slice('public/'.length)}`;
  if (url.startsWith('./') || url.startsWith('.midad-shared/')) return mediaEndpoint(url);
  return null;
}

function resolveImageSrc(src?: string): string | null {
  if (!src) return null;
  if (src.startsWith('data:')) return src;
  if (isLocalRef(src)) return mediaEndpoint(src.startsWith('file://') ? pathFromFileUrl(src) : src);
  return src;
}

function extractInlineMedia(content: string): InlineMedia[] {
  const scan = content.replace(/```[\s\S]*?```/g, ' ');
  const markdownImages = new Set<string>();
  for (const match of scan.matchAll(/!\[[^\]]*\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g)) {
    markdownImages.add(stripTrailing(match[1]));
  }

  const candidates = new Set<string>();
  for (const match of scan.matchAll(/!?\[[^\]]*\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g)) {
    candidates.add(match[1]);
  }
  for (const match of scan.matchAll(/(?:https?:\/\/|file:\/\/|\/\/|[A-Za-z]:[\\/]|\/|public\/|\.midad-shared\/|\.\/)[^\s<>"'`)\]}]+/g)) {
    candidates.add(match[0]);
  }

  const result: InlineMedia[] = [];
  const seen = new Set<string>();
  for (const rawCandidate of candidates) {
    const raw = stripTrailing(rawCandidate);
    if (markdownImages.has(raw)) continue;
    const kind = mediaKindOf(raw);
    if (!kind) continue;
    const src = toEmbedSrc(raw);
    if (!src || seen.has(src)) continue;
    seen.add(src);
    result.push({ kind, src, label: raw });
  }
  return result;
}

function MediaActions({ src, label }: { src: string; label: string }) {
  const cls =
    'inline-flex items-center gap-1 rounded-full border border-slate-200 dark:border-slate-700 px-2 py-0.5 text-[10px] text-slate-600 dark:text-slate-300 hover:text-emerald-600 dark:hover:text-emerald-400 hover:border-emerald-500/60 transition-colors';
  return (
    <span className="flex flex-wrap items-center gap-1.5 px-2.5 py-1.5 border-t border-slate-200 dark:border-slate-800">
      <a href={src} target="_blank" rel="noopener noreferrer" className={cls}>
        <ExternalLink className="w-3 h-3" /> فتح
      </a>
      <a href={src} download={baseName(label)} className={cls}>
        <Download className="w-3 h-3" /> تحميل
      </a>
    </span>
  );
}

function MediaBlock({ media }: { media: InlineMedia }) {
  if (media.kind === 'image') {
    return (
      <div className="rounded-lg border border-slate-200 dark:border-slate-800 overflow-hidden bg-slate-50 dark:bg-slate-900/60">
        <a href={media.src} target="_blank" rel="noopener noreferrer" className="block">
          <img
            src={media.src}
            alt={media.label}
            loading="lazy"
            className="block max-h-[460px] w-auto max-w-full mx-auto bg-white dark:bg-slate-950"
          />
        </a>
        <MediaActions src={media.src} label={media.label} />
      </div>
    );
  }

  if (media.kind === 'audio') {
    return (
      <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/60 overflow-hidden">
        <div className="p-2.5">
          <div className="text-[10px] font-mono text-slate-500 dark:text-slate-400 truncate" dir="ltr">
            {media.label}
          </div>
          <audio controls preload="metadata" src={media.src} className="w-full mt-1.5" />
        </div>
        <MediaActions src={media.src} label={media.label} />
      </div>
    );
  }

  if (media.kind === 'video') {
    return (
      <div className="rounded-lg border border-slate-200 dark:border-slate-800 overflow-hidden bg-slate-950">
        <video controls preload="metadata" src={media.src} className="w-full max-h-[460px] bg-black" />
        <MediaActions src={media.src} label={media.label} />
      </div>
    );
  }

  if (media.kind === 'file') {
    return (
      <div className="rounded-lg border border-slate-200 dark:border-slate-800 overflow-hidden bg-slate-50 dark:bg-slate-900/60">
        <div className="flex items-center gap-2.5 p-3">
          <span className="grid place-items-center min-w-[34px] h-7 px-1.5 rounded-md bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 text-[9px] font-bold font-mono">
            ملف
          </span>
          <span className="flex-1 min-w-0 truncate text-[11px] font-mono text-slate-600 dark:text-slate-300" dir="ltr">
            {media.label}
          </span>
          <FileText className="w-4 h-4 text-slate-400 shrink-0" />
        </div>
        <MediaActions src={media.src} label={media.label} />
      </div>
    );
  }

  return (
    <div className="rounded-lg border border-slate-200 dark:border-slate-800 overflow-hidden bg-white dark:bg-slate-950">
      <iframe src={media.src} title={media.label} className="w-full h-[480px] bg-white" />
      <MediaActions src={media.src} label={media.label} />
    </div>
  );
}

function extractYouTubeId(url: string): string | null {
  try {
    const u = new URL(url);
    if (u.hostname.includes('youtube.com')) {
      return u.searchParams.get('v');
    }
    if (u.hostname === 'youtu.be') {
      return u.pathname.replace('/', '') || null;
    }
  } catch {
    return null;
  }
  return null;
}

function isSafeHttpUrl(url?: string): boolean {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export function RichMediaPreview({ content }: RichMediaPreviewProps) {
  const [copiedCode, setCopiedCode] = useState<string | null>(null);
  const [activeEmbedId, setActiveEmbedId] = useState<string | null>(null);

  const ytUrls = Array.from(content.matchAll(/https?:\/\/(?:www\.)?(?:youtube\.com\/watch\?v=[\w-]+|youtu\.be\/[\w-]+)/gi)).map(
    (m) => m[0],
  );
  const ytIds = Array.from(new Set(ytUrls.map(extractYouTubeId).filter((v): v is string => Boolean(v))));
  const inlineMedia = useMemo(() => extractInlineMedia(content), [content]);

  const handleCopy = (codeText: string) => {
    navigator.clipboard?.writeText(codeText);
    setCopiedCode(codeText);
    setTimeout(() => setCopiedCode(null), 1600);
  };

  return (
    <div className="space-y-2 text-[13px] leading-relaxed text-slate-800 dark:text-slate-200">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          a: ({ href, children }) => {
            if (!isSafeHttpUrl(href)) return <span>{children}</span>;
            return (
              <a
                href={href}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400 underline underline-offset-4 hover:text-emerald-500"
              >
                <span>{children}</span>
                <ExternalLink className="w-3 h-3 shrink-0" />
              </a>
            );
          },
          img: ({ src, alt, title }) => {
            const original = typeof src === 'string' ? src : '';
            const resolved = resolveImageSrc(original || undefined);
            if (!resolved) return null;
            const label = alt || title || baseName(original) || 'image';
            const nonRenderable = mediaKindOf(original) === 'file';
            return (
              <span className="my-1.5 inline-flex max-w-full flex-col overflow-hidden rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/60 align-top">
                {nonRenderable ? (
                  <span className="flex items-center gap-2 px-2.5 py-2">
                    <FileText className="w-4 h-4 text-slate-400 shrink-0" />
                    <span className="max-w-[280px] truncate text-[10px] font-mono text-slate-500 dark:text-slate-400" dir="ltr">
                      {label}
                    </span>
                  </span>
                ) : (
                  <a href={resolved} target="_blank" rel="noopener noreferrer" className="block">
                    <img
                      src={resolved}
                      alt={label}
                      title={label}
                      loading="lazy"
                      className="block max-h-[460px] w-auto max-w-full"
                    />
                  </a>
                )}
                <MediaActions src={resolved} label={label} />
              </span>
            );
          },
          pre: ({ children }) => <div className="my-1.5">{children}</div>,
          code: ({ className, children }) => {
            const raw = String(children).replace(/\n$/, '');
            const isBlock = Boolean(className) || raw.includes('\n');
            if (!isBlock) {
              return (
                <code
                  dir="ltr"
                  className="px-1 py-0.5 rounded bg-slate-200/70 dark:bg-slate-800 text-emerald-700 dark:text-emerald-300 font-mono text-[11px]"
                >
                  {raw}
                </code>
              );
            }
            return (
              <div dir="ltr" className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-950 text-slate-100 overflow-hidden">
                <div className="flex items-center justify-between px-2.5 py-1 border-b border-slate-800 bg-slate-900/90 text-[11px] text-slate-400">
                  <span className="font-mono">{className?.replace('language-', '') || 'code'}</span>
                  <button
                    type="button"
                    onClick={() => handleCopy(raw)}
                    className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded hover:bg-slate-800 text-slate-300 transition-colors cursor-pointer"
                  >
                    {copiedCode === raw ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                    <span>{copiedCode === raw ? 'تم النسخ' : 'نسخ'}</span>
                  </button>
                </div>
                <pre className="p-2.5 overflow-x-auto text-[11px] font-mono leading-5">
                  <code>{raw}</code>
                </pre>
              </div>
            );
          },
          ul: ({ children }) => <ul className="list-disc pr-4 space-y-0.5">{children}</ul>,
          ol: ({ children }) => <ol className="list-decimal pr-4 space-y-0.5">{children}</ol>,
          h1: ({ children }) => <h1 className="text-base font-bold text-slate-900 dark:text-white mt-2 mb-0.5">{children}</h1>,
          h2: ({ children }) => <h2 className="text-sm font-bold text-slate-900 dark:text-white mt-2 mb-0.5">{children}</h2>,
          h3: ({ children }) => <h3 className="text-[13px] font-semibold text-slate-900 dark:text-white mt-1.5 mb-0.5">{children}</h3>,
          p: ({ children }) => <p className="whitespace-pre-wrap">{children}</p>,
        }}
      >
        {content}
      </ReactMarkdown>

      {inlineMedia.length > 0 && (
        <div className="grid grid-cols-1 gap-2.5 pt-2">
          {inlineMedia.map((media) => (
            <MediaBlock key={media.src} media={media} />
          ))}
        </div>
      )}

      {ytIds.length > 0 && (
        <div className="grid grid-cols-1 gap-3 pt-2">
          {ytIds.map((id) => (
            <div key={id} className="rounded-lg border border-slate-200 dark:border-slate-800 overflow-hidden bg-slate-950">
              {activeEmbedId === id ? (
                <iframe
                  title={`YouTube ${id}`}
                  src={`https://www.youtube-nocookie.com/embed/${id}?autoplay=1`}
                  className="w-full aspect-video"
                  allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                  allowFullScreen
                />
              ) : (
                <button
                  type="button"
                  onClick={() => setActiveEmbedId(id)}
                  className="w-full flex items-center justify-between px-4 py-3 text-right text-slate-200 hover:bg-slate-900 transition-colors cursor-pointer"
                >
                  <div className="flex items-center gap-3">
                    <Play className="w-4 h-4 text-emerald-400 shrink-0" />
                    <span className="text-xs font-mono" dir="ltr">
                      youtube.com/watch?v={id}
                    </span>
                  </div>
                  <span className="text-xs text-emerald-400">تشغيل المعاينة</span>
                </button>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
