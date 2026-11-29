# PharmTrack branding

PharmTrack is the pharmacy management product of the **SynergyOne Application Suite** by
Synergy Informatics Limited, alongside CliniTrack, SupplyTrack, LabTrack, PeopleTrack,
RadTrack, FinTrack and OncoTrack. The source is the suite brand framework,
[`synergyone-brand-framework.png`](synergyone-brand-framework.png).

| | |
|---|---|
| Product | **PharmTrack**: Pharmacy Management System (PMS) |
| Tagline | *Safe Dispensing. Better Patient Care.* |
| Suite tagline | *Connected Solutions. Smarter Operations.* |
| Product colour | Pharm Emerald `#047857` (logo, wordmark "Track", sign-in highlights) |
| Suite colours | Corporate Navy `#16345B` (brand text), Suite Blue `#0B65B9` (buttons, links, focus) |
| Fonts | Montserrat for brand headlines, Inter for the interface (both bundled in `apps/web/app/fonts`) |

Where it lives in the code:

| Where | What |
|---|---|
| `apps/web/lib/brand.ts` | Product name, descriptor, taglines and brand colours. |
| `apps/web/app/globals.css` | Theme tokens (`--navy`, `--suite-blue`, `--pt-accent`) for light and dark mode. |
| `apps/web/components/Brand.tsx` | PharmTrack mark (capsule on the emerald tile), wordmark, SynergyOne wordmark, suite icon and the "Part of the SynergyOne Suite" endorsement. |
| `apps/web/public/favicon.svg` | Browser icon (same mark). |
| `apps/web/public/synergy-informatics-logo.png` | Synergy Informatics company mark, shown on the sign-in page ("Developed by"). |

Rules followed, as in SupplyTrack:

* Pharm Emerald is an accent (logo, sign-in highlights), not a fill for whole screens. Suite
  Blue stays the colour of everything you can click, so the suite products behave alike.
* The sign-in page carries the endorsement line and the company mark. The company mark is
  supplied on white, so it sits on a white tile in dark mode too.
* The sign-in page follows SupplyTrack's layout: form on the left, suite panel on the right.
