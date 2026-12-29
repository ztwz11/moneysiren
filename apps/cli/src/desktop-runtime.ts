import { execFile, spawn } from "node:child_process";
import { constants } from "node:fs";
import { access, mkdir, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { homedir } from "node:os";
import { basename, dirname, extname, join, posix, resolve, win32 } from "node:path";
import { promisify } from "node:util";
import {
  installedDesktopAppCandidates,
  resolveConfiguredDesktopAppPath,
} from "../../../packages/runtime/src/index.js";
import type { CliExecutionContext } from "./cli.js";
import { launchMacApp, type LaunchMacAppResult, type NativeMacRuntime } from "./mac-app.js";
import { resolveReleaseInstallDir } from "./release-installer.js";

const execFileAsync = promisify(execFile);
const DEFAULT_WEB_PORT = 3000;
const DEFAULT_HEALTH_TIMEOUT_MS = 30_000;
const DEFAULT_PORT_FALLBACK_ATTEMPTS = 20;

function dashboardUrlForPort(port: number): string {
  return `http://127.0.0.1:${port}/`;
}

export interface StartWebRuntimeOptions {
  openBrowser: boolean;
  port?: number;
}

export interface StartHudOptions {
  port?: number;
}

export interface DesktopRuntimeStatus {
  statePath: string;
  web: DesktopProcessStatus;
  hud: DesktopProcessStatus;
}

export interface DesktopProcessStatus {
  target: "web" | "hud";
  status: "running" | "not-running" | "not-managed" | "stale";
  pid?: number;
  detail: string;
}

export interface StopDesktopRuntimeOptions {
  hud: boolean;
  web: boolean;
}

export interface StopDesktopRuntimeResult {
  target: "web" | "hud";
  status: "stopped" | "not-running" | "not-managed" | "stale" | "failed";
  pid?: number;
  detail: string;
}

export type DesktopRuntimeResult =
  | {
      status: "running" | "started";
      dashboardUrl: string;
      port: number;
      pid?: number;
      notes: readonly string[];
    }
  | DesktopRuntimeUnavailableResult;

export type DesktopShellResult =
  | {
      status: "opened" | "started";
      executablePath: string;
      pid?: number;
      notes: readonly string[];
    }
  | DesktopRuntimeUnavailableResult;

export interface DesktopRuntimeUnavailableResult {
  status: "unavailable";
  reason: string;
  guidance: readonly string[];
}

export interface CliDesktopRuntimeAdapter {
  startWebRuntime(options: StartWebRuntimeOptions): Promise<DesktopRuntimeResult>;
  startHud(options: StartHudOptions): Promise<DesktopShellResult>;
  /** Opens the self-contained desktop app, or returns null where there is none to open. */
  openDesktopApp?(): Promise<DesktopShellResult | null>;
  status(): Promise<DesktopRuntimeStatus>;
  stop(options: StopDesktopRuntimeOptions): Promise<readonly StopDesktopRuntimeResult[]>;
}

interface InstallManifest {
  assets: readonly InstallManifestAsset[];
}

interface InstallManifestAsset {
  surface: "web" | "hud";
  name: string;
  path: string;
}

interface ResolvedExecutable {
  command: string;
  args: readonly string[];
  executablePath: string;
  cwd?: string;
}

interface DesktopRuntimeState {
  version: 1;
  updatedAt: string;
  web?: ManagedDesktopProcess;
  hud?: ManagedDesktopProcess;
}

interface ManagedDesktopProcess {
  pid: number;
  startedAt: string;
  port?: number;
  dashboardUrl?: string;
  executablePath?: string;
}

interface StartedBackgroundProcess {
  pid?: number;
  notes?: readonly string[];
}

const DESKTOP_STATE_ENV_KEY = "MONEYSIREN_DESKTOP_RUNTIME_STATE_PATH";
const LOCALE_ENV_KEY = "MONEYSIREN_LOCALE";
const LOCALE_ENV_KEYS = [
  LOCALE_ENV_KEY,
  "LANGUAGE",
  "LC_ALL",
  "LC_MESSAGES",
  "LANG",
  "MONEYSIREN_LANGUAGE",
] as const;
const STOP_TIMEOUT_MS = 3_000;

export function desktopBackgroundSpawnOptions(platform: NodeJS.Platform = process.platform): {
  detached: boolean;
  stdio: "ignore";
  windowsHide: true;
} {
  return {
    // The local web and HUD shells must outlive the short-lived CLI process.
    // windowsHide keeps Windows console children hidden while detached lets them survive.
    detached: true,
    stdio: "ignore",
    windowsHide: true,
  };
}

async function startHiddenWebRuntimeProcess(input: {
  command: string;
  args: readonly string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
}): Promise<StartedBackgroundProcess> {
  if (process.platform === "win32") {
    try {
      return await startWindowsHiddenProcess(input);
    } catch {
      return startDetachedWebRuntimeProcess(input, [
        "PowerShell hidden launcher was unavailable; used the direct detached Windows fallback.",
      ]);
    }
  }

  return startDetachedWebRuntimeProcess(input);
}

function startDetachedWebRuntimeProcess(input: {
  command: string;
  args: readonly string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
}, notes: readonly string[] = []): StartedBackgroundProcess {
  const child = spawn(input.command, input.args, {
    cwd: input.cwd,
    ...desktopBackgroundSpawnOptions(),
    env: input.env,
  });

  child.unref();
  return {
    ...(child.pid === undefined ? {} : { pid: child.pid }),
    ...(notes.length === 0 ? {} : { notes }),
  };
}

async function startWindowsHiddenProcess(input: {
  command: string;
  args: readonly string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
}): Promise<StartedBackgroundProcess> {
  const argumentList = input.args.map(quoteWindowsCommandLineArgument).join(" ");
  const script = [
    "$ErrorActionPreference = 'Stop'",
    `$p = Start-Process -FilePath ${quotePowerShellString(input.command)} -ArgumentList ${quotePowerShellString(argumentList)} -WorkingDirectory ${quotePowerShellString(input.cwd)} -WindowStyle Hidden -PassThru`,
    "[Console]::Out.WriteLine($p.Id)",
  ].join("\n");
  const encoded = Buffer.from(script, "utf16le").toString("base64");
  const { stdout } = await execFileAsync("powershell.exe", [
    "-NoProfile",
    "-NonInteractive",
    "-ExecutionPolicy",
    "Bypass",
    "-EncodedCommand",
    encoded,
  ], {
    cwd: input.cwd,
    env: input.env,
    timeout: 15_000,
    windowsHide: true,
  });
  const pid = Number.parseInt(stdout.trim(), 10);

  return Number.isSafeInteger(pid) && pid > 0 ? { pid } : {};
}

export function createFallbackDesktopRuntimeAdapter(context: CliExecutionContext): CliDesktopRuntimeAdapter {
  return {
    async startWebRuntime(options) {
      const existingStatus = await readDesktopRuntimeStatus(context);
      const existingPort = parsePortFromUrl(existingStatus.web.detail);

      if (existingStatus.web.status === "running" && existingPort !== null) {
        return {
          status: "running",
          dashboardUrl: existingStatus.web.detail,
          port: existingPort,
          ...(existingStatus.web.pid === undefined ? {} : { pid: existingStatus.web.pid }),
          notes: ["Existing local dashboard runtime is healthy."],
        };
      }

      const requestedPort = options.port ?? configuredPort(context.env);
      if (process.platform === "darwin" && options.port === undefined && trimToNull(context.env.PORT) === null) {
        const native = await findNativeMacRuntime(context);
        if (native !== null) {
          return { status: "running", dashboardUrl: dashboardUrlForPort(native.port), port: native.port,
            pid: native.serverPid, notes: ["Using the local runtime owned by the MoneySiren Mac app."] };
        }
      }
      const requestedDashboardUrl = dashboardUrlForPort(requestedPort);
      const requestedHealthUrl = `http://127.0.0.1:${requestedPort}/api/local/health`;

      if (await isWebRuntimeHealthy(requestedHealthUrl, context.fetch)) {
        const status = await readDesktopRuntimeStatus(context);

        return {
          status: "running",
          dashboardUrl: requestedDashboardUrl,
          port: requestedPort,
          ...(status.web.status === "running" && status.web.pid !== undefined ? { pid: status.web.pid } : {}),
          notes: ["Existing local dashboard runtime is healthy."],
        };
      }

      if (process.platform === "darwin" && options.port === undefined && trimToNull(context.env.PORT) === null &&
        trimToNull(context.env.MONEYSIREN_WEB_RUNTIME_DIR) === null) {
        const { result } = await launchInstalledMacApp(context);

        if (result.status === "failed") {
          return macAppUnavailable(result.reason);
        }

        if (result.status === "ready") {
          return {
            status: "started",
            dashboardUrl: dashboardUrlForPort(result.runtime.port),
            port: result.runtime.port,
            pid: result.runtime.serverPid,
            notes: ["Opened the MoneySiren Mac app and using its local runtime."],
          };
        }
      }

      const portSelection = await selectWebRuntimePort({
        explicitPort: options.port !== undefined || trimToNull(context.env.PORT) !== null,
        fetchImpl: context.fetch,
        requestedPort,
      });

      if (portSelection.status === "unavailable") {
        return portSelection;
      }

      if (portSelection.status === "running") {
        return {
          status: "running",
          dashboardUrl: portSelection.dashboardUrl,
          port: portSelection.port,
          notes: portSelection.notes,
        };
      }

      const { port } = portSelection;
      const dashboardUrl = dashboardUrlForPort(port);
      const healthUrl = `http://127.0.0.1:${port}/api/local/health`;

      const startScript = await resolveWebRuntimeStartScript(context);

      if (startScript.status === "unavailable") {
        return startScript;
      }

      const desktopExecutable = await resolveDesktopExecutable(context);
      const desktopAppEnvironment = isUnavailable(desktopExecutable)
        ? {}
        : { MONEYSIREN_DESKTOP_APP: desktopExecutable.executablePath };

      const webProcess = await startHiddenWebRuntimeProcess({
        command: process.execPath,
        args: [startScript.path],
        cwd: dirname(startScript.path),
        env: {
          ...process.env,
          ...context.env,
          ...desktopAppEnvironment,
          HOSTNAME: "127.0.0.1",
          PORT: String(port),
        },
      });

      if (!await waitForWebRuntime(healthUrl, context.fetch, DEFAULT_HEALTH_TIMEOUT_MS)) {
        const processStillRunning = webProcess.pid !== undefined && isProcessAlive(webProcess.pid);
        const portIsClaimed = !await isTcpPortAvailable(port);

        if (processStillRunning && portIsClaimed) {
          portSelection.notes = [
            ...portSelection.notes,
            "Web runtime is still warming up; opening the dashboard URL while it finishes starting.",
          ];
        } else {
          return {
            status: "unavailable",
            reason: "Started the local web runtime, but the health check did not become ready.",
            guidance: [
              `Check ${dashboardUrl} in your browser.`,
              "If the port is already in use, run `msiren start --port <port>`.",
            ],
          };
        }
      }

      let webNotes = [
        ...portSelection.notes,
        ...startScript.notes,
        ...(webProcess.notes ?? []),
      ];

      if (webProcess.pid !== undefined) {
        const stateNote = await updateDesktopRuntimeState(context, (state) => ({
          ...state,
          web: {
            pid: webProcess.pid as number,
            port,
            dashboardUrl,
            startedAt: new Date().toISOString(),
          },
        }));

        if (stateNote !== null) {
          webNotes = [...webNotes, stateNote];
        }
      }

      return {
        status: "started",
        dashboardUrl,
        port,
        ...(webProcess.pid === undefined ? {} : { pid: webProcess.pid }),
        notes: webNotes,
      };
    },

    async openDesktopApp() {
      if (process.platform !== "darwin") {
        return null;
      }

      const wasRunning = await findNativeMacRuntime(context) !== null;
      const { appPath, result } = await launchInstalledMacApp(context);

      if (result.status === "not-installed") {
        return null;
      }

      if (result.status === "failed") {
        return macAppUnavailable(result.reason);
      }

      return {
        status: wasRunning ? "opened" : "started",
        executablePath: appPath,
        pid: result.runtime.appPid,
        notes: [],
      };
    },

    async startHud(options) {
      const executable = await resolveDesktopExecutable(context);
      if (process.platform === "darwin") {
        const native = await findNativeMacRuntime(context);
        if (native !== null) {
          await execFileAsync("/usr/bin/open", ["-b", "dev.moneysiren.tray"]);
          return { status: "opened", executablePath: isUnavailable(executable) ? "MoneySiren Tray.app" : executable.executablePath,
            pid: native.appPid, notes: ["Restored the running MoneySiren Mac app."] };
        }
      }
      const status = await readDesktopRuntimeStatus(context);

      if (status.hud.status === "running" && status.hud.pid !== undefined) {
        if (isUnavailable(executable) || sameDesktopExecutable(status.hud.detail, executable.executablePath)) {
          if (process.platform === "darwin" && !isUnavailable(executable)) {
            const restore = spawn(executable.command, [...executable.args, "--show-hud"], desktopBackgroundSpawnOptions());
            restore.on("error", () => {});
            restore.unref();
          }
          return {
            status: "opened",
            executablePath: status.hud.detail,
            pid: status.hud.pid,
            notes: ["Existing desktop HUD shell is already running."],
          };
        }

        context.stdout("Existing HUD record points to an older executable; launching the installed HUD artifact.");
      }

      if (isUnavailable(executable)) {
        return executable;
      }

      const child = spawn(executable.command, executable.args, {
        ...(executable.cwd === undefined ? {} : { cwd: executable.cwd }),
        ...desktopBackgroundSpawnOptions(),
        env: {
          ...process.env,
          ...context.env,
          MONEYSIREN_DESKTOP_MODE: "hud",
          MONEYSIREN_LOCALE: desktopLocale(context.env),
          MONEYSIREN_WEB_URL: `http://127.0.0.1:${options.port ?? configuredPort(context.env)}`,
        },
      });

      child.unref();

      if (child.pid !== undefined) {
        const stateNote = await updateDesktopRuntimeState(context, (state) => ({
          ...state,
          hud: {
            executablePath: executable.executablePath,
            pid: child.pid as number,
            startedAt: new Date().toISOString(),
          },
        }));
        const notes = ["Desktop HUD shell launched with MONEYSIREN_DESKTOP_MODE=hud."];

        if (stateNote !== null) {
          notes.push(stateNote);
        }

        return {
          status: "started",
          executablePath: executable.executablePath,
          pid: child.pid,
          notes,
        };
      }

      return {
        status: "started",
        executablePath: executable.executablePath,
        notes: ["Desktop HUD shell launched with MONEYSIREN_DESKTOP_MODE=hud."],
      };
    },

    async status() {
      return readDesktopRuntimeStatus(context);
    },

    async stop(options) {
      return stopDesktopRuntime(context, options);
    },
  };
}

async function launchInstalledMacApp(context: CliExecutionContext): Promise<{ appPath: string; result: LaunchMacAppResult }> {
  const executable = await resolveDesktopExecutable(context);
  const appPath = isUnavailable(executable) ? null : executable.executablePath;

  return {
    appPath: appPath ?? "",
    result: await launchMacApp({
      appPath,
      env: context.env,
      fileExists: isReadableFile,
      open: (args) => execFileAsync("/usr/bin/open", [...args]),
      findRuntime: () => findNativeMacRuntime(context),
    }),
  };
}

function macAppUnavailable(reason: string): DesktopRuntimeUnavailableResult {
  return {
    status: "unavailable",
    reason,
    guidance: ["Open MoneySiren Tray from the Applications folder, then run this command again."],
  };
}

export async function findNativeMacRuntime(context: Pick<CliExecutionContext, "env" | "fetch">): Promise<NativeMacRuntime | null> {
  const data = trimToNull(context.env.MONEYSIREN_DESKTOP_DATA_DIR) ??
    join(resolveHomeDirectory(context.env), "Library", "Application Support", "MoneySiren");
  try {
    const state = JSON.parse(await readFile(join(data, "native-runtime.json"), "utf8"));
    if (state.version !== 1 || state.product !== "MoneySiren" ||
      !Number.isInteger(state.port) || state.port < 1 || state.port > 65535 ||
      !Number.isInteger(state.appPid) || state.appPid < 1 ||
      !Number.isInteger(state.serverPid) || state.serverPid < 1 ||
      !isProcessAlive(state.appPid) || !isProcessAlive(state.serverPid)) return null;
    const response = await context.fetch(`http://127.0.0.1:${state.port}/api/local/health`, {
      signal: AbortSignal.timeout(2000), redirect: "error",
    });
    if (!response.ok) return null;
    const health = await response.json() as Record<string, unknown>;
    if (health.product !== "MoneySiren" || health.desktopProtocol !== 1 ||
      health.status !== "ok" || health.loopbackOnly !== true || health.runtimePid !== state.serverPid) return null;
    return { appPid: state.appPid, serverPid: state.serverPid, port: state.port };
  } catch { return null; }
}

async function readDesktopRuntimeStatus(context: CliExecutionContext): Promise<DesktopRuntimeStatus> {
  const statePath = resolveDesktopRuntimeStatePath(context);
  if (process.platform === "darwin") {
    const native = await findNativeMacRuntime(context);
    if (native !== null) {
      return {
        statePath,
        web: { target: "web", status: "running", pid: native.serverPid, detail: dashboardUrlForPort(native.port) },
        hud: { target: "hud", status: "running", pid: native.appPid, detail: "MoneySiren Mac app (app-managed)" },
      };
    }
  }
  const state = await readDesktopRuntimeState(context);
  const port = configuredPort(context.env);
  const statePort = state?.web?.port ?? port;
  const webHealthUrl = `http://127.0.0.1:${port}/api/local/health`;
  const managedWebHealthUrl = `http://127.0.0.1:${statePort}/api/local/health`;
  const web = await processStatus({
    context,
    detail: state?.web?.dashboardUrl ?? `http://127.0.0.1:${port}`,
    healthUrl: state?.web === undefined ? webHealthUrl : managedWebHealthUrl,
    process: state?.web,
    target: "web",
  });
  const hud = await processStatus({
    context,
    detail: state?.hud?.executablePath ?? "No managed HUD process recorded.",
    process: state?.hud,
    target: "hud",
  });

  return {
    statePath,
    web,
    hud,
  };
}

async function stopDesktopRuntime(
  context: CliExecutionContext,
  options: StopDesktopRuntimeOptions,
): Promise<readonly StopDesktopRuntimeResult[]> {
  const state = await readDesktopRuntimeState(context);
  if (process.platform === "darwin" && await findNativeMacRuntime(context) !== null && state?.web === undefined && state?.hud === undefined) {
    return (["web", "hud"] as const).filter((target) => options[target]).map((target) => ({
      target, status: "not-managed", detail: "Owned by the Mac app. Use Quit MoneySiren in its menu bar to stop it.",
    }));
  }
  const results: StopDesktopRuntimeResult[] = [];
  let nextState = state ?? emptyDesktopRuntimeState();

  if (options.web) {
    const result = state?.web === undefined && await isWebRuntimeHealthy(
      `http://127.0.0.1:${configuredPort(context.env)}/api/local/health`,
      context.fetch,
    )
      ? {
          target: "web" as const,
          status: "not-managed" as const,
          detail: "A local dashboard runtime is reachable, but no MoneySiren CLI PID is recorded. It was not stopped.",
        }
      : await stopManagedProcess("web", state?.web);
    results.push(result);

    if (result.status !== "failed") {
      const { web: _web, ...rest } = nextState;
      nextState = rest;
    }
  }

  if (options.hud) {
    const result = await stopManagedProcess("hud", state?.hud);
    results.push(result);

    if (result.status !== "failed") {
      const { hud: _hud, ...rest } = nextState;
      nextState = rest;
    }
  }

  await updateDesktopRuntimeState(context, () => nextState);
  return results;
}

async function processStatus(input: {
  context: CliExecutionContext;
  detail: string;
  healthUrl?: string;
  process: ManagedDesktopProcess | undefined;
  target: "web" | "hud";
}): Promise<DesktopProcessStatus> {
  if (input.process === undefined) {
    if (input.target === "web" && input.healthUrl !== undefined && await isWebRuntimeHealthy(input.healthUrl, input.context.fetch)) {
      return {
        target: input.target,
        status: "not-managed",
        detail: `${input.detail} is reachable, but no MoneySiren CLI PID is recorded.`,
      };
    }

    return {
      target: input.target,
      status: "not-running",
      detail: input.detail,
    };
  }

  if (!isProcessAlive(input.process.pid)) {
    return {
      target: input.target,
      status: "stale",
      pid: input.process.pid,
      detail: input.detail,
    };
  }

  if (input.target === "web" && input.healthUrl !== undefined && !await isWebRuntimeHealthy(input.healthUrl, input.context.fetch)) {
    return {
      target: input.target,
      status: "stale",
      pid: input.process.pid,
      detail: `${input.detail} is not responding to health checks.`,
    };
  }

  return {
    target: input.target,
    status: "running",
    pid: input.process.pid,
    detail: input.detail,
  };
}

async function selectWebRuntimePort(input: {
  explicitPort: boolean;
  fetchImpl: typeof fetch;
  requestedPort: number;
}): Promise<
  | {
      status: "ready";
      port: number;
      notes: readonly string[];
    }
  | {
      status: "running";
      dashboardUrl: string;
      port: number;
      notes: readonly string[];
    }
  | DesktopRuntimeUnavailableResult
> {
  const requestedAvailable = await isTcpPortAvailable(input.requestedPort);

  if (requestedAvailable) {
    return {
      status: "ready",
      port: input.requestedPort,
      notes: [],
    };
  }

  if (input.explicitPort) {
    return {
      status: "unavailable",
      reason: `Port ${input.requestedPort} is already in use, but the MoneySiren health check is not responding.`,
      guidance: [
        `Stop the process using port ${input.requestedPort}, or run \`msiren start --port <port>\`.`,
        "On Windows you can inspect the owner with `netstat -ano | findstr :3000`.",
      ],
    };
  }

  const maxPort = Math.min(65_535, input.requestedPort + DEFAULT_PORT_FALLBACK_ATTEMPTS);

  for (let port = input.requestedPort + 1; port <= maxPort; port += 1) {
    const dashboardUrl = dashboardUrlForPort(port);
    const healthUrl = `http://127.0.0.1:${port}/api/local/health`;

    if (await isWebRuntimeHealthy(healthUrl, input.fetchImpl)) {
      return {
        status: "running",
        dashboardUrl,
        port,
        notes: [`Default port ${input.requestedPort} was blocked; reusing healthy dashboard runtime on ${port}.`],
      };
    }

    if (await isTcpPortAvailable(port)) {
      return {
        status: "ready",
        port,
        notes: [`Default port ${input.requestedPort} was in use by an unresponsive process; using ${port}.`],
      };
    }
  }

  return {
    status: "unavailable",
    reason: `Port ${input.requestedPort} is already in use, and no fallback port was available.`,
    guidance: [
      `Stop the process using port ${input.requestedPort}, or run \`msiren start --port <port>\`.`,
      "On Windows you can inspect the owner with `netstat -ano | findstr :3000`.",
    ],
  };
}

async function stopManagedProcess(
  target: "web" | "hud",
  processRecord: ManagedDesktopProcess | undefined,
): Promise<StopDesktopRuntimeResult> {
  if (processRecord === undefined) {
    return {
      target,
      status: "not-running",
      detail: `No managed ${target} process is recorded.`,
    };
  }

  if (!isProcessAlive(processRecord.pid)) {
    return {
      target,
      status: "stale",
      pid: processRecord.pid,
      detail: `Removed stale ${target} process record.`,
    };
  }

  if (processRecord.pid === process.pid) {
    return {
      target,
      status: "failed",
      pid: processRecord.pid,
      detail: "Refusing to stop the current CLI process.",
    };
  }

  try {
    process.kill(processRecord.pid, "SIGTERM");
    await waitForProcessExit(processRecord.pid, STOP_TIMEOUT_MS);

    if (isProcessAlive(processRecord.pid)) {
      return {
        target,
        status: "failed",
        pid: processRecord.pid,
        detail: `${target} process did not exit after SIGTERM.`,
      };
    }

    return {
      target,
      status: "stopped",
      pid: processRecord.pid,
      detail: `${target} process stopped.`,
    };
  } catch (error) {
    if (isNodeError(error) && error.code === "ESRCH") {
      return {
        target,
        status: "stale",
        pid: processRecord.pid,
        detail: `Removed stale ${target} process record.`,
      };
    }

    return {
      target,
      status: "failed",
      pid: processRecord.pid,
      detail: error instanceof Error ? error.message : String(error),
    };
  }
}

async function resolveWebRuntimeStartScript(context: CliExecutionContext): Promise<
  | {
      status: "ready";
      path: string;
      notes: readonly string[];
    }
  | DesktopRuntimeUnavailableResult
> {
  const configured = trimToNull(context.env.MONEYSIREN_WEB_RUNTIME_DIR);

  if (configured !== null) {
    const configuredStart = await findStartScript(resolve(context.cwd, configured));

    if (configuredStart !== null) {
      return {
        status: "ready",
        path: configuredStart,
        notes: ["Using MONEYSIREN_WEB_RUNTIME_DIR."],
      };
    }

    return {
      status: "unavailable",
      reason: "MONEYSIREN_WEB_RUNTIME_DIR does not contain a MoneySiren web runtime.",
      guidance: [
        "Point MONEYSIREN_WEB_RUNTIME_DIR at the extracted moneysiren-web-runtime directory.",
        "Or run `msiren install --web` and then `msiren start`.",
      ],
    };
  }

  const installDir = resolveReleaseInstallDir({ env: context.env });
  const extractedRoot = join(installDir, "web-runtime");
  const existingStart = await findStartScript(extractedRoot) ?? await findStartScript(join(installDir, "moneysiren-web-runtime"));

  if (existingStart !== null) {
    return {
      status: "ready",
      path: existingStart,
      notes: ["Using previously extracted GitHub Release web runtime."],
    };
  }

  const manifest = await readInstallManifest(installDir);
  const webAsset = manifest?.assets.find((asset) => asset.surface === "web");

  if (webAsset === undefined) {
    return {
      status: "unavailable",
      reason: "No installed web runtime asset was found.",
      guidance: [
        "Install the release web runtime first: `msiren install --web` or `msiren install --all`.",
        "If you already extracted it manually, set MONEYSIREN_WEB_RUNTIME_DIR to that directory.",
      ],
    };
  }

  if (!await pathExists(webAsset.path)) {
    return {
      status: "unavailable",
      reason: "The installed web runtime archive listed in the manifest is missing.",
      guidance: [
        "Run `msiren install --web` again.",
        "If you moved the runtime, set MONEYSIREN_WEB_RUNTIME_DIR to the extracted directory.",
      ],
    };
  }

  try {
    await mkdir(extractedRoot, { recursive: true });
    await execFileAsync("tar", ["-xzf", webAsset.path, "-C", extractedRoot], {
      windowsHide: true,
      timeout: 120_000,
    });
  } catch (error) {
    return {
      status: "unavailable",
      reason: `Could not extract the installed web runtime archive: ${errorMessage(error)}`,
      guidance: [
        "Install a system tar command, or extract the moneysiren-web-runtime archive manually.",
        "Then set MONEYSIREN_WEB_RUNTIME_DIR to the extracted directory and rerun `msiren start`.",
      ],
    };
  }

  const extractedStart = await findStartScript(extractedRoot);

  if (extractedStart === null) {
    return {
      status: "unavailable",
      reason: "The extracted web runtime did not contain start.mjs.",
      guidance: [
        "Run `msiren install --web` again.",
        "If this repeats, the GitHub Release web runtime asset is incomplete.",
      ],
    };
  }

  return {
    status: "ready",
    path: extractedStart,
    notes: ["Extracted GitHub Release web runtime automatically."],
  };
}

async function resolveDesktopExecutable(context: CliExecutionContext): Promise<ResolvedExecutable | DesktopRuntimeUnavailableResult> {
  const configured = resolveConfiguredDesktopAppPath({
    cwd: context.cwd,
    env: context.env,
    platform: process.platform,
  });

  if (configured !== null) {
    const executable = await executableFromPath(configured, true);

    if (executable !== null) {
      return executable;
    }

    return {
      status: "unavailable",
      reason: "MONEYSIREN_DESKTOP_APP does not point to a runnable MoneySiren desktop app.",
      guidance: [
        "Set MONEYSIREN_DESKTOP_APP to the installed MoneySiren executable or macOS .app bundle.",
        "Or run `msiren install --hud` and use a release desktop artifact.",
      ],
    };
  }

  const installedExecutable = await findInstalledDesktopApp(context.env);

  if (installedExecutable !== null) {
    return installedExecutable;
  }

  const installDir = resolveReleaseInstallDir({ env: context.env });
  const manifest = await readInstallManifest(installDir);
  const hudAsset = manifest?.assets.find((asset) => asset.surface === "hud");

  if (hudAsset === undefined) {
    return {
      status: "unavailable",
      reason: "No installed HUD desktop artifact was found.",
      guidance: [
        "Install the desktop artifact first: `msiren install --hud`.",
        "Temporary unsigned Windows/macOS HUD preview testing: `msiren install --hud --allow-unsigned-hud`.",
        "If MoneySiren is already installed, set MONEYSIREN_DESKTOP_APP to the app path.",
      ],
    };
  }

  if (!await pathExists(hudAsset.path)) {
    return {
      status: "unavailable",
      reason: "The installed HUD artifact listed in the manifest is missing.",
      guidance: [
        "Run `msiren install --hud` again.",
        "If the desktop app is installed elsewhere, set MONEYSIREN_DESKTOP_APP to that path.",
      ],
    };
  }

  const executable = await executableFromPath(hudAsset.path, false);

  if (executable !== null) {
    return executable;
  }

  return {
    status: "unavailable",
    reason: "The installed HUD artifact is an installer or archive, not a directly runnable desktop shell.",
    guidance: [
      "Run the downloaded desktop installer once, then rerun `msiren hud`.",
      "If the installed app is not found automatically, set MONEYSIREN_DESKTOP_APP to the executable or .app path.",
      "Portable desktop artifacts can be launched directly by `msiren hud` when published.",
    ],
  };
}

async function executableFromPath(path: string, allowInstaller: boolean): Promise<ResolvedExecutable | null> {
  const pathStat = await stat(path).catch(() => null);

  if (pathStat === null) {
    return null;
  }

  if (process.platform === "darwin" && pathStat.isDirectory() && path.endsWith(".app")) {
    const executable = await findMacAppExecutable(path);

    return executable === null
      ? null
      : {
          command: executable,
          args: [],
          executablePath: path,
          cwd: dirname(executable),
        };
  }

  if (pathStat.isDirectory()) {
    const startScript = await findStartScript(path);

    return startScript === null
      ? null
      : {
          command: process.execPath,
          args: [startScript],
          executablePath: startScript,
          cwd: dirname(startScript),
        };
  }

  if (process.platform === "darwin" && /\.tar\.gz$/i.test(path)) {
    const extractRoot = join(dirname(path), "desktop");

    await mkdir(extractRoot, { recursive: true });
    await execFileAsync("tar", ["-xzf", path, "-C", extractRoot], {
      windowsHide: true,
      timeout: 120_000,
    }).catch(() => undefined);

    const app = await findFirstMacApp(extractRoot);

    return app === null ? null : executableFromPath(app, allowInstaller);
  }

  if (process.platform === "win32" && /\.(exe)$/i.test(path)) {
    const fileName = basename(path).toLowerCase();

    if (!allowInstaller && /(setup|install|installer)/i.test(fileName)) {
      return null;
    }

    return {
      command: path,
      args: [],
      executablePath: path,
      cwd: dirname(path),
    };
  }

  return null;
}

async function findInstalledDesktopApp(env: Record<string, string | undefined>): Promise<ResolvedExecutable | null> {
  for (const candidate of installedDesktopAppCandidates({
    env,
    platform: process.platform,
  })) {
    const executable = await executableFromPath(candidate, true);

    if (executable !== null) {
      return executable;
    }
  }

  return null;
}

async function readInstallManifest(installDir: string): Promise<InstallManifest | null> {
  try {
    const parsed = JSON.parse(await readFile(join(installDir, "install-manifest.json"), "utf8")) as unknown;

    if (!isRecord(parsed) || !Array.isArray(parsed.assets)) {
      return null;
    }

    return {
      assets: parsed.assets.filter(isInstallManifestAsset),
    };
  } catch {
    return null;
  }
}

function isInstallManifestAsset(value: unknown): value is InstallManifestAsset {
  return isRecord(value) &&
    (value.surface === "web" || value.surface === "hud") &&
    typeof value.name === "string" &&
    typeof value.path === "string";
}

function isUnavailable(value: ResolvedExecutable | DesktopRuntimeUnavailableResult): value is DesktopRuntimeUnavailableResult {
  return "status" in value && value.status === "unavailable";
}

function sameDesktopExecutable(left: string, right: string): boolean {
  const normalize = process.platform === "win32"
    ? (value: string) => value.replace(/\//g, "\\").toLowerCase()
    : (value: string) => value;

  return normalize(left) === normalize(right);
}

async function findStartScript(root: string): Promise<string | null> {
  const candidates = [
    join(root, "start.mjs"),
    join(root, "moneysiren-web-runtime", "start.mjs"),
  ];

  for (const candidate of candidates) {
    if (await isReadableFile(candidate)) {
      return candidate;
    }
  }

  return null;
}

async function findFirstMacApp(root: string): Promise<string | null> {
  const entries = await readdir(root, { withFileTypes: true }).catch(() => []);

  for (const entry of entries) {
    const path = join(root, entry.name);

    if (entry.isDirectory() && extname(entry.name) === ".app") {
      return path;
    }

    if (entry.isDirectory()) {
      const nested = await findFirstMacApp(path);

      if (nested !== null) {
        return nested;
      }
    }
  }

  return null;
}

async function findMacAppExecutable(appPath: string): Promise<string | null> {
  const macOsDir = join(appPath, "Contents", "MacOS");
  const entries = await readdir(macOsDir, { withFileTypes: true }).catch(() => []);

  for (const entry of entries) {
    const path = join(macOsDir, entry.name);

    if (entry.isFile() && await isExecutableFile(path)) {
      return path;
    }
  }

  return null;
}

async function waitForWebRuntime(url: string, fetchImpl: typeof fetch, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    if (await isWebRuntimeHealthy(url, fetchImpl)) {
      return true;
    }

    await new Promise((resolveTimeout) => setTimeout(resolveTimeout, 1_000));
  }

  return false;
}

async function isWebRuntimeHealthy(url: string, fetchImpl: typeof fetch): Promise<boolean> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 2_000);

  try {
    const response = await fetchImpl(url, {
      cache: "no-store",
      signal: controller.signal,
    });

    return response.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timeout);
  }
}

