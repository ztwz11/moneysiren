import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

// Build-time download only. The installed app never downloads executable code.
const root = resolve(import.meta.dirname, "../..");
const tray = join(root, "apps/tray");
const nodeVersion = "24.15.0";
const arch = process.arch;
if (process.platform !== "darwin" || !["arm64", "x64"].includes(arch)) {
  throw new Error("Build the macOS app on an arm64 or x64 Mac.");
}
const args = process.argv.slice(2);
if (args.some((arg) => !["--prepare-only", "--skip-web-build"].includes(arg))) {
  throw new Error("Usage: build-macos-app.mjs [--prepare-only] [--skip-web-build]");
}
function run(command, values, options = {}) {
  const result = spawnSync(command, values, { cwd: root, stdio: "inherit", ...options });
  if (result.status !== 0) throw new Error(`${command} failed (${result.status ?? "spawn error"}).`);
}
if (!args.includes("--skip-web-build")) run(process.execPath, ["tools/scripts/run-pnpm.mjs", "--filter", "@moneysiren/web", "build"]);
run(process.execPath, ["tools/scripts/package-web-runtime.mjs"]);

const staging = join(tray, ".tmp", `macos-${arch}`);
const resources = join(staging, "native-runtime");
mkdirSync(join(resources, "bin"), { recursive: true });
const filename = `node-v${nodeVersion}-darwin-${arch}.tar.gz`;
const base = `https://nodejs.org/dist/v${nodeVersion}`;
async function fetchChecked(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Could not download build dependency (${response.status}).`);
  return response;
}
const checksums = await (await fetchChecked(`${base}/SHASUMS256.txt`)).text();
const expected = checksums.split("\n").map((line) => line.trim().split(/\s+/))
  .find((parts) => parts[1] === filename)?.[0];
if (!/^[a-f0-9]{64}$/.test(expected ?? "")) throw new Error("Missing official Node checksum.");
const archive = join(staging, filename);
if (!existsSync(archive) || createHash("sha256").update(readFileSync(archive)).digest("hex") !== expected) {
  const bytes = Buffer.from(await (await fetchChecked(`${base}/${filename}`)).arrayBuffer());
  if (createHash("sha256").update(bytes).digest("hex") !== expected) throw new Error("Node checksum mismatch.");
  writeFileSync(archive, bytes);
}
run("tar", ["-xzf", archive, "-C", staging]);
const nodeRoot = join(staging, `node-v${nodeVersion}-darwin-${arch}`);
copyFileSync(join(nodeRoot, "bin/node"), join(resources, "bin/node"));
chmodSync(join(resources, "bin/node"), 0o755);
copyFileSync(join(nodeRoot, "LICENSE"), join(resources, "NODE-LICENSE.txt"));
copyFileSync(join(root, "tools/scripts/lib/desktop-parent-watch.cjs"), join(resources, "parent-watch.cjs"));
// package-web-runtime produces a fresh directory; use a unique staging directory
// for its resources so removed files cannot survive incremental packaging.
const webDestination = join(staging, `web-${Date.now()}`);
cpSync(join(root, "dist/web-runtime/moneysiren-web-runtime"), webDestination, { recursive: true });
const identity = process.env.APPLE_SIGNING_IDENTITY?.trim() || "-";
function signNativeLibraries(directory) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) signNativeLibraries(path);
    else if (entry.isFile() && /\.(node|dylib)$/.test(entry.name)) {
      const magic = readFileSync(path).subarray(0, 4).toString("hex");
      if (["cffaedfe", "cefaedfe", "cafebabe", "bebafeca", "cafebabf"].includes(magic)) {
        run("codesign", ["--force", "--sign", identity, ...(identity === "-" ? [] : ["--timestamp"]), path]);
      }
    }
  }
}
signNativeLibraries(webDestination);
run("codesign", ["--force", "--sign", identity, "--options", "runtime", "--entitlements",
  join(tray, "src-tauri/Entitlements.plist"), ...(identity === "-" ? [] : ["--timestamp"]), join(resources, "bin/node")]);
const config = {
  bundle: {
    macOS: { signingIdentity: identity },
    resources: {
      [join(resources, "bin/node")]: "native-runtime/bin/node",
      [join(resources, "NODE-LICENSE.txt")]: "native-runtime/NODE-LICENSE.txt",
      [join(resources, "parent-watch.cjs")]: "native-runtime/parent-watch.cjs",
      [webDestination + "/"]: "native-runtime/web/",
    },
  },
};
const configPath = join(tray, ".tmp/tauri-macos-runtime.json");
writeFileSync(configPath, JSON.stringify(config, null, 2) + "\n");
writeFileSync(join(staging, "provenance.json"), JSON.stringify({ nodeVersion, arch, url: `${base}/${filename}`, sha256: expected }, null, 2) + "\n");
if (!args.includes("--prepare-only")) {
  run(process.execPath, ["tools/scripts/run-pnpm.mjs", "--filter", "@moneysiren/tray", "tauri:build", "--ci", "--config", configPath, "--bundles", "app,dmg"]);
  const output = join(tray, "src-tauri/target/release/bundle/macos");
  run(process.execPath, ["tools/scripts/verify-macos-bundle.mjs", join(output, "MoneySiren Tray.app")]);
  const release = join(root, "dist/macos");
  mkdirSync(release, { recursive: true });
  const appArchive = `MoneySiren.Tray-macos-${arch}.tar.gz`;
  run("tar", ["-czf", join(release, appArchive), "-C", output, "MoneySiren Tray.app"]);
  writeFileSync(join(release, "moneysiren-tray-macos-SHA256SUMS.txt"),
    `${createHash("sha256").update(readFileSync(join(release, appArchive))).digest("hex")}  ${appArchive}\n`);
  console.log(`Mac app and DMG built; npm-compatible archive: dist/macos/${appArchive}`);
}
