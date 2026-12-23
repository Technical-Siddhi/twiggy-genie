import {
  LogOut,
  MessageSquare,
  Plus,
  Receipt,
  Settings,
  Trash2,
  X,
} from "lucide-react";
import type { AuthUser, ConversationSummary } from "../lib/types";
import { BrandLogo } from "./BrandLogo";

interface SidebarProps {
  user: AuthUser;
  activeView: "chat" | "orders";
  conversations: ConversationSummary[];
  activeConversationId: string | null;
  orderCount: number;
  onSelectView: (view: "chat" | "orders") => void;
  onNewChat: () => void;
  onSelectConversation: (id: string) => void;
  onDeleteConversation: (id: string) => void;
  onOpenProfile: () => void;
  onLogout: () => void;
  onCloseMobile?: () => void;
}

export function Sidebar({
  user,
  activeView,
  conversations,
  activeConversationId,
  orderCount,
  onSelectView,
  onNewChat,
  onSelectConversation,
  onDeleteConversation,
  onOpenProfile,
  onLogout,
  onCloseMobile,
}: SidebarProps) {
  return (
    <aside
      aria-label="Navigation sidebar"
      className="flex h-full flex-col border-r border-[#E7E0D6] bg-[#F6F1EA]"
    >
      <div className="flex items-center justify-between px-4 py-4">
        <BrandLogo />
        {onCloseMobile && (
          <button
            type="button"
            onClick={onCloseMobile}
            aria-label="Close sidebar"
            className="rounded-lg p-1.5 text-[#57534E] hover:bg-[#E7E0D6]/60 lg:hidden"
          >
            <X className="h-4 w-4" />
          </button>
        )}
      </div>

      <div className="px-3 pb-3">
        <button
          type="button"
          onClick={() => {
            onNewChat();
            onCloseMobile?.();
          }}
          className="flex w-full items-center justify-center gap-2 rounded-xl bg-[#E85D04] px-3.5 py-2.5 text-xs font-semibold text-white shadow-sm shadow-orange-900/15 transition-colors hover:bg-[#C2410C]"
        >
          <Plus className="h-4 w-4" />
          New conversation
        </button>
      </div>

      <nav className="space-y-1 px-3 pb-3">
        <button
          type="button"
          onClick={() => {
            onSelectView("chat");
            onCloseMobile?.();
          }}
          className={`flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-xs font-medium transition-colors ${
            activeView === "chat"
              ? "bg-white text-[#1C1917] shadow-sm ring-1 ring-[#E7E0D6]"
              : "text-[#57534E] hover:bg-white/60 hover:text-[#1C1917]"
          }`}
        >
          <MessageSquare className="h-4 w-4 text-[#E85D04]" />
          <span>Genie Chat</span>
        </button>

        <button
          type="button"
          onClick={() => {
            onSelectView("orders");
            onCloseMobile?.();
          }}
          className={`flex w-full items-center justify-between rounded-xl px-3 py-2 text-xs font-medium transition-colors ${
            activeView === "orders"
              ? "bg-white text-[#1C1917] shadow-sm ring-1 ring-[#E7E0D6]"
              : "text-[#57534E] hover:bg-white/60 hover:text-[#1C1917]"
          }`}
        >
          <span className="flex items-center gap-2.5">
            <Receipt className="h-4 w-4 text-[#E85D04]" />
            <span>Orders &amp; Tracking</span>
          </span>
          {orderCount > 0 && (
            <span className="rounded-full bg-[#FFF7ED] px-1.5 py-0.5 text-[10px] font-semibold text-[#C2410C]">
              {orderCount}
            </span>
          )}
        </button>
      </nav>

      {/* Conversation history */}
      <div className="flex-1 overflow-y-auto px-3 py-2 border-t border-[#E7E0D6]/70">
        <div className="mb-1.5 flex items-center justify-between px-2">
          <span className="text-[10px] font-semibold uppercase tracking-[0.12em] text-[#78716C]">
            Recent Chats
          </span>
        </div>

        {conversations.length === 0 ? (
          <p className="px-2 py-3 text-[11px] leading-relaxed text-[#78716C]">
            No conversations yet. Your chats are saved securely to your account.
          </p>
        ) : (
          <div className="space-y-1">
            {conversations.map((c) => {
              const active = activeView === "chat" && c.id === activeConversationId;
              return (
                <div
                  key={c.id}
                  className={`group flex items-center justify-between rounded-lg px-2.5 py-2 text-xs transition-colors ${
                    active
                      ? "bg-white font-medium text-[#1C1917] shadow-sm ring-1 ring-[#E7E0D6]"
                      : "text-[#57534E] hover:bg-white/60"
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => {
                      onSelectConversation(c.id);
                      onCloseMobile?.();
                    }}
                    title={c.title}
                    className="flex-1 truncate text-left"
                  >
                    {c.title && c.title !== "New conversation"
                      ? c.title
                      : `Chat · ${c.turn_count} turn${c.turn_count === 1 ? "" : "s"}`}
                  </button>
                  <button
                    type="button"
                    onClick={() => onDeleteConversation(c.id)}
                    aria-label={`Delete conversation ${c.id.slice(0, 6)}`}
                    className="ml-1 rounded p-1 text-[#A8A29E] opacity-0 transition group-hover:opacity-100 hover:bg-red-50 hover:text-[#B91C1C]"
                  >
                    <Trash2 className="h-3 w-3" />
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* User footer */}
      <div className="border-t border-[#E7E0D6] p-3 space-y-1.5">
        <div className="rounded-xl bg-white p-2.5 ring-1 ring-[#E7E0D6]">
          <div className="truncate text-xs font-semibold text-[#1C1917]">{user.full_name}</div>
          <div className="mt-0.5 flex flex-wrap items-center gap-1 text-[10px] text-[#78716C]">
            <span>{user.profile?.city ?? "India"}</span>
            <span>•</span>
            <span className="font-medium text-[#15803D]">{user.profile?.diet ?? "nonveg"}</span>
            {user.profile?.default_budget && (
              <>
                <span>•</span>
                <span>₹{user.profile.default_budget}</span>
              </>
            )}
          </div>
        </div>
        <div className="grid grid-cols-2 gap-1.5">
          <button
            type="button"
            onClick={() => {
              onOpenProfile();
              onCloseMobile?.();
            }}
            className="flex items-center justify-center gap-1.5 rounded-lg border border-[#E7E0D6] bg-white py-1.5 text-[11px] font-medium text-[#44403C] hover:bg-[#FAF7F2]"
          >
            <Settings className="h-3.5 w-3.5" />
            Profile
          </button>
          <button
            type="button"
            onClick={onLogout}
            className="flex items-center justify-center gap-1.5 rounded-lg border border-[#E7E0D6] bg-white py-1.5 text-[11px] font-medium text-[#44403C] hover:bg-red-50 hover:text-[#B91C1C] hover:border-red-200"
          >
            <LogOut className="h-3.5 w-3.5" />
            Logout
          </button>
        </div>
      </div>
    </aside>
  );
}
