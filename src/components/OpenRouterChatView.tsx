import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle,
  Check,
  ChevronDown,
  Copy,
  Cpu,
  Download,
  History,
  Info,
  KeyRound,
  ListPlus,
  Loader2,
  MessageSquare,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  Send,
  Settings2,
  Sparkles,
  Square,
  Trash2,
  X,
  Zap,
} from 'lucide-react';
import {
  clearOpenRouterApiKey,
  DEFAULT_OPENROUTER_SETTINGS,
  fetchOpenRouterModels,
  fetchOpenRouterSettings,
  resetOpenRouterSettings,
  saveOpenRouterApiKey,
  saveOpenRouterSettings,
  streamOpenRouterChat,
  type OpenRouterApiKeyStatus,
  type OpenRouterModelInfo,
  type OpenRouterSettings,
  type OpenRouterUsage,
} from '../services/openrouterService';
import { upsertChatLog, type ConversationLogRecord } from '../services/chatLogsService';
import { ConversationLogsDrawer } from './ConversationLogsDrawer';
import { RichMediaPreview } from './RichMediaPreview';
import { VoiceInputButton } from './VoiceInputButton';

interface OpenRouterChatViewProps {
  focusMode?: boolean;
}

interface OrToolPart {
  id: string;
  name: string;
  status: 'running' | 'completed' | 'error';
  input?: Record<string, unknown>;
  output?: string;
}

interface OrMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  reasoning?: string;
  model?: string;
  createdAt: string;
  usage?: OpenRouterUsage;
  error?: string;
  toolParts?: OrToolPart[];
}

const MESSAGES_STORAGE_KEY = 'midad_openrouter_messages_v1';
const LOG_ID_STORAGE_KEY = 'midad_openrouter_active_log_v1';

const QUICK_PROMPTS = [
  'اشرح لي الفرق بين النماذج المفتوحة والمغلقة بإيجاز.',
  'اكتب دالة TypeScript لقراءة ملف JSON بأمان مع معالجة الأخطاء.',
  'لخّص أهم مبادئ تصميم واجهات المستخدم العربية (RTL).',
  'اقترح خطة عمل لتحسين أداء تطبيق ويب بسرعة.',
];

function formatPrice(perMillion: number): string {
  if (!perMillion) return 'مجاني';
  if (perMillion < 0.01) return `$${perMillion.toFixed(4)}/M`;
  return `$${perMillion.toFixed(2)}/M`;
}

