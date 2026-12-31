# Annual Archive — approved Annual Ledger design

Status: APPROVED by Dakoda Baker, December 15, 2026. No design revisions requested. Implementation deferred; this is documentation only, not a release.

## Reference PDF

Original filename: `reserve_annual_ledger_mockup.pdf`
SHA-256: `5597c336bdcaa1cfbea93195e8fa9b517f46f2d29f5c5ab38d3aeeb531cb9de9`
Single-page landscape US Letter (792 × 612 pt), 97,610 bytes. The original PDF was delivered in the RESERVE UI conversation; retain it alongside this brief when implementing. This repository entry records the reference, not the binary PDF. All example amounts are fictional. Never commit live financial exports.

## Approved layout (top to bottom)

- White paper, ~28 pt margins. Left original RESERVE app icon, lowercase **reserve.** in Lato Heavy 25 pt, uppercase tracked **HOUSEHOLD LEDGER** below. Right large year (Lato Heavy 32 pt), small copper **ANNUAL LEDGER / DESIGN PREVIEW** (remove DESIGN PREVIEW for real exports).
- Thin copper horizontal rule.
- Four ivory KPI cells in one row: GROSS PAY, GROSS BILLS, DEBT IN BILLS, AFTER BILL PAY. Labels 7.5 pt; values Lato Heavy 18 pt. Last value in copper.
- JANUARY - DECEMBER | USD; right-hand sample-data disclaimer for mockups only.
- Full-width spreadsheet-style matrix: OBLIGATION / INCOME, JAN–DEC, YEAR TOTAL. Deep espresso header with ivory type, alternating white/ivory rows, slightly shaded year totals. All twelve months visible on each sheet.
- Section 01 INCOME (individual rows, then TOTAL INCOME); section 02 TRACKED BILLS (each obligation, TOTAL BILLS, Debt in bills *, AFTER BILL PAY); section 03 DETAIL ONLY / EXCLUDED FROM TOTALS (e.g. mortgage). Section bars warm ivory and copper labels; after-bill-pay row stronger warm highlight.
- Each scheduled amount shows a compact color-coded status letter and right-aligned currency without repeated dollar signs. Use two decimals and thousands separators. Status legend: C Cleared, H Partially paid, P Paid pending, M Moved, F Forecast, U Unmarked, dash Not scheduled. Unknown amounts must remain visibly unknown, not zero. Forecasts remain distinguishable; letters work in grayscale.
- Footnote: Debt is included in total bills, not an additional deduction. After bill pay = income less tracked bills; includes forecasts, not an account balance.
- Bottom copper rule, left BUILT BY BAKER, center RESERVE / ANNUAL ARCHIVE, right year / page number.

## Material and type tokens sampled from approved PDF

Lato Regular 7.6–8 pt for table amounts and row names; Lato Bold for headings and totals; status letters 5.6 pt in the reference. Espresso text #30231D, header #39291F, copper #9A5C39, muted #766659, ivory text #FFF7EB, row fills #FBF8F3 and white, total column #F4EDE3, section bar #EFE6D9, summary #F2E9DD, highlight #EBDCC8, cleared #356347, forecast #376A7B. No heavy textures or full-page ink backgrounds. Preserve exact existing logo geometry and typography. Use repeated headers and continuation pages instead of clipping or aggressively shrinking a larger ledger. Optional tabloid layout later.

## Illustrative reference totals

Income $76,800.00; tracked bills $19,624.44; debt payments already in bills $6,420.00; after bill pay $57,175.56; detail-only mortgage $20,400.00 excluded. Monthly bill totals Jan–Dec: 1604.77,1597.12,1581.87,1572.87,1712.17,1630.02,1770.47,1689.52,1648.37,1607.37,1592.42,1617.47.

## Separate Annual Report concept

Keep the Annual Ledger as the granular archival source; optional Annual Report is a condensed year-end narrative, with totals, monthly patterns, largest obligations, renewal and cost-review opportunities, forecast/unknown caveats, and historical comparisons only where comparable source records exist. Outstanding debt balances must not be inferred from payments. No discretionary expense tracking. Use the same print identity. Report concept is not yet approved.

## Acceptance

Reference PDF is visual authority. Verify actual PDF output with live-model fixtures and sample data (never publish private financial exports); match totals to annual workspace; check status semantics, exclusions, forecast and unknowns, long names, overflow, grayscale readability, all pages. No application implementation or version increment until separately authorized.

## Owner-requested refinement — December 31, 2026 (pending review)

The Annual tab has one Export button. Its dialog offers Annual report, Annual ledger and Complete archive. Selecting one replaces the choices with the same shared PDF completion screen used by Calendar: native Share / Print PDF (including save through the share sheet), Download PDF fallback, and Done / Back to Annual. The selected year is captured when the options open.

Prioritize a single landscape sheet for the complete ledger: compact masthead and KPI strip, content-measured column widths, wrapped names, and adaptive row spacing and type size. Try landscape US Letter first; use landscape 11 × 17 only when needed to fit the complete ledger. For unusually large ledgers, repeat headings and continue on landscape pages rather than truncate a row or use type below 6.5 pt (status symbols excepted). All 12 months stay together on every page. The separate report remains Letter; complete archive may have mixed landscape paper sizes. This design refinement is not merge or deployment approval.
