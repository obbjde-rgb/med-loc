export type AgentRole = 'build' | 'plan' | 'explore' | 'general';

export interface OpenCodeModelInfo {
  id: string;
  name: string;
  provider: string;
  contextLength?: number;
  free?: boolean;
  reasoning?: boolean;
  source: string;
}

export interface OpenCodeTodo {
  id: string;
  content: string;
  status: 'pending' | 'in_progress' | 'completed';
  priority: 'high' | 'medium' | 'low';
}

export interface OpenCodeToolPart {
  id: string;
  tool: string;
  label?: string;
  category?: string;
  status: 'running' | 'completed' | 'error' | 'waiting_permission';
  input: Record<string, unknown>;
  output?: string;
  permissionId?: string;
  step?: number;
  durationMs?: number;
  startedAt: string;
  finishedAt?: string;
  subagentType?: string;
  subagentSessionId?: string;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  thinking?: string;
  model?: string;
  agent?: AgentRole;
  parts?: OpenCodeToolPart[];
  sources?: Array<{ title: string; url: string; snippet?: string }>;
  createdAt: string;
}

export interface OpenCodeSession {
  id: string;
  title: string;
  agent: AgentRole;
  model: string;
  status: 'idle' | 'streaming' | 'error';
  messages: ChatMessage[];
  todos: OpenCodeTodo[];
  createdAt: string;
  updatedAt: string;
  lastError?: string;
}

export type PermissionDecision = 'approved' | 'once' | 'always' | 'denied';

export interface OpenCodePermissionRequest {
  id: string;
  sessionId: string;
  tool: string;
  title: string;
  detail: string;
  commandOrPath: string;
  pattern?: string;
  status: 'pending' | 'approved' | 'denied';
  decision?: 'once' | 'always' | 'denied';
  source?: 'embedded' | 'external-4096';
  createdAt: string;
}

export interface AlwaysPermissionRule {
  id: string;
  tool: string;
  scopePattern: string;
  label: string;
  createdAt: string;
}

export interface OpenCodeQuestionOption {
  label: string;
  description?: string;
}

export interface OpenCodeQuestionInfo {
  question: string;
  header?: string;
  options: OpenCodeQuestionOption[];
  multiple?: boolean;
  custom?: boolean;
}

export interface OpenCodeQuestionRequest {
  id: string;
  sessionID: string;
  questions: OpenCodeQuestionInfo[];
  tool?: { messageID?: string; callID?: string };
  status: 'pending' | 'answered' | 'rejected';
  createdAt: string;
  source?: 'embedded' | 'external-4096';
}

export interface DeviceBridgeCallEvent {
  callId: string;
  sessionId: string;
  tool:
    | 'device_system_info'
    | 'device_clipboard'
    | 'device_location'
    | 'device_notify'
    | 'device_pick_files'
    | 'device_download_file'
    | 'device_capture_snapshot'
    | 'device_open_url';
  input: Record<string, unknown>;
  createdAt: string;
}

export interface ExpandedToolCatalogItem {
  name: string;
  titleAr: string;
  category: string;
  description: string;
  requiresPermission: boolean;
}

export type ConnectedAppCategory = 'messaging' | 'dev' | 'automation' | 'mcp' | 'local' | 'custom';
export type ConnectedAppAuthType = 'none' | 'bearer' | 'api_key' | 'basic';

export interface ConnectedAppRecord {
  id: string;
  name: string;
  category: ConnectedAppCategory;
  description: string;
  baseUrl: string;
  healthPath?: string;
  mcpEndpointPath?: string;
  authType: ConnectedAppAuthType;
  authHeaderName?: string;
  hasToken: boolean;
  maskedToken?: string;
  deepLinkScheme?: string;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
  lastTestedAt?: string;
  lastStatus?: 'online' | 'error' | 'untested';
  lastStatusMessage?: string;
}

