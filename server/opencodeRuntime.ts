import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import zlib from 'node:zlib';
import type { Request, Response } from 'express';
import SevenZip from '7z-wasm';
import { listConnectedApps } from './opencodeAppsStore.ts';
import {
  derivePermissionPattern,
  executeExpandedOpenCodeTool,
  getExpandedToolsCatalog,
  isAlwaysAllowed,
  listAlwaysRules,
  registerDeviceBridgeResult,
  removeAlwaysRule,
  resolveBlockingPermission,
  type AlwaysPermissionRule,
  type DeviceBridgeCallEvent,
  type EnginePermissionRequest,
  type EngineToolPart,
  type PermissionDecision,
} from './opencodeToolsEngine.ts';

export {
  getExpandedToolsCatalog,
  listAlwaysRules,
  registerDeviceBridgeResult,
  removeAlwaysRule,
  type AlwaysPermissionRule,
  type DeviceBridgeCallEvent,
  type PermissionDecision,
};

export const PROJECT_ROOT = path.resolve(process.cwd());
export const SHARED_DIR = path.join(PROJECT_ROOT, '.midad-shared');
export const BOARD_JSON_PATH = path.join(SHARED_DIR, 'board.json');
export const BOARD_MD_PATH = path.join(SHARED_DIR, 'SHARED_BOARD.md');
export const SETTINGS_JSON_PATH = path.join(SHARED_DIR, 'settings.json');
export const UPLOADS_DIR = path.join(SHARED_DIR, 'uploads');

export type OpenCodeMode = 'managed-serve' | 'external-serve' | 'offline';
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

export type OpenCodePermissionRequest = EnginePermissionRequest;
export type OpenCodeToolPart = EngineToolPart;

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

export interface OpenCodeRuntimeSettings {
  selectedModel: string;
  agent: AgentRole;
  serverUrl: string;
  requireToolApproval: boolean;
  enableWebSearch: boolean;
  enableDeepThinking: boolean;
  enableTools: boolean;
}

export interface OpenCodeEventRecord {
  id: string;
  type: string;
  sessionId?: string;
  summary: string;
  timestamp: string;
  payload?: unknown;
}

// Strict Gemini rejection filter (no Gemini models permitted anywhere)
export function isGeminiModel(idOrName?: string | null, provider?: string | null): boolean {
  const combined = `${idOrName ?? ''} ${provider ?? ''}`.toLowerCase();
  return combined.includes('gemini');
}

export function assertNonGeminiModel(modelId?: string | null): string {
  const trimmed = (modelId || '').trim();
  if (!trimmed) {
    return runtimeState.settings.selectedModel;
  }
  if (isGeminiModel(trimmed)) {
    throw new Error('تم رفض المعرّف: نماذج Gemini محظورة نهائياً في هذه المنصة ولا يُسمح بالتحويل إليها.');
  }
  return trimmed;
}

// Validate server/web URLs against SSRF metadata endpoints
export function validateServerUrl(rawUrl: string, allowLoopback = true): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error('رابط الخادم غير صالح.');
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('يُسمح فقط ببروتوكول http أو https.');
  }

  const host = parsed.hostname.toLowerCase();
  const blockedMetadataHosts = new Set([
    '169.254.169.254',
    'metadata.google.internal',
    'metadata',
    '100.100.100.200',
    'fd00:ec2::254',
  ]);
  if (blockedMetadataHosts.has(host) || host.startsWith('169.254.')) {
    throw new Error('تم حظر عنوان البيانات الوصفية لأسباب أمنية.');
  }

  if (!allowLoopback) {
    if (
      host === '127.0.0.1' ||
      host === 'localhost' ||
      host === '::1' ||
      host === '0.0.0.0' ||
      host.startsWith('10.') ||
      host.startsWith('192.168.') ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(host)
    ) {
      throw new Error('تم حظر الوصول إلى الشبكة الداخلية من أداة الويب.');
    }
  }

  return parsed;
}

// Path confinement check strictly within PROJECT_ROOT
export function resolveSafeProjectPath(relativePath: string): string {
  const cleaned = (relativePath || '.').trim();
  const resolved = path.resolve(PROJECT_ROOT, cleaned);
  if (resolved !== PROJECT_ROOT && !resolved.startsWith(PROJECT_ROOT + path.sep)) {
    throw new Error('تم رفض المسار: الوصول محصور داخل مجلد المشروع فقط.');
  }
  const base = path.basename(resolved).toLowerCase();
  if (base === '.env' || base.startsWith('.env.local') || base.startsWith('.env.production')) {
    throw new Error('تم رفض الوصول: ملفات الأسرار محمية على الخادم.');
  }
  return resolved;
}

interface RuntimeState {
  mode: OpenCodeMode;
  localServePort: number;
  localServeHost: string;
  localServeAlive: boolean;
  externalCliDetected: boolean;
  cliProcess: ChildProcess | null;
  settings: OpenCodeRuntimeSettings;
  sessions: Map<string, OpenCodeSession>;
  permissions: Map<string, OpenCodePermissionRequest>;
  questions: Map<string, OpenCodeQuestionRequest>;
  events: OpenCodeEventRecord[];
  eventSubscribers: Set<Response>;
  cachedModels: OpenCodeModelInfo[];
  modelsFetchedAt: string;
  modelsSource: string;
  excludedGeminiCount: number;
}

function ensureSharedDir() {
  if (!fs.existsSync(SHARED_DIR)) {
    fs.mkdirSync(SHARED_DIR, { recursive: true });
  }
  if (!fs.existsSync(UPLOADS_DIR)) {
    fs.mkdirSync(UPLOADS_DIR, { recursive: true });
  }
}

function loadInitialSettings(): OpenCodeRuntimeSettings {
  ensureSharedDir();
  const envDefaultModel = process.env.OPENCODE_DEFAULT_MODEL || 'big-pickle';
  const safeDefaultModel = isGeminiModel(envDefaultModel) ? 'big-pickle' : envDefaultModel;
  const defaults: OpenCodeRuntimeSettings = {
    selectedModel: safeDefaultModel,
    agent: 'build',
    serverUrl: process.env.OPENCODE_SERVER_URL || 'http://127.0.0.1:4096',
    requireToolApproval: true,
    enableWebSearch: true,
    enableDeepThinking: true,
    enableTools: true,
  };
  try {
    if (fs.existsSync(SETTINGS_JSON_PATH)) {
      const raw = JSON.parse(fs.readFileSync(SETTINGS_JSON_PATH, 'utf8'));
      const candidateModel = typeof raw.selectedModel === 'string' && !isGeminiModel(raw.selectedModel)
        ? raw.selectedModel
        : defaults.selectedModel;
      return {
        ...defaults,
        ...raw,
        selectedModel: candidateModel,
      };
    }
  } catch {
    // ignore malformed persisted settings
  }
  return defaults;
}

const runtimeState: RuntimeState = {
  mode: 'offline',
  localServePort: Number(process.env.OPENCODE_PORT || 4096),
  localServeHost: process.env.OPENCODE_HOST || '127.0.0.1',
  localServeAlive: false,
  externalCliDetected: false,
  cliProcess: null,
  settings: loadInitialSettings(),
  sessions: new Map<string, OpenCodeSession>(),
  permissions: new Map<string, OpenCodePermissionRequest>(),
  questions: new Map<string, OpenCodeQuestionRequest>(),
  events: [],
  eventSubscribers: new Set<Response>(),
  cachedModels: [],
  modelsFetchedAt: new Date(0).toISOString(),
  modelsSource: 'live-local-4096',
  excludedGeminiCount: 0,
};

function persistSettings() {
  ensureSharedDir();
  fs.writeFileSync(SETTINGS_JSON_PATH, JSON.stringify(runtimeState.settings, null, 2), 'utf8');
}

export function emitRuntimeEvent(type: string, summary: string, sessionId?: string, payload?: unknown) {
  const rec: OpenCodeEventRecord = {
    id: randomUUID(),
    type,
    sessionId,
    summary,
    timestamp: new Date().toISOString(),
    payload,
  };
  runtimeState.events.unshift(rec);
  if (runtimeState.events.length > 200) {
    runtimeState.events.length = 200;
  }

  const ssePayload = `event: ${type}\ndata: ${JSON.stringify(rec)}\n\n`;
  for (const res of runtimeState.eventSubscribers) {
    try {
      res.write(ssePayload);
    } catch {
      runtimeState.eventSubscribers.delete(res);
    }
  }
}

export function subscribeEvents(res: Response) {
  runtimeState.eventSubscribers.add(res);
  res.on('close', () => {
    runtimeState.eventSubscribers.delete(res);
  });
}

// Shared Space Persistence (.midad-shared/board.json & SHARED_BOARD.md)
export function readSharedBoard(): SharedSpaceBoard {
  ensureSharedDir();
  if (!fs.existsSync(BOARD_JSON_PATH)) {
    const initial: SharedSpaceBoard = {
      version: 1,
      updatedAt: new Date().toISOString(),
      markers: [
        {
          id: 'marker-local-runtime',
          title: 'بيئة الحاوية المحلية',
          status: 'active',
          owner: 'System',
          note: 'المنصة تعمل محلياً على المنفذ 3000 وخادم OpenCode على 127.0.0.1:4096 بدون أي نماذج Gemini.',
        },
      ],
      messages: [],
    };
    writeSharedBoard(initial);
    return initial;
  }
  const parsed = JSON.parse(fs.readFileSync(BOARD_JSON_PATH, 'utf8')) as SharedSpaceBoard;
  return parsed;
}

export function writeSharedBoard(board: SharedSpaceBoard) {
  ensureSharedDir();
  board.updatedAt = new Date().toISOString();
  fs.writeFileSync(BOARD_JSON_PATH, JSON.stringify(board, null, 2), 'utf8');

  const mdLines: string[] = [
    '# لوحة المساحة المشتركة — مداد الرحمن & OpenCode',
    '',
    '> متزامنة تلقائياً مع `/.midad-shared/board.json`',
    '',
    '## المؤشرات (Markers)',
    '',
  ];
  for (const marker of board.markers) {
    mdLines.push(`- **[${marker.status}] ${marker.title}** (\`${marker.owner}\`): ${marker.note}`);
  }
  mdLines.push('', '## الرسائل المشتركة', '');
  for (const msg of board.messages) {
    mdLines.push(`- **${msg.author}** (\`${msg.model}\` · \`${msg.createdAt}\`):`);
    mdLines.push(`  ${msg.content.replace(/\n/g, '\n  ')}`);
  }
  mdLines.push('');
  fs.writeFileSync(BOARD_MD_PATH, mdLines.join('\n'), 'utf8');
  emitRuntimeEvent('shared_space.updated', `تم تحديث المساحة المشتركة (${board.messages.length} رسالة)`);
}

export function addSharedMessage(input: {
  author: string;
  role: 'user' | 'assistant' | 'system';
  model: string;
  content: string;
  tags?: string[];
}): SharedSpaceBoard {
  const safeModel = isGeminiModel(input.model) ? runtimeState.settings.selectedModel : input.model;
  const board = readSharedBoard();
  board.messages.push({
    id: randomUUID(),
    author: input.author || 'مستخدم محلي',
    role: input.role || 'user',
    model: safeModel,
    content: input.content,
    tags: Array.isArray(input.tags) ? input.tags : [],
    createdAt: new Date().toISOString(),
  });
  writeSharedBoard(board);
  return board;
}

export function upsertSharedMarker(marker: Partial<SharedSpaceMarker> & { title: string }): SharedSpaceBoard {
  const board = readSharedBoard();
  const idx = marker.id ? board.markers.findIndex((m) => m.id === marker.id) : -1;
  const nextMarker: SharedSpaceMarker = {
    id: marker.id || `marker-${Date.now()}`,
    title: marker.title,
    status: marker.status || 'active',
    owner: marker.owner || 'User',
    note: marker.note || '',
  };
  if (idx >= 0) {
    board.markers[idx] = nextMarker;
  } else {
    board.markers.push(nextMarker);
  }
  writeSharedBoard(board);
  return board;
}

export function deleteSharedMarker(markerId: string): SharedSpaceBoard {
  const board = readSharedBoard();
  board.markers = board.markers.filter((m) => m.id !== markerId);
  writeSharedBoard(board);
  return board;
}

// Check if a TCP port on 127.0.0.1 is already open
function checkTcpPort(host: string, port: number, timeoutMs = 600): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    let settled = false;
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => {
      settled = true;
      socket.destroy();
      resolve(true);
    });
    socket.once('timeout', () => {
      if (!settled) {
        settled = true;
        socket.destroy();
        resolve(false);
      }
    });
    socket.once('error', () => {
      if (!settled) {
        settled = true;
        socket.destroy();
        resolve(false);
      }
    });
    socket.connect(port, host);
  });
}

async function probeOpenCodeServe(baseUrl: string): Promise<boolean> {
  try {
    const clean = baseUrl.replace(/\/+$/, '');
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 3000);
    const resp = await fetch(`${clean}/global/health`, { signal: ctrl.signal }).catch(() => null);
    clearTimeout(timer);
    return Boolean(resp && resp.ok);
  } catch {
    return false;
  }
}

// Local OpenCode server runs strictly via `opencode serve` on 127.0.0.1:4096

let lastServeDiagnostic = '';

