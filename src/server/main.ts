import { resolve } from 'node:path';
import { createApp } from './app.js';
import { postgres, migrate } from './db.js';
import { bootstrapPilot } from './accounts/bootstrap.js';
import { renormalizeAnswerKeys } from './answers/bank.js';

const production = process.env.NODE_ENV === 'production';
const origin = process.env.APP_ORIGIN ?? 'http://localhost:3000';
if (production && new URL(origin).protocol !== 'https:')
  throw new Error('APP_ORIGIN must use HTTPS in production');
if (new URL(origin).origin !== origin)
  throw new Error(
    'APP_ORIGIN must be an origin without a path or trailing slash',
  );
if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required');
const db = postgres(process.env.DATABASE_URL);
await migrate(db);
// Idempotent data step: answer keys follow the current normalizeQuestion (no-op once applied).
await renormalizeAnswerKeys(db);
await bootstrapPilot(db);
const app = await createApp(db, {
  production,
  origin,
  staticRoot: resolve('dist/web'),
});
for (const signal of ['SIGINT', 'SIGTERM'])
  process.once(signal, async () => {
    await app.close();
    await db.close();
    process.exit(0);
  });
await app.listen({ host: '0.0.0.0', port: Number(process.env.PORT ?? 3000) });
console.log('Jobapply listening');
