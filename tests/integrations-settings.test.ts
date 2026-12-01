import test from 'node:test';
import assert from 'node:assert/strict';
import {
  generateKeyPairSync,
  randomBytes,
  sign,
  randomUUID,
} from 'node:crypto';
import { fixture, origin } from './helpers.js';
import {
  GMAIL_SEND,
  gmailApiSender,
  verifyGoogleIdentity,
} from '../src/server/integrations/google.js';
import {
  connection,
  saveConnection,
} from '../src/server/integrations/store.js';
import { seal, unseal } from '../src/server/integrations/secrets.js';
import { configuredUserOutreachDeps } from '../src/server/integrations/runtime.js';
import { hunterClient } from '../src/server/integrations/contacts.js';
import { SmtpTimeoutError } from '../src/server/outreach/smtp.js';
import { capture } from './fixtures/identity/helpers.js';
import { hashToken } from '../src/server/auth.js';

const encryptionKey = randomBytes(32).toString('base64');
const { privateKey, publicKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
});
const jwk = {
  ...publicKey.export({ format: 'jwk' }),
  kid: 'google-test',
  alg: 'RS256',
  use: 'sig',
};
function token(nonce: string, overrides: Record<string, unknown> = {}) {
  const head = Buffer.from(
      JSON.stringify({ alg: 'RS256', kid: 'google-test' }),
    ).toString('base64url'),
    body = Buffer.from(
      JSON.stringify({
        iss: 'https://accounts.google.com',
        aud: 'test-client',
        sub: 'google-alice',
        email: 'alice@gmail.com',
        email_verified: true,
        iat: Math.floor(Date.now() / 1000),
        exp: Math.floor(Date.now() / 1000) + 3600,
        nonce,
        ...overrides,
      }),
    ).toString('base64url');
  return `${head}.${body}.${sign('RSA-SHA256', Buffer.from(`${head}.${body}`), privateKey).toString('base64url')}`;
}
async function setup(
  googleEmail = 'alice@gmail.com',
  beforeExchange?: () => Promise<void>,
) {
  let nonce = '',
    sends = 0,
    refreshes = 0,
    sendStatus = 200;
  const requests: { url: string; options?: RequestInit }[] = [];
  const transport = (async (
    url: string | URL | Request,
    options?: RequestInit,
  ) => {
    const u = String(url);
    requests.push({ url: u, options });
    if (u === 'https://www.googleapis.com/oauth2/v3/certs')
      return Response.json({ keys: [jwk] });
    if (u === 'https://oauth2.googleapis.com/token') {
      const params = new URLSearchParams(String(options?.body));
      if (params.get('grant_type') === 'refresh_token') refreshes++;
      else await beforeExchange?.();
      return Response.json({
        access_token: 'access-token-private',
        expires_in: 3600,
        refresh_token: 'refresh-token-private',
        scope: `openid email ${GMAIL_SEND}`,
        id_token: token(nonce, { email: googleEmail }),
      });
    }
    if (u === 'https://oauth2.googleapis.com/revoke')
      return new Response(null, { status: 200 });
    if (u === 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send') {
      sends++;
      return Response.json({ id: 'gmail-message-1' }, { status: sendStatus });
    }
    if (u.startsWith('https://api.hunter.io/v2/account'))
      return Response.json({ data: { email: 'owner@hunter.example' } });
    throw new Error('Unexpected network request');
  }) as typeof fetch;
  const config = {
    encryptionKey,
    clientId: 'test-client',
    clientSecret: 'test-secret',
    transport,
  };
  const f = await fixture({ integrations: config });
  async function start(purpose: 'link' | 'login' | 'gmail', cookie = f.cookie) {
    const result = await f.app.inject({
      method: 'POST',
      url: `/api/oauth/google/${purpose}`,
      headers: { origin, cookie },
      payload: {},
    });
    assert.equal(result.statusCode, 200, result.body);
    const url = new URL(result.json().url);
    nonce = url.searchParams.get('nonce')!;
    assert.equal(url.origin, 'https://accounts.google.com');
    assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
    return {
      state: url.searchParams.get('state')!,
      cookie: `${result.cookies[0].name}=${result.cookies[0].value}`,
      url,
    };
  }
  const callback = (
    attempt: Awaited<ReturnType<typeof start>>,
    cookie = attempt.cookie,
  ) =>
    f.app.inject({
      method: 'GET',
      url: `/api/oauth/google/callback?state=${attempt.state}&code=one-time-code`,
      headers: { cookie },
    });
  return {
    ...f,
    config,
    start,
    callback,
    requests,
    counts: () => ({ sends, refreshes }),
    sendStatus: (n: number) => {
      sendStatus = n;
    },
  };
}

