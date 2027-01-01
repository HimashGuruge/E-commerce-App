// Review-fix regression tests for the Multi-Vendor Commission / Pricing work
// on feat/seller-dashboard. Each test encodes the DESIRED (post-fix) behaviour,
// so the C1 / H1 / H2 / H3 / M1 / M2 cases are RED until the matching fix
// lands. The L1 cases are regression GUARDS: they pass before AND after the
// structural fix (a deterministic HTTP race is not testable here) and are
// labelled as such.
//
// Stripe is stubbed at the https.request layer (guarded to api.stripe.com) so
// no test ever touches the real API. The stub contract is verified against
// stripe@15.12.0's NodeHttpClient: it calls https.request({host, port, path,
// method, agent, headers, ciphers}) with NO callback, then registers
// setTimeout / 'response' / 'error' / once('socket'); the socket handler writes
// the payload and calls end() when socket.connecting is falsy.
import { describe, test, expect, jest, beforeAll, beforeEach, afterAll } from "@jest/globals";
import express from "express";
import jwt from "jsonwebtoken";
import https from "https";
import { EventEmitter } from "events";
import { Readable } from "stream";

// The test-harness mongod can wedge mid-run on some Windows machines; the
// setup helper detects that and respawns a fresh instance. Allow room.
jest.setTimeout(180_000);

// ---------------------------------------------------------------------------
// Capture the originals so afterAll can restore them. Jest workers are reused
// across test files in one process: the module registry resets between files
// but process.env does NOT, and neither does a patched https.request.
// ---------------------------------------------------------------------------
const origStripeKey = process.env.STRIPE_SECRET_KEY;
const origWebhookSecret = process.env.STRIPE_WEBHOOK_SECRET;
const realHttpsRequest = https.request;

const stripeCalls = []; // { method, path, headers, body } — every stubbed call
let refundMode = "ok"; // "ok" | "fail" — what POST /v1/refunds answers
let refundIdSeq = 0;

const findHeader = (headers, name) =>
  Object.entries(headers || {}).find(([k]) => k.toLowerCase() === name)?.[1];

const stubHttpsRequest = (options) => {
  const host = options?.host || "";
  if (host !== "api.stripe.com") return realHttpsRequest(options);

  const req = new EventEmitter();
  let body = "";
  req.write = (chunk) => {
    body += chunk;
    return true;
  };
  req.setTimeout = () => req;
  req.destroy = () => {};
  req.end = () => {
    stripeCalls.push({
      method: options.method,
      path: options.path,
      headers: options.headers || {},
      body,
    });
    setImmediate(() => {
      let statusCode = 200;
      let payload = {};
      if (options.method === "POST" && options.path === "/v1/refunds") {
        if (refundMode === "fail") {
          statusCode = 400;
          payload = { error: { type: "invalid_request_error", message: "stub: refund declined" } };
        } else {
          refundIdSeq += 1;
          payload = { id: `re_test_${refundIdSeq}`, object: "refund", status: "succeeded" };
        }
      } else if (options.method === "GET" && options.path.startsWith("/v1/checkout/sessions/")) {
        payload = {
          id: options.path.split("/").pop(),
          object: "checkout.session",
          payment_status: "paid",
          payment_intent: "pi_test_1",
        };
      } else {
        statusCode = 404;
        payload = {
          error: { type: "invalid_request_error", message: `stub: unhandled ${options.method} ${options.path}` },
        };
      }
      const res = new Readable({ read() {} });
      res.statusCode = statusCode;
      res.headers = { "content-type": "application/json" };
      res.push(JSON.stringify(payload));
      res.push(null);
      req.emit("response", res);
    });
  };
  // Emit 'socket' via setImmediate so the SDK's handlers are registered first.
  setImmediate(() => req.emit("socket", { connecting: false }));
  return req;
};

// ---------------------------------------------------------------------------
// Mailer mock — MUST be registered before the routers/services are imported,
// because orderEmailService statically imports sendEmail.
// ---------------------------------------------------------------------------
jest.unstable_mockModule("../utils/mailer.js", () =>
  Promise.resolve({
    sendEmail: () => Promise.resolve({ accepted: [] }),
    sendLoginAlert: () => Promise.resolve(),
  })
);

// paymentController constructs `new Stripe(process.env.STRIPE_SECRET_KEY)` at
// module load — pin dummy keys BEFORE importing it. feedbackController creates
// Stripe per call and also needs the key set for the refund path to run.
process.env.STRIPE_SECRET_KEY = "sk_test_dummy";
process.env.STRIPE_WEBHOOK_SECRET = "whsec_test_dummy";
process.env.FRONTEND_URL = "http://localhost:3001";

