# PharmTrack

Pharmacy management for the **SynergyOne** suite: drug formulary coded with
**WHO ATC** and **PPB HPT** codes, medication safety (allergies, interactions,
contraindications, dose limits, pregnancy/lactation, ADRs), dispensing linked to
**SupplyTrack**, billing through **CliniTrack**, and refill tracking with patient
SMS reminders.

- Brief: [docs/PROMPT.md](docs/PROMPT.md)
- Architecture, workflows, phased plan: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)
- Integration contracts: [CliniTrack](docs/api/clinitrack-contract.md) · [SupplyTrack](docs/api/supplytrack-contract.md) · [OpenAPI](docs/api/openapi.json)
- The siblings as built: [CliniTrack's FHIR message protocol](docs/api/clinitrack-synergyone.md) (`CLINITRACK_PROTOCOL=synergyone`) · [SupplyTrack's HMIS API](docs/api/supplytrack-hmis-api.md) (`SUPPLYTRACK_PROTOCOL=hmis-api`)
- FHIR R4 facade: [docs/FHIR.md](docs/FHIR.md) · Data protection review: [docs/DATA-PROTECTION.md](docs/DATA-PROTECTION.md)
- Deployment (Docker, settings, Zebra printers): [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md)
- Load test (a year of data, timings, how to rerun): [docs/LOAD-TEST.md](docs/LOAD-TEST.md)
- Decision support (DSS): [docs/dss/README.md](docs/dss/README.md)

## Stack

NestJS 11 API (`apps/api`) · Next.js 15 web app (`apps/web`) · PostgreSQL via Prisma.

## Getting started

```bash
npm install                                   # installs both workspaces, generates Prisma client
cp apps/api/.env.example apps/api/.env        # set DATABASE_URL
npm run prisma:migrate -w apps/api            # create the schema
npm run seed -w apps/api                      # sample ATC codes, placeholder HPT codes, sample drugs and rules
npm run seed:dss -w apps/api                  # optional: starter decision support rules (not for clinical use)
npm run stubs -w apps/api                     # local SupplyTrack (:5000), CliniTrack (:4000) and SSO (:4400) stand-ins
npm run dev:api                               # http://localhost:3000, Swagger at /docs
npm run dev:web                               # http://localhost:3001
```

Or run everything in Docker (PostgreSQL, API, jobs worker, web app):
`NODE_ENV=development docker compose up -d --build`. See [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md)
for production settings.

## Web app

The pharmacy web app (`apps/web`) has:

- **Over the counter**: sells a medicine without a prescription. CliniTrack bills it, its cashier takes the payment, and it is dispensed here once paid.
- **Dispensing**: the queue per store, and an order screen that shows the billing in CliniTrack (checked again before every hand-over) and SupplyTrack's live stock for each medicine and its substitutes, to verify (safety checks with override reasons), dispense (quantities, generic substitutes, controlled-drug witness, labels, counselling), print labels (in the browser, or ZPL to a Zebra printer on the network or as a file), send the collection SMS, record returns and cancel.
- **Ward returns** (pharmacists): find what was dispensed by patient or prescription number, and take several medicines back at once. Each goes back on its batch in SupplyTrack and is credited in CliniTrack.
- **Add stock** (pharmacists): record medicine that reached the pharmacy outside a SupplyTrack delivery or transfer (batch, expiry, quantity, where it came from). It goes straight into SupplyTrack as a stock receipt and can be dispensed at once.
- **Marezi queue** (on the dispensing screen, when the facility's queues run on Marezi eQMS): staff pick the counter they are at, then call the next token, call one out of turn, call again, complete, park (standby or no-show), recall and send a patient on with the same token. The served token opens the patient's open fills. PharmTrack never calls Marezi itself: every call goes through CliniTrack's eQMS relay with PharmTrack's CliniTrack token. An administrator switches the panel on and names the counters under **Settings**. See [the CliniTrack contract](docs/api/clinitrack-contract.md#e-marezi-eqms-queue-through-clinitrack).
- **Refills**: due, overdue and upcoming refills for the facility, start a refill, see fills and SMS sent.
- **Patients**: allergies (record, confirm), medication history, adverse drug reactions with PPB report download.
- **Formulary**: search by name, internal code, ATC or HPT code, edit with a reason (versioned), facility status, prices, version history. **SupplyTrack items** pulls SupplyTrack's pharmaceutical items and matches each to CliniTrack's medicine for its HPT and ATC codes; SupplyTrack's item code is the internal code. See [docs/FORMULARY.md](docs/FORMULARY.md). Forms that ask for an HPT or ATC code look it up by name.
- **Search** (top bar, Ctrl/⌘ K): pages by name, a patient or a CliniTrack prescription by its full number (no partial matches, so it can't list patients; each patient found is written to the access log), and medicines by part of the name or HPT code.

- **Clinical content** (pharmacists; code lists by administrators): load WHO ATC/DDD and PPB HPT releases, safety rule sets (interactions, contraindications, dose limits, allergy classes and cross-reactivity, duplicate-therapy groups; a second pharmacist approves; facility MTC rules take precedence over national and licensed ones), facility formularies and the drug master from CSV, each checked before it is applied. See [docs/CLINICAL-CONTENT.md](docs/CLINICAL-CONTENT.md), which also covers the `npm run content:import` command line.
- **Knowledge releases** (pharmacists, under Clinical content): publish a numbered, fingerprinted copy of every active safety rule for CliniTrack, so the prescription pad and the pharmacy check against the same rules (each facility chooses whether any allergy match blocks, under Settings); withdraw one to fall back to the release before. See [docs/dss/README.md](docs/dss/README.md).
- **Reports** (pharmacists): monthly returns for SHA/DHA (through CliniTrack) and stock-out reports for SupplyTrack, each checked, submitted and amended by version; stock-out days per item; WHO prescribing indicators by prescriber; refill adherence (days covered, late refills) by patient; the controlled-drug register with dispenser, witness and totals per drug; the ADR queue for PPB with due dates and batch export. Tables download as CSV.
- **Data protection** (administrators): the patient access log (who read whose data, when and why), a patient's full data export, removing SMS contact details on request, and the retention job. See [docs/DATA-PROTECTION.md](docs/DATA-PROTECTION.md).
- **Connectors** (system administrators): the CliniTrack and SupplyTrack connections: address, type and keys (stored encrypted), a test that changes nothing in the other system, and the last message each way. See [docs/CONNECTORS.md](docs/CONNECTORS.md).
- **Integrations** (pharmacists): messages waiting, failed or dead for CliniTrack and SupplyTrack (administrators can retry), batch recalls with the patients who received each batch, and stock alerts.

### Signing in

Everyone starts at the sign-in page (`/login`). Without SSO settings the web app
runs in dev mode: the page asks for the user, role, facility and store (which can
be changed later from the chip at the top right), and they are sent as
`x-user-id` / `x-user-roles` headers (API `AUTH_MODE=dev-headers`). With SSO
settings the page shows a "Sign in with SynergyOne ID" button instead.

**PharmTrack passwords** (`AUTH_MODE=local` on the API, no SSO settings on the
web app): the page asks for a username and password. Each person works at one
facility and one pharmacy, set on their record under **Administration → Users**.
A system administrator (`ADMINISTRATOR`) sets up facilities, their HMIS
connector (CliniTrack) and their pharmacies under **Administration → Facilities**;
a facility administrator (`FACILITY_ADMIN`) manages the users and reports of
their own facility. Set `AUTH_SECRET` (32+ random characters) in production.
For local testing, `PHARMTRACK_SEED_TEST_USERS=true` (refused in production)
sets up CliniTrack's default facility (code `DEMO`, PharmTrack id from
`CLINITRACK_FACILITIES`, else `FAC-1`; pharmacy from `CLINITRACK_STORES`, else
`STORE-MP`) and one user per role, all with the password `PharmTrack2026`
(or `PHARMTRACK_TEST_PASSWORD`): `sysadmin`, `facadmin`, `pharmacist`,
`pharmtech`, `prescriber`, `storekeeper`. Existing users are left alone. For the
first administrator of a real deployment, set `PHARMTRACK_FIRST_ADMIN` and
`PHARMTRACK_FIRST_ADMIN_PASSWORD` while the user list is empty.

While no facility is set up, the API creates them from `CLINITRACK_FACILITIES`,
`CLINITRACK_STORES` and `FHIR_FACILITIES`. Those settings still win where they
name a facility; a CliniTrack code or facility they leave out is looked up under
Facilities (its HMIS code and default pharmacy, and its MFL code for FHIR).

With SynergyOne ID (the suite's Keycloak), the token says who signed in and
PharmTrack's own staff list (**Administration → Users**) gives their roles and
facilities, matched on the PeopleTrack employee number, then the username. Set
up the Keycloak client and the first administrator as in [docs/SSO.md](docs/SSO.md).

To sign in through the local stand-in on :4400 instead, which puts the role in
the token:

```bash
# API (apps/api/.env)
AUTH_MODE=oidc
SSO_ISSUER=http://localhost:4400
SSO_AUDIENCE=pharmtrack
SSO_ROLES_FROM=token

# Web (apps/web/.env.local, read at build time)
NEXT_PUBLIC_SSO_AUTHORITY=http://localhost:4400
NEXT_PUBLIC_SSO_CLIENT_ID=pharmtrack-web
```

The local stand-in shows a form to pick a user, role and facility. For a
service account token (role `SYSTEM`):
`curl -d grant_type=client_credentials -d client_id=supplytrack localhost:4400/token`.
See `apps/api/.env.example` for the claim and role mapping settings.

## Tests

```bash
npm test -w apps/api                          # unit tests (e2e is skipped unless E2E_DATABASE_URL is set)
E2E_DATABASE_URL=postgresql://… npm run test:e2e -w apps/api   # end-to-end flow on a throwaway database
npm run openapi -w apps/api                   # regenerate docs/api/openapi.json
```

The end-to-end suite truncates every table in `E2E_DATABASE_URL` (after applying
migrations there with `prisma migrate deploy`), so use a throwaway database.

Browser tests (Playwright, in `e2e/`) drive the web app: every screen, the
dispensing flow from a CliniTrack prescription to Zebra labels, settings, roles,
search, dark mode and the phone layout. They start the stubs, the built API and
the built web app on ports 4000, 5000, 3000 and 3001, and reset the database too:

```bash
npm run build -w apps/api && npm run build -w apps/web
npx playwright install chromium               # once
E2E_DATABASE_URL=postgresql://… npm run test:browser
```
