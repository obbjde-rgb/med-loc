import type { Request, Response as ExpressResponse } from 'express';
import {
  buildOpenRouterHeaders,
  getEffectiveOpenRouterApiKey,
  getOpenRouterSettings,
  OPENROUTER_BASE_URL,
} from './openrouterConfig.ts';
import { getExpandedToolsCatalog, executeExpandedOpenCodeTool, type EngineToolPart } from './opencodeToolsEngine.ts';
import { executeOrchestratorFunction } from './geminiAllToolsChat.ts';
import { isIslamicToolFunction } from './quranSunnahTools.ts';

export interface OpenRouterChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  tool_call_id?: string;
  name?: string;
  tool_calls?: Array<{ id: string; type: 'function'; function: { name: string; arguments: string } }>;
}

export interface OpenRouterChatRequest {
  model?: string;
  temperature?: number;
  maxTokens?: number;
  topP?: number;
  systemPrompt?: string;
  messages: OpenRouterChatMessage[];
}

interface UpstreamChunk {
  id?: string;
  model?: string;
  choices?: Array<{
    delta?: {
      content?: unknown;
      reasoning?: unknown;
      reasoning_content?: unknown;
    };
    finish_reason?: string | null;
  }>;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    total_tokens?: number;
  };
  error?: { message?: string; code?: string | number; type?: string };
}

function extractText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) {
    return value
      .map((part) => {
        if (typeof part === 'string') return part;
        if (part && typeof part === 'object' && typeof (part as { text?: unknown }).text === 'string') {
          return (part as { text: string }).text;
        }
        return '';
      })
      .join('');
  }
  if (value && typeof value === 'object' && typeof (value as { text?: unknown }).text === 'string') {
    return (value as { text: string }).text;
  }
  return '';
}

function sanitizeMessages(raw: unknown): OpenRouterChatMessage[] {
  if (!Array.isArray(raw)) return [];
  const allowed = new Set(['system', 'user', 'assistant']);
  return raw
    .map((m) => {
      if (!m || typeof m !== 'object') return null;
      const role = String((m as { role?: unknown }).role || '').trim();
      const content = (m as { content?: unknown }).content;
      if (!allowed.has(role)) return null;
      const text = typeof content === 'string' ? content : extractText(content);
      if (!text.trim()) return null;
      return { role: role as OpenRouterChatMessage['role'], content: text };
    })
    .filter((m): m is OpenRouterChatMessage => Boolean(m));
}

type OrToolDef = { type: 'function'; function: { name: string; description: string; parameters: Record<string, unknown> } };

