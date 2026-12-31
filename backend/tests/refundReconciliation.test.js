// Refund-reconciliation regression tests (C1 Finding 1 fix).
//
// The bug being prevented: a Stripe refund SUCCEEDS (money moves) but the
// reversal ledger write fails, the Refund record is marked "failed" with the
// Stripe refund id in transactionRef, and the seller never retries — leaving
// the platform absorbed the refund with no clawback row. The automated
// reconciliation must detect exactly this state, verify the refund with
// Stripe, repair the ledger, and finish the return flow — idempotently, and
// WITHOUT touching genuine Stripe failures (where no money moved).
//
// Contract under test (RED until the service exists):
//   reconcileStripeRefunds() -> { scanned, repaired, deferred, skipped }
//
// Stripe is stubbed at the https.request layer (guarded to api.stripe.com),
// same pattern as reviewFixes.test.js. This file has its OWN stub because it
// additionally answers GET /v1/refunds/:id (the reconciliation verify call).
// Existing test files are NOT modified.
import { describe, test, expect, jest, beforeAll, beforeEach, afterAll } from "@jest/globals";
import express from "express";
import jwt from "jsonwebtoken";
import https from "https";
import { EventEmitter } from "events";
import { Readable } from "stream";

jest.setTimeout(180_000);

const origStripeKey = process.env.STRIPE_SECRET_KEY;
const origWebhookSecret = process.env.STRIPE_WEBHOOK_SECRET;
const realHttpsRequest = https.request;

const stripeCalls = []; // { method, path, headers, body } — every stubbed call
let refundMode = "ok"; // POST /v1/refunds: "ok" | "fail"
let retrieveMode = "succeeded"; // GET /v1/refunds/:id: "succeeded" | "failed" | "pending" | "apiError"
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
      } else if (options.method === "GET" && options.path.startsWith("/v1/refunds/")) {
        // The reconciliation verify call.
        const id = options.path.split("/").pop();
        if (retrieveMode === "apiError") {
          statusCode = 500;
          payload = { error: { type: "api_error", message: "stub: stripe unavailable" } };
        } else {
          payload = { id, object: "refund", status: retrieveMode, amount: 10000 };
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
  setImmediate(() => req.emit("socket", { connecting: false }));
  return req;
};

// Mailer mock — registered before the routers/services are imported.
jest.unstable_mockModule("../utils/mailer.js", () =>
  Promise.resolve({
    sendEmail: () => Promise.resolve({ accepted: [] }),
    sendLoginAlert: () => Promise.resolve(),
  })
);

// feedbackController creates Stripe per call; pin dummy keys BEFORE importing.
process.env.STRIPE_SECRET_KEY = "sk_test_dummy";
process.env.STRIPE_WEBHOOK_SECRET = "whsec_test_dummy";
process.env.FRONTEND_URL = "http://localhost:3001";

const {
  connectDb,
  disconnectDb,
  resetCollections,
  startServer,
  stopServer,
  request,
  makeUser,
  retryTest,
  JWT_SECRET,
} = await import("./helpers/setup.js");

const { default: orderRouter } = await import("../routes/orderRouter.js");
const { default: feedbackRouter } = await import("../routes/feedbackRouter.js");
const { default: sellersRouter } = await import("../routes/sellersRouter.js");
// RED until the service exists: this import fails with "Cannot find module".
const { reconcileStripeRefunds } = await import("../services/refundReconciliationService.js");

const mongoose = (await import("mongoose")).default;
const Order = (await import("../models/Order.js")).default;
const Product = (await import("../models/Product.js")).default;
const Seller = (await import("../models/Seller.js")).default;
const CODCollection = (await import("../models/CODCollection.js")).default;
const Refund = (await import("../models/Refund.js")).default;
const ReturnRequest = (await import("../models/ReturnRequest.js")).default;
const Message = (await import("../models/Message.js")).default;
const Notification = (await import("../models/Notification.js")).default;
const { computeCommissionSnapshot } = await import("../services/payoutService.js");

// ---------------------------------------------------------------------------
// Helpers (same shapes as reviewFixes.test.js)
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

const deliverViaEndpoint = async (admin, orderId) => {
  for (const status of ["processing", "shipped", "delivered"]) {
    const r = await request(app, "PUT", `/api/orders/admin/update-order-status/${orderId}`, {
      token: tokenFor(admin),
      body: { status },
    });
    expect(r.status).toBe(200);
  }
};

/** Single-seller return chain: approve → ship → received → inspect → refund-start. */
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
// Failure injection: the exact C1 aftermath — Stripe refund succeeds, the
// reversal ledger INSERT fails. Patching the model's create() injects the DB
// failure at the driver level while every other layer stays real.
// ---------------------------------------------------------------------------
let failNextCreate = false;
const realCodCreate = CODCollection.create;
CODCollection.create = async function patchedCreate(...args) {
  if (failNextCreate) {
    failNextCreate = false;
    throw new Error("stub: ledger write failed");
  }
  return realCodCreate.apply(this, args);
};

const retrieveCalls = () =>
  stripeCalls.filter((c) => c.method === "GET" && c.path.startsWith("/v1/refunds/"));

// ---------------------------------------------------------------------------
// App wiring — mirrors server.js route mounting for the routes used here.
// ---------------------------------------------------------------------------
let app;

beforeAll(async () => {
  https.request = stubHttpsRequest;

  app = express();
  app.use(express.json());
  app.use("/api/orders", orderRouter);
  app.use("/api/feedback", feedbackRouter);
  app.use("/api/sellers", sellersRouter);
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
  https.request = realHttpsRequest;
  CODCollection.create = realCodCreate;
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
    Refund.deleteMany({}),
    Message.deleteMany({}),
  ]);
  stripeCalls.length = 0;
  refundMode = "ok";
  retrieveMode = "succeeded";
  refundIdSeq = 0;
  failNextCreate = false;
});

