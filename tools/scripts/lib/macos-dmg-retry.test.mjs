import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { attachedDevices, listTemporaryDmgs, shouldRetryDmg } from "./macos-dmg-retry.mjs";

test("finds only the temporary images left by the DMG script", () => {
  const directory = mkdtempSync(join(tmpdir(), "moneysiren-dmg-"));
  try {
    for (const name of ["rw.12.MoneySiren Tray.dmg", "MoneySiren Tray.dmg", "rw.notes.txt"]) {
      writeFileSync(join(directory, name), "fake");
    }
    assert.deepEqual(listTemporaryDmgs(directory), ["rw.12.MoneySiren Tray.dmg"]);
    assert.deepEqual(listTemporaryDmgs(join(directory, "missing")), []);
  } finally {
    rmSync(directory, { recursive: true });
  }
});

test("returns the whole-disk device of the matching image only", () => {
  const info = [
    "framework       : 1",
    "================================================",
    "image-path      : /build/other.dmg",
    "/dev/disk5\tGUID_partition_scheme\t",
    "================================================",
    "image-path      : /build/rw.12.MoneySiren Tray.dmg",
    "/dev/disk16\tGUID_partition_scheme\t",
    "/dev/disk16s1\t48465300\t/Volumes/dmg.fake",
  ].join("\n");
  assert.deepEqual(attachedDevices(info, "/build/rw.12.MoneySiren Tray.dmg"), ["/dev/disk16"]);
  assert.deepEqual(attachedDevices(info, "/build/missing.dmg"), []);
});

test("retries only when this build left a new temporary image", () => {
  assert.equal(shouldRetryDmg({ status: 1, before: [], after: ["rw.2.a.dmg"] }), true);
  assert.equal(shouldRetryDmg({ status: 1, before: ["rw.1.a.dmg"], after: ["rw.1.a.dmg"] }), false);
  assert.equal(shouldRetryDmg({ status: 0, before: [], after: ["rw.2.a.dmg"] }), false);
});
