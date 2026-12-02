import { test, expect } from '@playwright/test';
test('model outage explains the action required and retains retry and manual review', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/#eligibility');
  await page
    .getByLabel('Email', { exact: true })
    .fill('diagnostics-preview@example.com');
  await page
    .getByLabel('Password', { exact: true })
    .fill('preview-password-only');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(
    page.getByRole('heading', { name: 'Eligibility', exact: true }),
  ).toBeVisible();
  await expect(page.locator('.eligibility-rationale')).toContainText(
    'OpenAI rejected the API key (HTTP 401)',
  );
  await expect(
    page.getByRole('button', { name: 'Retry Sol', exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole('button', { name: 'Eligible — continue', exact: true }),
  ).toBeVisible();
  await expect(page.getByText('Never expose raw provider text')).toHaveCount(0);
  await page.screenshot({
    path: '/tmp/jobapply-model-error-desktop.png',
    fullPage: true,
  });
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    390,
  );
  await page.screenshot({
    path: '/tmp/jobapply-model-error-mobile.png',
    fullPage: true,
  });
  expect(errors).toEqual([]);
});
