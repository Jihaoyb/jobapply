# P3 and Settings verification

Result: **passed on isolated fixtures**. Real-account and installed-extension launch checks remain open in [P3 status](p3.md).

- **131 automated tests pass**, including existing P1/P2 regressions and new application/account boundaries.
- **Five browser scenarios pass**: native Greenhouse field/file binding and receipt extraction; changed-answer/form/file submit refusal; Settings connections/provider selection/profile upload/paired application-access persistence/cancelled Google consent; required-file ticket resolution; and the shipped worker through the real local API to a confirmed screenshot receipt. The last flow also retries a lost dequeue response without losing its worker lease identity.
- Production build/typecheck, extension JavaScript syntax checks and `git diff --check` pass.
- Desktop at 1440 px and mobile at 390 px render without horizontal overflow or page errors. Screenshots use synthetic accounts and contacts; no real provider credentials appear in the evidence.
- User controls persist provider choice and device application permission through reload. A transient controlled-radio revert found during browser testing was fixed before the final pass.
- OAuth tests exercise signed Google identity tokens, PKCE, browser binding, expiry/replay guards, explicit linking, refresh, disconnect and a disconnect-during-refresh race. Gmail ambiguity uses reconciliation rather than automatic resend.
- Greenhouse tests cover exact answer/file resume, optional-file skipping, form-only restrictions, cap changes, historical CSV cap integration, interrupted submit holds, owner isolation, immutable review fingerprints and complete receipt persistence.

Browser plugin unavailable; verification used Playwright and an isolated PGlite preview. Greenhouse pages and provider responses were synthetic. The browser-backed Chrome API facade does not validate actual MV3 host permissions, service-worker lifecycle or screenshot grants.

Local screenshot evidence: [desktop](/Users/jihaoy/.codex/visualizations/2026/11/09/01a1c28c-b91d-7920-a865-d7d603883872/p3-settings/desktop.png), [mobile](/Users/jihaoy/.codex/visualizations/2026/11/09/01a1c28c-b91d-7920-a865-d7d603883872/p3-settings/mobile.png).

The actual local development server was restarted and its health endpoint verified. A stable encryption key was generated in ignored `.env` without printing it. `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` remain unset locally, so Google connections stay unavailable until deployment configuration is supplied. No real application or email was sent.