async function isTcpPortAvailable(port: number): Promise<boolean> {
  return new Promise((resolveAvailable) => {
    const server = createServer();

    server.once("error", () => {
      resolveAvailable(false);
    });

    server.once("listening", () => {
      server.close(() => {
        resolveAvailable(true);
      });
    });

    server.listen({
      host: "127.0.0.1",
      port,
    });
  });
}

async function isReadableFile(path: string): Promise<boolean> {
  try {
    const pathStat = await stat(path);

    if (!pathStat.isFile()) {
      return false;
    }

    await access(path, constants.R_OK);
    return true;
  } catch {
    return false;
  }
}

async function isExecutableFile(path: string): Promise<boolean> {
  try {
    const pathStat = await stat(path);

    if (!pathStat.isFile()) {
      return false;
    }

    await access(path, constants.X_OK);
    return true;
  } catch {
    return process.platform === "win32" && /\.(exe|cmd|bat)$/i.test(path);
  }
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await access(path, constants.F_OK);
    return true;
  } catch {
    return false;
  }
}

async function readDesktopRuntimeState(context: CliExecutionContext): Promise<DesktopRuntimeState | null> {
  try {
    const parsed = JSON.parse(await readFile(resolveDesktopRuntimeStatePath(context), "utf8")) as unknown;

    return parseDesktopRuntimeState(parsed);
  } catch {
    return null;
  }
}

