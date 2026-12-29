import { join } from "node:path";

export interface NativeMacRuntime {
  appPid: number;
  serverPid: number;
  port: number;
}

export type LaunchMacAppResult =
  | { status: "ready"; runtime: NativeMacRuntime }
  | { status: "not-installed" }
  | { status: "failed"; reason: string };

export interface LaunchMacAppOptions {
  appPath: string | null;
  env: Record<string, string | undefined>;
  fileExists(path: string): Promise<boolean>;
  open(args: readonly string[]): Promise<unknown>;
  findRuntime(): Promise<NativeMacRuntime | null>;
  timeoutMs?: number;
  pollMs?: number;
}

const DEFAULT_TIMEOUT_MS = 45_000;
const DEFAULT_POLL_MS = 250;
// `open` does not pass on the terminal environment. Forward only the local paths that
// decide where the app keeps its data, never provider credentials.
const FORWARDED_ENV_KEYS = ["MONEYSIREN_DESKTOP_DATA_DIR", "MONEYSIREN_DB_PATH"] as const;

/** Opens a self-contained Mac app and waits until the server it owns is healthy. */
export async function launchMacApp(options: LaunchMacAppOptions): Promise<LaunchMacAppResult> {
  const { appPath } = options;

  // Older app bundles have no server of their own and still need the web runtime asset.
  if (
    appPath === null ||
    !appPath.endsWith(".app") ||
    !await options.fileExists(join(appPath, "Contents/Resources/native-runtime/web/apps/web/server.js"))
  ) {
    return { status: "not-installed" };
  }

  const forwarded = FORWARDED_ENV_KEYS.flatMap((key) => {
    const value = options.env[key]?.trim();
    return value === undefined || value.length === 0 ? [] : ["--env", `${key}=${value}`];
  });

  try {
    await options.open([...forwarded, appPath]);
  } catch {
    return { status: "failed", reason: "macOS could not open the MoneySiren app." };
  }

  const deadline = Date.now() + (options.timeoutMs ?? DEFAULT_TIMEOUT_MS);

  do {
    const runtime = await options.findRuntime();

    if (runtime !== null) {
      return { status: "ready", runtime };
    }

    await new Promise((resolve) => setTimeout(resolve, options.pollMs ?? DEFAULT_POLL_MS));
  } while (Date.now() < deadline);

  return { status: "failed", reason: "The MoneySiren app was opened, but its local server did not become ready." };
}
