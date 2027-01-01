# PharmTrack architecture

PharmTrack is the pharmacy module of the SynergyOne suite. It is the source of
truth for drug data and medication safety, and it runs the dispensing and refill
workflow. The brief is in [PROMPT.md](PROMPT.md).

## Who owns what

| Concern | Owner | PharmTrack keeps |
|---|---|---|
| Drug master, formulary, WHO ATC and PPB HPT codes | **PharmTrack** | Everything |
| Safety rules: allergies, interactions, contraindications, dose limits, pregnancy/lactation | **PharmTrack** | Everything |
| Adverse drug reactions (PPB pharmacovigilance) | **PharmTrack** | Everything |
| Dispensing queue, pharmacist verification, labels, controlled-drug register | **PharmTrack** | Everything |
| Refill schedules and patient SMS reminders | **PharmTrack** | Everything (SMS consent mirrored from CliniTrack) |
| Prescription pad UI | CliniTrack | Signed prescriptions it receives |
| Billing, invoicing, payment, SHA/DHA claims and reports | CliniTrack | Billing reference and status per dispensed line |
| Patients and encounters | CliniTrack | Patient id, encounter id, SMS first name / phone / consent |
| Stock levels, batches, expiry, stores, procurement | SupplyTrack | Batch number, expiry and reservation id per dispensed line |

The **PPB HPT code** is the drug identifier in every message between the three
systems. The **WHO ATC code** travels with it for classification and reporting.
CliniTrack prescribes by generic, so a formulary drug carries the generic (`GE`)
code, which is what prescriptions arrive with. A branded product stocked in its
place gets its own drug with its `PH` code, in the generic's substitution group.

## Stack

- **API**: NestJS 11 (`apps/api`), TypeScript, class-validator DTOs, Swagger at `/docs`.
- **Database**: PostgreSQL via Prisma (`apps/api/prisma/schema.prisma`, migrations in `apps/api/prisma/migrations`).
- **Web**: Next.js 15 (`apps/web`) for pharmacy staff: dispensing (verify, dispense, labels, returns), refills, patient safety records, formulary. CliniTrack renders the prescription pad itself.
- **Jobs**: `@nestjs/schedule` crons for the outbox dispatcher (10 s), SMS sender (1 min) and refill reminders (07:00 Africa/Nairobi).

### Code layout (`apps/api/src`)

| Folder | What it does |
|---|---|
| `domain/` | Pure, framework-free rules: ATC/HPT codes, safety engine, FEFO and dispense states, refill maths, SMS templates. Fully unit tested. |
| `formulary/` | Drug master, versioning, facility formularies, substitution groups, price lists, ATC/HPT bulk import. |
| `safety/` | Loads patient records and rules from the database and runs the safety engine. `POST /safety/check` for the prescription pad. |
| `dss/` | Decision support: knowledge releases of the active medication rules for CliniTrack (`/dss/knowledge/releases`). See [dss/README.md](dss/README.md). |
| `records/` | Allergies (shared with CliniTrack both ways) and ADRs with PPB export. |
| `prescriptions/` | Receives signed prescriptions from CliniTrack, idempotently. Medication history. |
| `dispensing/` | Queue, verification, FEFO dispensing via SupplyTrack, billing to CliniTrack, returns, controlled-drug register. |
| `refills/` | Refill schedules, refill requests, daily reminders, SMS notifications and consent. |
| `reports/` | Consumption, antimicrobial use, refill status, safety overrides, monthly returns, stock-outs, prescribing indicators, refill adherence (`GET /reports/adherence`: PDC, late refills; 80% or more is adherent), controlled-drug register (`GET /reports/controlled-drugs`), both with patient reads logged, PPB ADR queue. |
| `fhir/` | Read-only FHIR R4 facade on the Kenya DHA Core and ePrescription profiles: Medication, MedicationRequest, MedicationDispense, AllergyIntolerance, Provenance, DetectedIssue, Communication, Measure, MeasureReport, AdverseEvent. `fhir/dha/` holds the DHA codes and the conformance checker. See [FHIR.md](FHIR.md). |
| `privacy/` | Patient access log, data export and erasure of contact details, retention job. See [DATA-PROTECTION.md](DATA-PROTECTION.md). |
| `integrations/` | SupplyTrack and CliniTrack clients, SMS gateway adapter, transactional outbox. |
| `common/` | Roles guard, audit log, patient access log interceptor, errors. |

