import React, { useState } from "react";
import { motion, AnimatePresence } from "framer-motion";
import {
  ArrowRight,
  ArrowLeft,
  Loader2,
  Sparkles,
  Palette,
  Rocket,
  ShoppingBag,
  CheckCircle2,
  Truck,
  Mail,
  Share2,
  RotateCcw,
  Megaphone,
} from "lucide-react";
import api from "@/utils/api";
import { injectTheme, generateBrandShades } from "@/utils/color";
import { invalidatePublicSettings } from "@/utils/siteSettings";
import { apiError, showInfo, showSuccess } from "@/utils/notify";

const STEPS = [
  { label: "Welcome", icon: Sparkles },
  { label: "Brand", icon: Palette },
  { label: "Shipping", icon: Truck },
  { label: "Footer", icon: Mail },
  { label: "Social", icon: Share2 },
  { label: "Returns", icon: RotateCcw },
  { label: "Newsletter", icon: Megaphone },
  { label: "Announce", icon: Sparkles },
  { label: "Launch", icon: Rocket },
];

const PRESET_COLORS = ["#F85606", "#2563eb", "#0d9488", "#7c3aed", "#dc2626", "#111827"];

const SOCIAL_KEYS = [
  { key: "facebook", label: "Facebook", enabledDefault: true },
  { key: "instagram", label: "Instagram", enabledDefault: true },
  { key: "twitter", label: "Twitter / X", enabledDefault: true },
  { key: "youtube", label: "YouTube", enabledDefault: false },
  { key: "tiktok", label: "TikTok", enabledDefault: false },
];

const isHex = (v) => /^#[0-9a-fA-F]{6}$/.test(v);
const isEmail = (v) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v);
const toNum = (v) => (v === "" || v === null ? NaN : Number(v));

