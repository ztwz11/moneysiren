import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AiCostRequestError,
  createAiCostClient,
  createAiCostConnector,
  createStaticAiCostClient,
  currentAiCostPeriod,
  inspectXaiManagementKey,
  normalizeDailyCosts,
  readAiCostKeyFromEnv,
  type AiCostClient,
  type AiCostProvider,
  type AiCostRequest,
  type AiCostTransport,
} from "./index.js";

const NOW = new Date("2026-06-02T09:00:00.000Z");
const FIXTURES = {
  higgsfield: "higgsfield/usage.json",
  openrouter: "openrouter/activity.json",
  xai: "xai/usage.json",
} as const;

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("AI cost connectors", () => {
  it.each([
    ["higgsfield", { "2026-06-01": 1129, "2026-06-02": 1 }],
    ["openrouter", { "2026-06-01": 126 }],
    ["xai", { "2026-06-01": 250, "2026-06-02": 82 }],
  ] as const)("turns %s usage into daily cents for this month", async (provider, expected) => {
    const { requests, transport } = recordingTransport(await fixture(provider));
    const result = await createAiCostConnector(provider, liveClient(provider, transport)).collect({ now: () => NOW });

    expect(result.status).toBe("ok");
    expect(requests).toHaveLength(1);
    expect(amountsByDay(result.snapshots.billing)).toEqual(expected);
    expect(result.snapshots.costEstimates.map((item) => item.estimatedAmountMinor)).toEqual(Object.values(expected));
    expect(result.snapshots.serviceHealth).toHaveLength(1);
    expect(JSON.stringify(result)).not.toMatch(/FAKE_|auth_method|endpoint_id|permaslug/);
  });

  it("asks Higgsfield for daily buckets of the current month", async () => {
    const { requests, transport } = recordingTransport({ time_series: [] });
    await liveClient("higgsfield", transport).fetchDailyCosts(currentAiCostPeriod(NOW));
    const url = new URL(requests[0]!.url);

    expect(requests[0]!.method).toBe("GET");
    expect(url.origin + url.pathname).toBe("https://api.higgsfield.ai/models/usage");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      start: "2026-06-01T00:00:00Z",
      end: "2026-06-02T09:00:00.000Z",
      timeframe: "day",
      limit: "100",
    });
    expect(requests[0]!.headers.Authorization).toBe("Key FAKE_KEY_ID:FAKE_KEY_SECRET");
  });

  it("asks OpenRouter for activity and leaves out spend on the user's own provider keys", async () => {
    const { requests, transport } = recordingTransport(await fixture("openrouter"));
    const result = await createAiCostConnector("openrouter", liveClient("openrouter", transport))
      .collect({ now: () => NOW });

    expect(requests).toEqual([{
      method: "GET",
      url: "https://openrouter.ai/api/v1/activity",
      headers: { Authorization: "Bearer FAKE_MANAGEMENT_KEY" },
    }]);
    expect(result.snapshots.usage.map((item) => [item.service, item.value])).toEqual([
      ["fake/chat-large", 1.255],
      ["fake/chat-mini", 5e-7],
    ]);
  });

  it("only sends xAI the usage query, up to the end of today", async () => {
    const { requests, transport } = recordingTransport(await fixture("xai"));
    await liveClient("xai", transport).fetchDailyCosts(currentAiCostPeriod(NOW));

    expect(requests[0]!.url).toBe("https://management-api.x.ai/v1/billing/teams/fake-team/usage");
    expect(JSON.parse(requests[0]!.body!)).toEqual({
      analyticsRequest: {
        timeRange: { startTime: "2026-06-01 00:00:00", endTime: "2026-06-03 00:00:00", timezone: "Etc/GMT" },
        timeUnit: "TIME_UNIT_DAY",
        values: [{ name: "usd", aggregation: "AGGREGATION_SUM" }],
        groupBy: ["description"],
        filters: [],
      },
    });
  });

  it("asks xAI for ungrouped totals when the grouped response was cut off", async () => {
    const point = (value: number) => [{ timestamp: "2026-06-01T00:00:00Z", values: [value] }];
    const { requests, transport } = recordingTransport(
      { timeSeries: [{ group: ["Fake model"], dataPoints: point(1) }], limitReached: true },
      { timeSeries: [{ group: [], dataPoints: point(4) }], limitReached: false },
    );
    const result = await createAiCostConnector("xai", liveClient("xai", transport)).collect({ now: () => NOW });

    expect(requests.map((request) => JSON.parse(request.body!).analyticsRequest.groupBy)).toEqual([["description"], []]);
    expect(amountsByDay(result.snapshots.billing)).toEqual({ "2026-06-01": 400 });
  });

  it("reports an error instead of an understated total when xAI stays cut off", async () => {
    const { transport } = recordingTransport({ timeSeries: [], limitReached: true });
    const result = await createAiCostConnector("xai", liveClient("xai", transport)).collect({ now: () => NOW });

    expect(result.status).toBe("error");
    expect(result.snapshots.billing).toEqual([]);
  });

  it.each(["", "a/../../prepaid/top-up", "team id", "team?x=1"])("rejects the xAI team ID %j", (teamId) => {
    expect(() => createAiCostClient("xai", { secret: "FAKE_MANAGEMENT_KEY", identifier: teamId })).toThrow("XAI_TEAM_ID");
  });

  it.each(["higgsfield", "openrouter", "xai"] as const)("reports a rejected %s key without its value", async (provider) => {
    const transport: AiCostTransport = {
      async requestJson() {
        throw new AiCostRequestError(403);
      },
    };
    const result = await createAiCostConnector(provider, liveClient(provider, transport)).collect({ now: () => NOW });

    expect(result.status).toBe("error");
    expect(result.errors?.[0]).toContain("rejected the key");
    expect(JSON.stringify(result)).not.toContain("FAKE_");
  });

  it.each(["higgsfield", "openrouter", "xai"] as const)("rejects a malformed %s response", async (provider) => {
    const result = await createAiCostConnector(provider, createStaticAiCostClient(provider, { unexpected: true }))
      .collect({ now: () => NOW });

    expect(result.status).toBe("error");
  });

  it("does not follow redirects or expose the provider's error body", async () => {
    const fetchMock = vi.fn(async () => new Response("FAKE_PROVIDER_BODY", { status: 500 }));
    vi.stubGlobal("fetch", fetchMock);
    const client = createAiCostClient("openrouter", { secret: "FAKE_MANAGEMENT_KEY" });
    const result = await createAiCostConnector("openrouter", client).collect({ now: () => NOW });

    expect(fetchMock).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ redirect: "error" }));
    expect(result.errors).toEqual(["OpenRouter usage request failed with status 500."]);
  });
});

