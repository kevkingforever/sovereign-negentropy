# Adapter notes

An adapter turns an operator's own event export into the three things the engine reads: a transaction identifier, an event code and a timestamp. This folder holds a reference adapter for CSV exports.

Status: working and tested on synthetic data. The next step is a pilot on a real export.

## What the adapter does

1. Reads a CSV export. The column names and the operator's event names are set in a mapping file, so the operator's format does not need to change.
2. Maps each operator event name to an engine event code. Events with no mapping are counted and skipped.
3. Replaces every transaction identifier with a salted keyed hash (HMAC SHA256) before the engine sees it. The salt is a secret held by the operator in the environment variable `SN_SALT`. The engine does not pseudonymise, so this step is the adapter's job.
4. Sorts the events by time, runs the engine, and writes one aggregate report. The report holds per window summaries, a pooled summary and data quality counts. It holds no raw identifiers, amounts or names.

## The engine's event points

The engine uses five event points and times the four stages between them.

| Code | Event point | Stage that ends here |
|:---|:---|:---|
| 0 | Received | none |
| 1 | Authenticated | authentication |
| 2 | Routed | routing and transit |
| 3 | Cleared | clearing wait |
| 4 | Settled | settlement confirmation |

Anything that happens before the received event, such as a customer initiation step, is not a timed stage in version 0.3.

## How to run it

```
export SN_SALT="a long secret kept by the operator"
python3 csv_adapter.py --input events.csv --mapping mapping_example.json --out report.json
```

To test it without any real data:

```
python3 make_demo_events.py demo_events.csv
python3 csv_adapter.py --input demo_events.csv --mapping mapping_example.json --out demo_report.json
```

The demo uses invented column and event names and synthetic delays. On a run of 20,000 synthetic payments the report recovers the known medians (0.05, 0.20, 0.80 and 0.15 seconds for the four stages) to within a few percent, with no rejected events.

## What the operator provides

1. An export with one row per event, from a copy or replica, for one agreed payment flow.
2. A transaction reference that is the same on every event of a payment.
3. An event name and a timestamp on each row. Retry count and a failed flag are optional.
4. A mapping of the operator's event names to the five event points, agreed in a short working session.

## Limits

1. **Strict order.** Each transaction must pass through codes 0, 1, 2, 3 and 4 in sequence. A skipped or repeated code is rejected and counted. Flows that skip a step, or that repeat a step on retry, need to be normalised first. How common this is in a given operator's logs is not known until the export is seen.
2. **One identifier and one clock.** Events of a payment must share an identifier. Timestamps must come from clocks that agree, because an event that appears to go backwards in time is rejected.
3. **Whole file in memory.** The adapter suits a pilot sample or a replica export, not a continuous feed.
4. **Small groups are hidden.** Any window or stage with fewer than 50 transactions behind it is suppressed.
5. **Real data.** The adapter has been checked on synthetic events. A real export is the next test.

## Questions for the mapping session

1. Which payment flow should be measured first?
2. Which logged event matches each of the five event points?
3. Is there one reference that follows a payment through every event?
4. Are timestamps recorded to the millisecond, and in one time zone?
5. How are retries recorded: as repeated events, or as a counter?
6. How are failures recorded, and does the payment continue afterwards?
7. Can a replica or an export be produced without touching the live system?
8. Who would review the design for security before any data moves?

## Large exports

By default the adapter reads the whole export, sorts it by time and then feeds the engine. That holds every event in memory, which suits exports of a few million events. For a large export that is already in time order, add `--assume-sorted`. The adapter then streams the file row by row and memory stays low. Rows that arrive out of order are rejected by the engine and counted, so a file that is not in time order shows up in the data quality figures.

```
python3 csv_adapter.py --input events.csv --mapping mapping.json --out report.json --assume-sorted
```

In a test on 1.5 million synthetic events on a shared two core machine, the streaming path handled about 130,000 events a second with a peak of under 50 MB, and the sort in memory path used about 470 MB. Real logs will differ. To check that the two paths give the same report on a time ordered file, run `python3 check_streaming.py`.
