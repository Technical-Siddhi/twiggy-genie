import { Fragment, type ReactNode } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Flame,
  Plus,
  Sparkles,
  Star,
  Store,
} from "lucide-react";
import type { ChatDishCard, ChatRestaurantCard, UiChatMessage } from "../lib/types";
import { PreviewCard } from "./PreviewCard";
import { ToolTracePanel } from "./ToolTracePanel";

interface ChatMessageListProps {
  messages: UiChatMessage[];
  userName: string;
  userCity: string;
  userDiet: string;
  streaming: boolean;
  onQuickPrompt: (text: string) => void;
  onAddDish: (dishId: string) => void;
  onInspectRestaurant: (restaurant: ChatRestaurantCard) => void;
  onConfirmAction: (text: string) => void;
  onTrackOrder: (orderId: string) => void;
}

/**
 * Lightweight, XSS-safe inline markdown renderer (bold, inline code, bullet lists).
 */
function renderInlineMarkdown(text: string): ReactNode[] {
  const parts = text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
  return parts.map((part, i) => {
    if (part.startsWith("**") && part.endsWith("**")) {
      return (
        <strong key={i} className="font-semibold text-[#1C1917]">
          {part.slice(2, -2)}
        </strong>
      );
    }
    if (part.startsWith("`") && part.endsWith("`")) {
      return (
        <code
          key={i}
          className="rounded bg-[#F3EDE4] px-1.5 py-0.5 font-mono text-[11px] text-[#9A3412]"
        >
          {part.slice(1, -1)}
        </code>
      );
    }
    return <Fragment key={i}>{part}</Fragment>;
  });
}

