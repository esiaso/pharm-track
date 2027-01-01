import { expect, test } from '@playwright/test';
import { createServer, Server } from 'node:http';
import { AddressInfo } from 'node:net';
import { API, consoleErrors, signIn } from './helpers';

const ADMIN = { 'x-user-id': 'admin-1', 'x-user-roles': 'ADMINISTRATOR', 'x-facility-id': 'FAC-1' };
const item = (itemCode: string, name: string, innName: string, atcCode: string, hptCode: string | null = null) => ({
  itemCode, name, brandName: name.split(' ')[0], unit: 'Tablet', packSize: '100', isActive: true, isControlled: false, hptCode,
  generic: { innName, strength: '500 mg', dosageForm: 'Tablet', route: 'Oral', atcCode, controlledSchedule: 'NONE' },
});
const ITEMS = [item('ITM-1', 'Panadol 500 mg', 'Paracetamol', 'N02BE01', 'GE10177'), item('ITM-2', 'Glucophage 500 mg', 'Metformin hydrochloride', 'A10BA02'), item('ITM-3', 'Zzz 500 mg', 'Unlisted', 'A10BA02')];
const MEDICINES = [
  { code: 'DRG-PCM', name: 'Paracetamol 500 mg tablet', active: true, hptCode: 'GE10177', atcCode: 'N02BE01' },
  { code: 'DRG-MET', name: 'Metformin 500 mg tablet', active: true, hptCode: 'GE10002', atcCode: 'A10BA02' },
];

test.describe('SupplyTrack items', () => {
  let other: Server;
  test.beforeAll(async ({ request }) => {
    // Stands in for both systems, with the answers of their item and medicine lists.
    other = createServer((req, res) => {
      const body = req.url!.includes('/hmis/items') ? { items: ITEMS, total: ITEMS.length } : { medicines: MEDICINES };
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    });
    await new Promise<void>((ok) => other.listen(0, '127.0.0.1', ok));
    const baseUrl = `http://127.0.0.1:${(other.address() as AddressInfo).port}/api/v1`;
    for (const [system, protocol] of [['supplytrack', 'hmis-api'], ['clinitrack', 'synergyone']]) {
      const r = await request.put(`${API}/connectors/${system}`, { headers: ADMIN, data: { protocol, baseUrl, secret: 'a-browser-test-key', ...(system === 'clinitrack' ? { inboundSecret: 'a-browser-test-token-in' } : {}) } });
      expect(r.ok(), await r.text()).toBe(true);
    }
  });
  test.afterAll(async ({ request }) => {
    for (const system of ['supplytrack', 'clinitrack']) await request.delete(`${API}/connectors/${system}`, { headers: ADMIN });
    other.close();
  });

  test('a pharmacist pulls the items, matches one and leaves one out', async ({ page }) => {
    const errors = consoleErrors(page);
    await signIn(page, 'PHARMACIST');
    await page.goto('/formulary#items');
    await page.getByRole('button', { name: 'Pull from SupplyTrack' }).click();
    const row = (code: string) => page.getByRole('row', { name: new RegExp(`^${code} `) });
    await expect(row('ITM-1')).toContainText('In formulary');
    await expect(row('ITM-1')).toContainText('GE10177');

    await expect(row('ITM-2')).toContainText('Unmatched');
    await row('ITM-2').getByRole('button', { name: /^Metformin 500 mg tablet/ }).click();
    await expect(row('ITM-2')).toContainText('In formulary');
    await expect(row('ITM-2')).toContainText('chosen by pharm-1');

    await row('ITM-3').getByRole('button', { name: 'Leave out ITM-3' }).click();
    await expect(page.getByRole('button', { name: 'Left out (1)' })).toBeVisible();
    await page.getByRole('button', { name: 'Unmatched (0)' }).click();
    await expect(page.getByText('No unmatched items.')).toBeVisible();

    await page.getByRole('tab', { name: 'Medicines' }).click();
    await page.getByPlaceholder(/^Name, brand, internal code/).fill('itm-2');
    await page.getByRole('button', { name: 'Search', exact: true }).click();
    await expect(page.getByRole('row', { name: /^ITM-2 Metformin/ })).toBeVisible();
    expect(errors).toEqual([]);
  });
});

test('HPT and ATC codes are looked up by name on the forms', async ({ page }) => {
  await signIn(page, 'PHARMACIST');
  await page.goto('/patients/PAT-LOOKUP');
  await page.getByRole('button', { name: 'Record allergy' }).click();
  const atc = page.getByRole('combobox', { name: 'Drug class (ATC code)' });
  await atc.fill('penicillins');
  await expect(page.getByRole('listbox', { name: /matches/ }).getByRole('option')).toHaveCount(2);
  await atc.press('ArrowDown');
  await atc.press('Enter');
  await expect(atc).toHaveValue('J01C');
  await expect(page.getByLabel('Agent')).toHaveValue('Beta-lactam antibacterials, penicillins');

  await page.getByLabel('Type').selectOption('DRUG');
  await page.getByRole('combobox', { name: 'Drug (HPT code)' }).fill('amoxi');
  await page.getByRole('option', { name: /GE10160 Amoxicillin/ }).click();
  await expect(page.getByLabel('Agent')).toHaveValue('Amoxicillin 500 mg capsule');
  await page.getByRole('button', { name: 'Save allergy' }).click();
  await expect(page.getByRole('button', { name: 'Record allergy' })).toBeVisible();
  await expect(page.getByText('Amoxicillin 500 mg capsule').first()).toBeVisible();

  await page.getByRole('button', { name: 'Report adverse reaction' }).click();
  await page.getByRole('combobox', { name: 'Suspected drug (HPT code)' }).fill('nothing like this');
  await expect(page.getByText('No medicine in the formulary matches.')).toBeVisible();
});
