# PharmTrack ↔ CliniTrack contract (v1)

Status: **proposed by PharmTrack**, to be confirmed with the CliniTrack team.
CliniTrack as built speaks its own SynergyOne companion protocol instead; PharmTrack
also speaks that one (`CLINITRACK_PROTOCOL=synergyone`), see
[clinitrack-synergyone.md](clinitrack-synergyone.md).
All drugs are identified by **PPB HPT code**, with the **WHO ATC code** alongside.
Service calls use a SynergyOne service account with role `SYSTEM` (an SSO
bearer token, e.g. from the client credentials grant). Any write may carry
`Idempotency-Key`; a retry with the same key and body returns the original
response with header `idempotent-replay: true`, a different body gets `422`.

## A. CliniTrack calls PharmTrack

Base: `{PHARMTRACK}/api/v1`. Full schemas in [openapi.json](openapi.json).

| Purpose | Call |
|---|---|
| Prescription pad drug search | `GET /formulary/drugs?q=&facilityId=` (name, brand, ATC class prefix or HPT code; returns `facilityStatus`, `approvalRequiredBy`) |
| Drug details | `GET /formulary/drugs/by-hpt/{hptCode}` |
| Real-time safety check | `POST /safety/check` |
| Submit a signed prescription | `POST /prescriptions` (201 created, 200 re-delivery, 422 safety blocked) |
| Cancel a prescription | `POST /prescriptions/{id or externalId}/cancel` |
| Medication history | `GET /patients/{patientId}/medication-history` |
| Allergies (read / write) | `GET /patients/{patientId}/allergies`, `POST /allergies` with `externalId` (upsert) |
| SMS contact and consent | `PUT /patients/{patientId}/contact-preferences` |
| Patient asks for a refill | `GET /refills?patientId=`, `POST /refills/{id}/request` |
| Billing outcome | `POST /dispensing/billing-status` |
| Report extracts | `GET /reports/consumption`, `/reports/antimicrobial-use`, `/reports/refills` |

### Safety check

```json
POST /safety/check
{
  "patientId": "PAT-1",
  "facilityId": "FAC-1",
  "context": { "ageMonths": 480, "weightKg": 70, "pregnant": false, "crClMlMin": 85,
               "diagnoses": [{ "system": "ICD10", "code": "E11.9" }] },
  "items": [{ "ref": "L1", "hptCode": "…", "dose": 500, "doseUnit": "mg", "frequencyPerDay": 2, "route": "ORAL" }]
}
→ 200
{
  "alerts": [{ "key": "INTERACTION:L1:L2:…", "itemRef": "L1", "type": "INTERACTION",
               "severity": "WARNING", "message": "…" }],
  "canSign": true,
  "requiresOverride": ["INTERACTION:L1:L2:…"]
}
```

The pad shows alerts, collects a reason for each key in `requiresOverride`, and
blocks signing while `canSign` is false.

### Signed prescription

```json
POST /prescriptions
{
  "externalId": "CT-RX-000123",          // CliniTrack id, idempotency key
  "patientId": "PAT-1", "encounterId": "ENC-9", "prescriberId": "DR-4",
  "patient": { "name": "Akinyi Otieno", "fileNumber": "F-000123" },  // optional; shown instead of the id
  "facilityId": "FAC-1", "storeId": "STORE-OPD",
  "signedAt": "2026-11-22T09:00:00Z", "priority": "ROUTINE",
  "refillValidityDays": 180,
  "context": { … as above … },
  "items": [{
    "ref": "L1", "hptCode": "…", "atcCode": "A10BA02",
    "dose": 500, "doseUnit": "mg", "frequency": "BD", "frequencyPerDay": 2,
    "route": "ORAL", "durationDays": 30, "quantity": 60, "refills": 2,
    "instructions": "Take with food"
  }],
  "overrides": [{ "key": "INTERACTION:L1:L2:…", "reason": "Benefit outweighs risk" }]
}
```