function renderFormattedText(content: string) {
  const lines = content.split("\n");
  return (
    <div className="space-y-1.5 text-[13.5px] leading-relaxed text-[#292524]">
      {lines.map((line, i) => {
        const trimmed = line.trim();
        if (!trimmed) return <div key={i} className="h-1" />;
        if (/^[-*•]\s+/.test(trimmed)) {
          return (
            <div key={i} className="flex items-start gap-2 pl-1">
              <span className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-[#E85D04]" />
              <span>{renderInlineMarkdown(trimmed.replace(/^[-*•]\s+/, ""))}</span>
            </div>
          );
        }
        return <p key={i}>{renderInlineMarkdown(trimmed)}</p>;
      })}
    </div>
  );
}

function VegBadge({ vegType }: { vegType: ChatDishCard["veg_type"] }) {
  const color =
    vegType === "veg"
      ? "border-[#15803D] text-[#15803D]"
      : vegType === "egg"
        ? "border-amber-600 text-amber-600"
        : "border-[#B91C1C] text-[#B91C1C]";
  return (
    <span
      className={`inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-[3px] border ${color}`}
      title={vegType}
    >
      <span className="h-1.5 w-1.5 rounded-full bg-current" />
    </span>
  );
}

const SUGGESTED_PROMPTS = [
  "Find top-rated open restaurants near me under ₹300",
  "Show me something spicy and safe for my diet",
  "Kuch halka aur tasty suggest karo under ₹250",
  "Desserts delivering fastest right now",
];

export function ChatMessageList({
  messages,
  userName,
  userCity,
  userDiet,
  streaming,
  onQuickPrompt,
  onAddDish,
  onInspectRestaurant,
  onConfirmAction,
  onTrackOrder,
}: ChatMessageListProps) {
  if (messages.length === 0) {
    return (
      <div className="flex h-full flex-col items-center justify-center px-6 py-10 text-center">
        <div className="mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-gradient-to-br from-[#FFF7ED] to-[#FFEDD5] text-[#E85D04] shadow-sm ring-1 ring-orange-200/70">
          <Sparkles className="h-7 w-7" />
        </div>
        <h1 className="font-display text-2xl sm:text-3xl font-bold text-[#1C1917]">
          What are you craving, {userName.split(" ")[0]}?
        </h1>
        <p className="mt-2 max-w-md text-sm text-[#57534E]">
          Ordering in <strong className="text-[#1C1917]">{userCity}</strong> with{" "}
          <strong className="text-[#15803D]">{userDiet}</strong> guardrails enforced on every
          MCP tool call. Speak or type in English, Hindi, or Hinglish.
        </p>

        <div className="mt-7 grid w-full max-w-xl gap-2.5 sm:grid-cols-2">
          {SUGGESTED_PROMPTS.map((prompt) => (
            <button
              key={prompt}
              type="button"
              onClick={() => onQuickPrompt(prompt)}
              className="group rounded-2xl border border-[#E7E0D6] bg-white px-4 py-3 text-left text-xs font-medium text-[#44403C] shadow-sm transition-all hover:-translate-y-0.5 hover:border-[#E85D04] hover:shadow"
            >
              <span className="line-clamp-2 group-hover:text-[#1C1917]">{prompt}</span>
            </button>
          ))}
        </div>
      </div>
    );
  }

  return (
    <div className="mx-auto w-full max-w-3xl space-y-5 px-4 py-6 sm:px-6">
      {messages.map((msg, idx) => {
        const isLast = idx === messages.length - 1;
        if (msg.role === "user") {
          return (
            <div key={msg.id} className="flex justify-end animate-fade-in">
              <div className="max-w-[82%] rounded-2xl rounded-br-md bg-[#1C1917] px-4 py-2.5 text-sm leading-relaxed text-[#FAF7F2] shadow-sm">
                {msg.content}
              </div>
            </div>
          );
        }

        return (
          <div key={msg.id} className="flex items-start gap-3 animate-fade-in">
            <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-[#E85D04] to-[#C2410C] text-white shadow-sm">
              <Sparkles className="h-4 w-4" />
            </div>

            <div className="min-w-0 flex-1">
              <div className="mb-1 flex items-center gap-2">
                <span className="text-xs font-semibold text-[#1C1917]">Twiggy Genie</span>
                {msg.model && (
                  <span className="rounded bg-[#F3EDE4] px-1.5 py-0.5 font-mono text-[9px] text-[#78716C]">
                    {msg.model}
                  </span>
                )}
                {typeof msg.latency_ms === "number" && (
                  <span className="font-mono text-[10px] text-[#A8A29E]">
                    {(msg.latency_ms / 1000).toFixed(1)}s
                  </span>
                )}
              </div>

              {/* Actual MCP tool-call trace panel */}
              <ToolTracePanel traces={msg.toolTraces} />

              {/* Streamed assistant prose */}
              {(msg.content || msg.streaming) && (
                <div className="rounded-2xl rounded-tl-md border border-[#E7E0D6] bg-white px-4 py-3 shadow-sm">
                  {msg.content ? (
                    renderFormattedText(msg.content)
                  ) : (
                    <div className="flex items-center gap-1.5 py-1 text-xs text-[#78716C]">
                      <span className="h-1.5 w-1.5 rounded-full bg-[#E85D04] animate-genie-dot" />
                      <span
                        className="h-1.5 w-1.5 rounded-full bg-[#E85D04] animate-genie-dot"
                        style={{ animationDelay: "0.2s" }}
                      />
                      <span
                        className="h-1.5 w-1.5 rounded-full bg-[#E85D04] animate-genie-dot"
                        style={{ animationDelay: "0.4s" }}
                      />
                      <span className="ml-1">Thinking with live MCP tools...</span>
                    </div>
                  )}
                </div>
              )}

              {/* Real restaurant recommendation cards from search_restaurants */}
              {msg.restaurants.length > 0 && (
                <div className="mt-2.5 grid gap-2 sm:grid-cols-2">
                  {msg.restaurants.map((r) => (
                    <button
                      key={r.id}
                      type="button"
                      onClick={() => onInspectRestaurant(r)}
                      className="flex flex-col rounded-xl border border-[#E7E0D6] bg-white p-3 text-left shadow-sm transition-all hover:border-[#E85D04] hover:shadow"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <Store className="h-3.5 w-3.5 shrink-0 text-[#E85D04]" />
                          <span className="truncate text-xs font-semibold text-[#1C1917]">
                            {r.name}
                          </span>
                        </div>
                        <span className="shrink-0 inline-flex items-center gap-0.5 rounded bg-[#FFF7ED] px-1.5 py-0.5 text-[10px] font-semibold text-[#C2410C]">
                          <Star className="h-2.5 w-2.5 fill-current" />
                          {r.rating}
                        </span>
                      </div>
                      <div className="mt-1 text-[11px] text-[#78716C]">
                        {r.cuisine} · {r.id}
                      </div>
                      <div className="mt-2 flex items-center justify-between text-[10px]">
                        <span
                          className={`font-semibold ${
                            r.is_open ? "text-[#15803D]" : "text-[#B91C1C]"
                          }`}
                        >
                          {r.is_open ? "Open now" : "Closed"}
                        </span>
                        <span className="flex items-center gap-2 text-[#57534E]">
                          {typeof r.eta_minutes === "number" && (
                            <span className="inline-flex items-center gap-0.5">
                              <Clock className="h-2.5 w-2.5" />
                              {r.eta_minutes}m
                            </span>
                          )}
                          {typeof r.min_price === "number" && (
                            <span className="font-mono">from ₹{r.min_price}</span>
                          )}
                        </span>
                      </div>
                    </button>
                  ))}
                </div>
              )}

              {/* Real dish recommendation cards from get_menu */}
              {msg.dishes.length > 0 && (
                <div className="mt-2.5 grid gap-2 sm:grid-cols-2">
                  {msg.dishes.map((d) => (
                    <div
                      key={d.id}
                      className="flex flex-col justify-between rounded-xl border border-[#E7E0D6] bg-white p-3 shadow-sm"
                    >
                      <div>
                        <div className="flex items-start justify-between gap-2">
                          <div className="flex items-start gap-1.5 min-w-0">
                            <div className="mt-0.5">
                              <VegBadge vegType={d.veg_type} />
                            </div>
                            <span className="text-xs font-semibold text-[#1C1917] leading-snug">
                              {d.name}
                            </span>
                          </div>
                          <span className="shrink-0 font-mono text-xs font-bold text-[#1C1917]">
                            ₹{d.price}
                          </span>
                        </div>
                        <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[10px] text-[#78716C]">
                          <span className="font-mono">{d.id}</span>
                          {d.jain_friendly && (
                            <span className="rounded bg-green-50 px-1.5 py-0.5 font-medium text-[#15803D]">
                              Jain
                            </span>
                          )}
                          {d.spice_level > 0 && (
                            <span className="inline-flex items-center gap-0.5 text-orange-700">
                              <Flame className="h-2.5 w-2.5" />
                              {d.spice_level}/5
                            </span>
                          )}
                          {d.allergens.length > 0 && (
                            <span className="text-[#78716C]">({d.allergens.join(", ")})</span>
                          )}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => onAddDish(d.id)}
                        className="mt-2.5 inline-flex w-full items-center justify-center gap-1 rounded-lg border border-[#E85D04]/40 bg-[#FFF7ED] py-1.5 text-[11px] font-semibold text-[#C2410C] transition hover:bg-[#E85D04] hover:text-white"
                      >
                        <Plus className="h-3 w-3" />
                        Add to cart
                      </button>
                    </div>
                  ))}
                </div>
              )}

              {/* Order preview & explicit confirmation card */}
              {msg.confirmationPrompt && (
                <PreviewCard
                  preview={msg.preview}
                  confirmationStage={msg.confirmationPrompt.stage}
                  confirmationId={msg.confirmationPrompt.confirmation_id}
                  expiresAt={msg.confirmationPrompt.expires_at}
                  total={msg.confirmationPrompt.total}
                  threshold={msg.confirmationPrompt.threshold}
                  disabled={streaming || !isLast}
                  onConfirm={() => onConfirmAction("yes")}
                  onDecline={() => onConfirmAction("no")}
                />
              )}

              {/* Order placed receipt */}
              {msg.placedOrder && (
                <div className="mt-2.5 rounded-2xl border border-green-200 bg-green-50/70 p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <CheckCircle2 className="h-5 w-5 text-[#15803D]" />
                      <div>
                        <div className="text-sm font-bold text-[#14532D]">
                          Order Placed — {String(msg.placedOrder.order_number ?? "")}
                        </div>
                        <div className="text-xs text-[#166534]">
                          Total ₹{Number(msg.placedOrder.total ?? 0).toLocaleString("en-IN")} · Status:{" "}
                          <span className="font-mono font-semibold">
                            {String(msg.placedOrder.status ?? "PLACED")}
                          </span>
                        </div>
                      </div>
                    </div>
                    {typeof msg.placedOrder.order_id === "string" && (
                      <button
                        type="button"
                        onClick={() => onTrackOrder(String(msg.placedOrder!.order_id))}
                        className="rounded-xl bg-[#15803D] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[#166534]"
                      >
                        Track live
                      </button>
                    )}
                  </div>
                </div>
              )}

              {/* Error banner */}
              {msg.error && (
                <div
                  role="alert"
                  className="mt-2 flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-[#B91C1C]"
                >
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                  <div>
                    <span className="font-semibold">{msg.error.code}:</span> {msg.error.message}
                  </div>
                </div>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}
