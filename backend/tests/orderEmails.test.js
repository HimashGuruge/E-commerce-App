import { describe, test, expect, beforeAll, beforeEach, afterAll, jest } from "@jest/globals";
import express from "express";
import jwt from "jsonwebtoken";

// The test-harness mongod can wedge mid-run on some Windows machines; the
// setup helper detects that and respawns a fresh instance (up to 3 per
// reset). Allow room for the recovery path so a single wedge doesn't
// cascade into hook timeouts.
jest.setTimeout(180_000);

// ---------------------------------------------------------------------------
// Mailer mock — MUST be registered before the routers/services are imported,
// because orderEmailService statically imports sendEmail. Captures every
// send and can simulate delivery failures on demand.
// ---------------------------------------------------------------------------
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

// Import the test harness only AFTER the mailer mock is registered. setup.js
// statically imports orderRouter (→ orderController → orderEmailService →
// mailer), so a static import here would be hoisted above the mock and load
// the REAL mailer, silently bypassing it. A dynamic import keeps the mock in
// charge of every sendEmail the controllers trigger.
const {
  connectDb,
  disconnectDb,
  resetCollections,
  startServer,
  stopServer,
  request,
  makeUser,
  makeProduct,
  makeOrder,
  retryTest,
  JWT_SECRET,
} = await import("./helpers/setup.js");

// paymentController constructs `new Stripe(process.env.STRIPE_SECRET_KEY)` at
// module load — pin a dummy key so importing the payment router doesn't throw.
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
      throw new Error(
        `Timed out after ${timeoutMs}ms waiting for ${count} email(s); got ${emailCalls.length}`
      );
    }
    await new Promise((r) => setTimeout(r, 50));
  }
};

// No-email assertion: give fire-and-forget sends a fair chance to land.
const noEmailAfter = async (ms = 300) => {
  await new Promise((r) => setTimeout(r, ms));
  expect(emailCalls.length).toBe(0);
};

const makeSeller = async () => {
  const u = await makeUser("seller");
  await Seller.create({
    user: u._id,
    shopName: "Shop",
    ownerName: "Owner",
    ownerPhone: "0771234567",
  });
  return u;
};

let app;

beforeAll(async () => {
  app = express();
  app.use(express.json());
  app.use("/api/payment", paymentRouter);
  app.use("/api/orders", orderRouter);
  app.use("/api/sellers", sellersRouter);
  // Mirror the production error middleware so thrown controller errors
  // (with res.status already set) come back as JSON.
  app.use((err, req, res, next) => {
    const status = res.statusCode >= 400 ? res.statusCode : err.status || 500;
    res.status(status).json({ success: false, error: err.message || "Internal Server Error" });
  });
  await connectDb();
  await startServer(app);
});

afterAll(async () => {
  await stopServer(app);
  await disconnectDb();
});

beforeEach(async () => {
  await resetCollections();
  // SiteConfig/Seller are not covered by resetCollections.
  await Seller.deleteMany({});
  await SiteConfig.deleteMany({});
  emailCalls.length = 0;
  failNext = false;
});

