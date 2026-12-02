import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { id } from '../../shared/contracts.js';
import { applicationProfile } from '../../shared/applications.js';
import type { Database } from '../db.js';
import { HttpError } from '../ledger.js';
import { configuredModelCaller } from '../model.js';
import {
  assertWorker,
  attachDocument,
  retryUnsupportedForm,
  authorizeSubmit,
  claimWorker,
  nextApplication,
  pause,
  prepareApplication,
  recordReceipt,
  saveDocument,
  ownedJob,
} from './worker.js';
import { configuredUserOutreachDeps } from '../integrations/runtime.js';
import { handleOutreachEvent } from '../outreach/worker.js';
import { reconcileSubmission } from '../identity/queue.js';
import type { GoogleConfig } from '../integrations/google.js';

type Owner = (req: FastifyRequest, mutation?: boolean) => Promise<string>;
export async function registerApplicationRoutes(
  app: FastifyInstance,
  db: Database,
  auth: {
    dashboardOwner: Owner;
    extensionOwner: (req: FastifyRequest, owner: string) => Promise<string>;
  },
  integrations: GoogleConfig = {},
) {
  app.get('/api/applications/settings', async (req) => {
    const owner = await auth.dashboardOwner(req);
    const settings = (
      await db.query(
        `SELECT s.profile,d.id,d.filename FROM application_settings s LEFT JOIN application_documents d ON d.id=s.resume_id AND d.applicant_id=s.applicant_id WHERE s.applicant_id=$1`,
        [owner],
      )
    ).rows[0];
    return {
      profile: applicationProfile.parse(settings?.profile ?? {}),
      resume: settings?.id
        ? { id: settings.id, filename: settings.filename }
        : null,
    };
  });
  app.put('/api/applications/settings', async (req) => {
    const owner = await auth.dashboardOwner(req, true);
    const input = z
      .object({ profile: applicationProfile, resumeId: id.nullable() })
      .parse(req.body);
    if (
      input.resumeId &&
      !(
        await db.query(
          'SELECT id FROM application_documents WHERE applicant_id=$1 AND id=$2',
          [owner, input.resumeId],
        )
      ).rows.length
    )
      throw new HttpError(404, 'Resume not found');
    await db.query(
      `INSERT INTO application_settings(applicant_id,profile,resume_id) VALUES($1,$2,$3) ON CONFLICT(applicant_id) DO UPDATE SET profile=$2,resume_id=$3,updated_at=now()`,
      [owner, JSON.stringify(input.profile), input.resumeId],
    );
    return { saved: true };
  });
  app.post(
    '/api/applications/documents',
    { bodyLimit: 8_100_000 },
    async (req) =>
      saveDocument(db, await auth.dashboardOwner(req, true), req.body),
  );
  app.post('/api/applications/tickets/:id/attach', async (req) =>
    attachDocument(
      db,
      await auth.dashboardOwner(req, true),
      id.parse((req.params as { id: string }).id),
      z.object({ documentId: id }).parse(req.body).documentId,
    ),
  );
  app.post('/api/applications/tickets/:id/retry', async (req) =>
    retryUnsupportedForm(
      db,
      await auth.dashboardOwner(req, true),
      id.parse((req.params as { id: string }).id),
    ),
  );
  app.post(
    '/api/applications/jobs/:id/reconcile',
    { bodyLimit: 8_100_000 },
    async (req) => {
      const owner = await auth.dashboardOwner(req, true),
        jobId = id.parse((req.params as { id: string }).id);
      const input = z
        .discriminatedUnion('outcome', [
          z.object({ outcome: z.literal('not_submitted') }),
          z.object({
            outcome: z.literal('confirmed'),
            url: z.url(),
            text: z.string(),
            screenshot: z.string().max(7_000_000),
          }),
        ])
        .parse(req.body);
      if (input.outcome === 'not_submitted') {
        await reconcileSubmission(db, owner, jobId, input);
        return { reconciled: true };
      }
      const result = await recordReceipt(
        db,
        owner,
        jobId,
        {
          ...input,
          selector: 'manual-review',
          observedAt: new Date().toISOString(),
        },
        true,
      );
      if (!result.confirmed)
        throw new HttpError(
          400,
          'Provide the employer confirmation URL, acknowledgement text and a PNG or JPEG screenshot',
        );
      try {
        await handleOutreachEvent(
          await configuredUserOutreachDeps(db, owner, jobId, integrations),
          { name: 'application.confirmed', applicantId: owner, jobId },
        );
      } catch {
        req.log.warn('Receipt saved; outreach will retry on sweep');
      }
      return result;
    },
  );
  app.get('/api/applications/jobs/:id/receipt', async (req) => {
    const owner = await auth.dashboardOwner(req),
      jobId = id.parse((req.params as { id: string }).id);
    await ownedJob(db, owner, jobId);
    const receipt = (
      await db.query(
        'SELECT id,url,selector,acknowledgement,observed_at AS "observedAt" FROM application_receipts WHERE applicant_id=$1 AND job_id=$2',
        [owner, jobId],
      )
    ).rows[0];
    return { receipt: receipt ?? null };
  });
  app.get('/api/applications/receipts/:id', async (req, reply) => {
    const owner = await auth.dashboardOwner(req),
      receipt = (
        await db.query(
          'SELECT * FROM application_receipts WHERE applicant_id=$1 AND id=$2',
          [owner, id.parse((req.params as { id: string }).id)],
        )
      ).rows[0];
    if (!receipt) throw new HttpError(404, 'Receipt not found');
    return reply.type(receipt.mime_type).send(Buffer.from(receipt.screenshot));
  });
  const root = '/api/extension/:ownerId/worker';
  async function worker(req: FastifyRequest, job = false) {
    const params = req.params as { ownerId: string; jobId?: string },
      owner = id.parse(params.ownerId);
    await auth.extensionOwner(req, owner);
    const token = req.headers.authorization!.slice(7);
    const { hashToken } = await import('../auth.js');
    const pairing = (
      await db.query(
        'SELECT id,worker_enabled FROM pairing_tokens WHERE applicant_id=$1 AND token_hash=$2 AND revoked_at IS NULL',
        [owner, hashToken(token)],
      )
    ).rows[0];
    if (!pairing?.worker_enabled)
      throw new HttpError(
        403,
        'Enable application access for this extension in Settings',
      );
    const workerId = id.parse(req.headers['x-worker-id']);
    const jobId = job ? id.parse(params.jobId) : undefined;
    return { owner, pairingId: pairing.id as string, workerId, jobId };
  }
  app.post(`${root}/next`, async (req) => {
    const w = await worker(req);
    await claimWorker(db, w.owner, w.pairingId, w.workerId);
    return nextApplication(db, w.owner);
  });
  app.post(`${root}/heartbeat`, async (req) => {
    const w = await worker(req);
    await assertWorker(db, w.owner, w.pairingId, w.workerId);
    return { alive: true };
  });
  for (const action of ['prepare', 'submit', 'receipt', 'unsupported'] as const)
    app.post(
      `${root}/jobs/:jobId/${action}`,
      { bodyLimit: 8_100_000 },
      async (req) => {
        const w = await worker(req, true);
        await assertWorker(db, w.owner, w.pairingId, w.workerId, w.jobId);
        const jobId = w.jobId!;
        const deps = { answers: { callModel: configuredModelCaller(db) } };
        if (action === 'prepare')
          return prepareApplication(db, w.owner, jobId, req.body, deps);
        if (action === 'submit')
          return authorizeSubmit(db, w.owner, jobId, req.body, deps);
        if (action === 'unsupported') {
          const job = await ownedJob(db, w.owner, jobId);
          if (job.status === 'submitting')
            throw new HttpError(
              409,
              'Record the uncertain submit outcome first',
            );
          const detail = z
            .object({ detail: z.string().trim().min(1).max(1000).optional() })
            .parse(req.body ?? {}).detail;
          await pause(
            db,
            w.owner,
            jobId,
            'unsupported_form',
            detail
              ? `Form reader: ${detail} Retry with the updated extension, or defer and complete manually.`
              : 'The extension could not safely read or fill this application. Retry with the updated extension, or defer and complete manually.',
            'defer',
          );
          return { paused: true };
        }
        const result = await recordReceipt(db, w.owner, jobId, req.body);
        if (result.confirmed) {
          // The committed receipt is the boundary; a failed lookup never undoes confirmation.
          try {
            await handleOutreachEvent(
              await configuredUserOutreachDeps(
                db,
                w.owner,
                jobId,
                integrations,
              ),
              { name: 'application.confirmed', applicantId: w.owner, jobId },
            );
          } catch {
            req.log.warn(
              'Confirmed application saved; outreach will retry on sweep',
            );
          }
        }
        return result;
      },
    );
}
