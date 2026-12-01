import { test, expect } from '@playwright/test';

test('settings connects a Hunter account, switches provider, persists a profile and attachment, and handles cancelled Google consent', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/#setup');
  await expect(page).toHaveTitle(/Jobapply/i);
  await page.getByLabel('Email', { exact: true }).fill('preview@example.com');
  await page.getByLabel('Password').fill('preview-password-only');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(
    page.getByRole('heading', { name: 'Settings', exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole('heading', { name: 'Integrations', exact: true }),
  ).toBeVisible();
  const hunter = page.locator('.connection-card').filter({
    has: page.getByRole('heading', { name: 'Hunter', exact: true }),
  });
  await hunter.getByText('Connect account', { exact: true }).click();
  await hunter.getByLabel('Account label').fill('My Hunter account');
  await hunter
    .getByLabel('API key', { exact: true })
    .fill('fixture-hunter-key');
  await hunter.getByRole('button', { name: 'Connect and verify' }).click();
  await expect(
    hunter.getByText('Connected · My Hunter account', { exact: true }),
  ).toBeVisible();
  await page.getByRole('radio', { name: 'Hunter', exact: true }).check();
  await expect(page.getByRole('status')).toContainText('Hunter selected');
  await page.reload();
  await expect(
    page.getByRole('radio', { name: 'Hunter', exact: true }),
  ).toBeChecked();
  await page.getByLabel('First name', { exact: true }).fill('Alice');
  await page.getByLabel('Last name', { exact: true }).fill('Example');
  await page
    .getByLabel('Application email', { exact: true })
    .fill('alice@example.com');
  await page.getByLabel('Default résumé').setInputFiles({
    name: 'resume.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('Synthetic resume for fixture testing.'),
  });
  await page.getByRole('button', { name: 'Save application profile' }).click();
  await expect(
    page.getByText('Application profile saved.', { exact: true }),
  ).toBeVisible();
  await page.reload();
  await expect(page.getByLabel('First name', { exact: true })).toHaveValue(
    'Alice',
  );
  await expect(page.getByText(/Current: resume.txt/)).toBeVisible();
  await page.getByText('Manage manual contacts (0)', { exact: true }).click();
  await page.getByLabel('Company domain', { exact: true }).fill('acme.example');
  await page.getByLabel('Name', { exact: true }).fill('Avery Taylor');
  await page.getByLabel('Title', { exact: true }).fill('Recruiter');
  await page
    .getByLabel('LinkedIn profile (optional)')
    .fill('https://www.linkedin.com/in/avery');
  await page.getByRole('button', { name: 'Add contact', exact: true }).click();
  await expect(page.getByText('Avery Taylor · Recruiter')).toBeVisible();
  await page.getByLabel('Device name', { exact: true }).fill('QA laptop');
  await page
    .getByRole('button', { name: 'Create pairing token', exact: true })
    .click();
  await page.getByRole('button', { name: 'Hide token', exact: true }).click();
  await page
    .getByRole('checkbox', { name: 'Application access', exact: true })
    .check();
  await expect(
    page.getByRole('checkbox', { name: 'Application access', exact: true }),
  ).toBeEnabled();
  await page.reload();
  await expect(
    page.getByRole('checkbox', { name: 'Application access', exact: true }),
  ).toBeChecked();
  await page.screenshot({
    path: '/tmp/jobapply-settings-desktop.png',
    fullPage: true,
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth))
    .toBe(390);
  await page.screenshot({
    path: '/tmp/jobapply-settings-mobile.png',
    fullPage: true,
  });
  await page.route('https://accounts.google.com/**', async (route) => {
    const u = new URL(route.request().url()),
      state = u.searchParams.get('state');
    await route.fulfill({
      status: 302,
      headers: {
        location: `http://localhost:3048/api/oauth/google/callback?state=${state}&error=access_denied`,
      },
      body: '',
    });
  });
  await page
    .getByRole('button', { name: 'Connect Gmail', exact: true })
    .click();
  await expect(
    page.getByText(
      'Connection cancelled. You can try again whenever you’re ready.',
      { exact: true },
    ),
  ).toBeVisible();
  await hunter.getByRole('button', { name: 'Disconnect', exact: true }).click();
  await expect(
    page.getByRole('radio', { name: 'Manual contacts', exact: true }),
  ).toBeChecked();
  expect(errors).toEqual([]);
});

test('a document ticket accepts an attachment and resumes the application', async ({
  page,
}) => {
  await page.goto('/#tickets');
  await page.getByLabel('Email', { exact: true }).fill('preview@example.com');
  await page.getByLabel('Password').fill('preview-password-only');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(
    page.getByRole('heading', { name: /Attach Resume/ }),
  ).toBeVisible();
  await page.getByLabel('Required attachment').setInputFiles({
    name: 'requested.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('Synthetic requested attachment.'),
  });
  await page.getByRole('button', { name: 'Attach and resume' }).click();
  await expect(
    page.getByText('No open tickets.', { exact: true }),
  ).toBeVisible();
});
