import { randomUUID } from 'node:crypto';
import type { Database } from '../db.js';
import { lockAccountEmail } from './service.js';

/** Google has verified the identity token before this is called. Never merge by email. */
export async function googleAccount(
  db: Database,
  identity: { subject: string; email: string },
): Promise<string | null> {
  return db.transaction(async (sql) => {
    await lockAccountEmail(sql, identity.email);
    const existing = (
      await sql.query(
        'SELECT applicant_id FROM google_identities WHERE subject=$1',
        [identity.subject],
      )
    ).rows[0];
    if (existing) return existing.applicant_id;
    if (
      (
        await sql.query('SELECT id FROM applicants WHERE email=$1', [
          identity.email,
        ])
      ).rows.length
    )
      return null;
    const id = randomUUID();
    await sql.query(
      'INSERT INTO applicants(id,email,password_hash,email_verified_at) VALUES($1,$2,NULL,now())',
      [id, identity.email],
    );
    await sql.query(
      'INSERT INTO google_identities(subject,applicant_id,email) VALUES($1,$2,$3)',
      [identity.subject, id, identity.email],
    );
    return id;
  });
}