test('users connect their own Hunter account, switch providers in settings, and never receive stored credentials', async () => {
  const f = await setup();
  try {
    const headers = { cookie: f.cookie, origin };
    const disconnected = await f.app.inject({
      method: 'PUT',
      url: '/api/integrations/provider',
      headers,
      payload: { provider: 'hunter' },
    });
    assert.equal(disconnected.statusCode, 409);
    const connected = await f.app.inject({
      method: 'POST',
      url: '/api/integrations/hunter/connect',
      headers,
      payload: { label: 'Personal Hunter', apiKey: 'hunter-private-api-key' },
    });
    assert.equal(connected.json().connected, true);
    const selected = await f.app.inject({
      method: 'PUT',
      url: '/api/integrations/provider',
      headers,
      payload: { provider: 'hunter' },
    });
    assert.equal(selected.statusCode, 200);
    const state = await f.app.inject({
      method: 'GET',
      url: '/api/integrations',
      headers,
    });
    assert.equal(state.json().contactProvider, 'hunter');
    assert.equal(state.json().connections[0].label, 'Personal Hunter');
    assert.ok(!state.body.includes('hunter-private-api-key'));
    const ciphertext = (
      await f.db.query(
        'SELECT secret FROM account_connections WHERE applicant_id=$1',
        [f.alice],
      )
    ).rows[0].secret;
    assert.ok(!ciphertext.includes('hunter-private-api-key'));
    assert.equal(
      (await configuredUserOutreachDeps(f.db, f.alice, undefined, f.config))
        .contactProviderId,
      'hunter',
    );
    const bob = await f.login('bob@example.com');
    const other = await f.app.inject({
      method: 'GET',
      url: '/api/integrations',
      headers: { cookie: bob },
    });
    assert.deepEqual(other.json().connections, []);
    assert.equal(other.json().contactProvider, 'manual');
    assert.equal(
      (
        await f.app.inject({
          method: 'PUT',
          url: '/api/integrations/provider',
          headers: { cookie: f.cookie },
          payload: { provider: 'manual' },
        })
      ).statusCode,
      403,
    );
    await f.app.inject({
      method: 'DELETE',
      url: '/api/integrations/hunter',
      headers,
    });
    assert.equal(
      (
        await f.app.inject({ method: 'GET', url: '/api/integrations', headers })
      ).json().contactProvider,
      'manual',
    );
  } finally {
    await f.close();
  }
});

test('provider switches do not route existing Apollo shortlists to Hunter', async () => {
  const f = await setup();
  try {
    const job = await capture(f.db, f.alice);
    await f.db.query(
      'INSERT INTO outreach_shortlists(id,applicant_id,job_id,domain,candidates_sent,provider) VALUES($1,$2,$3,$4,0,$5)',
      [randomUUID(), f.alice, job.id, 'acme.example', 'apollo'],
    );
    await saveConnection(
      f.db,
      f.alice,
      'hunter',
      'Hunter',
      { apiKey: 'hunter-private-api-key' },
      encryptionKey,
    );
    await f.db.query(
      "INSERT INTO integration_settings(applicant_id,contact_provider) VALUES($1,'hunter')",
      [f.alice],
    );
    assert.equal(
      (await configuredUserOutreachDeps(f.db, f.alice, job.id, f.config))
        .contactProviderId,
      'apollo',
    );
    assert.equal(
      (await configuredUserOutreachDeps(f.db, f.alice, undefined, f.config))
        .contactProviderId,
      'hunter',
    );
  } finally {
    await f.close();
  }
});

