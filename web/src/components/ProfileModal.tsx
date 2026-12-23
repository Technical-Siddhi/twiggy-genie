import { useState, type FormEvent } from "react";
import { Check, Info, Save, X } from "lucide-react";
import { useAuth } from "../context/AuthContext";
import { ApiError } from "../lib/api";
import {
  COMMON_ALLERGENS,
  SUPPORTED_CITIES,
  type DietType,
} from "../lib/types";

export function ProfileModal({ onClose }: { onClose: () => void }) {
  const { user, updateProfile } = useAuth();
  const profile = user?.profile;

  const [city, setCity] = useState(profile?.city ?? "Bengaluru");
  const [address, setAddress] = useState(profile?.address ?? "");
  const [diet, setDiet] = useState<DietType>(profile?.diet ?? "veg");
  const [allergens, setAllergens] = useState<string[]>(profile?.allergens ?? []);
  const [budget, setBudget] = useState(
    profile?.default_budget ? String(profile.default_budget) : "",
  );
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  const toggleAllergen = (a: string) => {
    setAllergens((prev) => (prev.includes(a) ? prev.filter((x) => x !== a) : [...prev, a]));
  };

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setFeedback(null);
    try {
      const parsedBudget = budget.trim() ? Number(budget) : null;
      await updateProfile({
        city,
        address: address.trim() || null,
        diet,
        allergens,
        default_budget:
          parsedBudget && Number.isFinite(parsedBudget) && parsedBudget > 0
            ? Math.round(parsedBudget)
            : null,
      });
      setFeedback({ kind: "ok", text: "Preferences saved and enforced immediately." });
    } catch (err) {
      setFeedback({
        kind: "err",
        text: err instanceof ApiError ? err.message : "Could not save profile.",
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#1C1917]/40 p-4 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="profile-modal-title"
    >
      <div className="w-full max-w-lg animate-fade-in overflow-hidden rounded-2xl border border-[#E7E0D6] bg-white shadow-xl">
        <div className="flex items-center justify-between border-b border-[#F3EDE4] bg-[#FAF7F2] px-5 py-4">
          <div>
            <h2 id="profile-modal-title" className="font-display text-lg font-bold text-[#1C1917]">
              Profile &amp; Dining Guardrails
            </h2>
            <p className="text-xs text-[#78716C]">{user?.email}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close profile dialog"
            className="rounded-lg p-1.5 text-[#57534E] hover:bg-[#E7E0D6]/60"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSave} className="space-y-4 p-5">
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="pref-city" className="mb-1 block text-xs font-semibold text-[#44403C]">
                City
              </label>
              <select
                id="pref-city"
                value={city}
                onChange={(e) => setCity(e.target.value)}
                className="w-full rounded-xl border border-[#E7E0D6] bg-[#FAF7F2] px-3 py-2 text-sm outline-none focus:border-[#E85D04] focus:bg-white"
              >
                {SUPPORTED_CITIES.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="pref-budget" className="mb-1 block text-xs font-semibold text-[#44403C]">
                Default budget (₹)
              </label>
              <input
                id="pref-budget"
                type="number"
                min={50}
                max={20000}
                value={budget}
                onChange={(e) => setBudget(e.target.value)}
                placeholder="No limit"
                className="w-full rounded-xl border border-[#E7E0D6] bg-[#FAF7F2] px-3 py-2 text-sm outline-none focus:border-[#E85D04] focus:bg-white"
              />
            </div>
          </div>

          <div>
            <label htmlFor="pref-address" className="mb-1 block text-xs font-semibold text-[#44403C]">
              Default delivery address
            </label>
            <input
              id="pref-address"
              type="text"
              value={address}
              onChange={(e) => setAddress(e.target.value)}
              placeholder="MG Road, Bengaluru"
              className="w-full rounded-xl border border-[#E7E0D6] bg-[#FAF7F2] px-3 py-2 text-sm outline-none focus:border-[#E85D04] focus:bg-white"
            />
          </div>

          <div>
            <label htmlFor="pref-diet" className="mb-1 block text-xs font-semibold text-[#44403C]">
              Dietary preference (server-enforced)
            </label>
            <select
              id="pref-diet"
              value={diet}
              onChange={(e) => setDiet(e.target.value as DietType)}
              className="w-full rounded-xl border border-[#E7E0D6] bg-[#FAF7F2] px-3 py-2 text-sm outline-none focus:border-[#E85D04] focus:bg-white"
            >
              <option value="veg">Vegetarian (veg)</option>
              <option value="jain">Jain (jain)</option>
              <option value="eggetarian">Eggetarian (eggetarian)</option>
              <option value="nonveg">Non-veg / no restriction (nonveg)</option>
            </select>
          </div>

          <div>
            <div className="mb-1.5 block text-xs font-semibold text-[#44403C]">
              Avoid dishes with listed allergens
            </div>
            <div className="flex flex-wrap gap-1.5">
              {COMMON_ALLERGENS.map((a) => {
                const active = allergens.includes(a);
                return (
                  <button
                    key={a}
                    type="button"
                    onClick={() => toggleAllergen(a)}
                    className={`inline-flex items-center gap-1 rounded-full px-3 py-1.5 text-xs font-medium transition-all ${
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
              Filtered using catalog allergen tags only — for severe allergies, please confirm directly with the restaurant.
            </p>
          </div>

          <div className="flex items-start gap-2 rounded-xl border border-[#E7E0D6] bg-[#FAF7F2] p-3 text-[11px] text-[#57534E]">
            <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#E85D04]" />
            <span>
              Your profile preferences persist in PostgreSQL. Chat conversation history is
              currently stored in server memory and resets when the backend restarts.
            </span>
          </div>

          {feedback && (
            <div
              className={`rounded-xl px-3 py-2 text-xs font-medium ${
                feedback.kind === "ok"
                  ? "bg-green-50 text-[#15803D] border border-green-200"
                  : "bg-red-50 text-[#B91C1C] border border-red-200"
              }`}
            >
              {feedback.text}
            </div>
          )}

          <div className="flex justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={onClose}
              className="rounded-xl border border-[#E7E0D6] px-4 py-2 text-xs font-medium text-[#57534E] hover:bg-[#F3EDE4]"
            >
              Close
            </button>
            <button
              type="submit"
              disabled={saving}
              className="inline-flex items-center gap-1.5 rounded-xl bg-[#E85D04] px-4 py-2 text-xs font-semibold text-white shadow-sm hover:bg-[#C2410C] disabled:opacity-60"
            >
              <Save className="h-3.5 w-3.5" />
              {saving ? "Saving..." : "Save preferences"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
