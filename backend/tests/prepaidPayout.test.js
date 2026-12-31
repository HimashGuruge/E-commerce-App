import { describe, test, expect, jest, beforeAll, beforeEach, afterAll } from "@jest/globals";
import express from "express";
import jwt from "jsonwebtoken";

// The test-harness mongod can wedge mid-run on some Windows machines; the
// setup helper detects that and respawns a fresh instance (up to 3 per
// reset). Allow room for the recovery path so a single wedge doesn't
// cascade into hook timeouts.
jest.setTimeout(180_000);

import {
  connectDb,
  disconnectDb,
  resetCollections,
  startServer,
  stopServer,
  request,
  makeUser,
  JWT_SECRET,
  retryTest,
} from "./helpers/setup.js";
import Order from "../models/Order.js";
import Product from "../models/Product.js";
import Seller from "../models/Seller.js";
import CODCollection from "../models/CODCollection.js";
import SellerPayout from "../models/SellerPayout.js";
import Refund from "../models/Refund.js";
import ReturnRequest from "../models/ReturnRequest.js";
import orderRouter from "../routes/orderRouter.js";
import feedbackRouter from "../routes/feedbackRouter.js";
import sellersRouter from "../routes/sellersRouter.js";
import {
  addCalendarDaysUTC,
  computeCommissionSnapshot,
  processPayoutCron,
  createPayout,
  createReversalForReturn,
} from "../services/payoutService.js";

let app;

const tokenFor = (user) => jwt.sign({ id: user._id, role: user.role }, JWT_SECRET);

const makeSellerUser = async (commissionRate = 10, commissionMode = "deduct") => {
  const user = await makeUser("seller");
  const seller = await Seller.create({
    user: user._id,
    shopName: `Shop ${Date.now()}`,
    ownerName: "Owner",
    ownerPhone: "0771234567",
    status: "approved",
    commissionRate,
    commissionMode,
  });
  const product = await Product.create({
    name: `Widget ${Date.now()}`,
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
    stripeSessionId: `cs_test_${Date.now()}`,
    totalPrice: items.reduce((s, i) => s + i.price * i.quantity, 0),
  });
  order.commissionSnapshot = await computeCommissionSnapshot(order);
  await order.save();
  return order;
};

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

beforeAll(async () => {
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
});

beforeEach(async () => {
  await resetCollections();
  await Promise.all([
    Seller.deleteMany({}),
    CODCollection.deleteMany({}),
    SellerPayout.deleteMany({}),
    Refund.deleteMany({}),
  ]);
});

