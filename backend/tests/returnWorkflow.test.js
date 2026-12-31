import { describe, test, expect, jest } from "@jest/globals";
import express from "express";
import jwt from "jsonwebtoken";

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
import User from "../models/User.js";
import Product from "../models/Product.js";
import Order from "../models/Order.js";
import ReturnRequest from "../models/ReturnRequest.js";
import Refund from "../models/Refund.js";
import CODCollection from "../models/CODCollection.js";
import feedbackRouter from "../routes/feedbackRouter.js";
import sellersRouter from "../routes/sellersRouter.js";
import Message from "../models/Message.js";
import logger from "../utils/logger.js";

let app;

const tokenFor = (user) => jwt.sign({ id: user._id, role: user.role }, JWT_SECRET);

// Create a COD collection row for the order (needed for the refund reversal path).
const makeCODRow = async (order, sellerId, amount = 100) =>
  CODCollection.create({
    order: order._id,
    seller: sellerId,
    type: "collection",
    status: "pending_collection",
    expectedAmount: amount,
    commissionRate: 5,
    commissionAmount: 5,
  });

const makeSellerProduct = async (sellerId, name, price) =>
  Product.create({
    name,
    description: "test",
    price,
    category: "test",
    stock: 10,
    seller: sellerId,
  });

const makeDeliveredOrder = async (customer, items) =>
  Order.create({
    user: customer._id,
    items,
    shippingAddress: { fullName: "T", address: "A", city: "C", state: "S", zip: "1", phone: "0" },
    paymentMethod: "cod",
    paymentStatus: "paid",
    orderStatus: "delivered",
    totalPrice: items.reduce((s, i) => s + i.price * i.quantity, 0),
  });

