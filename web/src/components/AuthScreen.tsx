import { useState, type FormEvent } from "react";
import { ArrowRight, Check, Eye, EyeOff, Lock, ShieldCheck, Sparkles, Utensils } from "lucide-react";
import { useAuth } from "../context/AuthContext";
import { ApiError } from "../lib/api";
import {
  COMMON_ALLERGENS,
  SUPPORTED_CITIES,
  type DietType,
} from "../lib/types";
import { BrandLogo } from "./BrandLogo";

const DIET_OPTIONS: Array<{ value: DietType; label: string; desc: string }> = [
  { value: "veg", label: "Vegetarian", desc: "Strictly plant + dairy" },
  { value: "jain", label: "Jain", desc: "Jain-friendly dishes only" },
  { value: "eggetarian", label: "Eggetarian", desc: "Veg + egg dishes" },
  { value: "nonveg", label: "No restriction", desc: "All dishes allowed" },
];

export function AuthScreen() {
  const { login, register } = useAuth();
  const [mode, setMode] = useState<"login" | "register">("login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [fullName, setFullName] = useState("");
  const [city, setCity] = useState<string>("Bengaluru");
  const [address, setAddress] = useState("");
  const [diet, setDiet] = useState<DietType>("veg");
  const [allergens, setAllergens] = useState<string[]>([]);
  const [budget, setBudget] = useState("500");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const toggleAllergen = (a: string) => {
    setAllergens((prev) => (prev.includes(a) ? prev.filter((x) => x !== a) : [...prev, a]));
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      if (mode === "login") {
        await login(email.trim(), password);
      } else {
        const parsedBudget = budget.trim() ? Number(budget) : undefined;
        await register({
          email: email.trim(),
          password,
          full_name: fullName.trim(),
          city,
          address: address.trim() || undefined,
          diet,
          allergens,
          default_budget:
            parsedBudget && Number.isFinite(parsedBudget) && parsedBudget > 0
              ? Math.round(parsedBudget)
              : undefined,
        });
      }
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : err instanceof Error
            ? err.message
            : "Something went wrong. Please try again.",
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#FAF7F2] lg:grid lg:grid-cols-12">
      {/* Left warm editorial showcase */}
      <div className="relative hidden lg:col-span-5 lg:flex lg:flex-col lg:justify-between overflow-hidden bg-[#1C1917] p-12 text-[#FAF7F2]">
        <div
          className="pointer-events-none absolute -right-24 -top-24 h-96 w-96 rounded-full opacity-25 blur-3xl"
          style={{ background: "radial-gradient(circle, #E85D04 0%, transparent 70%)" }}
        />
        <div
          className="pointer-events-none absolute -bottom-28 -left-16 h-80 w-80 rounded-full opacity-20 blur-3xl"
          style={{ background: "radial-gradient(circle, #FB923C 0%, transparent 70%)" }}
        />

        <div className="relative z-10 flex items-center gap-3">
          <BrandLogo compact />
          <div>
            <div className="font-display text-xl font-bold tracking-tight text-white">
              Twiggy <span className="text-[#FB923C]">Genie</span>
            </div>
            <div className="text-[11px] uppercase tracking-[0.16em] text-[#A8A29E]">
              AI-Powered Dining Concierge
            </div>
          </div>
        </div>

        <div className="relative z-10 space-y-6">
          <h1 className="font-display text-4xl font-bold leading-[1.12] tracking-tight text-white">
            Say what you crave.
            <br />
            <span className="text-[#FB923C]">Ordered safely,</span>
            <br />
            every single time.
          </h1>
          <p className="max-w-md text-sm leading-relaxed text-[#D6D3D1]">
            An AI food assistant powered by live Model Context Protocol (MCP) tools — with
            hard backend guardrails for your diet, allergens, budget, and explicit confirmation
            before any order is placed.
          </p>

          <div className="space-y-3 pt-2">
            {[
              {
                icon: ShieldCheck,
                title: "Server-enforced safety",
                desc: "Allergens, diet rules, closed kitchens & >₹2,000 reconfirmation.",
              },
              {
                icon: Sparkles,
                title: "Transparent MCP tool calls",
                desc: "Watch every live catalog search, cart edit, and order preview.",
              },
              {
                icon: Utensils,
                title: "English, Hindi & Hinglish",
                desc: "Multi-turn edits like \"make it two\" or voice-assisted prompts.",
              },
            ].map(({ icon: Icon, title, desc }) => (
              <div key={title} className="flex items-start gap-3">
                <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-white/10 text-[#FB923C]">
                  <Icon className="h-4 w-4" />
                </div>
                <div>
                  <div className="text-sm font-semibold text-white">{title}</div>
                  <div className="text-xs text-[#A8A29E]">{desc}</div>
                </div>
              </div>
            ))}
          </div>
        </div>

        <div className="relative z-10 flex items-center gap-2 text-xs text-[#A8A29E]">
          <Lock className="h-3.5 w-3.5 text-[#FB923C]" />
          <span>Per-user isolated carts, confirmations &amp; live SSE tracking</span>
        </div>
      </div>

      {/* Right auth + onboarding form */}
      <div className="flex min-h-screen items-start sm:items-center justify-center p-4 py-8 sm:p-10 lg:col-span-7 overflow-y-auto">
        <div className="w-full max-w-lg animate-fade-in">
          <div className="mb-6 flex justify-between items-center lg:hidden">
            <BrandLogo />
          </div>

          <div className="mb-6">
            <h2 className="font-display text-3xl font-bold text-[#1C1917]">
              {mode === "login" ? "Welcome back" : "Create your dining profile"}
            </h2>
            <p className="mt-1.5 text-sm text-[#57534E]">
              {mode === "login"
                ? "Sign in to continue ordering with your saved preferences."
                : "Your diet, allergens, and city are enforced server-side on every order."}
            </p>
          </div>

          {/* Mode switch */}
          <div className="mb-6 grid grid-cols-2 rounded-xl bg-[#F3EDE4] p-1">
            <button
              type="button"
              onClick={() => {
                setMode("login");
                setError(null);
              }}
              className={`rounded-lg py-2 text-xs font-semibold transition-all ${
                mode === "login"
                  ? "bg-white text-[#1C1917] shadow-sm"
                  : "text-[#57534E] hover:text-[#1C1917]"
              }`}
            >
              Sign in
            </button>
            <button
              type="button"
              onClick={() => {
                setMode("register");
                setError(null);
              }}
              className={`rounded-lg py-2 text-xs font-semibold transition-all ${
                mode === "register"
                  ? "bg-white text-[#1C1917] shadow-sm"
                  : "text-[#57534E] hover:text-[#1C1917]"
              }`}
            >
              Create account
            </button>
          </div>

          <form onSubmit={handleSubmit} className="space-y-4 rounded-2xl border border-[#E7E0D6] bg-white p-4 sm:p-6 shadow-sm">
            {mode === "register" && (
              <div>
                <label htmlFor="full-name" className="block text-xs font-semibold text-[#44403C] mb-1">
                  Full name
                </label>
                <input
                  id="full-name"
                  type="text"
                  required
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  placeholder="Aarav Sharma"
                  className="w-full rounded-xl border border-[#E7E0D6] bg-[#FAF7F2] px-3.5 py-2.5 text-sm text-[#1C1917] outline-none transition focus:border-[#E85D04] focus:bg-white focus:ring-2 focus:ring-[#E85D04]/15"
                />
              </div>
            )}

            <div className="grid gap-4 sm:grid-cols-2">
              <div className={mode === "login" ? "sm:col-span-2" : ""}>
                <label htmlFor="email" className="block text-xs font-semibold text-[#44403C] mb-1">
                  Email address
                </label>
                <input
                  id="email"
                  type="email"
                  required
                  autoComplete="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="you@example.com"
                  className="w-full rounded-xl border border-[#E7E0D6] bg-[#FAF7F2] px-3.5 py-2.5 text-sm text-[#1C1917] outline-none transition focus:border-[#E85D04] focus:bg-white focus:ring-2 focus:ring-[#E85D04]/15"
                />
              </div>
              <div className={mode === "login" ? "sm:col-span-2" : ""}>
                <label htmlFor="password" className="block text-xs font-semibold text-[#44403C] mb-1">
                  Password
                </label>
                <div className="relative">
                  <input
                    id="password"
                    type={showPassword ? "text" : "password"}
                    required
                    minLength={mode === "register" ? 8 : 1}
                    autoComplete={mode === "login" ? "current-password" : "new-password"}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder={mode === "register" ? "Min 8 characters" : "••••••••"}
                    className="w-full rounded-xl border border-[#E7E0D6] bg-[#FAF7F2] px-3.5 py-2.5 pr-10 text-sm text-[#1C1917] outline-none transition focus:border-[#E85D04] focus:bg-white focus:ring-2 focus:ring-[#E85D04]/15"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((v) => !v)}
                    aria-label={showPassword ? "Hide password" : "Show password"}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded-lg p-1 text-[#78716C] hover:bg-[#E7E0D6]/60 hover:text-[#1C1917]"
                  >
                    {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
              </div>
            </div>

            {mode === "register" && (
              <>
                <div className="grid gap-4 sm:grid-cols-2">
                  <div>
                    <label htmlFor="city" className="block text-xs font-semibold text-[#44403C] mb-1">
                      City
                    </label>
                    <select
                      id="city"
                      value={city}
                      onChange={(e) => setCity(e.target.value)}
                      className="w-full rounded-xl border border-[#E7E0D6] bg-[#FAF7F2] px-3.5 py-2.5 text-sm text-[#1C1917] outline-none transition focus:border-[#E85D04] focus:bg-white"
                    >
                      {SUPPORTED_CITIES.map((c) => (
                        <option key={c} value={c}>
                          {c}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label htmlFor="budget" className="block text-xs font-semibold text-[#44403C] mb-1">
                      Default budget (₹)
                    </label>
                    <input
                      id="budget"
                      type="number"
                      min={50}
                      max={20000}
                      value={budget}
                      onChange={(e) => setBudget(e.target.value)}
                      placeholder="500"
                      className="w-full rounded-xl border border-[#E7E0D6] bg-[#FAF7F2] px-3.5 py-2.5 text-sm text-[#1C1917] outline-none transition focus:border-[#E85D04] focus:bg-white"
                    />
                  </div>
                </div>

                <div>
                  <label htmlFor="address" className="block text-xs font-semibold text-[#44403C] mb-1">
                    Delivery address <span className="font-normal text-[#78716C]">(optional)</span>
                  </label>
                  <input
                    id="address"
                    type="text"
                    value={address}
                    onChange={(e) => setAddress(e.target.value)}
                    placeholder="Indiranagar 100 Feet Road, Bengaluru"
                    className="w-full rounded-xl border border-[#E7E0D6] bg-[#FAF7F2] px-3.5 py-2.5 text-sm text-[#1C1917] outline-none transition focus:border-[#E85D04] focus:bg-white"
                  />
                </div>

                <div>
                  <div className="block text-xs font-semibold text-[#44403C] mb-1.5">
                    Dietary preference
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    {DIET_OPTIONS.map((opt) => (
                      <button
                        key={opt.value}
                        type="button"
                        onClick={() => setDiet(opt.value)}
                        className={`rounded-xl border px-3 py-2 text-left transition-all ${
                          diet === opt.value
                            ? "border-[#E85D04] bg-[#FFF7ED] ring-1 ring-[#E85D04]/30"
                            : "border-[#E7E0D6] bg-[#FAF7F2] hover:border-[#D6CFC5]"
                        }`}
                      >
                        <div className="text-xs font-semibold text-[#1C1917]">{opt.label}</div>
                        <div className="text-[10px] text-[#78716C]">{opt.desc}</div>
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <div className="block text-xs font-semibold text-[#44403C] mb-1.5">
                    Avoid dishes with listed allergens
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {COMMON_ALLERGENS.map((a) => {
                      const active = allergens.includes(a);
                      return (
                        <button
                          key={a}
                          type="button"
                          onClick={() => toggleAllergen(a)}
                          className={`inline-flex min-h-[36px] items-center gap-1 rounded-full px-3.5 py-1.5 text-xs font-medium transition-all ${
                            active
                              ? "bg-[#B91C1C] text-white"
                              : "bg-[#F3EDE4] text-[#44403C] hover:bg-[#E7E0D6]"
                          }`}
                        >
                          {active && <Check className="h-3 w-3" />}
                          {a.replace("_", " ")}
                        </button>
                      );
                    })}
                  </div>
                  <p className="mt-1.5 text-[10px] leading-relaxed text-[#78716C]">
                    Filtered using catalog allergen labels only — for severe allergies, please confirm directly with the restaurant.
                  </p>
                </div>
              </>
            )}

            {error && (
              <div
                role="alert"
                className="rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-[#B91C1C]"
              >
                {error}
              </div>
            )}

            <button
              type="submit"
              disabled={submitting}
              className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-[#E85D04] px-4 py-3 text-sm font-semibold text-white shadow-sm shadow-orange-900/15 transition-all hover:bg-[#C2410C] disabled:opacity-60"
            >
              {submitting
                ? "Please wait..."
                : mode === "login"
                  ? "Sign in to Twiggy Genie"
                  : "Create account & start ordering"}
              <ArrowRight className="h-4 w-4" />
            </button>
          </form>
        </div>
      </div>
    </div>
  );
}