async function updateDesktopRuntimeState(
  context: CliExecutionContext,
  update: (state: DesktopRuntimeState) => DesktopRuntimeState,
): Promise<string | null> {
  try {
    await writeOrRemoveDesktopRuntimeState(context, update(await readDesktopRuntimeState(context) ?? emptyDesktopRuntimeState()));
    return null;
  } catch (error) {
    return formatDesktopRuntimeStateWarning(error);
  }
}

function formatDesktopRuntimeStateWarning(error: unknown): string {
  if (isNodeError(error) && typeof error.code === "string") {
    return `Runtime state could not be saved (${error.code}); the process was still launched.`;
  }

  return "Runtime state could not be saved; the process was still launched.";
}

async function writeOrRemoveDesktopRuntimeState(
  context: CliExecutionContext,
  state: DesktopRuntimeState,
): Promise<void> {
  const statePath = resolveDesktopRuntimeStatePath(context);

  if (state.web === undefined && state.hud === undefined) {
    await rm(statePath, { force: true });
    return;
  }

  const nextState: DesktopRuntimeState = {
    ...state,
    updatedAt: new Date().toISOString(),
  };
  await mkdir(dirname(statePath), { recursive: true });
  await writeFile(statePath, `${JSON.stringify(nextState, null, 2)}\n`, "utf8");
}