test('Gmail consent is browser-bound, single-use, encrypted, send-only and revocable', async () => {
  const f = await setup();
  try {
    const attempt = await f.start('gmail');
    assert.equal(
      attempt.url.searchParams.get('scope'),
      `openid email ${GMAIL_SEND}`,
    );
    assert.equal((await f.callback(attempt, '')).statusCode, 400);
    const callback = await f.callback(attempt);
    assert.equal(callback.statusCode, 302, callback.body);
    assert.equal((await f.callback(attempt)).statusCode, 400);
    const c = await connection<any>(f.db, f.alice, 'gmail', encryptionKey);
    assert.equal(c?.label, 'alice@gmail.com');
    assert.equal(c?.secret.refreshToken, 'refresh-token-private');
    const state = await f.app.inject({
      method: 'GET',
      url: '/api/integrations',
      headers: { cookie: f.cookie },
    });
    assert.ok(!state.body.includes('refresh-token-private'));
    assert.ok(!state.body.includes('access-token-private'));
    const sender = gmailApiSender(f.db, f.alice, c!.label, f.config);
    assert.equal((await sender.verify()).ok, true);
    assert.equal(f.counts().sends, 0);
    const sent = await sender.send({
      to: 'recruiter@acme.example',
      subject: 'Application',
      body: 'Hello',
    });
    assert.equal(sent.messageId, 'gmail-message-1');
    assert.equal(f.counts().sends, 1);
    const disconnected = await f.app.inject({
      method: 'DELETE',
      url: '/api/integrations/gmail',
      headers: { cookie: f.cookie, origin },
    });
    assert.equal(disconnected.json().revoked, true);
    await assert.rejects(
      sender.send({ to: 'r@acme.example', subject: 'test', body: 'test' }),
    );
    assert.equal(f.counts().sends, 1);
  } finally {
    await f.close();
  }
});

test('Google sign-in requires explicit linking for existing emails and verifies identity rather than merging by email', async () => {
  const f = await setup('alice@example.com');
  try {
    const unlinked = await f.start('login');
    assert.match(
      (await f.callback(unlinked)).headers.location!,
      /link-required/,
    );
    const linked = await f.start('link');
    assert.equal((await f.callback(linked)).statusCode, 302);
    const login = await f.start('login');
    const signedIn = await f.callback(login);
    assert.equal(signedIn.statusCode, 302);
    const cookie = signedIn.cookies.find((c) => c.name === 'jobapply');
    assert.ok(cookie);
    const me = await f.app.inject({
      method: 'GET',
      url: '/api/me',
      headers: { cookie: `jobapply=${cookie.value}` },
    });
    assert.equal(me.json().applicantId, f.alice);
    const bob = await f.login('bob@example.com'),
      attempt = await f.start('link', bob);
    assert.equal((await f.callback(attempt)).statusCode, 409);
    await assert.rejects(
      verifyGoogleIdentity(
        f.config,
        token('expected', { nonce: 'wrong' }),
        'expected',
      ),
      /could not be verified/,
    );
    await assert.rejects(
      verifyGoogleIdentity(
        f.config,
        token('expected', { aud: 'other-client' }),
        'expected',
      ),
      /could not be verified/,
    );
    await assert.rejects(
      verifyGoogleIdentity(
        f.config,
        token('expected', { email_verified: false }),
        'expected',
      ),
      /could not be verified/,
    );
    await assert.rejects(
      verifyGoogleIdentity(f.config, token('expected', { exp: 1 }), 'expected'),
      /could not be verified/,
    );
  } finally {
    await f.close();
  }
});

test('cancelled OAuth and a logged-out connection attempt do not connect accounts', async () => {
  const f = await setup();
  try {
    const cancelled = await f.start('gmail');
    const r = await f.app.inject({
      method: 'GET',
      url: `/api/oauth/google/callback?state=${cancelled.state}&error=access_denied`,
      headers: { cookie: cancelled.cookie },
    });
    assert.equal(r.statusCode, 302);
    assert.match(r.headers.location!, /cancelled/);
    assert.equal(await connection(f.db, f.alice, 'gmail', encryptionKey), null);
    const attempt = await f.start('gmail');
    await f.app.inject({
      method: 'POST',
      url: '/api/logout',
      headers: { cookie: f.cookie, origin },
      payload: {},
    });
    assert.equal((await f.callback(attempt)).statusCode, 401);
  } finally {
    await f.close();
  }
});

