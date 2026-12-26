import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  createAiCostConnector,
  createStaticAiCostClient,
  type AiCostProvider,
} from "../../../packages/connectors/ai-costs/src/index";
import { collectProviderSnapshots } from "../../../packages/core/src/index";
import { readLocalStore } from "../../../packages/db/src/index";
import { runAiCostFirstSync } from "./ai-cost-first-sync";
import { buildDashboardSnapshot } from "./dashboard-data";

const NOW = new Date("2026-06-02T09:00:00.000Z");
const KEY = { secret: "fake-management-key", identifier: "fake-team" };
const XAI_USAGE = {
  timeSeries: [{ group: ["Fake model"], dataPoints: [{ timestamp: "2026-06-02T00:00:00Z", values: [1.5] }] }],
  limitReached: false,
};

describe("runAiCostFirstSync", () => {
  it("saves the key and this month's costs after a successful read", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "moneysiren-ai-cost-"));

    try {
      const saveEnvironment = vi.fn(async () => ({ target: "windows_user_environment" }));
      const result = await runAiCostFirstSync({ provider: "xai", key: KEY }, {
        cwd,
        env: { MONEYSIREN_DB_PATH: "test.sqlite" },
        now: () => NOW,
        collect: collectFrom(XAI_USAGE),
        inspectXaiKey: async () => "read_only",
        saveEnvironment,
      });
      const store = await readLocalStore({ dbPath: join(cwd, "test.sqlite") });

      expect(result).toEqual({
        providerKey: "xai",
        status: "ok",
        stage: "complete",
        credentialSaved: true,
        canonicalSynced: true,
        warnings: [],
        localOnly: true,
        secretsReturned: false,
      });
      expect(saveEnvironment).toHaveBeenCalledWith({ XAI_MANAGEMENT_KEY: KEY.secret, XAI_TEAM_ID: KEY.identifier });
      expect(store.billingSnapshots.map((item) => item.amountMinor)).toEqual([150]);
      expect(JSON.stringify([result, store])).not.toMatch(/fake-management-key|fake-team/);
    } finally {
      await rm(cwd, { force: true, recursive: true });
    }
  });

  it("shows each day's cost once after repeated syncs", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "moneysiren-ai-cost-"));
    const usage = (today: number) => ({
      timeSeries: [{
        group: ["Fake model"],
        dataPoints: [
          { timestamp: "2026-06-01T00:00:00Z", values: [3.5] },
          { timestamp: "2026-06-02T00:00:00Z", values: [today] },
        ],
      }],
      limitReached: false,
    });

    try {
      for (const [minute, today] of [[0, 1], [5, 1.25]] as const) {
        await runAiCostFirstSync({ provider: "xai", key: KEY }, {
          cwd,
          env: { MONEYSIREN_DB_PATH: "test.sqlite" },
          now: () => new Date(NOW.getTime() + minute * 60_000),
          collect: (provider, _key, now) => collectFrom(usage(today))(provider, _key, now),
          inspectXaiKey: async () => "read_only",
          saveEnvironment: async () => ({ target: "process_environment" }),
        });
      }

      const snapshot = buildDashboardSnapshot(await readLocalStore({ dbPath: join(cwd, "test.sqlite") }), {
        generatedAt: "2026-06-02T09:10:00.000Z",
        timezone: "UTC",
      });

      expect(snapshot.providers[0]).toMatchObject({ billingAmountMinor: 475, billedTodayAmountMinor: 125 });
      expect(snapshot.usage.dailyMetrics.map((metric) => [metric.date, metric.value])).toEqual([
        ["2026-06-01", 3.5],
        ["2026-06-02", 1.25],
      ]);
    } finally {
      await rm(cwd, { force: true, recursive: true });
    }
  });

  it.each([
    ["broad", "key_broad"],
    ["unknown", "key_access_unknown"],
  ] as const)("still connects a key with %s access, with a warning", async (access, warning) => {
    const result = await runAiCostFirstSync({ provider: "xai", key: KEY }, {
      env: {},
      now: () => NOW,
      collect: collectFrom(XAI_USAGE),
      inspectXaiKey: async () => access,
      saveEnvironment: async () => ({ target: "process_environment" }),
      saveCanonical: async () => undefined,
    });

    expect(result.status).toBe("ok");
    expect(result.warnings).toEqual([warning, "key_not_persisted"]);
  });

  it("saves nothing when costs cannot be read", async () => {
    const saveEnvironment = vi.fn();
    const saveCanonical = vi.fn();
    const result = await runAiCostFirstSync({ provider: "xai", key: KEY }, {
      env: {},
      now: () => NOW,
      collect: collectFrom({ unexpected: true }),
      saveEnvironment,
      saveCanonical,
    });

    expect(result).toMatchObject({ status: "error", stage: "validation", credentialSaved: false });
    expect(saveEnvironment).not.toHaveBeenCalled();
    expect(saveCanonical).not.toHaveBeenCalled();
  });

  it("retries with the saved key after local history could not be written", async () => {
    const env: Record<string, string | undefined> = {};
    const shared = { env, now: () => NOW, collect: collectFrom({ data: [] }) };
    const partial = await runAiCostFirstSync({ provider: "openrouter", key: { secret: KEY.secret } }, {
      ...shared,
      saveEnvironment: async (entries) => {
        Object.assign(env, entries);
        return { target: "process_environment" };
      },
      saveCanonical: async () => {
        throw new Error("disk full");
      },
    });
    const saveEnvironment = vi.fn();
    const retried = await runAiCostFirstSync({ provider: "openrouter" }, {
      ...shared,
      saveEnvironment,
      saveCanonical: async () => undefined,
    });

    expect(partial).toMatchObject({ status: "partial", credentialSaved: true, canonicalSynced: false });
    expect(retried.status).toBe("ok");
    expect(saveEnvironment).not.toHaveBeenCalled();
  });

  it("asks for a key when none is saved", async () => {
    await expect(runAiCostFirstSync({ provider: "higgsfield" }, { env: {} }))
      .resolves.toMatchObject({ status: "error", stage: "validation" });
  });
});

function collectFrom(payload: unknown) {
  return (provider: AiCostProvider, _key: unknown, now: Date) =>
    collectProviderSnapshots(createAiCostConnector(provider, createStaticAiCostClient(provider, payload)), {
      now: () => now,
    });
}
