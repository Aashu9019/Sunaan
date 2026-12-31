// Token from the server, attached to every API call so playback works even where
// cookies aren't sent (iPhone audio player, home-screen app).
let token = '';
try {
  token = localStorage.getItem('groove:t') || '';
} catch {}

export function setToken(t: string) {
  token = t || '';
  try {
    localStorage.setItem('groove:t', token);
  } catch {}
}

export const getToken = () => token;

// Where the music server is. Empty means "same address as this page" (local dev, Render). The copy on
// the portfolio is built with a list, best first (see scripts/portfolio.mjs), and remembers which one answered.
const SERVERS = (import.meta.env.VITE_SERVERS || '').split(',').filter(Boolean);
let base = SERVERS[SERVERS.length - 1] || '';
try {
  const saved = localStorage.getItem('groove:base');
  if (saved && SERVERS.includes(saved)) base = saved;
} catch {}

export const serverBase = () => base;

export async function pickServer() {
  for (const s of SERVERS) {
    const ok = await fetch(`${s}/api/health`, { signal: AbortSignal.timeout(6000) }).then((r) => r.ok, () => false);
    if (!ok) continue;
    base = s;
    try {
      localStorage.setItem('groove:base', s);
    } catch {}
    return;
  }
}

export const setBase = (b: string) => void (base = b);

export const api = (path: string) => `${base}${path}${token ? `${path.includes('?') ? '&' : '?'}t=${token}` : ''}`;

// Everything the app asks for goes through here. The desktop app swaps in its own version, which gets
// songs and search straight from YouTube and only needs the server for rooms and shared playlists.
type Backend = { call(path: string, init?: RequestInit): Promise<Response>; songUrl(id: string): string };
let backend: Backend = { call: (path, init) => fetch(api(path), init), songUrl: (id) => api(`/api/stream/${id}`) };
export const setBackend = (b: Backend) => void (backend = b);
export const call: Backend['call'] = (path, init) => backend.call(path, init);
export const songUrl: Backend['songUrl'] = (id) => backend.songUrl(id);
