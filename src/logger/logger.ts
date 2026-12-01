// src/logger/logger.ts

export type LogLevel = 'INFO' | 'WARN' | 'ERROR' | 'DEBUG';

const COLORS = {
  reset: '\x1b[0m',
  dim: '\x1b[2m',
  bold: '\x1b[1m',
  cyan: '\x1b[36m',
  green: '\x1b[32m',
  yellow: '\x1b[33m',
  red: '\x1b[31m',
  magenta: '\x1b[35m',
};

function formatTimestamp(): string {
  const now = new Date();
  const pad = (n: number, len = 2) => String(n).padStart(len, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}.${pad(now.getMilliseconds(), 3)}`;
}

export class Logger {
  constructor(private tag: string = 'System') {}

  private print(level: LogLevel, color: string, message: string, ...args: unknown[]): void {
    const prefix = `${COLORS.dim}[${formatTimestamp()}]${COLORS.reset} ${color}${COLORS.bold}[${level}]${COLORS.reset} ${COLORS.cyan}[${this.tag}]${COLORS.reset}`;
    console.log(`${prefix} ${message}`, ...args);
  }

  public info(message: string, ...args: unknown[]): void {
    this.print('INFO', COLORS.green, message, ...args);
  }

  public warn(message: string, ...args: unknown[]): void {
    this.print('WARN', COLORS.yellow, message, ...args);
  }

  public error(message: string, ...args: unknown[]): void {
    this.print('ERROR', COLORS.red, message, ...args);
  }

  public debug(message: string, ...args: unknown[]): void {
    this.print('DEBUG', COLORS.magenta, message, ...args);
  }
}

export const logger = new Logger('System');
