import React, { useState, useEffect, useRef } from "react";
import { useNavigate, Link, useLocation } from "react-router-dom";
import { Mail, Lock, LogIn, Loader2 } from "lucide-react";
import api, { BASE_URL } from "@/utils/api";
import { apiError, showWarning, showSuccess, showError } from "@/utils/notify";

export default function Login() {
  const navigate = useNavigate();
  const location = useLocation();
  const submittingRef = useRef(false);
  const oauthHandledRef = useRef(false);
  const [loading, setLoading] = useState(false);
  const [formData, setFormData] = useState({ email: "", password: "" });

  useEffect(() => {
    if (oauthHandledRef.current) return;

    const params = new URLSearchParams(location.search);
    const code = params.get("code");
    const error = params.get("error");
    if (!code && !error) return;

    oauthHandledRef.current = true;

    if (code) {
      (async () => {
        try {
          const res = await api.post("/api/users/google/exchange", { code });
          if (res.data.success) handleLoginResponse(res.data);
        } catch (err) {
          apiError(err, "Google sign-in failed. Please try again.");
          navigate("/login", { replace: true });
        }
      })();
      return;
    }

    showError(error);
    navigate("/login", { replace: true });
  }, [location, navigate]);

  const handleLoginResponse = (data) => {
    localStorage.setItem("token", data.token);
    localStorage.setItem("userRole", data.role);
    window.dispatchEvent(new Event("authChange"));
    showSuccess(data.message || "Login successful!");
    navigate(data.role === "admin" ? "/admin/dashboard" : "/");
  };

  const handleManualLogin = async (e) => {
    e.preventDefault();
    if (submittingRef.current) return;

    const email = formData.email?.trim().toLowerCase();
    if (!email) {
      showWarning("Please enter your email address.");
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      showWarning("Please enter a valid email address.");
      return;
    }
    if (!formData.password) {
      showWarning("Please enter your password.");
      return;
    }

    submittingRef.current = true;
    setLoading(true);
    try {
      const res = await api.post(`/api/users/login`, { email, password: formData.password });
      if (res.data.success) {
        handleLoginResponse(res.data);
      }
    } catch (error) {
      apiError(error, "Login failed. Please check your details and try again.");
    } finally {
      submittingRef.current = false;
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-gray-50 flex items-center justify-center p-6">
      <div className="w-full max-w-md bg-white rounded-2xl shadow-sm border border-gray-200 overflow-hidden">
        <div className="p-8">
          <div className="text-center mb-8">
            <h2 className="text-2xl font-bold text-gray-900">Welcome Back</h2>
            <p className="text-gray-500 text-sm mt-2">Sign in to your account</p>
          </div>

            <div className="space-y-4">
              <a
                href={`${BASE_URL}/api/users/google`}
                className="w-full flex items-center justify-center gap-3 bg-white border border-gray-200 rounded-lg py-3 px-4 hover:bg-gray-50 transition-all"
              >
                <svg className="w-5 h-5" viewBox="0 0 24 24">
                  <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"/>
                  <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"/>
                  <path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.42z"/>
                  <path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"/>
                </svg>
                <span className="font-medium text-gray-700">Sign in with Google</span>
              </a>

              <div className="relative flex items-center my-6">
                <div className="flex-grow border-t border-gray-200"></div>
                <span className="flex-shrink mx-4 text-gray-400 text-xs font-medium">or continue with email</span>
                <div className="flex-grow border-t border-gray-200"></div>
              </div>

            </div>

          <form onSubmit={handleManualLogin} className="space-y-4">
            <div className="space-y-1">
              <label className="text-xs font-medium text-gray-600">Email Address</label>
              <div className="relative">
                <Mail className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" size={16} />
                <input
                  type="email"
                  placeholder="john@mail.com"
                  required
                  value={formData.email}
                  className="w-full pl-10 pr-3 py-2.5 bg-gray-50 border border-gray-200 rounded-lg text-sm focus:ring-2 focus:ring-blue-100 focus:border-blue-400 outline-none transition-all"
                  onChange={(e) => setFormData({ ...formData, email: e.target.value })}
                />
              </div>
            </div>

            <div className="space-y-1">
              <label className="text-xs font-medium text-gray-600">Password</label>
              <div className="relative">
                <Lock className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" size={16} />
                <input
                  type="password"
                  placeholder="Enter your password"
                  required
                  value={formData.password}
                  className="w-full pl-10 pr-3 py-2.5 bg-gray-50 border border-gray-200 rounded-lg text-sm focus:ring-2 focus:ring-blue-100 focus:border-blue-400 outline-none transition-all"
                  onChange={(e) => setFormData({ ...formData, password: e.target.value })}
                />
              </div>
            </div>

            <div className="flex justify-end">
              <Link to="/forgot-password" className="text-sm text-brand-600 font-medium hover:underline">
                Forgot Password?
              </Link>
            </div>

            <button
              type="submit"
              disabled={loading}
              className="w-full bg-brand-600 text-white py-3 rounded-lg font-semibold text-sm hover:bg-brand-700 transition-all disabled:opacity-50 flex items-center justify-center gap-2"
            >
              {loading ? <Loader2 size={18} className="animate-spin" /> : <LogIn size={18} />}
              {loading ? "Signing In..." : "Sign In"}
            </button>
          </form>

          <p className="text-center mt-6 text-gray-500 text-sm">
            Don't have an account?{" "}
            <Link to="/signup" className="text-brand-600 font-medium hover:underline">
              Create Account
            </Link>
          </p>
        </div>
      </div>
    </div>
  );
}
