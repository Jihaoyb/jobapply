import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
const jobUrl = 'https://job-boards.greenhouse.io/future/jobs/4745515005';
const readSource = async () =>
  (await readFile('extension/capture-reader.js', 'utf8')).replace(
    'export function readPosting',
    'window.readPosting=function',
  );

test('employer capture uses structured data or a matching Greenhouse role title, never ATS branding or a guessed slug', async ({
  page,
}) => {
  let html = '';
  await page.route('https://job-boards.greenhouse.io/**', (r) =>
    r.fulfill({ contentType: 'text/html', body: html }),
  );
  for (const example of [
    {
      body: '<title>Job Application for Applied AI Engineer at Future</title><h1>Applied AI Engineer</h1>',
      employer: 'Future',
    },
    {
      body: '<title>Job Application for Engineer at Research at Acme &amp; Sons</title><h1>Engineer at Research</h1>',
      employer: 'Acme & Sons',
    },
    {
      body: '<title>Greenhouse</title><meta property="og:site_name" content="Greenhouse"><h1>Engineer</h1>',
      employer: '',
    },
    {
      body: '<title>Job Application for Different role at Wrong Company</title><h1>Engineer</h1>',
      employer: '',
    },
    {
      body: '<title>Job Application for Engineer at Future</title><h1>Engineer</h1><script type="application/ld+json">{"@graph":[{"@type":["Thing","JobPosting"],"title":"Engineer","hiringOrganization":{"name":"Canonical Company"},"description":"<p>Build software.</p>"}]}</script>',
      employer: 'Canonical Company',
    },
    {
      body: '<h1>Engineer</h1><script type="application/ld+json">[{"@type":"JobPosting","hiringOrganization":[{"name":"Acme"}]}]</script>',
      employer: 'Acme',
    },
  ]) {
    html = example.body;
    await page.goto(jobUrl);
    await page.addScriptTag({ content: await readSource() });
    const result = await page.evaluate(() => (window as any).readPosting());
    expect(result.employer).toBe(example.employer);
    expect(result.applicationUrl).toBe(jobUrl);
  }
});

test('MongoDB careers capture uses company metadata and separates role from location', async ({
  page,
}) => {
  const html =
    '<title>Software Engineer</title><meta property="og:site_name" content="MongoDB"><meta property="og:title" content="Software Engineer"><h1>Software Engineer<span>United States</span></h1>';
  await page.route('https://**/*', (route) =>
    route.fulfill({ contentType: 'text/html', body: html }),
  );
  for (const [url, employer, title] of [
    [
      'https://www.mongodb.com/careers/jobs/8065483',
      'MongoDB',
      'Software Engineer',
    ],
    [
      'https://mongodb.com/careers/jobs/8065483',
      'MongoDB',
      'Software Engineer',
    ],
    [
      'https://www.mongodb.com.evil.example/careers/jobs/8065483',
      '',
      'Software EngineerUnited States',
    ],
    [
      'https://www.mongodb.com/blog/example',
      '',
      'Software EngineerUnited States',
    ],
  ]) {
    await page.goto(url);
    await page.addScriptTag({ content: await readSource() });
    const result = await page.evaluate(() => (window as any).readPosting());
    expect(result.employer).toBe(employer);
    expect(result.title).toBe(title);
    expect(result.applicationUrl).toBe(url);
  }
});

test('reopening a blank unsent draft detects employer while preserving manual values and capture ID', async ({
  page,
}) => {
  const files = new Set([
    'popup.html',
    'popup.js',
    'core.js',
    'capture-reader.js',
    'popup.css',
  ]);
  await page.route('https://extension-fixture.example/**', async (route) => {
    const file = new URL(route.request().url()).pathname.slice(1);
    if (!files.has(file)) return route.abort();
    await route.fulfill({
      contentType: file.endsWith('.html')
        ? 'text/html'
        : file.endsWith('.css')
          ? 'text/css'
          : 'text/javascript',
      body: await readFile(`extension/${file}`, 'utf8'),
    });
  });
  await page.addInitScript(
    ({ jobUrl }) => {
      (window as any).detectorCalls = 0;
      (window as any).chrome = {
        tabs: {
          query: async () => [{ id: 1, url: jobUrl, title: 'Application' }],
        },
        storage: {
          local: {
            get: async () => ({
              pairing: { serverUrl: 'https://fixture.example' },
            }),
          },
          session: {
            set: async () => {},
            get: async (key: string) => ({
              [key]: {
                data: {
                  employer: '',
                  title: 'My edited title',
                  discoveryUrl: jobUrl,
                  applicationUrl: jobUrl,
                  postingText: 'My edited text',
                  clientCaptureId: 'same-capture-id',
                },
              },
            }),
          },
        },
        runtime: {
          sendMessage: async (message: any) => {
            (window as any).sentCapture = message;
            return { result: {} };
          },
        },
        scripting: {
          executeScript: async ({ func }: any) => {
            (window as any).detectorCalls++;
            if (func.name !== 'readPosting') throw Error('Wrong detector');
            return [
              {
                result: {
                  employer: 'Future',
                  title: 'Other title',
                  postingText: 'Other text',
                },
              },
            ];
          },
        },
      };
    },
    { jobUrl },
  );
  await page.goto('https://extension-fixture.example/popup.html');
  await expect(page.getByLabel('Employer', { exact: true })).toHaveValue(
    'Future',
  );
  await expect(page.getByLabel('Role', { exact: true })).toHaveValue(
    'My edited title',
  );
  await expect(page.getByLabel('Posting text', { exact: true })).toHaveValue(
    'My edited text',
  );
  expect(await page.evaluate(() => (window as any).detectorCalls)).toBe(1);
  await page.screenshot({
    path: '/tmp/jobapply-employer-capture.png',
    fullPage: true,
  });
  await page.getByRole('button', { name: 'Yes, save posting' }).click();
  await expect(page.getByRole('status')).toHaveText(
    'Posting saved. It is ready in your dashboard.',
  );
  expect(
    await page.evaluate(
      () => (window as any).sentCapture.draft.clientCaptureId,
    ),
  ).toBe('same-capture-id');
});
