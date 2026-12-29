import { describe, expect, it } from "vitest";
import { desktopBackgroundSpawnOptions, findNativeMacRuntime } from "./desktop-runtime.js";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

describe("desktop runtime launcher", () => {
  it("reuses only a live native runtime with a matching product, protocol, and server process", async () => {
    const directory = await mkdtemp(join(tmpdir(), "moneysiren-native-discovery-"));
    try {
      const state = { version: 1, product: "MoneySiren", appPid: process.pid, serverPid: process.pid, port: 23456 };
      await writeFile(join(directory, "native-runtime.json"), JSON.stringify(state));
      const health = { product: "MoneySiren", desktopProtocol: 1, runtimePid: process.pid, status: "ok", loopbackOnly: true };
      const context = { env: { MONEYSIREN_DESKTOP_DATA_DIR: directory }, fetch: async () => Response.json(health) };
      expect(await findNativeMacRuntime(context)).toEqual({ appPid: process.pid, serverPid: process.pid, port: 23456 });
      health.runtimePid = process.pid + 1;
      expect(await findNativeMacRuntime(context)).toBeNull();
      health.runtimePid = process.pid;
      health.desktopProtocol = 2;
      expect(await findNativeMacRuntime(context)).toBeNull();
      health.desktopProtocol = 1;
      await writeFile(join(directory, "native-runtime.json"), JSON.stringify({ ...state, port: 65536 }));
      expect(await findNativeMacRuntime(context)).toBeNull();
      await writeFile(join(directory, "native-runtime.json"), "invalid JSON");
      expect(await findNativeMacRuntime(context)).toBeNull();
    } finally { await rm(directory, { recursive: true, force: true }); }
  });
  it("detaches Windows runtime processes while hiding their console windows", () => {
    expect(desktopBackgroundSpawnOptions("win32")).toEqual({
      detached: true,
      stdio: "ignore",
      windowsHide: true,
    });
  });

  it("detaches runtime processes on POSIX platforms", () => {
    expect(desktopBackgroundSpawnOptions("darwin")).toEqual({
      detached: true,
      stdio: "ignore",
      windowsHide: true,
    });
    expect(desktopBackgroundSpawnOptions("linux")).toEqual({
      detached: true,
      stdio: "ignore",
      windowsHide: true,
    });
  });
});
