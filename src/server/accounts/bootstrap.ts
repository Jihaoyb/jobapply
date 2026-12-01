import { randomUUID } from 'node:crypto';
import type { Database } from '../db.js';
import { validPasswordHash } from '../auth.js';

/** Optional legacy provisioning. Restarts must never undo a user's web password reset. */
export async function bootstrapPilot(
  db: Database,
  env: Record<string, string | undefined> = process.env,
): Promise<boolean> {
  const email = env.PILOT_EMAIL?.trim().toLowerCase(),
    passwordHash = env.PILOT_PASSWORD_HASH;
  if (!email || !passwordHash) return false;
  if (
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
    !validPasswordHash(passwordHash)
  ) {
    console.warn(
      'Optional pilot account configuration is invalid; skipping legacy account creation',
    );
    return false;
  }
  const inserted = await db.query(
    'INSERT INTO applicants(id,email,password_hash,email_verified_at) VALUES($1,$2,$3,now()) ON CONFLICT(email) DO NOTHING RETURNING id',
    [randomUUID(), email, passwordHash],
  );
  return inserted.rows.length > 0;
}
