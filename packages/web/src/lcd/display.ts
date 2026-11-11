/**
 * Which display the whole app is drawn on: the night one, the daylight one,
 * or Overclock.
 *
 * Every screen reads this, so it is kept in one place outside any of them. The
 * choice of night or day stays with the browser. Overclock lasts as long as the
 * tab does.
 */
import { useSyncExternalStore } from "react";

const THEME_KEY = "ensemble:monitor-theme";
const OVERCLOCK_KEY = "ensemble:overclock";

export type Theme = "th-night" | "th-day" | "th-den";
export interface Display {
  day: boolean;
  oc: boolean;
  theme: Theme;
}

const stored = (where: () => Storage, key: string): string | null => {
  try {
    return where().getItem(key);
  } catch {
    return null;
  }
};
const store = (where: () => Storage, key: string, value: string | null): void => {
  try {
    if (value === null) where().removeItem(key);
    else where().setItem(key, value);
  } catch {
    // A browser that keeps nothing still shows the screen; it just forgets the choice.
  }
};

const fromAddress = (): string | null => new URLSearchParams(window.location.hash.split("?")[1] ?? "").get("theme");
const themeOf = (day: boolean, oc: boolean): Theme => (oc ? "th-den" : day ? "th-day" : "th-night");
const BACKGROUND: Record<Theme, string> = { "th-night": "#020402", "th-day": "#a3b18a", "th-den": "#000000" };

let day = (fromAddress() ?? stored(() => window.localStorage, THEME_KEY)) === "day";
let oc = stored(() => window.sessionStorage, OVERCLOCK_KEY) === "1";
let current: Display = { day, oc, theme: themeOf(day, oc) };
const listeners = new Set<() => void>();

/** The page behind the app takes the display's colour, so nothing else shows at the edges or while it scrolls past its end. */
function paint(): void {
  const root = document.documentElement;
  root.dataset["theme"] = current.theme;
  root.style.backgroundColor = BACKGROUND[current.theme];
  root.style.colorScheme = current.theme === "th-day" ? "light" : "dark";
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", BACKGROUND[current.theme]);
}

function change(): void {
  current = { day, oc, theme: themeOf(day, oc) };
  paint();
  listeners.forEach((listener) => listener());
}

export function setDay(next: boolean): void {
  if (next === day) return;
  day = next;
  store(() => window.localStorage, THEME_KEY, next ? "day" : "night");
  change();
}

export function setOverclock(next: boolean): void {
  if (next === oc) return;
  oc = next;
  store(() => window.sessionStorage, OVERCLOCK_KEY, next ? "1" : null);
  change();
}

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export function useDisplay(): Display {
  return useSyncExternalStore(subscribe, () => current);
}

paint();
