---
title: "Passive Friction Measurement Pilot in Ghana's Digital Payment Corridors"
subtitle: "Technical Annex, shared by all cover notes"
author: "Kevin Ansong, Independent Researcher"
date: "Version 1.8, 24 December 2026. Status: proposal for review, not endorsed by any institution."
---

## 1. Summary

The request is for cooperation to run a 30 day, read only measurement of settlement delay and friction in a defined cluster of payment infrastructure. The measurement runs inside the operator's own environment under a pre registered protocol. No money moves, and no existing system changes.

The first step can be a replay: the operator chooses one payment flow and one past window, and the engine runs offline on a copy of the logs for that window. The 30 day live measurement is an optional second step that the operator decides on after the replay report (Section 3.8).

The outputs are a baseline friction report for the operator and, with the operator's consent, aggregate public data. Later phases are conditional and are not part of this request.

The work is led by Kevin Ansong, Independent Researcher. It is open source. The outcome of each registered condition is published whatever it shows, and operator specific figures are shared on terms agreed with the operator and the Bank of Ghana. The public repository holds the measurement engine and, separately, the theoretical research. Phase 1 concerns the measurement engine only.

### 1.1 What is proposed: one open standard and one registered test

Operators already measure delay inside their own systems. This request adds two things.

* **An open measurement standard.** Every transaction is described by the same five event points (received, authenticated, routed, cleared, settled), and the four stages between them are timed: authentication, routing and transit, clearing wait, and settlement confirmation. Anything before the received event, such as a customer initiation step, is not a timed stage in version 0.3. Latency quantiles (median, 90th and 99th percentile), retry counts and failure counts are computed per stage and end to end in time windows, with the length set from the data volume (five minutes by default). Two entropy figures summarise how the timings are spread: the entropy of the latency distribution, and the entropy of where in flight time is spent across stages (this second figure is reserved for Phase 1 operator logs, and the reference code reports a different, descriptive stage entropy; see Section 3.1). The definition is written down so that any operator, the regulator or an independent engineer can compute the same figures from the same logs. Section 3 gives the data minimisation rules.
* **A registered test.** The pre registration (OSF, https://osf.io/w6uan/) tests whether the entropy of the latency distribution predicts the 99th percentile latency of the next window beyond a gradient boosted model that already uses lagged latency and queueing features. The rules for support, failure and inconclusive results were fixed before any data was opened. The first test runs on public datasets. The stage entropy is reserved for operator logs in Phase 1.

Stage timing and percentile latency are ordinary engineering practice. What is proposed here is a shared written definition, the entropy figures, and the privacy rules, packaged for comparison across operators. The standard has no standing until operators or the regulator adopt it, and the predictive value of the entropy figures is not yet known.

### 1.2 Context

Bank of Ghana Notice 43 (BG/GOV/SEC/2026/43, 6 November 2026) requires payment service providers and settlement banks to keep records, controls and audit trails showing compliance, including timely settlement. It does not say how timely settlement is measured and sets no deadline beyond immediate steps. The annual payment systems report for 2025 and the GhIPSS industry performance page for 2025 report volumes and values and no timing, failure or availability figures. The Bank's statement of 29 November 2026 on cyber attacks and service disruptions records that some institutions called the interruptions system maintenance and others called them technical issues. This annex describes a way to produce a stage timing record, and a settlement evidence record, that an outside party can recompute from the same file.

## 2. Background and status of the evidence

The Sovereign Negentropy working paper (October 2026) proposes a voluntary layer that runs alongside existing payment and administrative systems. The paper defines a friction entropy index, a demurrage currency with a utility offset, and a velocity dependent fee.

What exists today:

* The paper has not been independently reviewed.
* Its mathematics has been checked by 47 offline programmatic checks (28 numerical and 19 symbolic). They test internal consistency only. They do not test whether the economics works.
* The paper's empirical claims are hypotheses. The first, that the friction entropy index predicts tail latency, was tested once on 15 November 2026 on public Ethereum data and was not supported. The result is published in full in the open repository. No other claim has been tested.
* A pre registered protocol (version 1.1, with amendments A1 to A3) fixed the first test and stated what result would end the entropy claim.

Phase 1 does not depend on the paper being right. It produces measurements of settlement delay, retries, failures and queue behaviour that are useful to the operator whatever the index shows.

## 3. Phase 1: passive friction measurement

### 3.1 What is measured

Computed by the reference code (version 0.3):

* Durations of the four timed stages (authentication, routing and transit, clearing wait, settlement confirmation) and end to end from received to settled.
* Latency quantiles (median, 90th and 99th percentile) per stage and end to end, by time window. The adapter sets the window length, five minutes by default.
* Retry counts and failure counts, as counts and not rates, and the number of unresolved transactions in each window.
* Events the engine rejects, counted by reason: unknown transaction, skipped or repeated stage, time going backwards, duplicate start, replayed transaction, non finite timestamp, invalid code, invalid retry value.
* The entropy of the latency distribution, and a descriptive entropy of the stage durations booked at stage exit. The in flight occupancy statistic defined in the pre registration is not yet implemented in the reference code. The friction terms are defined in the pre registration.

Planned and not yet in the reference code: webhook retransmissions, queue utilisation and arrival rates, and fees charged per transaction band.

Measured by the benchmark scripts, and to be repeated on the operator's hardware: pipeline overhead on the host (processor, memory, input and output).

The measurement uses only the events the operator itself records. It does not measure time inside another participant's systems. It does measure the interval between events the operator records at handover to, and response from, a partner. Measuring across participants needs data from those participants and is a later phase. The engine does not correct clock differences, so clock agreement across the sources of one feed is checked when the event mapping is agreed.

### 3.2 Data minimisation

| Item | Treatment |
|:-------------------|:-------------------------------------------------|
| Event code and timestamp | Required |
| Transaction identifier | Required, replaced by a salted keyed hash (HMAC SHA256) inside the operator environment, with a secret that the operator generates and holds |
| Retry count, failure flag | Optional |
| Amount, fee amount, balance | Not requested. Not read by the engine |
| Phone number, name, account number, KYC data, location | Excluded. Never read by the pipeline |
| Output cells | Aggregates only. Any window, and any stage figure within a window, with fewer than 50 contributing transactions is suppressed |

The rule of 50 is not a complete privacy guarantee. Overlapping windows and repeated reports can reveal small groups, so the operator approves each report before it leaves. A split by channel or rail is made by running the engine on one flow at a time.

### 3.3 Deployment pattern

![Phase 1 data flow. Raw data stay inside the operator environment. Only aggregate metrics leave.](pipeline.png){width=100%}

* The pipeline reads from a replica, an existing event stream or a scheduled log export. It performs no writes to the core ledger and takes no write locks on production tables. Its read queries take ordinary read locks only.
* It runs on hardware designated by the operator. The operator controls its credentials and can revoke them at any time.
* The engine and the adapter use only the Python standard library and need no network access. There is no third party dependency list. The operator reviews the source before deployment and runs its own copy. Signed releases are planned and do not exist yet.
* Events must arrive roughly in time order. The adapter sorts a log export by time before it feeds the engine. For an export that is already in time order it can instead stream the file row by row (the assume sorted option), which keeps memory low at large volumes.
* A test run on synthetic data precedes any run on operator data.

### 3.4 Outputs and publication terms

* A baseline friction report for the operator, delivered first.
* An analysis under the Phase 1 pre registration, filed before collection starts.
* With the operator's consent, a public release of aggregate metrics.
* The operator may review the report for factual accuracy and confidentiality for 30 days before publication. The operator has no veto over the findings.
* The outcome of each success measure (feasibility, accuracy, usefulness and acceptability, Section 3.9) is published whatever it shows. Operator specific figures are released only on terms agreed with the operator and the Bank of Ghana.

### 3.5 Resource limits and stop rules for Phase 1

* The operator sets a cap on the pipeline's resource use at the technical session. The pipeline stops itself if the cap is exceeded.
* The operator or the regulator may stop the pipeline at any time without notice or reason.
* Any suspected security incident halts collection and preserves evidence.

### 3.6 Validation of the measurement path

The repository contains a reference pipeline in the telemetry folder, written in the Python standard library, with four tests that anyone can rerun.

* Correctness: 22 of 22 self checks pass on synthetic data with known answers. The streaming histograms equal a batch computation exactly, stage quantiles recover the known lognormal truth within 8 percent, retry and failure totals equal the injected totals, windows and individual stage figures under 50 contributing transactions are suppressed, duplicate and replayed transaction identifiers are rejected, abandoned transactions expire (including at the end of a batch or stream, through flush and advance_watermark) and old windows are evicted so memory stays bounded, rejected events never move the expiration clock, durations above the histogram range are counted and flagged, and the source imports only the standard library. The checks test the reference code. They are not a privacy or security review.
* Cost per event: 0.95 to 1.35 microseconds per event from 50,000 to 3,200,000 events, so the cost does not grow with history. Memory is bounded by transactions in flight.
* Locking: on PostgreSQL 16 with four writers at 800 transactions per second for 30 seconds, five repetitions each, the read only snapshot reader caused no lock waits beyond those between writers, and no deadlocks. The few waits recorded were writers meeting each other, at the same level with and without the pipeline. The 99th percentile write latency was 3.33 ms with the pipeline and 3.20 ms without it (medians over five runs, pipeline version 0.2). A control reader that deliberately held a table lock raised the 99th percentile to about 160 ms, which shows the test detects locking when it occurs.

* Real data cross check: on 20 November 2026 the pipeline was run on 124,234,834 events from 25,155,158 public Ethereum transactions (28 days). Its end to end delay histograms were compared with an independent calculation using the same bins. All 8,064 five minute windows were identical, the completed count (24,769,919) and the unresolved count (385,239) matched, and no event was rejected. The data have two timestamps only, so stage durations, retries, failures and queues were not exercised. The bins are shared by both calculations, so the check tests the streaming bookkeeping and not the bin design.

Limits: the load is synthetic and ran on one shared two core machine. These tests show the design takes no write locks and has a constant per event cost. They do not predict the behaviour of any operator's production system, so the first task of Phase 1 is to repeat the locking test on the operator's own replica.

Review record: the telemetry code was reviewed on 4 November 2026 by an external reviewer. The review reproduced eight weaknesses, which were fixed or relabelled on 5 November 2026. A follow up review on 9 November 2026 confirmed those fixes and found two further issues, fixed in pipeline version 0.3: stale transactions are now expired at the end of a batch or stream, and rejected events no longer move the expiration clock. REVIEWERS.md in the repository lists each finding and its resolution. Known limits that remain: the stage figures in one window describe different cohorts of transactions and must not be added; retry and failure counts are counts, not rates; the in flight occupancy statistic of the pre registration is not implemented; read queries take ordinary read locks, so the claim is that the pipeline takes no write locks and, in the test, did not slow writers; the benchmark reader advances by sequence number, and a late committing row can be skipped, which the operator's own adapter must handle.

### 3.7 Indicative timeline

| Step | Indicative duration |
|:--------------------------|:----------------------------|
| Approvals, data protection impact assessment, security review | Set by the operator and the regulator |
| Test run on synthetic data | 2 weeks |
| Replay on a historical window chosen by the operator | 5 working days |
| Replay report | 14 calendar days after the replay |
| Optional live collection on the agreed cluster | 30 days |
| Analysis and operator report | 15 days |
| Factual review and publication | 30 days |

### 3.8 Replay on historical logs

Phase 1 can begin as a replay. The operator chooses one payment flow and one past window, for example a period of service disruption, and runs the engine offline on a copy of the logs for that window, on hardware it designates. The replay touches no live system and changes nothing in production. The report holds stage timing for each time window, the periods where the slow end moved, the events the engine could not place counted by reason, a comparison with the operator's own dashboards, and a fingerprint of the result. The operator then decides whether to proceed to the 30 day live measurement or to stop.

### 3.9 Success measures

Four measures are fixed in writing before any data is opened. Each is reported as Met or Not met.

1. Feasibility. The engine ingests the agreed feed and takes an agreed share of payments through every required stage.
2. Accuracy. The output matches an independent calculation by a reviewer the operator names, within a tolerance agreed in advance, computed inside the operator's environment.
3. Usefulness. The output either shows something the operator's monitoring did not, or confirms what it shows. Both are recorded as valid outcomes.
4. Acceptability. Security, data handling and resource needs meet the operator's approval conditions.

### 3.10 Settlement evidence tool

A second tool, in telemetry/evidence, takes one record per event (a payment reference, a kind of start, handed or settled, and a time in integer milliseconds UTC) and an agreed settlement period in hours or business days. It reports how many payments settled in time, late, or not at all past the deadline. Where a handed event exists it shows whether late payments were held before or after the handover. It lists the breaches and produces a fingerprint of the counts, percentiles and settings together with the SHA 256 of the input file, so that an outside party can recompute the result from the same file. Breach references are shown as keyed hashes unless the operator chooses otherwise. The same method runs in a browser page (telemetry/web/index.html) that makes no network requests.

Validation: 40 of 40 self checks pass, covering the business day and holiday rules, the deadline boundary, repeated and out of order events, and a synthetic provider file in which the injected bank delay, provider hold and unsettled payments are recovered exactly. The browser code and the Python code give the same fingerprints, counts, percentiles and breach lists on five event sets of up to 55,000 events, and run_sla.py reproduces the browser page's fingerprint for an example file. Limits: all data are synthetic, one agreed period applies to a whole file, holidays come only from the list given, and the tool says nothing about whether the source logs are complete. It is a measurement aid and not legal advice on any regulatory notice.

## 4. Conditional later phases (not requested now)

Nothing in this section begins without separate written approval from the operator and the regulator, a separate registration, and the Phase 1 report.

### 4.1 Phase 2: opt in sandbox cohort

* A small, closed cohort of volunteer merchants.
* Participant balances are backed by funds held in ring fenced accounts at a licensed institution. The pilot team does not hold funds.
* Demurrage, utility and fee parameters are set and approved by the regulator before launch.
* Conversion to legacy currency at published cost is available at all times.
* Entry requires a successful drill of the stop procedure (Section 4.3).

Backing invariant: at every reconciliation, the value held in ring fenced accounts is at least equal to the sum of participant balances plus accrued fees and pending redemptions. The invariant accounts for demurrage and fees. It does not require exact equality.

### 4.2 Phase 3: corridor expansion

Expansion by corridor, one at a time, under the same stop procedure, with capacity planned from measured throughput limits.

### 4.3 Stop conditions

Thresholds marked Phase 1 are set from the Phase 1 baseline and approved by the regulator. No fixed number is chosen before that baseline exists.

| Trigger | Threshold | Response |
|:---------------|:------------------------------|:--------------------------------------|
| Tail latency | 99th percentile of the parallel layer exceeds the Phase 1 baseline by a multiple set by the regulator, for a set number of consecutive windows | Pause new entries, alert, human review |
| Backing shortfall | Backing below participant balances plus accrued fees at any reconciliation | Freeze issuance, alert the regulator, reconcile. Redemptions continue at published cost |
| Queue saturation | Utilisation above a level set from Phase 1 | Throttle new connections |
| Off ramp delay | Conversion time above a level agreed with the licensed institution | Pause new entries and alert. Any liquidity action needs human approval |
| Volume loss | Cohort transaction volume falls below a threshold relative to a matched control | Review. Threshold informed by the levy elasticity estimate |
| Security incident | Any confirmed or suspected compromise | Halt and preserve evidence |

Stop authority sits with named officers of the regulator and the operator. The target time to halt is agreed with them and verified in a drill before Phase 2.

Residual risks that remain after these controls: conversion cost and delay during a rollback, operational error, losses at the licensed institution, participant confusion, and regulatory change. The pilot reports each one.

## 5. Security, privacy and compliance

* Data protection. The operator is the data controller. The pilot team processes data only under a written agreement. A data protection impact assessment precedes deployment. Compliance is with the Data Protection Act 2012 (Act 843), including any registration with the Data Protection Commission, as advised by counsel. No personal data leave the operator environment in Phase 1.
* Payment regulation. Any phase that holds or moves value follows the Payment Systems and Services Act 2019 (Act 987) and the Bank of Ghana sandbox rules, with funds held by a licensed institution.
* Anti money laundering and identity. Participants are identified through existing KYC at the operator and through the national identity card. The pilot team holds no KYC data and builds no identity layer.
* Threat model.

| Threat | Control |
|:------------------------------|:------------------------------------------------------|
| Tampering with pipeline code | Operator code review and the operator's own copy of a standard library only source. Signed releases are planned |
| Data exfiltration | No raw data egress, no network access needed, aggregate output only, small cell suppression, operator approval of each report |
| Insider misuse | Operator controlled credentials, access logging, least privilege |
| Supply chain compromise | No third party dependencies in the engine or the adapter, operator runs its own copy |
| Availability impact on production | Read only access, replica or log based source, resource cap, self stop |
| Model risk | Pre registration, independent evaluation, publication of failures |

## 6. Evaluation and integrity

* The first tests are fixed in the pre registration (version 1.1). They state what counts as support, failure and an inconclusive result.
* An evaluator independent of the author reviews the Phase 1 results. The evaluator is to be designated through a University of Ghana or external peer review track.
* Code and definitions are published in the open repository, and aggregate results are published on the terms in section 3.4. Deviations from the registration are logged and labelled.
* The entropy predictor was not supported on 15 November 2026. The paper is being revised to say so, within 30 days of that result.

## 7. Team and governance

| Role | Name | Status |
|:-------------------------|:-------------------------|:-----------------------|
| Principal investigator | Kevin Ansong | Confirmed |
| Legal entity | Sovereign Negentropy Initiative (Project Specific SPV / Pending Registration) | Pending registration |
| Technical lead | To Be Designated (TBD) upon sandbox phase authorization | To be designated |
| Quantitative lead | To Be Designated (TBD) upon sandbox phase authorization | To be designated |
| Regulatory and legal counsel | To Be Designated (TBD) upon sandbox phase authorization | To be designated |
| Independent academic evaluator | To Be Designated (University of Ghana / External Peer Review Track) | To be designated |
| Protocol team contact | Kevin Ansong, kevinansong101@gmail.com | Confirmed |

* Any change to the protocol after approval needs written agreement from the operator and the regulator.
* Declaration of interests and funding: the work has no external funding as at 21 November 2026. The author holds no interest in any payment operator named in this document.
* Licences: code is released under the MIT licence and the paper under CC BY 4.0.
* Tools and assistance. This work was developed by Kevin Ansong with AI assistance (Claude, by Anthropic) for drafting, code and test construction. Kevin Ansong directs the project and is responsible for every claim. All code, tests and results are open and can be rerun by anyone.

## Appendix A. Status of claims

| Claim | Status | Basis |
|:--------------------------|:------------------|:----------------------------------------------|
| The paper's mathematics is internally consistent | Checked | 47 offline checks (28 numerical, 19 symbolic). They do not test the economics |
| The friction entropy index predicts tail latency | Not supported | Pre registered test S1, run once on 15 November 2026. R was plus 0.0197, with a 95 percent interval from minus 0.2519 to plus 0.1012 and one sided p of 0.3675. Published in full |
| Demurrage with a utility offset retains balances | Hypothesis | Retention condition proved under stated assumptions (Proposition 4). Empirical retention untested |
| A velocity dependent fee raises velocity without lowering volume | Hypothesis | Untested. The levy elasticity estimate (S2) covers a flat fee only |
| A 0.05 percent fee funds 20 percent of GDP | Arithmetic | Requires taxed turnover of 400 times GDP (Proposition 9). Not a proposal to replace tax revenue |
| The Phase 1 pipeline adds no writes to the core ledger | Design requirement | Verified by operator code review and measured overhead during Phase 1 |
| Phase 1 carries no monetary risk | Design property | No value is issued, held or moved in Phase 1 |
| Phase 1 can run as an offline replay of historical logs | Design property | No live access is needed for the replay. Not yet run on operator data |
| The settlement evidence tool finds faults put into synthetic data, and its browser and Python versions agree | Checked on synthetic data | 40 of 40 self checks, and five event sets with identical fingerprints, counts and breach lists. Not run on operator data |
| Zero knowledge verification takes about 1 millisecond | External figure | Order of magnitude from a third party benchmark. Not reproduced. Not used in Phase 1 |
| The parallel layer is compatible with Ghanaian law | To be confirmed | Counsel and the regulator decide |
| Later phases are safe to run | Not established | Conditional on Phase 1, separate registration and separate approval |

## Appendix B. Changes from version 1.7

* The stage count is corrected. The engine has five event points and four timed stages. Initiation is not a timed stage in version 0.3 (Sections 1.1 and 3.1).
* Section 3.1 now separates what the reference code computes from what is planned. Webhook retransmissions, queue measures and fee bands are marked as not yet implemented.
* Section 3.2 now matches the engine. Amounts, fees, channel and status codes are not requested or read.
* The statement that releases are signed is withdrawn. Signed releases are planned. The threat table is revised to match.
* The adapter gains a streaming option. In a test on 1.5 million synthetic events one processor core handled about 130,000 events a second in under 50 MB of memory, against about 470 MB for the sort in memory path. These are synthetic data on a shared two core machine.
* Section 3.1 states that the measurement covers only events the operator records, and that clock agreement is checked when the mapping is agreed.
* Section 1.2 adds the regulatory context. Section 3.8 adds the replay. Section 3.9 replaces the conditions Feasible, New and Comparable with four success measures. Section 3.10 adds the settlement evidence tool. Appendix A has two new rows.
