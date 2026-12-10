type LogLevel = 'debug' | 'info' | 'warn' | 'error';

const LEVELS: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

function resolveThreshold(): number {
  const raw = (process.env.MIDAD_LOG_LEVEL ?? process.env.LOG_LEVEL ?? '').toLowerCase();
  if (raw in LEVELS) {
    return LEVELS[raw as LogLevel];
  }
  return process.env.NODE_ENV === 'production' ? LEVELS.info : LEVELS.debug;
}

const threshold = resolveThreshold();

function emit(level: LogLevel, sink: (...data: unknown[]) => void, args: unknown[]): void {
  if (LEVELS[level] < threshold) {
    return;
  }
  sink(`[${level.toUpperCase()}]`, ...args);
}

export const logger = {
  debug: (...args: unknown[]): void => emit('debug', console.debug.bind(console), args),
  info: (...args: unknown[]): void => emit('info', console.log.bind(console), args),
  warn: (...args: unknown[]): void => emit('warn', console.warn.bind(console), args),
  error: (...args: unknown[]): void => emit('error', console.error.bind(console), args),
};
