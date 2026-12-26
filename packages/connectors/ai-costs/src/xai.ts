import {
  isInPeriod,
  isRecord,
  readAmount,
  readDate,
  readList,
  readText,
  type AiCostPeriod,
  type DailyCostRecord,
} from "./daily-costs.js";
import { defaultAiCostTransport, requireKeyPart, type AiCostTransport } from "./transport.js";
import type { AiCostClient } from "./connector.js";

const MANAGEMENT_API_URL = "https://management-api.x.ai";
const TEAM_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
const READ_ACL_PATTERN = /(?:^|:)(?:Get|List|Read|Check|Query|View)(?:[A-Z][A-Za-z]*)?$/;
const CHANGE_ACL_PATTERN = /write|create|update|delete/i;

export interface CreateXaiCostClientOptions {
  managementKey: string;
  teamId: string;
  transport?: AiCostTransport;
  signal?: AbortSignal;
}

export type XaiManagementKeyAccess = "read_only" | "broad" | "unknown";

/**
 * A management key can also create API keys and buy credits.
 * This client only ever calls the usage query, which is a POST that changes nothing.
 */
export function createXaiCostClient(options: CreateXaiCostClientOptions): AiCostClient {
  const managementKey = requireKeyPart(options.managementKey, "XAI_MANAGEMENT_KEY");
  const teamId = options.teamId.trim();

  if (!TEAM_ID_PATTERN.test(teamId)) {
    throw new Error("XAI_TEAM_ID is not a valid team ID.");
  }

  const transport = options.transport ?? defaultAiCostTransport;
  const requestUsage = (period: AiCostPeriod, groupBy: readonly string[]) => transport.requestJson({
    method: "POST",
    url: `${MANAGEMENT_API_URL}/v1/billing/teams/${teamId}/usage`,
    headers: {
      Authorization: `Bearer ${managementKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      analyticsRequest: {
        timeRange: {
          startTime: `${period.startDate} 00:00:00`,
          endTime: `${period.endDateExclusive} 00:00:00`,
          timezone: "Etc/GMT",
        },
        timeUnit: "TIME_UNIT_DAY",
        values: [{ name: "usd", aggregation: "AGGREGATION_SUM" }],
        groupBy,
        filters: [],
      },
    }),
    ...(options.signal === undefined ? {} : { signal: options.signal }),
  });

  return {
    async fetchDailyCosts(period) {
      const byModel = await requestUsage(period, ["description"]);
      // A cut-off response would understate the total, so ask again for one row per day.
      const payload = isLimitReached(byModel) ? await requestUsage(period, []) : byModel;

      return parseXaiUsage(payload).filter((record) => isInPeriod(record.date, period));
    },
  };
}

export function parseXaiUsage(payload: unknown): DailyCostRecord[] {
  if (isLimitReached(payload)) {
    throw new Error("xAI usage response is incomplete.");
  }

  return readList(isRecord(payload) ? payload.timeSeries : undefined, "xAI timeSeries").flatMap((series) => {
    const service = readText(Array.isArray(series.group) ? series.group[0] : undefined, "xAI API");

    return readList(series.dataPoints, "xAI dataPoints").map((point) => ({
      date: readDate(point.timestamp),
      service,
      amountUsd: readAmount(Array.isArray(point.values) ? point.values[0] : undefined),
    }));
  });
}

/**
 * Asks xAI what a management key may do. xAI does not publish its billing permission names,
 * so anything that is not clearly a read permission counts as broad.
 */
export async function inspectXaiManagementKey(options: {
  managementKey: string;
  transport?: AiCostTransport;
  signal?: AbortSignal;
}): Promise<XaiManagementKeyAccess> {
  try {
    const payload = await (options.transport ?? defaultAiCostTransport).requestJson({
      method: "GET",
      url: `${MANAGEMENT_API_URL}/auth/management-keys/validation`,
      headers: { Authorization: `Bearer ${requireKeyPart(options.managementKey, "XAI_MANAGEMENT_KEY")}` },
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    });
    const acls = isRecord(payload) ? payload.acls : undefined;

    if (!Array.isArray(acls) || acls.length === 0) {
      return "unknown";
    }

    return acls.every(isReadAcl) ? "read_only" : "broad";
  } catch {
    return "unknown";
  }
}

function isReadAcl(acl: unknown): boolean {
  return typeof acl === "string" && READ_ACL_PATTERN.test(acl) && !CHANGE_ACL_PATTERN.test(acl);
}

function isLimitReached(payload: unknown): boolean {
  return isRecord(payload) && payload.limitReached === true;
}
