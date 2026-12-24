"""Settlement evidence: did each payment reach the merchant within its agreed period?

What it does
    Reads one row per event (payment reference, kind, time in integer milliseconds UTC) where kind is
    "start" (money collected), "handed" (handed to the settlement bank or partner, optional) or
    "settled" (settled to the merchant). For every payment it works out the deadline from the agreed
    period, then counts payments settled in time, settled late, unsettled past the deadline, and
    still pending. For late and overdue payments it says which side held the time, when the hand over
    event exists. It also returns a fingerprint: the same input file and the same settings always give
    the same fingerprint, so an auditor can recompute and compare.

What it does not do
    It does not read amounts, names or accounts. It does not know the agreement for each merchant:
    one agreed period applies to the whole file. It takes holidays only from the list it is given.
    Times are UTC, which is Ghana time all year. It does not prove the source logs are complete.

Standard library only. MIT licence.
"""
from __future__ import annotations

import hashlib
import json
import math

MS_DAY = 86_400_000
ENGINE = "evidence 0.1"


def day_index(ts_ms: int) -> int:
    return ts_ms // MS_DAY  # floor division on integers


def is_business_day(d: int, holidays: frozenset) -> bool:
    # day 0 (1 Jan 1970) was a Thursday. Monday is 0 here.
    return (d + 3) % 7 < 5 and d not in holidays


def deadline_ms(start_ms: int, mode: str, value: int, holidays: frozenset) -> int:
    """mode 'hours': start plus value hours. mode 'tn': end of the value th business day after the
    collection day (value 0 means the end of the collection day). The deadline is exclusive:
    settling at the deadline instant is late."""
    if mode == "hours":
        return start_ms + value * 3_600_000
    if mode == "tn":
        d = day_index(start_ms)
        c = 0
        while c < value:
            d += 1
            if is_business_day(d, holidays):
                c += 1
        return (d + 1) * MS_DAY
    raise ValueError("mode must be 'hours' or 'tn'")


