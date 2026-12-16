// Review queue: suggested groups from /api/suggestions, lowest confidence first.
// Accept/reject stay disabled until the gateway has the review endpoints.

import { gsap } from "gsap";
import { api, type Suggestion } from "./api";
import { byId, h } from "./dom";
import { confidencePct, layerColor, layerGlyph, money } from "./format";

function chip(text: string, color?: string, glyph?: string): HTMLElement {
  const style = [color ? `--chip-color:${color}` : "", glyph ? `--chip-glyph:"${glyph}"` : ""].filter(Boolean).join(";");
  return h("span", { class: "chip", style: style || undefined }, text);
}

function card(s: Suggestion): HTMLElement {
  const pct = confidencePct(s.confidence);
  const color = layerColor[s.layer] ?? "var(--color-border)";
  const diffChip =
    s.difference_reason === null
      ? chip("balanced", "var(--state-accepted)", "=")
      : chip(
          `${s.difference_reason} ${money(s.difference, s.currency)}`,
          s.difference_reason === "bank_fee" ? "var(--diff-bank-fee)" : "var(--diff-partial)",
          "±",
        );
  const disabledNote = "Available once the gateway has the accept/reject API";

  return h(
    "article",
    { class: "card", style: `--card-color:${color}`, "aria-label": `Suggestion ${s.group_id}` },
    h(
      "div",
      { class: "card__side" },
      h("h4", {}, "Bank line"),
      h("div", { class: "card__narr" }, s.narration ?? s.bank_ref ?? "—"),
      h("div", { class: "card__amount" }, money(s.bank_amount, s.currency)),
    ),
    h(
      "div",
      { class: "card__mid" },
      h("span", { class: "mono" }, `${pct}%`),
      h(
        "div",
        { class: "meter", role: "meter", "aria-valuemin": "0", "aria-valuemax": "100", "aria-valuenow": String(pct), "aria-label": "Confidence" },
        h("div", { class: "meter__fill", style: `width:${pct}%` }),
      ),
      diffChip,
    ),
    h(
      "div",
      { class: "card__side" },
      h("h4", {}, s.doc_ids.length === 0 ? "No invoice" : `Invoice${s.doc_ids.length > 1 ? "s" : ""}`),
      h("div", { class: "card__docs" }, ...(s.doc_ids.length ? s.doc_ids.map((d) => chip(d)) : [chip("no_match", "var(--status-unmatched)", "○")])),
    ),
    s.reasoning ? h("p", { class: "card__reasoning" }, s.reasoning) : null,
    h(
      "div",
      { class: "card__foot" },
      chip(`layer ${s.layer}`, color, layerGlyph[s.layer]),
      chip(s.case_type),
      chip(s.rule),
      h(
        "div",
        { class: "card__actions" },
        h("button", { class: "btn btn--reject", type: "button", disabled: true, title: disabledNote }, "Reject"),
        h("button", { class: "btn btn--accept", type: "button", disabled: true, title: disabledNote }, "Accept"),
      ),
    ),
  );
}

export function initReview(): void {
  const queue = byId("queue");
  const filter = byId("layer-filter");
  let layer: number | undefined;

  const load = async () => {
    try {
      const items = await api.suggestions({ layer });
      if (items.length === 0) {
        queue.replaceChildren(h("div", { class: "empty" }, "Nothing waiting for review."));
        return;
      }
      const cards = items.map(card);
      queue.replaceChildren(...cards);
      if (!window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
        gsap.from(cards, { y: 24, autoAlpha: 0, duration: 0.5, stagger: 0.05, ease: "power3.out" });
      }
    } catch {
      queue.replaceChildren(h("div", { class: "empty" }, "Can't load suggestions: the gateway is not reachable."));
    }
  };

  filter.addEventListener("click", (e) => {
    const target = e.target;
    if (!(target instanceof HTMLButtonElement)) return;
    const value = target.dataset.layer;
    layer = value ? Number(value) : undefined;
    for (const b of filter.querySelectorAll("button")) b.setAttribute("aria-pressed", String(b === target));
    void load();
  });

  void load();
}
