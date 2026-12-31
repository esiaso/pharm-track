import { expect, test } from '@playwright/test';
import { consoleErrors, receivePrescription, signIn } from './helpers';

test('staff see the full name and file number, and find the patient by file number', async ({ page, request }) => {
  const patientId = 'a423c3ae-0000-4000-8000-000000000001';
  const { externalId } = await receivePrescription(request, { patientId, patientName: 'Akinyi Grace Otieno', patientFileNumber: 'DEMO/2026/000092' });
  const errors = consoleErrors(page);
  await signIn(page, 'PHARMACIST');

  await page.goto('/dispensing');
  const row = page.getByRole('row').filter({ hasText: externalId });
  await expect(row).toContainText('Akinyi Grace Otieno');
  await expect(row).toContainText('File DEMO/2026/000092');
  await expect(row).not.toContainText(patientId);

  await row.getByRole('link').first().click();
  await expect(page.getByRole('heading', { name: /Akinyi Grace Otieno · First fill/ })).toBeVisible();

  await page.goto('/patients');
  await page.getByLabel('File number').fill('demo/2026/000092');
  await page.getByRole('button', { name: 'Open' }).click();
  await expect(page).toHaveURL(new RegExp(`/patients/${patientId}`));
  await expect(page.getByRole('heading', { name: 'Akinyi Grace Otieno' })).toBeVisible();

  await page.goto('/refills');
  await page.getByLabel('File number or patient id').fill('DEMO/2026/000092');
  await page.getByLabel('File number or patient id').press('Enter');
  await expect(page.getByRole('row').filter({ hasText: 'Akinyi Grace Otieno' })).toHaveCount(1);
  expect(errors).toEqual([]);
});
