import { expect, test } from '@playwright/test';
import { consoleErrors, forbidExternalRequests, receivePrescription, signIn } from './helpers';

const SCREENS: [string, RegExp][] = [
  ['/', /Overview/],
  ['/dispensing', /Dispensing queue/],
  ['/refills', /Refills/],
  ['/returns', /Ward returns/],
  ['/stock', /Add stock/],
  ['/patients', /Patients/],
  ['/formulary', /Formulary/],
  ['/reports', /Reports/],
  ['/content', /Clinical content/],
  ['/integrations', /Integrations/],
  ['/privacy', /Data protection/],
  ['/settings', /Settings/],
];

test('every screen loads for an administrator, with nothing loaded from outside', async ({ page }) => {
  const errors = consoleErrors(page);
  const noExternal = forbidExternalRequests(page);
  await signIn(page, 'ADMINISTRATOR');
  for (const [path, heading] of SCREENS) {
    await page.goto(path);
    await expect(page.getByRole('heading', { level: 1 }).first(), path).toHaveText(heading);
  }
  noExternal();
  expect(errors).toEqual([]);
});

test('the menu follows the role', async ({ page }) => {
  await signIn(page, 'PHARMACY_TECHNICIAN', 'tech-1');
  await page.goto('/');
  const nav = page.getByRole('navigation');
  await expect(nav.getByRole('link', { name: 'Dispensing' })).toBeVisible();
  await expect(nav.getByRole('link', { name: 'Reports' })).toHaveCount(0);
  await expect(nav.getByRole('link', { name: 'Data protection' })).toHaveCount(0);
});

test('Ctrl+K search jumps to a screen', async ({ page }) => {
  await signIn(page, 'PHARMACIST');
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible();
  await page.keyboard.press('Control+k');
  await page.keyboard.type('refil');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/refills$/);
});

test('dark mode is remembered', async ({ page }) => {
  await signIn(page, 'PHARMACIST');
  await page.goto('/');
  const html = page.locator('html');
  const before = await html.getAttribute('data-theme');
  await page.getByRole('button', { name: /theme|dark|light/i }).first().click();
  const after = await html.getAttribute('data-theme');
  expect(after).not.toBe(before);
  await page.reload();
  await expect(html).toHaveAttribute('data-theme', after!);
});

test('the overview counts refills by status and links to that list', async ({ page }) => {
  await signIn(page, 'PHARMACIST');
  await page.goto('/');
  const overdue = page.locator('.stat-card').filter({ hasText: 'Refills overdue' });
  await expect(overdue.locator('.stat-value')).toHaveText(/^\d[\d,]*$/);
  await overdue.getByRole('link').click();
  await expect(page).toHaveURL(/\/refills\?status=OVERDUE/);
  await expect(page.getByLabel('Status')).toHaveValue('OVERDUE');
});

test('the search box finds a prescription by its number and a medicine by name', async ({ page, request }) => {
  const { externalId } = await receivePrescription(request, { patientId: 'PAT-SEARCH' });
  const errors = consoleErrors(page);
  await signIn(page, 'PHARMACIST');
  await page.goto('/');
  const box = page.getByRole('textbox', { name: 'Search' });
  const results = page.locator('.search-results');

  await box.fill(externalId.toLowerCase());
  await expect(results.getByRole('button', { name: new RegExp(`Prescription ${externalId}`) })).toBeVisible();
  await box.press('Enter');
  await expect(page.getByRole('heading', { name: /PAT-SEARCH/ })).toBeVisible();

  await box.fill('metf');
  await results.getByRole('button', { name: /Metformin/ }).first().click();
  await expect(page).toHaveURL(/\/formulary\/[0-9a-f-]+$/);

  await box.fill('PAT-');
  await expect(results).toContainText('Patients need the full file number, prescriptions the full number');
  expect(errors).toEqual([]);
});

test('signing in: the login page takes a development user back to the page they asked for', async ({ page }) => {
  const errors = consoleErrors(page);
  await page.goto('/refills');
  await expect(page).toHaveURL(/\/login\?returnTo=%2Frefills$/);
  await expect(page.getByRole('navigation')).toHaveCount(0);
  await page.getByLabel('User id').fill('tech-9');
  await page.getByLabel('Role').selectOption('PHARMACY_TECHNICIAN');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/refills$/);
  await expect(page.getByRole('heading', { level: 1 }).first()).toHaveText(/Refills/);
  await expect(page.locator('.user-btn')).toContainText('tech-9');

  await page.locator('.user-btn').click();
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(/\/login/);
  expect(errors).toEqual([]);
});

test('sidebar sections fold away and stay folded', async ({ page }) => {
  await signIn(page, 'ADMINISTRATOR');
  await page.goto('/');
  const nav = page.getByRole('navigation');
  const admin = nav.getByRole('button', { name: 'Administration' });
  await expect(admin).toHaveAttribute('aria-expanded', 'false');
  await expect(nav.getByRole('link', { name: 'Settings' })).toBeHidden();
  await admin.click();
  await expect(nav.getByRole('link', { name: 'Settings' })).toBeVisible();

  const pharmacy = nav.getByRole('button', { name: 'Pharmacy' });
  await pharmacy.click();
  await expect(nav.getByRole('link', { name: 'Refills' })).toBeHidden();
  await page.reload();
  await expect(nav.getByRole('button', { name: 'Pharmacy' })).toHaveAttribute('aria-expanded', 'false');
  await expect(nav.getByRole('link', { name: 'Settings' })).toBeVisible();

  // Opening a page in a folded section unfolds it.
  await page.goto('/reports');
  await expect(nav.getByRole('link', { name: 'Reports' })).toBeVisible();
});
