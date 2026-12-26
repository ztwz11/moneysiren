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

const USAGE_URL = "https://api.higgsfield.ai/models/usage";
// One month has at most 31 daily buckets, so a single page always holds all of them.
const PAGE_LIMIT = 100;

export interface CreateHiggsfieldCostClientOptions {
  apiKeyId: string;
  apiKeySecret: string;
  transport?: AiCostTransport;
  signal?: AbortSignal;
}

export function createHiggsfieldCostClient(options: CreateHiggsfieldCostClientOptions): AiCostClient {
  const keyId = requireKeyPart(options.apiKeyId, "HF_API_KEY_ID");
  const keySecret = requireKeyPart(options.apiKeySecret, "HF_API_KEY_SECRET");
  const transport = options.transport ?? defaultAiCostTransport;

  return {
    async fetchDailyCosts(period) {
      const url = new URL(USAGE_URL);
      url.searchParams.set("start", `${period.startDate}T00:00:00Z`);
      url.searchParams.set("end", period.now);
      url.searchParams.set("timeframe", "day");
      url.searchParams.set("limit", String(PAGE_LIMIT));

      const payload = await transport.requestJson({
        method: "GET",
        url: url.toString(),
        headers: { Authorization: `Key ${keyId}:${keySecret}` },
        ...(options.signal === undefined ? {} : { signal: options.signal }),
      });

      return parseHiggsfieldUsage(payload).filter((record) => isInPeriod(record.date, period));
    },
  };
}

export function parseHiggsfieldUsage(payload: unknown): DailyCostRecord[] {
  const buckets = readList(isRecord(payload) ? payload.time_series : undefined, "Higgsfield time_series");

  return buckets.flatMap((bucket) => {
    const date = readDate(bucket.bucket);

    return readList(bucket.results, "Higgsfield results").map((result) => {
      if (result.currency !== "USD") {
        throw new Error("Higgsfield usage cost is not in USD.");
      }

      return {
        date,
        service: readText(result.model, "Higgsfield"),
        amountUsd: readAmount(result.cost),
      };
    });
  });
}
