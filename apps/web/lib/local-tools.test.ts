import { mkdir, mkdtemp, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  buildWindowsLocalToolPath,
  readAwsLocalSetupStatus,
  readGcpLocalSetupStatus,
  readLocalAiCliStatus,
  readLocalAiUsageDaily,
  normalizeCodexAppServerResetCredits,
  preferReportedCodexResetCreditDetails,
  reconcileCodexResetCreditObservations,
  setAwsProfileGlobally,
  setProviderEnvGlobally,
  type LocalCommandRunner,
} from "./local-tools";

describe("local tool status", () => {
  it("adds common Windows CLI shim locations without duplicating PATH entries", () => {
    const path = buildWindowsLocalToolPath("C:\\Windows\\System32;C:\\nvm4w\\nodejs\\", {
      APPDATA: "C:\\Users\\developer\\AppData\\Roaming",
      LOCALAPPDATA: "C:\\Users\\developer\\AppData\\Local",
      NVM_HOME: "C:\\Users\\developer\\AppData\\Local\\nvm",
      NVM_SYMLINK: "C:\\nvm4w\\nodejs",
      VOLTA_HOME: "C:\\Users\\developer\\AppData\\Local\\Volta",
      SCOOP: "C:\\Users\\developer\\scoop",
      ChocolateyInstall: "C:\\ProgramData\\chocolatey",
      ProgramData: "C:\\ProgramData",
      ProgramFiles: "C:\\Program Files",
      "ProgramFiles(x86)": "C:\\Program Files (x86)",
      USERPROFILE: "C:\\Users\\developer",
    }, "C:\\nvm4w\\nodejs\\node.exe");
    const segments = path.split(";");

    expect(segments.filter((segment) => segment.toLowerCase().replace(/[\\/]+$/, "") === "c:\\nvm4w\\nodejs")).toHaveLength(1);
    expect(segments).toContain("C:\\Users\\developer\\AppData\\Roaming\\npm");
    expect(segments).toContain("C:\\Users\\developer\\AppData\\Local\\pnpm");
    expect(segments).toContain("C:\\Users\\developer\\AppData\\Local\\Volta\\bin");
    expect(segments).toContain("C:\\Users\\developer\\scoop\\shims");
    expect(segments).toContain("C:\\ProgramData\\chocolatey\\bin");
    expect(segments).toContain("C:\\Users\\developer\\.bun\\bin");
    expect(segments).toContain("C:\\Users\\developer\\AppData\\Local\\Microsoft\\WindowsApps");
    expect(segments).toContain("C:\\Program Files\\Amazon\\AWSCLIV2");
    expect(segments).toContain("C:\\Program Files\\Google\\Cloud SDK\\google-cloud-sdk\\bin");
  });

  it("adds Windows system and default AWS CLI paths even when inherited PATH is empty", () => {
    const path = buildWindowsLocalToolPath("", {
      SystemRoot: "C:\\Windows",
    }, "C:\\Runtime\\node.exe");
    const segments = path.split(";");

    expect(segments).toContain("C:\\Windows\\System32");
    expect(segments).toContain("C:\\Program Files\\Amazon\\AWSCLIV2");
  });

  it("detects an installed AWS CLI without returning secrets", async () => {
    const status = await readAwsLocalSetupStatus({
      env: {
        AWS_PROFILE: "moneysiren-readonly",
      },
      now: () => new Date("2026-06-09T00:00:00.000Z"),
      runCommand: async (_file, _args, options) => {
        expect(options.timeout).toBe(10_000);

        return {
          stdout: "aws-cli/2.27.41 Python/3.11.6 Windows/10 exe/AMD64 prompt/off",
        };
      },
    });

    expect(status).toMatchObject({
      generatedAt: "2026-06-09T00:00:00.000Z",
      localOnly: true,
      secretsReturned: false,
      awsCli: {
        state: "installed",
        version: "2.27.41",
      },
      credentialChain: {
        state: "configured",
        source: "AWS_PROFILE",
        profileName: "moneysiren-readonly",
      },
    });
    expect(JSON.stringify(status)).not.toContain("AWS_SECRET_ACCESS_KEY");
  });

  it("reports missing AWS CLI and keeps credential material out of the payload", async () => {
    const missingRunner: LocalCommandRunner = async () => {
      const error = new Error("spawn aws ENOENT") as Error & { code: string };
      error.code = "ENOENT";
      throw error;
    };

    const status = await readAwsLocalSetupStatus({
      env: {
        AWS_ACCESS_KEY_ID: "FAKE_ACCESS_KEY_FOR_TESTS",
        AWS_SECRET_ACCESS_KEY: "FAKE_SECRET_KEY_FOR_TESTS",
      },
      runCommand: missingRunner,
    });

    expect(status.awsCli).toMatchObject({
      state: "missing",
      version: null,
    });
    expect(status.credentialChain).toMatchObject({
      state: "configured",
      source: "access_key_env",
      profileName: null,
    });
    expect(JSON.stringify(status)).not.toContain("FAKE_ACCESS_KEY_FOR_TESTS");
    expect(JSON.stringify(status)).not.toContain("FAKE_SECRET_KEY_FOR_TESTS");
  });

  it("persists AWS_PROFILE to the Windows user environment without exposing secrets", async () => {
    const env: Record<string, string | undefined> = {
      SystemRoot: "C:\\Windows",
    };
    const calls: Array<{ file: string; args: readonly string[]; direct: boolean | undefined; timeout: number }> = [];
    const result = await setAwsProfileGlobally("moneysiren-readonly", {
      env,
      platform: "win32",
      now: () => new Date("2026-06-09T00:00:00.000Z"),
      runCommand: async (file, args, options) => {
        calls.push({
          file,
          args,
          direct: options.direct,
          timeout: options.timeout,
        });

        return {
          stdout: "SUCCESS: Specified value was saved.",
        };
      },
    });

    expect(result).toMatchObject({
      generatedAt: "2026-06-09T00:00:00.000Z",
      localOnly: true,
      secretsReturned: false,
      profileName: "moneysiren-readonly",
      target: "windows_user_environment",
      activeForCurrentProcess: true,
    });
    expect(calls).toEqual([
      {
        file: "C:\\Windows\\System32\\setx.exe",
        args: ["AWS_PROFILE", "moneysiren-readonly"],
        direct: true,
        timeout: 10_000,
      },
    ]);
    expect(env.AWS_PROFILE).toBe("moneysiren-readonly");
    expect(JSON.stringify(result)).not.toContain("AWS_SECRET_ACCESS_KEY");
  });

  it("rejects unsafe AWS profile names before running setx", async () => {
    let commandRan = false;

    await expect(setAwsProfileGlobally("prod & delete", {
      platform: "win32",
      runCommand: async () => {
        commandRan = true;

        return {};
      },
    })).rejects.toThrow("AWS profile name");

    expect(commandRan).toBe(false);
  });

  it("persists provider env values without returning the secret values", async () => {
    const env: Record<string, string | undefined> = {
      SystemRoot: "C:\\Windows",
    };
    const calls: Array<{ file: string; args: readonly string[]; direct: boolean | undefined; timeout: number }> = [];
    const result = await setProviderEnvGlobally({
      OPENAI_ADMIN_KEY: "fake-openai-admin-key-value",
      CLOUDFLARE_ACCOUNT_IDS: "account-123",
    }, {
      env,
      platform: "win32",
      now: () => new Date("2026-06-19T00:00:00.000Z"),
      runCommand: async (file, args, options) => {
        calls.push({
          file,
          args,
          direct: options.direct,
          timeout: options.timeout,
        });

        return {
          stdout: "SUCCESS: Specified value was saved.",
        };
      },
    });

    expect(result).toMatchObject({
      generatedAt: "2026-06-19T00:00:00.000Z",
      localOnly: true,
      secretsReturned: false,
      keys: ["CLOUDFLARE_ACCOUNT_IDS", "OPENAI_ADMIN_KEY"],
      target: "windows_user_environment",
      activeForCurrentProcess: true,
    });
    expect(calls).toEqual([
      {
        file: "C:\\Windows\\System32\\setx.exe",
        args: ["CLOUDFLARE_ACCOUNT_IDS", "account-123"],
        direct: true,
        timeout: 10_000,
      },
      {
        file: "C:\\Windows\\System32\\setx.exe",
        args: ["OPENAI_ADMIN_KEY", "fake-openai-admin-key-value"],
        direct: true,
        timeout: 10_000,
      },
    ]);
    expect(env.OPENAI_ADMIN_KEY).toBe("fake-openai-admin-key-value");
    expect(env.CLOUDFLARE_ACCOUNT_IDS).toBe("account-123");
    expect(JSON.stringify(result)).not.toContain("fake-openai-admin-key-value");
    expect(JSON.stringify(result)).not.toContain("account-123");
  });

  it("rejects unsupported provider env keys before running setx", async () => {
    let commandRan = false;

    await expect(setProviderEnvGlobally({
      AWS_SECRET_ACCESS_KEY: "do-not-save-through-this-route",
    }, {
      platform: "win32",
      runCommand: async () => {
        commandRan = true;

        return {};
      },
    })).rejects.toThrow("Unsupported provider environment key");

    expect(commandRan).toBe(false);
  });

  it("detects Google Cloud CLI setup without returning account or credential secrets", async () => {
    const homeDir = await mkdtemp(join(tmpdir(), "moneysiren-gcp-local-tools-"));
    const cloudSdkConfig = join(homeDir, "gcloud-config");
    await mkdir(cloudSdkConfig, { recursive: true });
    await writeFile(join(cloudSdkConfig, "application_default_credentials.json"), JSON.stringify({
      client_id: "FAKE_CLIENT_ID_FOR_TESTS",
      client_secret: "FAKE_CLIENT_SECRET_FOR_TESTS",
      refresh_token: "FAKE_REFRESH_TOKEN_FOR_TESTS",
    }), "utf8");
    const calls: Array<{ file: string; args: readonly string[]; timeout: number }> = [];
    const status = await readGcpLocalSetupStatus({
      env: {
        CLOUDSDK_CONFIG: cloudSdkConfig,
      },
      homeDir,
      now: () => new Date("2026-06-09T00:00:00.000Z"),
      platform: "win32",
      runCommand: async (file, args, options) => {
        calls.push({
          file,
          args,
          timeout: options.timeout,
        });

        if (args[0] === "--version") {
          return {
            stdout: "Google Cloud SDK 548.0.0\nbq 2.1.24",
          };
        }

        if (args.includes("--format=value(account)")) {
          return {
            stdout: "developer@example.com",
          };
        }

        return {
          stdout: "moneysiren-project",
        };
      },
    });

    expect(status).toMatchObject({
      generatedAt: "2026-06-09T00:00:00.000Z",
      localOnly: true,
      secretsReturned: false,
      gcloudCli: {
        state: "installed",
        version: "548.0.0",
      },
      account: {
        state: "configured",
        activeAccountHint: "d***@e***.com",
      },
      project: {
        state: "configured",
        projectIdHint: "mon***ct",
      },
      adc: {
        state: "configured",
        source: "application_default_credentials",
        envConfigured: false,
        fileDetected: true,
      },
    });
    expect(calls.map((call) => call.file)).toEqual(["gcloud", "gcloud", "gcloud"]);
    expect(calls.every((call) => call.timeout === 10_000)).toBe(true);
    expect(JSON.stringify(status)).not.toContain("developer@example.com");
    expect(JSON.stringify(status)).not.toContain("moneysiren-project");
    expect(JSON.stringify(status)).not.toContain("FAKE_CLIENT_SECRET_FOR_TESTS");
    expect(JSON.stringify(status)).not.toContain("FAKE_REFRESH_TOKEN_FOR_TESTS");
  });

  it("reports missing Google Cloud CLI while still detecting env project and credential path", async () => {
    const missingRunner: LocalCommandRunner = async () => {
      const error = new Error("'gcloud' is not recognized as an internal or external command.") as Error & { stderr: string };
      error.stderr = "'gcloud' is not recognized as an internal or external command.";
      throw error;
    };
    const status = await readGcpLocalSetupStatus({
      env: {
        GOOGLE_APPLICATION_CREDENTIALS: "C:\\fake\\service-account.json",
        GOOGLE_CLOUD_PROJECT: "moneysiren-env-project",
      },
      runCommand: missingRunner,
    });

    expect(status.gcloudCli).toMatchObject({
      state: "missing",
      version: null,
    });
    expect(status.project).toMatchObject({
        state: "configured",
        projectIdHint: "mon***ct",
    });
    expect(status.adc).toMatchObject({
      state: "configured",
      source: "GOOGLE_APPLICATION_CREDENTIALS",
      envConfigured: true,
    });
    expect(JSON.stringify(status)).not.toContain("service-account.json");
    expect(JSON.stringify(status)).not.toContain("moneysiren-env-project");
  });

  it("summarizes local Codex and Claude CLI usage without exposing prompt text", async () => {
    const homeDir = await mkdtemp(join(tmpdir(), "moneysiren-local-tools-"));
    const codexSessionDir = join(homeDir, ".codex", "sessions", "2026", "06", "09");
    const claudeProjectDir = join(homeDir, ".claude", "projects", "fake-project");
    await mkdir(codexSessionDir, { recursive: true });
    await mkdir(claudeProjectDir, { recursive: true });
    await writeFile(join(codexSessionDir, "rollout-fake.jsonl"), [
      JSON.stringify({
        type: "turn_context",
        timestamp: "2026-06-08T23:00:00.000Z",
        turn_id: "turn_codex_1",
        payload: {
          model: "gpt-5",
          info: {
            model_context_window: 200000,
            last_token_usage: {
              input_tokens: 50000,
              cached_input_tokens: 30000,
              output_tokens: 1200,
              reasoning_output_tokens: 300,
              total_tokens: 51200,
            },
            total_token_usage: {
              input_tokens: 100000,
              cached_input_tokens: 60000,
              output_tokens: 2500,
              reasoning_output_tokens: 700,
              total_tokens: 102500,
            },
          },
        },
      }),
      JSON.stringify({
        type: "response_item",
        timestamp: "2026-06-08T23:30:00.000Z",
        payload: {
          type: "function_call",
          name: "shell_command",
          call_id: "call_codex_1",
          usage: {
            input_tokens: 100,
            output_tokens: 25,
          },
          content: "FAKE_SECRET_PROMPT_TEXT",
        },
      }),
    ].join("\n"), "utf8");
    await writeFile(join(claudeProjectDir, "session-fake.jsonl"), [
      JSON.stringify({
        timestamp: "2026-06-08T23:10:00.000Z",
        context_window: {
          current_usage: {
            input_tokens: 42000,
            cache_read_input_tokens: 9000,
            output_tokens: 600,
          },
          max_tokens: 200000,
        },
        rate_limits: {
          five_hour: {
            used_tokens: 42000,
            limit_tokens: 100000,
            used_percentage: 42,
            resets_at: "2026-06-09T04:00:00.000Z",
          },
          seven_day: {
            used_tokens: 180000,
            limit_tokens: 300000,
            used_percentage: 60,
            resets_at: "2026-06-16T00:00:00.000Z",
          },
        },
      }),
      JSON.stringify({
        type: "assistant",
        timestamp: "2026-06-08T23:40:00.000Z",
        sessionId: "claude_session_1",
        message: {
          model: "claude-sonnet-4-5",
          usage: {
            input_tokens: 80,
            output_tokens: 20,
            cache_read_input_tokens: 30,
          },
          content: [
            {
              type: "tool_use",
              name: "Bash",
              input: "FAKE_CLAUDE_PROMPT_TEXT",
            },
          ],
        },
      }),
    ].join("\n"), "utf8");

    const status = await readLocalAiCliStatus({
      env: {
        MONEYSIREN_CODEX_FIVE_HOUR_TOKEN_LIMIT: "200000",
        MONEYSIREN_CODEX_WEEKLY_TOKEN_LIMIT: "500000",
        MONEYSIREN_CLAUDE_FIVE_HOUR_TOKEN_LIMIT: "100000",
        MONEYSIREN_CLAUDE_WEEKLY_TOKEN_LIMIT: "300000",
      },
      homeDir,
      now: () => new Date("2026-06-09T00:00:00.000Z"),
      runCommand: async (file) => ({
        stdout: `${file} 1.2.3`,
      }),
    });
    const codex = status.providers.find((provider) => provider.providerKey === "codex-cli");
    const claude = status.providers.find((provider) => provider.providerKey === "claude-cli");

    expect(codex).toMatchObject({
      cli: {
        state: "installed",
      },
      usage: {
        sessionCount: 1,
        turnCount: 1,
        toolCallCount: 1,
        parsedUsageRecordCount: 2,
        searchedPathHint: expect.stringMatching(/^~[\\/]\.codex[\\/]sessions$/),
        inputTokens: 100,
        outputTokens: 25,
        totalTokens: 125,
        statusLine: {
          contextWindowTokens: 50000,
          contextWindowLimit: 200000,
          contextWindowPercent: 25,
          fiveHourUsedTokens: 51325,
          fiveHourLimitTokens: 200000,
          fiveHourLimitPercent: 25.66,
          fiveHourRemainingTokens: 148675,
          weeklyUsedTokens: 51325,
          weeklyLimitTokens: 500000,
          weeklyLimitPercent: 10.27,
          weeklyRemainingTokens: 448675,
          lastInputTokens: 50000,
          lastOutputTokens: 1200,
          lastCacheTokens: 30000,
          lastReasoningTokens: 300,
          lastTotalTokens: 51200,
          totalInputTokens: 100000,
          totalOutputTokens: 2500,
          totalCacheTokens: 60000,
          totalReasoningTokens: 700,
          totalTokens: 102500,
        },
      },
    });
    expect(claude).toMatchObject({
      cli: {
        state: "installed",
      },
      usage: {
        sessionCount: 1,
        turnCount: 1,
        toolCallCount: 1,
        parsedUsageRecordCount: 2,
        searchedPathHint: expect.stringMatching(/^~[\\/]\.claude[\\/]projects$/),
        inputTokens: 80,
        outputTokens: 20,
        cacheTokens: 30,
        statusLine: {
          contextWindowTokens: 51000,
          contextWindowLimit: 200000,
          contextWindowPercent: 25.5,
          fiveHourUsedTokens: 42130,
          fiveHourLimitTokens: 100000,
          fiveHourLimitPercent: 42,
          fiveHourRemainingTokens: 57870,
          weeklyUsedTokens: 180130,
          weeklyLimitTokens: 300000,
          weeklyLimitPercent: 60,
          weeklyRemainingTokens: 119870,
          fiveHourResetAt: "2026-06-09T04:00:00.000Z",
          weeklyResetAt: "2026-06-16T00:00:00.000Z",
          lastInputTokens: 80,
          lastOutputTokens: 20,
          lastCacheTokens: 30,
          totalInputTokens: 80,
          totalOutputTokens: 20,
          totalCacheTokens: 30,
        },
      },
    });
    expect(JSON.stringify(status)).not.toContain("FAKE_SECRET_PROMPT_TEXT");
    expect(JSON.stringify(status)).not.toContain("FAKE_CLAUDE_PROMPT_TEXT");
  });

  it("maps Codex primary and secondary rate limit windows to five-hour and weekly status line metrics", async () => {
    const homeDir = await mkdtemp(join(tmpdir(), "moneysiren-codex-rate-limits-"));
    const codexSessionDir = join(homeDir, ".codex", "sessions", "2026", "06", "10");
    await mkdir(codexSessionDir, { recursive: true });
    await writeFile(join(codexSessionDir, "rollout-rate-limits.jsonl"), JSON.stringify({
      timestamp: "2026-06-10T01:00:00.000Z",
      type: "turn_context",
      turn_id: "turn_codex_rate_limits",
      payload: {
        model: "gpt-5",
        rate_limits: {
          primary: {
            used_percent: 12.5,
            window_minutes: 300,
            resets_at: "2026-06-10T05:00:00.000Z",
          },
          secondary: {
            used_percent: 34.25,
            window_minutes: 10080,
            resets_at: "2026-06-17T00:00:00.000Z",
          },
        },
        info: {
          model_context_window: 200000,
          last_token_usage: {
            input_tokens: 1200,
            output_tokens: 100,
            total_tokens: 1300,
          },
        },
      },
    }), "utf8");

    const status = await readLocalAiCliStatus({
      homeDir,
      now: () => new Date("2026-06-10T01:30:00.000Z"),
      providerKeys: ["codex-cli"],
      runCommand: async (file) => ({
        stdout: `${file} 1.2.3`,
      }),
    });
    const codex = status.providers.find((provider) => provider.providerKey === "codex-cli");

    expect(codex?.usage.statusLine).toMatchObject({
      fiveHourLimitPercent: 12.5,
      fiveHourResetAt: "2026-06-10T05:00:00.000Z",
      weeklyLimitPercent: 34.25,
      weeklyResetAt: "2026-06-17T00:00:00.000Z",
      fiveHourLimitTokens: null,
      fiveHourRemainingTokens: null,
      weeklyLimitTokens: null,
      weeklyRemainingTokens: null,
      contextWindowTokens: 1200,
      contextWindowLimit: 200000,
      contextWindowPercent: 0.6,
    });
  });

  it("maps Codex app-server rate limit reset credits from local JSONL metadata", async () => {
    const homeDir = await mkdtemp(join(tmpdir(), "moneysiren-codex-reset-credits-"));
    const codexSessionDir = join(homeDir, ".codex", "sessions", "2026", "06", "10");
    await mkdir(codexSessionDir, { recursive: true });
    await writeFile(join(codexSessionDir, "rollout-reset-credits.jsonl"), JSON.stringify({
      timestamp: "2026-06-10T01:00:00.000Z",
      type: "turn_context",
      turn_id: "turn_codex_reset_credits",
      result: {
        rateLimits: {
          primary: {
            usedPercent: 19,
            windowDurationMins: 300,
            resetsAt: "2026-06-10T05:00:00.000Z",
          },
          secondary: {
            usedPercent: 6,
            windowDurationMins: 10080,
            resetsAt: "2026-06-17T00:00:00.000Z",
          },
        },
        rateLimitResetCredits: {
          availableCount: 2,
        },
      },
    }), "utf8");

    const status = await readLocalAiCliStatus({
      homeDir,
      now: () => new Date("2026-06-10T01:30:00.000Z"),
      providerKeys: ["codex-cli"],
      runCommand: async (file) => ({
        stdout: `${file} 1.2.3`,
      }),
    });
    const codex = status.providers.find((provider) => provider.providerKey === "codex-cli");

    expect(codex?.usage.statusLine).toMatchObject({
      fiveHourLimitPercent: 19,
      fiveHourResetAt: "2026-06-10T05:00:00.000Z",
      weeklyLimitPercent: 6,
      weeklyResetAt: "2026-06-17T00:00:00.000Z",
      usageResetCredits: [
        { label: null, expiresAt: null },
        { label: null, expiresAt: null },
      ],
    });
  });

  it("preserves official Codex app-server expiry details over observation estimates", () => {
    const reportedCredits = normalizeCodexAppServerResetCredits({
      availableCount: 3,
      credits: [
        {
          id: "FAKE_RESET_CREDIT_1",
          resetType: "codexRateLimits",
          status: "available",
          grantedAt: 1781654400,
          expiresAt: 1784246400,
          title: "Full reset",
        },
      ],
    });
    const estimatedCredits = [
      {
        label: "estimated",
        expiresAt: "2026-07-19T01:00:00.000Z",
        isExact: false,
      },
    ];

    expect(reportedCredits).toEqual([
      {
        label: "Full reset",
        expiresAt: "2026-07-17T00:00:00.000Z",
      },
      {
        label: null,
        expiresAt: null,
      },
      {
        label: null,
        expiresAt: null,
      },
    ]);
    expect(preferReportedCodexResetCreditDetails(reportedCredits, estimatedCredits)).toBe(reportedCredits);
  });

  it("uses observation estimates only when app-server omits expiry details", () => {
    const reportedCredits = normalizeCodexAppServerResetCredits({
      availableCount: 2,
      credits: null,
    });
    const estimatedCredits = [
      {
        label: "estimated",
        expiresAt: "2026-07-19T01:00:00.000Z",
        isExact: false,
      },
      {
        label: "estimated",
        expiresAt: "2026-07-19T01:10:00.000Z",
        isExact: false,
      },
    ];

    expect(preferReportedCodexResetCreditDetails(reportedCredits, estimatedCredits)).toBe(estimatedCredits);
  });

  it("estimates Codex reset credit expiry ranges from observed count increases", () => {
    const initialStore = reconcileCodexResetCreditObservations({
      version: 1,
      updatedAtUtc: "1970-01-01T00:00:00.000Z",
      lastObservedAtUtc: null,
      lastCount: null,
      observations: [],
    }, 1, "2026-06-19T01:00:00.000Z", { ttlDays: 30 });

    const nextStore = reconcileCodexResetCreditObservations(
      initialStore,
      2,
      "2026-06-19T01:10:00.000Z",
      { ttlDays: 30 },
    );

    expect(nextStore.observations).toContainEqual(expect.objectContaining({
      previousCount: 1,
      currentCount: 2,
      observedFromUtc: "2026-06-19T01:00:00.000Z",
      observedToUtc: "2026-06-19T01:10:00.000Z",
      estimatedEarliestExpiryUtc: "2026-07-19T01:00:00.000Z",
      estimatedLatestExpiryUtc: "2026-07-19T01:10:00.000Z",
      status: "estimated",
      isExact: false,
    }));
  });

  it("keeps first-seen Codex reset credits as non-exact existing credits", () => {
    const store = reconcileCodexResetCreditObservations({
      version: 1,
      updatedAtUtc: "1970-01-01T00:00:00.000Z",
      lastObservedAtUtc: null,
      lastCount: null,
      observations: [],
    }, 2, "2026-06-19T01:00:00.000Z", { ttlDays: 30 });

    expect(store.observations).toEqual([
      expect.objectContaining({
        previousCount: 2,
        currentCount: 2,
        observedFromUtc: "2026-06-19T01:00:00.000Z",
        observedToUtc: "2026-06-19T01:00:00.000Z",
        estimatedEarliestExpiryUtc: null,
        estimatedLatestExpiryUtc: null,
        status: "initial_existing",
        isExact: false,
      }),
      expect.objectContaining({
        previousCount: 2,
        currentCount: 2,
        estimatedEarliestExpiryUtc: null,
        estimatedLatestExpiryUtc: null,
        status: "initial_existing",
        isExact: false,
      }),
    ]);
  });

  it("marks Codex reset credit count decreases as removed for an unknown reason", () => {
    const store = reconcileCodexResetCreditObservations({
      version: 1,
      updatedAtUtc: "2026-06-19T01:10:00.000Z",
      lastObservedAtUtc: "2026-06-19T01:10:00.000Z",
      lastCount: 2,
      observations: [
        {
          id: "credit-earliest",
          previousCount: 1,
          currentCount: 2,
          observedFromUtc: "2026-06-19T01:00:00.000Z",
          observedToUtc: "2026-06-19T01:10:00.000Z",
          estimatedEarliestExpiryUtc: "2026-07-19T01:00:00.000Z",
          estimatedLatestExpiryUtc: "2026-07-19T01:10:00.000Z",
          status: "estimated",
          isExact: false,
        },
        {
          id: "credit-later",
          previousCount: 2,
          currentCount: 3,
          observedFromUtc: "2026-06-19T02:00:00.000Z",
          observedToUtc: "2026-06-19T02:10:00.000Z",
          estimatedEarliestExpiryUtc: "2026-07-19T02:00:00.000Z",
          estimatedLatestExpiryUtc: "2026-07-19T02:10:00.000Z",
          status: "estimated",
          isExact: false,
        },
      ],
    }, 1, "2026-06-20T00:00:00.000Z", { ttlDays: 30 });

    expect(store.observations).toEqual([
      expect.objectContaining({
        id: "credit-earliest",
        status: "removed_unknown",
        removedAtUtc: "2026-06-20T00:00:00.000Z",
      }),
      expect.objectContaining({
        id: "credit-later",
        status: "estimated",
      }),
    ]);
  });

  it("maps Codex remaining rate limit percentages to used usage percentages", async () => {
    const homeDir = await mkdtemp(join(tmpdir(), "moneysiren-codex-remaining-rate-limits-"));
    const codexSessionDir = join(homeDir, ".codex", "sessions", "2026", "06", "10");
    await mkdir(codexSessionDir, { recursive: true });
    await writeFile(join(codexSessionDir, "rollout-rate-limits.jsonl"), JSON.stringify({
      timestamp: "2026-06-10T01:00:00.000Z",
      type: "turn_context",
      turn_id: "turn_codex_remaining_rate_limits",
      payload: {
        model: "gpt-5",
        rate_limits: {
          primary: {
            remaining_percent: 80,
            window_minutes: 300,
            resets_at: "2026-06-10T05:00:00.000Z",
          },
          secondary: {
            percent_remaining: 94,
            window_minutes: 10080,
            resets_at: "2026-06-17T00:00:00.000Z",
          },
        },
      },
    }), "utf8");

    const status = await readLocalAiCliStatus({
      homeDir,
      now: () => new Date("2026-06-10T01:30:00.000Z"),
      providerKeys: ["codex-cli"],
      runCommand: async (file) => ({
        stdout: `${file} 1.2.3`,
      }),
    });
    const codex = status.providers.find((provider) => provider.providerKey === "codex-cli");

    expect(codex?.usage.statusLine).toMatchObject({
      fiveHourLimitPercent: 20,
      fiveHourResetAt: "2026-06-10T05:00:00.000Z",
      weeklyLimitPercent: 6,
      weeklyResetAt: "2026-06-17T00:00:00.000Z",
    });
  });

  it("uses the latest Codex rate limit snapshot instead of the highest historical percent", async () => {
    const homeDir = await mkdtemp(join(tmpdir(), "moneysiren-codex-latest-rate-limit-"));
    const codexSessionDir = join(homeDir, ".codex", "sessions", "2026", "06", "10");
    await mkdir(codexSessionDir, { recursive: true });
    await writeFile(join(codexSessionDir, "rollout-rate-limit-history.jsonl"), [
      JSON.stringify({
        timestamp: "2026-06-10T01:00:00.000Z",
        type: "turn_context",
        payload: {
          rate_limits: {
            primary: {
              used_percent: 100,
              window_minutes: 300,
              resets_at: "2026-06-10T02:00:00.000Z",
            },
            secondary: {
              used_percent: 64,
              window_minutes: 10080,
              resets_at: "2026-06-17T00:00:00.000Z",
            },
          },
        },
      }),
      JSON.stringify({
        timestamp: "2026-06-10T03:00:00.000Z",
        type: "turn_context",
        payload: {
          rate_limits: {
            primary: {
              used_percent: 0,
              window_minutes: 300,
              resets_at: "2026-06-10T08:00:00.000Z",
            },
            secondary: {
              used_percent: 13,
              window_minutes: 10080,
              resets_at: "2026-06-17T00:00:00.000Z",
            },
          },
        },
      }),
    ].join("\n"), "utf8");

    const status = await readLocalAiCliStatus({
      homeDir,
      now: () => new Date("2026-06-10T03:30:00.000Z"),
      providerKeys: ["codex-cli"],
      runCommand: async (file) => ({
        stdout: `${file} 1.2.3`,
      }),
    });
    const codex = status.providers.find((provider) => provider.providerKey === "codex-cli");

    expect(codex?.usage.statusLine).toMatchObject({
      fiveHourLimitPercent: 0,
      fiveHourResetAt: "2026-06-10T08:00:00.000Z",
      weeklyLimitPercent: 13,
      weeklyResetAt: "2026-06-17T00:00:00.000Z",
    });
  });

  it("does not skip current Codex logs when parent directory mtime is older than the month window", async () => {
    const homeDir = await mkdtemp(join(tmpdir(), "moneysiren-stale-codex-dir-"));
    const yearDir = join(homeDir, ".codex", "sessions", "2026");
    const codexSessionDir = join(yearDir, "06", "10");
    await mkdir(codexSessionDir, { recursive: true });
    await writeFile(join(codexSessionDir, "rollout-fake.jsonl"), JSON.stringify({
      timestamp: "2026-06-10T01:00:00.000Z",
      type: "turn_context",
      turn_id: "turn_codex_stale_parent",
      payload: {
        model: "gpt-5",
        info: {
          model_context_window: 200000,
          last_token_usage: {
            input_tokens: 1200,
            output_tokens: 100,
            total_tokens: 1300,
          },
        },
      },
    }), "utf8");
    await utimes(yearDir, new Date("2026-05-31T23:59:00.000Z"), new Date("2026-05-31T23:59:00.000Z"));

    const status = await readLocalAiCliStatus({
      homeDir,
      now: () => new Date("2026-06-10T05:00:00.000Z"),
      providerKeys: ["codex-cli"],
      runCommand: async (file) => ({
        stdout: `${file} 1.2.3`,
      }),
    });
    const codex = status.providers.find((provider) => provider.providerKey === "codex-cli");

    expect(codex?.usage).toMatchObject({
      logFileCount: 1,
      parsedUsageRecordCount: 1,
      searchedPathHint: expect.stringMatching(/^~[\\/]\.codex[\\/]sessions$/),
      turnCount: 1,
      statusLine: {
        contextWindowTokens: 1200,
        contextWindowLimit: 200000,
        contextWindowPercent: 0.6,
        lastInputTokens: 1200,
        lastOutputTokens: 100,
        lastTotalTokens: 1300,
      },
    });
  });

  it("uses MONEYSIREN_CODEX_SESSIONS_DIR before CODEX_HOME for Codex usage logs", async () => {
    const homeDir = await mkdtemp(join(tmpdir(), "moneysiren-custom-codex-dir-"));
    const codexSessionsDir = join(homeDir, "custom-codex-sessions");
    const codexSessionDayDir = join(codexSessionsDir, "2026", "06", "10");
    await mkdir(codexSessionDayDir, { recursive: true });
    await writeFile(join(codexSessionDayDir, "rollout-fake.jsonl"), JSON.stringify({
      timestamp: "2026-06-10T01:00:00.000Z",
      type: "response_item",
      payload: {
        type: "function_call",
        name: "shell_command",
        call_id: "call_custom_codex",
        usage: {
          input_tokens: 10,
          output_tokens: 5,
        },
        content: "FAKE_CUSTOM_CODEX_PROMPT",
      },
    }), "utf8");

    const status = await readLocalAiCliStatus({
      env: {
        CODEX_HOME: join(homeDir, "empty-codex-home"),
        MONEYSIREN_CODEX_SESSIONS_DIR: codexSessionsDir,
      },
      homeDir,
      now: () => new Date("2026-06-10T05:00:00.000Z"),
      providerKeys: ["codex-cli"],
      runCommand: async (file) => ({
        stdout: `${file} 1.2.3`,
      }),
    });
    const codex = status.providers.find((provider) => provider.providerKey === "codex-cli");

    expect(codex?.usage).toMatchObject({
      logFileCount: 1,
      parsedUsageRecordCount: 1,
      searchedPathHint: expect.stringMatching(/^~[\\/]custom-codex-sessions$/),
      toolCallCount: 1,
      inputTokens: 10,
      outputTokens: 5,
      totalTokens: 15,
    });
    expect(JSON.stringify(status)).not.toContain("FAKE_CUSTOM_CODEX_PROMPT");
  });

  it("reads only the bounded tail of oversized Codex status logs", async () => {
    const homeDir = await mkdtemp(join(tmpdir(), "moneysiren-bounded-codex-status-"));
    const codexSessionDir = join(homeDir, ".codex", "sessions", "2026", "06", "10");
    const promptSentinel = "FAKE_OVERSIZED_PRIVATE_PROMPT_DO_NOT_RETURN";
    await mkdir(codexSessionDir, { recursive: true });
    await writeFile(join(codexSessionDir, "rollout-oversized.jsonl"), [
      JSON.stringify({
        timestamp: "2026-06-10T00:00:00.000Z",
        type: "session_meta",
        payload: {
          prompt: promptSentinel,
          padding: "x".repeat(600 * 1024),
        },
      }),
      JSON.stringify({
        timestamp: "2026-06-10T01:00:00.000Z",
        type: "response_item",
        payload: {
          usage: {
            input_tokens: 10,
            output_tokens: 5,
          },
        },
      }),
    ].join("\n"), "utf8");

    const status = await readLocalAiCliStatus({
      homeDir,
      now: () => new Date("2026-06-10T05:00:00.000Z"),
      providerKeys: ["codex-cli"],
      runCommand: async (file) => ({
        stdout: `${file} 1.2.3`,
      }),
    });
    const codex = status.providers.find((provider) => provider.providerKey === "codex-cli");

    expect(codex?.usage).toMatchObject({
      logFileCount: 1,
      parsedUsageRecordCount: 1,
      inputTokens: 10,
      outputTokens: 5,
      totalTokens: 15,
    });
    expect(JSON.stringify(status)).not.toContain(promptSentinel);
  });

  it("separates Codex App sessions and reads usage reset credit expiry metadata", async () => {
    const homeDir = await mkdtemp(join(tmpdir(), "moneysiren-codex-app-"));
    const codexAppDir = join(homeDir, "CodexApp");
    const codexSessionsDir = join(homeDir, "codex-sessions");
    await mkdir(codexAppDir, { recursive: true });
    await mkdir(codexSessionsDir, { recursive: true });
    await writeFile(join(codexAppDir, "Last Version"), "0.140.0\n", "utf8");
    await writeFile(join(codexSessionsDir, "app-session.jsonl"), [
      JSON.stringify({
        timestamp: "2026-06-10T01:00:00.000Z",
        type: "session_meta",
        payload: {
          originator: "Codex Desktop",
          rate_limits: {
            credits: {
              items: [
                { id: "reset-1", expires_at: "2026-06-20T00:00:00.000Z" },
                { id: "reset-2", expires_at: "2026-06-21T00:00:00.000Z" },
              ],
            },
          },
        },
      }),
      JSON.stringify({
        timestamp: "2026-06-10T01:01:00.000Z",
        type: "response_item",
        payload: {
          usage: {
            input_tokens: 10,
            output_tokens: 5,
          },
        },
      }),
    ].join("\n"), "utf8");

    const status = await readLocalAiCliStatus({
      env: {
        MONEYSIREN_CODEX_APP_DATA_DIR: codexAppDir,
        MONEYSIREN_CODEX_APP_SESSIONS_DIR: codexSessionsDir,
        MONEYSIREN_CODEX_SESSIONS_DIR: codexSessionsDir,
      },
      homeDir,
      now: () => new Date("2026-06-10T05:00:00.000Z"),
      providerKeys: ["codex-app", "codex-cli"],
      runCommand: async (file) => ({
        stdout: `${file} 1.2.3`,
      }),
    });
    const codexApp = status.providers.find((provider) => provider.providerKey === "codex-app");
    const codexCli = status.providers.find((provider) => provider.providerKey === "codex-cli");

    expect(codexApp).toMatchObject({
      cli: {
        state: "installed",
        version: "0.140.0",
      },
      usage: {
        source: "codex_app_sessions",
        logFileCount: 1,
        totalTokens: 15,
        statusLine: {
          usageResetCredits: [
            { label: "reset-1", expiresAt: "2026-06-20T00:00:00.000Z" },
            { label: "reset-2", expiresAt: "2026-06-21T00:00:00.000Z" },
          ],
        },
      },
    });
    expect(codexCli?.usage).toMatchObject({
      source: "codex_sessions",
      logFileCount: 0,
    });
  });

  it("shows Claude App usage from shared Claude project logs when app-local logs are not present", async () => {
    const homeDir = await mkdtemp(join(tmpdir(), "moneysiren-claude-app-"));
    const claudeProjectDir = join(homeDir, ".claude", "projects", "fake-project");
    await mkdir(claudeProjectDir, { recursive: true });
    await writeFile(join(claudeProjectDir, "session-fake.jsonl"), [
      JSON.stringify({
        timestamp: "2026-06-10T01:00:00.000Z",
        context_window: {
          current_usage: {
            input_tokens: 42_000,
            cache_read_input_tokens: 9_000,
            output_tokens: 600,
          },
          max_tokens: 200_000,
        },
      }),
      JSON.stringify({
        type: "assistant",
        timestamp: "2026-06-10T01:15:00.000Z",
        sessionId: "claude_app_session_1",
        message: {
          model: "claude-sonnet-4-5",
          usage: {
            input_tokens: 80,
            output_tokens: 20,
            cache_read_input_tokens: 30,
          },
        },
      }),
    ].join("\n"), "utf8");

    const status = await readLocalAiCliStatus({
      env: {
        MONEYSIREN_CLAUDE_APP_DATA_DIR: join(homeDir, "missing-app-data"),
      },
      homeDir,
      now: () => new Date("2026-06-10T05:00:00.000Z"),
      providerKeys: ["claude-app"],
      runCommand: async (file) => ({
        stdout: `${file} 1.2.3`,
      }),
    });
    const claudeApp = status.providers.find((provider) => provider.providerKey === "claude-app");

    expect(claudeApp?.usage).toMatchObject({
      source: "claude_app",
      logFileCount: 1,
      sessionCount: 1,
      turnCount: 1,
      inputTokens: 80,
      outputTokens: 20,
      cacheTokens: 30,
      statusLine: {
        contextWindowTokens: 51000,
        contextWindowLimit: 200000,
        contextWindowPercent: 25.5,
        lastInputTokens: 80,
        lastOutputTokens: 20,
        lastCacheTokens: 30,
        lastTotalTokens: 130,
        totalInputTokens: 80,
        totalOutputTokens: 20,
        totalCacheTokens: 30,
        totalTokens: 130,
      },
    });
  });

  it("keeps configured Codex App reset credits visible when local logs do not expose them", async () => {
    const homeDir = await mkdtemp(join(tmpdir(), "moneysiren-codex-app-reset-env-"));
    const status = await readLocalAiCliStatus({
      env: {
        MONEYSIREN_CODEX_APP_DATA_DIR: join(homeDir, "missing-codex-app"),
        MONEYSIREN_CODEX_APP_SESSIONS_DIR: join(homeDir, "missing-codex-sessions"),
        MONEYSIREN_CODEX_APP_USAGE_RESET_CREDITS: "2",
        MONEYSIREN_CODEX_APP_USAGE_RESET_CREDIT_EXPIRES_AT: "2026-06-25T00:00:00.000Z",
      },
      homeDir,
      now: () => new Date("2026-06-10T05:00:00.000Z"),
      providerKeys: ["codex-app"],
      runCommand: async (file) => ({
        stdout: `${file} 1.2.3`,
      }),
    });
    const codexApp = status.providers.find((provider) => provider.providerKey === "codex-app");

    expect(codexApp?.usage).toMatchObject({
      source: "codex_app_sessions",
      logFileCount: 0,
      statusLine: {
        usageResetCredits: [
          { expiresAt: "2026-06-25T00:00:00.000Z" },
          { expiresAt: "2026-06-25T00:00:00.000Z" },
        ],
      },
    });
  });

  it("builds timezone-aware daily Codex and Claude buckets without exposing local content", async () => {
    const homeDir = await mkdtemp(join(tmpdir(), "moneysiren-local-ai-history-"));
    const codexSessionDir = join(homeDir, ".codex", "sessions", "2026", "07", "10");
    const claudeProjectDir = join(homeDir, ".claude", "projects", "fake-project");
    const promptSentinel = "FAKE_PRIVATE_PROMPT_DO_NOT_RETURN";
    const commandSentinel = "FAKE_SHELL_COMMAND_DO_NOT_RETURN";
    await mkdir(codexSessionDir, { recursive: true });
    await mkdir(claudeProjectDir, { recursive: true });
    await writeFile(join(codexSessionDir, "rollout-history.jsonl"), [
      JSON.stringify({
        timestamp: "2026-07-10T14:59:00.000Z",
        type: "event_msg",
        payload: {
          type: "token_count",
          prompt: promptSentinel,
          info: {
            last_token_usage: {
              input_tokens: 20,
              output_tokens: 10,
              cached_input_tokens: 5,
              total_tokens: 30,
            },
          },
        },
      }),
      JSON.stringify({
        timestamp: "2026-07-10T15:01:00.000Z",
        type: "event_msg",
        payload: {
          type: "token_count",
          command: commandSentinel,
          info: {
            last_token_usage: {
              input_tokens: 30,
              output_tokens: 15,
              total_tokens: 45,
            },
          },
        },
      }),
    ].join("\n"), "utf8");
    await writeFile(join(claudeProjectDir, "session-history.jsonl"), JSON.stringify({
      timestamp: "2026-07-10T15:02:00.000Z",
      type: "assistant",
      sessionId: "fake-session",
      prompt: promptSentinel,
      message: {
        id: "fake-message",
        usage: {
          input_tokens: 40,
          output_tokens: 20,
          cache_read_input_tokens: 10,
        },
      },
    }), "utf8");

    const buckets = await readLocalAiUsageDaily({
      homeDir,
      now: () => new Date("2026-07-13T00:00:00.000Z"),
      timezone: "Asia/Seoul",
      historyDays: 10,
    });

    expect(buckets).toEqual([
      expect.objectContaining({
        providerKey: "codex-cli",
        usageDate: "2026-07-10",
        activityCount: 1,
        inputTokens: 20,
        outputTokens: 10,
        cacheTokens: 5,
        totalTokens: 30,
      }),
      expect.objectContaining({
        providerKey: "claude-cli",
        usageDate: "2026-07-11",
        activityCount: 1,
        inputTokens: 40,
        outputTokens: 20,
        cacheTokens: 10,
        totalTokens: 70,
      }),
      expect.objectContaining({
        providerKey: "codex-cli",
        usageDate: "2026-07-11",
        activityCount: 1,
        inputTokens: 30,
        outputTokens: 15,
        totalTokens: 45,
      }),
    ]);
    const serialized = JSON.stringify(buckets);
    expect(serialized).not.toContain(promptSentinel);
    expect(serialized).not.toContain(commandSentinel);
    expect(serialized).not.toContain(homeDir);
    expect(serialized).not.toContain("rollout-history.jsonl");
  });

  it("counts a Claude message once when its usage is repeated on several lines or files", async () => {
    const homeDir = await mkdtemp(join(tmpdir(), "moneysiren-claude-repeats-"));
    const projectDir = join(homeDir, ".claude", "projects", "fake-project");
    const now = new Date("2026-07-13T00:00:00.000Z");
    const line = (id: string, outputTokens: number, content: unknown[]) => JSON.stringify({
      timestamp: "2026-07-12T23:00:00.000Z",
      type: "assistant",
      requestId: `request-${id}`,
      sessionId: "fake-session",
      message: { id, content, usage: { input_tokens: 100, output_tokens: outputTokens } },
    });
    const repeated = [
      line("message-1", 1, [{ type: "text", text: "fake" }]),
      line("message-1", 10, [{ type: "tool_use", name: "fake-a" }]),
      line("message-1", 10, [{ type: "tool_use", name: "fake-b" }]),
    ];
    await mkdir(projectDir, { recursive: true });
    await writeFile(join(projectDir, "first.jsonl"), [...repeated, line("message-2", 20, [])].join("\n"), "utf8");
    await writeFile(join(projectDir, "resumed.jsonl"), repeated.join("\n"), "utf8");
    await utimes(join(projectDir, "first.jsonl"), now, now);
    await utimes(join(projectDir, "resumed.jsonl"), now, now);

    const [bucket] = await readLocalAiUsageDaily({
      homeDir,
      now: () => now,
      timezone: "UTC",
      historyDays: 10,
    });
    const status = await readLocalAiCliStatus({
      env: {},
      homeDir,
      now: () => now,
      providerKeys: ["claude-cli"],
      runCommand: async () => ({ stdout: "", stderr: "" }),
    });
    const usage = status.providers[0]?.usage;

    expect(bucket).toMatchObject({
      activityCount: 2,
      turnCount: 2,
      toolCallCount: 2,
      inputTokens: 200,
      outputTokens: 30,
      totalTokens: 230,
    });
    expect(usage).toMatchObject({ inputTokens: 200, outputTokens: 30, totalTokens: 230, toolCallCount: 2 });
    expect(usage?.statusLine).toMatchObject({ fiveHourUsedTokens: 230, weeklyUsedTokens: 230 });
  });
});