def nearest_rank(sorted_vals, p: int):
    """Percentile p (integer 1 to 100) by the nearest rank method, with integer arithmetic."""
    n = len(sorted_vals)
    if n == 0:
        return None
    k = max(1, (p * n + 99) // 100)
    return sorted_vals[k - 1]


def wilson(successes: int, n: int, z: float = 1.959963984540054):
    if n == 0:
        return None
    ph = successes / n
    den = 1 + z * z / n
    centre = (ph + z * z / (2 * n)) / den
    half = z * math.sqrt(ph * (1 - ph) / n + z * z / (4 * n * n)) / den
    return [max(0.0, centre - half), min(1.0, centre + half)]


def _dist(vals):
    s = sorted(vals)
    return {"n": len(s), "p50": nearest_rank(s, 50), "p90": nearest_rank(s, 90),
            "p99": nearest_rank(s, 99), "max": s[-1] if s else None}


def canonical(obj) -> str:
    return json.dumps(obj, sort_keys=True, separators=(",", ":"))


def compute(events, mode: str, value: int, holidays=frozenset(), k_min: int = 50,
            input_sha256: str = "", breach_limit: int = 200):
    """events: iterable of (ref, kind, ts_ms). Returns a dict with a 'core' block of integers and
    strings (used for the fingerprint) and a 'detail' block (shares, intervals, breach list)."""
    holidays = frozenset(holidays)
    per = {}
    data_end = None
    for ref, kind, ts in events:
        if kind not in ("start", "handed", "settled"):
            continue
        ts = int(ts)
        if data_end is None or ts > data_end:
            data_end = ts
        rec = per.get(ref)
        if rec is None:
            rec = per[ref] = ([], [], [])
        rec[("start", "handed", "settled").index(kind)].append(ts)

    anomalies = {"no_start_event": 0, "duplicate_start": 0, "duplicate_settled": 0,
                 "settled_before_collected": 0, "handed_out_of_order": 0}
    rows = []   # (ref, start, handed, settled, deadline)
    for ref, (st, hd, se) in per.items():
        if not st:
            anomalies["no_start_event"] += 1
            continue
        start = min(st)
        anomalies["duplicate_start"] += len(st) - 1
        valid_se = [t for t in se if t >= start]
        if se and not valid_se:
            anomalies["settled_before_collected"] += 1
            continue
        settled = min(valid_se) if valid_se else None
        anomalies["duplicate_settled"] += max(0, len(valid_se) - 1)
        valid_hd = [t for t in hd if t >= start and (settled is None or t <= settled)]
        anomalies["handed_out_of_order"] += len(hd) - len(valid_hd)
        handed = min(valid_hd) if valid_hd else None
        rows.append((ref, start, handed, settled, deadline_ms(start, mode, value, holidays)))

    counts = {"payments": len(rows), "on_time": 0, "late": 0, "overdue": 0, "pending": 0}
    durations, lateness, overdue_by = [], [], []
    by_day = {}
    side = {"late_mainly_ours": 0, "late_mainly_partner": 0, "late_no_handed_event": 0,
            "overdue_not_handed": 0, "overdue_with_partner": 0}
    ours_on, part_on, ours_late, part_late = [], [], [], []
    breaches = []
    for ref, start, handed, settled, dl in rows:
        d = day_index(start)
        day = by_day.setdefault(d, {"n": 0, "on_time": 0, "late": 0, "overdue": 0, "pending": 0})
        day["n"] += 1
        if settled is not None:
            durations.append(settled - start)
            if settled < dl:
                counts["on_time"] += 1
                day["on_time"] += 1
                if handed is not None:
                    ours_on.append(handed - start)
                    part_on.append(settled - handed)
            else:
                counts["late"] += 1
                day["late"] += 1
                lateness.append(settled - dl)
                if handed is None:
                    side["late_no_handed_event"] += 1
                    who = "unknown"
                else:
                    o, p = handed - start, settled - handed
                    ours_late.append(o)
                    part_late.append(p)
                    who = "partner" if p > o else "ours"
                    side["late_mainly_partner" if who == "partner" else "late_mainly_ours"] += 1
                breaches.append((settled - dl, ref, start, settled, dl, "late", who))
        else:
            if dl <= data_end:
                counts["overdue"] += 1
                day["overdue"] += 1
                overdue_by.append(data_end - dl)
                who = "ours" if handed is None else "partner"
                side["overdue_not_handed" if handed is None else "overdue_with_partner"] += 1
                breaches.append((data_end - dl, ref, start, None, dl, "overdue", who))
            else:
                counts["pending"] += 1
                day["pending"] += 1

    due = counts["on_time"] + counts["late"] + counts["overdue"]
    counts["due"] = due
    core = {
        "engine": ENGINE,
        "input_sha256": input_sha256,
        "settings": {"mode": mode, "value": value, "holidays": sorted(holidays), "k_min": k_min},
        "data_end_ms": data_end,
        "counts": counts,
        "settle_time_ms": _dist(durations),
        "lateness_ms": _dist(lateness),
        "overdue_by_ms": _dist(overdue_by),
        "side": side,
        "side_medians_ms": {
            "on_time_ours": nearest_rank(sorted(ours_on), 50), "on_time_partner": nearest_rank(sorted(part_on), 50),
            "late_ours": nearest_rank(sorted(ours_late), 50), "late_partner": nearest_rank(sorted(part_late), 50)},
        "anomalies": anomalies,
        "by_day": [{"day": d, **by_day[d]} for d in sorted(by_day)],
    }
    fingerprint = hashlib.sha256(canonical(core).encode("utf-8")).hexdigest()
    breaches.sort(key=lambda b: (-b[0], b[2], b[1]))
    detail = {
        "on_time_share": (counts["on_time"] / due) if due else None,
        "on_time_interval": wilson(counts["on_time"], due),
        "by_day_shareable": [dict(r) if r["n"] >= k_min else {"day": r["day"], "suppressed": True} for r in core["by_day"]],
        "breaches": [{"ref": b[1], "start_ms": b[2], "settled_ms": b[3], "deadline_ms": b[4],
                      "lateness_ms": b[0], "status": b[5], "mainly": b[6]} for b in breaches[:breach_limit]],
        "breaches_total": len(breaches),
    }
    return {"fingerprint": fingerprint, "core": core, "detail": detail}
