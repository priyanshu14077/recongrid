import { useEffect, useId, useRef, useState, type CSSProperties, type MouseEvent, type ReactNode, type RefObject } from "react";
import {
  motion,
  useMotionValue,
  useMotionValueEvent,
  useReducedMotion,
  useScroll,
  useSpring,
  useTransform,
  type MotionValue,
  type Variants,
} from "framer-motion";
import { ArrowDownRight, ArrowRight, Coins, Repeat, ScrollText, ShieldCheck, type LucideIcon } from "lucide-react";
import "./recon-scroll-hero.css";

/* A bank statement reconciling itself, seen by scrolling through it.

   Adapted from a scroll-driven film hero. There is no video here: the stage
   is the film. Six bank lines arrive scattered, fall into a statement, and
   are linked to ledger invoices layer by layer — exact, fuzzy, the Claude
   agent — until a person accepts the last suggestion and the frame is held.

   The scroll position is the playhead. Every line of type has a window of
   scroll in which it is on screen; lines rise out of masks on the way in and
   only fade on the way out, half as fast again as they came. Type lives in
   the bottom band of the frame and labels at the top, so it never sits on
   the data. The scroll is followed on a short spring so wheel notches don't
   show, and the end of the frame turns into the colour of the page below.

   The lines, invoices and amounts are illustrative, not data from the
   database. Amounts are written as strings: nothing on this page does
   arithmetic on money. */

const ANCHOR_ENGINE = "rg-engine";
const ANCHOR_LAYERS = "rg-layers";

const clamp = (v: number, a = 0, b = 1) => (v < a ? a : v > b ? b : v);
const gentle = (t: number) => t * t * (3 - 2 * t);
const ramp = (p: number, a: number, b: number) => gentle(clamp((p - a) / (b - a)));

/** A piecewise line through [progress, value] pairs, eased per piece. */
const curve = (points: readonly (readonly [number, number])[], p: number) => {
  if (p <= points[0][0]) return points[0][1];
  for (let i = 0; i < points.length - 1; i += 1) {
    const [x0, y0] = points[i];
    const [x1, y1] = points[i + 1];
    if (p <= x1) return y0 + (y1 - y0) * gentle((p - x0) / (x1 - x0));
  }
  return points[points.length - 1][1];
};

/* ---------------------------------------------------------------- data */

type Settle = "l1" | "l2" | "suggested" | "accepted" | "none";

interface BankLine {
  narration: string;
  amount: string;
  currency: string;
  /** Invoice ids this line is linked to, in order. */
  docs: string[];
  /** Scroll progress where its link is drawn, and what it becomes. */
  at: number;
  settle: Settle;
  tag: string;
}

const LINES: readonly BankLine[] = [
  { narration: "NEFT/ACME PVT LTD/INV-1043", amount: "1,250.00", currency: "USD", docs: ["INV-1043"], at: 0.34, settle: "l1", tag: "■ exact" },
  { narration: "ACH GLOBEX CORPORATION", amount: "980.00", currency: "USD", docs: ["INV-2210"], at: 0.37, settle: "l1", tag: "■ exact" },
  { narration: "WIRE INITECH LT", amount: "2,474.50", currency: "USD", docs: ["INV-3307"], at: 0.5, settle: "l2", tag: "◆ fee 25.50" },
  { narration: "NEFT/UMBRELLA CO", amount: "6,300.00", currency: "USD", docs: ["INV-4101", "INV-4102", "INV-4108"], at: 0.555, settle: "l2", tag: "◆ 3 invoices" },
  { narration: "TRF HOOLI 4471", amount: "1,500.00", currency: "CAD", docs: ["INV-5520"], at: 0.8, settle: "suggested", tag: "▲ partial?" },
  { narration: "POS CAFE 0091", amount: "18.40", currency: "USD", docs: [], at: 0.78, settle: "none", tag: "○ no match" },
];

/** When the suggested line is accepted by a person. */
const ACCEPT_AT = 0.87;

const INVOICES: readonly { id: string; amount: string; currency: string }[] = [
  { id: "INV-1043", amount: "1,250.00", currency: "USD" },
  { id: "INV-2210", amount: "980.00", currency: "USD" },
  { id: "INV-3307", amount: "2,500.00", currency: "USD" },
  { id: "INV-4101", amount: "2,100.00", currency: "USD" },
  { id: "INV-4102", amount: "1,950.00", currency: "USD" },
  { id: "INV-4105", amount: "875.00", currency: "USD" },
  { id: "INV-4108", amount: "2,250.00", currency: "USD" },
  { id: "INV-5520", amount: "3,000.00", currency: "CAD" },
  { id: "INV-6011", amount: "410.00", currency: "USD" },
];

