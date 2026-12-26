export type AiCostProvider = "higgsfield" | "openrouter" | "xai";
export type AiCostConfidence = "low" | "medium";

/** One provider-reported cost for one UTC day. */
export interface DailyCostRecord {
  /** UTC day, YYYY-MM-DD. */
  date: string;
  service: string;
  amountUsd: number | string;
}

/** The current UTC month up to and including today. */
export interface AiCostPeriod {
  startDate: string;
  endDateExclusive: string;
  now: string;
}

export interface AiCostUsageSnapshot {
  provider: AiCostProvider;
  collectedAt: string;
  service: string;
  metric: "unblended_cost";
  unit: "USD";
  value: number;
}

export interface AiCostBillingSnapshot {
  provider: AiCostProvider;
  collectedAt: string;
  periodStart: string;
  periodEnd: string;
  amountMinor: number;
  currency: "USD";
  status: "estimated";
}

export interface AiCostServiceHealthSnapshot {
  provider: AiCostProvider;
  collectedAt: string;
  service: string;
  status: "ok";
}

export interface AiCostEstimate {
  provider: AiCostProvider;
  collectedAt: string;
  periodStart: string;
  periodEnd: string;
  estimatedAmountMinor: number;
  currency: "USD";
  confidence: AiCostConfidence;
}

export interface AiCostSnapshotBundle {
  usage: readonly AiCostUsageSnapshot[];
  billing: readonly AiCostBillingSnapshot[];
  serviceHealth: readonly AiCostServiceHealthSnapshot[];
  costEstimates: readonly AiCostEstimate[];
}

export interface NormalizeDailyCostsInput {
  provider: AiCostProvider;
  records: readonly DailyCostRecord[];
  collectedAt: string;
  confidence: AiCostConfidence;
}

const NANO_USD = 1_000_000_000;
const NANO_USD_PER_CENT = NANO_USD / 100;
const DECIMAL_PATTERN = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const KEY_LIKE_PATTERN = /\b(?:sk|xai)-[A-Za-z0-9_-]{24,}/;
const MAX_SERVICE_LENGTH = 120;

export function currentAiCostPeriod(now: Date): AiCostPeriod {
  const today = now.toISOString().slice(0, 10);

  return {
    startDate: `${today.slice(0, 7)}-01`,
    endDateExclusive: nextDate(today),
    now: now.toISOString(),
  };
}

export function normalizeDailyCosts(input: NormalizeDailyCostsInput): AiCostSnapshotBundle {
  const nanoUsdByDate = new Map<string, number>();
  const nanoUsdByService = new Map<string, number>();

  for (const record of input.records) {
    const date = requireDate(record.date);
    const service = normalizeServiceName(record.service);
    const nanoUsd = usdToNanoUsd(record.amountUsd);

    nanoUsdByDate.set(date, (nanoUsdByDate.get(date) ?? 0) + nanoUsd);
    nanoUsdByService.set(service, (nanoUsdByService.get(service) ?? 0) + nanoUsd);
  }

  const days = roundDaysToCents(nanoUsdByDate);
  const spentByService = [...nanoUsdByService.entries()]
    .filter(([, nanoUsd]) => nanoUsd !== 0)
    .sort(([first], [second]) => first.localeCompare(second));
  // The dashboard shows the newest rows it has, so an empty month needs a zero row to replace last month's.
  const serviceTotals = spentByService.length === 0 ? [["All models", 0] as const] : spentByService;
  const base = { provider: input.provider, collectedAt: input.collectedAt };

  return {
    usage: serviceTotals.map(([service, nanoUsd]) => ({
      ...base,
      service,
      metric: "unblended_cost",
      unit: "USD",
      value: nanoUsd / NANO_USD,
    })),
    billing: days.map((day) => ({
      ...base,
      periodStart: day.date,
      periodEnd: nextDate(day.date),
      amountMinor: day.amountMinor,
      currency: "USD",
      status: "estimated",
    })),
    // Records that a read succeeded even when nothing was spent this month.
    serviceHealth: [{ ...base, service: "Usage API", status: "ok" }],
    costEstimates: days.map((day) => ({
      ...base,
      periodStart: day.date,
      periodEnd: nextDate(day.date),
      estimatedAmountMinor: day.amountMinor,
      currency: "USD",
      confidence: input.confidence,
    })),
  };
}

/**
 * Snapshots hold whole cents, but a day of API calls often costs less than one.
 * Rounding the running month total instead of each day keeps the month exact to the cent.
 */
function roundDaysToCents(nanoUsdByDate: ReadonlyMap<string, number>): Array<{ date: string; amountMinor: number }> {
  let month = "";
  let runningNanoUsd = 0;
  let assignedCents = 0;

  return [...nanoUsdByDate.entries()]
    .sort(([first], [second]) => first.localeCompare(second))
    .map(([date, nanoUsd]) => {
      if (date.slice(0, 7) !== month) {
        month = date.slice(0, 7);
        runningNanoUsd = 0;
        assignedCents = 0;
      }

      runningNanoUsd += nanoUsd;
      const totalCents = Math.round(runningNanoUsd / NANO_USD_PER_CENT);
      const amountMinor = totalCents - assignedCents;
      assignedCents = totalCents;

      return { date, amountMinor };
    });
}

function usdToNanoUsd(amount: number | string): number {
  const text = typeof amount === "number" ? String(amount) : amount.trim();
  const nanoUsd = DECIMAL_PATTERN.test(text) ? Math.round(Number(text) * NANO_USD) : Number.NaN;

  if (!Number.isSafeInteger(nanoUsd)) {
    throw new Error("AI cost amount must be a finite decimal number.");
  }

  return nanoUsd;
}

function normalizeServiceName(value: string): string {
  if (KEY_LIKE_PATTERN.test(value)) {
    return "Unlabeled";
  }

  // Local storage refuses text that looks like an ID or key, and one model called "mask-v1" must not block a sync.
  const name = value
    .replace(/[^\p{L}\p{N} ./:_()+-]/gu, " ")
    .replace(/(acct|project|invoice)_/gi, "$1 ")
    .replace(/sk-/gi, (match) => `${match.slice(0, 2)} `)
    .replace(/\s+/g, " ")
    .trim();

  return name.length === 0 ? "Unlabeled" : name.slice(0, MAX_SERVICE_LENGTH);
}

function requireDate(value: string): string {
  if (!DATE_PATTERN.test(value) || Number.isNaN(Date.parse(`${value}T00:00:00.000Z`))) {
    throw new Error("AI cost record is missing a valid UTC date.");
  }

  return value;
}

function nextDate(date: string): string {
  const next = new Date(`${date}T00:00:00.000Z`);
  next.setUTCDate(next.getUTCDate() + 1);

  return next.toISOString().slice(0, 10);
}

/** Reads a provider timestamp or date as its UTC day. */
export function readDate(value: unknown): string {
  return requireDate(typeof value === "string" ? value.slice(0, 10) : "");
}

export function readAmount(value: unknown): number | string {
  if (typeof value !== "number" && typeof value !== "string") {
    throw new Error("AI cost amount is missing.");
  }

  return value;
}

export function readList(value: unknown, label: string): readonly Record<string, unknown>[] {
  if (!Array.isArray(value) || !value.every(isRecord)) {
    throw new Error(`${label} is missing from the usage response.`);
  }

  return value;
}

export function readText(value: unknown, fallback: string): string {
  return typeof value === "string" && value.trim().length > 0 ? value : fallback;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isInPeriod(date: string, period: AiCostPeriod): boolean {
  return period.startDate <= date && date < period.endDateExclusive;
}