export interface ConnectedAppUpsertInput {
  id?: string;
  name: string;
  category?: ConnectedAppCategory;
  description?: string;
  baseUrl: string;
  healthPath?: string;
  mcpEndpointPath?: string;
  authType?: ConnectedAppAuthType;
  authHeaderName?: string;
  token?: string;
  clearToken?: boolean;
  deepLinkScheme?: string;
  enabled?: boolean;
}

export interface SharedSpaceMarker {
  id: string;
  title: string;
  status: 'active' | 'pending' | 'resolved';
  owner: string;
  note: string;
}

export interface SharedSpaceMessage {
  id: string;
  author: string;
  role: 'user' | 'assistant' | 'system';
  model: string;
  content: string;
  tags: string[];
  createdAt: string;
}

export interface SharedSpaceBoard {
  version: number;
  updatedAt: string;
  markers: SharedSpaceMarker[];
  messages: SharedSpaceMessage[];
}

export interface OpenCodeEventRecord {
  id: string;
  type: string;
  sessionId?: string;
  summary: string;
  timestamp: string;
  payload?: unknown;
}

export interface RuntimeStatus {
  healthy: boolean;
  port: number;
  mode: 'managed-serve' | 'external-serve' | 'offline';
  localServerUrl: string;
  configuredServerUrl: string;
  localServeAlive: boolean;
  externalCliDetected: boolean;
  geminiDisabled: boolean;
  modelsCount: number;
  modelsSource: string;
  sessionsCount: number;
  pendingPermissionsCount: number;
  settings: {
    selectedModel: string;
    agent: AgentRole;
    serverUrl: string;
    requireToolApproval: boolean;
    enableWebSearch: boolean;
    enableDeepThinking: boolean;
    enableTools: boolean;
  };
}

export const LOCAL_STORAGE_MODEL_KEY = 'midad_opencode_selected_model';
export const LOCAL_STORAGE_AGENT_KEY = 'midad_opencode_selected_agent';

export function isForbiddenGeminiModel(idOrName?: string | null): boolean {
  return String(idOrName ?? '').toLowerCase().includes('gemini');
}

export async function fetchOpenCodeModels(forceRefresh = false): Promise<{
  models: OpenCodeModelInfo[];
  source: string;
  fetchedAt: string;
  excludedGeminiCount: number;
  selectedModel: string;
}> {
  const url = forceRefresh ? '/api/opencode/models?refresh=1' : '/api/opencode/models';
  const resp = await fetch(url, { credentials: 'include', cache: 'no-store' });
  if (!resp.ok) {
    throw new Error('تعذر جلب قائمة نماذج OpenCode.');
  }
  const data = await resp.json();
  const filteredModels = Array.isArray(data.models)
    ? (data.models as OpenCodeModelInfo[]).filter(
        (m) => !isForbiddenGeminiModel(m.id) && !isForbiddenGeminiModel(m.name) && !isForbiddenGeminiModel(m.provider),
      )
    : [];
  return {
    models: filteredModels,
    source: data.source || 'live-local-4096',
    fetchedAt: data.fetchedAt || new Date().toISOString(),
    excludedGeminiCount: Number(data.excludedGeminiCount || 0),
    selectedModel: isForbiddenGeminiModel(data.selectedModel) ? 'big-pickle' : data.selectedModel || 'big-pickle',
  };
}

export async function fetchRuntimeStatus(): Promise<RuntimeStatus> {
  const resp = await fetch('/api/opencode/status', { credentials: 'include', cache: 'no-store' });
  if (!resp.ok) throw new Error('تعذر جلب حالة الخادم المحلي.');
  return resp.json();
}

