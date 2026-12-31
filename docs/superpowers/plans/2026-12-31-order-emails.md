# Order Status Emails — Implementation Plan

Spec: `docs/superpowers/specs/2026-12-31-order-emails-design.md` (approved 2026-12-31)

## Context for the implementer

- Two npm packages: `backend/` (Node 20 ESM, Express, Mongoose) and `frontend/`. This feature is **backend-only**.
- Run backend tests from `backend/`: `npm test` (script: `node --experimental-vm-modules node_modules/jest/bin/jest.js --detectOpenHandles --forceExit`). Plain `npx jest` fails on ESM. Requires local mongod at `C:\Program Files\MongoDB\Server\8.2\bin\mongod.exe` (override: `TEST_MONGOD_EXE`). Tests spawn a disposable mongod — never the dev DB.
- Test harness (`backend/tests/helpers/setup.js`) exports: `connectDb`, `disconnectDb`, `resetCollections`, `buildApp`, `startServer`, `stopServer`, `request(app, method, path, { token, body, query })`, `makeUser(role)`, `makeProduct(name)` (price 100, stock 10), `makeOrder(user, products, status="delivered")` (COD, paid), `retryTest`, `JWT_SECRET` (= `"test-jwt-secret"`).
- `resetCollections` covers User/Product/Variant/Order/Feedback/ReturnRequest/Notification — **not** SiteConfig/Seller/Message. Clean those manually in tests.
- Email pattern to copy: fire-and-forget — `usersController.js:58`: `sendLoginAlert(user, req).catch((err) => logger.error(...))`. Never await email sends in request paths; never let an email failure affect an order.
- Mailer: `backend/utils/mailer.js` exports `sendEmail({ to, subject, html })` and `sendLoginAlert`. Branding style reference: `sendLoginAlert` HTML (orange gradient `#f85606 → #f37021`, 600px container, Arial).
- Logger: `import logger from "../utils/logger.js"` (default export, winston).
- `paymentController.js:26` runs `new Stripe(process.env.STRIPE_SECRET_KEY)` **at module load** → any test importing the payment router must pin `process.env.STRIPE_SECRET_KEY` to a dummy before importing.
- Mailer mocks must be registered with `jest.unstable_mockModule` **before** routers/services are imported (they import mailer statically) → use dynamic `await import(...)` after the mock, like `tests/forgotPassword.test.js`.
- Wedge resilience: every suite uses `jest.setTimeout(180_000)` and wraps tests in `retryTest(async () => {...})`.
- Frontend order page route: `/orders/:orderId` (`Homepage.jsx:149`). Base URL: `process.env.FRONTEND_URL`.
- `SiteConfig` schema: all fields defaulted; `brandName` default `"MYBRAND"`. `SiteConfig.findOne()` may return null → fall back to `"MYBRAND"`.
- Cancel route: `PUT /api/orders/:orderId/cancel` (orderRouter.js:68) and `POST /api/payment/cancel/:orderId` — both call the same `cancelOrder`.
- Admin status route: `PUT /api/orders/admin/update-order-status/:orderId` (see `tests/orderStatusNotification.test.js`).
- Seller status route: `PUT /api/sellers/orders/:orderId/status` (sellerController.js:440). Allowed transitions: pending→processing, processing→shipped, shipped→delivered.
- Stripe webhook (`checkout.session.completed`) and `verifyStripePayment` paths are **not** HTTP-tested (need Stripe signing/mocking; no existing suite mocks Stripe). They get the same one-line hook as tested paths; the shared `"confirmed"` template is covered by service-level tests.

## Design summary

New service `backend/services/orderEmailService.js`:

- `sendOrderEmail(order, event)` — builds branded HTML, sends via `sendEmail`. Throws on unknown event or missing buyer email.
- `queueOrderEmail(order, event)` — fire-and-forget wrapper; never rejects (catches → `logger.error`). Call sites do NOT await.
- `statusToEvent(status)` — maps `processing|shipped|delivered|cancelled` → same-named event; `pending`/`failed`/unknown → `null` (no email).
- Events: `confirmed` (COD placed; Stripe paid), `processing`, `shipped`, `delivered`, `cancelled`.

