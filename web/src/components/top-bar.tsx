import { useEffect, useState } from "react";
import { api } from "@/api";

type Theme = "dark" | "light";
type Health = "unknown" | "up" | "down";

function useTheme(): [Theme, () => void] {
  const [theme, setTheme] = useState<Theme>(() => (localStorage.getItem("theme") === "light" ? "light" : "dark"));
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem("theme", theme);
  }, [theme]);
  return [theme, () => setTheme((t) => (t === "dark" ? "light" : "dark"))];
}

function useHealth(): Health {
  const [health, setHealth] = useState<Health>("unknown");
  useEffect(() => {
    let alive = true;
    const check = async () => {
      const up = await api.health();
      if (alive) setHealth(up ? "up" : "down");
    };
    void check();
    const id = window.setInterval(check, 10000);
    return () => {
      alive = false;
      window.clearInterval(id);
    };
  }, []);
  return health;
}

export function TopBar() {
  const [theme, toggle] = useTheme();
  const health = useHealth();
  return (
    <header className="topbar">
      <a className="skip" href="#console">
        Skip to the live console
      </a>
      <span className="brand">
        recon<span className="brand__accent">grid</span>
      </span>
      <nav aria-label="Sections">
        <a href="#rg-engine">Engine</a>
        <a href="#console">Console</a>
        <a href="#review">Review</a>
      </nav>
      <span className="health" data-state={health} role="status">
        {health === "unknown" ? "gateway …" : `gateway ${health}`}
      </span>
      <button className="btn btn--ghost" type="button" onClick={toggle} aria-label="Switch colour theme">
        {theme === "dark" ? "Light" : "Dark"}
      </button>
    </header>
  );
}
