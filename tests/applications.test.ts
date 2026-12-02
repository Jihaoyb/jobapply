import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { fixture, origin } from './helpers.js';
import {
  capture,
  csv,
  events,
  jobRow,
  openTickets,
} from './fixtures/identity/helpers.js';
import {
  nextApplication,
  prepareApplication,
  authorizeSubmit,
  recordReceipt,
  saveDocument,
  attachDocument,
  claimWorker,
  assertWorker,
  sameApplication,
} from '../src/server/applications/worker.js';
import { resolveAnswerTicket } from '../src/server/answers/session.js';
import { importHistory } from '../src/server/identity/importer.js';
import { saveCapSettings } from '../src/server/identity/queue.js';
import { laLocalDate } from '../src/server/identity/capdates.js';

const png =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jL1kAAAAASUVORK5CYII=';
const field = (
  fieldId: string,
  question: string,
  kind = 'text',
  required = true,
) => ({ fieldId, question, kind, required, choices: [], accept: '' });
const snapshot = (
  url: string,
  fields = [field('first', 'First name')],
  text = 'Apply for this job. Build reliable software.',
) => ({ url, fields, text });
async function submit(
  db: import('../src/server/db.js').Database,
  owner: string,
  jobId: string,
  form: ReturnType<typeof snapshot>,
) {
  const prepared = await prepareApplication(db, owner, jobId, form);
  return authorizeSubmit(db, owner, jobId, {
    ...form,
    reviewFingerprint:
      prepared.status === 'prepared' ? prepared.fingerprint : '0'.repeat(64),
  });
}
async function profile(f: Awaited<ReturnType<typeof fixture>>) {
  await f.db.query(
    'INSERT INTO application_settings(applicant_id,profile) VALUES($1,$2)',
    [f.alice, JSON.stringify({ firstName: 'Alice' })],
  );
}
const receipt = (url: string) => ({
  url,
  selector: '#application_confirmation',
  text: 'Thank you for applying! Your application has been received.',
  observedAt: new Date().toISOString(),
  screenshot: png,
});

test('Greenhouse resumes at the unanswered field, requests a required file, skips optional files, then persists one complete receipt', async () => {
  const f = await fixture();
  try {
    const job = await capture(f.db, f.alice);
    await profile(f);
    assert.equal((await nextApplication(f.db, f.alice)).job?.id, job.id);
    const form = snapshot(job.applicationUrl, [
      field('first', 'First name'),
      field('why', 'Why this team?'),
      { ...field('cover', 'Required cover letter', 'file'), accept: '.txt' },
      field('optional', 'Optional transcript', 'file', false),
    ]);
    const first = await prepareApplication(f.db, f.alice, job.id, form);
    assert.equal(first.status, 'paused');
    let ticket = (await openTickets(f.db, f.alice))[0]!;
    assert.equal(ticket.question, 'Why this team?');
    await resolveAnswerTicket(f.db, f.alice, ticket.id, {
      action: 'answer_once',
      answer: 'I enjoy robotics.',
    });
    assert.equal((await nextApplication(f.db, f.alice)).job?.id, job.id);
    assert.equal(
      (await prepareApplication(f.db, f.alice, job.id, form)).status,
      'paused',
    );
    ticket = (await openTickets(f.db, f.alice))[0]!;
    assert.equal(ticket.cause, 'required_file');
    assert.match(ticket.question, /\.txt/);
    const wrong = await saveDocument(f.db, f.bob, {
      filename: 'cover.txt',
      mimeType: 'text/plain',
      base64: Buffer.from('Hello').toString('base64'),
    });
    await assert.rejects(
      attachDocument(f.db, f.alice, ticket.id, wrong.id),
      /not found/,
    );
    const document = await saveDocument(f.db, f.alice, {
      filename: 'cover.txt',
      mimeType: 'text/plain',
      base64: Buffer.from('Hello').toString('base64'),
    });
    await attachDocument(f.db, f.alice, ticket.id, document.id);
    await nextApplication(f.db, f.alice);
    const prepared = await prepareApplication(f.db, f.alice, job.id, form);
    assert.equal(prepared.status, 'prepared');
    if (prepared.status !== 'prepared') throw new Error('Not prepared');
    assert.deepEqual(prepared.values, {
      first: 'Alice',
      why: 'I enjoy robotics.',
    });
    assert.ok(prepared.files.cover);
    assert.equal(prepared.files.optional, undefined);
    assert.equal((await submit(f.db, f.alice, job.id, form)).ok, true);
    const saved = await recordReceipt(
      f.db,
      f.alice,
      job.id,
      receipt(job.applicationUrl),
    );
    assert.equal(saved.confirmed, true);
    assert.deepEqual(
      await recordReceipt(f.db, f.alice, job.id, receipt(job.applicationUrl)),
      saved,
    );
    assert.equal((await jobRow(f.db, job.id)).status, 'confirmed');
    assert.equal(
      (await events(f.db, f.alice, 'application.confirmed')).length,
      1,
    );
    const proof = (
      await f.db.query('SELECT * FROM application_receipts WHERE job_id=$1', [
        job.id,
      ])
    ).rows[0];
    assert.ok(proof.screenshot.length);
    assert.equal(proof.url, job.applicationUrl);
    assert.equal(proof.selector, '#application_confirmation');
    assert.ok(proof.observed_at);
    const other = await f.app.inject({
      method: 'GET',
      url: `/api/applications/receipts/${saved.receiptId}`,
      headers: { cookie: await f.login('bob@example.com') },
    });
    assert.equal(other.statusCode, 404);
  } finally {
    await f.close();
  }
});