export async function syncSettingsToServer(patch: Partial<RuntimeStatus['settings']>) {
  if (patch.selectedModel && isForbiddenGeminiModel(patch.selectedModel)) {
    throw new Error('نماذج Gemini محظورة نهائياً في هذه المنصة.');
  }
  const resp = await fetch('/api/opencode/settings', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include',
    body: JSON.stringify(patch),
  });
  const json = await resp.json();
  if (!resp.ok) throw new Error(json.error || 'تعذر حفظ الإعدادات.');
  if (patch.selectedModel) {
    try {
      localStorage.setItem(LOCAL_STORAGE_MODEL_KEY, patch.selectedModel);
    } catch {
      // ignore storage quota errors
    }
  }
  if (patch.agent) {
    try {
      localStorage.setItem(LOCAL_STORAGE_AGENT_KEY, patch.agent);
    } catch {
      // ignore
    }
  }
  return json.settings as RuntimeStatus['settings'];
}

export async function connectLocalServer(serverUrl?: string) {
  const resp = await fetch('/api/opencode/connect-local', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include',
    body: JSON.stringify({ serverUrl }),
  });
  return resp.json() as Promise<{
    ok: boolean;
    connected: boolean;
    serverUrl: string;
    mode: string;
    modelsCount?: number;
    error?: string;
  }>;
}

export interface StreamCallbacks {
  onMeta?: (meta: { sessionId: string; serverUrl: string; agent: AgentRole; model: string }) => void;
  onStep?: (stepInfo: { step: number; label: string }) => void;
  onThinkingDelta?: (delta: string) => void;
  onTextDelta?: (delta: string) => void;
  onSources?: (sources: Array<{ title: string; url: string; snippet?: string }>) => void;
  onEvent?: (evt: { part?: OpenCodeToolPart; todos?: OpenCodeTodo[] }) => void;
  onPermission?: (permission: OpenCodePermissionRequest) => void;
  onQuestion?: (question: OpenCodeQuestionRequest) => void;
  onDeviceCall?: (call: DeviceBridgeCallEvent) => void;
  onReconnect?: (info: { attempt: number; message: string }) => void;
  onError?: (message: string, status?: number) => void;
  onDone?: (payload: { sessionId: string; message?: ChatMessage; todos?: OpenCodeTodo[]; error?: string }) => void;
}

interface OpenCodeStreamPayload {
  sessionId?: string;
  agent: AgentRole;
  model: string;
  messages: Array<{ role: 'user' | 'assistant' | 'system'; content: string }>;
  enableWebSearch: boolean;
  enableDeepThinking: boolean;
  enableTools: boolean;
}

function markStreamActive(delta: number) {
  if (typeof window === 'undefined') return;
  const w = window as Window & { __MIDAD_ACTIVE_STREAMS__?: number };
  w.__MIDAD_ACTIVE_STREAMS__ = Math.max(0, (w.__MIDAD_ACTIVE_STREAMS__ || 0) + delta);
}

export async function callOpenCodeStream(
  payload: OpenCodeStreamPayload,
  callbacks: StreamCallbacks,
  signal?: AbortSignal,
): Promise<void> {
  markStreamActive(1);
  try {
    await callOpenCodeStreamInternal(payload, callbacks, signal);
  } finally {
    markStreamActive(-1);
  }
}

