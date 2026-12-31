import express from 'express';
import crypto from 'node:crypto';
import { createServer } from 'node:http';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { Server } from 'socket.io';
import bundledYtdlp from 'youtube-dl-exec';
import pg from 'pg';
import { Innertube } from 'youtubei.js';

const PORT = Number(process.env.PORT) || 4747;
const GROUP_KEY = process.env.GROUP_KEY || '';
// On the VPS yt-dlp is installed (and updated daily) outside node_modules; see deploy/.
const youtubedl = process.env.YTDLP_PATH ? bundledYtdlp.create(process.env.YTDLP_PATH) : bundledYtdlp;
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ID_RE = /^[\w-]{11}$/;

// A proof-of-origin token helper (deploy/compose.yml) lets songs load without any YouTube account.
// With it, cookies are only a fallback, so they are rarely used and rarely rotated.
const POT_URL = process.env.POT_URL || '';
const clientArgs = (clients) => [`youtube:player_client=${clients}`, ...(POT_URL ? [`youtubepot-bgutilhttp:base_url=${POT_URL}`] : [])];

// Render's IPs often get YouTube's "confirm you're not a bot" wall; exported cookies fix it.
// Several player clients: when YouTube challenges one (common on cloud IPs), yt-dlp falls back to the next.
const ytOpts = {
  extractorArgs: clientArgs(process.env.YTDLP_CLIENTS || 'default,tv,web_safari'),
  // Newer YouTube player JS must be solved to unlock full audio formats; node is already here.
  jsRuntimes: `node:${process.execPath}`,
};
// Cookies come from YTDLP_COOKIES (Render) or a cookies.txt dropped in the project root (PC).
const cookieFile = path.join(__dirname, '..', 'cookies.txt');
// Accepts a real cookies.txt, one whose tabs/newlines got flattened to spaces by a web form,
// or a raw "name=value; name2=value2" Cookie header copied from DevTools. Always writes Netscape format.
function toNetscape(raw) {
  const text = raw.replace(/\r/g, '').trim();
  const rows = [];
  if (/\t/.test(text) && /\n/.test(text)) {
    for (const line of text.split('\n')) {
      const f = line.split('\t');
      if (f.length >= 7 && (!line.startsWith('#') || line.startsWith('#HttpOnly_'))) rows.push(f.slice(0, 7));
    }
  } else if (/\s(TRUE|FALSE)\s+\S+\s+(TRUE|FALSE)\s+\d+\s/.test(text)) {
    const re = /(#HttpOnly_)?(\.?[\w.-]+\.\w+)\s+(TRUE|FALSE)\s+(\S+)\s+(TRUE|FALSE)\s+(\d+)\s+(\S+)\s+(\S+)/g;
    for (const m of text.matchAll(re)) rows.push([(m[1] || '') + m[2], m[3], m[4], m[5], m[6], m[7], m[8]]);
  } else {
    const exp = String(Math.floor(Date.now() / 1000) + 31536000);
    for (const part of text.replace(/^cookie:\s*/i, '').split(/;\s*/)) {
      const i = part.indexOf('=');
      if (i > 0) rows.push(['.youtube.com', 'TRUE', '/', 'TRUE', exp, part.slice(0, i).trim(), part.slice(i + 1).trim()]);
    }
  }
  return rows;
}
let cookieInfo = { source: 'none', count: 0, signedIn: false };
if (process.env.YTDLP_COOKIES) {
  const rows = toNetscape(process.env.YTDLP_COOKIES);
  const file = path.join(os.tmpdir(), 'yt-cookies.txt');
  fs.writeFileSync(file, '# Netscape HTTP Cookie File\n' + rows.map((r) => r.join('\t')).join('\n') + '\n');
  ytOpts.cookies = file;
  const names = rows.map((r) => r[5]);
  cookieInfo = { source: 'env', count: rows.length, signedIn: names.some((n) => /SAPISID|__Secure-3PSID$/.test(n)) };
  console.log('YouTube cookies:', cookieInfo);
} else if (fs.existsSync(cookieFile)) {
  ytOpts.cookies = cookieFile;
  console.log('using cookies.txt for YouTube');
}

const app = express();
app.use(express.json({ limit: '1mb' }));

// one line per API call: helps debug phones we can't attach a console to
app.use('/api', (req, res, next) => {
  const t = Date.now();
  res.on('finish', () => {
    const ua = /iPhone|iPad|Android|Windows|Mac/.exec(req.headers['user-agent'] || '')?.[0] || '?';
    console.log(`${res.statusCode} ${req.method} ${req.originalUrl.slice(0, 80)} ${req.headers.range || ''} ${Date.now() - t}ms ${ua}`);
  });
  next();
});
// The website lives on another origin (the portfolio). It sends the token in the URL, never cookies.
const WEB_ORIGINS = (process.env.WEB_ORIGINS || 'https://aashutoshbhattarai.com.np').split(',').map((s) => s.trim());
app.use('/api', (req, res, next) => {
  if (WEB_ORIGINS.includes(req.headers.origin)) {
    res.setHeader('access-control-allow-origin', req.headers.origin);
    res.setHeader('vary', 'origin');
    if (req.method === 'OPTIONS') {
      res.setHeader('access-control-allow-methods', 'GET, POST, PUT, DELETE');
      res.setHeader('access-control-allow-headers', 'content-type, range');
      res.setHeader('access-control-max-age', '86400');
      return res.sendStatus(204);
    }
  }
  next();
});
const http = createServer(app);
const io = new Server(http, { cors: { origin: true } });

// ---------- Group key (keeps the server private to your people) ----------

// iOS's media player and home-screen apps don't reliably send cookies, so the app also carries
// a token derived from the key and puts it on URLs (?t=) and the socket handshake.
const TOKEN = GROUP_KEY ? crypto.createHash('sha256').update(`groove:${GROUP_KEY}`).digest('hex').slice(0, 24) : '';
const cookieKey = (header = '') => decodeURIComponent(/(?:^|;\s*)gk=([^;]*)/.exec(header)?.[1] || '');
const allowed = (cookie, token) => !GROUP_KEY || cookieKey(cookie) === GROUP_KEY || token === TOKEN;

// Wrong keys are limited per address, because the page is public now.
const misses = new Map(); // ip -> { n, at }
app.post('/api/unlock', (req, res) => {
  const ip = req.headers['cf-connecting-ip'] || req.socket.remoteAddress;
  const m = misses.get(ip);
  if (m && Date.now() - m.at > 15 * 60e3) misses.delete(ip);
  else if (m?.n >= 10) return res.sendStatus(429);
  // phones auto-capitalise and add spaces; compare loosely
  const norm = (s) => String(s || '').trim().toLowerCase();
  if (GROUP_KEY && norm(req.body?.key) !== norm(GROUP_KEY)) {
    if (misses.size > 5000) misses.clear();
    misses.set(ip, { n: (misses.get(ip)?.n || 0) + 1, at: Date.now() });
    return res.sendStatus(401);
  }
  res.setHeader('set-cookie', `gk=${encodeURIComponent(GROUP_KEY)}; Path=/; Max-Age=31536000; HttpOnly; SameSite=Lax${req.secure || req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : ''}`);
  res.json({ token: TOKEN });
});

app.get('/api/health', (_req, res) => res.send('ok'));
// Cookie diagnostics without exposing any values: how many were read and whether they look signed in.
app.get('/api/cookies', (_req, res) => res.json({ ...cookieInfo, pot: Boolean(POT_URL), cached: cache.size, pausedUntil: pausedUntil > Date.now() ? new Date(pausedUntil).toISOString() : null }));

// ---------- Where is the music server right now? ----------
// The PC's tunnel link changes on restart. The PC reports its link here (on Render, kept in Neon),
// and the APK / browsers look it up: GET /api/where, or open /go to be redirected.
let where = process.env.PUBLIC_URL || '';
async function loadWhere() {
  // Render-only: this server is the music server, so old tunnel links are ignored. Render sets this variable.
  if (process.env.RENDER_EXTERNAL_URL) return process.env.RENDER_EXTERNAL_URL;
  if (!pool) return where;
  const { rows } = await pool.query("select value from kv where key = 'tunnel'").catch(() => ({ rows: [] }));
  return rows[0]?.value || where;
}
app.get('/api/where', async (_req, res) => res.json({ url: await loadWhere() }));
// /go and /go/<path>, e.g. /go/sunaan.apk
app.get(/^\/go(\/.*)?$/, async (req, res) => {
  const url = await loadWhere();
  url ? res.redirect(302, url + (req.params[0] || '')) : res.status(503).send('Music server is offline');
});

// The Android app, served from the PC (downloads/Sunaan.apk, not in git).
const apk = path.join(__dirname, '..', 'downloads', 'Sunaan.apk');
app.get('/sunaan.apk', (_req, res) =>
  fs.existsSync(apk) ? res.download(apk, 'Sunaan.apk') : res.status(404).send('APK not built yet'),
);
app.post('/api/where', async (req, res) => {
  if (!GROUP_KEY || req.headers['x-group-key'] !== GROUP_KEY) return res.sendStatus(401);
  const url = String(req.body?.url || '');
  if (!/^https:\/\/[\w.-]+$/.test(url)) return res.sendStatus(400);
  where = url;
  await pool?.query("insert into kv (key, value) values ('tunnel', $1) on conflict (key) do update set value = $1", [url]);
  res.sendStatus(204);
});
app.use('/api', (req, res, next) => (allowed(req.headers.cookie, req.query.t || req.headers['x-groove-token']) ? next() : res.sendStatus(401)));
app.get('/api/me', (_req, res) => res.json({ ok: true, db: Boolean(pool), token: TOKEN }));
io.use((socket, next) => (allowed(socket.handshake.headers.cookie, socket.handshake.auth?.t) ? next() : next(new Error('locked'))));

// ---------- Neon: playlists shared with the group ----------

const pool = process.env.DATABASE_URL
  ? new pg.Pool({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false }, max: 3 })
  : null;