// Dynamic imports keep the mailer mock in charge of every sendEmail.
const {
  connectDb,
  disconnectDb,
  resetCollections,
  startServer,
  stopServer,
  request,
  makeUser,
  serverUrl,
  retryTest,
  JWT_SECRET,
} = await import("./helpers/setup.js");

const { default: orderRouter } = await import("../routes/orderRouter.js");
const { default: feedbackRouter } = await import("../routes/feedbackRouter.js");
const { default: sellersRouter } = await import("../routes/sellersRouter.js");
const { default: settingsRouter } = await import("../routes/settingsRouter.js");
const { default: paymentRouter } = await import("../routes/paymentRouter.js");
const { handleStripeWebhook } = await import("../controller/paymentController.js");
const Stripe = (await import("stripe")).default;
const mongoose = (await import("mongoose")).default;

const Order = (await import("../models/Order.js")).default;
const Product = (await import("../models/Product.js")).default;
const Seller = (await import("../models/Seller.js")).default;
const CODCollection = (await import("../models/CODCollection.js")).default;
const SellerPayout = (await import("../models/SellerPayout.js")).default;
const Refund = (await import("../models/Refund.js")).default;
const ReturnRequest = (await import("../models/ReturnRequest.js")).default;
const SiteConfig = (await import("../models/SiteConfig.js")).default;
const Message = (await import("../models/Message.js")).default;

const payoutService = await import("../services/payoutService.js");
const { computeCommissionSnapshot, createReversalForReturn } = payoutService;
const logger = (await import("../utils/logger.js")).default;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
const tokenFor = (user) => jwt.sign({ id: user._id, role: user.role }, JWT_SECRET);

let seq = 0;
const uniq = () => `${Date.now()}_${++seq}_${Math.random().toString(16).slice(2)}`;

const makeSellerUser = async (commissionRate = 10, commissionMode = "deduct") => {
  const user = await makeUser("seller");
  const seller = await Seller.create({
    user: user._id,
    shopName: `Shop ${uniq()}`,
    ownerName: "Owner",
    ownerPhone: "0771234567",
    status: "approved",
    commissionRate,
    commissionMode,
  });
  const product = await Product.create({
    name: `Widget ${uniq()}`,
    description: "d",
    price: 100,
    category: "test",
    stock: 10,
    seller: user._id,
  });
  return { user, seller, product };
};

/** A Stripe-paid order, created the same way checkout does (with the
 * immutable placement-time commission snapshot). */
const makeStripeOrder = async (customer, items, { paymentStatus = "paid", orderStatus = "pending" } = {}) => {
  const order = await Order.create({
    user: customer._id,
    items,
    shippingAddress: { fullName: "T", address: "A", city: "C", state: "S", zip: "1", phone: "0" },
    paymentMethod: "stripe",
    paymentStatus,
    orderStatus,
    stripeSessionId: `cs_test_${uniq()}`,
    totalPrice: items.reduce((s, i) => s + i.price * i.quantity, 0),
  });
  order.commissionSnapshot = await computeCommissionSnapshot(order);
  await order.save();
  return order;
};

/** A COD order WITHOUT a commission snapshot (a legacy order that predates
 * snapshots). Products must carry `seller` so orderSellerTotals maps them. */
const makeLegacyCodOrder = async (customer, items) =>
  Order.create({
    user: customer._id,
    items,
    shippingAddress: { fullName: "T", address: "A", city: "C", state: "S", zip: "1", phone: "0" },
    paymentMethod: "cod",
    paymentStatus: "paid",
    orderStatus: "pending",
    totalPrice: items.reduce((s, i) => s + i.price * i.quantity, 0),
    // NOTE: deliberately no commissionSnapshot — this is the M1 trigger.
  });

/** Walk an order to "delivered" through the real admin endpoint so the
 * delivery ledger hook actually fires. */
const deliverViaEndpoint = async (admin, orderId) => {
  for (const status of ["processing", "shipped", "delivered"]) {
    const r = await request(app, "PUT", `/api/orders/admin/update-order-status/${orderId}`, {
      token: tokenFor(admin),
      body: { status },
    });
    expect(r.status).toBe(200);
  }
};

/** Signed webhook POST (raw body + fresh timestamp; tolerance is 300s). The
 * setup.js request helper has no custom-header support, so use fetch directly. */