async function callOpenCodeStreamInternal(
  payload: OpenCodeStreamPayload,
  callbacks: StreamCallbacks,
  signal?: AbortSignal,
): Promise<void> {
  if (isForbiddenGeminiModel(payload.model)) {
    const errMsg = 'تم رفض الطلب: نماذج Gemini محظورة نهائياً ولا يمكن استخدامها.';
    callbacks.onError?.(errMsg, 400);
    callbacks.onDone?.({ sessionId: payload.sessionId || '', error: errMsg });
    return;
  }

  let resp: Response;
  try {
    resp = await fetch('/api/opencode/stream', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      cache: 'no-store',
      signal,
      body: JSON.stringify(payload),
    });
  } catch (err) {
    if ((err as Error)?.name === 'AbortError') throw err;
    const msg = 'تعذر الاتصال بالخادم لبدء الرد. تحقق من الشبكة ثم أعد المحاولة.';
    callbacks.onError?.(msg);
    callbacks.onDone?.({ sessionId: payload.sessionId || '', error: msg });
    return;
  }

  if (!resp.ok) {
    const errJson = await resp.json().catch(() => ({ error: resp.statusText }));
    const msg = errJson.error || `HTTP ${resp.status}`;
    callbacks.onError?.(msg, resp.status);
    callbacks.onDone?.({ sessionId: payload.sessionId || '', error: msg });
    return;
  }

  const reader = resp.body?.getReader();
  if (!reader) {
    throw new Error('تعذر قراءة تدفق SSE.');
  }

  const decoder = new TextDecoder();
  let buffer = '';
  let activeSessionId = payload.sessionId || '';
  let receivedDone = false;

  const dispatchFrame = (rawFrame: string) => {
    const lines = rawFrame.split('\n');
    let eventName = 'message';
    const dataLines: string[] = [];

    for (const line of lines) {
      if (line.startsWith('event:')) {
        eventName = line.slice(6).trim();
      } else if (line.startsWith('data:')) {
        dataLines.push(line.slice(5).trim());
      } else if (line.startsWith(':')) {
        // SSE comment/heartbeat
      }
    }

    if (dataLines.length === 0) return;
    const rawData = dataLines.join('\n');
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(rawData);
    } catch {
      return;
    }

    const type = String(parsed.type || eventName);
    if (type === 'meta') {
      activeSessionId = String(parsed.sessionId || activeSessionId);
      callbacks.onMeta?.({
        sessionId: activeSessionId,
        serverUrl: String(parsed.serverUrl || 'http://127.0.0.1:4096'),
        agent: (parsed.agent as AgentRole) || payload.agent,
        model: String(parsed.model || payload.model),
      });
    } else if (type === 'step') {
      callbacks.onStep?.({
        step: Number(parsed.step || 1),
        label: String(parsed.label || ''),
      });
    } else if (type === 'thinkingDelta') {
      callbacks.onThinkingDelta?.(String(parsed.text || ''));
    } else if (type === 'text') {
      callbacks.onTextDelta?.(String(parsed.text || ''));
    } else if (type === 'sources') {
      callbacks.onSources?.((parsed.sources as Array<{ title: string; url: string; snippet?: string }>) || []);
    } else if (type === 'permission' && parsed.permission) {
      callbacks.onPermission?.(parsed.permission as OpenCodePermissionRequest);
    } else if (type === 'question' && parsed.question) {
      callbacks.onQuestion?.(parsed.question as OpenCodeQuestionRequest);
    } else if (type === 'device_call' && parsed.call) {
      callbacks.onDeviceCall?.(parsed.call as DeviceBridgeCallEvent);
    } else if (type === 'event') {
      callbacks.onEvent?.({
        part: parsed.part as OpenCodeToolPart | undefined,
        todos: parsed.todos as OpenCodeTodo[] | undefined,
      });
    } else if (type === 'error') {
      callbacks.onError?.(String(parsed.message || 'خطأ في البث'), Number(parsed.status || 500));
    } else if (type === 'done') {
      receivedDone = true;
      callbacks.onDone?.({
        sessionId: String(parsed.sessionId || activeSessionId),
        message: parsed.message as ChatMessage | undefined,
        todos: parsed.todos as OpenCodeTodo[] | undefined,
        error: parsed.error ? String(parsed.error) : undefined,
      });
    }
  };

  // Server sends a heartbeat every 15s; if we see no bytes for a while the
  // connection is dead (mobile suspend / proxy timeout) and we recover below.
  const STALL_TIMEOUT_MS = 45000;
  try {
    while (true) {
      let stallTimer: ReturnType<typeof setTimeout> | undefined;
      const stall = new Promise<never>((_, reject) => {
        stallTimer = setTimeout(() => reject(new Error('SSE_STALL_TIMEOUT')), STALL_TIMEOUT_MS);
      });
      let result: Awaited<ReturnType<typeof reader.read>>;
      try {
        result = await Promise.race([reader.read(), stall]);
      } finally {
        if (stallTimer) clearTimeout(stallTimer);
      }
      if (result.done) break;
      buffer += decoder.decode(result.value, { stream: true });
      const frames = buffer.split(/\r?\n\r?\n/);
      buffer = frames.pop() || '';
      for (const frame of frames) {
        if (frame.trim()) dispatchFrame(frame);
      }
    }
  } catch (err) {
    // Network interruption (e.g. "Failed to fetch"/body stream error). Fall back to session polling below.
    if ((err as Error)?.name === 'AbortError') throw err;
    try { await reader.cancel(); } catch { /* ignore */ }
  } finally {
    try { reader.releaseLock(); } catch { /* ignore */ }
  }

  if (buffer.trim()) {
    dispatchFrame(buffer);
  }

  // Fallback recovery polling if SSE drops before receiving 'done'.
  // Keep following the session until the agent actually finishes instead of
  // failing fast while it is still working after many steps.
  if (!receivedDone && activeSessionId) {
    const MAX_RECOVERY_MS = 30 * 60 * 1000;
    const recoverStartedAt = Date.now();
    let attempt = 0;
    let notified = false;
    const seenParts = new Set<string>();

    while (!receivedDone && Date.now() - recoverStartedAt < MAX_RECOVERY_MS) {
      if (signal?.aborted) {
        const abortErr = new Error('تم إيقاف الطلب.');
        abortErr.name = 'AbortError';
        throw abortErr;
      }
      if (!notified) {
        notified = true;
        callbacks.onReconnect?.({
          attempt,
          message: 'انقطع البث مؤقتاً — أستأنف متابعة الجلسة تلقائياً حتى ينتهي الوكيل...',
        });
      }

      const delay = attempt < 15 ? 2000 : attempt < 60 ? 3000 : 5000;
      await new Promise((r) => setTimeout(r, delay));
      attempt += 1;

      try {
        const pollResp = await fetch(`/api/opencode/sessions/${encodeURIComponent(activeSessionId)}`, {
          credentials: 'include',
          cache: 'no-store',
          signal,
        });
        if (!pollResp.ok) continue;
        const { session } = (await pollResp.json()) as { session: OpenCodeSession };
        const lastAssistant = [...session.messages].reverse().find((m) => m.role === 'assistant');
        // Surface any tool/thinking progress recovered from session state (deduped).
        if (lastAssistant?.parts?.length) {
          for (const part of lastAssistant.parts) {
            const key = `${part.id}:${part.status}:${part.output?.length ?? 0}:${part.finishedAt ?? ''}`;
            if (seenParts.has(key)) continue;
            seenParts.add(key);
            callbacks.onEvent?.({ part, todos: session.todos });
          }
        }
        if (session.status !== 'streaming') {
          receivedDone = true;
          callbacks.onDone?.({
            sessionId: session.id,
            message: lastAssistant,
            todos: session.todos,
            error: session.lastError,
          });
          return;
        }
      } catch (err) {
        if ((err as Error)?.name === 'AbortError') throw err;
        // Transient network error: keep retrying.
      }
    }

    if (!receivedDone) {
      const msg =
        'انقطع الاتصال بالخادم قبل اكتمال الرد. قد يكون الوكيل ما زال يعمل — افتح سجل الجلسات لمراجعة النتيجة، ثم أعد المحاولة إن لزم.';
      callbacks.onError?.(msg);
      callbacks.onDone?.({ sessionId: activeSessionId, error: msg });
      return;
    }
  }

  if (!receivedDone) {
    const msg =
      'انقطع الاتصال بالخادم قبل اكتمال الرد. تحقق من الشبكة ثم أعد المحاولة، وإن تكرر ذلك راجع سجل الجلسات.';
    callbacks.onError?.(msg);
    callbacks.onDone?.({ sessionId: activeSessionId || payload.sessionId || '', error: msg });
  }
}

