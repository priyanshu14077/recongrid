// Display helpers. Money is formatted from its decimal string, never via a float.

export function money(amount: string | null, currency: string): string {
  if (amount === null) return "—";
  const neg = amount.startsWith("-");
  const [whole, frac = ""] = (neg ? amount.slice(1) : amount).split(".");
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const cents = (frac + "00").slice(0, 2);
  return `${neg ? "−" : ""}${grouped}.${cents} ${currency}`;
}

export function count(n: number): string {
  return n.toLocaleString("en-US");
}

/** Integer percentage with one decimal, from counts (not money). */
export function percent(part: number, whole: number): string {
  if (whole === 0) return "0.0%";
  return `${(Math.round((part * 1000) / whole) / 10).toFixed(1)}%`;
}

/** Confidence "0.850" -> 85 for widths and labels. */
export function confidencePct(c: string): number {
  const v = Number(c);
  return Number.isFinite(v) ? Math.round(v * 100) : 0;
}

export const statusColor: Record<string, string> = {
  unmatched: "var(--status-unmatched)",
  matched: "var(--status-matched)",
  suggested: "var(--status-suggested)",
  needs_agent: "var(--status-needs-agent)",
};

export const layerColor: Record<number, string> = {
  1: "var(--layer-1-exact)",
  2: "var(--layer-2-fuzzy)",
  3: "var(--layer-3-agent)",
};

/** Shape glyphs so state is never carried by colour alone. */
export const layerGlyph: Record<number, string> = { 1: "■", 2: "◆", 3: "▲" };