function buildOpenRouterTools(): OrToolDef[] {
  const catalog = getExpandedToolsCatalog();
  const tools: OrToolDef[] = [];
  const seen = new Set<string>();

  const pushTool = (name: string, description: string, parameters: Record<string, unknown>) => {
    if (!name || seen.has(name)) return;
    seen.add(name);
    tools.push({ type: 'function', function: { name, description, parameters } });
  };

  // Expanded platform tools (workspace/git/diagnostics/shell/system/web/media/device/apps/planning + 32 islamic)
  for (const t of catalog) {
    pushTool(t.name, `[${t.category}] ${t.description}`, t.parameters as unknown as Record<string, unknown>);
  }

  // Gemini-orchestrator tools (also available server-side; gives web grounding/maps/image/video/tts/embeddings/decisions/agents etc.)
  // NOTE: some names overlap with engine catalog (e.g. web_search/shared_space/generate_music_lyria) and are de-duped by pushTool.
  const extra: Array<{ name: string; description: string; parameters: Record<string, unknown> }> = [
    { name: 'google_search_grounding', description: '[web] Search the live web using Google Search grounding for recent events/facts/news/citations.', parameters: { type: 'object', properties: { query: { type: 'string', description: 'Search query' } }, required: ['query'] } },
    { name: 'google_maps_grounding', description: '[web] Search real-world places, addresses, distances, and reviews via Google Maps grounding.', parameters: { type: 'object', properties: { query: { type: 'string', description: 'Places query' }, latitude: { type: 'number' }, longitude: { type: 'number' } }, required: ['query'] } },
    { name: 'generate_image', description: '[media] Generate an image from a prompt using Gemini image models.', parameters: { type: 'object', properties: { prompt: { type: 'string' }, aspectRatio: { type: 'string', description: '1:1,16:9,9:16,4:3,3:4' }, highQuality: { type: 'boolean' } }, required: ['prompt'] } },
    { name: 'generate_music_lyria', description: '[media] Generate music audio. Prefers free ACE-Step v1.5 via Hugging Face when HF_TOKEN is set, then OpenRouter Lyria (google/lyria-3-clip-preview, or google/lyria-3-pro-preview when fullTrack=true), then Gemini.', parameters: { type: 'object', properties: { prompt: { type: 'string' }, fullTrack: { type: 'boolean' }, lyrics: { type: 'string' }, instrumental: { type: 'boolean' }, durationSec: { type: 'number' }, vocalLanguage: { type: 'string' } }, required: ['prompt'] } },
    { name: 'generate_video_omni', description: '[media] Generate a short video via Gemini video model.', parameters: { type: 'object', properties: { prompt: { type: 'string' }, aspectRatio: { type: 'string' }, duration: { type: 'string' } }, required: ['prompt'] } },
    { name: 'synthesize_speech_tts', description: '[media] Generate spoken audio (TTS) from text.', parameters: { type: 'object', properties: { text: { type: 'string' }, voiceName: { type: 'string' } }, required: ['text'] } },
    { name: 'compute_embeddings', description: '[media] Compute semantic embeddings or cosine similarity between two texts.', parameters: { type: 'object', properties: { textA: { type: 'string' }, textB: { type: 'string' } }, required: ['textA'] } },
    { name: 'calibrated_decision', description: '[media] Calibrated decision evaluation (noul/choice/score).', parameters: { type: 'object', properties: { inputText: { type: 'string' }, questionType: { type: 'string' }, instructions: { type: 'string' }, optionsJson: { type: 'string' } }, required: ['inputText', 'questionType', 'instructions'] } },
    { name: 'run_deep_research_agent', description: '[web] Run deep research agent (Gemini interactions) for complex research tasks.', parameters: { type: 'object', properties: { prompt: { type: 'string' } }, required: ['prompt'] } },
    { name: 'run_antigravity_agent', description: '[web] Run Antigravity coding/agent task via Gemini interactions.', parameters: { type: 'object', properties: { prompt: { type: 'string' } }, required: ['prompt'] } },
    { name: 'workspace_read_or_grep', description: '[workspace] Read/list/grep workspace files (orchestrator variant).', parameters: { type: 'object', properties: { action: { type: 'string', enum: ['list', 'read', 'grep'] }, targetPath: { type: 'string' }, pattern: { type: 'string' } }, required: ['action'] } },
    { name: 'read_file', description: '[workspace] Read a workspace file or list a directory (Gemini-style alias).', parameters: { type: 'object', properties: { path: { type: 'string' }, startLine: { type: 'integer' }, endLine: { type: 'integer' } }, required: ['path'] } },
    { name: 'list_files', description: '[workspace] List workspace files (Gemini-style alias).', parameters: { type: 'object', properties: { path: { type: 'string' }, recursive: { type: 'boolean' } } } },
    { name: 'grep_search', description: '[workspace] Grep/search text inside workspace files (Gemini-style alias).', parameters: { type: 'object', properties: { pattern: { type: 'string' }, path: { type: 'string' } }, required: ['pattern'] } },
    { name: 'shared_space', description: '[planning] Read or post to the shared Midad/OpenCode board (Gemini-style alias).', parameters: { type: 'object', properties: { action: { type: 'string', enum: ['read', 'post'] }, content: { type: 'string' }, author: { type: 'string' }, tags: { type: 'array', items: { type: 'string' } } } } },
    { name: 'web_search', description: '[web] Live web search (DuckDuckGo/Wikipedia fallback) returning sources.', parameters: { type: 'object', properties: { query: { type: 'string' }, maxResults: { type: 'number' } }, required: ['query'] } },
    { name: 'fetch', description: '[web] Fetch a URL and extract readable content.', parameters: { type: 'object', properties: { url: { type: 'string' }, method: { type: 'string', enum: ['GET', 'HEAD'] }, maxChars: { type: 'number' } }, required: ['url'] } },
    { name: 'get_current_time', description: '[system] Get current date/time/timezone.', parameters: { type: 'object', properties: { locale: { type: 'string' }, timeZone: { type: 'string' } } } },
    { name: 'calculate', description: '[system] Safely evaluate a math expression.', parameters: { type: 'object', properties: { expression: { type: 'string' } }, required: ['expression'] } },
  ];
  for (const t of extra) pushTool(t.name, t.description, t.parameters);

  return tools;
}