// ---------------------------------------------------------------------------
describe("orderEmailService (unit)", () => {
  test("statusToEvent maps status transitions and ignores pending/failed", () => {
    expect(statusToEvent("processing")).toBe("processing");
    expect(statusToEvent("shipped")).toBe("shipped");
    expect(statusToEvent("delivered")).toBe("delivered");
    expect(statusToEvent("cancelled")).toBe("cancelled");
    expect(statusToEvent("pending")).toBeNull();
    expect(statusToEvent("failed")).toBeNull();
    expect(statusToEvent(undefined)).toBeNull();
  });

  test("sendOrderEmail rejects an unknown event", async () => {
    await retryTest(async () => {
      const buyer = await makeUser("customer");
      const product = await makeProduct("Gadget");
      const order = await makeOrder(buyer, [product], "pending");
      await expect(sendOrderEmail(order, "bogus")).rejects.toThrow(
        /Unknown order email event/
      );
    });
  });

  test("resolves the buyer from a bare ObjectId and uses the SiteConfig brand", async () => {
    await retryTest(async () => {
      await SiteConfig.create({ brandName: "TestBrand" });
      const buyer = await makeUser("customer");
      const product = await makeProduct("Gadget");
      const order = await makeOrder(buyer, [product], "pending");

      await sendOrderEmail(order, "confirmed");

      expect(emailCalls.length).toBe(1);
      expect(emailCalls[0].to).toBe(buyer.email);
      expect(emailCalls[0].subject).toContain("Order #");
      expect(emailCalls[0].subject).toContain("confirmed");
      expect(emailCalls[0].html).toContain("TestBrand");
    });
  });

  test("shipped email includes tracking number, courier, item and total", async () => {
    await retryTest(async () => {
      const buyer = await makeUser("customer");
      const product = await makeProduct("Gadget");
      const order = await makeOrder(buyer, [product], "shipped");
      order.trackingNumber = "DOMEX123";
      order.courier = "Domex";
      order.shippingCost = 330;
      order.totalPrice = 430;
      await order.save();

      await sendOrderEmail(order, "shipped");

      expect(emailCalls.length).toBe(1);
      expect(emailCalls[0].html).toContain("DOMEX123");
      expect(emailCalls[0].html).toContain("Domex");
      expect(emailCalls[0].html).toContain("Gadget");
      expect(emailCalls[0].html).toContain("Rs. 430");
    });
  });
});

// ---------------------------------------------------------------------------
describe("COD checkout -> confirmation email", () => {
  const codBody = (product) => ({
    items: [{ productId: String(product._id), quantity: 1 }],
    shippingAddress: { fullName: "N", address: "A", city: "C", phone: "0771234567" },
  });

  test("placing a COD order sends one confirmation email", async () => {
    await retryTest(async () => {
      const buyer = await makeUser("customer");
      const product = await makeProduct("Gadget");

      const r = await request(app, "POST", "/api/payment/cod", {
        token: tokenFor(buyer),
        body: codBody(product),
      });
      expect(r.status).toBe(201);
      expect(r.body.success).toBe(true);

      await waitForEmails(1);
      expect(emailCalls[0].to).toBe(buyer.email);
      expect(emailCalls[0].subject).toMatch(/confirmed/i);
      expect(emailCalls[0].html).toContain("Gadget");
    });
  });

  test("an SMTP failure never breaks the COD order", async () => {
    await retryTest(async () => {
      const buyer = await makeUser("customer");
      const product = await makeProduct("Gadget");
      failNext = true;

      const r = await request(app, "POST", "/api/payment/cod", {
        token: tokenFor(buyer),
        body: codBody(product),
      });
      expect(r.status).toBe(201);
      expect(r.body.success).toBe(true);
      expect(await Order.countDocuments({ user: buyer._id })).toBe(1);

      await waitForEmails(1); // the send was attempted
    });
  });
});

