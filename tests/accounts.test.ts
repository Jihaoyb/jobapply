import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { fixture, origin, password } from './helpers.js';
import { localDatabase } from '../scripts/local-db.js';
import { migrate } from '../src/server/db.js';
import { createApp } from '../src/server/app.js';
import { hashPassword, hashToken, verifyPassword } from '../src/server/auth.js';
import { bootstrapPilot } from '../src/server/accounts/bootstrap.js';
import {
  configuredAccountMailer,
  type AccountEmail,
} from '../src/server/accounts/email.js';
import { createAccountService } from '../src/server/accounts/service.js';

const encryptionKey = randomBytes(32).toString('base64');
const newPassword = 'a-new-password-for-testing';
function mailbox() {
  const messages: AccountEmail[] = [];
  return {
    messages,
    configured: true,
    async send(email: AccountEmail) {
      messages.push(email);
    },
    async next(index = 0) {
      for (let n = 0; n < 200 && !messages[index]; n++) await delay(5);
      assert.ok(messages[index], 'Expected a synthetic account email');
      return messages[index];
    },
  };
}
function tokenFrom(email: AccountEmail) {
  const match = email.text.match(
    /#(?:verify-email|reset-password)\/([A-Za-z0-9_-]{43})/,
  );
  assert.ok(match);
  return match[1]!;
}

test('fresh installations start without pilot credentials; optional bootstrap never overwrites a reset password', async () => {
  const db = localDatabase();
  await migrate(db);
  const app = await createApp(db, {
    origin,
    production: false,
    accounts: {
      mailer: {
        configured: false,
        async send() {
          throw Error('No mail');
        },
      },
    },
  });
  try {
    assert.equal(await bootstrapPilot(db, {}), false);
    assert.equal((await app.inject('/healthz')).statusCode, 200);
    assert.deepEqual((await app.inject('/api/auth/providers')).json(), {
      google: false,
      email: false,
    });
    const unavailable = await app.inject({
      method: 'POST',
      url: '/api/auth/signup',
      headers: { origin },
      payload: { email: 'fresh@example.com' },
    });
    assert.equal(unavailable.statusCode, 503);
    const env = {
      PILOT_EMAIL: 'Legacy@example.com',
      PILOT_PASSWORD_HASH: hashPassword(password),
    };
    assert.equal(await bootstrapPilot(db, env), true);
    await db.query('UPDATE applicants SET password_hash=$1 WHERE email=$2', [
      hashPassword(newPassword),
      'legacy@example.com',
    ]);
    assert.equal(await bootstrapPilot(db, env), false);
    assert.ok(
      verifyPassword(
        newPassword,
        (await db.query('SELECT password_hash FROM applicants')).rows[0]
          .password_hash,
      ),
    );
  } finally {
    await app.close();
    await db.close();
  }
});

test('signup verifies mailbox ownership before creating a password, isolates the account, and consumes the link once', async () => {
  const mail = mailbox(),
    f = await fixture({ accounts: { encryptionKey, mailer: mail } });
  const post = (
    url: string,
    payload: unknown,
    headers: Record<string, string> = { origin },
  ) =>
    f.app.inject({ method: 'POST', url, headers, payload: payload as object });
  try {
    assert.equal(
      (await post('/api/auth/signup', { email: 'new@example.com' }, {}))
        .statusCode,
      403,
    );
    const request = await post('/api/auth/signup', {
      email: '  New@example.com  ',
      password: 'attacker-chosen-password',
    });
    assert.equal(request.statusCode, 202, request.body);
    assert.equal(
      (
        await f.db.query(
          "SELECT id FROM applicants WHERE email='new@example.com'",
        )
      ).rows.length,
      0,
    );
    const message = await mail.next(),
      token = tokenFrom(message);
    assert.equal(message.to, 'new@example.com');
    assert.ok(message.text.includes(origin + '/#verify-email/'));
    const stored = JSON.stringify(
      (await f.db.query('SELECT * FROM account_email_outbox')).rows,
    );
    assert.ok(!stored.includes(token));
    assert.ok(!stored.includes(message.to));
    assert.equal(
      (await post('/api/auth/token', { token, purpose: 'reset' })).statusCode,
      400,
    );
    assert.deepEqual(
      (await post('/api/auth/token', { token, purpose: 'signup' })).json(),
      { email: 'new@example.com' },
    );
    assert.equal(
      (await post('/api/auth/verify-email', { token, password: 'short' }))
        .statusCode,
      400,
    );
    const [a, b] = await Promise.all([
      post('/api/auth/verify-email', { token, password: newPassword }),
      post('/api/auth/verify-email', { token, password: newPassword }),
    ]);
    assert.deepEqual([a.statusCode, b.statusCode].sort(), [200, 400]);
    const created = a.statusCode === 200 ? a : b;
    assert.notEqual(created.json().applicantId, f.alice);
    assert.ok(created.cookies[0].httpOnly);
    assert.equal(created.cookies[0].sameSite, 'Strict');
    const cookie = `${created.cookies[0].name}=${created.cookies[0].value}`;
    assert.equal(
      (await f.app.inject({ url: '/api/jobs', headers: { cookie } })).json()
        .jobs.length,
      0,
    );
    assert.equal(
      (await f.db.query('SELECT count(*)::int AS n FROM account_tokens'))
        .rows[0].n,
      0,
    );
    const existing = await post('/api/auth/signup', {
      email: 'alice@example.com',
    });
    assert.equal(existing.body, request.body);
    assert.equal(mail.messages.length, 1);
    const login = await post('/api/login', {
      email: 'new@example.com',
      password: newPassword,
    });
    assert.equal(login.statusCode, 200);
    assert.equal(
      (
        await post('/api/login', {
          email: 'new@example.com',
          password: 'attacker-chosen-password',
        })
      ).statusCode,
      401,
    );
  } finally {
    await f.close();
  }
});

