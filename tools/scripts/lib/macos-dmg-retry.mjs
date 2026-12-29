import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { join } from "node:path";

// Tauri's DMG script gives up when macOS keeps the temporary volume busy for
// more than about six seconds. It then leaves its writable "rw.<pid>.*.dmg" behind.
export function listTemporaryDmgs(bundleDirectory) {
  if (!existsSync(bundleDirectory)) return [];
  return readdirSync(bundleDirectory).filter((name) => /^rw\.\d+\..+\.dmg$/.test(name));
}

export function attachedDevices(hdiutilInfo, imagePath) {
  return hdiutilInfo.split(/^=+$/m)
    .filter((section) => section.split("\n").some((line) => /^image-path\s*:/.test(line) &&
      line.slice(line.indexOf(":") + 1).trim() === imagePath))
    .flatMap((section) => section.match(/^\/dev\/disk\d+(?=\s|$)/m) ?? []);
}

export function shouldRetryDmg({ status, before, after }) {
  return status !== 0 && after.some((name) => !before.includes(name));
}

// Only touches images that this build created. They are discarded, so a forced
// detach cannot lose anything.
export function removeTemporaryDmgs(bundleDirectory, names) {
  for (const name of names) {
    const path = join(realpathSync(bundleDirectory), name);
    const info = spawnSync("hdiutil", ["info"], { encoding: "utf8" }).stdout ?? "";
    for (const device of attachedDevices(info, path)) {
      const result = spawnSync("hdiutil", ["detach", device, "-force"], { stdio: "ignore" });
      if (result.status !== 0) throw new Error(`Could not detach the temporary disk image ${device}.`);
    }
    rmSync(path, { force: true });
  }
}
