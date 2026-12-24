"""Self checks for the settlement evidence code. Prints 'N of N checks passed'."""
import datetime as dt
import random
import sys
import sla
from make_sla_data import make

MS = sla.MS_DAY
checks = []


def check(name, ok):
    checks.append((name, bool(ok)))
    if not ok:
        print("FAIL:", name)


def day(y, m, d):
    return (dt.date(y, m, d) - dt.date(1970, 1, 1)).days


def at(y, m, d, hh=12, mm=0):
    return day(y, m, d) * MS + (hh * 60 + mm) * 60_000


# calendar: 11 Dec 2026 is a Friday, 14 Dec a Monday
check("weekday formula: 14 Dec 2026 is Monday", (day(2026, 12, 14) + 3) % 7 == 0)
check("weekday formula: 12 Dec 2026 is Saturday", (day(2026, 12, 12) + 3) % 7 == 5)
check("start_day of the generator is a Monday on 14 Dec 2026", day(2026, 12, 14) == 20_801)
none = frozenset()
end = lambda y, m, d: (day(y, m, d) + 1) * MS
check("T+1 from Wednesday ends Thursday", sla.deadline_ms(at(2026, 12, 16), "tn", 1, none) == end(2026, 12, 17))
check("T+1 from Friday ends Monday", sla.deadline_ms(at(2026, 12, 11), "tn", 1, none) == end(2026, 12, 14))
check("T+1 from Saturday ends Monday", sla.deadline_ms(at(2026, 12, 12), "tn", 1, none) == end(2026, 12, 14))
check("T+1 from Sunday ends Monday", sla.deadline_ms(at(2026, 12, 13), "tn", 1, none) == end(2026, 12, 14))
check("T+2 from Friday ends Tuesday", sla.deadline_ms(at(2026, 12, 11), "tn", 2, none) == end(2026, 12, 15))
check("T+0 ends the same day", sla.deadline_ms(at(2026, 12, 16), "tn", 0, none) == end(2026, 12, 16))
hol = frozenset([day(2026, 12, 14)])
check("holiday Monday pushes T+1 from Friday to Tuesday", sla.deadline_ms(at(2026, 12, 11), "tn", 1, hol) == end(2026, 12, 15))
hol2 = frozenset([day(2026, 12, 17), day(2026, 12, 18)])
check("two holidays push T+1 from Wednesday to Monday", sla.deadline_ms(at(2026, 12, 16), "tn", 1, hol2) == end(2026, 12, 21))
t0 = at(2026, 12, 16, 10, 30)
check("hours mode adds exact hours", sla.deadline_ms(t0, "hours", 24, none) == t0 + 24 * 3_600_000)

# boundary: settling at the deadline instant is late, one millisecond before is on time
dl = sla.deadline_ms(t0, "hours", 24, none)
r = sla.compute([("a", "start", t0), ("a", "settled", dl - 1), ("b", "start", t0), ("b", "settled", dl)], "hours", 24)
check("boundary: one ms before the deadline is on time", r["core"]["counts"]["on_time"] == 1)
check("boundary: at the deadline is late", r["core"]["counts"]["late"] == 1)

# percentiles by nearest rank
s = list(range(1, 101))
check("nearest rank p50 of 1..100 is 50", sla.nearest_rank(s, 50) == 50)
check("nearest rank p90 of 1..100 is 90", sla.nearest_rank(s, 90) == 90)
check("nearest rank p99 of 1..100 is 99", sla.nearest_rank(s, 99) == 99)
check("nearest rank p99 of 300 values is the 297th", sla.nearest_rank(list(range(1, 301)), 99) == 297)
check("nearest rank of an empty list is None", sla.nearest_rank([], 50) is None)

# anomalies
ev = [("d", "start", t0), ("d", "start", t0 + 5), ("d", "settled", t0 + 1000), ("d", "settled", t0 + 2000),
      ("e", "settled", t0), ("f", "start", t0 + 10), ("f", "settled", t0), ("g", "start", t0), ("g", "handed", t0 - 5),
      ("g", "settled", t0 + 100)]
a = sla.compute(ev, "hours", 24)["core"]["anomalies"]
check("anomaly: duplicate start counted", a["duplicate_start"] == 1)
check("anomaly: duplicate settled counted", a["duplicate_settled"] == 1)
check("anomaly: settle with no start counted", a["no_start_event"] == 1)
check("anomaly: settled before collected counted", a["settled_before_collected"] == 1)
check("anomaly: handed before collected counted", a["handed_out_of_order"] == 1)

# blind style test on the synthetic provider with injected faults
events, truth = make()
res = sla.compute(events, "tn", 1, none, input_sha256="x" * 64)
c = res["core"]["counts"]
check("synthetic: late equals the injected bank delay plus provider hold",
      c["late"] == truth["bank_delay"] + truth["psp_hold"])
check("synthetic: overdue equals the injected stuck payments", c["overdue"] == truth["stuck"])
check("synthetic: on time equals the ordinary payments (or pending)", c["on_time"] + c["pending"] == truth["ordinary"])
sd = res["core"]["side"]
check("synthetic: late payments blamed on the partner equal the bank delay", sd["late_mainly_partner"] == truth["bank_delay"])
check("synthetic: late payments blamed on our side equal the provider hold", sd["late_mainly_ours"] == truth["psp_hold"])
check("synthetic: stuck payments sit with the partner", sd["overdue_with_partner"] == truth["stuck"])
bd = {r["day"]: r for r in res["core"]["by_day"]}
worst = max(bd, key=lambda d: bd[d]["late"])
check("synthetic: the day with most late payments is the bank delay day", worst == 20_801 + 5)
lates = sorted(bd.values(), key=lambda r: -r["late"])
check("synthetic: only the two injected days have late payments", sum(1 for r in bd.values() if r["late"] > 0) == 2)
check("synthetic: share on time is below 1", res["detail"]["on_time_share"] < 1.0)
iv = res["detail"]["on_time_interval"]
check("synthetic: the interval contains the share", iv[0] <= res["detail"]["on_time_share"] <= iv[1])

# fingerprint
shuf = list(events)
random.Random(3).shuffle(shuf)
check("fingerprint ignores event order", sla.compute(shuf, "tn", 1, none, input_sha256="x" * 64)["fingerprint"] == res["fingerprint"])
check("fingerprint changes with the agreed period", sla.compute(events, "tn", 2, none, input_sha256="x" * 64)["fingerprint"] != res["fingerprint"])
check("fingerprint changes with the input hash", sla.compute(events, "tn", 1, none, input_sha256="y" * 64)["fingerprint"] != res["fingerprint"])
check("fingerprint changes with holidays", sla.compute(events, "tn", 1, frozenset([20_802]), input_sha256="x" * 64)["fingerprint"] != res["fingerprint"])
check("no original reference appears in the fingerprinted core", "P0000000" not in sla.canonical(res["core"]))

# suppression of small days in the shareable view
small = [("s%d" % i, "start", at(2026, 12, 16) + i) for i in range(10)]
sm = sla.compute(small, "hours", 24, none, k_min=50)
check("shareable view hides a day with fewer than k payments", sm["detail"]["by_day_shareable"][0].get("suppressed") is True)

ok = sum(1 for _, k in checks if k)
print(f"{ok} of {len(checks)} checks passed")
sys.exit(0 if ok == len(checks) else 1)