const sendSignedWebhook = async (payload) => {
  const body = JSON.stringify(payload);
  const timestamp = Math.floor(Date.now() / 1000);
  const signature = Stripe.webhooks.generateTestHeaderString({
    payload: body,
    secret: process.env.STRIPE_WEBHOOK_SECRET,
    timestamp,
  });
  const res = await fetch(`${serverUrl(app)}/api/payment/webhook`, {
    method: "POST",
    headers: { "content-type": "application/json", "stripe-signature": signature },
    body,
  });
  return { status: res.status, body: await res.json().catch(() => null) };
};

const checkoutCompletedPayload = (orderId) => ({
  type: "checkout.session.completed",
  data: { object: { metadata: { orderId: String(orderId) } } },
});

/** Single-seller return chain: approve → ship → received → inspect →
 * refund-start (refund-complete is left to the caller). */
const runReturnChain = async ({ customer, sellerUser, rrId }) => {
  const approve = await request(app, "PUT", `/api/sellers/returns/${rrId}/approve`, { token: tokenFor(sellerUser) });
  expect(approve.status).toBe(200);
  const ship = await request(app, "POST", `/api/feedback/returns/${rrId}/ship`, {
    token: tokenFor(customer),
    body: { trackingNumber: "TRK-1", courier: "DHL" },
  });
  expect(ship.status).toBe(200);
  const recv = await request(app, "PUT", `/api/sellers/returns/${rrId}/received`, { token: tokenFor(sellerUser) });
  expect(recv.status).toBe(200);
  const inspect = await request(app, "PUT", `/api/sellers/returns/${rrId}/inspect`, {
    token: tokenFor(sellerUser),
    body: { result: "passed", resale: true, notes: "ok" },
  });
  expect(inspect.status).toBe(200);
  const start = await request(app, "PUT", `/api/sellers/returns/${rrId}/refund-start`, { token: tokenFor(sellerUser) });
  expect(start.status).toBe(200);
};

// ---------------------------------------------------------------------------
// App wiring — mirrors server.js: the webhook needs the raw body and must be
// registered BEFORE express.json().
// ---------------------------------------------------------------------------
let app;

beforeAll(async () => {
  https.request = stubHttpsRequest;

  app = express();
  app.post("/api/payment/webhook", express.raw({ type: "application/json" }), handleStripeWebhook);
  app.use(express.json());
  app.use("/api/orders", orderRouter);
  app.use("/api/feedback", feedbackRouter);
  app.use("/api/sellers", sellersRouter);
  app.use("/api/settings", settingsRouter);
  app.use("/api/payment", paymentRouter);
  app.use((err, req, res, next) => {
    const status = res.statusCode >= 400 ? res.statusCode : err.status || 500;
    res.status(status).json({ success: false, error: err.message });
  });
  await startServer(app);
  await connectDb();
});

afterAll(async () => {
  await stopServer(app);
  await disconnectDb();
  // Restore the patched https.request and the env vars (delete if originally
  // undefined — process.env persists across files in a reused worker).
  https.request = realHttpsRequest;
  if (origStripeKey === undefined) delete process.env.STRIPE_SECRET_KEY;
  else process.env.STRIPE_SECRET_KEY = origStripeKey;
  if (origWebhookSecret === undefined) delete process.env.STRIPE_WEBHOOK_SECRET;
  else process.env.STRIPE_WEBHOOK_SECRET = origWebhookSecret;
});

beforeEach(async () => {
  await resetCollections();
  await Promise.all([
    Seller.deleteMany({}),
    CODCollection.deleteMany({}),
    SellerPayout.deleteMany({}),
    Refund.deleteMany({}),
    SiteConfig.deleteMany({}),
    Message.deleteMany({}),
  ]);
  // Reset stub state between tests.
  stripeCalls.length = 0;
  refundMode = "ok";
  refundIdSeq = 0;
});