function resolveDesktopRuntimeStatePath(context: CliExecutionContext): string {
  const configured = trimToNull(context.env[DESKTOP_STATE_ENV_KEY]);

  if (configured !== null) {
    return resolve(context.cwd, configured);
  }

  if (process.platform === "win32") {
    return win32.join(trimToNull(context.env.APPDATA) ?? win32.join(resolveHomeDirectory(context.env), "AppData", "Roaming"), "MoneySiren", "desktop-runtime.json");
  }

  if (process.platform === "darwin") {
    return posix.join(resolveHomeDirectory(context.env), "Library", "Application Support", "MoneySiren", "desktop-runtime.json");
  }

  return posix.join(
    trimToNull(context.env.XDG_STATE_HOME) ?? posix.join(resolveHomeDirectory(context.env), ".local", "state"),
    "moneysiren",
    "desktop-runtime.json",
  );
}

function parseDesktopRuntimeState(value: unknown): DesktopRuntimeState | null {
  if (!isRecord(value) || value.version !== 1 || typeof value.updatedAt !== "string") {
    return null;
  }

  const web = parseManagedDesktopProcess(value.web);
  const hud = parseManagedDesktopProcess(value.hud);

  return {
    version: 1,
    updatedAt: value.updatedAt,
    ...(web === undefined ? {} : { web }),
    ...(hud === undefined ? {} : { hud }),
  };
}

