# PharmTrack ↔ CliniTrack on CliniTrack's own protocol

CliniTrack (clini-track-synergyone) does not call PharmTrack's proposed contract
([clinitrack-contract.md](clinitrack-contract.md)). It talks to every SynergyOne
companion with FHIR R4 message envelopes (its `docs/synergyone-integration.md`).
With `CLINITRACK_PROTOCOL=synergyone` PharmTrack speaks that protocol in both
directions. The default, `pharmtrack-v1`, leaves the proposed contract as it was.

## Setting it up

In **CliniTrack** (`apps/api/.env`, then the Integration screen):

| Setting | Value |
|---|---|
| `PHARMTRACK_ADAPTER` | `http` |
| `PHARMTRACK_URL` | `{PHARMTRACK}/api/v1/integrations/clinitrack` (locally `http://localhost:3002/api/v1/integrations/clinitrack`) |
| `PHARMTRACK_TOKEN` | a secret of 16+ characters, the same as PharmTrack's `CLINITRACK_MESSAGES_TOKEN` |
| `PHARMTRACK_INBOUND_TOKEN` | a second secret, the same as PharmTrack's `CLINITRACK_TOKEN` |
| Route | Integration → PHARMACY → `pharmtrack` (per facility) |

In **PharmTrack**, under Administration > Connectors ([CONNECTORS.md](../CONNECTORS.md)), or in the server settings (`apps/api/.env`):

| Setting | Value |
|---|---|
| `CLINITRACK_PROTOCOL` | `synergyone` |
| `CLINITRACK_BASE_URL` | CliniTrack's API, e.g. `http://localhost:4000/api/v1` |
| `CLINITRACK_MESSAGES_TOKEN` | CliniTrack's `PHARMTRACK_TOKEN` |
| `CLINITRACK_TOKEN` | CliniTrack's `PHARMTRACK_INBOUND_TOKEN` |
| `CLINITRACK_FACILITIES` | CliniTrack facility code → PharmTrack facility id, e.g. `{"DEMO":"FAC-1"}` (a code not listed is used as the id) |
| `CLINITRACK_STORES` | the store that fills a facility's orders, one id or one per category: `{"FAC-1":{"outpatient":"STORE-OPD","inpatient":"STORE-IPD","discharge":"STORE-OPD"}}`, `"*"` for any facility |

PharmTrack will not start in production with `synergyone` set and the token or
the stores missing.

**Drug codes.** CliniTrack names a medicine by its own service item code. A code
that is also a PPB HPT code needs nothing. Any other code is mapped once by a
pharmacist: `PUT /api/v1/integrations/clinitrack/drug-codes`
`{ "codes": [{ "code": "DRG-AMOX-500", "hptCode": "GE10160" }] }` (list with
`GET`). An order with an unmapped code is refused with the code named, and
CliniTrack's resend under the same message id is applied once it is mapped.

## CliniTrack → PharmTrack

`POST /api/v1/integrations/clinitrack/messages`, `Authorization: Bearer <CLINITRACK_MESSAGES_TOKEN>`,
`application/fhir+json` or `application/json`. Replies as CliniTrack's own companions do:
`200 {status: "processed", summary}`, `200 {status: "duplicate"}` for a message id
already applied, `401` for a wrong token, `422 {message}` for a message refused
(kept in `InboundMessage` with the reason; `GET …/messages?status=REJECTED` lists them).