test('form-only exclusion and a last-minute cap change each refuse the final submit', async () => {
  const f = await fixture();
  try {
    await profile(f);
    const job = await capture(f.db, f.alice);
    await nextApplication(f.db, f.alice);
    const excluded = await submit(
      f.db,
      f.alice,
      job.id,
      snapshot(
        job.applicationUrl,
        undefined,
        'Applicants must be U.S. citizens.',
      ),
    );
    assert.equal(excluded.ok, false);
    assert.equal((await jobRow(f.db, job.id)).status, 'eligibility_excluded');
    assert.equal(
      (await events(f.db, f.alice, 'application.submitting')).length,
      0,
    );
    const next = await capture(f.db, f.alice, {
      employer: 'Northwind Labs',
      applicationUrl: 'https://boards.greenhouse.io/northwind/jobs/1002',
    });
    await nextApplication(f.db, f.alice);
    const form = snapshot(next.applicationUrl);
    assert.equal(
      (await prepareApplication(f.db, f.alice, next.id, form)).status,
      'prepared',
    );
    await importHistory(f.db, f.alice, {
      filename: 'history.csv',
      csv: csv(
        `Northwind Labs,Previous role,${laLocalDate(new Date())},https://boards.greenhouse.io/northwind/jobs/1`,
      ),
    });
    await saveCapSettings(f.db, f.alice, { limit: 1, windowMonths: 3 });
    assert.equal((await submit(f.db, f.alice, next.id, form)).ok, false);
    assert.equal(
      (await events(f.db, f.alice, 'application.submitting')).length,
      0,
    );
  } finally {
    await f.close();
  }
});

test('redirect-only and interrupted submits hold the employer and never emit a confirmation', async () => {
  const f = await fixture();
  try {
    await profile(f);
    const job = await capture(f.db, f.alice);
    await nextApplication(f.db, f.alice);
    await submit(f.db, f.alice, job.id, snapshot(job.applicationUrl));
    assert.equal(
      (
        await recordReceipt(f.db, f.alice, job.id, {
          ...receipt(job.applicationUrl),
          selector: '',
          text: '',
          screenshot: '',
        })
      ).confirmed,
      false,
    );
    assert.equal(
      (
        await f.db.query('SELECT state FROM submissions WHERE job_id=$1', [
          job.id,
        ])
      ).rows[0].state,
      'uncertain',
    );
    await capture(f.db, f.alice, {
      title: 'Engineer 2',
      applicationUrl: 'https://boards.greenhouse.io/acmerobotics/jobs/1002',
    });
    assert.equal((await nextApplication(f.db, f.alice)).job, null);
    assert.equal(
      (await events(f.db, f.alice, 'application.confirmed')).length,
      0,
    );
    const reconciliation = await f.app.inject({
      method: 'POST',
      url: `/api/applications/jobs/${job.id}/reconcile`,
      headers: { cookie: f.cookie, origin },
      payload: { outcome: 'not_submitted' },
    });
    assert.equal(reconciliation.statusCode, 200, reconciliation.body);
    assert.equal((await nextApplication(f.db, f.alice)).job?.id, job.id);
    await submit(f.db, f.alice, job.id, snapshot(job.applicationUrl));
    await nextApplication(f.db, f.alice);
    assert.equal(
      (
        await f.db.query('SELECT state FROM submissions WHERE job_id=$1', [
          job.id,
        ])
      ).rows[0].state,
      'uncertain',
    );
  } finally {
    await f.close();
  }
});

