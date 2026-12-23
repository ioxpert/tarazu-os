# WP3: No lost or wrong records. Implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans
> to implement this plan task by task. Steps use checkbox (`- [ ]`) syntax.

**Goal:** Every entry a shop makes ends up in the books or is shown to the owner with a way to fix it, and mistakes in khata and purchases can be corrected. Plus two counter features: sell by rupee amount, and a warning above MRP.

**Architecture:** The server makes children wait for their document, stops hiding entries behind false duplicates, and lets an owner dismiss what cannot be fixed. The web app gets an Issues screen on top of that. Corrections are new linked entries, never edits. Five small PRs, each usable on its own.

**Tech stack:** Java 21, Spring Boot 4, Flyway, Postgres 16; React 19, TypeScript, Vite, Vitest, Playwright.

**Spec:** `docs/specs/2026-12-22-phase-a-design.md` (WP3). Sell by amount and the MRP warning were added on 23 Dec 2026.

## Global constraints
- `CLAUDE.md` locked rules. A sale never waits on the network. Ledgers and documents are append-only; `operation_log` is never updated.
- New tables: `tarazu_enable_tenant_rls()`, `tarazu_make_append_only()`, composite FKs. A backfill under FORCE RLS wraps each table in `NO FORCE` / `FORCE ROW LEVEL SECURITY`.
- Change `packages/contract/openapi.yaml`, then `npm run gen:api` in `apps/web`, and commit the result.
- Every new string is in `en.json` and `hi.json`, in shop words (no "operation", "sync", "rejected", "payload"). Tap targets at least 48 x 48. First-load JS at most 250 KB gzipped. Screens work at 360 px.
- Owner PIN offline: `ApprovalModal`, stored as `approval {approverUserId, reason}`. Owner PIN online: device token plus `X-Staff-Id` / `X-Staff-Pin`. A PIN is never stored or logged.

## Differences from the spec, decided here
- **Waiting is not only for bills.** Stock and khata entries wait for any document they name: `invoice`, `credit_note`, `purchase_receipt`, `purchase_return`, and khata also for `payment`. Other or missing `refType` values behave as today.
- **Cash paid with a rejected purchase bill still counts.** That payment names no document, and the cash did leave the drawer.
- **Routine notices do not turn the badge to "Action required".** Selling below zero stock and crossing a credit limit close by themselves, so they are listed under "Good to know" and not counted.
- **The list covers the whole store**, not only this phone, so a replaced phone's problems stay visible.
- **Only entries behind the balance can be reversed:** payments (customer and supplier) and opening balances. A credit bill is corrected with a return, as now.
- **Reversing cash changes today's drawer only if the original was taken in the shift that is open now.** Otherwise today's count would be wrong for money that is not in the drawer.
- **Tax rules only for HSN codes with one rate.** 30 of the 90 pack codes mix rates (1905 is biscuits and bread; 2202 is cola and mango drink), and "loose or packed" is not part of an HSN code. A 4-digit rule would override correct item rates. Where a longer code decides the rate, pack items get the longer code; where it does not, the item's own rate stays.
- **A phone whose data was wiped before this release has no marker** and is not detected. Its entries now show up on the Issues screen instead of vanishing.

## Review focus
1. Re-apply answered but the reply was lost: tapping again must not burn a second bill number or count the bill twice.
2. A child arrives after its document was dismissed: it stays unapplied and does not come back as a "stuck" issue three days later.
3. Two phones reverse the same payment while offline: one reversal counts, the other is shown to the owner.
4. The phone's storage fails to open (not empty, just unreadable): the app must not offer to start over.
5. Sell by amount with a customer rate, or an item with no price: the weight uses the price that will be billed, and with no price the option is absent.

## Test commands
- API: `cd services/api && TARAZU_TEST_DB_URL=jdbc:postgresql://localhost:5432/tarazu mvn verify` (one class: add `-Dit.test=Name`; start Postgres first: `pg_ctlcluster 16 main start`)
- Web: `cd apps/web && npm run lint && npm run typecheck && npm test && npm run build && npm run size`
- Browser: `cd apps/web && npx playwright test` (cloud sandbox: temporary config with `executablePath: '/opt/pw-browsers/chromium'`, not committed)

