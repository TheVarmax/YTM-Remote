import crypto from "node:crypto";
import path from "node:path";
import { z } from "zod";
import { readJsonFile, writeJsonFile } from "../util/jsonFile";

const DeviceSchema = z.object({
  id: z.string().regex(/^[a-f0-9]{16}$/),
  name: z.string().max(60),
  /** sha256 of the device secret; the secret itself only lives in the phone's HttpOnly cookie. */
  secretHash: z.string().regex(/^[a-f0-9]{64}$/),
  createdAt: z.number(),
  lastSeenAt: z.number().nullable(),
  lastIp: z.string().nullable(),
  userAgent: z.string().max(300),
});
export type Device = z.infer<typeof DeviceSchema>;
export type PublicDevice = Omit<Device, "secretHash">;

const FileSchema = z.object({ version: z.literal(1), devices: z.array(DeviceSchema) });

const sha256 = (s: string) => crypto.createHash("sha256").update(s).digest("hex");

export const MAX_DEVICES = 20;

export class DeviceStore {
  private devices: Device[] = [];
  private readonly file: string;
  private touchTimer: NodeJS.Timeout | null = null;

  constructor(dir: string | null) {
    this.file = dir ? path.join(dir, "devices.json") : "";
    if (this.file) {
      const parsed = FileSchema.safeParse(readJsonFile(this.file));
      if (parsed.success) this.devices = parsed.data.devices;
    }
  }

  list(): PublicDevice[] {
    return this.devices.map(({ secretHash: _omit, ...rest }) => rest);
  }

  /** Create a device and return the cookie value (`<id>.<secret>`) to hand to the phone once. */
  add(name: string, userAgent: string, ip: string | null): { device: PublicDevice; credential: string } {
    if (this.devices.length >= MAX_DEVICES) {
      // Drop the least recently used device to keep the list bounded.
      this.devices.sort((a, b) => (b.lastSeenAt ?? b.createdAt) - (a.lastSeenAt ?? a.createdAt));
      this.devices.length = MAX_DEVICES - 1;
    }
    const id = crypto.randomBytes(8).toString("hex");
    const secret = crypto.randomBytes(32).toString("base64url");
    const device: Device = {
      id,
      name: name.trim().slice(0, 60) || "iPhone",
      secretHash: sha256(secret),
      createdAt: Date.now(),
      lastSeenAt: Date.now(),
      lastIp: ip,
      userAgent: userAgent.slice(0, 300),
    };
    this.devices.push(device);
    this.save();
    const { secretHash: _omit, ...pub } = device;
    return { device: pub, credential: `${id}.${secret}` };
  }

  /** Validate a cookie credential. Constant-time comparison of the secret hash. */
  verify(credential: string | undefined | null): Device | null {
    if (!credential) return null;
    const m = /^([a-f0-9]{16})\.([A-Za-z0-9_-]{43})$/.exec(credential);
    if (!m) return null;
    const device = this.devices.find(d => d.id === m[1]);
    if (!device) return null;
    const a = Buffer.from(sha256(m[2]!), "hex");
    const b = Buffer.from(device.secretHash, "hex");
    return a.length === b.length && crypto.timingSafeEqual(a, b) ? device : null;
  }

  touch(id: string, ip: string | null): void {
    const d = this.devices.find(x => x.id === id);
    if (!d) return;
    d.lastSeenAt = Date.now();
    d.lastIp = ip;
    // Debounce disk writes; last-seen does not need to be durable immediately.
    if (!this.touchTimer) {
      this.touchTimer = setTimeout(() => {
        this.touchTimer = null;
        this.save();
      }, 10000);
      this.touchTimer.unref();
    }
  }

  revoke(id: string): boolean {
    const before = this.devices.length;
    this.devices = this.devices.filter(d => d.id !== id);
    if (this.devices.length === before) return false;
    this.save();
    return true;
  }

  flush(): void {
    if (this.touchTimer) clearTimeout(this.touchTimer);
    this.touchTimer = null;
    this.save();
  }

  private save(): void {
    if (!this.file) return;
    writeJsonFile(this.file, { version: 1, devices: this.devices });
  }
}