test('two imported rows plus one Greenhouse confirmation stop the next employer job before eligibility', async () => {
  const f = await fixture();
  try {
    await profile(f);
    const job = await capture(f.db, f.alice);
    const imported = await f.app.inject({
      method: 'POST',
      url: '/api/identity/imports',
      headers: { cookie: f.cookie, origin },
      payload: {
        filename: 'history.csv',
        csv: csv(
          `Acme Robotics,Old role A,${laLocalDate(new Date())},https://boards.greenhouse.io/acmerobotics/jobs/1`,
          `Acme Robotics,Old role B,${laLocalDate(new Date())},https://boards.greenhouse.io/acmerobotics/jobs/2`,
        ),
      },
    });
    assert.equal(imported.statusCode, 200, imported.body);
    assert.equal(imported.json().summary.counted, 2);
    const next = await capture(f.db, f.alice, {
      title: 'Engineer 2',
      applicationUrl: 'https://boards.greenhouse.io/acmerobotics/jobs/1002',
    });
    await nextApplication(f.db, f.alice);
    await submit(f.db, f.alice, job.id, snapshot(job.applicationUrl));
    await recordReceipt(f.db, f.alice, job.id, receipt(job.applicationUrl));
    assert.equal((await nextApplication(f.db, f.alice)).job, null);
    assert.equal((await jobRow(f.db, next.id)).status, 'capped');
    assert.equal(
      (await events(f.db, f.alice, 'eligibility.decided')).filter(
        (e) => e.job_id === next.id,
      ).length,
      0,
    );
    assert.equal((await events(f.db, f.alice, 'adapter.available')).length, 1);
  } finally {
    await f.close();
  }
});

test('application access is an explicit pairing permission and the worker lease excludes a second device', async () => {
  const f = await fixture();
  try {
    const pair = (
      await f.app.inject({
        method: 'POST',
        url: '/api/pairings',
        headers: { cookie: f.cookie, origin },
        payload: { label: 'Laptop' },
      })
    ).json();
    const workerId = randomUUID(),
      url = `/api/extension/${f.alice}/worker/next`,
      headers = {
        authorization: `Bearer ${pair.token}`,
        'x-worker-id': workerId,
      };
    assert.equal(
      (await f.app.inject({ method: 'POST', url, headers, payload: {} }))
        .statusCode,
      403,
    );
    await f.app.inject({
      method: 'PATCH',
      url: `/api/pairings/${pair.id}`,
      headers: { cookie: f.cookie, origin },
      payload: { workerEnabled: true },
    });
    assert.equal(
      (await f.app.inject({ method: 'POST', url, headers, payload: {} }))
        .statusCode,
      200,
    );
    await assert.rejects(
      claimWorker(f.db, f.alice, pair.id, randomUUID()),
      /Another application worker/,
    );
    await f.db.query(
      "UPDATE application_leases SET expires_at=now()-interval '1 second' WHERE applicant_id=$1",
      [f.alice],
    );
    await assert.rejects(
      assertWorker(f.db, f.alice, pair.id, workerId),
      /lease expired/,
    );
    await f.app.inject({
      method: 'DELETE',
      url: `/api/pairings/${pair.id}`,
      headers: { cookie: f.cookie, origin },
    });
    assert.equal(
      (await f.app.inject({ method: 'POST', url, headers, payload: {} }))
        .statusCode,
      401,
    );
  } finally {
    await f.close();
  }
});

test('a different requisition, ambiguous field IDs and invalid file bytes cannot enter a prepared application', async () => {
  const f = await fixture();
  try {
    const job = await capture(f.db, f.alice);
    await nextApplication(f.db, f.alice);
    await assert.rejects(
      prepareApplication(
        f.db,
        f.alice,
        job.id,
        snapshot('https://boards.greenhouse.io/acmerobotics/jobs/other'),
      ),
      /does not match/,
    );
    await assert.rejects(
      prepareApplication(
        f.db,
        f.alice,
        job.id,
        snapshot(job.applicationUrl, [
          field('same', 'First name'),
          field('same', 'Last name'),
        ]),
      ),
      /unique/,
    );
    await assert.rejects(
      saveDocument(f.db, f.alice, {
        filename: 'resume.pdf',
        mimeType: 'application/pdf',
        base64: Buffer.from('not a pdf').toString('base64'),
      }),
      /contents and extension/,
    );
  } finally {
    await f.close();
  }
});

