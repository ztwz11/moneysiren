# Higgsfield Provider

## Scope

Reads the estimated USD cost of completed Higgsfield API generations for the current UTC month.

Status: experimental. The connector follows the public API reference as read in December 2026 and is tested with fake data only. It has not been checked against a live account.

## Credentials

```text
HF_API_KEY_ID=FAKE_HIGGSFIELD_KEY_ID_DO_NOT_USE
HF_API_KEY_SECRET=FAKE_HIGGSFIELD_KEY_SECRET_DO_NOT_USE
```

Create the key in the Higgsfield API console. Higgsfield documents no read-only key, so this key can also start paid generations. Use a separate key for MoneySiren so that you can revoke it on its own.

Keys come from environment variables or the local credential store. They are never written to SQLite. On macOS and Linux, a key entered in the web app lasts only until MoneySiren stops.

## Read-Only Guarantee

MoneySiren calls only `GET https://api.higgsfield.ai/models/usage`.

## Fixture Mode

```bash
MONEYSIREN_HIGGSFIELD_FIXTURE=tests/fixtures/providers/higgsfield/usage.json \
  pnpm --filter moneysiren dev -- sync --provider higgsfield
```

The fixture is written by hand from the public API reference. Every value in it is fake.

## Normalized Output

- `billing`: one estimated USD amount per UTC day of the current month, in cents
- `costEstimates`: the same daily amounts, confidence `low`
- `usage`: this month's USD cost per model (`unblended_cost`)
- `serviceHealth`: one row that marks the read as successful

Daily amounts are rounded so that they add up to the month total. A day that costs less than a cent can show as 0 and be counted on a later day.

## Data Handling

Stored in local SQLite: dates, model names, and USD amounts. They appear in the dashboard, HUD, and reports.

Not stored: key IDs, request counts, token counts, and raw responses. Errors keep only the HTTP status.

## Limits

- Higgsfield describes these costs as estimates, not billing records. They can lag.
- Website plan credits are billed separately and are not included.
- A response in a currency other than USD is treated as an error.

## References

- Usage and billing: https://docs.higgsfield.ai/docs/enterprise/usage-and-billing