beforeAll(async () => {
  app = express();
  app.use(express.json());
  app.use("/api/feedback", feedbackRouter);
  app.use("/api/sellers", sellersRouter);
  // Mirror production error handling: controllers throw with err.status set
  // (e.g. 409 on an illegal transition), so that code must win over 500.
  app.use((err, req, res, next) => {
    const status = res.statusCode >= 400 ? res.statusCode : err.status || 500;
    res.status(status).json({ success: false, error: err.message || "Internal Server Error" });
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
  await CODCollection.deleteMany({});
  await Refund.deleteMany({});
});

// ─────────────────────────────────────────────────────────────────────────────
// Full happy path: single seller, single product
// initiate → approve → ship → received → inspect(passed,resale) → refund-start → refund-complete → complete
// ─────────────────────────────────────────────────────────────────────────────
describe("Return workflow — full happy path", () => {
  test("completes all transitions and guards correctly", async () => {
    await retryTest(async () => {
      const customer = await makeUser("customer");
      const seller = await makeUser("seller");
      const product = await makeSellerProduct(seller._id, "Widget", 100);
      const order = await makeDeliveredOrder(customer, [
        { product: product._id, name: "Widget", image: "", quantity: 2, price: 100, sku: "W-1" },
      ]);
      await makeCODRow(order, seller._id, 200);

      // 1. Customer initiates return
      const init = await request(app, "POST", "/api/feedback/returns/initiate", {
        token: tokenFor(customer),
        body: { order: order._id, items: [{ product: product._id, quantity: 2, reason: "defective" }], notes: "Broken" },
      });
      expect(init.status).toBe(201);
      const rrId = init.body.returnRequest._id;

      let rr = await ReturnRequest.findById(rrId);
      expect(rr.sellers.length).toBe(1);
      expect(String(rr.sellers[0].seller)).toBe(String(seller._id));
      expect(rr.sellers[0].status).toBe("requested");
      expect(rr.sellers[0].refundAmount).toBe(200);
      expect(rr.status).toBe("requested");

      // 2. Seller approves
      const approve = await request(app, "PUT", `/api/sellers/returns/${rrId}/approve`, {
        token: tokenFor(seller),
        body: { notes: "ok" },
      });
      expect(approve.status).toBe(200);
      rr = await ReturnRequest.findById(rrId);
      expect(rr.sellers[0].status).toBe("approved");
      expect(rr.status).toBe("approved");

      // 3. Customer ships return
      const ship = await request(app, "POST", `/api/feedback/returns/${rrId}/ship`, {
        token: tokenFor(customer),
        body: { trackingNumber: "TRK-001", courier: "DHL" },
      });
      expect(ship.status).toBe(200);
      rr = await ReturnRequest.findById(rrId);
      expect(rr.sellers[0].status).toBe("return_shipped");
      expect(rr.status).toBe("return_shipped");
      expect(rr.trackingNumber).toBe("TRK-001");

      // 4. Seller marks received
      const recv = await request(app, "PUT", `/api/sellers/returns/${rrId}/received`, { token: tokenFor(seller) });
      expect(recv.status).toBe(200);
      rr = await ReturnRequest.findById(rrId);
      expect(rr.sellers[0].status).toBe("received");

      // 5. Seller inspects — passed, resale OK → stock restored
      const inspect = await request(app, "PUT", `/api/sellers/returns/${rrId}/inspect`, {
        token: tokenFor(seller),
        body: { result: "passed", resale: true, notes: "Good condition" },
      });
      expect(inspect.status).toBe(200);
      rr = await ReturnRequest.findById(rrId);
      expect(rr.sellers[0].status).toBe("inspection_passed");
      expect(rr.sellers[0].inspection.result).toBe("passed");
      expect(rr.sellers[0].inspection.resale).toBe(true);
      expect(rr.sellers[0].restocked).toBe(true);

      // Stock restored: 10 + 2 = 12
      const productAfter = await Product.findById(product._id);
      expect(productAfter.stock).toBe(12);

      // 6. Seller starts refund
      const refundStart = await request(app, "PUT", `/api/sellers/returns/${rrId}/refund-start`, {
        token: tokenFor(seller),
      });
      expect(refundStart.status).toBe(200);
      rr = await ReturnRequest.findById(rrId);
      expect(rr.sellers[0].status).toBe("refund_processing");

      // Refund record created with status "processing"
      const refundRec = await Refund.findOne({ returnRequest: rrId, seller: seller._id });
      expect(refundRec).not.toBeNull();
      expect(refundRec.status).toBe("processing");
      expect(refundRec.amount).toBe(200);

      // 7. Seller completes refund (COD path)
      const refundComplete = await request(app, "PUT", `/api/sellers/returns/${rrId}/refund-complete`, {
        token: tokenFor(seller),
      });
      expect(refundComplete.status).toBe(200);
      rr = await ReturnRequest.findById(rrId);
      expect(rr.sellers[0].status).toBe("refunded");
      expect(rr.status).toBe("refunded");

      // Refund record flipped to success
      const refundRecAfter = await Refund.findOne({ returnRequest: rrId, seller: seller._id });
      expect(refundRecAfter.status).toBe("success");
      expect(refundRecAfter.method).toBe("cod");

      // COD reversal row created (idempotent — exactly one)
      const reversals = await CODCollection.find({ returnRequest: rrId, type: "reversal" });
      expect(reversals.length).toBe(1);
      expect(reversals[0].status).toBe("reversed");

      // 8. Seller completes return
      const complete = await request(app, "PUT", `/api/sellers/returns/${rrId}/complete`, { token: tokenFor(seller) });
      expect(complete.status).toBe(200);
      rr = await ReturnRequest.findById(rrId);
      expect(rr.sellers[0].status).toBe("completed");
      expect(rr.status).toBe("completed");

      // Audit log has at least: requested, approved, shipped, received, inspected_passed, refund_started, refunded, completed
      expect(rr.auditLog.length).toBeGreaterThanOrEqual(8);
    });
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Multi-seller: two sellers, two products in one order
// ─────────────────────────────────────────────────────────────────────────────
describe("Return workflow — multi-seller", () => {
  test("creates separate per-seller entries with correct refund amounts", async () => {
    await retryTest(async () => {
      const customer = await makeUser("customer");
      const sellerA = await makeUser("seller");
      const sellerB = await makeUser("seller");
      const productA = await makeSellerProduct(sellerA._id, "ProdA", 50);
      const productB = await makeSellerProduct(sellerB._id, "ProdB", 75);
      const order = await makeDeliveredOrder(customer, [
        { product: productA._id, name: "ProdA", image: "", quantity: 1, price: 50, sku: "A-1" },
        { product: productB._id, name: "ProdB", image: "", quantity: 2, price: 75, sku: "B-1" },
      ]);
      await makeCODRow(order, sellerA._id, 50);
      await makeCODRow(order, sellerB._id, 150);

      // Return 1×ProdA + 2×ProdB
      const init = await request(app, "POST", "/api/feedback/returns/initiate", {
        token: tokenFor(customer),
        body: {
          order: order._id,
          items: [
            { product: productA._id, quantity: 1, reason: "other" },
            { product: productB._id, quantity: 2, reason: "other" },
          ],
        },
      });
      expect(init.status).toBe(201);
      const rr = await ReturnRequest.findById(init.body.returnRequest._id);

      // Two seller entries
      expect(rr.sellers.length).toBe(2);
      const entryA = rr.sellers.find((e) => String(e.seller) === String(sellerA._id));
      const entryB = rr.sellers.find((e) => String(e.seller) === String(sellerB._id));
      expect(entryA).toBeDefined();
      expect(entryB).toBeDefined();
      expect(entryA.refundAmount).toBe(50);   // 50 × 1
      expect(entryB.refundAmount).toBe(150);  // 75 × 2
      // Doc-level total
      expect(rr.refundAmount).toBe(200);

      // Seller A approves their entry only
      const rrId = init.body.returnRequest._id;
      const approveA = await request(app, "PUT", `/api/sellers/returns/${rrId}/approve`, { token: tokenFor(sellerA) });
      expect(approveA.status).toBe(200);
      let rr2 = await ReturnRequest.findById(rrId);
      expect(rr2.sellers.find((e) => String(e.seller) === String(sellerA._id)).status).toBe("approved");
      // Seller B's entry is still "requested"
      expect(rr2.sellers.find((e) => String(e.seller) === String(sellerB._id)).status).toBe("requested");

      // Customer cannot ship until all entries are approved
      const shipEarly = await request(app, "POST", `/api/feedback/returns/${rrId}/ship`, {
        token: tokenFor(customer),
        body: { trackingNumber: "T-1" },
      });
      expect(shipEarly.status).toBe(409);
    });
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Duplicate actions: 409 on repeated state transitions
// ─────────────────────────────────────────────────────────────────────────────
describe("Return workflow — duplicate actions", () => {
  const setup = async () => {
    const customer = await makeUser("customer");
    const seller = await makeUser("seller");
    const product = await makeSellerProduct(seller._id, "P", 100);
    const order = await makeDeliveredOrder(customer, [
      { product: product._id, name: "P", image: "", quantity: 1, price: 100, sku: "X-1" },
    ]);
    await makeCODRow(order, seller._id, 100);
    const init = await request(app, "POST", "/api/feedback/returns/initiate", {
      token: tokenFor(customer),
      body: { order: order._id, items: [{ product: product._id, quantity: 1, reason: "other" }] },
    });
    expect(init.status).toBe(201);
    return { customer, seller, product, order, rrId: init.body.returnRequest._id };
  };

  test("cannot approve twice (second call → 409)", async () => {
    await retryTest(async () => {
      const { seller, rrId } = await setup();
      const r1 = await request(app, "PUT", `/api/sellers/returns/${rrId}/approve`, { token: tokenFor(seller) });
      expect(r1.status).toBe(200);
      const r2 = await request(app, "PUT", `/api/sellers/returns/${rrId}/approve`, { token: tokenFor(seller) });
      expect(r2.status).toBe(409);
    });
  });

  test("cannot mark received twice (second call → 409)", async () => {
    await retryTest(async () => {
      const { seller, rrId } = await setup();
      // Approve first
      await request(app, "PUT", `/api/sellers/returns/${rrId}/approve`, { token: tokenFor(seller) });
      // Ship
      const customer = await ReturnRequest.findById(rrId).populate("user");
      const custToken = tokenFor(await User.findById(customer.user));
      await request(app, "POST", `/api/feedback/returns/${rrId}/ship`, {
        token: custToken,
        body: { trackingNumber: "T-1" },
      });
      // First received
      const r1 = await request(app, "PUT", `/api/sellers/returns/${rrId}/received`, { token: tokenFor(seller) });
      expect(r1.status).toBe(200);
      // Second received → 409
      const r2 = await request(app, "PUT", `/api/sellers/returns/${rrId}/received`, { token: tokenFor(seller) });
      expect(r2.status).toBe(409);
    });
  });

  test("cannot refund-start twice (second call → 409, Refund record not duplicated)", async () => {
    await retryTest(async () => {
      const { customer, seller, rrId } = await setup();
      // Drive entry to inspection_passed
      await request(app, "PUT", `/api/sellers/returns/${rrId}/approve`, { token: tokenFor(seller) });
      await request(app, "POST", `/api/feedback/returns/${rrId}/ship`, {
        token: tokenFor(customer),
        body: { trackingNumber: "T-1" },
      });
      await request(app, "PUT", `/api/sellers/returns/${rrId}/received`, { token: tokenFor(seller) });
      await request(app, "PUT", `/api/sellers/returns/${rrId}/inspect`, {
        token: tokenFor(seller),
        body: { result: "passed", resale: false },
      });
      // First refund-start
      const r1 = await request(app, "PUT", `/api/sellers/returns/${rrId}/refund-start`, { token: tokenFor(seller) });
      expect(r1.status).toBe(200);
      // Second refund-start → 409 (entry already in refund_processing)
      const r2 = await request(app, "PUT", `/api/sellers/returns/${rrId}/refund-start`, { token: tokenFor(seller) });
      expect(r2.status).toBe(409);
      // Exactly one Refund record
      const refunds = await Refund.find({ returnRequest: rrId });
      expect(refunds.length).toBe(1);
    });
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Illegal transitions: status skips rejected with 409
// ─────────────────────────────────────────────────────────────────────────────
describe("Return workflow — illegal transitions", () => {
  const setup = async () => {
    const customer = await makeUser("customer");
    const seller = await makeUser("seller");
    const product = await makeSellerProduct(seller._id, "P", 100);
    const order = await makeDeliveredOrder(customer, [
      { product: product._id, name: "P", image: "", quantity: 1, price: 100, sku: "Y-1" },
    ]);
    await makeCODRow(order, seller._id, 100);
    const init = await request(app, "POST", "/api/feedback/returns/initiate", {
      token: tokenFor(customer),
      body: { order: order._id, items: [{ product: product._id, quantity: 1, reason: "other" }] },
    });
    expect(init.status).toBe(201);
    return { customer, seller, rrId: init.body.returnRequest._id };
  };

  test("cannot skip from requested → received (409)", async () => {
    await retryTest(async () => {
      const { seller, rrId } = await setup();
      const r = await request(app, "PUT", `/api/sellers/returns/${rrId}/received`, { token: tokenFor(seller) });
      expect(r.status).toBe(409);
    });
  });

  test("cannot skip from requested → refund-start (409)", async () => {
    await retryTest(async () => {
      const { seller, rrId } = await setup();
      const r = await request(app, "PUT", `/api/sellers/returns/${rrId}/refund-start`, { token: tokenFor(seller) });
      expect(r.status).toBe(409);
    });
  });

  test("cannot inspect from approved (409)", async () => {
    await retryTest(async () => {
      const { seller, rrId } = await setup();
      await request(app, "PUT", `/api/sellers/returns/${rrId}/approve`, { token: tokenFor(seller) });
      const r = await request(app, "PUT", `/api/sellers/returns/${rrId}/inspect`, {
        token: tokenFor(seller),
        body: { result: "passed" },
      });
      expect(r.status).toBe(409);
    });
  });

  test("cannot refund-complete from inspection_passed (must be in refund_processing) (409)", async () => {
    await retryTest(async () => {
      const { customer, seller, rrId } = await setup();
      await request(app, "PUT", `/api/sellers/returns/${rrId}/approve`, { token: tokenFor(seller) });
      await request(app, "POST", `/api/feedback/returns/${rrId}/ship`, {
        token: tokenFor(customer), body: { trackingNumber: "T-1" },
      });
      await request(app, "PUT", `/api/sellers/returns/${rrId}/received`, { token: tokenFor(seller) });
      await request(app, "PUT", `/api/sellers/returns/${rrId}/inspect`, {
        token: tokenFor(seller), body: { result: "passed", resale: false },
      });
      // Entry is in inspection_passed, not refund_processing
      const r = await request(app, "PUT", `/api/sellers/returns/${rrId}/refund-complete`, { token: tokenFor(seller) });
      expect(r.status).toBe(409);
    });
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Cross-seller access: seller B cannot act on seller A's return
// ─────────────────────────────────────────────────────────────────────────────
describe("Return workflow — cross-seller access", () => {
  test("seller B gets 403 when acting on seller A's return", async () => {
    await retryTest(async () => {
      const customer = await makeUser("customer");
      const sellerA = await makeUser("seller");
      const sellerB = await makeUser("seller");
      const productA = await makeSellerProduct(sellerA._id, "PA", 100);
      const order = await makeDeliveredOrder(customer, [
        { product: productA._id, name: "PA", image: "", quantity: 1, price: 100, sku: "Z-1" },
      ]);
      await makeCODRow(order, sellerA._id, 100);

      const init = await request(app, "POST", "/api/feedback/returns/initiate", {
        token: tokenFor(customer),
        body: { order: order._id, items: [{ product: productA._id, quantity: 1, reason: "other" }] },
      });
      expect(init.status).toBe(201);
      const rrId = init.body.returnRequest._id;

      // Seller B has no entry → 403
      const r = await request(app, "PUT", `/api/sellers/returns/${rrId}/approve`, { token: tokenFor(sellerB) });
      expect(r.status).toBe(403);
    });
  });

  test("customer B gets 403 when shipping customer A's return", async () => {
    await retryTest(async () => {
      const customerA = await makeUser("customer");
      const customerB = await makeUser("customer");
      const seller = await makeUser("seller");
      const product = await makeSellerProduct(seller._id, "P", 100);
      const order = await makeDeliveredOrder(customerA, [
        { product: product._id, name: "P", image: "", quantity: 1, price: 100, sku: "W-1" },
      ]);
      await makeCODRow(order, seller._id, 100);

      const init = await request(app, "POST", "/api/feedback/returns/initiate", {
        token: tokenFor(customerA),
        body: { order: order._id, items: [{ product: product._id, quantity: 1, reason: "other" }] },
      });
      const rrId = init.body.returnRequest._id;

      // Approve so ship is valid
      await request(app, "PUT", `/api/sellers/returns/${rrId}/approve`, { token: tokenFor(seller) });

      // Customer B tries to ship → 403
      const r = await request(app, "POST", `/api/feedback/returns/${rrId}/ship`, {
        token: tokenFor(customerB),
        body: { trackingNumber: "T-1" },
      });
      expect(r.status).toBe(403);
    });
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Customer cancel: allowed before approval, blocked after
// ─────────────────────────────────────────────────────────────────────────────
describe("Return workflow — customer cancel", () => {
  test("can cancel while in requested state", async () => {
    await retryTest(async () => {
      const customer = await makeUser("customer");
      const seller = await makeUser("seller");
      const product = await makeSellerProduct(seller._id, "P", 100);
      const order = await makeDeliveredOrder(customer, [
        { product: product._id, name: "P", image: "", quantity: 1, price: 100, sku: "C-1" },
      ]);
      const init = await request(app, "POST", "/api/feedback/returns/initiate", {
        token: tokenFor(customer),
        body: { order: order._id, items: [{ product: product._id, quantity: 1, reason: "other" }] },
      });
      const rrId = init.body.returnRequest._id;

      const cancel = await request(app, "DELETE", `/api/feedback/returns/${rrId}`, { token: tokenFor(customer) });
      expect(cancel.status).toBe(200);
      const rr = await ReturnRequest.findById(rrId);
      expect(rr.status).toBe("cancelled");
      expect(rr.sellers[0].status).toBe("cancelled");
    });
  });

  test("cannot cancel after approval (409)", async () => {
    await retryTest(async () => {
      const customer = await makeUser("customer");
      const seller = await makeUser("seller");
      const product = await makeSellerProduct(seller._id, "P", 100);
      const order = await makeDeliveredOrder(customer, [
        { product: product._id, name: "P", image: "", quantity: 1, price: 100, sku: "C-2" },
      ]);
      const init = await request(app, "POST", "/api/feedback/returns/initiate", {
        token: tokenFor(customer),
        body: { order: order._id, items: [{ product: product._id, quantity: 1, reason: "other" }] },
      });
      const rrId = init.body.returnRequest._id;
      await request(app, "PUT", `/api/sellers/returns/${rrId}/approve`, { token: tokenFor(seller) });

      const cancel = await request(app, "DELETE", `/api/feedback/returns/${rrId}`, { token: tokenFor(customer) });
      expect(cancel.status).toBe(409);
    });
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Partial return: quantity guard
// ─────────────────────────────────────────────────────────────────────────────
describe("Return workflow — partial return quantity guard", () => {
  test("cannot return more than remaining quantity (400)", async () => {
    await retryTest(async () => {
      const customer = await makeUser("customer");
      const seller = await makeUser("seller");
      const product = await makeSellerProduct(seller._id, "P", 100);
      const order = await makeDeliveredOrder(customer, [
        { product: product._id, name: "P", image: "", quantity: 3, price: 100, sku: "Q-1" },
      ]);

      // First return: 2 of 3
      const init1 = await request(app, "POST", "/api/feedback/returns/initiate", {
        token: tokenFor(customer),
        body: { order: order._id, items: [{ product: product._id, quantity: 2, reason: "other" }] },
      });
      expect(init1.status).toBe(201);

      // Second return: try 2 more (only 1 remaining)
      const init2 = await request(app, "POST", "/api/feedback/returns/initiate", {
        token: tokenFor(customer),
        body: { order: order._id, items: [{ product: product._id, quantity: 2, reason: "other" }] },
      });
      expect(init2.status).toBe(400);

      // Second return: 1 more (exactly remaining)
      const init3 = await request(app, "POST", "/api/feedback/returns/initiate", {
        token: tokenFor(customer),
        body: { order: order._id, items: [{ product: product._id, quantity: 1, reason: "other" }] },
      });
      expect(init3.status).toBe(201);
    });
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Restock-once guard: stock is restored exactly once even if inspect is re-run
// ─────────────────────────────────────────────────────────────────────────────
describe("Return workflow — restock-once guard", () => {
  test("stock is restored once even after repeated inspect calls", async () => {
    await retryTest(async () => {
      const customer = await makeUser("customer");
      const seller = await makeUser("seller");
      const product = await makeSellerProduct(seller._id, "P", 100);
      const order = await makeDeliveredOrder(customer, [
        { product: product._id, name: "P", image: "", quantity: 1, price: 100, sku: "R-1" },
      ]);
      await makeCODRow(order, seller._id, 100);

      const init = await request(app, "POST", "/api/feedback/returns/initiate", {
        token: tokenFor(customer),
        body: { order: order._id, items: [{ product: product._id, quantity: 1, reason: "other" }] },
      });
      const rrId = init.body.returnRequest._id;
      await request(app, "PUT", `/api/sellers/returns/${rrId}/approve`, { token: tokenFor(seller) });
      await request(app, "POST", `/api/feedback/returns/${rrId}/ship`, {
        token: tokenFor(customer), body: { trackingNumber: "T-1" },
      });
      await request(app, "PUT", `/api/sellers/returns/${rrId}/received`, { token: tokenFor(seller) });

      // First inspect: passed + resale → stock restored
      const r1 = await request(app, "PUT", `/api/sellers/returns/${rrId}/inspect`, {
        token: tokenFor(seller),
        body: { result: "passed", resale: true },
      });
      expect(r1.status).toBe(200);
      const afterFirst = await Product.findById(product._id);
      expect(afterFirst.stock).toBe(11); // 10 + 1

      // Second inspect call → 409 (already in inspection_passed)
      const r2 = await request(app, "PUT", `/api/sellers/returns/${rrId}/inspect`, {
        token: tokenFor(seller),
        body: { result: "passed", resale: true },
      });
      expect(r2.status).toBe(409);

      // Stock unchanged
      const afterSecond = await Product.findById(product._id);
      expect(afterSecond.stock).toBe(11);
    });
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Seller-action notifications: seller-driven return actions must not crash
// the seller inbox fan-out. Message.senderType only allows user/bot/admin,
// and the seller inbox only surfaces user/admin senders — so a seller acting
// on a multi-seller return has no supported fan-out and must not error.
// ─────────────────────────────────────────────────────────────────────────────
describe("Return workflow — seller action notifications", () => {
  test("seller approving a multi-seller return does not fail the seller notification fan-out", async () => {
    await retryTest(async () => {
      const customer = await makeUser("customer");
      const sellerA = await makeUser("seller");
      const sellerB = await makeUser("seller");
      const productA = await makeSellerProduct(sellerA._id, "ProdA", 50);
      const productB = await makeSellerProduct(sellerB._id, "ProdB", 75);
      const order = await makeDeliveredOrder(customer, [
        { product: productA._id, name: "ProdA", image: "", quantity: 1, price: 50, sku: "A-1" },
        { product: productB._id, name: "ProdB", image: "", quantity: 1, price: 75, sku: "B-1" },
      ]);

      // Catch swallowed notification failures across the whole flow.
      const errorSpy = jest.spyOn(logger, "error").mockImplementation(() => {});
      try {
        // Customer initiates a return covering both sellers' products
        const init = await request(app, "POST", "/api/feedback/returns/initiate", {
          token: tokenFor(customer),
          body: {
            order: order._id,
            items: [
              { product: productA._id, quantity: 1, reason: "other" },
              { product: productB._id, quantity: 1, reason: "other" },
            ],
          },
        });
        expect(init.status).toBe(201);
        const rrId = init.body.returnRequest._id;

        // Regression guard: customer-initiated fan-out still reaches seller B
        const buyerMsg = await Message.findOne({
          orderRef: order._id,
          returnRef: rrId,
          senderType: "user",
        });
        expect(buyerMsg).not.toBeNull();

        // Seller A approves their own entry (seller B's entry stays untouched)
        const approve = await request(app, "PUT", `/api/sellers/returns/${rrId}/approve`, {
          token: tokenFor(sellerA),
        });
        expect(approve.status).toBe(200);

        // The seller-action fan-out must not crash on an unsupported senderType
        const notifyFailures = errorSpy.mock.calls.filter(
          ([msg]) => String(msg).includes("Failed to notify sellers of return")
        );
        expect(notifyFailures).toHaveLength(0);
      } finally {
        errorSpy.mockRestore();
      }
    });
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Notification resilience: one seller's inbox message failing must not stop
// the other seller from being notified — the loop has to continue past a
// per-seller write error instead of aborting the whole fan-out.
// ─────────────────────────────────────────────────────────────────────────────
describe("Return workflow — seller notification resilience", () => {
  test("one seller's message failing does not stop the other seller being notified", async () => {
    await retryTest(async () => {
      const customer = await makeUser("customer");
      const sellerA = await makeUser("seller");
      const sellerB = await makeUser("seller");
      const productA = await makeSellerProduct(sellerA._id, "ProdA", 50);
      const productB = await makeSellerProduct(sellerB._id, "ProdB", 75);
      const order = await makeDeliveredOrder(customer, [
        { product: productA._id, name: "ProdA", image: "", quantity: 1, price: 50, sku: "A-1" },
        { product: productB._id, name: "ProdB", image: "", quantity: 1, price: 75, sku: "B-1" },
      ]);

      // Fail the FIRST seller inbox message; the second must still be saved.
      const originalCreate = Message.create.bind(Message);
      let firstSellerMsg = true;
      const createSpy = jest.spyOn(Message, "create").mockImplementation(async (doc) => {
        if (doc && doc.sellerRead === false && firstSellerMsg) {
          firstSellerMsg = false;
          throw new Error("simulated inbox write failure");
        }
        return originalCreate(doc);
      });

      try {
        const init = await request(app, "POST", "/api/feedback/returns/initiate", {
          token: tokenFor(customer),
          body: {
            order: order._id,
            items: [
              { product: productA._id, quantity: 1, reason: "other" },
              { product: productB._id, quantity: 1, reason: "other" },
            ],
          },
        });
        expect(init.status).toBe(201);
        const rrId = init.body.returnRequest._id;

        // The second seller's message survived the first seller's failure.
        const savedSellerMsgs = await Message.countDocuments({
          orderRef: order._id,
          returnRef: rrId,
          sellerRead: false,
        });
        expect(savedSellerMsgs).toBe(1);
      } finally {
        createSpy.mockRestore();
      }
    });
  });
});