// ---------------------------------------------------------------------------
describe("admin status updates -> one email per transition", () => {
  const updateStatus = (order, body, admin) =>
    request(app, "PUT", `/api/orders/admin/update-order-status/${order._id}`, {
      token: tokenFor(admin),
      body,
    });

  test("pending -> processing emails 'Order Being Prepared'", async () => {
    await retryTest(async () => {
      const admin = await makeUser("admin");
      const buyer = await makeUser("customer");
      const product = await makeProduct("Gadget");
      const order = await makeOrder(buyer, [product], "pending");

      const r = await updateStatus(order, { status: "processing" }, admin);
      expect(r.status).toBe(200);

      await waitForEmails(1);
      expect(emailCalls[0].to).toBe(buyer.email);
      expect(emailCalls[0].html).toContain("Order Being Prepared");
    });
  });

  test("shipped email includes the tracking number", async () => {
    await retryTest(async () => {
      const admin = await makeUser("admin");
      const buyer = await makeUser("customer");
      const product = await makeProduct("Gadget");
      const order = await makeOrder(buyer, [product], "processing");

      const r = await updateStatus(
        order,
        { status: "shipped", trackingNumber: "DOMEX123", courier: "Domex" },
        admin
      );
      expect(r.status).toBe(200);

      await waitForEmails(1);
      expect(emailCalls[0].html).toContain("DOMEX123");
      expect(emailCalls[0].html).toContain("On The Way");
    });
  });

  test("delivered and cancelled each send their own email", async () => {
    await retryTest(async () => {
      const admin = await makeUser("admin");
      const buyer = await makeUser("customer");
      const product = await makeProduct("Gadget");
      const order = await makeOrder(buyer, [product], "shipped");

      const r1 = await updateStatus(order, { status: "delivered" }, admin);
      expect(r1.status).toBe(200);
      await waitForEmails(1);
      expect(emailCalls[0].html).toContain("Order Delivered");

      emailCalls.length = 0;
      const r2 = await updateStatus(order, { status: "cancelled" }, admin);
      expect(r2.status).toBe(200);
      await waitForEmails(1);
      expect(emailCalls[0].html).toContain("Order Cancelled");
    });
  });

  test("no email when the status does not change or is pending/failed", async () => {
    await retryTest(async () => {
      const admin = await makeUser("admin");
      const buyer = await makeUser("customer");
      const product = await makeProduct("Gadget");

      // pending -> pending: no transition
      const order1 = await makeOrder(buyer, [product], "pending");
      const r1 = await updateStatus(order1, { status: "pending" }, admin);
      expect(r1.status).toBe(200);
      await noEmailAfter();

      // processing -> pending: pending is not an email event
      const order2 = await makeOrder(buyer, [product], "processing");
      const r2 = await updateStatus(order2, { status: "pending" }, admin);
      expect(r2.status).toBe(200);
      await noEmailAfter();

      expect(emailCalls.length).toBe(0);
    });
  });

  test("an SMTP failure never breaks the admin status update", async () => {
    await retryTest(async () => {
      const admin = await makeUser("admin");
      const buyer = await makeUser("customer");
      const product = await makeProduct("Gadget");
      const order = await makeOrder(buyer, [product], "pending");
      failNext = true;

      const r = await updateStatus(order, { status: "processing" }, admin);
      expect(r.status).toBe(200);

      const reloaded = await Order.findById(order._id);
      expect(reloaded.orderStatus).toBe("processing");
      await waitForEmails(1);
    });
  });
});

// ---------------------------------------------------------------------------
describe("seller status update -> email", () => {
  test("seller moving pending -> processing emails the buyer", async () => {
    await retryTest(async () => {
      const seller = await makeSeller();
      const buyer = await makeUser("customer");
      const product = await makeProduct("Gadget");
      product.seller = seller._id;
      await product.save();
      const order = await makeOrder(buyer, [product], "pending");

      const r = await request(app, "PUT", `/api/sellers/orders/${order._id}/status`, {
        token: tokenFor(seller),
        body: { status: "processing" },
      });
      expect(r.status).toBe(200);

      await waitForEmails(1);
      expect(emailCalls[0].to).toBe(buyer.email);
      expect(emailCalls[0].html).toContain("Order Being Prepared");
    });
  });
});

// ---------------------------------------------------------------------------
describe("cancellation -> email", () => {
  test("buyer cancelling a recent order gets a cancelled email", async () => {
    await retryTest(async () => {
      const buyer = await makeUser("customer");
      const product = await makeProduct("Gadget");
      const order = await makeOrder(buyer, [product], "processing");

      const r = await request(app, "PUT", `/api/orders/${order._id}/cancel`, {
        token: tokenFor(buyer),
        body: {},
      });
      expect(r.status).toBe(200);

      await waitForEmails(1);
      expect(emailCalls[0].to).toBe(buyer.email);
      expect(emailCalls[0].html).toContain("Order Cancelled");
    });
  });
});