await pool?.query(`
  create table if not exists shared_playlists (
    id uuid primary key,
    name text not null,
    owner text not null,
    tracks jsonb not null,
    updated_at timestamptz not null default now()
  )`);
await pool?.query('create table if not exists kv (key text primary key, value text not null)');

// YouTube rotates cookies as they are used; yt-dlp writes the fresh ones back to the cookie file.
// Render wipes that file on restart, so the fresh copy is kept in Neon and used on boot,
// unless YTDLP_COOKIES itself was changed since (then the new paste wins).
const kvSet = (key, value) => pool?.query('insert into kv (key, value) values ($1, $2) on conflict (key) do update set value = $2', [key, value]).catch(() => {});
const envHash = process.env.YTDLP_COOKIES ? crypto.createHash('sha256').update(process.env.YTDLP_COOKIES).digest('hex') : '';
let lastSaved = '';
if (pool && envHash && ytOpts.cookies) {
  const { rows } = await pool.query("select key, value from kv where key in ('yt_cookies', 'yt_cookies_src')").catch(() => ({ rows: [] }));
  const saved = Object.fromEntries(rows.map((r) => [r.key, r.value]));
  if (saved.yt_cookies_src === envHash && saved.yt_cookies) {
    fs.writeFileSync(ytOpts.cookies, saved.yt_cookies);
    lastSaved = saved.yt_cookies;
    cookieInfo.source = 'saved';
  } else await kvSet('yt_cookies_src', envHash);
}
async function saveCookies() {
  if (!pool || !envHash || !ytOpts.cookies) return;
  const text = fs.readFileSync(ytOpts.cookies, 'utf8');
  if (text === lastSaved || !text.includes('	')) return;
  lastSaved = text;
  await kvSet('yt_cookies', text);
}
// Use the session every few hours even when nobody listens, so it stays fresh and gets rotated.
// Goes through the queue: two yt-dlp runs at once would overwrite each other's cookie file.
if (ytOpts.cookies) setInterval(() => resolveUrl('jNQXAC9IVRw', false).catch(() => {}), 4 * 3600e3);

