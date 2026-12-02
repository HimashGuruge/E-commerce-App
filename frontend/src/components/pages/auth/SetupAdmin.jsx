import React, { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { User, Mail, Lock, ShieldCheck, Loader2, AlertTriangle } from "lucide-react";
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
        if (required) showWarning("Alert: You need to create an account first — no admin exists yet.");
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
      <div className="w-full max-w-md bg-white rounded-2xl shadow-sm border border-gray-200 overflow-hidden">
        <div className="p-8">
          <div className="flex items-start gap-3 bg-amber-50 border border-amber-200 text-amber-900 rounded-xl px-4 py-3 mb-6">
            <AlertTriangle className="h-5 w-5 text-amber-600 shrink-0 mt-0.5" />
            <div>
              <p className="text-sm font-bold">Alert: You need to create an account first</p>
              <p className="text-xs text-amber-700 mt-1">No admin account exists yet. Create one now — this is a one-time setup before you can use the site.</p>
            </div>
          </div>
          <div className="text-center mb-8">
            <div className="mx-auto mb-4 w-14 h-14 bg-brand-50 rounded-2xl flex items-center justify-center">
              <ShieldCheck className="h-7 w-7 text-brand-600" />
            </div>
            <h2 className="text-2xl font-bold text-gray-900">Create Admin Account</h2>
            <p className="text-gray-500 text-sm mt-2">This is the first time you open the site. Create the admin account to control your store.</p>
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
