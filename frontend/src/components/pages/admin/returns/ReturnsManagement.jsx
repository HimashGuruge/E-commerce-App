import React, { useEffect, useState, useCallback } from "react";
import api from "@/utils/api";
import {
  FiPackage, FiAlertCircle, FiCheckCircle, FiXCircle,
  FiRefreshCw, FiInfo, FiChevronDown, FiChevronUp,
  FiMessageSquare, FiX, FiSend, FiFlag,
} from "react-icons/fi";
import { apiError, showSuccess, showWarning, confirm } from "@/utils/notify";
import { onSocketEvent } from "@/utils/socket";

const STATUS_STYLES = {
  requested: { dot: "bg-amber-500", text: "text-amber-700", label: "Requested" },
  under_review: { dot: "bg-blue-500", text: "text-blue-700", label: "Under Review" },
  approved: { dot: "bg-blue-500", text: "text-blue-700", label: "Approved" },
  return_shipped: { dot: "bg-indigo-500", text: "text-indigo-700", label: "Customer Shipped" },
  received: { dot: "bg-purple-500", text: "text-purple-700", label: "Received" },
  inspecting: { dot: "bg-purple-500", text: "text-purple-700", label: "Inspecting" },
  inspection_passed: { dot: "bg-emerald-500", text: "text-emerald-700", label: "Inspection Passed" },
  inspection_failed: { dot: "bg-red-500", text: "text-red-700", label: "Inspection Failed" },
  refund_processing: { dot: "bg-purple-500", text: "text-purple-700", label: "Refund Processing" },
  refunded: { dot: "bg-emerald-500", text: "text-emerald-700", label: "Refunded" },
  rejected: { dot: "bg-red-500", text: "text-red-700", label: "Rejected" },
  cancelled: { dot: "bg-gray-400", text: "text-gray-500", label: "Cancelled" },
  completed: { dot: "bg-emerald-500", text: "text-emerald-700", label: "Completed" },
};

function getStatusBadge(status) {
  const s = STATUS_STYLES[status] || { dot: "bg-gray-400", text: "text-gray-500", label: status || "Unknown" };
  return (
    <span className={`inline-flex items-center gap-1.5 text-xs font-semibold whitespace-nowrap ${s.text}`}>
      <span className={`w-1.5 h-1.5 rounded-full ${s.dot}`} />
      {s.label}
    </span>
  );
}

function getReasonLabel(reason) {
  const labels = {
    defective: "Defective",
    wrong_item: "Wrong Item",
    not_as_described: "Not as Described",
    damaged_on_arrival: "Damaged on Arrival",
    change_of_mind: "Change of Mind",
    other: "Other",
  };
  return labels[reason] || reason;
}

