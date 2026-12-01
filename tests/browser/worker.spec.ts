import { test, expect } from '@playwright/test';
// The shipped MV3 worker is plain JavaScript; exercise it with a browser-backed Chrome facade.
// @ts-expect-error extension modules deliberately do not depend on the server TS build
import { runApplicationAction } from '../../extension/worker.js';

test('extension worker through the real API fills, submits, captures proof and confirms the ledger exactly once', async ({
  page,
  request,
}) => {
  const login = await request.post('/api/login', {
    headers: { origin: 'http://localhost:3048' },
    data: {
      email: 'worker-preview@example.com',
      password: 'preview-password-only',
    },
  });
  expect(login.ok()).toBe(true);
  const headers = { origin: 'http://localhost:3048' };
  const pair = await (
    await request.post('/api/pairings', {
      headers,
      data: { label: 'Synthetic browser worker' },
    })
  ).json();
  expect(
    (
      await request.patch(`/api/pairings/${pair.id}`, {
        headers,
        data: { workerEnabled: true },
      })
    ).ok(),
  ).toBe(true);
  await request.put('/api/applications/settings', {
    headers,
    data: {
      profile: {
        firstName: 'Alice',
        lastName: 'Example',
        email: 'alice@example.com',
      },
      resumeId: null,
    },
  });
  const job = await (
    await request.post('/api/jobs', {
      headers,
      data: {
        clientCaptureId: crypto.randomUUID(),
        title: 'Software Engineer',
        employer: 'Northwind Fixture',
        discoveryUrl: 'https://example.com/worker',
        applicationUrl:
          'https://boards.greenhouse.io/northwindfixture/jobs/1234',
        postingText:
          'Build reliable software. Remote within the United States.',
      },
    })
  ).json();
  await page.route('https://boards.greenhouse.io/**', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><title>Synthetic application</title><form id="application_form"><label for="first">First name *</label><input id="first" required><label for="email">Email *</label><input id="email" type="email" required><button type="submit">Submit Application</button></form><script>window.submits=0;document.querySelector("form").onsubmit=e=>{e.preventDefault();window.submits++;document.body.innerHTML="<div id=application_confirmation>Thank you for applying! Your application has been received.</div>";};</script>',
    }),
  );
  const session: Record<string, unknown> = {},
    prior = (globalThis as any).chrome;
  (globalThis as any).chrome = {
    storage: {
      local: {
        get: async () => ({
          pairing: {
            serverUrl: 'http://localhost:3048',
            applicantId: pair.applicantId,
            token: pair.token,
          },
        }),
      },
      session: {
        get: async (key: string) => ({ [key]: session[key] }),
        set: async (value: Record<string, unknown>) =>
          Object.assign(session, value),
      },
    },
    tabs: {
      update: async (_id: number, props: { url: string }) =>
        page.goto(props.url),
      get: async () => ({ id: 1, windowId: 1 }),
      query: async () => [{ id: 1 }],
      captureVisibleTab: async () =>
        `data:image/png;base64,${(await page.screenshot()).toString('base64')}`,
    },
    scripting: {
      executeScript: async (options: any) => [
        {
          result: await page.evaluate(
            async ({ source, args }) => {
              const fn = (0, eval)(`(${source})`);
              return fn(...args);
            },
            { source: options.func.toString(), args: options.args },
          ),
        },
      ],
    },
  };
  try {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (input, options) => {
      const response = await originalFetch(input, options);
      if (String(input).endsWith('/worker/next'))
        throw new Error('Simulated lost dequeue response');
      return response;
    }) as typeof fetch;
    try {
      await expect(runApplicationAction('worker-next', 1)).rejects.toThrow(
        'Simulated lost dequeue response',
      );
    } finally {
      globalThis.fetch = originalFetch;
    }
    await runApplicationAction('worker-next', 1);
    expect(page.url()).toBe(job.applicationUrl);
    const prepared = await runApplicationAction('worker-prepare', 1);
    expect(prepared.message).toContain('Form filled');
    await expect(page.getByLabel('First name *', { exact: true })).toHaveValue(
      'Alice',
    );
    const submitted = await runApplicationAction('worker-submit', 1);
    expect(submitted.message).toContain('Application confirmed');
    expect(await page.evaluate(() => (window as any).submits)).toBe(1);
    const proof = await (
      await request.get(`/api/applications/jobs/${job.id}/receipt`)
    ).json();
    expect(proof.receipt.selector).toBe('#application_confirmation');
    expect(
      (
        await request.get(`/api/applications/receipts/${proof.receipt.id}`)
      ).headers()['content-type'],
    ).toContain('image/png');
    const events = await (await request.get('/api/events')).json();
    expect(
      events.events.filter(
        (e: any) => e.jobId === job.id && e.name === 'application.confirmed',
      ),
    ).toHaveLength(1);
    const report = await (await request.get('/api/report')).json();
    expect(report.coverage.clockSource).toBe('derived');
  } finally {
    (globalThis as any).chrome = prior;
  }
});
