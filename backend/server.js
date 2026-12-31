import express from "express";
import dotenv from "dotenv";
import { createServer } from "http";
import { initSocket } from "./services/socketService.js";
import cors from "cors";
import helmet from "helmet";
import rateLimit from "express-rate-limit";
import compression from "compression";
import connectDB from "./config/db.js";
import { rateLimitConfig } from "./config/env.js";
import logger from "./utils/logger.js";

import userRouter from "./routes/usersRouter.js";
import productRouter from "./routes/productsRouter.js";
import categoryRouter from "./routes/categoryRouter.js";
import orderRouter from "./routes/orderRouter.js";
import paymentRouter from "./routes/paymentRouter.js";
import addressRouter from "./routes/addressRouter.js";
import feedbackRouter from "./routes/feedbackRouter.js";
import messageRouter from "./routes/messageRouter.js";
import notificationRouter from "./routes/notificationRouter.js";
import adRouter from "./routes/adRouter.js";
import serviceRouter from "./routes/serviceRouter.js";
import adminRouter from "./routes/adminRouter.js";
import trendingRouter from "./routes/trendingRouter.js";
import flashSaleRouter from "./routes/flashSaleRouter.js";
import featureRouter from "./routes/featureRouter.js";
import announcementRouter from "./routes/announcementRouter.js";
import settingsRouter from "./routes/settingsRouter.js";
import sellersRouter from "./routes/sellersRouter.js";
import questionRouter from "./routes/questionRouter.js";
import sliderRouter from "./routes/sliderRouter.js";
import uploadRouter from "./routes/uploadRouter.js";
import couponRouter from "./routes/couponRouter.js";
import setupRouter from "./routes/setupRouter.js";
import { handleStripeWebhook } from "./controller/paymentController.js";
import { startTrackingCron, stopTrackingCron } from "./services/trackingService.js";
import { startPayoutCron, stopPayoutCron, dropLegacyReversalIndex } from "./services/payoutService.js";
import { startRefundReconciliationCron, stopRefundReconciliationCron } from "./services/refundReconciliationService.js";
import mongoose from "mongoose";
import Address from "./models/Address.js";
import CODCollection from "./models/CODCollection.js";

// One-shot migration: old Address docs used fullName/address/state/zip.
// The Address model now stores name/addressLine1/addressLine2/city/province
// (the fields the frontend sends). Rewrites legacy docs and drops old fields.
const migrateAddressFields = async () => {
  const legacy = await Address.find({
    $or: [{ fullName: { $exists: true, $ne: null } }, { address: { $exists: true, $ne: null } }],
  });
  if (legacy.length === 0) return;
  await Promise.all(
    legacy.map((a) =>
      Address.updateOne(
        { _id: a._id },
        {
          $set: {
            name: a.name || a.fullName || "",
            addressLine1: a.addressLine1 || a.address || "",
          },
          $unset: { fullName: 1, address: 1, state: 1, zip: 1 },
        }
      )
    )
  );
  logger.info(`Address migration: updated ${legacy.length} legacy document(s)`);
};

// One-shot migration: the CODCollection collection-uniqueness index changed
// from {order, type} to {order, seller, type} so a multi-seller order can hold
// one collection row per seller. Mongoose autoIndex creates the NEW index but
// never drops the OLD one, and the old unique index would still block the
// second seller's row. Drop it once so the new index is the only guard.
// Idempotent: a missing index (fresh db / already migrated) is a no-op.
const migrateCodCollectionIndex = async () => {
  try {
    await CODCollection.dropIndex("order_1_type_1");
    logger.info("CODCollection migration: dropped legacy order_1_type_1 index");
  } catch (err) {
    // code 27 / IndexNotFound = the index is already gone — nothing to do.
    if (err?.code !== 27 && err?.codeName !== "IndexNotFound") {
      throw err;
    }
  }
};

dotenv.config();

// Fail fast if required environment variables are missing
const missingEnv = ["MONGO_URI", "JWT_SECRET"].filter((k) => !process.env[k]);
if (missingEnv.length > 0) {
  logger.error(`Missing required env vars: ${missingEnv.join(", ")}. Check backend/.env`);
  process.exit(1);
}

// Warn (not exit) about optional integrations so degraded features are obvious.
const optionalEnv = [
  "GOOGLE_CLIENT_ID",
  "GOOGLE_CLIENT_SECRET",
  "BACKEND_URL",
  "FRONTEND_URL",
  "STRIPE_SECRET_KEY",
  "SUPABASE_URL",
  "SUPABASE_SERVICE_KEY",
  "EMAIL_USER",
].filter((k) => !process.env[k]);
if (optionalEnv.length > 0) {
  logger.warn(`Optional env vars not set — related features degraded: ${optionalEnv.join(", ")}`);
}

connectDB().then(() => {
  migrateAddressFields().catch((e) => logger.error("Address migration failed:", e));
  migrateCodCollectionIndex().catch((e) => logger.error("CODCollection index migration failed:", e));
  // H1: the reversal uniqueness index changed from {returnRequest, type} to
  // {returnRequest, seller, type} so a multi-seller return can hold one
  // reversal per seller. Drop the legacy index once (idempotent no-op when
  // already gone).
  dropLegacyReversalIndex().catch((e) => logger.error("Reversal index migration failed:", e));
});
startTrackingCron();
startPayoutCron();
startRefundReconciliationCron();

