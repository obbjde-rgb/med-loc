import type { DeviceBridgeCallEvent } from './aiService';

export interface DeviceBridgeOutcome {
  ok: boolean;
  data?: unknown;
  error?: string;
}

export async function probeBrowserDeviceSnapshot(): Promise<Record<string, unknown>> {
  const nav = navigator as Navigator & {
    deviceMemory?: number;
    connection?: { effectiveType?: string; downlink?: number };
    getBattery?: () => Promise<{ level: number; charging: boolean }>;
  };

  let battery: { levelPercent: number; charging: boolean } | undefined;
  try {
    if (typeof nav.getBattery === 'function') {
      const b = await nav.getBattery();
      battery = { levelPercent: Math.round(b.level * 100), charging: b.charging };
    }
  } catch {
    // ignore battery API blocked
  }

  return {
    userAgent: navigator.userAgent,
    platform: navigator.platform,
    language: navigator.language,
    languages: navigator.languages,
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    online: navigator.onLine,
    cpuCores: navigator.hardwareConcurrency || null,
    deviceMemoryGB: nav.deviceMemory || null,
    network: nav.connection ? { effectiveType: nav.connection.effectiveType, downlinkMbps: nav.connection.downlink } : null,
    screen: {
      width: window.screen?.width,
      height: window.screen?.height,
      viewportWidth: window.innerWidth,
      viewportHeight: window.innerHeight,
      pixelRatio: window.devicePixelRatio,
    },
    battery,
    capabilities: {
      clipboard: Boolean(navigator.clipboard),
      geolocation: Boolean(navigator.geolocation),
      notifications: 'Notification' in window,
      mediaDevices: Boolean(navigator.mediaDevices),
      filePicker: true,
    },
  };
}

function pickFilesViaInput(accept?: string, multiple = false): Promise<File[]> {
  return new Promise((resolve) => {
    const inp = document.createElement('input');
    inp.type = 'file';
    if (accept) inp.accept = accept;
    inp.multiple = multiple;
    inp.style.display = 'none';
    document.body.appendChild(inp);

    let settled = false;
    const cleanup = () => {
      if (inp.parentNode) inp.parentNode.removeChild(inp);
    };

    const done = (files: File[]) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(files);
    };

    inp.addEventListener('change', () => {
      done(Array.from(inp.files || []));
    });
    inp.addEventListener('cancel', () => {
      done([]);
    });

    setTimeout(() => done([]), 60_000);
    inp.click();
  });
}

async function writeClipboardWithGestureFallback(text: string): Promise<boolean> {
  // Try execCommand fallback first (works in some browsers without async clipboard permission)
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', 'true');
    ta.style.position = 'fixed';
    ta.style.left = '-9999px';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    ta.setSelectionRange(0, text.length);
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    if (ok) return true;
  } catch {
    // fall through to manual prompt
  }

  return await new Promise<boolean>((resolve) => {
    const overlay = document.createElement('div');
    overlay.style.cssText = 'position:fixed;inset:0;z-index:2147483647;background:rgba(0,0,0,.45);display:flex;align-items:center;justify-content:center;padding:16px;font-family:system-ui,sans-serif;direction:rtl';
    const box = document.createElement('div');
    box.style.cssText = 'background:#fff;color:#111;max-width:560px;width:100%;border-radius:14px;padding:16px;box-shadow:0 10px 40px rgba(0,0,0,.25)';
    box.innerHTML = '<div style="font-weight:700;margin-bottom:8px;font-size:16px">نسخ إلى الحافظة</div><div style="font-size:13px;color:#444;margin-bottom:10px">تعذر النسخ تلقائياً. انسخ النص أدناه يدوياً (Ctrl/Cmd+C) ثم اضغط تم.</div>';
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.cssText = 'width:100%;min-height:140px;border:1px solid #ccc;border-radius:8px;padding:10px;font-size:13px;direction:ltr;box-sizing:border-box';
    const row = document.createElement('div');
    row.style.cssText = 'display:flex;gap:8px;justify-content:flex-start;margin-top:10px';
    const doneBtn = document.createElement('button');
    doneBtn.textContent = 'تم';
    doneBtn.style.cssText = 'background:#0f766e;color:#fff;border:0;border-radius:8px;padding:8px 14px;cursor:pointer;font-weight:600';
    const cancelBtn = document.createElement('button');
    cancelBtn.textContent = 'إلغاء';
    cancelBtn.style.cssText = 'background:#eee;color:#333;border:0;border-radius:8px;padding:8px 14px;cursor:pointer';
    row.append(cancelBtn, doneBtn);
    box.append(ta, row);
    overlay.appendChild(box);
    document.body.appendChild(overlay);
    ta.focus();
    ta.select();
    const cleanup = (v: boolean) => { overlay.remove(); resolve(v); };
    doneBtn.onclick = () => cleanup(true);
    cancelBtn.onclick = () => cleanup(false);
    overlay.addEventListener('click', (e) => { if (e.target === overlay) cleanup(false); });
  });
}

