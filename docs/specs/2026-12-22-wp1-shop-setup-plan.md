# WP1: Shop setup without a developer. Implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans
> to implement this plan task by task. Steps use checkbox (`- [ ]`) syntax.

**Goal:** A shopkeeper goes from opening the app to billing, sets an owner PIN and edits GST details, with no developer help.

**Architecture:** The OTP sign-up API already creates the tenant, business, store and owner. This work links the web app to it,
adds two columns to `business`, and lets Settings write the shop with the existing device token plus owner PIN headers.

**Tech stack:** Java 21, Spring Boot 4, Flyway, Postgres 16; React 19, TypeScript, Vite, Vitest, Playwright.

**Spec:** `docs/specs/2026-12-22-phase-a-design.md` (WP1).

## Global constraints
- `CLAUDE.md` locked rules. A sale never waits on the network.
- Change `packages/contract/openapi.yaml`, then `npm run gen:api` in `apps/web`, and commit the result.
- Owner PIN: 6 to 8 digits.
- GSTIN required for `regular` and `composition`.
- Every new string is in `en.json` and `hi.json`. Tap targets at least 48 x 48. First-load JS at most 250 KB gzipped.
- Web calls the API at `/api`; no server field in normal builds.
- No shop is using the app, so no compatibility work for existing devices or data.

## Differences from the spec, decided here
- Revoking the old phone on sign-in moves to WP4, with restore. Revoking before a new phone can download anything
  would only lose access to data. Until then, sign-in on a new phone says old items and bills are not downloaded.
- The order is names and contact, code, PIN, store type, because the server needs the names to send a code.

## Review focus
1. Connection drops after the code is accepted but before the device is registered: reopening resumes setup, no second shop.
2. An already set-up phone opens an account link: it must never register again or overwrite its config.
3. First run with no internet: a plain message, and the same buttons work once online.
4. PIN reset signed in to a different shop than this phone's: refused.
5. PIN with letters, too short, or two entries that differ: rejected before any request.

## Test commands
- API: `cd services/api && TARAZU_TEST_DB_URL=jdbc:postgresql://localhost:5432/tarazu mvn verify` (one class: add `-Dit.test=IdentityIT -Dtest=NONE -Dsurefire.failIfNoSpecifiedTests=false`)
- Web: `cd apps/web && npm run lint && npm run typecheck && npm test && npm run build && npm run size`
- Browser: `cd apps/web && npx playwright test` (in the cloud sandbox, point `launchOptions.executablePath` at `/opt/pw-browsers/chromium` with a temporary config; do not commit it)

---

### Task 1: Server stores shop address and phone, and requires a GSTIN

**Files:**
- Create: `services/api/src/main/resources/db/migration/V10__business_contact.sql`
- Modify: `identity/IdentityController.java`, `identity/OrgService.java`, `packages/contract/openapi.yaml`, `apps/web/src/api/schema.d.ts`
- Test: `services/api/src/test/java/com/ioxpert/tarazu/identity/IdentityIT.java`

**Interfaces produced:** `PUT /v1/identity/businesses/{id}` accepts and returns `address` (max 300) and `phone` (max 20),
both nullable; `GET /v1/identity/me` returns them in `business`. Missing GSTIN answers 422 `gstin_required`.

- [ ] Write failing tests: `shopAddressAndPhoneRoundTripThroughMe`; `regularAndCompositionNeedAGstin` (422, code
  `gstin_required`; `non_gst` without one is 200); `deviceWithOwnerPinHeadersCanUpdateTheShop` (200) and
  `deviceWithoutStaffCannot` (403 `staff_identification_required`).
- [ ] Run them; expect the first two to fail.
- [ ] Migration: `ALTER TABLE business ADD COLUMN address text, ADD COLUMN phone text;`. Extend `BusinessRequest`,
  `BusinessView`, `upsertBusiness` and `storeContext`; check the GSTIN in `upsertBusiness`. Update the contract and regenerate types.
- [ ] Run the whole API suite. Give a GSTIN to any existing test that creates a GST business without one.
- [ ] Commit: `api: shop address and phone; GSTIN required for GST modes`

### Task 2: Settings edits the shop and GST details

**Files:**
- Create: `apps/web/src/billing/shopApi.ts`, `apps/web/src/ui/ShopSettings.tsx`, tests beside each
- Modify: `ui/Settings.tsx`, `ui/app.tsx`, `billing/types.ts` (`MerchantProfile.businessId: string | null`),
  `billing/settings.ts` (`defaultProfile`, export `GSTIN_PATTERN`), `i18n/en.json`, `i18n/hi.json`

**Interfaces produced:**
- `saveShop(cfg: SyncConfig, staff: { userId: string; pin: string }, businessId: string, body: BusinessRequest, fetchImpl?: typeof fetch): Promise<Business>`
  (headers `Authorization`, `X-Staff-Id`, `X-Staff-Pin`; throws `ApiProblem`)
