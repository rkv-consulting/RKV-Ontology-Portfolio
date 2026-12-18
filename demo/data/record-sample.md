# Real flight records for a simulated deadline test

## Data source and reuse

The U.S. Department of Transportation's [August 2026 Air Travel Consumer Report, Table 8, pages 35–37](https://www.transportation.gov/sites/dot.gov/files/2026-08/August%202026%20ATCR.pdf#page=35) lists 69 domestic flights with tarmac delays exceeding three hours in June 2026. The table covers reports from carriers operating domestic flights in the United States under Parts 234 and 244. The Bureau of Transportation Statistics collected the data.

This CSV contains public facts from the federal report. The U.S. public-domain basis for DOT-produced data is documented in [DOT Order 1351.34, section 34.4.26, page 8](https://www.transportation.gov/sites/dot.gov/files/2023-04/Policy%20-%20Data%20Management%20-%201351.34.pdf#page=8). No airline logos, report graphics, passenger information or contact details are included. No separate worldwide license is asserted.

## Reproduce the extract

1. Use every domestic row in Table 8. The three pages contain 35, 30 and 4 rows. Table 8A covers international flights and is outside this extract.
2. Keep the source row order, marketing and operating carrier labels, flight numbers and airport codes. Convert flight dates to ISO format. Resolve the location of each longest tarmac delay to the origin, destination or named diversion airport code.
3. Convert each reported hours-and-minutes duration to integer minutes. Preserve the source page. Check 69 distinct combinations of date, marketing carrier, flight number, origin and destination. The durations span 181–287 minutes and sum to 13,996 minutes.

## Optional lab rule

Assume an internal review deadline of 240 minutes. Seven durations exceed this hypothetical deadline. Of the other 62, one is exactly 240 minutes, so changing the comparison from greater-than to greater-than-or-equal changes the result. If the engine requires absolute times, use UTC midnight of each flight date as a synthetic starting point and add the published duration. The source does not give the clock times needed to reconstruct actual start and end timestamps.

The threshold is an exercise, with no regulatory or compliance interpretation. The cases were preselected for long delays. They cannot estimate ordinary flight performance, identify causes or prove a financial benefit. Table 6A's cancellation aggregates use a different population and metric. Do not join them as if these flights were individual cancellations.
