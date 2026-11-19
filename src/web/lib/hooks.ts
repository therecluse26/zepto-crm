import { useEffect, useRef, useState } from "react";

export function useDebounced<T>(value: T, ms: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return debounced;
}

/** True when the keyboard event comes from a place where the user types text. */
export function isTyping(event: KeyboardEvent): boolean {
  const target = event.target as HTMLElement | null;
  if (!target) return false;
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target.isContentEditable;
}

/** True when a dialog, a menu or another overlay is open. Page shortcuts must then stay silent. */
export function overlayOpen(): boolean {
  return document.querySelector('[role="dialog"], [role="menu"], [role="listbox"]') !== null;
}

export interface Hotkey {
  /** One key, for example `c` or `/`, or a sequence of two keys, for example `g p`. */
  keys: string;
  run: (event: KeyboardEvent) => void;
  /** Runs while the user types in a field. Default: false. */
  inInputs?: boolean;
  /** Runs while a dialog is open. Default: false. */
  inOverlays?: boolean;
}

/**
 * Page shortcuts. A shortcut never has a modifier key, so it cannot collide with a browser command.
 * A sequence must be completed in one second.
 */
export function useHotkeys(hotkeys: Hotkey[], enabled = true): void {
  const latest = useRef(hotkeys);
  latest.current = hotkeys;
  useEffect(() => {
    if (!enabled) return;
    let prefix: string | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const onKey = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey || event.isComposing) return;
      const typing = isTyping(event);
      const overlay = overlayOpen();
      const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
      const candidates = latest.current.filter((h) => (h.inInputs || !typing) && (h.inOverlays || !overlay));
      if (prefix !== null) {
        const sequence = `${prefix} ${key}`;
        prefix = null;
        clearTimeout(timer);
        const match = candidates.find((h) => h.keys === sequence);
        if (match) {
          event.preventDefault();
          match.run(event);
          return;
        }
      }
      const single = candidates.find((h) => h.keys === key);
      if (single) {
        event.preventDefault();
        single.run(event);
        return;
      }
      if (candidates.some((h) => h.keys.startsWith(`${key} `))) {
        prefix = key;
        timer = setTimeout(() => (prefix = null), 1000);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      clearTimeout(timer);
    };
  }, [enabled]);
}

/** Calls `onVisible` when the element scrolls into view. Used to load the next page of a list. */
export function useInView(onVisible: () => void, active: boolean) {
  const ref = useRef<HTMLDivElement | null>(null);
  const callback = useRef(onVisible);
  callback.current = onVisible;
  useEffect(() => {
    const element = ref.current;
    if (!element || !active) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) callback.current();
      },
      { rootMargin: "400px" },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [active]);
  return ref;
}

export function useIsPhone(): boolean {
  const query = "(max-width: 767px)";
  const [phone, setPhone] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const media = window.matchMedia(query);
    const onChange = () => setPhone(media.matches);
    media.addEventListener("change", onChange);
    return () => media.removeEventListener("change", onChange);
  }, []);
  return phone;
}