// ---------------------------------------------------------------------------
// The core scenario: refund succeeded + reversal write failed + no retry.
// ---------------------------------------------------------------------------
describe("Refund reconciliation: money moved but the ledger row is missing", () => {
  test("automated recovery detects and repairs the missing reversal when the seller never retries", async () => {
    await retryTest(async () => {
      const admin = await makeUser("admin");
      const buyer = await makeUser("customer");
      const { user: sellerUser, product } = await makeSellerUser(10, "deduct");
      const order = await makeStripeOrder(buyer, [
        { product: product._id, name: product.name, image: "", quantity: 2, price: 100, sku: "W-1" },
      ]);
      await deliverViaEndpoint(admin, order._id);

      const init = await request(app, "POST", "/api/feedback/returns/initiate", {
        token: tokenFor(buyer),
        body: { order: order._id, items: [{ product: product._id, quantity: 2, reason: "other" }] },
      });
      expect(init.status).toBe(201);
      const rrId = String(init.body.returnRequest._id);
      await runReturnChain({ customer: buyer, sellerUser, rrId });

      // --- Simulate the C1 bug aftermath: refund succeeds, reversal write fails.
      failNextCreate = true;
      const fail = await request(app, "PUT", `/api/sellers/returns/${rrId}/refund-complete`, {
        token: tokenFor(sellerUser),
      });
      expect(fail.status).toBe(409);
      // Aftermath state: money moved (Stripe refund id stored), ledger did not.
      const refundDoc = await Refund.findOne({ returnRequest: rrId, seller: sellerUser._id });
      expect(refundDoc.status).toBe("failed");
      expect(refundDoc.method).toBe("stripe");
      expect(refundDoc.transactionRef).toMatch(/^re_test_/);
      expect((await CODCollection.find({ returnRequest: rrId, type: "reversal" })).length).toBe(0);
      // The seller NEVER retries: the entry stays stuck at refund_processing.
      const rrStuck = await ReturnRequest.findById(rrId);
      expect(rrStuck.sellers[0].status).toBe("refund_processing");

      // --- Automated recovery repairs it.
      const summary = await reconcileStripeRefunds();
      expect(summary.repaired).toBe(1);

      // Ledger repaired: one reversal row for THIS seller, correct amount.
      const revs = await CODCollection.find({ returnRequest: rrId, type: "reversal" });
      expect(revs.length).toBe(1);
      expect(String(revs[0].seller)).toBe(String(sellerUser._id));
      expect(revs[0].grossCollected).toBe(-200); // 2 × Rs 100

      // Refund record finalized.
      const fixed = await Refund.findOne({ returnRequest: rrId, seller: sellerUser._id });
      expect(fixed.status).toBe("success");
      expect(fixed.processedAt).toBeTruthy();

      // Flow finished: the stuck entry is now refunded.
      const rrFixed = await ReturnRequest.findById(rrId);
      expect(rrFixed.sellers[0].status).toBe("refunded");

      // Visibility: admins see the repair in the monitor feed; the customer
      // is notified that the refund completed.
      const adminMsgs = await Message.find({ message: /reconciliation/i });
      expect(adminMsgs.length).toBe(1);
      const refundedNotifs = await Notification.find({ title: "Refunded" });
      expect(refundedNotifs.length).toBe(1);
    });
  });

  test("repeated recovery runs are idempotent: no duplicate reversals, no re-retrieve, no re-notify", async () => {
    await retryTest(async () => {
      const admin = await makeUser("admin");
      const buyer = await makeUser("customer");
      const { user: sellerUser, product } = await makeSellerUser(10, "deduct");
      const order = await makeStripeOrder(buyer, [
        { product: product._id, name: product.name, image: "", quantity: 2, price: 100, sku: "W-1" },
      ]);
      await deliverViaEndpoint(admin, order._id);
      const init = await request(app, "POST", "/api/feedback/returns/initiate", {
        token: tokenFor(buyer),
        body: { order: order._id, items: [{ product: product._id, quantity: 2, reason: "other" }] },
      });
      const rrId = String(init.body.returnRequest._id);
      await runReturnChain({ customer: buyer, sellerUser, rrId });

      failNextCreate = true;
      const fail = await request(app, "PUT", `/api/sellers/returns/${rrId}/refund-complete`, {
        token: tokenFor(sellerUser),
      });
      expect(fail.status).toBe(409);

      // First recovery run repairs.
      const first = await reconcileStripeRefunds();
      expect(first.repaired).toBe(1);
      const retrievesAfterFirst = retrieveCalls().length;
      expect(retrievesAfterFirst).toBe(1); // verified once

      // Second and third runs: the record is no longer a candidate.
      const second = await reconcileStripeRefunds();
      expect(second.scanned).toBe(0);
      expect(second.repaired).toBe(0);
      const third = await reconcileStripeRefunds();
      expect(third.scanned).toBe(0);
      expect(third.repaired).toBe(0);

      // Still exactly one reversal, one verify call, one admin notification.
      expect((await CODCollection.find({ returnRequest: rrId, type: "reversal" })).length).toBe(1);
      expect(retrieveCalls().length).toBe(retrievesAfterFirst);
      expect((await Message.find({ message: /reconciliation/i })).length).toBe(1);
      const rr = await ReturnRequest.findById(rrId);
      expect(rr.sellers[0].status).toBe("refunded");
    });
  });

  test("multi-seller return: only the broken seller's refund is repaired; per-seller rows stay separate", async () => {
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
        body: { trackingNumber: "TRK-2", courier: "DHL" },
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

      // Seller 1 completes normally (reversal -100, Refund success, entry refunded).
      const done1 = await request(app, "PUT", `/api/sellers/returns/${rrId}/refund-complete`, {
        token: tokenFor(s1.user),
      });
      expect(done1.status).toBe(200);

      // Seller 2 hits the C1 aftermath: refund succeeds, reversal write fails.
      failNextCreate = true;
      const done2 = await request(app, "PUT", `/api/sellers/returns/${rrId}/refund-complete`, {
        token: tokenFor(s2.user),
      });
      expect(done2.status).toBe(409);
      const refund2 = await Refund.findOne({ returnRequest: rrId, seller: s2.user._id });
      expect(refund2.status).toBe("failed");
      expect(refund2.transactionRef).toMatch(/^re_test_/);

      // Recovery repairs ONLY seller 2's record.
      const summary = await reconcileStripeRefunds();
      expect(summary.scanned).toBe(1); // seller 1's record is success — not a candidate
      expect(summary.repaired).toBe(1);

      // Two reversal rows total: s1 from the normal flow, s2 from reconciliation.
      const revs = await CODCollection.find({ returnRequest: rrId, type: "reversal" });
      expect(revs.length).toBe(2);
      const bySeller = new Map(revs.map((r) => [String(r.seller), r]));
      expect(bySeller.get(String(s1.user._id))?.grossCollected).toBe(-100);
      expect(bySeller.get(String(s2.user._id))?.grossCollected).toBe(-200);

      // Seller 2 fully repaired; seller 1 untouched.
      const fixed2 = await Refund.findOne({ returnRequest: rrId, seller: s2.user._id });
      expect(fixed2.status).toBe("success");
      const rr = await ReturnRequest.findById(rrId);
      const e1 = rr.sellers.find((e) => String(e.seller) === String(s1.user._id));
      const e2 = rr.sellers.find((e) => String(e.seller) === String(s2.user._id));
      expect(e1.status).toBe("refunded");
      expect(e2.status).toBe("refunded");
    });
  });
});

