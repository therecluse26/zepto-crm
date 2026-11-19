/** The state of the global overlays: command palette, create dialogs and shortcut help. */
import { useSyncExternalStore } from "react";
import type { Entity } from "../../shared/config";

export interface CreateTarget {
  kind: Entity | "task";
  /** Values that the form starts with, for example the company of a new person. */
  defaults?: Record<string, unknown>;
}

interface UiState {
  palette: boolean;
  paletteQuery: string;
  create: CreateTarget | null;
  help: boolean;
}

let state: UiState = { palette: false, paletteQuery: "", create: null, help: false };
const listeners = new Set<() => void>();

function set(patch: Partial<UiState>): void {
  state = { ...state, ...patch };
  listeners.forEach((listener) => listener());
}

export function useUi<T>(select: (state: UiState) => T): T {
  return useSyncExternalStore(
    (onChange) => {
      listeners.add(onChange);
      return () => listeners.delete(onChange);
    },
    () => select(state),
  );
}

export const openPalette = (query = "") =>
  set({ palette: true, paletteQuery: query, create: null, help: false });
export const closePalette = () => set({ palette: false });
export const setPaletteQuery = (paletteQuery: string) => set({ paletteQuery });
export const openCreate = (kind: CreateTarget["kind"], defaults?: Record<string, unknown>) =>
  set({ create: { kind, defaults }, palette: false, help: false });
export const closeCreate = () => set({ create: null });
export const setHelp = (help: boolean) => set({ help, palette: false });
