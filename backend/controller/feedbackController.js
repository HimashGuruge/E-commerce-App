import asyncHandler from "express-async-handler";
import mongoose from "mongoose";
import Stripe from "stripe";
import Feedback from "../models/Feedback.js";
import Product from "../models/Product.js";
import Variant from "../models/Variant.js";
import ReturnRequest, { RETURN_STATUSES, SELLER_TRANSITIONS } from "../models/ReturnRequest.js";
import Order from "../models/Order.js";
import Message from "../models/Message.js";
import User from "../models/User.js";
import SiteConfig from "../models/SiteConfig.js";
import Refund from "../models/Refund.js";
import Notification from "../models/Notification.js";
import { recalcParentStock } from "./productVariantController.js";
import { emitToAdmins, emitToUser } from "../services/socketService.js";
import { notifyBrandStatsChanged, notifyReturnToSellers } from "../services/sellerMessagingService.js";
import { markRemindersSubmitted, hasFullyReturnedItem } from "../services/reviewReminderService.js";
import { createReversalForReturn } from "../services/payoutService.js";
// After restocking returned items, sync the owning parent products' totals
const resyncParentsForItems = async (items) => {
  const parentIds = new Set();
  for (const item of items) {
    if (item.variant) {
      const variant = await mongoose.model("Variant").findById(item.variant);
      if (variant?.parentProduct) parentIds.add(String(variant.parentProduct));
    }
  }
  for (const parentId of parentIds) {
    await recalcParentStock(parentId);
  }
};

// ========== SHARED RETURN STATUS ENGINE ==========
// All roles (seller / admin / customer) go through these helpers. The per-seller
// entry transitions are the only way a status ever changes — no skipping, no
// double actions, no duplicate refunds. The top-level `status` is an aggregate
// of all entries and is only ever read by clients.

// Human labels for the 12-state workflow (fallback for legacy values).
export const RETURN_STATUS_LABELS = {
  requested: "Requested",
  under_review: "Under review",
  approved: "Approved",
  rejected: "Rejected",
  cancelled: "Cancelled",
  return_shipped: "Return shipped",
  received: "Received",
  inspecting: "Inspecting",
  inspection_passed: "Inspection passed",
  inspection_failed: "Inspection failed",
  refund_processing: "Refund processing",
  refunded: "Refunded",
  completed: "Completed",
  // Legacy values (old documents)
  pending: "Requested",
  processing: "Refund processing",
  shipped: "Return shipped",
};

// A per-seller entry counts toward "pending" (needs seller action) while it is
// in one of these states.
const PENDING_ENTRY_STATES = ["requested", "under_review", "received", "refunded"];

const sellerEntryFor = (rr, sellerId) =>
  (rr.sellers || []).find((e) => String(e.seller) === String(sellerId));

// The seller(s) whose entry must act next, for a seller-facing ping.
const sellerIdsForEvent = (rr, entryState) =>
  [...new Set(
    (rr.sellers || [])
      .filter((e) => String(e.status) === entryState)
      .map((e) => String(e.seller))
  )];

/**
 * Validate + apply a transition on ONE per-seller entry of a return request.
 * - Re-reads the document fresh (guards against stale reads and races).
 * - Refuses illegal transitions (SELLER_TRANSITIONS) with 409.
 * - Applies the patch, records the audit entry, sets bookkeeping timestamps,
 *   re-aggregates the top-level status and returns the saved document.
 */
export async function transitionSellerEntry(rrId, sellerId, toStatus, opts = {}) {
  const {
    action,
    actorId,
    patch = {},
    rejectMessage, // when set, a non-409 error is thrown with this message
  } = opts;

  const rr = await ReturnRequest.findById(rrId);
  if (!rr) throw Object.assign(new Error("Return request not found"), { status: 404 });

  const entry = sellerEntryFor(rr, sellerId);
  if (!entry) throw Object.assign(new Error("You do not have a return entry for this request"), { status: 403 });

  const from = entry.status;
  const allowed = SELLER_TRANSITIONS[from] || [];
  if (!allowed.includes(toStatus)) {
    throw Object.assign(
      new Error(rejectMessage || `Invalid return transition: ${from} → ${toStatus}`),
      { status: 409 }
    );
  }

  // Per-seller patch
  entry.status = toStatus;
  if (patch.notes !== undefined) entry.notes = patch.notes;
  if (patch.rejectionReason !== undefined) entry.rejectionReason = patch.rejectionReason;
  if (patch.refundAmount !== undefined) entry.refundAmount = patch.refundAmount;
  if (patch.resale !== undefined) {
    entry.inspection = {
      result: patch.inspectionResult,
      resale: patch.resale,
      notes: patch.inspectionNotes,
      inspectedAt: new Date(),
    };
  }

  // Document-level bookkeeping timestamps (only on first occurrence).
  const now = new Date();
  if (toStatus === "approved" && !rr.approvedAt) rr.approvedAt = now;
  if (toStatus === "rejected" && !rr.rejectedAt) rr.rejectedAt = now;
  if (toStatus === "received" && !rr.receivedAt) rr.receivedAt = now;
  if (toStatus === "refunded" && !rr.refundedAt) rr.refundedAt = now;
  if (toStatus === "completed" && !rr.completedAt) rr.completedAt = now;
  if (patch.refundMethod && toStatus === "refunded") rr.refundMethod = patch.refundMethod;
  if (toStatus === "refunded" && rr.sellers?.every((e) => String(e.status) === "refunded") && !rr.refundMethod) {
    rr.refundMethod = "manual";
  }

  if (patch.topLevel) Object.assign(rr, patch.topLevel);

  // Audit trail
  rr.auditLog?.push?.({ from, to: toStatus, action: action || toStatus, actor: actorId, at: now });
  if (rr.auditLog && rr.auditLog.length > 50) rr.auditLog = rr.auditLog.slice(-50);

  // Re-aggregate the top-level status
  rr.status = aggregateStatus(rr);

  await rr.save();
  return rr;
}

