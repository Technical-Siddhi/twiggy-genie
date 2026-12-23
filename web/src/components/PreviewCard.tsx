import { useEffect, useState } from "react";
import { AlertTriangle, Clock, MapPin, ShieldCheck, X } from "lucide-react";
import type { OrderPreview } from "../lib/types";

interface PreviewCardProps {
  preview?: OrderPreview;
  confirmationStage: "first" | "second";
  confirmationId: string;
  expiresAt: string;
  total: number;
  threshold?: number;
  disabled?: boolean;
  onConfirm: () => void;
  onDecline: () => void;
}

export function PreviewCard({
  preview,
  confirmationStage,
  confirmationId,
  expiresAt,
  total,
  threshold = 2000,
  disabled = false,
  onConfirm,
  onDecline,
}: PreviewCardProps) {
  const [secondsLeft, setSecondsLeft] = useState<number>(() =>
    Math.max(0, Math.floor((new Date(expiresAt).getTime() - Date.now()) / 1000)),
  );
  const [submitted, setSubmitted] = useState(false);

  useEffect(() => {
    setSubmitted(false);
  }, [confirmationId, confirmationStage]);

  useEffect(() => {
    const tick = () => {
      setSecondsLeft(
        Math.max(0, Math.floor((new Date(expiresAt).getTime() - Date.now()) / 1000)),
      );
    };
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [expiresAt]);

  const expired = secondsLeft <= 0;
  const mins = Math.floor(secondsLeft / 60);
  const secs = String(secondsLeft % 60).padStart(2, "0");
  const isSecondStage = confirmationStage === "second";

  return (
    <div
      className={`mt-2.5 overflow-hidden rounded-2xl border shadow-sm ${
        isSecondStage
          ? "border-amber-300 bg-amber-50/70"
          : "border-[#E7E0D6] bg-white"
      }`}
    >
      <div
        className={`flex items-center justify-between gap-2 px-4 py-2.5 border-b ${
          isSecondStage
            ? "border-amber-200 bg-amber-100/80"
            : "border-[#F3EDE4] bg-[#FAF7F2]"
        }`}
      >
        <div className="flex items-center gap-2">
          {isSecondStage ? (
            <AlertTriangle className="h-4 w-4 text-amber-700" />
          ) : (
            <ShieldCheck className="h-4 w-4 text-[#E85D04]" />
          )}
          <span className="text-xs font-semibold text-[#1C1917]">
            {isSecondStage
              ? `High-Value Reconfirmation (> ₹${threshold.toLocaleString("en-IN")})`
              : "Order Preview — Explicit Confirmation Required"}
          </span>
        </div>
        <span
          className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-mono text-[10px] font-medium ${
            expired
              ? "bg-red-100 text-[#B91C1C]"
              : "bg-white text-[#57534E] ring-1 ring-[#E7E0D6]"
          }`}
        >
          <Clock className="h-3 w-3" />
          {expired ? "Expired" : `${mins}:${secs}`}
        </span>
      </div>

      <div className="space-y-3 p-4">
        {preview && (
          <>
            <div className="flex items-start justify-between gap-3">
              <div>
                <div className="text-sm font-semibold text-[#1C1917]">
                  {preview.restaurant.name}
                </div>
                <div className="mt-0.5 flex items-center gap-1.5 text-xs text-[#57534E]">
                  <MapPin className="h-3 w-3 shrink-0" />
                  <span>{preview.delivery_address}</span>
                </div>
              </div>
              {typeof preview.eta_minutes === "number" && (
                <span className="shrink-0 rounded-full bg-[#FFF7ED] px-2.5 py-1 text-[11px] font-semibold text-[#C2410C]">
                  ~{preview.eta_minutes} mins
                </span>
              )}
            </div>

            <div className="divide-y divide-[#F3EDE4] rounded-xl border border-[#F3EDE4] bg-[#FAF7F2]/60">
              {preview.items.map((item, i) => (
                <div
                  key={`${item.dish_id}-${i}`}
                  className="flex items-center justify-between gap-2 px-3 py-2 text-xs"
                >
                  <div className="min-w-0">
                    <span className="font-semibold text-[#1C1917]">{item.quantity}×</span>{" "}
                    <span className="text-[#44403C]">
                      {item.name || item.dish_name || "Item"}
                    </span>
                  </div>
                  <span className="font-mono font-medium text-[#1C1917]">
                    ₹{item.line_total.toLocaleString("en-IN")}
                  </span>
                </div>
              ))}
            </div>
          </>
        )}

        <div className="flex items-center justify-between border-t border-[#F3EDE4] pt-2.5">
          <div>
            <div className="text-[11px] uppercase tracking-wider text-[#78716C]">
              Total Payable
            </div>
            <div className="text-[10px] text-[#78716C]">
              Awaiting your explicit confirmation
            </div>
          </div>
          <div className="font-display text-xl font-bold text-[#1C1917]">
            ₹{total.toLocaleString("en-IN")}
          </div>
        </div>

        {isSecondStage && (
          <p className="rounded-lg bg-amber-100/70 px-3 py-2 text-xs text-amber-900">
            This order exceeds ₹{threshold.toLocaleString("en-IN")}. For your safety,
            please explicitly confirm a second time before placement.
          </p>
        )}

        <div className="flex flex-wrap items-center gap-2 pt-1">
          <button
            type="button"
            disabled={disabled || expired || submitted}
            onClick={() => {
              if (submitted || disabled || expired) return;
              setSubmitted(true);
              onConfirm();
            }}
            className={`inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl px-4 py-2.5 text-xs font-semibold text-white shadow-sm transition-all disabled:cursor-not-allowed disabled:opacity-50 ${
              isSecondStage
                ? "bg-amber-700 hover:bg-amber-800"
                : "bg-[#E85D04] hover:bg-[#C2410C]"
            }`}
          >
            <ShieldCheck className="h-3.5 w-3.5" />
            {submitted
              ? "Submitting..."
              : isSecondStage
                ? `Yes, confirm ₹${total.toLocaleString("en-IN")} order`
                : "Yes, place order"}
          </button>
          <button
            type="button"
            disabled={disabled || submitted}
            onClick={() => {
              if (submitted || disabled) return;
              setSubmitted(true);
              onDecline();
            }}
            className="inline-flex items-center justify-center gap-1 rounded-xl border border-[#E7E0D6] bg-white px-3.5 py-2.5 text-xs font-medium text-[#57534E] transition-colors hover:bg-[#F3EDE4] disabled:opacity-50"
          >
            <X className="h-3.5 w-3.5" />
            Cancel
          </button>
        </div>
      </div>
    </div>
  );
}
