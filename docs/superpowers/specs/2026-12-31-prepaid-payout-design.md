# Prepaid (Stripe) Payouts — Design

Date: 2026-12-31
Status: **APPROVED by user (all recommended options).** Decisions:
Approach A (extend ledger) · platform absorbs Stripe fees · due = delivery +
10 days · no backfill of old orders · include the admin "Prepaid" badge.

## Intent & why

Today the seller payout pipeline only covers **COD** orders. When a customer
pays online (Stripe), the money lands in the platform's Stripe account, but
**no ledger row is ever created** — `ensureCODCollection()` returns early for
non-COD orders (`payoutService.js:66`). Sellers of prepaid orders therefore
never receive their share through the system. This design closes that gap by
reusing the proven COD ledger/payout pipeline instead of building a parallel
one.

## Current state (verified in code)

| Piece | COD | Prepaid (Stripe) |
|---|---|---|
| Order creation | `placeCODOrder` — `commissionSnapshot` computed | `createStripeSession` — `commissionSnapshot` computed (`paymentController.js:299`) |
| Money verified | Admin verifies courier remittance (`verifyCODCollection`) | Stripe webhook `checkout.session.completed` / client verify → `paymentStatus: "paid"` |
| Ledger row on delivery | `ensureCODCollection` → `pending_collection` | **nothing — the gap** |
| Refund | idempotent reversal row (`createReversalForReturn`) | real Stripe refund via `stripe.refunds.create` (`feedbackController.js:225-230`), **no ledger reversal** |
| Payout grouping / cron / 10-day due rule / seller dashboard | works | not applicable (no rows) |

Key facts that make reuse safe:

- `commissionSnapshot` already exists on Stripe orders (placement-time, immutable).
- Stripe refunds are already performed server-side in `sellerCompleteRefund`;
  the `charge.refunded` webhook only logs (`paymentController.js:542-546`).
- The pipeline's guarantees (unique indexes, conditional updates, audit logs,
  `seller_pays` mode gate in `createPayout`) are method-agnostic — they key on
  status, not payment method.

## Goals

- One ledger row per seller per **delivered** order, for both COD and prepaid.
- Prepaid rows enter the pipeline as already-verified money (Stripe is the
  verifier) and follow the same due-date, payout, and reversal rules as COD.
- Reversal rows for Stripe refunds, idempotent per return request.
- Zero behaviour change for COD (byte-identical pipeline for existing rows).
- Jest tests for every new path.

## Non-goals

- No automatic money movement — "paid" still means an admin confirmed an
  external transfer (unchanged principle).
- No Stripe Connect / split payments (would be a much larger change).
- No chargeback/dispute handling (noted as a risk below).
- No retroactive payouts for old delivered Stripe orders by default (see Q3).

## Approaches considered

- **A (recommended): extend `CODCollection` with a `funding` field.**
  Add `funding: { type: String, enum: ["cod", "prepaid"], default: "cod" }`.
  Generalize the delivery hook to `ensureCollectionForOrder(order)` handling
  both methods. One ledger, one cron, one payout flow, one admin UI.
  Default `"cod"` keeps every existing row and query valid — no migration.
- B: new `PrepaidCollection` model + parallel pipeline. Cleaner naming, but
  duplicates verification/allocation/cron/UI code and doubles the surface for
  future bugs. Rejected.
- C: treat prepaid like COD (create `pending_collection`, require admin
  verification). Adds a manual step for money Stripe already verified.
  Rejected — but the admin can still see/audit prepaid rows.

## Design (Option A)

### 1. Ledger rows for prepaid orders

`ensureCollectionForOrder(order)` (replaces the COD-only guard at the 4 hook
sites: `trackingService.js:120`, `sellerController.js:474`,
`orderController.js:366`, `trackingAdminController.js:429`):

- COD → unchanged behaviour (`pending_collection`, admin verifies remittance).
- Prepaid → only when `order.paymentStatus === "paid"` (defensive guard;
  webhook/verify races and the unique index make duplicates impossible):
  - one row per seller, `funding: "prepaid"`, `type: "collection"`,
    status **`collected`** (money already verified),
  - `expectedAmount` / `grossCollected` = server-computed sum of that
    seller's items (same `orderSellerTotals` as COD — never client input),
  - `commissionRate` / `commissionAmount` copied from `order.commissionSnapshot`
    (same backfill rule as COD for snapshot-less legacy orders),
  - `receivedAt` = delivery time, `payoutDueAt` = delivery UTC date + 10 days
    (same documented rule),
  - `settlementRef` = `order.stripeSessionId` (proof of the Stripe payment),
    `verifiedBy` = null (Stripe verified, not a human),
  - `notes` = "Prepaid order — verified by Stripe".