const needDb = (req, res, next) => (pool ? next() : req.method === 'GET' ? res.json([]) : res.status(503).json({ error: 'DATABASE_URL not set' }));

app.get('/api/group/playlists', needDb, async (_req, res) => {
  const { rows } = await pool.query('select id, name, owner, tracks, updated_at from shared_playlists order by updated_at desc');
  res.json(rows);
});

app.put('/api/group/playlists/:id', needDb, async (req, res) => {
  const { id } = req.params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) return res.sendStatus(400);
  const name = String(req.body?.name || 'Playlist').slice(0, 100);
  const owner = String(req.body?.owner || 'Someone').slice(0, 24);
  const tracks = cleanQueue(req.body?.tracks);
  await pool.query(
    `insert into shared_playlists (id, name, owner, tracks) values ($1, $2, $3, $4)
     on conflict (id) do update set name = $2, owner = $3, tracks = $4, updated_at = now()`,
    [id, name, owner, JSON.stringify(tracks)],
  );
  res.sendStatus(204);
});

app.delete('/api/group/playlists/:id', needDb, async (req, res) => {
  await pool.query('delete from shared_playlists where id = $1', [req.params.id]).catch(() => {});
  res.sendStatus(204);
});

// ---------- YouTube ----------

const searchCache = new Map(); // query -> { at, items }
const urlCache = new Map(); // videoId -> { at, p: Promise<string> }

const thumb = (id) => `https://i.ytimg.com/vi/${id}/mqdefault.jpg`;

// "Artist - Song (Official Video) [4K]" -> { artist: "Artist", title: "Song" }
const NOISE = /\s*[([][^)\]]*(official|video|audio|lyric|visuali[sz]er|music|hd|4k|mv|full song|explicit)[^)\]]*[)\]]/gi;
function tidy(rawTitle, channel) {
  let title = String(rawTitle || '').replace(NOISE, '').replace(/\s*\|.*$/, '').trim();
  let artist = String(channel || '').replace(/\s*-\s*Topic$|VEVO$|\s+Official$/i, '').trim();
  const dash = title.match(/^(.+?)\s+[-–]\s+(.+)$/);
  if (dash) [, artist, title] = dash;
  return { title: title || rawTitle, artist };
}

// YouTube Music search: ~0.5s, songs only, real artist names and square album art.
let ytm = null;
const music = () => (ytm ??= Innertube.create({ retrieve_player: false }).catch((e) => ((ytm = null), Promise.reject(e))));

// lh3 art URLs end in "=w60-h60-..." and can be resized by rewriting that suffix
const sized = (url, px) => url.replace(/=w\d+-h\d+.*$/, `=w${px}-h${px}-l90-rj`);

async function musicSearch(q) {
  const r = await (await music()).music.search(q, { type: 'song' });
  const songs = r.contents?.[0]?.contents ?? [];
  return songs
    .filter((s) => s.id && ID_RE.test(s.id) && s.duration?.seconds)
    .map((s) => {
      const t = s.thumbnails?.[0]?.url || '';
      return {
        id: s.id,
        title: s.title,
        artist: (s.artists ?? []).map((a) => a.name).join(', ') || s.author?.name || '',
        duration: s.duration.seconds,
        thumb: t ? sized(t, 120) : thumb(s.id),
        art: t ? sized(t, 544) : undefined,
      };
    });
}