export default function SetupWizard({ settings, onComplete }) {
  const [step, setStep] = useState(0);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  // Brand
  const [brandName, setBrandName] = useState((settings?.brandName || "").trim());
  const [tagline, setTagline] = useState(settings?.tagline || "");
  const [primaryColor, setPrimaryColor] = useState(
    isHex(settings?.primaryColor || "") ? settings.primaryColor.trim() : "#F85606"
  );

  // Shipping
  const [shipping, setShipping] = useState({
    courierName: settings?.shipping?.courierName || "Domex",
    standardName: settings?.shipping?.standardName || "Domex Standard",
    standardCost: settings?.shipping?.standardCost ?? 330,
    standardDaysMin: settings?.shipping?.standardDaysMin ?? 5,
    standardDaysMax: settings?.shipping?.standardDaysMax ?? 11,
    freeThreshold: settings?.shipping?.freeThreshold ?? 10000,
  });

  // Footer / contact
  const [footer, setFooter] = useState({
    footerCompanyName: settings?.footerCompanyName || "BrandName Inc.",
    footerSupportEmail: settings?.footerSupportEmail || "support@brand.com",
    footerPhone: settings?.footerPhone || "+94 11 234 5678",
    footerAddress: settings?.footerAddress || "123 Commerce Street, Business District, Colombo 01, Sri Lanka",
  });

  // Social links
  const [socialEnabled, setSocialEnabled] = useState({
    facebook: settings?.socialEnabled?.facebook ?? true,
    instagram: settings?.socialEnabled?.instagram ?? true,
    twitter: settings?.socialEnabled?.twitter ?? true,
    youtube: settings?.socialEnabled?.youtube ?? false,
    tiktok: settings?.socialEnabled?.tiktok ?? false,
  });
  const [social, setSocial] = useState({
    facebook: settings?.social?.facebook || "",
    instagram: settings?.social?.instagram || "",
    twitter: settings?.social?.twitter || "",
    youtube: settings?.social?.youtube || "",
    tiktok: settings?.social?.tiktok || "",
  });

  // Return policy
  const [returnPolicy, setReturnPolicy] = useState({
    enabled: settings?.returnPolicy?.enabled ?? true,
    windowDays: settings?.returnPolicy?.windowDays ?? 7,
    refundDays: settings?.returnPolicy?.refundDays ?? 5,
  });

  // Newsletter
  const [newsletter, setNewsletter] = useState({
    enabled: settings?.newsletter?.enabled ?? true,
    title: settings?.newsletter?.title || "Subscribe & get 10% off your first order!",
    buttonLabel: settings?.newsletter?.buttonLabel || "Subscribe",
  });

  // Announcement bar
  const [announcement, setAnnouncement] = useState({
    speed: settings?.announcement?.speed ?? 12,
    bgColor: settings?.announcement?.bgColor || "#F85606",
    textColor: settings?.announcement?.textColor || "#ffffff",
  });
  const [announcementText, setAnnouncementText] = useState("");

  const safeColor = isHex(primaryColor) ? primaryColor.trim() : "#F85606";
  const shades = generateBrandShades(safeColor);
  const brandInitial = (brandName.trim().charAt(0) || "B").toUpperCase();

  const setShippingField = (key) => (e) =>
    setShipping((s) => ({ ...s, [key]: e.target.value }));
  const setFooterField = (key) => (e) =>
    setFooter((s) => ({ ...s, [key]: e.target.value }));
  const setReturnField = (key) => (e) =>
    setReturnPolicy((s) => ({ ...s, [key]: e.target.value }));
  const setNewsletterField = (key) => (e) =>
    setNewsletter((s) => ({ ...s, [key]: e.target.value }));
  const setAnnouncementField = (key) => (e) =>
    setAnnouncement((s) => ({ ...s, [key]: e.target.value }));

  // Per-step validation. Only brand + shipping are strict.
  const validateStep = () => {
    if (step === 1) {
      if (brandName.trim().length < 2) {
        setError("Enter a brand name (at least 2 characters).");
        return false;
      }
      if (!isHex(primaryColor)) {
        setError("Pick a valid accent color (hex like #F85606).");
        return false;
      }
    }
    if (step === 2) {
      if (!String(shipping.courierName).trim()) {
        setError("Courier name is required.");
        return false;
      }
      if (!String(shipping.standardName).trim()) {
        setError("Standard delivery name is required.");
        return false;
      }
      const cost = toNum(shipping.standardCost);
      if (!(cost >= 0)) {
        setError("Delivery cost must be a number (0 or more).");
        return false;
      }
      const dMin = toNum(shipping.standardDaysMin);
      const dMax = toNum(shipping.standardDaysMax);
      if (!(dMin >= 0) || !(dMax >= 0) || dMin > dMax) {
        setError("Delivery days must be numbers, and min must be ≤ max.");
        return false;
      }
      const free = toNum(shipping.freeThreshold);
      if (!(free >= 0)) {
        setError("Free-shipping threshold must be a number (0 or more).");
        return false;
      }
    }
    if (step === 3 && footer.footerSupportEmail.trim() && !isEmail(footer.footerSupportEmail.trim())) {
      setError("Support email is not valid.");
      return false;
    }
    if (step === 5) {
      const w = toNum(returnPolicy.windowDays);
      const r = toNum(returnPolicy.refundDays);
      if (!(w >= 0) || !(r >= 0)) {
        setError("Return window and refund days must be numbers.");
        return false;
      }
    }
    if (step === 7) {
      const speed = toNum(announcement.speed);
      if (!(speed > 0)) {
        setError("Announcement speed must be a number above 0.");
        return false;
      }
    }
    setError("");
    return true;
  };

  const goNext = () => {
    if (!validateStep()) return;
    setStep((s) => Math.min(s + 1, STEPS.length - 1));
  };

  const goBack = () => {
    setError("");
    setStep((s) => Math.max(s - 1, 0));
  };

  const buildPayload = () => ({
    brandName: brandName.trim(),
    tagline: tagline.trim(),
    primaryColor: safeColor,
    shipping: {
      courierName: String(shipping.courierName).trim(),
      standardName: String(shipping.standardName).trim(),
      standardCost: toNum(shipping.standardCost),
      standardDaysMin: toNum(shipping.standardDaysMin),
      standardDaysMax: toNum(shipping.standardDaysMax),
      freeThreshold: toNum(shipping.freeThreshold),
    },
    footerCompanyName: footer.footerCompanyName.trim(),
    footerSupportEmail: footer.footerSupportEmail.trim(),
    footerPhone: footer.footerPhone.trim(),
    footerAddress: footer.footerAddress.trim(),
    socialEnabled,
    social,
    returnPolicy: {
      enabled: !!returnPolicy.enabled,
      windowDays: toNum(returnPolicy.windowDays),
      refundDays: toNum(returnPolicy.refundDays),
    },
    newsletter: {
      enabled: !!newsletter.enabled,
      title: newsletter.title.trim(),
      buttonLabel: newsletter.buttonLabel.trim(),
    },
    announcement: {
      speed: toNum(announcement.speed),
      bgColor: announcement.bgColor,
      textColor: announcement.textColor,
    },
    // Keep the navbar logo box on the same accent color as the brand,
    // otherwise it stays on the default orange and clashes with the theme.
    navbar: { logoBg: safeColor },
    setupCompleted: true,
  });

  const handleFinish = async () => {
    // Re-validate the strict steps before saving.
    if (brandName.trim().length < 2 || !isHex(primaryColor)) {
      setError("Brand name and color must be valid.");
      setStep(1);
      return;
    }
    setSaving(true);
    setError("");
    try {
      const res = await api.put("/api/settings", buildPayload());
      if (res.data?.success) {
        // Optional first announcement ticker item (separate collection).
        if (announcementText.trim()) {
          try {
            await api.post("/api/announcements", {
              text: announcementText.trim(),
              status: "active",
            });
          } catch {
            // Non-fatal: the bar style is saved even if the ticker item fails.
          }
        }
        injectTheme(safeColor);
        invalidatePublicSettings();
        window.dispatchEvent(
          new CustomEvent("settingsUpdated", { detail: res.data.settings })
        );
        showSuccess("Setup complete — your store is ready to launch!");
        onComplete();
      } else {
        setError("Could not save the setup. Please try again.");
      }
    } catch (err) {
      apiError(err, "Could not save the setup. Please try again.");
      setError("Could not save the setup. Please try again.");
    } finally {
      setSaving(false);
    }
  };

  const handleSkip = async () => {
    if (saving) return;
    setSaving(true);
    setError("");
    try {
      const res = await api.put("/api/settings", { setupCompleted: true });
      if (res.data?.success) {
        injectTheme(safeColor);
        invalidatePublicSettings();
        window.dispatchEvent(
          new CustomEvent("settingsUpdated", { detail: res.data.settings })
        );
        showInfo("Setup skipped — everything can be finished later in Settings.");
        onComplete();
      } else {
        setError("Could not skip setup. Please try again.");
      }
    } catch (err) {
      apiError(err, "Could not skip setup. Please try again.");
      setError("Could not skip setup. Please try again.");
    } finally {
      setSaving(false);
    }
  };

  // Small shared input styles
  const inputCls =
    "w-full px-4 py-3 rounded-xl border border-slate-200 bg-slate-50 text-slate-900 text-sm focus:outline-none focus:ring-2 focus:ring-offset-1";
  const labelCls =
    "block text-xs font-bold uppercase tracking-wider text-slate-500 mb-1.5";

  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      className="fixed inset-0 z-[100] flex items-center justify-center p-4 sm:p-6"
    >
      {/* Backdrop blocks the console until setup is finished or skipped */}
      <div className="absolute inset-0 bg-[#0b1020]/80 backdrop-blur-sm" />

      <motion.div
        initial={{ opacity: 0, y: 28, scale: 0.97 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        transition={{ type: "spring", stiffness: 260, damping: 26 }}
        className="relative w-full max-w-xl bg-white rounded-3xl shadow-2xl shadow-black/50 overflow-hidden"
        role="dialog"
        aria-modal="true"
        aria-label="First-time setup"
      >
        {/* Header — brand-tinted gradient */}
        <div
          className="px-6 sm:px-8 pt-6 pb-5 text-white"
          style={{
            background: `linear-gradient(135deg, ${shades[500]}, ${shades[700]})`,
          }}
        >
          <div className="flex items-center gap-3">
            <div className="w-12 h-12 rounded-2xl bg-white/15 border border-white/25 flex items-center justify-center text-xl font-black tracking-tight">
              {brandInitial}
            </div>
            <div>
              <p className="text-[11px] font-bold uppercase tracking-[0.22em] text-white/70">
                First-time setup
              </p>
              <h2 className="text-lg sm:text-xl font-black leading-tight">
                {STEPS[step].label}
              </h2>
            </div>
          </div>

          {/* Step pills (wrap so 9 steps fit) */}
          <div className="flex flex-wrap items-center gap-1.5 mt-4">
            {STEPS.map((s, i) => {
              const Icon = s.icon;
              const active = i === step;
              const done = i < step;
              return (
                <div
                  key={s.label}
                  className={`flex items-center gap-1 px-2 py-1 rounded-full text-[10px] font-semibold transition-colors ${
                    active
                      ? "bg-white text-[#1f2937]"
                      : done
                        ? "bg-white/25 text-white"
                        : "bg-white/10 text-white/60"
                  }`}
                >
                  <Icon size={11} strokeWidth={2.5} />
                  {s.label}
                </div>
              );
            })}
          </div>
        </div>

        {/* Step body */}
        <div className="px-6 sm:px-8 py-6 max-h-[62vh] overflow-y-auto">
          <AnimatePresence mode="wait">
            {step === 0 && (
              <motion.div
                key="welcome"
                initial={{ opacity: 0, x: 24 }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0, x: -24 }}
                transition={{ duration: 0.22 }}
              >
                <h3 className="text-2xl font-black text-slate-900 leading-snug">
                  Welcome to your store
                </h3>
                <p className="mt-2 text-slate-500 text-sm leading-relaxed">
                  You are setting it up for the first time. In a few quick steps
                  you configure branding, shipping, footer contact info, social
                  links, returns, newsletter and the announcement bar. Every
                  step is pre-filled with sensible defaults — change only what
                  you need.
                </p>
                <ul className="mt-4 space-y-2">
                  <li className="flex items-start gap-2 text-sm text-slate-600">
                    <CheckCircle2 size={16} className="mt-0.5 shrink-0" style={{ color: safeColor }} />
                    <span><strong className="text-slate-800">Brand</strong> — name, tagline, accent color</span>
                  </li>
                  <li className="flex items-start gap-2 text-sm text-slate-600">
                    <CheckCircle2 size={16} className="mt-0.5 shrink-0" style={{ color: safeColor }} />
                    <span><strong className="text-slate-800">Store settings</strong> — shipping, footer, social, returns, newsletter, announcement</span>
                  </li>
                  <li className="flex items-start gap-2 text-sm text-slate-600">
                    <CheckCircle2 size={16} className="mt-0.5 shrink-0" style={{ color: safeColor }} />
                    <span>Everything stays editable later in Settings</span>
                  </li>
                </ul>
                <div className="mt-5 flex items-center gap-2 rounded-xl bg-slate-50 border border-slate-200 px-4 py-3 text-xs text-slate-500">
                  <ShoppingBag size={15} className="shrink-0 text-slate-400" />
                  <span>You can skip this — press <strong>Skip</strong> to start the console right away. Nothing changes until you press <strong>Launch</strong>.</span>
                </div>
              </motion.div>
            )}

            {step === 1 && (
              <motion.div
                key="brand"
                initial={{ opacity: 0, x: 24 }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0, x: -24 }}
                transition={{ duration: 0.22 }}
              >
                <label className="block">
                  <span className={labelCls}>Brand name</span>
                  <input
                    type="text"
                    value={brandName}
                    onChange={(e) => setBrandName(e.target.value)}
                    placeholder="e.g. Aurora & Co."
                    maxLength={60}
                    autoFocus
                    className={inputCls + " font-semibold"}
                    style={{ ["--tw-ring-color"]: `${shades[400]}` }}
                  />
                </label>

                <label className="block mt-4">
                  <span className={labelCls}>
                    Tagline <span className="normal-case font-medium text-slate-400">(optional)</span>
                  </span>
                  <input
                    type="text"
                    value={tagline}
                    onChange={(e) => setTagline(e.target.value)}
                    placeholder="e.g. Everyday essentials, made with care."
                    maxLength={140}
                    className={inputCls}
                    style={{ ["--tw-ring-color"]: `${shades[400]}` }}
                  />
                </label>

                <div className="mt-4">
                  <span className={labelCls}>Accent color</span>
                  <div className="flex items-center gap-2 flex-wrap">
                    {PRESET_COLORS.map((c) => (
                      <button
                        key={c}
                        type="button"
                        onClick={() => setPrimaryColor(c)}
                        aria-label={`Use ${c}`}
                        className={`w-9 h-9 rounded-full border-2 transition-transform hover:scale-110 ${
                          primaryColor.trim() === c ? "border-slate-900 ring-2 ring-slate-900/20" : "border-transparent"
                        }`}
                        style={{ backgroundColor: c }}
                      />
                    ))}
                    <input
                      type="color"
                      value={safeColor}
                      onChange={(e) => setPrimaryColor(e.target.value)}
                      aria-label="Custom color"
                      className="w-9 h-9 rounded-full border-2 border-slate-200 cursor-pointer p-0 overflow-hidden"
                    />
                  </div>
                  <p className="mt-2 text-[11px] text-slate-400 font-mono">{safeColor}</p>
                </div>
              </motion.div>
            )}

            {step === 2 && (
              <motion.div
                key="shipping"
                initial={{ opacity: 0, x: 24 }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0, x: -24 }}
                transition={{ duration: 0.22 }}
              >
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <label className="block">
                    <span className={labelCls}>Courier name</span>
                    <input
                      type="text"
                      value={shipping.courierName}
                      onChange={setShippingField("courierName")}
                      maxLength={60}
                      className={inputCls}
                    />
                  </label>
                  <label className="block">
                    <span className={labelCls}>Standard delivery name</span>
                    <input
                      type="text"
                      value={shipping.standardName}
                      onChange={setShippingField("standardName")}
                      maxLength={60}
                      className={inputCls}
                    />
                  </label>
                  <label className="block">
                    <span className={labelCls}>Delivery cost</span>
                    <input
                      type="number"
                      min="0"
                      value={shipping.standardCost}
                      onChange={setShippingField("standardCost")}
                      className={inputCls}
                    />
                  </label>
                  <label className="block">
                    <span className={labelCls}>Free shipping above</span>
                    <input
                      type="number"
                      min="0"
                      value={shipping.freeThreshold}
                      onChange={setShippingField("freeThreshold")}
                      className={inputCls}
                    />
                  </label>
                  <label className="block">
                    <span className={labelCls}>Min delivery days</span>
                    <input
                      type="number"
                      min="0"
                      value={shipping.standardDaysMin}
                      onChange={setShippingField("standardDaysMin")}
                      className={inputCls}
                    />
                  </label>
                  <label className="block">
                    <span className={labelCls}>Max delivery days</span>
                    <input
                      type="number"
                      min="0"
                      value={shipping.standardDaysMax}
                      onChange={setShippingField("standardDaysMax")}
                      className={inputCls}
                    />
                  </label>
                </div>
                <p className="mt-3 text-[11px] text-slate-400">
                  Orders above the free-shipping amount ship for free. Delivery time is shown as a range.
                </p>
              </motion.div>
            )}

            {step === 3 && (
              <motion.div
                key="footer"
                initial={{ opacity: 0, x: 24 }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0, x: -24 }}
                transition={{ duration: 0.22 }}
              >
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <label className="block">
                    <span className={labelCls}>Company name</span>
                    <input
                      type="text"
                      value={footer.footerCompanyName}
                      onChange={setFooterField("footerCompanyName")}
                      maxLength={80}
                      className={inputCls}
                    />
                  </label>
                  <label className="block">
                    <span className={labelCls}>Support email</span>
                    <input
                      type="text"
                      value={footer.footerSupportEmail}
                      onChange={setFooterField("footerSupportEmail")}
                      maxLength={120}
                      className={inputCls}
                    />
                  </label>
                  <label className="block">
                    <span className={labelCls}>Phone</span>
                    <input
                      type="text"
                      value={footer.footerPhone}
                      onChange={setFooterField("footerPhone")}
                      maxLength={40}
                      className={inputCls}
                    />
                  </label>
                  <label className="block">
                    <span className={labelCls}>Address</span>
                    <input
                      type="text"
                      value={footer.footerAddress}
                      onChange={setFooterField("footerAddress")}
                      maxLength={200}
                      className={inputCls}
                    />
                  </label>
                </div>
                <p className="mt-3 text-[11px] text-slate-400">
                  These appear in the store footer. Leave as-is to keep the defaults.
                </p>
              </motion.div>
            )}

            {step === 4 && (
              <motion.div
                key="social"
                initial={{ opacity: 0, x: 24 }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0, x: -24 }}
                transition={{ duration: 0.22 }}
              >
                <div className="space-y-3">
                  {SOCIAL_KEYS.map(({ key, label }) => (
                    <div key={key} className="flex items-center gap-3">
                      <label className="flex items-center gap-2 w-36 shrink-0 text-sm font-semibold text-slate-700 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={!!socialEnabled[key]}
                          onChange={(e) =>
                            setSocialEnabled((s) => ({ ...s, [key]: e.target.checked }))
                          }
                          className="w-4 h-4"
                          style={{ accentColor: safeColor }}
                        />
                        {label}
                      </label>
                      <input
                        type="text"
                        value={social[key]}
                        onChange={(e) =>
                          setSocial((s) => ({ ...s, [key]: e.target.value }))
                        }
                        placeholder={`https://${key}.com/yourstore`}
                        disabled={!socialEnabled[key]}
                        className={inputCls}
                      />
                    </div>
                  ))}
                </div>
                <p className="mt-3 text-[11px] text-slate-400">
                  Tick a platform to show its icon in the footer, then paste its link. Unticked platforms stay hidden.
                </p>
              </motion.div>
            )}

            {step === 5 && (
              <motion.div
                key="returns"
                initial={{ opacity: 0, x: 24 }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0, x: -24 }}
                transition={{ duration: 0.22 }}
              >
                <label className="flex items-center gap-2 text-sm font-semibold text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={!!returnPolicy.enabled}
                    onChange={(e) =>
                      setReturnPolicy((s) => ({ ...s, enabled: e.target.checked }))
                    }
                    className="w-4 h-4"
                    style={{ accentColor: safeColor }}
                  />
                  Show return policy on the site
                </label>
                <div className="grid grid-cols-2 gap-4 mt-4">
                  <label className="block">
                    <span className={labelCls}>Return window (days)</span>
                    <input
                      type="number"
                      min="0"
                      value={returnPolicy.windowDays}
                      onChange={setReturnField("windowDays")}
                      className={inputCls}
                    />
                  </label>
                  <label className="block">
                    <span className={labelCls}>Refund processing (days)</span>
                    <input
                      type="number"
                      min="0"
                      value={returnPolicy.refundDays}
                      onChange={setReturnField("refundDays")}
                      className={inputCls}
                    />
                  </label>
                </div>
                <p className="mt-3 text-[11px] text-slate-400">
                  Items can be returned within the window; refunds are processed within the refund days.
                </p>
              </motion.div>
            )}

            {step === 6 && (
              <motion.div
                key="newsletter"
                initial={{ opacity: 0, x: 24 }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0, x: -24 }}
                transition={{ duration: 0.22 }}
              >
                <label className="flex items-center gap-2 text-sm font-semibold text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={!!newsletter.enabled}
                    onChange={(e) =>
                      setNewsletter((s) => ({ ...s, enabled: e.target.checked }))
                    }
                    className="w-4 h-4"
                    style={{ accentColor: safeColor }}
                  />
                  Show newsletter subscribe section
                </label>
                <label className="block mt-4">
                  <span className={labelCls}>Headline</span>
                  <input
                    type="text"
                    value={newsletter.title}
                    onChange={setNewsletterField("title")}
                    maxLength={140}
                    className={inputCls}
                  />
                </label>
                <label className="block mt-4">
                  <span className={labelCls}>Button label</span>
                  <input
                    type="text"
                    value={newsletter.buttonLabel}
                    onChange={setNewsletterField("buttonLabel")}
                    maxLength={40}
                    className={inputCls}
                  />
                </label>
              </motion.div>
            )}

            {step === 7 && (
              <motion.div
                key="announce"
                initial={{ opacity: 0, x: 24 }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0, x: -24 }}
                transition={{ duration: 0.22 }}
              >
                <label className="block">
                  <span className={labelCls}>First announcement text (optional)</span>
                  <input
                    type="text"
                    value={announcementText}
                    onChange={(e) => setAnnouncementText(e.target.value)}
                    placeholder="e.g. Free delivery on orders above Rs. 10,000"
                    maxLength={200}
                    className={inputCls}
                  />
                </label>
                <div className="grid grid-cols-3 gap-4 mt-4">
                  <label className="block">
                    <span className={labelCls}>Scroll speed</span>
                    <input
                      type="number"
                      min="1"
                      value={announcement.speed}
                      onChange={setAnnouncementField("speed")}
                      className={inputCls}
                    />
                  </label>
                  <label className="block">
                    <span className={labelCls}>Bar background</span>
                    <input
                      type="color"
                      value={announcement.bgColor}
                      onChange={setAnnouncementField("bgColor")}
                      className="w-full h-[46px] rounded-xl border border-slate-200 cursor-pointer p-1 bg-slate-50"
                    />
                  </label>
                  <label className="block">
                    <span className={labelCls}>Bar text color</span>
                    <input
                      type="color"
                      value={announcement.textColor}
                      onChange={setAnnouncementField("textColor")}
                      className="w-full h-[46px] rounded-xl border border-slate-200 cursor-pointer p-1 bg-slate-50"
                    />
                  </label>
                </div>
                <p className="mt-3 text-[11px] text-slate-400">
                  The scrolling bar at the top of the store. You can add more announcement texts later from the admin panel.
                </p>
              </motion.div>
            )}

            {step === 8 && (
              <motion.div
                key="review"
                initial={{ opacity: 0, x: 24 }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0, x: -24 }}
                transition={{ duration: 0.22 }}
              >
                <h3 className="text-lg font-black text-slate-900">Ready to launch?</h3>
                <p className="mt-1.5 text-sm text-slate-500">Here is what you are about to save.</p>
                <div className="mt-4 rounded-2xl border border-slate-200 overflow-hidden text-sm">
                  <div className="flex items-center gap-3 px-4 py-3 bg-slate-50">
                    <div className="w-10 h-10 rounded-xl flex items-center justify-center text-white text-lg font-black shrink-0" style={{ backgroundColor: safeColor }}>
                      {brandInitial}
                    </div>
                    <div className="min-w-0">
                      <p className="font-bold text-slate-900 truncate">{brandName.trim() || "—"}</p>
                      <p className="text-xs text-slate-500 truncate">{tagline.trim() || "No tagline set"}</p>
                    </div>
                  </div>
                  <div className="px-4 py-3 border-t border-slate-100 text-xs text-slate-600 space-y-1.5">
                    <p>
                      <strong>Shipping:</strong> {shipping.courierName} — {shipping.standardName}, Rs. {shipping.standardCost}, {shipping.standardDaysMin}–{shipping.standardDaysMax} days, free above Rs. {shipping.freeThreshold}
                    </p>
                    <p>
                      <strong>Footer:</strong> {footer.footerCompanyName} · {footer.footerSupportEmail} · {footer.footerPhone}
                    </p>
                    <p>
                      <strong>Social:</strong>{" "}
                      {SOCIAL_KEYS.filter((k) => socialEnabled[k.key]).map((k) => k.label).join(", ") || "none enabled"}
                    </p>
                    <p>
                      <strong>Returns:</strong> {returnPolicy.enabled ? `within ${returnPolicy.windowDays} days, refunds in ${returnPolicy.refundDays} days` : "disabled"}
                    </p>
                    <p>
                      <strong>Newsletter:</strong> {newsletter.enabled ? newsletter.title || "enabled" : "disabled"}
                    </p>
                    <p>
                      <strong>Announcement:</strong> speed {announcement.speed}
                      {announcementText.trim() ? ` — "${announcementText.trim()}"` : " (no first text)"}
                    </p>
                  </div>
                </div>
                <p className="mt-4 text-xs text-slate-400 leading-relaxed">
                  Saving applies everything and marks first-time setup complete. Everything stays editable in Settings afterwards.
                </p>
              </motion.div>
            )}
          </AnimatePresence>

          {error && (
            <div className="mt-4 flex items-center gap-2 rounded-xl bg-red-50 border border-red-200 px-4 py-2.5 text-sm text-red-700">
              <span className="shrink-0">⚠️</span>
              <span>{error}</span>
            </div>
          )}
        </div>

        {/* Footer nav */}
        <div className="flex items-center justify-between gap-3 px-6 sm:px-8 py-4 border-t border-slate-100 bg-slate-50/70">
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={handleSkip}
              disabled={saving}
              className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl text-sm font-semibold text-slate-400 hover:text-slate-600 hover:bg-slate-200/70 transition-colors disabled:opacity-60 disabled:cursor-not-allowed"
            >
              Skip
            </button>
            {step > 0 && (
              <button
                type="button"
                onClick={goBack}
                disabled={saving}
                className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl text-sm font-semibold text-slate-600 hover:bg-slate-200/70 transition-colors disabled:opacity-60 disabled:cursor-not-allowed"
              >
                <ArrowLeft size={16} /> Back
              </button>
            )}
          </div>

          {step < STEPS.length - 1 ? (
            <button
              type="button"
              onClick={goNext}
              className="inline-flex items-center gap-1.5 px-5 py-2.5 rounded-xl text-sm font-bold text-white shadow-lg transition-transform hover:scale-[1.03] active:scale-[0.98]"
              style={{ backgroundColor: safeColor, boxShadow: `0 8px 20px -6px ${shades[700]}` }}
            >
              {step === 0 ? "Get started" : "Review"} <ArrowRight size={16} />
            </button>
          ) : (
            <button
              type="button"
              onClick={handleFinish}
              disabled={saving}
              className="inline-flex items-center gap-1.5 px-5 py-2.5 rounded-xl text-sm font-bold text-white shadow-lg transition-transform hover:scale-[1.03] disabled:opacity-60 disabled:cursor-not-allowed disabled:hover:scale-100"
              style={{ backgroundColor: safeColor, boxShadow: `0 8px 20px -6px ${shades[700]}` }}
            >
              {saving ? (
                <><Loader2 size={16} className="animate-spin" /> Saving…</>
              ) : (
                <><Rocket size={16} /> Launch</>
              )}
            </button>
          )}
        </div>
      </motion.div>
    </motion.div>
  );
}