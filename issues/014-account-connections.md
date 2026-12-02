# Connect accounts and select providers in Settings

Requested 2026-11-30. Complements P3; Gmail connection precedes live email outreach.

- [x] Per-user Settings with connect/reconnect, verify and disconnect controls.
- [x] Connect Apollo and Hunter; select either or manual contacts without code/env changes.
- [x] Preserve existing shortlist provider; disconnecting the active provider selects manual contacts.
- [x] Add/remove manual contacts without automatically trusting their email addresses.
- [x] Gmail OAuth consent, refresh, revocation and approval-gated Gmail API delivery.
- [x] Explicit Google-account linking and Google sign-in without email-based account merging.
- [x] Encrypted credentials, owner isolation, one-use browser-bound OAuth state, PKCE and verified identity tokens.
- [x] Fixture API tests and rendered browser tests.
- [ ] Real deployment Google client/key setup, consent lifecycle and provider-account smoke.

See [implementation and rollout](../docs/p3.md).
