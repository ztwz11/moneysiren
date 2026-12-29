import { describe, expect, it } from "vitest";
import { launchMacApp, type LaunchMacAppOptions } from "./mac-app.js";

const runtime = { appPid: 10, serverPid: 11, port: 23456 };

function options(overrides: Partial<LaunchMacAppOptions> = {}): LaunchMacAppOptions & { opened: string[][] } {
  const opened: string[][] = [];
  return {
    opened,
    appPath: "/Applications/MoneySiren Tray.app",
    env: {},
    fileExists: async () => true,
    open: async (args) => { opened.push([...args]); },
    findRuntime: async () => runtime,
    timeoutMs: 20,
    pollMs: 1,
    ...overrides,
  };
}

describe("Mac app launcher", () => {
  it("opens the installed app and waits for its server", async () => {
    let checks = 0;
    const input = options({ findRuntime: async () => (++checks < 3 ? null : runtime), timeoutMs: 1_000 });
    expect(await launchMacApp(input)).toEqual({ status: "ready", runtime });
    expect(input.opened).toEqual([["/Applications/MoneySiren Tray.app"]]);
  });

  it("does not open anything when no self-contained app is installed", async () => {
    for (const overrides of [{ appPath: null }, { appPath: "/tmp/moneysiren" }, { fileExists: async () => false }]) {
      const input = options(overrides);
      expect(await launchMacApp(input)).toEqual({ status: "not-installed" });
      expect(input.opened).toEqual([]);
    }
  });

  it("forwards data locations but not credentials", async () => {
    const input = options({ env: { MONEYSIREN_DB_PATH: "/tmp/a.sqlite", OPENAI_ADMIN_KEY: "placeholder" } });
    await launchMacApp(input);
    expect(input.opened).toEqual([["--env", "MONEYSIREN_DB_PATH=/tmp/a.sqlite", "/Applications/MoneySiren Tray.app"]]);
  });

  it("reports an app that cannot open or never becomes ready", async () => {
    expect(await launchMacApp(options({ open: async () => { throw new Error("no"); } }))).toMatchObject({ status: "failed" });
    expect(await launchMacApp(options({ findRuntime: async () => null }))).toMatchObject({ status: "failed" });
  });
});
