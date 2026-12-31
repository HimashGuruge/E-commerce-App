import { describe, test, expect, beforeEach, afterAll, jest } from "@jest/globals";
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
import Product from "../models/Product.js";
import Seller from "../models/Seller.js";
import productsRouter from "../routes/productsRouter.js";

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
  return { user, seller };
};

const productBody = (overrides = {}) => ({
  name: `Widget ${Date.now()}`,
  description: "d",
  price: 1000,
  category: "test",
  stock: 5,
  ...overrides,
});

beforeAll(async () => {
  app = express();
  app.use(express.json());
  app.use("/api/products", productsRouter);
  app.use((err, req, res, next) => {
    const status = res.statusCode >= 400 ? res.statusCode : err.status || 500;
    res.status(status).json({ success: false, error: err.message });
  });
  await startServer(app);
  await connectDb();
});

beforeEach(async () => {
  await resetCollections();
  await Seller.deleteMany({});
});

afterAll(async () => {
  await stopServer(app);
  await disconnectDb();
});

describe("pricing governance: originalPrice >= price", () => {
  test("creating a product with originalPrice below price is rejected (400)", async () => {
    await retryTest(async () => {
      const { user } = await makeSellerUser();
      const body = productBody({ price: 1000, originalPrice: 900 });

      const r = await request(app, "POST", "/api/products", {
        token: tokenFor(user),
        body,
      });
      expect(r.status).toBe(400);
      expect(r.body.error).toMatch(/originalPrice/);

      const stored = await Product.findOne({ name: body.name });
      expect(stored).toBeNull();
    });
  });

  test("creating a product with originalPrice equal to or above price succeeds", async () => {
    await retryTest(async () => {
      const { user } = await makeSellerUser();

      const equal = await request(app, "POST", "/api/products", {
        token: tokenFor(user),
        body: productBody({ price: 1000, originalPrice: 1000 }),
      });
      expect(equal.status).toBe(201);

      const above = await request(app, "POST", "/api/products", {
        token: tokenFor(user),
        body: productBody({ price: 1000, originalPrice: 1500 }),
      });
      expect(above.status).toBe(201);
    });
  });

  test("creating a product without originalPrice keeps working (backward compat)", async () => {
    await retryTest(async () => {
      const { user } = await makeSellerUser();

      const r = await request(app, "POST", "/api/products", {
        token: tokenFor(user),
        body: productBody({ price: 1000 }),
      });
      expect(r.status).toBe(201);
      expect(r.body.product.originalPrice).toBeFalsy();
    });
  });

  test("a non-numeric originalPrice is rejected (400)", async () => {
    await retryTest(async () => {
      const { user } = await makeSellerUser();

      const r = await request(app, "POST", "/api/products", {
        token: tokenFor(user),
        body: productBody({ price: 1000, originalPrice: "abc" }),
      });
      expect(r.status).toBe(400);
    });
  });

  test("updating a product cannot set originalPrice below the (new or stored) price", async () => {
    await retryTest(async () => {
      const { user } = await makeSellerUser();
      const created = await request(app, "POST", "/api/products", {
        token: tokenFor(user),
        body: productBody({ price: 1000, originalPrice: 1500 }),
      });
      expect(created.status).toBe(201);
      const id = created.body.product._id || created.body.product.id;

      // originalPrice below the stored price.
      const bad = await request(app, "PATCH", `/api/products/${id}`, {
        token: tokenFor(user),
        body: { originalPrice: 800 },
      });
      expect(bad.status).toBe(400);

      // Raising the price above the stored originalPrice is also rejected.
      const bad2 = await request(app, "PATCH", `/api/products/${id}`, {
        token: tokenFor(user),
        body: { price: 2000 },
      });
      expect(bad2.status).toBe(400);

      // A valid combination still works.
      const ok = await request(app, "PATCH", `/api/products/${id}`, {
        token: tokenFor(user),
        body: { price: 1200, originalPrice: 1500 },
      });
      expect(ok.status).toBe(200);
    });
  });

  test("an admin update that keeps originalPrice >= price is accepted", async () => {
    await retryTest(async () => {
      const admin = await makeUser("admin");
      const created = await request(app, "POST", "/api/products", {
        token: tokenFor(admin),
        body: productBody({ price: 500 }),
      });
      expect(created.status).toBe(201);
      const id = created.body.product._id || created.body.product.id;

      const r = await request(app, "PATCH", `/api/products/${id}`, {
        token: tokenFor(admin),
        body: { originalPrice: 700, price: 600 },
      });
      expect(r.status).toBe(200);
    });
  });
});

describe("pending-approvals queue: server-side commission estimates", () => {
  test("each pending product carries the seller rate and commission/net estimates", async () => {
    await retryTest(async () => {
      const admin = await makeUser("admin");
      const { user } = await makeSellerUser(10, "deduct");

      const created = await request(app, "POST", "/api/products", {
        token: tokenFor(user),
        body: productBody({ price: 1000 }),
      });
      expect(created.status).toBe(201);

      const r = await request(app, "GET", "/api/products/admin/pending-approvals", {
        token: tokenFor(admin),
      });
      expect(r.status).toBe(200);
      const row = r.body.products.find((p) => p.productId === String(created.body.product._id || created.body.product.id));
      expect(row).toBeTruthy();
      expect(row.commissionRate).toBe(10);
      expect(row.commissionMode).toBe("deduct");
      expect(row.estimatedCommission).toBe(100);
      expect(row.estimatedNet).toBe(900);
    });
  });

  test("estimates are computed for seller_pays sellers too (mode is exposed)", async () => {
    await retryTest(async () => {
      const admin = await makeUser("admin");
      const { user } = await makeSellerUser(25, "seller_pays");

      const created = await request(app, "POST", "/api/products", {
        token: tokenFor(user),
        body: productBody({ price: 2000 }),
      });
      expect(created.status).toBe(201);

      const r = await request(app, "GET", "/api/products/admin/pending-approvals", {
        token: tokenFor(admin),
      });
      expect(r.status).toBe(200);
      const row = r.body.products.find((p) => p.productId === String(created.body.product._id || created.body.product.id));
      expect(row.commissionMode).toBe("seller_pays");
      expect(row.estimatedCommission).toBe(500);
      expect(row.estimatedNet).toBe(1500);
    });
  });

  test("a seller with no rate set gets a 0% estimate, not an error", async () => {
    await retryTest(async () => {
      const admin = await makeUser("admin");
      const { user } = await makeSellerUser(0, "deduct");

      const created = await request(app, "POST", "/api/products", {
        token: tokenFor(user),
        body: productBody({ price: 800 }),
      });
      expect(created.status).toBe(201);

      const r = await request(app, "GET", "/api/products/admin/pending-approvals", {
        token: tokenFor(admin),
      });
      expect(r.status).toBe(200);
      const row = r.body.products.find((p) => p.productId === String(created.body.product._id || created.body.product.id));
      expect(row.commissionRate).toBe(0);
      expect(row.estimatedCommission).toBe(0);
      expect(row.estimatedNet).toBe(800);
    });
  });
});