# WP2: Counter fixes. Implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans
> to implement this plan task by task. Steps use checkbox (`- [ ]`) syntax.

**Goal:** A shopkeeper can bill all day on a phone: lines are readable, numbers are GST-length, a bill in progress is never lost, and items can be corrected.

**Architecture:** Mostly web-only fixes. The one server change gives each device a short counter code, returned at registration, pairing and `/me`; the web builds document series from it.

**Tech stack:** Java 21, Spring Boot 4, Flyway, Postgres 16; React 19, TypeScript, Vite, Vitest, Playwright.

**Spec:** `docs/specs/2026-12-22-phase-a-design.md` (WP2).

## Global constraints
- `CLAUDE.md` locked rules. A sale never waits on the network. Finalised documents are never edited and issued numbers never change.
- Change `packages/contract/openapi.yaml`, then `npm run gen:api` in `apps/web`, and commit the result.
- Invoice, credit note and purchase numbers are 16 characters or fewer.
- Every new string is in `en.json` and `hi.json`. Tap targets at least 48 x 48. First-load JS at most 250 KB gzipped.
- Narrow-screen checks run at 360 px wide.

## Differences from the spec, decided here
- An item's **unit** can be changed only while it has no stock entry and no sale. Stock is stored in the base unit, so changing it later would silently change quantities.
- Purchase drafts survive a visit to "add item" but not a reload. The spec asks only for the bill to survive a reload.
- Back closes a pop-up. If the pop-up itself moved to another screen, one extra Back press may be needed later.

## Review focus
1. App killed just after a sale is saved but before the bill clears: reopening must not offer the same bill as a second sale.
2. A device configured before counter codes (no code yet), offline: it still bills, with the old numbering.
3. Two devices registered at the same moment in one shop: different codes.
4. A damaged or old-format saved draft: the app opens with an empty bill, never a blank screen.
5. An item edited or deactivated while it is on the bill in progress: the bill keeps the price and name it was added with.

## Test commands
- API: `cd services/api && TARAZU_TEST_DB_URL=jdbc:postgresql://localhost:5432/tarazu mvn verify` (start Postgres first: `pg_ctlcluster 16 main start`)
- Web: `cd apps/web && npm run lint && npm run typecheck && npm test && npm run build && npm run size`
- Browser: `cd apps/web && npx playwright test` (cloud sandbox: temporary config with `executablePath: '/opt/pw-browsers/chromium'`, not committed)

---

### Task 1: Phone layout

**Files:** Modify `ui/Bill.tsx`, `ui/Tender.tsx`, `index.css`. Test: create `e2e/layout.spec.ts`.
(`ui/...`, `billing/...` paths are under `apps/web/src/`.)

- [ ] **Step 1: Failing browser test** at `viewport: { width: 360, height: 740 }`:
  - `a bill line gives the name most of the row`: add an item; `name.width / line.width >= 0.6`; amount box is on the same line as the name (`|amount.y - name.y| < 8`).
  - `lists do not run names into numbers or prices`: for a Khata row with a phone and a Stock row, the second span's `y >= title.y + title.height - 1`.
  - `payment screen fits`: every `mode-*` chip and keypad key has `x >= 0` and `x + width <= 360`; `document.documentElement.scrollWidth <= 360`; "Customer owes" note is not clipped (`scrollWidth <= clientWidth`).
- [ ] **Step 2: Run, expect FAIL.**
- [ ] **Step 3: Implement.** Give the cart line its own class (`bill-line`): under 600 px a grid with name and amount on row 1, quantity controls and remove on row 2. `.row-main > .row-title, .row-main > .muted { display: block; }`. Tender chips wrap two by two under 400 px; chips use `min-width: 0`.
- [ ] **Step 4: Run, expect PASS** (both projects), and the existing browser suite stays green.
- [ ] **Step 5: Commit** `web: readable bill lines, lists and payment on a 360 px phone`.

### Task 2: Server gives each device a counter code

**Files:** Create `db/migration/V11__device_code.sql`. Modify `identity/DeviceService.java`, `identity/PairingService.java`, `identity/PairingController.java`, `identity/IdentityController.java`, `openapi.yaml`, `schema.d.ts`. Test: `identity/IdentityIT.java` and the pairing IT.

**Interfaces produced:** `code: string` on `DeviceRegistered` and the pairing redeem response; `deviceCode: string | null` on `Me`. Format `^[A-Z][1-9][0-9]?$`. The n-th device of a tenant (0-based) gets letter `'A' + n / 99` and number `n % 99 + 1`.

