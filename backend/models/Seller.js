import mongoose from "mongoose";

const sellerSchema = new mongoose.Schema(
  {
    user: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, unique: true },
    shopName: { type: String, required: true },
    shopDescription: { type: String, default: "" },
    shopLogo: { type: String, default: "" },
    shopBanner: { type: String, default: "" },
    businessType: { type: String, enum: ["individual", "company"], default: "individual" },
    registrationNumber: { type: String, default: "" },
    ownerName: { type: String, required: true },
    ownerPhone: { type: String, required: true },
    ownerNic: { type: String, default: "" },
    ownerAddress: { type: String, default: "" },
    warehouseAddress: { type: String, default: "" },
    returnAddress: { type: String, default: "" },
    bankName: { type: String, default: "" },
    bankAccountTitle: { type: String, default: "" },
    bankAccountNo: { type: String, default: "" },
    bankBranch: { type: String, default: "" },
    bankChequeImage: { type: String, default: "" },
    status: { type: String, enum: ["pending", "approved", "rejected", "suspended"], default: "pending" },
    rejectionReason: { type: String, default: "" },
    approvedAt: { type: Date },
    approvedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
    commissionRate: { type: Number, default: 0 },
    // True once an admin has explicitly set a rate via the commission
    // endpoint. While false, the platform default rate (SiteConfig
    // commission.defaultRate) may be applied on the seller's FIRST approval.
    // Never flipped back to false — an explicit rate is never overwritten.
    commissionRateExplicit: { type: Boolean, default: false },
    // "deduct": commission is subtracted from each payout batch (default).
    // "seller_pays": commission is NOT deducted from payouts; the seller
    // remits it separately (see CommissionPayment). A mode change never
    // reclassifies existing collection/payout rows.
    commissionMode: { type: String, enum: ["deduct", "seller_pays"], default: "deduct" },
    // Append-only audit trails. Rate and mode histories are kept separate so
    // each is easy to read. Entries are never edited or deleted; order
    // snapshots on past orders are unaffected by any of this.
    rateHistory: [
      {
        from: { type: Number, required: true },
        to: { type: Number, required: true },
        changedAt: { type: Date, default: Date.now },
        changedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
        note: { type: String, default: "" },
      },
    ],
    modeHistory: [
      {
        from: { type: String, enum: ["deduct", "seller_pays"], required: true },
        to: { type: String, enum: ["deduct", "seller_pays"], required: true },
        changedAt: { type: Date, default: Date.now },
        changedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
        note: { type: String, default: "" },
      },
    ],
    totalEarnings: { type: Number, default: 0 },
    availableBalance: { type: Number, default: 0 },
    onboardingCompleted: { type: Boolean, default: false },
    trainingAttended: { type: Boolean, default: false },
    packagingMaterialsSent: { type: Boolean, default: false },
    rating: { type: Number, default: 0 },
    numRatings: { type: Number, default: 0 },
    shipOnTime: { type: Number, default: 0 },
    chatResponseRate: { type: Number, default: 0 },
  },
  { timestamps: true }
);

sellerSchema.index({ status: 1 });

export default mongoose.model("Seller", sellerSchema);