// ---------------------------------------------------------------------------
// C1 — reversal entries must only exist AFTER a successful Stripe refund, and
// retries must not double-refund (idempotency key per return+seller).
// ---------------------------------------------------------------------------
describe("C1: Stripe reversal only after successful refund", () => {
  test("failed Stripe refund leaves NO reversal row; retry succeeds with the same idempotency key", async () => {
    await retryTest(async () => {
      const admin = await makeUser("admin");
      const buyer = await makeUser("customer");
      const { user: sellerUser, product } = await makeSellerUser(10, "deduct");
      const order = await makeStripeOrder(buyer, [
        { product: product._id, name: product.name, image: "", quantity: 2, price: 100, sku: "W-1" },
      ]);
      // Deliver so the prepaid collection row exists (the reversal reverses it).
      await deliverViaEndpoint(admin, order._id);

      const init = await request(app, "POST", "/api/feedback/returns/initiate", {
        token: tokenFor(buyer),
        body: { order: order._id, items: [{ product: product._id, quantity: 2, reason: "other" }] },
      });
      expect(init.status).toBe(201);
      const rrId = String(init.body.returnRequest._id);

      await runReturnChain({ customer: buyer, sellerUser, rrId });

      // Attempt 1: Stripe declines (400 stub → StripeInvalidRequestError).
      refundMode = "fail";
      const fail = await request(app, "PUT", `/api/sellers/returns/${rrId}/refund-complete`, {
        token: tokenFor(sellerUser),
      });
      expect(fail.status).toBe(409);
      // C1: no reversal may exist while the refund failed.
      const revAfterFail = await CODCollection.find({ returnRequest: rrId, type: "reversal" });
      expect(revAfterFail.length).toBe(0);
      const refundAfterFail = await Refund.findOne({ returnRequest: rrId, seller: sellerUser._id });
      expect(refundAfterFail?.status).toBe("failed");

      // Attempt 2 (retry): Stripe accepts.
      refundMode = "ok";
      const retry = await request(app, "PUT", `/api/sellers/returns/${rrId}/refund-complete`, {
        token: tokenFor(sellerUser),
      });
      expect(retry.status).toBe(200);

      const revs = await CODCollection.find({ returnRequest: rrId, type: "reversal" });
      expect(revs.length).toBe(1); // exactly one, created by the successful retry
      expect(revs[0].grossCollected).toBe(-200); // entry refundAmount 2 × 100
      const refundDoc = await Refund.findOne({ returnRequest: rrId, seller: sellerUser._id });
      expect(refundDoc.status).toBe("success");
      // txnRef is the Stripe refund id, not the ledger row id.
      expect(refundDoc.transactionRef).toMatch(/^re_test_/);
      // The seller entry only flips to refunded on success.
      const rrAfter = await ReturnRequest.findById(rrId);
      expect(rrAfter.sellers[0].status).toBe("refunded");

      // Both attempts carry the SAME idempotency key derived from (return, seller),
      // so a retried Stripe call replays the original refund instead of double-refunding.
      const refundCalls = stripeCalls.filter((c) => c.method === "POST" && c.path === "/v1/refunds");
      expect(refundCalls.length).toBe(2);
      const expectedKey = `refund-${rrId}-${sellerUser._id}`;
      for (const call of refundCalls) {
        expect(findHeader(call.headers, "idempotency-key")).toBe(expectedKey);
      }
    });
  });
});