test('password recovery has a generic response, expires links, revokes sessions and paired devices, and cannot be replayed', async () => {
  const mail = mailbox(),
    f = await fixture({ accounts: { encryptionKey, mailer: mail } });
  const post = (url: string, payload: object, cookie?: string) =>
    f.app.inject({
      method: 'POST',
      url,
      headers: { origin, ...(cookie ? { cookie } : {}) },
      payload,
    });
  try {
    const pair = await post('/api/pairings', { label: 'Old laptop' }, f.cookie);
    const unknown = await post('/api/auth/forgot-password', {
      email: 'absent@example.com',
    });
    const known = await post('/api/auth/forgot-password', {
      email: 'alice@example.com',
    });
    assert.equal(known.statusCode, 202);
    assert.equal(known.body, unknown.body);
    const token = tokenFrom(await mail.next());
    assert.equal(
      (await post('/api/auth/verify-email', { token, password: newPassword }))
        .statusCode,
      400,
    );
    const reset = await post(
      '/api/auth/reset-password',
      { token, password: newPassword },
      f.cookie,
    );
    assert.equal(reset.statusCode, 200, reset.body);
    assert.equal(
      (await f.app.inject({ url: '/api/me', headers: { cookie: f.cookie } }))
        .statusCode,
      401,
    );
    assert.equal(
      (
        await f.app.inject({
          url: `/api/extension/${f.alice}/pairing`,
          headers: { authorization: `Bearer ${pair.json().token}` },
        })
      ).statusCode,
      401,
    );
    assert.equal(
      (await post('/api/login', { email: 'alice@example.com', password }))
        .statusCode,
      401,
    );
    assert.equal(
      (
        await post('/api/login', {
          email: 'alice@example.com',
          password: newPassword,
        })
      ).statusCode,
      200,
    );
    assert.equal(
      (await post('/api/auth/reset-password', { token, password })).statusCode,
      400,
    );
    assert.equal(
      (
        await f.app.inject({
          url: '/api/me',
          headers: { cookie: await f.login('bob@example.com') },
        })
      ).statusCode,
      200,
    );
    await post('/api/auth/forgot-password', { email: 'alice@example.com' });
    const expired = tokenFrom(await mail.next(1));
    await f.db.query(
      "UPDATE account_tokens SET expires_at=now()-interval '1 second' WHERE token_hash=$1",
      [hashToken(expired)],
    );
    assert.equal(
      (await post('/api/auth/token', { token: expired, purpose: 'reset' }))
        .statusCode,
      400,
    );
    assert.equal(
      (await post('/api/auth/reset-password', { token: expired, password }))
        .statusCode,
      400,
    );
  } finally {
    await f.close();
  }
});

