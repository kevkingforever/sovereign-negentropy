"""Synthetic settlement data for a payment service provider with known, injected faults.
Synthetic only. Truth is by construction: ordinary payments settle well inside the agreed period
(T+1 business day) and injected ones are pushed well past it, so the expected counts are known
without running the evidence code."""
from __future__ import annotations
import random

MS_DAY = 86_400_000
H = 3_600_000


def make(seed: int = 11, start_day: int = 20_801, days: int = 14, per_day: int = 600,
         bank_delay_day: int = 5, psp_hold_day: int = 9, stuck: int = 60):
    """start_day is a day index (days since 1 Jan 1970). 20801 is Monday 14 December 2026."""
    rng = random.Random(seed)
    events, truth = [], {"bank_delay": 0, "psp_hold": 0, "stuck": 0, "ordinary": 0}
    n = 0

    def next_business(d):
        d += 1
        while (d + 3) % 7 >= 5:
            d += 1
        return d

    for k in range(days):
        d = start_day + k
        for _ in range(per_day):
            ref = f"P{n:07d}"
            n += 1
            t0 = d * MS_DAY + rng.randrange(7 * H, 21 * H)
            hand = t0 + int(rng.lognormvariate(12.2, 0.5))            # about 3 to 6 minutes
            nd = next_business(d)
            settle = nd * MS_DAY + rng.randrange(9 * H, 15 * H)       # next business day, 09 to 15
            kind = "ordinary"
            r = rng.random()
            if k == bank_delay_day and r < 0.30:
                settle = next_business(next_business(nd)) * MS_DAY + rng.randrange(9 * H, 15 * H)   # bank holds 2 more days
                kind = "bank_delay"
            elif k == psp_hold_day and r < 0.20:
                hand = next_business(next_business(nd)) * MS_DAY + rng.randrange(9 * H, 12 * H)   # provider holds before handing over
                settle = hand + rng.randrange(2 * H, 4 * H)
                kind = "psp_hold"
            elif k < days - 6 and truth["stuck"] < stuck and r > 0.995:
                settle = None
                kind = "stuck"
            truth[kind] += 1
            events.append((ref, "start", t0))
            events.append((ref, "handed", hand))
            if settle is not None:
                events.append((ref, "settled", settle))
    rng.shuffle(events)
    return events, truth
