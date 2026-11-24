import { useSyncExternalStore } from "react";
import type { CommandResult } from "../../../src/shared/protocol";
import { send } from "./store";
import type { ClientCommand } from "../../../src/shared/protocol";

let message: { id: number; text: string; leaving?: boolean } | null = null;
let timer: ReturnType<typeof setTimeout> | null = null;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach(l => l());

export function toast(text: string): void {
  message = { id: Date.now(), text };
  emit();
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => {
    // Keep the message for the exit animation, then remove it.
    if (message) message = { ...message, leaving: true };
    emit();
    timer = setTimeout(() => {
      message = null;
      emit();
    }, 220);
  }, 3000);
}

export function useToast() {
  return useSyncExternalStore(
    l => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => message,
  );
}

/** Send a command and surface failures (except harmless ones) as a toast. */
export async function run(command: ClientCommand): Promise<CommandResult> {
  const result = await send(command);
  if (!result.ok && result.error !== "superseded" && result.error !== "duplicate") toast(result.message);
  return result;
}