Java paths are under `services/api/src/main/java/com/ioxpert/tarazu/`, tests under the matching `src/test` folder, web paths under `apps/web/src/`. In every task: write the tests, run them and see them fail for the stated reason, implement, run them and the module's suite green, then commit.

---

## PR 1. Server keeps records straight

### Task 1: Entries wait for the document they belong to

**Files:** Create `db/migration/V12__record_safety.sql`, `syncgateway/DocumentRefs.java`. Modify `inventory/StockMovementHandler.java`, `ledger/KhataEntryHandler.java`, `ledger/PaymentHandler.java`, `billing/CreditNoteHandler.java`, `billing/PurchaseReceiptHandler.java`, ADR 0002. Test: `syncgateway/RejectionsIT.java`, `syncgateway/SyncUploadIT.java`.

**Produces:** `DocumentRefs.requireParent(OperationContext ctx, Payload p, Set<String> types)`: calls `ctx.require(refType, refId)` when `refType` is in `types` and `refId` is present. `payment`, `credit_note` and `purchase_receipt` register in `entity_registry`.

- [ ] **Step 1: Failing tests**
  - `aRejectedSaleMovesNoStockAndDebitsNobody`: upload product, party, bill no. 7, then a second bill no. 7 with its stock, UPI payment and khata entry. Second bill `rejected`; its three children `deferred`; stock and `khata_balance` reflect only the first bill.
  - `reapplyingTheSaleAppliesItsChildrenOnce`: re-apply with `{number: 8}`; all three `applied`; balance and stock move exactly once; a second re-apply is 409 and changes nothing.
  - `aRejectedPurchaseOrCreditNoteHoldsItsStockAndKhata`.
  - `childrenSentBeforeTheirBillApplyWhenItArrives`.
  - `anUnknownOrMissingRefTypeStillApplies` (`opening_balance`, none, `foo`).
- [ ] **Step 2: Run, expect FAIL** (children are `applied`).
- [ ] **Step 3: Implement.** Remove the `registersEntity() == false` overrides on the three handlers. V12 backfills `entity_registry` from `payment`, `credit_note`, `purchase_receipt` (`ON CONFLICT DO NOTHING`).
- [ ] **Step 4: Migration test** `backfillRegistersExistingDocuments`: delete nothing; seed rows as admin without registry rows, run the V12 backfill statements, expect one registry row each.
- [ ] **Step 5: Run all API tests, and the 100k replay job locally once** (`ReplayScaleIT`): time within 20 % of `main`.
- [ ] **Step 6: Commit** `api: stock, khata and payments wait for their document`.

### Task 2: A reused key is an issue, not a silent duplicate

**Files:** Modify `syncgateway/OperationProcessor.java`, `syncgateway/SyncUploadService.java`, `openapi.yaml`, ADR 0002, ADR 0013-rejected. Test: `SyncUploadIT`, `RejectionsIT`, `chaos/SyncChaosIT`.

**Produces:** result code `idempotency_key_reused`, status `rejected`. Stored key: `<original key>#<operationId>`.

- [ ] **Step 1: Failing tests**
  - `sameOperationIdIsStillADuplicate`.
  - `sameKeyWithAnotherOperationIdIsStoredAsRejected`: result `rejected` / `idempotency_key_reused`; the payload is in `operation_log`; nothing applied.
  - `resendingThatEntryIsADuplicateOfARejectedOne` (`originalStatus: rejected`).
  - `twoEntriesWithOneKeyInTheSameBatch`: first applies, second rejected.
  - `reapplyingItPutsItInTheBooks`.
- [ ] **Step 2: Run, expect FAIL** (`duplicate`).
- [ ] **Step 3: Implement** in the upload path: of the operations not inserted, those whose operation id is unknown are inserted again with the longer key and recorded as rejected without running a handler. `duplicateResults` looks up by operation id only.
- [ ] **Step 4: Run, expect PASS. Step 5: Commit** `api: never hide an entry behind another entry's key`.