function isWritableDir(dirPath?: string): boolean {
  if (!dirPath || dirPath === '/') return false;
  try {
    fs.accessSync(dirPath, fs.constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

function isElfExecutable(filePath: string): boolean {
  try {
    if (!fs.existsSync(filePath)) return false;
    const real = fs.realpathSync(filePath);
    const stat = fs.statSync(real);
    if (!stat.isFile() || stat.size < 1024 * 1024) return false;
    const fd = fs.openSync(real, 'r');
    try {
      const buf = Buffer.alloc(4);
      fs.readSync(fd, buf, 0, 4, 0);
      return buf[0] === 0x7f && buf[1] === 0x45 && buf[2] === 0x4c && buf[3] === 0x46;
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return false;
  }
}

async function extractArchivedOpenCodeInNode(): Promise<string | null> {
  const pkgNames = [
    'opencode-linux-x64-baseline',
    'opencode-linux-x64',
    'opencode-linux-x64-baseline-musl',
    'opencode-linux-x64-musl',
    'opencode-linux-arm64',
    'opencode-linux-arm64-musl',
  ];
  for (const pkg of pkgNames) {
    const binDir = path.join(PROJECT_ROOT, 'node_modules', pkg, 'bin');
    const xzPath = path.join(binDir, 'opencode.bin.xz');
    const gzPath = path.join(binDir, 'opencode.bin.gz');
    const archivePath = fs.existsSync(xzPath) ? xzPath : fs.existsSync(gzPath) ? gzPath : null;
    if (!archivePath) continue;

    const cacheDir = path.join(process.env.TMPDIR || '/tmp', 'midad-opencode-cache');
    const cachedBin = path.join(cacheDir, 'opencode');
    const stampPath = path.join(cacheDir, '.stamp');
    const expectedStamp = String(fs.statSync(archivePath).size);
    if (
      isElfExecutable(cachedBin) &&
      fs.existsSync(stampPath) &&
      fs.readFileSync(stampPath, 'utf8').trim() === expectedStamp
    ) {
      return cachedBin;
    }

    fs.mkdirSync(cacheDir, { recursive: true });
    const tmpBin = path.join(cacheDir, `opencode.tmp.${process.pid}`);
    if (archivePath.endsWith('.xz')) {
      const tmpExtractDir = fs.mkdtempSync(path.join(cacheDir, 'extract-'));
      try {
        const sz = await SevenZip({ print: () => {}, printErr: () => {} });
        sz.FS.mkdir('/src');
        sz.FS.mkdir('/dst');
        sz.FS.mount(sz.NODEFS, { root: binDir }, '/src');
        sz.FS.mount(sz.NODEFS, { root: tmpExtractDir }, '/dst');
        sz.callMain(['e', '-y', '-o/dst', `/src/${path.basename(archivePath)}`]);
        const extractedFiles = fs.readdirSync(tmpExtractDir);
        if (extractedFiles.length === 0) {
          throw new Error(`No output extracted from ${path.basename(archivePath)}`);
        }
        fs.renameSync(path.join(tmpExtractDir, extractedFiles[0]), tmpBin);
      } finally {
        fs.rmSync(tmpExtractDir, { recursive: true, force: true });
      }
    } else {
      await pipeline(fs.createReadStream(archivePath), zlib.createGunzip(), fs.createWriteStream(tmpBin, { mode: 0o755 }));
    }
    fs.chmodSync(tmpBin, 0o755);
    fs.renameSync(tmpBin, cachedBin);
    fs.writeFileSync(stampPath, expectedStamp, 'utf8');
    return cachedBin;
  }
  return null;
}

async function resolveOpenCodeBinary(): Promise<string | null> {
  const candidates = [
    path.join(PROJECT_ROOT, 'node_modules', 'opencode-linux-x64-baseline', 'bin', 'opencode'),
    path.join(PROJECT_ROOT, 'node_modules', 'opencode-linux-x64', 'bin', 'opencode'),
    path.join(PROJECT_ROOT, 'node_modules', 'opencode-linux-x64-baseline-musl', 'bin', 'opencode'),
    path.join(PROJECT_ROOT, 'node_modules', 'opencode-linux-x64-musl', 'bin', 'opencode'),
    path.join(PROJECT_ROOT, 'node_modules', 'opencode-linux-arm64', 'bin', 'opencode'),
    path.join(PROJECT_ROOT, 'node_modules', 'opencode-linux-arm64-musl', 'bin', 'opencode'),
    path.join(PROJECT_ROOT, 'node_modules', 'opencode-ai', 'bin', 'opencode.exe'),
    path.join(PROJECT_ROOT, 'node_modules', '.bin', 'opencode'),
  ];

  // 1. Prefer real ELF binaries directly (never triggers python3/shell wrappers)
  for (const candidate of candidates) {
    if (isElfExecutable(candidate)) {
      return candidate;
    }
  }

  // 2. If cached node_modules contains opencode.bin.xz / opencode.bin.gz, extract directly in Node.js (no python3/xz CLI needed)
  try {
    const extracted = await extractArchivedOpenCodeInNode();
    if (extracted) {
      return extracted;
    }
  } catch (err) {
    lastServeDiagnostic = err instanceof Error ? err.message : String(err);
  }

  // 3. Fall back to existing path or global PATH
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }

  return new Promise((resolve) => {
    const p = spawn('which', ['opencode'], { stdio: ['ignore', 'pipe', 'ignore'] });
    let out = '';
    p.stdout.on('data', (d) => {
      out += d.toString();
    });
    p.on('exit', (code) => {
      const found = out.trim();
      resolve(code === 0 && found ? found : null);
    });
    p.on('error', () => resolve(null));
  });
}

const remoteSessionMap = new Map<string, string>();

export function prepareOpenCodeRuntime(): void {
  ensureSharedDir();
  readSharedBoard();
}

let activeInitPromise: Promise<void> | null = null;

export async function initOpenCodeRuntime(appPort?: number): Promise<void> {
  if (typeof appPort === 'number' && appPort > 0) {
    lastKnownAppPort = appPort;
  }
  if (activeInitPromise) {
    return activeInitPromise;
  }

  activeInitPromise = (async () => {
    prepareOpenCodeRuntime();

    const cleanupCli = () => {
      if (runtimeState.cliProcess && !runtimeState.cliProcess.killed) {
        runtimeState.cliProcess.kill('SIGTERM');
      }
    };
    process.once('SIGTERM', cleanupCli);
    process.once('SIGINT', cleanupCli);

    const portOpen = await checkTcpPort(runtimeState.localServeHost, runtimeState.localServePort);
    if (portOpen) {
      const isCli = await probeOpenCodeServe(`http://${runtimeState.localServeHost}:${runtimeState.localServePort}`);
      runtimeState.localServeAlive = isCli;
      runtimeState.externalCliDetected = isCli;
      runtimeState.mode = isCli ? 'external-serve' : 'offline';
      if (isCli) {
        emitRuntimeEvent(
          'opencode.connected',
          `تم الاتصال بخادم OpenCode المحلي على http://${runtimeState.localServeHost}:${runtimeState.localServePort}`,
        );
      } else {
        lastServeDiagnostic = `المنفذ ${runtimeState.localServePort} مشغول بخدمة ليست OpenCode serve.`;
      }
    }

    const shouldAutoStart = process.env.OPENCODE_AUTO_START !== 'false';
    const allowAdoptExternal = process.env.OPENCODE_ADOPT_EXTERNAL === 'true';
    if (shouldAutoStart && !runtimeState.localServeAlive && (!portOpen || (!allowAdoptExternal && !runtimeState.externalCliDetected))) {
      const opencodeBin = await resolveOpenCodeBinary();
      if (opencodeBin) {
        try {
          const childEnv: Record<string, string | undefined> = { ...process.env };
          delete childEnv.GEMINI_API_KEY;
          delete childEnv.GOOGLE_GENERATIVE_AI_API_KEY;
          delete childEnv.GOOGLE_API_KEY;
          delete childEnv.PORT;
          delete childEnv.HOST;
          delete childEnv.NODE_OPTIONS;

          if (!isWritableDir(childEnv.HOME)) {
            const xdgBase = '/tmp/midad-opencode-home';
            fs.mkdirSync(xdgBase, { recursive: true });
            childEnv.HOME = xdgBase;
          }
          const xdgRoot = childEnv.HOME as string;
          if (!isWritableDir(childEnv.XDG_DATA_HOME)) {
            childEnv.XDG_DATA_HOME = path.join(xdgRoot, '.local', 'share');
            fs.mkdirSync(childEnv.XDG_DATA_HOME, { recursive: true });
          }
          if (!isWritableDir(childEnv.XDG_CONFIG_HOME)) {
            childEnv.XDG_CONFIG_HOME = path.join(xdgRoot, '.config');
            fs.mkdirSync(childEnv.XDG_CONFIG_HOME, { recursive: true });
          }
          if (!isWritableDir(childEnv.XDG_CACHE_HOME)) {
            childEnv.XDG_CACHE_HOME = path.join(xdgRoot, '.cache');
            fs.mkdirSync(childEnv.XDG_CACHE_HOME, { recursive: true });
          }
          if (!isWritableDir(childEnv.XDG_STATE_HOME)) {
            childEnv.XDG_STATE_HOME = path.join(xdgRoot, '.local', 'state');
            fs.mkdirSync(childEnv.XDG_STATE_HOME, { recursive: true });
          }

          // Use a dedicated, minimal OpenCode config so the managed serve never inherits
          // broken/failing global MCP servers (which hang tool resolution and crash /mcp with 499).
          try {
            const platformConfigDir =
              childEnv.OPENCODE_CONFIG_DIR && childEnv.OPENCODE_CONFIG_DIR.trim()
                ? childEnv.OPENCODE_CONFIG_DIR
                : path.join(PROJECT_ROOT, '.opencode-platform-config');
            fs.mkdirSync(platformConfigDir, { recursive: true });
            const platformConfigFile = path.join(platformConfigDir, 'opencode.json');
            if (!fs.existsSync(platformConfigFile)) {
              fs.writeFileSync(
                platformConfigFile,
                JSON.stringify({ $schema: 'https://opencode.ai/config.json', mcp: {} }, null, 2),
              );
            }
            childEnv.OPENCODE_CONFIG_DIR = platformConfigDir;
          } catch {
            // ignore config bootstrap failure; serve can still start with defaults
          }

          lastServeDiagnostic = '';
          const logPath = '/tmp/opencode-serve-4096.log';
          const logOut = fs.openSync(logPath, 'a');
          const proc = spawn(
            opencodeBin,
            [
              'serve',
              '--hostname',
              runtimeState.localServeHost,
              '--port',
              String(runtimeState.localServePort),
              // Allow the static GitHub Pages UI to talk to this serve directly
              '--cors',
              'https://obbjde-rgb.github.io',
              '--cors',
              'http://localhost:3000',
              '--cors',
              'http://127.0.0.1:3000',
            ],
            {
              cwd: PROJECT_ROOT,
              env: childEnv,
              stdio: ['ignore', 'pipe', 'pipe'],
            },
          );
          const appendProcLog = (chunk: Buffer) => {
            const text = chunk.toString('utf8');
            try {
              fs.writeSync(logOut, text);
            } catch {
              // ignore log write failure
            }
            const trimmed = text.trim();
            if (trimmed) {
              lastServeDiagnostic = trimmed.slice(-400);
            }
          };
          proc.stdout?.on('data', appendProcLog);
          proc.stderr?.on('data', appendProcLog);

          runtimeState.cliProcess = proc;
          runtimeState.mode = 'managed-serve';
          runtimeState.externalCliDetected = true;

          let procExited = false;
          proc.on('exit', (code, signal) => {
            procExited = true;
            try {
              fs.closeSync(logOut);
            } catch {
              // ignore
            }
            if (!lastServeDiagnostic && (code !== 0 || signal)) {
              lastServeDiagnostic = `opencode exited (code=${code ?? 'null'}, signal=${signal ?? 'none'})`;
            }
            runtimeState.cliProcess = null;
            runtimeState.localServeAlive = false;
            runtimeState.mode = 'offline';
          });

          // Wait up to 25s for opencode serve bind on 127.0.0.1:4096
          const localUrl = `http://${runtimeState.localServeHost}:${runtimeState.localServePort}`;
          let ready = false;
          for (let i = 0; i < 100; i++) {
            if (procExited) break;
            ready = await probeOpenCodeServe(localUrl);
            if (ready || procExited) break;
            await new Promise((r) => setTimeout(r, 250));
          }

          if (ready && !procExited) {
            runtimeState.localServeAlive = true;
            emitRuntimeEvent(
              'opencode.managed_cli_started',
              `تم تشغيل خادم OpenCode المحلي على ${localUrl}`,
            );
          } else {
            runtimeState.mode = 'offline';
            runtimeState.localServeAlive = false;
          }
        } catch (err) {
          lastServeDiagnostic = err instanceof Error ? err.message : String(err);
          runtimeState.mode = 'offline';
          runtimeState.localServeAlive = false;
        }
      } else {
        lastServeDiagnostic = 'opencode binary not found in node_modules or PATH';
        runtimeState.mode = 'offline';
        runtimeState.localServeAlive = false;
      }
    }

    if (runtimeState.localServeAlive) {
      await getOpenCodeModels(true).catch(() => undefined);
    }
  })();

  return activeInitPromise;
}

function isLocalServeTarget(targetOrigin: string): boolean {
  try {
    const u = new URL(targetOrigin);
    const localPort = String(runtimeState.localServePort);
    const urlPort = u.port || (u.protocol === 'https:' ? '443' : '80');
    return (u.hostname === '127.0.0.1' || u.hostname === 'localhost') && urlPort === localPort;
  } catch {
    return false;
  }
}

export async function ensureLocalOpenCodeServeReady(targetOrigin?: string): Promise<boolean> {
  const localUrl = `http://${runtimeState.localServeHost}:${runtimeState.localServePort}`;
  const checkUrl = (targetOrigin || runtimeState.settings.serverUrl || localUrl).replace(/\/+$/, '');
  if (await probeOpenCodeServe(checkUrl)) {
    runtimeState.localServeAlive = true;
    runtimeState.externalCliDetected = true;
    if (runtimeState.mode === 'offline') {
      runtimeState.mode = runtimeState.cliProcess ? 'managed-serve' : 'external-serve';
    }
    return true;
  }

  if (activeInitPromise) {
    await activeInitPromise.catch(() => undefined);
    if (await probeOpenCodeServe(checkUrl)) {
      runtimeState.localServeAlive = true;
      return true;
    }
  }

  if (isLocalServeTarget(checkUrl) && process.env.OPENCODE_AUTO_START !== 'false') {
    activeInitPromise = null;
    await initOpenCodeRuntime(lastKnownAppPort).catch(() => undefined);
    if (runtimeState.localServeAlive) {
      void ensureMidadMcpRegistered(lastKnownAppPort);
      return true;
    }
  }

  return false;
}

export async function connectLocalOpenCodeServer(serverUrlInput?: string) {
  const targetUrl = (serverUrlInput || `http://${runtimeState.localServeHost}:${runtimeState.localServePort}`).trim();
  const parsed = validateServerUrl(targetUrl, true);
  const cleanUrl = parsed.origin;

  let healthy = await probeOpenCodeServe(cleanUrl);
  if (!healthy && isLocalServeTarget(cleanUrl)) {
    healthy = await ensureLocalOpenCodeServeReady(cleanUrl);
  }
  runtimeState.settings.serverUrl = cleanUrl;
  persistSettings();

  if (healthy) {
    runtimeState.localServeAlive = true;
    runtimeState.externalCliDetected = true;
    runtimeState.mode = runtimeState.cliProcess ? 'managed-serve' : 'external-serve';
    emitRuntimeEvent('opencode.reconnected', `تم الربط بنجاح مع خادم OpenCode على ${cleanUrl}`);
    void ensureMidadMcpRegistered(lastKnownAppPort);
    const models = await getOpenCodeModels(true);
    return {
      ok: true,
      connected: true,
      serverUrl: cleanUrl,
      mode: runtimeState.mode,
      modelsCount: models.models.length,
    };
  }

  runtimeState.localServeAlive = false;
  runtimeState.mode = 'offline';
  return {
    ok: false,
    connected: false,
    serverUrl: cleanUrl,
    mode: runtimeState.mode,
    error: `تعذر الوصول إلى خادم OpenCode على ${cleanUrl}. تأكد من تشغيل opencode serve --hostname ${runtimeState.localServeHost} --port ${runtimeState.localServePort}.${lastServeDiagnostic ? ` (${lastServeDiagnostic})` : ''}`,
  };
}

// Live OpenCode Models Fetcher strictly from local 127.0.0.1:4096 (filters out ALL Gemini models)
export async function getOpenCodeModels(forceRefresh = false): Promise<{
  models: OpenCodeModelInfo[];
  source: string;
  fetchedAt: string;
  excludedGeminiCount: number;
  selectedModel: string;
}> {
  const ageMs = Date.now() - new Date(runtimeState.modelsFetchedAt).getTime();
  if (!forceRefresh && runtimeState.cachedModels.length > 0 && ageMs < 60_000) {
    return {
      models: runtimeState.cachedModels,
      source: runtimeState.modelsSource,
      fetchedAt: runtimeState.modelsFetchedAt,
      excludedGeminiCount: runtimeState.excludedGeminiCount,
      selectedModel: runtimeState.settings.selectedModel,
    };
  }

  const collected = new Map<string, OpenCodeModelInfo>();
  let excludedGemini = 0;
  let activeSource = 'offline-4096';

  const registerModel = (raw: Partial<OpenCodeModelInfo> & { id: string }) => {
    const id = String(raw.id || '').trim();
    if (!id) return;
    if (isGeminiModel(id, raw.provider) || isGeminiModel(raw.name, raw.provider)) {
      excludedGemini += 1;
      return;
    }
    if (!collected.has(id)) {
      collected.set(id, {
        id,
        name: raw.name || id,
        provider: raw.provider || 'opencode',
        contextLength: raw.contextLength,
        free: raw.free,
        reasoning: raw.reasoning,
        source: raw.source || activeSource,
      });
    }
  };

  // Wait briefly for initial background boot if still starting
  if (!runtimeState.localServeAlive && activeInitPromise) {
    await Promise.race([activeInitPromise.catch(() => undefined), new Promise((r) => setTimeout(r, 8000))]);
  }

  // Fetch live models directly from local OpenCode server (127.0.0.1:4096/provider)
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 12000);
    const serveUrl = (
      runtimeState.settings.serverUrl || `http://${runtimeState.localServeHost}:${runtimeState.localServePort}`
    ).replace(/\/+$/, '');
    const resp = await fetch(`${serveUrl}/provider`, {
      signal: ctrl.signal,
    });
    clearTimeout(t);
    if (resp.ok) {
      const data = (await resp.json()) as {
        all?: Array<{
          id?: string;
          models?: Record<
            string,
            {
              id?: string;
              name?: string;
              limit?: { context?: number };
              reasoning?: boolean;
              cost?: { input?: number; output?: number };
            }
          >;
        }>;
      };
      if (Array.isArray(data.all)) {
        activeSource = 'live-local-4096';
        runtimeState.localServeAlive = true;
        const priorityProviders = ['opencode', 'freemodel'];
        const orderedProviders = [
          ...data.all.filter((p) => p.id && priorityProviders.includes(p.id)),
          ...data.all.filter((p) => !p.id || !priorityProviders.includes(p.id)),
        ];
        for (const prov of orderedProviders) {
          const provId = prov.id || 'opencode';
          const modelsObj = prov.models || {};
          for (const [key, val] of Object.entries(modelsObj)) {
            const isFree =
              provId === 'opencode' ||
              provId === 'freemodel' ||
              (val.cost?.input ?? 1) === 0 ||
              key.endsWith('-free');
            registerModel({
              id: val.id || key,
              name: val.name || key,
              provider: provId,
              contextLength: val.limit?.context,
              free: isFree,
              reasoning: val.reasoning,
              source: 'live-local-4096',
            });
          }
        }
      }
    }
  } catch {
    // 127.0.0.1:4096 unreachable
  }

  const modelsList = Array.from(collected.values())
    .filter((m) => !isGeminiModel(m.id, m.provider))
    .sort((a, b) => {
      const aScore = (a.provider === 'opencode' ? 4 : 0) + (a.free ? 2 : 0);
      const bScore = (b.provider === 'opencode' ? 4 : 0) + (b.free ? 2 : 0);
      return bScore - aScore;
    });

  if (modelsList.length > 0 || runtimeState.cachedModels.length === 0) {
    runtimeState.cachedModels = modelsList;
  }
  runtimeState.modelsFetchedAt = new Date().toISOString();
  runtimeState.modelsSource = activeSource;
  runtimeState.excludedGeminiCount = excludedGemini;

  if (isGeminiModel(runtimeState.settings.selectedModel)) {
    runtimeState.settings.selectedModel = runtimeState.cachedModels[0]?.id || 'big-pickle';
    persistSettings();
  }

  emitRuntimeEvent('models.refreshed', `تم تحديث قائمة النماذج من 127.0.0.1:4096 (${runtimeState.cachedModels.length} نموذجاً خالياً من Gemini)`);

  return {
    models: runtimeState.cachedModels,
    source: activeSource,
    fetchedAt: runtimeState.modelsFetchedAt,
    excludedGeminiCount: excludedGemini,
    selectedModel: runtimeState.settings.selectedModel,
  };
}

export function getStatusSnapshot() {
  return {
    healthy: true,
    port: Number(process.env.PORT || 3000),
    mode: runtimeState.mode,
    localServerUrl: `http://${runtimeState.localServeHost}:${runtimeState.localServePort}`,
    configuredServerUrl: runtimeState.settings.serverUrl,
    localServeAlive: runtimeState.localServeAlive,
    externalCliDetected: runtimeState.externalCliDetected,
    geminiDisabled: true,
    settings: runtimeState.settings,
    modelsCount: runtimeState.cachedModels.length,
    modelsSource: runtimeState.modelsSource,
    sessionsCount: runtimeState.sessions.size,
    pendingPermissionsCount: Array.from(runtimeState.permissions.values()).filter((p) => p.status === 'pending').length,
    pendingQuestionsCount: Array.from(runtimeState.questions.values()).filter((q) => q.status === 'pending').length,
  };
}

export async function fetchRemoteSessionTranscript(sessionId: string): Promise<{
  sessionId: string;
  agent?: string;
  title?: string;
  messages: Array<{
    id: string;
    role: 'user' | 'assistant' | 'system';
    parts: Array<{ id?: string; type?: string; text?: string; tool?: string; status?: string }>;
  }>;
}> {
  const serveBase = validateServerUrl(
    runtimeState.settings.serverUrl || `http://${runtimeState.localServeHost}:${runtimeState.localServePort}`,
    true,
  ).origin;
  const safeId = encodeURIComponent(sessionId);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);
  try {
    const [infoResp, msgResp] = await Promise.all([
      fetch(`${serveBase}/session/${safeId}`, { signal: controller.signal }).catch(() => null),
      fetch(`${serveBase}/session/${safeId}/message`, { signal: controller.signal }).catch(() => null),
    ]);
    const info = infoResp && infoResp.ok ? await infoResp.json().catch(() => null) : null;
    const rawMessages = msgResp && msgResp.ok ? await msgResp.json().catch(() => []) : [];
    const list = Array.isArray(rawMessages)
      ? rawMessages
      : Array.isArray((rawMessages as any)?.messages)
      ? (rawMessages as any).messages
      : [];
    const messages = list.map((entry: any) => {
      const info = entry?.info || entry || {};
      const role = info.role === 'user' ? 'user' : info.role === 'assistant' ? 'assistant' : 'system';
      const parts = Array.isArray(entry?.parts)
        ? entry.parts
        : Array.isArray(info?.parts)
        ? info.parts
        : [];
      return {
        id: String(info.id || entry?.id || randomUUID()),
        role: role as 'user' | 'assistant' | 'system',
        parts: parts.map((p: any) => ({
          id: p?.id,
          type: p?.type,
          text: typeof p?.text === 'string' ? p.text : undefined,
          tool: p?.tool,
          status: p?.state?.status,
        })),
      };
    });
    return {
      sessionId,
      agent: info?.agent ? String(info.agent) : undefined,
      title: info?.title ? String(info.title) : undefined,
      messages,
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Loads a live session that already exists on the OpenCode serve and binds a
 * fresh platform session to it (via `remoteSessionMap`), so the user can click a
 * "server session" and continue chatting inside it — not a stale/local copy.
 */
export async function adoptRemoteSession(
  remoteSessionId: string,
  opts?: { sessionId?: string; agent?: AgentRole; model?: string },
): Promise<OpenCodeSession> {
  const remoteId = String(remoteSessionId || '').trim();
  if (!remoteId) throw new Error('معرّف جلسة الخادم مطلوب.');
  const transcript = await fetchRemoteSessionTranscript(remoteId);
  const safeModel = opts?.model ? assertNonGeminiModel(opts.model) : runtimeState.settings.selectedModel;
  const platformSession = createOrGetSession(opts?.sessionId, opts?.agent, safeModel);
  const now = new Date().toISOString();
  const messages: ChatMessage[] = transcript.messages.map((m) => {
    const text = m.parts
      .filter((p) => p.type === 'text' && typeof p.text === 'string')
      .map((p) => p.text as string)
      .join('\n')
      .trim();
    const thinking = m.parts
      .filter((p) => p.type === 'reasoning' && typeof p.text === 'string')
      .map((p) => p.text as string)
      .join('\n')
      .trim();
    const toolParts: OpenCodeToolPart[] = m.parts
      .filter((p) => p.type === 'tool')
      .map((p, i) => {
        const raw = String(p.status || '').toLowerCase();
        const status: OpenCodeToolPart['status'] =
          raw === 'error' ? 'error' : raw === 'running' || raw === 'pending' ? 'running' : 'completed';
        return {
          id: String(p.id || `${m.id}-tool-${i}`),
          tool: String(p.tool || 'tool'),
          label: String(p.tool || 'tool'),
          status,
          input: {},
          startedAt: now,
        };
      });
    return {
      id: m.id,
      role: m.role,
      content: text,
      thinking: thinking || undefined,
      model: safeModel,
      agent: platformSession.agent,
      parts: toolParts.length > 0 ? toolParts : undefined,
      sources: [],
      createdAt: now,
    };
  });
  platformSession.messages = messages;
  if (transcript.title) platformSession.title = transcript.title;
  platformSession.model = safeModel;
  platformSession.status = 'idle';
  platformSession.lastError = undefined;
  platformSession.updatedAt = now;
  remoteSessionMap.set(platformSession.id, remoteId);
  emitRuntimeEvent('session.adopted', `تم فتح جلسة الخادم ${remoteId}`, platformSession.id);
  return platformSession;
}

export function updateRuntimeSettings(patch: Partial<OpenCodeRuntimeSettings>): OpenCodeRuntimeSettings {  if (patch.selectedModel !== undefined) {
    runtimeState.settings.selectedModel = assertNonGeminiModel(patch.selectedModel);
  }
  if (patch.agent !== undefined) {
    runtimeState.settings.agent = patch.agent;
  }
  if (patch.serverUrl !== undefined) {
    const parsed = validateServerUrl(patch.serverUrl, true);
    runtimeState.settings.serverUrl = parsed.origin;
  }
  if (typeof patch.requireToolApproval === 'boolean') {
    runtimeState.settings.requireToolApproval = patch.requireToolApproval;
  }
  if (typeof patch.enableWebSearch === 'boolean') {
    runtimeState.settings.enableWebSearch = patch.enableWebSearch;
  }
  if (typeof patch.enableDeepThinking === 'boolean') {
    runtimeState.settings.enableDeepThinking = patch.enableDeepThinking;
  }
  if (typeof patch.enableTools === 'boolean') {
    runtimeState.settings.enableTools = patch.enableTools;
  }
  persistSettings();
  emitRuntimeEvent('settings.updated', `تم تحديث النموذج النشط إلى ${runtimeState.settings.selectedModel}`);
  return runtimeState.settings;
}

export function createOrGetSession(sessionId?: string, agent?: AgentRole, model?: string): OpenCodeSession {
  const safeModel = model ? assertNonGeminiModel(model) : runtimeState.settings.selectedModel;
  if (sessionId && runtimeState.sessions.has(sessionId)) {
    const existing = runtimeState.sessions.get(sessionId)!;
    existing.model = safeModel;
    if (agent) existing.agent = agent;
    return existing;
  }
  const id = sessionId || `ses_${randomUUID().slice(0, 8)}`;
  const session: OpenCodeSession = {
    id,
    title: 'جلسة OpenCode محلية',
    agent: agent || runtimeState.settings.agent,
    model: safeModel,
    status: 'idle',
    messages: [],
    todos: [
      {
        id: 'todo-1',
        content: 'تشغيل المنصة محلياً على المنفذ 3000 وربط 127.0.0.1:4096',
        status: 'completed',
        priority: 'high',
      },
      {
        id: 'todo-2',
        content: 'تنفيذ الطلبات حصرياً عبر النموذج المختار بدون Gemini',
        status: 'in_progress',
        priority: 'high',
      },
    ],
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  runtimeState.sessions.set(id, session);
  emitRuntimeEvent('session.created', `تم إنشاء جلسة جديدة (${id})`, id);
  return session;
}

export function listSessions(): OpenCodeSession[] {
  return Array.from(runtimeState.sessions.values()).sort(
    (a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime(),
  );
}

export function getSessionById(id: string): OpenCodeSession | undefined {
  return runtimeState.sessions.get(id);
}

export interface ServerSessionSummary {
  id: string;
  title?: string;
  model?: string;
  updated?: number;
}

/**
 * Lists the sessions that actually live on the OpenCode serve itself
 * (`GET {serveBase}/session`). Unlike `listSessions()` which only reports the
 * platform's in-memory sessions, this is a live health probe: a 200 with a list
 * proves the server is reachable and working, while a failure surfaces the
 * connectivity error to the caller.
 */
export async function listServerSessions(): Promise<{
  ok: boolean;
  status: number;
  serverUrl: string;
  sessions: ServerSessionSummary[];
  error?: string;
}> {
  const serveBase = validateServerUrl(
    runtimeState.settings.serverUrl || `http://${runtimeState.localServeHost}:${runtimeState.localServePort}`,
    true,
  );
  const serverUrl = `${serveBase}`.replace(/\/+$/, '');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6000);
  try {
    const resp = await fetch(`${serverUrl}/session`, { signal: controller.signal });
    if (!resp.ok) {
      return { ok: false, status: resp.status, serverUrl, sessions: [], error: `HTTP ${resp.status}` };
    }
    const raw = await resp.json().catch(() => []);
    const arr = Array.isArray(raw)
      ? raw
      : Array.isArray((raw as { sessions?: unknown })?.sessions)
        ? ((raw as { sessions: unknown[] }).sessions)
        : [];
    const sessions: ServerSessionSummary[] = (arr as Array<Record<string, any>>)
      .slice(0, 100)
      .map((s) => ({
        id: String(s?.id || ''),
        title: typeof s?.title === 'string' ? s.title : undefined,
        model:
          s?.model?.id ||
          s?.modelID ||
          s?.model?.modelID ||
          (typeof s?.model === 'string' ? s.model : undefined),
        updated:
          typeof s?.time?.updated === 'number'
            ? s.time.updated
            : typeof s?.updated === 'number'
              ? s.updated
              : undefined,
      }))
      .filter((s) => s.id);
    return { ok: true, status: resp.status, serverUrl, sessions };
  } catch (err) {
    const aborted = err instanceof Error && err.name === 'AbortError';
    return {
      ok: false,
      status: 0,
      serverUrl,
      sessions: [],
      error: aborted
        ? 'انتهت مهلة الاتصال بالخادم (6s)'
        : err instanceof Error
          ? err.message
          : 'تعذر الاتصال بالخادم',
    };
  } finally {
    clearTimeout(timer);
  }
}

export function listPermissions(): OpenCodePermissionRequest[] {
  return Array.from(runtimeState.permissions.values());
}

export function listQuestions(): OpenCodeQuestionRequest[] {
  return Array.from(runtimeState.questions.values()).sort(
    (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
  );
}

async function forwardQuestionReplyToServe(
  serveBase: string,
  questionId: string,
  answers: string[][],
): Promise<boolean> {
  const resp = await fetch(`${serveBase}/question/${encodeURIComponent(questionId)}/reply`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ answers }),
  }).catch(() => null);
  return Boolean(resp && resp.ok);
}

async function forwardQuestionRejectToServe(serveBase: string, questionId: string): Promise<boolean> {
  const resp = await fetch(`${serveBase}/question/${encodeURIComponent(questionId)}/reject`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
  }).catch(() => null);
  return Boolean(resp && resp.ok);
}

export async function answerQuestion(
  id: string,
  answers: string[][],
): Promise<{ question: OpenCodeQuestionRequest | null; forwarded: boolean }> {
  const q = runtimeState.questions.get(id);
  if (!q) return { question: null, forwarded: false };
  q.status = 'answered';
  runtimeState.questions.set(id, q);

  let forwarded = false;
  if (runtimeState.mode === 'external-serve' || runtimeState.mode === 'managed-serve') {
    const serveBase = validateServerUrl(
      runtimeState.settings.serverUrl || `http://${runtimeState.localServeHost}:${runtimeState.localServePort}`,
      true,
    ).origin;
    forwarded = await forwardQuestionReplyToServe(serveBase, id, answers);
  }

  emitRuntimeEvent('question.replied', `تم الرد على سؤال الوكيل (${q.questions[0]?.header || q.id})`, q.sessionID, q);
  return { question: q, forwarded };
}

export async function rejectQuestion(
  id: string,
): Promise<{ question: OpenCodeQuestionRequest | null; forwarded: boolean }> {
  const q = runtimeState.questions.get(id);
  if (!q) return { question: null, forwarded: false };
  q.status = 'rejected';
  runtimeState.questions.set(id, q);

  let forwarded = false;
  if (runtimeState.mode === 'external-serve' || runtimeState.mode === 'managed-serve') {
    const serveBase = validateServerUrl(
      runtimeState.settings.serverUrl || `http://${runtimeState.localServeHost}:${runtimeState.localServePort}`,
      true,
    ).origin;
    forwarded = await forwardQuestionRejectToServe(serveBase, id);
  }

  emitRuntimeEvent('question.rejected', `تم رفض سؤال الوكيل (${q.questions[0]?.header || q.id})`, q.sessionID, q);
  return { question: q, forwarded };
}

export async function syncPendingQuestionsFromServe(): Promise<OpenCodeQuestionRequest[]> {
  if (runtimeState.mode !== 'external-serve' && runtimeState.mode !== 'managed-serve') {
    return listQuestions().filter((q) => q.status === 'pending');
  }
  const serveBase = validateServerUrl(
    runtimeState.settings.serverUrl || `http://${runtimeState.localServeHost}:${runtimeState.localServePort}`,
    true,
  ).origin;
  try {
    const resp = await fetch(`${serveBase}/question`, { signal: AbortSignal.timeout(5000) });
    if (!resp.ok) return listQuestions().filter((q) => q.status === 'pending');
    const items = (await resp.json()) as Array<Record<string, unknown>>;
    const seen = new Set<string>();
    for (const item of Array.isArray(items) ? items : []) {
      const id = String(item.id || '');
      if (!id) continue;
      seen.add(id);
      const existing = runtimeState.questions.get(id);
      const q: OpenCodeQuestionRequest = {
        id,
        sessionID: String(item.sessionID || item.sessionId || existing?.sessionID || ''),
        questions: Array.isArray(item.questions) ? (item.questions as OpenCodeQuestionInfo[]) : existing?.questions || [],
        tool: (item.tool && typeof item.tool === 'object' ? (item.tool as any) : existing?.tool),
        status: 'pending',
        createdAt: existing?.createdAt || new Date().toISOString(),
        source: 'external-4096',
      };
      runtimeState.questions.set(id, q);
    }
    // mark missing pending questions as answered (they were resolved elsewhere)
    for (const [id, q] of runtimeState.questions.entries()) {
      if (q.status === 'pending' && q.source === 'external-4096' && !seen.has(id)) {
        q.status = 'answered';
        runtimeState.questions.set(id, q);
      }
    }
  } catch {
    // ignore sync errors
  }
  return listQuestions().filter((q) => q.status === 'pending');
}

async function forwardPermissionReplyToServe(
  serveBase: string,
  remoteSesId: string,
  permId: string,
  replyVal: 'once' | 'always' | 'reject',
): Promise<void> {
  // Prefer OpenCode v1.19+ v2 permission reply endpoint, fallback to legacy endpoints
  const v2 = await fetch(
    `${serveBase}/api/session/${encodeURIComponent(remoteSesId)}/permission/${encodeURIComponent(permId)}/reply`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reply: replyVal }),
    },
  ).catch(() => null);
  if (v2 && v2.ok) return;

  const v1Global = await fetch(`${serveBase}/permission/${encodeURIComponent(permId)}/reply`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ response: replyVal }),
  }).catch(() => null);
  if (v1Global && v1Global.ok) return;

  await fetch(`${serveBase}/session/${encodeURIComponent(remoteSesId)}/permissions/${encodeURIComponent(permId)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ response: replyVal }),
  }).catch(() => undefined);
}

export async function resolvePermission(
  id: string,
  decision: PermissionDecision,
): Promise<{ permission: OpenCodePermissionRequest | null; autoApprovedIds: string[]; addedRule?: AlwaysPermissionRule }> {
  const result = resolveBlockingPermission(id, decision, runtimeState.permissions, emitRuntimeEvent);
  const perm = result.permission;
  if (!perm) return result;

  // If permission came from external/managed `opencode serve` on 4096, forward primary + auto-approved decisions
  if (runtimeState.mode === 'external-serve' || runtimeState.mode === 'managed-serve') {
    const serveBase = validateServerUrl(
      runtimeState.settings.serverUrl || `http://${runtimeState.localServeHost}:${runtimeState.localServePort}`,
      true,
    ).origin;
    const responseVal: 'once' | 'always' | 'reject' =
      decision === 'always' ? 'always' : decision === 'denied' ? 'reject' : 'once';

    if (perm.source === 'external-4096') {
      const remoteSesId = remoteSessionMap.get(perm.sessionId) || perm.sessionId;
      await forwardPermissionReplyToServe(serveBase, remoteSesId, id, responseVal);
    }

    for (const autoId of result.autoApprovedIds) {
      const otherPerm = runtimeState.permissions.get(autoId);
      if (otherPerm?.source === 'external-4096') {
        const otherRemoteSesId = remoteSessionMap.get(otherPerm.sessionId) || otherPerm.sessionId;
        await forwardPermissionReplyToServe(serveBase, otherRemoteSesId, autoId, 'always');
      }
    }
  }

  return result;
}

