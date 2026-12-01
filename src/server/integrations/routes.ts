import { randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Database, Sql } from '../db.js';
import { hashToken, opaqueToken } from '../auth.js';
import { HttpError } from '../ledger.js';
import { id } from '../../shared/contracts.js';
import { httpApollo } from '../outreach/apollo.js';
import { isEmployerDomain, normalizeDomain } from '../outreach/domain.js';
import { hunterClient, safeLinkedin } from './contacts.js';
import { connection, saveConnection } from './store.js';
import { encryptionReady, seal, unseal } from './secrets.js';
import {
  exchangeGoogleCode,
  GMAIL_SEND,
  googleAuthorize,
  googleConfig,
  verifyGoogleIdentity,
  type GmailTokens,
  type GoogleConfig,
} from './google.js';
import { configuredUserOutreachDeps } from './runtime.js';
import { googleAccount } from '../accounts/google.js';
import { issueSession } from '../accounts/session.js';

export interface IntegrationConfig extends GoogleConfig {
  origin: string;
  production: boolean;
  emailAvailable?: () => boolean;
}
type Owner = (req: FastifyRequest, mutation?: boolean) => Promise<string>;
export async function registerIntegrationRoutes(
  app: FastifyInstance,
  db: Database,
  owner: Owner,
  input: IntegrationConfig,
) {
  const config = { ...input, ...googleConfig(input) },
    redirect = `${config.origin}/api/oauth/google/callback`;
  const ready = () =>
    !!config.clientId &&
    !!config.clientSecret &&
    encryptionReady(config.encryptionKey);
  const sessionName = config.production ? '__Host-jobapply' : 'jobapply';
  app.get('/api/auth/providers', async () => ({
    google: ready(),
    email: config.emailAvailable?.() ?? false,
  }));
  app.get('/api/integrations', async (req) => {
    const applicantId = await owner(req);
    const [settings, connections, identities] = await Promise.all([
      db.query(
        'SELECT contact_provider FROM integration_settings WHERE applicant_id=$1',
        [applicantId],
      ),
      db.query(
        'SELECT provider,account_label,verified_at FROM account_connections WHERE applicant_id=$1',
        [applicantId],
      ),
      db.query('SELECT email FROM google_identities WHERE applicant_id=$1', [
        applicantId,
      ]),
    ]);
    return {
      contactProvider: settings.rows[0]?.contact_provider ?? 'manual',
      connections: connections.rows.map((r) => ({
        provider: r.provider,
        label: r.account_label,
        verifiedAt: r.verified_at,
      })),
      googleSignIn: identities.rows[0]?.email ?? null,
      googleAvailable: ready(),
      apiConnectionsAvailable: encryptionReady(config.encryptionKey),
    };
  });
  app.put('/api/integrations/provider', async (req) => {
    const applicantId = await owner(req, true),
      { provider } = z
        .object({ provider: z.enum(['manual', 'apollo', 'hunter']) })
        .parse(req.body);
    if (
      provider !== 'manual' &&
      !(
        await db.query(
          'SELECT 1 FROM account_connections WHERE applicant_id=$1 AND provider=$2',
          [applicantId, provider],
        )
      ).rows.length
    )
      throw new HttpError(409, 'Connect this provider before selecting it');
    await db.query(
      `INSERT INTO integration_settings(applicant_id,contact_provider) VALUES($1,$2) ON CONFLICT(applicant_id) DO UPDATE SET contact_provider=$2,updated_at=now()`,
      [applicantId, provider],
    );
    return { saved: true, provider };
  });
  app.post('/api/integrations/:provider/connect', async (req) => {
    const applicantId = await owner(req, true),
      provider = z
        .enum(['apollo', 'hunter'])
        .parse((req.params as { provider: string }).provider);
    const body = z
      .object({
        apiKey: z.string().trim().min(8).max(2000),
        label: z.string().trim().min(1).max(200),
      })
      .parse(req.body);
    if (!encryptionReady(config.encryptionKey))
      throw new HttpError(
        503,
        'Account connections are not available on this server yet',
      );
    const report = await (
      provider === 'apollo'
        ? httpApollo(body.apiKey, config.transport)
        : hunterClient(body.apiKey, config.transport)
    ).verify();
    if (!report.ok) return { connected: false, report };
    await saveConnection(
      db,
      applicantId,
      provider,
      body.label,
      { apiKey: body.apiKey },
      config.encryptionKey,
    );
    return { connected: true, report };
  });
  app.post('/api/integrations/:provider/verify', async (req) => {
    const applicantId = await owner(req, true),
      provider = z
        .enum(['gmail', 'apollo', 'hunter'])
        .parse((req.params as { provider: string }).provider);
    const deps = await configuredUserOutreachDeps(
      db,
      applicantId,
      undefined,
      config,
    );
    const c =
      provider === 'gmail'
        ? null
        : await connection<{ apiKey: string }>(
            db,
            applicantId,
            provider,
            config.encryptionKey,
          );
    const report =
      provider === 'gmail'
        ? await deps.smtp.verify()
        : await (
            provider === 'apollo'
              ? httpApollo(c?.secret.apiKey, config.transport)
              : hunterClient(c?.secret.apiKey, config.transport)
          ).verify();
    if (report.ok)
      await db.query(
        'UPDATE account_connections SET verified_at=now() WHERE applicant_id=$1 AND provider=$2',
        [applicantId, provider],
      );
    return report;
  });
  app.delete('/api/integrations/:provider', async (req) => {
    let unreadable = false;
    const applicantId = await owner(req, true),
      provider = z
        .enum(['gmail', 'apollo', 'hunter'])
        .parse((req.params as { provider: string }).provider);
    const c =
      provider === 'gmail'
        ? await connection<GmailTokens>(
            db,
            applicantId,
            provider,
            config.encryptionKey,
          ).catch(() => {
            unreadable = true;
            return null;
          })
        : null;
    await db.transaction(async (sql) => {
      await sql.query(
        'DELETE FROM account_connections WHERE applicant_id=$1 AND provider=$2',
        [applicantId, provider],
      );
      await sql.query(
        "UPDATE integration_settings SET contact_provider='manual',updated_at=now() WHERE applicant_id=$1 AND contact_provider=$2",
        [applicantId, provider],
      );
      await sql.query(
        'DELETE FROM oauth_attempts WHERE applicant_id=$1 AND purpose=$2',
        [applicantId, provider],
      );
    });
    let revoked = !c && !unreadable;
    if (c)
      try {
        revoked = (
          await (config.transport ?? fetch)(
            'https://oauth2.googleapis.com/revoke',
            {
              method: 'POST',
              signal: AbortSignal.timeout(10000),
              redirect: 'error',
              headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
              body: new URLSearchParams({ token: c.secret.refreshToken }),
            },
          )
        ).ok;
      } catch {}
    return { disconnected: true, revoked };
  });
  app.delete('/api/integrations/google-sign-in', async (req) => {
    const applicantId = await owner(req, true);
    await db.transaction(async (sql) => {
      const account = (
        await sql.query(
          'SELECT password_hash FROM applicants WHERE id=$1 FOR UPDATE',
          [applicantId],
        )
      ).rows[0];
      if (!account?.password_hash)
        throw new HttpError(
          409,
          'Set a password with Forgot password before disconnecting Google sign-in.',
        );
      await sql.query('DELETE FROM google_identities WHERE applicant_id=$1', [
        applicantId,
      ]);
      await sql.query(
        "DELETE FROM oauth_attempts WHERE applicant_id=$1 AND purpose='link'",
        [applicantId],
      );
    });
    return { disconnected: true };
  });
  const manualInput = z.object({
    domain: z.string().trim().max(255),
    name: z.string().trim().min(1).max(200),
    title: z.string().trim().min(1).max(300),
    email: z.union([z.email().max(320), z.literal('')]).default(''),
    linkedinUrl: z.union([z.url().max(2000), z.literal('')]).default(''),
  });
  app.get('/api/integrations/contacts', async (req) => ({
    contacts: (
      await db.query(
        'SELECT id,domain,name,title,email,linkedin_url AS "linkedinUrl" FROM manual_contacts WHERE applicant_id=$1 ORDER BY created_at DESC LIMIT 200',
        [await owner(req)],
      )
    ).rows,
  }));
  app.post('/api/integrations/contacts', async (req) => {
    const applicantId = await owner(req, true),
      body = manualInput.parse(req.body),
      domain = normalizeDomain(body.domain);
    if (!domain || !isEmployerDomain(domain))
      throw new HttpError(400, 'Enter the employer company domain');
    if (body.email && !body.email.toLowerCase().endsWith(`@${domain}`))
      throw new HttpError(400, 'Use a business email on the employer domain');
    if (body.linkedinUrl && !safeLinkedin(body.linkedinUrl))
      throw new HttpError(400, 'Use a LinkedIn profile URL');
    const contactId = randomUUID();
    await db.query(
      'INSERT INTO manual_contacts(id,applicant_id,domain,name,title,email,linkedin_url) VALUES($1,$2,$3,$4,$5,$6,$7)',
      [
        contactId,
        applicantId,
        domain,
        body.name,
        body.title,
        body.email || null,
        body.linkedinUrl || null,
      ],
    );
    // Empty manual searches can be retried after the applicant adds contacts.
    await db.query(
      `DELETE FROM outreach_shortlists s WHERE s.applicant_id=$1 AND s.provider='manual' AND s.domain=$2 AND NOT EXISTS(SELECT 1 FROM outreach_candidates c WHERE c.shortlist_id=s.id) AND NOT EXISTS(SELECT 1 FROM outreach_reviews r WHERE r.shortlist_id=s.id)`,
      [applicantId, domain],
    );
    return { id: contactId };
  });
  app.delete('/api/integrations/contacts/:id', async (req) => {
    const applicantId = await owner(req, true);
    await db.query(
      'DELETE FROM manual_contacts WHERE applicant_id=$1 AND id=$2',
      [applicantId, id.parse((req.params as { id: string }).id)],
    );
    return { deleted: true };
  });
  async function start(
    req: FastifyRequest,
    reply: FastifyReply,
    purpose: 'gmail' | 'login' | 'link',
  ) {
    let applicantId: string | null = null;
    if (purpose !== 'login') applicantId = await owner(req, true);
    else if (req.headers.origin !== config.origin)
      throw new HttpError(403, 'Dashboard origin required');
    if (!ready())
      throw new HttpError(
        503,
        'Google connections are not available on this server yet',
      );
    const state = opaqueToken(),
      browser = opaqueToken(),
      verifier = opaqueToken(),
      nonce = opaqueToken();
    await db.query('DELETE FROM oauth_attempts WHERE expires_at<=now()');
    await db.query(
      `INSERT INTO oauth_attempts(state_hash,browser_hash,purpose,applicant_id,session_hash,verifier,nonce,expires_at) VALUES($1,$2,$3,$4,$5,$6,$7,now()+interval '10 minutes')`,
      [
        hashToken(state),
        hashToken(browser),
        purpose,
        applicantId,
        applicantId ? hashToken(req.cookies[sessionName]!) : null,
        seal(verifier, `oauth:${hashToken(state)}`, config.encryptionKey),
        nonce,
      ],
    );
    reply.setCookie(`jobapply-oauth-${state.slice(0, 12)}`, browser, {
      httpOnly: true,
      secure: config.production,
      sameSite: 'lax',
      path: '/api/oauth/google/callback',
      maxAge: 600,
    });
    return {
      url: googleAuthorize(
        config,
        redirect,
        state,
        verifier,
        nonce,
        purpose === 'gmail',
      ),
    };
  }
  for (const purpose of ['gmail', 'login', 'link'] as const)
    app.post(
      `/api/oauth/google/${purpose}`,
      { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } },
      async (req, reply) => start(req, reply, purpose),
    );
  async function lockConnectionOwner(
    sql: Sql,
    attempt: { applicant_id: string; session_hash: string },
  ) {
    await sql.query('SELECT id FROM applicants WHERE id=$1 FOR UPDATE', [
      attempt.applicant_id,
    ]);
    if (
      !(
        await sql.query(
          'SELECT 1 FROM sessions WHERE token_hash=$1 AND applicant_id=$2 AND expires_at>now()',
          [attempt.session_hash, attempt.applicant_id],
        )
      ).rows.length
    )
      throw new HttpError(401, 'Sign in again before connecting an account');
  }
  app.get(
    '/api/oauth/google/callback',
    { logLevel: 'silent' },
    async (req, reply) => {
      const query = z
        .object({
          state: z.string().min(20).max(200),
          code: z.string().max(4000).optional(),
          error: z.string().max(200).optional(),
        })
        .parse(req.query);
      const cookieName = `jobapply-oauth-${query.state.slice(0, 12)}`;
      const browser = req.cookies[cookieName];
      if (!browser)
        throw new HttpError(
          400,
          'This connection attempt belongs to another browser or has expired',
        );
      const attempt = (
        await db.query<{
          applicant_id: string;
          session_hash: string;
          purpose: 'login' | 'link' | 'gmail';
          verifier: string;
          nonce: string;
        }>(
          'DELETE FROM oauth_attempts WHERE state_hash=$1 AND browser_hash=$2 AND expires_at>now() RETURNING *',
          [hashToken(query.state), hashToken(browser)],
        )
      ).rows[0];
      reply.clearCookie(cookieName, {
        secure: config.production,
        httpOnly: true,
        sameSite: 'lax',
        path: '/api/oauth/google/callback',
      });
      if (!attempt)
        throw new HttpError(
          400,
          'This connection attempt has expired or was already used',
        );
      const target = attempt.purpose === 'login' ? '#queue' : '#setup';
      if (query.error || !query.code)
        return reply.redirect(
          `${config.origin}/?connection=cancelled${target}`,
        );
      if (
        attempt.applicant_id &&
        !(
          await db.query(
            'SELECT 1 FROM sessions WHERE token_hash=$1 AND applicant_id=$2 AND expires_at>now()',
            [attempt.session_hash, attempt.applicant_id],
          )
        ).rows.length
      )
        throw new HttpError(401, 'Sign in again before connecting an account');
      const verifier = unseal<string>(
        attempt.verifier,
        `oauth:${hashToken(query.state)}`,
        config.encryptionKey,
      );
      const tokens = await exchangeGoogleCode(
          config,
          query.code,
          verifier,
          redirect,
        ),
        identity = await verifyGoogleIdentity(
          config,
          tokens.id_token,
          attempt.nonce,
        );
      if (attempt.purpose === 'gmail') {
        if (!tokens.scope?.split(' ').includes(GMAIL_SEND))
          throw new HttpError(400, 'Gmail sending permission was not granted');
        const previous = tokens.refresh_token
          ? null
          : await connection<GmailTokens>(
              db,
              attempt.applicant_id,
              'gmail',
              config.encryptionKey,
            ).catch(() => null);
        const refreshToken =
          tokens.refresh_token ??
          (previous?.secret.subject === identity.subject
            ? previous.secret.refreshToken
            : undefined);
        if (!refreshToken)
          throw new HttpError(
            400,
            'Google did not grant offline access; reconnect and grant sending permission',
          );
        await db.transaction(async (sql) => {
          await lockConnectionOwner(sql, attempt);
          await saveConnection(
            sql,
            attempt.applicant_id,
            'gmail',
            identity.email,
            {
              accessToken: tokens.access_token,
              refreshToken,
              expiresAt: Date.now() + tokens.expires_in * 1000,
              subject: identity.subject,
            },
            config.encryptionKey,
          );
        });
      } else if (attempt.purpose === 'link') {
        const existing = (
          await db.query(
            'SELECT applicant_id FROM google_identities WHERE subject=$1',
            [identity.subject],
          )
        ).rows[0];
        if (existing && existing.applicant_id !== attempt.applicant_id)
          throw new HttpError(
            409,
            'This Google account is already linked to another ledger',
          );
        await db.transaction(async (sql) => {
          await lockConnectionOwner(sql, attempt);
          await sql.query(
            'DELETE FROM google_identities WHERE applicant_id=$1',
            [attempt.applicant_id],
          );
          await sql.query(
            'INSERT INTO google_identities(subject,applicant_id,email) VALUES($1,$2,$3)',
            [identity.subject, attempt.applicant_id, identity.email],
          );
        });
      } else {
        const applicantId = await googleAccount(db, identity);
        if (!applicantId)
          return reply.redirect(
            `${config.origin}/?connection=link-required#queue`,
          );
        await issueSession(db, req, reply, applicantId, config.production);
      }
      return reply.redirect(`${config.origin}/?connection=connected${target}`);
    },
  );
}
