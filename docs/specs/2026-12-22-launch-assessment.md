# Tarazu OS: launch assessment (22 December 2026)

Scope: the code on `main` as of `b02a31e`, the live PRD v1.0, and outside market research.
Nothing in the product was changed. This is input for planning the next phase.

## 1. Verdict

The core is sound: offline billing, khata, stock, purchases, returns, GST summary and export work, and
tenant isolation and idempotent sync are tested. **It is not yet launchable.** A new shopkeeper cannot
set the shop up without a developer, and one reinstall or lost phone loses data.

The next phase should finish the product you have before adding new features.

## 2. Test results

| Suite | Result |
|---|---|
| Web lint, typecheck, unit tests | pass, 595 tests |
| Web build and bundle budget | pass, 120 KB gzipped first load (limit 250) |
| API `mvn verify` on Postgres 16 | pass, 150 tests (the 100k-operation scale job was not run) |
| Browser tests (Playwright) | 73 of 74 on first run; the one failure passed 4 of 4 reruns, so it is flaky |

Browser tests need the sandbox's Chromium path here; CI installs its own.

## 3. Must fix before any real shop

"Seen" = reproduced or read in code by the lead reviewer. "Review" = reported by a code review pass with
file references, not independently re-checked.

| # | Problem | What the shopkeeper experiences | Evidence |
|---|---|---|---|
| 1 | Bill lines unreadable on a 360 px phone | Item names collapse to one or two letters ("M… M… ae-") | Seen (screenshot), `ui/Bill.tsx:240` |
| 2 | No screen to set the owner PIN | Cannot approve returns or large discounts, export, or pair a second counter | Seen |
| 3 | GSTIN, GST mode, shop name not editable | A GST shop stays "Not GST registered" | Seen, `ui/Settings.tsx:78` |
| 4 | First run asks for a pairing code and "Server" path | Dead end: sign-up (`#/onboarding`) is linked from nowhere | Seen, `App.tsx:83` |
| 5 | Invoice numbers are 18+ characters | GST Rule 46(b) allows 16, so tax invoices are non-compliant (confirm with your CA) | Seen, `billing/numbering.ts` |
| 6 | No restore, and sync down to devices is not deployed | New or reinstalled phone has no items, stock, khata or history | Review, `infra/powersync/` |
| 7 | No production deployment | No Dockerfile, TLS, `/api` proxy or database backups | Review |

## 4. High priority

| Problem | Effect | Evidence |
|---|---|---|
| Draft bill is memory-only and the PWA auto-updates | A refresh or update empties the bill at the counter | Seen (`ui/billStore.ts`, `vite.config.ts:28`) |
| Items cannot be edited or removed | A wrong name, barcode or tax rate is permanent (`updateItem` exists, no screen) | Seen |
| Return receipt says the customer "owes" the amount | Says the opposite of what happened | Review, `ui/Receipt.tsx:94` |
| Server-rejected entries have no screen | "Needs your attention" with nothing to open | Review |
| Rejected invoice still moves stock and khata | Customer debited with no bill | Review |
| Sale can be dropped as "duplicate" after the local database is recreated | Silent loss of a sale | Review, `sync/oplog.ts` |
| Two counters set up by OTP within about a minute share a series | Second counter's bills rejected | Review |
| Consent events get 403 from the server | The DPDP consent record stays empty | Review, `khata/consent.ts` |
| Sign-up and pairing throttles can be abused | One caller can reset OTP limits or block pairing for all shops; no per-IP OTP limit (SMS cost) | Review (the throttle delete was seen in `V6__otp_onboarding.sql`) |
| No tax rules or master products loaded | Server tax checks never fire; barcode lookup always misses | Review |
| Adding an unknown item mid-purchase loses the purchase | Retype everything | Review |
| Few corrections | A wrong khata payment or purchase cannot be reversed | Review |

