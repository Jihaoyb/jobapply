/** Isolated synthetic preview. Never loads .env or makes a live provider call. */
import { randomUUID, createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { localDatabase } from './local-db.js';
import { migrate } from '../src/server/db.js';
import { createApp } from '../src/server/app.js';
import type { AccountEmail } from '../src/server/accounts/email.js';
import { hashPassword } from '../src/server/auth.js';
import { captureJob } from '../src/server/ledger.js';
import {
  nextApplication,
  prepareApplication,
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
