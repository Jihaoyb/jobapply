import { createHash, randomUUID } from 'node:crypto';
import type { Database } from '../db.js';
import {
  appendEvent,
  closeTicketTx,
  findOpenTicket,
  HttpError,
  jobFromRow,
  lockOpenTicketTx,
  openTicket,
} from '../ledger.js';
import { lockApplicant } from '../identity/tickets.js';
import {
  beginSubmit,
  confirmSubmission,
  dequeueNext,
  gateBeforeEligibility,
  markUncertain,
} from '../identity/queue.js';
import { screenQueuedJob } from '../screening.js';
import {
  decideEligibility,
  type EligibilityDeps,
} from '../eligibility/decide.js';
import {
  advanceFieldSession,
  startFieldSession,
  type AnswerDeps,
} from '../answers/session.js';
import {
  applicationProfile,
  documentInput,
  formSnapshot,
  type FormSnapshot,
} from '../../shared/applications.js';
import { z } from 'zod';

const greenhouseHosts = new Set([
  'boards.greenhouse.io',
  'job-boards.greenhouse.io',
]);
export function isGreenhouse(url: string) {
  const u = new URL(url);
  return (
    u.protocol === 'https:' &&
    greenhouseHosts.has(u.hostname) &&
    !u.username &&
    !u.password
  );
}
export function sameApplication(
  expected: string,
  actual: string,
  receipt = false,
) {
  if (!isGreenhouse(expected) || !isGreenhouse(actual)) return false;
  const a = new URL(expected),
    b = new URL(actual);
  const x = a.pathname.split('/').filter(Boolean),
    y = b.pathname.split('/').filter(Boolean);
  if (
    receipt &&
    x.includes('jobs') &&
    y.includes('jobs') &&
    x[x.indexOf('jobs') + 1] !== y[y.indexOf('jobs') + 1]
  )
    return false;
  // Receipt redirects may drop the requisition path, but must stay on the same board.
  return (
    x[0] === y[0] &&
    (receipt ||
      (a.pathname.replace(/\/$/, '') === b.pathname.replace(/\/$/, '') &&
        a.searchParams.get('gh_jid') === b.searchParams.get('gh_jid')))
  );
}
export async function ownedJob(db: Database, owner: string, jobId: string) {
  const row = (
    await db.query('SELECT * FROM jobs WHERE applicant_id=$1 AND id=$2', [
      owner,
      jobId,
    ])
  ).rows[0];
  if (!row) throw new HttpError(404, 'Job not found');
  return jobFromRow(row);
}
export async function claimWorker(
  db: Database,
  owner: string,
  pairingId: string,
  workerId: string,
) {
  await db.transaction(async (sql) => {
    await lockApplicant(sql, owner);
    const row = (
      await sql.query(
        'SELECT * FROM application_leases WHERE applicant_id=$1 FOR UPDATE',
        [owner],
      )
    ).rows[0];
    if (
      row &&
      new Date(row.expires_at).getTime() > Date.now() &&
      (row.worker_id !== workerId || row.pairing_id !== pairingId)
    )
      throw new HttpError(409, 'Another application worker is active');
    await sql.query(
      `INSERT INTO application_leases(applicant_id,worker_id,pairing_id,expires_at) VALUES($1,$2,$3,now()+interval '2 minutes') ON CONFLICT(applicant_id) DO UPDATE SET worker_id=$2,pairing_id=$3,expires_at=EXCLUDED.expires_at`,
      [owner, workerId, pairingId],
    );
  });
}
export async function assertWorker(
  db: Database,
  owner: string,
  pairingId: string,
  workerId: string,
  jobId?: string,
) {
  const row = (
    await db.query(
      `UPDATE application_leases SET expires_at=now()+interval '2 minutes' WHERE applicant_id=$1 AND pairing_id=$2 AND worker_id=$3 AND expires_at>now() RETURNING applicant_id`,
      [owner, pairingId, workerId],
    )
  ).rows[0];
  if (!row)
    throw new HttpError(409, 'Worker lease expired; restart the worker');
  if (jobId) {
    const item = (
      await db.query(
        `SELECT state FROM work_queue WHERE applicant_id=$1 AND job_id=$2`,
        [owner, jobId],
      )
    ).rows[0];
    // A ticket pauses the item while the worker receives its last response.
    if (!item || !['active', 'paused', 'done'].includes(item.state))
      throw new HttpError(409, 'Job is not assigned to this worker');
    await ownedJob(db, owner, jobId);
  }
}
export async function nextApplication(
  db: Database,
  owner: string,
  eligibility: EligibilityDeps = {},
) {
  const next = await dequeueNext(db, owner);
  if (!next) return { job: null };
  if (!isGreenhouse(next.job.applicationUrl)) {
    await pause(
      db,
      owner,
      next.job.id,
      'unsupported_form',
      'Only Greenhouse applications are available in this worker.',
      'defer',
    );
    return { job: null, paused: true };
  }
  await screenQueuedJob(db, owner, next.job.id, eligibility);
  const job = await ownedJob(db, owner, next.job.id);
  if (job.status !== 'ready')
    return {
      job: null,
      paused: true,
      excluded: job.status === 'eligibility_excluded',
    };
  await db.query(
    `INSERT INTO application_runs(job_id,applicant_id) VALUES($1,$2) ON CONFLICT DO NOTHING`,
    [job.id, owner],
  );
  if (
    !(
      await db.query(
        `SELECT 1 FROM ledger_events WHERE applicant_id=$1 AND name='adapter.available' AND payload->>'host'='greenhouse'`,
        [owner],
      )
    ).rows.length
  )
    await appendEvent(db, owner, null, 'adapter.available', {
      host: 'greenhouse',
    });
  return { job };
}
export async function pause(
  db: Database,
  owner: string,
  jobId: string,
  cause: 'required_file' | 'unsupported_form',
  question: string,
  action: 'attach_file' | 'defer',
) {
  if (await findOpenTicket(db, owner, jobId)) return;
  const job = await ownedJob(db, owner, jobId);
  return openTicket(db, owner, jobId, {
    question,
    choices: ['Resolve in dashboard', 'Defer'],
    employer: job.employer,
    role: job.title,
    cause,
    resolveAction: action,
  });
}
const profileKey = (question: string) =>
  (
    ({
      'first name': 'firstName',
      'last name': 'lastName',
      email: 'email',
      'email address': 'email',
      phone: 'phone',
      'phone number': 'phone',
      'linkedin profile': 'linkedin',
      linkedin: 'linkedin',
      website: 'website',
      location: 'location',
      'location (city)': 'location',
    }) as const
  )[
    question
      .toLowerCase()
      .replace(/[＊*:]\s*$/, '')
      .trim() as 'first name'
  ];
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, v]) => [k, canonical(v)]),
    );
  return value ?? null;
}
// PostgreSQL jsonb does not preserve object-key order.
const hash = (v: unknown) =>
  createHash('sha256')
    .update(JSON.stringify(canonical(v)))
    .digest('hex');