function parseManagedDesktopProcess(value: unknown): ManagedDesktopProcess | undefined {
  if (!isRecord(value) || typeof value.pid !== "number" || typeof value.startedAt !== "string" || !Number.isSafeInteger(value.pid)) {
    return undefined;
  }

  return {
    pid: value.pid,
    startedAt: value.startedAt,
    ...(typeof value.port === "number" && Number.isSafeInteger(value.port) ? { port: value.port } : {}),
    ...(typeof value.dashboardUrl === "string" ? { dashboardUrl: value.dashboardUrl } : {}),
    ...(typeof value.executablePath === "string" ? { executablePath: value.executablePath } : {}),
  };
}

function emptyDesktopRuntimeState(): DesktopRuntimeState {
  return {
    version: 1,
    updatedAt: new Date().toISOString(),
  };
}

function isProcessAlive(pid: number): boolean {
  if (pid <= 0) {
    return false;
  }

  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return isNodeError(error) && error.code === "EPERM";
  }
}

async function waitForProcessExit(pid: number, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    if (!isProcessAlive(pid)) {
      return;
    }

    await new Promise((resolveTimeout) => setTimeout(resolveTimeout, 100));
  }
}

function resolveHomeDirectory(env: Record<string, string | undefined>): string {
  return trimToNull(env.HOME) ?? trimToNull(env.USERPROFILE) ?? homedir();
}

