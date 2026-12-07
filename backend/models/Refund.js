import mongoose from "mongoose";

/**
 * One refund record per (return request, seller).
 *
 * - Created when the seller starts the refund (status "processing").
 * - Flips to "success" ONLY when the payment operation actually succeeded
 *   (COD: the idempotent payoutService reversal row; Stripe: still a clearly
 *   scoped placeholder). The return is never marked "refunded" before this
 *   record reaches "success".
 * - Flips to "failed" when the payment operation fails (safe to retry —
 *   the conditional update below makes double-success impossible).
 *
 * The unique index on (returnRequest, seller) is the duplicate-guard: at
 * most one refund record per seller per return, created once, updated in
 * place.
 */
const refundSchema = new mongoose.Schema(
  {
    returnRequest: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "ReturnRequest",
      required: true,
    },
    seller: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    amount: {
      type: Number,
      required: true,
      min: 0,
    },
    // "cod" uses the existing idempotent payout reversal; "manual"/"stripe"
    // are bookkeeping entries (Stripe refund call is a scoped TODO).
    method: {
      type: String,
      enum: ["cod", "stripe", "manual"],
      default: "manual",
    },
    status: {
      type: String,
      enum: ["processing", "success", "failed"],
      default: "processing",
    },
    // Proof of the payment operation (e.g. the COD reversal row id).
    transactionRef: { type: String },
    adjustmentReason: { type: String, maxlength: 500 },
    processedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
    processedAt: { type: Date },
  },
  { timestamps: true }
);

refundSchema.index({ returnRequest: 1, seller: 1 }, { unique: true });

const Refund = mongoose.model("Refund", refundSchema);
export default Refund;