// Songs YouTube Music would play after this one ("radio"), used for autoplay.
const relatedCache = new Map();
async function related(id) {
  const hit = relatedCache.get(id);
  if (hit && Date.now() - hit.at < 6 * 3600e3) return hit.items;
  const up = await (await music()).music.getUpNext(id, true);
  const items = (up.contents ?? [])
    .filter((v) => v.video_id && ID_RE.test(v.video_id) && v.video_id !== id && v.duration?.seconds)
    .map((v) => {
      const t = v.thumbnail?.[0]?.url || '';
      return {
        id: v.video_id,
        title: v.title?.toString() || '',
        artist: (v.artists ?? []).map((a) => a.name).join(', ') || v.author || '',
        duration: v.duration.seconds,
        thumb: t ? sized(t, 120) : thumb(v.video_id),
        art: t ? sized(t, 544) : undefined,
      };
    });
  relatedCache.set(id, { at: Date.now(), items });
  return items;
}

app.get('/api/related/:id', async (req, res) => {
  if (!ID_RE.test(req.params.id)) return res.sendStatus(400);
  try {
    res.json(await related(req.params.id));
  } catch (e) {
    console.error('related failed:', e.message);
    res.json([]);
  }
});

app.get('/api/suggest', async (req, res) => {
  const q = String(req.query.q || '').trim().slice(0, 100);
  if (!q) return res.json([]);
  try {
    const sections = await (await music()).music.getSearchSuggestions(q);
    const out = sections
      .flatMap((s) => s.contents ?? [])
      .map((c) => c.suggestion?.text)
      .filter(Boolean)
      .slice(0, 6);
    res.json(out);
  } catch {
    res.json([]);
  }
});

app.get('/api/search', async (req, res) => {
  const q = String(req.query.q || '').trim().slice(0, 200);
  if (!q) return res.json([]);
  const hit = searchCache.get(q.toLowerCase());
  if (hit && Date.now() - hit.at < 6 * 3600e3) return res.json(hit.items);
  try {
    const items = await musicSearch(q);
    if (items.length) {
      searchCache.set(q.toLowerCase(), { at: Date.now(), items });
      return res.json(items);
    }
  } catch (e) {
    console.error('music search failed, falling back to yt-dlp:', e.message);
  }
  try {
    const r = await youtubedl(`ytsearch25:${q}`, {
      dumpSingleJson: true,
      flatPlaylist: true,
      skipDownload: true,
      noWarnings: true,
      ...ytOpts,
    });
    const items = (r.entries || [])
      .filter((e) => e.id && ID_RE.test(e.id) && e.duration && e.duration < 1800 && e.live_status !== 'is_live')
      .map((e) => ({
        id: e.id,
        ...tidy(e.title, e.channel || e.uploader),
        duration: Math.round(e.duration),
        thumb: thumb(e.id),
      }));
    searchCache.set(q.toLowerCase(), { at: Date.now(), items });
    res.json(items);
  } catch (e) {
    console.error('search failed:', e.stderr || e.message);
    res.status(502).json({ error: 'search failed' });
  }
});

// Direct googlevideo URLs expire after ~6h and are tied to this server's IP,
// so we resolve once, cache, and proxy the bytes (with Range support for seeking).
async function viaYtdlp(id, clients) {
  const url = await ytdlpUrl(id, clients);
  // Only after a success. When YouTube drops a session yt-dlp writes back a signed-out jar, and
  // saving that replaced the good copy, so every restart began with dead cookies.
  saveCookies().catch(() => {});
  return url;
}

async function ytdlpUrl(id, clients, useCookies = true) {
  const job = youtubedl.exec(`https://www.youtube.com/watch?v=${id}`, {
    getUrl: true,
    format: 'bestaudio[ext=m4a]/bestaudio',
    noPlaylist: true,
    noWarnings: true,
    ...ytOpts,
    ...(!ytOpts.cookies && fs.existsSync(cookieFile) ? { cookies: cookieFile } : {}),
    ...(clients ? { extractorArgs: clientArgs(clients) } : {}),
    ...(useCookies ? {} : { cookies: undefined }),
  });
  // Unlocking is heavy. Let songs that are playing right now go first, or they stutter.
  try {
    os.setPriority(job.pid, os.constants.priority.PRIORITY_LOW);
  } catch {}
  const { stdout } = await job;
  return String(stdout).trim().split('\n')[0];
}

// The quick way: ask YouTube the way its Vision Pro app does. No account, no yt-dlp, a fraction of a
// second instead of ~30. Same request as the Android and desktop apps make. YouTube may refuse it
// from a cloud address, so after three refusals in a row leave it alone for ten minutes.
const VISION = {
  client: {
    clientName: 'VISIONOS', clientVersion: '1.04', clientScreen: 'WATCH', platform: 'MOBILE',
    deviceMake: 'Apple', deviceModel: 'RealityDevice17,1', osName: 'visionOS', osVersion: '26.6.0.23O770',
    hl: 'en', gl: 'US', utcOffsetMinutes: 0,
  },
  request: { internalExperimentFlags: [], useSsl: true },
  user: { lockedSafetyMode: false },
};
const askVision = async (url, body) => {
  const r = await fetch(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'user-agent': 'com.google.visionos.youtube/1.04(RealityDevice17,1; U; CPU visionOS 26_6_0 like Mac OS X; US)',
      'x-goog-api-format-version': '2',
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(8000),
  });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
};
let visitor = '';
let quickMisses = 0;
let quickOffUntil = 0;

