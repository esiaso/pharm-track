import { expect, test } from '@playwright/test';
import { consoleErrors, receivePrescription, signIn } from './helpers';

const STAND_IN = 'http://localhost:4000/api/v1/stand-in/eqms';

test('staff pick a counter, then call, park, recall, send on and complete Marezi tokens', async ({ page, request }) => {
  // The administrator switches the panel on and names the pharmacy's Marezi counters.
  await signIn(page, 'ADMINISTRATOR');
  await page.goto('/settings');
  const card = page.getByRole('form', { name: 'Marezi queue' });
  await card.getByLabel('Show the Marezi queue panel on the dispensing screen').check();
  await card.getByLabel('Facility code at CliniTrack').fill('DEMO');
  await card.getByLabel('Marezi counter number').fill('21');
  await card.getByLabel('Counter name').fill('Pharmacy window 1');
  await card.getByRole('button', { name: 'Save queue settings' }).click();
  await expect(card.getByText('Saved.')).toBeVisible();
  await expect(card.getByText('Panel on', { exact: true })).toBeVisible();

  // Two patients take tokens at the kiosk; CliniTrack sends one prescription with its token.
  await request.post(`${STAND_IN}/reset`);
  const t1 = await (await request.post(`${STAND_IN}/tokens`, { data: { tokenNumber: 'P201', fileNumber: 'SYN-0201', encounterId: 'ENC-Q1' } })).json();
  await request.post(`${STAND_IN}/tokens`, { data: { tokenNumber: 'P202', fileNumber: null } });
  const { orderId, externalId } = await receivePrescription(request, { patientId: 'PAT-Q1', encounterId: 'ENC-Q1', queue: { tokenId: t1.tokenId, tokenNumber: 'P201' } });

  await page.context().clearCookies();
  const errors = consoleErrors(page);
  await signIn(page, 'PHARMACIST');
  await page.goto('/dispensing');
  const panel = page.getByRole('region', { name: 'Marezi queue' });
  await expect(panel.getByText('Choose the counter you are at')).toBeVisible();
  await panel.getByLabel('My counter').selectOption({ label: 'Pharmacy window 1' });
  await expect(panel.getByText('Waiting (2)')).toBeVisible();
  await expect(panel.getByRole('link', { name: 'PAT-Q1' })).toBeVisible();
  // The dispensing queue shows the token beside the patient.
  await expect(page.locator('tr', { hasText: externalId }).getByText('P201')).toBeVisible();
  await page.screenshot({ path: 'test-results/queue-01-waiting.png', fullPage: true });

  // Call next: P201, with the patient's fill to open.
  await panel.getByRole('button', { name: 'Call next' }).click();
  await expect(panel.locator('.eq-token')).toHaveText('P201');
  await expect(panel.getByText('File SYN-0201')).toBeVisible();
  await expect(panel.getByRole('link', { name: 'PAT-Q1' })).toHaveAttribute('href', `/dispensing/${orderId}`);
  await expect(panel.getByLabel('My counter')).toBeDisabled();
  await expect(panel.getByRole('button', { name: 'Call next' })).toBeDisabled();
  await page.screenshot({ path: 'test-results/queue-02-serving.png', fullPage: true });

  // Send the patient on to the cashier with the same token.
  await expect(panel.getByLabel('Send on to')).toHaveValue('CASH');
  await panel.getByRole('button', { name: 'Send on' }).click();
  await expect(panel.getByText(/Sent on to Cashier as C001; Marezi moved the token there/)).toBeVisible();

  // P202 out of turn: no file number yet. Park it, recall it, complete it.
  await panel.locator('li', { hasText: 'P202' }).getByRole('button', { name: 'Call' }).click();
  await expect(panel.locator('.eq-token')).toHaveText('P202');
  await expect(panel.getByText('This token has no file number yet')).toBeVisible();
  await panel.getByRole('button', { name: 'Standby' }).click();
  await expect(panel.getByText('On hold (1)')).toBeVisible();
  await page.screenshot({ path: 'test-results/queue-03-on-hold.png', fullPage: true });
  await panel.locator('li', { hasText: 'P202' }).getByRole('button', { name: 'Recall' }).click();
  await expect(panel.locator('.eq-token')).toHaveText('P202');
  await panel.getByRole('button', { name: 'Complete' }).click();
  await expect(panel.getByText('Nobody. Call the next token')).toBeVisible();
  await expect(panel.getByText('Waiting (0)')).toBeVisible();
  expect(errors).toEqual([]);
});