// Aggregate the top-level status from all per-seller entries.
// Priority: any terminal/rejection → that state; otherwise the most-advanced
// common state; a cancelled doc stays cancelled.
export function aggregateStatus(rr) {
  const entries = rr.sellers || [];
  if (!entries.length) return rr.status || "requested"; // legacy docs: keep as-is

  const has = (s) => entries.some((e) => String(e.status) === s);
  const all = (s) => entries.every((e) => String(e.status) === s);

  // Terminal wins: if every entry settled, reflect that.
  if (entries.every((e) => ["rejected", "cancelled", "completed"].includes(String(e.status)))) {
    if (has("cancelled")) return "cancelled";
    if (has("rejected")) return "rejected";
    if (has("completed")) return "completed";
  }
  if (all("refunded")) return "refunded";
  if (all("refund_processing")) return "refund_processing";
  if (all("inspection_passed")) return "inspection_passed";
  if (all("received")) return "received";
  if (all("return_shipped")) return "return_shipped";
  if (all("approved")) return "approved";
  if (has("rejected")) return "rejected"; // one seller rejected → surfaced
  if (all("requested")) return "requested";
  if (entries.every((e) => ["requested", "under_review"].includes(String(e.status)))) return "under_review";
  // Mixed in-flight states: report the most advanced one for the customer view
  const order = ["requested", "under_review", "approved", "return_shipped", "received", "inspecting", "inspection_passed", "inspection_failed", "refund_processing", "refunded", "completed"];
  let best = "requested";
  for (const e of entries) {
    const i = order.indexOf(String(e.status));
    if (i > order.indexOf(best)) best = e.status;
  }
  return best;
}

/**
 * Customer cancel: only allowed while every entry is still requested/under_review.
 */
export async function cancelReturnRequest(rrId, userId) {
  const rr = await ReturnRequest.findById(rrId);
  if (!rr) throw Object.assign(new Error("Return request not found"), { status: 404 });
  if (String(rr.user) !== String(userId)) throw Object.assign(new Error("You can only cancel your own return"), { status: 403 });

  const entries = rr.sellers || [];
  if (!entries.every((e) => ["requested", "under_review"].includes(String(e.status)))) {
    throw Object.assign(new Error("Return can only be cancelled before approval"), { status: 409 });
  }

  const now = new Date();
  for (const e of entries) {
    e.status = "cancelled";
  }
  rr.status = "cancelled";
  rr.auditLog?.push?.({ from: rr.status, to: "cancelled", action: "cancelled", actor: userId, at: now });
  await rr.save();
  return rr;
}

/**
 * Restore stock for the given items (variant stock or product stock) and sync
 * parents. Guarded by the caller's `restocked` flag so it runs at most once.
 */
export async function restockItems(items) {
  for (const item of items || []) {
    if (item.variant) {
      await Variant.findByIdAndUpdate(item.variant, { $inc: { stock: item.quantity } });
    } else if (item.product) {
      await Product.findByIdAndUpdate(item.product, { $inc: { stock: item.quantity } });
    }
  }
  await resyncParentsForItems(items);
}

/**
 * Real Stripe refund for a Stripe-paid order. Looks up the payment intent from
 * the order's checkout session and refunds the Rs amount (unit = Rs*100).
 * Returns the Stripe refund object, or null when the order has no Stripe charge.
 *
 * `idempotencyKey` (optional) is forwarded to Stripe so a retried call replays
 * the ORIGINAL refund instead of creating a second one. Callers derive it from
 * (return request, seller) — see sellerCompleteRefund. Without a key the SDK
 * falls back to its own per-request random key (manual bookkeeping path).
 */
export async function stripeRefund(orderId, amountRs, idempotencyKey) {
  if (!process.env.STRIPE_SECRET_KEY) return null;
  const stripe = new Stripe(process.env.STRIPE_SECRET_KEY);
  const order = await Order.findById(orderId).select("stripeSessionId paymentMethod");
  if (!order?.stripeSessionId) return null;
  const session = await stripe.checkout.sessions.retrieve(order.stripeSessionId);
  const intentId = session?.payment_intent;
  if (!intentId) return null;
  const params = {
    payment_intent: intentId,
    amount: Math.round(Number(amountRs || 0) * 100),
  };
  const refund = idempotencyKey
    ? await stripe.refunds.create(params, { idempotencyKey })
    : await stripe.refunds.create(params);
  return refund;
}

/**
 * Notification fan-out for a return status change: customer feed (Notification
 * + socket), seller inbox (Message + socket), admin feed (Message + socket).
 * `title`/`message` are customer-facing; `sellerText` the seller-facing line.
 */
export async function notifyReturnUpdate(rr, { title, message, sellerText, adminText, actorId, actorType }) {
  try {
    // Customer: notification feed + live badge
    if (rr.user) {
      const n = await Notification.create({
        user: rr.user,
        type: "RETURN_UPDATE",
        order: rr.order,
        title,
        message,
      });
      emitToUser(rr.user, "notification:new", { id: n._id, type: "RETURN_UPDATE" });
    }
    // Seller: inbox message + live ping. Seller-driven actions have no
    // supported fan-out: Message.senderType only allows user/bot/admin, and
    // the seller inbox (query + Messages page) only surfaces user/admin
    // senders. Each seller manages their own return entry, so the other
    // sellers don't need a ping about one seller's action — skip it instead
    // of crashing the loop on an invalid senderType.
    if (actorType !== "seller") {
      await notifyReturnToSellers(rr, {
        text: sellerText || message,
        senderId: actorId,
        senderType: actorType || "user",
      });
    }
    // Admin: monitor feed
    if (adminText) {
      const admins = await User.find({ role: "admin" }, "_id");
      for (const admin of admins) {
        await Message.create({
          sender: actorId || rr.user,
          message: `@admin ${adminText}`,
          senderType: "user",
          isAdmin: false,
          adminRead: false,
          userRead: true,
        });
      }
    }
  } catch (err) {
    console.error("Failed to notify return update:", err);
  }
}

// ========== HELPER: Sync Product Rating ==========

const updateProductRating = async (productId) => {
  const stats = await Feedback.aggregate([
    { $match: { product: new mongoose.Types.ObjectId(productId), status: "approved" } },
    { $group: { _id: null, avg: { $avg: "$rating" }, count: { $sum: 1 } } },
  ]);
  await Product.findByIdAndUpdate(productId, {
    rating: stats[0]?.avg || 0,
    numReviews: stats[0]?.count || 0,
  });
};

// ========== RETURN REQUEST CONTROLLERS ==========

