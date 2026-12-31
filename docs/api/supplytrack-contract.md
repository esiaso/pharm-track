# PharmTrack → SupplyTrack contract (v1)

Status: **proposed by PharmTrack**, to be confirmed with the SupplyTrack team.
SupplyTrack as built offers only its HMIS stock API; PharmTrack can use that
(`SUPPLYTRACK_PROTOCOL=hmis-api`), see [supplytrack-hmis-api.md](supplytrack-hmis-api.md),
which also lists what SupplyTrack needs to add for the rest of this contract.
Items are identified by **PPB HPT code**. Base: `{SUPPLYTRACK}/api/v1`.
Every write carries `Idempotency-Key`; SupplyTrack must return the original
result for a repeated key.

| # | Call | Purpose |
|---|---|---|
| 1 | `GET /stores/{storeId}/items/{hptCode}/batches` | Batches available in the pharmacy store |
| 2 | `POST /reservations` | Reserve specific batches for a dispense |
| 3 | `POST /reservations/{id}/commit` | Deduct reserved stock (dispensed) |
| 4 | `POST /reservations/{id}/release` | Cancel a reservation |
| 5 | `POST /stock/returns` | Put returned medicine back into a batch |
| 7 | `POST /stock/receipts` | Add stock that reached the pharmacy |

### 1. Batches

```json
→ 200
{ "batches": [ { "batchNumber": "B123", "expiryDate": "2027-08-31", "quantityAvailable": 340 } ] }
```

`quantityAvailable` must exclude stock already reserved. PharmTrack does FEFO
allocation and skips batches that expire before the course would end.

### 2. Reserve

```json
POST /reservations
{ "storeId": "STORE-OPD", "hptCode": "…", "reference": "dispense-order:<uuid>",
  "lines": [ { "batchNumber": "B123", "expiryDate": "2027-08-31", "quantity": 50 },
             { "batchNumber": "B200", "expiryDate": "2028-01-31", "quantity": 10 } ] }
→ 201 { "reservationId": "R-…", "expiresAt": "…" }
→ 409 if any line can no longer be covered
```

Reservations should expire on their own (suggested 30 minutes) if neither
committed nor released.

### 3–4. Commit / release

Empty body. `2xx` on success, including repeats of the same `Idempotency-Key`.
Commit is sent from PharmTrack's outbox, so it can arrive after a short delay and
more than once.

### 5. Returns

```json
POST /stock/returns
{ "storeId": "STORE-OPD", "hptCode": "…", "batchNumber": "B123", "quantity": 7,
  "reason": "Course stopped by doctor", "reference": "dispense-line:<uuid>",
  "witnessedBy": "u-pharm-2" }        (controlled drugs only: who witnessed the return)
```

### 6. Stock-out report

```json
POST /reports/stock-outs
{ "reportId": "…", "reportType": "STOCK_OUT", "facilityId": "FAC-1", "period": "2026-10",
  "version": 1, "amendsReportId": null,
  "summary": { "itemsOut": 2, "totalDaysOut": 5.5, "stillOut": 1, "prescriptionItemsAffected": 4 },
  "data": { "items": [ { "storeId": "STORE-OPD", "hptCode": "…", "episodes": 1,
    "daysOut": 3.5, "outAtEnd": false, "prescriptionItemsAffected": 2 } ] } }
```

Sent monthly from the outbox when a pharmacist submits the stock-out report
(schema: [`events/supplytrack.stockout.report.schema.json`](events/supplytrack.stockout.report.schema.json)).
`202` with an optional `{ "reference": "…" }`. Episodes are built from the
`stock.out` / `stock.low` / `stock.restored` events below.

### 7. Stock added

```json
POST /stock/receipts
{ "storeId": "STORE-OPD", "hptCode": "…", "itemCode": "…", "batchNumber": "B123", "expiryDate": "2028-07-31",
  "quantity": 100, "unitCost": 4.5, "source": "Loan from Town Pharmacy", "addedBy": "u-pharm-1",
  "witnessedBy": "u-pharm-2" }        (controlled drugs only)
→ 200 { "receiptNumber": "SR-…", "itemCode": "…", "onHand": 440 }
→ 4xx { "message": "…", "code": "…" }   (shown to the pharmacist)
```

Sent at once from the *Add stock* screen, not from the outbox. `itemCode` and
`unitCost` are optional. When SupplyTrack holds several products for the medicine it
answers `400` with `code` `ITEM_CHOICE_REQUIRED` and `candidates` (`itemCode`, `name`),
and the pharmacist picks one.

### Events SupplyTrack sends to PharmTrack

`POST {PHARMTRACK}/api/v1/integrations/supplytrack/events`, service account
with role `SYSTEM`, header `Idempotency-Key` (a repeat replays the first result).

```json
{ "type": "batch.recalled", "payload": { "hptCode": "…", "batchNumber": "…", "reason": "…", "recallClass": "CLASS_II", "reference": "…" } }
{ "type": "batch.recall_withdrawn", "payload": { "hptCode": "…", "batchNumber": "…", "reason": "…", "reference": "…" } }
{ "type": "stock.out", "payload": { "storeId": "STORE-1", "hptCode": "…", "quantity": 0 } }
```

| Event | Effect in PharmTrack |
|---|---|
| `batch.recalled` | The batch is never allocated again. Response lists `affectedPatients` (patient, prescription, quantity, date) traced from dispense lines. Shown on the Integrations screen until a pharmacist marks it handled. |
| `batch.recall_withdrawn` | The recall is withdrawn (raised in error, or cleared): the batch can be allocated again and drops off the open-recall list. A later `batch.recalled` for the same batch blocks it again. An unknown batch is ignored. |
| `stock.low` / `stock.out` / `stock.restored` | Updates the stock alert for that store and item, shown on the Integrations screen. `stock.out` opens a stock-out episode; `stock.low` or `stock.restored` closes it (time from `occurredAt`, else receipt). |

Malformed payloads get `400`. JSON Schemas for what PharmTrack sends
(`supplytrack.stock.commit`, `supplytrack.stock.return`) and accepts
(`supplytrack.inbound`) are in [`events/`](events).
