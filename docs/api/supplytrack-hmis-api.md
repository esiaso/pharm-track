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
   user with the **HMIS (integration)** role (it needs `pharmacy.dispense`,
   `billing.read` and, for Add stock, `pharmacy.add_stock`) and the pharmacy stores PharmTrack dispenses from.
2. *HMIS integration → Mappings*: map each PharmTrack store id to a store
   (LOCATION), unless the ids already are SupplyTrack store codes, and each PPB
   HPT code to an item or generic (DRUG), unless the item code or GTIN already is
   the HPT code.

In **PharmTrack**, under Administration > Connectors ([CONNECTORS.md](../CONNECTORS.md)), or in the server settings:

| Setting | Value |
|---|---|
| `SUPPLYTRACK_PROTOCOL` | `hmis-api` |
| `SUPPLYTRACK_BASE_URL` | SupplyTrack's API, e.g. `http://localhost:3000/api/v1` |
| `SUPPLYTRACK_API_KEY` | the key from step 1 (`silp_…`), sent as `x-api-key` |
| `SUPPLYTRACK_BATCHES` | leave unset (`api`): PharmTrack reads SupplyTrack's batches. `untracked` only for a SupplyTrack older than its PR 38. |

## How dispensing maps

| PharmTrack step | SupplyTrack call |
|---|---|
| Batches for FEFO | `GET /integration/hmis/stock?storeCode=&item=`: usable batches only (not on hold, quarantined, expired or not for sale; less reserved). PharmTrack also drops batches it knows are recalled. With `SUPPLYTRACK_BATCHES=untracked`: one placeholder batch `SUPPLYTRACK-FEFO`, and SupplyTrack picks the real batches. |
| Stock shown while dispensing | The same call for each medicine left on the order and its substitutes (`GET /dispensing/orders/:id/stock`), read each time the order is opened, after a dispense or return, and with **Check stock again**. SupplyTrack holds no reservations, so PharmTrack leaves out what it has dispensed but not yet delivered to `/stocklevel`, here and when it picks batches. |
| Reserve | `POST /integration/hmis/pricelist/item` to check the item exists and is active in that store. Nothing is held; the reservation id carries the store, item, batches chosen, witness and reference. |
| Commit (outbox) | `POST /integration/hmis/stocklevel` `{ reference, storeCode, dispensedOn, witnessName?, lines: [{ item: <HPT>, quantity, batchNumber }] }`. SupplyTrack takes stock from the batches named, so the batch on the label is the batch taken out. The reference is a hash of PharmTrack's key (SupplyTrack allows 60 characters), so a retry is a duplicate there. |
| Controlled drugs | The witness (PharmTrack user id) is sent as `witnessName`; SupplyTrack records it on the stock movements. |
| Release | Nothing to release. |
| Return to stock (outbox) | `POST /integration/hmis/returns` `{ reference, storeCode, item, batchNumber, quantity, reason, witnessName? }`: back on the batch it was dispensed from, at most what was dispensed there through the API. Controlled drugs need a witness on the return (PharmTrack asks for one and sends it as `witnessName`). A dispense made with `SUPPLYTRACK_BATCHES=untracked` cannot be returned by batch (dead letter: adjust in SupplyTrack). A ward return of several medicines sends one message for each batch line. A return waits until its own dispense has been delivered, because SupplyTrack refuses a return of something it has not seen dispensed. |
| Add stock (at once, not the outbox) | `POST /integration/hmis/receipts` `{ reference, storeCode, item, itemCode?, batchNumber, expiryDate, quantity, unitCost?, source, addedBy, witnessName? }`: a posted stock receipt in SupplyTrack. Only for stock that did not come on a SupplyTrack delivery or transfer, which SupplyTrack counts itself. Without a cost SupplyTrack keeps the current one. SupplyTrack's refusals (expiry date that differs, batch on hold, store being counted) are shown to the pharmacist. After a lost answer the same reference is sent again, so it is added once. |
| Stock-out report | Not sent: SupplyTrack works stock-outs out from its own stock and pushes `stock.out`. The outbox entry completes with nothing sent; the report stays in PharmTrack (screen and CSV). |

## Items for the formulary

`GET /integration/hmis/items?page=&pageSize=` lists the pharmaceutical items with their generic, and an HPT code where
SupplyTrack maps one. The service user needs `catalog.read`, which the HMIS (integration) role has.
See [FORMULARY.md](../FORMULARY.md).

## Events from SupplyTrack

With `PHARMTRACK_BASE_URL` (this API, e.g. `https://pharmtrack/api/v1`) and
`PHARMTRACK_TOKEN` set on SupplyTrack, and the same value as
`SUPPLYTRACK_EVENTS_TOKEN` here (16+ characters), it pushes to
`POST /api/v1/integrations/supplytrack/events`:

* `batch.recalled` for each batch number of a recall raised in SupplyTrack.
* `batch.recall_withdrawn` for each batch number when that recall is withdrawn,
  so PharmTrack lets the batch be dispensed again. A recall closed with the stock
  kept for disposal sends nothing, so its batches stay blocked.
* `stock.low` / `stock.out` / `stock.restored` when SupplyTrack's reorder engine
  raises or clears an alert for an item with a reorder level or AMC, in a pharmacy
  store or a store with an HMIS LOCATION mapping. `storeId` is that LOCATION code
  (else SupplyTrack's store code); `hptCode` is the DRUG mapping (else the item code).
