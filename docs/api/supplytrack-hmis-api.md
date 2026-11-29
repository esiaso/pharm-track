# PharmTrack → SupplyTrack on SupplyTrack's HMIS API

SupplyTrack (sil_procurement) does not implement PharmTrack's proposed contract
([supplytrack-contract.md](supplytrack-contract.md)): it has no reservations,
batch query, returns or stock-out report endpoints for other systems. What it
offers PharmTrack is its **HMIS pull / push API** (its README, "HMIS pull / push
API: stores, prices, stock after dispensing"). With
`SUPPLYTRACK_PROTOCOL=hmis-api` PharmTrack uses that. The default,
`pharmtrack-v1`, leaves the proposed contract as it was.

## Setting it up

In **SupplyTrack**:

1. *API clients*: create a key with the **`hmis`** scope, acting as a service
   user with the **HMIS (integration)** role (it needs `pharmacy.dispense` and
   `billing.read`) and the pharmacy stores PharmTrack dispenses from.
2. *HMIS integration → Mappings*: map each PharmTrack store id to a store
   (LOCATION), unless the ids already are SupplyTrack store codes, and each PPB
   HPT code to an item or generic (DRUG), unless the item code or GTIN already is
   the HPT code.

In **PharmTrack**:

| Setting | Value |
|---|---|
| `SUPPLYTRACK_PROTOCOL` | `hmis-api` |
| `SUPPLYTRACK_BASE_URL` | SupplyTrack's API, e.g. `http://localhost:3000/api/v1` |
| `SUPPLYTRACK_API_KEY` | the key from step 1 (`silp_…`), sent as `x-api-key` |
| `SUPPLYTRACK_BATCHES` | `untracked` until SupplyTrack publishes batches (below) |

## How dispensing maps

| PharmTrack step | SupplyTrack call |
|---|---|
| Batches for FEFO | `GET /integration/hmis/stock?storeCode=&item=` (not in SupplyTrack yet, see 1 below). With `SUPPLYTRACK_BATCHES=untracked`: one placeholder batch `SUPPLYTRACK-FEFO`, and SupplyTrack picks the real batches. |
| Reserve | `POST /integration/hmis/pricelist/item` to check the item exists and is active in that store. Nothing is held; the reservation id carries the store, item, quantity and reference. |
| Commit (outbox) | `POST /integration/hmis/stocklevel` `{ reference, storeCode, dispensedOn, lines: [{ item: <HPT>, quantity }] }`. SupplyTrack takes the stock FEFO. The reference is a hash of PharmTrack's key (SupplyTrack allows 60 characters), so a retry is a duplicate there. |
| Release | Nothing to release. |
| Return to stock | Not available: a dead letter saying to adjust the stock in SupplyTrack. |
| Stock-out report | Not available: a dead letter; download the report as CSV. |

## What SupplyTrack needs for the full contract

In order of importance; each is a small endpoint on SupplyTrack's
`/integration/hmis` controller with the same API key:

1. **Batches for an item in a store**: `GET /integration/hmis/stock?storeCode=&item=`
   → `{ "batches": [{ "batchNumber", "expiryDate", "quantityAvailable" }] }`,
   usable stock only (not on hold, quarantined or expired; less reserved). Its
   `inventory/stock` query already has this; it is just not open to API keys.
   PharmTrack's adapter calls it as soon as it exists.
2. **Dispense named batches**: `lines[].batchNumber` on `/stocklevel`, and
   `batchNumber` / `expiryDate` (not only `batchId`) in its reply, so the batch on
   the label is the batch taken out of stock and recalls can be traced.
3. **Returns**: `POST /integration/hmis/returns` `{ reference, storeCode, item, batchNumber, quantity, reason }`.
4. **Events to PharmTrack**: `batch.recalled` (from its Recalls module) and
   `stock.low` / `stock.out` / `stock.restored` to
   `POST {PHARMTRACK}/api/v1/integrations/supplytrack/events` (already built in
   PharmTrack). Without them PharmTrack's recall list and stock-out report stay empty.
5. **Stock-out report**: `POST /integration/hmis/reports/stock-outs` (or drop it,
   since SupplyTrack can compute stock-outs itself).
6. **Controlled drugs**: `/stocklevel` takes a witness only as a username and
   password, which PharmTrack does not hold, so PharmTrack sends none and
   SupplyTrack's movement has no witness on it. PharmTrack's own controlled-drug
   register does record the witness. SupplyTrack could accept the witness's name
   from an API-key call.
