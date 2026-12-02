/** Isolated synthetic preview. Never loads .env or makes a live provider call. */
import { randomUUID, createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { localDatabase } from './local-db.js';
import { migrate } from '../src/server/db.js';
import { createApp } from '../src/server/app.js';
import type { AccountEmail } from '../src/server/accounts/email.js';
import { modelCaller } from '../src/server/model.js';
import { decideEligibility } from '../src/server/eligibility/decide.js';
import { hashPassword } from '../src/server/auth.js';
import { captureJob } from '../src/server/ledger.js';
import {
  nextApplication,
  prepareApplication,
  pause,
} from '../src/server/applications/worker.js';

process.env.OPENAI_API_KEY = '';
process.env.APOLLO_API_KEY = '';
process.env.GMAIL_APP_PASSWORD = '';
const origin = 'http://localhost:3048',
  db = localDatabase();
await migrate(db);
const owner = randomUUID();
await db.query(
  'INSERT INTO applicants(id,email,password_hash) VALUES($1,$2,$3)',
  [owner, 'preview@example.com', hashPassword('preview-password-only')],
);
await db.query(
  'INSERT INTO applicants(id,email,password_hash) VALUES($1,$2,$3)',
  [
    randomUUID(),
    'worker-preview@example.com',
    hashPassword('preview-password-only'),
  ],
);
const job = await captureJob(
  db,
  owner,
  {
    clientCaptureId: randomUUID(),
    title: 'Software Engineer',
    employer: 'Acme Robotics',
    applicationUrl: 'https://boards.greenhouse.io/acme/jobs/1001',
    discoveryUrl: 'https://example.com/jobs/1001',
    postingText: 'Build reliable software. Remote within the United States.',
  },
  'manual',
);
await nextApplication(db, owner);
await prepareApplication(db, owner, job.id, {
  url: job.applicationUrl,
  text: 'Apply for this job.',
  fields: [
    {
      fieldId: 'resume',
      question: 'Resume',
      kind: 'file',
      required: true,
      choices: [],
      accept: '.pdf,.txt',
    },
  ],
});
const diagnosticsOwner = randomUUID();
await db.query(
  'INSERT INTO applicants(id,email,password_hash) VALUES($1,$2,$3)',
  [
    diagnosticsOwner,
    'diagnostics-preview@example.com',
    hashPassword('preview-password-only'),
  ],
);
const diagnosticText = 'Visa sponsorship is available.';
const diagnosticJob = await captureJob(
  db,
  diagnosticsOwner,
  {
    clientCaptureId: randomUUID(),
    title: 'Diagnostics fixture',
    employer: 'Diagnostics Example',
    applicationUrl: 'https://boards.greenhouse.io/diagnostics/jobs/1234',
    discoveryUrl: 'https://example.com/diagnostics',
    postingText: diagnosticText,
  },
  'manual',
);
await decideEligibility(
  db,
  diagnosticsOwner,
  diagnosticJob.id,
  diagnosticText,
  'posting',
  {
    callModel: modelCaller(
      db,
      { apiKey: 'synthetic', solModel: 'gpt-6.1-sol', lunaModel: 'gpt-6-luna' },
      (async () =>
        Response.json(
          {
            error: {
              code: 'invalid_api_key',
              message: 'Never expose raw provider text',
            },
          },
          { status: 401 },
        )) as typeof fetch,
    ),
  },
);
const modernOwner = randomUUID();
await db.query(
  'INSERT INTO applicants(id,email,password_hash) VALUES($1,$2,$3)',
  [
    modernOwner,
    'modern-preview@example.com',
    hashPassword('preview-password-only'),
  ],
);
const modernJob = await captureJob(
  db,
  modernOwner,
  {
    clientCaptureId: randomUUID(),
    title: 'Modern form retry',
    employer: 'Modern Example',
    applicationUrl: 'https://boards.greenhouse.io/modernexample/jobs/1234',
    discoveryUrl: 'https://example.com/modern',
    postingText: 'Build reliable software.',
  },
  'manual',
);
await nextApplication(db, modernOwner);
await pause(
  db,
  modernOwner,
  modernJob.id,
  'unsupported_form',
  'Form reader: dropdown selection needs retry.',
  'defer',
);
const accountEmails: AccountEmail[] = [];
const app = await createApp(db, {
  origin,
  production: false,
  staticRoot: resolve('dist/web'),
  accounts: {
    mailer: {
      configured: true,
      async send(email) {
        accountEmails.push(email);
      },
    },
  },
  integrations: {
    clientId: 'preview-google-client',
    clientSecret: 'preview-google-secret',
    encryptionKey: createHash('sha256')
      .update('isolated-fixture-key')
      .digest('base64'),
    transport: (async (url: string | URL | Request) => {
      const u = String(url);
      if (u.startsWith('https://api.hunter.io/v2/account'))
        return Response.json({ data: { email: 'preview@hunter.example' } });
      throw new Error('Live providers are disabled in this fixture preview');
    }) as typeof fetch,
  },
});
// Synthetic mailbox exists only in this loopback-only fixture script, never in production.
app.get('/__fixtures/account-emails', async (req) => ({
  messages: accountEmails.filter(
    (m) => m.to === (req.query as { email?: string }).email,
  ),
}));
await app.listen({ host: '127.0.0.1', port: 3048 });
for (const signal of ['SIGINT', 'SIGTERM'])
  process.once(signal, async () => {
    await app.close();
    await db.close();
    process.exit(0);
  });
console.log(
  'Synthetic preview: http://localhost:3048 — preview@example.com / preview-password-only',
);
