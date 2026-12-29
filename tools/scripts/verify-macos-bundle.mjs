import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve, join } from "node:path";

const app = resolve(process.argv[2] ?? "apps/tray/src-tauri/target/release/bundle/macos/MoneySiren Tray.app");
const resources = join(app, "Contents/Resources/native-runtime");
for (const file of ["bin/node", "NODE-LICENSE.txt", "parent-watch.cjs", "web/apps/web/server.js", "web/apps/web/.next/BUILD_ID"]) {
  assert.ok(existsSync(join(resources, file)), `Mac bundle missing required runtime file: ${file}`);
}
const version = spawnSync(join(resources, "bin/node"), ["--version"], { encoding: "utf8", env: { PATH: "/usr/bin:/bin" } });
assert.equal(version.status, 0, "bundled Node must run without a system installation");
assert.equal(version.stdout.trim(), "v24.15.0", "bundled Node must match the pinned build dependency");
const signature = spawnSync("/usr/bin/codesign", ["--verify", "--deep", "--strict", app], { stdio: "inherit" });
assert.equal(signature.status, 0, "bundle and nested signatures must be internally valid");
console.log("Mac bundle integrity passed (not a Developer ID/notarization check).");
