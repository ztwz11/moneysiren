export interface BillingPeriod {
  periodStart: string;
  periodEnd: string;
}

export interface BillingPeriodClock {
  now: Date;
  timezone: string;
}

export function systemTimezone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
}

/**
 * Providers report whole-day billing periods, either one bucket per day or one per billing cycle.
 * A period belongs to this month when it starts this month, or when it is the cycle that covers today.
 */
export function isCurrentMonthPeriod(period: BillingPeriod, clock: BillingPeriodClock): boolean {
  const start = period.periodStart.slice(0, 10);
  const end = period.periodEnd.slice(0, 10);
  const today = localDateKey(clock);

  return start.slice(0, 7) === today.slice(0, 7) || (start <= today && today < end);
}

/** Only day-sized buckets can say what was spent today; a month-to-date total cannot. */
export function isTodayPeriod(period: BillingPeriod, clock: BillingPeriodClock): boolean {
  const start = period.periodStart.slice(0, 10);

  return start === localDateKey(clock) && period.periodEnd.slice(0, 10) <= nextDateKey(start);
}

function localDateKey(clock: BillingPeriodClock): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: clock.timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(clock.now);
  const part = (type: "year" | "month" | "day") => parts.find((item) => item.type === type)?.value ?? "";

  return `${part("year")}-${part("month")}-${part("day")}`;
}

function nextDateKey(dateKey: string): string {
  const date = new Date(`${dateKey}T00:00:00.000Z`);

  if (Number.isNaN(date.getTime())) {
    return dateKey;
  }

  date.setUTCDate(date.getUTCDate() + 1);

  return date.toISOString().slice(0, 10);
}