const app = express();
const server = createServer(app);
let PORT = process.env.PORT || 4000;

// Socket.IO real-time events (chat, notifications, order status)
const socketIo = initSocket(server);

// --- Graceful shutdown & crash handling -------------------------------------

process.on("unhandledRejection", (reason) => {
  logger.error("Unhandled promise rejection:", reason);
});

process.on("uncaughtException", (err) => {
  logger.error("Uncaught exception:", err);
  process.exit(1);
});

const shutdown = async (signal) => {
  logger.warn(`${signal} received — starting graceful shutdown`);
  stopTrackingCron();
  stopPayoutCron();
  stopRefundReconciliationCron();
  try {
    if (socketIo) {
      socketIo.disconnectSockets?.();
      socketIo.close();
    }
  } catch {}
  // Stop accepting new connections; let in-flight requests finish
  await new Promise((resolve) => server.close(resolve));
  try {
    await mongoose.connection.close();
  } catch {}
  logger.info("Shutdown complete — bye");
  process.exit(0);
};

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));

// Simple port check - try current port, then fallback to +1
server.listen(PORT, (err) => {
  if (err && err.code === 'EADDRINUSE') {
    const fallbackPort = PORT + 1;
    logger.warn(`Port ${PORT} in use, falling back to ${fallbackPort}`);
    server.listen(fallbackPort, () => logger.info(`Server running on port ${fallbackPort}`));
  } else {
    logger.info(`Server running on port ${PORT}`);
  }
});


// REST API — CORS restricted to the frontend origin
app.use(cors({
  origin: process.env.FRONTEND_URL || "http://localhost:3001",
}));

// Security headers
app.use(helmet({
  crossOriginResourcePolicy: { policy: "cross-origin" },
  contentSecurityPolicy: false,
}));

// Rate limiting — skipped entirely outside production so dev/test traffic
// (rapid uploads, polling, retries) never hits the in-memory budget.
const skipWhenNotProd = (req) => process.env.NODE_ENV !== "production";
const authLimiter = rateLimit({
  windowMs: rateLimitConfig.loginWindowMin * 60 * 1000,
  max: rateLimitConfig.loginMax,
  skip: skipWhenNotProd,
  message: { success: false, error: "Too many requests, please try again later" },
  standardHeaders: true,
  legacyHeaders: false,
});
app.use("/api/users/login", authLimiter);
app.use("/api/users/google/exchange", authLimiter);
app.use("/api/setup/admin", authLimiter);
app.use("/api/messages/sendmessage", rateLimit({
  windowMs: 60 * 1000,
  max: 30,
  skip: skipWhenNotProd,
  message: { success: false, error: "Too many messages, please slow down" },
}));

// Global safety net for all other API routes
// 2K/15min sits well above real client polling load (~60-120 req/min across
// Navbar/Footer/ChatBot/Admin panels) yet still stops runaway loops. The
// dedicated auth + chat-send limiters above stay stricter.
app.use("/api", rateLimit({
  windowMs: rateLimitConfig.apiWindowMin * 60 * 1000,
  max: rateLimitConfig.apiMax,
  skip: skipWhenNotProd,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, error: "Too many requests, please try again later" },
}));

// Stripe webhook needs raw body - must be before express.json()
app.post("/api/payment/webhook", express.raw({ type: "application/json" }), handleStripeWebhook);

app.use(express.json({ limit: "2mb" }));
app.use(express.urlencoded({ extended: true, limit: "2mb" }));
app.use(compression());

// Light request logging (method, path, status, duration)
app.use((req, res, next) => {
  const start = Date.now();
  res.on("finish", () => {
    logger.info(`${req.method} ${req.originalUrl} ${res.statusCode} ${Date.now() - start}ms`);
  });
  next();
});

app.get("/health", (req, res) => {
  res.json({
    status: mongoose.connection.readyState === 1 ? "healthy" : "unhealthy",
    db: mongoose.connection.readyState === 1 ? "connected" : "disconnected",
    uptime: process.uptime(),
  });
});

app.use("/api/users", userRouter);
app.use("/api/products", productRouter);
app.use("/api/categories", categoryRouter);
app.use("/api/orders", orderRouter);
app.use("/api/payment", paymentRouter);
app.use("/api/addresses", addressRouter);
app.use("/api/feedback", feedbackRouter);
app.use("/api/messages", messageRouter);
app.use("/api/notifications", notificationRouter);
app.use("/api/ads", adRouter);
app.use("/api/services", serviceRouter);
app.use("/api/admin", adminRouter);
app.use("/api/trending", trendingRouter);
app.use("/api/flashsale", flashSaleRouter);
app.use("/api/features", featureRouter);
app.use("/api/announcements", announcementRouter);
app.use("/api/settings", settingsRouter);
app.use("/api/sellers", sellersRouter);
app.use("/api/questions", questionRouter);
app.use("/api/slider", sliderRouter);
app.use("/api/upload", uploadRouter);
app.use("/api/coupons", couponRouter);
app.use("/api/setup", setupRouter);

app.use((err, req, res, next) => {
  // Controllers set res.status(...) before throwing, so that code wins over err.status
  const status = res.statusCode >= 400 ? res.statusCode : err.status || 500;
  logger.error(err.stack);
  res.status(status).json({
    success: false,
    error: err.message || "Internal Server Error",
  });
});