### Task 3: Dismiss, and a list the phone can show

**Files:** `V12__record_safety.sql` (status CHECK gains `dismissed`), `syncgateway/RejectionService.java`, `RejectionController.java`, `SyncStatusController.java`, `OperationProcessor.java` (`flagStuck`), `openapi.yaml`, `schema.d.ts`, ADR 0013-rejected. Delete the stray `packages/contract/openapi.yaml.orig`. Test: `RejectionsIT`.

**Produces:**
- `POST /v1/sync/rejections/{operationId}/dismiss {reason}` → 204. Owner only. Audit `operation.dismissed`.
- `GET /v1/sync/rejected` (device token, no PIN) lists the device's **store** and adds `receivedAt`, `deviceCode`, `opType`, `series`, `number`, `amountPaise`, `partyId` (each null when the entry has none). No raw payload.
- `reapply` also accepts a `dismissed` entry, so support can undo a wrong dismissal.

- [ ] **Step 1: Failing tests:** `ownerDismissesWithAReasonAndItIsAudited`; `managerAndCashierCannotDismiss`; `dismissingTwiceIsHarmless` (204, one audit row); `anAppliedEntryCannotBeDismissed` (409); `childrenOfADismissedSaleStayUnappliedAndNeverBecomeStuckFlags` (age `updated_at` by 4 days, one child arriving after the dismissal; no `stuck_operation` flag, and an already open one is closed); `theListShowsTheWholeStoreButNotAnotherStoreOrTenant`; `aDismissedEntryLeavesTheList`.
- [ ] **Step 2: FAIL. Step 3: Implement. Step 4: PASS**, plus contract drift check.
- [ ] **Step 5: Commit** `api: dismiss an entry that cannot be fixed`.

---

## PR 2. Issues screen

### Task 4: The phone's issue list matches the server

**Files:** Create `sync/issues.ts`, `sync/issues.test.ts`. Modify `sync/connector.ts`, `sync/schema.ts` (`op_issue` gains `kind`, `amount_paise`, `label`, `party_id`, `device_code`), `sync/runtime.ts`, `ui/refresh.ts`, `ui/app.tsx`.

**Produces:**
- `QUIET_KINDS = ['oversold', 'credit_limit_exceeded']`
- `pullIssues(db, cfg, fetchImpl?): Promise<void>` from `/v1/sync/rejected` and `/v1/sync/flags?status=open`. Row id: operation id for rejected, flag id for flags.
- `listIssues(db): Promise<{ toFix: Issue[]; toCheck: Issue[]; goodToKnow: Issue[] }>`
- `openIssues` counts `toFix` + `toCheck` only.

- [ ] **Step 1: Failing tests:** `an issue solved elsewhere disappears after a pull`; `an issue recorded while the pull was running is kept`; `a failed pull changes nothing`; `selling below zero does not raise action required`; `an entry the server answers as duplicate of a rejected one is recorded` (its first reply was lost); `a duplicate of an applied or dismissed one is not`.
- [ ] **Step 2: FAIL. Step 3: Implement.** Pull at start, on reconnect, after an upload that reported an issue, and when the screen opens. Replace rows in one transaction, keeping those created after the pull began.
- [ ] **Step 4: PASS. Step 5: Commit** `web: keep the issue list in step with the server`.

### Task 5: Issues screen, readable without signing in

**Files:** Create `ui/Issues.tsx`, `ui/issueText.ts`, `ui/issueText.test.ts`, `e2e/issues.spec.ts`. Modify `App.tsx` (route `issues`), `sync/SyncStatusBadge.tsx`, `ui/Settings.tsx` (row with count), `en.json`, `hi.json`.

**Produces:** `describeIssue(issue, lookup): { title: string; why: string; help: string }` for every code and flag kind in the contract, with a plain fallback.

