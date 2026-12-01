import type { Database } from '../db.js';
import { seal, unseal } from './secrets.js';
export type ContactProviderId = 'manual' | 'apollo' | 'hunter';
export type ConnectionProvider = 'gmail' | 'apollo' | 'hunter';
export async function connection<T>(
  db: Database,
  owner: string,
  provider: ConnectionProvider,
  key?: string,
): Promise<{ label: string; secret: T; ciphertext: string } | null> {
  const row = (
    await db.query(
      'SELECT * FROM account_connections WHERE applicant_id=$1 AND provider=$2',
      [owner, provider],
    )
  ).rows[0];
  return row
    ? {
        label: row.account_label,
        ciphertext: row.secret,
        secret: unseal<T>(row.secret, `${owner}:${provider}`, key),
      }
    : null;
}
export async function saveConnection(
  db: Database,
  owner: string,
  provider: ConnectionProvider,
  label: string,
  secret: unknown,
  key?: string,
) {
  const encrypted = seal(secret, `${owner}:${provider}`, key);
  await db.query(
    `INSERT INTO account_connections(applicant_id,provider,account_label,secret,verified_at) VALUES($1,$2,$3,$4,now()) ON CONFLICT(applicant_id,provider) DO UPDATE SET account_label=$3,secret=$4,verified_at=now(),updated_at=now()`,
    [owner, provider, label, encrypted],
  );
}