export const initiateReturn = asyncHandler(async (req, res) => {
  const { order, items, notes, images } = req.body;

  if (!order || !items || !Array.isArray(items) || items.length === 0) {
    return res.status(400).json({ success: false, message: "Order and items are required" });
  }
  for (const it of items) {
    if (!it.product || !Number.isInteger(Number(it.quantity)) || Number(it.quantity) < 1) {
      return res.status(400).json({ success: false, message: "Each returned item needs a product and a valid quantity" });
    }
  }

  // Verify order exists and belongs to user
  const orderDoc = await Order.findById(order);
  if (!orderDoc) {
    return res.status(404).json({ success: false, message: "Order not found" });
  }
  if (orderDoc.user.toString() !== req.user._id.toString()) {
    return res.status(403).json({ success: false, message: "Unauthorized to initiate return for this order" });
  }

  // Verify order status is delivered or in a pre-delivery stage
  if (!["delivered", "processing", "shipped"].includes(orderDoc.orderStatus)) {
    return res.status(400).json({ success: false, message: "Order must be delivered, shipped or in processing to request a return" });
  }

  // Partial-return aware: multiple return requests per order are allowed, but
  // per product+variant the requested quantity may not exceed what was ordered
  // minus what was already requested in earlier returns (cancelled excluded).
  const orderItemMap = new Map();
  for (const oi of orderDoc.items || []) {
    orderItemMap.set(`${String(oi.product || "")}|${String(oi.variant || "")}`, oi);
  }
  const priorReturns = await ReturnRequest.find({ order: orderDoc._id, user: req.user._id }).lean();
  const alreadyReturned = new Map();
  for (const pr of priorReturns) {
    for (const pi of pr.items || []) {
      const k = `${String(pi.product || "")}|${String(pi.variant || "")}`;
      if (pr.status === "cancelled") continue;
      alreadyReturned.set(k, (alreadyReturned.get(k) || 0) + Number(pi.quantity || 0));
    }
  }

  const seen = new Map(); // dedupe product+variant within this request
  for (const ri of items) {
    const k = `${String(ri.product || "")}|${String(ri.variant || "")}`;
    const oi = orderItemMap.get(k);
    if (!oi) {
      return res.status(400).json({ success: false, message: "Returned item is not part of this order" });
    }
    const ordered = Number(oi.quantity) || 0;
    const done = alreadyReturned.get(k) || 0;
    const total = (seen.get(k) || 0) + Number(ri.quantity);
    if (total > ordered - done) {
      return res.status(400).json({ success: false, message: `Cannot return more than the remaining quantity (${ordered - done}) for this item` });
    }
    seen.set(k, total);
  }

  // Get shipping config
  const shippingConfig = await SiteConfig.findOne()?.shipping || { shippingCostPaidBy: "customer" };

  // Resolve seller ownership per returned item (server-side; the frontend
  // never supplies sellerId). Build the per-seller entry with its own item
  // snapshot + refund amount so each seller acts only on their own entry.
  const productIds = [...new Set(items.map((i) => String(i.product)).filter(Boolean))];
  const sellerProducts = await Product.find({ _id: { $in: productIds } }).select("seller").lean();
  const sellerByProduct = new Map(sellerProducts.map((p) => [String(p._id), p.seller ? String(p.seller) : null]));

  const sellerEntries = new Map();
  let refundAmount = 0;
  for (const ri of items) {
    const oi = orderItemMap.get(`${String(ri.product || "")}|${String(ri.variant || "")}`);
    const amount = (Number(oi?.price) || 0) * Number(ri.quantity);
    refundAmount += amount;
    const sid = ri.product ? sellerByProduct.get(String(ri.product)) : null;
    if (!sid) continue;
    let entry = sellerEntries.get(sid);
    if (!entry) {
      entry = { seller: sid, status: "requested", items: [], refundAmount: 0 };
      sellerEntries.set(sid, entry);
    }
    entry.items.push({ product: ri.product, variant: ri.variant, quantity: Number(ri.quantity) });
    entry.refundAmount += amount;
  }
  const sellers = [...sellerEntries.values()];
  if (!sellers.length) {
    return res.status(400).json({ success: false, message: "No seller found for the returned items" });
  }

  // Clean item list (valid product + qty + reason)
  const cleanItems = items.map((ri) => ({
    product: ri.product,
    variant: ri.variant || undefined,
    quantity: Number(ri.quantity),
    reason: ri.reason || "other",
    description: ri.description || undefined,
  }));

  // Create return request
  const returnRequest = await ReturnRequest.create({
    order: orderDoc._id,
    user: req.user._id,
    items: cleanItems,
    status: "requested",
    shippingCostPaidBy: shippingConfig.shippingCostPaidBy || "customer",
    refundAmount,
    sellers,
    notes: notes || undefined,
    images: Array.isArray(images) ? images : [],
    auditLog: [{ from: null, to: "requested", action: "requested", actor: req.user._id, at: new Date() }],
  });

  // Notify admin
  try {
    const admins = await User.find({ role: "admin" }, "_id");
    const messageText = `New return request #${String(returnRequest._id).slice(-8)} for order #${String(orderDoc._id).slice(-8)} (Rs. ${refundAmount.toLocaleString()})`;
    for (const admin of admins) {
      await Message.create({
        sender: req.user._id,
        message: messageText,
        orderRef: orderDoc._id,
        returnRef: returnRequest._id,
        senderType: "user",
        isAdmin: false,
        adminRead: false,
        userRead: true,
      });
    }
  } catch (err) {
    console.error("Failed to notify admins of return request:", err);
  }

  // Real-time: refresh the admin returns panel + pending badge
  emitToAdmins("returns:new", { returnId: returnRequest._id, orderId: orderDoc._id });

  // Notify the seller(s) whose products are being returned (live inbox ping)
  await notifyReturnToSellers(returnRequest, {
    text: `New return request #${String(returnRequest._id).slice(-8)} for order #${String(orderDoc._id).slice(-8)} — check your Returns tab.`,
    senderId: req.user._id,
    senderType: "user",
  });

  res.status(201).json({ success: true, returnRequest });
});

export const getReturnRequests = asyncHandler(async (req, res) => {
  const { status, seller, customer, dateFrom, dateTo, page, limit } = req.query;
  let query = {};

  if (status && RETURN_STATUSES.includes(status)) {
    query.status = status;
  }
  if (seller && mongoose.isValidObjectId(seller)) {
    query["sellers.seller"] = seller;
  }
  if (customer && mongoose.isValidObjectId(customer)) {
    query.user = customer;
  }
  if (dateFrom || dateTo) {
    query.createdAt = {};
    if (dateFrom) query.createdAt.$gte = new Date(dateFrom);
    if (dateTo) query.createdAt.$lte = new Date(dateTo);
  }

  const pageNum = parseInt(page) || 1;
  const limitNum = parseInt(limit) || 10;
  const skip = (pageNum - 1) * limitNum;

  const returns = await ReturnRequest.find(query)
    .populate("order", "orderStatus paymentStatus totalPrice items paymentMethod")
    .populate("user", "name email phone")
    .populate("items.product", "name images seller")
    .populate("items.product.seller", "name email")
    .populate("items.variant", "sku price")
    .populate("sellers.seller", "name email")
    .sort({ createdAt: -1 })
    .skip(skip)
    .limit(limitNum);

  const total = await ReturnRequest.countDocuments(query);

  // Real aggregate stats across all returns (not just this page).
  const [byStatus, totals] = await Promise.all([
    ReturnRequest.aggregate([{ $group: { _id: "$status", count: { $sum: 1 } } }]),
    ReturnRequest.aggregate([
      { $group: { _id: null, total: { $sum: "$refundAmount" }, count: { $sum: 1 } } },
    ]),
  ]);
  const stats = {};
  for (const s of byStatus) stats[s._id] = s.count;
  stats.pendingCount = (stats.requested || 0) + (stats.under_review || 0);

  // Collect the unique seller(s) per return so the admin panel can show who
  // is involved and let them send a message to a specific seller.
  const rows = (returns || []).map((r) => {
    const doc = r.toObject({ virtuals: false });
    const sellerMap = new Map();
    for (const item of doc.items || []) {
      const s = item?.product?.seller;
      if (s?._id && !sellerMap.has(String(s._id))) sellerMap.set(String(s._id), s);
    }
    const sellers = [...sellerMap.values()].map((s) => ({
      id: String(s._id),
      name: s.name,
      email: s.email,
    }));
    return { ...doc, sellers };
  });

  res.json({
    success: true,
    returns: rows,
    total,
    page: pageNum,
    pages: Math.ceil(total / limitNum),
    stats,
    totalRefundAmount: totals[0]?.total || 0,
  });
});