/** Where each bank line starts, scattered in the upper right, before the statement forms. */
const SCATTER: readonly { x: number; y: number; r: number }[] = [
  { x: 52, y: 14, r: -4 },
  { x: 70, y: 22, r: 3 },
  { x: 58, y: 34, r: 5 },
  { x: 76, y: 40, r: -6 },
  { x: 47, y: 46, r: 2 },
  { x: 66, y: 9, r: -2 },
];

/** The stages the camera passes, for the rail at the top. */
const RAIL: readonly { name: string; from: number }[] = [
  { name: "Ingest", from: 0.16 },
  { name: "Queue", from: 0.22 },
  { name: "Workers", from: 0.27 },
  { name: "L1 exact", from: 0.32 },
  { name: "L2 fuzzy", from: 0.48 },
  { name: "L3 Claude", from: 0.66 },
  { name: "Review", from: 0.84 },
];

/** The agent's tool calls, in the order it makes them. */
const TRACE: readonly { at: number; tool: string; text: string }[] = [
  { at: 0.68, tool: "search_invoices", text: 'payer ≈ "HOOLI", CAD, ±30 days → 2 candidates' },
  { at: 0.71, tool: "open_items", text: "INV-5520 open 3,000.00 CAD · INV-5598 open 420.00 CAD" },
  { at: 0.74, tool: "payer_context", text: "Hooli pays large invoices in two halves" },
  { at: 0.77, tool: "propose", text: "INV-5520 · partial_payment 1,500.00 · confidence 0.72" },
];

/* --------------------------------------------------------------- beats */

type Win = { enter: readonly [number, number]; exit?: readonly [number, number] };

/* When each piece of type is on screen, in scroll progress. Exits take half
   as long again as entrances. The last beats have no exit and stay until the
   frame itself leaves. */
const BEATS = {
  hint: [{ enter: [-1, -0.5], exit: [0.1, 0.14] }],
  // The opening is there from the first frame, so the stage never starts empty.
  eyebrow: [{ enter: [-1, -0.5], exit: [0.14, 0.18] }],
  one: [{ enter: [-1, -0.5], exit: [0.13, 0.17] }],
  ingest: [{ enter: [0.2, 0.225], exit: [0.285, 0.315] }],
  exact: [{ enter: [0.34, 0.365], exit: [0.44, 0.47] }],
  fuzzyHead: [{ enter: [0.49, 0.51], exit: [0.615, 0.645] }],
  wordName: [{ enter: [0.5, 0.52], exit: [0.615, 0.645] }],
  wordFee: [{ enter: [0.53, 0.55], exit: [0.615, 0.645] }],
  wordSum: [{ enter: [0.56, 0.58], exit: [0.615, 0.645] }],
  agent: [{ enter: [0.7, 0.725], exit: [0.8, 0.83] }],
  endLabel: [{ enter: [0.9, 0.925] }],
  end: [{ enter: [0.88, 0.92] }],
  endText: [{ enter: [0.915, 0.94] }],
  cta: [{ enter: [0.925, 0.95] }],
} satisfies Record<string, readonly Win[]>;

type Name = keyof typeof BEATS;

/* The three fuzzy words are one composition: each steps back to a third when
   the next arrives, then all come up together and leave as one. */
const DAMPING: Partial<Record<Name, readonly (readonly [number, number])[]>> = {
  wordName: [
    [0.53, 1],
    [0.55, 0.3],
    [0.59, 0.3],
    [0.605, 1],
  ],
  wordFee: [
    [0.56, 1],
    [0.58, 0.3],
    [0.59, 0.3],
    [0.605, 1],
  ],
};

/** A slight darkening of the stage wherever a line of type has to hold. */
const EXPOSURE = [
  [0, 0.18],
  [0.16, 0.18],
  [0.2, 0.06],
  [0.66, 0.06],
  [0.7, 0.14],
  [0.82, 0.14],
  [0.86, 0.04],
  [1, 0.1],
] as const;

/** How far behind the line above it each line of a block rises. */
const STAGGER = 0.006;

function beatState(ws: readonly Win[], p: number) {
  let best = { vis: 0, enter: 0, exit: 0, win: ws[0] };
  ws.forEach((w, i) => {
    const e = ramp(p, w.enter[0], w.enter[1]);
    const a = w.exit ? ramp(p, w.exit[0], w.exit[1]) : 0;
    const s = e * (1 - a);
    if (i === 0 || s >= best.vis) best = { vis: s, enter: e, exit: a, win: w };
  });
  return best;
}

