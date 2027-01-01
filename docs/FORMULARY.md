# The formulary from SupplyTrack and CliniTrack

**Formulary > SupplyTrack items** keeps one line for each pharmaceutical item in
SupplyTrack. The item code is PharmTrack's **internal code**. The HPT and ATC
codes are those of the CliniTrack medicine the item is matched to.

Before the first pull:

* both systems are connected under Administration > Connectors, SupplyTrack with its
  HMIS API and CliniTrack with SynergyOne messages;
* the WHO ATC and PPB HPT code lists are loaded under Clinical content > Code sets.
  An item whose code is not in them stays Incomplete.

A pharmacist pulls the items the first time. After that they are pulled every hour.

## Matching

The first of these that fits is used:

1. the medicine a pharmacist chose;
2. the medicine linked to the item at CliniTrack's Check Point;
3. the medicine with the same code as the item;
4. the only active medicine with the HPT code SupplyTrack has for the item;
5. the same ATC code, ingredients, strength, form and route, when they lead to one HPT code.
   Injections and infusions are never matched this way, because one concentration comes in several sizes.

Anything else is **Unmatched**. Medicines with the same name are suggested, and a pharmacist chooses one.

| Status | Meaning |
|---|---|
| In formulary | Both codes are known, and the item belongs to the drug with that HPT code. |
| Incomplete | Matched, but something is missing or the strengths differ. The note says what to correct. |
| Unmatched | No medicine in CliniTrack yet. |
| Left out | A pharmacist left it out. |

CliniTrack's HPT codes are mostly generic (GE) codes, so several brands usually share one drug.

## What a pull changes

It adds a drug when PharmTrack has none with that HPT code. It never changes or discontinues a drug
already here. Where the ATC codes differ the item says so, and a pharmacist can take CliniTrack's.
When an HPT code is corrected in CliniTrack, the item moves to the drug with the new code; the drug with
the old code stays until a pharmacist discontinues it. If either system cannot be read in full, nothing changes.

## API

| Call | Role |
|---|---|
| `GET /api/v1/formulary/items?show=&q=&page=` | pharmacy staff |
| `GET /api/v1/formulary/items/medicines?q=` | pharmacist |
| `POST /api/v1/formulary/items/pull` | pharmacist |
| `PUT /api/v1/formulary/items/{internalCode}` with `{clinitrackCode}`, `{leftOut: true}` or `{}` to match again | pharmacist |
| `GET /api/v1/formulary/atc?q=&level=` looks up the loaded ATC codes | as `GET /formulary/drugs` |
