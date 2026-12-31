import { invoke, isTauri } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { getCurrentWindow, LogicalSize } from '@tauri-apps/api/window';
import { getToken, setBackend, setBase } from '../lib/auth';
import * as music from '../lib/music';
import { audio, dispatch, player } from '../lib/player';
import { createStore } from '../lib/store';

// Everything that talks to the Windows side. In a plain browser (npm run dev:desktop) it falls back to
// the local server, so the screens can be worked on without building the app.

const SERVER = 'https://groove-0flt.onrender.com'; // only for rooms and shared playlists
const native = isTauri();

const json = (x: unknown) => new Response(JSON.stringify(x), { headers: { 'content-type': 'application/json' } });

async function ask(url: string, init?: RequestInit) {
  const r = await invoke<{ status: number; body: string }>('call', { method: init?.method ?? 'GET', url, body: init?.body ?? null });
  return new Response(r.status === 204 ? null : r.body, { status: r.status });
}

export const web = (url: string) => (native ? ask(url) : fetch(url));

export async function start() {
  audio.crossOrigin = 'anonymous'; // lets the stage listen to the song
  if (!native) return;
  setBase(SERVER);
  music.sendWith(ask);
  const songs = await invoke<string>('songs_url');
  setBackend({
    songUrl: (id) => songs + id,
    async call(path, init) {
      const [name, query] = path.split('?');
      const q = new URLSearchParams(query);
      if (name === '/api/search') return json(await music.search(q.get('q') || ''));
      if (name === '/api/suggest') return json(await music.suggest(q.get('q') || ''));
      if (name.startsWith('/api/related/')) return json(await music.related(name.slice(13)));
      if (name === '/api/health') return new Response(null, { status: navigator.onLine ? 200 : 503 });
      if (name === '/api/prepare') {
        await invoke('prepare', { ids: (q.get('ids') || '').split(',') });
        return new Response(null, { status: 204 });
      }
      const url = `${SERVER}${path}${path.includes('?') ? '&' : '?'}t=${getToken()}`;
      // The server naps when nobody uses it and needs most of a minute to wake.
      for (let tries = 0; ; tries++) {
        try {
          return await ask(url, init);
        } catch (e) {
          if (tries === 3) throw e;
        }
      }
    },
  });

  void listen<string>('tray', (e) => dispatch({ type: e.payload === 'next' ? 'next' : player.get().playing ? 'pause' : 'play' }));
  void listen<boolean>('visible', (e) => shell.set({ shown: e.payload }));

  let last = '';
  player.subscribe(() => {
    const { queue, index, playing } = player.get();
    const t = queue[index];
    const title = t ? `${t.title} · ${t.artist}`.slice(0, 120) : '';
    if (last === title + playing) return;
    last = title + playing;
    void invoke('now_playing', { title, playing });
  });
  if (isMini()) void resize(1240, 780); // closed while small
}

// ---------- window ----------

// Small window, small player: no separate mode to get stuck in.
const isMini = () => innerWidth < 560 || innerHeight < 300;
export const shell = createStore({ shown: true, awake: !document.hidden, mini: isMini() });
const awake = () => shell.set({ awake: shell.get().shown && !document.hidden });
document.addEventListener('visibilitychange', awake);
shell.subscribe(awake);
addEventListener('resize', () => shell.set({ mini: isMini() }));

const win = () => (native ? getCurrentWindow() : null);
export const minimize = () => win()?.minimize();
export const maximize = () => win()?.toggleMaximize();
export const close = () => {
  shell.set({ shown: false });
  void win()?.hide();
};
const resize = (w: number, h: number) => win()?.setSize(new LogicalSize(w, h));

let before = { w: 1240, h: 780, max: false };
export async function toggleMini() {
  const w = win();
  if (!w) return;
  if (shell.get().mini) {
    await w.setAlwaysOnTop(false);
    await resize(before.w, before.h);
    if (before.max) await w.toggleMaximize();
    return;
  }
  before = { w: innerWidth, h: innerHeight, max: await w.isMaximized() };
  if (before.max) {
    await w.toggleMaximize();
    before = { ...before, w: 1240, h: 780 };
  }
  await resize(380, 128);
  await w.setAlwaysOnTop(true);
}