export const getReturnRequestById = asyncHandler(async (req, res) => {
  let returnRequest = await ReturnRequest.findById(req.params.id)
    .populate("order", "orderStatus paymentStatus totalPrice shippingAddress paymentMethod")
    .populate("user", "name email phone")
    .populate("items.product", "name images seller")
    .populate("items.product.seller", "name email")
    .populate("items.variant", "sku price")
    .populate("sellers.seller", "name email");

  if (!returnRequest) {
    res.status(404);
    throw new Error("Return request not found");
  }

  // Owner-scoped: a non-admin (customer/seller) can only read their own doc.
  // user and sellers.seller are populated (ObjectId replaced by the doc);
  // compare on _id so the owner check still matches after populate.
  const isOwner =
    String(returnRequest.user?._id ?? returnRequest.user) === String(req.user._id) ||
    (returnRequest.sellers || []).some((e) => String(e.seller?._id ?? e.seller) === String(req.user._id));
  if (req.user.role !== "admin" && !isOwner) {
    res.status(403);
    throw new Error("You can only view your own return requests");
  }

  res.json({ success: true, returnRequest });
});

// @desc    Admin flags a return for follow-up (monitoring only — no action)
// @route   POST /api/feedback/returns/:id/flag  { flagNote? }
export const flagReturn = asyncHandler(async (req, res) => {
  const { flagNote } = req.body;
  const rr = await ReturnRequest.findById(req.params.id);
  if (!rr) {
    res.status(404);
    throw new Error("Return request not found");
  }

  rr.flagged = !rr.flagged; // toggle
  rr.flagNote = flagNote || undefined;
  rr.flaggedBy = req.user._id;
  rr.flaggedAt = new Date();
  await rr.save();

  emitToAdmins("returns:updated", { returnId: rr._id, status: rr.status, flagged: rr.flagged });
  emitToUser(rr.user, "return:updated", { returnId: rr._id, status: rr.status });
  await notifyReturnUpdate(rr, {
    title: rr.flagged ? "Return flagged by admin" : "Return flag removed",
    message: rr.flagged
      ? `Your return #${String(rr._id).slice(-8)} was flagged by an admin for review. ${flagNote ? `Note: ${flagNote}` : ""}`
      : `The admin flag on return #${String(rr._id).slice(-8)} was removed.`,
    sellerText: rr.flagged ? `Return #${String(rr._id).slice(-8)} flagged by admin${flagNote ? `: ${flagNote}` : "."}` : `Return #${String(rr._id).slice(-8)} flag removed.`,
    actorId: req.user._id,
    actorType: "admin",
  });

  res.json({ success: true, returnRequest: rr, message: rr.flagged ? "Return flagged" : "Flag removed" });
});


// @desc    Admin sends a message to the seller(s) about a return request
// @route   POST /api/feedback/returns/:id/message  { sellerId?, message }
// If sellerId is given the message goes to that seller only; otherwise it
// goes to every seller whose products are in the return.
export const messageSellerAboutReturn = asyncHandler(async (req, res) => {
  const { message, sellerId } = req.body;
  if (!message || !String(message).trim()) {
    return res.status(400).json({ success: false, message: "Message is required" });
  }

  const returnRequest = await ReturnRequest.findById(req.params.id);
  if (!returnRequest) {
    res.status(404);
    throw new Error("Return request not found");
  }

  const productIds = (returnRequest.items || [])
    .map((i) => (i.product ? String(i.product) : null))
    .filter(Boolean);
  let sellerIds = [];
  if (productIds.length) {
    const sellers = await Product.find({ _id: { $in: productIds } }).select("seller").lean();
    sellerIds = [...new Set(sellers.map((s) => s.seller && String(s.seller)).filter(Boolean))];
  }
  if (sellerId) sellerIds = sellerIds.filter((id) => id === String(sellerId));
  if (!sellerIds.length) {
    return res.status(400).json({ success: false, message: "No seller found for this return" });
  }

  let sent = 0;
  for (const sid of sellerIds) {
    await Message.create({
      sender: req.user._id,
      recipient: sid,
      message: String(message).trim(),
      senderType: "admin",
      isAdmin: true,
      orderRef: returnRequest.order,
      returnRef: returnRequest._id,
      sellerRead: false,
      adminRead: true,
    });
    emitToUser(sid, "seller:new-message", { id: returnRequest._id, returnRef: String(returnRequest._id) });
    sent += 1;
  }

  res.json({ success: true, message: `Message sent to ${sent} seller(s)`, sent });
});

// @desc    Customer's own return requests (for the order-detail status card)
// @route   GET /api/feedback/returns/my
export const getMyReturns = asyncHandler(async (req, res) => {
  const { orderId } = req.query;
  const query = { user: req.user._id };
  if (orderId && mongoose.isValidObjectId(orderId)) query.order = orderId;

  const returns = await ReturnRequest.find(query)
    .sort({ createdAt: -1 })
    .limit(20);

  res.json({ success: true, returns });
});

