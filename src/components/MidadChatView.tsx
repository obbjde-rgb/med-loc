import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AppWindow,
  Bot,
  Brain,
  Check,
  CheckCheck,
  ChevronDown,
  ChevronUp,
  Copy,
  ExternalLink,
  FileCode2,
  FolderKanban,
  Globe,
  History,
  Laptop,
  ListPlus,
  Loader2,
  Paperclip,
  RefreshCw,
  Search,
  Send,
  Server,
  Share2,
  ShieldAlert,
  Square,
  Trash2,
  Volume2,
  VolumeX,
  Wrench,
  X,
} from 'lucide-react';
import {
  callOpenCodeStream,
  adoptServerSession,
  fetchRemoteSessionTranscript,
  fetchServerSessions,
  uploadWorkspaceFile,
  type AgentRole,
  type AlwaysPermissionRule,
  type ChatMessage,
  type OpenCodePermissionRequest,
  type OpenCodeQuestionRequest,
  type OpenCodeToolPart,
  type RemoteSessionTranscript,
  type ServerSessionSummary,
} from '../services/aiService';
import { handleIncomingDeviceBridgeCall } from '../services/deviceBridgeClient';
import { speakWithGeminiTts, stopGeminiAudio } from '../services/geminiTtsService';
import { upsertChatLog, type ConversationLogRecord } from '../services/chatLogsService';
import { ConversationLogsDrawer } from './ConversationLogsDrawer';
import { OpenCodeAppsAndToolsPanel } from './OpenCodeAppsAndToolsPanel';
import { OpenCodePermissionsBanner } from './OpenCodePermissionsBanner';
import { OpenCodeQuestionsBanner } from './OpenCodeQuestionsBanner';
import { RichMediaPreview } from './RichMediaPreview';
import { VoiceInputButton } from './VoiceInputButton';

interface MidadChatViewProps {
  selectedModel: string;
  selectedAgent: AgentRole;
  localServerUrl: string;
  onSessionUpdate?: (sessionId: string) => void;
  focusMode?: boolean;
  permissions?: OpenCodePermissionRequest[];
  questions?: OpenCodeQuestionRequest[];
  alwaysRules?: AlwaysPermissionRule[];
  requireToolApproval?: boolean;
  onToggleApprovalMode?: (val: boolean) => void;
  onResolvePermission?: (id: string, decision: 'approved' | 'always' | 'denied') => void;
  onRemoveAlwaysRule?: (ruleId: string) => void;
  onPermissionRequested?: (perm: OpenCodePermissionRequest) => void;
  onQuestionRequested?: (q: OpenCodeQuestionRequest) => void;
  onReplyQuestion?: (id: string, answers: string[][]) => void | Promise<void>;
  onRejectQuestion?: (id: string) => void | Promise<void>;
}

interface QueuedPrompt {
  id: string;
  prompt: string;
  model: string;
  agent: AgentRole;
  createdAt: number;
}