- [ ] **Step 1: Failing tests**
  - Unit: every code raised in the API source (`grep` list kept in the test) has English and Hindi text; an unknown code gives "Something went wrong with this entry", never the raw code.
  - Browser: a rejected bill shows "Bill A1/26-27/7, ₹240 is not in your books" and why; tapping the "Action required" badge opens the screen; it opens offline with the last known list; empty state says all is well; no sideways scroll at 360 px.
- [ ] **Step 2: FAIL. Step 3: Implement** three sections: "Needs fixing", "Please check", "Good to know". **Step 4: PASS.**
- [ ] **Step 5: Commit** `web: issues screen`.

### Task 6: Fix, check off, dismiss

**Files:** Create `sync/issueActions.ts`, `sync/issueActions.test.ts`. Modify `ui/Issues.tsx`, `ui/common.tsx`, `e2e/issues.spec.ts`.

**Consumes:** Tasks 3 to 5. **Produces:**
- `ApprovalResult` gains `pin?: string`, filled only when the modal is given `online`.
- `retryIssue`, `renumberIssue`, `dismissIssue`, `resolveFlag`, each `(rt, issue, staff: { userId; pin }, reason) => Promise<OperationResult | void>`.
- `removeLocalDocument(tx, entityType, entityId)`.

| Problem | Main action |
|---|---|
| Number already used (bill, credit note, purchase) | "Give it a new number" |
| Reused key, server error, database rule, newer app | "Try again" |
| Anything else rejected | "Try again", and "Leave it out" |
| Review flag | "Checked" |

- [ ] **Step 1: Failing tests**
  - `a new number comes from this counter's series and is used once`: lost reply, tap again → same number (kept in `device_state` as `renumber:<operationId>` until the server answers); the local document shows the new number.
  - `already fixed elsewhere` (409) refreshes the list instead of showing an error.
  - `trying again a reused-key bill whose number is also taken then offers a new number`.
  - `leaving a bill out removes it from this phone's totals`: invoice, lines, khata entry and balance, payments and stock effect gone, exactly once; the till's cash count is unchanged.
  - `wrong PIN`, `locked`, `offline` each show their own message and change nothing.
  - Browser: duplicate-number bill → new number with owner PIN → list empty, badge green, customer owes the right amount.
- [ ] **Step 2: FAIL. Step 3: Implement.** "Leave it out" asks for a reason and says what will no longer count. **Step 4: PASS.**
- [ ] **Step 5: Commit** `web: fix or leave out an entry with the owner PIN`.

---

## PR 3. Corrections

### Task 7: Reverse a wrong payment or opening balance

**Files:** Create `db/migration/V13__corrections.sql`, `khata/reverse.ts`, `khata/reverse.test.ts`. Move `billing/Approvals.java` to `syncgateway/Approvals.java` (public). Modify `ledger/KhataEntryHandler.java`, `ledger/PaymentHandler.java`, `shift/` close handler, `openapi.yaml`, `sync/schema.ts`, `infra/powersync/sync-rules.yaml`, `khata/ledger.ts`, `khata/ageing.ts`, `billing/reports.ts`, `ui/Khata.tsx`, `ui/Purchase.tsx`. Test also `ledger/ReversalIT.java`, `e2e/khata.spec.ts`.

**Produces:**
- Optional `reversesId` and `approval` on `KhataEntryPayload` and `PaymentPayload`; column `reverses_id` on both tables with a composite FK to itself and a unique partial index. Khata entries now register in `entity_registry` (backfilled in V13), so a reversal waits for its original.
- `reverseKhataEntry(writer, { requestId, entryId, approval, identity, actorUserId, now }): Promise<{ balanceAfterPaise }>`; writes the opposite khata entry (`refType: 'reversal'`) and, for a payment, the opposite payment.

