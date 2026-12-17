# FHIR R4 facade

PharmTrack exposes its medication records as FHIR R4 (4.0.1) resources so that
CliniTrack, Kenya's national health information exchange (HIE) or another
SynergyOne module can read them in a standard shape. The facade is
**read-only**: writes still go through the PharmTrack API, and PharmTrack's own
tables stay the source of truth.

Every resource but AdverseEvent conforms to a profile of the Digital Health
Agency (DHA):

- **Kenya Core**, [`ke.fhir.core` 1.0.0](https://fhir.dha.go.ke/core/ImplementationGuide/ke.fhir.core),
  the national base profiles: AllergyIntolerance, DetectedIssue,
  Communication, Measure and MeasureReport.
- **Kenya ePrescription**, [`ke.fhir.eprescription` 0.1.0](https://fhir.dha.go.ke/erx/ImplementationGuide/ke.fhir.eprescription):
  Medication, MedicationRequest, MedicationDispense and Provenance, which
  Kenya Core does not profile.

See [Kenya DHA profiles](#kenya-dha-profiles) below, and the
[roadmap](#roadmap) for what comes next.

Base URL: `{PHARMTRACK}/api/v1/fhir/R4` (override the advertised base with
`FHIR_BASE_URL` when it sits behind a gateway). Responses are
`application/fhir+json`. Errors are `OperationOutcome` resources.

## Access

- Bearer token from SynergyOne SSO (or the dev headers locally). Roles:
  `SYSTEM`, `PHARMACIST`, `PRESCRIBER`, `PHARMACY_TECHNICIAN`.
- Send `x-purpose-of-use` (for example `TREATMENT`, `PAYMENT`, `OPERATIONS`).
  It is stored in the access log with each read.
- Searches on patient data **must name a patient** (or an id, a prescription
  number or a target). A search that could return every patient's records is
  refused with `400`.
- Every response that contains patient data writes a row per patient to the
  access log before it is returned. If that write fails, the request fails.

## Resources

| Resource | DHA profile | Source | Search parameters |
|---|---|---|---|
| `Medication` | `ke-medication` | Drug master | `_id`, `code` (DHA generic product / HPT or ATC, `system\|code` allowed), `status` |
| `MedicationRequest` | `ke-medication-request` | Prescription item (one per drug line) | `patient` (required unless `_id` or `identifier`), `_id`, `identifier` (prescription number or line id), `status`, `encounter`, `authoredon`, `medication` |
| `MedicationDispense` | `ke-medication-dispense` | Dispense line (one per fill per item) | `patient` (required unless `_id` or `prescription`), `_id`, `prescription`, `status`, `whenhandedover` |
| `AllergyIntolerance` | `kenya-core-allergyintolerance` | Allergy | `patient` (required unless `_id`), `_id`, `clinical-status`, `code` (DHA active ingredient, HPT or ATC) |
| `Provenance` | `ke-provenance` | Derived: who prescribed each line, who dispensed and verified each fill | `target` (`MedicationRequest/<id>` or `MedicationDispense/<id>`, required unless `_id`), `_id` |
| `DetectedIssue` | `kenya-core-detectedissue` | Safety alert raised by decision support (allergy, interaction, dose…), with its override | `patient` (required unless `_id` or `implicated`), `_id`, `implicated` (`MedicationRequest/<id>`), `identified` |
| `Communication` | `kenya-core-communication` | Message to the patient (refill reminders, ready for collection) | `patient` (required unless `_id`), `_id`, `category` (`reminder`, `notification`), `sent` |
| `Measure` | `kenya-core-measure` | The definition of the monthly pharmacy return (`Measure/pharmacy-return`) | `_id`, `url` |
| `MeasureReport` | `kenya-core-measurereport` | Monthly pharmacy return (one per facility, month and version) | `_id`, `reporter` (facility id or MFL code), `period` (`2026-11`, `ge2026-01`), `status` (`complete` = submitted, `pending` = draft), `measure` |
| `AdverseEvent` | none in either guide | Adverse drug reaction | `subject` or `patient` (required unless `_id`), `_id` |

All interactions are `read` and `search-type`. Searches take `_count`
(default 50, at most 200) and `_offset`; the bundle has `total` and a `next`
link while more results remain. Date parameters take the FHIR prefixes `eq`,
`gt`, `ge`, `lt`, `le` (for example `whenhandedover=ge2026-12-01`).
`GET /metadata` returns the CapabilityStatement, which names the guide in
`implementationGuide` and each profile in `supportedProfile`.

## Kenya DHA profiles

Every resource but AdverseEvent carries its DHA profile in `meta.profile`,
and only that one: Kenya Core profiles fix `meta.profile` to their own URL, so
a second profile would fail validation. The CapabilityStatement lists both
guides in `implementationGuide`.

| Resource | Guide | Profile |
|---|---|---|
| AllergyIntolerance, DetectedIssue, Communication, Measure, MeasureReport | Kenya Core 1.0.0 | `https://fhir.dha.go.ke/core/StructureDefinition/kenya-core-…` |
| Medication, MedicationRequest, MedicationDispense, Provenance | Kenya ePrescription 0.1.0 | `https://fhir.dha.go.ke/erx/StructureDefinition/ke-…` |

AllergyIntolerance moved from the ePrescription profile (`ke-allergy-intolerance`)
to Kenya Core (`kenya-core-allergyintolerance`), which the national guides now
treat as the base.

Kenya Core also profiles Encounter, Observation, Procedure and
DiagnosticReport. PharmTrack holds none of these: encounters, vital signs,
procedures and results are CliniTrack's. PharmTrack's references to an
encounter or a patient are logical (by identifier) and point at what CliniTrack
serves on `kenya-core-encounter` and `kenya-core-patient`.

### Identifiers

| What | System (DHA NamingSystem) | Value |
|---|---|---|
| Prescription | `https://ilm-hie.dha.go.ke/fhir/NamingSystem/prescription-identifier` (`FHIR_PRESCRIPTION_SYSTEM`) | The prescription number PharmTrack received (CliniTrack's order id), on `MedicationRequest.identifier` and `groupIdentifier`. The line id is a second identifier. |
| Dispense | `…/dispense-identifier` | The dispense line id |
| Medication | `…/medication-identifier` | The PPB HPT code |
| Allergy | `…/allergy-identifier` | The allergy id |
| Safety alert, message, report | `urn:synergyone:pharmtrack:safety-alert`, `…:notification`, `…:report` | PharmTrack's id. Kenya Core asks for an identifier `type`; it is given as text. DHA publishes no naming system for these. |
| Facility | `…/facility-code` | The MFL code from `FHIR_FACILITIES` (Organization in `MedicationDispense.performer` and `Provenance.agent.onBehalfOf`) |
| Pharmacy store | `…/location-code` | The store id (`MedicationDispense.location`) |

Patients, encounters and practitioners keep PharmTrack's logical references
(`FHIR_PATIENT_SYSTEM`, `FHIR_ENCOUNTER_SYSTEM`, `FHIR_PRACTITIONER_SYSTEM`):
PharmTrack does not hold national ids (SHA/client registry number, KMPDC or
PPB licence numbers) yet. That is [phase 3](#roadmap).

### Codes

| Element | DHA code system | From |
|---|---|---|
| `medicationCodeableConcept`, `Medication.code` | `https://fhir.dha.go.ke/terminology/CodeSystem/generic-products-cs` | The PPB HPT generic (GE…) code: the DHA list *is* PPB's generic product list. A branded (PH…) drug is sent with the generic code of its substitution group first, then its PH code in `FHIR_HPT_SYSTEM`. WHO ATC follows (with its name; the dispense profile wants a display on every coding). |
| `Medication.form` | `…/formulation-cs` | The drug's dosage form. The DHA list has no plain "Tablet"/"Capsule": PPB codes them `DF10501` "Tab" and `DF10037` "cap". |
| `Medication.ingredient`, `AllergyIntolerance.code` | `…/active-components-cs` | The generic name, one ingredient per part of a combination (`A + B`, `A/B`). |
| `dosageInstruction.route` | `…/route-of-administration-cs` | The route (ORAL, IV, IM, SC, PR, … and the DHA names). |
| `reaction.manifestation` | `…/manifestation-cs` | The reaction text when it names a DHA manifestation (rash, urticaria, anaphylaxis, …); otherwise text only. |
| AllergyIntolerance `clinicalStatus`, `verificationStatus` | `…/condition-clinical-status-cs`, `…/condition-verification-status-cs` | Kenya Core's binding (ACTIVE, INACTIVE; CONFIRMED, UNCONFIRMED, REFUTED, ENTERED-IN-ERROR). The HL7 code follows, because base FHIR's invariants read it. |
| DetectedIssue `code` | HL7 `v3-ActCode` | Allergy ALGY, interaction DRG, contraindication COND, duplicate therapy DUPTHPY, dose DOSE, pregnancy PREG, lactation LACT, early refill TOOSOON; then PharmTrack's alert type (`urn:synergyone:pharmtrack:safety-alert-type`), the only coding for formulary alerts. |
| DetectedIssue `mitigation.action` | HL7 `v3-ActCode` | An override: 1 "Therapy Appropriate" (prescriber), 14 "Supply Appropriate" (pharmacist at verification), 5 "Consulted Prescriber" (the consultant who authorised overriding a hard stop). The reason is the text. |
| Communication `category`, `medium` | HL7 `communication-category`, `v3-ParticipationMode` | Refill messages are `reminder`, "ready for collection" is `notification`; SMS is `SMSWRIT`. |
| MeasureReport groups | `https://pharmtrack.synergyone.ke/fhir/CodeSystem/pharmacy-return-indicator` | PharmTrack's indicators (below). Products in strata use the DHA generic product code. |
| Controlled-substance schedule | `…/controlled-substance-schedule` | The drug's schedule (I to IV; schedule V has no DHA code). |
| `timing.code` | HL7 `v3-GTSAbbreviation` | OD→QD, BD→BID, TDS→TID, QDS→QID, NOCTE→BED, Q6H… |
| Quantities | UCUM | mg, g, mL… as UCUM; countable units (tablet, capsule, vial…) as UCUM `1` with the unit as text, as the guide's examples do. |
| `substitution.reason` | HL7 `v3-ActReason` | Out of stock (OS), formulary policy (FP), continuing therapy (CT), regulatory (RR) when the pharmacist's note says so; any other note is kept in `note`. |

The code lists are a vendored snapshot of the DHA terminology (see
[Validation](#validation)).

### Extensions

| Extension | On | From |
|---|---|---|
| `controlled-substance-schedule` | Medication, MedicationRequest | `isControlled` and the schedule |
| `refill-authorization` | MedicationRequest | Refills authorised, refills remaining and the earliest refill date (from the refill schedule) |
| `dispense-notification` | MedicationDispense | The "ready for collection" SMS: sent or not, the channel, when |

`prescription-digital-signature` and `insurance-pre-authorization` are not
sent: PharmTrack does not receive either yet ([phase 4](#roadmap)).

### Mapping notes

- **MedicationRequest.status** is `cancelled` or `completed` from the
  prescription; a line cancelled on its own is `cancelled`, or `stopped` once
  some of it was dispensed; `completed` once the first fill and all refills
  have been dispensed; otherwise `active`. `category` is `outpatient`.
  `priority` is the first fill's. `dispenseRequest.validityPeriod` ends when
  refills expire.
- **MedicationDispense**: the profile allows the medicine only as a code, so the
  batch number and expiry are the first `note` ("Batch B1, expires
  2028-01-31"). `performer` is the facility (Organization, MFL code) and the
  dispensing pharmacist (PractitionerRole, function `finalchecker`).
  `whenPrepared` is when the pharmacist verified the order. `type` is `FF`
  (first fill) or `RF` (refill). Returns appear as a note.
- **AllergyIntolerance**: drug-class allergies are coded with the ATC prefix.
  Severity maps to `criticality` (`high` for severe or life-threatening).
  `reaction.substance` repeats the allergy's code. Non-drug allergies have
  category `environment`.
- **Provenance**: `mr-<line id>` records the prescriber (author) and the facility
  (custodian) of a prescription line; `md-<dispense line id>` records the
  dispenser (performer) and the verifying pharmacist (verifier), with the
  prescription line as its source entity.
- **AllergyIntolerance** (Kenya Core): as before, plus the DHA status codes.
  The profile requires `reaction.severity` and `reaction.substance`, both sent.
- **DetectedIssue**: one per safety alert. `status` is `final`, `severity`
  is `high` for a hard stop, `moderate` for a warning, `low` for information.
  `implicated` is the prescription line, `author` is PharmTrack's decision
  support (a Device, by display), `detail` the message the user saw. The stage
  (prescribing or verification) and the rule that raised it are extensions.
  MedicationRequest.`detectedIssue` lists every alert on the line;
  MedicationDispense.`detectedIssue` lists the ones raised at verification.
- **Communication**: one per message. `status` is `completed` once sent,
  `not-done` when it failed or the patient has not agreed to messages (with the
  reason), `preparation` while queued. `sent` and `received` are the send and
  delivery times. `about` is the prescription line (refill messages) or the
  dispense lines (ready for collection). `payload` is the text sent; the phone
  number is not included.
- **AdverseEvent**: seriousness `serious` / `non-serious`, outcome from the
  FHIR outcome codes, WHO-UMC causality in `suspectEntity.causality`, the PPB
  reference as `identifier`. The DHA guide has no AdverseEvent profile.
- Other extensions use `urn:synergyone:fhir:StructureDefinition/*` (brand name,
  source system, ADR action taken, PPB report status).

### Monthly pharmacy return

The monthly pharmacy return (Reports → Monthly returns) is a Kenya Core
`MeasureReport` of type `summary` against PharmTrack's `Measure/pharmacy-return`
(`https://pharmtrack.synergyone.ke/fhir/Measure/pharmacy-return`, version
1.0.0). PharmTrack sends it inside the `report.submitted` event (field `fhir`),
and serves it at `MeasureReport/<report id>`.

| Group (indicator) | Value | Strata |
|---|---|---|
| `dispense-lines` | count | |
| `products` | count | |
| `quantity` | sum, units of issue | by product (DHA generic product code), in the product's unit |
| `value` | sum, KES | |
| `ddds` | sum, WHO DDDs | by product |
| `antimicrobial-ddds` | sum, WHO DDDs | by ATC level 4 class |
| `refills-dispensed` | count | |
| `adrs-reported` | count | by seriousness |

Counts are in `population` (`initial-population`) and `measureScore`; sums
are in `measureScore` only. `period` is the calendar month (Nairobi time),
`reporter` the facility (MFL code), `date` when it was submitted. A draft is
`pending`, a submitted return `complete`. A corrected return names the one it
amends (extension `report-amends`), and a replaced one carries
`report-superseded`. The stock-out report goes to SupplyTrack in its own
format and is not a MeasureReport.

### What does not conform yet

| Case | Why |
|---|---|
| An allergy to a drug class (penicillins, J01C) | The profile binds `code` to active ingredients only; a class has no DHA code, so it is ATC and text. |
| An entered-in-error allergy | The profile requires `clinicalStatus`, but base FHIR (invariant ait-2) forbids it on entered-in-error records. Base FHIR wins. |
| A route, dosage form, ingredient or reaction with no DHA match | Sent as text only. The drug master can use the DHA names to avoid this. |
| A branded drug with no generic in its substitution group | No DHA generic product code to send. |
| An adverse drug reaction | Neither guide profiles AdverseEvent. It stays base FHIR R4. |

The conformance tests pin these cases, so a new gap fails the build.

## Validation

- `apps/api/fhir/ke-core/` and `apps/api/fhir/ke-erx/` are vendored copies of
  the two guides' conformance resources (profiles, extensions, value sets,
  code systems, naming systems, search parameters, the CapabilityStatement),
  and `fhir/ke-core-examples/` and `fhir/ke-erx-examples/` their examples.
  Kenya Core is CC0-1.0 and the ePrescription guide CC-BY-4.0 (DHA); their
  medicines terminology comes from the Pharmacy and Poisons Board via Open
  Concept Lab.
- `src/fhir/dha/terminology.generated.ts` holds the DHA code lists the
  mappers use.
- Refresh all of it from the DHA server with
  `node apps/api/scripts/fhir/fetch-dha-ig.mjs` (add `--server <url>` for
  another server), then run the tests.
- `src/fhir/dha/conformance.spec.ts` checks sample PharmTrack resources against
  the profiles (cardinality, choice types, the guides' own required bindings,
  fixed and pattern values, extension structure), and checks the checker:
  every valid example in either guide for a profile PharmTrack uses passes,
  and every invalid one fails. The FHIR end-to-end
  test (`test/standards.e2e.spec.ts`) checks what the running API serves.
- CI's `fhir` job runs the official HL7 validator on the same samples, each
  against its own guide (`src/scripts/fhir-samples.ts` writes them into
  `ke-core/` and `ke-erx/`).

## Settings

| Setting | Default | Notes |
|---|---|---|
| `FHIR_BASE_URL` | from the request | Public base for links |
| `FHIR_FACILITIES` | none | Facility id → MFL code: `{"FAC-1":"13023"}` or `{"FAC-1":{"mfl":"13023","name":"…"}}`. Without it the facility is named by its PharmTrack id (a production warning). |
| `FHIR_PRESCRIPTION_SYSTEM` | the DHA prescription identifier | |
| `FHIR_HPT_SYSTEM` | `urn:synergyone:codesystem:ppb-hpt` | Branded (PH) HPT codes only |
| `FHIR_PATIENT_SYSTEM`, `FHIR_ENCOUNTER_SYSTEM`, `FHIR_PRACTITIONER_SYSTEM` | `urn:synergyone:…` | Until the national registries are connected |
| `FHIR_CLINITRACK_BASE` | none | Patient references become absolute |

## Roadmap

| Phase | What | Needs |
|---|---|---|
| **1. Conform** (done) | The read-only facade on the DHA profiles, identifiers, codes and extensions; Provenance; the guide vendored, conformance tests and the HL7 validator in CI. CliniTrack orders coded with DHA generic product codes are read without mapping. | Nothing |
| **1b. Kenya Core** (done) | AllergyIntolerance on Kenya Core; safety alerts as DetectedIssue, messages to patients as Communication, the monthly pharmacy return as Measure and MeasureReport (also sent to CliniTrack with the return); Kenya Core vendored and checked. | Nothing |
| **2. National exchange** | PharmTrack as a dispensing system on the national ePrescription server: look up a prescription by its national number (`MedicationRequest?identifier=`) and queue it for dispensing, as CliniTrack orders are now; send each MedicationDispense (completed, declined with a DHA status reason, returned) and its Provenance through the outbox; authenticate with SMART on FHIR backend services (OAuth client credentials) against the HIE identity provider. | The HIE endpoint and a client registration from DHA, sandbox credentials, and whether PharmTrack or CliniTrack submits dispenses for SynergyOne facilities |
| **3. Registries** | Kenya Core Patient, Practitioner and Organization: the client registry number (SHA/CR) or national id on patient references, KMPDC/PPB licence numbers for prescribers and pharmacists (health worker registry), MFL/FID from the facility registry instead of `FHIR_FACILITIES`. | Registry API access; where licence numbers live in SSO or CliniTrack |
| **4. Remaining features** | Verify the prescription digital signature; carry SHA/insurer pre-authorisation (with the eClaims guide); MedicationStatement for medication history; allergies written back to the HIE; CliniTrack messages on DHA codes. | Phases 2 and 3 |

## To confirm

1. The ePrescription guide is a draft (0.1.0, experimental); Kenya Core is
   1.0.0. Profiles and code systems may change; refresh the vendored copies
   when DHA publishes a release.
2. Whether SHA/DHA publish their own Measure for pharmacy returns. Until then
   the MeasureReport points at PharmTrack's `pharmacy-return` Measure, whose
   URL (`https://pharmtrack.synergyone.ke/fhir/…`) should be confirmed as
   SynergyOne's canonical base.
3. Whether the prescription number on `MedicationRequest.identifier` should be
   the national eRx number (RX-YYYY-SITE-SEQ) once one is issued, and how it
   reaches PharmTrack (phase 2).
4. Whether the medication identifier (`KE-MED-…` in the guide's examples) is a
   separate PPB number or the HPT code PharmTrack sends.
5. The terms of use of the PPB terminology (Open Concept Lab) for the vendored
   code lists.
6. Whether consumers need `_include`, `_lastUpdated`, `Patient/$everything`,
   or write interactions on the facade.