function readClipboardWithGestureFallback(): Promise<string> {
  return new Promise((resolve, reject) => {
    const overlay = document.createElement('div');
    overlay.style.cssText = 'position:fixed;inset:0;z-index:2147483647;background:rgba(0,0,0,.45);display:flex;align-items:center;justify-content:center;padding:16px;font-family:system-ui,sans-serif;direction:rtl';
    const box = document.createElement('div');
    box.style.cssText = 'background:#fff;color:#111;max-width:560px;width:100%;border-radius:14px;padding:16px;box-shadow:0 10px 40px rgba(0,0,0,.25)';
    box.innerHTML = '<div style="font-weight:700;margin-bottom:8px;font-size:16px">قراءة الحافظة</div><div style="font-size:13px;color:#444;margin-bottom:10px">المتصفح منع القراءة التلقائية (النافذة غير مُركَّزة). اضغط "قراءة الحافظة" للسماح، أو الصق النص يدوياً ثم اضغط "إدراج النص".</div>';
    const ta = document.createElement('textarea');
    ta.placeholder = 'الصق النص هنا إذا لم تعمل القراءة التلقائية...';
    ta.style.cssText = 'width:100%;min-height:140px;border:1px solid #ccc;border-radius:8px;padding:10px;font-size:13px;direction:auto;box-sizing:border-box';
    const status = document.createElement('div');
    status.style.cssText = 'min-height:18px;margin-top:8px;font-size:12px;color:#b45309';
    const row = document.createElement('div');
    row.style.cssText = 'display:flex;gap:8px;justify-content:flex-start;margin-top:10px;flex-wrap:wrap';
    const readBtn = document.createElement('button');
    readBtn.textContent = 'قراءة الحافظة';
    readBtn.style.cssText = 'background:#0f766e;color:#fff;border:0;border-radius:8px;padding:8px 14px;cursor:pointer;font-weight:600';
    const pasteBtn = document.createElement('button');
    pasteBtn.textContent = 'إدراج النص';
    pasteBtn.style.cssText = 'background:#1d4ed8;color:#fff;border:0;border-radius:8px;padding:8px 14px;cursor:pointer;font-weight:600';
    const cancelBtn = document.createElement('button');
    cancelBtn.textContent = 'إلغاء';
    cancelBtn.style.cssText = 'background:#eee;color:#333;border:0;border-radius:8px;padding:8px 14px;cursor:pointer';
    row.append(readBtn, pasteBtn, cancelBtn);
    box.append(ta, status, row);
    overlay.appendChild(box);
    document.body.appendChild(overlay);
    ta.focus();
    const cleanup = () => { overlay.remove(); };
    readBtn.onclick = async () => {
      try {
        window.focus?.();
        const clipText = await navigator.clipboard.readText();
        cleanup();
        resolve(clipText);
      } catch (e) {
        status.textContent = 'تعذر القراءة التلقائية. الصق النص يدوياً في المربع ثم اضغط "إدراج النص".';
        ta.focus();
      }
    };
    pasteBtn.onclick = () => {
      const v = ta.value;
      if (!v) { status.textContent = 'المربع فارغ. الصق النص أولاً.'; ta.focus(); return; }
      cleanup();
      resolve(v);
    };
    cancelBtn.onclick = () => { cleanup(); reject(new Error('ألغى المستخدم طلب قراءة الحافظة.')); };
    overlay.addEventListener('click', (e) => { if (e.target === overlay) { cleanup(); reject(new Error('ألغى المستخدم طلب قراءة الحافظة.')); } });
  });
}