export async function prepareApplication(
  db: Database,
  owner: string,
  jobId: string,
  raw: unknown,
  deps: { eligibility?: EligibilityDeps; answers?: AnswerDeps } = {},
) {
  const snapshot = formSnapshot.parse(raw);
  if (
    new Set(snapshot.fields.map((f) => f.fieldId)).size !==
    snapshot.fields.length
  )
    throw new HttpError(400, 'Field IDs must be unique');
  const job = await ownedJob(db, owner, jobId);
  if (!sameApplication(job.applicationUrl, snapshot.url))
    throw new HttpError(
      400,
      'Form does not match the queued Greenhouse application',
    );
  if (await findOpenTicket(db, owner, jobId))
    return { status: 'paused' as const };
  if (
    !(await gateBeforeEligibility(db, owner, jobId)).allowed ||
    job.status !== 'ready'
  )
    return { status: 'gated' as const };
  const run = (
    await db.query(
      'SELECT * FROM application_runs WHERE applicant_id=$1 AND job_id=$2',
      [owner, jobId],
    )
  ).rows[0];
  if (!run) throw new HttpError(409, 'Dequeue the application first');
  const formHash = hash(snapshot.text);
  if (run.form_screen_hash !== formHash) {
    const decision = await decideEligibility(
      db,
      owner,
      jobId,
      snapshot.text,
      'form',
      deps.eligibility,
    );
    await db.query(
      'UPDATE application_runs SET form_screen_hash=$3 WHERE applicant_id=$1 AND job_id=$2',
      [owner, jobId, formHash],
    );
    if (decision.decision !== 'passed') return { status: 'paused' as const };
  }
  if (snapshot.fields.some((f) => f.kind === 'unsupported')) {
    await pause(
      db,
      owner,
      jobId,
      'unsupported_form',
      `Unsupported controls: ${snapshot.fields
        .filter((f) => f.kind === 'unsupported')
        .map((f) => f.question)
        .join('; ')
        .slice(
          0,
          1000,
        )}. Retry after updating the extension, or defer and complete manually.`,
      'defer',
    );
    return { status: 'paused' as const };
  }
  const settings = (
    await db.query('SELECT * FROM application_settings WHERE applicant_id=$1', [
      owner,
    ])
  ).rows[0];
  const profile = applicationProfile.parse(settings?.profile ?? {});
  const values: Record<string, string> = {};
  const fields = snapshot.fields.filter((f) => {
    if (f.kind === 'file') return false;
    const key = profileKey(f.question),
      value = key ? profile[key] : '';
    if (value && f.kind === 'text') {
      values[f.fieldId] = value;
      return false;
    }
    return true;
  });
  let sessionId = run.answer_session_id;
  if (fields.length) {
    // A changed form invalidates bindings, never reuse an answer by positional index.
    const existingSession = sessionId
      ? (
          await db.query(
            'SELECT fields FROM answer_sessions WHERE applicant_id=$1 AND id=$2',
            [owner, sessionId],
          )
        ).rows[0]
      : null;
    const answerFields = fields.map(
      ({ fieldId, question, choices, required }) => ({
        fieldId,
        question,
        choices,
        required,
      }),
    );
    if (
      !sessionId ||
      hash(run.snapshot?.fields) !== hash(snapshot.fields) ||
      hash(existingSession?.fields) !== hash(answerFields)
    )
      sessionId = (await startFieldSession(db, owner, jobId, fields)).sessionId;
  }
  await db.query(
    'UPDATE application_runs SET snapshot=$3,answer_session_id=$4 WHERE applicant_id=$1 AND job_id=$2',
    [owner, jobId, JSON.stringify(snapshot), sessionId],
  );
  if (fields.length) {
    const answers = await advanceFieldSession(
      db,
      deps.answers ?? {},
      owner,
      sessionId,
    );
    if (answers.status !== 'completed' || answers.blockedByTicketId)
      return { status: 'paused' as const, session: answers };
    for (const [id, answer] of Object.entries(answers.answers))
      if (answer.value !== null) values[id] = answer.value;
  }
  const files: Record<
    string,
    {
      id: string;
      filename: string;
      mimeType: string;
      base64: string;
      sha256: string;
    }
  > = {};
  for (const field of snapshot.fields.filter((f) => f.kind === 'file')) {
    const resume = /\b(resume|résumé|cv)\b/i.test(field.question);
    const documentId =
      run.documents[field.fieldId] ?? (resume ? settings?.resume_id : null);
    if (!documentId && !field.required) continue;
    const doc = documentId
      ? (
          await db.query(
            'SELECT * FROM application_documents WHERE id=$1 AND applicant_id=$2',
            [documentId, owner],
          )
        ).rows[0]
      : null;
    if (!doc || !accepts(field.accept, doc.filename, doc.mime_type)) {
      const ticket = await pause(
        db,
        owner,
        jobId,
        'required_file',
        `Attach ${field.question}. Accepted formats: ${field.accept || 'PDF, DOC, DOCX or TXT'}.`,
        'attach_file',
      );
      if (ticket)
        await db.query(
          'INSERT INTO application_file_tickets(ticket_id,applicant_id,job_id,field_id,formats) VALUES($1,$2,$3,$4,$5)',
          [ticket.id, owner, jobId, field.fieldId, field.accept],
        );
      return { status: 'paused' as const };
    }
    files[field.fieldId] = {
      id: doc.id,
      filename: doc.filename,
      mimeType: doc.mime_type,
      base64: Buffer.from(doc.content).toString('base64'),
      sha256: createHash('sha256')
        .update(Buffer.from(doc.content))
        .digest('hex'),
    };
  }
  return {
    status: 'prepared' as const,
    values,
    files,
    fingerprint: hash({ snapshot, values, files }),
  };
}
export function accepts(formats: string, filename: string, mime: string) {
  return (
    !formats ||
    formats.split(',').some((raw) => {
      const f = raw.trim().toLowerCase();
      return f.startsWith('.')
        ? filename.toLowerCase().endsWith(f)
        : f.endsWith('/*')
          ? mime.startsWith(f.slice(0, -1))
          : mime === f;
    })
  );
}
export async function saveDocument(db: Database, owner: string, raw: unknown) {
  const input = documentInput.parse(raw),
    content = Buffer.from(input.base64, 'base64');
  if (
    !content.length ||
    content.length > 5_000_000 ||
    content.toString('base64') !== input.base64
  )
    throw new HttpError(400, 'Choose a file up to 5 MB');
  const ext = input.filename.split('.').at(-1)?.toLowerCase();
  const valid =
    ext === 'pdf'
      ? input.mimeType === 'application/pdf' &&
        content.subarray(0, 5).toString() === '%PDF-'
      : ext === 'docx'
        ? input.mimeType.includes('wordprocessingml') &&
          content.subarray(0, 2).toString() === 'PK'
        : ext === 'doc'
          ? input.mimeType === 'application/msword' &&
            content.subarray(0, 8).toString('hex') === 'd0cf11e0a1b11e1'
          : ext === 'txt' && input.mimeType === 'text/plain';
  if (!valid)
    throw new HttpError(
      400,
      'File contents and extension must match PDF, DOC, DOCX or TXT',
    );
  const id = randomUUID();
  await db.query(
    'INSERT INTO application_documents(id,applicant_id,filename,mime_type,content) VALUES($1,$2,$3,$4,$5)',
    [id, owner, input.filename, input.mimeType, content],
  );
  return { id, filename: input.filename };
}
export async function attachDocument(
  db: Database,
  owner: string,
  ticketId: string,
  documentId: string,
) {
  await db.transaction(async (sql) => {
    const ticket = await lockOpenTicketTx(sql, owner, ticketId);
    const file = (
      await sql.query(
        'SELECT * FROM application_file_tickets WHERE ticket_id=$1 AND applicant_id=$2',
        [ticketId, owner],
      )
    ).rows[0];
    const doc = (
      await sql.query(
        'SELECT * FROM application_documents WHERE id=$1 AND applicant_id=$2',
        [documentId, owner],
      )
    ).rows[0];
    if (!file || !doc)
      throw new HttpError(404, 'File request or document not found');
    if (!accepts(file.formats, doc.filename, doc.mime_type))
      throw new HttpError(400, 'This file format is not accepted by the field');
    await sql.query(
      'UPDATE application_runs SET documents=documents || $3::jsonb WHERE applicant_id=$1 AND job_id=$2',
      [owner, file.job_id, JSON.stringify({ [file.field_id]: documentId })],
    );
    await closeTicketTx(
      sql,
      owner,
      ticket,
      { outcome: 'approved', value: `Attached ${doc.filename}` },
      ticket.resume_status,
    );
  });
  return { attached: true };
}
export async function retryUnsupportedForm(
  db: Database,
  owner: string,
  ticketId: string,
) {
  await db.transaction(async (sql) => {
    await lockApplicant(sql, owner);
    const ticket = await lockOpenTicketTx(sql, owner, ticketId);
    if (ticket.cause !== 'unsupported_form')
      throw new HttpError(
        409,
        'Only an unsupported-form ticket can use this retry',
      );
    const job = (
      await sql.query(
        'SELECT status FROM jobs WHERE id=$1 AND applicant_id=$2 FOR UPDATE',
        [ticket.job_id, owner],
      )
    ).rows[0];
    if (job?.status !== 'paused')
      throw new HttpError(409, 'This application is no longer paused');
    await sql.query(
      'UPDATE application_runs SET snapshot=NULL,answer_session_id=NULL WHERE applicant_id=$1 AND job_id=$2',
      [owner, ticket.job_id],
    );
    await closeTicketTx(
      sql,
      owner,
      ticket,
      { outcome: 'no_change', value: 'Retry form with updated extension' },
      ticket.resume_status,
    );
  });
  return { retried: true };
}
export async function authorizeSubmit(
  db: Database,
  owner: string,
  jobId: string,
  raw: unknown,
  deps: { eligibility?: EligibilityDeps; answers?: AnswerDeps } = {},
) {
  const { reviewFingerprint } = z
    .object({ reviewFingerprint: z.string().length(64) })
    .parse(raw);
  const result = await prepareApplication(db, owner, jobId, raw, deps);
  if (result.status !== 'prepared') return { ok: false, reason: result.status };
  if (result.fingerprint !== reviewFingerprint)
    return { ok: false, reason: 'review_changed' };
  return beginSubmit(db, owner, jobId);
}
const receiptInput = z.object({
  url: z.url().max(4000),
  selector: z.string().max(200),
  text: z.string().max(20000),
  observedAt: z.iso.datetime(),
  screenshot: z.string().max(7_000_000),
});
export async function recordReceipt(
  db: Database,
  owner: string,
  jobId: string,
  raw: unknown,
  manual = false,
) {
  const input = receiptInput.parse(raw),
    job = await ownedJob(db, owner, jobId);
  const existing = (
    await db.query(
      'SELECT id FROM application_receipts WHERE applicant_id=$1 AND job_id=$2',
      [owner, jobId],
    )
  ).rows[0];
  if (existing && job.status === 'confirmed')
    return { confirmed: true, receiptId: existing.id };
  const proof = /^data:image\/(png|jpeg);base64,([A-Za-z0-9+/=]+)$/.exec(
    input.screenshot,
  );
  const content = proof ? Buffer.from(proof[2]!, 'base64') : Buffer.alloc(0);
  const imageOK =
    proof?.[1] === 'png'
      ? content.subarray(0, 8).toString('hex') === '89504e470d0a1a0a'
      : content.subarray(0, 3).toString('hex') === 'ffd8ff';
  const time = new Date(input.observedAt).getTime();
  const confirmed =
    sameApplication(job.applicationUrl, input.url, true) &&
    (manual
      ? input.selector === 'manual-review'
      : [
          '#application_confirmation',
          '[data-testid="application-confirmation"]',
          '.application-confirmation',
        ].includes(input.selector)) &&
    /thank you for (applying|your (application|interest))|application (has been |was |successfully )?(received|submitted)/i.test(
      input.text,
    ) &&
    content.length > 0 &&
    content.length < 5_000_000 &&
    imageOK &&
    time <= Date.now() + 60_000 &&
    time >= Date.now() - 10 * 60_000;
  if (!confirmed) {
    if (job.status === 'submitting')
      await markUncertain(
        db,
        owner,
        jobId,
        'No complete confirmation selector, acknowledgement and screenshot were recorded',
      );
    return { confirmed: false };
  }
  const id = existing?.id ?? randomUUID();
  await db.query(
    `INSERT INTO application_receipts(id,applicant_id,job_id,url,selector,acknowledgement,screenshot,mime_type,observed_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT(job_id) DO NOTHING`,
    [
      id,
      owner,
      jobId,
      input.url,
      input.selector,
      input.text,
      content,
      `image/${proof![1]}`,
      input.observedAt,
    ],
  );
  await confirmSubmission(db, owner, jobId, id);
  return { confirmed: true, receiptId: id };
}