export async function fetchSessions(): Promise<OpenCodeSession[]> {
  const resp = await fetch('/api/opencode/sessions', { credentials: 'include', cache: 'no-store' });
  if (!resp.ok) return [];
  const data = await resp.json();
  return data.sessions || [];
}

export interface ServerSessionSummary {
  id: string;
  title?: string;
  model?: string;
  updated?: number;
}

export interface ServerSessionsResult {
  ok: boolean;
  status: number;
  serverUrl: string;
  sessions: ServerSessionSummary[];
  error?: string;
}

export async function fetchServerSessions(): Promise<ServerSessionsResult> {
  const resp = await fetch('/api/opencode/server-sessions', {
    credentials: 'include',
    cache: 'no-store',
  });
  const data = (await resp.json().catch(() => ({}))) as Partial<ServerSessionsResult>;
  return {
    ok: Boolean(data.ok ?? resp.ok),
    status: typeof data.status === 'number' ? data.status : resp.status,
    serverUrl: data.serverUrl || '',
    sessions: Array.isArray(data.sessions) ? data.sessions : [],
    error: data.error,
  };
}

export async function adoptServerSession(
  remoteSessionId: string,
  opts?: { agent?: AgentRole; model?: string },
): Promise<OpenCodeSession> {
  const resp = await fetch('/api/opencode/server-sessions/adopt', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include',
    cache: 'no-store',
    body: JSON.stringify({ remoteSessionId, agent: opts?.agent, model: opts?.model }),
  });
  const data = (await resp.json().catch(() => ({}))) as { session?: OpenCodeSession; error?: string };
  if (!resp.ok || !data.session) {
    throw new Error(data.error || 'تعذر فتح جلسة الخادم.');
  }
  return data.session;
}

