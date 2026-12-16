// Scroll story: illustrative bank lines travel through the pipeline while the
// section is pinned. Scroll position drives a scrubbed GSAP timeline; a step
// index derived from progress drives captions, lane highlights and tags, so
// scrolling backwards restores every state.

import { gsap } from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";
import { byId, h } from "./dom";

gsap.registerPlugin(ScrollTrigger);

interface Lane {
  step: string;
  name: string;
  color?: string;
}

const LANES: Lane[] = [
  { step: "01", name: "Ingest" },
  { step: "02", name: "NATS queue" },
  { step: "03", name: "Workers" },
  { step: "04", name: "L1 exact", color: "var(--layer-1-exact)" },
  { step: "05", name: "L2 fuzzy", color: "var(--layer-2-fuzzy)" },
  { step: "06", name: "L3 Claude", color: "var(--layer-3-agent)" },
  { step: "07", name: "Review", color: "var(--color-accent)" },
];

interface Line {
  narration: string;
  amount: string;
  /** Lane where the line stops moving. */
  stopLane: number;
  /** Tag shown once the line reaches its stop lane, and its colour. */
  tag: string;
  color: string;
}

const LINES: Line[] = [
  { narration: "NEFT/ACME PVT LTD/INV-1043", amount: "1,250.00 USD", stopLane: 3, tag: "■ exact", color: "var(--layer-1-exact)" },
  { narration: "ACH GLOBEX CORPORATION", amount: "980.00 USD", stopLane: 3, tag: "■ exact", color: "var(--layer-1-exact)" },
  { narration: "WIRE INITECH LT", amount: "2,474.50 USD", stopLane: 4, tag: "◆ fee 25.50", color: "var(--layer-2-fuzzy)" },
  { narration: "NEFT/UMBRELLA CO", amount: "6,300.00 USD", stopLane: 4, tag: "◆ 3 invoices", color: "var(--layer-2-fuzzy)" },
  { narration: "TRF HOOLI 4471", amount: "1,500.00 CAD", stopLane: 6, tag: "✓ accepted", color: "var(--state-accepted)" },
  { narration: "POS CAFE 0091", amount: "18.40 USD", stopLane: 6, tag: "○ no match", color: "var(--status-unmatched)" },
];

/** Tag shown on a line while it waits in Layer 3, before review. */
const AGENT_TAGS = ["▲ partial?", "▲ no match?"];

interface Step {
  lane: number;
  title: string;
  body: string;
}

const STEPS: Step[] = [
  { lane: 0, title: "Messy lines arrive.", body: "Truncated names, fees taken off, one payment for three invoices. Ingest upserts every line into Postgres." },
  { lane: 1, title: "One job per line.", body: "Each unmatched line becomes a NATS JetStream message with a stable id, so redelivery is harmless." },
  { lane: 2, title: "Workers scale out.", body: "Any number of replicas consume the queue. Writes are upserts behind unique constraints." },
  { lane: 3, title: "Layer 1 proves the easy ones.", body: "Exact amount, date window and normalised name. Only these are auto-accepted." },
  { lane: 4, title: "Layer 2 handles the fuzz.", body: "Jaro-Winkler names, bank-fee tolerance, subset-sum for one payment covering many invoices. Stored as suggestions." },
  { lane: 5, title: "Claude investigates the rest.", body: "A tool-use loop searches invoices and payer history, then proposes a match with reasoning. It never posts." },
  { lane: 6, title: "A person decides.", body: "Every suggestion lands in the review queue with its evidence, balance and audit trail." },
];

const SLOT = 58; // vertical spacing of stacked tokens, px

