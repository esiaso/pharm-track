import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('an administrator tests, changes and resets the SupplyTrack connection', async ({ page }) => {
  await signIn(page, 'ADMINISTRATOR');
  await page.goto('/connectors');
  const card = page.getByRole('region', { name: 'SupplyTrack' });
  await expect(card.getByText('These come from the server settings.')).toBeVisible();
  await card.getByRole('button', { name: 'Test connection' }).click();
  await expect(card.getByText('Address: OK')).toBeVisible();

  await card.getByRole('button', { name: 'Change' }).click();
  await card.getByLabel('Address').fill('http://localhost:5999/api/v1');
  await card.getByLabel('Key PharmTrack sends').fill('a-browser-test-key');
  await card.getByRole('button', { name: 'Test before saving' }).click();
  await expect(card.getByText(/could not be reached at http:\/\/localhost:5999/)).toBeVisible();

  await card.getByLabel('Address').fill('http://localhost:5000/api/v1');
  await card.getByRole('button', { name: 'Save' }).click();
  await expect(card.getByText(/Saved here .* by admin-1/)).toBeVisible();
  await expect(card.getByText('Set, saved here')).toBeVisible();
  await expect(card.getByText('Address: OK')).toBeVisible(); // tested again after saving

  await card.getByRole('button', { name: 'Use the server settings instead' }).click();
  await expect(card.getByText('These come from the server settings.')).toBeVisible();
});

test('a pharmacist cannot open the connectors', async ({ page }) => {
  await signIn(page, 'PHARMACIST');
  await page.goto('/connectors');
  await expect(page.getByText('Only a system administrator can set up connectors.')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Connectors' })).toHaveCount(0);
});
