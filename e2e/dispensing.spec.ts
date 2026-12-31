import { expect, test } from '@playwright/test';
import { API, consoleErrors, forbidExternalRequests, receivePrescription, signIn } from './helpers';

test('a pharmacist verifies and dispenses a prescription from CliniTrack, then gets Zebra labels', async ({ page, request }) => {
  const { externalId } = await receivePrescription(request);
  const errors = consoleErrors(page);
  const noExternal = forbidExternalRequests(page);
  await signIn(page, 'PHARMACIST');

  await page.goto('/dispensing');
  await expect(page.getByRole('heading', { name: 'Dispensing queue' })).toBeVisible();
  const row = page.getByRole('row').filter({ hasText: externalId });
  await expect(row).toBeVisible();
  await row.getByRole('link').first().click();

  await expect(page.getByRole('heading', { name: /PAT-1/ })).toBeVisible();
  await page.getByRole('button', { name: 'Run checks and verify' }).click();
  await expect(page.getByRole('heading', { name: 'Dispense', exact: true })).toBeVisible();

  await page.getByLabel('Quantity').fill('60');
  await page.getByRole('button', { name: 'Dispense', exact: true }).click();
  await expect(page.getByText(/^Dispensed\. Stock deduction and billing/)).toBeVisible();

  const dispensed = page.locator('.table-wrap').filter({ hasText: 'Batch' });
  await expect(dispensed.getByRole('row')).toHaveCount(3); // header + two batches (earliest expiry first, 40 + 20)
  await expect(page.getByRole('heading', { name: 'Zebra labels' })).toBeVisible();

  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download ZPL file' }).click();
  const zpl = await (await download).path().then((p) => require('node:fs').readFileSync(p!, 'utf8') as string);
  expect(zpl).toContain('^XA');
  expect(zpl).toContain('Metformin');

  noExternal();
  expect(errors).toEqual([]);
});