## Workflows

### Prescribing (pad in CliniTrack)

```mermaid
sequenceDiagram
  participant Dr as Prescriber (CliniTrack pad)
  participant CT as CliniTrack
  participant PT as PharmTrack
  Dr->>CT: search drug
  CT->>PT: GET /formulary/drugs?q=&facilityId=
  Dr->>CT: add lines
  CT->>PT: POST /safety/check (context + lines)
  PT-->>CT: alerts (INFO / WARNING / HARD_STOP)
  Dr->>CT: override warnings with reasons, sign
  CT->>PT: POST /prescriptions (Idempotency: externalId)
  PT->>PT: re-run checks, store alerts + overrides,<br/>create dispense order, refill schedules
  PT-->>CT: 201 (200 on re-delivery)
  PT--)CT: event prescription.accepted
```

### Dispensing and billing

```mermaid
sequenceDiagram
  participant Ph as Pharmacist (PharmTrack web)
  participant PT as PharmTrack
  participant ST as SupplyTrack
  participant CT as CliniTrack
  Ph->>PT: verify order (re-runs safety checks)
  Ph->>PT: dispense lines (qty, substitute, witness)
  PT->>ST: GET batches for store + HPT
  PT->>PT: FEFO allocation (skips batches expiring before course ends)
  PT->>ST: POST /reservations (Idempotency-Key)
  PT->>PT: one DB transaction: lines, CD register, outbox events
  PT--)ST: stock.commit (deduct reserved stock)
  PT--)CT: dispense.completed (billable lines with ATC/HPT, batch, price)
  CT-->>PT: billing reference (response or POST /dispensing/billing-status)
```

Returns send `stock.return` to SupplyTrack and `dispense.returned` to CliniTrack
so the bill is reversed.

