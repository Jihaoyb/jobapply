import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture, capture, origin } from './helpers.js';
import { modelCaller } from '../src/server/model.js';
import {
  decideEligibility,
  retryEligibilityTicket,
} from '../src/server/eligibility/decide.js';

for (const [status, code, expected] of [
  [401, 'invalid_api_key', 'API key'],
  [403, 'permission_denied', 'permissions'],
  [404, 'model_not_found', 'model'],
  [429, 'insufficient_quota', 'quota'],
  [429, 'rate_limit_exceeded', 'rate-limited'],
  [400, 'invalid_parameter', 'settings'],
  [503, 'server_error', 'service error'],
] as const) {
  test(`HTTP ${status} ${code} explains the outage without exposing provider payloads`, async () => {
    const f = await fixture();
    try {
      const text = 'Visa sponsorship is available.';
      const job = (
        await f.app.inject({
          method: 'POST',
          url: '/api/jobs',
          headers: { origin, cookie: f.cookie },
          payload: { ...capture(), postingText: text },
        })
      ).json();
      const callModel = modelCaller(
        f.db,
        {
          apiKey: 'private-key-never-show',
          solModel: 'gpt-6.1-sol',
          lunaModel: 'gpt-6-luna',
        },
        (async () =>
          Response.json(
            {
              error: {
                code,
                param:
                  status === 400 ? 'text.format' : 'private-key-never-show',
                message: 'private-key-never-show sensitive posting text',
              },
            },
            { status },
          )) as typeof fetch,
      );
      const result = await decideEligibility(
        f.db,
        f.alice,
        job.id,
        text,
        'posting',
        { callModel },
      );
      assert.equal(result.decision, 'review');
      const view = await f.app.inject({
        url: '/api/eligibility',
        headers: { cookie: f.cookie },
      });
      const item = view.json().decisions[0];
      assert.match(item.rationale, new RegExp(expected));
      if (status === 400)
        assert.match(item.rationale, /parameter: text\.format/);
      assert.equal(item.ticketCause, 'provider_limit');
      assert.equal(item.ticketOpen, true);
      assert.ok(!view.body.includes('private-key-never-show'));
      assert.ok(!view.body.includes('sensitive posting text'));
      const failedAgain = await retryEligibilityTicket(
        f.db,
        f.alice,
        result.ticketId!,
        { callModel },
      );
      assert.equal(failedAgain.decision, 'review');
      const ticket = (
        await f.db.query('SELECT * FROM tickets WHERE id=$1', [
          failedAgain.ticketId,
        ])
      ).rows[0];
      assert.equal(ticket.status, 'open');
      assert.match(ticket.question, new RegExp(expected));
      assert.ok(
        !JSON.stringify(
          (await f.db.query('SELECT * FROM ledger_events')).rows,
        ).includes('private-key-never-show'),
      );
    } finally {
      await f.close();
    }
  });
}
