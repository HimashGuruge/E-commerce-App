import cron from "node-cron";
import Stripe from "stripe";
import Refund from "../models/Refund.js";
import ReturnRequest from "../models/ReturnRequest.js";
import { createReversalForReturn } from "./payoutService.js";
import { transitionSellerEntry, notifyReturnUpdate } from "../controller/feedbackController.js";
import { emitToAdmins, emitToUser } from "./socketService.js";
import logger from "../utils/logger.js";

/**
 * Stripe refund reconciliation (C1 Finding 1 safety net).
 *
 * Failure mode repaired: in sellerCompleteRefund the Stripe refund SUCCEEDS
 * (money moves) but the reversal ledger write fails. The Refund record is
 * marked "failed" with the Stripe refund id in transactionRef and the API
 * tells the seller to retry. If the seller never retries, nothing reconciles
 * the gap: the platform absorbs the refund while the seller keeps the full
 * payout.
 *
 * Detection signal (exact): status "failed" + method "stripe" +
 * transactionRef starting with "re_". transactionRef only holds a Stripe
 * refund id when Stripe actually returned a refund object; genuine Stripe
 * failures leave it null, and the manual/COD bookkeeping path stores a
 * ledger row id (no "re_" prefix). The query therefore selects exactly
 * "money moved, ledger not written" — nothing else.
 *
 * Per-record repair (sequential, gentle on Stripe):
 *  1. Verify with Stripe (refunds.retrieve) — repair ONLY when the refund
 *     status is "succeeded". pending/failed/canceled means money did not
 *     (yet) move → skip. API/network error → defer to the next cycle.
 *  2. Repair the ledger with the existing idempotent createReversalForReturn.
 *  3. Conditional finalize (failed → success): only one reconciler wins the
 *     flip, so overlapping runs cannot double-transition or double-notify.
 *  4. Finish the flow: transition the seller entry refund_processing →
 *     refunded and fan out the usual notifications (best effort — the
 *     ledger is already whole at this point).
 *
 * Crash safety: no claim state is taken. A crash mid-repair leaves the
 * record "failed" → the next cycle retries. Reversal creation is idempotent
 * and the conditional finalize prevents duplicate side effects.
 */

const RECON_CRON = "*/30 * * * *"; // every 30 minutes — same cadence as the payout cron

export async function reconcileStripeRefunds() {
  const summary = { scanned: 0, repaired: 0, deferred: 0, skipped: 0 };
  if (!process.env.STRIPE_SECRET_KEY) {
    // Without a key the refund cannot be verified — never reverse on faith.
    logger.warn("[RefundRecon] STRIPE_SECRET_KEY not set — cannot verify refunds; skipping cycle");
    return summary;
  }
  const stripe = new Stripe(process.env.STRIPE_SECRET_KEY);

  const candidates = await Refund.find({
    status: "failed",
    method: "stripe",
    transactionRef: /^re_/,
  });
  summary.scanned = candidates.length;

  for (const refund of candidates) {
    try {
      // 1. Verify the money actually moved.
      const stripeRefund = await stripe.refunds.retrieve(refund.transactionRef);
      if (stripeRefund?.status !== "succeeded") {
        summary.skipped += 1;
        logger.warn(
          `[RefundRecon] Refund ${refund._id}: Stripe refund ${refund.transactionRef} status="${stripeRefund?.status ?? "unknown"}" — no reversal (money did not move)`
        );
        continue;
      }

      // 2. Repair the ledger (idempotent: per-seller dup check + unique index).
      const rev = await createReversalForReturn(refund.returnRequest, refund.amount, refund.seller);

      // 3. Conditional finalize — only one reconciler wins the flip.
      const flipped = await Refund.findOneAndUpdate(
        { _id: refund._id, status: "failed" },
        { $set: { status: "success", processedAt: new Date() } }
      );
      if (!flipped) {
        // Another run finalized this record first — its side effects stand.
        summary.skipped += 1;
        continue;
      }
      summary.repaired += 1;
      logger.info(
        `[RefundRecon] Repaired refund ${refund._id}: reversal ${rev?.row?._id ?? "?"} restored for Stripe refund ${refund.transactionRef} (return ${refund.returnRequest}, seller ${refund.seller})`
      );

      // 4. Finish the return flow (best effort).
      try {
        const rr = await ReturnRequest.findById(refund.returnRequest);
        const entry = rr?.sellers?.find((e) => String(e.seller) === String(refund.seller));
        if (rr && entry && String(entry.status) === "refund_processing") {
          const updated = await transitionSellerEntry(rr._id, refund.seller, "refunded", {
            action: "refunded",
            actorId: refund.processedBy || refund.seller,
            patch: { refundMethod: "stripe" },
          });
          emitToAdmins("returns:updated", { returnId: updated._id, status: updated.status });
          emitToUser(updated.user, "return:updated", { returnId: updated._id, status: updated.status });
          await notifyReturnUpdate(updated, {
            title: "Refunded",
            message: `Your refund of Rs. ${Number(refund.amount).toLocaleString()} for return #${String(updated._id).slice(-8)} has been processed (stripe).`,
            adminText: `Refund reconciliation completed return #${String(updated._id).slice(-8)}: Stripe refund ${refund.transactionRef} verified and the ledger reversal was restored.`,
            actorId: refund.processedBy || refund.seller,
            actorType: "seller",
          });
        } else {
          logger.warn(
            `[RefundRecon] Refund ${refund._id}: entry not in refund_processing (status ${entry?.status ?? "missing"}) — ledger repaired, flow left as-is`
          );
        }
      } catch (err) {
        logger.error(
          `[RefundRecon] Refund ${refund._id}: ledger repaired but flow finalization failed: ${err.message}`
        );
      }
    } catch (err) {
      // Transient failure (Stripe API or DB): leave the record "failed" so the
      // next cycle retries it. Never reverse on an unverified refund.
      summary.deferred += 1;
      logger.error(`[RefundRecon] Refund ${refund._id} deferred (will retry next cycle): ${err.message}`);
    }
  }

  if (summary.repaired) {
    logger.info(
      `[RefundRecon] Cycle complete: scanned=${summary.scanned} repaired=${summary.repaired} deferred=${summary.deferred} skipped=${summary.skipped}`
    );
    try {
      emitToAdmins("admin:stats-changed", { type: "payout" });
    } catch {}
  }
  return summary;
}

let reconTask = null;

export function startRefundReconciliationCron() {
  reconTask = cron.schedule(RECON_CRON, () => {
    reconcileStripeRefunds().catch((err) => logger.error(`[RefundRecon] Cron error: ${err.message}`));
  });
  logger.info("[RefundRecon] Cron scheduled: every 30 minutes");
}

export function stopRefundReconciliationCron() {
  if (reconTask) reconTask.stop();
}