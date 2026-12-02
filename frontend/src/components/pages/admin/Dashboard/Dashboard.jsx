import React, { useState, useCallback, useEffect } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { useNavigate, Navigate } from "react-router-dom";
import { confirm, showError } from "@/utils/notify";
import api from "@/utils/api";
import { injectAdminTheme } from "@/utils/color";
import { getPublicSettings } from "@/utils/siteSettings";

import Sidebar from "@/components/pages/admin/Dashboard/Sidebar";
import DashboardTopbar from "@/components/pages/admin/Dashboard/DashboardTopbar";
import DashboardRoutes from "@/components/pages/admin/Dashboard/DashboardRoutes";
import SetupWizard from "@/components/pages/admin/Dashboard/SetupWizard";

export default function Dashboard() {
  const [mobileOpen, setMobileOpen] = useState(false);
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);
  const [settings, setSettings] = useState(null);


  const navigate = useNavigate();

  const toggleMobile = () => setMobileOpen(!mobileOpen);

  const handleLogout = async () => {
    const result = await confirm({
      title: "Logout?",
      text: "Are you sure you want to logout?",
      confirmText: "Yes, logout!",
    });
    if (!result.isConfirmed) return;
    localStorage.removeItem("token");
    window.dispatchEvent(new Event("authChange"));
    navigate("/login");
  };

  const authcheck = useCallback(() => {
    const token = localStorage.getItem("token");
    if (!token) {
      setUser(null);
      navigate("/login");
      setLoading(false);
      return;
    }
    api.get("/api/users/me")
      .then(({ data }) => {
        if (data.success && data.user?.role === "admin") {
          setUser(data.user);
        } else {
          showError("Only administrators can access this dashboard.");
          navigate("/");
        }
        setLoading(false);
      })
      .catch((err) => {
        if (err.response?.status === 401 || err.response?.status === 403) {
          localStorage.removeItem("token");
          setUser(null);
          navigate("/login");
        }
        setLoading(false);
      });
  }, [navigate]);

  useEffect(() => {
    authcheck();
    window.addEventListener("authChange", authcheck);
    return () => window.removeEventListener("authChange", authcheck);
  }, [authcheck]);

  // Admin panel theme: apply the saved admin accent color (scoped to
  // .admin-scope below) the moment the console loads, and re-apply live
  // whenever Settings publishes an update (same tab or another tab via
  // the socket relay in App.jsx). This fetch doubles as the source of the
  // first-time-setup gate: the wizard overlay appears only while
  // `setupCompleted` is falsy.
  useEffect(() => {
    const apply = (s) => { if (s) injectAdminTheme(s.adminTheme || ""); };
    getPublicSettings({ force: true })
      .then((s) => { setSettings(s); apply(s); })
      .catch(() => {});
    const onUpdate = (e) => {
      const s = e.detail;
      if (!s) return;
      apply(s);
      setSettings(s);
    };
    window.addEventListener("settingsUpdated", onUpdate);
    return () => window.removeEventListener("settingsUpdated", onUpdate);
  }, []);

  const completeSetup = () => {
    setSettings((s) => (s ? { ...s, setupCompleted: true } : s));
  };

  if (loading) {
    return (
      <div className="min-h-screen bg-ink flex items-center justify-center">
        <div className="text-center">
          <div className="w-14 h-14 bg-gradient-to-br from-brand-500 to-brand-700 rounded-2xl flex items-center justify-center mx-auto animate-pulse shadow-lg shadow-brand-900/50">
            <svg className="w-7 h-7 text-white animate-spin" viewBox="0 0 24 24" fill="none">
              <circle cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeDasharray="45 25" />
            </svg>
          </div>
          <p className="text-white/60 mt-5 font-mono text-xs uppercase tracking-[0.22em]">
            Entering control room…
          </p>
        </div>
      </div>
    );
  }
  if (!user || user.role !== "admin") return <Navigate to="/login" />;

  return (
    <div className="admin-scope flex h-screen bg-[#f2f1ee]">
      {/* Desktop Sidebar - natural flex item (Sidebar handles its own sticky) */}
      <div className="hidden lg:block">
        <Sidebar 
          user={user} 
          handleLogout={handleLogout} 
          isMobileOpen={false} 
          closeMobile={() => {}} 
        />
      </div>

      {/* Mobile sidebar overlay */}
      <AnimatePresence>
        {mobileOpen && (
          <>
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              className="fixed inset-0 bg-black/50 z-40 lg:hidden"
              onClick={() => setMobileOpen(false)}
            />
            <Sidebar 
              user={user} 
              handleLogout={handleLogout} 
              isMobileOpen={mobileOpen} 
              closeMobile={() => setMobileOpen(false)} 
            />
          </>
        )}
      </AnimatePresence>
      
      {/* Main content area */}
      <div className="flex-1 flex flex-col min-w-0">
        <DashboardTopbar user={user} mobileOpen={mobileOpen} toggleMobile={toggleMobile} />
        <main className="flex-1 overflow-auto">
          <DashboardRoutes />
        </main>
      </div>

      {/* First-time setup wizard: blocks the console until brand setup is done. */}
      {settings && !settings.setupCompleted && (
        <SetupWizard settings={settings} onComplete={completeSetup} />
      )}
    </div>
  );
}
