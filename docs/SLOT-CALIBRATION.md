# Field-service booking calibration

Question: how many willing, eligible requests enter the waitlist when each of five appointment slots has 30 places instead of 40? This is a finite booking window with no initial backlog. It tests admission decisions only. It contributes zero cases to the 240 operational trials.

Run `node --test tests/slot-calibration.test.cjs` and `node lab/slot-calibration.cjs`. Save the JSON with the candidate Git revision, Node version and run date. Each of 30 days (seeds 7001 through 7030) has 250 arrivals. Replay each day's identical requests at both capacities. Use the day as the unit of replication. Never treat two policies on one day as independent samples.

## Synthetic assumptions

Each arrival has a 60% chance of falling in minutes 120–179, otherwise a uniform minute of an eight-hour window. Break ties by generation index. Slot selection is either uniform or weighted 50%, 12.5%, 12.5%, 12.5%, 12.5%. Eligibility and decline are independent draws at 90% and 10%. The model allows neither rebooking nor reallocating capacity. Time affects admission order, but cannot change final total demand. The parameters are hypotheses, not measured company frequencies.

## Independent checks

1. Assign ground truth by eligible arrival rank in each slot before calling the allocator. Compare ordered IDs, reasons, decisions and remaining capacity. Swap one booking with a waitlisted ID as a negative control. A totals-only check would miss it.
2. For each slot weight w, eligible demand X has distribution Binomial(250, 0.81w). Sum E[max(X − capacity, 0)] across slots. Compare the paired mean effect with this analytical difference. Two requests per day is a regression tolerance for these fixed seeds, not a calibrated business target.
3. Report the sample mean of daily differences with an approximate paired 95% Student t interval using 29 degrees of freedom. This measures simulation variability under the assumptions. It excludes parameter error and structural uncertainty. Two consecutive reruns of the same seeds confirm reproducibility without increasing sample size.

## Limits and next experiment

For equal slot weights Hermes independently calculated 39.957 fewer waiting per day at the higher capacity. With concentrated demand the effect should shrink because additional places in quieter slots cannot serve the peak. Before making staffing claims, add rescheduling, technician calendars, travel, absences, overlapping shifts and carry-over queues. Predefine error tolerances and test on separate holdout days. Keep the reference ledger independent from both candidate implementation and model responses. AI may propose adversarial scenarios, but must not grade its own outputs. Real-world calibration requires separately authorized observations and domain review. Use synthetic data only in this programme.

Methods informed by [NIST guidance on model credibility](https://www.nist.gov/publications/credibility-consideration-digital-twins-manufacturing) and [Sánchez on simulation output analysis](https://www.informs-sim.org/wsc01papers/005.PDF).