export function listEvents(): OpenCodeEventRecord[] {
  return runtimeState.events;
}

// Execute expanded built-in tools (workspace, git, diagnostics, web, device bridge, connected apps, islamic)
export async function executeWorkspaceTool(
  tool: string,
  args: Record<string, unknown>,
  options: {
    sessionId?: string;
    bypassApproval?: boolean;
    onPartUpdate?: (part: OpenCodeToolPart) => void;
    onEmitPermission?: (perm: OpenCodePermissionRequest) => void;
    onEmitDeviceCall?: (call: DeviceBridgeCallEvent) => void;
    signal?: AbortSignal;
    step?: number;
  } = {},
): Promise<OpenCodeToolPart> {
  const session = options.sessionId ? createOrGetSession(options.sessionId) : createOrGetSession();
  return executeExpandedOpenCodeTool(tool, args, {
    sessionId: session.id,
    selectedModel: session.model || runtimeState.settings.selectedModel,
    requireToolApproval: runtimeState.settings.requireToolApproval,
    permissionsMap: runtimeState.permissions,
    sessionTodos: session.todos,
    onTodosUpdated: (nextTodos) => {
      session.todos = nextTodos;
      session.updatedAt = new Date().toISOString();
    },
    readSharedBoardFn: readSharedBoard,
    addSharedMessageFn: addSharedMessage,
    emitEvent: emitRuntimeEvent,
    onPartUpdate: options.onPartUpdate,
    onEmitPermission: options.onEmitPermission,
    onEmitDeviceCall: options.onEmitDeviceCall,
    signal: options.signal,
    step: options.step,
    bypassApproval: options.bypassApproval,
  });
}

