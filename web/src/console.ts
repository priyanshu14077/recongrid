// Live console: polls /api/stats and animates KPI counts and bar widths.

import { gsap } from "gsap";
import { api, type Stats } from "./api";
import { byId, h } from "./dom";
import { count, percent, statusColor, layerColor } from "./format";

const POLL_MS = 5000;
const reduceMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

interface Kpi {
  label: string;
  value: (s: Stats) => number;
  sub: (s: Stats) => string;
}

const KPIS: Kpi[] = [
  { label: "Bank lines", value: (s) => s.bank_lines, sub: (s) => `${count(s.ledger_entries)} ledger entries` },
  {
    label: "Matched",
    value: (s) => s.bank_lines_by_status.matched ?? 0,
    sub: (s) => `${percent(s.bank_lines_by_status.matched ?? 0, s.bank_lines)} of lines, auto-accepted`,
  },
  {
    label: "Awaiting review",
    value: (s) => s.bank_lines_by_status.suggested ?? 0,
    sub: (s) => `${count(s.bank_lines_by_status.needs_agent ?? 0)} more waiting for the agent`,
  },
  {
    label: "Agent calls",
    value: (s) => s.llm.calls,
    sub: (s) => `${count(s.llm.input_tokens)} in / ${count(s.llm.output_tokens)} out tokens`,
  },
];

/** Animate a number in `el` from its current value to `to`. */
function tweenCount(el: HTMLElement, to: number): void {
  const from = Number(el.dataset.value ?? "0");
  el.dataset.value = String(to);
  if (reduceMotion() || from === to) {
    el.textContent = count(to);
    return;
  }
  const o = { v: from };
  gsap.to(o, { v: to, duration: 0.9, ease: "power2.out", onUpdate: () => (el.textContent = count(Math.round(o.v))) });
}

function renderBars(target: HTMLElement, rows: { label: string; value: number; color: string }[]): void {
  const max = Math.max(1, ...rows.map((r) => r.value));
  target.replaceChildren(
    ...rows.map((r) => {
      const fill = h("div", { class: "bar__fill", style: `--bar-color:${r.color}` });
      const row = h(
        "div",
        { class: "bar" },
        h("span", { class: "mono" }, r.label),
        h("div", { class: "bar__track", role: "presentation" }, fill),
        h("span", { class: "bar__count" }, count(r.value)),
      );
      const width = `${(r.value / max) * 100}%`;
      if (reduceMotion()) fill.style.width = width;
      else gsap.fromTo(fill, { width: "0%" }, { width, duration: 0.8, ease: "expo.out" });
      return row;
    }),
  );
}

function layerRows(s: Stats) {
  return Object.entries(s.match_groups_by_layer)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([label, value]) => ({ label, value, color: layerColor[Number(label.split(" ")[1])] ?? "var(--color-accent)" }));
}

function emptyState(message: string, command?: string): HTMLElement {
  return h("div", { class: "empty" }, message, command ? h("div", {}, h("code", {}, command)) : null);
}

export function initConsole(): void {
  const kpis = byId("kpis");
  const updated = byId("console-updated");
  const byStatus = byId("by-status");
  const byLayer = byId("by-layer");

  const values = KPIS.map((k) => {
    const value = h("div", { class: "kpi__value" }, "—");
    const sub = h("div", { class: "kpi__sub" });
    kpis.append(h("article", { class: "kpi" }, h("div", { class: "kpi__label" }, k.label), value, sub));
    return { k, value, sub };
  });

  let lastShape = "";
  const tick = async () => {
    try {
      const s = await api.stats();
      for (const { k, value, sub } of values) {
        tweenCount(value, k.value(s));
        sub.textContent = k.sub(s);
      }
      // Re-render bars only when counts change, so they don't re-animate every poll.
      const shape = JSON.stringify([s.bank_lines_by_status, s.match_groups_by_layer]);
      if (shape !== lastShape) {
        lastShape = shape;
        if (s.bank_lines === 0) {
          byStatus.replaceChildren(emptyState("No bank lines yet. Load data with", "make seed"));
          byLayer.replaceChildren(emptyState("No match groups yet."));
        } else {
          renderBars(
            byStatus,
            Object.entries(s.bank_lines_by_status).map(([label, value]) => ({
              label,
              value,
              color: statusColor[label] ?? "var(--color-accent)",
            })),
          );
          renderBars(byLayer, layerRows(s));
        }
      }
      updated.textContent = `updated ${new Date().toLocaleTimeString()}`;
    } catch {
      updated.textContent = "gateway unreachable: start it with make up";
      if (lastShape === "") byStatus.replaceChildren(emptyState("Can't reach the gateway on 127.0.0.1:8080. Start the stack with", "make up"));
    }
  };

  void tick();
  window.setInterval(() => {
    if (!document.hidden) void tick();
  }, POLL_MS);
}
