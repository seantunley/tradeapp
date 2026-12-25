# Private TradeApp Cover Certificates

## Identity and scope

Issue #1379; implementation in PR #1380. Give Cover only. Owner Trust Reports and independent VIN reports retain their existing access rules. Source links below; CI and independent security review pending.

## Architecture and implementation

On phones, [CoverCar](../../mobile/src/redesign/give/CoverCar.tsx) presents the certificate control alongside the authorised vehicle when Details opens (#1454). The separate Place cover draft shows a verification message in that space. Neither the listing nor a draft or prepared thumbnail can unlock a certificate. The current detail or metadata response controls the button, and the download endpoint independently checks eligibility.

```mermaid
flowchart TD
  A[Give Cover vehicle detail] --> B{Server confirms active cover}
  B -->|No| C[Locked certificate button]
  B -->|Yes| D[Explicit authenticated download]
  D --> E[Validate user and dealership against cover]
  E --> F[Build private edition without persistence]
  F --> G[Recheck current cover and fingerprint]
  G --> H[Audit authorised download]
  H --> I[Private PDF attachment]
```

[Cover eligibility](../../backend/core/cover_certificates.py) matches submission ID, submitting user ID, acting dealership and active state; invalid or incomplete records fail closed. [PDF routes](../../backend/routes/submission_pdfs.py) reuse the existing allowlisted report projection and [renderer](../../backend/pdf_valuation/header.py), adding the authoritative dealership name, submitting user, latest submitted cover amount and timestamp. No dealership branding is added. Every newly generated copy is rechecked; the final download audit is committed before delivery. Existing storage limits and the digital seal apply.

## Data and API

No schema migration. The current cover row and dealership/user records determine the identity and fingerprint. Logical kind `valuation:cover-certificate`, audience `cover:<dealership_id>:<user_id>`; generated on demand, never persisted. GET `/api/cover/submissions/{id}/cover-certificate.pdf` and legacy `/trust-report.pdf` alias both require a bearer session. No query-token grants; no preview or external share action; attachment with private no-store headers. Access errors use existing 401/403/404; changed fingerprints return 409. The cover detail includes `can_download_certificate`.

## Security, lifecycle and cost

Before placement: locked even if a report exists. Amended amounts produce a new fingerprint. Revoked, expired, cancelled or declined covers and concluded/archived/retracted cars cannot download. Standing covers beyond the feed remain valid under #454 until the cover or deal ends. Other users/dealerships cannot retrieve the copy. All-dealership view cannot act. No data goes to suppliers; no supplier costs. Uses existing bounded PDF queues, media cache and sealing. Adds zero persisted PDF bytes per certificate or revision. Certificate downloads emit `document.cover_certificate_downloaded` on the existing audit trail; no certificate version is stored. Previously downloaded PDFs cannot be revoked or prevented from manual redistribution; the document states private use and point-in-time validity.

## Report availability (#1370)

The certificate and owner Trust Report routes wait only for the vehicle report's first delivery (`submission_report_arriving` in `services/cartrust_ownership.py`). Ownership enrichment that is still arriving no longer blocks a certificate; the PDF marks ownership as incomplete, missing or unverified instead. Certificates are still built on demand, so a later ownership update appears in the next download without any stored copy to refresh.

## Frontend

On a direct car link [CoverCar](../../mobile/src/redesign/give/CoverCar.tsx) reads navigation IDs independently of the detail (#1385). An ID never enables certificate download. The fresh detail controls the button even if Previous and Next could not load, and the download still checks eligibility on the server.

[Give Cover detail](../../mobile/src/redesign/give/CoverCar.tsx) and shared report button show the locked state and explicit download on phone PWA and desktop. Report shortcuts open the VIN list without auto-download. On phones the seller's VIN-linked reports and the certificate button sit in the car's Reports tab (`SellerReports`); on a computer the page lists those reports in its own Reports card, each with View, and direct links (`tab=reports`) keep the "Reports" sheet (#1412, #1530). The certificate button stands at the foot of the Your cover card there. While locked it has a dashed outline and a lock, stays readable and says "Submit an active cover to unlock" (#1530). No new native sharing surface; signed-in mobile browser is required for native clients. The "Trust Report on file" badge ([TrustReportBadge.tsx](../../mobile/src/redesign/give/TrustReportBadge.tsx)) explains the lock in plain dealer wording: "The dealership that loaded this car has a full Trust Report for it. Give cover to unlock your private Cover Certificate." (#1403; it no longer says "generated").

## Testing and deployment

[Backend integration](../../backend/tests_docstore/test_cover_trust_report.py) covers no-cover refusal, private fields, legacy alias, amendment, revocation, wrong dealership, expiry and media reuse. [Frontend regression](../../mobile/__tests__/redesignCoverCar.test.tsx) covers locked/unlocked and shortcut behaviour. The desktop test also checks that the pricing context (TransUnion strip, new list price) sits in the cover panel (#1374), and that the reports are on the page with nothing to open first (#1530). Report lifecycle changes from #1371 are reconciled above; deploy to development and verify both form factors and an owner copy. Roll back via reviewed code revert; no migration.

## Certificate isolation from owner reports (#1444)

The combined read of dealership details and original image descriptors is confined to the owner report path. Give Cover still builds the certificate from the agent’s allowed vehicle fields and the live qualifying cover. Each download reloads the user and checks the cover again before recording the release. A browser revalidating a vehicle photo cannot reuse that link to fetch a certificate.

## Ownership service hours (#1449, in review)

The Give Cover report area can show a scheduled ownership check even after the initial report is available. The certificate still requires an eligible active cover. The server checks permission again at download. The scheduled stage and the push notification grant no right to a certificate. See the [service calendar and checks](../modules/ownership-hours.md).

## The owner's picked reports (#1479, in review)

The covering dealer's copy prints the same report sections the owning dealer bought for the car's Trust Report (`trust_sections.bought`, read from the car's `trust_report_sections` and its orders). It is still free.

An edited car is a new version with an ID of its own. While its VIN is unchanged, the bought reports move to it (#1499, in review), so a certificate for the new version prints them too. Covers on the old version are cancelled by the edit, so its certificate can no longer be downloaded.

The sections are part of the copy's fingerprint, so a later pick by the owner rebuilds it on next download. Sections the owner did not buy are left out of the copy too. Everything else about the certificate is unchanged: its permissions, its cover checks and its private fields. See the [reporting reference](../architecture/reporting-architecture.md#the-trust-reports-picked-reports-1479-in-review).

## Fewer database round trips (#1444)

The [pick list](../../backend/routes/submission_pdfs.py) finds the car's certificate order in the same statement as its other reports. The certificate itself stays admin-only and no link to it is answered.

## After the UX check of 25 December 2026 (#1536)

The certificate downloads as `TradeApp_Cover_Certificate_<reference>.pdf`, from the server and from the Give cover page. A failed download asks the dealer to contact TradeApp. Who can download it, its checks and its contents are unchanged.

## Market listings on Give cover (#1532, in review)

[CoverCar](../../mobile/src/redesign/give/CoverCar.tsx) passes the car's name, mileage and first photo to the AutoTrader and WeBuyCars listings, which show where this car would fit among the adverts. The dealer uses it to judge what the car could retail for before pricing a cover. It shows no price for the car, fills in nothing on the cover form and says it isn't a suggested selling price or cover. It uses only what the page has already loaded, and the certificate, its permissions and its content don't change. The rules are in the [frontend architecture](../architecture/frontend-architecture.md), "Where a car fits in the market listings".

## Trust Report front page, Find anything and moving numbers (#1546, in review)

The certificate does not get the Trust Report's front page. It keeps its own heading, identity line and seal at the end. It shares the new order of its sections, the open condition map, and the line that shows TransUnion trade and retail. No cover stands on that line. The agent's own cover keeps its place in the certificate, and no other dealer's cover reaches the builder. On a computer the Give Cover page, its Review cover button and the confirmation are blue, the colour of giving cover; the steps and the checks are the same. Tests: [test_cover_trust_report](../../backend/tests_docstore/test_cover_trust_report.py) and test_trust_report_front.

## Revision history

| Date | Change |
| --- | --- |

2026-12-19 — initial implementation and regression coverage (#1379 / #1380); not deployed or independently verified.

2026-12-20 — certificates wait only for the first report delivery, not ownership enrichment; desktop pricing context moved to the cover panel (#1370, #1374 / #1371).
