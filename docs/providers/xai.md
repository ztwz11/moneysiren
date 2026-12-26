# xAI Provider

## Scope

Reads the USD cost of one xAI team per model and day for the current UTC month, including today.

Status: experimental. The connector follows the public API reference as read in December 2026 and is tested with fake data only. It has not been checked against a live account.

## Credentials

```text
XAI_MANAGEMENT_KEY=FAKE_XAI_MANAGEMENT_KEY_DO_NOT_USE
XAI_TEAM_ID=fake-xai-team
```

Create the management key in the xAI console under Settings > Management Keys. A normal API key cannot read costs.

A broad management key can also create API keys and buy credits. Limit its endpoints to usage reads and its IP addresses where the console allows it. xAI does not document the permission name for the usage query.

When a key is connected or used for a CLI sync, MoneySiren asks xAI what the key may do. It warns when the key can do more than read, and when the answer is unclear.

Keys come from environment variables or the local credential store. They are never written to SQLite. On macOS and Linux, a key entered in the web app lasts only until MoneySiren stops.

## Read-Only Guarantee

MoneySiren calls only these two endpoints:

- `POST https://management-api.x.ai/v1/billing/teams/{team_id}/usage`, a query that changes nothing
- `GET https://management-api.x.ai/auth/management-keys/validation`, the key check

## Fixture Mode

```bash
MONEYSIREN_XAI_FIXTURE=tests/fixtures/providers/xai/usage.json \
  pnpm --filter moneysiren dev -- sync --provider xai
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

Not stored: the team ID, key details, request counts, token counts, and raw responses. Errors keep only the HTTP status.

## Limits

- Today's cost is provisional.
- If xAI cuts off the per-model answer, MoneySiren asks again for daily totals only. If that is cut off too, the sync fails instead of showing a total that is too low.
- One team per connection.

## References

- Billing API: https://docs.x.ai/developers/rest-api-reference/management/billing
- Management API guide: https://docs.x.ai/developers/management-api-guide