// @desc    Customer cancels their own return (only before any approval)
// @route   DELETE /api/feedback/returns/:id
export const cancelMyReturn = asyncHandler(async (req, res) => {
  const rr = await cancelReturnRequest(req.params.id, req.user._id);

  emitToAdmins("returns:updated", { returnId: rr._id, status: rr.status });
  emitToUser(rr.user, "return:updated", { returnId: rr._id, status: rr.status });
  emitToUser(rr.user, "notification:new", { type: "RETURN_UPDATE" });
  await notifyReturnUpdate(rr, {
    title: "Return cancelled",
    message: `Your return request #${String(rr._id).slice(-8)} has been cancelled.`,
    sellerText: `Return request #${String(rr._id).slice(-8)} was CANCELLED by the customer.`,
    actorId: req.user._id,
    actorType: "user",
  });

  res.json({ success: true, returnRequest: rr, message: "Return cancelled" });
});

// @desc    Customer marks the return as shipped (adds tracking)
// @route   POST /api/feedback/returns/:id/ship
export const shipMyReturn = asyncHandler(async (req, res) => {
  const { trackingNumber, courier } = req.body;
  if (!trackingNumber || !String(trackingNumber).trim()) {
    return res.status(400).json({ success: false, message: "Tracking number is required" });
  }

  const rr = await ReturnRequest.findById(req.params.id);
  if (!rr) {
    res.status(404);
    throw new Error("Return request not found");
  }
  if (String(rr.user) !== req.user._id.toString()) {
    res.status(403);
    throw new Error("You can only ship your own return");
  }

  const entries = rr.sellers || [];
  if (!entries.some((e) => String(e.status) === "approved")) {
    return res.status(409).json({ success: false, message: "Return must be approved before shipping" });
  }
  if (entries.some((e) => !["approved", "return_shipped"].includes(String(e.status)))) {
    return res.status(409).json({ success: false, message: "Some sellers have not approved this return yet" });
  }

  // Move each approved entry to return_shipped (one transition per entry).
  for (const e of entries) {
    if (String(e.status) === "approved") {
      await transitionSellerEntry(rr._id, e.seller, "return_shipped", {
        action: "shipped",
        actorId: req.user._id,
      });
    }
  }
  const updated = await ReturnRequest.findById(rr._id);
  updated.trackingNumber = String(trackingNumber).trim();
  updated.courier = String(courier || "").trim() || undefined;
  updated.shippedAt = new Date();
  await updated.save();

  emitToAdmins("returns:updated", { returnId: updated._id, status: updated.status });
  emitToUser(updated.user, "return:updated", { returnId: updated._id, status: updated.status });
  await notifyReturnUpdate(updated, {
    title: "Return shipped",
    message: `You shipped your return #${String(updated._id).slice(-8)} (tracking ${updated.trackingNumber}). We'll notify you when it's received.`,
    sellerText: `Return #${String(updated._id).slice(-8)} was shipped by the customer (tracking ${updated.trackingNumber}). Track it for delivery.`,
    actorId: req.user._id,
    actorType: "user",
  });

  res.json({ success: true, returnRequest: updated, message: "Return marked as shipped" });
});

// ========== SELLER ACTION CONTROLLERS (act on their own entry only) ==========

// Resolve the seller's entry for this return; 404 if no doc, 403 if the seller
// has no entry in it (i.e. the return is not theirs).
const getMyReturnEntry = async (rrId, sellerId) => {
  const rr = await ReturnRequest.findById(rrId);
  if (!rr) throw Object.assign(new Error("Return request not found"), { status: 404 });
  const entry = sellerEntryFor(rr, sellerId);
  if (!entry) throw Object.assign(new Error("This return is not yours"), { status: 403 });
  return { rr, entry };
};

// @route   PUT /api/sellers/returns/:id/approve  { notes? }
export const sellerApproveReturn = asyncHandler(async (req, res) => {
  const { notes } = req.body;
  const { entry } = await getMyReturnEntry(req.params.id, req.user._id);
  if (!["requested", "under_review"].includes(String(entry.status))) {
    return res.status(409).json({ success: false, message: `Cannot approve from status ${entry.status}` });
  }

  const rr = await transitionSellerEntry(req.params.id, req.user._id, "approved", {
    action: "approved",
    actorId: req.user._id,
    patch: { notes },
  });

  emitToAdmins("returns:updated", { returnId: rr._id, status: rr.status });
  emitToUser(rr.user, "return:updated", { returnId: rr._id, status: rr.status });
  await notifyReturnUpdate(rr, {
    title: "Return approved",
    message: `Your return request #${String(rr._id).slice(-8)} has been approved. You can now ship the item to the seller.`,
    sellerText: `Return #${String(rr._id).slice(-8)} was approved — the customer can ship it now.`,
    actorId: req.user._id,
    actorType: "seller",
  });
  res.json({ success: true, returnRequest: rr, message: "Return approved" });
});

// @route   PUT /api/sellers/returns/:id/reject  { rejectionReason }
export const sellerRejectReturn = asyncHandler(async (req, res) => {
  const { rejectionReason } = req.body;
  if (!rejectionReason || !String(rejectionReason).trim()) {
    return res.status(400).json({ success: false, message: "Rejection reason is required" });
  }
  const { entry } = await getMyReturnEntry(req.params.id, req.user._id);
  const canReject = ["requested", "under_review", "approved", "inspection_failed"].includes(String(entry.status));
  if (!canReject) {
    return res.status(409).json({ success: false, message: `Cannot reject from status ${entry.status}` });
  }

  const rr = await transitionSellerEntry(req.params.id, req.user._id, "rejected", {
    action: "rejected",
    actorId: req.user._id,
    patch: { rejectionReason: String(rejectionReason).trim() },
  });

  emitToAdmins("returns:updated", { returnId: rr._id, status: rr.status });
  emitToUser(rr.user, "return:updated", { returnId: rr._id, status: rr.status });
  await notifyReturnUpdate(rr, {
    title: "Return rejected",
    message: `Your return request #${String(rr._id).slice(-8)} was rejected: ${rejectionReason}`,
    sellerText: `Return #${String(rr._id).slice(-8)} was rejected.`,
    actorId: req.user._id,
    actorType: "seller",
  });
  res.json({ success: true, returnRequest: rr, message: "Return rejected" });
});

// @route   PUT /api/sellers/returns/:id/received
export const sellerMarkReceived = asyncHandler(async (req, res) => {
  const { entry } = await getMyReturnEntry(req.params.id, req.user._id);
  if (String(entry.status) !== "return_shipped") {
    return res.status(409).json({ success: false, message: `Cannot mark received from status ${entry.status}` });
  }

  const rr = await transitionSellerEntry(req.params.id, req.user._id, "received", {
    action: "received",
    actorId: req.user._id,
  });

  emitToAdmins("returns:updated", { returnId: rr._id, status: rr.status });
  emitToUser(rr.user, "return:updated", { returnId: rr._id, status: rr.status });
  await notifyReturnUpdate(rr, {
    title: "Return received",
    message: `The seller received your return #${String(rr._id).slice(-8)}. It is now being inspected.`,
    sellerText: `Return #${String(rr._id).slice(-8)} received.`,
    actorId: req.user._id,
    actorType: "seller",
  });
  res.json({ success: true, returnRequest: rr, message: "Return marked received" });
});