// ---------------------------------------------------------------------------
// H1 — one reversal per seller per return request (COD + Stripe), plus the
// legacy index migration.
// ---------------------------------------------------------------------------
describe("H1: one reversal per seller per return request", () => {
  test("COD multi-seller return: every seller gets their own reversal row with their OWN amount", async () => {
    await retryTest(async () => {
      const admin = await makeUser("admin");
      const buyer = await makeUser("customer");
      const s1 = await makeSellerUser(10, "deduct");
      const s2 = await makeSellerUser(20, "deduct");
      // COD order WITH a placement-time snapshot (both sellers' items).
      const order = await makeLegacyCodOrder(buyer, [
        { product: s1.product._id, name: s1.product.name, image: "", quantity: 1, price: 100, sku: "A-1" },
        { product: s2.product._id, name: s2.product.name, image: "", quantity: 1, price: 200, sku: "B-1" },
      ]);
      order.commissionSnapshot = await computeCommissionSnapshot(order);
      await order.save();
      await deliverViaEndpoint(admin, order._id);
      expect((await CODCollection.find({ order: order._id, type: "collection" })).length).toBe(2);

      const init = await request(app, "POST", "/api/feedback/returns/initiate", {
        token: tokenFor(buyer),
        body: {
          order: order._id,
          items: [
            { product: s1.product._id, quantity: 1, reason: "other" },
            { product: s2.product._id, quantity: 1, reason: "other" },
          ],
        },
      });
      expect(init.status).toBe(201);
      const rrId = String(init.body.returnRequest._id);
      // Existing semantics: the top-level refundAmount is the whole-order sum.
      expect(init.body.returnRequest.refundAmount).toBe(300);

      // Both sellers approve, THEN the customer ships (shipMyReturn gates on all).
      for (const su of [s1.user, s2.user]) {
        const a = await request(app, "PUT", `/api/sellers/returns/${rrId}/approve`, { token: tokenFor(su) });
        expect(a.status).toBe(200);
      }
      const ship = await request(app, "POST", `/api/feedback/returns/${rrId}/ship`, {
        token: tokenFor(buyer),
        body: { trackingNumber: "TRK-2", courier: "DHL" },
      });
      expect(ship.status).toBe(200);

      // Per-seller steps are independent after shipping.
      for (const su of [s1.user, s2.user]) {
        const recv = await request(app, "PUT", `/api/sellers/returns/${rrId}/received`, { token: tokenFor(su) });
        expect(recv.status).toBe(200);
        const insp = await request(app, "PUT", `/api/sellers/returns/${rrId}/inspect`, {
          token: tokenFor(su),
          body: { result: "passed", resale: true, notes: "ok" },
        });
        expect(insp.status).toBe(200);
        const start = await request(app, "PUT", `/api/sellers/returns/${rrId}/refund-start`, { token: tokenFor(su) });
        expect(start.status).toBe(200);
        const done = await request(app, "PUT", `/api/sellers/returns/${rrId}/refund-complete`, { token: tokenFor(su) });
        expect(done.status).toBe(200);
      }

      // H1: one reversal per seller — the second seller must get their OWN row,
      // not be told "duplicate" by the first seller's row.
      const revs = await CODCollection.find({ returnRequest: rrId, type: "reversal" });
      expect(revs.length).toBe(2);
      expect(revs.map((r) => String(r.seller)).sort()).toEqual(
        [String(s1.user._id), String(s2.user._id)].sort()
      );
      // Audit Finding 1 fix: each seller's reversal uses THEIR OWN entry
      // amount, not the whole-order sum. s1 = -100, s2 = -200.
      const bySeller = new Map(revs.map((r) => [String(r.seller), r]));
      expect(bySeller.get(String(s1.user._id))?.grossCollected).toBe(-100);
      expect(bySeller.get(String(s2.user._id))?.grossCollected).toBe(-200);
    });
  });

  test("Stripe multi-seller return: per-entry refund amounts + per-seller idempotency keys", async () => {
    await retryTest(async () => {
      const admin = await makeUser("admin");
      const buyer = await makeUser("customer");
      const s1 = await makeSellerUser(10, "deduct");
      const s2 = await makeSellerUser(20, "deduct");
      const order = await makeStripeOrder(buyer, [
        { product: s1.product._id, name: s1.product.name, image: "", quantity: 1, price: 100, sku: "A-1" },
        { product: s2.product._id, name: s2.product.name, image: "", quantity: 1, price: 200, sku: "B-1" },
      ]);
      await deliverViaEndpoint(admin, order._id);

      const init = await request(app, "POST", "/api/feedback/returns/initiate", {
        token: tokenFor(buyer),
        body: {
          order: order._id,
          items: [
            { product: s1.product._id, quantity: 1, reason: "other" },
            { product: s2.product._id, quantity: 1, reason: "other" },
          ],
        },
      });
      expect(init.status).toBe(201);
      const rrId = String(init.body.returnRequest._id);

      for (const su of [s1.user, s2.user]) {
        const a = await request(app, "PUT", `/api/sellers/returns/${rrId}/approve`, { token: tokenFor(su) });
        expect(a.status).toBe(200);
      }
      const ship = await request(app, "POST", `/api/feedback/returns/${rrId}/ship`, {
        token: tokenFor(buyer),
        body: { trackingNumber: "TRK-3", courier: "DHL" },
      });
      expect(ship.status).toBe(200);
      for (const su of [s1.user, s2.user]) {
        const recv = await request(app, "PUT", `/api/sellers/returns/${rrId}/received`, { token: tokenFor(su) });
        expect(recv.status).toBe(200);
        const insp = await request(app, "PUT", `/api/sellers/returns/${rrId}/inspect`, {
          token: tokenFor(su),
          body: { result: "passed", resale: true, notes: "ok" },
        });
        expect(insp.status).toBe(200);
        const start = await request(app, "PUT", `/api/sellers/returns/${rrId}/refund-start`, { token: tokenFor(su) });
        expect(start.status).toBe(200);
      }
      const done1 = await request(app, "PUT", `/api/sellers/returns/${rrId}/refund-complete`, {
        token: tokenFor(s1.user),
      });
      expect(done1.status).toBe(200);
      const done2 = await request(app, "PUT", `/api/sellers/returns/${rrId}/refund-complete`, {
        token: tokenFor(s2.user),
      });
      expect(done2.status).toBe(200);

      // One reversal per seller, with PER-ENTRY amounts (Stripe path).
      const revs = await CODCollection.find({ returnRequest: rrId, type: "reversal" });
      expect(revs.length).toBe(2);
      const bySeller = new Map(revs.map((r) => [String(r.seller), r]));
      expect(bySeller.get(String(s1.user._id))?.grossCollected).toBe(-100);
      expect(bySeller.get(String(s2.user._id))?.grossCollected).toBe(-200);

      // Two Stripe refunds with per-entry amounts and DIFFERENT per-seller keys.
      const refundCalls = stripeCalls.filter((c) => c.method === "POST" && c.path === "/v1/refunds");
      expect(refundCalls.length).toBe(2);
      const amounts = refundCalls.map((c) => Number(new URLSearchParams(c.body).get("amount"))).sort();
      expect(amounts).toEqual([10000, 20000]); // Rs 100 + Rs 200, in cents
      const keys = refundCalls.map((c) => findHeader(c.headers, "idempotency-key"));
      expect(new Set(keys).size).toBe(2); // keys differ per seller
      expect(keys).toContain(`refund-${rrId}-${s1.user._id}`);
      expect(keys).toContain(`refund-${rrId}-${s2.user._id}`);
    });
  });

  test("legacy reversal index returnRequest_1_type_1 is dropped (idempotently)", async () => {
    await retryTest(async () => {
      // Recreate the legacy index exactly as old deploys had it.
      await CODCollection.collection.createIndex(
        { returnRequest: 1, type: 1 },
        { name: "returnRequest_1_type_1", unique: true, partialFilterExpression: { type: "reversal" } }
      );
      const indexNames = async () => (await CODCollection.collection.indexes()).map((i) => i.name);
      expect(await indexNames()).toContain("returnRequest_1_type_1");

      // The drop helper must be exported from payoutService (RED until then).
      expect(typeof payoutService.dropLegacyReversalIndex).toBe("function");
      await payoutService.dropLegacyReversalIndex();
      expect(await indexNames()).not.toContain("returnRequest_1_type_1");
      // Idempotent: a second call (server restart) must not throw.
      await payoutService.dropLegacyReversalIndex();
      expect(await indexNames()).not.toContain("returnRequest_1_type_1");
    });
  });
});