| Message | What PharmTrack does |
|---|---|
| `order.placed` | One prescription per CliniTrack order (`externalId` = order id), one line per `MedicationRequest` (`externalRef` = order item id), queued for dispensing in the store for its category. Dose, frequency (OD, BD, TDS, QID, Q8H, 1x3…), route and duration are read from `dosageInstruction` and `dispenseRequest`; where CliniTrack sent no structure, the drug master fills in and the line's instructions say so. Safety checks run and the alerts are recorded, but nothing is refused: CliniTrack's pad never saw PharmTrack's checks, so the pharmacist resolves each alert at verification, which blocks dispensing until they do. The Patient's name and file number are kept and shown on screens and labels; a newer order updates them, and an older message arriving late does not. The patient's allergies (one `AllergyIntolerance` each, closed ones too) are saved before the safety checks, which use them; one PharmTrack cannot read is left out and counted in the reply, and never holds up the order. |
| `allergy.recorded` | An allergy added or changed after the order: one `AllergyIntolerance`, saved by its CliniTrack id. An order not verified yet is checked against it at verification. An older message arriving late changes nothing. |
| `order.cancelled` | The listed lines are cancelled. If none is left, the whole prescription is cancelled. Lines already dispensed stay as they are and are listed in the reply. A cancel for an order PharmTrack never took is accepted and does nothing. |

## PharmTrack → CliniTrack

`POST {CLINITRACK_BASE_URL}/integration/inbound/pharmtrack`, `Authorization: Bearer <CLINITRACK_TOKEN>`,
from the outbox with retries. Each message is a `MedicationDispense` naming
`MedicationRequest/<order item id>` in `authorizingPrescription`; its message id
is the outbox key plus the order item id, so a retry is a duplicate to CliniTrack.

| PharmTrack event | CliniTrack message |
|---|---|
| `dispense.completed` | `medication.dispensed` per line: the quantity, the earliest-expiring batch in `contained[Medication].batch` (others in `note`), `whenHandedOver`, the dispenser as `performer`, the drug coded by HPT and ATC. A refill carries `type` `RF` (HL7 v3 ActPharmacySupplyType) and names the same order item as the first fill |
| `dispense.returned` | `medication.returned` with the units returned and the reason, for any fill. Sent after the line's own dispense. CliniTrack credits the units and marks the bill line as returned or partly returned; the line's billing here becomes `REVERSED` once all of it is back |
| `dispense.cancelled` (first fill) | `medication.not-dispensed` with the reason, for each line not dispensed at all |
| `adr.reported`, `adr.updated` (assessed, or filed with PPB) | `adverse-event.reported`: an AdverseEvent with PharmTrack's report id as `id`, what happened, onset, seriousness, outcome, WHO-UMC causality, the PPB report number, and the drug in `contained[Medication]`. It names the CliniTrack order item in the extension `urn:synergyone:fhir:StructureDefinition/prescription` (AdverseEvent has no request element): the reaction's dispense line, or else the patient's latest CliniTrack line for that drug. CliniTrack keeps it as its own record, updates it when the same id comes again, and serves it on its FHIR API as AdverseEvent. A reaction to a drug CliniTrack never prescribed has no line and is not sent |
| `allergy.recorded` | `allergy.recorded`: an allergy recorded in PharmTrack, or a change made here to any allergy, CliniTrack's included. Only for a patient CliniTrack has sent an order for |
| `prescription.accepted`, `drug.upserted`, `price.updated`, `report.submitted` | not sent: CliniTrack has no message for them (marked delivered) |

## Billing before dispensing, and over-the-counter sales

Needs a CliniTrack with its pharmacy billing update. Update CliniTrack first: until then PharmTrack
shows "CliniTrack does not share billing yet" and dispenses as before, and refuses over-the-counter sales.

| Call (under `/integration/inbound/pharmtrack`) | When |
| --- | --- |
| `POST /billing-checks` `{items:[order item id]}` | The order screen opens, and again at every hand-over before stock is taken |
| `POST /customers` `{facilityCode, q}` | A customer is looked up by whole file or phone number |
| `POST /otc-sales` `{saleId, facilityCode, soldBy, patientId or newPatient, items}` | A sale is made. CliniTrack opens a walk-in visit, an order and the charges. The same `saleId` gives the same sale |

What is not clear (`UNPAID`, `UNPRICED`, `PREAUTH`, `NOT_BILLED`, or no answer) follows the facility's rule
(Settings, "Billing before dispensing"):

| Rule | Prescriptions |
| --- | --- |
| `REQUIRE_REASON` (default) | Dispensed only with a reason |
| `BLOCK` | Not dispensed. STAT orders, and any order while CliniTrack does not answer, go with a reason |
| `SHOW` | Shown only |