- [ ] **Step 1: Failing tests:** `deviceCodesAreSequentialAndUniquePerTenant` (A1, A2; a second tenant starts at A1); `registerReplayReturnsTheSameCode`; `concurrentRegistrationsGetDifferentCodes` (8 threads, 8 distinct codes); `redeemReturnsACode`; `meReturnsTheDeviceCode`; `revokedDevicesKeepTheirCode` (next device does not reuse it).
- [ ] **Step 2: Run, expect FAIL.**
- [ ] **Step 3: Implement.** Column `code text NOT NULL`, `UNIQUE (tenant_id, code)`. Backfill by `row_number()` over `(tenant_id ORDER BY created_at, id)`; wrap it in `ALTER TABLE device NO FORCE ROW LEVEL SECURITY` / `FORCE` inside the migration, or the update sees no rows. `DeviceService.insert` returns the code, taking `pg_advisory_xact_lock(hashtext('tarazu.device.code.' || tenant))` before counting.
- [ ] **Step 4: `mvn verify` passes, including `SchemaGuardIT`;** `npm run gen:api` leaves no further drift.
- [ ] **Step 5: Commit** `api: short counter code per device`.

### Task 3: Invoice numbers of 16 characters or fewer

**Files:** Modify `billing/numbering.ts`, its callers (`billing/commit.ts`, `billing/returns.ts`, `purchase/commit.ts`, `ui/Returns.tsx`), `sync/config.ts`, `sync/pairing.ts`, `onboarding/OnboardingPage.tsx`, `ui/app.tsx`. Create `docs/adr/0020-document-numbers.md`. Test: `billing/numbering.test.ts`.

**Interfaces:** Consumes Task 2's `code` / `deviceCode`. Produces `SyncConfig.deviceCode?: string` and
`interface SeriesOwner { deviceId: string; deviceCode?: string }`; `invoiceSeries`, `creditNoteSeries`, `purchaseSeries` take `(owner: SeriesOwner, fy: string)`.

- [ ] **Step 1: Failing tests:**
```ts
const d = { deviceId: DEVICE_ID, deviceCode: 'A1' }
expect(documentLabel(invoiceSeries(d, '2026-27'), 17)).toBe('A1/26-27/17')
expect(documentLabel(creditNoteSeries(d, '2026-27'), 17)).toBe('A1C/26-27/17')
expect(documentLabel(purchaseSeries(d, '2026-27'), 17)).toBe('A1P/26-27/17')
expect(documentLabel(invoiceSeries({ ...d, deviceCode: 'Z99' }, '2026-27'), 999999).length).toBeLessThanOrEqual(16)
// issued documents keep their old label
expect(documentLabel('A1B2C3D4-CN-2026-27', 3)).toBe('A1B2C3D4/CN/2026-27/3')
// no code yet: old series, so billing never stops
expect(invoiceSeries({ deviceId: DEVICE_ID }, '2026-27')).toMatch(/^[0-9A-F]{8}-2026-27$/)
```
  Plus: the return search (`ui/Returns.tsx`) shows `documentLabel`, not `series / number`.
- [ ] **Step 2: Run, expect FAIL.**
- [ ] **Step 3: Implement.** Stored series `A1-26-27`, `A1C-26-27`, `A1P-26-27`. Save the code at registration and pairing; `refreshFromServer` saves `me.deviceCode` for a config without one. The ADR records the format, that old labels are unchanged, and that a CA still has to confirm it.
- [ ] **Step 4: Web tests and browser suite pass.**
- [ ] **Step 5: Commit** `web: GST-length document numbers from the counter code`.

### Task 4: The bill in progress survives

**Files:** Create `ui/draftBill.ts`, `ui/UpdateBar.tsx`. Modify `ui/billStore.ts`, `ui/app.tsx`, `main.tsx`, `vite.config.ts`, `App.tsx`. Test: `ui/draftBill.test.ts`, `ui/UpdateBar.test.tsx`, `e2e/billing.spec.ts`.

**Interfaces produced:** `saveDraft(db, state: BillState)`, `loadDraft(db): Promise<BillState | null>` (device_state key `draft_bill`); `billStore.restore(state)` keeps `requestId`; `UpdateBar` takes `{ apply: () => void }`.

- [ ] **Step 1: Failing tests:** round trip keeps lines, discount, customer and `requestId`; `loadDraft` returns null for `'{bad'` and for `{"lines":5}`; a draft whose `sale_req:<requestId>` already exists is deleted and returns null (Review focus 1); `UpdateBar` calls `apply` at once when the bill is empty, otherwise shows an Update button and waits. Browser: add an item, reload, the line and total are still there.
- [ ] **Step 2: Run, expect FAIL.**
- [ ] **Step 3: Implement.** Save on every `billStore` change (subscribe in `AppProvider`); restore before the first render of the ready state. `registerType: 'prompt'`; `registerSW({ onNeedRefresh })` hands `apply` to `UpdateBar`.
- [ ] **Step 4: Tests pass,** including `waitForOfflineReady` browser tests.
- [ ] **Step 5: Commit** `web: keep the bill through reloads; update the app only between bills`.