export async function fetchSharedBoard(): Promise<SharedSpaceBoard> {
  const resp = await fetch('/api/shared-space', { credentials: 'include', cache: 'no-store' });
  if (!resp.ok) throw new Error('تعذر تحميل المساحة المشتركة.');
  return resp.json();
}

export async function postSharedMessage(input: {
  author: string;
  role: 'user' | 'assistant' | 'system';
  model: string;
  content: string;
  tags?: string[];
}): Promise<SharedSpaceBoard> {
  const resp = await fetch('/api/shared-space/messages', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include',
    body: JSON.stringify(input),
  });
  const json = await resp.json();
  if (!resp.ok) throw new Error(json.error || 'تعذر إرسال الرسالة.');
  return json;
}

export async function upsertSharedMarker(marker: Partial<SharedSpaceMarker> & { title: string }): Promise<SharedSpaceBoard> {
  const resp = await fetch('/api/shared-space/markers', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include',
    body: JSON.stringify(marker),
  });
  const json = await resp.json();
  if (!resp.ok) throw new Error(json.error || 'تعذر تحديث المؤشر.');
  return json;
}

export async function deleteSharedMarker(id: string): Promise<SharedSpaceBoard> {
  const resp = await fetch(`/api/shared-space/markers/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    credentials: 'include',
  });
  return resp.json();
}

export async function fetchPermissions(): Promise<{
  permissions: OpenCodePermissionRequest[];
  alwaysRules: AlwaysPermissionRule[];
}> {
  const resp = await fetch('/api/opencode/permissions', { credentials: 'include', cache: 'no-store' });
  if (!resp.ok) return { permissions: [], alwaysRules: [] };
  const data = await resp.json();
  return {
    permissions: data.permissions || [],
    alwaysRules: data.alwaysRules || [],
  };
}

export async function resolvePermissionRequest(
  id: string,
  decision: 'approved' | 'always' | 'denied',
): Promise<{
  ok?: boolean;
  permission?: OpenCodePermissionRequest;
  autoApprovedIds?: string[];
  addedRule?: AlwaysPermissionRule;
  alwaysRules?: AlwaysPermissionRule[];
}> {
  const resp = await fetch(`/api/opencode/permissions/${encodeURIComponent(id)}/resolve`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include',
    body: JSON.stringify({ decision }),
  });
  return resp.json();
}

export async function fetchAlwaysPermissions(): Promise<AlwaysPermissionRule[]> {
  const resp = await fetch('/api/opencode/permissions/always', { credentials: 'include', cache: 'no-store' });
  if (!resp.ok) return [];
  const data = await resp.json();
  return data.rules || [];
}

export async function deleteAlwaysPermission(id: string): Promise<AlwaysPermissionRule[]> {
  const resp = await fetch(`/api/opencode/permissions/always/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    credentials: 'include',
  });
  const data = await resp.json();
  return data.rules || [];
}

