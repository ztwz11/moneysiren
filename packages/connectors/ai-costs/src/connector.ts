import {
  currentAiCostPeriod,
  normalizeDailyCosts,
  type AiCostConfidence,
  type AiCostPeriod,
  type AiCostProvider,
  type AiCostSnapshotBundle,
  type DailyCostRecord,
} from "./daily-costs.js";
import { createHiggsfieldCostClient, parseHiggsfieldUsage } from "./higgsfield.js";
import { AI_COST_KEY_FIELDS } from "./keys.js";
import { createOpenRouterCostClient, parseOpenRouterActivity } from "./openrouter.js";
import { AiCostRequestError, type AiCostTransport } from "./transport.js";
import { createXaiCostClient, parseXaiUsage } from "./xai.js";

export interface AiCostClient {
  fetchDailyCosts(period: AiCostPeriod): Promise<readonly DailyCostRecord[]>;
}

export interface AiCostAlert {
  provider: AiCostProvider;
  createdAt: string;
  severity: "warning";
  category: "provider-sync";
  title: string;
  message: string;
}

export interface AiCostCollectionResult {
  collectedAt: string;
  status: "ok" | "error";
  snapshots: AiCostSnapshotBundle;
  alerts: readonly AiCostAlert[];
  errors?: readonly string[];
}

export interface AiCostConnector {
  kind: AiCostProvider;
  displayName: string;
  access: "read-only";
  collect(context: { now(): Date }): Promise<AiCostCollectionResult>;
}

interface AiCostProviderDefinition {
  displayName: string;
  confidence: AiCostConfidence;
  rejectedKeyHint: string;
  parse(payload: unknown): DailyCostRecord[];
}

const DEFINITIONS: Readonly<Record<AiCostProvider, AiCostProviderDefinition>> = {
  higgsfield: {
    displayName: "Higgsfield",
    // Higgsfield calls this usage analytics, not a billing record, and it can lag.
    confidence: "low",
    rejectedKeyHint: "Check the API key ID and secret.",
    parse: parseHiggsfieldUsage,
  },
  openrouter: {
    displayName: "OpenRouter",
    confidence: "medium",
    rejectedKeyHint: "A management key that can read activity is required; a normal API key does not work.",
    parse: parseOpenRouterActivity,
  },
  xai: {
    displayName: "xAI (Grok)",
    confidence: "medium",
    rejectedKeyHint: "Check the management key, its usage permission, and the team ID.",
    parse: parseXaiUsage,
  },
};

const EMPTY_SNAPSHOTS: AiCostSnapshotBundle = { usage: [], billing: [], serviceHealth: [], costEstimates: [] };

export function createAiCostConnector(provider: AiCostProvider, client: AiCostClient): AiCostConnector {
  const definition = DEFINITIONS[provider];

  return {
    kind: provider,
    displayName: definition.displayName,
    access: "read-only",
    async collect(context) {
      const now = context.now();
      const collectedAt = now.toISOString();

      try {
        const records = await client.fetchDailyCosts(currentAiCostPeriod(now));

        return {
          collectedAt,
          status: "ok",
          snapshots: normalizeDailyCosts({ provider, records, collectedAt, confidence: definition.confidence }),
          alerts: [],
        };
      } catch (error) {
        const message = failureMessage(definition, error);

        return {
          collectedAt,
          status: "error",
          snapshots: EMPTY_SNAPSHOTS,
          alerts: [{
            provider,
            createdAt: collectedAt,
            severity: "warning",
            category: "provider-sync",
            title: `${definition.displayName} cost sync failed`,
            message,
          }],
          errors: [message],
        };
      }
    },
  };
}

export interface AiCostKey {
  secret: string;
  identifier?: string;
}

export function createAiCostClient(
  provider: AiCostProvider,
  key: AiCostKey,
  options: { transport?: AiCostTransport; signal?: AbortSignal } = {},
): AiCostClient {
  if (provider === "openrouter") {
    return createOpenRouterCostClient({ managementKey: key.secret, ...options });
  }

  const identifier = key.identifier ?? "";

  return provider === "xai"
    ? createXaiCostClient({ managementKey: key.secret, teamId: identifier, ...options })
    : createHiggsfieldCostClient({ apiKeyId: identifier, apiKeySecret: key.secret, ...options });
}

/** Returns undefined when any of the provider's environment variables is missing. */
export function readAiCostKeyFromEnv(
  provider: AiCostProvider,
  env: Readonly<Record<string, string | undefined>>,
): AiCostKey | undefined {
  const fields = AI_COST_KEY_FIELDS[provider];
  const secret = env[fields.secret]?.trim();
  const identifier = fields.identifier === undefined ? undefined : env[fields.identifier]?.trim();

  if (!secret || (fields.identifier !== undefined && !identifier)) {
    return undefined;
  }

  return identifier === undefined ? { secret } : { secret, identifier };
}

/** Replays a fake provider response from a fixture file. */
export function createStaticAiCostClient(provider: AiCostProvider, payload: unknown): AiCostClient {
  return {
    async fetchDailyCosts() {
      return DEFINITIONS[provider].parse(payload);
    },
  };
}

function failureMessage(definition: AiCostProviderDefinition, error: unknown): string {
  if (error instanceof AiCostRequestError) {
    return error.status === 401 || error.status === 403
      ? `${definition.displayName} rejected the key. ${definition.rejectedKeyHint}`
      : `${definition.displayName} usage request failed with status ${error.status}.`;
  }

  return `${definition.displayName} usage could not be read.`;
}
