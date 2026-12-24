"""Run the settlement evidence method on a CSV file from the command line.

Example (the file example_events.csv is synthetic):
  python3 run_sla.py example_events.csv --ref Reference --event Stage --time Time \\
    --start "Payment collected" --handed "Sent to settlement bank" --settled "Credited to merchant" \\
    --mode tn --value 2 --k 100 --holidays 2026-12-03

Prints the SHA 256 of the file and the fingerprint of the result. The browser page at
../web/index.html gives the same two values for the same file and settings.
Times may be epoch seconds, epoch milliseconds, or ISO style text (UTC), with at most millisecond precision."""
import argparse, csv, datetime, hashlib, json, os, sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import sla


def parse_time_ms(s):
    s = s.strip()
    try:
        v = float(s)
        if v >= 1e11:   # epoch milliseconds
            return int(round(v))
        return int(round(v * 1000))   # epoch seconds
    except ValueError:
        pass
    s = s.replace("T", " ").rstrip("Z")
    for fmt in ("%Y-%m-%d %H:%M:%S.%f", "%Y-%m-%d %H:%M:%S", "%Y-%m-%d %H:%M"):
        try:
            d = datetime.datetime.strptime(s, fmt).replace(tzinfo=datetime.timezone.utc)
            return int(round(d.timestamp() * 1000))
        except ValueError:
            continue
    raise ValueError("cannot read time: " + s)


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("file")
    ap.add_argument("--ref", default="ref")
    ap.add_argument("--event", default="kind")
    ap.add_argument("--time", default="time")
    ap.add_argument("--start", default="start")
    ap.add_argument("--handed", default="handed")
    ap.add_argument("--settled", default="settled")
    ap.add_argument("--mode", choices=["tn", "hours"], default="tn")
    ap.add_argument("--value", type=int, required=True)
    ap.add_argument("--k", type=int, default=50)
    ap.add_argument("--holidays", default="", help="comma separated dates, YYYY-MM-DD")
    ap.add_argument("--out", help="write the full result as JSON to this path")
    a = ap.parse_args()

    raw = open(a.file, "rb").read()
    sha = hashlib.sha256(raw).hexdigest()
    text = raw.decode("utf-8-sig")
    dialect = csv.Sniffer().sniff(text[:4096], delimiters=",;\t|")
    names = {a.start: "start", a.handed: "handed", a.settled: "settled"}
    events = []
    for row in csv.DictReader(text.splitlines(), dialect=dialect):
        kind = names.get(row[a.event].strip())
        if kind is None or not row[a.ref].strip():
            continue
        events.append((row[a.ref].strip(), kind, parse_time_ms(row[a.time])))
    hol = set()
    for h in [x.strip() for x in a.holidays.split(",") if x.strip()]:
        d = datetime.datetime.strptime(h, "%Y-%m-%d").replace(tzinfo=datetime.timezone.utc)
        hol.add(sla.day_index(int(d.timestamp() * 1000)))
    r = sla.compute(events, a.mode, a.value, hol, a.k, sha, 200)
    c = r["core"]["counts"] if "counts" in r["core"] else None
    print("file sha256:", sha)
    print("fingerprint:", r["fingerprint"])
    if c:
        print("counts:", json.dumps(c, sort_keys=True))
    if a.out:
        json.dump(r, open(a.out, "w"), indent=1, sort_keys=True)


main()
