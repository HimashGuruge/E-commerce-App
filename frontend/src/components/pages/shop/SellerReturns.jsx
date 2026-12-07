import { useState, useEffect, useCallback } from "react";
import {
  FiRefreshCw, FiInfo, FiPackage, FiCheckCircle, FiXCircle,
  FiClock, FiDollarSign, FiEye, FiAlertCircle, FiChevronDown,
} from "react-icons/fi";
import api from "@/utils/api";
import { apiError, showSuccess, showWarning } from "@/utils/notify";
import { onSocketEvent } from "@/utils/socket";

const REASON_LABELS = {
  defective: "Defective",
  wrong_item: "Wrong Item",
  not_as_described: "Not as Described",
  damaged_on_arrival: "Damaged on Arrival",
  change_of_mind: "Change of Mind",
  other: "Other",
};

// Per-seller entry status → badge style + label
const STATUS_STYLES = {
  requested: { cls: "bg-[#fff3df] text-[#ad6b00]", label: "Requested" },
  under_review: { cls: "bg-[#e5edff] text-[#1d4ed8]", label: "Under Review" },
  approved: { cls: "bg-[#e5edff] text-[#1d4ed8]", label: "Approved" },
  return_shipped: { cls: "bg-[#f0e8ff] text-[#7c3aed]", label: "Customer Shipped" },
  received: { cls: "bg-[#f0e8ff] text-[#7c3aed]", label: "Received" },
  inspecting: { cls: "bg-[#f0e8ff] text-[#7c3aed]", label: "Inspecting" },
  inspection_passed: { cls: "bg-[#e1f8ed] text-[#047857]", label: "Inspection Passed" },
  inspection_failed: { cls: "bg-[#fdeaea] text-[#c53030]", label: "Inspection Failed" },
  refund_processing: { cls: "bg-[#f0e8ff] text-[#7c3aed]", label: "Refund Processing" },
  refunded: { cls: "bg-[#e1f8ed] text-[#047857]", label: "Refunded" },
  rejected: { cls: "bg-[#fdeaea] text-[#c53030]", label: "Rejected" },
  cancelled: { cls: "bg-gray-100 text-gray-500", label: "Cancelled" },
  completed: { cls: "bg-[#e1f8ed] text-[#047857]", label: "Completed" },
};

function StatusBadge({ status }) {
  const s = STATUS_STYLES[status] || { cls: "bg-gray-100 text-gray-500", label: status || "Unknown" };
  return (
    <span className={`inline-block px-2.5 py-1 rounded-[7px] text-[11px] font-bold ${s.cls}`}>
      {s.label}
    </span>
  );
}

// Which action button(s) to show for a given entry status
function actionsFor(status) {
  switch (status) {
    case "requested":
    case "under_review":
      return ["approve", "reject"];
    case "return_shipped":
      return ["received"];
    case "received":
    case "inspecting":
      return ["inspect"];
    case "inspection_passed":
    case "inspection_failed":
      return ["refund_start", "reject"];
    case "refund_processing":
      return ["refund_complete"];
    case "refunded":
      return ["complete"];
    default:
      return [];
  }
}

