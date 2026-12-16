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
