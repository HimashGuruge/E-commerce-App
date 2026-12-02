import { describe, it, expect, beforeAll, beforeEach, afterAll, jest } from "@jest/globals";
import jwt from "jsonwebtoken";

// The test-harness mongod can wedge mid-run on some Windows machines; the
// setup helper detects that and respawns a fresh instance (up to 3 per
// reset). Allow room for the recovery path so a single wedge doesn't
// cascade into hook timeouts.
jest.setTimeout(180_000);

import User from "../models/User.js";

import {
  connectDb,
  disconnectDb,
  resetCollections,
  buildApp,
  startServer,
  stopServer,
  request,
  retryTest,
} from "./helpers/setup.js";

// Router is imported here (not statically) so the test app owns its wiring;
// the controller's own imports are unaffected by this ordering.
import setupRouter from "../routes/setupRouter.js";

let app = null;

beforeAll(async () => {
  await connectDb();
  app = buildTestApp();
  await startServer(app);
});

beforeEach(async () => {
  await resetCollections();
});

afterAll(async () => {
  if (app) await stopServer(app);
  await disconnectDb();
});

function buildTestApp() {
  const a = buildApp();
  a.use("/api/setup", setupRouter);
  // Mirror server.js's JSON error handler (status set by the controller wins).
  a.use((err, _req, res, _next) => {
    const status = res.statusCode >= 400 ? res.statusCode : err.status || 500;
    res.status(status).json({ success: false, error: err.message });
  });
  return a;
}

const randomEmail = (label) => `${label}${Date.now()}${Math.random().toString(16).slice(2)}@example.com`;

async function makeAdmin(overrides = {}) {
  return User.create({
    name: "Existing Admin",
    email: randomEmail("existing"),
    password: "password123",
    role: "admin",
    ...overrides,
  });
}

const STATUS = "/api/setup/status";
const POST_ADMIN = "/api/setup/admin";

describe("GET /api/setup/status", () => {
  it("reports setupRequired when no admin exists", async () => {
    await retryTest(async () => {
      const res = await request(app, "get", STATUS);
      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.setupRequired).toBe(true);
    });
  });

  it("reports setupRequired false once an admin exists", async () => {
    await retryTest(async () => {
      await makeAdmin();
      const res = await request(app, "get", STATUS);
      expect(res.status).toBe(200);
      expect(res.body.setupRequired).toBe(false);
    });
  });
});

describe("POST /api/setup/admin", () => {
  it("creates the first admin account and closes setup afterwards", async () => {
    await retryTest(async () => {
      const email = randomEmail("first");
      const res = await request(app, "post", POST_ADMIN, {
        body: { name: "First Admin", email, password: "password123" },
      });
      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.role).toBe("admin");
      expect(typeof res.body.token).toBe("string");

      const decoded = jwt.decode(res.body.token);
      expect(decoded.role).toBe("admin");

      const created = await User.findOne({ email });
      expect(created).not.toBeNull();
      expect(created.role).toBe("admin");
      expect(created.isMainAdmin).toBe(true);

      // Once an admin exists, setup is closed.
      const afterRes = await request(app, "get", STATUS);
      expect(afterRes.body.setupRequired).toBe(false);
    });
  });

  it("normalizes the email to lowercase", async () => {
    await retryTest(async () => {
      const local = `setup${Date.now()}${Math.random().toString(16).slice(2)}`;
      const res = await request(app, "post", POST_ADMIN, {
        body: { name: "First Admin", email: `  ${local}@EXAMPLE.COM  `, password: "password123" },
      });
      expect(res.status).toBe(200);

      const created = await User.findOne({ email: `${local}@example.com` });
      expect(created).not.toBeNull();
      expect(created.email).toBe(`${local}@example.com`);
    });
  });

  it("accepts a matching confirmPassword", async () => {
    await retryTest(async () => {
      const res = await request(app, "post", POST_ADMIN, {
        body: { name: "First Admin", email: randomEmail("confirm"), password: "password123", confirmPassword: "password123" },
      });
      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
    });
  });

  it("rejects a missing name", async () => {
    await retryTest(async () => {
      const res = await request(app, "post", POST_ADMIN, {
        body: { email: randomEmail("noname"), password: "password123" },
      });
      expect(res.status).toBe(400);
      expect(res.body.success).toBe(false);
    });
  });

  it("rejects an invalid email", async () => {
    await retryTest(async () => {
      const res = await request(app, "post", POST_ADMIN, {
        body: { name: "Admin", email: "not-an-email", password: "password123" },
      });
      expect(res.status).toBe(400);
      expect(res.body.success).toBe(false);
    });
  });

  it("rejects a password shorter than 8 characters", async () => {
    await retryTest(async () => {
      const res = await request(app, "post", POST_ADMIN, {
        body: { name: "Admin", email: randomEmail("weak"), password: "short1" },
      });
      expect(res.status).toBe(400);
      expect(res.body.success).toBe(false);
    });
  });

  it("rejects mismatched passwords", async () => {
    await retryTest(async () => {
      const res = await request(app, "post", POST_ADMIN, {
        body: { name: "Admin", email: randomEmail("mismatch"), password: "password123", confirmPassword: "password124" },
      });
      expect(res.status).toBe(400);
      expect(res.body.success).toBe(false);
    });
  });

  it("rejects a duplicate email", async () => {
    await retryTest(async () => {
      const email = randomEmail("dup");
      await User.create({ name: "Existing User", email, password: "password123", role: "customer" });
      const res = await request(app, "post", POST_ADMIN, {
        body: { name: "First Admin", email, password: "password123" },
      });
      expect(res.status).toBe(400);
      expect(res.body.success).toBe(false);
    });
  });

  it("rejects creation once an admin already exists", async () => {
    await retryTest(async () => {
      await makeAdmin();
      const res = await request(app, "post", POST_ADMIN, {
        body: { name: "Second Admin", email: randomEmail("second"), password: "password123" },
      });
      expect(res.status).toBe(403);
      expect(res.body.success).toBe(false);
      const admins = await User.countDocuments({ role: "admin" });
      expect(admins).toBe(1);
    });
  });
});