// @route   PUT /api/sellers/returns/:id/inspect  { result: "passed"|"failed", resale?, notes? }
export const sellerInspectReturn = asyncHandler(async (req, res) => {
  const { result, resale, notes } = req.body;
  if (!["passed", "failed"].includes(result)) {
    return res.status(400).json({ success: false, message: "Inspection result must be 'passed' or 'failed'" });
  }
  const { entry } = await getMyReturnEntry(req.params.id, req.user._id);
  if (String(entry.status) !== "received") {
    return res.status(409).json({ success: false, message: `Cannot inspect from status ${entry.status}` });
  }

  const toStatus = result === "passed" ? "inspection_passed" : "inspection_failed";
  const rr = await transitionSellerEntry(req.params.id, req.user._id, toStatus, {
    action: result === "passed" ? "inspected_passed" : "inspected_failed",
    actorId: req.user._id,
    patch: { resale: result === "passed" ? Boolean(resale) : false, inspectionNotes: notes, inspectionResult: result },
  });

  // Restock ONLY when the inspection passed the item as resellable. Guarded
  // by the entry's `restocked` flag so it happens exactly once. Use the fresh
  // doc's entry (transitionSellerEntry re-reads the document).
  if (result === "passed" && resale) {
    const freshEntry = sellerEntryFor(rr, req.user._id);
    if (freshEntry && !freshEntry.restocked) {
      await restockItems(freshEntry.items);
      freshEntry.restocked = true;
      rr.restockedAt = new Date();
      await rr.save();
    }
  }

  emitToAdmins("returns:updated", { returnId: rr._id, status: rr.status });
  emitToUser(rr.user, "return:updated", { returnId: rr._id, status: rr.status });
  await notifyReturnUpdate(rr, {
    title: result === "passed" ? "Inspection passed" : "Inspection failed",
    message:
      result === "passed"
        ? `Your return #${String(rr._id).slice(-8)} passed inspection. ${resale ? "Stock has been restored." : "The refund is being prepared."}`
        : `Your return #${String(rr._id).slice(-8)} did not pass inspection: ${notes || "item condition not acceptable"}.`,
    sellerText: `Return #${String(rr._id).slice(-8)} inspection ${result}.`,
    actorId: req.user._id,
    actorType: "seller",
  });
  res.json({ success: true, returnRequest: rr, message: `Inspection ${result}` });
});

// @route   PUT /api/sellers/returns/:id/refund-start  { restockingFee?, refundAmount? }
export const sellerStartRefund = asyncHandler(async (req, res) => {
  const { restockingFee } = req.body;
  const { entry } = await getMyReturnEntry(req.params.id, req.user._id);
  if (!["inspection_passed", "inspection_failed"].includes(String(entry.status))) {
    return res.status(409).json({ success: false, message: `Cannot start refund from status ${entry.status}` });
  }

  // Refund = item price x quantity (snapshot amount), minus an optional
  // seller-set restocking fee. Never allow a negative refund.
  const fee = Math.max(0, Number(restockingFee) || 0);
  const refundAmount = Math.max(0, (Number(entry.refundAmount) || 0) - fee);
  if (refundAmount <= 0) {
    return res.status(400).json({ success: false, message: "Refund amount is zero after fees" });
  }
  entry.refundAmount = refundAmount;

  // Create the refund record (unique per seller per return = duplicate guard).
  let refund;
  try {
    refund = await Refund.create({
      returnRequest: req.params.id,
      seller: req.user._id,
      amount: refundAmount,
      method: "cod", // decided at completion
      status: "processing",
      processedBy: req.user._id,
    });
  } catch (err) {
    if (err?.code === 11000) {
      refund = await Refund.findOne({ returnRequest: req.params.id, seller: req.user._id });
    } else {
      throw err;
    }
  }

  const rr = await transitionSellerEntry(req.params.id, req.user._id, "refund_processing", {
    action: "refund_started",
    actorId: req.user._id,
    patch: { refundAmount, topLevel: { restockingFee: fee } },
  });

  emitToAdmins("returns:updated", { returnId: rr._id, status: rr.status });
  emitToUser(rr.user, "return:updated", { returnId: rr._id, status: rr.status });
  await notifyReturnUpdate(rr, {
    title: "Refund processing",
    message: `The refund of Rs. ${refundAmount.toLocaleString()} for return #${String(rr._id).slice(-8)} is being processed.`,
    sellerText: `Return #${String(rr._id).slice(-8)} refund started (Rs. ${refundAmount.toLocaleString()}).`,
    actorId: req.user._id,
    actorType: "seller",
  });
  res.json({ success: true, returnRequest: rr, refund, message: "Refund processing started" });
});

