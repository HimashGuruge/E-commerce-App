import React, { useState, useEffect } from "react";
import { useNavigate, useParams } from "react-router-dom";
import api from "@/utils/api";
import { apiError, showSuccess, showWarning } from "@/utils/notify";
import uploadToMedia from "@/components/utils/Mediaupload";
import {
  FiPackage, FiCheckCircle, FiXCircle, FiAlertTriangle,
  FiImage, FiTrash2, FiLoader,
} from "react-icons/fi";

const REASONS = [
  "defective", "wrong_item", "not_as_described",
  "damaged_on_arrival", "change_of_mind", "other",
];

const REASON_LABELS = Object.fromEntries(
  REASONS.map((r) => [r, r.replace("_", " ").replace(/\b\w/g, (c) => c.toUpperCase())])
);

export default function ReturnRequestPage() {
  const navigate = useNavigate();
  const { orderId } = useParams();
  const [order, setOrder] = useState(null);
  const [loading, setLoading] = useState(true);

  // Which items the customer wants to return + how many
  // key = "productId|variantId"
  const [selectedItems, setSelectedItems] = useState({}); // { key: qty }
  const [reason, setReason] = useState("change_of_mind");
  const [reasonText, setReasonText] = useState("");
  const [notes, setNotes] = useState("");
  const [images, setImages] = useState([]); // array of URLs
  const [uploading, setUploading] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    fetchOrder();
  }, [orderId]);

  const itemKey = (item) => `${item.product}|${item.variant || ""}`;

  const fetchOrder = async () => {
    try {
      setLoading(true);
      const res = await api.get(`/api/orders/${orderId}`);
      if (res.data.success) setOrder(res.data.order);
    } catch (err) {
      console.error("Failed to fetch order:", err);
      apiError(err, "We could not find this order. Please check the link and try again.");
    } finally {
      setLoading(false);
    }
  };

  const toggleItem = (key, maxQty) => {
    setSelectedItems((prev) => {
      if (prev[key] !== undefined) {
        const next = { ...prev };
        delete next[key];
        return next;
      }
      return { ...prev, [key]: 1 };
    });
  };

  const setItemQty = (key, qty, maxQty) => {
    const clamped = Math.max(1, Math.min(Number(qty) || 1, maxQty));
    setSelectedItems((prev) => ({ ...prev, [key]: clamped }));
  };

  const handleImageUpload = async (e) => {
    const files = Array.from(e.target.files || []).slice(0, 4 - images.length);
    e.target.value = "";
    if (!files.length) return;
    setUploading(true);
    try {
      for (const file of files) {
        const url = await uploadToMedia(file, "media");
        if (url) setImages((prev) => [...prev, url]);
      }
    } catch (err) {
      showWarning("Image upload failed. Please try a smaller image.");
    } finally {
      setUploading(false);
    }
  };

  const removeImage = (idx) => {
    setImages((prev) => prev.filter((_, i) => i !== idx));
  };

  const handleSubmit = async () => {
    const selected = Object.entries(selectedItems);
    if (!selected.length) {
      showWarning("Please select at least one item to return.");
      return;
    }
    if (reason === "other" && !reasonText.trim()) {
      showWarning("Please specify your return reason.");
      return;
    }

    // Build items payload from the selected subset
    const items = [];
    for (const [key, qty] of selected) {
      const [pid, vid] = key.split("|");
      const item = (order.items || []).find(
        (i) => String(i.product) === pid && String(i.variant || "") === vid
      );
      if (!item) continue;
      items.push({
        product: item.product,
        variant: item.variant || undefined,
        quantity: qty,
        reason,
        description: reason === "other" ? reasonText.trim() : notes.trim() || undefined,
      });
    }

    setSubmitting(true);
    try {
      const res = await api.post("/api/feedback/returns/initiate", {
        order: orderId,
        items,
        notes: notes.trim() || undefined,
        images,
      });
      if (res.data.success) {
        showSuccess("Return request submitted!");
        navigate("/orders");
      }
    } catch (err) {
      console.error("Failed to submit return:", err);
      apiError(err, "Could not submit your return request. Please try again.");
    } finally {
      setSubmitting(false);
    }
  };

  if (loading) {
    return (
      <div className="min-h-screen bg-gray-50 flex items-center justify-center">
        <div className="text-center">
          <div className="w-16 h-16 border-4 border-brand-200 border-t-brand-600 rounded-full animate-spin mx-auto mb-4"></div>
          <p className="text-gray-600 font-medium">Loading order...</p>
        </div>
      </div>
    );
  }

  if (!order) {
    return (
      <div className="min-h-screen bg-gray-50 flex items-center justify-center">
        <div className="text-center">
          <FiPackage className="w-16 h-16 text-gray-300 mx-auto mb-4" />
          <p className="text-gray-500 font-medium">Order not found</p>
        </div>
      </div>
    );
  }

  const totalRefund = order.items
    .filter((i) => selectedItems[itemKey(i)] !== undefined)
    .reduce((sum, i) => {
      const qty = selectedItems[itemKey(i)] || 0;
      return sum + (i.sellingPrice || i.price || 0) * qty;
    }, 0);

  return (
    <div className="min-h-screen bg-gray-50 p-6">
      <div className="max-w-3xl mx-auto">
        {/* Header */}
        <div className="mb-8">
          <button
            onClick={() => navigate("/orders")}
            className="flex items-center gap-2 text-sm text-gray-600 hover:text-gray-900 mb-4"
          >
            <FiCheckCircle size={16} />
            Back to Orders
          </button>
          <h1 className="text-3xl font-black text-gray-900">Request Return</h1>
          <p className="text-gray-600 mt-2">Order #{orderId.slice(-8)}</p>
        </div>

        {/* Select items to return */}
        <div className="bg-white rounded-xl p-6 shadow-sm border border-gray-200 mb-8">
          <h2 className="text-lg font-bold text-gray-900 mb-4">Select Items to Return</h2>
          <p className="text-sm text-gray-500 mb-4">
            Check the items you want to return and set the quantity for each.
          </p>
          <div className="space-y-3">
            {order.items?.map((item) => {
              const key = itemKey(item);
              const selected = selectedItems[key] !== undefined;
              const qty = selectedItems[key] || 0;
              const maxQty = item.quantity;
              return (
                <div
                  key={key}
                  className={`flex items-center gap-3 p-3 rounded-lg border-2 transition-all ${
                    selected
                      ? "border-brand-500 bg-brand-50"
                      : "border-gray-200 bg-gray-50"
                  }`}
                >
                  {/* Checkbox */}
                  <button
                    type="button"
                    onClick={() => toggleItem(key, maxQty)}
                    className={`w-6 h-6 rounded-md border-2 flex items-center justify-center shrink-0 transition-all ${
                      selected
                        ? "bg-brand-600 border-brand-600 text-white"
                        : "border-gray-300 bg-white"
                    }`}
                    aria-label={selected ? "Deselect item" : "Select item"}
                  >
                    {selected && <FiCheckCircle size={14} />}
                  </button>

                  {/* Image */}
                  <img
                    src={item.image || "https://placehold.co/100"}
                    alt={item.name || "Product"}
                    className="w-14 h-14 object-cover rounded-lg shrink-0"
                  />

                  {/* Name + price */}
                  <div className="flex-1 min-w-0">
                    <p className="font-medium text-gray-900 truncate">{item.name}</p>
                    <p className="text-sm text-gray-500">
                      Rs. {(item.sellingPrice || item.price || 0).toLocaleString()} each
                    </p>
                  </div>

                  {/* Quantity selector (only when selected) */}
                  {selected && (
                    <div className="flex items-center gap-1.5 shrink-0">
                      <span className="text-xs text-gray-500">Qty</span>
                      <input
                        type="number"
                        min={1}
                        max={maxQty}
                        value={qty}
                        onChange={(e) => setItemQty(key, e.target.value, maxQty)}
                        className="w-16 px-2 py-1.5 border border-gray-300 rounded-lg text-center text-sm focus:ring-2 focus:ring-brand-500 focus:border-transparent"
                      />
                      <span className="text-xs text-gray-400">/ {maxQty}</span>
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          {/* Refund summary */}
          {totalRefund > 0 && (
            <div className="mt-4 pt-4 border-t border-gray-200 flex items-center justify-between">
              <span className="text-sm font-medium text-gray-700">Estimated refund</span>
              <span className="text-lg font-bold text-green-700">
                Rs. {totalRefund.toLocaleString()}
              </span>
            </div>
          )}
        </div>

        {/* Return details form */}
        <div className="bg-white rounded-xl p-6 shadow-sm border border-gray-200">
          <h2 className="text-lg font-bold text-gray-900 mb-6 flex items-center gap-2">
            <FiAlertTriangle className="text-yellow-500" />
            Return Details
          </h2>

          {/* Reason */}
          <div className="mb-6">
            <label className="block text-sm font-bold text-gray-700 mb-3">Reason for Return</label>
            <div className="grid grid-cols-2 md:grid-cols-3 gap-3">
              {REASONS.map((r) => (
                <button
                  key={r}
                  type="button"
                  onClick={() => setReason(r)}
                  className={`p-3 rounded-lg border-2 text-sm font-bold transition-all ${
                    reason === r
                      ? "border-brand-600 bg-brand-50 text-brand-700"
                      : "border-gray-200 hover:border-gray-300"
                  }`}
                >
                  {REASON_LABELS[r]}
                </button>
              ))}
            </div>
          </div>

          {/* Reason text (when "other") */}
          {reason === "other" && (
            <div className="mb-6">
              <label className="block text-sm font-bold text-gray-700 mb-2">Please specify your reason</label>
              <textarea
                value={reasonText}
                onChange={(e) => setReasonText(e.target.value)}
                placeholder="Describe your return reason..."
                className="w-full px-4 py-3 border border-gray-300 rounded-lg focus:ring-2 focus:ring-brand-500 focus:border-transparent resize-none"
                rows={3}
              />
              {reasonText.length > 500 && (
                <p className="mt-2 text-xs text-red-600">Please keep your reason under 500 characters.</p>
              )}
            </div>
          )}

          {/* Images */}
          <div className="mb-6">
            <label className="block text-sm font-bold text-gray-700 mb-3">
              Photos (up to 4, optional)
            </label>
            <div className="flex flex-wrap gap-3 mb-3">
              {images.map((url, idx) => (
                <div key={idx} className="relative group">
                  <img
                    src={url}
                    alt={`Return photo ${idx + 1}`}
                    className="w-20 h-20 object-cover rounded-lg border border-gray-200"
                  />
                  <button
                    type="button"
                    onClick={() => removeImage(idx)}
                    className="absolute -top-1.5 -right-1.5 w-5 h-5 bg-red-500 text-white rounded-full flex items-center justify-center text-xs"
                    aria-label="Remove image"
                  >
                    <FiTrash2 size={10} />
                  </button>
                </div>
              ))}
              {uploading && (
                <div className="w-20 h-20 flex items-center justify-center rounded-lg border border-gray-200 bg-gray-50">
                  <FiLoader className="animate-spin text-gray-400" size={20} />
                </div>
              )}
            </div>
            <label className="inline-flex items-center gap-2 px-4 py-2.5 border border-gray-300 rounded-lg text-sm font-medium text-gray-700 hover:bg-gray-50 cursor-pointer transition-all">
              <FiImage className="text-gray-400" size={16} />
              Add photos
              <input
                type="file"
                accept="image/*"
                multiple
                onChange={handleImageUpload}
                className="hidden"
              />
            </label>
          </div>

          {/* Notes */}
          <div className="mb-6">
            <label className="block text-sm font-bold text-gray-700 mb-2">Additional Notes (Optional)</label>
            <textarea
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Any other information about your return..."
              className="w-full px-4 py-3 border border-gray-300 rounded-lg focus:ring-2 focus:ring-brand-500 focus:border-transparent resize-none"
              rows={3}
            />
            {notes.length > 1000 && (
              <p className="mt-2 text-xs text-red-600">Please keep additional notes under 1000 characters.</p>
            )}
          </div>

          {/* Submit */}
          <button
            onClick={handleSubmit}
            disabled={submitting || !Object.keys(selectedItems).length}
            className={`w-full px-6 py-4 rounded-xl font-bold transition-all shadow-lg hover:shadow-xl ${
              submitting || !Object.keys(selectedItems).length
                ? "bg-gray-300 text-gray-500 cursor-not-allowed"
                : "bg-brand-600 text-white hover:bg-brand-700"
            }`}
          >
            {submitting ? (
              <span className="flex items-center justify-center gap-2">
                <FiLoader className="animate-spin" />
                Submitting...
              </span>
            ) : (
              "Submit Return Request"
            )}
          </button>
        </div>

        {/* Refund info */}
        <div className="mt-6 bg-blue-50 border border-blue-200 rounded-xl p-6">
          <h3 className="font-bold text-gray-900 mb-3 flex items-center gap-2">
            <FiCheckCircle className="text-blue-600" />
            Refund Information
          </h3>
          <ul className="space-y-2 text-sm text-gray-700">
            <li className="flex items-start gap-2">
              <span className="text-blue-500 mt-1">•</span>
              The seller will review your request and respond within 24 hours.
            </li>
            <li className="flex items-start gap-2">
              <span className="text-blue-500 mt-1">•</span>
              Once approved, you will ship the item(s) back to the seller.
            </li>
            <li className="flex items-start gap-2">
              <span className="text-blue-500 mt-1">•</span>
              Refunds are processed within 5-7 business days after inspection.
            </li>
          </ul>
        </div>
      </div>
    </div>
  );
}
