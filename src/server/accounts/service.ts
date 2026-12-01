import { createHash, randomUUID } from 'node:crypto';
import type { Database, Sql } from '../db.js';
import { hashPasswordAsync, hashToken, opaqueToken } from '../auth.js';
import { HttpError } from '../ledger.js';
import { encryptionReady, seal, unseal } from '../integrations/secrets.js';
import {
  configuredAccountMailer,
  type AccountConfig,
  type AccountEmail,
} from './email.js';

export async function lockAccountEmail(sql: Sql, email: string) {
  const key = createHash('sha256').update(email).digest().readInt32BE(0);
  await sql.query('SELECT pg_advisory_xact_lock(904172,$1::integer)', [key]);
}
export function createAccountService(
  db: Database,
  origin: string,
  config: AccountConfig = {},
) {
  const mailer = config.mailer ?? configuredAccountMailer(config.transport),
    key = config.encryptionKey ?? process.env.INTEGRATIONS_ENCRYPTION_KEY;
  const available = mailer.configured && encryptionReady(key);
  async function requestEmail(email: string, purpose: 'signup' | 'reset') {
    if (!available)
      throw new HttpError(
        503,
        'Account emails are temporarily unavailable. Please try again later.',
      );
    await db.transaction(async (sql) => {
      await lockAccountEmail(sql, email);
      await sql.query(
        "DELETE FROM account_tokens WHERE expires_at<=now() AND created_at<now()-interval '1 hour'",
      );
      const account = (
        await sql.query('SELECT id FROM applicants WHERE email=$1', [email])
      ).rows[0];
      if (
        (purpose === 'signup' && account) ||
        (purpose === 'reset' && !account)
      )
        return;
      const recent = (
        await sql.query(
          "SELECT count(*)::int AS n,max(created_at) AS latest FROM account_tokens WHERE email=$1 AND purpose=$2 AND created_at>now()-interval '1 hour'",
          [email, purpose],
        )
      ).rows[0];
      if (
        recent.n >= 5 ||
        (recent.latest &&
          Date.now() - new Date(recent.latest).getTime() < 60000)
      )
        return;
      const token = opaqueToken(),
        tokenHash = hashToken(token),
        id = randomUUID();
      await sql.query(
        "INSERT INTO account_tokens(token_hash,purpose,email,applicant_id,expires_at) VALUES($1,$2,$3,$4,now()+interval '30 minutes')",
        [tokenHash, purpose, email, account?.id ?? null],
      );
      const url = `${origin}/#${purpose === 'signup' ? 'verify-email' : 'reset-password'}/${token}`;
      const message: AccountEmail = {
        to: email,
        subject:
          purpose === 'signup'
            ? 'Create your Jobapply account'
            : 'Reset your Jobapply password',
        text:
          purpose === 'signup'
            ? `Verify your email and choose your password to create your Jobapply account:\n\n${url}\n\nThis link expires in 30 minutes and can be used once. If you did not request it, ignore this email.`
            : `Choose a new password for your Jobapply account:\n\n${url}\n\nThis link expires in 30 minutes and can be used once. If you did not request it, ignore this email.`,
      };
      await sql.query(
        'INSERT INTO account_email_outbox(id,token_hash,payload) VALUES($1,$2,$3)',
        [id, tokenHash, seal(message, `account-email:${id}`, key)],
      );
    });
  }
  async function inspectToken(raw: string, purpose: 'signup' | 'reset') {
    const row = (
      await db.query(
        'SELECT email FROM account_tokens WHERE token_hash=$1 AND purpose=$2 AND expires_at>now()',
        [hashToken(raw), purpose],
      )
    ).rows[0];
    if (!row)
      throw new HttpError(
        400,
        'This link has expired or was already used. Request a new email.',
      );
    return { email: row.email as string };
  }
  async function complete(
    raw: string,
    purpose: 'signup' | 'reset',
    password: string,
  ) {
    const { email } = await inspectToken(raw, purpose),
      passwordHash = await hashPasswordAsync(password);
    return db.transaction(async (sql) => {
      await lockAccountEmail(sql, email);
      const token = (
        await sql.query(
          'SELECT * FROM account_tokens WHERE token_hash=$1 AND purpose=$2 AND expires_at>now() FOR UPDATE',
          [hashToken(raw), purpose],
        )
      ).rows[0];
      if (!token)
        throw new HttpError(
          400,
          'This link has expired or was already used. Request a new email.',
        );
      let owner: string;
      if (purpose === 'signup') {
        owner = randomUUID();
        const inserted = await sql.query(
          'INSERT INTO applicants(id,email,password_hash,email_verified_at) VALUES($1,$2,$3,now()) ON CONFLICT(email) DO NOTHING RETURNING id',
          [owner, email, passwordHash],
        );
        if (!inserted.rows.length)
          throw new HttpError(
            409,
            'An account already exists. Sign in or reset your password.',
          );
      } else {
        const updated = await sql.query(
          'UPDATE applicants SET password_hash=$3,email_verified_at=COALESCE(email_verified_at,now()) WHERE id=$1 AND email=$2 RETURNING id',
          [token.applicant_id, email, passwordHash],
        );
        if (!updated.rows.length)
          throw new HttpError(400, 'This link is no longer valid.');
        owner = updated.rows[0].id;
        await sql.query('DELETE FROM sessions WHERE applicant_id=$1', [owner]);
        await sql.query(
          'UPDATE pairing_tokens SET revoked_at=COALESCE(revoked_at,now()) WHERE applicant_id=$1',
          [owner],
        );
        await sql.query(
          'DELETE FROM application_leases WHERE applicant_id=$1',
          [owner],
        );
        await sql.query('DELETE FROM oauth_attempts WHERE applicant_id=$1', [
          owner,
        ]);
      }
      await sql.query('DELETE FROM account_tokens WHERE email=$1', [email]);
      return { applicantId: owner };
    });
  }
  let draining: Promise<void> | null = null,
    closed = false;
  function drainEmails(): Promise<void> {
    if (!available || closed) return Promise.resolve();
    if (draining) return draining;
    draining = (async () => {
      await db.query(
        "DELETE FROM account_tokens WHERE expires_at<=now() AND created_at<now()-interval '1 hour'",
      );
      for (let n = 0; n < 10 && !closed; n++) {
        const row = await db.transaction(async (sql) => {
          const item = (
            await sql.query(
              `SELECT o.* FROM account_email_outbox o JOIN account_tokens t ON t.token_hash=o.token_hash WHERE t.expires_at>now() AND o.attempts<5 AND ((o.state='pending' AND o.available_at<=now()) OR (o.state='sending' AND o.locked_at<now()-interval '2 minutes')) ORDER BY o.created_at LIMIT 1 FOR UPDATE OF o SKIP LOCKED`,
            )
          ).rows[0];
          if (!item) return null;
          return (
            await sql.query(
              "UPDATE account_email_outbox SET state='sending',attempts=attempts+1,locked_at=now() WHERE id=$1 RETURNING *",
              [item.id],
            )
          ).rows[0];
        });
        if (!row) break;
        try {
          await mailer.send(
            unseal<AccountEmail>(row.payload, `account-email:${row.id}`, key),
            `account-${row.id}`,
          );
          await db.query(
            "UPDATE account_email_outbox SET state='sent' WHERE id=$1",
            [row.id],
          );
        } catch {
          await db.query(
            "UPDATE account_email_outbox SET state='pending',available_at=now()+interval '1 minute' WHERE id=$1",
            [row.id],
          );
          console.warn(
            'Account email delivery deferred; verify the configured sender and provider access',
          );
        }
      }
    })().finally(() => {
      draining = null;
    });
    return draining;
  }
  return {
    available,
    requestEmail,
    inspectToken,
    complete,
    drainEmails,
    async close() {
      closed = true;
      await draining?.catch(() => undefined);
    },
  };
}
export type AccountService = ReturnType<typeof createAccountService>;