describe("normalizeDailyCosts", () => {
  it("keeps the month exact when every day costs less than a cent", () => {
    const records = Array.from({ length: 30 }, (_, index) => ({
      date: `2026-06-${String(index + 1).padStart(2, "0")}`,
      service: "fake",
      amountUsd: 0.003,
    }));
    const { billing } = normalize(records);

    expect(billing.reduce((total, day) => total + day.amountMinor, 0)).toBe(9);
    expect(billing.every((day) => day.amountMinor >= 0)).toBe(true);
  });

  it.each([
    ["fake/inpaint-mask-v1", "fake/inpaint-mask v1"],
    ["fake project_alpha <b>", "fake project alpha b"],
    ["sk-fake-do-not-use-0000000000000000", "Unlabeled"],
    ["  ", "Unlabeled"],
  ])("stores the service name %j as %j", (service, expected) => {
    expect(normalize([{ date: "2026-06-01", service, amountUsd: 1 }]).usage[0]?.service).toBe(expected);
  });

  it("records a successful read when nothing was spent", () => {
    const result = normalize([]);

    expect(result.billing).toEqual([]);
    expect(result.usage).toEqual([expect.objectContaining({ service: "All models", value: 0 })]);
    expect(result.serviceHealth).toEqual([expect.objectContaining({ status: "ok" })]);
  });

  it.each(["", "abc", "1,000", Number.NaN, Number.POSITIVE_INFINITY])("rejects the amount %j", (amountUsd) => {
    expect(() => normalize([{ date: "2026-06-01", service: "fake", amountUsd }])).toThrow("finite decimal");
  });

  it("covers a whole 31-day month and rolls over at its end", () => {
    expect(currentAiCostPeriod(new Date("2026-12-31T23:59:59.000Z"))).toMatchObject({
      startDate: "2026-12-01",
      endDateExclusive: "2027-01-01",
    });
  });
});

