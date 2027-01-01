import { expect, test } from '@playwright/test';
import { consoleErrors, forbidExternalRequests, receivePrescription, signIn } from './helpers';

const shot = (name: string) => (process.env.SHOTS ? `${process.env.SHOTS}/${name}.png` : null);

test('a medicine is sold over the counter, and dispensed once the cashier has taken the payment', async ({ page, request }) => {
  const errors = consoleErrors(page);
  const noExternal = forbidExternalRequests(page);
  await signIn(page, 'PHARMACIST');
  await page.goto('/');
  await page.getByRole('navigation').getByRole('link', { name: 'Over the counter' }).click();
  await expect(page.getByRole('heading', { name: 'Over the counter' })).toBeVisible();
  const bill = page.getByRole('button', { name: 'Bill in CliniTrack' });
  await expect(bill).toBeDisabled();

  await page.getByRole('button', { name: 'New customer' }).click();
  await page.getByLabel('First name').fill('Achieng');
  await page.getByLabel('Last name').fill('Odhiambo');
  await page.getByLabel('Sex').selectOption('FEMALE');
  await page.getByLabel('Age (years)').fill('34');
  await page.getByLabel('Medicine', { exact: true }).fill('amox');
  await page.getByRole('button', { name: 'Find medicine' }).click();
  await expect(page.getByText(/^No medicine that may be sold over the counter matches/)).toBeVisible();
  await page.getByLabel('Medicine', { exact: true }).fill('paracetamol');
  await page.getByRole('button', { name: 'Find medicine' }).click();
  await page.getByRole('button', { name: /^Add Paracetamol/ }).click();
  await page.getByLabel(/^Quantity/).fill('18');
  await page.getByLabel('Instructions (optional)').fill('After food');
  if (shot('otc-sale')) await page.screenshot({ path: shot('otc-sale')!, fullPage: true });
  await bill.click();
  const notice = page.getByRole('status').filter({ hasText: 'is billed in CliniTrack' });
  await expect(notice).toContainText('KES 150.00 to pay');
  const orderNumber = /RX-\d+/.exec((await notice.textContent())!)![0];
  const row = page.getByRole('row').filter({ hasText: orderNumber });
  await expect(row).toContainText('Unpaid');
  await expect(row).toContainText('Achieng Odhiambo');

  await notice.getByRole('link', { name: 'Open the sale' }).click();
  await page.getByRole('button', { name: 'Run checks and verify' }).click();
  const dispense = page.getByRole('button', { name: 'Dispense', exact: true });
  await expect(page.getByText(/^The customer pays first\./)).toBeVisible();
  await expect(dispense).toBeDisabled();
  if (shot('otc-waiting-for-payment')) await page.screenshot({ path: shot('otc-waiting-for-payment')!, fullPage: true });

  expect((await request.post('http://localhost:4000/api/v1/stand-in/cashier/pay', { data: { orderNumber } })).ok()).toBe(true);
  await page.getByRole('button', { name: 'Check billing again' }).click();
  await expect(page.getByText('Clear to dispense')).toBeVisible();
  await expect(page.getByText(/Receipt RCT-00077/)).toBeVisible();
  await dispense.click();
  await expect(page.getByText(/^Dispensed\. Stock deduction and billing/)).toBeVisible();
  noExternal();
  expect(errors).toEqual([]);
});

test('a customer CliniTrack already knows is offered instead of a second file', async ({ page }) => {
  await signIn(page, 'PHARMACIST');
  await page.goto('/otc');
  await page.getByRole('button', { name: 'New customer' }).click();
  await page.getByLabel('First name').fill('Baraka');
  await page.getByLabel('Last name').fill('Mwangi');
  await page.getByLabel('Sex').selectOption('MALE');
  await page.getByLabel('Age (years)').fill('38');
  await page.getByLabel('Phone (optional)').fill('0722000111');
  await page.getByLabel('Medicine', { exact: true }).fill('paracetamol');
  await page.getByRole('button', { name: 'Find medicine' }).click();
  await page.getByRole('button', { name: /^Add Paracetamol/ }).click();
  await page.getByLabel(/^Quantity/).fill('6');
  await page.getByRole('button', { name: 'Bill in CliniTrack' }).click();
  await expect(page.getByText(/already has a customer like this one/)).toBeVisible();
  await page.getByRole('button', { name: 'Use this file' }).click();
  await expect(page.getByText(/F-000501/)).toBeVisible();
  await page.getByRole('button', { name: 'Bill in CliniTrack' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'is billed in CliniTrack' })).toContainText('Baraka Mwangi');
});

test('an unpaid prescription asks for a reason before it is dispensed', async ({ page, request }) => {
  const { orderId } = await receivePrescription(request, {
    patientId: 'PAT-UNPAID',
    items: [{ ref: 'UNPAID-1', hptCode: 'GE10160', atcCode: 'J01CA04', dose: 500, doseUnit: 'mg', frequency: 'TDS', frequencyPerDay: 3, route: 'ORAL', durationDays: 7, quantity: 21 }],
  });
  await signIn(page, 'PHARMACIST');
  await page.goto(`/dispensing/${orderId}`);
  const billing = page.getByRole('region', { name: 'Billing' });
  await expect(billing).toContainText('Not clear');
  await expect(billing).toContainText('KES 150.00 to pay at the cashier');
  await page.getByRole('button', { name: 'Run checks and verify' }).click();
  const dispense = page.getByRole('button', { name: 'Dispense', exact: true });
  await expect(dispense).toBeDisabled();
  await page.getByLabel('Reason for dispensing before the billing is clear').fill('Pays on discharge');
  if (shot('dispense-unpaid')) await page.screenshot({ path: shot('dispense-unpaid')!, fullPage: true });
  await dispense.click();
  await expect(page.getByText(/^Dispensed\. Stock deduction and billing/)).toBeVisible();
  await expect(page.getByText(/Dispensed before the billing was clear.*Pays on discharge/)).toBeVisible();
});