// ---------------------------------------------------------------------------
// Safety: genuine failures and transient API errors must NOT be reversed.
// ---------------------------------------------------------------------------
describe("Refund reconciliation: safety boundaries", () => {
  test("genuine Stripe refund failures (no money moved) are never reversed", async () => {
    await retryTest(async () => {
      const admin = await makeUser("admin");
      const buyer = await makeUser("customer");
      const { user: sellerUser, product } = await makeSellerUser(10, "deduct");
      const order = await makeStripeOrder(buyer, [
        { product: product._id, name: product.name, image: "", quantity: 2, price: 100, sku: "W-1" },
      ]);
      await deliverViaEndpoint(admin, order._id);
      const init = await request(app, "POST", "/api/feedback/returns/initiate", {
        token: tokenFor(buyer),
        body: { order: order._id, items: [{ product: product._id, quantity: 2, reason: "other" }] },
      });
      const rrId = String(init.body.returnRequest._id);
      await runReturnChain({ customer: buyer, sellerUser, rrId });

      // Stripe declines: no money moves, transactionRef stays null.
      refundMode = "fail";
      const fail = await request(app, "PUT", `/api/sellers/returns/${rrId}/refund-complete`, {
        token: tokenFor(sellerUser),
      });
      expect(fail.status).toBe(409);
      const refundDoc = await Refund.findOne({ returnRequest: rrId, seller: sellerUser._id });
      expect(refundDoc.status).toBe("failed");
      expect(refundDoc.transactionRef).toBeNull();

      // Reconciliation must not treat this as a repair candidate.
      const summary = await reconcileStripeRefunds();
      expect(summary.scanned).toBe(0);
      expect(summary.repaired).toBe(0);
      expect(summary.deferred).toBe(0);
      expect(retrieveCalls().length).toBe(0); // never even verified — no money to verify
      expect((await CODCollection.find({ returnRequest: rrId, type: "reversal" })).length).toBe(0);
      const still = await Refund.findOne({ returnRequest: rrId, seller: sellerUser._id });
      expect(still.status).toBe("failed"); // seller can still retry via the API
    });
  });

  test("Stripe API failure during reconciliation defers safely and succeeds on a later cycle", async () => {
    await retryTest(async () => {
      const admin = await makeUser("admin");
      const buyer = await makeUser("customer");
      const { user: sellerUser, product } = await makeSellerUser(10, "deduct");
      const order = await makeStripeOrder(buyer, [
        { product: product._id, name: product.name, image: "", quantity: 2, price: 100, sku: "W-1" },
      ]);
      await deliverViaEndpoint(admin, order._id);
      const init = await request(app, "POST", "/api/feedback/returns/initiate", {
        token: tokenFor(buyer),
        body: { order: order._id, items: [{ product: product._id, quantity: 2, reason: "other" }] },
      });
      const rrId = String(init.body.returnRequest._id);
      await runReturnChain({ customer: buyer, sellerUser, rrId });

      failNextCreate = true;
      const fail = await request(app, "PUT", `/api/sellers/returns/${rrId}/refund-complete`, {
        token: tokenFor(sellerUser),
      });
      expect(fail.status).toBe(409);

      // Stripe is unreachable during this cycle: defer, do NOT reverse.
      retrieveMode = "apiError";
      const deferred = await reconcileStripeRefunds();
      expect(deferred.deferred).toBe(1);
      expect(deferred.repaired).toBe(0);
      expect((await CODCollection.find({ returnRequest: rrId, type: "reversal" })).length).toBe(0);
      const stillFailed = await Refund.findOne({ returnRequest: rrId, seller: sellerUser._id });
      expect(stillFailed.status).toBe("failed"); // stays a candidate for the next cycle

      // Later cycle: Stripe answers "succeeded" → repaired.
      retrieveMode = "succeeded";
      const repaired = await reconcileStripeRefunds();
      expect(repaired.repaired).toBe(1);
      const revs = await CODCollection.find({ returnRequest: rrId, type: "reversal" });
      expect(revs.length).toBe(1);
      expect(revs[0].grossCollected).toBe(-200);
    });
  });

  test("a Stripe refund that is not 'succeeded' (failed or pending) is never reversed", async () => {
    await retryTest(async () => {
      const admin = await makeUser("admin");
      const buyer = await makeUser("customer");
      const { user: sellerUser, product } = await makeSellerUser(10, "deduct");
      const order = await makeStripeOrder(buyer, [
        { product: product._id, name: product.name, image: "", quantity: 2, price: 100, sku: "W-1" },
      ]);
      await deliverViaEndpoint(admin, order._id);
      const init = await request(app, "POST", "/api/feedback/returns/initiate", {
        token: tokenFor(buyer),
        body: { order: order._id, items: [{ product: product._id, quantity: 2, reason: "other" }] },
      });
      const rrId = String(init.body.returnRequest._id);
      await runReturnChain({ customer: buyer, sellerUser, rrId });

      failNextCreate = true;
      const fail = await request(app, "PUT", `/api/sellers/returns/${rrId}/refund-complete`, {
        token: tokenFor(sellerUser),
      });
      expect(fail.status).toBe(409);

      // Stripe says the stored refund is NOT succeeded (e.g. it later failed
      // or is still pending): money did not (yet) move → no reversal.
      for (const mode of ["failed", "pending"]) {
        retrieveMode = mode;
        const summary = await reconcileStripeRefunds();
        expect(summary.repaired).toBe(0);
        expect(summary.skipped).toBe(1);
        expect((await CODCollection.find({ returnRequest: rrId, type: "reversal" })).length).toBe(0);
        const doc = await Refund.findOne({ returnRequest: rrId, seller: sellerUser._id });
        expect(doc.status).toBe("failed"); // untouched, still retryable
      }
    });
  });

  test("COD and manual failed refunds are ignored (existing COD semantics preserved)", async () => {
    await retryTest(async () => {
      // Seed records that must NEVER be reconciliation candidates:
      // - COD failure (transactionRef null — the reversal write itself failed)
      // - manual failure (bookkeeping path)
      // - stripe failure with no refund id (genuine Stripe decline)
      const fakeRR = new mongoose.Types.ObjectId();
      await Refund.create([
        {
          returnRequest: fakeRR,
          seller: new mongoose.Types.ObjectId(),
          amount: 100,
          method: "cod",
          status: "failed",
          transactionRef: null,
        },
        {
          returnRequest: fakeRR,
          seller: new mongoose.Types.ObjectId(),
          amount: 100,
          method: "manual",
          status: "failed",
          transactionRef: null,
        },
        {
          returnRequest: fakeRR,
          seller: new mongoose.Types.ObjectId(),
          amount: 100,
          method: "stripe",
          status: "failed",
          transactionRef: null,
        },
      ]);

      const summary = await reconcileStripeRefunds();
      expect(summary.scanned).toBe(0);
      expect(summary.repaired).toBe(0);
      expect(retrieveCalls().length).toBe(0);
      // Records untouched.
      const docs = await Refund.find({}).sort({ method: 1 });
      expect(docs.every((d) => d.status === "failed")).toBe(true);
    });
  });

  test("reconciliation is a safe no-op when STRIPE_SECRET_KEY is not configured", async () => {
    await retryTest(async () => {
      // Seed a candidate that WOULD be repaired if Stripe were configured.
      const fakeRR = new mongoose.Types.ObjectId();
      await Refund.create({
        returnRequest: fakeRR,
        seller: new mongoose.Types.ObjectId(),
        amount: 100,
        method: "stripe",
        status: "failed",
        transactionRef: "re_test_noverify",
      });

      const savedKey = process.env.STRIPE_SECRET_KEY;
      delete process.env.STRIPE_SECRET_KEY;
      try {
        const summary = await reconcileStripeRefunds();
        expect(summary.repaired).toBe(0);
        expect(summary.scanned).toBe(0); // cannot verify without a key — skip entirely
        expect(retrieveCalls().length).toBe(0);
      } finally {
        process.env.STRIPE_SECRET_KEY = savedKey;
      }

      // Record untouched (still a candidate once the key is back).
      const doc = await Refund.findOne({ transactionRef: "re_test_noverify" });
      expect(doc.status).toBe("failed");
    });
  });
});