import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';

const url = 'https://boards.greenhouse.io/acme/jobs/1001';
const html = `<!doctype html><html><head><title>Synthetic Greenhouse application</title></head><body><form id="application_form"><div class="field"><label for="first_name">First name *</label><input id="first_name" required></div><div class="field"><label for="email">Email *</label><input id="email" type="email" required></div><div class="field"><label for="authorization">Are you authorized to work? *</label><select id="authorization" required><option value="">Please select</option><option value="1">Yes</option><option value="0">No</option></select></div><div class="field"><label for="resume">Resume *</label><input type="file" id="resume" accept=".txt" required></div><div class="field"><label for="transcript">Optional transcript</label><input type="file" id="transcript"></div><button type="submit">Submit Application</button></form><script>window.clicks=0;document.querySelector('form').addEventListener('submit',e=>{e.preventDefault();window.clicks++;document.body.innerHTML='<div id="application_confirmation">Thank you for applying! Your application has been received.</div>';});</script></body></html>`;
test('the actual extension reader fills native fields and a file, validates, submits once and extracts selector plus acknowledgement', async ({
  page,
}) => {
  await page.route('https://boards.greenhouse.io/**', (r) =>
    r.fulfill({ contentType: 'text/html', body: html }),
  );
  await page.goto(url);
  const source = (await readFile('extension/greenhouse.js', 'utf8')).replace(
    'export async function greenhousePage',
    'window.greenhousePage = async function',
  );
  await page.addScriptTag({ content: source });
  const scan = await page.evaluate(() =>
    (window as any).greenhousePage('scan'),
  );
  expect(scan.fields).toHaveLength(5);
  expect(scan.fields.find((f: any) => f.fieldId === 'resume').required).toBe(
    true,
  );
  const prepared = {
    snapshot: scan,
    values: {
      first_name: 'Alice',
      email: 'alice@example.com',
      authorization: 'Yes',
    },
    files: {
      resume: {
        filename: 'resume.txt',
        mimeType: 'text/plain',
        sha256: createHash('sha256').update('Synthetic resume').digest('hex'),
        base64: Buffer.from('Synthetic resume').toString('base64'),
      },
    },
  };
  await page.evaluate(
    (p) => (window as any).greenhousePage('fill', p),
    prepared,
  );
  await expect(page.getByLabel('First name *', { exact: true })).toHaveValue(
    'Alice',
  );
  await expect(page.getByLabel('Are you authorized to work? *')).toHaveValue(
    '1',
  );
  await page
    .getByLabel('Resume *', { exact: true })
    .setInputFiles({
      name: 'resume.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('Changed contents with the same filename'),
    });
  await expect(
    page.evaluate(
      (p) => (window as any).greenhousePage('validate', p),
      prepared,
    ),
  ).rejects.toThrow(/attached file changed/);
  await page.evaluate(
    (p) => (window as any).greenhousePage('fill', p),
    prepared,
  );
  await page.evaluate(
    (p) => (window as any).greenhousePage('validate', p),
    prepared,
  );
  await page.evaluate(
    (p) => (window as any).greenhousePage('submit', p),
    prepared,
  );
  const receipt = await page.evaluate(() =>
    (window as any).greenhousePage('receipt'),
  );
  expect(receipt.selector).toBe('#application_confirmation');
  expect(receipt.text).toContain('Thank you for applying');
  expect(await page.evaluate(() => (window as any).clicks)).toBe(1);
});

test('a changed restriction or manually changed answer prevents the extension final click', async ({
  page,
}) => {
  await page.route('https://boards.greenhouse.io/**', (r) =>
    r.fulfill({ contentType: 'text/html', body: html }),
  );
  await page.goto(url);
  await page.addScriptTag({
    content: (await readFile('extension/greenhouse.js', 'utf8')).replace(
      'export async function greenhousePage',
      'window.greenhousePage = async function',
    ),
  });
  const scan = await page.evaluate(() =>
      (window as any).greenhousePage('scan'),
    ),
    prepared = { snapshot: scan, values: { first_name: 'Alice' }, files: {} };
  await page.evaluate(
    (p) => (window as any).greenhousePage('fill', p),
    prepared,
  );
  await page.getByLabel('First name *', { exact: true }).fill('Changed');
  await expect(
    page.evaluate(
      (p) => (window as any).greenhousePage('validate', p),
      prepared,
    ),
  ).rejects.toThrow(/reviewed answer changed/);
  await page.evaluate(() =>
    document.querySelector('form')!.append(
      Object.assign(document.createElement('p'), {
        textContent: 'U.S. citizenship is required.',
      }),
    ),
  );
  await expect(
    page.evaluate((p) => (window as any).greenhousePage('submit', p), prepared),
  ).rejects.toThrow(/form changed/);
  expect(await page.evaluate(() => (window as any).clicks)).toBe(0);
});
