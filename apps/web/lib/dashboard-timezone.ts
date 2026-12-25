import { systemTimezone } from "../../../packages/view-model/src/billing-period";

export function resolveDashboardTimezone(env: Record<string, string | undefined> = process.env): string {
  const configured = env.MONEYSIREN_TIMEZONE?.trim();

  if (configured !== undefined && configured.length > 0 && isValidTimeZone(configured)) {
    return configured;
  }

  return systemTimezone();
}

function isValidTimeZone(timezone: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: timezone }).format(new Date(0));
    return true;
  } catch {
    return false;
  }
}