// ---------------------------------------------------------------------------
// H2 — a delivered order whose payment arrives late (webhook or client
// verify) must recover its prepaid collection row WITHOUT downgrading the
// delivered status.
// ---------------------------------------------------------------------------
describe("H2: late payment recovery keeps delivered status and restores the ledger row", () => {
  const setupDeliveredUnpaid = async () => {
    const admin = await makeUser("admin");
    const buyer = await makeUser("customer");
    const { user: sellerUser, product } = await makeSellerUser(10, "deduct");
    const order = await makeStripeOrder(
      buyer,
      [{ product: product._id, name: product.name, image: "", quantity: 2, price: 100, sku: "W-1" }],
      { paymentStatus: "pending" }
    );
    await deliverViaEndpoint(admin, order._id);
    // Defensive guard: an unpaid prepaid order gets NO collection row yet.
    expect((await CODCollection.find({ order: order._id, type: "collection" })).length).toBe(0);
    return { admin, buyer, sellerUser, order };
  };

  const expectRecoveredRow = async (order) => {
    const updated = await Order.findById(order._id);
    expect(updated.paymentStatus).toBe("paid");
    // H2: the delivery state must survive payment recovery.
    expect(updated.orderStatus).toBe("delivered");
    const rows = await CODCollection.find({ order: order._id, type: "collection" });
    expect(rows.length).toBe(1);
    expect(rows[0].funding).toBe("prepaid");
    expect(rows[0].status).toBe("collected");
    expect(rows[0].expectedAmount).toBe(200);
    expect(rows[0].commissionRate).toBe(10);
  };

  test("signed checkout.session.completed webhook recovers the row", async () => {
    await retryTest(async () => {
      const { order } = await setupDeliveredUnpaid();
      const wh = await sendSignedWebhook(checkoutCompletedPayload(order._id));
      expect(wh.status).toBe(200);
      await expectRecoveredRow(order);
    });
  });

  test("verify-payment recovers the row", async () => {
    await retryTest(async () => {
      const { order, buyer } = await setupDeliveredUnpaid();
      const r = await request(app, "POST", "/api/payment/verify-payment", {
        token: tokenFor(buyer),
        body: { orderId: String(order._id) },
      });
      expect(r.status).toBe(200);
      await expectRecoveredRow(order);
    });
  });
});

