# OpenRouter Provider

## Scope

Reads what OpenRouter charged per model and day for the current UTC month, through yesterday.

Status: experimental. The connector follows the public API reference as read in December 2026 and is tested with fake data only. It has not been checked against a live account.

## Credentials

```text
OPENROUTER_MANAGEMENT_KEY=FAKE_OPENROUTER_MANAGEMENT_KEY_DO_NOT_USE
```

Create a management key with only `activity:read`, and set an expiration date. A normal API key (`OPENROUTER_API_KEY`) cannot read activity, and MoneySiren does not use one.

Keys come from environment variables or the local credential store. They are never written to SQLite. On macOS and Linux, a key entered in the web app lasts only until MoneySiren stops.

## Read-Only Guarantee

MoneySiren calls only `GET https://openrouter.ai/api/v1/activity`.

## Fixture Mode

```bash
MONEYSIREN_OPENROUTER_FIXTURE=tests/fixtures/providers/openrouter/activity.json \
  pnpm --filter moneysiren dev -- sync --provider openrouter
```

The fixture is written by hand from the public API reference. Every value in it is fake.

## Normalized Output

- `billing`: one estimated USD amount per UTC day of the current month, in cents
- `costEstimates`: the same daily amounts, confidence `medium`
- `usage`: this month's USD cost per model (`unblended_cost`)
- `serviceHealth`: one row that marks the read as successful

Daily amounts are rounded so that they add up to the month total. A day that costs less than a cent can show as 0 and be counted on a later day.

## Data Handling

Stored in local SQLite: dates, model names, and USD amounts. They appear in the dashboard, HUD, and reports.

Not stored: endpoint IDs, provider names, request counts, token counts, and raw responses. Errors keep only the HTTP status.

## Limits

- The API reports the last 30 completed UTC days, so today is never included. On the 1st, the month is empty. On the 31st, the 1st is still inside the 30 days.
- A sync stores the current month only, so the last day of a month is not kept in local history. Dashboard totals are not affected, because they cover the current month.
- Spend on your own provider keys (BYOK) is billed by that provider and is not included.
- Credit purchases and fees on them are not included.

## References

- Activity API: https://openrouter.ai/docs/api/api-reference/analytics/get-user-activity
- Management keys: https://openrouter.ai/docs/guides/overview/auth/management-api-keys
- Fine-grained management keys: https://openrouter.ai/docs/guides/overview/auth/fine-grained-management-keys
