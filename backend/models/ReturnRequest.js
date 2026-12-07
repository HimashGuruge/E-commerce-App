import mongoose from "mongoose";

// ========== 12-STATE RETURN WORKFLOW ==========
// Every seller acts only on their own entry inside `sellers[]`. The top-level
// `status` is an aggregate of all seller entries (customer view + socket
// notifications). Legacy values (pending/processing/shipped) are kept in the
// enum so pre-existing documents stay valid; new documents use the 12-state
// workflow below.
//
//   requested -> under_review -> approved -> return_shipped -> received
//        -> inspecting -> inspection_passed -> refund_processing -> refunded
//        -> completed
//        Branches: rejected (terminal), inspection_failed (-> rejected | refund_processing)

export const RETURN_STATUSES = [
  "requested",
  "under_review",
  "approved",
  "rejected",
  "cancelled",
  "return_shipped",
  "received",
  "inspecting",
  "inspection_passed",
  "inspection_failed",
  "refund_processing",
  "refunded",
  "completed",
  // Legacy values (kept for backward compatibility with old documents)
  "pending",
  "processing",
  "shipped",
];

// Legacy top-level status -> new 12-state status (used to migrate old docs).
export const LEGACY_STATUS_MAP = {
  pending: "requested",
  approved: "approved",
  rejected: "rejected",
  processing: "refund_processing",
  shipped: "return_shipped",
  completed: "completed",
  refunded: "refunded",
};

// Legal per-seller transitions (server-side guard, never trust the client).
// Customer cancellation: any entry may leave requested/under_review while the
// request is still in its early states (handled on the whole document).
export const SELLER_TRANSITIONS = {
  requested: ["under_review", "approved", "rejected", "cancelled"],
  under_review: ["approved", "rejected", "cancelled"],
  approved: ["return_shipped", "rejected"],
  return_shipped: ["received"],
  received: ["inspecting", "inspection_passed", "inspection_failed"],
  inspecting: ["inspection_passed", "inspection_failed"],
  inspection_passed: ["refund_processing"],
  inspection_failed: ["rejected", "refund_processing"],
  refund_processing: ["refunded"],
  refunded: ["completed"],
  rejected: [],
  cancelled: [],
  completed: [],
};

// Per-seller subdocument: one entry per seller involved in this return.
const perSellerSchema = new mongoose.Schema(
  {
    seller: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    // Snapshot of THIS seller's returned items (products/variants/qty),
    // fixed at initiation so restock + amounts never depend on the product
    // still existing.
    items: [
      {
        product: { type: mongoose.Schema.Types.ObjectId, ref: "Product" },
        variant: { type: mongoose.Schema.Types.ObjectId, ref: "Variant" },
        quantity: { type: Number, min: 1 },
      },
    ],
    status: {
      type: String,
      enum: RETURN_STATUSES,
      default: "requested",
    },
    notes: { type: String, maxlength: 500 },
    rejectionReason: { type: String, maxlength: 500 },
    inspection: {
      result: { type: String, enum: ["passed", "failed", null] },
      resale: { type: Boolean, default: false },
      notes: { type: String, maxlength: 500 },
      inspectedAt: { type: Date },
    },
    refundAmount: { type: Number, default: 0 },
    restocked: { type: Boolean, default: false },
  },
  { _id: true }
);

// One audit entry per transition (capped at 50 entries per document).
const auditLogSchema = new mongoose.Schema({
  at: { type: Date, default: Date.now },
  from: { type: String },
  to: { type: String },
  action: { type: String, maxlength: 100 },
  actor: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
});

const returnRequestSchema = new mongoose.Schema(
  {
    order: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Order",
      required: true,
      index: true,
    },
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },
    items: [
      {
        product: {
          type: mongoose.Schema.Types.ObjectId,
          ref: "Product",
          required: true,
        },
        variant: {
          type: mongoose.Schema.Types.ObjectId,
          ref: "Variant",
        },
        quantity: {
          type: Number,
          required: true,
          min: 1,
        },
        reason: {
          type: String,
          enum: [
            "defective",
            "wrong_item",
            "not_as_described",
            "damaged_on_arrival",
            "change_of_mind",
            "other",
          ],
          required: true,
        },
      description: {
        type: String,
        maxlength: 1000,
      },
    },
],
    status: {
      type: String,
      enum: RETURN_STATUSES,
      default: "requested",
    },
    shippingCostPaidBy: {
      type: String,
      enum: ["store", "customer"],
      default: "customer",
    },
    // Auto-calculated from original order pricing at initiation (total).
    refundAmount: {
      type: Number,
      default: 0,
    },
    restockingFee: {
      type: Number,
      default: 0,
    },
    notes: {
      type: String,
      maxlength: 500,
    },
    rejectionReason: {
      type: String,
      maxlength: 500,
    },
    returnLabelUrl: {
      type: String,
    },
    // Customer's shipping of the returned item (set at "return_shipped")
    trackingNumber: { type: String },
    courier: { type: String },
    shippedAt: { type: Date },
    images: [
      {
        url: {
          type: String,
        },
        caption: {
          type: String,
        },
      },
    ],
    exchangeOffered: {
      type: Boolean,
      default: false,
    },
    exchangeProductId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Product",
    },

    // ========== NEW: per-seller workflow entries ==========
    sellers: [perSellerSchema],
    // Restock proof: set once when resale-OK stock is restored.
    restockedAt: { type: Date },
    // Admin flag/dispute (read-only monitoring + flag note).
    flagged: { type: Boolean, default: false },
    flagNote: { type: String, maxlength: 500 },
    flaggedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
    flaggedAt: { type: Date },
    // Bookkeeping timestamps (set by the status engine).
    approvedAt: { type: Date },
    rejectedAt: { type: Date },
    receivedAt: { type: Date },
    refundedAt: { type: Date },
    completedAt: { type: Date },
    // Refund payment method that actually completed ("cod" | "stripe" | "manual").
    refundMethod: { type: String, enum: ["cod", "stripe", "manual"] },
    // Transition audit trail.
    auditLog: {
      type: [auditLogSchema],
      default: [],
    },
  },
  { timestamps: true }
);

// Index for efficient queries
returnRequestSchema.index({ order: 1, status: 1 });
returnRequestSchema.index({ user: 1, status: 1 });
returnRequestSchema.index({ createdAt: -1 });
// Sellers can list their own returns without scanning every document.
returnRequestSchema.index({ "sellers.seller": 1 });

// Cap the audit trail so a document cannot grow unbounded.
returnRequestSchema.pre("validate", function () {
  if (Array.isArray(this.auditLog) && this.auditLog.length > 50) {
    this.auditLog = this.auditLog.slice(-50);
  }
});

const ReturnRequest = mongoose.model("ReturnRequest", returnRequestSchema);
export default ReturnRequest;