// ─────────────────────────────────────────────────────────────────────────────
// Ledger rows for prepaid orders
// ─────────────────────────────────────────────────────────────────────────────
describe("prepaid (Stripe) ledger rows on delivery", () => {
  test("a delivered paid Stripe order gets one collected row per seller", async () => {
    await retryTest(async () => {
      const admin = await makeUser("admin");
      const buyer = await makeUser("customer");
      const { user, product } = await makeSellerUser(10, "deduct");
      const order = await makeStripeOrder(buyer, [
        { product: product._id, name: product.name, image: "", quantity: 2, price: 100, sku: "W-1" },
      ]);

      await deliverViaEndpoint(admin, order._id);

      const rows = await CODCollection.find({ order: order._id, type: "collection" });
      expect(rows.length).toBe(1);
      const row = rows[0];
      expect(row.funding).toBe("prepaid");
      // Stripe already verified the money — the row enters as collected.
      expect(row.status).toBe("collected");
      expect(row.expectedAmount).toBe(200);
      expect(row.grossCollected).toBe(200);
      // Immutable snapshot from placement time.
      expect(row.commissionRate).toBe(10);
      expect(row.commissionAmount).toBe(20);
      expect(row.snapshotSource).toBe("order");
      expect(row.receivedAt).toBeTruthy();
      // Same 10-day rule as COD, anchored to the delivery moment.
      expect(row.payoutDueAt.getTime()).toBe(addCalendarDaysUTC(row.receivedAt, 10).getTime());
      // Proof of the Stripe payment.
      expect(row.settlementRef).toBe(order.stripeSessionId);
      expect(String(row.seller)).toBe(String(user._id));
    });
  });

  test("a delivered but UNPAID Stripe order gets no row (defensive guard)", async () => {
    await retryTest(async () => {
      const admin = await makeUser("admin");
      const buyer = await makeUser("customer");
      const { product } = await makeSellerUser();
      const order = await makeStripeOrder(
        buyer,
        [{ product: product._id, name: product.name, image: "", quantity: 1, price: 100, sku: "W-1" }],
        { paymentStatus: "pending" }
      );

      await deliverViaEndpoint(admin, order._id);

      const rows = await CODCollection.find({ order: order._id });
      expect(rows.length).toBe(0);
    });
  });

  test("a duplicate delivery event cannot create a second row", async () => {
    await retryTest(async () => {
      const admin = await makeUser("admin");
      const buyer = await makeUser("customer");
      const { product } = await makeSellerUser();
      const order = await makeStripeOrder(buyer, [
        { product: product._id, name: product.name, image: "", quantity: 1, price: 100, sku: "W-1" },
      ]);

      await deliverViaEndpoint(admin, order._id);
      // Admin re-sets the same status (or the tracking cron re-fires).
      await deliverViaEndpoint(admin, order._id);

      const rows = await CODCollection.find({ order: order._id, type: "collection" });
      expect(rows.length).toBe(1);
    });
  });

  test("a multi-seller Stripe order gets one row per seller", async () => {
    await retryTest(async () => {
      const admin = await makeUser("admin");
      const buyer = await makeUser("customer");
      const a = await makeSellerUser(10, "deduct");
      const b = await makeSellerUser(25, "deduct");
      const order = await makeStripeOrder(buyer, [
        { product: a.product._id, name: a.product.name, image: "", quantity: 2, price: 100, sku: "A-1" },
        { product: b.product._id, name: b.product.name, image: "", quantity: 1, price: 100, sku: "B-1" },
      ]);

      await deliverViaEndpoint(admin, order._id);

      const rows = await CODCollection.find({ order: order._id, type: "collection" });
      expect(rows.length).toBe(2);
      const rowA = rows.find((r) => String(r.seller) === String(a.user._id));
      const rowB = rows.find((r) => String(r.seller) === String(b.user._id));
      expect(rowA.expectedAmount).toBe(200);
      expect(rowA.commissionAmount).toBe(20);
      expect(rowB.expectedAmount).toBe(100);
      expect(rowB.commissionAmount).toBe(25);
      for (const row of rows) {
        expect(row.funding).toBe("prepaid");
        expect(row.status).toBe("collected");
      }
    });
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Refunds / returns for prepaid orders
// ─────────────────────────────────────────────────────────────────────────────
describe("prepaid reversal on refund", () => {
  // Full return chain: initiate → approve → ship → received → inspect →
  // refund-start → refund-complete (same transitions as returnWorkflow.test.js).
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

  test("completing a refund on a prepaid order creates an idempotent reversal row", async () => {
    await retryTest(async () => {
      const admin = await makeUser("admin");
      const customer = await makeUser("customer");
      const { user: sellerUser, product } = await makeSellerUser(10, "deduct");
      const order = await makeStripeOrder(customer, [
        { product: product._id, name: product.name, image: "", quantity: 2, price: 100, sku: "W-1" },
      ]);
      await deliverViaEndpoint(admin, order._id);

      const init = await request(app, "POST", "/api/feedback/returns/initiate", {
        token: tokenFor(customer),
        body: { order: order._id, items: [{ product: product._id, quantity: 2, reason: "defective" }], notes: "Broken" },
      });
      expect(init.status).toBe(201);
      const rrId = init.body.returnRequest._id;
      await runReturnChain({ customer, sellerUser, rrId });

      // No STRIPE_SECRET_KEY in tests → the real Stripe call is skipped and
      // the ledger clawback is the bookkeeping operation.
      const complete = await request(app, "PUT", `/api/sellers/returns/${rrId}/refund-complete`, {
        token: tokenFor(sellerUser),
      });
      expect(complete.status).toBe(200);

      const rr = await ReturnRequest.findById(rrId);
      expect(rr.sellers[0].status).toBe("refunded");

      const refundRec = await Refund.findOne({ returnRequest: rrId, seller: sellerUser._id });
      expect(refundRec.status).toBe("success");
      expect(refundRec.method).toBe("stripe");

      const reversals = await CODCollection.find({ returnRequest: rrId, type: "reversal" });
      expect(reversals.length).toBe(1);
      const rev = reversals[0];
      expect(rev.funding).toBe("prepaid");
      expect(rev.status).toBe("reversed");
      expect(rev.grossCollected).toBe(-200);
      // Commission owed back to the seller at the original row's rate.
      expect(rev.commissionRate).toBe(10);
      expect(rev.commissionAmount).toBe(-20);
    });
  });

  test("a second reversal attempt for the same return is a duplicate, not a new row", async () => {
    await retryTest(async () => {
      const admin = await makeUser("admin");
      const customer = await makeUser("customer");
      const { user: sellerUser, product } = await makeSellerUser(10, "deduct");
      const order = await makeStripeOrder(customer, [
        { product: product._id, name: product.name, image: "", quantity: 1, price: 100, sku: "W-1" },
      ]);
      await deliverViaEndpoint(admin, order._id);

      const init = await request(app, "POST", "/api/feedback/returns/initiate", {
        token: tokenFor(customer),
        body: { order: order._id, items: [{ product: product._id, quantity: 1, reason: "defective" }] },
      });
      const rrId = init.body.returnRequest._id;
      await runReturnChain({ customer, sellerUser, rrId });

      const complete = await request(app, "PUT", `/api/sellers/returns/${rrId}/refund-complete`, {
        token: tokenFor(sellerUser),
      });
      expect(complete.status).toBe(200);

      // Service-level retry (e.g. an admin re-running the operation).
      const again = await createReversalForReturn(rrId, 100, sellerUser._id);
      expect(again.duplicate).toBe(true);

      const reversals = await CODCollection.find({ returnRequest: rrId, type: "reversal" });
      expect(reversals.length).toBe(1);
    });
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Prepaid rows flow through the existing payout pipeline
// ─────────────────────────────────────────────────────────────────────────────
describe("prepaid rows in the payout pipeline", () => {
  test("the cron makes a past-due prepaid row eligible (never paid)", async () => {
    await retryTest(async () => {
      const admin = await makeUser("admin");
      const buyer = await makeUser("customer");
      const { user, product } = await makeSellerUser(10, "deduct");
      const order = await makeStripeOrder(buyer, [
        { product: product._id, name: product.name, image: "", quantity: 1, price: 100, sku: "W-1" },
      ]);
      await deliverViaEndpoint(admin, order._id);

      const row = await CODCollection.findOne({ order: order._id, type: "collection" });
      expect(row.status).toBe("collected");
      // Force the due date into the past.
      await CODCollection.updateOne({ _id: row._id }, { $set: { payoutDueAt: new Date(Date.now() - 86400000) } });

      const result = await processPayoutCron();
      expect(result.collections).toBe(1);

      const after = await CODCollection.findById(row._id);
      expect(after.status).toBe("eligible_for_payout");
    });
  });

  test("a payout batch deducts commission in deduct mode (prepaid row)", async () => {
    await retryTest(async () => {
      const admin = await makeUser("admin");
      const buyer = await makeUser("customer");
      const { user, product } = await makeSellerUser(10, "deduct");
      const order = await makeStripeOrder(buyer, [
        { product: product._id, name: product.name, image: "", quantity: 2, price: 100, sku: "W-1" },
      ]);
      await deliverViaEndpoint(admin, order._id);
      const row = await CODCollection.findOne({ order: order._id, type: "collection" });

      const payout = await createPayout(String(user._id), [row._id], 0, admin);
      expect(payout.grossCollected).toBe(200);
      expect(payout.commissionAmount).toBe(20);
      expect(payout.netPayable).toBe(180);
    });
  });

  test("a payout batch does NOT deduct commission for seller_pays sellers", async () => {
    await retryTest(async () => {
      const admin = await makeUser("admin");
      const buyer = await makeUser("customer");
      const { user, product } = await makeSellerUser(25, "seller_pays");
      const order = await makeStripeOrder(buyer, [
        { product: product._id, name: product.name, image: "", quantity: 1, price: 200, sku: "W-1" },
      ]);
      await deliverViaEndpoint(admin, order._id);
      const row = await CODCollection.findOne({ order: order._id, type: "collection" });

      const payout = await createPayout(String(user._id), [row._id], 0, admin);
      expect(payout.grossCollected).toBe(200);
      expect(payout.commissionAmount).toBe(0);
      expect(payout.netPayable).toBe(200);
    });
  });

  test("an unallocated reversal is auto-included as a negative line", async () => {
    await retryTest(async () => {
      const admin = await makeUser("admin");
      const customer = await makeUser("customer");
      const { user: sellerUser, product } = await makeSellerUser(10, "deduct");
      const order = await makeStripeOrder(customer, [
        { product: product._id, name: product.name, image: "", quantity: 2, price: 100, sku: "W-1" },
      ]);
      await deliverViaEndpoint(admin, order._id);
      const row = await CODCollection.findOne({ order: order._id, type: "collection" });

      // Reversal without going through the full return chain.
      const rr = await ReturnRequest.create({
        order: order._id,
        user: customer._id,
        sellers: [{ seller: sellerUser._id, status: "refunded", refundAmount: 200 }],
        status: "refunded",
      });
      const rev = await createReversalForReturn(rr._id, 200, sellerUser._id);
      expect(rev.row.grossCollected).toBe(-200);

      const payout = await createPayout(String(sellerUser._id), [row._id], 0, admin);
      // Batch = collection (200) + reversal (-200) → nothing payable.
      expect(payout.collections.length).toBe(2);
      expect(payout.grossCollected).toBe(0);
      expect(payout.netPayable).toBe(0);
    });
  });
});