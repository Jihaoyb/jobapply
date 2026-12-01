# Design A · Ledger QA

Source: [JobApply UI/UX Directions — A · Ledger](https://claude.ai/artifact/JKG13rRdWAf1Vkn17MTSeR#page-dcb81aee8d83). The selected screens are **A · Queue**, **A · Eligibility ticket**, and **A · Seven-day report**. A2, B, C and D are outside this implementation.

Implementation: the existing React application at `http://localhost:3047`, running against a separate in-memory PostgreSQL fixture. No personal application data, live application submission or external provider request is part of this check.

## Evidence and normalization

Durable screenshot directory: `/Users/jihaoy/.codex/visualizations/2026/11/09/01a1c28c-b91d-7920-a865-d7d603883872/ledger-design/`.

Final reference/implementation pairs in that directory are `reference-queue.jpg` / `queue-final.jpg`, `reference-ticket.jpg` / `ticket-final.jpg`, and `reference-report.jpg` / `report-final.jpg`. All are 1440 × 1016, at density 1. Mobile screenshots are `queue-mobile-final.jpg`, `ticket-mobile-final.jpg`, and `report-mobile-final.jpg`, at 390 × 844. The source viewer's toolbar is cropped from the reference; no implementation image was scaled or synthesized.

- Source queue: `/tmp/jobapply-design-a-queue-content.png`, 1440 × 1016 pixels. Captured from a 1440 × 1100 CSS viewport with the artifact viewer's 84-pixel toolbar excluded.
- First implementation queue: `/tmp/jobapply-ledger-queue-v1.png`, 1440 × 1016 pixels/CSS viewport, density 1.
- Source ticket/report: `/tmp/jobapply-design-a-ticket.png` and `/tmp/jobapply-design-a-report.png`, 1440 × 1100 including artifact chrome; comparison excludes that chrome.
- First implementation ticket/report: `/tmp/jobapply-ledger-ticket-v1.png` and `/tmp/jobapply-ledger-report-v1.png`, 1440 × 1016.
- Mobile: `/tmp/jobapply-design-a-mobile.png`, `/tmp/jobapply-ledger-mobile-v1.png`, `/tmp/jobapply-ledger-dialog-mobile.png`, and `/tmp/jobapply-ledger-report-mobile-v1.png`, 390 × 844.

Reference and implementation screenshots are opened together for comparison. Focused checks cover the table heading, ticket evidence and actions, chart labels, and mobile dialog. Dynamic counts, cap values, ages, ticket wording and row totals intentionally come from persisted fixture data, rather than the reference's hardcoded examples. The artifact viewer's sign-in notice is excluded from application fidelity judgments.

## Findings and comparison history

1. **[P2, fixed] Desktop table header increased row offset.** In the first comparison, “Employer · identity key” wrapped, making the heading about 16 pixels taller than the reference. The second heading now reclaims inline space through its right padding. Post-fix measurement: 34.45 pixels high, with the full label on one line. Compare `queue-before-fix.jpg` with `queue-final.jpg` and the source queue.
2. **[P2, fixed] Mobile report overflow clipped values.** At 390 pixels, document width was 437 pixels. The report heading and chart grid expanded to 405 pixels. The root grid now uses `minmax(0, 1fr)`, coverage can wrap, and bars/labels remain contained. Post-fix report document width is exactly 390 pixels. Compare `report-mobile-before-fix.jpg` with `report-mobile-final.jpg`.
3. **[P2, fixed] Missing review denominators looked like zero corrections.** The first report rendered a solid empty bar and “0 of 0” when no reviews were complete. Null rates now render a dashed gap and explicit “no reviews”; missing live coverage remains “absent”. Verified in `report-final.jpg`.
4. **[P2, fixed] Verbose correction labels changed chart density.** Group suffixes wrapped the four summary labels into two lines. Summary labels now match the reference's concise wording; scope explanations remain in report details. Compare `report-before-fix.jpg` with `report-final.jpg`.
5. **[P3, fixed] Mobile evidence caption split “verbatim”.** The caption's final span now has `white-space: nowrap` and `flex-shrink: 0`; source-span metadata can wrap while the evidence label stays intact. Verified in `ticket-mobile-final.jpg`.

Final combined comparisons find no remaining actionable P0/P1/P2 differences. Changes in row count, rates, cap values, dates, quote offsets and text length reflect actual persisted data. The report's lower card states that an improvement has not yet been recorded rather than inventing the example recommendation. Full source/implementation pairs and focused metadata/chart inspections were both used; a single overall screenshot was not the only comparison.

## Fidelity surfaces

- **Fonts:** locally bundled IBM Plex Sans and IBM Plex Mono, 400/500/600, matching the supplied source. No external font dependency or CSP relaxation.
- **Layout:** full-width hairline navigation/counts, square positions table, right ticket rail, split evidence/action screen and three report columns. All reported layout findings were fixed and recaptured; mobile tables scroll within their own region rather than widening the page.
- **Colors:** white, `#0a0a0a` ink, `#5c5c5c` secondary text, `#e4e4e4` rules, `#c2410c` accent and restrained source-quote highlight.
- **Assets:** selected A contains no raster imagery. The supplied wordmark/status marks remain text; charts remain code-native quantitative displays.
- **Content:** all live-looking values use current API data. Pairing is described as an active token rather than an unverified connected browser. Existing pilot screening assumptions are labeled as assumptions. Missing coverage, reviews and improvement records stay explicit.

## Interaction checks completed

- Sign in → queue.
- Add posting → saved capture → detail dialog with both URLs and posting text.
- Escape dismisses dialogs and restores focus to the opener; mobile capture dialog fits.
- Eligibility ticket → pass → ticket closes and job resumes.
- Answer bank → Yes → save globally → persisted answer and ticket closes.
- Unsupported-form ticket → defer → no open tickets.
- Report → expand coverage → draw review sample → sampled counts change while completed-review denominator remains zero.
- Queue, tickets, report, employers, answers, outreach and setup at 390 pixels each have document width 390 pixels.
- Existing employer/cap/import controls, answer editing, outreach empty state, pairing controls and sign-out remain reachable through navigation. The full provider-backed outreach delivery flow was not re-run as part of visual QA.
- Browser title/route and meaningful rendered content verified; no framework overlay or relevant console warnings/errors. Both IBM Plex font families report loaded. The final queue remains open as the preview.

## Code validation

- `npm run build`: passed, including TypeScript, Vite and the server build. Rebuilt after the final caption-only CSS polish.
- `npm test`: 115 passed, 0 failed.
- `git diff --check`: passed.
- Implementation delegated to GPT-6.2 Sol with high reasoning effort; parent performed source capture, code review and browser/design QA.

## Implementation checklist

- [x] Preserve existing API-backed application workflows.
- [x] Verify core capture and ticket actions in the browser.
- [x] Recapture and compare all P2 fixes.
- [x] Check final desktop/mobile routes and console health.
- [x] Record final build/typecheck/test results.

## Remaining limits

The preview uses fictional employers and synthetic records in a separate in-memory database. The reference's sample totals and applicant example were not substituted for the real application's API responses. Runtime data changes naturally affect wrapping and chart lengths. Backend, migration and extension behavior are unchanged by this design implementation. External provider calls, real submissions, a hosted deployment and exhaustive device/browser coverage are outside this visual verification.

final result: passed
