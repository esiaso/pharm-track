# Decision support (DSS)

PharmTrack owns the medication knowledge that guides prescribing, verification
and dispensing: interactions, contraindications, dose limits, allergy classes
and cross-reactivity, and duplicate-therapy groups. CliniTrack keeps the
non-medication rules (critical lab values, NEWS2, problem-list rules, clinical
protocols). The full brief is the DSS build prompt (v0.2, 14 December 2026).
It is built in phases, one pull request per phase per repository.

| Phase | What | State |
|---|---|---|
| 1. Shared foundations | Shared alert keys and severity mapping, knowledge releases and their pull API, CliniTrack's allergy classes, duplicate groups and starter interactions merged into PharmTrack, the "same answer" test | This change |
| 2. Knowledge sync | `knowledge.released` / `knowledge.applied`, CliniTrack loads releases | Next |
| 3. Live check on the pad | `/dss/check` v2, called by CliniTrack with timeout and fallback | |
| 4. Allergy and outcome sync | | |
| 5. New pharmacy decision support | Renal, paediatric, lab monitoring, high-alert, look-alike/sound-alike, alternatives, tuning, test bench | |
| 6. Stewardship and interventions | | |
| 7. Hardening | | |

## Alert keys (shared with CliniTrack)

One key format in both systems, so an override given in one is recognised in
the other. The module is copied into both repositories with identical tests
(open item 4): `apps/api/src/domain/dss-alert-key.ts` here and
`packages/domain/src/dss-alert-key.ts` in CliniTrack. Change both together and
bump `DSS_SHARED_VERSION`.

`<TYPE>:<subject>:<drug>`, where `drug` is the HPT code:

| Alert | Key | Example |
|---|---|---|
| Allergy | `ALLERGY:<allergy id>:<drug>` | `ALLERGY:7f3a…:GE10160` |
| Interaction (pair, sorted) | `INTERACTION:<drug>+<drug>` | `INTERACTION:GE10403+GE10586` |
| Duplicate therapy (pair, sorted) | `DUPLICATE_THERAPY:<drug>+<drug>` | `DUPLICATE_THERAPY:GE10403+TST-NAP` |
| Contraindication | `CONTRAINDICATION:<ICD code>:<drug>` | `CONTRAINDICATION:K25.9:GE10403` |
| Dose limit | `DOSE_LIMIT:<rule id>/<single or daily>:<drug>` | `DOSE_LIMIT:42/daily:GE10177` |
| Pregnancy, lactation, formulary | `<TYPE>:<drug>` | `PREGNANCY:GE10586` |
| Early refill | `EARLY_REFILL:<schedule id>/<fill>:<drug>` | |

`:`, `+` and `%` inside a part are percent-encoded. With these keys the same
drug on two lines raises the alert once per line, and one override covers
both. When several rule rows raise the same key, the most severe is kept.

**What changed for PharmTrack users:** alert keys used to carry the line
reference (`ALLERGY:<line>:<allergy>`). A client that builds keys itself must
take them from the check response, as the web app and CliniTrack already do.

## Severity mapping

| PharmTrack | CliniTrack | On the pad | At verification |
|---|---|---|---|
| INFO | INFO | Shown | Shown |
| WARNING | WARNING | Reason needed | Pharmacist's own reason if new or changed |
| HARD_STOP | CRITICAL | Blocks signing unless the facility allows consultant override | Blocks dispensing |

Interactions: MINOR → INFO, MODERATE → WARNING, CONTRAINDICATED → HARD_STOP.
MAJOR → HARD_STOP when `DSS_MAJOR_INTERACTION_BLOCKS=on`, otherwise WARNING.

`TODO(dss-open-item-5)`: the brief marks "MAJOR blocks" as decided but pending
confirmation. The setting is **off** by default so nothing changes for
facilities until it is confirmed. CliniTrack already treats MAJOR as CRITICAL,
so the two systems disagree on MAJOR until the setting is switched on. The
setting travels in every knowledge release (`policy.majorInteractionBlocks`),
so CliniTrack will follow PharmTrack once it loads releases (phase 2).

## Knowledge sources and precedence

Every rule set has a **kind of source** (`tier`): Facility MTC, National
guideline or list, Licensed knowledge base, or Starter (demo only). When two
active sources hold the same rule (the same drug pair, the same drug and
condition, the same dose-limit scope, the same allergy class row, the same
group row), only the rows of the highest tier are used:

**Facility MTC → National → Licensed → Starter.**

The safety check and the knowledge release apply the same rule, so they give
the same answer. Rules entered before rule sets existed count as Starter.
Rule sets loaded before this change are Licensed.

Not yet built (later phases): a local override that names the exact row it
overrides with a reason, kept when that source updates and flagged for MTC
review when the row changes; review dates per source.