async function quickUrl(id) {
  if (Date.now() < quickOffUntil) throw new Error('quick way is resting');
  const began = Date.now();
  try {
    visitor ||= (await askVision('https://www.youtube.com/youtubei/v1/visitor_id?prettyPrint=false', { context: VISION })).responseContext?.visitorData || '';
    const cpn = crypto.randomBytes(12).toString('base64url');
    const p = await askVision(`https://youtubei.googleapis.com/youtubei/v1/player?prettyPrint=false&t=${crypto.randomBytes(9).toString('base64url')}&id=${id}`, {
      context: { ...VISION, client: { ...VISION.client, visitorData: visitor } },
      videoId: id, cpn, contentCheckOk: true, racyCheckOk: true,
    });
    if (p.playabilityStatus?.status !== 'OK') throw new Error(p.playabilityStatus?.reason || 'refused');
    const best = (p.streamingData?.adaptiveFormats || [])
      .filter((f) => f.url && f.mimeType?.startsWith('audio/mp4') && (!f.audioTrack || f.audioTrack.audioIsDefault))
      .sort((a, b) => b.bitrate - a.bitrate)[0];
    if (!best) throw new Error('no audio');
    const url = `${best.url}&cpn=${cpn}`;
    const probe = await fetch(url, { headers: { range: 'bytes=1048576-1048577' }, signal: AbortSignal.timeout(8000) });
    if (!probe.ok && probe.status !== 416) throw new Error(`song HTTP ${probe.status}`);
    quickMisses = 0;
    cookieInfo.quick = `ok ${Date.now() - began}ms`;
    return url;
  } catch (e) {
    visitor = '';
    cookieInfo.quick = `failed: ${String(e.message).slice(0, 80)}`;
    if (++quickMisses >= 3) {
      quickMisses = 0;
      quickOffUntil = Date.now() + 10 * 60e3;
    }
    throw e;
  }
}
// So /api/cookies says whether the quick way works from wherever this runs.
setTimeout(() => quickUrl('dQw4w9WgXcQ').catch(() => {}), 3000).unref();

// YouTube Music / iOS client URLs only serve the first ~1MB without a PO token, so yt-dlp
// is the one method that returns full songs. Kept as a list so more can be added.
// Each YouTube client is challenged differently, especially on cloud IPs, so try a few in turn.
const METHODS = [
  ...(POT_URL ? [['no account', (id) => ytdlpUrl(id, 'default,mweb', false)]] : []),
  ['yt-dlp', (id) => viaYtdlp(id)],
  ...['web', 'mweb', 'web_creator', 'tv_simply', 'web_embedded'].map((c) => [`yt-dlp ${c}`, (id) => viaYtdlp(id, c)]),
];

// When YouTube blocks this server, asking again and again makes the block last longer. After three
// songs in a row fail with the bot check, stop asking for ten minutes. Cached songs still play.
let blocked = 0;
let pausedUntil = 0;

async function findUrl(id) {
  if (Date.now() < pausedUntil) throw new Error('YouTube is blocking the server, paused for a few minutes');
  const errors = [];
  for (const [name, get] of METHODS) {
    try {
      const url = await get(id);
      const probe = await fetch(url, { headers: { range: 'bytes=1048576-1048577' } });
      if (probe.ok || probe.status === 416) {
        cookieInfo.lastOk = new Date().toISOString();
        blocked = 0;
        return url; // 416 = song under 1MB
      }
      errors.push(`${name}: HTTP ${probe.status}`);
    } catch (e) {
      errors.push(`${name}: ${String(e.stderr || e.message).split('\n').filter(Boolean).pop()?.slice(0, 160)}`);
    }
  }
  if (errors.some((e) => /not a bot|HTTP 429|Too Many Requests/i.test(e)) && ++blocked >= 3) {
    blocked = 0;
    pausedUntil = Date.now() + 10 * 60e3;
    console.error('YouTube bot check on 3 songs in a row, pausing 10 minutes');
  }
  throw new Error(errors.join(' | '));
}

// yt-dlp needs ~30s of CPU per song on Render's free plan and a lot of memory, so run one at a
// time. Songs someone is waiting on jump the line; prefetches for upcoming songs wait behind them.
const jobs = [];
let busy = false;
function pump() {
  if (busy || !jobs.length) return;
  const job = jobs.shift();
  busy = true;
  findUrl(job.id)
    .then(job.resolve, job.reject)
    .finally(() => {
      busy = false;
      pump();
    });
}

function resolveUrl(id, urgent = true) {
  const c = urlCache.get(id);
  if (c && Date.now() - c.at < 3 * 3600e3) {
    // Someone is now waiting for a song that was only prefetched: move it to the front.
    const i = urgent ? jobs.findIndex((j) => j.id === id) : -1;
    if (i > 0) jobs.unshift(...jobs.splice(i, 1));
    return c.p;
  }
  const slow = () =>
    new Promise((resolve, reject) => {
      const job = { id, resolve, reject };
      urgent ? jobs.unshift(job) : jobs.push(job);
      pump();
    });
  const p = quickUrl(id).catch(slow);
  urlCache.set(id, { at: Date.now(), p });
  p.catch(() => urlCache.delete(id));
  return p;
}