Hook points (8 call sites, all next to existing ORDER_STATUS notification code):

| # | File | Function | Event | Guard |
|---|------|----------|-------|-------|
| 1 | paymentController.js | placeCODOrder | confirmed | none (new order) |
| 2 | paymentController.js | verifyStripePayment | confirmed | inside existing `if (!wasPaid)` |
| 3 | paymentController.js | handleStripeWebhook | confirmed | inside existing `paymentStatus !== "paid"` block |
| 4 | orderController.js | cancelOrder | cancelled | `oldStatus !== "cancelled"` (capture oldStatus first) |
| 5 | orderController.js | adminUpdateOrderStatus | statusToEvent(new) | `oldStatus !== order.orderStatus` |
| 6 | sellerController.js | sellerUpdateOrderStatus | statusToEvent(new) | transitions already validated |
| 7 | services/trackingService.js | processShippedOrders (delivered branch) | delivered | `oldStatus !== "delivered"` (capture first) |
| 8 | controller/trackingAdminController.js | adminTrackingOverride | statusToEvent(newStatus) | no-op already returns 409 |

---

## Task 1: Failing tests — `backend/tests/orderEmails.test.js`

Create the test file. It must fail (service doesn't exist yet). Structure:

```js
import { describe, test, expect, beforeAll, beforeEach, afterAll, jest } from "@jest/globals";
import express from "express";
import jwt from "jsonwebtoken";
import {
  connectDb, disconnectDb, resetCollections, startServer, stopServer,
  request, makeUser, makeProduct, makeOrder, retryTest, JWT_SECRET,
} from "./helpers/setup.js";

jest.setTimeout(180_000);

// Mailer mock — registered BEFORE routers/services are imported.
const emailCalls = [];
let failNext = false;
jest.unstable_mockModule("../utils/mailer.js", () =>
  Promise.resolve({
    sendEmail: (opts) => {
      emailCalls.push(opts);
      if (failNext) {
        failNext = false;
        return Promise.reject(new Error("SMTP connection refused"));
      }
      return Promise.resolve({ accepted: [opts.to] });
    },
    sendLoginAlert: () => Promise.resolve(),
  })
);

// paymentController constructs Stripe at module load — pin a dummy key.
process.env.STRIPE_SECRET_KEY = "sk_test_dummy";
process.env.FRONTEND_URL = "http://localhost:3001";

const { default: paymentRouter } = await import("../routes/paymentRouter.js");
const { default: orderRouter } = await import("../routes/orderRouter.js");
const { default: sellersRouter } = await import("../routes/sellersRouter.js");
const { sendOrderEmail, statusToEvent } = await import("../services/orderEmailService.js");
const Order = (await import("../models/Order.js")).default;
const SiteConfig = (await import("../models/SiteConfig.js")).default;
const Seller = (await import("../models/Seller.js")).default;

const tokenFor = (user) => jwt.sign({ id: user._id, role: user.role }, JWT_SECRET);

// Emails are fire-and-forget: poll until the expected sends land.
const waitForEmails = async (count = 1, timeoutMs = 3000) => {
  const start = Date.now();
  while (emailCalls.length < count) {
    if (Date.now() - start > timeoutMs) {
      throw new Error(`Timed out waiting for ${count} email(s); got ${emailCalls.length}`);
    }
    await new Promise((r) => setTimeout(r, 50));
  }
};

const makeSeller = async () => {
  const u = await makeUser("seller");
  await Seller.create({ user: u._id, shopName: "Shop", ownerName: "Owner", ownerPhone: "0771234567" });
  return u;
};

let app;
beforeAll(async () => {
  app = express();
  app.use(express.json());
  app.use("/api/payment", paymentRouter);
  app.use("/api/orders", orderRouter);
  app.use("/api/sellers", sellersRouter);
  app.use((err, req, res, next) => {
    const status = res.statusCode >= 400 ? res.statusCode : err.status || 500;
    res.status(status).json({ success: false, error: err.message || "Internal Server Error" });
  });
  await connectDb();
  await startServer(app);
});
afterAll(async () => { await stopServer(app); await disconnectDb(); });
beforeEach(async () => {
  await resetCollections();
  await Seller.deleteMany({});
  await SiteConfig.deleteMany({});
  emailCalls.length = 0;
  failNext = false;
});
```

Tests (each wrapped in `retryTest`), with exact assertions:

**describe "orderEmailService (unit)"**
1. `statusToEvent` mapping: processing/shipped/delivered/cancelled → same string; pending/failed/undefined → null.
2. `sendOrderEmail(order, "bogus")` rejects.
3. Resolves buyer from bare ObjectId + uses SiteConfig brand:
   - `await SiteConfig.create({ brandName: "TestBrand" })`; buyer + product + `makeOrder(buyer, [product], "pending")`;
   - `await sendOrderEmail(order, "confirmed")`;
   - `emailCalls[0].to === buyer.email`; `emailCalls[0].html` contains `"TestBrand"`; subject contains `"Order #"` and `"confirmed"`.
4. Shipped template details: order with `trackingNumber: "DOMEX123"`, `courier: "Domex"`, one item named `"Gadget"` price 100 qty 1, `totalPrice: 430`, `shippingCost: 330`; `sendOrderEmail(order, "shipped")` → html contains `"DOMEX123"`, `"Domex"`, `"Gadget"`, `"Rs."`, `"430"`.

**describe "COD checkout → confirmation email"**
5. POST `/api/payment/cod` `{ items: [{ productId: product._id, quantity: 1 }], shippingAddress: { fullName: "N", address: "A", city: "C", phone: "0771234567" } }` → 201, `success: true`; `waitForEmails(1)`; `to === buyer.email`; subject matches `/confirmed/i`; html contains product name.
   - Fallback if `computeCommissionSnapshot`/seller notifications fail without a Seller doc: create seller via `makeSeller()` and set `product.seller = seller._id; await product.save()`.

**describe "admin status updates → one email per transition"**
6. pending→processing: PUT `/api/orders/admin/update-order-status/:id` `{ status: "processing" }` → 200; `waitForEmails(1)`; html contains `"Order Being Prepared"`.
7. →shipped with `{ status: "shipped", trackingNumber: "DOMEX123", courier: "Domex" }` → html contains `"DOMEX123"` and `"On The Way"`.
8. →delivered → html contains `"Order Delivered"`.
9. →cancelled → html contains `"Order Cancelled"`.
10. No email for non-events: order pending, admin sets `{ status: "pending" }` → wait 300ms, `emailCalls.length === 0`. Then processing→pending → still 0 emails.

**describe "seller status update → email"**
11. `makeSeller()`; product with `seller` set to seller's user id; `makeOrder(buyer, [product], "pending")`; PUT `/api/sellers/orders/:orderId/status` `{ status: "processing" }` → 200; `waitForEmails(1)`; html contains `"Order Being Prepared"`.

**describe "cancellation → email"**
12. `makeOrder(buyer, [product], "processing")`; PUT `/api/orders/:orderId/cancel` with buyer token → 200; `waitForEmails(1)`; html contains `"Order Cancelled"`.

**describe "email failure never breaks the order"**
13. `failNext = true`; POST `/api/payment/cod` (same body as #5) → still 201; `Order.findOne()` exists; `waitForEmails(1)` (attempted).
14. `failNext = true`; admin update pending→processing → still 200; order status in DB is `"processing"`.

Run: `npm test -- orderEmails` from `backend/` → expect failure (cannot import `../services/orderEmailService.js`).

Commit: `test: add failing tests for order status emails`

## Task 2: Implement `backend/services/orderEmailService.js`

```js
import { sendEmail } from "../utils/mailer.js";
import User from "../models/User.js";
import SiteConfig from "../models/SiteConfig.js";
import logger from "../utils/logger.js";

// Event copy: subject line + email heading/intro.
const EVENT_COPY = {
  confirmed: {
    subject: (id) => `Order #${id} confirmed — thank you!`,
    heading: "Order Confirmed",
    intro: "Thank you for your order! We've received it and are getting it ready.",
  },
  processing: {
    subject: (id) => `Order #${id} is being prepared`,
    heading: "Order Being Prepared",
    intro: "Good news — your order is being prepared for shipment.",
  },
  shipped: {
    subject: (id) => `Order #${id} is on the way!`,
    heading: "Your Order Is On The Way",
    intro: "Your parcel has shipped. Here are the details:",
  },
  delivered: {
    subject: (id) => `Order #${id} delivered`,
    heading: "Order Delivered",
    intro: "Your order has been delivered. We hope you love it!",
  },
  cancelled: {
    subject: (id) => `Order #${id} cancelled`,
    heading: "Order Cancelled",
    intro: "Your order has been cancelled. If you did not expect this, please contact support.",
  },
};