const CLIPBOARD_READ_DEFAULT_LIMIT = 12000;
const CLIPBOARD_READ_MAX_LIMIT = 16000;
const CLIPBOARD_CURSOR_TTL_MS = 10 * 60 * 1000;

interface ClipboardCursorState {
  offset: number;
  signature: string;
  updatedAt: number;
}

// Cursor keeps paging across consecutive reads even when the caller cannot pass
// an explicit `offset`. This is essential because the MCP schema exposed to the
// model may only advertise `{ action, text }`; without a server-side cursor the
// model would otherwise be stuck on page 1 forever.
let clipboardCursor: ClipboardCursorState = { offset: 0, signature: '', updatedAt: 0 };

function clipboardSignature(text: string): string {
  return `${text.length}:${text.slice(0, 96)}:${text.slice(-96)}`;
}

function toClipboardInt(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.floor(value);
  if (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))) {
    return Math.floor(Number(value));
  }
  return undefined;
}

function resetClipboardCursor(signature: string): void {
  clipboardCursor = { offset: 0, signature, updatedAt: Date.now() };
}

function paginateClipboardText(input: Record<string, unknown>, fullText: string) {
  const total = fullText.length;
  const signature = clipboardSignature(fullText);
  const limit = Math.min(
    CLIPBOARD_READ_MAX_LIMIT,
    Math.max(1, toClipboardInt(input.limit) ?? CLIPBOARD_READ_DEFAULT_LIMIT),
  );

  const requestedOffset = toClipboardInt(input.offset);
  let offset: number;
  if (typeof requestedOffset === 'number' && requestedOffset >= 0) {
    // Explicit offset always wins (forward compatible with richer schemas).
    offset = requestedOffset;
  } else if (
    clipboardCursor.signature !== signature ||
    Date.now() - clipboardCursor.updatedAt > CLIPBOARD_CURSOR_TTL_MS ||
    clipboardCursor.offset >= total
  ) {
    // Content changed, cursor expired, or we already finished: restart from 0.
    offset = 0;
  } else {
    offset = clipboardCursor.offset;
  }

  const start = Math.min(Math.max(0, offset), total);
  const cursorMode = typeof requestedOffset === 'number' ? 'explicit' : 'auto';
  const buildEnvelope = (end: number) => {
    const chunk = fullText.slice(start, end);
    const hasMore = end < total;
    // Metadata MUST come before `text` so that if any downstream layer imposes a
    // hard character cap on the serialized result, the paging metadata survives
    // and the caller can still fetch the next page instead of getting stuck.
    return {
      length: total,
      offset: start,
      returned: chunk.length,
      nextOffset: hasMore ? end : null,
      hasMore,
      page: Math.floor(start / limit) + 1,
      totalPages: Math.max(1, Math.ceil(total / limit)),
      cursorMode,
      text: chunk,
    };
  };

  // The server truncates the relayed JSON at 24000 chars; shrink the page until
  // the serialized envelope fits safely so metadata is never cut off.
  const MAX_ENVELOPE_CHARS = 20000;
  let end = Math.min(total, start + limit);
  let result = buildEnvelope(end);
  let guard = 0;
  while (JSON.stringify(result).length > MAX_ENVELOPE_CHARS && end - start > 1 && guard < 24) {
    end = start + Math.max(1, Math.floor((end - start) * 0.8));
    result = buildEnvelope(end);
    guard += 1;
  }

  clipboardCursor = result.hasMore
    ? { offset: start + result.returned, signature, updatedAt: Date.now() }
    : { offset: 0, signature, updatedAt: Date.now() };

  return result;
}