test('the pharmacist sees SupplyTrack stock before dispensing, and it moves with a dispense and a ward return', async ({ page, request }) => {
  const { externalId } = await receivePrescription(request, {
    patientId: 'PAT-STOCK',
    items: [
      { ref: 'L1', hptCode: 'PH10348', atcCode: 'C08CA01', dose: 5, doseUnit: 'mg', frequency: 'OD', frequencyPerDay: 1, route: 'ORAL', durationDays: 30, quantity: 30 },
      { ref: 'L2', hptCode: 'GE10160', atcCode: 'J01CA04', dose: 500, doseUnit: 'mg', frequency: 'TDS', frequencyPerDay: 3, route: 'ORAL', durationDays: 7, quantity: 21 },
    ],
  });
  const errors = consoleErrors(page);
  await signIn(page, 'PHARMACIST');
  await page.goto('/dispensing');
  await page.getByRole('row').filter({ hasText: externalId }).getByRole('link').first().click();
  // Shown already before verification.
  await expect(page.getByText(/^1,040 tablet in stock/)).toBeVisible();
  await page.getByRole('button', { name: 'Run checks and verify' }).click();
  await page.getByRole('button', { name: 'Dispense', exact: true }).click();
  await expect(page.getByText(/^Dispensed\. Stock deduction and billing/)).toBeVisible();

  await page.getByRole('navigation').getByRole('link', { name: 'Ward returns' }).click();
  await page.getByLabel('File or prescription number').fill('PAT-STOCK');
  await page.getByRole('button', { name: 'Find medicines' }).click();
  const save = page.getByRole('button', { name: 'Record return' });
  await page.getByRole('spinbutton', { name: /Units back: Amlodipine/ }).fill('31');
  await expect(page.getByText('Whole units, up to 30')).toBeVisible();
  await expect(save).toBeDisabled();
  await page.getByRole('spinbutton', { name: /Units back: Amlodipine/ }).fill('12');
  await page.getByRole('row').filter({ hasText: 'Amoxicillin' }).getByRole('button', { name: 'All' }).click();
  await page.getByLabel('Ward', { exact: true }).fill('Ward 3B');
  await page.getByLabel('Reason').fill('Patient discharged');
  await page.getByRole('checkbox').check();
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/ward-returns.png`, fullPage: true });
  await save.click();
  await expect(page.getByText(/^2 medicines returned from Ward 3B/)).toBeVisible();
  await expect(page.getByText('12 of 30 already returned')).toBeVisible();
  await expect(page.getByRole('row').filter({ hasText: 'Amoxicillin' })).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('a pharmacist adds stock, sees it in the store at once, and is told when SupplyTrack refuses', async ({ page }) => {
  const errors = consoleErrors(page);
  await signIn(page, 'PHARMACIST');
  await page.goto('/stock');
  await page.getByLabel('Medicine', { exact: true }).fill('paracetamol');
  await page.getByRole('button', { name: 'Find medicine' }).click();
  await page.getByRole('button', { name: /^Choose Paracetamol/ }).first().click();
  const now = page.getByText(/in this pharmacy now/);
  await expect(now).toContainText('1,040');
  const save = page.getByRole('button', { name: 'Add stock' });
  await expect(save).toBeDisabled();
  await page.getByLabel('Batch number').fill('NEW-77');
  await page.getByLabel('Expiry date').fill('2020-01-31');
  await expect(page.getByText('This batch has expired.')).toBeVisible();
  await page.getByLabel('Expiry date').fill('2099-08-31');
  await page.getByLabel(/^Quantity/).fill('200');
  await page.getByLabel('Where it came from').fill('Loan from Town Pharmacy');
  await page.getByRole('checkbox').check();
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/add-stock.png`, fullPage: true });
  await save.click();
  await expect(page.getByRole('status')).toContainText('200 tablet of Paracetamol');
  await expect(now).toContainText('1,240');
  await expect(page.getByRole('row').filter({ hasText: 'NEW-77' }).first()).toBeVisible();
  expect(errors).toEqual([]);

  // The same batch with another expiry date: SupplyTrack's reason is shown and nothing is lost from the form.
  await page.getByLabel('Batch number').fill('NEW-77');
  await page.getByLabel('Expiry date').fill('2099-09-30');
  await page.getByLabel(/^Quantity/).fill('10');
  await page.getByLabel('Where it came from').fill('Loan from Hill Pharmacy');
  await page.getByRole('checkbox').check();
  await save.click();
  await expect(page.getByRole('alert').filter({ hasText: 'already exists with expiry 2099-08-31' })).toBeVisible();
  await expect(page.getByLabel('Batch number')).toHaveValue('NEW-77');
});