function configuredPort(env: Record<string, string | undefined>): number {
  const parsed = Number.parseInt(env.PORT ?? "", 10);

  return Number.isSafeInteger(parsed) && parsed > 0 && parsed <= 65_535 ? parsed : DEFAULT_WEB_PORT;
}

function desktopLocale(env: Record<string, string | undefined>): "en" | "ko" | "ja" {
  for (const key of LOCALE_ENV_KEYS) {
    const locale = parseLocaleHint(env[key]);

    if (locale !== null) {
      return locale;
    }
  }

  const systemLocale = parseLocaleHint(Intl.DateTimeFormat().resolvedOptions().locale);

  if (systemLocale !== null) {
    return systemLocale;
  }

  return "en";
}

function parseLocaleHint(value: string | undefined): "en" | "ko" | "ja" | null {
  const trimmed = trimToNull(value);

  if (trimmed === null) {
    return null;
  }

  for (const part of trimmed.split(",")) {
    const normalized = part
      .trim()
      .split(";")[0]
      ?.trim()
      .toLowerCase()
      .replaceAll("_", "-");

    if (normalized === undefined || normalized.length === 0) {
      continue;
    }

    const primary = normalized.split("-")[0];

    if (primary === "en" || primary === "ko" || primary === "ja") {
      return primary;
    }
  }

  return null;
}

function parsePortFromUrl(value: string): number | null {
  try {
    const parsed = new URL(value);
    const port = Number.parseInt(parsed.port, 10);

    return Number.isSafeInteger(port) && port > 0 && port <= 65_535 ? port : null;
  } catch {
    return null;
  }
}

function trimToNull(value: string | undefined): string | null {
  const trimmed = value?.trim();

  return trimmed === undefined || trimmed.length === 0 ? null : trimmed;
}

function quotePowerShellString(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

function quoteWindowsCommandLineArgument(value: string): string {
  if (value.length > 0 && !/[\s"]/u.test(value)) {
    return value;
  }

  let result = '"';
  let backslashes = 0;

  for (const character of value) {
    if (character === "\\") {
      backslashes += 1;
      continue;
    }

    if (character === '"') {
      result += "\\".repeat(backslashes * 2 + 1);
      result += character;
      backslashes = 0;
      continue;
    }

    result += "\\".repeat(backslashes);
    result += character;
    backslashes = 0;
  }

  result += "\\".repeat(backslashes * 2);
  result += '"';
  return result;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNodeError(value: unknown): value is NodeJS.ErrnoException {
  return value instanceof Error && "code" in value;
}
