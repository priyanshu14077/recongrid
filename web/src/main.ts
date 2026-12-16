import "./styles/tokens.css";
import "./styles/app.css";
import { gsap } from "gsap";
import { api } from "./api";
import { byId } from "./dom";
import { initConsole } from "./console";
import { initReview } from "./review";
import { initStory } from "./story";

function initTheme(): void {
  const root = document.documentElement;
  const btn = byId("theme-toggle");
  const apply = (theme: "dark" | "light") => {
    root.dataset.theme = theme;
    btn.textContent = theme === "dark" ? "Light" : "Dark";
    localStorage.setItem("theme", theme);
  };
  apply(localStorage.getItem("theme") === "light" ? "light" : "dark");
  btn.addEventListener("click", () => apply(root.dataset.theme === "dark" ? "light" : "dark"));
}

async function initHealth(): Promise<void> {
  const el = byId("health");
  const check = async () => {
    const up = await api.health();
    el.dataset.state = up ? "up" : "down";
    el.textContent = up ? "gateway up" : "gateway down";
  };
  await check();
  window.setInterval(check, 10000);
}

function introHero(): void {
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  gsap.from(".hero > *", { y: 40, autoAlpha: 0, duration: 1, stagger: 0.12, ease: "expo.out" });
}

initTheme();
introHero();
initStory();
initConsole();
initReview();
void initHealth();
