import type { Track } from './types';

// YouTube Music's own search, suggestions and radio, asked straight from this device. No account, no server.
// Same file in web/src/lib and app/src/lib, apart from the import above.

const HOST = 'https://music.youtube.com/youtubei/v1/';
const SONGS_ONLY = 'EgWKAQIIAWoMEA4QChADEAQQCRAF';
const ID = /^[\w-]{11}$/;

// The desktop app sends these through its own process, because browsers may not ask YouTube directly.
let send = (url: string, init: RequestInit): Promise<Response> => fetch(url, init);
export const sendWith = (f: typeof send) => void (send = f);

type Json = any; // YouTube's answers are deep, undocumented and change shape, so everything below reads them with ?.

async function ask(path: string, body: object, ms = 12000): Promise<Json> {
  const now = new Date();
  const day = [now.getFullYear(), now.getMonth() + 1, now.getDate()].map((n) => String(n).padStart(2, '0')).join('');
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), ms);
  try {
    const r = await send(`${HOST}${path}?prettyPrint=false`, {
      method: 'POST',
      credentials: 'omit',
      headers: { 'content-type': 'application/json', origin: 'https://music.youtube.com' },
      body: JSON.stringify({ context: { client: { clientName: 'WEB_REMIX', clientVersion: `1.${day}.01.00`, hl: 'en' } }, ...body }),
      signal: ctl.signal,
    });
    if (!r.ok) throw new Error(`YouTube Music answered ${r.status}`);
    return await r.json();
  } finally {
    clearTimeout(timer);
  }
}

// Every object stored under this name, however deep.
function all(x: Json, name: string, out: Json[] = []): Json[] {
  if (Array.isArray(x)) x.forEach((v) => all(v, name, out));
  else if (x && typeof x === 'object') for (const k in x) k === name ? out.push(x[k]) : all(x[k], name, out);
  return out;
}

const seconds = (s?: string) => (s && /^\d+(:\d\d){1,2}$/.test(s) ? s.split(':').reduce((sum, p) => sum * 60 + Number(p), 0) : 0);
// Art links end in "=w60-h60-..." and can be resized by rewriting that part.
const sized = (url: string, px: number) => url.replace(/=w\d+-h\d+.*$/, `=w${px}-h${px}-l90-rj`);
const pageOf = (run: Json): string =>
  run?.navigationEndpoint?.browseEndpoint?.browseEndpointContextSupportedConfigs?.browseEndpointContextMusicConfig?.pageType ?? '';

// The line under a title is "Artist, Artist • Album • 3:45"; artists are the linked names.
function track(id: string | undefined, title: string | undefined, line: Json[], length: string | undefined, thumbs: Json): Track | null {
  const duration = seconds(length);
  if (!id || !ID.test(id) || !title || !duration) return null;
  const linked = line.filter((r) => /ARTIST|USER_CHANNEL/.test(pageOf(r))).map((r) => r.text);
  const plain = line.map((r) => r.text ?? '').join('').split(' • ').filter((p) => p && !/^(Song|Video)$/.test(p));
  const art: string = thumbs?.[0]?.url ?? '';
  return {
    id,
    title,
    artist: linked.join(', ') || plain[0] || '',
    duration,
    thumb: art ? sized(art, 120) : `https://i.ytimg.com/vi/${id}/mqdefault.jpg`,
    art: art ? sized(art, 544) : undefined,
  };
}

const found = (list: (Track | null)[]) => {
  const seen = new Set<string>();
  return list.filter((t): t is Track => Boolean(t && !seen.has(t.id) && seen.add(t.id)));
};

const cache = new Map<string, { at: number; items: Track[] }>();
async function cached(key: string, get: () => Promise<Track[]>) {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < 6 * 3600e3) return hit.items;
  const items = await get();
  if (items.length) cache.set(key, { at: Date.now(), items });
  if (cache.size > 60) cache.delete(cache.keys().next().value!);
  return items;
}

export const search = (q: string) =>
  cached(`s:${q.toLowerCase()}`, async () => {
    const page = await ask('search', { query: q, params: SONGS_ONLY });
    return found(
      all(page, 'musicResponsiveListItemRenderer').map((r) => {
        const [name, under] = (r.flexColumns ?? []).map((c: Json) => c.musicResponsiveListItemFlexColumnRenderer?.text?.runs ?? []);
        const id = r.playlistItemData?.videoId ?? name?.[0]?.navigationEndpoint?.watchEndpoint?.videoId;
        const line: Json[] = under ?? [];
        return track(id, name?.map((x: Json) => x.text).join(''), line, line.map((x) => x.text).reverse().find((x) => seconds(x)), r.thumbnail?.musicThumbnailRenderer?.thumbnail?.thumbnails);
      }),
    );
  });

// What YouTube Music would play after this song.
export const related = (id: string) =>
  cached(`r:${id}`, async () => {
    const page = await ask('next', { videoId: id, playlistId: `RDAMVM${id}`, isAudioOnly: true });
    return found(
      all(page, 'playlistPanelVideoRenderer').map((r) =>
        track(r.videoId, r.title?.runs?.[0]?.text, r.longBylineText?.runs ?? [], r.lengthText?.runs?.[0]?.text, r.thumbnail?.thumbnails),
      ),
    ).filter((t) => t.id !== id);
  });

export async function suggest(q: string): Promise<string[]> {
  const page = await ask('music/get_search_suggestions', { input: q }, 5000);
  return all(page, 'searchSuggestionRenderer')
    .map((s) => (s.suggestion?.runs ?? []).map((r: Json) => r.text).join(''))
    .filter(Boolean)
    .slice(0, 6);
}
