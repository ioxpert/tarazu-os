# ADR 0019: A shopkeeper sets up the shop without a developer

Status: accepted

## Context
The OTP sign-up API (ADR 0007) already created the tenant, business, store and owner, but the app never linked to it:
first run asked for a pairing code, nothing in the app set the owner PIN, and GST details were read-only.
Spec: `docs/specs/2026-12-22-phase-a-design.md` (WP1).

## Decision
- **First run:** language, then **New shop** or **Sign in** (`#/account/new`, `#/account/signin`). The phone registers as a
  device as soon as the code is accepted.
- **Owner PIN:** set in the app (`#/account/pin`), 6 to 8 digits, during setup or later. Changing it always takes a fresh
  one-time code, and the owner's session is ended after the PIN step: a session left on a counter phone would let anyone
  set a new PIN.
- **Shop details:** Settings writes them to the server with the device token and the owner's PIN (ADR 0004). The server
  refuses a GST or composition shop without a GSTIN. Address and phone moved to the server (`V10`).
- **Pairing codes** (ADR 0015) show only in dev builds until a second counter can stay in step with the first.
- **Languages:** only translated ones are offered (English, Hindi).

## Consequences
- Sign-in on a new phone starts with an empty shelf and says so. Restoring the shop, and revoking the old phone, come with
  the restore work.
- Editing shop details needs the internet. Billing does not.
- A PIN changed here reaches the approval check when the app next refreshes approvers (on return to the app, or on reconnect).
