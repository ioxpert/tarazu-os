# Phase A: safe to hand to a shop (design)

Status: approved 22 December 2026. No shop is using the app yet (assumed).
Findings referred to here are in `2026-12-22-launch-assessment.md`.

## Intent
A kirana owner can set up the shop alone, bill all day, and lose a phone without losing backed-up data.
Today none of the first and last is true. No new features are added in this phase.

## Goals
1. A new shop goes from opening the app to its first bill with no developer help.
2. Every must-fix and high-priority finding is closed, or listed below as deferred.
3. A replaced phone gets back everything that had reached the server.
4. Two counters of one shop stay in step (second stage).
5. The product runs in an India region with backups that have been restored at least once.

## Non-goals
Wholesale, data import, voice billing, subscription billing, Android APK wrapper, new reports, redesign of Home.

## Anti-goals
The phase has failed if a sale can wait on the network, a finalised document can be edited, an issued
invoice number changes, or a backed-up sale can be lost by reinstalling. The one existing exception stays:
an owner may renumber a bill the server rejected for a duplicate number (ADR 0013); counter codes should stop
that happening.

## Constraints
The locked rules in `CLAUDE.md` apply. In particular: contract-first (`openapi.yaml`), append-only money
paths, RLS on every table, idempotent writes, no new service without need (PowerSync is already in ADR 0001/0005).

## Approaches considered (getting data onto a device)
| | A. One-time download | B. PowerSync only | C. Both (chosen) |
|---|---|---|---|
| Restores a phone | yes | yes | yes |
| Keeps counters in step | no | yes | yes, after stage 2 |
| New operations work | none | service, replication role, monitoring | same as B |
| Risk | low, testable in CI | never run here | B's risk, but restore does not depend on it |

C was chosen by the product owner. Sequencing is A first, then B, so the pilot is not blocked by PowerSync.
The cost of C is two download paths that must carry the same data; WP5 adds a test that keeps them in step.

## Work packages, in build order
Each gets its own implementation plan and is built test-first in small pull requests.

### WP1. Shop setup without a developer
- First screen: language, then **New shop** or **Sign in** (existing shop, one-time code). **Join with a pairing
  code** returns in stage 2. The "Server" field is removed from normal builds; the API is same-origin `/api`.
- Until stage 2 a shop has one active counter: signing in on a new phone says it replaces the old one, and
  revokes the old device. Anything the old phone had not backed up is not accepted afterwards.
- New shop: phone or email, one-time code, shop name, store type (starter pack), then **Start billing**.
  Target: first bill within 180 seconds (PRD 3.3).
