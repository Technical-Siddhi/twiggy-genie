import { Fragment, type ReactNode } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  CloudSun,
  Flame,
  Plus,
  Sparkles,
  Star,
  Store,
} from "lucide-react";
import type {
  ChatDishCard,
  ChatRestaurantCard,
  ContextualRecommendations,
  UiChatMessage,
} from "../lib/types";
import { PreviewCard } from "./PreviewCard";
import { ToolTracePanel } from "./ToolTracePanel";

interface ChatMessageListProps {
  messages: UiChatMessage[];
  userName: string;
  userCity: string;
  userDiet: string;
  streaming: boolean;
  contextualRecs?: ContextualRecommendations | null;
  onQuickPrompt: (text: string) => void;
  onAddDish: (dishId: string) => void;
  onInspectRestaurant: (restaurant: ChatRestaurantCard) => void;
  onConfirmAction: (text: string) => void;
  onTrackOrder: (orderId: string) => void;
}

/**
 * Extracts an explicit restaurant count requested by the user prompt
 * (e.g., "top 2 restaurants", "show 3 places", "find 1 biryani spot").
 */
export function parseRequestedRestaurantLimit(prompt?: string): number | null {
  if (!prompt) return null;
  const m = prompt.match(
    /\b(?:top|best|first|find|show|give me|suggest|list)\s+(?:me\s+)?(\d{1,2})\s+(?:\w+\s+){0,2}(?:restaurant|restaurants|place|places|spot|spots|option|options|cafe|cafes)\b/i,
  );
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isInteger(n) && n >= 1 && n <= 10 ? n : null;
}

/**
 * Hides noisy internal UUID strings (confirmation/order UUIDs) from customer prose
 * while keeping human-readable IDs like TG-2026-XXXXXX, R001, and D0001 intact.
 */
