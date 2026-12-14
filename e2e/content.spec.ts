import { expect, test } from '@playwright/test';
import { consoleErrors, signIn } from './helpers';

test('an administrator loads the PPB HPT list from the FHIR CodeSystem JSON', async ({ page }) => {
  const errors = consoleErrors(page);
  await signIn(page, 'ADMINISTRATOR');
  await page.goto('/content');
  await page.getByRole('tab', { name: 'Code sets' }).click();
  const card = page.locator('.card').filter({ has: page.getByRole('heading', { name: 'Load a code list release' }) });
  await card.getByLabel('Code list').selectOption('hpt');
  await card.getByRole('textbox', { name: 'Release' }).fill('PPB-HPT-E2E');
  const json = {
    resourceType: 'CodeSystem',
    id: 'HPT',
    concept: [
      { code: 'Catalog', display: 'Catalog', active: true },
      { code: 'AC10001', display: 'Metformin', active: true },
      { code: 'GE10002', display: 'Metformin 500 mg Oral Tablet', active: true },
      { code: 'PH100', display: 'Medistatin 100000 mcg Oral Suspension', active: true },
    ],
  };
  await card.locator('#codes-file').setInputFiles({ name: 'hpt.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(json)) });
  await card.getByRole('button', { name: 'Check file' }).click();
  const result = page.locator('.card').filter({ has: page.getByRole('heading', { name: 'What this file would change' }) }).last();
  await expect(result).toContainText('2 rows');
  await expect(result).toContainText('2 skipped');
  await card.getByRole('button', { name: 'Load PPB-HPT-E2E' }).click();
  await expect(page.getByText('Loaded. The import is recorded below.')).toBeVisible();
  expect(errors).toEqual([]);
});

test('a pharmacist publishes a knowledge release for CliniTrack, then withdraws it', async ({ page }) => {
  const errors = consoleErrors(page);
  await signIn(page, 'PHARMACIST');
  await page.goto('/content#releases');
  await expect(page.getByRole('tab', { name: 'Knowledge releases' })).toHaveAttribute('aria-selected', 'true');
  const card = page.locator('.card').filter({ has: page.getByRole('heading', { name: 'Publish a release' }) });
  await expect(card).toContainText(/Release \d{4}\.\d{2}\.\d+ would hold/);
  const publish = card.getByRole('button', { name: 'Publish release' });
  await expect(publish).toBeDisabled();
  await card.getByLabel('Why this release').fill('First release for the browser test');
  await publish.click();
  await expect(card.getByText('Release published.')).toBeVisible();
  await expect(card).toContainText('Nothing has changed since release');

  const row = page.locator('tbody tr').first();
  await expect(row).toContainText('First release for the browser test');
  await expect(row).toContainText('Published');
  await row.getByRole('button', { name: 'Withdraw' }).click();
  const confirm = page.locator('.card').filter({ has: page.getByRole('heading', { name: /Withdraw release/ }) });
  await confirm.getByLabel('Why withdraw it').fill('Browser test clean-up');
  await confirm.getByRole('button', { name: /^Withdraw \d/ }).click();
  await expect(row).toContainText('Withdrawn');
  expect(errors).toEqual([]);
});
