# Importing data

Data import accepts CSV (RFC 4180, header row), JSON (an array, or `{ "events": [...] }`) and JSONL, up to 5 MB and 20,000 rows per file.

1. Choose the dataset: **provider events**, **ledger entries** or **engineering changes**. Templates are in the wizard.
2. Upload or drop the file and name the source.
3. Review the suggested mapping. Required fields: events need a source event id, occurred time, stage and status; ledger entries need entry ref, payment ref, account, direction, amount, currency, posted time; changes need id, kind, service, title, time.
4. Set how amounts are written (major `12.34` or minor `1234`) and what to do with timestamps without a timezone (reject by default, or assume an offset).
5. Preview shows valid, rejected and already-imported counts with row-level errors. Nothing is written until you import.

Rules that keep the data honest:
- Amounts must fit the currency's precision (`1.005 USD` is rejected, not rounded).
- Cells that look like spreadsheet formulas are kept as data and flagged.
- Re-importing the same file adds nothing: event ids are derived from the source and source event id.
- Rejected rows are stored raw so they can be reprocessed after a fix; they never enter analysis.
- Customer identifiers are pseudonymized on import.

## Webhooks

`POST` JSON to the app's web trigger URL with:
- `x-payoutline-timestamp`: Unix seconds (within 5 minutes of now)
- `x-payoutline-delivery`: a unique id per delivery (8–128 safe characters)
- `x-payoutline-signature`: `v1=` + hex HMAC-SHA256 of `timestamp + "." + delivery + "." + body` with the secret from Settings

Webhook amounts are major units (`"12.34"`), sent as JSON strings or numbers; numbers are read from their exact text, never through floating point. A provider that sends integer minor units must convert them, or use file import with the minor-unit option.

Responses: `202` accepted (with counts), `200` duplicate delivery (not reprocessed), `400` malformed, `401` bad signature or stale, `413` too large, `503` no secret configured, or processing failed (the delivery is released; retry it).