An over-the-counter sale always has to be paid, and each medicine is handed over in full. Cancelling the
order cancels the bill. What was already paid stays as a credit for the cashier to refund.

`medication.dispensed` carries the confirmation as the extension
`https://pharmtrack.synergyone.ke/fhir/StructureDefinition/billing-confirmation` (`state`, `checkedAt`,
`checkedBy`, `reason`). CliniTrack shows it under Billing > Pharmacy billing. Refills and top-ups are
billed when they are handed over, so they show as `BILLED_ON_DISPENSE`.

Only medicines marked "May be sold over the counter" on their formulary page can be sold, never
controlled ones. Mark them before the first sale.

## Medicines for the formulary

`GET {CLINITRACK_BASE_URL}/integration/inbound/pharmtrack/medicines`, with the same token, lists CliniTrack's medicines
with their HPT and ATC codes and the SupplyTrack item linked at the Check Point. See [FORMULARY.md](../FORMULARY.md).

## Allergies

Both systems keep the list, and a change in either reaches the other.

- **Identity.** `identifier` holds the sender's id and, once known, the other's:
  systems `https://clinitrack.synergyone.ke/allergy` and
  `https://pharmtrack.synergyone.ke/allergy`. CliniTrack answers each allergy
  from here with its own copy, which links the two. An allergy both had recorded
  is linked, not repeated.
- **Order.** `meta.lastUpdated` is when the allergy last changed. Older messages
  are ignored, and CliniTrack keeps a change its staff made after the pharmacy's.
  What CliniTrack sends is never sent back.
- **What is checked.** The drug by its code (as for order lines), else every ATC
  code sent (a class such as NSAIDs is several), else a medicine from the drug
  master named in the text. Anything else is kept as text, and the patient page
  says orders are not checked against it.
- **Severity.** CliniTrack grades up to severe. Life-threatening goes as `severe`
  with the extension `https://pharmtrack.synergyone.ke/fhir/StructureDefinition/life-threatening`,
  and stays life-threatening here.
- **First upgrade.** Upgrade CliniTrack first: it retries what an older PharmTrack
  refuses, while an older CliniTrack refuses PharmTrack's for good (a dead letter
  to retry on the Integrations screen). Allergies recorded in PharmTrack earlier
  are queued once by the migration.

An allergy that arrives after an order is verified does not reopen that order.

## Refills and top-ups

A prescription's refills come from each MedicationRequest's
`dispenseRequest.numberOfRepeatsAllowed` (0 when absent, at most 12). Until
CliniTrack sends it, its orders arrive with no refills, and refills can only be
added in PharmTrack.

Every dispense of a CliniTrack line is sent, each under its own message id.
CliniTrack treats a `medication.dispensed` for a line it already has as
dispensed as a top-up (more of the first supply, up to the quantity
prescribed) or, with `type` `RF`, a refill (up to the quantity prescribed each
time), and bills each as its own charge on the visit the order came from. The
first fill's charge, and its credit for what a part fill left out, stay as they
were. A refill cancelled before it is dispensed sends nothing.

A dispense covering several CliniTrack lines sends every line even when
CliniTrack refuses one. The accepted lines are marked billed; the message fails
naming only the refused lines, and a retry resends the others under the same
message id, which CliniTrack answers as a duplicate.

CliniTrack refuses a top-up or refill when that visit's bill is already
finalised; it shows here as a dead letter, and is applied once the account is
reopened in CliniTrack and the message is retried.

## What CliniTrack does not take yet

These fail as dead letters on PharmTrack's Integrations screen, with billing
marked failed, so they are seen rather than lost:

1. **Part units.** CliniTrack counts whole units only; PharmTrack refuses to send
   a fraction rather than round it.

And not covered by either side yet: patient contact sync, price lists, the monthly pharmacy
return for SHA/DHA, and the real-time safety check on CliniTrack's prescription
pad (`POST /safety/check` in PharmTrack's contract), which would let the
prescriber see and override PharmTrack's alerts before signing.
