import { cn } from "@/lib/utils";

/** The recongrid mark: two columns of cells — bank on the left, ledger on
    the right — with one link drawn across, the thing the engine does. */
export function LogoMark({ className }: { className?: string }) {
  return (
    <svg className={cn("logo-mark", className)} viewBox="0 0 32 32" aria-hidden focusable="false">
      <rect x="3" y="5" width="9" height="5" rx="1.2" fill="none" stroke="currentColor" strokeWidth="1.6" />
      <rect x="3" y="13.5" width="9" height="5" rx="1.2" fill="var(--color-accent)" />
      <rect x="3" y="22" width="9" height="5" rx="1.2" fill="none" stroke="currentColor" strokeWidth="1.6" />
      <rect x="20" y="5" width="9" height="5" rx="1.2" fill="none" stroke="currentColor" strokeWidth="1.6" />
      <rect x="20" y="13.5" width="9" height="5" rx="1.2" fill="none" stroke="currentColor" strokeWidth="1.6" />
      <rect x="20" y="22" width="9" height="5" rx="1.2" fill="var(--color-accent)" />
      <path d="M12 16 C16 16, 16 24.5, 20 24.5" fill="none" stroke="var(--color-accent)" strokeWidth="1.8" strokeLinecap="round" />
    </svg>
  );
}

/** Mark plus wordmark, for the navbar. */
export function Logo({ className }: { className?: string }) {
  return (
    <a className={cn("logo", className)} href="#top" aria-label="recongrid, back to top">
      <LogoMark />
      <span className="brand">
        recon<span className="brand__accent">grid</span>
      </span>
    </a>
  );
}