- `<ShopSettings />`: name, GST mode, GSTIN, state code (filled from the GSTIN's first two digits), UPI ID, address, phone, owner PIN, Save.

- [ ] Failing tests: `saveShop` sends the three headers and the body; the form blocks a bad or missing GSTIN with no request;
  Save is disabled offline; `invalid_pin` and `pin_locked` show their own messages; a saved `regular` mode reaches the profile;
  clearing UPI, address or phone and saving leaves them cleared.
- [ ] Implement. Move name, GST, UPI, address and phone out of `Settings.tsx`; rounding and discount limit stay there with their own Save.
  `refreshFromServer` copies `businessId`, `address` and `phone`. After a save, set the profile from the server's answer.
  With no approver cached, show "Set owner PIN" linking to `#/account/pin`.
- [ ] Run web checks, and update e2e selectors if a settings test breaks.
- [ ] Commit: `web: edit shop and GST details with the owner PIN`

### Task 3: Sync status in the shop's language

**Files:** Modify `sync/status.ts`, `sync/SyncStatusBadge.tsx`, `sync/status.test.ts`, both language files.

**Interfaces produced:** `SyncStateInfo { state; labelKey: string; reasons: Msg[]; warnings: Msg[] }` with
`Msg = { key: string; values?: Record<string, string | number> }`. `SYNC_LABEL` is removed. Keys live under `sync.`.

- [ ] Change the tests to assert keys and counts; add one that renders the badge in Hindi. Run; expect failure.
- [ ] Implement, using i18next plurals for counts. The badge count says entries, not bills.
- [ ] Run web checks. Commit: `web: translate the sync status`

### Task 4: Account screens: translated, styled, with the owner PIN

**Files:** Modify `onboarding/OnboardingPage.tsx`, `onboarding/OnboardingPage.test.tsx`, `auth/api.ts`, `i18n/*`,
`i18n/i18n.test.ts` (also scan `onboarding/`). Create `onboarding/PinStep.tsx` and its test.

**Interfaces produced:**
- `messageKeyFor(p: unknown): string` replaces `messageFor`; keys under `account.error.`.
- `authApi().setPin(token: string, userId: string, pin: string, reason: string): Promise<void>`
- `OnboardingPage` props: `{ mode: 'signup' | 'signin' | 'pin'; apiBase?: string; fetchImpl?: typeof fetch }`
- `<PinStep onSave={(pin) => Promise<void>} onSkip={() => void} />`

Behaviour: after the code is accepted, register the device at once (today it waits for a button), save the config, then
show `PinStep`; Save or Skip goes to `#/` with a full reload, where the store-type screen appears. In `signin` mode
show the "old items and bills are not downloaded yet" notice. In `pin` mode never register a device.

- [ ] Failing tests: `registersTheDeviceAndAsksForAPin`; `resumesAtDeviceSetupWhenASessionExistsAndNoConfig`;
  `pinModeSetsThePinWithoutRegisteringADevice`; `pinModeRefusesAnotherShopsAccount` (session `tenantId` differs from the
  stored config's); `doesNotRegisterWhenThisPhoneIsAlreadySetUp` (modes `signup` and `signin` go to `#/`);
  PinStep rejects `12345`, `12345a` and a mismatch without calling `onSave`.
- [ ] Implement with the existing `.field`, `.input` and `Button` components. A network failure shows
  `account.error.offline` and leaves the form filled.
- [ ] Run web checks. Commit: `web: translated sign-up and sign-in with an owner PIN step`

### Task 5: First run offers New shop and Sign in

**Files:** Create `ui/Welcome.tsx` and test. Modify `App.tsx`, `App.test.tsx`, `ui/Setup.tsx`, `i18n/index.ts`,
`i18n/i18n.test.ts`, `i18n/*`, `ui/common.tsx` (ApprovalModal).

- Routes: `#/account/new`, `#/account/signin`, `#/account/pin`; `#/onboarding` behaves as `new`. `App` reads them with
  `useRoute`, so links work without a reload.
- With no config, show `Welcome`: language chips, **New shop**, **Sign in**. Show **Join with a pairing code**
  (opens `SetupScreen`) only when `HARNESS_ENABLED`, so `scripts/demo.sh` keeps working.
- `SetupScreen`: remove the server field; use `/api`.
- `LANGUAGES` lists `en` and `hi` only; a stored `pa` or `gu` falls back to English.
- `ApprovalModal` with no cached approver shows a link to `#/account/pin`. Reaching the app after setting a PIN
  refreshes the cached approvers (existing `refreshFromServer`).

- [ ] Failing tests: welcome shows the two buttons and no pairing button outside dev; choosing हिन्दी translates it;
  an unconfigured app at `#/account/new` shows sign-up; the approval dialog shows the set-PIN link.
- [ ] Implement. Run web checks. Commit: `web: first run starts with New shop or Sign in`

### Task 6: Browser test of a new shop, and docs

**Files:** Create `apps/web/e2e/setup.spec.ts`, `docs/adr/0019-self-serve-setup.md`. Modify `README.md`.

- [ ] Write `newShopReachesTheFirstBill`: mock `/api/v1/auth/**` and `/api/v1/identity/**` with `page.route`, start with
  empty storage, sign up, set PIN `123456`, pick grocery, complete one cash sale; assert the receipt shows. Add
  `offlineFirstRunExplainsItself`. Both run on the two existing projects.
- [ ] Run the browser suite; all pass.
- [ ] ADR: self-serve setup, PIN set from the sign-in session, pairing hidden outside dev until multi-counter sync.
  README: how to try sign-up locally.
- [ ] Commit: `test: new shop setup end to end; ADR 0019`