/** One line in its own mask, rising out of it as its beat enters. */
function Row({ p, name, index, text }: { p: MotionValue<number>; name: Name; index: number; text: string }) {
  const y = useTransform(p, (v) => {
    const { win } = beatState(BEATS[name], v);
    const e = ramp(v, win.enter[0] + index * STAGGER, win.enter[1] + index * STAGGER);
    return `${((1 - e) * 108).toFixed(2)}%`;
  });
  return (
    <span className="rg-z">
      <motion.span className="rg-zi" style={{ y }}>
        {text}
      </motion.span>
    </span>
  );
}

/** A block of type that comes and goes with its beat. With `rows`, each line
    rises out of a mask and the block only fades on the way out; without,
    the block rises fourteen pixels and sharpens. */
function Beat({
  p,
  name,
  rows,
  className,
  style,
  children,
  interactive = false,
}: {
  p: MotionValue<number>;
  name: Name;
  rows?: readonly string[];
  className?: string;
  style?: CSSProperties;
  children?: ReactNode;
  interactive?: boolean;
}) {
  const ws = BEATS[name];
  const damping = DAMPING[name];
  const opacity = useTransform(p, (v) => beatState(ws, v).vis * (damping ? curve(damping, v) : 1));
  const y = useTransform(p, (v) => {
    const s = beatState(ws, v);
    return rows ? -s.exit * 8 : (1 - s.enter) * 14 - s.exit * 8;
  });
  const filter = useTransform(p, (v) => {
    const s = beatState(ws, v);
    const blur = rows ? s.exit * 1.5 : (1 - s.enter) * 3.5 + s.exit * 1.5;
    return blur < 0.02 || s.vis < 0.002 ? "none" : `blur(${blur.toFixed(2)}px)`;
  });
  const visibility = useTransform(p, (v) => (beatState(ws, v).vis < 0.02 ? "hidden" : "visible"));
  return (
    <motion.div
      className={`rg-part ${className ?? ""}`}
      style={{ ...style, opacity, y, filter, ...(interactive ? { visibility } : {}) }}
    >
      {rows ? rows.map((r, i) => <Row key={r} p={p} name={name} index={i} text={r} />) : children}
    </motion.div>
  );
}

/* ---------------------------------------------------------------- stage */

interface Geometry {
  bankX: number;
  bankW: number;
  invX: number;
  invW: number;
  bankY: (i: number) => number;
  bankH: number;
  invY: (j: number) => number;
  invH: number;
}

const WIDE: Geometry = {
  bankX: 5,
  bankW: 25,
  invX: 70,
  invW: 25,
  bankY: (i) => 19 + i * 8,
  bankH: 6.6,
  invY: (j) => 18 + j * 5.4,
  invH: 4.5,
};

const NARROW: Geometry = {
  bankX: 4,
  bankW: 44,
  invX: 56,
  invW: 40,
  bankY: (i) => 18 + i * 7.6,
  bankH: 6.6,
  invY: (j) => 18 + j * 5,
  invH: 4.2,
};

const lineState = (line: BankLine, p: number): Settle | "open" => {
  if (line.settle === "suggested" && p >= ACCEPT_AT) return "accepted";
  return p >= line.at + 0.02 ? line.settle : "open";
};

function BankCard({ p, i, g, line }: { p: MotionValue<number>; i: number; g: Geometry; line: BankLine }) {
  const s = SCATTER[i];
  const t = useTransform(p, (v) => ramp(v, 0.15, 0.25 + i * 0.008));
  const x = useTransform(t, (v) => `${((s.x - g.bankX) * (1 - v)).toFixed(3)}vw`);
  const y = useTransform(t, (v) => `${((s.y - g.bankY(i)) * (1 - v)).toFixed(3)}svh`);
  const rotate = useTransform(t, (v) => s.r * (1 - v));
  const opacity = useTransform(p, (v) => 0.55 + 0.45 * ramp(v, 0.15, 0.25));
  const [state, setState] = useState<Settle | "open">(() => lineState(line, p.get()));
  useMotionValueEvent(p, "change", (v) => {
    const n = lineState(line, v);
    setState((old) => (old === n ? old : n));
  });
  const tag = state === "accepted" ? "✓ accepted" : state === "open" ? "" : line.tag;
  return (
    <motion.div
      className="rg-card"
      data-state={state}
      style={{
        left: `${g.bankX}%`,
        top: `${g.bankY(i)}%`,
        width: `${g.bankW}%`,
        height: `${g.bankH}%`,
        x,
        y,
        rotate,
        opacity,
      }}
    >
      <span className="rg-card-narr">{line.narration}</span>
      <span className="rg-card-foot">
        <span className="rg-money">
          {line.amount} {line.currency}
        </span>
        <span className="rg-card-tag">{tag}</span>
      </span>
    </motion.div>
  );
}