Before anything is reserved, PharmTrack asks CliniTrack where each line stands with billing (`billing/`). What is
not paid or covered needs a reason or is refused, by the facility's rule. The check is kept (`BillingCheck`) and goes
to CliniTrack with `dispense.completed`. Over-the-counter sales (`otc/`) are billed in CliniTrack first, then become a
prescription here with `channel` OTC and go through the same verification, dispensing, return and cancelling.
See [clinitrack-synergyone.md](api/clinitrack-synergyone.md#billing-before-dispensing-and-over-the-counter-sales).

### Refills and SMS

```mermaid
sequenceDiagram
  participant Job as Daily job 07:00 EAT
  participant PT as PharmTrack
  participant SMS as SMS gateway
  participant Pt as Patient
  Note over PT: Initial fill dispensed → nextDueDate = fill date + days of supply
  Job->>PT: refresh statuses (UPCOMING → DUE → OVERDUE)
  Job->>PT: queue reminder (3 days before, due day, overdue)<br/>only if patient opted in
  PT->>SMS: send (retries with backoff)
  SMS->>Pt: "Habari Amina, ..."
  SMS-->>PT: delivery report
  Pt->>PT: comes in → POST /refills/:id/request
  PT->>PT: normal queue; EARLY_REFILL warning if before window
  PT--)CT: dispense.completed with fillType REFILL, fillSequence n
```

Days of supply = quantity ÷ (dose ÷ strength × doses per day) when dose and
strength share a unit, otherwise the prescribed duration.

## Safety policy

| Severity | At prescribing | At verification |
|---|---|---|
| INFO | Shown | Shown |
| WARNING | Needs a prescriber override with a reason (5+ chars) | Needs the pharmacist's own override |
| HARD_STOP | Blocks signing | Blocks dispensing |

A facility can allow a consultant override of hard stops (Settings, "Safety policy";
off by default). The override then needs the authorising consultant (not the user
recording it) and a clinical reason of 15+ characters, at prescribing and at
verification. Formulary hard stops are never overridable. Each hard-stop override is
stored on the `SafetyAlert` (`overrideAuthorisedBy`) and audited as
`safety.hard-stop-override`.

Checks: formulary status (facility status overrides suite status, except
DISCONTINUED), allergies by drug, ATC class or allergy class (confirmed severe →
hard stop, or any match where the facility grades allergies that way; a
cross-reactive class → warning), drug-drug interactions by ATC
prefix (with current medications from recent dispenses; the most severe row
for a pair), drug-disease contraindications by ICD-10/11 prefix, duplicate
therapy (same substance, same ATC level 4, or a therapeutic group; exempt
prefixes never), dose limits (age, weight, CrCl, hepatic), pregnancy and
lactation, early refill. Every alert and override is stored in `SafetyAlert`,
with the rule row that raised it and its source (`ruleRef`, `ruleSource`).

Alert keys follow the format shared with CliniTrack, and where two knowledge
sources hold the same rule the higher one wins (facility MTC, national,
licensed, starter). MAJOR interactions warn unless
`DSS_MAJOR_INTERACTION_BLOCKS=on`. See [dss/README.md](dss/README.md).

Only rules in an **active** rule set (or entered before rule sets existed) are
checked. Rule sets are loaded as drafts and activated by a second pharmacist;
see [CLINICAL-CONTENT.md](CLINICAL-CONTENT.md).

## Integration patterns

- **Idempotency**: inbound prescriptions are keyed on CliniTrack's `externalId`;
  outbound messages carry an `Idempotency-Key`. Any `POST`/`PUT`/`PATCH` to
  PharmTrack may also send `Idempotency-Key`: a repeat with the same body
  replays the stored response (header `idempotent-replay: true`), a repeat with
  a different body gets `422`, and a repeat while the first is still running
  gets `409`. Failed requests (4xx/5xx) are not stored, so they can be retried
  with the same key. Keys are scoped to the caller.
- **Transactional outbox**: events are written in the same transaction as the
  state change, then delivered with exponential backoff (30 s → 1 h, 10 attempts,
  then `DEAD`). 4xx responses are not retried. The **Integrations** screen
  (`GET /integrations/summary`, `/integrations/outbox`) shows waiting, failed and
  dead messages; an administrator can retry one (`POST /integrations/outbox/:id/retry`),
  which is audited and resets failed billing lines.
- **Event contracts**: every event PharmTrack sends has a JSON Schema in
  [`docs/api/events`](api/events). The e2e suite validates every CliniTrack event
  and SupplyTrack payload it produces against them, so a change to a payload
  fails CI until the schema (and the other team) agrees.
- **Stock**: reserve synchronously (so we know we have it), deduct through the
  outbox. If the local transaction fails the reservation is released; SupplyTrack
  must also expire unconfirmed reservations.
- **SupplyTrack events in**: SupplyTrack posts `batch.recalled`, `stock.low`,
  `stock.out` and `stock.restored` to `POST /integrations/supplytrack/events`
  (role `SYSTEM`). A recalled batch is never allocated again, even if SupplyTrack
  still lists it, and the recall screen lists every patient who received it
  (traced through dispense lines) until a pharmacist marks it handled.
- **Auth**: `RolesGuard` with roles PRESCRIBER, PHARMACIST, PHARMACY_TECHNICIAN,
  STORE_KEEPER, ADMINISTRATOR and SYSTEM (service accounts). With
  `AUTH_MODE=oidc` the API verifies SynergyOne SSO bearer tokens (signature from
  the issuer's JWKS, issuer, audience, expiry). By default
  (`SSO_ROLES_FROM=pharmtrack`) roles and allowed facilities come from
  PharmTrack's `StaffMember` list, matched on the SynergyOne subject once
  linked, else the `employee_number` claim, else the username; SynergyOne ID's
  realm carries no app roles, as in SupplyTrack and CliniTrack. A valid token
  with no active staff record gets 403 `NOT_LINKED`. The `x-facility-id` header
  picks one of the person's facilities. `SSO_ROLES_FROM=token` reads roles from
  `SSO_ROLES_CLAIM` / `SSO_ROLE_MAP` instead. `GET /me` returns the signed-in
  person's roles and facilities. The web app signs in with authorization code + PKCE. Local development can
  still use `AUTH_MODE=dev-headers` (`x-user-id` / `x-user-roles`), which the API
  refuses in production.
- **Audit**: every change writes `AuditLog` (actor, role, before/after).

Contracts: [CliniTrack](api/clinitrack-contract.md), [SupplyTrack](api/supplytrack-contract.md),
full REST surface in [openapi.json](api/openapi.json).

## Assumptions to confirm

1. **PPB HPT code format.** Confirmed from the PPB list on the DHA terminology
   server: a two-letter prefix and digits, sometimes with `-1` (`GE10002`,
   `PH100-1`). Validation stays permissive (`^[A-Z0-9][A-Z0-9.\-/]{2,31}$`) so the
   sample data still loads; set `HPT_CODE_PATTERN=^(PH|GE|FS)[0-9]+(-[0-9]+)?$`
   to enforce it. The real check is that the code exists in the imported HPT list.
2. **PPB ADR export format and deadlines.** `GET /adrs/:id/ppb-export` and the batch
   export (`POST /reports/adrs/ppb-batch`) map to the PPB suspected ADR form fields;
   confirm against PPB's current e-reporting schema (or E2B R3). Submission is still
   manual (download, send, enter PPB's reference). The reporting targets
   (`ADR_SERIOUS_DAYS=7`, `ADR_NON_SERIOUS_DAYS=30`) are internal defaults to confirm.
3. **CliniTrack and SupplyTrack endpoints.** The contracts in `docs/api` are
   PharmTrack's proposal; adjust the clients once those teams confirm.
4. **SMS gateway.** Africa's Talking is supported directly (`SMS_PROVIDER=africastalking`,
   with delivery reports). `SMS_PROVIDER=http` posts a neutral payload for other gateways.
5. **Hard stops.** Blocked everywhere unless the facility turns on the consultant
   override in Settings (off by default). Confirm with the clinical team which
   facilities should allow it.

## Phased plan

| Phase | Scope | Status |
|---|---|---|
| 1. Foundations | Data model, code sets, formulary, safety engine, prescriptions intake, dispensing with SupplyTrack and billing events, refills and SMS, ADRs, outbox, audit, e2e tests | Done |
| 2. Integration hardening | SSO, event schemas with contract tests, idempotent writes, integrations screen with retry, SupplyTrack recalls and stock alerts | Done (contracts still to be confirmed with the CliniTrack and SupplyTrack teams; reservation expiry is on SupplyTrack's side) |
| 3. Pharmacy web app | Verification screen with alerts and overrides, dispense screen with labels, returns, refill queue, patient safety records, formulary admin | Done (Zebra ZPL labels added later; see [DEPLOYMENT.md](DEPLOYMENT.md)) |
| 4. Clinical content | Tools to load and govern content: WHO ATC/DDD and PPB HPT releases (dry run, full releases retire codes, drugs needing re-coding), safety rule sets with second-pharmacist approval, facility formulary and drug master files, command-line import. See [CLINICAL-CONTENT.md](CLINICAL-CONTENT.md) | Done (the content itself, i.e. the official code lists and the interaction and dose rules, still has to be sourced and loaded) |
| 5. Reporting | Monthly pharmacy return (consumption with DDDs, antimicrobial use, refills, ADRs) submitted to CliniTrack for SHA/DHA with versions and amendments, stock-out episodes and monthly report to SupplyTrack, WHO prescribing indicators per prescriber, PPB ADR queue with deadlines and batch export, CSV downloads | Done (SHA/DHA and PPB formats still to be confirmed; ADR submission to PPB is a manual upload) |
| 6. Standards | Read-only FHIR R4 facade (Medication, MedicationRequest, MedicationDispense, AllergyIntolerance, AdverseEvent, Provenance, DetectedIssue, Communication, Measure, MeasureReport) with a CapabilityStatement, see [FHIR.md](FHIR.md). Kenya Data Protection Act review with a patient access log, patient data export, erasure of SMS contact details, retention job and stricter SMS consent, see [DATA-PROTECTION.md](DATA-PROTECTION.md) | Done (retention is 7 years for patient records and logs; the DPIA is run for the whole suite; the remaining open items in the review still need confirming). Resources conform to the Kenya DHA Core and ePrescription guides; the monthly pharmacy return is also sent as a Kenya Core MeasureReport; national exchange and registries are the next phases in [FHIR.md](FHIR.md#roadmap) |
