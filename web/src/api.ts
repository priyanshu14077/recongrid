// Shapes returned by services/gateway, parsed where they enter the browser.
// Amounts and confidence arrive as decimal strings and stay strings: the UI
// never does arithmetic on money.

export interface Stats {
  ledger_entries: number;
  bank_lines: number;
  bank_lines_unmatched: number;
  match_groups: number;
  bank_lines_by_status: Record<string, number>;
  /** "layer N <state>" -> count, e.g. "layer 1 auto". */
  match_groups_by_layer: Record<string, number>;
  llm: { calls: number; input_tokens: number; output_tokens: number };
}

export interface Suggestion {
  group_id: string;
  layer: number;
  rule: string;
  case_type: string;
  confidence: string;
  bank_ref: string | null;
  narration: string | null;
  bank_amount: string | null;
  currency: string;
  doc_ids: string[];
  difference: string;
  difference_reason: string | null;
  reasoning: string | null;
}

class ParseError extends Error {}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);

function obj(v: unknown, at: string): Obj {
  if (!isObj(v)) throw new ParseError(`${at}: expected object`);
  return v;
}
function num(o: Obj, k: string): number {
  const v = o[k];
  if (typeof v !== "number") throw new ParseError(`${k}: expected number`);
  return v;
}
function str(o: Obj, k: string): string {
  const v = o[k];
  if (typeof v !== "string") throw new ParseError(`${k}: expected string`);
  return v;
}
function strOrNull(o: Obj, k: string): string | null {
  const v = o[k];
  if (v === null || v === undefined) return null;
  if (typeof v !== "string") throw new ParseError(`${k}: expected string or null`);
  return v;
}
function counts(v: unknown, at: string): Record<string, number> {
  const o = obj(v, at);
  const out: Record<string, number> = {};
  for (const k of Object.keys(o)) out[k] = num(o, k);
  return out;
}

export function parseStats(v: unknown): Stats {
  const o = obj(v, "stats");
  const llm = obj(o.llm, "llm");
  return {
    ledger_entries: num(o, "ledger_entries"),
    bank_lines: num(o, "bank_lines"),
    bank_lines_unmatched: num(o, "bank_lines_unmatched"),
    match_groups: num(o, "match_groups"),
    bank_lines_by_status: counts(o.bank_lines_by_status, "bank_lines_by_status"),
    match_groups_by_layer: counts(o.match_groups_by_layer, "match_groups_by_layer"),
    llm: { calls: num(llm, "calls"), input_tokens: num(llm, "input_tokens"), output_tokens: num(llm, "output_tokens") },
  };
}

export function parseSuggestions(v: unknown): Suggestion[] {
  if (!Array.isArray(v)) throw new ParseError("suggestions: expected array");
  return v.map((item: unknown, i) => {
    const o = obj(item, `suggestions[${i}]`);
    const docs = o.doc_ids;
    if (!Array.isArray(docs) || !docs.every((d): d is string => typeof d === "string")) {
      throw new ParseError("doc_ids: expected string array");
    }
    return {
      group_id: str(o, "group_id"),
      layer: num(o, "layer"),
      rule: str(o, "rule"),
      case_type: str(o, "case_type"),
      confidence: str(o, "confidence"),
      bank_ref: strOrNull(o, "bank_ref"),
      narration: strOrNull(o, "narration"),
      bank_amount: strOrNull(o, "bank_amount"),
      currency: str(o, "currency"),
      doc_ids: docs,
      difference: str(o, "difference"),
      difference_reason: strOrNull(o, "difference_reason"),
      reasoning: strOrNull(o, "reasoning"),
    };
  });
}

/** The gateway answered, but with an error status. */
export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly detail: string,
  ) {
    super(`HTTP ${status}`);
  }
}

/** A one-line description of a failed request, for an empty state. */
export function describeError(e: unknown): string {
  if (e instanceof HttpError) {
    const detail = e.detail.trim().slice(0, 160);
    return `The gateway answered HTTP ${e.status}${detail ? `: ${detail}.` : "."}`;
  }
  return "Can't reach the gateway on 127.0.0.1:8080.";
}

async function getJson(path: string): Promise<unknown> {
  const res = await fetch(path, { headers: { accept: "application/json" } });
  if (!res.ok) throw new HttpError(res.status, await res.text().catch(() => ""));
  const body: unknown = await res.json();
  return body;
}

export const api = {
  health: async (): Promise<boolean> => {
    try {
      return (await fetch("/healthz")).ok;
    } catch {
      return false;
    }
  },
  stats: async () => parseStats(await getJson("/api/stats")),
  suggestions: async ({ layer, limit = 50 }: { layer?: number; limit?: number }) => {
    const q = new URLSearchParams({ limit: String(limit) });
    if (layer !== undefined) q.set("layer", String(layer));
    return parseSuggestions(await getJson(`/api/suggestions?${q}`));
  },
};