// Run bash command inside PROJECT_ROOT with server secrets stripped from child env
export function runSafeLocalBash(command: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const cleanEnv = { ...process.env };
    delete cleanEnv.GEMINI_API_KEY;

    const child = spawn('bash', ['-lc', command], {
      cwd: PROJECT_ROOT,
      env: cleanEnv,
    });

    let stdout = '';
    let stderr = '';
    const timeout = setTimeout(() => {
      child.kill('SIGTERM');
      reject(new Error('انتهت مهلة تنفيذ الأمر (20 ثانية).'));
    }, 20000);

    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString();
      if (stdout.length > 32000) stdout = stdout.slice(0, 32000) + '\n... [truncated]';
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
      if (stderr.length > 16000) stderr = stderr.slice(0, 16000) + '\n... [truncated]';
    });
    child.on('error', (err) => {
      clearTimeout(timeout);
      reject(err);
    });
    child.on('close', (code) => {
      clearTimeout(timeout);
      const combined = [stdout.trim(), stderr.trim()].filter(Boolean).join('\n');
      resolve(combined || `(exit code ${code ?? 0})`);
    });
  });
}

function sendSse(res: Response, eventName: string, data: unknown) {
  if (res.writableEnded || res.destroyed) return;
  try {
    res.write(`event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`);
  } catch {
    // client disconnected; keep upstream work running for session recovery
  }
}

function upsertAssistantPart(assistantMsg: ChatMessage, part: OpenCodeToolPart) {
  const existing = assistantMsg.parts || [];
  const idx = existing.findIndex((p) => p.id === part.id);
  if (idx >= 0) {
    existing[idx] = part;
    assistantMsg.parts = [...existing];
  } else {
    assistantMsg.parts = [...existing, part];
  }
}

// Streaming splitter for <think>...</think> / <thought>...</thought> blocks inside delta.content
class ThinkTagStreamSplitter {
  private buffer = '';
  private insideThink = false;

  push(chunk: string): { thinking: string; text: string } {
    this.buffer += chunk;
    let thinking = '';
    let text = '';

    while (this.buffer.length > 0) {
      if (this.insideThink) {
        const closeThink = this.buffer.search(/<\/think>|<\/thought>/i);
        if (closeThink >= 0) {
          const match = this.buffer.match(/<\/think>|<\/thought>/i)!;
          thinking += this.buffer.slice(0, closeThink);
          this.buffer = this.buffer.slice(closeThink + match[0].length);
          this.insideThink = false;
        } else {
          // Hold back potential partial closing tag
          const partialIdx = this.buffer.lastIndexOf('<');
          if (partialIdx >= 0 && this.buffer.length - partialIdx < 12) {
            thinking += this.buffer.slice(0, partialIdx);
            this.buffer = this.buffer.slice(partialIdx);
          } else {
            thinking += this.buffer;
            this.buffer = '';
          }
          break;
        }
      } else {
        const openMatch = this.buffer.match(/<think>|<thought>/i);
        if (openMatch && typeof openMatch.index === 'number') {
          text += this.buffer.slice(0, openMatch.index);
          this.buffer = this.buffer.slice(openMatch.index + openMatch[0].length);
          this.insideThink = true;
        } else {
          const partialIdx = this.buffer.lastIndexOf('<');
          if (partialIdx >= 0 && this.buffer.length - partialIdx < 10) {
            text += this.buffer.slice(0, partialIdx);
            this.buffer = this.buffer.slice(partialIdx);
          } else {
            text += this.buffer;
            this.buffer = '';
          }
          break;
        }
      }
    }

    return { thinking, text };
  }

  flush(): { thinking: string; text: string } {
    const out = this.insideThink ? { thinking: this.buffer, text: '' } : { thinking: '', text: this.buffer };
    this.buffer = '';
    return out;
  }
}

