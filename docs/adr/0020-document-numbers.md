# 0020. Document numbers of 16 characters or fewer

Date: 2026-12-22. Status: accepted, pending confirmation by a chartered accountant.

## Context
GST allows at most 16 characters in an invoice or credit note number. The number built from the first eight hex
characters of the device id and the full financial year (`A1B2C3D4/2026-27/17`) is 19.

## Decision
The server gives each device a short counter code, unique in the merchant: `A1`..`A99`, then `B1`, and so on. Devices
are never deleted, so a code is not reused. Series and printed numbers are:

| Document | Stored series | Printed |
|---|---|---|
| Invoice | `A1-26-27` | `A1/26-27/17` |
| Credit note | `A1C-26-27` | `A1C/26-27/17` |
| Purchase receipt | `A1P-26-27` | `A1P/26-27/17` |
| Return to supplier (ADR 0021) | `A1R-26-27` | `A1R/26-27/17` |

The longest, `Z99C/26-27/99999`, is 16 characters.

A counter that has no code yet (set up before this change and offline since) keeps the older series, so billing never
stops; it takes the code at its next contact with the server.

Issued documents keep the number they were issued with. Changing the format later affects new documents only.

## Consequences
A counter that switches to its code starts that series at 1. A chartered accountant still has to confirm the format,
including starting a new series in the middle of a financial year.

## Addendum: a phone that lost its database (WP3)
A browser can clear the database (OPFS) and keep the settings. Such a counter would number bills and entries from 1 again and
clash with what it already sent. The database therefore carries the counter's id and the settings remember that it did
(`sync/dataLoss.ts`). When they disagree the app closes selling, says what happened, and sign-in registers a **new** device with
its own code. The new counter uses a new database file; the old file is never deleted, as it may hold sales that were not sent.