// Map an Order.orderStatus value to an email event (null = send nothing).
export const statusToEvent = (status) =>
  ({
    processing: "processing",
    shipped: "shipped",
    delivered: "delivered",
    cancelled: "cancelled",
  })[status] || null;

const escapeHtml = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

const rs = (n) => `Rs. ${(Number(n) || 0).toLocaleString()}`;

const buildEmailHtml = ({ order, event, buyer, brand }) => {
  const copy = EVENT_COPY[event];
  const orderNo = String(order._id).slice(-8);
  const frontendUrl = process.env.FRONTEND_URL || "http://localhost:3001";
  const addr = order.shippingAddress || {};
  const items = (order.items || [])
    .map(
      (it) => `
        <tr>
          <td style="padding: 8px 0; color: #374151;">${escapeHtml(it.name || "Item")}${it.quantity > 1 ? ` × ${it.quantity}` : ""}</td>
          <td style="padding: 8px 0; text-align: right; color: #374151;">${rs((it.price || 0) * (it.quantity || 1))}</td>
        </tr>`
    )
    .join("");
  const trackingBlock =
    order.trackingNumber && (event === "shipped" || event === "delivered")
      ? `
        <div style="background: #eff6ff; border: 1px solid #bfdbfe; border-radius: 8px; padding: 16px; margin: 16px 0;">
          <p style="margin: 0; color: #1e40af; font-size: 14px;"><strong>Tracking number:</strong> ${escapeHtml(order.trackingNumber)}${order.courier ? ` (${escapeHtml(order.courier)})` : ""}</p>
        </div>`
      : "";

  return `
    <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 20px;">
      <div style="background: linear-gradient(135deg, #f85606, #f37021); padding: 20px; text-align: center; border-radius: 12px 12px 0 0;">
        <h1 style="color: white; margin: 0; font-size: 24px;">${escapeHtml(copy.heading)}</h1>
      </div>
      <div style="border: 1px solid #e5e7eb; border-top: none; padding: 30px; border-radius: 0 0 12px 12px;">
        <p style="font-size: 16px; color: #374151;">Hi ${escapeHtml(buyer.name || "there")},</p>
        <p style="font-size: 16px; color: #374151;">${escapeHtml(copy.intro)}</p>
        <div style="background: #f9fafb; border-radius: 8px; padding: 20px; margin: 20px 0;">
          <table style="width: 100%; font-size: 14px; color: #374151;">
            <tr><td style="padding: 8px 0;"><strong>Order number:</strong></td><td>#${orderNo}</td></tr>
            <tr><td style="padding: 8px 0;"><strong>Payment:</strong></td><td>${order.paymentMethod === "cod" ? "Cash on Delivery" : "Card"}</td></tr>
          </table>
          <table style="width: 100%; font-size: 14px; border-top: 1px solid #e5e7eb; margin-top: 8px;">
            ${items}
            <tr><td style="padding: 8px 0; color: #374151;">Delivery</td><td style="padding: 8px 0; text-align: right; color: #374151;">${order.shippingCost > 0 ? rs(order.shippingCost) : "Free"}</td></tr>
            <tr><td style="padding: 8px 0;"><strong>Total</strong></td><td style="padding: 8px 0; text-align: right;"><strong>${rs(order.totalPrice)}</strong></td></tr>
          </table>
        </div>
        ${trackingBlock}
        ${addr.fullName || addr.address ? `
        <div style="background: #f9fafb; border-radius: 8px; padding: 16px; margin: 16px 0; font-size: 14px; color: #374151;">
          <strong>Delivering to:</strong><br/>
          ${escapeHtml(addr.fullName || "")}<br/>
          ${escapeHtml(addr.address || "")}${addr.city ? `, ${escapeHtml(addr.city)}` : ""}<br/>
          ${addr.phone ? `Phone: ${escapeHtml(addr.phone)}` : ""}
        </div>` : ""}
        <div style="text-align: center; margin: 24px 0;">
          <a href="${frontendUrl}/orders/${order._id}" style="background: #f85606; color: #ffffff; text-decoration: none; padding: 12px 28px; border-radius: 8px; font-size: 15px; font-weight: bold; display: inline-block;">View Order</a>
        </div>
        <hr style="border: none; border-top: 1px solid #e5e7eb; margin: 20px 0;"/>
        <p style="color: #9ca3af; font-size: 12px; text-align: center;">${escapeHtml(brand)}</p>
      </div>
    </div>
  `;
};