// @route   PUT /api/sellers/returns/:id/refund-complete
export const sellerCompleteRefund = asyncHandler(async (req, res) => {
  const { entry } = await getMyReturnEntry(req.params.id, req.user._id);
  if (String(entry.status) !== "refund_processing") {
    return res.status(409).json({ success: false, message: `Cannot complete refund from status ${entry.status}` });
  }

  const rr = await ReturnRequest.findById(req.params.id);
  const orderDoc = await Order.findById(rr.order).select("paymentMethod");

  // Determine method + perform the payment operation. The entry is only
  // flipped to "refunded" when the operation actually succeeded.
  let method = "manual";
  let txnRef = null;
  let ok = true;
  let errorText = null;

  if (orderDoc?.paymentMethod === "cod") {
    method = "cod";
    // One reversal row per return request (idempotent). Claw back THIS
    // seller's own entry amount (already reduced by any restocking fee),
    // never the whole-order sum — a multi-seller return must not over-claw.
    const codAmount = Number(entry.refundAmount) || 0;
    try {
      const rev = await createReversalForReturn(rr._id, codAmount, req.user._id);
      txnRef = rev?.row?._id ? String(rev.row._id) : String(rev?.row?._id || "");
    } catch (err) {
      ok = false;
      errorText = err.message;
    }
  } else if (orderDoc?.paymentMethod === "stripe") {
    method = "stripe";
    // C1: refund FIRST, ledger clawback only AFTER the money actually moved.
    // The idempotency key is derived from (return request, seller), so a retry
    // after a failure replays the original Stripe refund instead of
    // double-refunding — and no reversal can exist for a refund that never
    // succeeded.
    const idempotencyKey = `refund-${rr._id}-${req.user._id}`;
    if (process.env.STRIPE_SECRET_KEY) {
      try {
        const refundObj = await stripeRefund(rr.order, entry.refundAmount, idempotencyKey);
        if (refundObj?.id) {
          txnRef = String(refundObj.id);
        } else {
          ok = false;
          errorText = "No Stripe charge found for this order";
        }
      } catch (err) {
        ok = false;
        errorText = err.message;
      }
    }
    // Ledger clawback only on success. On the manual bookkeeping path (no
    // Stripe key configured) the reversal row IS the ledger proof, so it is
    // still created there — exactly as before.
    if (ok) {
      try {
        const rev = await createReversalForReturn(rr._id, Number(entry.refundAmount) || 0, req.user._id);
        if (!txnRef) txnRef = rev?.row?._id ? String(rev.row._id) : null;
      } catch (err) {
        // The refund succeeded but the ledger row did not — report failure so
        // the seller retries; the idempotency key makes the retry safe.
        ok = false;
        errorText = err.message;
      }
    }
  }

  // Update the Refund record status accordingly.
  const refund = await Refund.findOne({ returnRequest: rr._id, seller: req.user._id });
  if (refund) {
    refund.status = ok ? "success" : "failed";
    refund.method = method;
    refund.transactionRef = txnRef;
    if (ok) refund.processedAt = new Date();
    await refund.save();
  }

  if (!ok) {
    // Never mark refunded when the operation failed.
    return res.status(409).json({ success: false, message: `Refund failed: ${errorText}. You can retry.` });
  }

  const updated = await transitionSellerEntry(req.params.id, req.user._id, "refunded", {
    action: "refunded",
    actorId: req.user._id,
    patch: { refundMethod: method },
  });

  emitToAdmins("returns:updated", { returnId: updated._id, status: updated.status });
  emitToUser(updated.user, "return:updated", { returnId: updated._id, status: updated.status });
  await notifyReturnUpdate(updated, {
    title: "Refunded",
    message: `Your refund of Rs. ${entry.refundAmount.toLocaleString()} for return #${String(updated._id).slice(-8)} has been processed (${method}).`,
    sellerText: `Return #${String(updated._id).slice(-8)} refunded (Rs. ${entry.refundAmount.toLocaleString()}, ${method}).`,
    actorId: req.user._id,
    actorType: "seller",
  });
  res.json({ success: true, returnRequest: updated, message: "Refund completed" });
});

// @route   PUT /api/sellers/returns/:id/complete
export const sellerCompleteReturn = asyncHandler(async (req, res) => {
  const { entry } = await getMyReturnEntry(req.params.id, req.user._id);
  if (String(entry.status) !== "refunded") {
    return res.status(409).json({ success: false, message: `Cannot complete from status ${entry.status}` });
  }

  const rr = await transitionSellerEntry(req.params.id, req.user._id, "completed", {
    action: "completed",
    actorId: req.user._id,
  });

  emitToAdmins("returns:updated", { returnId: rr._id, status: rr.status });
  emitToUser(rr.user, "return:updated", { returnId: rr._id, status: rr.status });
  await notifyReturnUpdate(rr, {
    title: "Return completed",
    message: `Your return #${String(rr._id).slice(-8)} is complete.`,
    sellerText: `Return #${String(rr._id).slice(-8)} completed.`,
    actorId: req.user._id,
    actorType: "seller",
  });
  res.json({ success: true, returnRequest: rr, message: "Return completed" });
});

// ========== END RETURN CONTROLLERS ==========


export const createFeedback = asyncHandler(async (req, res) => {
  const { product, order, rating, comment, images } = req.body;
  const feedback = await Feedback.create({
    user: req.user._id,
    product,
    order,
    rating,
    comment,
    images,
     status: "pending",
   });

   // Real-time: refresh admin pending-feedback badge without HTTP polling
   emitToAdmins("admin:stats-changed", { orderId: feedback._id, type: "feedback" });

   // Real-time: refresh the product page's Seller Information block
   const fbProduct = await Product.findById(feedback.product).select("brand").lean();
   notifyBrandStatsChanged([fbProduct?.brand]);

   res.status(201).json({ success: true, feedback });
});

export const submitFeedback = asyncHandler(async (req, res) => {
  const { productId, rating, comment, images } = req.body;

  if (!mongoose.Types.ObjectId.isValid(productId)) {
    res.status(400);
    throw new Error("Valid productId is required");
  }
  const r = Number(rating);
  if (!Number.isInteger(r) || r < 1 || r > 5) {
    res.status(400);
    throw new Error("Rating must be an integer from 1 to 5");
  }
  if (!comment || !String(comment).trim()) {
    res.status(400);
    throw new Error("Comment is required");
  }

  // Verified purchase: a qualifying DELIVERED order containing the product.
  // The frontend is never trusted for verification.
  const qualifyingOrder = await Order.findOne({
    user: req.user._id,
    orderStatus: "delivered",
    "items.product": productId,
  });
  if (!qualifyingOrder) {
    res.status(403);
    throw new Error("You can only review products you have purchased and received");
  }

  // A fully returned/refunded item does not qualify for a review.
  const orderItem = qualifyingOrder.items.find(
    (i) => String(i.product) === String(productId)
  );
  if (orderItem && (await hasFullyReturnedItem(qualifyingOrder, orderItem))) {
    res.status(403);
    throw new Error("This item was returned, so it cannot be reviewed");
  }

  // One review per customer per product (policy), enforced server-side.
  const existing = await Feedback.findOne({
    user: req.user._id,
    product: productId,
  }).sort({ createdAt: 1 });
  if (existing) {
    res.status(409);
    throw new Error("You have already reviewed this product");
  }

  let feedback;
  try {
    feedback = await Feedback.create({
      user: req.user._id,
      product: productId,
      order: qualifyingOrder._id,
      rating: r,
      comment,
      images: Array.isArray(images) ? images : [],
      status: "approved",
      isVerifiedPurchase: true,
    });
  } catch (err) {
    // Lost a concurrent insert race: the unique (user, product) index
    // rejected it. Same outcome as the 409 pre-check above.
    if (err?.code === 11000) {
      res.status(409);
      throw new Error("You have already reviewed this product");
    }
    throw err;
  }

  await updateProductRating(productId);
  // Completing the review closes its reminder (reading ≠ completing).
  await markRemindersSubmitted(qualifyingOrder._id);

  // Real-time: refresh the admin feedback page without HTTP polling
  emitToAdmins("admin:stats-changed", { orderId: feedback._id, type: "feedback" });

  res.status(201).json({ success: true, feedback });
});

