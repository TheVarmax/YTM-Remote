import fs from "node:fs";
import path from "node:path";

export type LogLevel = "debug" | "info" | "warn" | "error";
const LEVELS: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };

const SENSITIVE_KEY = /token|authorization|cookie|secret|code|password/i;
const MAX_FILE_BYTES = 1024 * 1024;

/** Replace values of sensitive-looking keys so secrets never reach the log. */
export function redact(value: unknown, depth = 0): unknown {
  if (depth > 4 || value === null || typeof value !== "object") return value;
  if (value instanceof Error) return { name: value.name, message: value.message };
  if (Array.isArray(value)) return value.map(v => redact(v, depth + 1));
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) {
    out[k] = SENSITIVE_KEY.test(k) ? "[redacted]" : redact(v, depth + 1);
  }
  return out;
}

export class Logger {
  private minLevel: number;
  private filePath: string | null = null;

  constructor(level: LogLevel = "info", private readonly scope = "bridge", private readonly sink?: Logger) {
    this.minLevel = LEVELS[level];
  }

  /** Enable a size-capped log file (one rotated backup is kept). */
  attachFile(dir: string): void {
    fs.mkdirSync(dir, { recursive: true });
    this.filePath = path.join(dir, "bridge.log");
  }

  child(scope: string): Logger {
    const root = this.sink ?? this;
    const l = new Logger("debug", scope, root);
    return l;
  }

  setLevel(level: LogLevel): void {
    (this.sink ?? this).minLevel = LEVELS[level];
  }

  debug(msg: string, data?: unknown): void { this.write("debug", msg, data); }
  info(msg: string, data?: unknown): void { this.write("info", msg, data); }
  warn(msg: string, data?: unknown): void { this.write("warn", msg, data); }
  error(msg: string, data?: unknown): void { this.write("error", msg, data); }

  private write(level: LogLevel, msg: string, data?: unknown): void {
    const root = this.sink ?? this;
    if (LEVELS[level] < root.minLevel) return;
    let line = `${new Date().toISOString()} ${level.toUpperCase().padEnd(5)} [${this.scope}] ${msg}`;
    if (data !== undefined) {
      try {
        line += " " + JSON.stringify(redact(data));
      } catch {
        /* ignore unserialisable data */
      }
    }
    if (level === "error" || level === "warn") console.error(line);
    else console.log(line);
    root.appendFile(line);
  }

  private appendFile(line: string): void {
    if (!this.filePath) return;
    try {
      try {
        const { size } = fs.statSync(this.filePath);
        if (size > MAX_FILE_BYTES) fs.renameSync(this.filePath, this.filePath + ".1");
      } catch {
        /* file does not exist yet */
      }
      fs.appendFileSync(this.filePath, line + "\n");
    } catch {
      /* logging must never crash the bridge */
    }
  }
}