// ---------------------------------------------------------------------------
// H3 — seller registration must whitelist fields: injected commission /
// status / user fields are ignored, schema defaults apply.
// ---------------------------------------------------------------------------
describe("H3: registerSeller field whitelist", () => {
  test("injected commission/status/user fields are ignored; defaults apply", async () => {
    await retryTest(async () => {
      const applicant = await makeUser("customer");
      const other = await makeUser("customer");
      const res = await request(app, "POST", "/api/sellers/register", {
        token: tokenFor(applicant),
        body: {
          shopName: "Hack Shop",
          businessType: "individual",
          ownerName: "Hacker",
          ownerPhone: "0771234567",
          // Injection attempts — none of these may take effect:
          status: "approved",
          commissionRate: 99,
          commissionRateExplicit: true,
          commissionMode: "seller_pays",
          user: String(other._id), // must not re-point the seller at another user
        },
      });
      expect(res.status).toBe(201);

      const seller = await Seller.findOne({ user: applicant._id });
      expect(seller).toBeTruthy();
      expect(seller.status).toBe("pending");
      expect(seller.commissionRate).toBe(0);
      expect(seller.commissionRateExplicit).toBe(false);
      expect(seller.commissionMode).toBe("deduct");
      expect(String(seller.user)).toBe(String(applicant._id));
      // The legitimate fields still work.
      expect(seller.shopName).toBe("Hack Shop");
      expect(seller.ownerName).toBe("Hacker");
      expect(seller.ownerPhone).toBe("0771234567");
    });
  });
});

// ---------------------------------------------------------------------------
// M1 — a legacy COD order without a placement-time snapshot must fall back to
// rate 0 EXPLICITLY and log a warning (the old fallback silently computed
// NaN → 0 through dead code).
// ---------------------------------------------------------------------------
describe("M1: legacy snapshot fallback", () => {
  test("COD order without a snapshot: rate 0 + a warning mentioning the snapshot", async () => {
    await retryTest(async () => {
      const admin = await makeUser("admin");
      const buyer = await makeUser("customer");
      const { user: sellerUser, product } = await makeSellerUser(10, "deduct");
      // Deliberately NO commissionSnapshot — this is the legacy-order trigger.
      const order = await makeLegacyCodOrder(buyer, [
        { product: product._id, name: product.name, image: "", quantity: 2, price: 100, sku: "W-1" },
      ]);

      const warnSpy = jest.spyOn(logger, "warn").mockImplementation(() => {});
      try {
        await deliverViaEndpoint(admin, order._id);
        const rows = await CODCollection.find({ order: order._id, type: "collection" });
        expect(rows.length).toBe(1);
        expect(rows[0].commissionRate).toBe(0);
        expect(rows[0].commissionAmount).toBe(0);
        // M1: the fallback must be explicit and logged.
        const warned = warnSpy.mock.calls.some(([msg]) => /snapshot/i.test(String(msg)));
        expect(warned).toBe(true);
      } finally {
        warnSpy.mockRestore();
      }
    });
  });
});

// ---------------------------------------------------------------------------
// M2 — server-side validation for SiteConfig commission.defaultRate (0–100).
// The frontend sends the value as a string from a number input, so numeric
// strings must be accepted; garbage and out-of-range values must be rejected
// with 400 and WITHOUT partial mutation.
// ---------------------------------------------------------------------------
describe("M2: commission.defaultRate validation", () => {
  const putCommission = (admin, defaultRate) =>
    request(app, "PUT", "/api/settings", {
      token: tokenFor(admin),
      body: { commission: { defaultRate } },
    });

  test("out-of-range / non-numeric values are rejected with 400", async () => {
    await retryTest(async () => {
      const admin = await makeUser("admin");
      // Seed a valid baseline first.
      const ok = await putCommission(admin, 15);
      expect(ok.status).toBe(200);

      for (const bad of [150, -5, "200", "abc"]) {
        const r = await putCommission(admin, bad);
        expect(r.status).toBe(400);
      }
      // No partial mutation: the valid baseline survives every rejected call.
      const get = await request(app, "GET", "/api/settings", { token: tokenFor(admin) });
      expect(get.status).toBe(200);
      expect(get.body.settings.commission.defaultRate).toBe(15);
    });
  });

  test("valid values (numbers and numeric strings, incl. boundaries) are accepted", async () => {
    await retryTest(async () => {
      const admin = await makeUser("admin");
      for (const good of [0, 100, 50, "50", "0"]) {
        const r = await putCommission(admin, good);
        expect(r.status).toBe(200);
      }
      const get = await request(app, "GET", "/api/settings", { token: tokenFor(admin) });
      expect(get.body.settings.commission.defaultRate).toBe(0);
      const r2 = await putCommission(admin, "50");
      expect(r2.status).toBe(200);
      const get2 = await request(app, "GET", "/api/settings", { token: tokenFor(admin) });
      expect(get2.body.settings.commission.defaultRate).toBe(50);
    });
  });
});

