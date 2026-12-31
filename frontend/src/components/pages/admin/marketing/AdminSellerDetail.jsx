import { useState, useEffect, useCallback } from "react";
import { useParams, useNavigate } from "react-router-dom";
import { FiArrowLeft, FiPackage, FiShoppingCart, FiStar, FiCheck, FiX, FiToggleLeft, FiPercent, FiRefreshCw, FiExternalLink, FiClock } from "react-icons/fi";
import api from "@/utils/api";
import Swal from "sweetalert2";
import { apiError, showSuccess, confirm, swalTheme } from "@/utils/notify";

const statusColors = {
  pending: "bg-yellow-100 text-yellow-700",
  approved: "bg-green-100 text-green-700",
  rejected: "bg-red-100 text-red-700",
  suspended: "bg-slate-100 text-slate-700",
};

const tabs = [
  { key: "products", label: "Products", icon: FiPackage },
  { key: "orders", label: "Orders", icon: FiShoppingCart },
  { key: "reviews", label: "Reviews", icon: FiStar },
  { key: "history", label: "Commission History", icon: FiClock },
];

export default function AdminSellerDetail() {
  const { sellerId } = useParams();
  const navigate = useNavigate();
  const [seller, setSeller] = useState(null);
  const [products, setProducts] = useState([]);
  const [feedbackStats, setFeedbackStats] = useState([]);
  const [orderStats, setOrderStats] = useState({ totalOrders: 0, deliveredOrders: 0, pendingOrders: 0 });
  const [recentOrders, setRecentOrders] = useState([]);
  const [loading, setLoading] = useState(true);
  const [activeTab, setActiveTab] = useState("products");

  const fetchDetail = useCallback(async () => {
    if (!sellerId) return;
    setLoading(true);
    try {
      const res = await api.get(`/api/sellers/admin/${sellerId}/detail`);
      if (res.data?.success) {
        setSeller(res.data.seller);
        setProducts(res.data.products || []);
        setFeedbackStats(res.data.feedbackStats || []);
        setOrderStats(res.data.orderStats || { totalOrders: 0, deliveredOrders: 0, pendingOrders: 0 });
        setRecentOrders(res.data.recentOrders || []);
      }
    } catch (err) {
      console.error("Failed to load seller detail:", err);
      apiError(err, "Could not load seller details. Please try again.");
    } finally {
      setLoading(false);
    }
  }, [sellerId]);

  useEffect(() => { fetchDetail(); }, [fetchDetail]);

  const handleApproveProduct = async (productId, name) => {
    const result = await confirm({
      title: "Approve Product?",
      text: `Approve "${name}" to be visible in the store?`,
      confirmText: "Approve",
    });
    if (!result.isConfirmed) return;
    try {
      await api.put(`/api/products/${productId}/approve`);
      showSuccess("Product approved.");
      fetchDetail();
    } catch (err) {
      apiError(err, "Could not approve this product. Please try again.");
    }
  };

  const handleSuspend = async () => {
    const result = await confirm({
      title: "Suspend Store?",
      text: `Suspend "${seller?.shopName}"? They will not be able to sell until re-activated.`,
      danger: true,
      confirmText: "Suspend",
    });
    if (!result.isConfirmed) return;
    try {
      await api.put(`/api/sellers/admin/${sellerId}/suspend`);
      showSuccess("Store suspended.");
      fetchDetail();
    } catch (err) {
      apiError(err, "Could not suspend this store. Please try again.");
    }
  };

  const handleCommission = async () => {
    const currentRate = seller?.commissionRate ?? 0;
    const currentMode = seller?.commissionMode || "deduct";
    const { value } = await Swal.fire({
      ...swalTheme,
      title: "Commission Settings",
      html: `
        <div style="text-align:left; display:grid; gap:14px;">
          <div>
            <label style="display:block; font-size:12px; font-weight:600; color:#475569; margin-bottom:4px;">Commission rate (%)</label>
            <input id="swal-commission-rate" type="number" min="0" max="100" step="0.5" value="${currentRate}"
              style="width:100%; padding:8px 10px; border:1px solid #cbd5e1; border-radius:8px; font-size:14px; box-sizing:border-box;" />
          </div>
          <div>
            <label style="display:block; font-size:12px; font-weight:600; color:#475569; margin-bottom:4px;">Commission mode</label>
            <select id="swal-commission-mode"
              style="width:100%; padding:8px 10px; border:1px solid #cbd5e1; border-radius:8px; font-size:14px; box-sizing:border-box;">
              <option value="deduct" ${currentMode === "deduct" ? "selected" : ""}>Deduct from payouts</option>
              <option value="seller_pays" ${currentMode === "seller_pays" ? "selected" : ""}>Seller pays separately</option>
            </select>
            <p id="swal-commission-mode-help" style="font-size:12px; color:#64748b; margin:6px 0 0;"></p>
          </div>
          <p style="font-size:12px; color:#94a3b8; margin:0;">Changing the mode or rate never affects past orders — each order keeps the commission captured when it was placed.</p>
        </div>
      `,
      focusConfirm: false,
      showCancelButton: true,
      confirmButtonText: "Save",
      didOpen: () => {
        const sel = document.getElementById("swal-commission-mode");
        const help = document.getElementById("swal-commission-mode-help");
        const updateHelp = () => {
          help.textContent = sel.value === "seller_pays"
            ? "Nothing is deducted from payouts. The seller remits commission separately and submits proof for admin verification."
            : "Commission is deducted automatically from each payout batch.";
        };
        sel.addEventListener("change", updateHelp);
        updateHelp();
      },
      preConfirm: () => {
        const rate = Number(document.getElementById("swal-commission-rate").value);
        const mode = document.getElementById("swal-commission-mode").value;
        if (!Number.isFinite(rate) || rate < 0 || rate > 100) {
          Swal.showValidationMessage("Rate must be a number between 0 and 100");
          return false;
        }
        return { rate, mode };
      },
    });
    if (!value) return;
    try {
      await api.put(`/api/sellers/admin/${sellerId}/commission`, { commissionRate: value.rate, commissionMode: value.mode });
      showSuccess("Commission settings updated.");
      fetchDetail();
    } catch (err) {
      apiError(err, "Could not update the commission settings. Please try again.");
    }
  };

  const feedbackCount = (status) => {
    const found = feedbackStats.find((f) => f._id === status);
    return found ? found.count : 0;
  };

  if (loading) {
    return (
      <div className="p-6 flex items-center justify-center h-64">
        <div className="w-10 h-10 border-4 border-brand-500 border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }

  if (!seller) {
    return (
      <div className="p-6">
        <button onClick={() => navigate("/admin/dashboard/sellers")} className="flex items-center gap-2 text-slate-600 hover:text-slate-900 mb-4">
          <FiArrowLeft className="w-4 h-4" /> Back to Sellers
        </button>
        <p className="text-slate-500">Seller not found.</p>
      </div>
    );
  }

  const getTabContent = () => {
    switch (activeTab) {
      case "products":
        return (
          <div className="bg-white rounded-xl shadow-sm border border-slate-100 overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-100">
                    <th className="text-left px-4 py-3 font-medium text-slate-600">Product</th>
                    <th className="text-left px-4 py-3 font-medium text-slate-600">Price</th>
                    <th className="text-left px-4 py-3 font-medium text-slate-600">Stock</th>
                    <th className="text-left px-4 py-3 font-medium text-slate-600">Status</th>
                    <th className="text-left px-4 py-3 font-medium text-slate-600">Approval</th>
                    <th className="text-right px-4 py-3 font-medium text-slate-600">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-50">
                  {products.length === 0 ? (
                    <tr><td colSpan={6} className="px-4 py-8 text-center text-slate-400">No products yet</td></tr>
                  ) : products.map((p) => (
                    <tr key={p._id} className="hover:bg-slate-50 transition-colors">
                      <td className="px-4 py-3">
                        <div className="flex items-center gap-3">
                          <img src={p.images?.[0] || "https://img.lazcdn.com/static/lk/p/default-product.jpg"} alt={p.name} className="w-10 h-10 rounded-lg object-cover" />
                          <span className="font-medium text-slate-800 truncate max-w-[200px]">{p.name}</span>
                        </div>
                      </td>
                      <td className="px-4 py-3 text-slate-600">Rs. {(p.sellingPrice || p.price || 0).toLocaleString()}</td>
                      <td className="px-4 py-3">
                        <span className={`text-xs font-medium px-2 py-0.5 rounded ${p.stock > 10 ? "bg-green-100 text-green-700" : p.stock > 0 ? "bg-amber-100 text-amber-700" : "bg-red-100 text-red-700"}`}>
                          {p.stock}
                        </span>
                      </td>
                      <td className="px-4 py-3">
                        <span className={`text-xs px-2 py-0.5 rounded font-medium capitalize ${p.status === "active" ? "bg-green-100 text-green-700" : "bg-slate-100 text-slate-600"}`}>
                          {p.status}
                        </span>
                      </td>
                      <td className="px-4 py-3">
                        {p.approvedByAdmin ? (
                          <span className="text-xs text-green-600 font-medium">Approved</span>
                        ) : (
                          <span className="text-xs text-amber-600 font-medium">Pending</span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-right">
                        <div className="flex items-center justify-end gap-1">
                          {!p.approvedByAdmin && (
                            <button onClick={() => handleApproveProduct(p._id, p.name)} className="p-1.5 text-green-600 hover:bg-green-50 rounded-lg transition" title="Approve">
                              <FiCheck className="w-4 h-4" />
                            </button>
                          )}
                          <button onClick={() => navigate(`/admin/dashboard/editproducts/${p._id}`)} className="p-1.5 text-brand-600 hover:bg-brand-50 rounded-lg transition" title="Edit">
                            <FiExternalLink className="w-4 h-4" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        );
      case "orders":
        return (
          <div className="bg-white rounded-xl shadow-sm border border-slate-100 overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-100">
                    <th className="text-left px-4 py-3 font-medium text-slate-600">Order ID</th>
                    <th className="text-left px-4 py-3 font-medium text-slate-600">Status</th>
                    <th className="text-left px-4 py-3 font-medium text-slate-600">Total</th>
                    <th className="text-left px-4 py-3 font-medium text-slate-600">Date</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-50">
                  {recentOrders.length === 0 ? (
                    <tr><td colSpan={4} className="px-4 py-8 text-center text-slate-400">No orders yet</td></tr>
                  ) : recentOrders.map((o) => (
                    <tr key={o._id} className="hover:bg-slate-50 transition-colors">
                      <td className="px-4 py-3 text-slate-600 font-mono text-xs">{o._id.slice(-8)}</td>
                      <td className="px-4 py-3">
                        <span className={`text-xs font-medium px-2 py-0.5 rounded capitalize ${
                          o.orderStatus === "delivered" ? "bg-green-100 text-green-700" :
                          o.orderStatus === "cancelled" ? "bg-red-100 text-red-700" :
                          o.orderStatus === "shipped" ? "bg-blue-100 text-blue-700" :
                          "bg-amber-100 text-amber-700"
                        }`}>{o.orderStatus}</span>
                      </td>
                      <td className="px-4 py-3 text-slate-600">Rs. {(o.totalPrice || 0).toLocaleString()}</td>
                      <td className="px-4 py-3 text-slate-400 text-xs">{new Date(o.createdAt).toLocaleDateString("en-LK", { day: "numeric", month: "short", year: "numeric" })}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        );
      case "reviews":
        return (
          <div className="grid grid-cols-3 gap-4 mb-4">
            <div className="bg-white rounded-xl p-4 shadow-sm border border-slate-100 text-center">
              <p className="text-2xl font-bold text-slate-900">{feedbackCount("approved")}</p>
              <p className="text-xs text-slate-500 mt-1">Approved</p>
            </div>
            <div className="bg-white rounded-xl p-4 shadow-sm border border-slate-100 text-center">
              <p className="text-2xl font-bold text-amber-600">{feedbackCount("pending")}</p>
              <p className="text-xs text-slate-500 mt-1">Pending</p>
            </div>
            <div className="bg-white rounded-xl p-4 shadow-sm border border-slate-100 text-center">
              <p className="text-2xl font-bold text-red-600">{feedbackCount("rejected")}</p>
              <p className="text-xs text-slate-500 mt-1">Rejected</p>
            </div>
          </div>
        );
      case "history": {
        const rateHistory = seller?.rateHistory || [];
        const modeHistory = seller?.modeHistory || [];
        const fmtDate = (d) => new Date(d).toLocaleString("en-LK", {
          day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit",
        });
        const modeLabel = (m) => (m === "seller_pays" ? "Seller pays" : "Deduct from payouts");
        return (
          <div className="grid gap-4">
            <div className="bg-white rounded-xl shadow-sm border border-slate-100 overflow-hidden">
              <div className="px-4 py-3 border-b border-slate-100">
                <h3 className="text-sm font-semibold text-slate-800">Commission rate changes</h3>
                <p className="text-xs text-slate-400 mt-0.5">Every rate change is recorded here. Past orders keep the rate captured when they were placed.</p>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="bg-slate-50 border-b border-slate-100">
                      <th className="text-left px-4 py-2.5 font-medium text-slate-600">From</th>
                      <th className="text-left px-4 py-2.5 font-medium text-slate-600">To</th>
                      <th className="text-left px-4 py-2.5 font-medium text-slate-600">Changed by</th>
                      <th className="text-left px-4 py-2.5 font-medium text-slate-600">When</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-50">
                    {rateHistory.length === 0 ? (
                      <tr><td colSpan={4} className="px-4 py-8 text-center text-slate-400">No rate changes recorded yet</td></tr>
                    ) : [...rateHistory].reverse().map((h, i) => (
                      <tr key={`rate-${i}`} className="hover:bg-slate-50 transition-colors">
                        <td className="px-4 py-2.5 text-slate-600">{h.from}%</td>
                        <td className="px-4 py-2.5 font-medium text-slate-800">{h.to}%</td>
                        <td className="px-4 py-2.5 text-slate-600">{h.changedBy?.name || "—"}</td>
                        <td className="px-4 py-2.5 text-slate-400 text-xs">{fmtDate(h.changedAt)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
            <div className="bg-white rounded-xl shadow-sm border border-slate-100 overflow-hidden">
              <div className="px-4 py-3 border-b border-slate-100">
                <h3 className="text-sm font-semibold text-slate-800">Commission mode changes</h3>
                <p className="text-xs text-slate-400 mt-0.5">Mode changes only affect future payouts — collected rows and past orders are never reclassified.</p>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="bg-slate-50 border-b border-slate-100">
                      <th className="text-left px-4 py-2.5 font-medium text-slate-600">From</th>
                      <th className="text-left px-4 py-2.5 font-medium text-slate-600">To</th>
                      <th className="text-left px-4 py-2.5 font-medium text-slate-600">Changed by</th>
                      <th className="text-left px-4 py-2.5 font-medium text-slate-600">When</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-50">
                    {modeHistory.length === 0 ? (
                      <tr><td colSpan={4} className="px-4 py-8 text-center text-slate-400">No mode changes recorded yet</td></tr>
                    ) : [...modeHistory].reverse().map((h, i) => (
                      <tr key={`mode-${i}`} className="hover:bg-slate-50 transition-colors">
                        <td className="px-4 py-2.5 text-slate-600">{modeLabel(h.from)}</td>
                        <td className="px-4 py-2.5 font-medium text-slate-800">{modeLabel(h.to)}</td>
                        <td className="px-4 py-2.5 text-slate-600">{h.changedBy?.name || "—"}</td>
                        <td className="px-4 py-2.5 text-slate-400 text-xs">{fmtDate(h.changedAt)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        );
      }
      default:
        return null;
    }
  };

  return (
    <div className="p-4 md:p-6 space-y-6">
      {/* Header */}
      <div className="flex items-center justify-between">
        <button onClick={() => navigate("/admin/dashboard/sellers")} className="flex items-center gap-2 text-slate-600 hover:text-slate-900 transition-colors">
          <FiArrowLeft className="w-4 h-4" /> Back to Sellers
        </button>
        <button onClick={fetchDetail} className="flex items-center gap-2 px-3 py-2 text-slate-600 hover:bg-slate-100 rounded-xl transition-all text-sm">
          <FiRefreshCw className={`w-4 h-4 ${loading ? "animate-spin" : ""}`} /> Refresh
        </button>
      </div>

      {/* Seller Profile Card */}
      <div className="bg-white rounded-2xl shadow-sm border border-slate-100 overflow-hidden">
        {seller.shopBanner && (
          <div className="h-32 bg-gradient-to-r from-brand-500 to-brand-700">
            <img src={seller.shopBanner} alt="" className="w-full h-full object-cover opacity-40" />
          </div>
        )}
        <div className={`p-6 ${!seller.shopBanner ? "pt-6" : "-mt-12"}`}>
          <div className="flex flex-col sm:flex-row items-start gap-4">
            <div className="w-16 h-16 rounded-full bg-brand-100 flex items-center justify-center text-brand-700 font-bold text-xl flex-shrink-0 border-4 border-white shadow-sm">
              {seller.shopLogo ? (
                <img src={seller.shopLogo} alt={seller.shopName} className="w-full h-full rounded-full object-cover" />
              ) : (
                seller.shopName?.charAt(0).toUpperCase() || "S"
              )}
            </div>
            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-3 flex-wrap">
                <h1 className="text-xl font-bold text-slate-900">{seller.shopName}</h1>
                <span className={`text-xs px-2 py-0.5 rounded-full font-medium capitalize ${statusColors[seller.status]}`}>
                  {seller.status}
                </span>
              </div>
              <p className="text-sm text-slate-500 mt-1">{seller.user?.name || seller.ownerName} • {seller.ownerPhone}</p>
              <p className="text-xs text-slate-400 mt-0.5">{seller.user?.email} • {seller.businessType}</p>
              {seller.shopDescription && <p className="text-sm text-slate-600 mt-2">{seller.shopDescription}</p>}
            </div>
            <div className="flex items-center gap-2 flex-shrink-0">
              <span
                className={`text-xs px-2 py-1 rounded-lg font-medium ${
                  seller.commissionMode === "seller_pays"
                    ? "bg-amber-50 text-amber-700"
                    : "bg-slate-100 text-slate-600"
                }`}
                title="Commission mode: how the platform collects its cut"
              >
                {seller.commissionMode === "seller_pays" ? "Seller pays" : "Deduct"}
              </span>
              {!seller.commissionRateExplicit && (
                <span
                  className="text-xs px-2 py-1 rounded-lg font-medium bg-blue-50 text-blue-700"
                  title="No rate was ever set for this seller — the platform default rate applies on first approval"
                >
                  Default
                </span>
              )}
              <button onClick={handleCommission} title="Edit commission rate and mode" className="flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-brand-600 bg-brand-50 hover:bg-brand-100 rounded-lg transition">
                <FiPercent className="w-3.5 h-3.5" /> {seller.commissionRate}%
              </button>
              {seller.status === "approved" && (
                <button onClick={handleSuspend} className="flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-red-600 bg-red-50 hover:bg-red-100 rounded-lg transition">
                  <FiToggleLeft className="w-3.5 h-3.5" /> Suspend
                </button>
              )}
            </div>
          </div>
          <div className="flex items-center gap-6 mt-4 text-xs text-slate-400 border-t border-slate-100 pt-4">
            <span>Member since {new Date(seller.createdAt).toLocaleDateString("en-LK", { day: "numeric", month: "long", year: "numeric" })}</span>
            <span>{products.length} products</span>
            <span>{orderStats.totalOrders} orders</span>
            <span>{orderStats.deliveredOrders} delivered</span>
          </div>
        </div>
      </div>

      {/* Tabs */}
      <div className="flex gap-1 bg-slate-100 rounded-xl p-1">
        {tabs.map((tab) => (
          <button
            key={tab.key}
            onClick={() => setActiveTab(tab.key)}
            className={`flex items-center gap-2 px-4 py-2 text-sm font-medium rounded-lg transition-all ${
              activeTab === tab.key ? "bg-white text-slate-900 shadow-sm" : "text-slate-500 hover:text-slate-700"
            }`}
          >
            <tab.icon className="w-4 h-4" />
            {tab.label}
          </button>
        ))}
      </div>

      {/* Tab Content */}
      {getTabContent()}
    </div>
  );
}
