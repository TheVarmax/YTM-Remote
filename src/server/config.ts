import path from "node:path";
import { z } from "zod";
import { readJsonFile, writeJsonFile } from "./util/jsonFile";

export const ConfigSchema = z.object({
  /** Port of the Remote Bridge (mobile UI + admin page). */
  port: z.number().int().min(1024).max(65535).default(8765),
  /** Companion Server base URL. IPv4 loopback avoids localhost → ::1 issues on Windows. */
  companionUrl: z.string().url().default("http://127.0.0.1:9863"),
  /** Additional Host names allowed for the mobile UI (e.g. a DNS name from your router). */
  extraHosts: z.array(z.string().min(1).max(253)).default([]),
  /** Optional HTTPS. Paths to PEM files trusted by the phone's browser (see README). */
  tls: z.object({ certFile: z.string(), keyFile: z.string() }).nullable().default(null),
  logLevel: z.enum(["debug", "info", "warn", "error"]).default("info"),
  /** LAN IPv4 shown in the QR code / phone address. null = pick the best interface automatically. */
  preferredAddress: z.ipv4().nullable().default(null),
  /** Music search through YouTube Music's public (unofficial) web endpoint. Off until the user enables it. */
  searchEnabled: z.boolean().default(false),
  /** Desktop app preferences (read by the Windows shell through /api/admin/status). */
  desktop: z
    .object({
      startMinimized: z.boolean().default(true),
      closeToTray: z.boolean().default(true),
      minimizeToTray: z.boolean().default(false),
      theme: z.enum(["system", "dark", "light"]).default("system"),
    })
    .default({ startMinimized: true, closeToTray: true, minimizeToTray: false, theme: "system" }),
});

export const SettingsPatchSchema = z
  .object({
    port: z.number().int().min(1024).max(65535),
    preferredAddress: z.ipv4().nullable(),
    searchEnabled: z.boolean(),
    desktop: z
      .object({
        startMinimized: z.boolean(),
        closeToTray: z.boolean(),
        minimizeToTray: z.boolean(),
        theme: z.enum(["system", "dark", "light"]),
      })
      .partial(),
  })
  .partial()
  .strict();
export type SettingsPatch = z.infer<typeof SettingsPatchSchema>;

/** Merge a validated patch into a config (desktop preferences are merged key by key). */
export function mergeSettings(config: Config, patch: SettingsPatch): Config {
  return ConfigSchema.parse({ ...config, ...patch, desktop: { ...config.desktop, ...(patch.desktop ?? {}) } });
}

export type Config = z.infer<typeof ConfigSchema>;

export function configPath(dir: string): string {
  return path.join(dir, "config.json");
}

export function loadConfig(dir: string): Config {
  const raw = readJsonFile(configPath(dir));
  const parsed = ConfigSchema.safeParse(raw ?? {});
  if (parsed.success) return parsed.data;
  // Fall back to defaults for a broken file but keep the valid port if possible.
  return ConfigSchema.parse({});
}

export function saveConfig(dir: string, config: Config): void {
  writeJsonFile(configPath(dir), config);
}

/**
 * Environment overrides (used by the development setup, see .env.example).
 * They apply to the running process only and are never written back to config.json.
 */
export function applyEnvOverrides(config: Config, env: NodeJS.ProcessEnv = process.env): Config {
  const patch: Record<string, unknown> = {};
  if (env.YTMR_PORT) patch.port = Number(env.YTMR_PORT);
  if (env.YTMR_COMPANION_URL) patch.companionUrl = env.YTMR_COMPANION_URL;
  if (env.YTMR_LOG_LEVEL) patch.logLevel = env.YTMR_LOG_LEVEL;
  if (env.YTMR_EXTRA_HOSTS) patch.extraHosts = env.YTMR_EXTRA_HOSTS.split(",").map(h => h.trim()).filter(Boolean);
  if (Object.keys(patch).length === 0) return config;
  const merged = ConfigSchema.safeParse({ ...config, ...patch });
  if (!merged.success) throw new Error(`Invalid YTMR_* environment variable: ${merged.error.issues[0]?.message ?? "unknown"}`);
  return merged.data;
}