// Warm up songs that will play soon (next in queue), so pressing next starts at once.
app.get('/api/prepare', (req, res) => {
  const ids = String(req.query.ids || '').split(',').filter((x) => /^[\w-]{11}$/.test(x)).slice(0, 3);
  ids.filter((id) => !cache.has(id)).forEach((id) => resolveUrl(id, false).then(() => keep(id)).catch(() => {}));
  res.sendStatus(204);
});

// googlevideo throttles large single requests to roughly realtime, so never ask for more than CHUNK at once.
// Ranges past the end of the file get 403 from googlevideo, so clamp to the known size.
const CHUNK = 2 * 1024 * 1024;
const sizes = new Map(); // id -> total bytes, learned from content-range

const totalOf = (up) => Number(/\/(\d+)$/.exec(up.headers.get('content-range') || '')?.[1]) || 0;

async function upstream(id, start, end) {
  if (!sizes.has(id)) {
    const probe = await fetch(await resolveUrl(id), { headers: { range: 'bytes=0-0' } });
    if (probe.ok) sizes.set(id, totalOf(probe));
    await probe.arrayBuffer().catch(() => {});
  }
  const total = sizes.get(id);
  if (total) end = Math.min(end, total - 1);
  const range = `bytes=${start}-${end}`;
  const get = async () => fetch(await resolveUrl(id), { headers: { range }, signal: AbortSignal.timeout(30000) });
  let up = await get();
  if (up.status === 403 || up.status === 410) {
    urlCache.delete(id);
    up = await get();
  }
  if (!up.ok) throw new Error(`upstream ${up.status}`);
  if (totalOf(up)) sizes.set(id, totalOf(up));
  return up;
}

// ---------- Songs kept on disk ----------
// Set CACHE_DIR to keep played songs, so each one is asked from YouTube once and replays start at
// once. Oldest-played songs go first when CACHE_MB is full. Off on Render, whose disk is wiped.
const CACHE_DIR = process.env.CACHE_DIR ? path.resolve(process.env.CACHE_DIR) : '';
const CACHE_MB = Number(process.env.CACHE_MB) || 8000;
const cache = new Map(); // id -> { bytes, at }
const filling = new Set();
const cachePath = (id) => path.join(CACHE_DIR, `${id}.audio`);
if (CACHE_DIR) {
  fs.mkdirSync(CACHE_DIR, { recursive: true });
  for (const f of fs.readdirSync(CACHE_DIR)) {
    const id = f.slice(0, 11);
    const st = fs.statSync(path.join(CACHE_DIR, f));
    if (f === `${id}.audio`) cache.set(id, { bytes: st.size, at: st.mtimeMs });
    else if (f === `${id}.part`) fs.unlinkSync(path.join(CACHE_DIR, f)); // left by a restart
  }
}

async function keep(id) {
  if (!CACHE_DIR || cache.has(id) || filling.has(id)) return;
  filling.add(id);
  const part = path.join(CACHE_DIR, `${id}.part`);
  let file;
  try {
    file = await fs.promises.open(part, 'w');
    let total = 0;
    let start = 0;
    do {
      const up = await upstream(id, start, start + CHUNK - 1);
      total = totalOf(up);
      const buf = Buffer.from(await up.arrayBuffer());
      if (!total || !buf.length) throw new Error('unknown length');
      await file.write(buf);
      start += buf.length;
    } while (start < total);
    await file.close();
    file = null;
    await fs.promises.rename(part, cachePath(id));
    cache.set(id, { bytes: total, at: Date.now() });
    let sum = [...cache.values()].reduce((n, c) => n + c.bytes, 0);
    for (const [old, c] of [...cache].sort((a, b) => a[1].at - b[1].at)) {
      if (sum <= CACHE_MB * 1e6 || old === id) break;
      await fs.promises.unlink(cachePath(old)).catch(() => {});
      cache.delete(old);
      sum -= c.bytes;
    }
  } catch (e) {
    console.error('keep failed:', id, e.message);
    await file?.close().catch(() => {});
    await fs.promises.unlink(part).catch(() => {});
  } finally {
    filling.delete(id);
  }
}

// Diagnostics (group key required): how long each YouTube client takes for one song.
app.get('/api/probe/:id', async (req, res) => {
  const out = {};
  for (const c of String(req.query.c || 'default').split(',')) {
    const t = Date.now();
    try {
      await ytdlpUrl(req.params.id, c === 'default' ? undefined : c);
      out[c] = `ok ${Date.now() - t}ms`;
    } catch (e) {
      out[c] = `fail ${Date.now() - t}ms ${String(e.stderr || e.message).split('\n').filter(Boolean).pop()?.slice(0, 80)}`;
    }
  }
  res.json(out);
});