Also lower: double tap can record a khata debt twice; Punjabi and Gujarati are offered but empty (seen);
sign-up and sync status are English only; the sync badge counts operations but calls them "bills"
(122 demo bills showed as "1872 bills waiting to back up", seen).

One reported bug was checked and dropped: loose sales in grams do show the correct unit (250 g shows 0.25 kg).

## 5. UI/UX improvements

Keep the three-button home (Bill, Khata, Stock); the PRD forbids redesigns and it works.

1. **Phone bill screen:** two-line cart row (name and amount on top, steppers below).
2. **Lists:** names run into phone numbers and prices ("Mohammed Irfan9009705903", "750 ml₹40.00").
3. **Payment on phones:** keypad is cut off and "Customer owes" is clipped.
4. **First run:** language, then "New shop" or "Join my shop", then store type, then first bill. No "Server" field.
5. **Sync status:** plain words and one colour. "Saved on this phone. Not backed up yet." Tap for detail.
6. **Home:** use the empty space for today's actions: who to collect from, what is finishing, unbacked-up warning.
7. **Settings:** group into Shop and GST, Staff and PIN, Printer, Data and backup, Devices.
8. **Android Back and Escape** should close pop-ups.
9. **Low-literacy help:** icons with every word, spoken total ("₹230"), short how-to clips in Hindi.
10. **Test with shopkeepers:** 10 shops, timed tasks, before and after. This is the PRD's "tenth-pass test".

## 6. Gap against the PRD's launch (P0) list

| PRD item | Status |
|---|---|
| Offline billing, hold, return, split tender, shift | Built |
| Khata, ageing, reminders | Built |
| Purchase entry, stock ledger, starter packs | Built |
| Import from CSV/Excel/Tally (PLAT-03) | **Missing** |
| Voice billing in Hindi (POS-03) | **Missing** |
| Statement with confirm/dispute link (CRM-02) | **Missing** |
| Promise-to-pay worklist (CRM-04) | Partial or missing, verify |
| Low-stock levels and one-tap purchase order (INV-05) | Partial: a short/finished filter only |
| Staff and role management (PLAT-01) | Server only, no screen |
| 180-second onboarding (PRD 3.3) | **Missing** |
| A4 invoice for wholesale | **Missing** |

## 7. Market view

Figures are mostly from secondary sources. Check prices in the competitors' own apps before using them.