// Build + send one status email. Throws on unknown event / missing buyer.
export const sendOrderEmail = async (order, event) => {
  if (!order) throw new Error("sendOrderEmail requires an order");
  if (!EVENT_COPY[event]) throw new Error(`Unknown order email event: ${event}`);

  // order.user may be a populated doc or a bare ObjectId
  const buyer = order.user?.email
    ? order.user
    : await User.findById(order.user?._id || order.user).select("name email");
  if (!buyer?.email) throw new Error(`Order ${order._id} has no buyer email`);

  const config = await SiteConfig.findOne();
  const brand = config?.brandName || "MYBRAND";
  const orderNo = String(order._id).slice(-8);

  await sendEmail({
    to: buyer.email,
    subject: EVENT_COPY[event].subject(orderNo),
    html: buildEmailHtml({ order, event, buyer, brand }),
  });
};

// Fire-and-forget wrapper — never rejects, never blocks the caller.
// Same pattern as sendLoginAlert usage in usersController.
export const queueOrderEmail = (order, event) => {
  sendOrderEmail(order, event).catch((err) =>
    logger.error(
      `[OrderEmail] Failed to send "${event}" email for order ${order?._id}:`,
      err.message
    )
  );
};
```

Run: `npm test -- orderEmails` → unit tests (#1–4) pass; HTTP tests still fail (hooks not wired).

Commit: `feat: add orderEmailService with branded status email template`

## Task 3: Hook paymentController (call sites 1–3)

`backend/controller/paymentController.js` — add import near the other service imports (after line 14):

```js
import { queueOrderEmail } from "../services/orderEmailService.js";
```

1. **placeCODOrder** — after `await notifyAdminsOfOrder(order);` (~line 463), before `res.status(201)`:

```js
    // Email: buyer confirmation for the new COD order (fire-and-forget)
    queueOrderEmail(order, "confirmed");
