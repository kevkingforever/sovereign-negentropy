"""Check that the streaming mode gives the same report as the sort in memory mode on a time ordered file.
Run from this folder: python3 check_streaming.py"""
import csv, json, os, sys, tempfile
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
os.environ["SN_SALT"] = "a long secret kept by the operator"
import make_demo_events, csv_adapter

d = tempfile.mkdtemp()
raw, srt = os.path.join(d, "raw.csv"), os.path.join(d, "sorted.csv")
make_demo_events.make(raw, n=3000)
mapping = json.load(open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "mapping_example.json")))
cols, fmt = mapping["columns"], mapping.get("timestamp_format", "iso8601")
rows = list(csv.DictReader(open(raw, newline="", encoding="utf-8")))
codes = mapping["events"]
rows = [r for r in rows if r[cols["event"]] in codes]
rows.sort(key=lambda r: (csv_adapter.parse_ts(r[cols["timestamp"]], fmt), codes[r[cols["event"]]]))
with open(srt, "w", newline="", encoding="utf-8") as fh:
    w = csv.DictWriter(fh, fieldnames=list(rows[0].keys())); w.writeheader(); w.writerows(rows)
mp = os.path.join(os.path.dirname(os.path.abspath(__file__)), "mapping_example.json")
a = csv_adapter.run(srt, mp, os.path.join(d, "a.json"), 300.0, 50, assume_sorted=False)
b = csv_adapter.run(srt, mp, os.path.join(d, "b.json"), 300.0, 50, assume_sorted=True)
same = json.dumps(a, sort_keys=True) == json.dumps(b, sort_keys=True)
print("events fed:", a["data_quality"]["events_fed_to_engine"], "| streaming report identical to in memory report:", "yes" if same else "NO")
sys.exit(0 if same else 1)