| Competitor | List price | Note |
|---|---|---|
| [Vyapar](https://scalesaathi.in/guides/vyapar-price-india/) | free mobile; ₹699/yr Android; ₹3,799+ PC | Broadest features; [some reviews](https://www.capterra.com/p/180579/Vyapar/reviews/) report sync mismatches and data loss |
| [myBillBook](https://mybillbook.in/pricing-plans) | ₹3,490 to ₹3,990/yr and higher | POS sits in the top tier |
| [TallyPrime](https://tallysolutions.com/business-guides/tallyprime-total-cost-of-ownership-india/) | ₹22,500 once | Accountant standard, heavy at a counter |
| [BUSY](https://busy.in/pricing/) | free tier; ₹11,000 to ₹22,000 once | Accounting first |
| [OkCredit](https://apps.apple.com/in/app/okcredit-udhar-bahi-khata/id1488748286) | free with ads; ₹30 to ₹99 per month | Khata first |

- Kiranas held about 91% of grocery in 2025, about 86% expected in 2030
  ([Redseer, Jan 2026](https://redseer.com/reports/why-indias-mass-grocery-still-leans-on-kirana-stores/)).
- Khatabook and OkCredit struggled to make money from free kirana tools
  ([The Ken](https://the-ken.com/story/why-khatabook-okcredits-kiranatech-failed-to-fly-off-the-shelves/)). Charge early; do not count on lending.
- GST 2.0 moved most rates in September 2025 ([BUSY](https://busy.in/gst/gst-2-0-transition-new-slab-rates/)), so dated rate tables matter.
- DPDP main duties apply from May 2027 ([summary](https://dpdpa.dcomply.in/rules/)). Customer phones and khata are in scope.
- The PRD assumes 0.4% UPI MDR from 15 October 2026. It was
  [deferred on 13 October](https://www.theweek.in/news/biz-tech/2026/10/13/npci-defers-upi-mdr-until-after-diwali.amp.html)
  with no new date found. Update the PRD and plan that revenue as zero.

**Positioning:** "The counter that never stops and never loses your hisaab." Offline and Hindi alone will not
set the product apart. Provable reliability, billing speed and easy switching can. That makes findings 1 to 7
and data import the marketing work as well.

**Pricing:** keep the PRD ladder (Free, ₹999, ₹2,999, ₹7,999 per year) and test it in the pilot. Vyapar's
₹699 Android plan is the pressure on the entry tier.

**Go to market:** pilot 20 to 30 shops in one city for 60 days before the PRD's 300 to 500 wave. Sell through
local printer/scanner resellers and CAs. April (new financial year) is when shops are likeliest to switch books.

## 8. Use cases to design and test against

| Who | Moments that must work |
|---|---|
| Kirana owner | 8 pm rush; loose atta and dal; "write it in my khata"; phone dies; month-end collection |
| Helper/cashier | Bill without seeing profit; wrong item added; customer returns a packet |
| General store | Barcode unknown; MRP changed on new stock; festival season combos |
| Wholesaler (Phase 2) | Case/piece rates; credit limit breach; order on WhatsApp; delivery and collection |
| Accountant | Month-end GSTR and Tally export without visiting the shop |
| End customer | Gets bill and statement on WhatsApp, pays by UPI, disputes a wrong entry |

## 9. Features worth adding, in order

**Already specified in `phase1-gap-slices.md` and not built:** slice 5 (settle khata bill by bill) belongs in
phase B; slice 6 (batch and expiry) can wait for pharmacy, dairy or wholesale pilots.

**Already in the PRD, needed to compete:** data import (Vyapar/Excel/Khatabook), statement confirm/dispute,
low-stock reorder list shared to the supplier on WhatsApp, staff PINs, Hindi voice item entry.

**New ideas, not in the PRD:**
1. **Shop health line on Home:** "₹14,151 to collect, 6 items finishing, backed up 2 hours ago".
2. **Day-close summary** the owner can send to themselves on WhatsApp.
3. **MRP watch:** warn when selling above MRP and when a new purchase changes MRP.
4. **Restore drill:** show "your data can be restored" with a date, as a trust feature and sales demo.
5. **Festival stock hints** from last year's sales, later, once data exists.

**Hold back:** ONDC, lending, consumer storefront, camera stock counting, edge server.

## 10. Proposed phases

| Phase | Goal | Contents | Exit measure |
|---|---|---|---|
| A: Fix | Safe to hand to a shop | Section 3 and 4 items | A new shop goes from install to first bill alone; restore on a new phone works |
| B: Pilot ready | Easy to switch to | Onboarding, import, item edit, corrections, Hindi complete, hardware matrix, 30-day soak | 20 shops billing daily |
| C: Pilot and launch | Prove retention and payment | Billing and subscription, support, statement links, reorder list, DPDP duties | Day-30 retention above 40%, zero ledger-loss incidents |
| D: Grow | Wholesale module (PRD Phase 2) | Price lists, orders, schemes, e-invoice and e-way | Set after pilot |

Phase sizes need a plan per phase; no effort estimate has been made here.

## 11. Decisions needed

1. **Who is the pilot?** Kirana only (recommended), or wholesalers too.
2. **Android delivery:** stay a web app for the pilot (recommended), or wrap as an APK now, as PRD 3.3 assumes.
3. **Restore route:** run PowerSync (matches ADR 0005, also gives multi-counter), or build a simpler
   one-time download first.
4. **Hosting:** which India-region cloud, and who operates it.
5. **Name and legal:** "Tarazu" trademark check, privacy notice, terms.
