# Settlement evidence

Checks whether each payment reached the merchant within its agreed settlement period, and produces a fingerprint that an auditor can recompute.

Status: working and tested on synthetic data. It has not been run on a real operator export.

## What it does
Reads one row per event: a payment reference, a kind and a time in integer milliseconds UTC. The kinds are `start` (money collected), `handed` (handed to the settlement bank or partner, optional) and `settled` (settled to the merchant).
For each payment it finds the deadline from the agreed period, then counts payments settled in time, settled late, not settled past the deadline, and not yet due. For late and unsettled payments it says whether the time was held before or after the hand over.

The agreed period is either business days after the collection day (T+N, where T+0 is the end of the collection day) or a number of hours. Weekends are not business days. Holidays come only from the list you give. Settling at the deadline instant counts as late.

The fingerprint is a SHA 256 of the counts, percentiles, by day table and settings, with the input file's SHA 256 included. The same events and settings always give the same fingerprint, whatever the order of the events. Percentiles use the nearest rank method.

## What it does not do
One agreed period applies to the whole file. It does not read amounts, names or accounts. It does not show that the source logs are complete. Times are UTC, which is Ghana time all year.

## Run the checks
```
cd telemetry/evidence
python3 check_sla.py
```
The last line should read `40 of 40 checks passed`. The checks cover the business day and holiday rules, the deadline boundary, repeated and out of order events, and a test on synthetic provider data with injected faults, where the report must find the injected bank delay, provider hold and unsettled payments exactly.

## Browser version
`../web/index.html` runs the same method in a browser tab and uploads nothing. A JavaScript port of the stage timing engine is in the same file. On five test sets of up to 55,000 events, the browser version gave the same counts, percentiles, breach lists and fingerprints as `sla.py`. To repeat that check, run `python3 verify_cases.py` and then `node xcheck.js` in `../web/test`.

## Recompute a result from a file
`run_sla.py` runs the method on a CSV from the command line and prints the file's SHA 256 and the fingerprint. The file `example_events.csv` is synthetic: 3,000 payments with a semicolon delimiter and event names of "Payment collected", "Sent to settlement bank" and "Credited to merchant".
```
python3 run_sla.py example_events.csv --ref Reference --event Stage --time Time \
  --start "Payment collected" --handed "Sent to settlement bank" --settled "Credited to merchant" \
  --mode tn --value 2 --k 100 --holidays 2026-12-03
```
Expected output:
```
file sha256: 2834bb25a6b3edc4dbed488ce1416920bc07e266cec8fc86a6657327266889d0
fingerprint: e5bd42525e61d0cb7262248c189cb699cd4c7f6080a7b11a8feb38b162934950
counts: {"due": 3000, "late": 138, "on_time": 2856, "overdue": 6, "payments": 3000, "pending": 0}
```
Open `../web/index.html`, choose Settlement evidence, load the same file, set the period to business day 2, the minimum group to 100 and the holiday to 2026-12-03. The page shows the same file hash and fingerprint. The fingerprint covers the settings, so a different holiday list gives a different fingerprint.
