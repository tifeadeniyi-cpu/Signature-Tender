/** Subtle champagne-gold ribbons for navy sections. Decorative only (hidden from assistive tech). */
export function GoldRibbon({ className = '' }: { className?: string }) {
  return (
    <svg
      aria-hidden
      className={`pointer-events-none absolute ${className}`}
      viewBox="0 0 1200 400"
      preserveAspectRatio="none"
      fill="none"
    >
      <defs>
        <linearGradient id="st-gold" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#F3DEB4" stopOpacity="0" />
          <stop offset=".45" stopColor="#D8AF68" stopOpacity=".55" />
          <stop offset="1" stopColor="#F3DEB4" stopOpacity="0" />
        </linearGradient>
      </defs>
      <path
        d="M-40 330 C 260 250, 520 410, 820 300 S 1160 120, 1260 160"
        stroke="url(#st-gold)"
        strokeWidth="3"
      />
      <path
        d="M-40 360 C 280 290, 560 440, 860 330 S 1180 160, 1260 200"
        stroke="url(#st-gold)"
        strokeWidth="1.5"
      />
    </svg>
  );
}

/** Small uppercase label above a section heading, with gold rules. */
export function Eyebrow({
  children,
  center = true,
}: {
  children: React.ReactNode;
  center?: boolean;
}) {
  return (
    <p
      className={`flex items-center gap-3 text-xs font-semibold tracking-[0.2em] text-[#a27c3a] uppercase ${center ? 'justify-center' : ''}`}
    >
      <span className="h-px w-8 bg-gold" aria-hidden />
      {children}
      <span className="h-px w-8 bg-gold" aria-hidden />
    </p>
  );
}
