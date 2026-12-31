# Order Status Emails — Design (Short)

Date: 2026-12-31
Status: Approved by user in conversation ("ok do it")

## Intent & why

Customers currently receive zero email after placing an order (only login
alerts and password resets exist). Add status emails so buyers get
confirmation and updates. SMTP/Gmail is already configured and proven — the
login-alert email works today.

## Goals

- Email the buyer at: order confirmation (COD placed; Stripe paid),
  processing, shipped, delivered, cancelled.
- Branded HTML template matching the existing login-alert style: store name,
  order number, items, total, delivery address, tracking number when shipped,
  button linking to the order page.
- Emails are non-blocking: an email failure never fails an order operation.
- One email per status transition (no duplicates).
- Jest tests covering each event + failure safety.

## Non-goals

- No admin on/off toggle (can add later).
- No email for "failed" payment status (customer sees it on screen).
- No seller emails, no refund/return emails (separate future work).
- No frontend changes.

## Constraints

- Reuse `backend/utils/mailer.js` → `sendEmail({ to, subject, html })`.
- Node 20 ESM; backend tests run via `npm test` (Jest + disposable mongod).
- Do not restructure existing order flows — minimal diffs at hook points.

## Approaches considered

- **A (chosen): piggyback on existing trigger points.** The app already
  creates ORDER_STATUS in-app notifications at each status change
  (sellerController, orderController admin update + cancel, trackingService
  delivery cron, trackingAdminController override) and at order
  creation/payment (paymentController). Add `sendOrderEmail` calls next to
  those. Smallest diff, reuses tested points.
- B: centralize all status changes into one new service. Cleaner long-term
  but touches every order flow — too risky for an additive feature.
- C: drive emails from Socket.IO events. Couples email to the realtime
  layer unnecessarily.

## Decisions (builder's calls, user informed)

- Use the real brand name from SiteConfig (`brandName`) instead of the
  hardcoded `"Brand"` const in mailer.js.
- No toggle for now.
- Fire-and-forget with `.catch(logger.error)` — same pattern as
  `sendLoginAlert` usage in usersController.

## Left to the builder

- Exact hook points and transition guards (send only when `orderStatus`
  actually changed): paymentController (placeCODOrder, handleStripeWebhook
  payment success, verifyStripePayment fallback), orderController
  (cancelOrder, adminUpdateOrderStatus), sellerController
  (sellerUpdateOrderStatus), trackingService (delivered),
  trackingAdminController (override).
- Email template + subject lines; CTA link to the frontend order page
  (confirm the route in App/Homepage router).
- Test file following existing patterns (mock `sendEmail` like
  `tests/forgotPassword.test.js`).