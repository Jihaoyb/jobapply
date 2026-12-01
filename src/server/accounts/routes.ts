import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Database } from '../db.js';
import { HttpError } from '../ledger.js';
import type { AccountService } from './service.js';
import { issueSession, sessionName, sessionOptions } from './session.js';

const email = z.string().trim().toLowerCase().pipe(z.email().max(320));
const token = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
const purpose = z.enum(['signup', 'reset']);
const password = z.string().min(12, 'Use at least 12 characters').max(1000);
export async function registerAccountRoutes(
  app: FastifyInstance,
  db: Database,
  service: AccountService,
  config: { origin: string; production: boolean },
) {
  const csrf = (req: FastifyRequest) => {
    if (req.headers.origin !== config.origin)
      throw new HttpError(403, 'Dashboard origin required');
  };
  for (const action of ['signup', 'forgot-password'] as const)
    app.post(
      `/api/auth/${action}`,
      { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } },
      async (req, reply) => {
        csrf(req);
        const input = z.object({ email }).parse(req.body);
        await service.requestEmail(
          input.email,
          action === 'signup' ? 'signup' : 'reset',
        );
        // Delivery is durable and asynchronous; the response never reveals account existence.
        reply.code(202);
        setImmediate(
          () =>
            void service
              .drainEmails()
              .catch(() => console.warn('Account email queue will retry')),
        );
        return {
          message:
            action === 'signup'
              ? 'If this address can be registered, a sign-up link will arrive shortly. Already have an account? Sign in or reset your password.'
              : 'If an account exists for this address, a password-reset link will arrive shortly.',
        };
      },
    );
  app.post(
    '/api/auth/token',
    { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } },
    async (req) => {
      csrf(req);
      const input = z.object({ token, purpose }).parse(req.body);
      return service.inspectToken(input.token, input.purpose);
    },
  );
  app.post(
    '/api/auth/verify-email',
    { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } },
    async (req, reply) => {
      csrf(req);
      const input = z.object({ token, password }).parse(req.body),
        result = await service.complete(input.token, 'signup', input.password);
      await issueSession(db, req, reply, result.applicantId, config.production);
      return result;
    },
  );
  app.post(
    '/api/auth/reset-password',
    { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } },
    async (req, reply) => {
      csrf(req);
      const input = z.object({ token, password }).parse(req.body);
      await service.complete(input.token, 'reset', input.password);
      reply.clearCookie(
        sessionName(config.production),
        sessionOptions(config.production),
      );
      return { reset: true };
    },
  );
  const timer = setInterval(
    () =>
      void service
        .drainEmails()
        .catch(() => console.warn('Account email queue will retry')),
    15000,
  );
  timer.unref();
  app.addHook('onClose', async () => {
    clearInterval(timer);
    await service.close();
  });
}
