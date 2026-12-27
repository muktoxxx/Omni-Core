import { Link, useNavigate, type LinkProps } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { api } from "../lib/api";
import { paintChrome, type TgWebApp } from "../tg/telegram";
import { setNativeSystemBars } from "./native";
import { setOwner, topOwner, type OwnerEntry } from "../lib/ownerStack";

/**
 * Where the app is running: inside Telegram (Mini App, routes under /tg) or in a browser.
 * Screens never check that themselves; they ask for a main button and a back action, and the
 * frame shows them the right way: Telegram's own buttons, or a button in the page.
 */
export interface Primary {
  label: string;
  onClick: () => void;
  enabled?: boolean;
  tone?: "accent" | "danger";
}
interface Platform {
  tg: TgWebApp | null;
  /** "/tg" in Telegram, "" on the web. */
  base: string;
  /** Wide browser window: sidebar layout. */
  wide: boolean;
  primary: Primary | null;
  setPrimary: (p: Primary | null, owner: symbol) => void;
  back: (() => void) | null;
  setBack: (fn: (() => void) | null, owner: symbol) => void;
}
const Ctx = createContext<Platform | null>(null);
export const usePlatform = () => useContext(Ctx)!;
export const useTo = () => {
  const { base } = usePlatform();
  return (path: string) => `${base}${path === "/" ? "" : path}` || "/";
};

export function PlatformProvider({ tg, base, children }: { tg: TgWebApp | null; base: string; children: ReactNode }) {
  // One breakpoint for the sidebar layout (tablet and up). Init and the
  // change listener must agree, or 768-999px windows flip layout on resize.
  const [wide, setWide] = useState(() => !tg && window.matchMedia("(min-width: 768px)").matches);
  useEffect(() => {
    if (tg) return;
    const m = window.matchMedia("(min-width: 768px)");
    const on = () => setWide(m.matches);
    on();
    m.addEventListener("change", on);
    return () => m.removeEventListener("change", on);
  }, [tg]);
  // Stacked by owner: a sheet over a screen wins while open, and closing
  // it restores the screen's button underneath instead of clearing it.
  const [primaries, setP] = useState<OwnerEntry<Primary>[]>([]);
  const [backs, setB] = useState<OwnerEntry<() => void>[]>([]);
  const primary = topOwner(primaries);
  const back = topOwner(backs);
  const value: Platform = {
    tg,
    base,
    wide,
    primary,
    setPrimary: (p, owner) => setP((cur) => setOwner(cur, owner, p)),
    back,
    setBack: (fn, owner) => setB((cur) => setOwner(cur, owner, fn)),
  };

  // Telegram's own Main and Back buttons mirror the current ones.
  const latest = useRef(value);
  latest.current = value;
  useEffect(() => {
    if (!tg) return;
    const p = primary;
    const click = () => latest.current.primary?.onClick();
    if (p) {
      tg.MainButton.setText(p.label).show();
      if (p.enabled === false) tg.MainButton.disable();
      else tg.MainButton.enable();
      tg.MainButton.onClick(click);
    } else tg.MainButton.hide();
    return () => void tg.MainButton.offClick(click);
  }, [tg, primary]);
  useEffect(() => {
    if (!tg) return;
    const click = () => latest.current.back?.();
    if (back) {
      tg.BackButton.show();
      tg.BackButton.onClick(click);
    } else tg.BackButton.hide();
    return () => tg.BackButton.offClick(click);
  }, [tg, back]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

/** The screen's main action (Telegram's big bottom button, or a button in the page). */
export function usePrimary(p: Primary | null, deps: unknown[]) {
  const { setPrimary } = usePlatform();
  const owner = useRef(Symbol("primary")).current;
  const ref = useRef(p);
  ref.current = p;
  useEffect(() => {
    setPrimary(ref.current ? { ...ref.current, onClick: () => ref.current?.onClick() } : null, owner);
  }, deps); // eslint-disable-line react-hooks/exhaustive-deps
  // Clear only on unmount: a deps-change cleanup would remove this owner
  // and the re-set would push it back on top, above any sheet over it.
  useEffect(() => () => setPrimary(null, owner), []); // eslint-disable-line react-hooks/exhaustive-deps
}

/** A back action (Telegram's back arrow, or "‹ Back" in the page). */
export function useBack(fn: (() => void) | null) {
  const { setBack } = usePlatform();
  const owner = useRef(Symbol("back")).current;
  const ref = useRef(fn);
  ref.current = fn;
  const on = !!fn;
  useEffect(() => {
    setBack(on ? () => ref.current?.() : null, owner);
  }, [on]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => setBack(null, owner), []); // eslint-disable-line react-hooks/exhaustive-deps
}

/** Theme and accent from Settings, applied to <html> (and to Telegram's header in the Mini App). */
export function usePrefsTheme(tg: TgWebApp | null, enabled: boolean) {
  const prefs = useQuery({ queryKey: ["prefs"], queryFn: api.prefs, enabled, staleTime: 60_000 });
  const [systemDark, setSystemDark] = useState(() => (tg ? tg.colorScheme === "dark" : window.matchMedia("(prefers-color-scheme: dark)").matches));
  useEffect(() => {
    if (tg) {
      const on = () => setSystemDark(tg.colorScheme === "dark");
      tg.onEvent("themeChanged", on);
      return () => tg.offEvent("themeChanged", on);
    }
    const m = window.matchMedia("(prefers-color-scheme: dark)");
    const on = () => setSystemDark(m.matches);
    m.addEventListener("change", on);
    return () => m.removeEventListener("change", on);
  }, [tg]);
  const theme = prefs.data?.theme ?? cachedTheme();
  const dark = theme === "dark" || (theme === "auto" && systemDark);
  useEffect(() => {
    const root = document.documentElement;
    root.dataset.theme = dark ? "dark" : "light";
    root.dataset.accent = prefs.data?.accent ?? root.dataset.accent ?? "violet";
    try {
      localStorage.setItem("oc-theme", theme);
    } catch {
      /* no storage: fine */
    }
    paintChrome(tg, dark, getComputedStyle(root).getPropertyValue("--tg-accent").trim());
    setNativeSystemBars(dark);
  }, [dark, theme, tg, prefs.data?.accent]);
  return prefs.data;
}
function cachedTheme(): "light" | "dark" | "auto" {
  try {
    const v = localStorage.getItem("oc-theme");
    return v === "dark" || v === "light" ? v : "auto";
  } catch {
    return "auto";
  }
}

/** useNavigate that keeps you inside the current app ("/tg/…" in Telegram). */
export function useAppNavigate() {
  const n = useNavigate();
  const { base } = usePlatform();
  return (to: string | number, opts?: { replace?: boolean }) => {
    if (typeof to === "number") return n(to);
    return n(base && to.startsWith("/") && !to.startsWith(`${base}/`) && to !== base ? `${base}${to}` : to, opts);
  };
}

/** <Link> that keeps you inside the current app. */
export function AppLink({ to, ...rest }: Omit<LinkProps, "to"> & { to: string }) {
  const { base } = usePlatform();
  return <Link {...rest} to={base && to.startsWith("/") && !to.startsWith(`${base}/`) ? `${base}${to}` : to} />;
}