const ORCHESTRATOR_TOOL_NAMES = new Set([
  'google_search_grounding','google_maps_grounding','generate_image','generate_music_lyria','generate_video_omni',
  'synthesize_speech_tts','compute_embeddings','calibrated_decision','run_deep_research_agent','run_antigravity_agent',
  'workspace_read_or_grep','web_search','fetch','read_file','list_files','grep_search','shared_space','get_current_time','calculate',
]);

async function executeToolByName(name: string, args: Record<string, unknown>): Promise<string> {
  // Route to Gemini orchestrator (handles Gemini-native wrappers, local web/file helpers, and Islamic tools)
  if (isIslamicToolFunction(name) || ORCHESTRATOR_TOOL_NAMES.has(name)) {
    try {
      const result = await executeOrchestratorFunction(name, args, undefined);
      return JSON.stringify(result.responsePayload ?? { ok: true }, null, 2).slice(0, 24000);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      // fall through to expanded engine if orchestrator doesn't know it
      if (!/أداة غير معروفة/.test(msg)) {
        return JSON.stringify({ ok: false, error: msg, tool: name }, null, 2);
      }
    }
  }

  // Expanded engine tools (workspace/git/shell/device/apps/planning etc.)
  try {
    const part = await executeExpandedOpenCodeTool(name, args, {
      sessionId: 'openrouter-tools',
      selectedModel: 'openrouter',
      requireToolApproval: false,
      permissionsMap: new Map(),
      sessionTodos: [],
      readSharedBoardFn: () => ({}),
      addSharedMessageFn: () => ({ messages: [] }),
      emitEvent: () => undefined,
      bypassApproval: true,
    });
    const out = part.output || (part.status === 'completed' ? '(ok)' : '(no output)');
    return typeof out === 'string' ? out.slice(0, 24000) : JSON.stringify(out).slice(0, 24000);
  } catch (err) {
    return JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err), tool: name }, null, 2);
  }
}

const TOOL_SYSTEM_PROMPT = `لديك وصول فعلي إلى أدوات المنصة (أدوات مساحة العمل/الملفات/git/bash/التشخيصات/الويب/الجهاز/التطبيقات المتصلة/MCP/أدوات القرآن والسنة والفقه الإسلامية/وأدوات Gemini المتقدمة مثل توليد الصور والفيديو والصوت والبحث العميق). 
عندما يحتاج سؤال المستخدم لاستخدام أداة (قراءة ملف، بحث، جلب رابط، تنفيذ أمر، استعلام قرآني/حديثي، معلومات نظام، إلخ) استخدم الأداة المناسبة فعلياً ولا تدّعِ عدم امتلاك أدوات. 
ملخّص الأدوات المتاحة: read/write/edit/multi_edit/delete_file/list_dir/glob/grep/symbol_search/git/diagnostics/bash/system_metrics/todowrite/todoread/shared_space/web_search/web_fetch/fetch/get_current_time/calculate + أدوات device_* + أدوات app_* + جميع أدوات القرآن/الحديث/الفقه الإسلامية (quran_*, hadith_*, islamic_*) + google_search_grounding/google_maps_grounding/generate_image/generate_music_lyria/generate_video_omni/synthesize_speech_tts/compute_embeddings/calibrated_decision/run_deep_research_agent/run_antigravity_agent.`;

function upstreamErrorMessage(status: number, bodyText: string): string {
  try {
    const json = JSON.parse(bodyText) as { error?: { message?: string } | string; message?: string };
    const fromError =
      typeof json?.error === 'string' ? json.error : json?.error?.message || json?.message || '';
    if (fromError) return fromError;
  } catch {
    // ignore non-JSON body
  }
  if (status === 401 || status === 403) return 'تم رفض مفتاح OpenRouter أو أنه لا يملك صلاحية الوصول.';
  if (status === 402) return 'رصيد حساب OpenRouter غير كافٍ لإتمام الطلب.';
  if (status === 429) return 'تم تجاوز حد الطلبات المسموح لدى OpenRouter. يرجى المحاولة لاحقاً.';
  return `فشل طلب OpenRouter (HTTP ${status}).`;
}