export function initStory(): void {
  const section = byId("story");
  const lanesEl = byId("lanes");
  const tokensEl = byId("tokens");
  const caption = byId("caption");

  const laneEls = LANES.map((l) => {
    const li = h(
      "li",
      { class: "lane", style: l.color ? `--lane-color:${l.color}` : undefined },
      h("span", { class: "lane__step" }, l.step),
      h("span", { class: "lane__name" }, l.name),
    );
    lanesEl.append(li);
    return li;
  });

  const tagEls: HTMLElement[] = [];
  const tokenEls = LINES.map((line) => {
    const tag = h("span", { class: "token__tag" });
    tagEls.push(tag);
    const t = h(
      "div",
      { class: "token" },
      tag,
      h("span", { class: "token__narr" }, line.narration),
      h("span", { class: "token__amt" }, line.amount),
    );
    tokensEl.append(t);
    return t;
  });

  const title = h("h3");
  const body = h("p");
  caption.append(title, body);

  let current = -1;
  const render = (step: number) => {
    if (step === current) return;
    current = step;
    const s = STEPS[step];
    title.textContent = s.title;
    body.textContent = s.body;
    laneEls.forEach((el, i) => el.setAttribute("data-active", String(i === s.lane)));
    LINES.forEach((line, i) => {
      let text = "";
      let color = "";
      if (step >= line.stopLane) {
        text = line.tag;
        color = line.color;
      } else if (line.stopLane === 6 && step === 5) {
        text = AGENT_TAGS[i - 4];
        color = "var(--layer-3-agent)";
      }
      tagEls[i].textContent = text;
      tokenEls[i].style.setProperty("--token-color", color);
      tokenEls[i].style.borderColor = color || "";
    });
  };

  const mm = gsap.matchMedia();

  mm.add("(min-width: 801px) and (prefers-reduced-motion: no-preference)", () => {
    section.classList.remove("story--static");
    const stage = section.querySelector<HTMLElement>(".story__stage");
    if (!stage) return;

    // Where token i sits when it is in lane `lane`, relative to the stage.
    const slotOf = (i: number, step: number) => LINES.slice(0, i).filter((l) => Math.min(step, l.stopLane) === Math.min(step, LINES[i].stopLane)).length;
    const pos = (i: number, step: number) => {
      const lane = Math.min(STEPS[step].lane, LINES[i].stopLane);
      const r = laneEls[lane].getBoundingClientRect();
      const s = stage.getBoundingClientRect();
      return { x: r.left - s.left + 6, y: r.top - s.top + 56 + slotOf(i, step) * SLOT, w: r.width - 12 };
    };

    const tl = gsap.timeline({
      defaults: { ease: "power3.inOut", duration: 1 },
      scrollTrigger: {
        trigger: section,
        start: "top top",
        end: `+=${STEPS.length * 90}%`,
        pin: stage,
        scrub: 0.6,
        invalidateOnRefresh: true,
        onUpdate: (st) => render(Math.min(STEPS.length - 1, Math.floor(st.progress * STEPS.length))),
      },
    });

    tokenEls.forEach((t, i) => {
      gsap.set(t, { x: () => pos(i, 0).x, y: () => pos(i, 0).y - 40, width: () => pos(i, 0).w, autoAlpha: 0 });
    });
    tl.to(tokenEls, { y: (i: number) => pos(i, 0).y, autoAlpha: 1, stagger: 0.08, ease: "power2.out" }, 0);
    for (let step = 1; step < STEPS.length; step++) {
      tl.to(
        tokenEls,
        {
          x: (i: number) => pos(i, step).x,
          y: (i: number) => pos(i, step).y,
          width: (i: number) => pos(i, step).w,
          stagger: 0.04,
        },
        step,
      );
    }
    render(0);
    return () => {
      current = -1;
    };
  });

  mm.add("(max-width: 800px), (prefers-reduced-motion: reduce)", () => {
    section.classList.add("story--static");
    const list = h("ol", { class: "story-steps" });
    for (const s of STEPS) {
      list.append(h("li", {}, h("strong", {}, s.title), " ", s.body));
    }
    caption.replaceChildren(list);
    return () => {
      caption.replaceChildren(title, body);
      current = -1;
    };
  });
}