- [ ] **Step 1: Failing API tests:** `aReversalBringsTheBalanceBack`; `theSameEntryCannotBeReversedTwice` (`already_reversed`, rejected); `aReversalMustMatchPartyAmountAndDirection` (`reversal_mismatch`); `aReversalCannotBeReversed`; `withoutOwnerApprovalItAppliesAndIsFlagged` (`approval_required`); `shiftCloseIgnoresAReversalOfCashFromAnEarlierShift` and counts one from the same shift.
- [ ] **Step 2: Failing web tests:** customer payment, supplier payment and opening balance each return to the earlier balance; double tap writes once; cash in the open shift lowers expected cash, cash from an earlier shift does not; day book takes it off "collected", not onto "paid to suppliers"; ageing ignores both the entry and its reversal; a credit bill offers no reversal.
- [ ] **Step 3: FAIL. Step 4: Implement.** Tap a statement line → "This was a mistake" → owner PIN and reason. Both lines stay on the statement, the original marked "Cancelled". **Step 5: PASS.**
- [ ] **Step 6: Commit** `khata: cancel a wrong payment or opening balance`.

### Task 8: Return a purchase to the supplier

**Files:** Create `billing/PurchaseReturnHandler.java`, `purchase/returns.ts`, `purchase/returns.test.ts`, ADR 0021. Modify `V13__corrections.sql`, `openapi.yaml`, `billing/numbering.ts`, `sync/oplog.ts`, `sync/schema.ts`, sync rules and `setup.sql`, `export/datasets.ts`, `billing/reports.ts`, `purchase/history.ts`, `ui/Purchase.tsx`, `SchemaGuardIT`, ADR 0002. Test also `billing/PurchaseReturnIT.java`, `e2e/purchase.spec.ts`.

**Produces:** entity `purchase_return` `{ series, number, receiptId, supplierId?, returnDate, reason, totalPaise, lines: [{ productId, qtyMilli, unitCostPaise, lineTotalPaise }], approval }`; append-only table; permission `RECORD_PURCHASE`. Series `A1R-26-27` (older counters `A1B2C3D4-RT-2026-27`), label at most 16 characters with a code. `commitPurchaseReturn(writer, input & { settle: 'khata' | 'cash' | 'upi' })`.

- [ ] **Step 1: Failing API tests:** waits for its receipt; immutable; number reused → rejected; more returned than received over all returns → applied and flagged `purchase_return_exceeds_received`; total mismatch flagged; no approval flagged; tenant isolation.
- [ ] **Step 2: Failing web tests:** stock falls by exactly what went back; "take it off what I owe" debits the supplier, and past zero reads "they owe you"; "got money back" writes a payment in and cash into the open shift; no supplier → only money back; the screen caps each line at received minus already returned; double tap writes once; day book purchases fall; label ≤ 16 characters; last purchase price unchanged.
- [ ] **Step 3: FAIL. Step 4: Implement.** Purchase bill → "Return items". **Step 5: PASS. Step 6: Commit** `purchase: return items to the supplier`.

### Task 9: Edit a supplier's name and phone

**Files:** Move `EditDialog` from `ui/Khata.tsx` to `ui/EditParty.tsx` (prop `kind: 'customer' | 'supplier'`). Modify `ui/Purchase.tsx`. Test: `e2e/purchase.spec.ts`, `khata` unit tests.

- [ ] **Step 1: Failing test:** rename a supplier and change the phone; list and statement show it; the entry sent has only the changed fields; an invalid phone is refused; no credit limit field for a supplier.
- [ ] **Step 2: FAIL. Step 3: Implement** with the existing `updateCustomer`. **Step 4: PASS. Step 5: Commit** `web: edit a supplier`.

---

## PR 4. Consent, abuse limits, wiped phone

### Task 10: Consent saved by the counter reaches the server

**Files:** Create `db/migration/V14__consent_device_and_throttle.sql`. Modify `consent/ConsentService.java`, `openapi.yaml`. Test: `consent/ConsentIT.java`, `khata/consent` unit test.

- [ ] **Step 1: Failing tests:** `aRegisteredDeviceRecordsConsentWithoutAPin` (200, `device_id` stored, `recorded_by` null); `aStaffMemberWithoutTheRightIsStillRefused`; `aRevokedDeviceIsRefused`; `sharingDataStillNeedsAStaffPin`; web: events queued since earlier versions are sent, in order.
- [ ] **Step 2: FAIL. Step 3: Implement.** Nullable `consent_event.device_id`, composite FK to `device`; require `CONSENT_RECORD` only when a staff member is named. **Step 4: PASS. Step 5: Commit** `api: accept consent from a registered counter`.

