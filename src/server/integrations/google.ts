import { createHash, createPublicKey, verify } from 'node:crypto';
import { z } from 'zod';
import { HttpError } from '../ledger.js';
import type { Database } from '../db.js';
import { opaqueToken } from '../auth.js';
import { connection } from './store.js';
import { seal } from './secrets.js';
import {
  SmtpNotConfiguredError,
  SmtpRejectedError,
  SmtpTimeoutError,
  formatMessage,
  type SmtpSender,
} from '../outreach/smtp.js';

export const GMAIL_SEND = 'https://www.googleapis.com/auth/gmail.send';
export interface GoogleConfig {
  clientId?: string;
  clientSecret?: string;
  encryptionKey?: string;
  transport?: typeof fetch;
}
export function googleConfig(overrides: GoogleConfig = {}): GoogleConfig {
  return {
    clientId: process.env.GOOGLE_CLIENT_ID,
    clientSecret: process.env.GOOGLE_CLIENT_SECRET,
    encryptionKey: process.env.INTEGRATIONS_ENCRYPTION_KEY,
    ...overrides,
  };
}
export const pkce = (verifier: string) =>
  createHash('sha256').update(verifier).digest('base64url');
export function googleAuthorize(
  config: GoogleConfig,
  redirect: string,
  state: string,
  verifier: string,
  nonce: string,
  gmail: boolean,
) {
  if (!config.clientId || !config.clientSecret)
    throw new HttpError(
      503,
      'Google connections are not configured by the server administrator',
    );
  const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  url.search = new URLSearchParams({
    client_id: config.clientId,
    redirect_uri: redirect,
    response_type: 'code',
    scope: `openid email${gmail ? ` ${GMAIL_SEND}` : ''}`,
    state,
    nonce,
    code_challenge: pkce(verifier),
    code_challenge_method: 'S256',
    ...(gmail
      ? { access_type: 'offline', prompt: 'consent select_account' }
      : { prompt: 'select_account' }),
  }).toString();
  return url.href;
}
async function googlePost(
  config: GoogleConfig,
  params: Record<string, string>,
) {
  let response: Response;
  try {
    response = await (config.transport ?? fetch)(
      'https://oauth2.googleapis.com/token',
      {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(20000),
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          ...params,
          client_id: config.clientId!,
          client_secret: config.clientSecret!,
        }),
      },
    );
  } catch {
    throw new HttpError(
      503,
      'Google authorization is unavailable; reconnect your account',
    );
  }
  if (!response.ok)
    throw new HttpError(
      400,
      'Google authorization expired or was declined; reconnect your account',
    );
  return z
    .object({
      access_token: z.string().min(1),
      expires_in: z.number().positive(),
      refresh_token: z.string().optional(),
      id_token: z.string().optional(),
      scope: z.string().optional(),
    })
    .parse(await response.json());
}
export const exchangeGoogleCode = (
  config: GoogleConfig,
  code: string,
  verifier: string,
  redirect: string,
) =>
  googlePost(config, {
    code,
    code_verifier: verifier,
    redirect_uri: redirect,
    grant_type: 'authorization_code',
  });
