import { test, expect, type APIRequestContext } from '@playwright/test';

async function emailLink(request: APIRequestContext, email: string, index = 0) {
  let messages: { text: string }[] = [];
  await expect
    .poll(async () => {
      messages = (
        await (
          await request.get(
            `/__fixtures/account-emails?email=${encodeURIComponent(email)}`,
          )
        ).json()
      ).messages;
      return messages.length;
    })
    .toBeGreaterThan(index);
  return messages[index].text.match(
    /http:\/\/localhost:3048\/#(?:verify-email|reset-password)\/[A-Za-z0-9_-]{43}/,
  )![0];
}

test('signup and recovery work through emailed links on desktop and mobile', async ({
  page,
  request,
  browser,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(msg.text());
  });
  await page.goto('/#signup');
  await expect(page).toHaveTitle(/Jobapply/i);
  await expect(page.locator('vite-error-overlay')).toHaveCount(0);
  await expect(
    page.getByRole('heading', { name: 'Create your account', exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole('button', { name: 'Continue with Google' }),
  ).toBeVisible();
  const email = `browser-${Date.now()}@example.com`;
  await page.getByLabel('Email', { exact: true }).fill(email);
  await page.getByRole('button', { name: 'Email me a sign-up link' }).click();
  await expect(page.getByRole('status')).toContainText(
    'a sign-up link will arrive',
  );
  const link = await emailLink(request, email);
  await page.goto(link);
  await expect(
    page.getByRole('heading', { name: 'Choose your password' }),
  ).toBeVisible();
  await expect(page.getByText(email, { exact: true })).toBeVisible();
  await expect(page).toHaveURL(/#verify-email$/);
  await page.screenshot({
    path: '/tmp/jobapply-signup-desktop.png',
    fullPage: true,
  });

  await page
    .getByLabel('Password', { exact: true })
    .fill('initial-browser-password');
  await page
    .getByLabel('Confirm password', { exact: true })
    .fill('different-browser-password');
  await page
    .getByRole('button', { name: 'Create account', exact: true })
    .click();
  await expect(page.getByRole('alert')).toHaveText('Passwords do not match.');
  await page
    .getByLabel('Confirm password', { exact: true })
    .fill('initial-browser-password');
  await page
    .getByRole('button', { name: 'Create account', exact: true })
    .click();
  await expect(
    page.getByRole('heading', { name: 'Positions', exact: true }),
  ).toBeVisible();
  await page.getByRole('link', { name: 'Extension setup and account' }).click();
  await page.getByRole('button', { name: 'Sign out', exact: true }).click();
  await page.getByRole('link', { name: 'Forgot password?' }).click();
  await expect(
    page.getByRole('heading', { name: 'Forgot your password?', exact: true }),
  ).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByLabel('Email', { exact: true }).fill(email);
  await page.getByRole('button', { name: 'Send reset link' }).click();
  await expect(page.getByRole('status')).toContainText(
    'a password-reset link will arrive',
  );
  await page.goto(await emailLink(request, email, 1));
  await expect(
    page.getByRole('heading', { name: 'Reset your password', exact: true }),
  ).toBeVisible();
  await expect(page).toHaveURL(/#reset-password$/);
  await page
    .getByLabel('Password', { exact: true })
    .fill('updated-browser-password');
  await page
    .getByLabel('Confirm password', { exact: true })
    .fill('updated-browser-password');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    390,
  );
  await page.screenshot({
    path: '/tmp/jobapply-reset-mobile.png',
    fullPage: true,
  });
  await page.getByRole('button', { name: 'Save new password' }).click();
  await expect(page.getByRole('status')).toContainText('Password updated');
  await page.getByRole('link', { name: 'Back to sign in' }).click();
  await expect(
    page.getByRole('heading', { name: 'Your job ledger', exact: true }),
  ).toBeVisible();
  await page.getByLabel('Email', { exact: true }).fill(email);
  await page
    .getByLabel('Password', { exact: true })
    .fill('updated-browser-password');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(
    page.getByRole('heading', { name: 'Positions', exact: true }),
  ).toBeVisible();
  const other = await browser.newContext(),
    replay = await other.newPage();
  await replay.goto(link);
  await expect(replay.getByRole('alert')).toContainText(
    'expired or was already used',
  );
  await expect(
    replay.getByRole('link', { name: 'Request a new sign-up link' }),
  ).toBeVisible();
  await other.close();
  expect(errors.filter((e) => !e.includes('401 (Unauthorized)'))).toEqual([]);
});
