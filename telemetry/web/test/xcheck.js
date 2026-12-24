// Cross check: the browser code (sn_core.js) against the Python reference (../../evidence/sla.py).
// Run from this folder: node xcheck.js
// xcheck_cases.json holds five event sets and the answers Python gave for them.
// verify_cases.py recomputes those answers with sla.py, so the chain is: Python recomputed == stored == browser code.
const SN = require("./sn_core.js"), fs = require("fs");
const cases = JSON.parse(fs.readFileSync("xcheck_cases.json"));
let all = true;
for (const [name, c] of Object.entries(cases)) {
  const r = SN.computeEvidence(c.events, c.mode, c.value, c.holidays, c.k, "ab".repeat(32), 200);
  const same = r.fingerprint === c.py.fingerprint && SN.canonical(r.core) === SN.canonical(c.py.core);
  const bj = JSON.stringify(r.detail.breaches) === JSON.stringify(c.py.detail.breaches);
  const sh = JSON.stringify(r.detail.by_day_shareable) === JSON.stringify(c.py.detail.by_day_shareable);
  const sharesOk = Math.abs(r.detail.on_time_share - c.py.detail.on_time_share) < 1e-12 && Math.abs(r.detail.on_time_interval[0] - c.py.detail.on_time_interval[0]) < 1e-12;
  console.log(name, "fingerprint and core:", same ? "identical" : "DIFF", "| breach list:", bj ? "identical" : "DIFF", "| shareable days:", sh ? "identical" : "DIFF", "| shares:", sharesOk ? "match" : "DIFF");
  all = all && same && bj && sh && sharesOk;
}
// The page embeds sn_core.js unchanged. Confirm the copy inside index.html is the same text.
const core = fs.readFileSync("sn_core.js", "utf8"), page = fs.readFileSync("../index.html", "utf8");
const embedded = page.includes(core);
console.log("index.html embeds this sn_core.js unchanged:", embedded ? "yes" : "NO");
all = all && embedded;
console.log(all ? "ALL MATCH" : "MISMATCH");
process.exit(all ? 0 : 1);