### Task 11: Limits per address, per contact and overall

**Files:** Create `tenancy/ClientAddress.java`. Modify V14 (replace `otp_throttle_hit`), `auth/AuthService.java`, `auth/OtpSettings.java`, `identity/ContactDirectory.java`, `identity/PairingDirectory.java`, `identity/PairingService.java`, their controllers, `application.properties`, ADR 0007, ADR 0015. Test: `auth/OtpLimitsIT.java`, `identity/PairingBudgetIT.java`.

| Limit | OTP, per hour | Wrong pairing codes, per 10 min |
|---|---|---|
| Per contact | 5 (as now) | not applicable |
| Per address | 30 | 10 |
| Overall | 1000 | 300 (was 30, which let one person block every shop) |

Mobile networks put many phones behind one address, so the address limit is loose on purpose. All six are settings.

**Produces:** `ClientAddress.of(HttpServletRequest): String` (IPv6 cut to /64). `X-Forwarded-For` counts only when `TRUSTED_PROXIES` is set and the direct caller matches it. Addresses are stored only as keyed hashes.

- [ ] **Step 1: Failing tests:** `aPairingFailureDoesNotEraseOtpCounters`; `oneAddressIsStoppedWhileAnotherContinues`; `aBlockedAddressDoesNotUseUpTheContactsAllowance`; `theOverallLimitStopsSending`; `aForgedForwardedHeaderIsIgnored`; `aHeaderFromOurProxyIsUsed`; `oneAddressCannotBlockPairingForOthers`.
- [ ] **Step 2: FAIL. Step 3: Implement.** Order: address, overall, contact. Clean-up deletes only rows older than 2 days. **Step 4: PASS. Step 5: Commit** `api: limit codes by address as well as by contact`.

### Task 12: A phone that lost its data starts as a new counter

**Files:** Create `sync/dataLoss.ts`, `sync/dataLoss.test.ts`, `ui/DataLost.tsx`. Modify `sync/config.ts` (`dbMarked?: boolean`), `sync/runtime.ts`, `ui/app.tsx` (status `data_lost`), `App.tsx`. Test: `e2e/setup.spec.ts`.

**Produces:** `checkDatabase(db, config): Promise<'ok' | 'lost'>`. The database keeps `device_state` `db_marker` = device id; the config keeps `dbMarked`. Marker missing while `dbMarked` is true, or marker of another device, means lost. Otherwise the marker is written.

- [ ] **Step 1: Failing tests:** a new phone and an upgraded phone are `ok` and get marked; a cleared database with the config kept is `lost`; a database that fails to open is the existing start error, not `lost`; while lost nothing can be billed and nothing is uploaded; "Sign in" clears the config and registers a **new** device id and counter code; closing the app at that screen shows it again.
- [ ] **Step 2: FAIL. Step 3: Implement.** The screen says what happened, that backed-up entries are safe on the server, that entries never backed up are gone, and that internet is needed. Until WP4 it also says items and khata are not brought back to this phone yet. **Step 4: PASS. Step 5: Commit** `web: a wiped phone signs in again as a new counter`.

---

## PR 5. Tax rules, sell by amount, MRP

### Task 13: Tax rules for the starter items

**Files:** Create `db/migration/V15__tax_rules.sql`, `docs/tax-rates-for-ca.md`, `billing/taxFeed.ts`, `billing/taxFeed.test.ts`. Modify `catalogue/starterPack/*.json`, `starterPack.test.ts`, `ui/app.tsx`, ADR 0003. Test: `taxrules/TaxRulesIT.java`.

**Source:** only the official text: CGST (Rate) notifications 9/2025 and 10/2025 (in force 22 Sep 2025) and every later amendment, including 19/2025 (in force 1 Feb 2026) and those of 2026. Blogs do not count. If an entry cannot be read from an official source, load no rule for that code and list it as open.

