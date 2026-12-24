"""Recompute each stored case with the Python reference and compare with the stored answer.
Run from this folder: python3 verify_cases.py"""
import json, os, sys
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "evidence"))
import sla

cases = json.load(open("xcheck_cases.json"))
ok = True
for name, c in cases.items():
    r = sla.compute([tuple(e) for e in c["events"]], c["mode"], c["value"], c["holidays"], c["k"], "ab" * 32, 200)
    same = r["fingerprint"] == c["py"]["fingerprint"] and sla.canonical(r["core"]) == sla.canonical(c["py"]["core"])
    print(name, "recomputed with sla.py matches stored answer:", "yes" if same else "NO")
    ok = ok and same
print("ALL MATCH" if ok else "MISMATCH")
sys.exit(0 if ok else 1)