async function runDeviceToolLocally(call: DeviceBridgeCallEvent): Promise<DeviceBridgeOutcome> {
  const { tool, input } = call;

  try {
    if (tool === 'device_system_info') {
      const info = await probeBrowserDeviceSnapshot();
      return { ok: true, data: info };
    }

    if (tool === 'device_clipboard') {
      const action = String(input.action || 'read');
      if (action === 'write') {
        const text = String(input.text || '');
        try {
          if (!navigator.clipboard?.writeText) throw new Error('Clipboard API غير متوفرة');
          window.focus?.();
          await navigator.clipboard.writeText(text);
          resetClipboardCursor(clipboardSignature(text));
          return { ok: true, data: { copied: true, length: text.length } };
        } catch {
          const ok = await writeClipboardWithGestureFallback(text);
          if (ok) resetClipboardCursor(clipboardSignature(text));
          return ok
            ? { ok: true, data: { copied: true, length: text.length, via: 'user-gesture-fallback' } }
            : { ok: false, error: 'تعذر النسخ إلى الحافظة. امنح الإذن أو انسخ يدوياً.' };
        }
      }
      try {
        if (!navigator.clipboard?.readText) throw new Error('Clipboard API غير متوفرة');
        window.focus?.();
        if (!document.hasFocus()) {
          // give the browser a moment to regain focus
          await new Promise((r) => setTimeout(r, 150));
        }
        const clipText = await navigator.clipboard.readText();
        // Ship the full text alongside the page so the server can spool it to a
        // file and let the agent page through it with read()/offset instead of
        // relying on a size-capped tool result.
        return { ok: true, data: { ...paginateClipboardText(input, clipText), fullText: clipText } };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        const needsGesture = /focus|notallowed|denied|permission|غير متوفرة/i.test(msg) || !document.hasFocus();
        if (needsGesture) {
          try {
            const clipText = await readClipboardWithGestureFallback();
            return {
              ok: true,
              data: { ...paginateClipboardText(input, clipText), fullText: clipText, via: 'user-gesture-fallback' },
            };
          } catch (fallbackErr) {
            return { ok: false, error: fallbackErr instanceof Error ? fallbackErr.message : 'تعذر قراءة الحافظة.' };
          }
        }
        return { ok: false, error: `تعذر قراءة الحافظة: ${msg}` };
      }
    }

    if (tool === 'device_location') {
      if (!navigator.geolocation) {
        return { ok: false, error: 'خدمة الموقع الجغرافي غير مدعومة في هذا المتصفح.' };
      }
      const pos = await new Promise<GeolocationPosition>((resolve, reject) => {
        navigator.geolocation.getCurrentPosition(resolve, reject, {
          enableHighAccuracy: false,
          timeout: 15000,
          maximumAge: 60000,
        });
      });
      return {
        ok: true,
        data: {
          latitude: pos.coords.latitude,
          longitude: pos.coords.longitude,
          accuracyMeters: pos.coords.accuracy,
          timestamp: new Date(pos.timestamp).toISOString(),
        },
      };
    }

    if (tool === 'device_notify') {
      if (!('Notification' in window)) {
        return { ok: false, error: 'إشعارات المتصفح غير مدعومة في هذه النافذة.' };
      }
      let perm = Notification.permission;
      if (perm === 'default') {
        perm = await Notification.requestPermission();
      }
      if (perm !== 'granted') {
        return { ok: false, error: `رفض المتصفح إذن الإشعارات (${perm}).` };
      }
      const title = String(input.title || 'مداد الرحمن');
      const body = String(input.body || '');
      new Notification(title, { body });
      return { ok: true, data: { notified: true, title, body } };
    }

    if (tool === 'device_pick_files') {
      const accept = typeof input.accept === 'string' ? input.accept : undefined;
      const multiple = Boolean(input.multiple);
      const files = await pickFilesViaInput(accept, multiple);
      if (files.length === 0) {
        return { ok: false, error: 'لم يتم اختيار أي ملفات من الجهاز.' };
      }
      const out = await Promise.all(
        files.slice(0, 10).map(async (f) => {
          const isTextLike =
            f.type.startsWith('text/') ||
            /\.(txt|md|json|ts|tsx|js|jsx|css|html|csv|xml|yaml|yml|log|py|sql)$/i.test(f.name);
          let textPreview: string | undefined;
          if (isTextLike && f.size <= 512 * 1024) {
            textPreview = (await f.text()).slice(0, 12000);
          }
          return {
            name: f.name,
            size: f.size,
            type: f.type || 'application/octet-stream',
            lastModified: new Date(f.lastModified).toISOString(),
            textPreview,
          };
        }),
      );
      return { ok: true, data: { count: out.length, files: out } };
    }

    if (tool === 'device_download_file') {
      const filename = String(input.filename || `midad-${Date.now()}.txt`).replace(/[\\/:*?"<>|]/g, '_');
      const content = String(input.content ?? '');
      const mimeType = String(input.mimeType || 'text/plain;charset=utf-8');
      const blob = new Blob([content], { type: mimeType });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      a.style.display = 'none';
      document.body.appendChild(a);
      a.click();
      setTimeout(() => {
        if (a.parentNode) a.parentNode.removeChild(a);
        URL.revokeObjectURL(url);
      }, 1000);
      return { ok: true, data: { downloaded: true, filename, bytes: blob.size } };
    }

    if (tool === 'device_capture_snapshot') {
      if (!navigator.mediaDevices) {
        return { ok: false, error: 'واجهة الوسائط غير مدعومة في هذا المتصفح.' };
      }
      const source = String(input.source || 'screen');
      const stream =
        source === 'camera'
          ? await navigator.mediaDevices.getUserMedia({ video: true, audio: false })
          : await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
      try {
        const video = document.createElement('video');
        video.srcObject = stream;
        video.muted = true;
        await video.play();
        await new Promise((r) => setTimeout(r, 200));
        const width = video.videoWidth || 640;
        const height = video.videoHeight || 360;
        const canvas = document.createElement('canvas');
        canvas.width = Math.min(width, 960);
        canvas.height = Math.round((height / width) * canvas.width);
        const ctx = canvas.getContext('2d');
        ctx?.drawImage(video, 0, 0, canvas.width, canvas.height);
        const dataUrl = canvas.toDataURL('image/jpeg', 0.7);
        return {
          ok: true,
          data: {
            captured: true,
            source,
            width: canvas.width,
            height: canvas.height,
            dataUrlLength: dataUrl.length,
          },
        };
      } finally {
        stream.getTracks().forEach((t) => t.stop());
      }
    }

    if (tool === 'device_open_url') {
      const rawUrl = String(input.url || '').trim();
      const lower = rawUrl.toLowerCase();
      if (!rawUrl || lower.startsWith('javascript:') || lower.startsWith('data:') || lower.startsWith('vbscript:')) {
        return { ok: false, error: 'تم حظر الرابط لأسباب أمنية.' };
      }
      if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(rawUrl)) {
        return { ok: false, error: 'صيغة الرابط غير صالحة.' };
      }
      const a = document.createElement('a');
      a.href = rawUrl;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      a.style.display = 'none';
      document.body.appendChild(a);
      a.click();
      setTimeout(() => {
        if (a.parentNode) a.parentNode.removeChild(a);
      }, 500);
      return { ok: true, data: { launched: true, url: rawUrl } };
    }

    return { ok: false, error: `أداة جهاز غير معروفة: ${tool}` };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'فشل تنفيذ أداة الجهاز على المتصفح.',
    };
  }
}

const handledDeviceCallIds = new Set<string>();

export async function handleIncomingDeviceBridgeCall(call: DeviceBridgeCallEvent): Promise<DeviceBridgeOutcome> {
  if (!call?.callId || handledDeviceCallIds.has(call.callId)) {
    return { ok: true, data: { deduplicated: true } };
  }
  handledDeviceCallIds.add(call.callId);
  if (handledDeviceCallIds.size > 200) {
    const first = handledDeviceCallIds.values().next().value;
    if (first) handledDeviceCallIds.delete(first);
  }

  const outcome = await runDeviceToolLocally(call);
  await fetch(`/api/opencode/device-bridge/${encodeURIComponent(call.callId)}/result`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include',
    body: JSON.stringify(outcome),
  }).catch(() => undefined);
  return outcome;
}