## Knowledge releases

A release is a numbered (`YYYY.MM.n`), unchangeable copy of every active rule
after precedence, as canonical JSON (keys sorted, no spaces) with its sha256.
The schema is [`docs/api/events/knowledge.release.schema.json`](../api/events/knowledge.release.schema.json).

| Call | Who | What |
|---|---|---|
| `GET /api/v1/dss/knowledge/releases` | PHARMACIST, SYSTEM | Releases, newest first, without content |
| `GET /api/v1/dss/knowledge/releases/preview` | PHARMACIST | What a release built now would hold, and what precedence leaves out |
| `GET /api/v1/dss/knowledge/releases/latest` | PHARMACIST, SYSTEM | The newest published release |
| `GET /api/v1/dss/knowledge/releases/:version` | PHARMACIST, SYSTEM | One release, withdrawn ones included (for rollback) |
| `POST /api/v1/dss/knowledge/releases` | PHARMACIST | Publish (`reason`, optional `force`); 409 when nothing changed |
| `POST /api/v1/dss/knowledge/releases/:version/withdraw` | PHARMACIST | Withdraw (`reason`); latest falls back to the one before |

The GET calls return the release text exactly as hashed, with `ETag: "<sha256>"`,
`X-Knowledge-Release-Version`, `-Sha256` and `-Status`. Send `If-None-Match`
with the ETag to get `304 Not Modified`. The receiver checks the sha256 over the
body before loading it (`verifyRelease` in `domain/knowledge-release.ts`).

Every rule set in a release was already approved by a second pharmacist, so
publishing needs one pharmacist. With `DSS_KNOWLEDGE_PUBLISH=on`, activating or
retiring a rule set also publishes a release (a failure is logged and never
undoes the activation). Publishing and withdrawing are audited
(`dss.knowledge.publish`, `dss.knowledge.withdraw`).

In the web app: **Clinical content → Knowledge releases**.

## Starter knowledge

`npm run seed:dss -w apps/api` loads five ACTIVE rule sets of tier Starter,
marked "Starter, not for clinical use": CliniTrack's starter interactions
(`2026.12-starter`, each row naming its reference), allergy classes with
cross-reactivity, therapeutic groups and the duplicate-exempt list, merged with
PharmTrack's sample rules (one row per ATC pair; where both had a pair,
CliniTrack's row is kept). It retires the unmanaged sample rows it replaces.
Running it again changes nothing. Any licensed, national or MTC set takes
precedence over it. The data is in `apps/api/src/domain/dss-starter.ts`.

## The "same answer" test

`apps/api/test/fixtures/dss-same-answer/cases.json` holds 64 sample patients
and prescriptions (codes starting `TST-` are test codes, not PPB HPT codes).
`expected.json` holds the agreed alert keys and severities on the starter
release. PharmTrack's unit test checks its engine against it on every run.
CliniTrack runs its own engine on the same release and cases from phase 2,
for the rule types it supports (allergy, interaction, duplicate therapy).
Regenerate `expected.json` with `npm run dss:same-answer -w apps/api` only when
an answer is meant to change, and review the diff.

### Allergy grading (a facility setting)

The same-answer run first found one difference between the systems: allergy
grading. PharmTrack blocked only a confirmed severe allergy; CliniTrack blocks
any same-drug or same-class match. It was decided (15 December 2026) to make
this a per-facility choice, under **Settings → Safety policy → Allergy alerts**:

| Grading | Same drug or same class | Cross-reactive class |
|---|---|---|
| `CONFIRMED_SEVERE` (default, today's PharmTrack behaviour) | Blocks if the allergy is confirmed and severe or life-threatening; otherwise warns | Warns |
| `ANY_MATCH` (CliniTrack's behaviour today) | Blocks | Warns |

The rule is `allergyAlertSeverity` in the shared module, so both systems grade
the same way. Each knowledge release carries the default and the facilities
that differ (`policy.allergyGrading`, `policy.facilities`). After changing a
facility's grading, publish a new release so CliniTrack follows it.

`expected.json` holds the answers under both gradings (`answers`, and
`answersAnyMatch` for the 4 cases that change). CliniTrack's current logic,
run on the 64 cases, matches the `ANY_MATCH` answers in all of them.

## Settings

| Setting | Default | What |
|---|---|---|
| `DSS_KNOWLEDGE_PUBLISH` | off | Publish a release when a rule set is activated or retired. In production it needs `CLINITRACK_TOKEN` and `CLINITRACK_MESSAGES_TOKEN`. |
| `DSS_MAJOR_INTERACTION_BLOCKS` | off | MAJOR interactions block (open item 5). |
| Allergy alerts (Settings, per facility) | Confirmed severe | See *Allergy grading* above. |
