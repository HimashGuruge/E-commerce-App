import React, { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { User, Mail, Lock, ShieldCheck, Loader2, Palette, Rocket, CheckCircle2 } from "lucide-react";
import api from "@/utils/api";
import { apiError, showSuccess, showWarning, showInfo } from "@/utils/notify";

const MIN_PASSWORD_LENGTH = 8;

export default function SetupAdmin() {
  const navigate = useNavigate();
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [setupRequired, setSetupRequired] = useState(null);
  const [formData, setFormData] = useState({ name: "", email: "", password: "", confirmPassword: "" });

  useEffect(() => {
    let cancelled = false;
    api.get("/api/setup/status")
      .then(({ data }) => {
        if (cancelled) return;
        const required = !!data.success && !!data.setupRequired;
        setSetupRequired(required);
        setLoading(false);
      })
      .catch(() => {
        if (cancelled) return;
        setSetupRequired(false);
        setLoading(false);
      });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    if (!loading && setupRequired === false) navigate("/", { replace: true });
  }, [loading, setupRequired, navigate]);

  const handleChange = (e) => setFormData({ ...formData, [e.target.name]: e.target.value });

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (submitting) return;
    const email = formData.email.trim().toLowerCase();
    if (!formData.name.trim()) return showWarning("Please enter the admin name.");
    if (!email) return showWarning("Please enter the admin email.");
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return showWarning("Please enter a valid email address.");
    if (!formData.password || formData.password.length < MIN_PASSWORD_LENGTH) return showWarning("Password must be at least " + MIN_PASSWORD_LENGTH + " characters.");
    if (formData.password !== formData.confirmPassword) return showWarning("Passwords do not match.");
    setSubmitting(true);
    try {
      const { data } = await api.post("/api/setup/admin", { name: formData.name.trim(), email, password: formData.password, confirmPassword: formData.confirmPassword });
      if (data.success) {
        localStorage.setItem("token", data.token);
        localStorage.setItem("userRole", "admin");
        window.dispatchEvent(new Event("authChange"));
        window.dispatchEvent(new Event("setupCompleted"));
        showSuccess(data.message || "Admin account created!");
        showInfo("Intro: The Settings page controls your store — brand, colors, fonts, contact info, shipping and social links. Open Settings to do it.", 6000);
        navigate("/admin/dashboard/settings", { replace: true });
      }
    } catch (err) {
      const status = err.response && err.response.status;
      if (status === 403) {
        showWarning("An admin account already exists.");
        window.dispatchEvent(new Event("setupCompleted"));
        navigate("/", { replace: true });
      } else {
        apiError(err, "Could not create the admin account. Please try again.");
      }
    } finally {
      setSubmitting(false);
    }
  };

  if (loading) {
    return (
      <div className="min-h-screen bg-gray-50 flex items-center justify-center p-6">
        <Loader2 className="h-10 w-10 text-brand-600 animate-spin" />
      </div>
    );
  }

  if (setupRequired !== true) {
    return (
      <div className="min-h-screen bg-gray-50 flex items-center justify-center p-6">
        <p className="text-gray-500 text-sm">Redirecting...</p>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-gray-50 flex items-center justify-center p-6">
      <div className="w-full max-w-lg bg-white rounded-3xl shadow-sm border border-gray-200 overflow-hidden">
        <div className="relative overflow-hidden bg-gradient-to-br from-brand-600 via-brand-700 to-brand-900 text-white px-8 py-9 text-center">
          <div className="pointer-events-none absolute -top-20 -left-20 w-56 h-56 rounded-full bg-white/10 blur-3xl" />
          <div className="pointer-events-none absolute -bottom-24 -right-16 w-64 h-64 rounded-full bg-brand-400/30 blur-3xl" />
          <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(circle_at_50%_0%,rgba(255,255,255,0.18),transparent_60%)]" />
          <div className="relative">
            <p className="text-[11px] font-bold tracking-[0.2em] uppercase text-white/80">First-time setup</p>
            <h1 className="text-3xl font-extrabold mt-2 tracking-tight">Welcome to your store</h1>
            <p className="text-sm text-white/85 mt-3 max-w-sm mx-auto leading-relaxed">No admin exists yet. Create your admin account to get started — this is a one-time setup.</p>
          </div>
        </div>
        <div className="grid grid-cols-3 divide-x divide-gray-100 border-b border-gray-100">
          <div className="px-3 py-4 text-center">
            <div className="mx-auto mb-1.5 w-8 h-8 rounded-full bg-brand-50 text-brand-600 flex items-center justify-center"><ShieldCheck className="h-4 w-4" /></div>
            <p className="text-[11px] font-semibold text-gray-700">1. Create admin</p>
          </div>
          <div className="px-3 py-4 text-center">
            <div className="mx-auto mb-1.5 w-8 h-8 rounded-full bg-brand-50 text-brand-600 flex items-center justify-center"><Palette className="h-4 w-4" /></div>
            <p className="text-[11px] font-semibold text-gray-700">2. Brand & settings</p>
          </div>
          <div className="px-3 py-4 text-center">
            <div className="mx-auto mb-1.5 w-8 h-8 rounded-full bg-brand-50 text-brand-600 flex items-center justify-center"><Rocket className="h-4 w-4" /></div>
            <p className="text-[11px] font-semibold text-gray-700">3. Launch</p>
          </div>
        </div>
        <div className="p-8">
          <div className="flex items-center gap-2 mb-6">
            <CheckCircle2 className="h-5 w-5 text-brand-600" />
            <div>
              <h2 className="text-lg font-bold text-gray-900 leading-tight">Create your admin account</h2>
              <p className="text-xs text-gray-500 mt-0.5">You'll manage your store from the admin dashboard after setup.</p>
            </div>
          </div>
          <form onSubmit={handleSubmit} className="space-y-4">
            <div className="space-y-1">
              <label htmlFor="setup-name" className="text-xs font-medium text-gray-600">Full Name</label>
              <div className="relative">
                <User className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" size={16} />
                <input id="setup-name" name="name" type="text" placeholder="e.g. John Doe" required value={formData.name} className="w-full pl-10 pr-3 py-2.5 bg-gray-50 border border-gray-200 rounded-lg text-sm focus:ring-2 focus:ring-brand-100 focus:border-brand-400 outline-none transition-all" onChange={handleChange} />
              </div>
            </div>
            <div className="space-y-1">
              <label htmlFor="setup-email" className="text-xs font-medium text-gray-600">Email Address</label>
              <div className="relative">
                <Mail className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" size={16} />
                <input id="setup-email" name="email" type="email" placeholder="admin@yoursite.com" required value={formData.email} className="w-full pl-10 pr-3 py-2.5 bg-gray-50 border border-gray-200 rounded-lg text-sm focus:ring-2 focus:ring-brand-100 focus:border-brand-400 outline-none transition-all" onChange={handleChange} />
              </div>
            </div>
            <div className="space-y-1">
              <label htmlFor="setup-password" className="text-xs font-medium text-gray-600">Password</label>
              <div className="relative">
                <Lock className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" size={16} />
                <input id="setup-password" name="password" type="password" placeholder="At least 8 characters" required value={formData.password} className="w-full pl-10 pr-3 py-2.5 bg-gray-50 border border-gray-200 rounded-lg text-sm focus:ring-2 focus:ring-brand-100 focus:border-brand-400 outline-none transition-all" onChange={handleChange} />
              </div>
            </div>
            <div className="space-y-1">
              <label htmlFor="setup-confirm" className="text-xs font-medium text-gray-600">Confirm Password</label>
              <div className="relative">
                <Lock className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" size={16} />
                <input id="setup-confirm" name="confirmPassword" type="password" placeholder="Repeat password" required value={formData.confirmPassword} className="w-full pl-10 pr-3 py-2.5 bg-gray-50 border border-gray-200 rounded-lg text-sm focus:ring-2 focus:ring-brand-100 focus:border-brand-400 outline-none transition-all" onChange={handleChange} />
              </div>
            </div>
            <button type="submit" disabled={submitting} className="w-full bg-brand-600 text-white py-3 rounded-lg font-semibold text-sm hover:bg-brand-700 transition-all disabled:opacity-50 flex items-center justify-center gap-2">
              {submitting ? <Loader2 size={18} className="animate-spin" /> : <ShieldCheck size={18} />}
              {submitting ? "Creating account..." : "Create Admin Account"}
            </button>
          </form>
        </div>
      </div>
    </div>
  );
}
