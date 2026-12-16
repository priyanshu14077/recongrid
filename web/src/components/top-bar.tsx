import { useEffect, useState } from "react";
import { api } from "@/api";
import { Logo } from "@/components/logo";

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

/** Whether the bar is over the opening film, where it goes transparent. */
function useOverFilm(): boolean {
  const [over, setOver] = useState(true);
  useEffect(() => {
    const film = document.querySelector(".stone-house .sh-segment");
    if (!film) {
      setOver(false);
      return;
    }
    const check = () => setOver(film.getBoundingClientRect().bottom > 64);
    check();
    window.addEventListener("scroll", check, { passive: true });
    window.addEventListener("resize", check);
    return () => {
      window.removeEventListener("scroll", check);
      window.removeEventListener("resize", check);
    };
  }, []);
  return over;
}

export function TopBar() {
  const [theme, toggle] = useTheme();
  const health = useHealth();
  const over = useOverFilm();
  return (
    <header className="topbar" data-over={over}>
      <a className="skip" href="#console">
        Skip to the live console
      </a>
      <Logo />
      <nav aria-label="Sections">
        <a href="#story">How it works</a>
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
