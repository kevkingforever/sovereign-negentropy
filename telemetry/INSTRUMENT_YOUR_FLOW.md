# Instrumenting your own payment flow

Any platform that collects or pays out money through an API can produce the events these tools read. This note says what to record. It takes an afternoon to add and uses data the platform already has.

## What to record

One row for each step of a payment, appended to a CSV or a log table that is never edited afterwards.

| Field | Rule |
|---|---|
| payment reference | One value for the whole payment. The same value on every row of that payment |
| event name | One of the names in the tables below |
| time | UTC, to the millisecond, taken from the platform's own clock at the moment the step is seen |

Do not record amounts, names, phone numbers or account numbers. The engine does not read them.

## Settlement evidence: did the money arrive on time

| Event name | When to write it |
|---|---|
| COLLECTED | The customer's payment is confirmed as successful |
| HANDED | The payout request is accepted by the provider |
| SETTLED | The provider confirms the payout reached the recipient |

The agreed period, such as payout within 24 hours of collection, is entered when the report is run. The evidence tool then counts payouts in time, late and unsettled, and shows whether the delay sat before or after the handover to the provider.

## Stage timing: where the time goes

Five event points, written when the platform sees them. The names below are a starting suggestion. What each point means for a given provider is confirmed against what that provider actually reports.

| Event point | Suggested event name | When to write it |
|---|---|---|
| received | REQUESTED | The platform creates the payment request |
| authenticated | ACCEPTED | The provider accepts the request and returns its reference |
| routed | PROMPTED | The provider shows the request as sent on to the customer or the next party |
| cleared | PROVIDER_SUCCESS | The provider reports success, by callback or by status check, whichever comes first |
| settled | LEDGER_POSTED | The platform posts the result to its own ledger |

## Rules that keep the numbers honest

Write each row at the moment the step is seen, not later in a batch. Use one clock and keep it synchronised. Write a row for retries and failures too. Never edit or delete a row. Keep the log append only so that the file hash means something.

## Running the tools on the result

Settlement evidence: open the live page, choose Settlement evidence, load the CSV, map the three columns and enter the agreed period. Or run `python3 evidence/run_sla.py` on the same file.

Stage timing: write a mapping file like `adapters/mapping_example.json` with the event names above, then run `python3 adapters/csv_adapter.py`. For a large export that is already in time order, add `--assume-sorted`.

Sandbox money counts as a real flow for testing the mapping and the ingestion. Sandbox timings are not production timings and should be labelled as sandbox in anything published.