### Task 5: Edit and deactivate items

**Files:** Modify `ui/ItemForm.tsx`, `ui/Stock.tsx`, `App.tsx` (route `#/stock/item/:id/edit`). Test: create `ui/ItemForm.test.tsx`.

**Consumes:** `updateItem(writer, db, ctx, current, patch, { index })` and `setPrice(writer, ctx, id, 'mrp' | 'retail', paise)` from `catalogue/repo`.

- [ ] **Step 1: Failing tests:** the edit form is prefilled; saving a changed name writes one `product` update with only `name`; a changed price writes a new `price_version` and no product update; a non-empty price that does not parse (`'12..5'`, `'abc'`) shows an error and writes nothing (add form too); unit select is disabled with a reason when `stockMilli !== null` or the item has been sold; Deactivate asks to confirm, sets `active: false`, and the item leaves bill search while a line already on the bill is unchanged (Review focus 5).
- [ ] **Step 2: Run, expect FAIL.**
- [ ] **Step 3: Implement** edit mode in `ItemForm` (name, local name, barcode, unit, HSN, tax, MRP, price, deactivate) and an Edit button on the item screen.
- [ ] **Step 4: Tests pass.**
- [ ] **Step 5: Commit** `web: edit and deactivate items`.

### Task 6: An unknown item returns you to what you were doing

**Files:** Create `ui/purchaseStore.ts`. Modify `ui/Bill.tsx`, `ui/Purchase.tsx`, `ui/ItemForm.tsx`. Test: `e2e/billing.spec.ts`, `e2e/purchase.spec.ts`.

**Interfaces produced:** `#/stock/new?barcode=<code>&back=bill|purchase`; `purchaseStore` holds supplier, supplier bill number, lines and `requestId`, cleared after a saved purchase.

- [ ] **Step 1: Failing browser tests:** bill with one line, scan an unknown code, add the item: back on Bill with both lines. Purchase with a supplier reference and one line, "New item", save: back on Purchase with the reference, the line, and the editor open for the new item.
- [ ] **Step 2: Run, expect FAIL.**
- [ ] **Step 3: Implement.** Any other `back` value is ignored (goes to Stock). Cancelling with Back keeps the draft.
- [ ] **Step 4: Browser suite passes.**
- [ ] **Step 5: Commit** `web: add an unknown item without losing the bill or purchase`.

### Task 7: Small counter fixes

**Files:** Modify `ui/Returns.tsx`, `ui/Khata.tsx`, `ui/Bill.tsx`, `sync/runtime.ts`, `sync/syncStore.ts`, `ui/Home.tsx`, `sync/SyncStatusBadge.tsx`. Tests beside each.

- [ ] **Step 1: Failing tests,** one each:
  - a return on a credit sale prints the customer's name and the amount taken off what they owe (pass `partyName` to `commitReturn`);
  - two fast taps on "Save" in "Add old balance" record one `khata_entry`;
  - a new customer with phone `12345` or opening amount `abc` shows an error and writes no `party`;
  - a resumed held bill shows the customer's name, not "Saved customer" (read it from `party`);
  - with 2 unsent sales the badge says "2 bills waiting to back up"; with only other entries it says entries.
- [ ] **Step 2: Run, expect FAIL.**
- [ ] **Step 3: Implement.** One `requestId` and a busy flag per dialog; validate phone with `normalizeIndianMobile` before `createParty`; `syncStore.pendingBills` counts queued `invoice` operations.
- [ ] **Step 4: Tests pass.**
- [ ] **Step 5: Commit** `web: return receipt, double tap, validation, held names and backup count`.

### Task 8: Back and Escape close pop-ups

**Files:** Modify `ui/common.tsx` (`Modal`), `ui/router.ts` if needed. Test: create `ui/Modal.test.tsx`, one case in `e2e/billing.spec.ts`.

- [ ] **Step 1: Failing tests** (render under `<StrictMode>`): a modal stays open after mounting; Escape calls `onClose` once; `popstate` calls `onClose` once; with two modals only the top one closes; closing by button removes its history entry; navigating from inside a modal does not navigate back. Browser: open Discount, press Back, still on Bill with the lines.
- [ ] **Step 2: Run, expect FAIL.**
- [ ] **Step 3: Implement** a modal stack: push a history state `{ modal: id }` on open; on unmount call `history.back()` only if `history.state?.modal` is that id. Guard against StrictMode's double mount.
- [ ] **Step 4: All web checks and the full browser suite pass.**
- [ ] **Step 5: Commit** `web: Back and Escape close pop-ups`.