```

2. **verifyStripePayment** — replace lines 353–355:

```js
    // Stripe webhook is the primary path; the client verify is a fallback
    // // that may run after the webhook, so only notify when truly new.
    if (!wasPaid) {
      await notifyAdminsOfOrder(order);
      queueOrderEmail(order, "confirmed");
    }
```

3. **handleStripeWebhook** — in `checkout.session.completed`, after `await notifyAdminsOfOrder(order);` (~line 520):

```js
        queueOrderEmail(order, "confirmed");
```

(The surrounding `order.paymentStatus !== "paid"` guard already ensures this fires only on the unpaid→paid transition.)

Run: `npm test -- orderEmails` → COD test (#5, #13) passes.

Commit: `feat: send confirmation emails for COD and Stripe-paid orders`

## Task 4: Hook orderController (call sites 4–5)

`backend/controller/orderController.js` — add import near line 10:

```js
import { queueOrderEmail, statusToEvent } from "../services/orderEmailService.js";
```

4. **cancelOrder** — capture old status before line 186:

```js
  const oldStatus = order.orderStatus;
  order.orderStatus = "cancelled";
```

After `await notifyOrderCancelled(order, req.user);` (~line 201):

```js
  // Email: cancellation notice (only on a real transition)
  if (oldStatus !== "cancelled") queueOrderEmail(order, "cancelled");
