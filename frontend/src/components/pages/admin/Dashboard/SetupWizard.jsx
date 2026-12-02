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
} from "lucide-react";
import api from "@/utils/api";
import { injectTheme, generateBrandShades } from "@/utils/color";
import { invalidatePublicSettings } from "@/utils/siteSettings";
import { apiError, showInfo, showSuccess } from "@/utils/notify";

const STEPS = [
  { label: "Welcome", icon: Sparkles },
  { label: "Brand setup", icon: Palette },
  { label: "Launch", icon: Rocket },
];

const PRESET_COLORS = ["#F85606", "#2563eb", "#0d9488", "#7c3aed", "#dc2626", "#111827"];

const isHex = (v) => /^#[0-9a-fA-F]{6}$/.test(v);

export default function SetupWizard({ settings, onComplete }) {
  const [step, setStep] = useState(0);
  const [brandName, setBrandName] = useState((settings?.brandName || "").trim());
  const [tagline, setTagline] = useState(settings?.tagline || "");
  const [primaryColor, setPrimaryColor] = useState(
    isHex(settings?.primaryColor || "") ? settings.primaryColor.trim() : "#F85606"
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const safeColor = isHex(primaryColor) ? primaryColor.trim() : "#F85606";
  const shades = generateBrandShades(safeColor);
  const brandInitial = (brandName.trim().charAt(0) || "B").toUpperCase();

  const validateBrand = () => {
    if (brandName.trim().length < 2) {
      setError("Enter a brand name (at least 2 characters).");
      return false;
    }
    if (!isHex(primaryColor)) {
      setError("Pick a valid accent color (hex like #F85606).");
      return false;
    }
    setError("");
    return true;
  };

  const goNext = () => {
    if (step === 1 && !validateBrand()) return;
    setError("");
    setStep((s) => Math.min(s + 1, STEPS.length - 1));
  };

  const goBack = () => {
    setError("");
    setStep((s) => Math.max(s - 1, 0));
  };

  const handleFinish = async () => {
    if (!validateBrand()) {
      setStep(1);
      return;
    }
    setSaving(true);
    setError("");
    try {
      const res = await api.put("/api/settings", {
        brandName: brandName.trim(),
        tagline: tagline.trim(),
        primaryColor: safeColor,
        setupCompleted: true,
      });
      if (res.data?.success) {
        injectTheme(safeColor);
        invalidatePublicSettings();
        window.dispatchEvent(
          new CustomEvent("settingsUpdated", { detail: res.data.settings })
        );
        showSuccess("Brand setup complete — your store is ready to launch!");
        onComplete();
      } else {
        setError("Could not save the brand setup. Please try again.");
      }
    } catch (err) {
      apiError(err, "Could not save the brand setup. Please try again.");
      setError("Could not save the brand setup. Please try again.");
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
        showInfo("Setup skipped — branding can be finished later in Settings.");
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

          {/* Step pills */}
          <div className="flex items-center gap-2 mt-4">
            {STEPS.map((s, i) => {
              const Icon = s.icon;
              const active = i === step;
              const done = i < step;
              return (
                <div
                  key={s.label}
                  className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-full text-[11px] font-semibold transition-colors ${
                    active
                      ? "bg-white text-[#1f2937]"
                      : done
                        ? "bg-white/25 text-white"
                        : "bg-white/10 text-white/60"
                  }`}
                >
                  <Icon size={13} strokeWidth={2.5} />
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
                  You are setting it up for the first time. In a couple of quick
                  steps, brand your store — a name, a tagline, and an accent
                  color — and your storefront will look like yours from the very
                  first visit.
                </p>
                <ul className="mt-4 space-y-2">
                  <li className="flex items-start gap-2 text-sm text-slate-600">
                    <CheckCircle2 size={16} className="mt-0.5 shrink-0" style={{ color: safeColor }} />
                    <span><strong className="text-slate-800">Brand identity</strong> — name, tagline, and accent color</span>
                  </li>
                  <li className="flex items-start gap-2 text-sm text-slate-600">
                    <CheckCircle2 size={16} className="mt-0.5 shrink-0" style={{ color: safeColor }} />
                    <span><strong className="text-slate-800">Instant apply</strong> — saved once, live everywhere</span>
                  </li>
                  <li className="flex items-start gap-2 text-sm text-slate-600">
                    <CheckCircle2 size={16} className="mt-0.5 shrink-0" style={{ color: safeColor }} />
                    <span>Everything else — products, shipping, content — stays in Settings</span>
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
                  <span className="block text-xs font-bold uppercase tracking-wider text-slate-500 mb-1.5">Brand name</span>
                  <input
                    type="text"
                    value={brandName}
                    onChange={(e) => setBrandName(e.target.value)}
                    placeholder="e.g. Aurora & Co."
                    maxLength={60}
                    autoFocus
                    className="w-full px-4 py-3 rounded-xl border border-slate-200 bg-slate-50 text-slate-900 font-semibold text-sm focus:outline-none focus:ring-2 focus:ring-offset-1"
                    style={{ ["--tw-ring-color"]: `${shades[400]}` }}
                  />
                </label>

                <label className="block mt-4">
                  <span className="block text-xs font-bold uppercase tracking-wider text-slate-500 mb-1.5">
                    Tagline <span className="normal-case font-medium text-slate-400">(optional)</span>
                  </span>
                  <input
                    type="text"
                    value={tagline}
                    onChange={(e) => setTagline(e.target.value)}
                    placeholder="e.g. Everyday essentials, made with care."
                    maxLength={140}
                    className="w-full px-4 py-3 rounded-xl border border-slate-200 bg-slate-50 text-slate-900 text-sm focus:outline-none focus:ring-2 focus:ring-offset-1"
                    style={{ ["--tw-ring-color"]: `${shades[400]}` }}
                  />
                </label>

                <div className="mt-4">
                  <span className="block text-xs font-bold uppercase tracking-wider text-slate-500 mb-2">Accent color</span>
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
                key="review"
                initial={{ opacity: 0, x: 24 }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0, x: -24 }}
                transition={{ duration: 0.22 }}
              >
                <h3 className="text-lg font-black text-slate-900">Ready to launch?</h3>
                <p className="mt-1.5 text-sm text-slate-500">Here is what you are about to save. Everything else in the console stays untouched.</p>
                <div className="mt-4 rounded-2xl border border-slate-200 overflow-hidden">
                  <div className="flex items-center gap-3 px-4 py-3.5 bg-slate-50">
                    <div className="w-10 h-10 rounded-xl flex items-center justify-center text-white text-lg font-black" style={{ backgroundColor: safeColor }}>
                      {brandInitial}
                    </div>
                    <div className="min-w-0">
                      <p className="text-sm font-bold text-slate-900 truncate">{brandName.trim() || "—"}</p>
                      <p className="text-xs text-slate-500 truncate">{tagline.trim() || "No tagline set"}</p>
                    </div>
                  </div>
                  <div className="px-4 py-3 flex items-center gap-2 border-t border-slate-200">
                    <span className="w-4 h-4 rounded-full border border-slate-200" style={{ backgroundColor: safeColor }} />
                    <span className="text-xs font-mono text-slate-500">{safeColor}</span>
                  </div>
                </div>
                <p className="mt-4 text-xs text-slate-400 leading-relaxed">
                  Saving applies the accent to your storefront and marks first-time setup complete. Nothing is published beyond branding.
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
