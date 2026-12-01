# Jobapply

Private job ledger, paired Chrome extension, PostgreSQL server and Railway deployment configuration, following the [build graph](docs/build-graph.md). P1/P2 and the P3 Greenhouse workflow are implemented and fixture-tested. Capture itself never submits an application. [P3 status and launch checks](docs/p3.md) distinguish the implemented workflow from remaining live acceptance.

**Settings → Integrations** lets each user connect Gmail, link Google sign-in, connect Apollo/Hunter accounts and select the contact provider at runtime. Users can manage manual contacts and their application profile there too. Google OAuth requires deployment client credentials; provider keys and OAuth tokens are encrypted per user. See [setup](docs/p3.md#deployment-setup).

## Run locally

Requires Node **22.12+**. Install packages and build the dashboard:

```sh
npm ci
cp .env.example .env
npm run build
```

Accounts can be created with **Create an account** (email verification) or **Continue with Google** when its OAuth client is configured. Configure `RESEND_API_KEY`, `AUTH_EMAIL_FROM` and a stable `INTEGRATIONS_ENCRYPTION_KEY` for verification and recovery emails. These transactional messages are separate from each user's Gmail outreach connection. Without a mail provider, existing password login and configured Google login still work; the server starts with an empty database.

For an optional local account without email setup, set `PILOT_EMAIL` in `.env`. Generate a password hash without putting the password in shell history (zsh):

```sh
read -s 'pilot_password?Pilot password (12+ characters): '
printf '%s' "$pilot_password" | npm run --silent password:hash
unset pilot_password
```

Put the resulting `scrypt:…` hash in `PILOT_PASSWORD_HASH` in `.env`. This only creates a missing account; restarts never overwrite a password changed through recovery. Keep `.env` private; it is ignored by Git and Docker. Then choose either:

```sh
# Embedded PostgreSQL; persists under .data/postgres, no Docker needed.
npm run dev:local

# Or full PostgreSQL (start Docker Desktop first):
docker compose up -d
npm run dev
```

Open [the local dashboard](http://localhost:3000), sign in, and add a posting. Both commands serve the built dashboard; rerun `npm run build` after frontend changes. For frontend hot reload, run `npm run dev:web` alongside the server, open port 5173, and set `APP_ORIGIN=http://localhost:5173` in `.env` before restarting the API. Use the single-origin built dashboard for extension pairing.

## Pair the Chrome extension

1. Open `chrome://extensions`, enable Developer mode, select **Load unpacked**, and choose this repository’s `extension/` folder.
2. In the signed-in dashboard, enter a device name and select **Create pairing token**. The full pairing JSON is shown once.
3. Open the Jobapply toolbar popup on an HTTP(S) posting, select **Pairing**, and paste the JSON. Grant access only to your dashboard origin when Chrome requests it.
4. Review the role, employer, both URLs and posting text. **Yes** saves; **No** dismisses locally without a request. Restricted sites can be entered manually in the popup or dashboard. Capture never navigates to the application or bypasses a restriction.
5. Revoke the device in the dashboard to reject subsequent requests immediately. **Forget this device** removes the local copy; server revocation is separate.

The extension uses `activeTab` to read only the page you invoke it on. Its only persistent secret is its revocable pairing token, held in extension-local storage. Unsent drafts and dismissals are session-local. A failed save retains its capture ID for idempotent retries. Editing already-persisted content under that ID returns a conflict rather than silently overwriting it.

## Validation

```sh
npm test
npm run build
npm run test:browser # requires Chromium: npx playwright install chromium
```

Tests run the real SQL migration against embedded PostgreSQL and exercise Fastify HTTP boundaries with synthetic fixtures: capture persistence and retries, unsupported hosts, missing/invalid/revoked/wrong-owner tokens, CSRF, owner isolation, paired pauses, model provenance/usage and extension Yes/No. No external credentials or live applications are needed. P2 tests use fakes for OpenAI, Apollo and SMTP; no test makes a network call.

Offline harnesses (also run by the test suite) and their human-run live variants:

```sh
npm run eligibility:replay -- --fake   # eligibility labeled set; live run records the Sol baseline (docs/p2/eligibility.md)
npm run answers:calibrate              # answer-equivalence calibration; add -- --live for the threshold (docs/p2/answers.md)
# Live Apollo/Gmail checks (spend credits / send mail; see docs/p2/outreach.md):
node --env-file-if-exists=.env --import tsx src/server/outreach/verify-cli.ts apollo|smtp
```

Browser-check the unpacked Chrome popup separately; fixture tests exercise the form reader and worker but do not validate Chrome's actual permission UI.

## Deploy to Railway

1. Create a Railway project with a PostgreSQL service and a service from this repository. Select branch `p2-core` (or a branch containing these changes) in the app service’s Settings → Source. The checked-in `Dockerfile` and `railway.json` build the dashboard and server.
2. Set the app service’s `DATABASE_URL` to the Postgres service reference `${{Postgres.DATABASE_URL}}` (adjust the service name if renamed).
3. In the app service’s Settings → Networking, generate a public domain. Set `NODE_ENV=production` and `APP_ORIGIN=https://<your-public-domain>` (no trailing slash). Railway supplies `PORT`; the public domain target port must match it. The server runs versioned SQL migrations before listening. `PILOT_EMAIL` and `PILOT_PASSWORD_HASH` are optional and can be removed for public onboarding.
4. Keep `OPENAI_API_KEY`, model configuration, Google OAuth client credentials and the stable `INTEGRATIONS_ENCRYPTION_KEY` in Railway service variables. Users connect their own contact-provider and Gmail accounts in Settings; dashboard runtime does not use global Apollo/SMTP credentials. Follow [P3 deployment setup](docs/p3.md#deployment-setup). Do not put provider credentials in Vite variables, extension files or pairing JSON. Required documents and receipts are private database records.
5. In Resend, verify your sending domain and create an API key. Set `RESEND_API_KEY` and `AUTH_EMAIL_FROM=Jobapply <accounts@your-domain.com>` in the app service’s Variables, then deploy. Do not use Resend's testing sender for public registrations. The encryption key in step 4 is also required for the durable encrypted email queue. An existing SMTP service is optional; see `.env.example` for its implicit-TLS settings. Railway Free/Trial/Hobby require an HTTPS email API; SMTP requires Pro or above ([Railway outbound networking](https://docs.railway.com/networking/outbound-networking)).
6. Wait for `/healthz` to pass, open the public domain and choose **Create an account**. Follow the email link, choose a password (12+ characters), then pair Chrome and capture a synthetic posting. HTTPS is required outside localhost; production cookies are HttpOnly, Secure and SameSite=Strict.
7. For a repeatable HTTP smoke test, set `APP_ORIGIN`, `SMOKE_EMAIL`, and `SMOKE_PASSWORD` locally and run `npm run smoke`. It checks pairing, capture, retries and missing/wrong-owner/revoked credentials. It leaves **one clearly labeled synthetic capture**, revokes its temporary pairing token and logs out. It never submits a job application.

The Railway deployment and unpacked Chrome acceptance checks are **not yet verified**. This environment has no Railway CLI, account configuration, or deployment token. See [P1 status](docs/p1-status.md) for completed checks and remaining acceptance work. Deployment references: [Railway health checks](https://docs.railway.com/deployments/healthchecks), [Railway PostgreSQL](https://docs.railway.com/databases/postgresql).

## Account access

Verification and recovery links expire after 30 minutes and work once. Email signup creates the account only after mailbox verification and password selection. Requests return the same response whether an account exists, and email requests have per-IP and persistent per-address throttles. Delivery retries use an encrypted database outbox and stable Resend idempotency keys. Check Resend logs if emails do not arrive; provider acceptance does not guarantee inbox delivery.

**Forgot password?** lets email and Google users set a new password. A successful reset signs out existing sessions, revokes paired extensions, and invalidates outstanding connection attempts and reset links. Sign in again and re-pair devices afterward. Google-only users must set a password before disconnecting their Google login.

Google first-time login creates a separate account when that email is unused. If the email already belongs to an account, sign in with its password (or recover it), then link Google in Settings. Accounts never merge just because emails match. Google consent users remain governed by your OAuth project's publishing/test-user configuration.

## Contracts for P2

Read [contracts v1](docs/contracts.md) before implementing a lane. Runtime schemas and types live in `src/shared/contracts.ts`; SQL invariants are in `src/server/migrations/`. Employer identity resolution and queue dispatch begin in P2. A captured job has a nullable canonical employer ID until resolved; it cannot enter a live application flow in P1.

## P2 status

P2 core lanes are merged on fixtures: employer identity, history import and cap (002–004), eligibility (005), answer bank (006), outreach (010–012) and the pilot report (013a). Lane notes are in `docs/p2/`; cross-lane policies are in [integration notes](docs/p2/integration.md). P3 now wires Greenhouse (007) and user-managed account settings (014). Lever/Ashby (008–009), hosted smoke and real-account/live application acceptance remain pending.