function InvoiceRow({ p, j, g }: { p: MotionValue<number>; j: number; g: Geometry }) {
  const inv = INVOICES[j];
  const opacity = useTransform(p, (v) => ramp(v, 0.19 + j * 0.006, 0.25 + j * 0.006));
  const x = useTransform(p, (v) => (1 - ramp(v, 0.19 + j * 0.006, 0.25 + j * 0.006)) * 16);
  const owner = LINES.find((l) => l.docs.includes(inv.id));
  const [state, setState] = useState<Settle | "open">(() => (owner ? lineState(owner, p.get()) : "open"));
  useMotionValueEvent(p, "change", (v) => {
    const n = owner ? lineState(owner, v) : "open";
    setState((old) => (old === n ? old : n));
  });
  return (
    <motion.div
      className="rg-invoice"
      data-state={state}
      style={{ left: `${g.invX}%`, top: `${g.invY(j)}%`, width: `${g.invW}%`, height: `${g.invH}%`, opacity, x }}
    >
      <span>{inv.id}</span>
      <span className="rg-money">
        {inv.amount} {inv.currency}
      </span>
    </motion.div>
  );
}

const LINK_COLOR: Record<Settle, string> = {
  l1: "var(--layer-1-exact)",
  l2: "var(--layer-2-fuzzy)",
  suggested: "var(--layer-3-agent)",
  accepted: "var(--state-accepted)",
  none: "transparent",
};

type Size = { w: number; h: number };

/* Links are drawn in pixels, not in a stretched viewBox: a stretched stroke
   needs non-scaling-stroke, and that breaks the dash pathLength draws with. */
function Link({ p, g, i, doc, size }: { p: MotionValue<number>; g: Geometry; i: number; doc: string; size: Size }) {
  const line = LINES[i];
  const j = INVOICES.findIndex((v) => v.id === doc);
  const sx = size.w / 100;
  const sy = size.h / 100;
  const x0 = (g.bankX + g.bankW) * sx;
  const y0 = (g.bankY(i) + g.bankH / 2) * sy;
  const x1 = g.invX * sx;
  const y1 = (g.invY(j) + g.invH / 2) * sy;
  const mid = (x0 + x1) / 2;
  const d = `M ${x0} ${y0} C ${mid} ${y0}, ${mid} ${y1}, ${x1} ${y1}`;
  const k = line.docs.indexOf(doc);
  const pathLength = useTransform(p, (v) => ramp(v, line.at + k * 0.008, line.at + 0.03 + k * 0.008));
  const [state, setState] = useState<Settle | "open">(() => lineState(line, p.get()));
  useMotionValueEvent(p, "change", (v) => {
    const n = lineState(line, v);
    setState((old) => (old === n ? old : n));
  });
  const settle: Settle = state === "open" ? line.settle : state;
  return (
    <motion.path
      d={d}
      fill="none"
      stroke={LINK_COLOR[settle]}
      strokeWidth={1.4}
      strokeOpacity={settle === "suggested" ? 0.7 : 1}
      style={{ pathLength }}
    />
  );
}

/** The last rail stage the playhead has reached, or -1 before the first. */
const railIndex = (v: number) => RAIL.reduce((n, r, i) => (v >= r.from ? i : n), -1);

function Rail({ p }: { p: MotionValue<number> }) {
  const opacity = useTransform(p, (v) => ramp(v, 0.14, 0.2));
  const [active, setActive] = useState(() => railIndex(p.get()));
  useMotionValueEvent(p, "change", (v) => {
    const n = railIndex(v);
    setActive((old) => (old === n ? old : n));
  });
  return (
    <motion.ol className="rg-rail" style={{ opacity }} aria-label="Pipeline stages">
      {RAIL.map((r, i) => (
        <li key={r.name} data-on={i === active} data-past={i < active} aria-current={i === active ? "step" : undefined}>
          <small>0{i + 1}</small>
          {r.name}
        </li>
      ))}
    </motion.ol>
  );
}

function TraceStep({ p, step }: { p: MotionValue<number>; step: (typeof TRACE)[number] }) {
  const opacity = useTransform(p, (v) => ramp(v, step.at, step.at + 0.015));
  const x = useTransform(p, (v) => (1 - ramp(v, step.at, step.at + 0.015)) * 10);
  return (
    <motion.li style={{ opacity, x }}>
      <span className="rg-tool">{step.tool}</span>
      <span>{step.text}</span>
    </motion.li>
  );
}