```

5. **adminUpdateOrderStatus** — after the notification try/catch closes (~line 404), before `// Real-time: push the status change to the buyer immediately`:

```js
  // Email: buyer status update (only on a real transition; pending/failed
  // intentionally send no email)
  if (oldStatus !== order.orderStatus) {
    const emailEvent = statusToEvent(order.orderStatus);
    if (emailEvent) queueOrderEmail(order, emailEvent);
  }
```

Run: `npm test -- orderEmails` → admin tests (#6–10, #14) and cancel test (#12) pass.

Commit: `feat: email buyers on admin status updates and cancellations`

## Task 5: Hook sellerController (call site 6)

`backend/controller/sellerController.js` — add import near line 14:

```js
import { queueOrderEmail, statusToEvent } from "../services/orderEmailService.js";
```

After the buyer-notification try/catch (~line 512), before `// Real-time: push the status change to the buyer immediately`:

```js
  // Email: buyer status update (transitions already validated above)
  const emailEvent = statusToEvent(order.orderStatus);
  if (emailEvent && oldStatus !== order.orderStatus) queueOrderEmail(order, emailEvent);
```

Run: `npm test -- orderEmails` → seller test (#11) passes; whole file green.

Commit: `feat: email buyers when sellers update order status`

## Task 6: Hook trackingService + trackingAdminController (call sites 7–8)

`backend/services/trackingService.js` — add import:

```js
import { queueOrderEmail } from "../services/orderEmailService.js";
```

In the `if (status === "delivered")` branch, capture old status before line 112:

```js
      if (status === "delivered") {
        const oldStatus = order.orderStatus;
        order.orderStatus = "delivered";
```

After the notification try/catch (~line 140):

```js
        if (oldStatus !== "delivered") queueOrderEmail(order, "delivered");
```

`backend/controller/trackingAdminController.js` — add import:

```js
import { queueOrderEmail, statusToEvent } from "../services/orderEmailService.js";
```

In `adminTrackingOverride`, after the notification try/catch (~line 448), before `emitToUser(order.user, "order:update", ...)`:

```js
  // Email: buyer status update (override already rejects no-op changes)
  const emailEvent = statusToEvent(newStatus);
  if (emailEvent) queueOrderEmail(order, emailEvent);
```

Commit: `feat: email buyers on auto-delivery and admin tracking overrides`

## Task 7: Full verification

1. `npm test` from `backend/` — all suites (16 existing + orderEmails) must pass. Watch for regressions in `orderStatusNotification.test.js` (shares the admin/seller status endpoints) and `verifiedPurchase.test.js`.
2. Confirm no controller awaits an email send (grep `queueOrderEmail` — every call site is non-awaited).
3. Optional smoke: the dev backend (nodemon, port 4000) auto-reloads; place a COD order via the running frontend if desired — but note this sends a REAL email through the configured SMTP. Tests are the primary proof.

Final commit (if any fixes were needed): `fix: order email review follow-ups`

## Out of scope (per spec)

- No admin on/off toggle, no seller emails, no refund/return emails, no frontend changes, no Stripe-mocked webhook tests.