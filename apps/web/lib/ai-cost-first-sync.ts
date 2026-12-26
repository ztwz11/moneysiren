import { isAbsolute, join } from "node:path";
import { loadMoneySirenConfig } from "../../../packages/config/src/index";
import {
  AI_COST_KEY_FIELDS,
  createAiCostClient,
  createAiCostConnector,
  inspectXaiManagementKey,
  readAiCostKeyFromEnv,
  type AiCostKey,
  type AiCostProvider,
  type XaiManagementKeyAccess,
} from "../../../packages/connectors/ai-costs/src/index";
import { collectProviderSnapshots, type CollectedProviderSnapshots } from "../../../packages/core/src/index";
import { saveLocalProviderCollection, type LocalProviderCollectionInput } from "../../../packages/db/src/index";
import { setProviderEnvGlobally } from "./local-tools";

const TIMEOUT_MS = 30_000;

export type AiCostKeyWarning = "key_broad" | "key_access_unknown" | "key_not_persisted";

export interface AiCostFirstSyncResult {
  providerKey: AiCostProvider;
  status: "ok" | "partial" | "error";
  stage: "complete" | "validation" | "environment" | "canonical";
  credentialSaved: boolean;
  canonicalSynced: boolean;
  warnings: readonly AiCostKeyWarning[];
  localOnly: true;
  secretsReturned: false;
}

export interface AiCostFirstSyncDependencies {
  cwd?: string;
  env?: Record<string, string | undefined>;
  now?: () => Date;
  collect?: (provider: AiCostProvider, key: AiCostKey, now: Date) => Promise<CollectedProviderSnapshots>;
  inspectXaiKey?: (managementKey: string) => Promise<XaiManagementKeyAccess>;
  saveEnvironment?: (entries: Readonly<Record<string, string>>) => Promise<{ target: string }>;
  saveCanonical?: (input: LocalProviderCollectionInput) => Promise<void>;
}

/** Reads costs with the key first, and saves the key only when that read works. Without a key, retries the saved one. */
export async function runAiCostFirstSync(
  input: { provider: AiCostProvider; key?: AiCostKey },
  dependencies: AiCostFirstSyncDependencies = {},
): Promise<AiCostFirstSyncResult> {
  const { provider } = input;
  const env = dependencies.env ?? process.env;
  const now = (dependencies.now ?? (() => new Date()))();
  const key = input.key ?? readAiCostKeyFromEnv(provider, env);
  const warnings: AiCostKeyWarning[] = [];
  const result = (
    status: AiCostFirstSyncResult["status"],
    stage: AiCostFirstSyncResult["stage"],
    credentialSaved: boolean,
    canonicalSynced = false,
  ): AiCostFirstSyncResult => ({
    providerKey: provider,
    status,
    stage,
    credentialSaved,
    canonicalSynced,
    warnings,
    localOnly: true,
    secretsReturned: false,
  });

  if (key === undefined) {
    return result("error", "validation", false);
  }

  let collection: CollectedProviderSnapshots;

  try {
    collection = await (dependencies.collect ?? collectAiCosts)(provider, key, now);
  } catch {
    return result("error", "validation", false);
  }

  if (collection.provider !== provider || collection.status !== "ok") {
    return result("error", "validation", false);
  }

  if (provider === "xai") {
    const access = await (dependencies.inspectXaiKey ?? inspectXaiKey)(key.secret);

    if (access !== "read_only") {
      warnings.push(access === "broad" ? "key_broad" : "key_access_unknown");
    }
  }

  if (input.key !== undefined) {
    try {
      const saveEnvironment = dependencies.saveEnvironment ?? ((entries: Readonly<Record<string, string>>) =>
        setProviderEnvGlobally(entries, { env, now: () => now }));
      const saved = await saveEnvironment(environmentEntries(provider, key));

      if (saved.target === "process_environment") {
        warnings.push("key_not_persisted");
      }
    } catch {
      return result("error", "environment", false);
    }
  }

  try {
    const configuredDbPath = loadMoneySirenConfig(env).dbPath;
    const dbPath = isAbsolute(configuredDbPath)
      ? configuredDbPath
      : join(dependencies.cwd ?? process.cwd(), configuredDbPath);

    await (dependencies.saveCanonical ?? saveLocalProviderCollection)({
      dbPath,
      provider: {
        key: provider,
        displayName: createAiCostConnector(provider, createAiCostClient(provider, key)).displayName,
        connectorVersion: "0.1.0",
      },
      collectedAt: collection.collectedAt,
      status: collection.status,
      snapshots: collection.snapshots,
      alerts: collection.alerts,
    });
  } catch {
    return result("partial", "canonical", true);
  }

  return result("ok", "complete", true, true);
}

async function collectAiCosts(
  provider: AiCostProvider,
  key: AiCostKey,
  now: Date,
): Promise<CollectedProviderSnapshots> {
  const client = createAiCostClient(provider, key, { signal: AbortSignal.timeout(TIMEOUT_MS) });

  return collectProviderSnapshots(createAiCostConnector(provider, client), { now: () => now });
}

function inspectXaiKey(managementKey: string): Promise<XaiManagementKeyAccess> {
  return inspectXaiManagementKey({ managementKey, signal: AbortSignal.timeout(TIMEOUT_MS) });
}

function environmentEntries(provider: AiCostProvider, key: AiCostKey): Record<string, string> {
  const fields = AI_COST_KEY_FIELDS[provider];

  return {
    [fields.secret]: key.secret,
    ...(fields.identifier === undefined ? {} : { [fields.identifier]: key.identifier ?? "" }),
  };
}