test('Gmail refreshes once for concurrent requests and treats ambiguous send failures as uncertain', async () => {
  const f = await setup();
  try {
    await f.callback(await f.start('gmail'));
    const c = await connection<any>(f.db, f.alice, 'gmail', encryptionKey);
    await saveConnection(
      f.db,
      f.alice,
      'gmail',
      c!.label,
      { ...c!.secret, expiresAt: 0 },
      encryptionKey,
    );
    const sender = gmailApiSender(f.db, f.alice, c!.label, f.config);
    await Promise.all([sender.verify(), sender.verify()]);
    assert.equal(f.counts().refreshes, 1);
    f.sendStatus(503);
    await assert.rejects(
      sender.send({
        to: 'recruiter@acme.example',
        subject: 'Hi',
        body: 'Hello',
      }),
      SmtpTimeoutError,
    );
    assert.equal(f.counts().sends, 1);
  } finally {
    await f.close();
  }
});

test('Hunter searches ten masked candidates, reveals only the selected contact and verifies the business address', async () => {
  const calls: { url: URL; body: any }[] = [];
  const transport = (async (
    url: string | URL | Request,
    options?: RequestInit,
  ) => {
    const u = new URL(String(url));
    calls.push({
      url: u,
      body: options?.body ? JSON.parse(String(options.body)) : null,
    });
    if (u.pathname.endsWith('/multi-domain-search'))
      return Response.json({
        data: [
          {
            reveal_handle: 'chosen',
            name: 'Avery T.',
            position: 'Recruiter',
            company_name: 'Acme',
            department: 'hr',
          },
        ],
      });
    if (u.pathname.endsWith('/reveal'))
      return Response.json({
        data: [
          {
            reveal_handle: 'chosen',
            email: 'avery@acme.example',
            first_name: 'Avery',
            last_name: 'Taylor',
            outcome: 'revealed',
            linkedin_url: 'https://www.linkedin.com/in/avery',
          },
        ],
      });
    return Response.json({
      data: {
        status: 'valid',
        webmail: false,
        accept_all: false,
        disposable: false,
      },
    });
  }) as typeof fetch;
  const client = hunterClient('private-key', transport),
    people = await client.searchPeople({
      domain: 'acme.example',
      titles: ['Recruiter'],
      perPage: 10,
    });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url.searchParams.get('limit'), '10');
  const match = await client.matchPerson(people[0]!);
  assert.equal(match.emailStatus, 'verified');
  assert.deepEqual(calls[1].body, { handles: ['chosen'] });
  assert.equal(calls[2].url.searchParams.get('email'), 'avery@acme.example');
});

test('manual contacts are owner-scoped and never silently treated as verified email', async () => {
  const f = await setup();
  try {
    const result = await f.app.inject({
      method: 'POST',
      url: '/api/integrations/contacts',
      headers: { cookie: f.cookie, origin },
      payload: {
        domain: 'acme.example',
        name: 'Avery Taylor',
        title: 'Recruiter',
        email: 'avery@acme.example',
        linkedinUrl: 'https://www.linkedin.com/in/avery',
      },
    });
    assert.equal(result.statusCode, 200, result.body);
    const deps = await configuredUserOutreachDeps(
        f.db,
        f.alice,
        undefined,
        f.config,
      ),
      people = await deps.apollo.searchPeople({
        domain: 'acme.example',
        titles: [],
        perPage: 10,
      });
    assert.equal(people.length, 1);
    assert.equal(
      (await deps.apollo.matchPerson(people[0]!)).emailStatus,
      'unverified',
    );
    const other = await f.app.inject({
      method: 'GET',
      url: '/api/integrations/contacts',
      headers: { cookie: await f.login('bob@example.com') },
    });
    assert.deepEqual(other.json().contacts, []);
    assert.throws(() =>
      unseal(
        seal({ key: 'private' }, `${f.alice}:hunter`, encryptionKey),
        `${f.bob}:hunter`,
        encryptionKey,
      ),
    );
  } finally {
    await f.close();
  }
});

