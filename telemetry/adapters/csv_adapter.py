"""Reference adapter: turns an operator's event export (CSV) into the engine's event format.

What it does
    1. Reads a CSV of operator events. Column names and event names are set in a mapping file.
    2. Maps each operator event name to an engine event code (0 received, 1 authenticated,
       2 routed, 3 cleared, 4 settled). Events with no mapping are counted and skipped.
    3. Replaces every transaction identifier with a salted keyed hash (HMAC SHA256) before the
       identifier reaches the engine. The salt comes from the environment variable SN_SALT and
       never leaves the operator. The engine itself does not pseudonymise.
    4. Sorts events by time, feeds them to the engine, and writes an aggregate report.

What it does not do
    It does not read amounts, names or account numbers, and it writes none. The output holds
    only per window summaries, counts and the data quality figures. It never writes the source
    system. It holds the whole file in memory, so it suits a pilot sample or a replica export,
    not a continuous feed.

Standard library only. MIT licence.
"""
from __future__ import annotations

import argparse
import csv
import hashlib
import hmac
import json
import os
import sys
from datetime import datetime, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from pipeline import Pipeline  # noqa: E402


def parse_ts(value: str, fmt: str) -> float:
    if fmt == "epoch_seconds":
        return float(value)
    if fmt == "epoch_ms":
        return float(value) / 1000.0
    if fmt == "iso8601":
        v = value.strip()
        if v.endswith("Z"):
            v = v[:-1] + "+00:00"
        dt = datetime.fromisoformat(v)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt.timestamp()
    raise ValueError(f"unknown timestamp_format: {fmt}")


def iter_events(csv_path: str, mapping: dict, salt: bytes, stats: dict):
    """Yield (timestamp, code, hashed id, retries, failed) one row at a time, in file order."""
    cols = mapping["columns"]
    codes = mapping["events"]
    fmt = mapping.get("timestamp_format", "iso8601")
    with open(csv_path, newline="", encoding="utf-8") as fh:
        for row in csv.DictReader(fh):
            stats["rows_read"] += 1
            name = row.get(cols["event"], "").strip()
            if name not in codes:
                stats["unmapped_event_rows"] += 1
                stats["unmapped_event_names"][name] = stats["unmapped_event_names"].get(name, 0) + 1
                continue
            try:
                ts = parse_ts(row[cols["timestamp"]], fmt)
            except (ValueError, KeyError):
                stats["bad_timestamp_rows"] += 1
                continue
            raw_id = row.get(cols["tx_id"], "")
            if not raw_id:
                stats["missing_id_rows"] += 1
                continue
            tx = hmac.new(salt, raw_id.encode("utf-8"), hashlib.sha256).hexdigest()
            retries = 0
            if cols.get("retries") and row.get(cols["retries"], "") != "":
                try:
                    retries = int(row[cols["retries"]])
                except ValueError:
                    retries = -1  # the engine rejects it and counts it
            failed = False
            if cols.get("failed"):
                failed = row.get(cols["failed"], "").strip().lower() in ("1", "true", "yes", "y")
            yield (ts, codes[name], tx, retries, failed)


def load_events(csv_path: str, mapping: dict, salt: bytes, stats: dict):
    """Read the whole export, sort it by time, and return the list. Holds every event in memory."""
    events = list(iter_events(csv_path, mapping, salt, stats))
    events.sort(key=lambda e: (e[0], e[1]))
    return events


def run(csv_path: str, mapping_path: str, out_path: str, window_s: float, k_min: int, assume_sorted: bool = False) -> dict:
    mapping = json.load(open(mapping_path, encoding="utf-8"))
    salt_text = os.environ.get("SN_SALT", "")
    if len(salt_text) < 16:
        sys.exit("Set the environment variable SN_SALT to a secret of at least 16 characters.")
    stats = {"rows_read": 0, "unmapped_event_rows": 0, "unmapped_event_names": {},
             "bad_timestamp_rows": 0, "missing_id_rows": 0}
    salt = salt_text.encode("utf-8")
    # assume_sorted streams the file row by row, so memory stays bounded by payments in flight.
    # The export must already be in time order. Rows that arrive out of order are rejected and counted.
    events = iter_events(csv_path, mapping, salt, stats) if assume_sorted else load_events(csv_path, mapping, salt, stats)
    pipe = Pipeline(window_s=window_s, k_min=k_min)
    fed = 0
    for ts, code, tx, retries, failed in events:
        fed += 1
        pipe.process(tx, code, ts, retries=retries, failed=failed)
    pipe.flush()
    windows = [pipe.report(w) for w in pipe.window_ids()]
    pooled = pipe.pooled()
    report = {
        "engine_version": "0.3",
        "window_seconds": window_s,
        "k_min": k_min,
        "data_quality": {
            **stats,
            "events_fed_to_engine": fed,
            "events_rejected_by_engine": pipe.anomalies,
            "rejection_reasons": {k: v for k, v in pipe.reasons.items() if v},
            "unresolved_transactions": pipe.unresolved_total,
        },
        "pooled": pooled,
        "windows": windows,
    }
    with open(out_path, "w", encoding="utf-8") as fh:
        json.dump(report, fh, indent=1)
    return report


if __name__ == "__main__":
    ap = argparse.ArgumentParser(description="Convert an operator CSV export and run the engine.")
    ap.add_argument("--input", required=True)
    ap.add_argument("--mapping", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--window", type=float, default=300.0, help="window length in seconds")
    ap.add_argument("--k-min", type=int, default=50)
    ap.add_argument("--assume-sorted", action="store_true", help="stream a file that is already in time order, with bounded memory")
    a = ap.parse_args()
    r = run(a.input, a.mapping, a.out, a.window, a.k_min, a.assume_sorted)
    q = r["data_quality"]
    print(f"rows read {q['rows_read']}, events fed {q['events_fed_to_engine']}, "
          f"rejected {q['events_rejected_by_engine']}, unresolved {q['unresolved_transactions']}")
    print(f"report written to {a.out}")