### 2. Refunds / returns for prepaid orders

`sellerCompleteRefund` already performs the real Stripe refund and flips the
`Refund` record to `success`. Addition: after a successful Stripe refund, also
create the idempotent reversal row (same `createReversalForReturn` path,
unique index on `returnRequest` prevents duplicates):

- reversal row `funding: "prepaid"`, negative `grossCollected`, commission
  proportional at the original row's rate,
- if the original row is still unallocated → auto-included in the next payout
  batch (reduces what the seller receives),
- if the seller was already paid → the negative row offsets a future batch.
  Paid payouts are never touched (unchanged principle).

### 3. Everything downstream is unchanged

- Cron (`processPayoutCron`): status-driven, works for both.
- `createPayout`: validates status/seller/allocation, not funding. A batch may
  legally mix COD + prepaid rows for the same seller. `seller_pays` mode gate
  applies identically (commission not deducted; seller remits separately).
- `getSellerPayoutSummary`: works as-is (rows live in the same collection).
- Admin payouts UI: add a small "Prepaid" badge per row (cosmetic, optional).
- Cancellation: prepaid rows only exist after delivery, so
  `failPendingCollectionsForOrder` has nothing to do for prepaid — no change.

### 4. Backfill of existing delivered Stripe orders

Default: **none** (no retroactive payouts). Old orders keep their history
untouched. If the user wants them, an opt-in admin-triggered backfill (mirror
of `backfillOrderSnapshot`, flagged `snapshotSource: "current_rate_backfill"`
for review) can be added later as a separate, reviewed step.

## Safety rules preserved

- **Never trust client amounts**: all money is server-computed from order
  items; Stripe session data is only used as a proof reference.
- **Never rewrite history**: commission snapshots are placement-time;
  reversals are additive rows; paid payouts are immutable.
- **Idempotency**: unique index `(order, seller, type)` already prevents
  duplicate delivery events; webhook + client-verify race is guarded by the
  `paymentStatus !== "paid"` check and the same index.
- **DB compatibility**: `funding` defaults to `"cod"`; existing rows, queries,
  and tests are unaffected. No migration script needed.

## Test plan (RED first, then GREEN)

New `backend/tests/prepaidPayout.test.js`:

1. delivered Stripe order → one `collected` row per seller with correct
   snapshot amounts, `settlementRef`, due date = delivery + 10 days.
2. unpaid Stripe order delivered → no row (defensive guard).
3. duplicate delivery event → still one row (unique index).
4. multi-seller Stripe order → one row per seller.
5. Stripe refund via `sellerCompleteRefund` → idempotent reversal row;
   second attempt returns duplicate.
6. reversal auto-included in a later payout batch (negative line).
7. `seller_pays` seller → commission not deducted from prepaid payout.
8. cron makes collected prepaid rows eligible at due date.
9. COD behaviour unchanged (existing `payout.test.js` stays green).

## Open questions — need user decisions (financial impact)

1. **Stripe fees.** Stripe charges ~2.9% + fixed fee per transaction. Should
   the platform absorb it (seller's gross = full item total, recommended —
   matches COD where the platform carries courier costs), or pass the fee to
   the seller (gross = item total − Stripe fee)?
2. **Due-date anchor.** Delivery + 10 days (recommended, consistent with COD)
   vs payment + 10 days?
3. **Backfill.** Leave old delivered Stripe orders unpaid (recommended), or
   build the opt-in backfill now?
4. **Prepaid badge in admin UI** — include in this phase or skip?

## Files that would change (implementation, after approval)

- `backend/models/CODCollection.js` — `funding` field.
- `backend/services/payoutService.js` — `ensureCollectionForOrder`, reversal
  extension for prepaid.
- `backend/controller/feedbackController.js` — reversal hook after Stripe refund.
- 4 delivery hook sites — guard change (`cod` → `cod || stripe`).
- `frontend/src/components/pages/admin/...` payouts page — optional badge.
- `backend/tests/prepaidPayout.test.js` — new tests.