// ---------------------------------------------------------------------------
// L1 — regression GUARDS for the commission-history read-modify-write path.
// A deterministic HTTP race is not testable here, so these pass BEFORE and
// AFTER the structural fix (findOneAndUpdate + conditional $push). They lock
// in the observable behaviour the fix must preserve: append-only history,
// same-rate-appends-nothing, validation, and field preservation.
// ---------------------------------------------------------------------------
describe("L1 regression guards (not RED — behaviour locks for the atomic fix)", () => {
  test("same rate appends nothing; a changed rate appends exactly one history entry", async () => {
    await retryTest(async () => {
      const admin = await makeUser("admin");
      const { user: sellerUser, seller } = await makeSellerUser(10, "deduct");

      // Same rate → no history entry. (The route takes the SELLER doc id.)
      const same = await request(app, "PUT", `/api/sellers/admin/${seller._id}/commission`, {
        token: tokenFor(admin),
        body: { commissionRate: 10 },
      });
      expect(same.status).toBe(200);
      let doc = await Seller.findById(seller._id);
      expect(doc.rateHistory.length).toBe(0);
      expect(doc.commissionRate).toBe(10);

      // Changed rate → exactly one entry, from/to correct.
      const changed = await request(app, "PUT", `/api/sellers/admin/${seller._id}/commission`, {
        token: tokenFor(admin),
        body: { commissionRate: 15 },
      });
      expect(changed.status).toBe(200);
      doc = await Seller.findById(seller._id);
      expect(doc.rateHistory.length).toBe(1);
      expect(doc.rateHistory[0].from).toBe(10);
      expect(doc.rateHistory[0].to).toBe(15);
      expect(doc.commissionRate).toBe(15);
      expect(doc.commissionRateExplicit).toBe(true);

      // Mode change → modeHistory entry; rate untouched.
      const mode = await request(app, "PUT", `/api/sellers/admin/${seller._id}/commission`, {
        token: tokenFor(admin),
        body: { commissionMode: "seller_pays" },
      });
      expect(mode.status).toBe(200);
      doc = await Seller.findById(seller._id);
      expect(doc.modeHistory.length).toBe(1);
      expect(doc.modeHistory[0].from).toBe("deduct");
      expect(doc.modeHistory[0].to).toBe("seller_pays");
      expect(doc.commissionRate).toBe(15);
      expect(doc.rateHistory.length).toBe(1); // rate history unchanged
    });
  });

  test("validation + field preservation survive the update path", async () => {
    await retryTest(async () => {
      const admin = await makeUser("admin");
      const { user: sellerUser, seller } = await makeSellerUser(10, "deduct");

      const bad = await request(app, "PUT", `/api/sellers/admin/${seller._id}/commission`, {
        token: tokenFor(admin),
        body: { commissionRate: 150 },
      });
      expect(bad.status).toBe(400);
      const doc = await Seller.findById(seller._id);
      expect(doc.commissionRate).toBe(10); // unchanged after rejection
      expect(doc.rateHistory.length).toBe(0);

      // Unrelated fields are preserved across a commission update.
      await seller.updateOne({ shopDescription: "Keep me" });
      const ok = await request(app, "PUT", `/api/sellers/admin/${seller._id}/commission`, {
        token: tokenFor(admin),
        body: { commissionRate: 20 },
      });
      expect(ok.status).toBe(200);
      const after = await Seller.findById(seller._id);
      expect(after.shopDescription).toBe("Keep me");
      expect(after.status).toBe("approved"); // seller status untouched
    });
  });
});