app.get('/api/stream/:id', async (req, res) => {
  const { id } = req.params;
  if (!ID_RE.test(id)) return res.sendStatus(400);
  let closed = false;
  res.on('close', () => (closed = true)); // req 'close' fires once the request is read, not on disconnect
  res.setHeader('accept-ranges', 'bytes');
  res.setHeader('cache-control', 'no-store');
  const kept = cache.get(id);
  if (kept) {
    kept.at = Date.now();
    fs.utimes(cachePath(id), new Date(), new Date(), () => {});
    res.type('audio/mp4');
    return res.sendFile(cachePath(id), { cacheControl: false, dotfiles: 'allow' }, (e) => {
      if (e && !res.headersSent) {
        cache.delete(id); // file vanished; the next try streams it
        res.sendStatus(502);
      }
    });
  }
  try {
    // Always send everything that was asked for. Android's player takes a short answer as the end of
    // the song. Google slows down big requests, so fetch pieces, always one ahead of the listener,
    // and hold each piece in memory so a paused phone never leaves a Google connection hanging.
    const m = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range || '');
    const start = m ? Number(m[1]) : 0;
    const wantedEnd = m?.[2] ? Number(m[2]) : Infinity;
    const piece = async (a, b, tries) => {
      for (let i = 1; ; i++) {
        try {
          const up = await upstream(id, a, b);
          return { up, buf: Buffer.from(await up.arrayBuffer()) };
        } catch (e) {
          if (i >= tries || closed) throw e;
          await new Promise((done) => setTimeout(done, 400 * i));
        }
      }
    };
    // The first piece is small so the song starts quickly.
    const first = await piece(start, Math.min(wantedEnd, start + 256 * 1024 - 1), 1);
    const total = totalOf(first.up);
    if (!total) throw new Error('unknown length');
    keep(id);
    const end = Math.min(wantedEnd, total - 1);
    res.status(m ? 206 : 200);
    res.setHeader('content-type', first.up.headers.get('content-type') || 'audio/mp4');
    res.setHeader('content-length', end - start + 1);
    if (m) res.setHeader('content-range', `bytes ${start}-${end}/${total}`);
    let at = start;
    let next = Promise.resolve(first);
    while (!closed) {
      const { buf } = await next;
      if (!buf.length) throw new Error('empty piece');
      at += buf.length;
      next = at <= end ? piece(at, Math.min(at + 1024 * 1024 - 1, end), 4) : null;
      next?.catch(() => {}); // handled when it is awaited
      if (!res.write(buf) && !closed) {
        await new Promise((done) => {
          res.once('drain', done);
          res.once('close', done);
        });
      }
      if (!next) break;
    }
    res.end();
  } catch (e) {
    console.error('stream failed:', id, e.stderr || e.message);
    urlCache.delete(id); // next attempt resolves a fresh URL
    if (!res.headersSent) res.status(502).type('text').send(String(e.message).slice(0, 600)); // reason visible to us when debugging
    else res.destroy();
  }
});

// ---------- Rooms (group listening) ----------

const rooms = new Map();
// Ready barrier: when a track starts or someone seeks, the room "waits" until every phone
// reports it has buffered that spot (or WAIT_MAX passes), then all start LEAD_MS later together.
// Without this, slow phones start late and spend the song jumping to catch up.
const WAIT_MAX = 8000;
const GRACE_MS = 6000; // how long the first device that is ready waits for the others
const LEAD_MS = 600; // longer than a slow phone's delay in hearing about it