function AgentPanel({ p }: { p: MotionValue<number> }) {
  const opacity = useTransform(p, (v) => ramp(v, 0.655, 0.68) * (1 - ramp(v, 0.79, 0.82)));
  const scale = useTransform(p, (v) => 0.96 + 0.04 * ramp(v, 0.655, 0.68));
  return (
    <motion.div className="rg-agent" style={{ opacity, scale }} aria-hidden>
      <div className="rg-agent-head">
        <span className="rg-glyph">▲</span> claude · investigating <b>TRF HOOLI 4471</b>
      </div>
      <ol>
        {TRACE.map((t) => (
          <TraceStep key={t.tool} p={p} step={t} />
        ))}
      </ol>
      <p className="rg-agent-foot">Stored as suggested. Never posted.</p>
    </motion.div>
  );
}

/** Plain noise, one grain per device pixel, as a data URL for a tile. */
const grainTile = () => {
  const dpr = Math.min(3, window.devicePixelRatio || 1);
  const side = Math.round(96 * dpr);
  const c = document.createElement("canvas");
  c.width = side;
  c.height = side;
  const g = c.getContext("2d");
  if (!g) return null;
  const image = g.createImageData(side, side);
  const d = image.data;
  for (let i = 0; i < d.length; i += 4) {
    const bright = Math.random() < 0.5;
    const v = bright ? 255 : 0;
    d[i] = v;
    d[i + 1] = v;
    d[i + 2] = v;
    d[i + 3] = Math.round(Math.random() * (bright ? 14 : 20));
  }
  g.putImageData(image, 0, 0);
  return { url: c.toDataURL("image/png"), size: side / dpr };
};

function useSize(ref: RefObject<HTMLElement | null>): Size {
  const [size, setSize] = useState<Size>({ w: window.innerWidth, h: window.innerHeight });
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => {
      if (e) setSize({ w: e.contentRect.width, h: e.contentRect.height });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref]);
  return size;
}

function useNarrow() {
  const query = "(max-width: 767px)";
  const [narrow, setNarrow] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const m = window.matchMedia(query);
    const on = () => setNarrow(m.matches);
    m.addEventListener("change", on);
    return () => m.removeEventListener("change", on);
  }, []);
  return narrow;
}

/* ------------------------------------------------------- after the film */

const SOFT = [0.22, 1, 0.36, 1] as const;
const SEQUENCE: Variants = { exit: {}, shown: { transition: { staggerChildren: 0.09, delayChildren: 0.1 } } };
const PIECE: Variants = {
  exit: { opacity: 0, y: 18 },
  shown: { opacity: 1, y: 0, transition: { duration: 0.9, ease: SOFT } },
};
const ROW: Variants = { exit: { y: "108%" }, shown: { y: "0%", transition: { duration: 1, ease: SOFT } } };

const FACTS: readonly { title: string; value: string; Icon: LucideIcon }[] = [
  { title: "Money", value: "Exact decimals at two places, every amount with its currency", Icon: Coins },
  { title: "Trust", value: "Only Layer 1 is auto-accepted; everything else waits for review", Icon: ShieldCheck },
  { title: "Delivery", value: "Stable message ids and upserts, safe to run twice", Icon: Repeat },
  { title: "Audit", value: "Layer, rule, inputs and time — and for Claude, the tokens", Icon: ScrollText },
];

const LAYERS: readonly { name: string; glyph: string; color: string; text: string; rules: string[]; example: string }[] = [
  {
    name: "Exact",
    glyph: "■",
    color: "var(--layer-1-exact)",
    text: "Amount, date window and normalised name. Proven, so posted automatically.",
    rules: ["l1_exact_amount_name_date_ref", "l1_exact_amount_name_date"],
    example: "NEFT/ACME PVT LTD/INV-1043 → INV-1043 · Δ 0.00",
  },
  {
    name: "Fuzzy",
    glyph: "◆",
    color: "var(--layer-2-fuzzy)",
    text: "Jaro-Winkler names, bank fees within tolerance, subset-sum for one payment over many invoices.",
    rules: ["l2_exact_amount_fuzzy_name", "l2_fee_tolerance", "l2_subset_sum"],
    example: "WIRE INITECH LT → INV-3307 · bank_fee 25.50",
  },
  {
    name: "Agent",
    glyph: "▲",
    color: "var(--layer-3-agent)",
    text: "Claude investigates what is left with three tools, then proposes. Its answer is checked before it is stored.",
    rules: ["search_invoices", "open_items", "payer_context"],
    example: "TRF HOOLI 4471 → INV-5520 · partial_payment · 0.72",
  },
  {
    name: "Review",
    glyph: "✓",
    color: "var(--color-accent)",
    text: "A person accepts or rejects each suggestion. Every decision is written to the audit log.",
    rules: ["accept", "reject", "audit_log"],
    example: "suggested → accepted · reviewer, note, time",
  },
];

