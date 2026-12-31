import { useSyncExternalStore } from 'react';

export function createStore<T extends object>(initial: T) {
  let state = initial;
  const subs = new Set<() => void>();
  const get = () => state;
  const set = (patch: Partial<T>) => {
    if ((Object.keys(patch) as (keyof T)[]).every((k) => Object.is(state[k], patch[k]))) return;
    state = { ...state, ...patch };
    subs.forEach((f) => f());
  };
  const subscribe = (f: () => void) => {
    subs.add(f);
    return () => void subs.delete(f);
  };
  const use = () => useSyncExternalStore(subscribe, get);
  // Re-renders only when the picked value changes. The player store changes twice a second while
  // music plays, so anything on screen in bulk must use this. Pick primitives or existing objects.
  const pick = <V,>(f: (s: T) => V) => useSyncExternalStore(subscribe, () => f(state));
  return { get, set, subscribe, use, pick };
}