// only accept artwork from YouTube's own image hosts
const safeImg = (u) => (typeof u === 'string' && /^https:\/\/((lh3|yt3)\.googleusercontent\.com|i\.ytimg\.com)\//.test(u) ? u.slice(0, 500) : undefined);

const cleanTrack = (t) =>
  t && ID_RE.test(t.id)
    ? {
        id: t.id,
        title: String(t.title || '').slice(0, 200),
        artist: String(t.artist || '').slice(0, 100),
        duration: Number(t.duration) || 0,
        thumb: safeImg(t.thumb) || thumb(t.id),
        art: safeImg(t.art),
      }
    : null;
const cleanQueue = (q) => (Array.isArray(q) ? q : []).slice(0, 500).map(cleanTrack).filter(Boolean);
const clampIndex = (r, i) => Math.max(0, Math.min(r.queue.length - 1, Number(i) || 0));
const position = (r) => (r.paused || r.waiting ? r.position : Math.max(0, (Date.now() - r.startedAt) / 1000));

// Start (or resume after a seek) at `at` seconds once everyone is ready.
function startAt(r, index, at = 0) {
  r.index = index;
  r.position = at;
  r.paused = false;
  r.seq = (r.seq || 0) + 1;
  r.waiting = new Set(r.members.keys());
  const seq = r.seq;
  clearTimeout(r.waitTimer);
  clearTimeout(r.graceTimer);
  r.graceTimer = null;
  // The clock for slow phones starts only once the song is unlocked, which can take half a minute.
  // Before, the room left without anyone who had to stream it.
  const id = r.queue[index]?.id;
  const unlocked = !id || cache.has(id) ? Promise.resolve() : Promise.race([resolveUrl(id).catch(() => {}), new Promise((done) => setTimeout(done, 45000))]);
  unlocked.then(() => {
    if (r.seq === seq && r.waiting) r.waitTimer = setTimeout(() => release(r, seq), WAIT_MAX);
  });
}

function release(r, seq) {
  if (r.seq !== seq || !r.waiting) return;
  r.waiting = null;
  r.startedAt = Date.now() + LEAD_MS - r.position * 1000;
  broadcast(r);
}

function stop(r) {
  r.paused = true;
  r.waiting = null;
  r.position = 0;
}

// End of queue: keep the music going with related songs, like Spotify autoplay.
async function advance(r) {
  if (r.index < r.queue.length - 1) return startAt(r, r.index + 1);
  const cur = r.queue[r.index];
  try {
    const have = new Set(r.queue.map((t) => t.id));
    const more = cur ? (await related(cur.id)).filter((t) => !have.has(t.id)).slice(0, 15) : [];
    if (more.length && r.queue[r.index] === cur) {
      r.queue.push(...cleanQueue(more));
      return startAt(r, r.index + 1);
    }
  } catch {}
  stop(r);
}

function snapshot(r) {
  return {
    code: r.code,
    queue: r.queue,
    index: r.index,
    paused: r.paused,
    position: r.position,
    startedAt: r.startedAt,
    waiting: Boolean(r.waiting),
    seq: r.seq || 0,
    members: [...r.members.values()],
  };
}

const broadcast = (r) => io.to(r.code).emit('state', snapshot(r));

io.on('connection', (socket) => {
  let room = null;

  socket.on('time', (ack) => typeof ack === 'function' && ack(Date.now()));

  socket.on('join', ({ code, name, seed } = {}) => {
    code = String(code || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);
    if (!code) return;
    leave();
    let r = rooms.get(code);
    if (!r) {
      r = { code, queue: cleanQueue(seed?.queue), index: 0, paused: true, position: 0, startedAt: 0, members: new Map() };
      r.index = clampIndex(r, seed?.index);
      r.position = Math.max(0, Number(seed?.position) || 0);
      rooms.set(code, r);
    }
    clearTimeout(r.timer);
    r.members.set(socket.id, String(name || 'Guest').slice(0, 24));
    room = r;
    socket.join(code);
    broadcast(r);
  });

  socket.on('ready', ({ seq } = {}) => {
    const r = room;
    if (!r?.waiting || seq !== r.seq) return;
    r.waiting.delete(socket.id);
    if (!r.waiting.size) return release(r, seq);
    // Phones and the desktop app get songs themselves, so they can be ready long before a browser that
    // needs this server to unlock the song. Give the rest a moment; whoever is later joins in sync.
    r.graceTimer ??= setTimeout(() => release(r, seq), GRACE_MS);
  });

  socket.on('control', async (a) => {
    const r = room;
    if (!r || !a || typeof a.type !== 'string') return;
    switch (a.type) {
      case 'play':
        // resume from pause: already buffered, so a short shared lead is enough
        if (r.paused && r.queue.length) {
          r.paused = false;
          r.waiting = null;
          r.startedAt = Date.now() + LEAD_MS - r.position * 1000;
        }
        break;
      case 'pause':
        if (!r.paused) {
          r.position = position(r);
          r.paused = true;
          r.waiting = null;
        }
        break;
      case 'seek': {
        const t = Math.max(0, Number(a.time) || 0);
        if (r.paused) r.position = t;
        else startAt(r, r.index, t); // everyone buffers the new spot, then resumes together
        break;
      }
      case 'setQueue':
        r.queue = cleanQueue(a.queue);
        if (r.queue.length) startAt(r, clampIndex(r, a.index));
        else stop(r);
        break;
      case 'reorder': {
        // shuffle/unshuffle: keep the current track playing where it is
        const q = cleanQueue(a.queue);
        const cur = r.queue[r.index];
        const i = cur ? q.findIndex((t) => t.id === cur.id) : -1;
        if (!q.length || i < 0) return;
        r.queue = q;
        r.index = i;
        break;
      }
      case 'playIndex':
        if (r.queue.length) startAt(r, clampIndex(r, a.index));
        break;
      case 'next':
        await advance(r);
        break;
      case 'prev':
        if (position(r) > 3) startAt(r, r.index);
        else startAt(r, Math.max(0, r.index - 1));
        break;
      case 'ended':
        // every client reports "ended"; only advance once per track
        if (a.index !== r.index || r.paused || r.waiting || position(r) < 2) return;
        r.position = 0;
        r.waiting = new Set(); // block duplicate "ended" while related songs load
        await advance(r);
        break;
      case 'enqueue': {
        const t = cleanTrack(a.track);
        if (!t || r.queue.length >= 500) return;
        r.queue.push(t);
        if (r.queue.length === 1) startAt(r, 0);
        break;
      }
      case 'remove': {
        const i = Number(a.index);
        if (!(i >= 0 && i < r.queue.length)) return;
        r.queue.splice(i, 1);
        if (i < r.index) r.index--;
        else if (i === r.index) {
          if (r.queue.length) startAt(r, Math.min(r.index, r.queue.length - 1));
          else stop(r);
        }
        break;
      }
      default:
        return;
    }
    broadcast(r);
  });

  function leave() {
    const r = room;
    if (!r) return;
    room = null;
    socket.leave(r.code);
    r.members.delete(socket.id);
    if (r.waiting?.delete(socket.id) && !r.waiting.size) release(r, r.seq);
    if (r.members.size) broadcast(r);
    else r.timer = setTimeout(() => rooms.delete(r.code), 30 * 60e3);
  }

  socket.on('leave', leave);
  socket.on('disconnect', leave);
});

// ---------- Static PWA ----------

const dist = path.join(__dirname, '..', 'web', 'dist');
if (fs.existsSync(dist)) {
  app.use(express.static(dist, { index: false }));
  app.get(/^(?!\/api|\/socket\.io).*/, (_req, res) => res.sendFile(path.join(dist, 'index.html')));
}

http.listen(PORT, () => console.log(`sunaan server on http://localhost:${PORT}`));