/** The custom property each sheet reads its colour from. */
const sheetVars = (color: string) => ({ "--sheet-color": color }) as CSSProperties;

/** How far layer `i` has risen into the frame at point `s` of the stage. */
const risen = (s: number, i: number) => (i <= 0 ? 1 : gentle(clamp((s - (i - 1) - 0.22) / 0.6)));

function Sheet({ step, i }: { step: MotionValue<number>; i: number }) {
  const layer = LAYERS[i];
  const last = i === LAYERS.length - 1;
  const y = useTransform(step, (s) => `${((1 - risen(s, i)) * 100 - (last ? 0 : risen(s, i + 1) * 14)).toFixed(3)}%`);
  const inner = useTransform(step, (s) => `${(-(1 - risen(s, i)) * 68).toFixed(3)}%`);
  const shade = useTransform(step, (s) => (last ? 0 : risen(s, i + 1) * 0.55));
  return (
    <motion.div className="rg-sheet" style={{ ...sheetVars(layer.color), y, zIndex: i }}>
      <motion.div className="rg-sheet-inner" style={{ y: inner }}>
        <span className="rg-sheet-glyph" aria-hidden>
          {layer.glyph}
        </span>
        <div className="rg-sheet-body">
          <small>Layer {i < 3 ? i + 1 : "—"}</small>
          <strong>{layer.name}</strong>
          <ul>
            {layer.rules.map((r) => (
              <li key={r}>{r}</li>
            ))}
          </ul>
          <code>{layer.example}</code>
        </div>
      </motion.div>
      <motion.span className="rg-sheet-shade" style={{ opacity: shade }} aria-hidden />
    </motion.div>
  );
}

function Layers({ onJump }: { onJump: (e: MouseEvent<HTMLAnchorElement>, id: string) => void }) {
  const segment = useRef<HTMLDivElement>(null);
  const { scrollYProgress: run } = useScroll({ target: segment, offset: ["start start", "end end"] });
  const { scrollYProgress: arrival } = useScroll({ target: segment, offset: ["start end", "start start"] });
  const soft = useSpring(run, { stiffness: 170, damping: 32, mass: 0.4, restDelta: 0.0004 });
  const step = useTransform(soft, (v) => v * (LAYERS.length - 1));
  const size = useTransform(arrival, [0, 1], [0.9, 1]);
  const [active, setActive] = useState(0);
  useMotionValueEvent(step, "change", (s) => {
    const n = Math.min(LAYERS.length - 1, Math.max(0, Math.floor(s + 0.48)));
    setActive((old) => (old === n ? old : n));
  });
  return (
    <div className="rg-layers" id={ANCHOR_LAYERS} tabIndex={-1} ref={segment}>
      <div className="rg-layers-stage">
        <motion.div className="rg-pane" style={{ scale: size }}>
          {LAYERS.map((l, i) => (
            <Sheet key={l.name} step={step} i={i} />
          ))}
        </motion.div>
        <motion.div className="rg-index" variants={SEQUENCE} initial="exit" whileInView="shown" viewport={{ once: true, margin: "0px 0px -20% 0px" }}>
          <motion.span className="rg-small rg-dim" variants={PIECE}>
            The layers
          </motion.span>
          <motion.ol className="rg-names" variants={SEQUENCE}>
            {LAYERS.map((l, i) => (
              <motion.li key={l.name} className="rg-name" data-on={active === i} aria-current={active === i ? "step" : undefined} variants={PIECE}>
                <small>0{i + 1}</small>
                {l.name}
              </motion.li>
            ))}
          </motion.ol>
          <motion.div className="rg-description" variants={PIECE} aria-live="polite">
            {LAYERS.map((l, i) => (
              <p key={l.name} data-on={active === i} aria-hidden={active !== i}>
                {l.text}
              </p>
            ))}
          </motion.div>
          <motion.a className="rg-request" href="#review" variants={PIECE} onClick={(e) => onJump(e, "review")}>
            <span className="rg-request-word">
              <span>Open the review queue</span>
              <span aria-hidden>Open the review queue</span>
            </span>
            <ArrowRight size={16} strokeWidth={1.6} aria-hidden />
          </motion.a>
        </motion.div>
      </div>
    </div>
  );
}

