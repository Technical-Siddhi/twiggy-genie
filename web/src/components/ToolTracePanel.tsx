import { useState } from "react";
import { AlertTriangle, CheckCircle2, ChevronDown, ChevronRight, Loader2, Terminal } from "lucide-react";
import type { ToolTraceItem } from "../lib/types";

export function ToolTracePanel({ traces }: { traces: ToolTraceItem[] }) {
  const [expanded, setExpanded] = useState(false);
  if (traces.length === 0) return null;

  const hasError = traces.some((t) => t.status === "error");
  const isRunning = traces.some((t) => t.status === "running");

  return (
    <div className="mb-2 rounded-xl border border-[#E7E0D6] bg-[#FAF7F2] text-xs">
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left transition-colors hover:bg-[#F3EDE4]/70 rounded-xl"
        aria-expanded={expanded}
      >
        <div className="flex flex-wrap items-center gap-1.5 min-w-0">
          {isRunning ? (
            <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[#E85D04]" />
          ) : hasError ? (
            <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-[#B91C1C]" />
          ) : (
            <Terminal className="h-3.5 w-3.5 shrink-0 text-[#78716C]" />
          )}
          <span className="font-medium text-[#44403C]">
            {isRunning
              ? "Calling MCP tool..."
              : `${traces.length} MCP tool call${traces.length === 1 ? "" : "s"}`}
          </span>
          <div className="flex flex-wrap items-center gap-1">
            {traces.map((t) => (
              <span
                key={t.call_id}
                className={`inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 font-mono text-[10px] font-medium ${
                  t.status === "error"
                    ? "bg-red-50 text-[#B91C1C] ring-1 ring-red-200"
                    : t.status === "running"
                      ? "bg-orange-50 text-[#C2410C] ring-1 ring-orange-200"
                      : "bg-white text-[#44403C] ring-1 ring-[#E7E0D6]"
                }`}
              >
                {t.tool_name}
                {typeof t.duration_ms === "number" && (
                  <span className="text-[#78716C]">{t.duration_ms}ms</span>
                )}
              </span>
            ))}
          </div>
        </div>
        {expanded ? (
          <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[#78716C]" />
        ) : (
          <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[#78716C]" />
        )}
      </button>

      {expanded && (
        <div className="space-y-2 border-t border-[#E7E0D6] px-3 py-2.5">
          {traces.map((t) => (
            <div
              key={t.call_id}
              className="rounded-lg border border-[#E7E0D6] bg-white p-2.5 font-mono text-[11px]"
            >
              <div className="flex items-center justify-between gap-2 mb-1.5">
                <div className="flex items-center gap-1.5 font-semibold text-[#1C1917]">
                  {t.status === "error" ? (
                    <AlertTriangle className="h-3.5 w-3.5 text-[#B91C1C]" />
                  ) : t.status === "running" ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin text-[#E85D04]" />
                  ) : (
                    <CheckCircle2 className="h-3.5 w-3.5 text-[#15803D]" />
                  )}
                  <span>{t.tool_name}</span>
                </div>
                {typeof t.duration_ms === "number" && (
                  <span className="text-[10px] text-[#78716C]">{t.duration_ms} ms</span>
                )}
              </div>
              <div className="text-[10px] uppercase tracking-wider text-[#78716C] mb-0.5">
                Arguments
              </div>
              <pre className="overflow-x-auto rounded bg-[#FAF7F2] p-1.5 text-[10px] text-[#44403C]">
                {JSON.stringify(t.args, null, 2)}
              </pre>
              {t.status === "error" && (
                <div className="mt-1.5 rounded bg-red-50 px-2 py-1 text-[10px] text-[#B91C1C]">
                  <span className="font-semibold">{t.error_code ?? "ERROR"}:</span>{" "}
                  {t.error_message}
                </div>
              )}
              {t.status === "completed" && t.summary && Object.keys(t.summary).length > 0 && (
                <>
                  <div className="mt-1.5 text-[10px] uppercase tracking-wider text-[#78716C] mb-0.5">
                    Summary
                  </div>
                  <pre className="overflow-x-auto rounded bg-[#FAF7F2] p-1.5 text-[10px] text-[#44403C]">
                    {JSON.stringify(t.summary, null, 2)}
                  </pre>
                </>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