export async function fetchQuestions(): Promise<OpenCodeQuestionRequest[]> {
  const resp = await fetch('/api/opencode/questions', { credentials: 'include', cache: 'no-store' });
  if (!resp.ok) return [];
  const data = await resp.json();
  return data.questions || [];
}

export async function replyToQuestion(id: string, answers: string[][]): Promise<{
  ok?: boolean;
  question?: OpenCodeQuestionRequest;
  questions?: OpenCodeQuestionRequest[];
  error?: string;
}> {
  const resp = await fetch(`/api/opencode/questions/${encodeURIComponent(id)}/reply`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include',
    body: JSON.stringify({ answers }),
  });
  return resp.json();
}

export async function rejectQuestionRequest(id: string): Promise<{
  ok?: boolean;
  question?: OpenCodeQuestionRequest;
  questions?: OpenCodeQuestionRequest[];
  error?: string;
}> {
  const resp = await fetch(`/api/opencode/questions/${encodeURIComponent(id)}/reject`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include',
  });
  return resp.json();
}

export async function fetchToolsCatalog(): Promise<ExpandedToolCatalogItem[]> {
  const resp = await fetch('/api/opencode/tools/catalog', { credentials: 'include', cache: 'no-store' });
  if (!resp.ok) return [];
  const data = await resp.json();
  return data.tools || [];
}

export async function executeTool(
  tool: string,
  input: Record<string, unknown>,
  sessionId?: string,
): Promise<OpenCodeToolPart> {
  const resp = await fetch('/api/opencode/tools/execute', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include',
    body: JSON.stringify({ tool, input, sessionId }),
  });
  const json = await resp.json();
  if (!resp.ok) throw new Error(json.error || 'تعذر تنفيذ الأداة.');
  return json.part;
}

export async function runTerminalCommand(command: string, permissionGranted = false, sessionId?: string) {
  const resp = await fetch('/api/opencode/terminal', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include',
    body: JSON.stringify({ command, permissionGranted, sessionId }),
  });
  return resp.json() as Promise<{
    ok?: boolean;
    output?: string;
    error?: string;
    requiresPermission?: boolean;
    part?: OpenCodeToolPart;
  }>;
}

export async function fetchConnectedApps(): Promise<ConnectedAppRecord[]> {
  const resp = await fetch('/api/opencode/apps', { credentials: 'include', cache: 'no-store' });
  if (!resp.ok) return [];
  const data = await resp.json();
  return data.apps || [];
}

export async function saveConnectedApp(input: ConnectedAppUpsertInput): Promise<{
  ok: boolean;
  app?: ConnectedAppRecord;
  apps?: ConnectedAppRecord[];
  error?: string;
}> {
  const resp = await fetch('/api/opencode/apps', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include',
    body: JSON.stringify(input),
  });
  return resp.json();
}

