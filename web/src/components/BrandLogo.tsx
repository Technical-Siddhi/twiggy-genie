export function BrandLogo({ compact = false }: { compact?: boolean }) {
  return (
    <div className="flex items-center gap-2.5 select-none">
      <div className="relative flex h-9 w-9 items-center justify-center rounded-xl bg-gradient-to-br from-[#E85D04] to-[#C2410C] shadow-sm shadow-orange-900/15">
        <svg
          width="20"
          height="20"
          viewBox="0 0 24 24"
          fill="none"
          aria-hidden="true"
          className="text-white"
        >
          {/* Original Twiggy Genie mark: cloche dome + rising sparkle flame */}
          <path
            d="M4 17h16M6 17a6 6 0 0 1 12 0"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <path
            d="M12 4.5c.4 1.6 1.1 2.4 2.5 2.8-1.4.4-2.1 1.2-2.5 2.7-.4-1.5-1.1-2.3-2.5-2.7 1.4-.4 2.1-1.2 2.5-2.8Z"
            fill="currentColor"
          />
          <circle cx="17.5" cy="6.5" r="1.1" fill="#FED7AA" />
        </svg>
      </div>
      {!compact && (
        <div className="leading-tight">
          <div className="font-display text-[17px] font-bold tracking-tight text-[#1C1917]">
            Twiggy <span className="text-[#E85D04]">Genie</span>
          </div>
          <div className="text-[10px] font-medium uppercase tracking-[0.14em] text-[#78716C]">
            MCP Food Concierge
          </div>
        </div>
      )}
    </div>
  );
}
