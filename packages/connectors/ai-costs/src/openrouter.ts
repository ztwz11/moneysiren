import {
  isInPeriod,
  isRecord,
  readAmount,
  readDate,
  readList,
  readText,
  type DailyCostRecord,
} from "./daily-costs.js";
import { defaultAiCostTransport, requireKeyPart, type AiCostTransport } from "./transport.js";
import type { AiCostClient } from "./connector.js";

const ACTIVITY_URL = "https://openrouter.ai/api/v1/activity";

export interface CreateOpenRouterCostClientOptions {
  managementKey: string;
  transport?: AiCostTransport;
  signal?: AbortSignal;
}

export function createOpenRouterCostClient(options: CreateOpenRouterCostClientOptions): AiCostClient {
  const managementKey = requireKeyPart(options.managementKey, "OPENROUTER_MANAGEMENT_KEY");
  const transport = options.transport ?? defaultAiCostTransport;

  return {
    // The endpoint always covers the last 30 completed UTC days, so today is never included.
    async fetchDailyCosts(period) {
      const payload = await transport.requestJson({
        method: "GET",
        url: ACTIVITY_URL,
        headers: { Authorization: `Bearer ${managementKey}` },
        ...(options.signal === undefined ? {} : { signal: options.signal }),
      });

      return parseOpenRouterActivity(payload).filter((record) => isInPeriod(record.date, period));
    },
  };
}

/** `usage` is what OpenRouter charged. Spend on the user's own provider keys (BYOK) is billed elsewhere and left out. */
export function parseOpenRouterActivity(payload: unknown): DailyCostRecord[] {
  return readList(isRecord(payload) ? payload.data : undefined, "OpenRouter activity").map((item) => ({
    date: readDate(item.date),
    service: readText(item.model, "OpenRouter"),
    amountUsd: readAmount(item.usage),
  }));
}
