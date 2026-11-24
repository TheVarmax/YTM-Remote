/**
 * DEVELOPMENT ONLY: runs the built bridge against the mock Companion Server so the UI can be
 * tried without YTMDesktop. Uses a throw-away data directory; never touches the real config.
 *   npm run build && npx tsx scripts/dev-mock.ts
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { MockCompanion } from "../test/mockCompanion";
import { createSecretStore } from "../src/server/util/secretStore";

const PORT = Number(process.env.PORT ?? 8798);
const mock = new MockCompanion({ commandLimitPerSec: 2 });
await mock.start(9901);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ytmr-devmock-"));
fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify({ port: PORT, companionUrl: mock.url, logLevel: "debug" }));
await createSecretStore(dir).save(mock.issueToken());

// Advance progress like a real player would.
setInterval(() => {
  const p = mock.state.player;
  if (p.trackState === 1) {
    p.videoProgress = Math.min(mock.state.video.durationSeconds, p.videoProgress + 1);
    mock.emitState();
  }
}, 1000);

const child = spawn(process.execPath, ["dist/server.cjs", "--data-dir", dir], { stdio: "inherit" });
console.log(`mock companion on ${mock.url}; bridge on http://127.0.0.1:${PORT}`);
const stop = () => {
  child.kill();
  void mock.stop().then(() => process.exit(0));
};
process.on("exit", () => child.kill());
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
