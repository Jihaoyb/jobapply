import type { Database } from '../db.js';
import { configuredOutreachDeps } from '../outreach/deps.js';
import { httpApollo } from '../outreach/apollo.js';
import { hunterClient, manualClient, selectedProvider } from './contacts.js';
import { connection } from './store.js';
import { gmailApiSender, googleConfig, type GoogleConfig } from './google.js';

export async function configuredUserOutreachDeps(
  db: Database,
  owner: string,
  jobId?: string,
  overrides: GoogleConfig = {},
) {
  const config = googleConfig(overrides),
    provider = await selectedProvider(db, owner, jobId);
  const c =
    provider === 'manual'
      ? null
      : await connection<{ apiKey: string }>(
          db,
          owner,
          provider,
          config.encryptionKey,
        );
  const gmail = (
    await db.query(
      "SELECT account_label FROM account_connections WHERE applicant_id=$1 AND provider='gmail'",
      [owner],
    )
  ).rows[0];
  return {
    ...configuredOutreachDeps(db),
    contactProviderId: provider,
    apollo:
      provider === 'manual'
        ? manualClient(db, owner)
        : provider === 'hunter'
          ? hunterClient(c?.secret.apiKey, config.transport)
          : httpApollo(c?.secret.apiKey, config.transport),
    smtp: gmailApiSender(db, owner, gmail?.account_label ?? null, config),
  };
}
