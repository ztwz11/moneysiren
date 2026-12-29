import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
const root = resolve(import.meta.dirname, "../../apps/tray/.tmp");
const signingPath = resolve(root, "tauri-signing-macos.json");
const signing = JSON.parse(readFileSync(signingPath, "utf8"));
const runtime = JSON.parse(readFileSync(resolve(root, "tauri-macos-runtime.json"), "utf8"));
signing.bundle = { ...signing.bundle, resources: runtime.bundle.resources };
if (!signing.bundle.macOS?.signingIdentity) {
  signing.bundle.macOS = { ...signing.bundle.macOS, signingIdentity: runtime.bundle.macOS.signingIdentity };
}
writeFileSync(signingPath, JSON.stringify(signing, null, 2) + "\n");
