"""Makes a demo operator export from the synthetic generator, with invented column and event names.
Synthetic data only. Used to test the adapter."""
import csv, random, sys
from datetime import datetime, timezone
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import synthetic

NAMES = ["TXN_RECEIVED", "AUTH_OK", "ROUTED_TO_PARTNER", "CLEARING_CONFIRMED", "SETTLEMENT_CONFIRMED"]

def make(path, n=20000, seed=7, start=1_764_000_000.0):
    rng = random.Random(seed)
    rows = []
    for i in range(n):
        t0 = start + i * 0.05
        for code, ts, retries, failed in synthetic.lifecycle(rng, t0, retry_p=0.05, fail_p=0.01):
            iso = datetime.fromtimestamp(ts, tz=timezone.utc).isoformat(timespec="milliseconds")
            rows.append([f"ACC-{i:08d}", NAMES[code], iso, retries, int(failed)])
    rng.shuffle(rows)  # a real export is not neatly ordered
    with open(path, "w", newline="", encoding="utf-8") as fh:
        w = csv.writer(fh)
        w.writerow(["transaction_ref", "event_name", "event_time", "retry_count", "is_failed"])
        w.writerows(rows)

if __name__ == "__main__":
    make(sys.argv[1] if len(sys.argv) > 1 else "demo_events.csv")
