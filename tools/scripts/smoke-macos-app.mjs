import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { setTimeout as delay } from "node:timers/promises";

const root = resolve(import.meta.dirname, "../..");
const app = resolve(process.argv[2] ?? join(root, "apps/tray/src-tauri/target/release/bundle/macos/MoneySiren Tray.app"));
const workspace = await mkdtemp(join(tmpdir(), "moneysiren-native-smoke-"));
const home = join(workspace, "home");
const data = join(workspace, "data");
await mkdir(home); await mkdir(data);
const env = {
  PATH: "/usr/bin:/bin:/usr/sbin:/sbin", HOME: home, TMPDIR: workspace,
  MONEYSIREN_DESKTOP_DATA_DIR: data, MONEYSIREN_DB_PATH: join(data, "moneysiren.sqlite"),
  MONEYSIREN_NOTIFICATION_PREFS_PATH: join(data, "preferences.json"),
  MONEYSIREN_CREDENTIAL_BACKEND: "vault", MONEYSIREN_CREDENTIAL_VAULT_PATH: join(data, "credentials.json"),
  MONEYSIREN_LOCALE: "ko", MONEYSIREN_SKIP_STARTUP_INTRO: "true", CI: "true",
};
const cli = join(root, "apps/cli/dist/apps/cli/src/index.js");
const sync = spawnSync(process.execPath, [cli, "sync", "--provider", "mock"], { cwd: workspace, env, stdio: "ignore" });
assert.equal(sync.status, 0, "mock fixture setup");
// Tauri's executable name may follow binaryName/productName on different CLI versions.
const info = spawnSync("/usr/libexec/PlistBuddy", ["-c", "Print :CFBundleExecutable", join(app, "Contents/Info.plist")], { encoding: "utf8" });
assert.equal(info.status, 0);
const executable = join(app, "Contents/MacOS", info.stdout.trim());
const child = spawn(executable, [], { cwd: workspace, env, stdio: "ignore", detached: true });
let state;
let keepOpen = false;
try {
  const deadline = Date.now() + 60000;
  while (Date.now() < deadline) {
    assert.equal(child.exitCode, null, "native app exited before readiness");
    try { state = JSON.parse(await readFile(join(data, "native-runtime.json"), "utf8")); break; } catch {}
    await delay(250);
  }
  assert.ok(state, "native runtime became ready without an external server or Node on PATH");
  const base = `http://127.0.0.1:${state.port}`;
  const health = await (await fetch(`${base}/api/local/health`)).json();
  assert.equal(health.runtimePid, state.serverPid);
  assert.equal(health.product, "MoneySiren");
  assert.equal((await fetch(`${base}/hud?locale=ko`)).status, 200);
  // These cacheable routes make Next write to its server directory when disk caching is on.
  assert.equal((await fetch(`${base}/moneysiren-smoke-missing-page`)).status, 404);
  assert.equal((await fetch(`${base}/icon.png`)).status, 200);
  await delay(1000);
  const signature = spawnSync("/usr/bin/codesign", ["--verify", "--deep", "--strict", app], { encoding: "utf8" });
  assert.equal(signature.status, 0, `running the app must not change its signed bundle: ${signature.stderr}`);
  const duplicate = spawn(executable, ["--show-hud"], { cwd: workspace, env, stdio: "ignore" });
  const duplicateExit = await Promise.race([
    new Promise((resolve) => duplicate.on("exit", resolve)),
    delay(5000).then(() => { duplicate.kill(); throw new Error("duplicate app did not exit"); }),
  ]);
  assert.equal(duplicateExit, 0, "second launch restores the first instance");
  const after = JSON.parse(await readFile(join(data, "native-runtime.json"), "utf8"));
  assert.equal(after.appPid, state.appPid);
  assert.equal(after.serverPid, state.serverPid);
  console.log("PASS: standalone startup, isolated mock data, bundled Node, HUD HTTP rendering, unchanged signed bundle, single instance.");
  if (process.argv.includes("--keep-open")) {
    await mkdir(join(root, ".tmp"), { recursive: true });
    await writeFile(join(root, ".tmp/macos-smoke-session.json"), JSON.stringify({ workspace, data, ...state }, null, 2));
    keepOpen = true;
    child.unref();
    console.log("Mock app kept open for native UI verification.");
  }
} finally {
  if (!keepOpen) {
    child.kill("SIGTERM");
    if (state) {
      await delay(2500);
      assert.throws(() => process.kill(state.serverPid, 0), "owned server must exit when its parent is terminated");
      console.log("PASS: forced-exit child cleanup.");
    }
  }
}
