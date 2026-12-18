# Public benchmark for cancellation rates

The U.S. Department of Transportation’s [August 2026 Air Travel Consumer Report, Table 6A, page 29](https://www.transportation.gov/sites/dot.gov/files/2026-08/August%202026%20ATCR.pdf#page=29) publishes these June 2026 counts. The Bureau of Transportation Statistics collected the data. The report's [Table 7A, page 33](https://www.transportation.gov/sites/dot.gov/files/2026-08/August%202026%20ATCR.pdf#page=33) defines cancellations and also lists the same totals.

## Scope

- **period** is the month of scheduled operations, in YYYY-MM format.
- **entity** is the reporting airline operating the flights. The table covers U.S. airlines earning at least 0.5% of domestic scheduled passenger service revenue. Alaska includes Hawaiian-branded flights under their combined operating certificate.
- **total** counts scheduled domestic flight operations at all U.S. airports in this table.
- **affected** counts cancellations. DOT counts a flight when it appeared in the airline's reservation system within seven days of scheduled departure and did not operate. Delays and diversions are separate categories.

## Reproduce the benchmark

1. Select the 12 carrier rows of Table 6A. Omit the total row and keep the published order. Table 6 groups by marketing carrier and would double count overlapping operations if added here.
2. Copy each operating carrier's name and the two whole counts. Normalize capitalization, drop footnote markers and omit thousands separators. Use the June period for every row. Ignore the rounded percentages.
3. Sum the counts and divide total cancellations by total scheduled operations. The result is 10,019 divided by 607,577, or 1.649009%, matching the report's 1.6% at one decimal place.
4. Rank by counts and then by exact rates. American Airlines has the largest count at 2,281. PSA Airlines has the highest rate at 1,437 out of 20,871, or 6.89%.

These 12 aggregate records test reconciliation, weighted metrics and ranking on independent public data. One month's counts cannot establish seasonal patterns, causes, preventable losses, individual flight outcomes or financial returns. Keep this benchmark separate from simulated business events and record-level accuracy tests.