- Owner PIN (6 to 8 digits, the server's rule for owners) is set during sign-up with the sign-in session. It can be skipped;
  the first action that needs it asks for sign-in and sets it then. Forgotten PIN: sign in with a code, set a new one.
- Settings > Shop: name, GST mode, GSTIN, state, UPI ID, address, phone. Saving needs the owner PIN and a
  connection. Address and phone move to the server (new columns on `business`) so restore brings them back.
  GSTIN is required for `regular` and `composition`.
- Sign-up and sync status text goes through i18n (English and Hindi). Punjabi and Gujarati are hidden until translated.

### WP2. Counter fixes
- **Phone bill row:** name and amount on one line, quantity and controls on the next. Browser test at 360 px asserts
  the name has most of the row.
- Names no longer run into phone numbers or prices in Khata and Stock lists. Payment keypad and tender chips fit 360 px.
- **Invoice numbers of 16 characters or fewer.** The server gives each device a short counter code, unique in the
  shop (`A1`, `A2`, ...), at registration and pairing (new column on the device table, backfilled).
  Printed form: `A1/26-27/17`; credit note `A1C/26-27/17`; purchase `A1P/26-27/17`.
  Documents already issued keep their old label everywhere, including reprint and GST export.
  Have a CA confirm the format.
- **Draft bill survives** reload and update: saved locally on each change. A new app version is applied only when
  the bill is empty or the user taps Update.
- **Edit items:** name, local name, barcode, unit, HSN, tax, MRP, price, deactivate. Past bills do not change.
- **Unknown item** during a bill or purchase returns to that screen with the item added and the draft intact.
- Smaller: return receipt says the amount was reduced, with the customer's name; double tap cannot record a khata
  debt twice; an invalid phone or price is rejected before anything is saved; resumed held bills keep the customer
  name; the backup badge counts bills as bills; Android Back and Escape close pop-ups.

### WP3. No lost or wrong records
**Built** (23 Dec 2026, plan `2026-12-23-wp3-records-plan.md`), with sale of loose items by amount and a warning above MRP added.
Still open:
- A CA has to check `docs/tax-rates-for-ca.md`. Three amendment texts could not be read in full and are named there.
- "Restores before billing" on a phone that lost its data comes with WP4. Until then it starts as a new, empty counter.
- `TRUSTED_PROXIES` must be set when the API runs behind a proxy, or all shops share one address limit (WP5).

- **Issues screen** listing rejected and flagged entries in plain words. Seeing the list needs no sign-in;
  fixing and re-applying (`/v1/sync/rejections`) needs the owner PIN.
- **Rejected invoice:** stock movements, khata entry and payment that belong to it wait for it (deferred) and apply
  together when it is re-applied. A rejected sale must not debit a customer.
- **False duplicates:** the server answers `duplicate` only when the operation id also matches. The same
  idempotency key with a different operation id is stored as rejected (under a key that includes the operation
  id, since the log's key is unique), so it shows on the Issues screen and can be re-applied.
- A device that finds its database empty while still holding a token registers again as a new device and
  restores before billing. This needs a connection; with its items gone it has nothing to bill from anyway.
- **Consent** events are accepted from a registered device without a staff PIN, and record the device.
- **Abuse limits:** pairing failures no longer delete other throttle rows; limits per caller address as well as
  per contact and overall, for OTP and pairing (trusting the address only from our own proxy).
- **Corrections:** reverse a wrong khata payment or opening balance, and return a purchase to a supplier, both as
  new entries with a reason and owner PIN.
- An entry that cannot be fixed can be dismissed with owner PIN and reason; its dependent entries stay unapplied
  and the dismissal is audited. Editing a supplier or customer's name and phone.
- **Tax rules** for the HSN codes in the starter packs are loaded by migration, with effective dates. A CA
  confirms the rates before the pilot. The master barcode catalogue is deferred.

### WP4. Restore (one-time download)
- New `GET /v1/sync/snapshot` for a registered device: the tables PowerSync would send, plus tax rules, paged by
  table and id.
- Runs after pairing or sign-in on a device with an empty database, with progress shown. Billing starts when it
  finishes. An interrupted download resumes; partly restored data is never shown as complete.
- It refuses to run on a device that has unsent entries.
- The restored device is a new device: new counter code, so numbers cannot collide with the lost phone's.
- Also restored: each customer's current reminder consent, and the shop's discount and approval policy (which
  moves to the server so it can come back).
- Not restored, and said so on screen: entries never backed up, held bills, printer setup, the open shift's cash count.
- Without PowerSync, the status must still reach "Backed up" (today it needs a PowerSync sync) and unsent entries
  must upload when the connection returns, without waiting for the next sale. Both get tests.
- Until stage 2 is live, "Pair another counter" is hidden: a second counter would drift from the first.

### WP5. Hosting and going live
- Container image for the API, static hosting for the web app, TLS, `/api` reverse proxy, secrets outside the repo.
- Managed Postgres 16 in an India region with point-in-time recovery; one restore drill, written down.
- Health checks, error alerts, a daily run of `verify_projections`, and an SMS spend alert.
- Privacy notice, terms, and a way to ask for data deletion (handled by hand during the pilot).
- A test that the snapshot columns, `sync-rules.yaml` and `apps/web/src/sync/schema.ts` list the same tables and columns.

### Stage 2. PowerSync (multi-counter)
- Run the service, with its storage, beside the API; publication and a SELECT-only replication role for every
  synced table (ADR 0006: no `BYPASSRLS`). The current README omits five tables.
- CI job that starts the service and proves two devices converge, including offline sales on both.
- Then show "Pair another counter" again. The one-time download stays for first setup.

## Exit check
- Five people who have not seen the app set up a shop and make a bill unaided.
- On a 360 px phone every item name in a bill is readable.
- Wipe a phone, sign in on another: items, stock, khata balances and past bills match the server.
- Restore the production database from backup once.
- Stage 2 only: two counters sell offline, reconnect, and show the same stock and khata.
- All existing web, API and browser tests pass.

## Deferred
Staff accounts and roles screen; device list and revoke screen (done by support during the pilot); master barcode
catalogue; automated DPDP erasure and retention (due before May 2027); encrypting the backup file; moving the
device token out of `localStorage`; owner PIN hashes on devices (accepted risk, ADR 0008).

## Left to the builder
Screen wording and layout within the existing style, code structure, endpoint and column names, page sizes,
limit values.

## Owner's inputs needed (none block WP1 to WP4)
1. Which India cloud, and who operates it (before WP5).
2. A CA to confirm invoice number format and tax rates (before the pilot).
3. SMS or email provider for one-time codes (before WP5).
4. Whether pilot shops need two counters on day one. If so, stage 2 moves before the pilot.