function stripInternalUuids(text: string): string {
  return text
    .replace(
      /\s*\(\s*(?:confirmation\s*id|order\s*id|id)?\s*:?\s*`?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}`?\s*\)/gi,
      "",
    )
    .replace(
      /^[-*•]\s*\*{0,2}(?:Confirmation|Order)\s+ID:?\*{0,2}\s*`?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}`?\s*$/gim,
      "",
    )
    .replace(
      /`?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}`?/gi,
      "",
    )
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * XSS-safe inline Markdown renderer (zero dangerouslySetInnerHTML).
 * Supports inline code, bold+italic, bold, and italic.
 */
function renderInlineMarkdown(text: string): ReactNode[] {
  const tokenRe = /(`[^`]+`|\*\*\*[^*]+\*\*\*|\*\*[^*]+\*\*|__[^_]+__|\*[^*\n]+\*)/g;
  const parts = text.split(tokenRe);
  return parts.map((part, i) => {
    if (!part) return null;
    if (part.startsWith("`") && part.endsWith("`") && part.length >= 2) {
      return (
        <code
          key={i}
          className="rounded bg-[#F3EDE4] px-1.5 py-0.5 font-mono text-[11px] text-[#9A3412]"
        >
          {part.slice(1, -1)}
        </code>
      );
    }
    if (part.startsWith("***") && part.endsWith("***") && part.length >= 6) {
      return (
        <strong key={i} className="font-semibold italic text-[#1C1917]">
          {part.slice(3, -3)}
        </strong>
      );
    }
    if (
      ((part.startsWith("**") && part.endsWith("**")) ||
        (part.startsWith("__") && part.endsWith("__"))) &&
      part.length >= 4
    ) {
      return (
        <strong key={i} className="font-semibold text-[#1C1917]">
          {part.slice(2, -2)}
        </strong>
      );
    }
    if (part.startsWith("*") && part.endsWith("*") && part.length >= 2) {
      return (
        <em key={i} className="italic text-[#44403C]">
          {part.slice(1, -1)}
        </em>
      );
    }
    return <Fragment key={i}>{part}</Fragment>;
  });
}

/**
 * Safe block-level Markdown renderer (zero dangerouslySetInnerHTML).
 * Supports headings (#..####), fenced code blocks, horizontal rules, bullet & numbered lists.
 */
export function renderFormattedText(rawContent: string) {
  const content = stripInternalUuids(rawContent);
  const lines = content.split("\n");
  const blocks: ReactNode[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      blocks.push(<div key={`sp-${i}`} className="h-1" />);
      i += 1;
      continue;
    }

    // Fenced code block
    if (trimmed.startsWith("```")) {
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !lines[i].trim().startsWith("```")) {
        codeLines.push(lines[i]);
        i += 1;
      }
      i += 1; // skip closing fence
      blocks.push(
        <pre
          key={`code-${i}`}
          className="overflow-x-auto rounded-xl border border-[#E7E0D6] bg-[#FAF7F2] p-3 font-mono text-[11px] text-[#292524]"
        >
          {codeLines.join("\n")}
        </pre>,
      );
      continue;
    }

    // Horizontal rule
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      blocks.push(<hr key={`hr-${i}`} className="my-2 border-[#E7E0D6]" />);
      i += 1;
      continue;
    }

    // Headings (#, ##, ###, ####)
    const headingMatch = trimmed.match(/^(#{1,4})\s+(.*)$/);
    if (headingMatch) {
      const level = headingMatch[1].length;
      const body = headingMatch[2];
      const cls =
        level === 1
          ? "pt-1 text-base font-bold text-[#1C1917]"
          : level === 2
            ? "pt-1 text-[14.5px] font-bold text-[#1C1917]"
            : "pt-0.5 text-[13.5px] font-semibold text-[#1C1917]";
      blocks.push(
        <div key={`h-${i}`} className={cls}>
          {renderInlineMarkdown(body)}
        </div>,
      );
      i += 1;
      continue;
    }

    // Ordered list item (1. ...)
    const orderedMatch = trimmed.match(/^(\d+)\.\s+(.*)$/);
    if (orderedMatch) {
      blocks.push(
        <div key={`ol-${i}`} className="flex items-start gap-2 pl-1">
          <span className="min-w-[18px] shrink-0 font-mono text-xs font-semibold text-[#C2410C] pt-[1px]">
            {orderedMatch[1]}.
          </span>
          <span className="min-w-0 flex-1">{renderInlineMarkdown(orderedMatch[2])}</span>
        </div>,
      );
      i += 1;
      continue;
    }

    // Bullet list item (-, *, •)
    if (/^[-*•]\s+/.test(trimmed)) {
      blocks.push(
        <div key={`ul-${i}`} className="flex items-start gap-2 pl-1">
          <span className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-[#E85D04]" />
          <span className="min-w-0 flex-1">
            {renderInlineMarkdown(trimmed.replace(/^[-*•]\s+/, ""))}
          </span>
        </div>,
      );
      i += 1;
      continue;
    }

    blocks.push(
      <p key={`p-${i}`} className="break-words">
        {renderInlineMarkdown(trimmed)}
      </p>,
    );
    i += 1;
  }

  return (
    <div className="space-y-1.5 text-[13.5px] leading-relaxed text-[#292524]">{blocks}</div>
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

function RestaurantCard({
  r,
  rank,
  onInspect,
}: {
  r: ChatRestaurantCard;
  rank: number;
  onInspect: (r: ChatRestaurantCard) => void;
}) {
  return (
    <button
      key={r.id}
      type="button"
      onClick={() => onInspect(r)}
      className="flex flex-col rounded-xl border border-[#E7E0D6] bg-white p-3 text-left shadow-sm transition-all hover:border-[#E85D04] hover:shadow"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex items-center gap-1.5 min-w-0">
          <span className="inline-flex h-4 min-w-[18px] shrink-0 items-center justify-center rounded bg-[#F3EDE4] px-1 font-mono text-[9px] font-bold text-[#57534E]">
            #{rank}
          </span>
          <Store className="h-3.5 w-3.5 shrink-0 text-[#E85D04]" />
          <span className="truncate text-xs font-semibold text-[#1C1917]">{r.name}</span>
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
        <span className={`font-semibold ${r.is_open ? "text-[#15803D]" : "text-[#B91C1C]"}`}>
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
  );
}

/**
 * Groups dish cards strictly under their originating restaurant header.
 */
function groupDishesByRestaurant(
  dishes: ChatDishCard[],
  restaurants: ChatRestaurantCard[],
): Array<{ key: string; name: string; id?: string; dishes: ChatDishCard[] }> {
  const restNames = new Map(restaurants.map((r) => [r.id, r.name]));
  const map = new Map<string, { key: string; name: string; id?: string; dishes: ChatDishCard[] }>();

  for (const d of dishes) {
    const rid = d.restaurant_id ?? "unknown";
    const rname = d.restaurant_name ?? restNames.get(rid) ?? (rid !== "unknown" ? rid : "Menu Items");
    const existing = map.get(rid);
    if (existing) {
      existing.dishes.push(d);
    } else {
      map.set(rid, {
        key: rid,
        name: rname,
        id: rid !== "unknown" ? rid : undefined,
        dishes: [d],
      });
    }
  }
  return [...map.values()];
}

const SUGGESTED_PROMPTS = [
  "Find top-rated open restaurants near me under ₹300",
  "Order dinner for 4 under ₹1,200: 2 veg, 1 Jain, 1 peanut allergy",
  "Kuch halka aur tasty suggest karo under ₹250",
  "Desserts delivering fastest right now",
];

export function ChatMessageList({
  messages,
  userName,
  userCity,
  userDiet,
  streaming,
  contextualRecs,
  onQuickPrompt,
  onAddDish,
  onInspectRestaurant,
  onConfirmAction,
  onTrackOrder,
}: ChatMessageListProps) {
  if (messages.length === 0) {
    const weather = contextualRecs?.weather;
    return (
      <div className="flex min-h-full flex-col items-center justify-start sm:justify-center px-4 sm:px-6 py-6 sm:py-8 text-center">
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

        {/* Live IST Time + Open-Meteo Weather context pill (never fabricates weather) */}
        {contextualRecs && (
          <div className="mt-4 flex flex-wrap items-center justify-center gap-2 text-[11px]">
            <span className="inline-flex items-center gap-1.5 rounded-full border border-[#E7E0D6] bg-white px-3 py-1 text-[#44403C] shadow-xs">
              <Clock className="h-3.5 w-3.5 text-[#E85D04]" />
              <strong>{contextualRecs.time.label}</strong>
              <span className="text-[#78716C]">{contextualRecs.time.local_time} IST</span>
            </span>
            {weather?.available && (
              <span
                title={weather.attribution ?? undefined}
                className="inline-flex items-center gap-1.5 rounded-full border border-[#E7E0D6] bg-white px-3 py-1 text-[#44403C] shadow-xs"
              >
                <CloudSun className="h-3.5 w-3.5 text-[#E85D04]" />
                <strong>{weather.temperature_c}°C</strong>
                <span>{weather.condition}</span>
                <span className="text-[10px] text-[#78716C]">· {weather.source ?? "Live"}</span>
              </span>
            )}
          </div>
        )}

        <div className="mt-6 grid w-full max-w-xl gap-2.5 sm:grid-cols-2">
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

        {/* Real open-catalog contextual suggestions */}
        {contextualRecs && contextualRecs.suggestions.length > 0 && (
          <div className="mt-6 w-full max-w-xl text-left">
            <div className="mb-2 flex items-center justify-between px-1">
              <span className="text-[10px] font-semibold uppercase tracking-[0.12em] text-[#78716C]">
                Contextual suggestions · open kitchens now
              </span>
              {contextualRecs.weather?.available && contextualRecs.weather.fetched_at && (
                <span className="text-[10px] text-[#A8A29E]">
                  Weather updated{" "}
                  {new Date(contextualRecs.weather.fetched_at).toLocaleTimeString([], {
                    hour: "2-digit",
                    minute: "2-digit",
                  })}
                </span>
              )}
            </div>
            <div className="grid gap-2 sm:grid-cols-2">
              {contextualRecs.suggestions.slice(0, 4).map((s) => (
                <div
                  key={s.dish_id}
                  className="flex items-center justify-between gap-2 rounded-xl border border-[#E7E0D6] bg-white px-3 py-2.5 shadow-xs"
                >
                  <div className="min-w-0">
                    <div className="truncate text-xs font-semibold text-[#1C1917]">
                      {s.dish_name}
                    </div>
                    <div className="truncate text-[10px] text-[#78716C]">
                      {s.restaurant_name} · ₹{s.price}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => onAddDish(s.dish_id)}
                    className="shrink-0 rounded-lg border border-[#E85D04]/40 bg-[#FFF7ED] px-2.5 py-1 text-[10px] font-semibold text-[#C2410C] hover:bg-[#E85D04] hover:text-white"
                  >
                    + Add
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}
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

        const requestedLimit = parseRequestedRestaurantLimit(msg.userPrompt);
        const primaryCount =
          requestedLimit !== null
            ? Math.min(requestedLimit, msg.restaurants.length)
            : msg.restaurants.length;
        const primaryRestaurants = msg.restaurants.slice(0, primaryCount);
        const additionalRestaurants = msg.restaurants.slice(primaryCount);
        const dishGroups = groupDishesByRestaurant(msg.dishes, msg.restaurants);
        const hasRunningTool = msg.toolTraces.some((t) => t.status === "running");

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
                      <span className="ml-1">
                        {hasRunningTool
                          ? "Running verified MCP tools..."
                          : "Preparing your response..."}
                      </span>
                    </div>
                  )}
                </div>
              )}

              {/* Real ranked restaurant cards from search_restaurants */}
              {primaryRestaurants.length > 0 && (
                <div className="mt-2.5 space-y-2">
                  {additionalRestaurants.length > 0 && (
                    <div className="text-[10px] font-semibold uppercase tracking-wider text-[#78716C]">
                      Top {primaryRestaurants.length} recommended
                    </div>
                  )}
                  <div className="grid gap-2 sm:grid-cols-2">
                    {primaryRestaurants.map((r, i) => (
                      <RestaurantCard
                        key={r.id}
                        r={r}
                        rank={r.rank ?? i + 1}
                        onInspect={onInspectRestaurant}
                      />
                    ))}
                  </div>
                </div>
              )}

              {additionalRestaurants.length > 0 && (
                <details className="mt-2 rounded-xl border border-[#E7E0D6] bg-[#FAF7F2] px-3 py-2">
                  <summary className="cursor-pointer text-[11px] font-semibold text-[#57534E]">
                    Additional matching options ({additionalRestaurants.length})
                  </summary>
                  <div className="mt-2 grid gap-2 sm:grid-cols-2">
                    {additionalRestaurants.map((r, i) => (
                      <RestaurantCard
                        key={r.id}
                        r={r}
                        rank={r.rank ?? primaryCount + i + 1}
                        onInspect={onInspectRestaurant}
                      />
                    ))}
                  </div>
                </details>
              )}

              {/* Real dish cards grouped under their correct restaurant */}
              {dishGroups.length > 0 && (
                <div className="mt-2.5 space-y-3">
                  {dishGroups.map((group) => (
                    <div key={group.key} className="space-y-1.5">
                      <div className="flex items-center gap-1.5 px-0.5 text-[11px] font-semibold text-[#44403C]">
                        <Store className="h-3.5 w-3.5 text-[#E85D04]" />
                        <span>{group.name}</span>
                        {group.id && (
                          <span className="font-mono text-[10px] font-normal text-[#78716C]">
                            ({group.id})
                          </span>
                        )}
                      </div>
                      <div className="grid gap-2 sm:grid-cols-2">
                        {group.dishes.map((d) => (
                          <div
                            key={`${group.key}-${d.id}`}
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
