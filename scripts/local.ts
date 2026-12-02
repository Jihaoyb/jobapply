import { resolve } from 'node:path';
import { localDatabase } from './local-db.js';
import { migrate } from '../src/server/db.js';
import { bootstrapPilot } from '../src/server/accounts/bootstrap.js';
import { createApp } from '../src/server/app.js';

if (process.env.NODE_ENV === 'production')
  throw new Error('Use PostgreSQL and npm start in production');
const origin = process.env.APP_ORIGIN ?? 'http://localhost:3000';
if (
  new URL(origin).origin !== origin ||
  !['localhost', '127.0.0.1'].includes(new URL(origin).hostname)
)
  throw new Error('Local preview needs a localhost APP_ORIGIN');
const db = localDatabase(process.env.LOCAL_DATABASE_PATH ?? '.data/postgres');
await migrate(db);
await bootstrapPilot(db);
const app = await createApp(db, {
  production: false,
  origin,
  staticRoot: resolve('dist/web'),
});
for (const signal of ['SIGINT', 'SIGTERM'])
  process.once(signal, async () => {
    await app.close();
    await db.close();
    process.exit(0);
  });
await app.listen({
  host: '127.0.0.1',
  port: Number(new URL(origin).port || 3000),
});
console.log(`Local dashboard: ${origin}`);