export async function deleteConnectedApp(id: string): Promise<ConnectedAppRecord[]> {
  const resp = await fetch(`/api/opencode/apps/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    credentials: 'include',
  });
  const data = await resp.json();
  return data.apps || [];
}

export async function testConnectedApp(id: string): Promise<{
  ok: boolean;
  app?: ConnectedAppRecord;
  statusCode?: number;
  latencyMs?: number;
  summary?: string;
  preview?: string;
  error?: string;
}> {
  const resp = await fetch(`/api/opencode/apps/${encodeURIComponent(id)}/test`, {
    method: 'POST',
    credentials: 'include',
  });
  return resp.json();
}

export async function fetchEvents(): Promise<OpenCodeEventRecord[]> {
  const resp = await fetch('/api/opencode/events', { credentials: 'include', cache: 'no-store' });
  if (!resp.ok) return [];
  const data = await resp.json();
  return data.events || [];
}

export function subscribeOpenCodeEventsStream(handlers: {
  onInit?: (payload: {
    events: OpenCodeEventRecord[];
    permissions: OpenCodePermissionRequest[];
    questions?: OpenCodeQuestionRequest[];
    alwaysRules: AlwaysPermissionRule[];
  }) => void;
  onEventRecord?: (record: OpenCodeEventRecord) => void;
  onPermissionChange?: () => void;
  onQuestionChange?: () => void;
}): () => void {
  const es = new EventSource('/api/opencode/events/stream', { withCredentials: true });

  es.addEventListener('connected', (ev: MessageEvent) => {
    try {
      const data = JSON.parse(ev.data);
      handlers.onInit?.({
        events: data.events || [],
        permissions: data.permissions || [],
        questions: data.questions || [],
        alwaysRules: data.alwaysRules || [],
      });
    } catch {
      // ignore
    }
  });

  const knownEvents = [
    'permission.requested',
    'permission.resolved',
    'permission.timeout',
    'permission.always_rule_added',
    'question.asked',
    'question.replied',
    'question.rejected',
    'device.call_requested',
    'stream.started',
    'stream.step',
    'stream.completed',
    'stream.error',
    'stream.tools_fallback',
    'models.refreshed',
    'settings.updated',
    'session.created',
    'shared_space.updated',
    'opencode.connected',
    'opencode.reconnected',
    'opencode.local_server_started',
  ];

  const handleNamed = (ev: MessageEvent) => {
    try {
      const rec = JSON.parse(ev.data) as OpenCodeEventRecord;
      handlers.onEventRecord?.(rec);
      if (rec.type.startsWith('permission.')) {
        handlers.onPermissionChange?.();
      }
      if (rec.type.startsWith('question.')) {
        handlers.onQuestionChange?.();
      }
    } catch {
      // ignore
    }
  };

  for (const name of knownEvents) {
    es.addEventListener(name, handleNamed);
  }
  es.onmessage = handleNamed;

  return () => {
    es.close();
  };
}

export async function uploadWorkspaceFile(file: File): Promise<{ ok: boolean; path: string; filename: string }> {
  const buf = await file.arrayBuffer();
  const bytes = new Uint8Array(buf);
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  const contentBase64 = btoa(binary);
  const resp = await fetch('/api/upload', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include',
    body: JSON.stringify({
      filename: file.name,
      contentBase64,
    }),
  });
  const json = await resp.json();
  if (!resp.ok) throw new Error(json.error || 'فشل رفع الملف.');
  return json;
}

export interface RemoteSessionTranscript {
  sessionId: string;
  agent?: string;
  title?: string;
  messages: Array<{
    id: string;
    role: 'user' | 'assistant' | 'system';
    parts: Array<{ id?: string; type?: string; text?: string; tool?: string; status?: string }>;
  }>;
}

export async function fetchRemoteSessionTranscript(
  sessionId: string,
): Promise<RemoteSessionTranscript> {
  const resp = await fetch(
    `/api/opencode/remote-sessions/${encodeURIComponent(sessionId)}/transcript`,
    { credentials: 'include', cache: 'no-store' },
  );
  const json = await resp.json().catch(() => ({}));
  if (!resp.ok) throw new Error(json.error || 'تعذر جلب نافذة الوكيل الفرعي.');
  return json as RemoteSessionTranscript;
}