test('final authorization rejects profile changes and stable fingerprints survive jsonb key reordering', async () => {
  const f = await fixture();
  try {
    await profile(f);
    const job = await capture(f.db, f.alice);
    await nextApplication(f.db, f.alice);
    const form = snapshot(job.applicationUrl),
      prepared = await prepareApplication(f.db, f.alice, job.id, form);
    assert.equal(prepared.status, 'prepared');
    if (prepared.status !== 'prepared') throw new Error('Not prepared');
    const reversed = {
      fields: form.fields.map((f) => ({
        accept: f.accept,
        kind: f.kind,
        choices: f.choices,
        required: f.required,
        question: f.question,
        fieldId: f.fieldId,
      })),
      text: form.text,
      url: form.url,
    };
    await f.db.query(
      'UPDATE application_runs SET snapshot=$3 WHERE applicant_id=$1 AND job_id=$2',
      [f.alice, job.id, JSON.stringify(reversed)],
    );
    const again = await prepareApplication(f.db, f.alice, job.id, form);
    assert.equal(again.status, 'prepared');
    if (again.status !== 'prepared') throw new Error('Not prepared');
    assert.equal(again.fingerprint, prepared.fingerprint);
    await f.db.query(
      'UPDATE application_settings SET profile=$2 WHERE applicant_id=$1',
      [f.alice, JSON.stringify({ firstName: 'Updated' })],
    );
    assert.deepEqual(
      await authorizeSubmit(f.db, f.alice, job.id, {
        ...form,
        reviewFingerprint: prepared.fingerprint,
      }),
      { ok: false, reason: 'review_changed' },
    );
    assert.equal(
      (await events(f.db, f.alice, 'application.submitting')).length,
      0,
    );
    assert.equal(
      sameApplication(
        job.applicationUrl,
        'https://boards.greenhouse.io/acmerobotics/jobs/99999',
        true,
      ),
      false,
    );
  } finally {
    await f.close();
  }
});

test('unsupported form retry requires its owner and origin, clears stale preparation and requeues without a submission', async () => {
  const f = await fixture();
  try {
    const job = await capture(f.db, f.alice);
    await nextApplication(f.db, f.alice);
    const { pause } = await import('../src/server/applications/worker.js');
    const ticket = await pause(
      f.db,
      f.alice,
      job.id,
      'unsupported_form',
      'Custom dropdown failed',
      'defer',
    );
    const url = `/api/applications/tickets/${ticket!.id}/retry`;
    assert.equal(
      (
        await f.app.inject({
          method: 'POST',
          url,
          headers: { cookie: f.cookie },
          payload: {},
        })
      ).statusCode,
      403,
    );
    assert.equal(
      (
        await f.app.inject({
          method: 'POST',
          url,
          headers: { origin, cookie: await f.login('bob@example.com') },
          payload: {},
        })
      ).statusCode,
      404,
    );
    const retried = await f.app.inject({
      method: 'POST',
      url,
      headers: { origin, cookie: f.cookie },
      payload: {},
    });
    assert.equal(retried.statusCode, 200, retried.body);
    assert.equal((await jobRow(f.db, job.id)).status, 'ready');
    assert.equal((await nextApplication(f.db, f.alice)).job?.id, job.id);
    assert.equal(
      (
        await f.db.query('SELECT * FROM application_runs WHERE job_id=$1', [
          job.id,
        ])
      ).rows[0].snapshot,
      null,
    );
    assert.equal(
      (await f.db.query('SELECT * FROM application_receipts')).rows.length,
      0,
    );
    assert.equal(
      (
        await f.app.inject({
          method: 'POST',
          url,
          headers: { origin, cookie: f.cookie },
          payload: {},
        })
      ).statusCode,
      409,
    );
  } finally {
    await f.close();
  }
});

test('modern combobox answers require approval and preserve exact option labels through preparation', async () => {
  const f = await fixture();
  try {
    const job = await capture(f.db, f.alice);
    await nextApplication(f.db, f.alice);
    const form = snapshot(job.applicationUrl, [
      field('country', 'Country*', 'combobox'),
    ]);
    assert.equal(
      (await prepareApplication(f.db, f.alice, job.id, form)).status,
      'paused',
    );
    const ticket = (await openTickets(f.db, f.alice))[0];
    await resolveAnswerTicket(f.db, f.alice, ticket.id, {
      action: 'answer_once',
      answer: 'United States +1',
    });
    await nextApplication(f.db, f.alice);
    const prepared = await prepareApplication(f.db, f.alice, job.id, form);
    assert.equal(prepared.status, 'prepared');
    if (prepared.status === 'prepared')
      assert.equal(prepared.values.country, 'United States +1');
    assert.equal(
      (await f.db.query('SELECT * FROM application_receipts')).rows.length,
      0,
    );
  } finally {
    await f.close();
  }
});