export async function verifyGoogleIdentity(
  config: GoogleConfig,
  idToken: string | undefined,
  nonce: string,
) {
  if (!idToken) throw new HttpError(400, 'Google did not return an identity');
  try {
    const [header, body, signature, ...extra] = idToken.split('.');
    if (extra.length || !header || !body || !signature) throw new Error();
    const h = JSON.parse(Buffer.from(header, 'base64url').toString()),
      p = JSON.parse(Buffer.from(body, 'base64url').toString());
    if (h.alg !== 'RS256' || typeof h.kid !== 'string') throw new Error();
    const response = await (config.transport ?? fetch)(
      'https://www.googleapis.com/oauth2/v3/certs',
      { redirect: 'error', signal: AbortSignal.timeout(20000) },
    );
    if (!response.ok) throw new Error();
    const jwks = (await response.json()) as {
      keys: ({ kid: string } & JsonWebKey)[];
    };
    const jwk = jwks.keys.find((k) => k.kid === h.kid && k.kty === 'RSA');
    if (!jwk) throw new Error();
    const key = createPublicKey({
      key: jwk as unknown as import('node:crypto').JsonWebKey,
      format: 'jwk',
    });
    if (
      !verify(
        'RSA-SHA256',
        Buffer.from(`${header}.${body}`),
        key,
        Buffer.from(signature, 'base64url'),
      )
    )
      throw new Error();
    const now = Date.now() / 1000;
    if (
      !['https://accounts.google.com', 'accounts.google.com'].includes(p.iss) ||
      p.aud !== config.clientId ||
      (p.azp && p.azp !== config.clientId) ||
      !Number.isFinite(p.exp) ||
      p.exp <= now ||
      !Number.isFinite(p.iat) ||
      p.iat > now + 60 ||
      p.nonce !== nonce ||
      p.email_verified !== true ||
      !p.sub
    )
      throw new Error();
    return {
      subject: z.string().min(1).max(255).parse(p.sub),
      email: z.email().max(320).parse(p.email).toLowerCase(),
    };
  } catch {
    throw new HttpError(400, 'Google identity could not be verified');
  }
}
export interface GmailTokens {
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
  subject: string;
}
const refreshing = new Map<string, Promise<GmailTokens>>();
export async function gmailAccess(
  db: Database,
  owner: string,
  config: GoogleConfig,
): Promise<{ email: string; token: string }> {
  const c = await connection<GmailTokens>(
    db,
    owner,
    'gmail',
    config.encryptionKey,
  );
  if (!c) throw new SmtpNotConfiguredError();
  if (c.secret.expiresAt > Date.now() + 60000)
    return { email: c.label, token: c.secret.accessToken };
  const key = `${owner}:${c.secret.refreshToken}`;
  let task = refreshing.get(key);
  if (!task) {
    task = (async () => {
      const t = await googlePost(config, {
        refresh_token: c.secret.refreshToken,
        grant_type: 'refresh_token',
      });
      const tokens = {
        ...c.secret,
        accessToken: t.access_token,
        refreshToken: t.refresh_token ?? c.secret.refreshToken,
        expiresAt: Date.now() + t.expires_in * 1000,
      };
      // A disconnect or reconnect during refresh must never resurrect the old account.
      const saved = await db.query(
        "UPDATE account_connections SET secret=$3,updated_at=now() WHERE applicant_id=$1 AND provider='gmail' AND secret=$2 RETURNING applicant_id",
        [
          owner,
          c.ciphertext,
          seal(tokens, `${owner}:gmail`, config.encryptionKey),
        ],
      );
      if (!saved.rows.length) throw new SmtpNotConfiguredError();
      return tokens;
    })();
    refreshing.set(key, task);
    task.finally(() => refreshing.delete(key)).catch(() => undefined);
  }
  return { email: c.label, token: (await task).accessToken };
}
export function gmailApiSender(
  db: Database,
  owner: string,
  email: string | null,
  config: GoogleConfig,
): SmtpSender {
  return {
    configured: !!email,
    from: email,
    async verify() {
      try {
        await gmailAccess(db, owner, config);
        return {
          ok: true,
          checks: [
            {
              name: 'Gmail connection',
              ok: true,
              detail: `Connected as ${email}. No email sent.`,
            },
          ],
        };
      } catch {
        return {
          ok: false,
          checks: [
            {
              name: 'Gmail connection',
              ok: false,
              detail: 'Connect Gmail again in Settings.',
            },
          ],
        };
      }
    },
    async send(message) {
      const access = await gmailAccess(db, owner, config),
        messageId = `<${opaqueToken()}@jobapply.local>`;
      const raw = Buffer.from(
        formatMessage(access.email, message, messageId),
      ).toString('base64url');
      let response: Response;
      try {
        response = await (config.transport ?? fetch)(
          'https://gmail.googleapis.com/gmail/v1/users/me/messages/send',
          {
            method: 'POST',
            redirect: 'error',
            signal: AbortSignal.timeout(30000),
            headers: {
              Authorization: `Bearer ${access.token}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({ raw }),
          },
        );
      } catch {
        throw new SmtpTimeoutError('Gmail send outcome is unknown');
      }
      // 5xx may follow acceptance. Hold for reconciliation instead of retrying automatically.
      if (response.status >= 500)
        throw new SmtpTimeoutError('Gmail send outcome is unknown');
      if (!response.ok)
        throw new SmtpRejectedError(
          'Gmail refused the send; check your connection and sending limits',
          response.status,
        );
      try {
        const sent = z
          .object({ id: z.string().min(1) })
          .parse(await response.json());
        return { messageId: sent.id, response: 'Gmail API accepted' };
      } catch {
        throw new SmtpTimeoutError('Gmail response could not be recorded');
      }
    },
  };
}
