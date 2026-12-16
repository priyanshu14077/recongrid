import { useEffect, useRef, useState } from "react";
import { animate, motion, useReducedMotion } from "framer-motion";
import { api, type Stats } from "@/api";
import { count, layerColor, percent, statusColor } from "@/format";

const POLL_MS = 5000;

/** A count that rolls from its last value to the new one. */
function Count({ value }: { value: number }) {
  const ref = useRef<HTMLSpanElement>(null);
  const last = useRef(0);
  const calm = useReducedMotion() ?? false;
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const from = last.current;
    last.current = value;
    if (calm || from === value) {
      el.textContent = count(value);
      return;
    }
    const controls = animate(from, value, {
      duration: 0.9,
      ease: [0.22, 1, 0.36, 1],
      onUpdate: (v) => (el.textContent = count(Math.round(v))),
    });
    return () => controls.stop();
  }, [value, calm]);
  return <span ref={ref}>{count(value)}</span>;
}

function Bars({ rows }: { rows: { label: string; value: number; color: string }[] }) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  return (
    <div className="bars">
      {rows.map((r) => (
        <div className="bar" key={r.label}>
          <span className="mono">{r.label}</span>
          <div className="bar__track" role="presentation">
            <motion.div
              className="bar__fill"
              style={{ background: r.color }}
              initial={{ width: 0 }}
              animate={{ width: `${(r.value / max) * 100}%` }}
              transition={{ duration: 0.8, ease: [0.16, 1, 0.3, 1] }}
            />
          </div>
          <span className="bar__count">{count(r.value)}</span>
        </div>
      ))}
    </div>
  );
}

function Empty({ children, command }: { children: string; command?: string }) {
  return (
    <div className="empty">
      {children}
      {command && (
        <div>
          <code>{command}</code>
        </div>
      )}
    </div>
  );
}

type Load = { kind: "loading" } | { kind: "down" } | { kind: "ok"; stats: Stats; at: Date };

export function LiveConsole() {
  const [load, setLoad] = useState<Load>({ kind: "loading" });

  useEffect(() => {
    let alive = true;
    const tick = async () => {
      try {
        const stats = await api.stats();
        if (alive) setLoad({ kind: "ok", stats, at: new Date() });
      } catch {
        if (alive) setLoad((l) => (l.kind === "ok" ? l : { kind: "down" }));
      }
    };
    void tick();
    const id = window.setInterval(() => {
      if (!document.hidden) void tick();
    }, POLL_MS);
    return () => {
      alive = false;
      window.clearInterval(id);
    };
  }, []);

  const s = load.kind === "ok" ? load.stats : null;
  const matched = s?.bank_lines_by_status.matched ?? 0;
  const kpis = s
    ? [
        { label: "Bank lines", value: s.bank_lines, sub: `${count(s.ledger_entries)} ledger entries` },
        { label: "Matched", value: matched, sub: `${percent(matched, s.bank_lines)} of lines, auto-accepted` },
        {
          label: "Awaiting review",
          value: s.bank_lines_by_status.suggested ?? 0,
          sub: `${count(s.bank_lines_by_status.needs_agent ?? 0)} more waiting for the agent`,
        },
        {
          label: "Agent calls",
          value: s.llm.calls,
          sub: `${count(s.llm.input_tokens)} in / ${count(s.llm.output_tokens)} out tokens`,
        },
      ]
    : [];

  return (
    <section id="console" className="console" aria-labelledby="console-title" tabIndex={-1}>
      <header className="section-head">
        <h2 id="console-title">Live console</h2>
        <p className="section-head__meta">
          {load.kind === "ok"
            ? `updated ${load.at.toLocaleTimeString()}`
            : load.kind === "down"
              ? "gateway unreachable: start it with make up"
              : "waiting for the gateway"}
        </p>
      </header>
      {load.kind === "down" && <Empty command="make up">Can't reach the gateway on 127.0.0.1:8080. Start the stack with</Empty>}
      {s && (
        <>
          <div className="kpis">
            {kpis.map((k) => (
              <article className="kpi" key={k.label}>
                <div className="kpi__label">{k.label}</div>
                <div className="kpi__value">
                  <Count value={k.value} />
                </div>
                <div className="kpi__sub">{k.sub}</div>
              </article>
            ))}
          </div>
          <div className="panels">
            <article className="panel">
              <h3>Bank lines by status</h3>
              {s.bank_lines === 0 ? (
                <Empty command="make seed">No bank lines yet. Load data with</Empty>
              ) : (
                <Bars
                  rows={Object.entries(s.bank_lines_by_status).map(([label, value]) => ({
                    label,
                    value,
                    color: statusColor[label] ?? "var(--color-accent)",
                  }))}
                />
              )}
            </article>
            <article className="panel">
              <h3>Match groups by layer</h3>
              {s.match_groups === 0 ? (
                <Empty>No match groups yet.</Empty>
              ) : (
                <Bars
                  rows={Object.entries(s.match_groups_by_layer)
                    .sort(([a], [b]) => a.localeCompare(b))
                    .map(([label, value]) => ({
                      label,
                      value,
                      color: layerColor[Number(label.split(" ")[1])] ?? "var(--color-accent)",
                    }))}
                />
              )}
            </article>
          </div>
        </>
      )}
    </section>
  );
}
