import readline from "node:readline";

type Operation = "protect" | "unprotect" | "startup-read" | "startup-enable" | "startup-disable";
const pending = new Map<number, (result: string | null) => void>();
let nextId = 0;
let input: ReturnType<typeof readline.createInterface> | undefined;

export function hasWindowsHost(): boolean {
  return process.platform === "win32" && process.env.YTMR_MANAGED === "1" && process.env.YTMR_NATIVE_HOST === "1";
}

/** The installed bridge exchanges narrowly scoped Windows requests with its parent over anonymous pipes. */
export function requestWindowsHost(operation: Operation, data?: string): Promise<string | null> {
  if (!input) {
    input = readline.createInterface({ input: process.stdin, terminal: false });
    input.on("line", line => {
      if (!line.startsWith("@@ytmr ")) return;
      try {
        const { id, result } = JSON.parse(line.slice(7)) as { id: number; result: unknown };
        pending.get(id)?.(typeof result === "string" ? result : null);
      } catch { /* malformed messages cannot complete a request */ }
    });
    input.on("close", () => {
      for (const complete of pending.values()) complete(null);
    });
  }
  return new Promise(resolve => {
    const id = ++nextId;
    const timer = setTimeout(() => pending.get(id)?.(null), 6000);
    pending.set(id, result => {
      clearTimeout(timer);
      pending.delete(id);
      resolve(result);
    });
    process.stdout.write(`@@ytmr ${JSON.stringify({ event: "windows", id, operation, data })}\n`);
  });
}