/** The four layers as a plain list, for reduced motion. */
const LayerStills = () => (
  <div className="rg-stills" id={ANCHOR_LAYERS} tabIndex={-1}>
    {LAYERS.map((l) => (
      <figure key={l.name} style={sheetVars(l.color)}>
        <span className="rg-sheet-glyph" aria-hidden>
          {l.glyph}
        </span>
        <figcaption>
          <b>{l.name}</b>
          <p>{l.text}</p>
          <code>{l.example}</code>
        </figcaption>
      </figure>
    ))}
  </div>
);

/* ----------------------------------------------------------------- hero */

export function ReconScrollHero() {
  const calm = useReducedMotion() ?? false;
  const narrow = useNarrow();
  const g = narrow ? NARROW : WIDE;
  const ringId = useId().replace(/:/g, "");
  const segment = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLDivElement>(null);
  const size = useSize(frame);
  const grain = useRef<HTMLDivElement>(null);
  const grainAfter = useRef<HTMLDivElement>(null);

  const { scrollYProgress } = useScroll({ target: segment, offset: ["start start", "end end"] });
  const followed = useSpring(scrollYProgress, { stiffness: 120, damping: 30, mass: 0.5, restDelta: 0.0002 });
  // Under reduced motion the playhead sits on the held last frame.
  const held = useMotionValue(1);
  const p = calm ? held : followed;

  const exposure = useTransform(p, (v) => curve(EXPOSURE, v));
  const heads = useTransform(p, (v) => ramp(v, 0.18, 0.25));
  const handover = useTransform(p, (v) => ramp(v, 0.95, 1));
  const push = useTransform(p, (v) => 1 + 0.02 * ramp(v, 0.94, 1));

  useEffect(() => {
    const tile = grainTile();
    if (!tile) return;
    for (const k of [grain.current, grainAfter.current]) {
      if (!k) continue;
      k.style.backgroundImage = `url(${tile.url})`;
      k.style.backgroundSize = `${tile.size}px ${tile.size}px`;
    }
  }, []);

  /* Real anchors that work without script; with script the page glides. */
  const jump = (e: MouseEvent<HTMLAnchorElement>, id: string) => {
    const target = document.getElementById(id);
    if (!target) return;
    e.preventDefault();
    target.scrollIntoView({ behavior: calm ? "auto" : "smooth", block: "start" });
    target.focus({ preventScroll: true });
  };

  return (
    <section id="story" tabIndex={-1} className={`recon-hero${calm ? " rg-calm" : ""}`} aria-label="How recongrid reconciles a statement">
      <div className="rg-segment" ref={segment}>
        <div className="rg-frame" ref={frame}>
          <motion.div className="rg-film" style={{ scale: push }} aria-hidden>
            <div className="rg-gridlines" />
            <motion.span className="rg-colhead" style={{ left: `${g.bankX}%`, opacity: heads }}>
              Bank statement
            </motion.span>
            <motion.span className="rg-colhead" style={{ left: `${g.invX}%`, opacity: heads }}>
              Ledger
            </motion.span>
            <svg className="rg-links">
              {LINES.flatMap((l, i) => l.docs.map((doc) => <Link key={`${i}-${doc}`} p={p} g={g} i={i} doc={doc} size={size} />))}
            </svg>
            {INVOICES.map((inv, j) => (
              <InvoiceRow key={inv.id} p={p} j={j} g={g} />
            ))}
            {LINES.map((l, i) => (
              <BankCard key={l.narration} p={p} i={i} g={g} line={l} />
            ))}
            <AgentPanel p={p} />
          </motion.div>
          <Rail p={p} />
          <motion.div className="rg-exposure" style={{ opacity: exposure }} aria-hidden />
          <motion.div className="rg-handover" style={{ opacity: handover }} aria-hidden />
          <div className="rg-grain" ref={grain} aria-hidden />

          {/* Opening: low on the left, under the scattered lines. */}
          <div className="rg-part rg-left rg-bottom">
            <Beat p={p} name="eyebrow" className="rg-static">
              <span className="rg-small">How it works</span>
            </Beat>
            <Beat p={p} name="one" className="rg-static rg-one" rows={["Six bank lines.", "Three layers."]} />
          </div>
          <Beat p={p} name="hint" className="rg-right rg-bottom">
            <span className="rg-hint">
              <span className="rg-hint-bars" aria-hidden>
                <i />
                <i />
                <i />
              </span>
              <span>
                <small>Watch them reconcile</small>
                Keep scrolling
              </span>
            </span>
          </Beat>

          <Beat p={p} name="ingest" className="rg-left rg-bottom">
            <span className="rg-small">
              <b>01</b> / Ingest
            </span>
            <p className="rg-sentence">Names cut short, fees taken off, one payment for three invoices.</p>
          </Beat>

          <Beat p={p} name="exact" className="rg-left rg-bottom">
            <span className="rg-small">
              <b>02</b> / Exact
            </span>
            <p className="rg-sentence">
              Amount, date, name. <em>Proven, so posted.</em>
            </p>
          </Beat>

          <Beat p={p} name="fuzzyHead" className="rg-left rg-bottom rg-word-head rg-wk">
            <span className="rg-small">
              <b>03</b> / Fuzzy
            </span>
          </Beat>
          <Beat p={p} name="wordName" className="rg-word rg-bottom rg-w1" style={{ left: "26%" }}>
            <strong>
              <Row p={p} name="wordName" index={0} text="Name" />
            </strong>
            <span className="rg-small">Jaro-Winkler</span>
          </Beat>
          <Beat p={p} name="wordFee" className="rg-word rg-bottom rg-w2" style={{ left: "50%" }}>
            <strong>
              <Row p={p} name="wordFee" index={0} text="Fee" />
            </strong>
            <span className="rg-small">≤ 25.00 tagged</span>
          </Beat>
          <Beat p={p} name="wordSum" className="rg-word rg-bottom rg-w3" style={{ left: "70%" }}>
            <strong>
              <Row p={p} name="wordSum" index={0} text="Sum" />
            </strong>
            <span className="rg-small">Subset of invoices</span>
          </Beat>

          <Beat p={p} name="agent" className="rg-left rg-bottom">
            <span className="rg-small">
              <b>04</b> / Claude
            </span>
            <p className="rg-serif rg-light-sentence">
              <Row p={p} name="agent" index={0} text="Proposes." />
              <Row p={p} name="agent" index={1} text="Never posts." />
            </p>
          </Beat>

          {/* The held frame: low on the right, where the page continues. */}
          <div className="rg-part rg-right rg-bottom rg-endblock">
            <div>
              <Beat p={p} name="endLabel" className="rg-static">
                <span className="rg-small">
                  <b>05</b> / Review
                </span>
              </Beat>
              <Beat p={p} name="end" className="rg-static" rows={["A person", "decides."]} />
              <Beat p={p} name="endText" className="rg-static">
                <p className="rg-end-text">Every decision kept: layer, rule, inputs, tokens.</p>
              </Beat>
            </div>
            <Beat p={p} name="cta" className="rg-static rg-cta" interactive>
              <a href={`#${ANCHOR_ENGINE}`} aria-label="Explore the engine" onClick={(e) => jump(e, ANCHOR_ENGINE)}>
                <svg className="rg-ring" viewBox="0 0 100 100" aria-hidden>
                  <defs>
                    <path id={ringId} d="M 50,50 m -39,0 a 39,39 0 1,1 78,0 a 39,39 0 1,1 -78,0" />
                  </defs>
                  <text>
                    <textPath href={`#${ringId}`} textLength={243} lengthAdjust="spacing">
                      Explore the engine · Explore the engine ·
                    </textPath>
                  </text>
                </svg>
                <ArrowDownRight className="rg-arrow" size={22} strokeWidth={1.25} aria-hidden />
              </a>
            </Beat>
          </div>
        </div>
      </div>

      <div className="rg-after">
        <div className="rg-grain" ref={grainAfter} aria-hidden />
        <motion.div
          className="rg-next"
          id={ANCHOR_ENGINE}
          tabIndex={-1}
          variants={SEQUENCE}
          initial={calm ? false : "exit"}
          whileInView="shown"
          viewport={{ once: true, margin: "0px 0px -12% 0px" }}
        >
          <div className="rg-next-head">
            <motion.span className="rg-small rg-dim" variants={PIECE}>
              The engine
            </motion.span>
            <motion.h2 className="rg-next-sentence" variants={SEQUENCE}>
              {["Rules first.", "The model only for what is left."].map((z) => (
                <span className="rg-z" key={z}>
                  <motion.span className="rg-zi" variants={ROW}>
                    {z}
                  </motion.span>
                </span>
              ))}
            </motion.h2>
            <motion.p className="rg-next-text" variants={PIECE}>
              Deterministic matchers settle what they can prove. A Claude agent investigates the rest and suggests.
              Nothing it says is posted until a person agrees.
            </motion.p>
          </div>
          <motion.dl className="rg-facts" variants={SEQUENCE}>
            {FACTS.map(({ title, value, Icon }) => (
              <motion.div className="rg-fact" key={title} variants={PIECE}>
                <Icon size={22} strokeWidth={1.3} aria-hidden />
                <dt className="rg-small">{title}</dt>
                <dd>{value}</dd>
              </motion.div>
            ))}
          </motion.dl>
        </motion.div>

        {calm ? <LayerStills /> : <Layers onJump={jump} />}
      </div>
    </section>
  );
}