export function MidadChatView({
  selectedModel,
  selectedAgent,
  localServerUrl,
  onSessionUpdate,
  focusMode = false,
  permissions = [],
  questions = [],
  alwaysRules = [],
  requireToolApproval = true,
  onToggleApprovalMode,
  onResolvePermission,
  onRemoveAlwaysRule,
  onPermissionRequested,
  onQuestionRequested,
  onReplyQuestion,
  onRejectQuestion,
}: MidadChatViewProps) {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [sessionId, setSessionId] = useState<string | undefined>(undefined);
  const [input, setInput] = useState('');
  const [streaming, setStreaming] = useState(false);
  const [liveStepLabel, setLiveStepLabel] = useState<string | null>(null);
  const [liveSteps, setLiveSteps] = useState<string[]>([]);
  const [liveDeviceNote, setLiveDeviceNote] = useState<string | null>(null);
  const [enableDeepThinking, setEnableDeepThinking] = useState(() => {
    try {
      const saved = localStorage.getItem('midad_enable_deep_thinking');
      if (saved === 'true' || saved === 'false') return saved === 'true';
    } catch {}
    return true;
  });
  const [enableWebSearch, setEnableWebSearch] = useState(() => {
    try {
      const saved = localStorage.getItem('midad_enable_web_search');
      if (saved === 'true' || saved === 'false') return saved === 'true';
    } catch {}
    return true;
  });
  const [enableTools, setEnableTools] = useState(() => {
    try {
      const saved = localStorage.getItem('midad_enable_tools');
      if (saved === 'true' || saved === 'false') return saved === 'true';
    } catch {}
    return true;
  });
  const [expandedThinking, setExpandedThinking] = useState<Record<string, boolean>>({});
  const [expandedTools, setExpandedTools] = useState<Record<string, boolean>>({});
  const [uploadedInfo, setUploadedInfo] = useState<string | null>(null);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [readingId, setReadingId] = useState<string | null>(null);
  const [activeLogId, setActiveLogId] = useState<string | undefined>(undefined);
  const [logsOpen, setLogsOpen] = useState(false);
  const [appsToolsOpen, setAppsToolsOpen] = useState(false);
  const [queue, setQueue] = useState<QueuedPrompt[]>([]);
  const [activeSubagent, setActiveSubagent] = useState<OpenCodeToolPart | null>(null);
  const [subagentTranscript, setSubagentTranscript] = useState<RemoteSessionTranscript | null>(null);
  const [subagentLoading, setSubagentLoading] = useState(false);
  const [subagentError, setSubagentError] = useState<string | null>(null);

  // Server sessions / health probe (live sessions on the OpenCode serve)
  const [serverSessionsOpen, setServerSessionsOpen] = useState(false);
  const [serverSessionsStatus, setServerSessionsStatus] = useState<'idle' | 'loading' | 'ok' | 'error'>('idle');
  const [serverSessions, setServerSessions] = useState<ServerSessionSummary[]>([]);
  const [serverSessionsError, setServerSessionsError] = useState('');

  // Official OpenCode web UI (served by the running `opencode serve`) embedded
  // inside Midad so every official feature (providers, API keys, settings,
  // buttons) is available verbatim.
  const [officialUiOpen, setOfficialUiOpen] = useState(false);
  const officialUiSrc = useMemo(() => {
    try {
      const u = new URL(localServerUrl);
      const loopback = ['127.0.0.1', 'localhost', '0.0.0.0', '::1', '[::1]'].includes(u.hostname);
      const host = loopback ? window.location.hostname || '127.0.0.1' : u.hostname;
      const port = u.port || '4096';
      const proto = u.protocol === 'https:' || window.location.protocol === 'https:' ? 'https:' : 'http:';
      return `${proto}//${host}:${port}`;
    } catch {
      return 'http://127.0.0.1:4096';
    }
  }, [localServerUrl]);

  const refreshServerSessions = async () => {
    setServerSessionsStatus('loading');
    setServerSessionsError('');
    try {
      const result = await fetchServerSessions();
      setServerSessions(result.sessions);
      if (result.ok) {
        setServerSessionsStatus('ok');
      } else {
        setServerSessionsStatus('error');
        setServerSessionsError(result.error || `HTTP ${result.status}`);
      }
    } catch (err) {
      setServerSessionsStatus('error');
      setServerSessionsError(err instanceof Error ? err.message : 'تعذر الاتصال بالخادم');
    }
  };

  const openServerSession = async (remoteSessionId: string) => {
    try {
      const adopted = await adoptServerSession(remoteSessionId, {
        agent: selectedAgent,
        model: selectedModel,
      });
      setSessionId(adopted.id);
      setMessages(adopted.messages);
      setErrorBanner(null);
      setServerSessionsOpen(false);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'تعذر فتح جلسة الخادم.');
    }
  };

  const abortRef = useRef<AbortController | null>(null);
  const streamingRef = useRef(false);
  const queueRef = useRef<QueuedPrompt[]>([]);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const scrollEndRef = useRef<HTMLDivElement | null>(null);
  const lastSavedSigRef = useRef<string>('');

  useEffect(() => {
    return () => {
      stopGeminiAudio();
    };
  }, []);

  useEffect(() => {
    scrollEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages.length, permissions.length]);

  useEffect(() => {
    try { localStorage.setItem('midad_enable_deep_thinking', String(enableDeepThinking)); } catch {}
  }, [enableDeepThinking]);
  useEffect(() => {
    try { localStorage.setItem('midad_enable_web_search', String(enableWebSearch)); } catch {}
  }, [enableWebSearch]);
  useEffect(() => {
    try { localStorage.setItem('midad_enable_tools', String(enableTools)); } catch {}
  }, [enableTools]);

  const subagents = useMemo(() => {
    const list: OpenCodeToolPart[] = [];
    for (const m of messages) {
      for (const p of m.parts || []) {
        if (p.subagentType || /\b(task|agent|subagent|sub-agent)\b/i.test(p.tool)) {
          list.push(p);
        }
      }
    }
    return list;
  }, [messages]);

  const syncQueue = (next: QueuedPrompt[]) => {
    queueRef.current = next;
    setQueue(next);
  };

  const enqueuePrompt = (prompt: string) => {
    const item: QueuedPrompt = {
      id: `q-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      prompt,
      model: selectedModel,
      agent: selectedAgent,
      createdAt: Date.now(),
    };
    syncQueue([...queueRef.current, item]);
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
      void handleSend(undefined, next.prompt);
    }, 40);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [streaming, queue.length]);

  const activeSubagentPrompt =
    activeSubagent && typeof activeSubagent.input?.prompt === 'string' ? String(activeSubagent.input.prompt) : '';
  const activeSubagentDescription =
    activeSubagent && typeof activeSubagent.input?.description === 'string'
      ? String(activeSubagent.input.description)
      : '';

  const openSubagent = (part: OpenCodeToolPart) => {
    setActiveSubagent(part);
    setSubagentTranscript(null);
    setSubagentError(null);
    if (part.subagentSessionId) {
      setSubagentLoading(true);
      void fetchRemoteSessionTranscript(part.subagentSessionId)
        .then((data) => setSubagentTranscript(data))
        .catch((err) => setSubagentError(err instanceof Error ? err.message : 'تعذر جلب نافذة الوكيل.'))
        .finally(() => setSubagentLoading(false));
    }
  };

  useEffect(() => {
    if (!activeSubagent) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setActiveSubagent(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [activeSubagent]);

  useEffect(() => {
    if (streaming || messages.length === 0) return;
    const hasReply = messages.some((m) => m.role === 'assistant' && m.content.trim().length > 0);
    if (!hasReply) return;

    const last = messages[messages.length - 1];
    const logId = activeLogId || `midad-${Date.now()}`;
    const sig = `${logId}:${messages.length}:${last?.content?.length ?? 0}:${last?.parts?.length ?? 0}`;
    if (sig === lastSavedSigRef.current) return;
    lastSavedSigRef.current = sig;
    if (!activeLogId) setActiveLogId(logId);

    void upsertChatLog({
      id: logId,
      workspace: 'midad',
      model: selectedModel,
      agent: selectedAgent,
      messages,
    }).catch(() => undefined);
  }, [streaming, messages, activeLogId, selectedModel, selectedAgent]);

  const handleRestoreLog = (log: ConversationLogRecord) => {
    stopGeminiAudio();
    setReadingId(null);
    setActiveLogId(log.id);
    setSessionId(undefined);
    const restored: ChatMessage[] = log.messages.map((m) => ({
      id: m.id,
      role: m.role,
      content: m.content,
      thinking: m.thinking,
      model: m.model || log.model,
      agent: (m.agent as AgentRole) || selectedAgent,
      parts: m.parts?.map((p) => ({
        id: p.id,
        tool: String(p.tool || 'read'),
        status: (p.status as OpenCodeToolPart['status']) || 'completed',
        input: p.input || {},
        output: p.output,
        startedAt: m.createdAt,
      })),
      sources: m.sources,
      createdAt: m.createdAt,
    }));
    lastSavedSigRef.current = '';
    setMessages(restored);
  };

  const handleNewChat = () => {
    if (streamingRef.current && abortRef.current) {
      try {
        abortRef.current.abort();
      } catch {
        // ignore
      }
    }
    stopGeminiAudio();
    setReadingId(null);
    setActiveLogId(undefined);
    lastSavedSigRef.current = '';
    setMessages([]);
    setSessionId(undefined);
    setInput('');
    setLiveSteps([]);
    setLiveStepLabel(null);
    setLiveDeviceNote(null);
    setErrorBanner(null);
  };

  const handleNewChatRef = useRef(handleNewChat);
  handleNewChatRef.current = handleNewChat;
  useEffect(() => {
    const onStartNew = (event: Event) => {
      const workspace = (event as CustomEvent<{ workspace?: string }>).detail?.workspace;
      if (workspace && workspace !== 'all' && workspace !== 'midad') return;
      handleNewChatRef.current();
    };
    window.addEventListener('midad:start-new-chat', onStartNew);
    return () => window.removeEventListener('midad:start-new-chat', onStartNew);
  }, []);

  const handleFilePick = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const res = await uploadWorkspaceFile(file);
      setUploadedInfo(`تم رفع الملف إلى: ${res.path}`);
      setInput((prev) => `${prev ? prev + '\n' : ''}راجع الملف المرفوع: ${res.path}`);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'تعذر رفع الملف.');
    } finally {
      e.target.value = '';
    }
  };

  const handleStop = () => {
    abortRef.current?.abort();
    abortRef.current = null;
    streamingRef.current = false;
    setStreaming(false);
    setLiveStepLabel(null);
    setLiveDeviceNote(null);
  };

  const handleCopy = (text: string, id: string) => {
    navigator.clipboard?.writeText(text);
    setCopiedId(id);
    setTimeout(() => setCopiedId(null), 1500);
  };

  const handleShare = async (text: string, id: string) => {
    if (navigator.share) {
      try {
        await navigator.share({ title: 'محادثة مداد الرحمن', text });
      } catch {
        // ignore share abort
      }
    } else {
      handleCopy(text, id);
    }
  };

  const handleReadAloud = async (text: string, id: string) => {
    if (readingId === id) {
      stopGeminiAudio();
      setReadingId(null);
      return;
    }
    setErrorBanner(null);
    setReadingId(id);
    await speakWithGeminiTts(text, {
      onStart: () => setReadingId(id),
      onEnd: () => setReadingId(null),
      onError: (msg) => {
        setReadingId(null);
        setErrorBanner(msg);
      },
    });
  };

  const upsertToolPartInMessage = (existingParts: OpenCodeToolPart[] | undefined, nextPart: OpenCodeToolPart): OpenCodeToolPart[] => {
    const arr = existingParts ? [...existingParts] : [];
    const idx = arr.findIndex((p) => p.id === nextPart.id);
    if (idx >= 0) {
      arr[idx] = nextPart;
      return arr;
    }
    return [...arr, nextPart];
  };

  const handleSend = async (e?: React.FormEvent, overridePrompt?: string) => {
    e?.preventDefault();
    const prompt = (overridePrompt ?? input).trim();
    if (!prompt) return;
    if (streamingRef.current) {
      enqueuePrompt(prompt);
      if (overridePrompt === undefined) setInput('');
      return;
    }

    setErrorBanner(null);
    setUploadedInfo(null);
    setLiveStepLabel('Thought: فهم طلب المستخدم وتحليل المطلوب...');
    setLiveSteps(['Thought: فهم طلب المستخدم وتحليل المطلوب...']);
    setLiveDeviceNote(null);

    const userMsg: ChatMessage = {
      id: `user-${Date.now()}`,
      role: 'user',
      content: prompt,
      model: selectedModel,
      agent: selectedAgent,
      createdAt: new Date().toISOString(),
    };

    const assistantId = `ast-${Date.now()}`;
    const placeholderAssistant: ChatMessage = {
      id: assistantId,
      role: 'assistant',
      content: '',
      thinking: '',
      model: selectedModel,
      agent: selectedAgent,
      parts: [],
      createdAt: new Date().toISOString(),
    };

    const nextHistory = [...messages, userMsg];
    setMessages([...nextHistory, placeholderAssistant]);
    setInput('');
    setStreaming(true);
    streamingRef.current = true;

    const controller = new AbortController();
    abortRef.current = controller;

    try {
      await callOpenCodeStream(
        {
          sessionId,
          agent: selectedAgent,
          model: selectedModel,
          messages: nextHistory.map((m) => ({ role: m.role, content: m.content })),
          enableWebSearch,
          enableDeepThinking,
          enableTools,
        },
        {
          onMeta: (meta) => {
            setSessionId(meta.sessionId);
            onSessionUpdate?.(meta.sessionId);
            const msg = 'تم الاتصال — أجهّز السياق وأحدد خطة التنفيذ...';
            setLiveStepLabel(msg);
            setLiveSteps((prev) => [...prev, msg].slice(-12));
          },
          onStep: (stepInfo) => {
            const msg = `الخطوة ${stepInfo.step}: ${stepInfo.label}`;
            setLiveStepLabel(msg);
            setLiveSteps((prev) => (prev[prev.length - 1] === msg ? prev : [...prev, msg]).slice(-12));
          },
          onThinkingDelta: (delta) => {
            setMessages((prev) =>
              prev.map((m) => (m.id === assistantId ? { ...m, thinking: (m.thinking || '') + delta } : m)),
            );
            setLiveStepLabel((prev) => {
              const next = prev && (prev.includes('تنفيذ') || prev.includes('أداة') || prev.includes('بحث') || prev.includes('الأمر') || prev.includes('تعديل') || prev.includes('مهمة') || prev.includes('أستكشف'))
                ? prev
                : 'Thinking: أفكر خطوة بخطوة وأحلل المعطيات...';
              return next;
            });
          },
          onTextDelta: (delta) => {
            setMessages((prev) =>
              prev.map((m) => (m.id === assistantId ? { ...m, content: m.content + delta } : m)),
            );
            setLiveStepLabel((prev) => {
              const next = prev?.startsWith('أصوغ') ? prev : 'أصوغ الرد النهائي بناءً على النتائج...';
              if (next !== prev) setLiveSteps((p) => (p[p.length - 1] === next ? p : [...p, next]).slice(-12));
              return next;
            });
          },
          onSources: (sources) => {
            setMessages((prev) => prev.map((m) => (m.id === assistantId ? { ...m, sources } : m)));
          },
          onPermission: (perm) => {
            onPermissionRequested?.(perm);
            setLiveStepLabel(`بانتظار قرارك للموافقة على الأداة: ${perm.tool}`);
          },
          onQuestion: (q) => {
            onQuestionRequested?.(q);
            const header = q.questions?.[0]?.header || q.questions?.[0]?.question || 'سؤال';
            setLiveStepLabel(`بانتظار ردك على سؤال الوكيل: ${header}`);
          },
          onDeviceCall: (call) => {
            setLiveDeviceNote(`أستخدم أداة الجهاز: ${call.tool}...`);
            void handleIncomingDeviceBridgeCall(call).finally(() => {
              setLiveDeviceNote(null);
            });
          },
          onReconnect: (info) => {
            const msg = info.message;
            setLiveStepLabel(msg);
            setLiveSteps((prev) => (prev[prev.length - 1] === msg ? prev : [...prev, msg]).slice(-12));
          },
          onEvent: (evt) => {
            if (evt.part) {
              setMessages((prev) =>
                prev.map((m) =>
                  m.id === assistantId
                    ? { ...m, parts: upsertToolPartInMessage(m.parts, evt.part!) }
                    : m,
                ),
              );
              const p = evt.part;
              if (p.status === 'running') {
                const n = (p.tool || '').toLowerCase();
                const label =
                  p.label ||
                  (n.includes('task') ? `أشغّل مهمة فرعية (${p.tool})...` :
                   n.includes('bash') || n.includes('command') ? `أنفّذ أمر طرفية (${p.tool})...` :
                   n.includes('grep') || n.includes('glob') || n.includes('search') || n.includes('read') || n.includes('list') ? `أستكشف/أبحث في المشروع (${p.tool})...` :
                   n.includes('edit') || n.includes('write') || n.includes('patch') ? `أعدّل الملفات (${p.tool})...` :
                   `أستخدم الأداة: ${p.tool}...`);
                setLiveStepLabel(label);
                setLiveSteps((prev) => (prev[prev.length - 1] === label ? prev : [...prev, label]).slice(-12));
              } else if (p.status === 'completed' || p.status === 'error') {
                const label = p.status === 'error' ? `تعذّر تنفيذ ${p.tool} — أراجع السبب...` : `اكتمل ${p.tool} — أتابع الخطوة التالية...`;
                setLiveStepLabel(label);
                setLiveSteps((prev) => (prev[prev.length - 1] === label ? prev : [...prev, label]).slice(-12));
              }
            }
          },
          onError: (msg) => {
            setErrorBanner(msg);
          },
          onDone: (payload) => {
            if (payload.sessionId) {
              setSessionId(payload.sessionId);
              onSessionUpdate?.(payload.sessionId);
            }
            if (payload.message) {
              setMessages((prev) =>
                prev.map((m) =>
                  m.id === assistantId
                    ? {
                        ...m,
                        content: payload.message?.content || m.content,
                        thinking: payload.message?.thinking || m.thinking,
                        parts: payload.message?.parts?.length ? payload.message.parts : m.parts,
                        sources: payload.message?.sources?.length ? payload.message.sources : m.sources,
                      }
                    : m,
                ),
              );
            }
          },
        },
        controller.signal,
      );
    } catch (err) {
      if ((err as Error).name !== 'AbortError') {
        setErrorBanner(err instanceof Error ? err.message : 'فشل الاتصال بالخادم.');
      }
      } finally {
        setStreaming(false);
        streamingRef.current = false;
        setLiveStepLabel(null);
        setLiveSteps([]);
        setLiveDeviceNote(null);
        abortRef.current = null;
      }
  };

  const quickCommands = [
    { title: 'فحص الحالة والأدوات', desc: 'حالة الخادم والأدوات', cmd: '/status', icon: Activity },
    { title: 'قراءة ملف', desc: 'استعراض package.json', cmd: '/read package.json', icon: FileCode2 },
    { title: 'ضغط السياق (Compaction)', desc: 'تلخيص ومواكبة السياق', cmd: '/compact', icon: Brain },
    { title: 'فحص جهازك الآن', desc: 'استخدام Device Bridge', cmd: 'افحص مواصفات جهازي والشبكة ومعلومات النظام الحالية.', icon: Laptop },
    { title: 'التطبيقات المتصلة', desc: 'استعراض app_list_connections', cmd: '/apps', icon: AppWindow },
    { title: 'قائمة الأوامر', desc: 'عرض /help', cmd: '/help', icon: Search },
  ];

  const slashCommands = [
    { cmd: '/compact', desc: 'Compact session (ضغط السياق)' },
    { cmd: '/connect', desc: 'Connect provider' },
    { cmd: '/copy', desc: 'Copy session transcript' },
    { cmd: '/debug', desc: 'View debug info' },
    { cmd: '/diff', desc: 'Open diff viewer' },
    { cmd: '/editor', desc: 'Open editor' },
    { cmd: '/exit', desc: 'Exit the app / end session' },
    { cmd: '/export', desc: 'Export session transcript' },
    { cmd: '/fork', desc: 'Fork session' },
    { cmd: '/new', desc: 'New session' },
    { cmd: '/init', desc: 'Initialize project context' },
    { cmd: '/models', desc: 'List models' },
    { cmd: '/sessions', desc: 'List sessions' },
    { cmd: '/status', desc: 'Server/model status' },
    { cmd: '/tools', desc: 'Tools catalog' },
    { cmd: '/apps', desc: 'Connected apps' },
    { cmd: '/help', desc: 'Help' },
  ];
  const showSlashMenu = input.startsWith('/') && !input.includes('\n') && !streaming;
  const slashQuery = input.trim().slice(1).toLowerCase();
  const filteredSlash = showSlashMenu
    ? slashCommands.filter((c) => {
        const name = c.cmd.slice(1).toLowerCase();
        return !slashQuery || name.startsWith(slashQuery) || c.desc.toLowerCase().includes(slashQuery);
      })
    : [];

  const pendingPermissionsMap = new Map(
    permissions.filter((p) => p.status === 'pending').map((p) => [p.id, p]),
  );

  return (
    <div className="flex-1 min-h-0 flex flex-col w-full bg-slate-50 dark:bg-[#070A0F] text-slate-900 dark:text-slate-100 overflow-hidden relative transition-colors">
      {/* Server sessions / health toolbar */}
      <div className="shrink-0 relative z-30">
        <div className="relative z-30 flex items-center justify-between gap-2 px-3 py-1.5 border-b border-slate-200 dark:border-slate-800 bg-white/80 dark:bg-[#0B1018]">
          <div className="flex items-center gap-2 min-w-0">
            <Server className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
            <span className="text-[11px] font-semibold text-slate-700 dark:text-slate-200 shrink-0">خادم OpenCode</span>
            <span className="text-[10px] font-mono text-slate-500 truncate max-w-[45vw]" dir="ltr">{localServerUrl}</span>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => setOfficialUiOpen(true)}
              title="واجهة OpenCode الرسمية بكل الميزات (المزوّدون، مفاتيح API، الإعدادات)"
              className="inline-flex items-center gap-1.5 h-7 px-2.5 rounded-md text-[11px] font-medium transition-colors cursor-pointer whitespace-nowrap shrink-0 bg-emerald-600 text-white hover:bg-emerald-700"
            >
              <ExternalLink className="w-3.5 h-3.5" />
              <span>الواجهة الرسمية</span>
            </button>
            <button
              type="button"
              onClick={() => {
                const next = !serverSessionsOpen;
                setServerSessionsOpen(next);
                if (next) void refreshServerSessions();
              }}
              aria-expanded={serverSessionsOpen}
              aria-haspopup="dialog"
              title="اعرض جلسات خادم OpenCode الحية للتحقق من أنه يعمل"
              className={`inline-flex items-center gap-1.5 h-7 px-2.5 rounded-md text-[11px] font-medium transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                serverSessionsOpen
                  ? 'bg-emerald-600 text-white'
                  : 'border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800'
              }`}
            >
              <Server className="w-3.5 h-3.5" />
              <span>جلسات الخادم</span>
              {serverSessionsStatus === 'loading' && <Loader2 className="w-3 h-3 animate-spin" />}
            </button>
          </div>
        </div>
        {serverSessionsOpen && (
          <>
            <button
              type="button"
              aria-label="إغلاق قائمة الجلسات"
              className="fixed inset-0 z-20 cursor-default bg-black/10 dark:bg-black/30"
              onClick={() => setServerSessionsOpen(false)}
            />
            <div className="absolute left-2 right-2 top-full mt-1 z-30 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0B1018] shadow-xl p-3 max-h-[min(60vh,22rem)] overflow-y-auto">
              <div className="max-w-4xl mx-auto space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-semibold text-slate-700 dark:text-slate-200">جلسات الخادم (فحص الاتصال)</span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => void refreshServerSessions()}
                      className="inline-flex items-center gap-1 text-[11px] text-emerald-600 dark:text-emerald-400 hover:underline cursor-pointer"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${serverSessionsStatus === 'loading' ? 'animate-spin' : ''}`} />
                      تحديث
                    </button>
                    <button
                      type="button"
                      onClick={() => setServerSessionsOpen(false)}
                      className="inline-flex items-center justify-center w-6 h-6 rounded-md text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-800 dark:hover:text-slate-100 cursor-pointer"
                      aria-label="إغلاق"
                      title="إغلاق"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
                {serverSessionsStatus === 'loading' && (
                  <p className="text-[11px] text-slate-500">جارٍ الاتصال بالخادم...</p>
                )}
                {serverSessionsStatus === 'ok' && (
                  <p className="text-[11px] text-emerald-600 dark:text-emerald-400">
                    ✓ الخادم يعمل — {serverSessions.length} جلسة على الخادم.
                  </p>
                )}
                {serverSessionsStatus === 'error' && (
                  <p className="text-[11px] text-rose-600 dark:text-rose-400">
                    ✗ الخادم لا يستجيب: {serverSessionsError || 'خطأ غير معروف'}
                  </p>
                )}
                {serverSessionsStatus === 'ok' && serverSessions.length > 0 && (
                  <div className="space-y-1">
                    {serverSessions.map((s) => (
                      <button
                        key={s.id}
                        type="button"
                        onClick={() => void openServerSession(s.id)}
                        title="فتح هذه الجلسة والمتابعة بداخلها"
                        className="w-full text-right rounded-lg border border-slate-200 dark:border-slate-800 px-2 py-1.5 hover:border-emerald-500/50 hover:bg-emerald-50/40 dark:hover:bg-emerald-500/5 transition-colors cursor-pointer"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="text-[11px] font-semibold text-slate-800 dark:text-slate-100 truncate">
                            {s.title || 'بدون عنوان'}
                          </div>
                          <span className="shrink-0 text-[10px] text-emerald-600 dark:text-emerald-400">فتح ←</span>
                        </div>
                        <div className="text-[10px] font-mono text-slate-500 truncate" dir="ltr">
                          {s.id}{s.model ? ` · ${s.model}` : ''}
                        </div>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </>
        )}
      </div>
      {officialUiOpen && (
        <div className="absolute inset-0 z-40 flex flex-col bg-white dark:bg-[#070A0F]">
          <div className="shrink-0 flex items-center justify-between gap-2 px-3 py-1.5 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0B1018]">
            <div className="flex items-center gap-2 min-w-0">
              <ExternalLink className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
              <span className="text-[11px] font-semibold text-slate-700 dark:text-slate-200 shrink-0">واجهة OpenCode الرسمية</span>
              <span className="text-[10px] font-mono text-slate-500 truncate max-w-[40vw]" dir="ltr">{officialUiSrc}</span>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <a
                href={officialUiSrc}
                target="_blank"
                rel="noreferrer"
                className="text-[11px] text-emerald-600 dark:text-emerald-400 hover:underline"
              >
                فتح في تبويب
              </a>
              <button
                type="button"
                onClick={() => setOfficialUiOpen(false)}
                className="inline-flex items-center gap-1 h-7 px-2.5 rounded-md border border-slate-200 dark:border-slate-700 text-[11px] font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
                <span>رجوع</span>
              </button>
            </div>
          </div>
          <iframe
            src={officialUiSrc}
            title="OpenCode Official UI"
            className="flex-1 w-full border-0 bg-white dark:bg-[#070A0F]"
            allow="clipboard-read; clipboard-write"
          />
        </div>
      )}
      {/* Visible Real-Time Permission / Question Banners */}
      {onToggleApprovalMode && onResolvePermission && (
        <div className="shrink-0 z-20">
          <OpenCodePermissionsBanner
            compact
            permissions={permissions}
            alwaysRules={alwaysRules}
            requireToolApproval={requireToolApproval}
            onToggleApprovalMode={onToggleApprovalMode}
            onResolve={onResolvePermission}
            onRemoveAlwaysRule={onRemoveAlwaysRule}
          />
        </div>
      )}
      {onReplyQuestion && onRejectQuestion && (
        <div className="shrink-0 z-20">
          <OpenCodeQuestionsBanner
            compact
            questions={questions}
            onReply={onReplyQuestion}
            onReject={onRejectQuestion}
          />
        </div>
      )}

      {/* Slim Contextual Alerts */}
      {errorBanner && (
        <div className="px-4 py-1.5 bg-amber-50 dark:bg-amber-500/10 border-b border-amber-200 dark:border-amber-500/20 text-xs text-amber-800 dark:text-amber-300 shrink-0 flex items-center justify-between gap-2">
          <span>{errorBanner}</span>
          <button
            type="button"
            onClick={() => setErrorBanner(null)}
            className="inline-flex items-center justify-center w-6 h-6 rounded-md hover:bg-amber-200/60 dark:hover:bg-amber-500/20 cursor-pointer shrink-0 transition-colors"
            aria-label="إغلاق التنبيه"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}
      {uploadedInfo && (
        <div className="px-4 py-1 bg-emerald-50 dark:bg-emerald-500/10 border-b border-emerald-200 dark:border-emerald-500/20 text-xs text-emerald-700 dark:text-emerald-300 font-mono shrink-0 flex items-center justify-between gap-2" dir="ltr">
          <span className="truncate">{uploadedInfo}</span>
          <button
            type="button"
            onClick={() => setUploadedInfo(null)}
            className="inline-flex items-center justify-center w-5 h-5 rounded hover:bg-emerald-200/60 dark:hover:bg-emerald-500/20 cursor-pointer shrink-0"
            aria-label="إغلاق"
          >
            <X className="w-3 h-3" />
          </button>
        </div>
      )}

      {/* Live SSE Step / Device Bridge Telemetry Bar */}
      {(streaming || liveDeviceNote) && (
        <div className="px-4 py-1.5 border-b border-emerald-500/20 bg-emerald-50/70 dark:bg-emerald-950/20 text-[11px] text-emerald-700 dark:text-emerald-300 shrink-0">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <Loader2 className="w-3 h-3 animate-spin shrink-0" />
              <span className="truncate font-medium">{liveDeviceNote || liveStepLabel || 'جارٍ الاتصال بالبث المباشر...'}</span>
            </div>
            <span className="font-mono text-[10px] opacity-80 shrink-0" dir="ltr">
              {selectedModel}
            </span>
          </div>
          {liveSteps.length > 1 && (
            <div className="mt-1 flex flex-col gap-0.5 text-[10px] text-emerald-800/80 dark:text-emerald-200/75">
              {liveSteps.slice(-3).map((s, i) => (
                <div key={`${i}-${s.slice(0, 24)}`} className="truncate">
                  • {s}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Messages Viewport */}
      <div className="flex-1 min-h-0 overflow-y-auto px-3 sm:px-5 py-3.5">
        <div className="max-w-4xl mx-auto space-y-3">
          {messages.length === 0 ? (
            <div className="py-6 sm:py-10 space-y-5 text-center">
              <div className="space-y-1.5 max-w-xl mx-auto">
                <h1 className="text-lg sm:text-xl font-bold tracking-tight text-slate-900 dark:text-white">
                  OpenCode Local Workspace
                </h1>
                <div className="flex flex-wrap items-center justify-center gap-1.5 text-[11px] text-slate-500 dark:text-slate-400">
                  <span className="font-mono text-emerald-600 dark:text-emerald-400" dir="ltr">{selectedModel}</span>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono" dir="ltr">@{selectedAgent}</span>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono tabular-nums" dir="ltr">{localServerUrl}</span>
                </div>
              </div>

              <div className="grid grid-cols-1 min-[380px]:grid-cols-2 lg:grid-cols-4 gap-2 text-right">
                {quickCommands.map((item) => {
                  const Icon = item.icon;
                  return (
                    <button
                      key={item.title}
                      type="button"
                      onClick={() => setInput(item.cmd)}
                      className="group p-2.5 rounded-xl border border-slate-200/90 dark:border-slate-800 bg-white dark:bg-[#0D131F] hover:border-emerald-500/50 hover:bg-emerald-50/30 dark:hover:bg-emerald-500/5 transition-colors cursor-pointer text-right space-y-1"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-slate-800 dark:text-slate-100 group-hover:text-emerald-700 dark:group-hover:text-emerald-300">
                          {item.title}
                        </span>
                        <Icon className="w-3.5 h-3.5 text-slate-400 group-hover:text-emerald-500 shrink-0" />
                      </div>
                      <div className="text-[11px] font-mono text-emerald-600 dark:text-emerald-400 truncate" dir="ltr">
                        {item.desc}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          ) : (
            messages.map((msg, msgIdx) => {
              const isUser = msg.role === 'user';
              const isSpeaking = readingId === msg.id;
              const isLastMsg = msgIdx === messages.length - 1;
              const isThinkingOpen =
                expandedThinking[msg.id] !== undefined
                  ? expandedThinking[msg.id]
                  : Boolean(streaming && isLastMsg && msg.thinking && !msg.content);

              return (
                <article
                  key={msg.id}
                  className={`w-full py-2.5 px-3.5 rounded-xl border transition-colors ${
                    isUser
                      ? 'border-emerald-500/25 bg-emerald-50/70 dark:bg-emerald-500/[0.06]'
                      : 'border-slate-200/90 dark:border-slate-800/90 bg-white dark:bg-[#0D131F]'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2 pb-1.5 mb-1.5 border-b border-slate-100 dark:border-slate-800/60">
                    <div className="flex items-center gap-1.5 text-[11px] min-w-0">
                      <span className="font-semibold text-slate-900 dark:text-white whitespace-nowrap">
                        {isUser ? 'أنت' : 'مداد الرحمن · OpenCode'}
                      </span>
                      <span className="text-slate-300 dark:text-slate-700" aria-hidden="true">·</span>
                      <span className="font-mono text-emerald-600 dark:text-emerald-400 truncate" dir="ltr">
                        {msg.model || selectedModel}
                      </span>
                    </div>

                    {/* Message Actions */}
                    <div className="flex items-center gap-0.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => handleCopy(msg.content, msg.id)}
                        className="inline-flex items-center justify-center w-6.5 h-6.5 rounded-md hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white transition-colors cursor-pointer"
                        title="نسخ"
                        aria-label="نسخ النص"
                      >
                        {copiedId === msg.id ? <Check className="w-3 h-3 text-emerald-600 dark:text-emerald-400" /> : <Copy className="w-3 h-3" />}
                      </button>

                      <button
                        type="button"
                        onClick={() => handleShare(msg.content, msg.id)}
                        className="inline-flex items-center justify-center w-6.5 h-6.5 rounded-md hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white transition-colors cursor-pointer"
                        title="مشاركة"
                        aria-label="مشاركة النص"
                      >
                        <Share2 className="w-3 h-3" />
                      </button>

                      <button
                        type="button"
                        onClick={() => handleReadAloud(msg.content, msg.id)}
                        className={`inline-flex items-center gap-1 h-6.5 px-1.5 rounded-md text-[11px] font-medium transition-colors cursor-pointer ${
                          isSpeaking
                            ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/40'
                            : 'hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                        }`}
                        title={isSpeaking ? 'إيقاف القراءة' : 'استماع'}
                      >
                        {isSpeaking ? (
                          <>
                            <VolumeX className="w-3 h-3" />
                            <span>إيقاف</span>
                          </>
                        ) : (
                          <Volume2 className="w-3 h-3" />
                        )}
                      </button>
                    </div>
                  </div>

                  {/* Live Thinking / Thought Block */}
                  {msg.thinking && (
                    <div className="mb-2 rounded-lg border border-sky-500/25 bg-sky-50/70 dark:bg-sky-950/20 overflow-hidden">
                      <button
                        type="button"
                        onClick={() =>
                          setExpandedThinking((prev) => ({ ...prev, [msg.id]: !isThinkingOpen }))
                        }
                        className="w-full flex items-center justify-between px-2.5 py-1.5 text-[11px] font-semibold text-sky-700 dark:text-sky-300 hover:bg-sky-500/10 transition-colors cursor-pointer"
                      >
                        <div className="flex items-center gap-1.5">
                          <Brain className={`w-3.5 h-3.5 ${streaming && isLastMsg && !msg.content ? 'animate-pulse' : ''}`} />
                          <span>مسار التفكير والاستدلال (Thought / Thinking)</span>
                          <span className="text-[10px] font-mono opacity-75 tabular-nums" dir="ltr">
                            ({msg.thinking.length} chars)
                          </span>
                        </div>
                        {isThinkingOpen ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                      </button>
                      {isThinkingOpen && (
                        <div className="px-3 pb-2.5 pt-1.5 text-[11px] text-slate-700 dark:text-slate-300 whitespace-pre-wrap border-t border-sky-500/20 max-h-60 overflow-y-auto leading-relaxed">
                          {msg.thinking}
                        </div>
                      )}
                    </div>
                  )}

                  {/* Built-in Tool Parts Live Cards */}
                  {msg.parts && msg.parts.length > 0 && (
                    <div className="space-y-1.5 mb-2.5">
                      {msg.parts.map((part) => {
                        const isPartOpen = expandedTools[part.id] ?? (part.status !== 'completed' || (part.output?.length ?? 0) < 400);
                        const matchingPending = part.permissionId ? pendingPermissionsMap.get(part.permissionId) : undefined;
                        return (
                          <div
                            key={part.id}
                            className={`rounded-lg border overflow-hidden transition-colors ${
                              part.status === 'waiting_permission'
                                ? 'border-amber-400/70 dark:border-amber-500/50 bg-amber-50/70 dark:bg-amber-950/30'
                                : part.status === 'error'
                                ? 'border-red-300 dark:border-red-500/40 bg-red-50/60 dark:bg-red-950/20'
                                : part.status === 'running'
                                ? 'border-emerald-400/60 dark:border-emerald-500/40 bg-emerald-50/50 dark:bg-emerald-950/20'
                                : 'border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-900/75'
                            }`}
                          >
                            <button
                              type="button"
                              onClick={() => setExpandedTools((prev) => ({ ...prev, [part.id]: !isPartOpen }))}
                              className="w-full px-2.5 py-1.5 flex items-center justify-between gap-2 text-[11px] cursor-pointer"
                            >
                              <div className="flex items-center gap-2 min-w-0">
                                {part.status === 'running' ? (
                                  <Loader2 className="w-3.5 h-3.5 text-emerald-500 animate-spin shrink-0" />
                                ) : part.status === 'waiting_permission' ? (
                                  <ShieldAlert className="w-3.5 h-3.5 text-amber-500 animate-pulse shrink-0" />
                                ) : (
                                  <Wrench className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                                )}
                                <span className="font-mono font-bold text-slate-900 dark:text-slate-100 truncate" dir="ltr">
                                  {part.tool}
                                </span>
                                {part.label && part.label !== part.tool && (
                                  <span className="text-slate-600 dark:text-slate-300 truncate hidden sm:inline">
                                    · {part.label}
                                  </span>
                                )}
                              </div>

                              <div className="flex items-center gap-2 shrink-0 font-mono text-[10px]" dir="ltr">
                                {typeof part.durationMs === 'number' && (
                                  <span className="text-slate-500 tabular-nums">{part.durationMs}ms</span>
                                )}
                                <span
                                  className={
                                    part.status === 'completed'
                                      ? 'text-emerald-600 dark:text-emerald-400 font-semibold'
                                      : part.status === 'waiting_permission'
                                      ? 'text-amber-600 dark:text-amber-400 font-semibold'
                                      : part.status === 'error'
                                      ? 'text-red-600 dark:text-red-400 font-semibold'
                                      : 'text-sky-600 dark:text-sky-400 font-semibold'
                                  }
                                >
                                  {part.status}
                                </span>
                                {isPartOpen ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
                              </div>
                            </button>

                            {/* Inline Permission Actions right inside tool card if waiting */}
                            {matchingPending && onResolvePermission && (
                              <div className="px-2.5 py-1.5 border-t border-amber-300/60 dark:border-amber-500/30 flex flex-wrap items-center justify-between gap-2 bg-amber-100/60 dark:bg-amber-900/20">
                                <span className="text-[11px] font-semibold text-amber-800 dark:text-amber-300">
                                  مطلوب إذنك للمتابعة:
                                </span>
                                <div className="flex items-center gap-1.5">
                                  <button
                                    type="button"
                                    onClick={() => onResolvePermission(matchingPending.id, 'approved')}
                                    className="inline-flex items-center gap-1 h-6 px-2 rounded bg-emerald-600 hover:bg-emerald-500 text-white text-[10px] font-semibold cursor-pointer"
                                  >
                                    <Check className="w-3 h-3" />
                                    <span>سماح</span>
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => onResolvePermission(matchingPending.id, 'always')}
                                    className="inline-flex items-center gap-1 h-6 px-2 rounded bg-sky-600 hover:bg-sky-500 text-white text-[10px] font-semibold cursor-pointer"
                                  >
                                    <CheckCheck className="w-3 h-3" />
                                    <span>دائماً</span>
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => onResolvePermission(matchingPending.id, 'denied')}
                                    className="inline-flex items-center gap-1 h-6 px-2 rounded border border-red-400/50 text-red-700 dark:text-red-300 text-[10px] font-semibold cursor-pointer hover:bg-red-500/10"
                                  >
                                    <X className="w-3 h-3" />
                                    <span>رفض</span>
                                  </button>
                                </div>
                              </div>
                            )}

                            {isPartOpen && (
                              <div className="px-2.5 pb-2 pt-1.5 border-t border-slate-200/70 dark:border-slate-800/70 space-y-1.5 font-mono text-[10px]" dir="ltr">
                                {Object.keys(part.input || {}).length > 0 && (
                                  <pre className="text-slate-600 dark:text-slate-400 overflow-x-auto whitespace-pre-wrap break-all">
                                    input: {JSON.stringify(part.input)}
                                  </pre>
                                )}
                                {part.output && (
                                  <pre className="p-2 rounded bg-slate-950/95 text-slate-200 overflow-x-auto max-h-48 whitespace-pre-wrap">
                                    {part.output}
                                  </pre>
                                )}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {msg.content ? (
                    <div className="relative">
                      <RichMediaPreview content={msg.content} />
                      {streaming && msg.role === 'assistant' && isLastMsg && (
                        <span className="inline-block w-1.5 h-3.5 bg-emerald-500 dark:bg-emerald-400 animate-pulse ml-1 align-middle rounded-xs" />
                      )}
                    </div>
                  ) : (
                    streaming && msg.role === 'assistant' && (
                      <div className="space-y-1 text-[11px] text-slate-500 dark:text-slate-400">
                        {(isLastMsg && liveSteps.length > 0 ? liveSteps.slice(-5) : ['Thought: أفهم الطلب وأجهّز الخطة...']).map((s, i, arr) => (
                          <div key={`${i}-${s.slice(0, 30)}`} className={`flex items-start gap-1.5 ${i === arr.length - 1 ? 'text-emerald-700 dark:text-emerald-300 font-medium' : ''}`}>
                            <span className="shrink-0">{i === arr.length - 1 ? '◉' : '•'}</span>
                            <span>{s}</span>
                          </div>
                        ))}
                        {!msg.thinking && !(msg.parts?.length) && liveSteps.length <= 1 && (
                          <div className="flex items-center gap-1.5 text-slate-400">
                            <Loader2 className="w-3 h-3 animate-spin" />
                            <span>بانتظار أول حدث من النموذج...</span>
                          </div>
                        )}
                      </div>
                    )
                  )}

                  {msg.sources && msg.sources.length > 0 && (
                    <div className="mt-2.5 pt-2 border-t border-slate-100 dark:border-slate-800/70 flex flex-wrap items-center gap-1.5">
                      <span className="text-[10px] font-semibold text-slate-500">المصادر:</span>
                      {msg.sources.slice(0, 6).map((src, idx) => (
                        <a
                          key={`${src.url}-${idx}`}
                          href={src.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-slate-200 dark:border-slate-700 text-[10px] text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/10"
                        >
                          <span className="truncate max-w-[180px]">{src.title}</span>
                          <ExternalLink className="w-2.5 h-2.5 shrink-0" />
                        </a>
                      ))}
                    </div>
                  )}
                </article>
              );
            })
          )}
          <div ref={scrollEndRef} />
        </div>
      </div>

      {/* Auto-surfaced subagent windows strip (appears when the agent spawns subagents) */}
      {subagents.length > 0 && (
        <div className="px-3 sm:px-5 shrink-0">
          <div className="max-w-4xl mx-auto mb-1 flex flex-wrap items-center gap-1.5">
            <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-slate-500 dark:text-slate-400">
              <Bot className="w-3 h-3 text-violet-500" />
              الوكلاء الفرعيون
            </span>
            {subagents.map((part) => {
              const agentLabel = part.subagentType || 'agent';
              return (
                <button
                  key={part.id}
                  type="button"
                  onClick={() => openSubagent(part)}
                  title={`فتح نافذة الوكيل ${agentLabel}`}
                  className={`inline-flex items-center gap-1 h-6.5 px-2 rounded-full border text-[11px] font-medium transition-colors cursor-pointer max-w-[70vw] sm:max-w-[240px] ${
                    part.status === 'running'
                      ? 'border-violet-500/50 bg-violet-500/10 text-violet-700 dark:text-violet-300'
                      : part.status === 'error'
                      ? 'border-rose-500/40 bg-rose-500/10 text-rose-700 dark:text-rose-300'
                      : 'border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:border-violet-500/50 hover:bg-violet-500/10'
                  }`}
                >
                  {part.status === 'running' ? (
                    <Loader2 className="w-3 h-3 animate-spin shrink-0" />
                  ) : (
                    <Bot className="w-3 h-3 shrink-0" />
                  )}
                  <span className="truncate">{agentLabel}</span>
                  <ExternalLink className="w-2.5 h-2.5 opacity-60 shrink-0" />
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Cohesive Unified Bottom Composer */}
      <div className="px-3 sm:px-5 pb-2.5 pt-1 shrink-0 bg-gradient-to-t from-slate-50 via-slate-50 to-transparent dark:from-[#070A0F] dark:via-[#070A0F]">
        <form
          onSubmit={handleSend}
          className="max-w-4xl mx-auto rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0D131F] shadow-sm focus-within:border-emerald-500/60 focus-within:ring-2 focus-within:ring-emerald-500/15 transition-all relative"
        >
          {queue.length > 0 && (
            <div className="px-3 pt-2 flex flex-wrap gap-1.5">
              {queue.map((item) => (
                <span
                  key={item.id}
                  className="inline-flex items-center gap-1 max-w-full sm:max-w-[240px] px-2 py-0.5 rounded-md border border-amber-500/40 bg-amber-500/10 text-[10px] text-amber-700 dark:text-amber-300"
                >
                  <ListPlus className="w-3 h-3 shrink-0" />
                  <span className="truncate">{item.prompt}</span>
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
          {showSlashMenu && filteredSlash.length > 0 && (
            <div className="absolute bottom-full left-2 right-2 mb-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white/98 dark:bg-[#0D131F]/98 shadow-xl backdrop-blur overflow-hidden z-30">
              <div className="px-3 py-1.5 text-[10px] font-semibold text-slate-500 dark:text-slate-400 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between">
                <span>أوامر OpenCode</span>
                <span dir="ltr" className="font-mono">/{slashQuery || '...'}</span>
              </div>
              <div className="max-h-56 overflow-y-auto py-1">
                {filteredSlash.slice(0, 12).map((c) => (
                  <button
                    key={c.cmd}
                    type="button"
                    onMouseDown={(ev) => {
                      ev.preventDefault();
                      setInput(`${c.cmd} `);
                    }}
                    className="w-full px-3 py-1.5 text-right hover:bg-emerald-50 dark:hover:bg-emerald-500/10 flex items-center justify-between gap-3 cursor-pointer"
                  >
                    <span className="text-[11px] text-slate-600 dark:text-slate-300 truncate">{c.desc}</span>
                    <span className="font-mono text-[11px] text-emerald-700 dark:text-emerald-300 shrink-0" dir="ltr">{c.cmd}</span>
                  </button>
                ))}
              </div>
            </div>
          )}
          <textarea
            rows={1}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Tab' && showSlashMenu && filteredSlash.length > 0) {
                e.preventDefault();
                setInput(`${filteredSlash[0].cmd} `);
                return;
              }
              if (e.key === 'Escape' && input.startsWith('/')) {
                // allow user to dismiss intent by clearing slash quickly
              }
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                handleSend();
              }
            }}
            placeholder="اكتب رسالتك أو / لعرض أوامر OpenCode..."
            className="w-full px-3.5 pt-2.5 pb-1.5 bg-transparent text-xs sm:text-[13px] text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none resize-none max-h-28 overflow-y-auto"
          />

          <div className="px-2.5 pb-2 pt-1 flex flex-wrap items-center justify-between gap-1.5 border-t border-slate-100 dark:border-slate-800/70">
            {!focusMode ? (
              <div className="flex items-center gap-1 overflow-x-auto no-scrollbar">
                <button
                  type="button"
                  onClick={() => setEnableDeepThinking((v) => !v)}
                  className={`inline-flex items-center gap-1 h-6.5 px-2 rounded-md text-[11px] font-medium transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                    enableDeepThinking
                      ? 'bg-emerald-500/12 dark:bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/35'
                      : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800/80 border border-transparent'
                  }`}
                >
                  <Brain className="w-3 h-3" />
                  <span>تفكير عميق</span>
                </button>

                <button
                  type="button"
                  onClick={() => setEnableWebSearch((v) => !v)}
                  className={`inline-flex items-center gap-1 h-6.5 px-2 rounded-md text-[11px] font-medium transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                    enableWebSearch
                      ? 'bg-emerald-500/12 dark:bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/35'
                      : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800/80 border border-transparent'
                  }`}
                >
                  <Globe className="w-3 h-3" />
                  <span>بحث الويب</span>
                </button>

                <button
                  type="button"
                  onClick={() => setEnableTools((v) => !v)}
                  className={`inline-flex items-center gap-1 h-6.5 px-2 rounded-md text-[11px] font-medium transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                    enableTools
                      ? 'bg-emerald-500/12 dark:bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/35'
                      : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800/80 border border-transparent'
                  }`}
                >
                  <Wrench className="w-3 h-3" />
                  <span>الأدوات</span>
                </button>

                <button
                  type="button"
                  onClick={() => setAppsToolsOpen(true)}
                  className="inline-flex items-center gap-1 h-6.5 px-2 rounded-md border border-violet-500/35 bg-violet-500/10 text-violet-700 dark:text-violet-300 hover:bg-violet-500/20 transition-colors cursor-pointer text-[11px] font-medium whitespace-nowrap shrink-0"
                >
                  <AppWindow className="w-3 h-3" />
                  <span>الأدوات والجهاز والتطبيقات</span>
                </button>
              </div>
            ) : (
              <div className="text-[11px] text-slate-400 font-mono" dir="ltr">
                {selectedModel}
              </div>
            )}

            <div className="flex items-center gap-1 shrink-0 mr-auto">
              <input ref={fileInputRef} type="file" onChange={handleFilePick} className="hidden" />
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex items-center gap-1 h-6.5 px-2 rounded-md border border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer text-[11px] font-medium"
                title="إرفاق ملف"
              >
                <Paperclip className="w-3 h-3" />
                <span className="hidden sm:inline">إرفاق</span>
              </button>
              <VoiceInputButton
                disabled={streaming}
                onTranscript={(text) => setInput((prev) => (prev.trim() ? `${prev}\n${text}` : text))}
                title="إدخال صوتي"
              />

              <button
                type="button"
                onClick={() => setLogsOpen(true)}
                className="inline-flex items-center gap-1 h-6.5 px-2 rounded-md border border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer text-[11px] font-medium"
                title="سجلات المحادثات"
              >
                <History className="w-3 h-3 text-emerald-500" />
                <span className="hidden sm:inline">السجلات</span>
              </button>

              {messages.length > 0 && (
                <button
                  type="button"
                  onClick={handleNewChat}
                  className="inline-flex items-center gap-1 h-6.5 px-2 rounded-md border border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300 hover:text-red-600 dark:hover:text-red-400 hover:border-red-500/30 hover:bg-red-500/5 transition-colors cursor-pointer text-[11px] font-medium"
                  title="بدء محادثة جديدة"
                  aria-label="محادثة جديدة"
                >
                  <Trash2 className="w-3 h-3" />
                  <span className="hidden sm:inline">جديد</span>
                </button>
              )}

              {streaming ? (
                input.trim() ? (
                  <button
                    type="submit"
                    className="inline-flex items-center gap-1 h-7 px-3 rounded-lg bg-amber-600 hover:bg-amber-500 text-white text-[11px] font-semibold transition-all active:scale-[0.98] cursor-pointer shrink-0"
                    title="إرسال إلى قائمة الانتظار (يُلتقط فور انتهاء الخطوة الحالية)"
                  >
                    <ListPlus className="w-3 h-3" />
                    <span>طابور</span>
                    {queue.length > 0 && <span className="tabular-nums">({queue.length})</span>}
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={handleStop}
                    className="inline-flex items-center gap-1 h-7 px-3 rounded-lg bg-red-600 hover:bg-red-500 text-white text-[11px] font-semibold transition-all active:scale-[0.98] cursor-pointer shrink-0"
                  >
                    <Square className="w-3 h-3" />
                    <span>إيقاف</span>
                  </button>
                )
              ) : (
                <button
                  type="submit"
                  disabled={!input.trim()}
                  className="inline-flex items-center gap-1 h-7 px-3 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-45 disabled:hover:bg-emerald-600 text-white text-[11px] font-semibold transition-all active:scale-[0.98] cursor-pointer shrink-0"
                >
                  <Send className="w-3 h-3" />
                  <span>إرسال</span>
                </button>
              )}
            </div>
          </div>
        </form>
      </div>

      {/* Connected Apps, Device Bridge & Expanded Tools Modal */}
      {appsToolsOpen && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-0 sm:p-5 pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)]">
          <div className="w-full max-w-5xl h-[100dvh] sm:h-auto sm:max-h-[88dvh] rounded-none sm:rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0B0F17] shadow-2xl flex flex-col overflow-hidden">
            <div className="px-4 py-2.5 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111827] flex items-center justify-between gap-2 shrink-0">
              <div className="flex items-center gap-2">
                <AppWindow className="w-4 h-4 text-violet-500" />
                <span className="text-sm font-bold text-slate-900 dark:text-white">
                  أدوات OpenCode المدمجة، الوصول للجهاز، والتطبيقات المتصلة
                </span>
              </div>
              <button
                type="button"
                onClick={() => setAppsToolsOpen(false)}
                className="inline-flex items-center justify-center w-7 h-7 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-500 hover:text-slate-900 dark:hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto p-3.5">
              <OpenCodeAppsAndToolsPanel
                onUsePromptTemplate={(promptText) => {
                  setInput(promptText);
                  setAppsToolsOpen(false);
                }}
              />
            </div>
          </div>
        </div>
      )}

      {/* Dedicated subagent window (opens from the auto-surfaced agent chips) */}
      {activeSubagent && (
        <div
          className="fixed inset-0 z-[60] bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-0 sm:p-5 pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)]"
          onClick={() => setActiveSubagent(null)}
        >
          <div
            className="w-full max-w-2xl h-[100dvh] sm:h-auto sm:max-h-[88dvh] rounded-none sm:rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0B0F17] shadow-2xl flex flex-col overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-4 py-2.5 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111827] flex items-center justify-between gap-2 shrink-0">
              <div className="flex items-center gap-2 min-w-0">
                <span className="inline-flex items-center justify-center w-7 h-7 rounded-lg bg-violet-500/12 text-violet-600 dark:text-violet-300 shrink-0">
                  <Bot className="w-4 h-4" />
                </span>
                <div className="min-w-0">
                  <span className="block text-sm font-bold text-slate-900 dark:text-white truncate">
                    نافذة الوكيل: {activeSubagent.subagentType || 'agent'}
                  </span>
                  <span className="block text-[10px] text-slate-500 dark:text-slate-400 font-mono truncate" dir="ltr">
                    {activeSubagent.tool}
                    {activeSubagent.subagentSessionId ? ` · ${activeSubagent.subagentSessionId}` : ''}
                  </span>
                </div>
              </div>
              <div className="flex items-center gap-1 shrink-0">
                {activeSubagent.subagentSessionId && (
                  <button
                    type="button"
                    onClick={() => openSubagent(activeSubagent)}
                    className="inline-flex items-center justify-center w-7 h-7 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-500 hover:text-emerald-600 dark:hover:text-emerald-400 cursor-pointer"
                    title="تحديث نافذة الوكيل"
                    aria-label="تحديث"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${subagentLoading ? 'animate-spin' : ''}`} />
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setActiveSubagent(null)}
                  className="inline-flex items-center justify-center w-7 h-7 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-500 hover:text-slate-900 dark:hover:text-white cursor-pointer"
                  aria-label="إغلاق نافذة الوكيل"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            <div className="flex-1 min-h-0 overflow-y-auto p-3.5 space-y-3 text-xs">
              <div className="flex flex-wrap items-center gap-1.5">
                <span
                  className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full border text-[10px] font-semibold ${
                    activeSubagent.status === 'running'
                      ? 'border-violet-500/50 bg-violet-500/10 text-violet-700 dark:text-violet-300'
                      : activeSubagent.status === 'error'
                      ? 'border-rose-500/40 bg-rose-500/10 text-rose-700 dark:text-rose-300'
                      : 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                  }`}
                >
                  {activeSubagent.status === 'running' ? (
                    <Loader2 className="w-3 h-3 animate-spin" />
                  ) : (
                    <Check className="w-3 h-3" />
                  )}
                  {activeSubagent.status === 'running' ? 'يعمل الآن' : activeSubagent.status === 'error' ? 'تعذر' : 'مكتمل'}
                </span>
                {activeSubagentDescription && (
                  <span className="px-2 py-0.5 rounded-full bg-slate-100 dark:bg-slate-800 text-[10px] text-slate-600 dark:text-slate-300 truncate max-w-full">
                    {activeSubagentDescription}
                  </span>
                )}
              </div>

              {activeSubagentPrompt && (
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/60 p-3">
                  <div className="text-[10px] font-semibold text-slate-500 dark:text-slate-400 mb-1">المهمة المُسندة</div>
                  <p className="whitespace-pre-wrap break-words text-slate-700 dark:text-slate-200">
                    {activeSubagentPrompt}
                  </p>
                </div>
              )}

              {subagentError && (
                <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-rose-700 dark:text-rose-300">
                  {subagentError}
                </div>
              )}

              {subagentLoading && (
                <div className="flex items-center gap-2 text-slate-500 dark:text-slate-400">
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>جارٍ تحميل محادثة الوكيل...</span>
                </div>
              )}

              {subagentTranscript && subagentTranscript.messages.length > 0 ? (
                <div className="space-y-2">
                  {subagentTranscript.messages.map((msg) => {
                    const text = msg.parts
                      .filter((p) => p.type === 'text' && p.text)
                      .map((p) => p.text)
                      .join('\n')
                      .trim();
                    const tools = msg.parts.filter((p) => p.type === 'tool');
                    if (!text && tools.length === 0) return null;
                    return (
                      <div
                        key={msg.id}
                        className={`rounded-xl border p-2.5 ${
                          msg.role === 'user'
                            ? 'border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/60'
                            : 'border-violet-500/25 bg-violet-500/5'
                        }`}
                      >
                        <div className="text-[10px] font-semibold text-slate-500 dark:text-slate-400 mb-1">
                          {msg.role === 'user' ? 'المهمة' : 'الوكيل'}
                        </div>
                        {text && (
                          <p className="whitespace-pre-wrap break-words text-slate-700 dark:text-slate-200">{text}</p>
                        )}
                        {tools.length > 0 && (
                          <div className="mt-1.5 flex flex-wrap gap-1">
                            {tools.map((p, i) => (
                              <span
                                key={`${msg.id}-${i}`}
                                className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-[10px] font-mono text-slate-600 dark:text-slate-300"
                                dir="ltr"
                              >
                                {p.tool || 'tool'}
                                {p.status ? ` · ${p.status}` : ''}
                              </span>
                            ))}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              ) : (
                activeSubagent.output && (
                  <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/60 p-3">
                    <div className="text-[10px] font-semibold text-slate-500 dark:text-slate-400 mb-1">نتيجة الوكيل</div>
                    <pre className="whitespace-pre-wrap break-words font-mono text-[11px] text-slate-700 dark:text-slate-200" dir="auto">
                      {activeSubagent.output}
                    </pre>
                  </div>
                )
              )}

              {!subagentLoading &&
                !subagentTranscript &&
                !activeSubagent.output &&
                activeSubagent.status === 'running' && (
                  <div className="text-slate-500 dark:text-slate-400">الوكيل الفرعي قيد التنفيذ الآن...</div>
                )}
            </div>
          </div>
        </div>
      )}

      <ConversationLogsDrawer
        isOpen={logsOpen}
        onClose={() => setLogsOpen(false)}
        defaultWorkspace="midad"
        activeLogId={activeLogId}
        onRestoreLog={handleRestoreLog}
        onStartNewChat={handleNewChat}
      />
    </div>
  );
}
