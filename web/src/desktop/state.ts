import { flushSync } from 'react-dom';
import { call } from '../lib/auth';
import type { Playlist, Track } from '../lib/db';
import { audio, dispatch, player } from '../lib/player';
import { createStore } from '../lib/store';
import { toast } from '../lib/ui';

export type Page = 'home' | 'search' | 'liked' | 'downloads' | 'room' | 'playlist' | 'group';
export type Menu = { x: number; y: number; track: Track; playlist?: Playlist; index?: number };

export const view = createStore({
  page: 'home' as Page,
  id: '',
  stage: false,
  lyrics: localStorage.getItem('sunaan:lyrics') !== 'off',
  queue: false,
  palette: false,
  menu: null as Menu | null,
  calm: localStorage.getItem('sunaan:calm') === 'on' || matchMedia('(prefers-reduced-motion: reduce)').matches,
});

// Lets the cover fly between the dock and the stage, and pages melt into each other.
export function glide(patch: Partial<ReturnType<typeof view.get>>) {
  const go = () => flushSync(() => view.set(patch));
  if (view.get().calm || !document.startViewTransition) return go();
  document.startViewTransition(go);
}
export const open = (page: Page, id = '') => {
  if (view.get().page === page && view.get().id === id && !view.get().stage) return;
  glide({ page, id, stage: false });
};
export const toggleLyrics = () => {
  const on = !view.get().lyrics;
  localStorage.setItem('sunaan:lyrics', on ? 'on' : 'off');
  view.set({ lyrics: on });
};
export const toggleCalm = () => {
  const on = !view.get().calm;
  localStorage.setItem('sunaan:calm', on ? 'on' : 'off');
  view.set({ calm: on });
};

export const useTrack = () => player.pick((p) => p.queue[p.index]) as Track | undefined;
export const toggle = () => dispatch({ type: player.get().playing ? 'pause' : 'play' });
export const play = (queue: Track[], index = 0) => queue.length && dispatch({ type: 'setQueue', queue, index });

export function playNext(t: Track) {
  const { queue, index } = player.get();
  if (!queue.length) return play([t]);
  if (queue[index].id === t.id) return;
  const rest = queue.filter((x, i) => i <= index || x.id !== t.id);
  dispatch({ type: 'reorder', queue: [...rest.slice(0, index + 1), t, ...rest.slice(index + 1)] });
  toast('Plays next');
}

export async function radio(t: Track) {
  try {
    const r = await call(`/api/related/${t.id}`);
    if (!r.ok) throw new Error();
    play([t, ...(await r.json())]);
  } catch {
    toast("Couldn't start radio");
  }
}

// ---------- volume ----------

export const vol = createStore({ level: Number(localStorage.getItem('sunaan:volume') ?? 0.8), muted: false });
// Loudness is felt on a curve, so the middle of the control sounds like half.
const apply = () => (audio.volume = vol.get().muted ? 0 : vol.get().level ** 1.8);
apply();
export function setLevel(level: number) {
  level = Math.max(0, Math.min(1, level));
  vol.set({ level, muted: false });
  localStorage.setItem('sunaan:volume', String(level));
  apply();
}
export const mute = () => {
  vol.set({ muted: !vol.get().muted });
  apply();
};

// ---------- artwork ----------

// Ask Google for the size actually shown, instead of shrinking a big one in memory.
export const cover = (t: Track, px: number) => {
  const src = t.art ?? t.thumb;
  const real = Math.ceil((px * Math.min(2, devicePixelRatio)) / 60) * 60;
  return src.includes('googleusercontent') ? src.replace(/=w\d+-h\d+.*$/, `=w${real}-h${real}-l90-rj`) : src;
};

export type Rgb = [number, number, number];
const known = new Map<string, Rgb[]>();
const plain: Rgb[] = [[255, 181, 71], [190, 80, 60], [70, 50, 120], [20, 18, 30]];

/** Four colours that stand apart from each other, the strongest first. */
export async function colours(t: Track): Promise<Rgb[]> {
  const hit = known.get(t.id);
  if (hit) return hit;
  try {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.src = cover(t, 60) + (cover(t, 60).includes('?') ? '&' : '?') + 'c';
    await img.decode();
    const c = document.createElement('canvas');
    c.width = c.height = 16;
    const g = c.getContext('2d', { willReadFrequently: true })!;
    g.drawImage(img, 0, 0, 16, 16);
    const d = g.getImageData(0, 0, 16, 16).data;
    const px = Array.from({ length: 256 }, (_, i): Rgb => [d[i * 4], d[i * 4 + 1], d[i * 4 + 2]]);
    const lively = (p: Rgb) => (Math.max(...p) - Math.min(...p)) * 1.6 + Math.max(...p) * 0.4;
    const picked = [px.reduce((a, b) => (lively(b) > lively(a) ? b : a))];
    const gap = (a: Rgb, b: Rgb) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
    while (picked.length < 4) {
      const far = (p: Rgb) => Math.min(...picked.map((q) => gap(p, q)));
      picked.push(px.reduce((a, b) => (far(b) > far(a) ? b : a)));
    }
    if (known.size > 200) known.clear();
    known.set(t.id, picked);
    return picked;
  } catch {
    return plain;
  }
}

/** The same colour, light enough to read on black. */
export const bright = (c: Rgb): Rgb => {
  const lift = Math.max(0, 200 - Math.max(...c));
  return c.map((v) => Math.min(255, Math.round(v + lift))) as Rgb;
};

// ---------- lyrics ----------

export type Line = { at: number; text: string };
export type Lyrics = { synced: boolean; lines: Line[] };

export function readLyrics(r: { syncedLyrics?: string | null; plainLyrics?: string | null } | undefined): Lyrics | null {
  if (r?.syncedLyrics) {
    const lines = r.syncedLyrics.split('\n').flatMap((row) => {
      const stamps = [...row.matchAll(/\[(\d+):(\d+(?:\.\d+)?)\]/g)];
      const text = row.replace(/\[[^\]]*\]/g, '').trim();
      return stamps.map((m) => ({ at: Number(m[1]) * 60 + Number(m[2]), text }));
    });
    if (lines.length) return { synced: true, lines: lines.sort((a, b) => a.at - b.at) };
  }
  if (r?.plainLyrics) return { synced: false, lines: r.plainLyrics.split('\n').map((text) => ({ at: 0, text })) };
  return null;
}