export async function handleOpenRouterChatStream(
  payload: OpenRouterChatRequest,
  _req: Request,
  res: ExpressResponse,
): Promise<void> {
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');

  let seq = 0;
  let closed = false;
  const abortController = new AbortController();

  const writeSse = (event: string, data: unknown) => {
    if (closed || res.writableEnded) return;
    seq += 1;
    res.write(`id: ${seq}\nevent: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };

  const heartbeat = setInterval(() => {
    if (!closed && !res.writableEnded) {
      res.write(`: keepalive ${Date.now()}\n\n`);
    }
  }, 12000);

  const finish = () => {
    if (closed) return;
    closed = true;
    clearInterval(heartbeat);
    if (!res.writableEnded) res.end();
  };

  res.on('close', () => {
    if (!res.writableEnded) {
      closed = true;
      clearInterval(heartbeat);
      abortController.abort();
    }
  });

  const startedAt = Date.now();
  const requestId = `orch-${startedAt}-${Math.random().toString(36).slice(2, 7)}`;

  try {
    const apiKey = getEffectiveOpenRouterApiKey();
    if (!apiKey) {
      writeSse('error', {
        code: 'MISSING_API_KEY',
        message: 'مفتاح OpenRouter API غير مضبوط. يرجى إضافته من لوحة إعدادات القسم أو ضبط OPENROUTER_API_KEY.',
      });
      writeSse('done', { requestId, finishedAt: new Date().toISOString(), totalDurationMs: Date.now() - startedAt });
      finish();
      return;
    }

    const settings = getOpenRouterSettings();
    const model = (payload.model || settings.model).trim();
    const messages = sanitizeMessages(payload.messages);
    const systemPrompt = (payload.systemPrompt ?? settings.systemPrompt).trim();

    if (messages.length === 0) {
      writeSse('error', { code: 'EMPTY_MESSAGES', message: 'لا توجد رسائل صالحة لإرسالها إلى OpenRouter.' });
      writeSse('done', { requestId, finishedAt: new Date().toISOString(), totalDurationMs: Date.now() - startedAt });
      finish();
      return;
    }

    const buildOutbound = (includeTools: boolean): OpenRouterChatMessage[] => {
      const out: OpenRouterChatMessage[] = [];
      if (includeTools) out.push({ role: 'system', content: TOOL_SYSTEM_PROMPT });
      if (systemPrompt) out.push({ role: 'system', content: systemPrompt });
      out.push(...messages);
      return out;
    };

    const temperature = Number.isFinite(payload.temperature) ? payload.temperature : settings.temperature;
    const maxTokens = Number.isFinite(payload.maxTokens) ? payload.maxTokens : settings.maxTokens;
    const topP = Number.isFinite(payload.topP) ? payload.topP : settings.topP;
    const tools = buildOpenRouterTools();

    let useTools = tools.length > 0;
    writeSse('session_start', {
      requestId,
      model,
      temperature,
      maxTokens,
      topP,
      systemPromptUsed: Boolean(systemPrompt),
      toolsCount: useTools ? tools.length : 0,
      startedAt: new Date().toISOString(),
    });

    let aggregatedText = '';
    let finishReason: string | null = null;
    let resolvedModel = model;
    let usage: UpstreamChunk['usage'] | undefined;
    let step = 0;
    const maxSteps = 8;

    const isToolUnsupportedError = (status: number, bodyText: string) => {
      const t = bodyText.toLowerCase();
      return t.includes('no endpoints found that support tool use')
        || t.includes('support tool use')
        || t.includes('tool use is not supported')
        || t.includes('does not support tool')
        || t.includes('does not support function')
        || t.includes('tools are not supported')
        || t.includes('tool_choice')
        || (status === 404 && t.includes('tool'));
    };

    const streamOnce = async (msgs: OpenRouterChatMessage[], allowTools: boolean): Promise<{ toolCalls: Array<{id:string;name:string;arguments:string}>; finishReason: string | null; retriedWithoutTools?: boolean; nextMessages?: OpenRouterChatMessage[]; hadError?: boolean }> => {
      let upstream: Response;
      const body: Record<string, unknown> = {
        model,
        messages: msgs,
        temperature,
        max_tokens: maxTokens,
        top_p: topP,
        stream: true,
        stream_options: { include_usage: true },
      };
      if (allowTools && tools.length > 0) {
        body.tools = tools;
        body.tool_choice = 'auto';
      }
      try {
        upstream = await fetch(`${OPENROUTER_BASE_URL}/chat/completions`, {
          method: 'POST',
          headers: buildOpenRouterHeaders(apiKey),
          body: JSON.stringify(body),
          signal: abortController.signal,
        });
      } catch (err) {
        if (abortController.signal.aborted) return { toolCalls: [], finishReason: 'aborted' };
        throw new Error(`تعذر الاتصال بخادم OpenRouter: ${err instanceof Error ? err.message : String(err)}`);
      }

      if (!upstream.ok || !upstream.body) {
        let text = '';
        try { text = await upstream.text(); } catch { /* ignore */ }
        if (allowTools && isToolUnsupportedError(upstream.status, text)) {
          return { toolCalls: [], finishReason: null, retriedWithoutTools: true, nextMessages: buildOutbound(false) };
        }
        throw new Error(upstreamErrorMessage(upstream.status, text));
      }

      const reader = upstream.body.getReader();
      const decoder = new TextDecoder('utf-8');
      let buffer = '';
      const toolCallsByIndex = new Map<number, { id: string; name: string; arguments: string }>();
      let localFinish: string | null = null;
      let localText = '';
      let toolUnsupportedMidStream = false;
      let midStreamErrorMessage = '';

      const handleDataLine = (dataLine: string) => {
        const trimmed = dataLine.trim();
        if (!trimmed || trimmed === '[DONE]') return;
        let chunk: UpstreamChunk & { choices?: Array<{ delta?: { tool_calls?: Array<{ index?: number; id?: string; function?: { name?: string; arguments?: string } }> } ; finish_reason?: string | null }> };
        try { chunk = JSON.parse(trimmed) as any; } catch { return; }
        if ((chunk as any).error) {
          const msg = String((chunk as any).error.message || 'خطأ غير معروف من مزوّد OpenRouter.');
          const code = String((chunk as any).error.code || 'UPSTREAM_ERROR');
          if (allowTools && isToolUnsupportedError(400, msg)) {
            toolUnsupportedMidStream = true;
            midStreamErrorMessage = msg;
            return;
          }
          writeSse('error', { code, message: msg });
          return;
        }
        if (chunk.model) resolvedModel = chunk.model;
        if ((chunk as any).usage) usage = (chunk as any).usage;
        const choice = (chunk as any).choices?.[0];
        if (choice?.finish_reason) localFinish = choice.finish_reason;
        const reasoningText = extractText(choice?.delta?.reasoning) || extractText(choice?.delta?.reasoning_content);
        if (reasoningText) writeSse('reasoning_delta', { text: reasoningText });
        const contentText = extractText(choice?.delta?.content);
        if (contentText) { aggregatedText += contentText; localText += contentText; writeSse('text_delta', { text: contentText }); }
        const tcs = choice?.delta?.tool_calls;
        if (Array.isArray(tcs)) {
          for (const tc of tcs) {
            const idx = typeof tc.index === 'number' ? tc.index : 0;
            const prev = toolCallsByIndex.get(idx) || { id: tc.id || `call_${idx}_${Date.now()}`, name: '', arguments: '' };
            if (tc.id) prev.id = tc.id;
            if (tc.function?.name) prev.name += tc.function.name;
            if (tc.function?.arguments) prev.arguments += tc.function.arguments;
            toolCallsByIndex.set(idx, prev);
          }
        }
      };

      while (!closed) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let sepIdx = buffer.indexOf('\n\n');
        while (sepIdx !== -1) {
          const frame = buffer.slice(0, sepIdx);
          buffer = buffer.slice(sepIdx + 2);
          for (const rawLine of frame.split('\n')) {
            const line = rawLine.replace(/\r$/, '');
            if (!line || line.startsWith(':')) continue;
            if (line.startsWith('data:')) handleDataLine(line.slice(5));
          }
          sepIdx = buffer.indexOf('\n\n');
        }
      }
      if (buffer.trim()) {
        for (const rawLine of buffer.split('\n')) {
          const line = rawLine.replace(/\r$/, '');
          if (line.startsWith('data:')) handleDataLine(line.slice(5));
        }
      }
      const toolCalls = Array.from(toolCallsByIndex.entries()).sort((a,b)=>a[0]-b[0]).map(([,v])=>v).filter(v=>v.name);
      if (toolUnsupportedMidStream && !localText && toolCalls.length === 0) {
        // Model/provider doesn't support tool use; signal retry without tools.
        return { toolCalls: [], finishReason: null, retriedWithoutTools: true, nextMessages: buildOutbound(false) };
      }
      if (toolUnsupportedMidStream && !localText) {
        // Had tool-use error but no useful output; surface as normal error.
        writeSse('error', { code: 'TOOL_UNSUPPORTED', message: midStreamErrorMessage });
        return { toolCalls: [], finishReason: localFinish, hadError: true };
      }
      return { toolCalls, finishReason: localFinish };
    };

    // Agentic tool loop
    let loopMessages: OpenRouterChatMessage[] = buildOutbound(useTools);
    while (!closed && step < maxSteps) {
      step += 1;
      const result = await streamOnce(loopMessages, useTools);
      if (result.retriedWithoutTools) {
        useTools = false;
        loopMessages = result.nextMessages || buildOutbound(false);
        // reset aggregated text state for a clean retry (nothing was streamed)
        const retry = await streamOnce(loopMessages, false);
        finishReason = retry.finishReason;
        if (retry.retriedWithoutTools) {
          // Should not happen (we already disabled tools), but guard.
          break;
        }
        break;
      }
      const { toolCalls, finishReason: fr } = result;
      finishReason = fr;
      if (!toolCalls.length || result.hadError) break;

      // Append assistant tool_calls message
      loopMessages.push({
        role: 'assistant',
        content: '',
        tool_calls: toolCalls.map((tc) => ({ id: tc.id, type: 'function' as const, function: { name: tc.name, arguments: tc.arguments || '{}' } })),
      } as any);

      for (const tc of toolCalls) {
        if (closed) break;
        let parsedArgs: Record<string, unknown> = {};
        try { parsedArgs = tc.arguments ? JSON.parse(tc.arguments) : {}; } catch { parsedArgs = {}; }
        const partStart = { id: `or_${step}_${tc.id}`, tool: tc.name, status: 'running', input: parsedArgs, startedAt: new Date().toISOString() };
        writeSse('tool_call', { step, id: partStart.id, name: tc.name, input: parsedArgs, status: 'running' });
        let output = '';
        try {
          output = await executeToolByName(tc.name, parsedArgs);
          writeSse('tool_result', { step, id: partStart.id, name: tc.name, status: 'completed', output: output.slice(0, 8000) });
        } catch (e) {
          output = JSON.stringify({ ok: false, error: e instanceof Error ? e.message : String(e) });
          writeSse('tool_result', { step, id: partStart.id, name: tc.name, status: 'error', output });
        }
        loopMessages.push({ role: 'tool', tool_call_id: tc.id, name: tc.name, content: output } as any);
      }
      // continue loop to let model consume tool results
    }

    if (usage) {
      writeSse('usage', {
        promptTokens: (usage as any).prompt_tokens,
        completionTokens: (usage as any).completion_tokens,
        totalTokens: (usage as any).total_tokens,
      });
    }

    writeSse('done', {
      requestId,
      model: resolvedModel,
      finishReason,
      textLength: aggregatedText.length,
      totalDurationMs: Date.now() - startedAt,
      finishedAt: new Date().toISOString(),
    });
    finish();
  } catch (err) {
    if (!abortController.signal.aborted) {
      writeSse('error', {
        code: 'INTERNAL_ERROR',
        message: err instanceof Error ? err.message : 'خطأ غير متوقع أثناء بث محادثة OpenRouter.',
      });
      writeSse('done', { requestId, finishedAt: new Date().toISOString(), totalDurationMs: Date.now() - startedAt });
    }
    finish();
  }
}
