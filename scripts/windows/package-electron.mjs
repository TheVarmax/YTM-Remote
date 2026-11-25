// Assembles the Windows app in release/YTMRemote from the Electron runtime, the bundled main process
// (dist/electron/main.cjs, built with --release) and the web UI (dist/web).
// Run through scripts/windows/Build.ps1 -Target Package or Installer.
import { cpSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { createPackage } from "@electron/asar";
import { flipFuses, FuseV1Options, FuseVersion } from "@electron/fuses";
import { rcedit } from "rcedit";

const root = path.resolve(import.meta.dirname, "../..");
const r = (...p) => path.join(root, ...p);
const { version } = JSON.parse(readFileSync(r("package.json"), "utf8"));
const electronDist = r("node_modules/electron/dist");
const stage = r("dist/electron-stage");
const appSource = r("dist/electron-app");
const release = r("release/YTMRemote");
const exeName = "YTM Remote.exe";

for (const required of [r("dist/electron/main.cjs"), r("dist/web/index.html"), path.join(electronDist, "electron.exe")]) {
  if (!existsSync(required)) throw new Error(`Missing ${path.relative(root, required)}: build first (npm run build:web, build-electron --release, npm ci)`);
}
const removeInside = (dir, parent) => {
  if (!path.resolve(dir).startsWith(path.resolve(parent) + path.sep)) throw new Error(`Refusing to remove ${dir}`);
  rmSync(dir, { recursive: true, force: true });
};

// 1. Electron runtime, renamed.
removeInside(stage, r("dist"));
cpSync(electronDist, stage, { recursive: true });
rmSync(path.join(stage, "resources", "default_app.asar"), { force: true });
renameSync(path.join(stage, "electron.exe"), path.join(stage, exeName));
renameSync(path.join(stage, "LICENSE"), path.join(stage, "LICENSE.electron.txt"));

// 2. The app itself, packed into resources/app.asar.
removeInside(appSource, r("dist"));
mkdirSync(appSource, { recursive: true });
writeFileSync(path.join(appSource, "package.json"), JSON.stringify({
  name: "ytm-remote", productName: "YTM Remote", version, private: true, main: "main.cjs",
}, null, 2));
cpSync(r("dist/electron/main.cjs"), path.join(appSource, "main.cjs"));
await createPackage(appSource, path.join(stage, "resources", "app.asar"));

// 3. Web UI served by the phone server (outside the asar, read with plain fs).
cpSync(r("dist/web"), path.join(stage, "resources", "web"), { recursive: true });

// 4. Executable identity: icon and version information.
const exe = path.join(stage, exeName);
await rcedit(exe, {
  icon: r("build/app.ico"),
  "file-version": `${version}.0`,
  "product-version": `${version}.0`,
  "version-string": {
    FileDescription: "YTM Remote",
    ProductName: "YTM Remote",
    CompanyName: "Varmax",
    LegalCopyright: "© 2026 Varmax",
    OriginalFilename: exeName,
    InternalName: "YTM Remote",
  },
});

// 5. Hardening: the exe can only run this app, never act as a Node.js runtime or take a debugger from the command line.
await flipFuses(exe, {
  version: FuseVersion.V1,
  [FuseV1Options.RunAsNode]: false,
  [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
  [FuseV1Options.EnableNodeCliInspectArguments]: false,
  [FuseV1Options.OnlyLoadAppFromAsar]: true,
  [FuseV1Options.EnableCookieEncryption]: true,
  [FuseV1Options.GrantFileProtocolExtraPrivileges]: false,
});

// 6. Notices.
const licenses = path.join(stage, "licenses");
mkdirSync(licenses, { recursive: true });
cpSync(r("dist/electron/main.cjs.LEGAL.txt"), path.join(stage, "THIRD_PARTY_LICENSES.txt"));
if (existsSync(r("dist/web/.vite/license.md"))) cpSync(r("dist/web/.vite/license.md"), path.join(licenses, "web.md"));
const meta = existsSync(r("dist/electron/meta.json")) ? JSON.parse(readFileSync(r("dist/electron/meta.json"), "utf8")) : { inputs: {} };
const packages = [...new Set(Object.keys(meta.inputs)
  .map(p => /^(?:.*[\\/])?node_modules[\\/](?:@[^\\/]+[\\/])?[^\\/]+/.exec(p)?.[0])
  .filter(Boolean))].sort();
let notices = "Notices for dependencies bundled in the app.\n";
for (const dir of packages) {
  for (const name of ["LICENSE", "LICENSE.md", "LICENSE.txt", "license", "license.md", "LICENCE", "NOTICE", "COPYING"]) {
    const file = r(dir, name);
    if (existsSync(file)) notices += `\n${dir}/${name}\n${readFileSync(file, "utf8")}\n`;
  }
}
writeFileSync(path.join(licenses, "app-dependencies.txt"), notices);
cpSync(r("README.md"), path.join(stage, "README.md"));

// 7. Replace release/YTMRemote.
removeInside(release, r("release"));
mkdirSync(path.dirname(release), { recursive: true });
cpSync(stage, release, { recursive: true });
removeInside(stage, r("dist"));
removeInside(appSource, r("dist"));
console.log(`Release: ${release} (${version})`);