// Handle direct local slash commands inside chat/console
async function tryHandleLocalWorkspaceCommand(
  userText: string,
  session: OpenCodeSession,
  res: Response,
  assistantMsg: ChatMessage,
  signal?: AbortSignal,
): Promise<boolean> {
  const trimmed = userText.trim();
  const cmdMatch = trimmed.match(/^\/(help|status|tools|apps|read|ls|grep|bash|shared|git|diag|compact|summarize|clear|connect|copy|debug|diff|editor|exit|export|fork|new|init|models|sessions|undo|redo|share)\b\s*(.*)$/is);
  if (!cmdMatch) return false;

  const cmd = cmdMatch[1].toLowerCase();
  const arg = cmdMatch[2].trim();

  if (cmd === 'help') {
    const reply = [
      '### أوامر OpenCode (واجهة مداد الرحمن)',
      '- `/compact` — ضغط/تلخيص سياق الجلسة',
      '- `/connect [url]` — عرض/تأكيد اتصال مزود OpenCode المحلي',
      '- `/copy` — نسخ نص المحادثة الحالية',
      '- `/debug` — عرض معلومات التشخيص',
      '- `/diff` — عرض فروقات Git',
      '- `/editor` — فتح/إرشاد المحرر',
      '- `/exit` — إنهاء الجلسة الحالية (مسح محلي)',
      '- `/export` — تصدير نص المحادثة',
      '- `/fork` — تفريع الجلسة إلى جلسة جديدة',
      '- `/new` — بدء جلسة جديدة',
      '- `/init` — تهيئة سياق المشروع',
      '- `/models` — عرض النماذج المتاحة',
      '- `/sessions` — عرض الجلسات',
      '- `/status` — حالة الخادم والنموذج والأدوات',
      '- `/tools` — كتالوج الأدوات المدمجة',
      '- `/apps` — التطبيقات المتصلة',
      '- `/read <path>` — قراءة ملف',
      '- `/ls <path>` — عرض محتويات مجلد',
      '- `/grep <pattern>` — بحث نصي',
      '- `/bash <command>` — تنفيذ أمر طرفية',
      '- `/git <args>` — تنفيذ أمر Git',
      '- `/diag [tsc]` — فحص TypeScript/تشخيص',
      '- `/shared [message]` — المساحة المشتركة',
      '- `/clear` — مسح رسائل الجلسة الحالية',
    ].join('\n');
    assistantMsg.content = reply;
    sendSse(res, 'text', { type: 'text', text: reply });
    return true;
  }

  if (cmd === 'connect') {
    const target = (arg || runtimeState.settings.serverUrl || `http://${runtimeState.localServeHost}:${runtimeState.localServePort}`).trim();
    try {
      const parsed = validateServerUrl(target, true);
      const result = await connectLocalOpenCodeServer(parsed.origin);
      const reply = result.connected
        ? `تم الاتصال بمزوّد/خادم OpenCode: \`${result.serverUrl}\` (mode: ${result.mode}${typeof result.modelsCount === 'number' ? `, models: ${result.modelsCount}` : ''}).`
        : `تعذر الاتصال بـ \`${parsed.origin}\`: ${result.error || 'خطأ غير معروف'}`;
      assistantMsg.content = reply;
      sendSse(res, 'text', { type: 'text', text: reply });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'عنوان خادم غير صالح.';
      assistantMsg.content = `فشل /connect: ${msg}`;
      sendSse(res, 'text', { type: 'text', text: assistantMsg.content });
    }
    return true;
  }

  if (cmd === 'copy' || cmd === 'export') {
    const transcript = session.messages
      .map((m) => {
        const head = `## ${m.role.toUpperCase()}${m.model ? ` (${m.model})` : ''}`;
        const body = (m.content || '').trim() || (m.thinking ? `[thinking]\n${m.thinking}` : '');
        return `${head}\n${body}`;
      })
      .join('\n\n---\n\n');
    const header = cmd === 'export' ? '# Exported Session Transcript' : '# Session Transcript (Copy)';
    const reply = `${header}\n\n- Session: \`${session.id}\`\n- Model: \`${session.model}\`\n- Agent: \`${session.agent}\`\n- Messages: ${session.messages.length}\n\n---\n\n${transcript || '_(empty)_'}`;
    assistantMsg.content = reply;
    sendSse(res, 'text', { type: 'text', text: reply });
    return true;
  }

  if (cmd === 'debug') {
    const snap = getStatusSnapshot();
    const remoteId = remoteSessionMap.get(session.id);
    const pendingQs = Array.from(runtimeState.questions.values()).filter((q) => q.status === 'pending').length;
    const reply = [
      '### Debug Info',
      `- app port: ${snap.port}`,
      `- mode: ${snap.mode}`,
      `- local server: ${snap.localServerUrl} (alive=${snap.localServeAlive})`,
      `- configured server: ${snap.configuredServerUrl}`,
      `- selected model: ${snap.settings.selectedModel}`,
      `- agent: ${snap.settings.agent}`,
      `- sessions: ${snap.sessionsCount}`,
      `- local session: ${session.id}`,
      `- remote session: ${remoteId || '(none)'}`,
      `- pending permissions: ${snap.pendingPermissionsCount}`,
      `- pending questions: ${pendingQs}`,
      `- tools: ${getExpandedToolsCatalog().length}`,
      `- models count/source: ${snap.modelsCount}/${snap.modelsSource}`,
      `- gemini disabled: ${String(snap.geminiDisabled)}`,
    ].join('\n');
    assistantMsg.content = reply;
    sendSse(res, 'text', { type: 'text', text: reply });
    return true;
  }

  if (cmd === 'diff') {
    const part = await executeWorkspaceTool('git', { action: 'diff', args: arg || '' }, { sessionId: session.id, signal });
    upsertAssistantPart(assistantMsg, part);
    sendSse(res, 'event', { type: 'event', part, todos: session.todos });
    const body = part.output || '(no diff)';
    const reply = part.status === 'error' ? `**تعذر عرض diff:** ${body}` : `### Diff\n\`\`\`diff\n${body}\n\`\`\``;
    assistantMsg.content = reply;
    sendSse(res, 'text', { type: 'text', text: reply });
    return true;
  }

  if (cmd === 'editor') {
    const target = arg || '.';
    const reply = [
      '### Editor',
      `المسار المطلوب: \`${target}\``,
      '',
      'هذه واجهة ويب داخل مداد الرحمن (وليس TUI). لفتح الملف في محررك المحلي استخدم:',
      `- VS Code: \`code ${target}\``,
      `- أو افتحه من مستكشف الملفات في مشروع: \`${PROJECT_ROOT}\``,
      '',
      'يمكنك أيضاً استخدام `/read ${target}` لعرض المحتوى هنا.',
    ].join('\n');
    assistantMsg.content = reply;
    sendSse(res, 'text', { type: 'text', text: reply });
    return true;
  }

  if (cmd === 'exit') {
    session.status = 'idle';
    session.updatedAt = new Date().toISOString();
    const reply = 'تم إنهاء الجلسة الحالية (Exit). استخدم /new لبدء جلسة جديدة أو أرسل رسالة للمتابعة في نفس الجلسة.';
    assistantMsg.content = reply;
    sendSse(res, 'text', { type: 'text', text: reply });
    return true;
  }

  if (cmd === 'fork') {
    const newId = `ses_${randomUUID().slice(0, 8)}`;
    const forked: OpenCodeSession = {
      ...session,
      id: newId,
      title: `${session.title} (fork)`,
      messages: session.messages.map((m) => ({ ...m, id: randomUUID() })),
      todos: [...(session.todos || [])],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      status: 'idle',
      lastError: undefined,
    };
    runtimeState.sessions.set(newId, forked);
    emitRuntimeEvent('session.created', `تم تفريع الجلسة إلى ${newId}`, newId, { forkedFrom: session.id });
    const reply = `تم تفريع الجلسة (Fork).\n- الجلسة الأصلية: \`${session.id}\`\n- الجلسة الجديدة: \`${newId}\`\n\nافتح جلسة جديدة من واجهة الجلسات أو أرسل رسالة مع sessionId الجديد.`;
    assistantMsg.content = reply;
    sendSse(res, 'text', { type: 'text', text: reply });
    return true;
  }

  if (cmd === 'new') {
    const newId = `ses_${randomUUID().slice(0, 8)}`;
    const fresh: OpenCodeSession = {
      id: newId,
      title: arg || 'جلسة OpenCode جديدة',
      agent: session.agent,
      model: session.model,
      status: 'idle',
      messages: [],
      todos: [],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    runtimeState.sessions.set(newId, fresh);
    emitRuntimeEvent('session.created', `تم إنشاء جلسة جديدة ${newId}`, newId, { source: 'slash_new' });
    const reply = `تم إنشاء جلسة جديدة: \`${newId}\` (${fresh.title}).`;
    assistantMsg.content = reply;
    sendSse(res, 'text', { type: 'text', text: reply });
    return true;
  }

  if (cmd === 'init') {
    const snap = getStatusSnapshot();
    const hasAgentsMd = fs.existsSync(path.join(PROJECT_ROOT, 'AGENTS.md'));
    const reply = [
      '### Init / Project Context',
      `- Project root: \`${PROJECT_ROOT}\``,
      `- AGENTS.md: ${hasAgentsMd ? 'موجود' : 'غير موجود'}`,
      `- OpenCode server: ${snap.localServerUrl} (${snap.mode})`,
      `- Model: ${snap.settings.selectedModel}`,
      `- Agent: ${snap.settings.agent}`,
      '',
      'تم تهيئة سياق الجلسة. استخدم /status أو /tools أو ابدأ بطلبك.',
    ].join('\n');
    assistantMsg.content = reply;
    sendSse(res, 'text', { type: 'text', text: reply });
    return true;
  }

  if (cmd === 'models') {
    const models = runtimeState.cachedModels.slice(0, 60);
    const lines = models.map((m) => `- \`${m.id}\` — ${m.name} (${m.provider})${m.reasoning ? ' [reasoning]' : ''}`);
    const reply = [`### Models (${runtimeState.cachedModels.length})`, ...lines, runtimeState.cachedModels.length > 60 ? `... و${runtimeState.cachedModels.length - 60} نموذج آخر` : ''].filter(Boolean).join('\n');
    assistantMsg.content = reply;
    sendSse(res, 'text', { type: 'text', text: reply });
    return true;
  }

  if (cmd === 'sessions') {
    const sessions = Array.from(runtimeState.sessions.values()).sort((a,b)=> new Date(b.updatedAt).getTime()-new Date(a.updatedAt).getTime()).slice(0, 20);
    const lines = sessions.map((s) => `- \`${s.id}\` — ${s.title} (${s.messages.length} msgs, ${s.model})${s.id===session.id?' [current]':''}`);
    const reply = [`### Sessions (${runtimeState.sessions.size})`, ...lines].join('\n');
    assistantMsg.content = reply;
    sendSse(res, 'text', { type: 'text', text: reply });
    return true;
  }

  if (cmd === 'undo' || cmd === 'redo' || cmd === 'share') {
    const reply = `الأمر \`/${cmd}\` غير مدعوم بالكامل في واجهة الويب هذه بعد. البدائل: /export (تصدير)، /copy (نسخ النص)، /fork (تفريع)، /new (جلسة جديدة).`;
    assistantMsg.content = reply;
    sendSse(res, 'text', { type: 'text', text: reply });
    return true;
  }

  if (cmd === 'status') {
    const snap = getStatusSnapshot();
    const reply = [
      '### حالة الحاوية المحلية والخادم',
      `- **المنصة**: تعمل محلياً على المنفذ \`${snap.port}\``,
      `- **خادم OpenCode**: \`${snap.localServerUrl}\` (${snap.localServeAlive ? 'نشط' : 'متوقف'}) · الوضع: \`${snap.mode}\``,
      `- **النموذج المختار**: \`${session.model}\``,
      `- **الأدوات المتاحة**: ${getExpandedToolsCatalog().length} أداة مدمجة (Workspace + Web + Device Bridge + Apps + القرآن والسنة)`,
      `- **حظر نماذج Gemini**: مفعّل بصرامة`,
      `- **عدد النماذج المتاحة**: ${snap.modelsCount}`,
      `- **رسائل الجلسة الحالية**: ${session.messages.length}`,
    ].join('\n');
    assistantMsg.content = reply;
    sendSse(res, 'text', { type: 'text', text: reply });
    return true;
  }

  if (cmd === 'tools') {
    const cat = getExpandedToolsCatalog();
    const reply = [
      `### قائمة الأدوات المدمجة (${cat.length} أداة)`,
      ...cat.map((t) => `- \`${t.name}\` (${t.category}) — ${t.titleAr}${t.requiresPermission ? ' 🔒' : ''}`),
    ].join('\n');
    assistantMsg.content = reply;
    sendSse(res, 'text', { type: 'text', text: reply });
    return true;
  }

  if (cmd === 'clear') {
    const before = session.messages.length;
    session.messages = [];
    session.status = 'idle';
    session.updatedAt = new Date().toISOString();
    session.lastError = undefined;
    const reply = `تم مسح سياق الجلسة المحلية (${before} رسالة). يمكنك المتابعة برسالة جديدة.`;
    assistantMsg.content = reply;
    sendSse(res, 'text', { type: 'text', text: reply });
    return true;
  }

  if (cmd === 'compact' || cmd === 'summarize') {
    sendSse(res, 'step', { type: 'step', step: 1, label: 'ضغط السياق (Compaction)...' });
    emitRuntimeEvent('stream.step', 'بدء ضغط سياق الجلسة', session.id);

    const serveBase = validateServerUrl(
      runtimeState.settings.serverUrl || `http://${runtimeState.localServeHost}:${runtimeState.localServePort}`,
      true,
    ).origin;
    const remoteSessionId = remoteSessionMap.get(session.id);
    let remoteCompacted = false;
    let remoteDetail = '';

    if (remoteSessionId) {
      const candidates = [
        { url: `${serveBase}/session/${encodeURIComponent(remoteSessionId)}/summarize`, method: 'POST', body: {} },
        { url: `${serveBase}/api/session/${encodeURIComponent(remoteSessionId)}/summarize`, method: 'POST', body: {} },
        { url: `${serveBase}/session/${encodeURIComponent(remoteSessionId)}/compact`, method: 'POST', body: {} },
        { url: `${serveBase}/session/${encodeURIComponent(remoteSessionId)}/command`, method: 'POST', body: { command: 'compact', arguments: arg || '' } },
        { url: `${serveBase}/session/${encodeURIComponent(remoteSessionId)}/message`, method: 'POST', body: { parts: [{ type: 'text', text: '/compact' }] } },
      ];
      for (const c of candidates) {
        try {
          const r = await fetch(c.url, {
            method: c.method,
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(c.body),
            signal: signal || AbortSignal.timeout(30000),
          });
          if (r.ok) {
            remoteCompacted = true;
            remoteDetail = `${c.method} ${new URL(c.url).pathname}`;
            break;
          }
        } catch {
          // try next
        }
      }
    }

    const before = session.messages.length;
    const keepTail = 6;
    let localCompacted = false;
    if (session.messages.length > keepTail) {
      const old = session.messages.slice(0, -keepTail);
      const tail = session.messages.slice(-keepTail);
      const summaryLines = old.slice(-20).map((m) => {
        const text = (m.content || '').replace(/\s+/g, ' ').trim().slice(0, 180);
        return `- ${m.role}: ${text}${(m.content || '').length > 180 ? '…' : ''}`;
      });
      const summaryMsg: ChatMessage = {
        id: randomUUID(),
        role: 'system',
        content: [
          '[ملخص سياق مضغوط تلقائياً / Compaction]',
          `تم ضغط ${old.length} رسالة سابقة للحفاظ على السياق.`,
          ...summaryLines.slice(-12),
        ].join('\n'),
        model: session.model,
        agent: session.agent,
        createdAt: new Date().toISOString(),
      };
      session.messages = [summaryMsg, ...tail];
      session.updatedAt = new Date().toISOString();
      localCompacted = true;
    }

    const reply = [
      '### تم تنفيذ الضغط (Compaction)',
      `- الرسائل قبل الضغط: ${before}`,
      `- الرسائل بعد الضغط: ${session.messages.length}`,
      `- ضغط محلي: ${localCompacted ? 'نعم' : 'لا حاجة (السياق صغير)'}`,
      remoteSessionId
        ? `- ضغط جلسة OpenCode البعيدة (${remoteSessionId}): ${remoteCompacted ? `تم (${remoteDetail})` : 'تعذر استدعاء endpoint الضغط البعيد، تم الاكتفاء بالضغط المحلي'}`
        : '- جلسة OpenCode البعيدة: غير مرتبطة حالياً (تم الضغط المحلي فقط).',
      '',
      'يمكنك متابعة المحادثة من آخر السياق المضغوط.',
    ].join('\n');
    assistantMsg.content = reply;
    sendSse(res, 'text', { type: 'text', text: reply });
    return true;
  }

  const toolMap: Record<string, string> = {
    read: 'read',
    ls: 'list_dir',
    grep: 'grep',
    bash: 'bash',
    shared: 'shared_space',
    git: 'git',
    diag: 'diagnostics',
    apps: 'app_list_connections',
  };

  const tool = toolMap[cmd];
  if (!tool) return false;
  const input: Record<string, unknown> =
    cmd === 'read' || cmd === 'ls'
      ? { path: arg || '.' }
      : cmd === 'grep'
      ? { pattern: arg || 'opencode', path: '.' }
      : cmd === 'bash'
      ? { command: arg }
      : cmd === 'git'
      ? { action: arg || 'status' }
      : cmd === 'shared'
      ? { action: arg ? 'post' : 'read', content: arg }
      : {};

  const part = await executeWorkspaceTool(tool, input, {
    sessionId: session.id,
    signal,
    onPartUpdate: (updatedPart) => {
      upsertAssistantPart(assistantMsg, updatedPart);
      sendSse(res, 'event', { type: 'event', part: updatedPart, todos: session.todos });
    },
    onEmitPermission: (perm) => {
      sendSse(res, 'permission', { type: 'permission', permission: perm });
    },
    onEmitDeviceCall: (call) => {
      sendSse(res, 'device_call', { type: 'device_call', call });
    },
  });

  upsertAssistantPart(assistantMsg, part);
  sendSse(res, 'event', { type: 'event', part, todos: session.todos });

  const reply =
    part.status === 'error'
      ? `**تعذر التنفيذ:** ${part.output}`
      : `\`\`\`\n${part.output || ''}\n\`\`\``;
  assistantMsg.content = reply;
  sendSse(res, 'text', { type: 'text', text: reply });
  return true;
}

// --- Active Stream Bindings & Midad MCP Server Bridge for `opencode serve` ---
interface ActiveStreamBinding {
  id: string;
  session: OpenCodeSession;
  res: Response;
  assistantMsg: ChatMessage;
  signal: AbortSignal;
  createdAt: number;
  isRealExternalServe: boolean;
}

const activeStreamBindings = new Map<string, ActiveStreamBinding>();

function getMostRecentActiveStream(): ActiveStreamBinding | undefined {
  let latest: ActiveStreamBinding | undefined;
  for (const b of activeStreamBindings.values()) {
    if (!b.res.writableEnded && !b.signal.aborted) {
      if (!latest || b.createdAt > latest.createdAt) latest = b;
    }
  }
  return latest;
}

const CLI_NATIVE_TOOL_NAMES = new Set([
  'read',
  'write',
  'edit',
  'bash',
  'glob',
  'grep',
  'list_dir',
  'todoread',
]);

function getMcpExposedToolsCatalog() {
  return getExpandedToolsCatalog().filter((t) => !CLI_NATIVE_TOOL_NAMES.has(t.name));
}

let lastKnownAppPort = Number(process.env.PORT || 3000);
let mcpRegistrationTimer: ReturnType<typeof setInterval> | null = null;

export function startMidadMcpRegistrationLoop(appPort: number): void {
  lastKnownAppPort = appPort;
  if (mcpRegistrationTimer) return;
  const tick = async () => {
    try {
      // Keep checking forever: OpenCode can drop runtime-registered MCP servers
      // (e.g. after transport idle/reload). Re-register whenever missing so every
      // session keeps access to the platform tools.
      await ensureMidadMcpRegistered(lastKnownAppPort);
    } catch {
      // keep retrying silently
    }
  };
  void tick();
  mcpRegistrationTimer = setInterval(tick, 15_000);
  mcpRegistrationTimer.unref?.();
}

export function stopMidadMcpRegistrationLoop(): void {
  if (mcpRegistrationTimer) {
    clearInterval(mcpRegistrationTimer);
    mcpRegistrationTimer = null;
  }
}

export async function ensureMidadMcpRegistered(
  appPort: number,
): Promise<{ registered: boolean; error?: string; transient?: boolean }> {
  lastKnownAppPort = appPort;
  const isRealServe = runtimeState.mode === 'external-serve' || runtimeState.mode === 'managed-serve';
  if (!isRealServe) {
    return { registered: false };
  }

  let serveBase: string;
  try {
    serveBase = validateServerUrl(
      runtimeState.settings.serverUrl || `http://${runtimeState.localServeHost}:${runtimeState.localServePort}`,
      true,
    ).origin;
  } catch (err) {
    return { registered: false, error: err instanceof Error ? err.message : 'Invalid serve URL' };
  }

  // Probe the MCP registry first. If the endpoint itself is unhealthy (HTTP 499/5xx or timeout),
  // do NOT attempt registration: posting into a broken registry only produces noisy failures.
  try {
    const probe = await fetch(`${serveBase}/mcp`, { signal: AbortSignal.timeout(6000) });
    if (!probe.ok) {
      return { registered: false, error: `MCP endpoint returned HTTP ${probe.status}`, transient: true };
    }
    const registry = (await probe.json().catch(() => null)) as Record<string, { status?: string }> | null;
    const entry = registry?.midad_tools;
    if (entry && (entry.status === 'connected' || entry.status === 'ready')) {
      return { registered: true };
    }
  } catch {
    return { registered: false, error: 'MCP endpoint unavailable', transient: true };
  }

  try {
    const mcpUrl = `http://127.0.0.1:${appPort}/api/opencode/mcp`;
    const resp = await fetch(`${serveBase}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'midad_tools',
        config: {
          type: 'remote',
          url: mcpUrl,
          enabled: true,
          oauth: false,
          timeout: 120000,
        },
      }),
      signal: AbortSignal.timeout(12000),
    });
    if (!resp.ok) {
      const txt = await resp.text().catch(() => '');
      return { registered: false, error: `HTTP ${resp.status}: ${txt}`.trim(), transient: resp.status >= 500 || resp.status === 499 };
    }
    emitRuntimeEvent(
      'opencode.mcp_registered',
      `تم ربط ${getMcpExposedToolsCatalog().length} أداة إضافية (الجهاز + التطبيقات + القرآن والسنة) بخادم OpenCode عبر MCP`,
    );
    return { registered: true };
  } catch (err) {
    return { registered: false, error: err instanceof Error ? err.message : 'Failed to register MCP', transient: true };
  }
}

export async function handleMidadMcpRequest(req: Request, res: Response): Promise<void> {
  if (req.method === 'DELETE') {
    res.status(204).end();
    return;
  }
  if (req.method === 'GET') {
    res.status(405).json({ jsonrpc: '2.0', error: { code: -32000, message: 'Method not allowed; use POST for JSON-RPC.' } });
    return;
  }

  const body = (req.body || {}) as {
    jsonrpc?: string;
    id?: string | number | null;
    method?: string;
    params?: Record<string, any>;
  };
  const rpcId = body.id ?? null;
  const method = String(body.method || '');

  if (method === 'initialize') {
    res.json({
      jsonrpc: '2.0',
      id: rpcId,
      result: {
        protocolVersion: '2024-11-05',
        capabilities: {
          tools: { listChanged: false },
        },
        serverInfo: {
          name: 'midad_tools',
          version: '1.0.0',
        },
      },
    });
    return;
  }

  if (method === 'notifications/initialized' || method.startsWith('notifications/')) {
    res.status(202).end();
    return;
  }

  if (method === 'ping') {
    res.json({ jsonrpc: '2.0', id: rpcId, result: {} });
    return;
  }

  if (method === 'tools/list') {
    const tools = getMcpExposedToolsCatalog().map((t) => ({
      name: t.name,
      description: `${t.titleAr} — ${t.description}`,
      inputSchema: t.parameters,
    }));
    res.json({ jsonrpc: '2.0', id: rpcId, result: { tools } });
    return;
  }

  if (method === 'tools/call') {
    const toolName = String(body.params?.name || '').trim();
    const args =
      body.params?.arguments && typeof body.params.arguments === 'object'
        ? (body.params.arguments as Record<string, unknown>)
        : {};

    const active = getMostRecentActiveStream();
    const fallbackSession = active?.session || createOrGetSession();

    try {
      const part = await executeExpandedOpenCodeTool(toolName, args, {
        sessionId: fallbackSession.id,
        selectedModel: fallbackSession.model || runtimeState.settings.selectedModel,
        requireToolApproval: runtimeState.settings.requireToolApproval,
        permissionsMap: runtimeState.permissions,
        sessionTodos: fallbackSession.todos,
        onTodosUpdated: (nextTodos) => {
          fallbackSession.todos = nextTodos;
          fallbackSession.updatedAt = new Date().toISOString();
        },
        readSharedBoardFn: readSharedBoard,
        addSharedMessageFn: addSharedMessage,
        emitEvent: emitRuntimeEvent,
        onPartUpdate: (updatedPart) => {
          if (active && !active.res.writableEnded && !active.isRealExternalServe) {
            upsertAssistantPart(active.assistantMsg, updatedPart);
            sendSse(active.res, 'event', { type: 'event', part: updatedPart, todos: fallbackSession.todos });
          }
        },
        onEmitPermission: (perm) => {
          if (active && !active.res.writableEnded) {
            sendSse(active.res, 'permission', { type: 'permission', permission: perm });
          }
        },
        onEmitDeviceCall: (devCall) => {
          if (active && !active.res.writableEnded) {
            sendSse(active.res, 'device_call', { type: 'device_call', call: devCall });
          }
        },
        onWebSources: (srcs) => {
          if (active && !active.res.writableEnded) {
            const existingUrls = new Set((active.assistantMsg.sources || []).map((s) => s.url));
            const added = srcs.filter((s) => !existingUrls.has(s.url));
            if (added.length > 0) {
              active.assistantMsg.sources = [...(active.assistantMsg.sources || []), ...added];
              sendSse(active.res, 'sources', { type: 'sources', sources: active.assistantMsg.sources });
            }
          }
        },
        signal: active?.signal,
      });

      res.json({
        jsonrpc: '2.0',
        id: rpcId,
        result: {
          content: [{ type: 'text', text: part.output || 'تم التنفيذ.' }],
          isError: part.status === 'error',
        },
      });
    } catch (err) {
      res.json({
        jsonrpc: '2.0',
        id: rpcId,
        result: {
          content: [{ type: 'text', text: err instanceof Error ? err.message : 'فشل تنفيذ الأداة.' }],
          isError: true,
        },
      });
    }
    return;
  }

  res.json({
    jsonrpc: '2.0',
    id: rpcId,
    error: { code: -32601, message: `Unsupported MCP method: ${method}` },
  });
}

const SUBAGENT_TOOL_HINT = /\b(task|agent|subagent|sub-agent)\b/i;

function extractSubagentType(tool: string, state: any): string | undefined {
  if (!state) return undefined;
  const input = state.input || {};
  const meta = state.metadata || {};
  const explicit =
    input.subagent_type ||
    input.subagentType ||
    input.subagent ||
    input.agent ||
    input.agent_type ||
    meta.subagent_type ||
    meta.subagent ||
    meta.agent;
  if (typeof explicit === 'string' && explicit.trim()) return explicit.trim();
  if (SUBAGENT_TOOL_HINT.test(tool)) {
    const title = String(state.title || '').toLowerCase();
    for (const role of ['explore', 'general', 'plan', 'build']) {
      if (title.includes(role)) return role;
    }
    if (typeof input.description === 'string') {
      for (const role of ['explore', 'general', 'plan', 'build']) {
        if (String(input.description).toLowerCase().includes(role)) return role;
      }
    }
  }
  return undefined;
}

function extractSubagentSessionId(state: any): string | undefined {
  if (!state) return undefined;
  const meta = state.metadata || {};
  const direct =
    meta.sessionId ||
    meta.sessionID ||
    meta.childSessionId ||
    meta.child_session_id ||
    meta.taskId ||
    meta.task_id;
  if (typeof direct === 'string' && direct.trim()) return direct.trim();
  const output = typeof state.output === 'string' ? state.output : '';
  const match = output.match(/(?:session|task|child)[_-]?id["'\s:=]+([a-zA-Z0-9_-]{6,})/i);
  return match ? match[1] : undefined;
}

// A remote OpenCode session is only "busy" while its latest assistant turn has
// not been marked complete. Aborting a healthy (idle) session before sending a
// new prompt races with that prompt and surfaces upstream as an opaque
// "Aborted" error, so we only clear a genuinely running/stuck turn.
async function isRemoteSessionBusy(serveBase: string, remoteSessionId: string): Promise<boolean> {
  try {
    const resp = await fetch(`${serveBase}/session/${encodeURIComponent(remoteSessionId)}/message`, {
      signal: AbortSignal.timeout(4000),
    });
    if (!resp.ok) return false;
    const messages = (await resp.json()) as Array<{ info?: { role?: string; time?: { completed?: number } } }>;
    if (!Array.isArray(messages) || messages.length === 0) return false;
    for (let i = messages.length - 1; i >= 0; i--) {
      const info = messages[i]?.info;
      if (info?.role === 'assistant') {
        return !info?.time?.completed;
      }
    }
    return false;
  } catch {
    return false;
  }
}

// Primary SSE Stream handler for both Midad Al Rahman Chat and OpenCode Console
export async function handleOpenCodeStream(
  payload: {
    sessionId?: string;
    agent?: AgentRole;
    model?: string;
    messages: Array<{ role: 'user' | 'assistant' | 'system'; content: string }>;
    enableWebSearch?: boolean;
    enableDeepThinking?: boolean;
    enableTools?: boolean;
  },
  res: Response,
  _req?: Request,
) {
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();
  // No inactivity/response timeout: the turn stays open until it completes or
  // the client explicitly aborts, no matter how long the model takes.
  res.setTimeout?.(0);

  const abortController = new AbortController();
  const heartbeat = setInterval(() => {
    if (res.writableEnded) {
      clearInterval(heartbeat);
      return;
    }
    try {
      // Send a real SSE event (not only a comment) so reverse proxies and
      // mobile networks keep the long-running stream alive during slow steps.
      res.write(`event: ping\ndata: {"type":"ping","ts":${Date.now()}}\n\n`);
    } catch {
      // ignore write errors; connection likely closed
    }
  }, 10000);

  // Do not abort upstream work on client disconnect.
  // The client may lose the SSE connection transiently ("failed to fetch") and recover via session polling.
  res.on('close', () => {
    clearInterval(heartbeat);
  });

  let selectedModel: string;
  try {
    selectedModel = assertNonGeminiModel(payload.model || runtimeState.settings.selectedModel);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'نموذج غير مسموح.';
    sendSse(res, 'error', { type: 'error', status: 400, message });
    res.end();
    return;
  }

  runtimeState.settings.selectedModel = selectedModel;
  if (payload.agent) runtimeState.settings.agent = payload.agent;
  persistSettings();

  const session = createOrGetSession(payload.sessionId, payload.agent, selectedModel);
  session.status = 'streaming';
  session.updatedAt = new Date().toISOString();

  const lastUserMsg = [...(payload.messages || [])].reverse().find((m) => m.role === 'user');
  if (lastUserMsg) {
    session.messages.push({
      id: randomUUID(),
      role: 'user',
      content: lastUserMsg.content,
      model: selectedModel,
      agent: session.agent,
      createdAt: new Date().toISOString(),
    });
    if (session.messages.length === 1) {
      session.title = lastUserMsg.content.slice(0, 48);
    }
  }

  const assistantMsg: ChatMessage = {
    id: randomUUID(),
    role: 'assistant',
    content: '',
    thinking: '',
    model: selectedModel,
    agent: session.agent,
    parts: [],
    sources: [],
    createdAt: new Date().toISOString(),
  };
  session.messages.push(assistantMsg);
  session.lastError = undefined;

  const isLocalServeReady = runtimeState.mode === 'external-serve' || runtimeState.mode === 'managed-serve';

  const streamBindingId = `stream_${randomUUID().slice(0, 8)}`;
  activeStreamBindings.set(streamBindingId, {
    id: streamBindingId,
    session,
    res,
    assistantMsg,
    signal: abortController.signal,
    createdAt: Date.now(),
    isRealExternalServe: isLocalServeReady,
  });

  sendSse(res, 'meta', {
    type: 'meta',
    sessionId: session.id,
    serverUrl: runtimeState.settings.serverUrl,
    mode: runtimeState.mode,
    agent: session.agent,
    model: selectedModel,
  });
  sendSse(res, 'step', { type: 'step', step: 0, label: 'Thought: أفهم طلبك وأحلل المطلوب...' });

  emitRuntimeEvent('stream.started', `بدء البث عبر النموذج ${selectedModel}`, session.id);

  try {
    // 1. Direct workspace slash commands
    if (
      lastUserMsg &&
      (await tryHandleLocalWorkspaceCommand(lastUserMsg.content, session, res, assistantMsg, abortController.signal))
    ) {
      session.status = 'idle';
      session.updatedAt = new Date().toISOString();
      sendSse(res, 'done', { type: 'done', sessionId: session.id, message: assistantMsg, todos: session.todos });
      res.end();
      return;
    }

    const connectedApps = listConnectedApps();
    const appsHint =
      connectedApps.length > 0
        ? `التطبيقات المتصلة المتاحة للمستخدم (${connectedApps.length}): ${connectedApps
            .map((a) => `[id=${a.id}, name="${a.name}", category=${a.category}, enabled=${a.enabled}]`)
            .join(' | ')}.`
        : 'لا توجد تطبيقات خارجية مسجلة حالياً في سجل التطبيقات (يمكن استدعاء app_list_connections للتحقق).';

    const toolsEnabled = payload.enableTools !== false;
    const webSearchEnabled = Boolean(payload.enableWebSearch);
    const totalToolsCount = getExpandedToolsCatalog().length;

    const lastUserText = [...(payload.messages || [])].reverse().find((m: any) => m?.role === 'user')?.content || '';
    const userWantsArabic = /[\u0600-\u06FF]/.test(String(lastUserText));
    const systemPrompt = [
      `أنت وكيل «مداد الرحمن» المتقدم في بيئة OpenCode المحلية (الوكيل: ${session.agent} | النموذج: ${selectedModel}).`,
      `أجب باللغة العربية الفصحى الواضحة وبأسلوب هندسي احترافي.`,
      payload.enableDeepThinking
        ? 'فعّل التفكير التحليلي العميق واشرح خطوات التحقق والمنطق قبل النتيجة النهائية.'
        : '',
      userWantsArabic
        ? 'قاعدة لغوية ثابتة وملزمة (أولوية عليا): لغة المستخدم عربية. يجب أن يكون كل مخرجاتك بالعربية الفصحى الواضحة فقط، ويشمل ذلك التفكير العميق والاستدلال الداخلي وخطوات التحليل والتخطيط وملخصات الأدوات والأحداث والحالات ورسائل التقدم والملاحظات. ممنوع كتابة التفكير أو التحليل بالإنجليزية في السياق العربي. الاستثناء الحرفي فقط لأسماء الملفات/المسارات/الأوامر/المعرفات/رموز الكود كما هي.'
        : '',
      toolsEnabled
        ? `لديك وصول فعلي ومباشر إلى ${totalToolsCount} أداة مدمجة (بما في ذلك أدوات midad_tools عبر MCP): قراءة/تعديل/بحث ملفات المشروع، git، diagnostics (tsc)، طرفية bash، فحص موارد النظام system_metrics، المساحة المشتركة shared_space، البحث في الويب وجلب الروابط، أدوات القرآن الكريم والسنة النبوية، أدوات الوصول لجهاز المستخدم (device_system_info, device_clipboard, device_location, device_notify, device_pick_files, device_download_file, device_capture_snapshot, device_open_url)، وأدوات التطبيقات المتصلة وMCP (app_list_connections, app_http_call, app_mcp_call, app_launch). استخدم الأدوات الفعلية ولا تخمّن محتوى الملفات أو الجهاز أبداً.`
        : '',
      appsHint,
    ]
      .filter(Boolean)
      .join(' ');

    const serveBase = validateServerUrl(
      runtimeState.settings.serverUrl || `http://${runtimeState.localServeHost}:${runtimeState.localServePort}`,
      true,
    ).origin;

    await ensureLocalOpenCodeServeReady(serveBase);

    // 2. Connect strictly to local `opencode serve` on 127.0.0.1:4096 via /session + /event SSE + /session/:id/message
    let remoteSessionId = remoteSessionMap.get(session.id);
    if (remoteSessionId) {
      // Ensure mapped remote session still exists (stale after serve restart => fetch failed/404).
      const probe = await fetch(`${serveBase}/session/${encodeURIComponent(remoteSessionId)}`, { signal: AbortSignal.timeout(5000) }).catch(() => null);
      if (!probe || !probe.ok) {
        remoteSessionMap.delete(session.id);
        remoteSessionId = undefined;
      } else if (await isRemoteSessionBusy(serveBase, remoteSessionId)) {
        // Only clear a genuinely running/stuck turn. Blindly aborting an idle
        // reused session cancels the prompt we are about to send and surfaces
        // upstream as an opaque "Aborted" error.
        await fetch(`${serveBase}/session/${encodeURIComponent(remoteSessionId)}/abort`, { method: 'POST', signal: AbortSignal.timeout(3000) }).catch(() => null);
        await new Promise((r) => setTimeout(r, 400));
      }
    }
      if (!remoteSessionId) {
        const alwaysRules = listAlwaysRules();
        const sessionPermissionRules: Array<{ permission: string; pattern: string; action: 'ask' | 'allow' | 'deny' }> =
          runtimeState.settings.requireToolApproval
            ? [
                { permission: 'bash', pattern: '*', action: 'ask' },
                { permission: 'edit', pattern: '*', action: 'ask' },
                { permission: 'external_directory', pattern: '*', action: 'ask' },
                { permission: 'webfetch', pattern: '*', action: 'ask' },
                ...alwaysRules.map((r) => ({
                  permission: r.tool === 'write' || r.tool === 'multi_edit' ? 'edit' : r.tool,
                  pattern: r.scopePattern || '*',
                  action: 'allow' as const,
                })),
              ]
            : [
                { permission: 'bash', pattern: '*', action: 'allow' },
                { permission: 'edit', pattern: '*', action: 'allow' },
                { permission: 'webfetch', pattern: '*', action: 'allow' },
              ];

        const createdResp = await fetch(`${serveBase}/session`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            title: session.title,
            permission: sessionPermissionRules,
          }),
          signal: abortController.signal,
        }).catch(() => null);

        if (createdResp && createdResp.ok) {
          const remoteSession = (await createdResp.json()) as { id: string };
          remoteSessionId = remoteSession.id;
          remoteSessionMap.set(session.id, remoteSessionId);
        }
      }

      if (remoteSessionId) {
        const targetMessageUrl = `${serveBase}/session/${remoteSessionId}/message`;
        const matchedModelInfo = runtimeState.cachedModels.find((m) => m.id === selectedModel);
        // OpenCode addresses models as `provider/model`. When the selected id is
        // already namespaced, trust the prefix as the provider; otherwise use the
        // provider reported for that model, defaulting to "opencode". Sending the
        // full "provider/model" string as the modelID produced
        // `ProviderModelNotFoundError: orcarouter/deepseek/deepseek-v4-flash-free`.
        const slashIdx = selectedModel.indexOf('/');
        const providerID = slashIdx > 0 ? selectedModel.slice(0, slashIdx) : matchedModelInfo?.provider || 'opencode';
        const modelID = slashIdx > 0 ? selectedModel.slice(slashIdx + 1) : selectedModel;


        // Subscribe to upstream SSE `/event` concurrently so tool calls, reasoning, deltas, and permissions appear LIVE
        const eventAbort = new AbortController();
        const upstreamPartsSeen = new Map<string, { textLen: number; thinkLen: number; type?: string; startedAt?: string; startedMs?: number }>();
        const userMessageIds = new Set<string>();
        const assistantMessageIds = new Set<string>();
        const relatedSessionIds = new Set<string>([remoteSessionId]);
        const textThinkSplitter = new ThinkTagStreamSplitter();
        let stepCounter = 0;

        // Deterministic completion: the /session/:id/message POST is not
        // guaranteed to resolve when the provider aborts (e.g. free-usage limit
        // or network reset). We therefore also terminate on the upstream
        // `session.error` / `session.idle` events so the SSE never hangs and the
        // browser never sees an opaque "fetch failed".
        const msgAbort = new AbortController();
        // Keep the message request tied to the client/stop abort signal.
        if (abortController.signal.aborted) msgAbort.abort();
        else abortController.signal.addEventListener('abort', () => { try { msgAbort.abort(); } catch {} }, { once: true });
        let settled = false;
        const friendlyUpstreamError = (raw: string): string => {
          const s = String(raw || '');
          if (/free usage limit|usage limit reached|subscribe to opencode go/i.test(s)) {
            return 'تم استهلاك الحد المجاني لنموذج OpenCode («big-pickle»). Free usage limit reached — اختر نموذجاً آخر متاحاً أو اشترك في OpenCode Go (https://opencode.ai/go) لمواصلة الاستخدام.';
          }
          if (/rate limit|too many requests|\b429\b/i.test(s)) {
            return 'تجاوز النموذج حدّ المعدل مؤقتاً (429). أعد المحاولة بعد لحظات أو اختر نموذجاً آخر.';
          }
          if (/fetch failed|econnreset|socket hang up|network|terminated/i.test(s)) {
            return 'انقطع الاتصال بالنموذج قبل اكتمال الرد. أعد المحاولة.';
          }
          if (/^aborted$|messageaborted/i.test(s.trim())) {
            return 'تم إيقاف الطلب قبل اكتماله. أعد المحاولة.';
          }
          if (/providermodelnotfound|model not found/i.test(s)) {
            return 'النموذج المحدد غير متاح على خادم OpenCode. اختر نموذجاً آخر من القائمة.';
          }
          return s || 'تعذّر إكمال الطلب عبر النموذج.';
        };
        const finalizeError = (raw: string, status = 502) => {
          if (settled) return;
          settled = true;
          const hadContent = Boolean((assistantMsg.content || '').trim() || (assistantMsg.thinking || '').trim());
          // A turn that failed with quota/usage/balance/abort (or produced nothing)
          // leaves the upstream session stuck. Drop the mapping so the next message
          // starts a FRESH remote session instead of re-sending into the poisoned
          // one and reproducing the same error forever.
          const poisoned = /quota|free usage|usage limit|balance|insufficient|rate[ _-]?limit|too many requests|aborted|all fibers|interrupted|not found|mehla|مهلة|حد الاستخدام|رصيد|انقط|توقف/i.test(String(raw || ''));
          if (!hadContent || poisoned) {
            remoteSessionMap.delete(session.id);
          }
          const msgText = friendlyUpstreamError(raw);
          session.status = 'error';
          session.lastError = msgText;
          assistantMsg.content = assistantMsg.content || msgText;
          emitRuntimeEvent('stream.error', msgText, session.id);
          try { sendSse(res, 'error', { type: 'error', status, message: msgText, model: selectedModel, serverUrl: serveBase }); } catch {}
          try { sendSse(res, 'done', { type: 'done', sessionId: session.id, message: assistantMsg, todos: session.todos, error: msgText }); } catch {}
          try { if (!res.writableEnded) res.end(); } catch {}
          try { msgAbort.abort(); } catch {}
          try { eventAbort.abort(); } catch {}
        };
        const finalizeSuccess = () => {
          if (settled) return;
          settled = true;
          try {
            const flushed = textThinkSplitter.flush();
            if (flushed.thinking) {
              assistantMsg.thinking = (assistantMsg.thinking || '') + flushed.thinking;
              sendSse(res, 'thinkingDelta', { type: 'thinkingDelta', text: flushed.thinking });
            }
            if (flushed.text) {
              assistantMsg.content += flushed.text;
              sendSse(res, 'text', { type: 'text', text: flushed.text });
            }
          } catch {}
          session.status = 'idle';
          session.updatedAt = new Date().toISOString();
          emitRuntimeEvent('stream.completed', `اكتملت الاستجابة عبر ${selectedModel}`, session.id);
          try { sendSse(res, 'done', { type: 'done', sessionId: session.id, message: assistantMsg, todos: session.todos }); } catch {}
          try { if (!res.writableEnded) res.end(); } catch {}
          try { msgAbort.abort(); } catch {}
          try { eventAbort.abort(); } catch {}
        };

        const toolStatusLabel = (tool: string, status: OpenCodeToolPart['status']): string => {
          const t = tool.toLowerCase();
          const phase = status === 'completed' ? 'اكتمل' : status === 'error' ? 'تعذر' : 'جارٍ';
          if (t.includes('task') || t.includes('agent') || t.includes('subagent')) return `${phase} تنفيذ مهمة فرعية (${tool})`;
          if (t.includes('bash') || t.includes('shell') || t.includes('terminal') || t.includes('command')) return `${phase} تنفيذ أمر (${tool})`;
          if (t.includes('grep') || t.includes('glob') || t.includes('search') || t.includes('list') || t.includes('read') || t.includes('ls')) return `${phase} الاستكشاف/البحث (${tool})`;
          if (t.includes('edit') || t.includes('write') || t.includes('patch') || t.includes('multiedit')) return `${phase} التعديل (${tool})`;
          if (t.includes('webfetch') || t.includes('websearch') || t.includes('fetch')) return `${phase} جلب معلومات (${tool})`;
          if (t.includes('todowrite') || t.includes('todoread') || t.includes('plan')) return `${phase} تحديث الخطة (${tool})`;
          return `${phase} استخدام الأداة (${tool})`;
        };

        const pumpUpstreamEvents = (async () => {
          let retryDelay = 500;
          while (!settled && !eventAbort.signal.aborted) {
            try {
              const evResp = await fetch(`${serveBase}/event`, {
                headers: { Accept: 'text/event-stream' },
                signal: eventAbort.signal,
              });
              if (!evResp.ok || !evResp.body) {
                await new Promise((r) => setTimeout(r, retryDelay));
                retryDelay = Math.min(retryDelay * 2, 5000);
                continue;
              }
              const reader = evResp.body.getReader();
              const decoder = new TextDecoder();
              let buf = '';
              while (true) {
              const { value, done } = await reader.read();
              if (done) break;
              buf += decoder.decode(value, { stream: true });
              const blocks = buf.split(/\r?\n\r?\n/);
              buf = blocks.pop() || '';
              for (const blk of blocks) {
                const lines = blk.split(/\r?\n/);
                let evType = 'message';
                const dataLines: string[] = [];
                for (const l of lines) {
                  if (l.startsWith('event:')) evType = l.slice(6).trim();
                  else if (l.startsWith('data:')) dataLines.push(l.slice(5).trim());
                }
                if (dataLines.length === 0) continue;
                try {
                  const ev = JSON.parse(dataLines.join('\n')) as {
                    type?: string;
                    properties?: Record<string, any>;
                  };
                  const kind = ev.type || evType;
                  const props = ev.properties || (ev as Record<string, any>);
                  const sid = props.sessionID || props.part?.sessionID || props.info?.sessionID;
                  if (sid && !relatedSessionIds.has(String(sid))) {
                    // Capture child sessions (task/subagent) when parent is known
                    const parent = props.parentID || props.info?.parentID || props.parentSessionID;
                    if (parent && relatedSessionIds.has(String(parent))) {
                      relatedSessionIds.add(String(sid));
                    } else {
                      continue;
                    }
                  }
                  if (sid) relatedSessionIds.add(String(sid));

                  if (kind === 'session.error') {
                    const er = props.error || props;
                    const em = er?.data?.message || er?.message || er?.name || 'خطأ من خادم OpenCode';
                    const isAbort = /^aborted$|messageaborted/i.test(String(em).trim());
                    // The Midad server never aborts its own stream, so a bare
                    // upstream "Aborted" is spurious. Preserve any streamed
                    // content; otherwise fail cleanly and let the next request
                    // start a fresh remote session.
                    if (isAbort && !abortController.signal.aborted) {
                      if ((assistantMsg.content || '').trim() || (assistantMsg.thinking || '').trim()) {
                        finalizeSuccess();
                      } else {
                        remoteSessionMap.delete(session.id);
                        finalizeError('تم إيقاف الطلب قبل اكتماله من جانب النموذج. أعد المحاولة.', 502);
                      }
                      continue;
                    }
                    finalizeError(String(em));
                    continue;
                  }
                  if (kind === 'session.status') {
                    const st = props.status || props;
                    const stType = String(st?.type || '');
                    if (stType === 'retry') {
                      const msg = String(st?.message || '');
                      const next = typeof st?.next === 'number' ? st.next : 0;
                      const waitSec = next > Date.now() ? Math.ceil((next - Date.now()) / 1000) : 0;
                      // Free/usage-limit retries can back off for a long time; fail fast with a clear message.
                      if (/free usage|usage limit|subscribe|quota|rate limit|too many requests/i.test(msg) || waitSec > 90) {
                        const waitHint = waitSec > 0 ? ` (إعادة المحاولة التلقائية بعد ~${waitSec}ث)` : '';
                        // Stop the stuck remote retry so the session is usable immediately after.
                        try { void fetch(`${serveBase}/session/${encodeURIComponent(remoteSessionId)}/abort`, { method: 'POST', signal: AbortSignal.timeout(3000) }).catch(() => null); } catch {}
                        remoteSessionMap.delete(session.id);
                        finalizeError(`${msg || 'تم الوصول لحد الاستخدام.'}${waitHint}`.trim());
                        continue;
                      }
                    }
                  }
                  if (kind === 'session.idle') {
                    // The message POST usually resolves right after idle; give it
                    // a short grace period, then finalize from streamed content.
                    setTimeout(() => { if (!settled) finalizeSuccess(); }, 1500);
                    continue;
                  }

                  if (kind === 'message.updated' && props.info?.id) {
                    const infoId = String(props.info.id);
                    if (props.info.role === 'user') userMessageIds.add(infoId);
                    else if (props.info.role === 'assistant') assistantMessageIds.add(infoId);
                    continue;
                  }

                  if (kind === 'question.asked') {
                    const qid = String(props.id || '');
                    if (qid) {
                      const q: OpenCodeQuestionRequest = {
                        id: qid,
                        sessionID: String(props.sessionID || sid || remoteSessionId),
                        questions: Array.isArray(props.questions) ? (props.questions as OpenCodeQuestionInfo[]) : [],
                        tool: props.tool && typeof props.tool === 'object' ? (props.tool as any) : undefined,
                        status: 'pending',
                        createdAt: new Date().toISOString(),
                        source: 'external-4096',
                      };
                      runtimeState.questions.set(qid, q);
                      emitRuntimeEvent('question.asked', q.questions[0]?.header || q.questions[0]?.question || 'سؤال من الوكيل', session.id, q);
                      sendSse(res, 'question', { type: 'question', question: q });
                    }
                  } else if (kind === 'question.replied' || kind === 'question.rejected') {
                    const qid = String(props.requestID || props.id || '');
                    const existingQ = qid ? runtimeState.questions.get(qid) : undefined;
                    if (existingQ) {
                      existingQ.status = kind === 'question.replied' ? 'answered' : 'rejected';
                      runtimeState.questions.set(qid, existingQ);
                      emitRuntimeEvent(kind, `تمت معالجة سؤال الوكيل (${existingQ.questions[0]?.header || qid})`, session.id, existingQ);
                    }
                  } else if (kind === 'permission.updated' || kind === 'permission.asked') {
                    const permId = String(props.id || randomUUID());
                    const toolName = String(props.permission || props.type || 'bash');
                    const patternsArr = Array.isArray(props.patterns)
                      ? props.patterns.map((x: unknown) => String(x))
                      : typeof props.pattern === 'string'
                      ? [props.pattern]
                      : [];
                    const alwaysArr = Array.isArray(props.always) ? props.always.map((x: unknown) => String(x)) : [];
                    const commandOrPath =
                      patternsArr[0] ||
                      String(props.metadata?.command || props.metadata?.filepath || props.title || toolName);

                    if (!runtimeState.settings.requireToolApproval || isAlwaysAllowed(toolName, commandOrPath)) {
                      await forwardPermissionReplyToServe(
                        serveBase,
                        remoteSessionId,
                        permId,
                        !runtimeState.settings.requireToolApproval ? 'once' : 'always',
                      );
                      continue;
                    }

                    const perm: OpenCodePermissionRequest = {
                      id: permId,
                      sessionId: session.id,
                      tool: toolName,
                      title: String(props.title || `موافقة مطلوبة (${toolName})`),
                      detail: String(props.message || props.metadata?.description || props.title || `يطلب الوكيل إذنك لتشغيل الأداة ${toolName}.`),
                      commandOrPath,
                      pattern: alwaysArr[0] || derivePermissionPattern(toolName, commandOrPath),
                      status: 'pending',
                      source: 'external-4096',
                      createdAt: new Date().toISOString(),
                    };
                    runtimeState.permissions.set(perm.id, perm);
                    emitRuntimeEvent('permission.requested', perm.title, session.id, perm);
                    sendSse(res, 'permission', { type: 'permission', permission: perm });
                  } else if (kind === 'permission.replied') {
                    const reqId = String(props.requestID || props.id || '');
                    const existing = runtimeState.permissions.get(reqId);
                    if (existing && existing.status === 'pending') {
                      const reply = String(props.reply || 'once');
                      existing.status = reply === 'reject' ? 'denied' : 'approved';
                      existing.decision = reply === 'always' ? 'always' : reply === 'reject' ? 'denied' : 'once';
                      emitRuntimeEvent('permission.resolved', `تم حسم صلاحية ${existing.tool}`, session.id, existing);
                    }
                  } else if (kind === 'message.part.delta') {
                    const msgId = String(props.messageID || '');
                    if (!msgId || userMessageIds.has(msgId) || !assistantMessageIds.has(msgId)) continue;
                    const pid = String(props.partID || '');
                    const field = String(props.field || 'text');
                    const delta = typeof props.delta === 'string' ? props.delta : '';
                    if (!delta) continue;
                    const seen = upstreamPartsSeen.get(pid) || { textLen: 0, thinkLen: 0 };
                    if (seen.type === 'reasoning' || field === 'thinking' || field === 'reasoning') {
                      seen.thinkLen += delta.length;
                      upstreamPartsSeen.set(pid, seen);
                      assistantMsg.thinking = (assistantMsg.thinking || '') + delta;
                      sendSse(res, 'thinkingDelta', { type: 'thinkingDelta', text: delta });
                    } else if (field === 'text') {
                      seen.textLen += delta.length;
                      upstreamPartsSeen.set(pid, seen);
                      const split = textThinkSplitter.push(delta);
                      if (split.thinking) {
                        assistantMsg.thinking = (assistantMsg.thinking || '') + split.thinking;
                        sendSse(res, 'thinkingDelta', { type: 'thinkingDelta', text: split.thinking });
                      }
                      if (split.text) {
                        assistantMsg.content += split.text;
                        sendSse(res, 'text', { type: 'text', text: split.text });
                      }
                    }
                  } else if (kind === 'message.part.updated' && props.part) {
                    const p = props.part;
                    const msgId = String(p.messageID || props.messageID || '');
                    if (!msgId || userMessageIds.has(msgId) || !assistantMessageIds.has(msgId)) continue;
                    const pid = String(p.id || randomUUID());
                    const prev = upstreamPartsSeen.get(pid) || {
                      textLen: 0,
                      thinkLen: 0,
                      type: String(p.type || ''),
                      startedAt: new Date().toISOString(),
                      startedMs: Date.now(),
                    };
                    prev.type = String(p.type || prev.type || '');
                    upstreamPartsSeen.set(pid, prev);

                    if (p.type === 'step-start') {
                      stepCounter += 1;
                      const label = `جولة تنفيذ الوكيل (${stepCounter}) · ${selectedModel}`;
                      sendSse(res, 'step', { type: 'step', step: stepCounter, label });
                      emitRuntimeEvent('stream.step', label, session.id);
                    } else if (p.type === 'step-finish') {
                      const reason = String(p.reason || p.state?.reason || '');
                      if (reason) {
                        sendSse(res, 'step', { type: 'step', step: stepCounter || 1, label: `انتهاء الجولة: ${reason}` });
                      }
                    } else if (p.type === 'reasoning') {
                      const full = String(p.text || p.thinking || '');
                      if (full.length > prev.thinkLen) {
                        const delta = full.slice(prev.thinkLen);
                        prev.thinkLen = full.length;
                        upstreamPartsSeen.set(pid, prev);
                        assistantMsg.thinking = (assistantMsg.thinking || '') + delta;
                        sendSse(res, 'thinkingDelta', { type: 'thinkingDelta', text: delta });
                      }
                    } else if (p.type === 'tool' && p.tool) {
                      const st = p.state?.status;
                      const mappedStatus: OpenCodeToolPart['status'] =
                        st === 'completed'
                          ? 'completed'
                          : st === 'error'
                          ? 'error'
                          : 'running';
                      const rawOutput =
                        p.state?.output ??
                        p.state?.error ??
                        p.state?.metadata?.output;
                      const rawName = String(p.tool).replace(/^midad_tools_/, '');
                      const subagentType = extractSubagentType(rawName, p.state);
                      const subagentSessionId = extractSubagentSessionId(p.state);
                      const toolPart: OpenCodeToolPart = {
                        id: pid,
                        tool: rawName,
                        label: p.state?.title ? `${rawName}: ${p.state.title}` : rawName,
                        status: mappedStatus,
                        input: p.state?.input || {},
                        output: rawOutput !== undefined && rawOutput !== null ? String(rawOutput) : undefined,
                        step: stepCounter || 1,
                        startedAt: prev.startedAt || new Date().toISOString(),
                        finishedAt: mappedStatus === 'completed' || mappedStatus === 'error' ? new Date().toISOString() : undefined,
                        durationMs:
                          mappedStatus === 'completed' || mappedStatus === 'error'
                            ? Date.now() - (prev.startedMs || Date.now())
                            : undefined,
                        subagentType,
                        subagentSessionId,
                      };
                      upsertAssistantPart(assistantMsg, toolPart);
                      sendSse(res, 'event', { type: 'event', part: toolPart, todos: session.todos });
                      // Surface live phase labels like official CLI progress (investigating/fixing/running commands/tasks)
                      sendSse(res, 'step', {
                        type: 'step',
                        step: stepCounter || 1,
                        label: toolStatusLabel(rawName, mappedStatus),
                      });
                      if (mappedStatus === 'completed' || mappedStatus === 'error') {
                        emitRuntimeEvent(`tool.${rawName}`, toolPart.output?.slice(0, 140) || rawName, session.id, toolPart);
                      }
                    } else if (p.type === 'text' && typeof p.text === 'string') {
                      if (p.text.length > prev.textLen) {
                        const delta = p.text.slice(prev.textLen);
                        prev.textLen = p.text.length;
                        upstreamPartsSeen.set(pid, prev);
                        const split = textThinkSplitter.push(delta);
                        if (split.thinking) {
                          assistantMsg.thinking = (assistantMsg.thinking || '') + split.thinking;
                          sendSse(res, 'thinkingDelta', { type: 'thinkingDelta', text: split.thinking });
                        }
                        if (split.text) {
                          assistantMsg.content += split.text;
                          sendSse(res, 'text', { type: 'text', text: split.text });
                        }
                      }
                    }
                  }
                } catch {
                  // ignore non-json upstream event
                }
              }
            }
          } catch {
            // stream ended or network error; reconnect while the turn is live
          }
          if (settled || eventAbort.signal.aborted) break;
          await new Promise((r) => setTimeout(r, retryDelay));
          retryDelay = Math.min(retryDelay * 2, 5000);
          }
        })();

        try {
          // Wait briefly for /event SSE connection to subscribe before posting message
          await new Promise((r) => setTimeout(r, 120));
          sendSse(res, 'step', { type: 'step', step: 1, label: `تشغيل الوكيل عبر ${serveBase}` });
          const msgBody: Record<string, unknown> = {
            model: { providerID, modelID },
            agent: session.agent,
            system: systemPrompt,
            parts: [{ type: 'text', text: lastUserMsg?.content || '' }],
          };
          if (!toolsEnabled) {
            msgBody.tools = {
              bash: false,
              read: false,
              write: false,
              edit: false,
              glob: false,
              grep: false,
              list: false,
              webfetch: false,
              websearch: false,
            };
          } else if (webSearchEnabled) {
            msgBody.tools = { webfetch: true, websearch: true };
          }

          // لا مهلة انتظار قصوى لرد النموذج: الانتظار مفتوح حتى انتهاء الرد أو إلغاء المستخدم.

          let msgResp: Awaited<ReturnType<typeof fetch>>;
          try {
            msgResp = await fetch(targetMessageUrl, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(msgBody),
              signal: msgAbort.signal,
            });
          } catch (e) {
            // If an upstream session.error/status handler already finalized the stream, bail.
            if (settled) return;
            // User pressed stop / client aborted — finish quietly.
            if (abortController.signal.aborted) {
              settled = true;
              session.status = 'idle';
              session.updatedAt = new Date().toISOString();
              try { if (!res.writableEnded) res.end(); } catch {}
              try { eventAbort.abort(); } catch {}
              return;
            }
            // Transient network failure (ECONNRESET / "fetch failed") — retry once.
            try {
              await new Promise((r) => setTimeout(r, 800));
              if (settled) return;
              msgResp = await fetch(targetMessageUrl, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(msgBody),
                signal: msgAbort.signal,
              });
            } catch (e2) {
              if (settled) return;
              if (abortController.signal.aborted) return;
              // If local serve died mid-flight, recover once then retry.
              if (/fetch failed|econnreset|socket hang up|network|terminated/i.test(String(e2 instanceof Error ? e2.message : e2))) {
                try {
                  await ensureLocalOpenCodeServeReady(serveBase);
                  await new Promise((r) => setTimeout(r, 500));
                  if (settled) return;
                  msgResp = await fetch(targetMessageUrl, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(msgBody),
                    signal: msgAbort.signal,
                  });
                } catch (e3) {
                  if (settled) return;
                  if (abortController.signal.aborted) return;
                  // drop stale mapping so next request creates a fresh remote session
                  remoteSessionMap.delete(session.id);
                  finalizeError(e3 instanceof Error ? e3.message : String(e3), 502);
                  return;
                }
              } else {
                finalizeError(e2 instanceof Error ? e2.message : String(e2), 502);
                return;
              }
            }
          }
          if (settled) return;

          if (!msgResp.ok) {
            const errBody = await msgResp.text().catch(() => '');
            let parsedMsg = errBody;
            try {
              const j = JSON.parse(errBody);
              parsedMsg = j?.error?.message || j?.error || j?.message || errBody;
            } catch {
              // raw
            }
            finalizeError(String(parsedMsg || msgResp.statusText || `HTTP ${msgResp.status}`), msgResp.status);
            return;
          }

          let data: {
            info?: { error?: { name?: string; data?: { message?: string }; message?: string } };
            parts?: Array<{
              id?: string;
              type: string;
              text?: string;
              thinking?: string;
              tool?: string;
              state?: { status?: string; input?: Record<string, unknown>; output?: string; error?: string };
            }>;
          };
          try {
            data = (await msgResp.json()) as typeof data;
          } catch (e) {
            if (settled) return;
            finalizeError(e instanceof Error ? e.message : String(e), 502);
            return;
          }

          if (data.info?.error) {
            const errMsg =
              data.info.error.data?.message || data.info.error.message || data.info.error.name || 'خطأ من خادم OpenCode المحلي';
            const isAbort = /^aborted$|messageaborted/i.test(String(errMsg).trim());
            if (isAbort && !abortController.signal.aborted) {
              if (!((assistantMsg.content || '').trim() || (assistantMsg.thinking || '').trim())) {
                remoteSessionMap.delete(session.id);
                finalizeError('تم إيقاف الطلب قبل اكتماله من جانب النموذج. أعد المحاولة.', 502);
                return;
              }
              // Keep the streamed content and finalize as success below.
            } else {
              finalizeError(String(errMsg), 500);
              return;
            }
          }

          if (settled) return;

          // Allow any trailing /event SSE chunks to drain briefly, then flush remaining buffer
          await new Promise((r) => setTimeout(r, 80));
          const flushedText = textThinkSplitter.flush();
          if (flushedText.thinking) {
            assistantMsg.thinking = (assistantMsg.thinking || '') + flushedText.thinking;
            sendSse(res, 'thinkingDelta', { type: 'thinkingDelta', text: flushedText.thinking });
          }
          if (flushedText.text) {
            assistantMsg.content += flushedText.text;
            sendSse(res, 'text', { type: 'text', text: flushedText.text });
          }

          // Flush any parts not yet streamed via /event
          for (const p of data.parts || []) {
            if (p.type === 'reasoning' && (p.thinking || p.text) && !assistantMsg.thinking) {
              const t = p.thinking || p.text || '';
              assistantMsg.thinking = t;
              sendSse(res, 'thinkingDelta', { type: 'thinkingDelta', text: t });
            } else if (p.type === 'tool' && p.tool) {
              const pid = p.id || randomUUID();
              const rawName = String(p.tool).replace(/^midad_tools_/, '');
              const existing = (assistantMsg.parts || []).find((x) => x.id === pid);
              if (!existing) {
                const tp: OpenCodeToolPart = {
                  id: pid,
                  tool: rawName,
                  label: rawName,
                  status: p.state?.status === 'error' ? 'error' : 'completed',
                  input: p.state?.input || {},
                  output: p.state?.output || p.state?.error,
                  startedAt: new Date().toISOString(),
                  finishedAt: new Date().toISOString(),
                  subagentType: extractSubagentType(rawName, p.state),
                  subagentSessionId: extractSubagentSessionId(p.state),
                };
                upsertAssistantPart(assistantMsg, tp);
                sendSse(res, 'event', { type: 'event', part: tp, todos: session.todos });
              }
            } else if (p.text && !assistantMsg.content) {
              assistantMsg.content += p.text;
              sendSse(res, 'text', { type: 'text', text: p.text });
            }
          }

          if (settled) return;
          settled = true;
          session.status = 'idle';
          session.updatedAt = new Date().toISOString();
          emitRuntimeEvent('stream.completed', `اكتملت الاستجابة من ${targetMessageUrl} عبر ${selectedModel}`, session.id);
          sendSse(res, 'done', { type: 'done', sessionId: session.id, message: assistantMsg, todos: session.todos });
          res.end();
          return;
        } finally {
          eventAbort.abort();
          await pumpUpstreamEvents.catch(() => undefined);
        }
      }

    // Local OpenCode server on 127.0.0.1:4096 unavailable
    const offlineDiagnostic = `تعذر الاتصال بخادم OpenCode المحلي على ${serveBase}. تأكد من تشغيله عبر: opencode serve --hostname ${runtimeState.localServeHost} --port ${runtimeState.localServePort}${lastServeDiagnostic ? ` (${lastServeDiagnostic})` : ''}`;
    session.status = 'error';
    session.lastError = offlineDiagnostic;
    assistantMsg.content = offlineDiagnostic;
    emitRuntimeEvent('stream.error', offlineDiagnostic, session.id);
    sendSse(res, 'error', { type: 'error', status: 503, message: offlineDiagnostic, model: selectedModel, serverUrl: serveBase });
    sendSse(res, 'done', { type: 'done', sessionId: session.id, message: assistantMsg, error: offlineDiagnostic });
    res.end();
  } catch (err) {
    if (abortController.signal.aborted) {
      session.status = 'idle';
      session.updatedAt = new Date().toISOString();
      if (!res.writableEnded) res.end();
      return;
    }
    const rawErr = err instanceof Error ? err.message : String(err || '');
    const friendly = /fetch failed|econnreset|socket hang up|network|terminated/i.test(rawErr)
      ? 'انقطع الاتصال بخادم OpenCode المحلي أو بالمزوّد قبل اكتمال الرد. تأكد من أن الخادم يعمل ثم أعد المحاولة.'
      : /free usage limit|usage limit reached|subscribe to opencode go/i.test(rawErr)
      ? 'تم استهلاك الحد المجاني لنموذج OpenCode («big-pickle»). اختر نموذجاً آخر أو اشترك في OpenCode Go.'
      : '';
    const diagnostic = friendly || (err instanceof Error
      ? `تعذر إتمام الطلب عبر النموذج «${selectedModel}»: ${rawErr}`
      : 'حدث خطأ غير متوقع أثناء الاتصال بالنموذج.');
    session.status = 'error';
    session.lastError = diagnostic;
    assistantMsg.content = assistantMsg.content || diagnostic;
    emitRuntimeEvent('stream.error', diagnostic, session.id);
    sendSse(res, 'error', { type: 'error', status: 502, message: diagnostic, model: selectedModel });
    sendSse(res, 'done', { type: 'done', sessionId: session.id, message: assistantMsg, error: diagnostic });
    if (!res.writableEnded) res.end();
  } finally {
    clearInterval(heartbeat);
    activeStreamBindings.delete(streamBindingId);
  }
}