export const editFeedback = asyncHandler(async (req, res) => {
  const { rating, comment, images } = req.body;
  const feedback = await Feedback.findOneAndUpdate(
    { _id: req.params.id, user: req.user._id },
    { rating, comment, images, status: "pending" },
    { returnDocument: 'after' }
  );
  if (!feedback) {
    res.status(404);
    throw new Error("Feedback not found");
  }

  await updateProductRating(feedback.product);

  // Real-time: refresh the product page's Seller Information block
  const editedProduct = await Product.findById(feedback.product).select("brand").lean();
  notifyBrandStatsChanged([editedProduct?.brand]);

  res.json({ success: true, feedback, message: "Your review has been submitted for re-approval" });
});

export const getFeedback = asyncHandler(async (req, res) => {
  const { productId, status, userId, sortBy, sortOrder, page, limit } = req.query;
  let query = {};
  if (productId && mongoose.Types.ObjectId.isValid(productId)) query.product = productId;
  if (status === "active") query.status = "approved";
  else if (status) query.status = status;
  if (userId && mongoose.Types.ObjectId.isValid(userId)) query.user = userId;

  const sortOptions = {};
  if (sortBy === "helpful") sortOptions.helpful = sortOrder === "asc" ? 1 : -1;
  else sortOptions.createdAt = sortOrder === "asc" ? 1 : -1;

  const pageNum = parseInt(page) || 1;
  const limitNum = parseInt(limit) || 10;
  const skip = (pageNum - 1) * limitNum;

  const feedback = await Feedback.find(query)
    .populate("user", "name profileImage")
    .populate("product", "name images")
    .sort(sortOptions)
    .skip(skip)
    .limit(limitNum);

  const total = await Feedback.countDocuments(query);
  res.json({ success: true, feedback, total, page: pageNum, pages: Math.ceil(total / limitNum) });
});

export const getFeedbackById = asyncHandler(async (req, res) => {
  const feedback = await Feedback.findById(req.params.id).populate("user", "name profileImage");
  if (!feedback) {
    res.status(404);
    throw new Error("Feedback not found");
  }
  res.json({ success: true, feedback });
});

export const updateFeedback = asyncHandler(async (req, res) => {
  const feedback = await Feedback.findOneAndUpdate(
    { _id: req.params.id, user: req.user._id },
    req.body,
    { returnDocument: 'after' }
  );
  if (!feedback) {
    res.status(404);
    throw new Error("Feedback not found");
  }

  // Real-time: refresh the admin feedback page without HTTP polling
  emitToAdmins("admin:stats-changed", { orderId: feedback._id, type: "feedback" });

  res.json({ success: true, feedback });
});

export const deleteFeedback = asyncHandler(async (req, res) => {
  const feedback = await Feedback.findOneAndDelete({
    _id: req.params.id,
    user: req.user._id,
  });
  if (!feedback) {
    res.status(404);
    throw new Error("Feedback not found");
  }

  await updateProductRating(feedback.product);

  // Real-time: refresh the product page's Seller Information block
  const deletedProduct = await Product.findById(feedback.product).select("brand").lean();
  notifyBrandStatsChanged([deletedProduct?.brand]);

  res.json({ success: true, message: "Feedback deleted" });
});

export const adminDeleteFeedback = asyncHandler(async (req, res) => {
  const feedback = await Feedback.findByIdAndDelete(req.params.id);
  if (!feedback) {
    res.status(404);
    throw new Error("Feedback not found");
  }

  await updateProductRating(feedback.product);

  // Real-time: refresh the product page's Seller Information block
  const adminDeletedProduct = await Product.findById(feedback.product).select("brand").lean();
  notifyBrandStatsChanged([adminDeletedProduct?.brand]);

  // Real-time: refresh the admin feedback page without HTTP polling
  emitToAdmins("admin:stats-changed", { orderId: feedback._id, type: "feedback" });

  res.json({ success: true, message: "Feedback deleted" });
});

export const adminApproveFeedback = asyncHandler(async (req, res) => {
  const feedback = await Feedback.findByIdAndUpdate(
    req.params.id,
    { status: "approved" },
    { returnDocument: 'after' }
  );
  if (!feedback) {
    res.status(404);
    throw new Error("Feedback not found");
  }

  await updateProductRating(feedback.product);

  // Real-time: refresh the product page's Seller Information block
  const approvedProduct = await Product.findById(feedback.product).select("brand").lean();
  notifyBrandStatsChanged([approvedProduct?.brand]);

  // Real-time: refresh the admin feedback page without HTTP polling
  emitToAdmins("admin:stats-changed", { orderId: feedback._id, type: "feedback" });

  res.json({ success: true, feedback });
});

export const markHelpful = asyncHandler(async (req, res) => {
  const feedback = await Feedback.findById(req.params.id);
  if (!feedback) {
    res.status(404);
    throw new Error("Feedback not found");
  }
  if (!feedback.helpful.includes(req.user._id)) {
    feedback.helpful.push(req.user._id);
    await feedback.save();
  }
  res.json({ success: true, feedback });
});

export const unmarkHelpful = asyncHandler(async (req, res) => {
  const feedback = await Feedback.findById(req.params.id);
  if (!feedback) {
    res.status(404);
    throw new Error("Feedback not found");
  }
  feedback.helpful = feedback.helpful.filter(
    (id) => id.toString() !== req.user._id.toString()
  );
  await feedback.save();
  res.json({ success: true, feedback });
});

export const getProductRating = asyncHandler(async (req, res) => {
  if (!mongoose.Types.ObjectId.isValid(req.params.productId)) {
    return res.json({ success: true, rating: 0, count: 0 });
  }
  const stats = await Feedback.aggregate([
    { $match: { product: req.params.productId, status: "approved" } },
    { $group: { _id: null, avg: { $avg: "$rating" }, count: { $sum: 1 } } },
  ]);
  res.json({
    success: true,
    rating: stats[0]?.avg || 0,
    count: stats[0]?.count || 0,
  });
});

export const getProductRatingDistribution = asyncHandler(async (req, res) => {
  if (!mongoose.Types.ObjectId.isValid(req.params.productId)) {
    return res.json({ success: true, data: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 } });
  }
  const distribution = await Feedback.aggregate([
    { $match: { product: new mongoose.Types.ObjectId(req.params.productId), status: "approved" } },
    { $group: { _id: "$rating", count: { $sum: 1 } } },
  ]);
  const result = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
  distribution.forEach((d) => { result[d._id] = d.count; });
  res.json({ success: true, data: result });
});

export const getFeedbackStats = asyncHandler(async (req, res) => {
  const stats = await Feedback.aggregate([
    { $match: { status: "approved" } },
    { $group: { _id: "$rating", count: { $sum: 1 } } },
  ]);
  res.json({ success: true, stats });
});