When the facility's queues run on Marezi eQMS, CliniTrack may add the token the
patient holds on the visit: `"queue": { "tokenId": 912, "tokenNumber": "P102", "customerId": 77 }`
(the same `queue` object as on CliniTrack's `order.placed`). PharmTrack keeps the
token on the prescription so the queue panel can show who is waiting for what. It
is optional; without it the panel still matches a called token to the visit.

PharmTrack re-runs the checks. If `atcCode` does not match the formulary for the
HPT code the request is rejected (400), so both systems agree on coding.

## B. PharmTrack sends events to CliniTrack

One endpoint: `POST {CLINITRACK}/integrations/pharmtrack/events`, header
`Idempotency-Key`. CliniTrack must treat a repeated key as success.

```json
{ "type": "dispense.completed", "version": 1, "occurredAt": "…", "idempotencyKey": "…", "payload": { … } }
```

Response `2xx` with optional `{ "reference": "INV-LINE-…" }`. `5xx`, 408 and 429
are retried with backoff; other `4xx` are not.

| Event | When | Payload (main fields) |
|---|---|---|
| `drug.upserted` | Drug created or changed | hptCode, atcCode, genericName, brandNames, strength, dosageForm, route, unitOfIssue, formularyStatus, controlledSchedule, version |
| `price.updated` | New price on a list | hptCode, atcCode, priceListCode, unitPrice, currency, effectiveFrom |
| `prescription.accepted` | Prescription queued | prescriptionId, externalId, status |
| **`dispense.completed`** | **Each dispense (initial or refill)** | see below |
| `dispense.cancelled` | A fill cancelled before (all of) it was dispensed | dispenseOrderId, prescriptionExternalId, fillType, reason, items (externalRef, hptCode, atcCode, quantityOutstanding) |
| `dispense.returned` | Patient return | dispenseLineId, billingRef, hptCode, atcCode, quantity, unitPrice, reason |
| `allergy.recorded` | Allergy recorded/changed in PharmTrack | allergyId, externalId (CliniTrack's id, when it came from there), patientId, agentType, agentText, hptCode, atcCode, severity, verificationStatus, status, updatedAt |
| `adr.reported` | ADR captured | adrId, patientId, encounterId, hptCode, atcCode, seriousness, onsetDate |

The exact shape of the envelope and each payload is a JSON Schema in
[`events/`](events) (`envelope.schema.json`, `dispense.completed.schema.json`, …).
PharmTrack's tests check every event it sends against these schemas.

### `dispense.completed` (billing)

```json
{
  "dispenseEventId": "uuid",
  "dispenseOrderId": "uuid", "prescriptionId": "uuid", "prescriptionExternalId": "CT-RX-000123",
  "patientId": "PAT-1", "encounterId": "ENC-9", "facilityId": "FAC-1", "storeId": "STORE-OPD",
  "fillType": "REFILL", "fillSequence": 1,
  "priceListCode": "SHA",
  "dispensedAt": "…", "dispensedBy": "user-id",
  "lines": [{
    "dispenseLineId": "uuid",
    "hptCode": "…", "atcCode": "A10BA02", "genericName": "Metformin", "strength": "500 mg",
    "unitOfIssue": "TABLET", "quantity": 60,
    "batchNumber": "B123", "expiryDate": "2027-08-31",
    "unitPrice": 10, "currency": "KES",
    "substitutedFromHptCode": null
  }]
}
```

CliniTrack applies pricing rules and schemes (cash, insurance, SHA), invoices and
claims. `fillType`/`fillSequence` let it apply refill rules (e.g. SHA chronic-care
refills). It returns a `reference` or later calls `POST /dispensing/billing-status`.

`billingCheck` (optional) is what the pharmacist saw of the bill just before the hand-over: `checkedAt`,
`checkedBy`, `reason` and the `state` of each line. It comes from `POST /integrations/pharmtrack/billing-checks`;
`customers` and `otc-sales` under the same path serve over-the-counter sales. The bodies are those in
[clinitrack-synergyone.md](clinitrack-synergyone.md#billing-before-dispensing-and-over-the-counter-sales).
A CliniTrack that answers 404 to them is taken as not having them.

## C. SHA / DHA reporting

PharmTrack does not submit to SHA or DHA. CliniTrack does, using the ATC and HPT
codes on every billable line, and can pull coded extracts from `/reports/*`.

Once a month a pharmacist generates the **pharmacy return** for a facility,
reviews its checks (billing failures, retired codes, antimicrobials without a
DDD) and submits it. PharmTrack then sends one `report.submitted` event from the
outbox (schema: [`events/report.submitted.schema.json`](events/report.submitted.schema.json)),
idempotency key `report:<reportId>`. It carries the period, version, a summary,
consumption by ATC/HPT code with DDDs, antimicrobial use, refills and ADR counts.
A corrected return is a new version with `amendsReportId` set to the version it
replaces; CliniTrack should forward the latest version to SHA/DHA and may reply
with a `reference`, which PharmTrack stores and shows.

The event also carries `fhir`: the same return as a FHIR R4 `MeasureReport` on
the Kenya Core profile (`kenya-core-measurereport`), with the facility's MFL
code as `reporter` and PharmTrack's `pharmacy-return` Measure as `measure`.
CliniTrack can forward it to SHA/DHA as it is (see [FHIR.md](../FHIR.md#monthly-pharmacy-return)).

## D. FHIR and data protection

CliniTrack can read PharmTrack's medication records as FHIR R4 at
`/api/v1/fhir/R4` (see [FHIR.md](../FHIR.md)). Every read of patient data, through
FHIR or the REST API, is recorded in PharmTrack's access log; send
`x-purpose-of-use` (e.g. `TREATMENT`) so the log says why.

When a patient withdraws SMS consent, CliniTrack sends the updated contact
preferences as before; PharmTrack now also cancels SMS already waiting to go
out. When a patient asks for their contact details to be erased, erase them in
CliniTrack first: PharmTrack's copy is a mirror and is overwritten by the next
update from CliniTrack.

## E. Marezi eQMS queue through CliniTrack

CliniTrack holds each facility's one Marezi connection. The pharmacy's queue panel
(dispensing screen) calls CliniTrack's eQMS relay, never Marezi:
`{CLINITRACK}/integration/eqms-relay/pharmtrack/{facilityCode}/…` with
`Authorization: Bearer CLINITRACK_TOKEN` (CliniTrack's `PHARMTRACK_INBOUND_TOKEN`).
`facilityCode` is the facility's code at CliniTrack, set under **Settings > Marezi queue**.

| Panel action | Relay call |
|---|---|
| Show the queue | `GET queue?counterId=` |
| Call next | `POST call-next {counterId}` |
| Call out of turn, Recall from On hold | `POST tokens/{tokenId}/call {counterId}` |
| Call again | `POST call-again {counterId}` |
| Complete | `POST complete {counterId, tokenId}` |
| Standby, No-show | `POST standby` / `POST no-show {counterId, tokenId, remarks?}` |
| Send on | `POST transfer {counterId, tokenId, servicePointCode, remarks?}` |

CliniTrack relays a call only when Marezi is on, runs the pharmacy queue, the
pharmacy is routed to PharmTrack and the counter is one of the pharmacy's mapped
counters. It audits each call as PharmTrack and keeps the patient's CliniTrack
ticket in step. PharmTrack audits each call as the member of staff
(`queue.call-next`, `queue.complete`, … on entity `MareziToken`).

The relay does not say which token a counter is serving, so PharmTrack keeps it
(`MareziQueueServing`, one per counter). A called token opens the patient's open
fills, found by the visit (`encounterId`) the relay returns, or by the token sent
with the prescription. If a token was already finished elsewhere (closing the visit
at CliniTrack completes it), **Clear it from this counter** forgets it without
calling Marezi. A refusal from CliniTrack or Marezi is shown in its own words; when
CliniTrack can't be reached the panel says so and the dispensing queue works as usual.

Not built yet, waiting on Marezi's endpoints: creating a token and setting its priority.

The local CliniTrack stand-in (`npm run stubs -w apps/api`) answers the relay for
counters 21 and 22, starts with three tokens waiting, and takes more at
`POST :4000/api/v1/stand-in/eqms/tokens {tokenNumber, fileNumber?, encounterId?}`.