test('a refresh finishing after Gmail disconnect cannot restore the account', async () => {
  const f = await setup();
  try {
    await f.callback(await f.start('gmail'));
    const c = await connection<any>(f.db, f.alice, 'gmail', encryptionKey);
    await saveConnection(
      f.db,
      f.alice,
      'gmail',
      c!.label,
      { ...c!.secret, expiresAt: 0 },
      encryptionKey,
    );
    let release!: () => void, started!: () => void;
    const gate = new Promise<void>((r) => {
        release = r;
      }),
      began = new Promise<void>((r) => {
        started = r;
      });
    const transport = (async (
      url: string | URL | Request,
      options?: RequestInit,
    ) => {
      if (
        String(url) === 'https://oauth2.googleapis.com/token' &&
        new URLSearchParams(String(options?.body)).get('grant_type') ===
          'refresh_token'
      ) {
        started();
        await gate;
      }
      return f.config.transport(url, options);
    }) as typeof fetch;
    const sender = gmailApiSender(f.db, f.alice, c!.label, {
        ...f.config,
        transport,
      }),
      refresh = sender.verify();
    await began;
    await f.app.inject({
      method: 'DELETE',
      url: '/api/integrations/gmail',
      headers: { cookie: f.cookie, origin },
    });
    release();
    assert.equal((await refresh).ok, false);
    assert.equal(await connection(f.db, f.alice, 'gmail', encryptionKey), null);
  } finally {
    await f.close();
  }
});

test('first Google sign-in creates a verified account; later logins reuse it and cannot unlink the only login method', async () => {
  const f = await setup();
  try {
    const created = await f.callback(await f.start('login'));
    assert.equal(created.statusCode, 302);
    assert.doesNotMatch(created.headers.location!, /link-required/);
    const account = (
      await f.db.query("SELECT * FROM applicants WHERE email='alice@gmail.com'")
    ).rows[0];
    assert.ok(account.email_verified_at);
    assert.equal(account.password_hash, null);
    assert.notEqual(account.id, f.alice);
    const session = created.cookies.find((c) => c.name === 'jobapply')!,
      cookie = `jobapply=${session.value}`;
    const repeated = await f.callback(await f.start('login'));
    assert.equal(repeated.statusCode, 302);
    assert.equal(
      (
        await f.db.query(
          "SELECT count(*)::int AS n FROM applicants WHERE email='alice@gmail.com'",
        )
      ).rows[0].n,
      1,
    );
    const unlink = await f.app.inject({
      method: 'DELETE',
      url: '/api/integrations/google-sign-in',
      headers: { cookie, origin },
    });
    assert.equal(unlink.statusCode, 409);
    assert.match(unlink.json().error, /Set a password/);
    assert.equal(
      (await f.app.inject({ url: '/api/me', headers: { cookie } })).json()
        .applicantId,
      account.id,
    );
  } finally {
    await f.close();
  }
});

test('an OAuth exchange finishing after session revocation cannot connect Gmail or Google sign-in', async () => {
  for (const purpose of ['gmail', 'link'] as const) {
    let release!: () => void, began!: () => void;
    const gate = new Promise<void>((r) => (release = r)),
      started = new Promise<void>((r) => (began = r));
    const f = await setup('alice@gmail.com', async () => {
      began();
      await gate;
    });
    try {
      const attempt = await f.start(purpose),
        callback = f.callback(attempt);
      // Fastify inject starts when awaited/then is attached.
      const result = Promise.resolve(callback);
      await started;
      await f.db.query('DELETE FROM sessions WHERE applicant_id=$1', [f.alice]);
      release();
      assert.equal((await result).statusCode, 401);
      assert.equal(
        (
          await f.db.query(
            'SELECT * FROM account_connections WHERE applicant_id=$1',
            [f.alice],
          )
        ).rows.length,
        0,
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
      release();
      await f.close();
    }
  }
});
