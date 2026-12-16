import { useEffect, useState, type CSSProperties } from "react";
import { motion } from "framer-motion";
import { api, describeError, type Suggestion } from "@/api";
import { confidencePct, layerColor, layerGlyph, money } from "@/format";

function Chip({ text, color, glyph }: { text: string; color?: string; glyph?: string }) {
  const style = {
    ...(color ? { "--chip-color": color } : {}),
    ...(glyph ? { "--chip-glyph": `"${glyph}"` } : {}),
  } as CSSProperties;
  return (
    <span className="chip" style={style}>
      {text}
    </span>
  );
}

const DISABLED_NOTE = "Available once the gateway has the accept/reject API";

function Card({ s, i }: { s: Suggestion; i: number }) {
  const pct = confidencePct(s.confidence);
  const color = layerColor[s.layer] ?? "var(--color-border)";
  return (
    <motion.article
      className="card"
      style={{ "--card-color": color } as CSSProperties}
      aria-label={`Suggestion ${s.group_id}`}
      initial={{ opacity: 0, y: 24 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.5, delay: Math.min(i, 10) * 0.05, ease: [0.22, 1, 0.36, 1] }}
    >
      <div className="card__side">
        <h4>Bank line</h4>
        <div className="card__narr">{s.narration ?? s.bank_ref ?? "—"}</div>
        <div className="card__amount">{money(s.bank_amount, s.currency)}</div>
      </div>
      <div className="card__mid">
        <span className="mono">{pct}%</span>
        <div className="meter" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-label="Confidence">
          <div className="meter__fill" style={{ width: `${pct}%` }} />
        </div>
        {s.difference_reason === null ? (
          <Chip text="balanced" color="var(--state-accepted)" glyph="=" />
        ) : (
          <Chip
            text={`${s.difference_reason} ${money(s.difference, s.currency)}`}
            color={s.difference_reason === "bank_fee" ? "var(--diff-bank-fee)" : "var(--diff-partial)"}
            glyph="±"
          />
        )}
      </div>
      <div className="card__side">
        <h4>{s.doc_ids.length === 0 ? "No invoice" : `Invoice${s.doc_ids.length > 1 ? "s" : ""}`}</h4>
        <div className="card__docs">
          {s.doc_ids.length ? s.doc_ids.map((d) => <Chip key={d} text={d} />) : <Chip text="no_match" color="var(--status-unmatched)" glyph="○" />}
        </div>
      </div>
      {s.reasoning && <p className="card__reasoning">{s.reasoning}</p>}
      <div className="card__foot">
        <Chip text={`layer ${s.layer}`} color={color} glyph={layerGlyph[s.layer]} />
        <Chip text={s.case_type} />
        <Chip text={s.rule} />
        <div className="card__actions">
          <button className="btn btn--reject" type="button" disabled title={DISABLED_NOTE}>
            Reject
          </button>
          <button className="btn btn--accept" type="button" disabled title={DISABLED_NOTE}>
            Accept
          </button>
        </div>
      </div>
    </motion.article>
  );
}

type Load = { kind: "loading" } | { kind: "down"; why: string } | { kind: "ok"; items: Suggestion[] };
const FILTERS: readonly { label: string; layer?: number }[] = [{ label: "All" }, { label: "Layer 2", layer: 2 }, { label: "Layer 3", layer: 3 }];

export function ReviewQueue() {
  const [layer, setLayer] = useState<number | undefined>(undefined);
  const [load, setLoad] = useState<Load>({ kind: "loading" });

  useEffect(() => {
    let alive = true;
    api
      .suggestions({ layer })
      .then((items) => alive && setLoad({ kind: "ok", items }))
      .catch((e: unknown) => alive && setLoad({ kind: "down", why: describeError(e) }));
    return () => {
      alive = false;
    };
  }, [layer]);

  return (
    <section id="review" className="review" aria-labelledby="review-title" tabIndex={-1}>
      <header className="section-head">
        <h2 id="review-title">Review queue</h2>
        <div className="filters" role="group" aria-label="Filter by layer">
          {FILTERS.map((f) => (
            <button key={f.label} className="chip-btn" type="button" aria-pressed={layer === f.layer} onClick={() => setLayer(f.layer)}>
              {f.label}
            </button>
          ))}
        </div>
      </header>
      <p className="review__hint">Lowest confidence first. Accept and reject arrive with the review API.</p>
      <div className="queue">
        {load.kind === "down" && <div className="empty">{`Can't load suggestions. ${load.why}`}</div>}
        {load.kind === "ok" && load.items.length === 0 && <div className="empty">Nothing waiting for review.</div>}
        {load.kind === "ok" && load.items.map((s, i) => <Card key={s.group_id} s={s} i={i} />)}
      </div>
    </section>
  );
}
