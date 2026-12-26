import {
  AI_COST_KEY_FIELDS,
  isAiCostProvider,
  type AiCostKey,
  type AiCostProvider,
} from "../../../../../../packages/connectors/ai-costs/src/index";
import { runAiCostFirstSync } from "../../../../lib/ai-cost-first-sync";
import { requireLocalSession } from "../../../../lib/local-security";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_VALUE_LENGTH = 4_096;
const INPUT_KEYS = new Set(["provider", "secret", "identifier"]);
const NO_STORE_HEADERS = {
  "Cache-Control": "no-store, no-cache, must-revalidate, private",
  Pragma: "no-cache",
};

export async function POST(request: Request): Promise<Response> {
  try {
    requireLocalSession(request);
  } catch {
    return safeError("local_session_required", 403);
  }

  const input = await readInput(request);

  if (input === null) {
    return safeError("ai_cost_first_sync_invalid_request", 400);
  }

  try {
    const result = await runAiCostFirstSync(input);
    const status = result.status !== "error" ? 200 : result.stage === "validation" ? 422 : 500;

    return Response.json(result, { status, headers: NO_STORE_HEADERS });
  } catch {
    return safeError("ai_cost_first_sync_failed", 500);
  }
}

async function readInput(request: Request): Promise<{ provider: AiCostProvider; key?: AiCostKey } | null> {
  let body: unknown;

  try {
    body = await request.json();
  } catch {
    return null;
  }

  if (typeof body !== "object" || body === null || Object.keys(body).some((key) => !INPUT_KEYS.has(key))) {
    return null;
  }

  const { provider, secret, identifier } = body as Record<string, unknown>;

  if (typeof provider !== "string" || !isAiCostProvider(provider)) {
    return null;
  }

  if (secret === undefined && identifier === undefined) {
    return { provider };
  }

  const needsIdentifier = AI_COST_KEY_FIELDS[provider].identifier !== undefined;

  if (!isKeyValue(secret, 8) || (needsIdentifier ? !isKeyValue(identifier, 1) : identifier !== undefined)) {
    return null;
  }

  return {
    provider,
    key: {
      secret: secret.trim(),
      ...(needsIdentifier ? { identifier: (identifier as string).trim() } : {}),
    },
  };
}

function isKeyValue(value: unknown, minLength: number): value is string {
  return typeof value === "string" && value.trim().length >= minLength && value.length <= MAX_VALUE_LENGTH;
}

function safeError(code: string, status: number): Response {
  return Response.json({ code, localOnly: true, secretsReturned: false }, { status, headers: NO_STORE_HEADERS });
}