describe("readAiCostKeyFromEnv", () => {
  it("needs every variable of the provider", () => {
    expect(readAiCostKeyFromEnv("xai", { XAI_MANAGEMENT_KEY: "FAKE_KEY" })).toBeUndefined();
    expect(readAiCostKeyFromEnv("xai", { XAI_MANAGEMENT_KEY: "FAKE_KEY", XAI_TEAM_ID: " fake-team " }))
      .toEqual({ secret: "FAKE_KEY", identifier: "fake-team" });
    expect(readAiCostKeyFromEnv("openrouter", { OPENROUTER_MANAGEMENT_KEY: "FAKE_KEY" })).toEqual({ secret: "FAKE_KEY" });
  });

  it("does not pick up a normal OpenRouter API key", () => {
    expect(readAiCostKeyFromEnv("openrouter", { OPENROUTER_API_KEY: "FAKE_KEY" })).toBeUndefined();
  });
});

describe("inspectXaiManagementKey", () => {
  it.each([
    [["team-token:endpoint:ListApiKeys", "team-token:endpoint:GetUsage"], "read_only"],
    [["team-token:endpoint:ListApiKeys", "team-token:endpoint:CreateApiKey"], "broad"],
    [["team-token:endpoint:*"], "broad"],
    [["team-token:endpoint:ReadWriteBilling"], "broad"],
    [["team-token:endpoint:Checkout"], "broad"],
    [[], "unknown"],
    [undefined, "unknown"],
  ] as const)("reads %j as %s", async (acls, expected) => {
    const { requests, transport } = recordingTransport({ acls });

    await expect(inspectXaiManagementKey({ managementKey: "FAKE_MANAGEMENT_KEY", transport })).resolves.toBe(expected);
    expect(requests[0]).toMatchObject({
      method: "GET",
      url: "https://management-api.x.ai/auth/management-keys/validation",
    });
  });

  it("does not fail when the check itself fails", async () => {
    const transport: AiCostTransport = {
      async requestJson() {
        throw new AiCostRequestError(500);
      },
    };

    await expect(inspectXaiManagementKey({ managementKey: "FAKE_MANAGEMENT_KEY", transport })).resolves.toBe("unknown");
  });
});

function normalize(records: Parameters<typeof normalizeDailyCosts>[0]["records"]) {
  return normalizeDailyCosts({ provider: "xai", records, collectedAt: NOW.toISOString(), confidence: "medium" });
}

function liveClient(provider: AiCostProvider, transport: AiCostTransport): AiCostClient {
  const keys = {
    higgsfield: { secret: "FAKE_KEY_SECRET", identifier: "FAKE_KEY_ID" },
    openrouter: { secret: "FAKE_MANAGEMENT_KEY" },
    xai: { secret: "FAKE_MANAGEMENT_KEY", identifier: "fake-team" },
  };

  return createAiCostClient(provider, keys[provider], { transport });
}

function recordingTransport(...responses: readonly unknown[]) {
  const requests: AiCostRequest[] = [];
  const transport: AiCostTransport = {
    async requestJson(request) {
      requests.push(request);
      return responses[Math.min(requests.length, responses.length) - 1];
    },
  };

  return { requests, transport };
}

function amountsByDay(billing: readonly { periodStart: string; amountMinor: number }[]): Record<string, number> {
  return Object.fromEntries(billing.map((day) => [day.periodStart, day.amountMinor]));
}

async function fixture(provider: AiCostProvider): Promise<unknown> {
  const path = resolve(
    dirname(fileURLToPath(import.meta.url)),
    "../../../../tests/fixtures/providers",
    FIXTURES[provider],
  );

  return JSON.parse(await readFile(path, "utf8"));
}