- [ ] **Step 1: Write the table** `docs/tax-rates-for-ca.md`: every pack HSN, rate, cess, in-force date, notification and entry number, "one rate" or "mixed", and what was done. A CA signs this page before the pilot.
- [ ] **Step 2: Failing tests**
  - API: each one-rate code resolves to its rate with a `notification_ref`; no rule exists for a bare mixed heading (`1905`, `0713`, `1006`, `1101`, `2106`, `2202`, ...); nothing resolves before a rule's in-force date.
  - Web: for every pack item, the resolved rate equals its indicative rate; no pack item has a 12 % or 28 % rate; `pullTaxRules` stores new rules, follows `more`, resumes from the last id, survives a failed call, and never blocks a sale.
- [ ] **Step 3: FAIL. Step 4: Implement.** Correct stale pack rates and give items longer HSN codes where that decides the rate; raise the pack version. `pullTaxRules(db, cfg)` reads `/v1/tax/rules?sinceId=` at start and on reconnect, because without PowerSync no rule reaches a phone today. Items a shop already added keep their own rate and code.
- [ ] **Step 5: PASS. Step 6: Commit** `tax: rules for the starter items, with sources`.

### Task 14: Sell by rupee amount

**Files:** Create `billing/byAmount.ts`, `billing/byAmount.test.ts`. Modify `ui/Bill.tsx` (`LooseQuantity`), `en.json`, `hi.json`. Test: `e2e/billing.spec.ts`.

**Produces:** `qtyForAmount(amountPaise: number, unitPricePaise: number): number | null`, milli-units rounded half up; null when the price is 0 or the result is 0.

- [ ] **Step 1: Failing tests:** ₹20 at ₹48/kg → 417 g; ₹10 at ₹40/kg → 250 g exactly; ₹1 at ₹5000/kg → null when nothing can be weighed (below half a gram); the customer's own rate is used when a customer is chosen; an item with no price shows no "₹" choice. Browser: tap loose sugar, choose "₹", type 20, see "417 g", add; the bill total is ₹20.
- [ ] **Step 2: FAIL. Step 3: Implement.** A "₹ Amount" chip beside the units, with the weight shown large as it is typed. The line keeps its true weight and price, so it may read ₹20.02 before the bill's usual rounding to a rupee. For a price excluding tax, the amount means the price before tax and the screen says so. **Step 4: PASS. Step 5: Commit** `web: sell loose items by amount`.

### Task 15: Warn above MRP

**Files:** Create `billing/mrp.ts`, `billing/mrp.test.ts`. Modify `billing/types.ts` (`CartLine.mrpPaise?: number | null`), `billing/pricing.ts`, `ui/Bill.tsx`, `ui/ItemForm.tsx`, `en.json`, `hi.json`. Test: `ui/ItemForm.test.tsx`, `e2e/billing.spec.ts`.

**Produces:** `aboveMrp(line, priced): boolean`: what the customer pays per unit, after discounts and with tax, is more than the MRP by over one paisa per unit.

- [ ] **Step 1: Failing tests:** price above MRP warns; equal does not; a discount that brings it to the MRP clears it; a price excluding tax that passes the MRP once tax is added warns; loose items and items without MRP never warn (their "MRP" is a shop rate); an old saved draft with no MRP opens normally; a pack of 12 is compared per piece; the sale still completes. Item form: selling price above MRP shows the warning and still saves.
- [ ] **Step 2: FAIL. Step 3: Implement** the text "Above MRP ₹50. Packed goods cannot be sold above MRP." on the line and in the price editor. **Step 4: PASS. Step 5: Commit** `web: warn when the price is above MRP`.

---

## Finish
- [ ] Each PR: all test commands green, one fresh review of that PR's diff, CI green, then merge. The next PR starts from the new `main`.
- [ ] After PR 5: full browser suite on both projects; `verify_projections()` empty after the chaos and corrections tests; WP3 marked done in the design document, with any item left open.
- [ ] Hand the owner `docs/tax-rates-for-ca.md` for the CA.