export default function ReturnsManagement() {
  const [returns, setReturns] = useState([]);
  const [loading, setLoading] = useState(true);
  const [statusFilter, setStatusFilter] = useState("all");
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [page, setPage] = useState(1);
  const [limit] = useState(10);
  const [total, setTotal] = useState(0);
  const [stats, setStats] = useState({});
  const [totalRefundAmount, setTotalRefundAmount] = useState(0);
  const [showGuide, setShowGuide] = useState(false);
  const [showFilters, setShowFilters] = useState(false);
  const [flagOpen, setFlagOpen] = useState(false);
  const [flagReturn, setFlagReturn] = useState(null);
  const [flagNote, setFlagNote] = useState("");
  const [flagging, setFlagging] = useState(false);
  const [msgTarget, setMsgTarget] = useState(null);
  const [msgSellerId, setMsgSellerId] = useState("");
  const [msgText, setMsgText] = useState("");
  const [msgSending, setMsgSending] = useState(false);

  const fetchReturns = useCallback(async () => {
    try {
      setLoading(true);
      const params = new URLSearchParams({ page, limit });
      if (statusFilter !== "all") params.append("status", statusFilter);
      if (dateFrom) params.append("dateFrom", dateFrom);
      if (dateTo) params.append("dateTo", dateTo);

      const res = await api.get(`/api/feedback/returns?${params}`);
      if (res.data.success) {
        setReturns(res.data.returns || []);
        setTotal(res.data.total || 0);
        setStats(res.data.stats || {});
        setTotalRefundAmount(res.data.totalRefundAmount || 0);
      }
    } catch (err) {
      console.error("Failed to fetch returns:", err);
      apiError(err, "Could not load return requests. Please try again.");
    } finally {
      setLoading(false);
    }
  }, [page, statusFilter, limit, dateFrom, dateTo]);

  useEffect(() => { fetchReturns(); }, [fetchReturns]);

  useEffect(() => {
    return onSocketEvent(["returns:new", "returns:updated"], () => fetchReturns());
  }, [fetchReturns]);

  const openFlag = (rr) => {
    setFlagReturn(rr);
    setFlagNote("");
    setFlagOpen(true);
  };

  const closeFlag = () => {
    setFlagReturn(null);
    setFlagNote("");
    setFlagOpen(false);
  };

  const handleFlag = async () => {
    if (!flagReturn) return;
    setFlagging(true);
    try {
      await api.post(`/api/feedback/returns/${flagReturn._id}/flag`, {
        flagNote: flagNote.trim() || undefined,
      });
      showSuccess(flagReturn.flagged ? "Flag removed." : "Return flagged.");
      closeFlag();
      fetchReturns();
    } catch (err) {
      apiError(err, "Could not flag this return. Please try again.");
    } finally {
      setFlagging(false);
    }
  };

  const openMessageSeller = (returnRequest) => {
    setMsgTarget(returnRequest);
    setMsgSellerId(returnRequest.sellers?.[0]?.id || "");
    setMsgText("");
  };

  const closeMessageSeller = () => {
    setMsgTarget(null);
    setMsgSellerId("");
    setMsgText("");
  };

  const handleSendMessage = async () => {
    if (!msgTarget || !msgText.trim()) return;
    setMsgSending(true);
    try {
      await api.post(`/api/feedback/returns/${msgTarget._id}/message`, {
        sellerId: msgSellerId || undefined,
        message: msgText.trim(),
      });
      closeMessageSeller();
      fetchReturns();
    } catch (err) {
      console.error("Failed to send message:", err);
      apiError(err, "Could not send the message to the seller. Please try again.");
    } finally {
      setMsgSending(false);
    }
  };

  if (loading && returns.length === 0) {
    return (
      <div className="p-4 md:p-6">
        <div className="max-w-7xl mx-auto">
          <div className="h-8 w-52 rounded-lg bg-slate-200/70 animate-pulse" />
          <div className="mt-6 space-y-2">
            {Array.from({ length: 8 }).map((_, i) => (
              <div key={i} className="h-10 rounded bg-slate-200/50 animate-pulse" />
            ))}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="p-4 md:p-6">
      <div className="max-w-7xl mx-auto space-y-4">
        {/* Header */}
        <div className="flex items-baseline gap-3 min-w-0">
          <h1 className="text-2xl font-display font-bold text-slate-900 tracking-tight">Returns</h1>
          <p className="text-xs font-mono text-slate-400 uppercase tracking-[0.14em] truncate">
            {total} total requests
          </p>
          <button
            onClick={fetchReturns}
            className="ml-auto flex items-center gap-1 text-xs text-slate-400 hover:text-slate-600 transition-colors"
          >
            <FiRefreshCw size={12} /> Refresh
          </button>
        </div>

        {/* Stats strip (real aggregate from API) */}
        <div className="grid grid-cols-2 sm:grid-cols-4 bg-white rounded-xl border border-slate-200/80 divide-x divide-slate-100">
          {[
            { label: "Total", value: total, dot: "bg-slate-400" },
            { label: "Pending", value: stats.pendingCount || 0, dot: "bg-amber-500" },
            { label: "Refunded", value: stats.refunded || 0, dot: "bg-emerald-500" },
            { label: "Total Refunded", value: `Rs. ${totalRefundAmount.toLocaleString()}`, dot: "bg-purple-500" },
          ].map((stat) => (
            <div key={stat.label} className="px-4 py-2.5 flex items-center justify-between gap-2">
              <span className="flex items-center gap-2 text-[11px] font-mono uppercase tracking-[0.1em] text-slate-400">
                <span className={`w-1.5 h-1.5 rounded-full ${stat.dot}`} />
                {stat.label}
              </span>
              <span className="text-base font-display font-bold text-slate-900 tabular-nums">{stat.value}</span>
            </div>
          ))}
        </div>

        {/* Quick guide */}
        <div className="bg-slate-50/80 border border-slate-200/80 rounded-lg overflow-hidden">
          <button
            onClick={() => setShowGuide((v) => !v)}
            className="w-full flex items-center justify-between px-4 py-2 text-[13px] font-medium text-slate-600 hover:bg-slate-100/70 transition-colors"
          >
            <span className="flex items-center gap-2">
              <FiInfo size={15} className="text-slate-400" />
              Monitoring only — sellers handle actions
            </span>
            {showGuide ? <FiChevronUp size={14} /> : <FiChevronDown size={14} />}
          </button>
          {showGuide && (
            <div className="px-4 pb-4 text-[13px] text-slate-600 space-y-3">
              <p>
                This page is for <strong>monitoring</strong> only. Each seller manages their own
                returns (approve, inspect, refund) from their dashboard. You can:
              </p>
              <ul className="list-disc list-inside space-y-1">
                <li><strong>Filter</strong> by status or date range.</li>
                <li><strong>Flag</strong> a return for follow-up — the seller is notified.</li>
                <li><strong>Message</strong> a seller about a specific return.</li>
              </ul>
            </div>
          )}
        </div>

        {/* Filters */}
        <div className="bg-white rounded-xl border border-slate-200/80">
          <button
            onClick={() => setShowFilters((v) => !v)}
            className="w-full flex items-center justify-between px-4 py-2 text-[13px] font-medium text-slate-600 hover:bg-slate-50 transition-colors"
          >
            <span>Filters</span>
            {showFilters ? <FiChevronUp size={14} /> : <FiChevronDown size={14} />}
          </button>
          {showFilters && (
            <div className="px-4 pb-3 pt-1 flex flex-wrap gap-3">
              <div>
                <label className="block text-[10px] font-mono uppercase text-slate-400 mb-1">From</label>
                <input
                  type="date"
                  value={dateFrom}
                  onChange={(e) => setDateFrom(e.target.value)}
                  className="px-2.5 py-1.5 border border-slate-200 rounded-lg text-xs"
                />
              </div>
              <div>
                <label className="block text-[10px] font-mono uppercase text-slate-400 mb-1">To</label>
                <input
                  type="date"
                  value={dateTo}
                  onChange={(e) => setDateTo(e.target.value)}
                  className="px-2.5 py-1.5 border border-slate-200 rounded-lg text-xs"
                />
              </div>
              <button
                onClick={() => { setDateFrom(""); setDateTo(""); setPage(1); }}
                className="mt-4 px-2.5 py-1.5 text-xs text-slate-500 hover:text-slate-700"
              >
                Clear dates
              </button>
            </div>
          )}
        </div>

        {/* Status filter tabs */}
        <div className="flex gap-1.5 overflow-x-auto pb-1">
          {["all", "requested", "under_review", "approved", "return_shipped", "received", "inspection_passed", "refund_processing", "refunded", "rejected", "cancelled", "completed"].map((status) => (
            <button
              key={status}
              onClick={() => { setStatusFilter(status); setPage(1); }}
              className={`shrink-0 px-3 py-1.5 rounded-lg text-[13px] font-medium border transition-all ${
                statusFilter === status
                  ? "bg-brand-500 text-white border-brand-500"
                  : "bg-white text-slate-600 border-slate-200 hover:border-slate-300 hover:text-slate-900"
              }`}
            >
              {status === "all" ? "All" : status.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase())}
            </button>
          ))}
        </div>

        {/* Table */}
        <div className="bg-white rounded-xl border border-slate-200/80 overflow-hidden">
          {returns.length === 0 ? (
            <div className="py-12 text-center text-sm text-slate-400">
              <FiPackage className="w-8 h-8 mx-auto mb-2 text-slate-300" />
              No return requests found
            </div>
          ) : (
            <>
              <div className="overflow-x-auto">
                <table className="w-full text-[13px]">
                  <thead className="bg-slate-50/70 sticky top-0 z-10">
                    <tr className="border-b border-slate-200/80">
                      <th className="pl-4 pr-2 py-2.5 text-left text-[10px] font-mono uppercase tracking-[0.12em] text-slate-400 font-semibold">ID</th>
                      <th className="px-2 py-2.5 text-left text-[10px] font-mono uppercase tracking-[0.12em] text-slate-400 font-semibold">Customer</th>
                      <th className="px-2 py-2.5 text-left text-[10px] font-mono uppercase tracking-[0.12em] text-slate-400 font-semibold">Order</th>
                      <th className="px-2 py-2.5 text-left text-[10px] font-mono uppercase tracking-[0.12em] text-slate-400 font-semibold">Items</th>
                      <th className="px-2 py-2.5 text-left text-[10px] font-mono uppercase tracking-[0.12em] text-slate-400 font-semibold">Sellers</th>
                      <th className="px-2 py-2.5 text-left text-[10px] font-mono uppercase tracking-[0.12em] text-slate-400 font-semibold">Reason</th>
                      <th className="px-2 py-2.5 text-right text-[10px] font-mono uppercase tracking-[0.12em] text-slate-400 font-semibold">Amount</th>
                      <th className="px-2 py-2.5 text-left text-[10px] font-mono uppercase tracking-[0.12em] text-slate-400 font-semibold">Status</th>
                      <th className="px-2 py-2.5 pr-4 text-right text-[10px] font-mono uppercase tracking-[0.12em] text-slate-400 font-semibold">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {returns.map((returnRequest) => (
                      <tr key={returnRequest._id} className={`hover:bg-slate-50/70 transition-colors ${returnRequest.flagged ? "bg-amber-50/50" : ""}`}>
                        <td className="pl-4 pr-2 py-2 font-mono font-semibold text-slate-700 whitespace-nowrap">
                          <span className="inline-flex items-center gap-1">
                            #{returnRequest._id.slice(-8)}
                            {returnRequest.flagged && <FiFlag size={12} className="text-amber-500" />}
                          </span>
                        </td>
                        <td className="px-2 py-2">
                          <p className="text-slate-900 font-medium max-w-[180px] truncate">
                            {returnRequest.user?.name || "N/A"}
                          </p>
                          <p className="text-[11px] text-slate-400 max-w-[180px] truncate">
                            {returnRequest.user?.email || ""}
                          </p>
                        </td>
                        <td className="px-2 py-2 font-mono text-slate-500 whitespace-nowrap">
                          #{returnRequest.order?._id?.slice(-8) || "N/A"}
                        </td>
                        <td className="px-2 py-2 text-slate-500 max-w-[240px]">
                          {returnRequest.items?.map((item, i) => (
                            <div key={i} className="text-xs truncate">
                              {item.product?.name?.slice(0, 20) || "Product"} ×{item.quantity}
                            </div>
                          ))}
                        </td>
                        <td className="px-2 py-2 text-slate-500 max-w-[180px]">
                          {(returnRequest.sellers || []).length ? (
                            returnRequest.sellers.map((s) => (
                              <div key={s.id} className="text-xs truncate">
                                <span className="font-medium text-slate-700">{s.name || "Seller"}</span>
                              </div>
                            ))
                          ) : (
                            <span className="text-xs text-slate-400">—</span>
                          )}
                        </td>
                        <td className="px-2 py-2 text-slate-500 whitespace-nowrap">
                          {getReasonLabel(returnRequest.items?.[0]?.reason || "other")}
                        </td>
                        <td className="px-2 py-2 text-right font-semibold text-slate-900 tabular-nums whitespace-nowrap">
                          Rs. {(returnRequest.refundAmount || 0).toLocaleString()}
                        </td>
                        <td className="px-2 py-2">
                          {getStatusBadge(returnRequest.status)}
                          {returnRequest.flagNote && (
                            <p className="text-[10px] text-amber-600 mt-0.5 max-w-[120px] truncate" title={returnRequest.flagNote}>
                              {returnRequest.flagNote}
                            </p>
                          )}
                        </td>
                        <td className="px-2 py-2 pr-4">
                          <div className="flex justify-end gap-1">
                            <button
                              onClick={() => openFlag(returnRequest)}
                              className={`px-2 py-1 rounded-md text-[11px] font-semibold transition-colors ${
                                returnRequest.flagged
                                  ? "bg-amber-50 text-amber-700 hover:bg-amber-100"
                                  : "bg-slate-50 text-slate-600 hover:bg-slate-100"
                              }`}
                              title={returnRequest.flagged ? "Remove flag" : "Flag for follow-up"}
                            >
                              <FiFlag size={12} className="inline mr-0.5" />
                              {returnRequest.flagged ? "Unflag" : "Flag"}
                            </button>
                            {(returnRequest.sellers || []).length > 0 && (
                              <button
                                onClick={() => openMessageSeller(returnRequest)}
                                className="inline-flex items-center gap-1 px-2 py-1 bg-slate-50 hover:bg-slate-100 text-slate-600 rounded-md text-[11px] font-semibold transition-colors"
                                title="Send a message to the seller about this return"
                              >
                                <FiMessageSquare size={12} />
                                Message
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {/* Pagination */}
              {total > limit && (
                <div className="border-t border-slate-100 px-4 py-2.5 flex flex-col sm:flex-row items-center justify-between gap-2">
                  <p className="text-xs text-slate-400">
                    Showing <span className="font-semibold text-slate-600">{(page - 1) * limit + 1}</span> to{" "}
                    <span className="font-semibold text-slate-600">{Math.min(page * limit, total)}</span> of{" "}
                    <span className="font-semibold text-slate-600">{total}</span> returns
                  </p>
                  <div className="flex items-center gap-2">
                    <button
                      onClick={() => setPage((p) => Math.max(1, p - 1))}
                      disabled={page === 1}
                      className="px-2.5 py-1 bg-white border border-slate-200 rounded-md text-xs text-slate-600 hover:bg-slate-50 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
                    >
                      Previous
                    </button>
                    <span className="text-xs font-mono text-slate-500 tabular-nums">
                      {page} / {Math.ceil(total / limit)}
                    </span>
                    <button
                      onClick={() => setPage((p) => Math.min(Math.ceil(total / limit), p + 1))}
                      disabled={page >= Math.ceil(total / limit)}
                      className="px-2.5 py-1 bg-white border border-slate-200 rounded-md text-xs text-slate-600 hover:bg-slate-50 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
                    >
                      Next
                    </button>
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      </div>

      {/* Flag modal */}
      {flagOpen && flagReturn && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div className="absolute inset-0 bg-black/50 backdrop-blur-sm" onClick={closeFlag} />
          <div className="relative bg-white rounded-2xl shadow-2xl w-full max-w-sm p-5">
            <div className="flex items-center justify-between mb-3">
              <h3 className="font-display font-bold text-slate-900">
                {flagReturn.flagged ? "Remove Flag" : "Flag Return"}
              </h3>
              <button onClick={closeFlag} className="p-1 rounded-md text-slate-400 hover:bg-slate-100 hover:text-slate-600 transition-colors">
                <FiX size={16} />
              </button>
            </div>
            <p className="text-[12.5px] text-slate-500 mb-3">
              Return <span className="font-mono font-semibold text-slate-700">#{flagReturn._id.slice(-8)}</span>
              · {flagReturn.user?.name || "Customer"}
            </p>
            <textarea
              value={flagNote}
              onChange={(e) => setFlagNote(e.target.value)}
              rows={3}
              placeholder={flagReturn.flagged ? "Remove the flag note..." : "Note for the seller (e.g. follow-up needed)"}
              className="w-full px-3 py-2 rounded-lg border border-slate-200 text-sm resize-none focus:outline-none focus:ring-2 focus:ring-brand-500/30 focus:border-brand-500"
            />
            <div className="flex justify-end gap-2 mt-4">
              <button
                onClick={closeFlag}
                className="px-3 py-1.5 rounded-lg text-[13px] font-medium text-slate-500 hover:bg-slate-100 transition-colors"
              >
                Cancel
              </button>
              <button
                onClick={handleFlag}
                disabled={flagging}
                className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-600 text-white text-[13px] font-semibold transition-colors disabled:opacity-50"
              >
                <FiFlag size={13} />
                {flagging ? "Saving…" : flagReturn.flagged ? "Remove Flag" : "Flag Return"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Message Seller modal */}
      {msgTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div className="absolute inset-0 bg-black/50 backdrop-blur-sm" onClick={closeMessageSeller} />
          <div className="relative bg-white rounded-2xl shadow-2xl w-full max-w-md p-5">
            <div className="flex items-center justify-between mb-3">
              <h3 className="font-display font-bold text-slate-900">Message Seller</h3>
              <button onClick={closeMessageSeller} className="p-1 rounded-md text-slate-400 hover:bg-slate-100 hover:text-slate-600 transition-colors">
                <FiX size={16} />
              </button>
            </div>
            <p className="text-[12.5px] text-slate-500 mb-3">
              Return <span className="font-mono font-semibold text-slate-700">#{msgTarget._id.slice(-8)}</span>{" "}
              · Order <span className="font-mono font-semibold text-slate-700">#{msgTarget.order?._id?.slice(-8) || "—"}</span>
            </p>
            {(msgTarget.sellers || []).length > 1 && (
              <div className="mb-3">
                <label className="block text-[11px] font-mono uppercase tracking-[0.1em] text-slate-400 mb-1">
                  Send to
                </label>
                <select
                  value={msgSellerId}
                  onChange={(e) => setMsgSellerId(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 text-sm focus:outline-none focus:ring-2 focus:ring-brand-500/30 focus:border-brand-500"
                >
                  {msgTarget.sellers.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name || "Seller"}
                    </option>
                  ))}
                </select>
              </div>
            )}
            <textarea
              value={msgText}
              onChange={(e) => setMsgText(e.target.value)}
              rows={4}
              placeholder="Write a message about this return (e.g. return address, deadline, questions)…"
              className="w-full px-3 py-2 rounded-lg border border-slate-200 text-sm resize-none focus:outline-none focus:ring-2 focus:ring-brand-500/30 focus:border-brand-500"
            />
            <p className="text-[11px] text-slate-400 mt-1.5">
              Delivered to the seller's dashboard inbox with a live notification.
            </p>
            <div className="flex justify-end gap-2 mt-4">
              <button
                onClick={closeMessageSeller}
                className="px-3 py-1.5 rounded-lg text-[13px] font-medium text-slate-500 hover:bg-slate-100 transition-colors"
              >
                Cancel
              </button>
              <button
                onClick={handleSendMessage}
                disabled={msgSending || !msgText.trim()}
                className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg bg-brand-500 hover:bg-brand-600 text-white text-[13px] font-semibold transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
              >
                <FiSend size={13} />
                {msgSending ? "Sending…" : "Send Message"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