function formatContext(tokens: number): string {
  if (!tokens) return '—';
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1)}M`;
  if (tokens >= 1000) return `${Math.round(tokens / 1000)}K`;
  return String(tokens);
}

function loadStoredMessages(): OrMessage[] {
  try {
    const raw = localStorage.getItem(MESSAGES_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((m) => m && (m.role === 'user' || m.role === 'assistant'))
      .map((m) => ({
        id: String(m.id || `m-${Math.random().toString(36).slice(2)}`),
        role: m.role,
        content: String(m.content || ''),
        reasoning: typeof m.reasoning === 'string' ? m.reasoning : undefined,
        model: typeof m.model === 'string' ? m.model : undefined,
        createdAt: typeof m.createdAt === 'string' ? m.createdAt : new Date().toISOString(),
        usage: m.usage,
        error: typeof m.error === 'string' ? m.error : undefined,
      }));
  } catch {
    return [];
  }
}

export function OpenRouterChatView({ focusMode = false }: OpenRouterChatViewProps) {
  const [messages, setMessages] = useState<OrMessage[]>(loadStoredMessages);
  const [input, setInput] = useState('');
  const [streaming, setStreaming] = useState(false);
  const [liveStep, setLiveStep] = useState('');
  const [queue, setQueue] = useState<Array<{ id: string; text: string }>>([]);

  const [settings, setSettings] = useState<OpenRouterSettings>(DEFAULT_OPENROUTER_SETTINGS);
  const [models, setModels] = useState<OpenRouterModelInfo[]>([]);
  const [modelsLoading, setModelsLoading] = useState(false);
  const [modelsError, setModelsError] = useState<string | null>(null);
  const [modelPickerOpen, setModelPickerOpen] = useState(false);
  const [modelQuery, setModelQuery] = useState('');

  const [keyStatus, setKeyStatus] = useState<OpenRouterApiKeyStatus>({
    configured: false,
    source: 'none',
    maskedKey: '',
  });
  const [settingsLoaded, setSettingsLoaded] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [keyInput, setKeyInput] = useState('');
  const [savingKey, setSavingKey] = useState(false);
  const [savingSettings, setSavingSettings] = useState(false);
  const [panelError, setPanelError] = useState<string | null>(null);
  const [panelNotice, setPanelNotice] = useState<string | null>(null);

  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const [activeLogId, setActiveLogId] = useState<string | undefined>(() => {
    try {
      return localStorage.getItem(LOG_ID_STORAGE_KEY) || undefined;
    } catch {
      return undefined;
    }
  });
  const [logsOpen, setLogsOpen] = useState(false);

  const abortRef = useRef<AbortController | null>(null);
  const streamingRef = useRef(false);
  const queueRef = useRef<Array<{ id: string; text: string }>>([]);
  const scrollEndRef = useRef<HTMLDivElement | null>(null);
  const pickerRef = useRef<HTMLDivElement | null>(null);
  const pickerBtnRef = useRef<HTMLButtonElement | null>(null);
  const [pickerPos, setPickerPos] = useState<{ top: number; right: number; width: number } | null>(null);
  const lastSavedSigRef = useRef<string>('');

  useEffect(() => {
    fetchOpenRouterSettings()
      .then((res) => {
        setSettings(res.settings);
        setKeyStatus(res.keyStatus);
        setSettingsLoaded(true);
      })
      .catch((err) => {
        setPanelError(err instanceof Error ? err.message : 'تعذر قراءة إعدادات OpenRouter.');
        setSettingsLoaded(true);
      });

    void refreshModels(false);
  }, []);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    if (!modelPickerOpen) { setPickerPos(null); return; }
    const updatePos = () => {
      const btn = pickerBtnRef.current;
      if (!btn) return;
      const r = btn.getBoundingClientRect();
      const width = Math.min(360, window.innerWidth - 16);
      const right = Math.min(Math.max(8, window.innerWidth - r.right), window.innerWidth - width - 8);
      setPickerPos({ top: r.bottom + 6, right, width });
    };
    updatePos();
    const handleOutside = (e: MouseEvent) => {
      const t = e.target as Node;
      if (pickerRef.current?.contains(t) || pickerBtnRef.current?.contains(t)) return;
      setModelPickerOpen(false);
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setModelPickerOpen(false);
    };
    window.addEventListener('resize', updatePos);
    window.addEventListener('scroll', updatePos, true);
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('keydown', handleKey);
    return () => {
      window.removeEventListener('resize', updatePos);
      window.removeEventListener('scroll', updatePos, true);
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('keydown', handleKey);
    };
  }, [modelPickerOpen]);

  useEffect(() => {
    scrollEndRef.current?.scrollIntoView({ behavior: streaming ? 'auto' : 'smooth' });
  }, [messages, streaming]);

  useEffect(() => {
    if (streaming) return;
    try {
      localStorage.setItem(MESSAGES_STORAGE_KEY, JSON.stringify(messages));
    } catch {
      // ignore storage errors
    }
  }, [messages, streaming]);

  useEffect(() => {
    try {
      if (activeLogId) localStorage.setItem(LOG_ID_STORAGE_KEY, activeLogId);
      else localStorage.removeItem(LOG_ID_STORAGE_KEY);
    } catch {
      // ignore
    }
  }, [activeLogId]);

  useEffect(() => {
    if (streaming || messages.length === 0) return;
    const hasReply = messages.some((m) => m.role === 'assistant' && m.content.trim());
    if (!hasReply) return;
    const last = messages[messages.length - 1];
    const logId = activeLogId || `openrouter-${Date.now()}`;
    const sig = `${logId}:${messages.length}:${last?.content?.length ?? 0}:${last?.usage?.totalTokens ?? 0}`;
    if (sig === lastSavedSigRef.current) return;
    lastSavedSigRef.current = sig;
    if (!activeLogId) setActiveLogId(logId);

    void upsertChatLog({
      id: logId,
      workspace: 'openrouter-chat',
      model: settings.model,
      contextLabel: 'OpenRouter',
      messages: messages.map((m) => ({
        id: m.id,
        role: m.role,
        content: m.content,
        thinking: m.reasoning,
        model: m.model,
        createdAt: m.createdAt,
        usage: m.usage
          ? { inputTokens: m.usage.promptTokens, outputTokens: m.usage.completionTokens, totalTokens: m.usage.totalTokens }
          : undefined,
      })),
    }).catch(() => undefined);
  }, [streaming, messages, activeLogId, settings.model]);

  const refreshModels = async (force: boolean) => {
    setModelsLoading(true);
    setModelsError(null);
    try {
      const payload = await fetchOpenRouterModels(force);
      setModels(payload.models);
    } catch (err) {
      setModelsError(err instanceof Error ? err.message : 'تعذر جلب قائمة النماذج.');
    } finally {
      setModelsLoading(false);
    }
  };

  const chatModels = useMemo(() => {
    const eligible = models.filter((m) => {
      if (m.outputModalities.length === 0) return true;
      return m.outputModalities.includes('text');
    });
    return eligible.length > 0 ? eligible : models;
  }, [models]);

  const filteredModels = useMemo(() => {
    const q = modelQuery.trim().toLowerCase();
    if (!q) return chatModels;
    return chatModels.filter(
      (m) =>
        m.id.toLowerCase().includes(q) ||
        m.name.toLowerCase().includes(q) ||
        m.provider.toLowerCase().includes(q),
    );
  }, [chatModels, modelQuery]);

  const activeModel = models.find((m) => m.id === settings.model);

  const persistSettings = async (patch: Partial<OpenRouterSettings>) => {
    setSettings((prev) => ({ ...prev, ...patch }));
    try {
      const saved = await saveOpenRouterSettings(patch);
      setSettings(saved);
    } catch (err) {
      setPanelError(err instanceof Error ? err.message : 'تعذر حفظ الإعدادات.');
    }
  };

  const handleSelectModel = (modelId: string) => {
    setModelPickerOpen(false);
    setModelQuery('');
    void persistSettings({ model: modelId });
  };

  const handleSaveKey = async () => {
    const key = keyInput.trim();
    if (!key) {
      setPanelError('يرجى إدخال مفتاح OpenRouter أولاً.');
      return;
    }
    setSavingKey(true);
    setPanelError(null);
    setPanelNotice(null);
    try {
      const res = await saveOpenRouterApiKey(key);
      setKeyStatus(res.keyStatus);
      setKeyInput('');
      setPanelNotice('تم التحقق من المفتاح واعتماده بنجاح.');
    } catch (err) {
      setPanelError(err instanceof Error ? err.message : 'تعذر اعتماد المفتاح.');
    } finally {
      setSavingKey(false);
    }
  };

  const handleClearKey = async () => {
    setSavingKey(true);
    setPanelError(null);
    setPanelNotice(null);
    try {
      const res = await clearOpenRouterApiKey();
      setKeyStatus(res.keyStatus);
      setPanelNotice('تمت إزالة المفتاح المخصص. سيُستخدم المتغير البيئي إن وُجد.');
    } catch (err) {
      setPanelError(err instanceof Error ? err.message : 'تعذر إزالة المفتاح.');
    } finally {
      setSavingKey(false);
    }
  };

  const handleSaveSettingsPanel = async () => {
    setSavingSettings(true);
    setPanelError(null);
    setPanelNotice(null);
    try {
      const saved = await saveOpenRouterSettings(settings);
      setSettings(saved);
      setPanelNotice('تم حفظ إعدادات التوليد بنجاح.');
    } catch (err) {
      setPanelError(err instanceof Error ? err.message : 'تعذر حفظ الإعدادات.');
    } finally {
      setSavingSettings(false);
    }
  };

  const handleResetSettings = async () => {
    setSavingSettings(true);
    setPanelError(null);
    setPanelNotice(null);
    try {
      const reset = await resetOpenRouterSettings();
      setSettings(reset);
      setPanelNotice('تمت إعادة الإعدادات إلى القيم الافتراضية.');
    } catch (err) {
      setPanelError(err instanceof Error ? err.message : 'تعذر إعادة تعيين الإعدادات.');
    } finally {
      setSavingSettings(false);
    }
  };

  const syncQueue = (next: Array<{ id: string; text: string }>) => {
    queueRef.current = next;
    setQueue(next);
  };

  const enqueuePrompt = (text: string) => {
    syncQueue([
      ...queueRef.current,
      { id: `q-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, text },
    ]);
  };

  const removeQueued = (id: string) => {
    syncQueue(queueRef.current.filter((q) => q.id !== id));
  };

  useEffect(() => {
    if (streaming) return;
    if (queueRef.current.length === 0) return;
    const next = queueRef.current[0];
    syncQueue(queueRef.current.slice(1));
    const timer = window.setTimeout(() => {
      void handleSend(next.text);
    }, 40);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [streaming, queue.length]);

  const handleStop = () => {
    abortRef.current?.abort();
    abortRef.current = null;
    streamingRef.current = false;
    setStreaming(false);
  };

  const handleNewChat = () => {
    if (streaming) handleStop();
    setMessages([]);
    setActiveLogId(undefined);
    setErrorBanner(null);
    setInput('');
    lastSavedSigRef.current = '';
  };

  const handleSend = async (overrideText?: string) => {
    const text = (overrideText ?? input).trim();
    if (!text) return;
    if (streamingRef.current) {
      enqueuePrompt(text);
      if (overrideText === undefined) setInput('');
      return;
    }

    if (!keyStatus.configured) {
      setSettingsOpen(true);
      setErrorBanner('أضف مفتاح OpenRouter API من لوحة الإعدادات لبدء المحادثة.');
      return;
    }

    setErrorBanner(null);
    const now = new Date().toISOString();
    const userMessage: OrMessage = {
      id: `u-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      role: 'user',
      content: text,
      createdAt: now,
    };
    const assistantId = `a-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const assistantMessage: OrMessage = {
      id: assistantId,
      role: 'assistant',
      content: '',
      reasoning: '',
      model: settings.model,
      createdAt: new Date().toISOString(),
    };

    const history = messages
      .filter((m) => m.content.trim() && !m.error)
      .map((m) => ({ role: m.role, content: m.content }));

    setMessages((prev) => [...prev, userMessage, assistantMessage]);
    setInput('');
    setStreaming(true);
    streamingRef.current = true;

    const controller = new AbortController();
    abortRef.current = controller;

    const updateAssistant = (updater: (m: OrMessage) => OrMessage) => {
      setMessages((prev) => prev.map((m) => (m.id === assistantId ? updater(m) : m)));
    };

    try {
      await streamOpenRouterChat(
        {
          model: settings.model,
          temperature: settings.temperature,
          maxTokens: settings.maxTokens,
          topP: settings.topP,
          systemPrompt: settings.systemPrompt,
          messages: [...history, { role: 'user', content: text }],
        },
        {
          onTextDelta: (delta) => {
            updateAssistant((m) => ({ ...m, content: m.content + delta }));
            setLiveStep((prev) => (prev.startsWith('أصوغ') ? prev : 'أصوغ الرد النهائي بناءً على النتائج...'));
          },
          onReasoningDelta: (delta) => {
            updateAssistant((m) => ({ ...m, reasoning: (m.reasoning || '') + delta }));
            setLiveStep((prev) => (prev.includes('أنفّذ الأداة') ? prev : 'Thinking: أفكر خطوة بخطوة وأحلل المطلوب...'));
          },
          onToolCall: (ev) => {
            setLiveStep(`أنفّذ الأداة: ${ev.name}...`);
            updateAssistant((m) => {
              const parts = [...(m.toolParts || [])];
              const idx = parts.findIndex((p) => p.id === ev.id);
              const next = { id: ev.id, name: ev.name, status: 'running' as const, input: ev.input, output: parts[idx]?.output };
              if (idx >= 0) parts[idx] = next; else parts.push(next);
              return { ...m, toolParts: parts };
            });
          },
          onToolResult: (ev) => {
            setLiveStep(ev.status === 'error' ? `تعذّر تنفيذ ${ev.name} — أراجع السبب...` : `اكتملت الأداة ${ev.name} — أراجع النتيجة...`);
            updateAssistant((m) => {
              const parts = [...(m.toolParts || [])];
              const idx = parts.findIndex((p) => p.id === ev.id);
              const next = { id: ev.id, name: ev.name, status: ev.status, input: parts[idx]?.input, output: ev.output };
              if (idx >= 0) parts[idx] = next; else parts.push(next);
              return { ...m, toolParts: parts };
            });
          },
          onUsage: (usage) => {
            updateAssistant((m) => ({ ...m, usage }));
          },
          onError: (err) => {
            updateAssistant((m) => ({
              ...m,
              error: err.message,
              content: m.content || `⚠️ ${err.message}`,
            }));
            setErrorBanner(err.message);
          },
          onDone: (summary) => {
            updateAssistant((m) => ({ ...m, model: summary.model || m.model }));
          },
        },
        controller.signal,
      );
    } catch (err) {
      if (!controller.signal.aborted) {
        const message = err instanceof Error ? err.message : 'تعذر إتمام طلب OpenRouter.';
        setErrorBanner(message);
        updateAssistant((m) => ({ ...m, error: message, content: m.content || `⚠️ ${message}` }));
      }
      } finally {
        if (abortRef.current === controller) abortRef.current = null;
        setStreaming(false);
        streamingRef.current = false;
        setLiveStep('');
      }
  };

  const handleCopy = (message: OrMessage) => {
    navigator.clipboard
      ?.writeText(message.content)
      .then(() => {
        setCopiedId(message.id);
        setTimeout(() => setCopiedId(null), 1600);
      })
      .catch(() => undefined);
  };

  const handleExport = () => {
    if (messages.length === 0) return;
    const lines: string[] = [
      `# محادثة OpenRouter — ${settings.model}`,
      `- التاريخ: ${new Date().toLocaleString('ar-EG')}`,
      '',
      '---',
      '',
    ];
    for (const m of messages) {
      lines.push(`### ${m.role === 'user' ? 'المستخدم' : 'المساعد'}`);
      if (m.reasoning) lines.push(`> مسار التفكير:\n> ${m.reasoning.replace(/\n/g, '\n> ')}\n`);
      lines.push(m.content || '');
      lines.push('');
    }
    const blob = new Blob([lines.join('\n')], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `openrouter-chat-${Date.now()}.md`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleRestoreLog = (log: ConversationLogRecord) => {
    if (streaming) handleStop();
    setActiveLogId(log.id);
    if (log.model) {
      setSettings((prev) => ({ ...prev, model: log.model }));
    }
    const restored: OrMessage[] = log.messages.map((m) => ({
      id: m.id,
      role: m.role === 'user' ? 'user' : 'assistant',
      content: m.content,
      reasoning: m.thinking,
      model: m.model || log.model,
      createdAt: m.createdAt,
      usage: m.usage
        ? { promptTokens: m.usage.inputTokens, completionTokens: m.usage.outputTokens, totalTokens: m.usage.totalTokens }
        : undefined,
    }));
    lastSavedSigRef.current = '';
    setMessages(restored);
  };

  const keyBadge = keyStatus.configured
    ? keyStatus.source === 'custom'
      ? 'مفتاح مخصص'
      : 'مفتاح بيئي'
    : 'غير مهيّأ';

  return (
    <div className="flex-1 min-h-0 w-full flex flex-col overflow-hidden">
      {/* Toolbar */}
      {!focusMode && (
        <div className="shrink-0 border-b border-slate-200/80 dark:border-slate-800/80 bg-white/80 dark:bg-[#0B0F17]/80 backdrop-blur px-2 py-1.5 flex items-center gap-1 min-w-0 overflow-x-auto no-scrollbar">
          <div className="flex items-center gap-1 shrink-0">
            <Sparkles className="w-3.5 h-3.5 text-violet-500" />
            <span className="hidden sm:inline text-[11px] font-bold text-slate-900 dark:text-white whitespace-nowrap">دردشة OpenRouter</span>
            <span className="hidden md:inline-flex items-center gap-0.5 px-1 py-0.5 rounded-full text-[9px] font-medium bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 whitespace-nowrap">
              <Zap className="w-2.5 h-2.5" />
              مباشر
            </span>
          </div>

          {/* Model Picker */}
          <div className="relative inline-flex items-center min-w-0 flex-1 sm:flex-none">
            <button
              ref={pickerBtnRef}
              type="button"
              onClick={() => setModelPickerOpen((v) => !v)}
              className="inline-flex items-center gap-1 h-6.5 w-full sm:w-auto sm:max-w-[280px] px-1.5 rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-[10px] font-medium text-slate-800 dark:text-slate-100 hover:border-emerald-500/50 transition-colors cursor-pointer min-w-0"
              title={settings.model}
              aria-haspopup="listbox"
              aria-expanded={modelPickerOpen}
            >
              <Cpu className="w-3 h-3 text-slate-400 shrink-0" />
              <span className="truncate font-mono" dir="ltr">
                {settings.model || 'اختر نموذجاً'}
              </span>
              <ChevronDown className={`w-3 h-3 text-slate-400 shrink-0 transition-transform ${modelPickerOpen ? 'rotate-180' : ''}`} />
            </button>

            {modelPickerOpen && pickerPos && createPortal(
              <div
                ref={pickerRef}
                className="fixed rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0E1420] shadow-2xl z-[999] overflow-hidden"
                style={{ top: pickerPos.top, right: pickerPos.right, width: pickerPos.width }}
              >
                <div className="p-2 border-b border-slate-200 dark:border-slate-800 space-y-1.5 bg-white dark:bg-[#0E1420]">
                  <div className="relative">
                    <Search className="w-3.5 h-3.5 text-slate-400 absolute right-2.5 top-2" />
                    <input
                      autoFocus
                      value={modelQuery}
                      onChange={(e) => setModelQuery(e.target.value)}
                      placeholder="ابحث بالاسم أو المعرّف..."
                      className="w-full h-8 pr-8 pl-2 rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-xs text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-1 focus:ring-emerald-500"
                    />
                  </div>
                  <div className="flex items-center justify-between px-1 text-[10px] text-slate-500 dark:text-slate-400">
                    <span className="tabular-nums">{filteredModels.length} / {chatModels.length} نموذج</span>
                    <button
                      type="button"
                      onClick={() => void refreshModels(true)}
                      disabled={modelsLoading}
                      className="inline-flex items-center gap-1 hover:text-emerald-500 transition-colors cursor-pointer disabled:opacity-50"
                    >
                      <RefreshCw className={`w-3 h-3 ${modelsLoading ? 'animate-spin' : ''}`} />
                      تحديث
                    </button>
                  </div>
                  {modelsError && chatModels.length > 0 && (
                    <div className="text-[10px] text-amber-600 dark:text-amber-400 px-1 truncate" title={modelsError}>تعذر التحديث: {modelsError}</div>
                  )}
                </div>
                <div className="max-h-80 overflow-y-auto overscroll-contain bg-white dark:bg-[#0E1420]">
                  {modelsLoading && chatModels.length === 0 ? (
                    <div className="p-4 text-center text-xs text-slate-500 flex items-center justify-center gap-2">
                      <Loader2 className="w-3.5 h-3.5 animate-spin" /> جارٍ تحميل النماذج...
                    </div>
                  ) : modelsError && chatModels.length === 0 ? (
                    <div className="p-3 text-center text-xs text-rose-600 dark:text-rose-400 space-y-2">
                      <div>{modelsError}</div>
                      <button type="button" onClick={() => void refreshModels(true)} className="underline cursor-pointer">إعادة المحاولة</button>
                    </div>
                  ) : filteredModels.length === 0 ? (
                    <div className="p-4 text-center text-xs text-slate-500">لا توجد نتائج مطابقة.</div>
                  ) : (
                    <ul className="py-1">
                      {filteredModels.map((m) => {
                        const active = m.id === settings.model;
                        return (
                          <li key={m.id}>
                            <button
                              type="button"
                              onClick={() => handleSelectModel(m.id)}
                              className={`w-full px-3 py-2 text-right flex items-start justify-between gap-2 transition-colors cursor-pointer ${
                                active ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300' : 'text-slate-800 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800/80'
                              }`}
                            >
                              <div className="min-w-0 flex-1">
                                <div className="text-[11px] font-medium truncate text-slate-900 dark:text-slate-100" title={m.name || m.id}>
                                  {m.name && m.name !== m.id ? m.name : m.id}
                                </div>
                                <div className="text-[10px] font-mono text-slate-500 dark:text-slate-400 truncate" dir="ltr" title={m.id}>{m.id}</div>
                                <div className="mt-0.5 flex items-center gap-1.5 text-[10px] text-slate-500 dark:text-slate-400">
                                  <span className="tabular-nums">{formatContext(m.contextLength)} ctx</span>
                                  <span className="text-slate-300 dark:text-slate-700">·</span>
                                  <span className="tabular-nums">{formatPrice(m.promptPricePerMillion)}</span>
                                  {m.free && <span className="text-emerald-600 dark:text-emerald-400 font-medium">مجاني</span>}
                                </div>
                              </div>
                              {active && <Check className="w-3.5 h-3.5 text-emerald-500 shrink-0 mt-0.5" />}
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </div>
              </div>,
              document.body
            )}
          </div>

          <button
            type="button"
            onClick={() => setSettingsOpen(true)}
            className={`relative inline-flex items-center justify-center w-6.5 h-6.5 rounded-md border transition-colors cursor-pointer shrink-0 ${
              keyStatus.configured
                ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                : 'border-amber-500/50 bg-amber-500/10 text-amber-700 dark:text-amber-300'
            }`}
            title={`إعدادات المفتاح — ${keyBadge}`}
            aria-label="إعدادات مفتاح OpenRouter"
          >
            <KeyRound className="w-3 h-3" />
            <span
              className={`absolute -top-0.5 -left-0.5 w-1.5 h-1.5 rounded-full ${
                keyStatus.configured ? 'bg-emerald-500' : 'bg-amber-500'
              }`}
            />
          </button>

          <div className="mr-auto flex items-center gap-0.5 shrink-0">
            <button
              type="button"
              onClick={() => setLogsOpen(true)}
              title="سجل محادثات OpenRouter"
              className="inline-flex items-center justify-center w-6.5 h-6.5 rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-slate-500 dark:text-slate-400 hover:text-emerald-600 dark:hover:text-emerald-400 transition-colors cursor-pointer shrink-0"
            >
              <History className="w-3 h-3" />
            </button>
            <button
              type="button"
              onClick={handleExport}
              disabled={messages.length === 0}
              title="تصدير المحادثة كملف Markdown"
              className="inline-flex items-center justify-center w-6.5 h-6.5 rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-slate-500 dark:text-slate-400 hover:text-emerald-600 dark:hover:text-emerald-400 transition-colors cursor-pointer disabled:opacity-40 shrink-0"
            >
              <Download className="w-3 h-3" />
            </button>
            <button
              type="button"
              onClick={handleNewChat}
              disabled={messages.length === 0 && !streaming}
              title="محادثة جديدة"
              aria-label="محادثة جديدة"
              className="inline-flex items-center justify-center w-6.5 h-6.5 rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-slate-500 dark:text-slate-400 hover:text-rose-600 dark:hover:text-rose-400 transition-colors cursor-pointer disabled:opacity-40 shrink-0"
            >
              <Trash2 className="w-3 h-3" />
            </button>
            <button
              type="button"
              onClick={() => setSettingsOpen((v) => !v)}
              title="لوحة الإعدادات"
              className={`inline-flex items-center justify-center w-6.5 h-6.5 rounded-md border transition-colors cursor-pointer shrink-0 ${
                settingsOpen
                  ? 'border-emerald-500/50 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'
                  : 'border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-slate-500 dark:text-slate-400 hover:text-emerald-600 dark:hover:text-emerald-400'
              }`}
            >
              <Settings2 className="w-3 h-3" />
            </button>
          </div>
        </div>
      )}

      {errorBanner && (
        <div className="shrink-0 mx-2.5 sm:mx-4 mt-2 flex items-start gap-2 rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-700 dark:text-rose-300">
          <AlertTriangle className="w-3.5 h-3.5 mt-0.5 shrink-0" />
          <span className="flex-1">{errorBanner}</span>
          <button
            type="button"
            onClick={() => setErrorBanner(null)}
            className="shrink-0 hover:text-rose-900 dark:hover:text-rose-100 cursor-pointer"
            aria-label="إغلاق التنبيه"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      <div className="flex-1 min-h-0 min-w-0 flex relative overflow-hidden">
        <div className="flex-1 min-w-0 min-h-0 flex flex-col">
          {/* Messages */}
          <div className="flex-1 min-h-0 overflow-y-auto px-2.5 sm:px-4 py-3 space-y-3">
            {messages.length === 0 ? (
              <div className="h-full flex flex-col items-center justify-center text-center gap-3 py-10">
                <div className="w-12 h-12 rounded-2xl bg-gradient-to-br from-violet-500/20 to-emerald-500/20 border border-violet-500/30 flex items-center justify-center">
                  <MessageSquare className="w-6 h-6 text-violet-500" />
                </div>
                <div className="space-y-1">
                  <h2 className="text-sm font-bold text-slate-900 dark:text-white">قسم دردشة OpenRouter المستقل</h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400 max-w-md">
                    اختر أي نموذج من مئات النماذج المتاحة عبر OpenRouter، وابدأ محادثة بثٍّ مباشر مع مسار تفكير وإحصاءات استخدام.
                  </p>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 w-full max-w-xl pt-2">
                  {QUICK_PROMPTS.map((prompt) => (
                    <button
                      key={prompt}
                      type="button"
                      onClick={() => setInput(prompt)}
                      className="text-right text-[11px] leading-relaxed rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/60 px-3 py-2 text-slate-700 dark:text-slate-300 hover:border-violet-400/60 hover:bg-violet-500/5 transition-colors cursor-pointer"
                    >
                      {prompt}
                    </button>
                  ))}
                </div>
                {!keyStatus.configured && settingsLoaded && (
                  <button
                    type="button"
                    onClick={() => setSettingsOpen(true)}
                    className="mt-1 inline-flex items-center gap-1.5 text-[11px] font-medium text-amber-700 dark:text-amber-300 hover:underline cursor-pointer"
                  >
                    <KeyRound className="w-3.5 h-3.5" />
                    أضف مفتاح OpenRouter للبدء
                  </button>
                )}
              </div>
            ) : (
              messages.map((message) => {
                const isUser = message.role === 'user';
                return (
                  <div key={message.id} className={`flex gap-2 ${isUser ? 'justify-start flex-row-reverse' : 'justify-start'}`}>
                    <div
                      className={`w-6 h-6 rounded-md shrink-0 flex items-center justify-center text-[10px] font-bold mt-0.5 ${
                        isUser
                          ? 'bg-emerald-600 text-white'
                          : 'bg-gradient-to-br from-violet-500 to-indigo-600 text-white'
                      }`}
                    >
                      {isUser ? 'أنا' : <Sparkles className="w-3 h-3" />}
                    </div>
                    <div className={`min-w-0 max-w-[92%] sm:max-w-[85%] ${isUser ? 'items-end' : ''}`}>
                      <div
                        className={`rounded-xl px-3 py-2 border ${
                          isUser
                            ? 'bg-emerald-600/10 border-emerald-600/25 dark:bg-emerald-500/10 dark:border-emerald-500/25'
                            : 'bg-white dark:bg-[#0E1420] border-slate-200 dark:border-slate-800'
                        }`}
                      >
                        {!isUser && message.reasoning ? (
                          <details className="mb-1.5 rounded-lg border border-slate-200/70 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/60 px-2 py-1">
                            <summary className="text-[10px] font-medium text-slate-500 dark:text-slate-400 cursor-pointer">
                              مسار التفكير
                            </summary>
                            <div className="mt-1 text-[11px] whitespace-pre-wrap text-slate-600 dark:text-slate-300" dir="auto">
                              {message.reasoning}
                            </div>
                          </details>
                        ) : null}

                        {!isUser && message.toolParts && message.toolParts.length > 0 ? (
                          <details className="mb-1.5 rounded-lg border border-violet-200/70 dark:border-violet-900/40 bg-violet-50/60 dark:bg-violet-950/20 px-2 py-1">
                            <summary className="text-[10px] font-medium text-violet-700 dark:text-violet-300 cursor-pointer">
                              استدعاءات الأدوات ({message.toolParts.length})
                            </summary>
                            <div className="mt-1 space-y-1">
                              {message.toolParts.map((tp) => (
                                <div key={tp.id} className="rounded border border-slate-200/70 dark:border-slate-800 bg-white/70 dark:bg-slate-900/50 px-1.5 py-1">
                                  <div className="flex items-center gap-1.5 text-[10px]">
                                    <span className={`inline-block w-1.5 h-1.5 rounded-full ${tp.status === 'running' ? 'bg-amber-500 animate-pulse' : tp.status === 'completed' ? 'bg-emerald-500' : 'bg-rose-500'}`} />
                                    <span className="font-mono text-slate-700 dark:text-slate-200" dir="ltr">{tp.name}</span>
                                    <span className="text-slate-400">{tp.status === 'running' ? `جارٍ تنفيذ ${tp.name}...` : tp.status === 'completed' ? 'اكتملت' : 'خطأ'}</span>
                                  </div>
                                  {tp.output ? (
                                    <pre className="mt-1 max-h-28 overflow-auto whitespace-pre-wrap break-words text-[9px] text-slate-600 dark:text-slate-300" dir="auto">
                                      {tp.output.length > 1200 ? `${tp.output.slice(0, 1200)}…` : tp.output}
                                    </pre>
                                  ) : null}
                                </div>
                              ))}
                            </div>
                          </details>
                        ) : null}

                        {message.content ? (
                          <RichMediaPreview content={message.content} />
                        ) : !isUser && streaming ? (
                          <div className="flex items-center gap-1.5 py-0.5 text-[11px] text-slate-500">
                            <Loader2 className="w-3 h-3 animate-spin" />
                            <span>{liveStep || 'Thought: أفهم طلبك وأجهّز الإجابة...'}</span>
                          </div>
                        ) : null}

                        {message.error ? (
                          <div className="mt-1 text-[11px] text-rose-600 dark:text-rose-400">{message.error}</div>
                        ) : null}
                      </div>

                      <div className={`mt-1 flex items-center gap-2 px-1 text-[10px] text-slate-400 ${isUser ? 'justify-end' : ''}`}>
                        <span className="tabular-nums">
                          {new Date(message.createdAt).toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' })}
                        </span>
                        {!isUser && message.model ? (
                          <span className="font-mono truncate max-w-[160px]" dir="ltr" title={message.model}>
                            {message.model}
                          </span>
                        ) : null}
                        {!isUser && message.usage?.totalTokens ? (
                          <span className="tabular-nums">{message.usage.totalTokens} توكن</span>
                        ) : null}
                        {message.content ? (
                          <button
                            type="button"
                            onClick={() => handleCopy(message)}
                            className="inline-flex items-center gap-0.5 hover:text-emerald-600 dark:hover:text-emerald-400 transition-colors cursor-pointer"
                          >
                            {copiedId === message.id ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                            {copiedId === message.id ? 'تم' : 'نسخ'}
                          </button>
                        ) : null}
                      </div>
                    </div>
                  </div>
                );
              })
            )}
            <div ref={scrollEndRef} />
          </div>

          {/* Composer */}
          <div className="shrink-0 border-t border-slate-200/80 dark:border-slate-800/80 bg-white/90 dark:bg-[#0B0F17]/90 backdrop-blur px-2.5 sm:px-4 py-2">
            {queue.length > 0 && (
              <div className="mb-1.5 flex flex-wrap gap-1.5">
                {queue.map((item) => (
                  <span
                    key={item.id}
                    className="inline-flex items-center gap-1 max-w-full sm:max-w-[240px] px-2 py-0.5 rounded-md border border-amber-500/40 bg-amber-500/10 text-[10px] text-amber-700 dark:text-amber-300"
                  >
                    <ListPlus className="w-3 h-3 shrink-0" />
                    <span className="truncate">{item.text}</span>
                    <button
                      type="button"
                      onClick={() => removeQueued(item.id)}
                      className="text-amber-600/70 hover:text-rose-500 cursor-pointer shrink-0"
                      aria-label="إزالة من قائمة الانتظار"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </span>
                ))}
              </div>
            )}
            <div className="flex items-end gap-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900/80 px-2 py-1.5 focus-within:border-emerald-500/60 transition-colors">
              <VoiceInputButton
                disabled={streaming}
                onTranscript={(text) => setInput((prev) => (prev.trim() ? `${prev}\n${text}` : text))}
                className="mb-0.5"
              />
              <textarea
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    void handleSend();
                  }
                }}
                rows={1}
                placeholder={
                  keyStatus.configured
                    ? `اسأل ${activeModel?.name || settings.model}...`
                    : 'أضف مفتاح OpenRouter من الإعدادات للبدء...'
                }
                className="flex-1 max-h-40 min-h-[24px] resize-y bg-transparent text-[13px] leading-6 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none py-0.5 overflow-y-auto"
              />
              {streaming ? (
                input.trim() ? (
                  <button
                    type="button"
                    onClick={() => void handleSend()}
                    className="inline-flex items-center justify-center gap-1 h-8 px-2 rounded-lg bg-amber-600 hover:bg-amber-500 text-white transition-colors cursor-pointer shrink-0"
                    title="إرسال إلى قائمة الانتظار (يُلتقط فور انتهاء الخطوة الحالية)"
                    aria-label="إرسال إلى قائمة الانتظار"
                  >
                    <ListPlus className="w-3.5 h-3.5" />
                    {queue.length > 0 && <span className="text-[10px] tabular-nums">{queue.length}</span>}
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={handleStop}
                    className="inline-flex items-center justify-center w-8 h-8 rounded-lg bg-rose-600 hover:bg-rose-500 text-white transition-colors cursor-pointer shrink-0"
                    title="إيقاف التوليد"
                    aria-label="إيقاف التوليد"
                  >
                    <Square className="w-3.5 h-3.5" />
                  </button>
                )
              ) : (
                <button
                  type="button"
                  onClick={() => void handleSend()}
                  disabled={!input.trim() || !keyStatus.configured}
                  className="inline-flex items-center justify-center w-8 h-8 rounded-lg bg-violet-600 hover:bg-violet-500 text-white transition-colors cursor-pointer shrink-0 disabled:opacity-40 disabled:cursor-not-allowed"
                  title="إرسال"
                  aria-label="إرسال"
                >
                  <Send className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
            <div className="mt-1 flex items-center justify-between px-1 text-[10px] text-slate-400">
              <span>
                {keyStatus.configured ? `المفتاح: ${keyStatus.maskedKey}` : 'لا يوجد مفتاح مهيّأ'}
                {keyStatus.isFreeTier ? ' · الحساب مجاني' : ''}
              </span>
              <span>Enter للإرسال · Shift+Enter لسطر جديد</span>
            </div>
          </div>
        </div>

        {/* Settings Side Panel */}
        {settingsOpen && (
          <aside className="absolute inset-0 z-50 w-full max-w-full sm:static sm:inset-auto sm:z-auto sm:w-80 sm:max-w-[20rem] shrink-0 border-r sm:border-r-0 sm:border-l border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0A0E15] sm:bg-slate-50 dark:sm:bg-[#0A0E15] overflow-y-auto overflow-x-hidden shadow-xl sm:shadow-none">
            <div className="p-3 space-y-4">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-bold text-slate-900 dark:text-white inline-flex items-center gap-1.5">
                  <Settings2 className="w-3.5 h-3.5 text-emerald-500" />
                  إعدادات OpenRouter
                </h3>
                <button
                  type="button"
                  onClick={() => setSettingsOpen(false)}
                  className="inline-flex items-center justify-center w-6 h-6 rounded-md text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-200/60 dark:hover:bg-slate-800 transition-colors cursor-pointer"
                  aria-label="إغلاق الإعدادات"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>

              {panelError && (
                <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-2.5 py-2 text-[11px] text-rose-700 dark:text-rose-300">
                  {panelError}
                </div>
              )}
              {panelNotice && (
                <div className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-2.5 py-2 text-[11px] text-emerald-700 dark:text-emerald-300">
                  {panelNotice}
                </div>
              )}

              {/* API Key */}
              <section className="space-y-2">
                <div className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-700 dark:text-slate-200">
                  <KeyRound className="w-3.5 h-3.5 text-amber-500" />
                  مفتاح OpenRouter API
                </div>
                <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/60 px-2.5 py-2 text-[11px] space-y-1">
                  <div className="flex items-center justify-between">
                    <span className="text-slate-500 dark:text-slate-400">الحالة</span>
                    <span className={keyStatus.configured ? 'text-emerald-600 dark:text-emerald-400 font-medium' : 'text-amber-600 dark:text-amber-400 font-medium'}>
                      {keyBadge}
                    </span>
                  </div>
                  {keyStatus.configured && (
                    <div className="flex items-center justify-between">
                      <span className="text-slate-500 dark:text-slate-400">المفتاح</span>
                      <span className="font-mono text-slate-700 dark:text-slate-300" dir="ltr">
                        {keyStatus.maskedKey}
                      </span>
                    </div>
                  )}
                  {keyStatus.label && (
                    <div className="flex items-center justify-between">
                      <span className="text-slate-500 dark:text-slate-400">الوسم</span>
                      <span className="text-slate-700 dark:text-slate-300 truncate max-w-[150px]">{keyStatus.label}</span>
                    </div>
                  )}
                </div>
                <input
                  type="password"
                  value={keyInput}
                  onChange={(e) => setKeyInput(e.target.value)}
                  placeholder="sk-or-v1-..."
                  dir="ltr"
                  className="w-full h-8 px-2 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-[11px] font-mono text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-1 focus:ring-emerald-500"
                />
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => void handleSaveKey()}
                    disabled={savingKey || !keyInput.trim()}
                    className="flex-1 inline-flex items-center justify-center gap-1 h-7 rounded-md bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-medium transition-colors cursor-pointer disabled:opacity-50"
                  >
                    {savingKey ? <Loader2 className="w-3 h-3 animate-spin" /> : <Save className="w-3 h-3" />}
                    حفظ المفتاح
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleClearKey()}
                    disabled={savingKey || keyStatus.source !== 'custom'}
                    className="inline-flex items-center justify-center h-7 px-2 rounded-md border border-slate-200 dark:border-slate-700 text-[11px] text-slate-600 dark:text-slate-300 hover:text-rose-600 dark:hover:text-rose-400 transition-colors cursor-pointer disabled:opacity-40"
                    title="إزالة المفتاح المخصص"
                  >
                    <Trash2 className="w-3 h-3" />
                  </button>
                </div>
                <a
                  href="https://openrouter.ai/keys"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 text-[10px] text-violet-600 dark:text-violet-400 hover:underline"
                >
                  <Info className="w-3 h-3" />
                  احصل على مفتاح من openrouter.ai/keys
                </a>
              </section>

              <div className="h-px bg-slate-200 dark:bg-slate-800" />

              {/* Generation Settings */}
              <section className="space-y-3">
                <div className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-700 dark:text-slate-200">
                  <Zap className="w-3.5 h-3.5 text-violet-500" />
                  إعدادات التوليد
                </div>

                <label className="block space-y-1">
                  <div className="flex items-center justify-between text-[10px] text-slate-500 dark:text-slate-400">
                    <span>درجة الحرارة (Temperature)</span>
                    <span className="tabular-nums font-mono">{settings.temperature.toFixed(2)}</span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={2}
                    step={0.05}
                    value={settings.temperature}
                    onChange={(e) => setSettings((s) => ({ ...s, temperature: Number(e.target.value) }))}
                    className="w-full accent-violet-600"
                  />
                </label>

                <label className="block space-y-1">
                  <div className="flex items-center justify-between text-[10px] text-slate-500 dark:text-slate-400">
                    <span>Top P</span>
                    <span className="tabular-nums font-mono">{settings.topP.toFixed(2)}</span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.05}
                    value={settings.topP}
                    onChange={(e) => setSettings((s) => ({ ...s, topP: Number(e.target.value) }))}
                    className="w-full accent-violet-600"
                  />
                </label>

                <label className="block space-y-1">
                  <div className="flex items-center justify-between text-[10px] text-slate-500 dark:text-slate-400">
                    <span>الحد الأقصى للرموز</span>
                    <span className="tabular-nums font-mono">{settings.maxTokens}</span>
                  </div>
                  <input
                    type="number"
                    min={1}
                    max={128000}
                    step={256}
                    value={settings.maxTokens}
                    onChange={(e) => setSettings((s) => ({ ...s, maxTokens: Number(e.target.value) }))}
                    className="w-full h-7 px-2 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-[11px] text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-1 focus:ring-emerald-500"
                  />
                </label>

                <label className="block space-y-1">
                  <span className="text-[10px] text-slate-500 dark:text-slate-400">التعليمات النظامية (System Prompt)</span>
                  <textarea
                    value={settings.systemPrompt}
                    onChange={(e) => setSettings((s) => ({ ...s, systemPrompt: e.target.value }))}
                    rows={4}
                    placeholder="مثال: أجب باللغة العربية الفصحى وبأسلوب موجز ومهني."
                    className="w-full resize-y px-2 py-1.5 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-[11px] leading-5 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-1 focus:ring-emerald-500"
                  />
                </label>

                <div className="flex items-center gap-1.5 pt-0.5">
                  <button
                    type="button"
                    onClick={() => void handleSaveSettingsPanel()}
                    disabled={savingSettings}
                    className="flex-1 inline-flex items-center justify-center gap-1 h-7 rounded-md bg-violet-600 hover:bg-violet-500 text-white text-[11px] font-medium transition-colors cursor-pointer disabled:opacity-50"
                  >
                    {savingSettings ? <Loader2 className="w-3 h-3 animate-spin" /> : <Save className="w-3 h-3" />}
                    حفظ
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleResetSettings()}
                    disabled={savingSettings}
                    className="inline-flex items-center justify-center gap-1 h-7 px-2 rounded-md border border-slate-200 dark:border-slate-700 text-[11px] text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white transition-colors cursor-pointer disabled:opacity-40"
                  >
                    <RotateCcw className="w-3 h-3" />
                    افتراضي
                  </button>
                </div>
              </section>

              {(activeModel || settings.model) && (
                <>
                  <div className="h-px bg-slate-200 dark:bg-slate-800" />
                  <section className="space-y-1.5 text-[11px]">
                    <div className="text-[11px] font-semibold text-slate-700 dark:text-slate-200">بطاقة النموذج</div>
                    <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/60 px-2.5 py-2 space-y-1">
                      <div className="font-mono text-[10px] text-slate-700 dark:text-slate-300 break-all" dir="ltr">
                        {(activeModel?.id || settings.model)}
                      </div>
                      {activeModel ? (
                        <>
                          <div className="flex items-center justify-between text-slate-500 dark:text-slate-400">
                            <span>السياق</span>
                            <span className="tabular-nums">{formatContext(activeModel.contextLength)}</span>
                          </div>
                          <div className="flex items-center justify-between text-slate-500 dark:text-slate-400">
                            <span>سعر الإدخال</span>
                            <span className="tabular-nums">{formatPrice(activeModel.promptPricePerMillion)}</span>
                          </div>
                          <div className="flex items-center justify-between text-slate-500 dark:text-slate-400">
                            <span>سعر الإخراج</span>
                            <span className="tabular-nums">{formatPrice(activeModel.completionPricePerMillion)}</span>
                          </div>
                          {activeModel.description && (
                            <p className="text-[10px] leading-relaxed text-slate-500 dark:text-slate-400 line-clamp-4">
                              {activeModel.description}
                            </p>
                          )}
                        </>
                      ) : (
                        <p className="text-[10px] text-slate-500 dark:text-slate-400">افتح قائمة النماذج لتحديث البيانات.</p>
                      )}
                    </div>
                  </section>
                </>
              )}
            </div>
          </aside>
        )}
      </div>

      <ConversationLogsDrawer
        isOpen={logsOpen}
        onClose={() => setLogsOpen(false)}
        defaultWorkspace="openrouter-chat"
        activeLogId={activeLogId}
        onRestoreLog={handleRestoreLog}
        onStartNewChat={handleNewChat}
      />
    </div>
  );
}
