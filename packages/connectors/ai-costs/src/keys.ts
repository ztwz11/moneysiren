import type { AiCostProvider } from "./daily-costs.js";

export type { AiCostProvider };

export interface AiCostKeyFields {
  secret: string;
  identifier?: string;
}

/** Environment variables each provider needs: one secret and, for some, an ID that goes with it. */
export const AI_COST_KEY_FIELDS: Readonly<Record<AiCostProvider, AiCostKeyFields>> = {
  higgsfield: { secret: "HF_API_KEY_SECRET", identifier: "HF_API_KEY_ID" },
  openrouter: { secret: "OPENROUTER_MANAGEMENT_KEY" },
  xai: { secret: "XAI_MANAGEMENT_KEY", identifier: "XAI_TEAM_ID" },
};

export const AI_COST_PROVIDERS = Object.keys(AI_COST_KEY_FIELDS) as readonly AiCostProvider[];

export function isAiCostProvider(value: string): value is AiCostProvider {
  return Object.hasOwn(AI_COST_KEY_FIELDS, value);
}
