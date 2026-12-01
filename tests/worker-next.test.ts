import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './helpers.js';
import { capture } from './fixtures/identity/helpers.js';
import { nextApplication } from '../src/server/applications/worker.js';
// @ts-expect-error The shipped extension uses native JavaScript modules.
import { runApplicationAction } from '../extension/worker.js';

test('excluded jobs explain the stop without navigation; opening next continues to an eligible job', async () => {
  const f = await fixture(),
    priorChrome = (globalThis as any).chrome,
    priorFetch = globalThis.fetch;
  const navigations: string[] = [],
    session: Record<string, unknown> = {};
  try {
    const excluded = await capture(f.db, f.alice, {
      postingText:
        'This job requires a US Q security clearance—a minimum requirement of which is to be a US Citizen.',
    });
    const eligible = await capture(f.db, f.alice, {
      employer: 'Northwind Analytics',
      applicationUrl:
        'https://boards.greenhouse.io/northwindanalytics/jobs/2002',
    });
    (globalThis as any).chrome = {
      storage: {
        local: {
          get: async () => ({
            pairing: {
              serverUrl: 'https://fixture.example',
              applicantId: f.alice,
              token: 'synthetic',
            },
          }),
        },
        session: {
          get: async () => session,
          set: async (v: object) => Object.assign(session, v),
        },
      },
      tabs: {
        update: async (_id: number, value: { url: string }) =>
          navigations.push(value.url),
      },
    };
    globalThis.fetch = (async () =>
      Response.json(await nextApplication(f.db, f.alice))) as typeof fetch;
    const stopped = await runApplicationAction('worker-next', 1);
    assert.match(stopped.message, /excluded by eligibility screening/);
    assert.doesNotMatch(stopped.message, /needs dashboard review/);
    assert.deepEqual(navigations, []);
    assert.equal(
      (await f.db.query('SELECT status FROM jobs WHERE id=$1', [excluded.id]))
        .rows[0].status,
      'eligibility_excluded',
    );
    const opened = await runApplicationAction('worker-next', 1);
    assert.match(opened.message, /Application opened/);
    assert.deepEqual(navigations, [eligible.applicationUrl]);
    assert.equal((session.applicationWorker as any).jobId, eligible.id);
    globalThis.fetch = (async () =>
      Response.json({ job: null, paused: true })) as typeof fetch;
    const paused = await runApplicationAction('worker-next', 1);
    assert.match(paused.message, /Resolve its dashboard ticket/);
    assert.equal((session.applicationWorker as any).jobId, undefined);
    assert.equal(navigations.length, 1);
  } finally {
    globalThis.fetch = priorFetch;
    (globalThis as any).chrome = priorChrome;
    await f.close();
  }
});