test('an item that is short says so, and a failed stock check does not block the order', async ({ page, request }) => {
  const { orderId } = await receivePrescription(request, { patientId: 'PAT-SHORT' });
  await signIn(page, 'PHARMACIST');
  // One handler throughout: swapping it could cut off a stock check still on its way.
  let answering = true;
  await page.route('**/stock', async (route) => {
    if (!answering) return route.fulfill({ status: 503, json: { message: 'Service unavailable' } });
    const res = await route.fetch();
    const body = await res.json();
    Object.assign(body.items[0].options[0], { status: 'LOW', available: 25, usable: 15 });
    return route.fulfill({ response: res, json: body });
  });
  await page.goto(`/dispensing/${orderId}`);
  await expect(page.getByText('Low stock')).toBeVisible();
  await expect(page.getByText(/10 more expire before the course ends/)).toBeVisible();
  await page.getByRole('button', { name: 'Run checks and verify' }).click();
  await expect(page.getByText(/^Only 15 tablet can be dispensed now/)).toBeVisible();
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/stock-while-dispensing.png`, fullPage: true });
  answering = false;
  await page.getByRole('button', { name: 'Check stock again' }).click();
  await expect(page.getByText(/Stock levels could not be read/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Dispense', exact: true })).toBeEnabled();
});

test('where the facility allows it, a pharmacist records a consultant override of a hard stop', async ({ page, request }) => {
  const admin = { 'x-user-id': 'admin-1', 'x-user-roles': 'ADMINISTRATOR', 'x-facility-id': 'FAC-1' };
  expect((await request.put(`${API}/facilities/FAC-1/profile`, { headers: admin, data: { name: 'Riverside Clinic', allowHardStopOverride: true } })).ok()).toBe(true);

  // Ibuprofen with a gastric ulcer: a hard stop the prescriber's consultant already overrode at prescribing.
  const items = [{ ref: 'L1', hptCode: 'GE10403', atcCode: 'M01AE01', dose: 400, doseUnit: 'mg', frequency: 'TDS', frequencyPerDay: 3, route: 'ORAL', durationDays: 3, quantity: 9 }];
  const context = { ageMonths: 480, weightKg: 70, diagnoses: [{ system: 'ICD10', code: 'K25.9' }] };
  const check = await request.post(`${API}/safety/check`, { headers: { 'x-user-id': 'clinitrack', 'x-user-roles': 'SYSTEM', 'x-facility-id': 'FAC-1' }, data: { patientId: 'PAT-HS', facilityId: 'FAC-1', context, items: items.map(({ ref, hptCode, dose, doseUnit, frequencyPerDay, route }) => ({ ref, hptCode, dose, doseUnit, frequencyPerDay, route })) } });
  expect(check.ok()).toBe(true);
  const key = (await check.json()).consultantOverridable[0];
  const { externalId } = await receivePrescription(request, {
    patientId: 'PAT-HS',
    context,
    items,
    overrides: [{ key, reason: 'Short course with PPI cover, reviewed', authorisedBy: 'dr.consultant' }],
  });

  await signIn(page, 'PHARMACIST');
  await page.goto('/dispensing');
  await page.getByRole('row').filter({ hasText: externalId }).getByRole('link').first().click();
  await page.getByRole('button', { name: 'Run checks and verify' }).click();

  const verify = page.getByRole('button', { name: 'Verify with overrides' });
  await expect(page.getByText(/This facility lets a consultant authorise an override/)).toBeVisible();
  await expect(verify).toBeDisabled();
  await page.getByLabel(/Consultant who authorised overriding/).fill('dr.consultant');
  await page.getByLabel(/Clinical reason for overriding/).fill('Consultant confirmed by phone, PPI given');
  await verify.click();
  await expect(page.getByRole('heading', { name: 'Dispense', exact: true })).toBeVisible();
  await expect(page.getByText(/authorised by consultant dr\.consultant/).first()).toBeVisible();
});

test('staff see the patient’s name and file number instead of CliniTrack’s id', async ({ page, request }) => {
  const patientId = '5b0f7c1e-2d34-4c7a-9a51-0f6f6f1c2ab3';
  const { externalId } = await receivePrescription(request, { patientId, patient: { name: 'Akinyi Otieno', fileNumber: 'F-000123' } });
  await signIn(page, 'PHARMACIST');

  await page.goto('/dispensing');
  const row = page.getByRole('row').filter({ hasText: externalId });
  await expect(row).toContainText('Akinyi Otieno');
  await expect(row).toContainText('F-000123');
  await expect(page.getByText(patientId)).toHaveCount(0);
  await row.getByRole('link').first().click();
  await expect(page.getByRole('heading', { name: 'Akinyi Otieno · F-000123 · First fill' })).toBeVisible();

  await page.goto('/patients');
  await page.getByLabel('File number').fill('f-000123');
  await page.getByRole('button', { name: 'Open' }).click();
  await expect(page.getByRole('heading', { name: 'Akinyi Otieno' })).toBeVisible();
  await expect(page.getByText(patientId)).toHaveCount(0);
});