function Timeline({ auditLog }) {
  if (!auditLog || !auditLog.length) return null;
  // Show the most relevant events, newest first
  const events = [...auditLog].reverse();
  return (
    <div className="mt-3 pt-2 border-t border-shopborder/70">
      <p className="text-[10px] font-bold uppercase tracking-wider text-shopmuted mb-2">Timeline</p>
      <div className="space-y-1.5">
        {events.map((ev, i) => (
          <div key={i} className="flex items-start gap-2 text-xs">
            <div className="w-1.5 h-1.5 rounded-full bg-shopprimary mt-1.5 shrink-0" />
            <span className="text-shoptext font-medium capitalize">{ev.action}</span>
            <span className="text-shopmuted ml-auto shrink-0">
              {new Date(ev.at).toLocaleString()}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

export default function SellerReturns() {
  const [returns, setReturns] = useState([]);
  const [loading, setLoading] = useState(true);
  const [statusFilter, setStatusFilter] = useState("all");
  const [openId, setOpenId] = useState(null);
  const [acting, setActing] = useState(null); // action being performed
  const [rejectOpen, setRejectOpen] = useState(false);
  const [rejectReason, setRejectReason] = useState("");
  const [inspectOpen, setInspectOpen] = useState(false);
  const [inspectResult, setInspectResult] = useState("passed");
  const [resale, setResale] = useState(true);
  const [inspectNotes, setInspectNotes] = useState("");
  const [feeOpen, setFeeOpen] = useState(false);
  const [restockFee, setRestockFee] = useState("");

  const fetchReturns = useCallback(async () => {
    try {
      const params = new URLSearchParams();
      if (statusFilter !== "all") params.append("status", statusFilter);
      const { data } = await api.get(`/api/sellers/returns?${params}`);
      if (data.success) setReturns(data.returns || []);
    } catch (err) {
      console.error("Fetch returns error:", err);
      apiError(err, "Failed to load returns. Please try again.");
    } finally {
      setLoading(false);
    }
  }, [statusFilter]);

  useEffect(() => { fetchReturns(); }, [fetchReturns]);

  useEffect(() => {
    const unsubscribe = onSocketEvent(
      ["seller:new-message", "return:updated"],
      () => fetchReturns()
    );
    return unsubscribe;
  }, [fetchReturns]);

  const act = async (id, action, body) => {
    setActing(action);
    try {
      const res = await api.put(`/api/sellers/returns/${id}/${action}`, body || {});
      if (res.data.success) {
        showSuccess(res.data.message || "Done");
        setRejectOpen(false);
        setInspectOpen(false);
        setFeeOpen(false);
        setRejectReason("");
        setInspectNotes("");
        setResale(true);
        setRestockFee("");
        fetchReturns();
      }
    } catch (err) {
      apiError(err, err?.response?.data?.message || "Action failed. Please try again.");
    } finally {
      setActing(null);
    }
  };

  if (loading) {
    return (
      <div className="p-3">
        <div className="h-8 w-40 bg-shopborder/60 rounded-lg animate-pulse mb-4" />
        <div className="space-y-2.5">
          {Array.from({ length: 4 }).map((_, i) => (
            <div key={i} className="h-16 bg-white rounded-lg border border-shopborder/60 animate-pulse" />
          ))}
        </div>
      </div>
    );
  }

  return (
    <div className="p-3 md:p-4">
      <div className="max-w-4xl mx-auto">
        {/* Header */}
        <div className="flex items-center justify-between mb-1">
          <h1 className="text-[19px] font-extrabold text-shoptext">Returns</h1>
          <button
            onClick={fetchReturns}
            className="flex items-center gap-1.5 text-xs text-shopmuted hover:text-shopprimary transition-colors"
          >
            <FiRefreshCw size={13} /> Refresh
          </button>
        </div>
        <p className="text-xs text-shopmuted mb-3">
          You manage your own returns here: approve, inspect, and refund.
        </p>

        {/* Status filter tabs */}
        <div className="flex gap-1.5 overflow-x-auto pb-1 mb-3">
          {["all", "requested", "approved", "received", "refunded", "rejected"].map((s) => (
            <button
              key={s}
              onClick={() => setStatusFilter(s)}
              className={`shrink-0 px-2.5 py-1 rounded-md text-xs font-medium border transition-all ${
                statusFilter === s
                  ? "bg-shopprimary text-white border-shopprimary"
                  : "bg-white text-shopmuted border-shopborder hover:text-shoptext"
              }`}
            >
              {s === "all" ? "All" : s.charAt(0).toUpperCase() + s.slice(1)}
            </button>
          ))}
        </div>

        {/* List */}
        {returns.length === 0 ? (
          <div className="py-12 text-center bg-white rounded-lg border border-shopborder">
            <FiPackage className="w-9 h-9 mx-auto text-shopborder mb-2.5" />
            <p className="text-xs text-shopmuted">No return requests found</p>
          </div>
        ) : (
          <div className="space-y-2.5">
            {returns.map((r) => {
              const open = openId === r._id;
              const entry = r.myEntry;
              const entryStatus = entry?.status || r.status;
              const reason = REASON_LABELS[r.items?.[0]?.reason || "other"] || "Other";
              const myActions = actionsFor(entryStatus);

              return (
                <div
                  key={r._id}
                  className="bg-white rounded-lg border border-shopborder overflow-hidden"
                >
                  <button
                    onClick={() => setOpenId(open ? null : r._id)}
                    className="w-full flex items-center gap-2.5 px-3 py-2.5 text-left hover:bg-[#f8f9fd] transition-colors"
                  >
                    <div className="w-8 h-8 rounded-lg bg-shopprimarylight flex items-center justify-center text-shopprimary shrink-0">
                      <FiPackage size={15} />
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className="text-xs font-bold text-shoptext truncate">
                        Return #{r._id?.slice(-8)}
                        <span className="text-shopmuted font-medium"> · Order #{r.order?._id?.slice(-8) || "N/A"}</span>
                      </p>
                      <p className="text-[11px] text-shopmuted truncate">
                        {r.user?.name || "Customer"} · {reason} ·{" "}
                        {new Date(r.createdAt).toLocaleDateString("en-US", {
                          month: "short",
                          day: "numeric",
                        })}
                      </p>
                    </div>
                    <StatusBadge status={entryStatus} />
                    <span className={`text-shopmuted transition-transform ${open ? "rotate-180" : ""}`}>
                      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
                        <path d="M6 9l6 6 6-6" />
                      </svg>
                    </span>
                  </button>

                  {open && (
                    <div className="px-3 pb-3 pt-1 border-t border-shopborder/70">
                      {/* Key facts */}
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 mb-2.5">
                        <div className="text-xs">
                          <span className="text-shopmuted">Customer:</span>{" "}
                          <span className="font-semibold text-shoptext">
                            {r.user?.name || "N/A"}
                          </span>
                          {r.user?.email && <span className="text-shopmuted"> · {r.user.email}</span>}
                        </div>
                        <div className="text-xs">
                          <span className="text-shopmuted">Requested:</span>{" "}
                          <span className="font-semibold text-shoptext">
                            {new Date(r.createdAt).toLocaleString()}
                          </span>
                        </div>
                        <div className="text-xs">
                          <span className="text-shopmuted">Refund amount:</span>{" "}
                          <span className="font-semibold text-shoptext">
                            Rs. {Number(entry?.refundAmount || r.refundAmount || 0).toLocaleString()}
                          </span>
                        </div>
                        {entry?.rejectionReason && (
                          <div className="text-xs sm:col-span-2">
                            <span className="text-shopmuted">Rejection reason:</span>{" "}
                            <span className="font-semibold text-shopred">{entry.rejectionReason}</span>
                          </div>
                        )}
                        {r.trackingNumber && (
                          <div className="text-xs sm:col-span-2">
                            <span className="text-shopmuted">Tracking:</span>{" "}
                            <span className="font-semibold text-shoptext">{r.trackingNumber}</span>
                            {r.courier && <span className="text-shopmuted"> ({r.courier})</span>}
                          </div>
                        )}
                      </div>

                      {/* Your items */}
                      <p className="text-[10px] font-bold uppercase tracking-wider text-shopmuted mb-1.5">
                        Your items in this return
                      </p>
                      <div className="space-y-1.5">
                        {(entry?.items || []).map((item, i) => {
                          // Look up product info from the return's items list
                          const match = (r.items || []).find(
                            (ri) => String(ri.product) === String(item.product)
                          );
                          const img = match?.product?.images?.[0] || null;
                          return (
                            <div key={i} className="flex items-center gap-2.5 p-2 bg-[#f8f9fd] rounded-lg border border-shopborder/60">
                              {img ? (
                                <img src={img} alt="" className="w-10 h-10 rounded-lg object-cover" />
                              ) : (
                                <div className="w-10 h-10 rounded-lg bg-shopborder/40 flex items-center justify-center text-shopmuted">
                                  <FiPackage size={15} />
                                </div>
                              )}
                              <div className="flex-1 min-w-0">
                                <p className="text-xs font-semibold text-shoptext truncate">
                                  {match?.product?.name || "Product"}
                                </p>
                                <p className="text-[11px] text-shopmuted">Qty: {item.quantity}</p>
                              </div>
                            </div>
                          );
                        })}
                      </div>

                      {/* Customer notes/images */}
                      {r.notes && (
                        <p className="text-xs text-shopmuted mt-2 italic">"
                          {r.notes}
                        </p>
                      )}
                      {r.images?.length > 0 && (
                        <div className="flex gap-2 mt-2">
                          {r.images.map((url, i) => (
                            <img key={i} src={url} alt="Return photo" className="w-12 h-12 rounded-lg object-cover border border-shopborder/60" />
                          ))}
                        </div>
                      )}

                      {/* Action buttons */}
                      {myActions.length > 0 && (
                        <div className="flex flex-wrap gap-2 mt-3 pt-2 border-t border-shopborder/70">
                          {myActions.includes("approve") && (
                            <button
                              onClick={() => act(r._id, "approve")}
                              disabled={acting !== null}
                              className="flex items-center gap-1.5 px-3 py-1.5 bg-green-600 text-white rounded-lg text-xs font-bold hover:bg-green-700 disabled:opacity-50"
                            >
                              <FiCheckCircle size={13} /> Approve
                            </button>
                          )}
                          {myActions.includes("reject") && (
                            <>
                              <button
                                onClick={() => setRejectOpen(!rejectOpen)}
                                disabled={acting !== null}
                                className="flex items-center gap-1.5 px-3 py-1.5 bg-red-600 text-white rounded-lg text-xs font-bold hover:bg-red-700 disabled:opacity-50"
                              >
                                <FiXCircle size={13} /> Reject
                              </button>
                              {rejectOpen && (
                                <div className="w-full flex gap-2">
                                  <input
                                    value={rejectReason}
                                    onChange={(e) => setRejectReason(e.target.value)}
                                    placeholder="Reason for rejection..."
                                    className="flex-1 px-2.5 py-1.5 border border-shopborder rounded-lg text-xs focus:ring-2 focus:ring-shopprimary"
                                  />
                                  <button
                                    onClick={() => act(r._id, "reject", { rejectionReason: rejectReason })}
                                    disabled={!rejectReason.trim() || acting !== null}
                                    className="px-3 py-1.5 bg-red-600 text-white rounded-lg text-xs font-bold hover:bg-red-700 disabled:opacity-50"
                                  >
                                    Confirm
                                  </button>
                                </div>
                              )}
                            </>
                          )}
                          {myActions.includes("received") && (
                            <button
                              onClick={() => act(r._id, "received")}
                              disabled={acting !== null}
                              className="flex items-center gap-1.5 px-3 py-1.5 bg-blue-600 text-white rounded-lg text-xs font-bold hover:bg-blue-700 disabled:opacity-50"
                            >
                              <FiPackage size={13} /> Mark Received
                            </button>
                          )}
                          {myActions.includes("inspect") && (
                            <>
                              <button
                                onClick={() => setInspectOpen(!inspectOpen)}
                                disabled={acting !== null}
                                className="flex items-center gap-1.5 px-3 py-1.5 bg-purple-600 text-white rounded-lg text-xs font-bold hover:bg-purple-700 disabled:opacity-50"
                              >
                                <FiEye size={13} /> Inspect
                              </button>
                              {inspectOpen && (
                                <div className="w-full space-y-2">
                                  <div className="flex gap-2">
                                    <button
                                      onClick={() => setInspectResult("passed")}
                                      className={`px-3 py-1.5 rounded-lg text-xs font-bold ${
                                        inspectResult === "passed"
                                          ? "bg-green-600 text-white"
                                          : "bg-gray-100 text-gray-600"
                                      }`}
                                    >
                                      Passed
                                    </button>
                                    <button
                                      onClick={() => setInspectResult("failed")}
                                      className={`px-3 py-1.5 rounded-lg text-xs font-bold ${
                                        inspectResult === "failed"
                                          ? "bg-red-600 text-white"
                                          : "bg-gray-100 text-gray-600"
                                      }`}
                                    >
                                      Failed
                                    </button>
                                  </div>
                                  {inspectResult === "passed" && (
                                    <label className="flex items-center gap-2 text-xs text-shoptext">
                                      <input
                                        type="checkbox"
                                        checked={resale}
                                        onChange={(e) => setResale(e.target.checked)}
                                        className="rounded"
                                      />
                                      Item is resellable — restore stock
                                    </label>
                                  )}
                                  <input
                                    value={inspectNotes}
                                    onChange={(e) => setInspectNotes(e.target.value)}
                                    placeholder="Inspection notes (optional)..."
                                    className="w-full px-2.5 py-1.5 border border-shopborder rounded-lg text-xs focus:ring-2 focus:ring-shopprimary"
                                  />
                                  <button
                                    onClick={() =>
                                      act(r._id, "inspect", {
                                        result: inspectResult,
                                        resale,
                                        notes: inspectNotes,
                                      })
                                    }
                                    disabled={acting !== null}
                                    className="px-3 py-1.5 bg-purple-600 text-white rounded-lg text-xs font-bold hover:bg-purple-700 disabled:opacity-50"
                                  >
                                    Confirm Inspection
                                  </button>
                                </div>
                              )}
                            </>
                          )}
                          {myActions.includes("refund_start") && (
                            <>
                              <button
                                onClick={() => setFeeOpen(!feeOpen)}
                                disabled={acting !== null}
                                className="flex items-center gap-1.5 px-3 py-1.5 bg-amber-600 text-white rounded-lg text-xs font-bold hover:bg-amber-700 disabled:opacity-50"
                              >
                                <FiDollarSign size={13} /> Start Refund
                              </button>
                              {feeOpen && (
                                <div className="w-full flex gap-2">
                                  <input
                                    type="number"
                                    min="0"
                                    value={restockFee}
                                    onChange={(e) => setRestockFee(e.target.value)}
                                    placeholder="Restocking fee (optional)"
                                    className="flex-1 px-2.5 py-1.5 border border-shopborder rounded-lg text-xs focus:ring-2 focus:ring-shopprimary"
                                  />
                                  <button
                                    onClick={() =>
                                      act(r._id, "refund-start", {
                                        restockingFee: restockFee ? Number(restockFee) : 0,
                                      })
                                    }
                                    disabled={acting !== null}
                                    className="px-3 py-1.5 bg-amber-600 text-white rounded-lg text-xs font-bold hover:bg-amber-700 disabled:opacity-50"
                                  >
                                    Start
                                  </button>
                                </div>
                              )}
                            </>
                          )}
                          {myActions.includes("refund_complete") && (
                            <button
                              onClick={() => act(r._id, "refund-complete")}
                              disabled={acting !== null}
                              className="flex items-center gap-1.5 px-3 py-1.5 bg-green-700 text-white rounded-lg text-xs font-bold hover:bg-green-800 disabled:opacity-50"
                            >
                              <FiDollarSign size={13} /> Complete Refund
                            </button>
                          )}
                          {myActions.includes("complete") && (
                            <button
                              onClick={() => act(r._id, "complete")}
                              disabled={acting !== null}
                              className="flex items-center gap-1.5 px-3 py-1.5 bg-gray-700 text-white rounded-lg text-xs font-bold hover:bg-gray-800 disabled:opacity-50"
                            >
                              <FiCheckCircle size={13} /> Complete Return
                            </button>
                          )}
                        </div>
                      )}

                      {/* Timeline */}
                      <Timeline auditLog={entry?.auditLog || r.auditLog} />
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