test('email requests are durably queued, throttled, encrypted and retried with the same idempotency key', async () => {
  const db = localDatabase();
  await migrate(db);
  let attempts = 0;
  const keys: string[] = [];
  const service = createAccountService(db, origin, {
    encryptionKey,
    mailer: {
      configured: true,
      async send(_email, key) {
        keys.push(key);
        if (++attempts === 1) throw Error('synthetic outage');
      },
    },
  });
  try {
    await Promise.all([
      service.requestEmail('queued@example.com', 'signup'),
      service.requestEmail('queued@example.com', 'signup'),
    ]);
    assert.equal(
      (await db.query('SELECT count(*)::int AS n FROM account_tokens')).rows[0]
        .n,
      1,
    );
    await service.drainEmails();
    assert.equal(
      (await db.query('SELECT state FROM account_email_outbox')).rows[0].state,
      'pending',
    );
    await db.query('UPDATE account_email_outbox SET available_at=now()');
    await service.drainEmails();
    assert.equal(attempts, 2);
    assert.equal(keys[0], keys[1]);
    assert.equal(
      (await db.query('SELECT state FROM account_email_outbox')).rows[0].state,
      'sent',
    );
    // An expired credential still counts towards the per-address hourly limit.
    await db.query(
      "UPDATE account_tokens SET created_at=now()-interval '2 minutes',expires_at=now()-interval '1 minute'",
    );
    for (let n = 0; n < 4; n++) {
      await service.requestEmail('queued@example.com', 'signup');
      await db.query(
        "UPDATE account_tokens SET created_at=now()-interval '2 minutes'",
      );
    }
    await service.requestEmail('queued@example.com', 'signup');
    assert.equal(
      (await db.query('SELECT count(*)::int AS n FROM account_tokens')).rows[0]
        .n,
      5,
    );
  } finally {
    await service.close();
    await db.close();
  }
});

test('Resend sends plain-text account links over HTTPS with an idempotency key and never exposes provider errors', async () => {
  let fail = false;
  const mailer = configuredAccountMailer(
    (async (url, options) => {
      assert.equal(String(url), 'https://api.resend.com/emails');
      const headers = new Headers(options?.headers);
      assert.equal(headers.get('authorization'), 'Bearer synthetic-key');
      assert.equal(headers.get('idempotency-key'), 'account-synthetic');
      assert.deepEqual(JSON.parse(String(options?.body)), {
        from: 'Jobapply <accounts@example.com>',
        to: ['new@example.com'],
        subject: 'Verify',
        text: 'Synthetic link',
      });
      return fail
        ? Response.json({ error: 'private-provider-details' }, { status: 403 })
        : Response.json({ id: 'mail-1' });
    }) as typeof fetch,
    {
      RESEND_API_KEY: 'synthetic-key',
      AUTH_EMAIL_FROM: 'Jobapply <accounts@example.com>',
    },
  );
  const message = {
    to: 'new@example.com',
    subject: 'Verify',
    text: 'Synthetic link',
  };
  await mailer.send(message, 'account-synthetic');
  fail = true;
  await assert.rejects(mailer.send(message, 'account-synthetic'), {
    message: 'Account email delivery was refused',
  });
});

test('Google-only accounts can set a password through recovery before unlinking Google', async () => {
  const mail = mailbox(),
    f = await fixture({ accounts: { encryptionKey, mailer: mail } });
  try {
    await f.db.query('UPDATE applicants SET password_hash=NULL WHERE id=$1', [
      f.alice,
    ]);
    await f.db.query(
      'INSERT INTO google_identities(subject,applicant_id,email) VALUES($1,$2,$3)',
      ['google-only', f.alice, 'alice@example.com'],
    );
    await f.app.inject({
      method: 'POST',
      url: '/api/auth/forgot-password',
      headers: { origin },
      payload: { email: 'alice@example.com' },
    });
    const token = tokenFrom(await mail.next());
    const reset = await f.app.inject({
      method: 'POST',
      url: '/api/auth/reset-password',
      headers: { origin },
      payload: { token, password: newPassword },
    });
    assert.equal(reset.statusCode, 200, reset.body);
    const login = await f.app.inject({
      method: 'POST',
      url: '/api/login',
      headers: { origin },
      payload: { email: 'alice@example.com', password: newPassword },
    });
    assert.equal(login.statusCode, 200);
    const cookie = `${login.cookies[0].name}=${login.cookies[0].value}`;
    assert.equal(
      (
        await f.app.inject({
          method: 'DELETE',
          url: '/api/integrations/google-sign-in',
          headers: { origin, cookie },
        })
      ).statusCode,
      200,
    );
    assert.equal(
      (
        await f.db.query(
          'SELECT * FROM google_identities WHERE applicant_id=$1',
          [f.alice],
        )
      ).rows.length,
      0,
    );
  } finally {
    await f.close();
  }
});
