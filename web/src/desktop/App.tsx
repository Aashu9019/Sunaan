import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { call } from '../lib/auth';
import type { Track } from '../lib/db';
import { addToPlaylist, createPlaylist, download, library, LIKED, removeDownload, removeFromPlaylist, toggleLike, useLiked } from '../lib/library';
import { audio, dispatch } from '../lib/player';
import { roomStore } from '../lib/room';
import { toast, ui } from '../lib/ui';
import { Dock, Mini } from './Dock';
import { Icon } from './Icon';
import { Mosaic, Page, Queue } from './Pages';
import { close, maximize, minimize, shell } from './shell';
import { Stage } from './Stage';
import { bright, colours, cover, glide, mute, open, play, playNext, radio, setLevel, toggle, toggleCalm, toggleLyrics, useTrack, view, vol, type Page as PageName } from './state';

function TitleBar() {
  const stage = view.pick((v) => v.stage);
  return (
    <header className="bar" data-tauri-drag-region>
      {stage ? <button className="ib" aria-label="Back" onClick={() => glide({ stage: false })}><Icon name="chevron" size={19} /></button> : <span className="brand" data-tauri-drag-region>Sunaan</span>}
      {!stage && <button className="find" onClick={() => view.set({ palette: true })}><Icon name="search" size={15} />Find anything<kbd>Ctrl K</kbd></button>}
      <span className="window">
        <button aria-label="Minimize" onClick={() => void minimize()}><Icon name="min" size={16} /></button>
        <button aria-label="Maximize" onClick={() => void maximize()}><Icon name="max" size={15} /></button>
        <button className="shut" aria-label="Close to tray" onClick={close}><Icon name="x" size={16} /></button>
      </span>
    </header>
  );
}

const LINKS: [PageName, string, string][] = [
  ['home', 'home', 'Home'],
  ['search', 'search', 'Search'],
  ['liked', 'heart', 'Liked'],
  ['downloads', 'down', 'Downloads'],
  ['room', 'users', 'Together'],
];

function Sidebar() {
  const page = view.pick((v) => v.page);
  const id = view.pick((v) => v.id);
  const playlists = library.pick((l) => l.playlists);
  const group = library.pick((l) => l.group);
  const code = roomStore.pick((r) => r.code);
  const at = LINKS.findIndex(([p]) => p === page);
  return (
    <nav className="sidebar">
      <div className="links">
        {at >= 0 && <span className="puck" style={{ transform: `translateY(${at * 42}px)` }} />}
        {LINKS.map(([p, icon, label]) => (
          <button key={p} className={p === page ? 'on' : ''} title={label} onClick={() => open(p)}><Icon name={icon} size={19} /><span>{label}</span>{p === 'room' && code && <i className="live" />}</button>
        ))}
      </div>
      <header><span>Playlists</span><button className="ib" aria-label="New playlist" title="New playlist" onClick={() => void createPlaylist('New playlist').then((p) => open('playlist', p.id))}><Icon name="plus" size={17} /></button></header>
      <div className="lists">
        {playlists.filter((p) => p.id !== LIKED).map((p) => (
          <button key={p.id} className={page === 'playlist' && id === p.id ? 'on' : ''} title={p.name} onClick={() => open('playlist', p.id)}><Mosaic list={p.tracks} px={34} /><span>{p.name}</span></button>
        ))}
        {group.map((p) => (
          <button key={p.id} className={page === 'group' && id === p.id ? 'on' : ''} title={p.name} onClick={() => open('group', p.id)}><Mosaic list={p.tracks} px={34} /><span>{p.name}<small>{p.owner}</small></span></button>
        ))}
      </div>
    </nav>
  );
}

function ContextMenu() {
  const m = view.pick((v) => v.menu);
  return m && <MenuBox key={`${m.track.id}${m.x}${m.y}`} {...m} />;
}

function MenuBox({ x, y, track, playlist, index }: NonNullable<ReturnType<typeof view.get>['menu']>) {
  const box = useRef<HTMLDivElement>(null);
  const [pick, setPick] = useState(false);
  const liked = useLiked(track.id);
  const { playlists, downloads } = library.use();
  const shut = () => view.set({ menu: null });
  useLayoutEffect(() => {
    const el = box.current!;
    el.style.left = `${Math.min(x, innerWidth - el.offsetWidth - 10)}px`;
    el.style.top = `${Math.max(10, Math.min(y, innerHeight - el.offsetHeight - 10))}px`;
  }, [pick]);
  const item = (icon: string, label: string, run: () => unknown) => <button onClick={() => { shut(); void run(); }}><Icon name={icon} size={17} />{label}</button>;
  return (
    <div className="veil" onPointerDown={(e) => e.target === e.currentTarget && shut()} onContextMenu={(e) => { e.preventDefault(); shut(); }}>
      <div ref={box} className="menu glass" role="menu">
        {pick ? (
          <>
            {item('plus', 'New playlist', () => createPlaylist(track.title, [track]).then((p) => open('playlist', p.id)))}
            {playlists.filter((p) => p.id !== LIKED).map((p) => <button key={p.id} onClick={() => { shut(); void addToPlaylist(p, track).then(() => toast(`Added to ${p.name}`)); }}><Icon name="library" size={17} />{p.name}</button>)}
          </>
        ) : (
          <>
            {item('after', 'Play next', () => playNext(track))}
            {item('queue', 'Add to queue', () => { dispatch({ type: 'enqueue', track }); toast('Added to queue'); })}
            {item('radio', 'Song radio', () => radio(track))}
            <hr />
            {item(liked ? 'heartFill' : 'heart', liked ? 'Unlike' : 'Like', () => toggleLike(track))}
            <button onClick={() => setPick(true)}><Icon name="plus" size={17} />Add to playlist</button>
            {downloads[track.id] ? item('trash', 'Remove download', () => removeDownload(track.id)) : item('down', 'Download', () => download(track))}
            {playlist && index != null && item('x', 'Remove from playlist', () => removeFromPlaylist(playlist, index))}
          </>
        )}
      </div>
    </div>
  );
}

function Palette() {
  const [q, setQ] = useState('');
  const [songs, setSongs] = useState<Track[]>([]);
  const [at, setAt] = useState(0);
  const { playlists } = library.use();
  const text = q.trim().toLowerCase();
  const shut = () => view.set({ palette: false });
  useEffect(() => {
    if (text.length < 2) return setSongs([]);
    let live = true;
    const id = setTimeout(() => call(`/api/search?q=${encodeURIComponent(text)}`).then((r) => r.json()).then((l) => live && (setSongs(l.slice(0, 7)), setAt(0))).catch(() => {}), 220);
    return () => {
      live = false;
      clearTimeout(id);
    };
  }, [text]);
  type Item = { key: string; label: string; sub?: string; icon?: string; img?: string; run: () => unknown };
  const places: Item[] = [
    ...LINKS.map(([p, icon, label]) => ({ key: p, icon, label, run: () => open(p) })),
    ...playlists.map((p) => ({ key: p.id, icon: 'library', label: p.name, run: () => open(p.id === LIKED ? 'liked' : 'playlist', p.id === LIKED ? '' : p.id) })),
    { key: 'calm', icon: 'calm', label: view.get().calm ? 'Turn motion on' : 'Calm mode', run: toggleCalm },
  ];
  const items: Item[] = [
    ...songs.map((t) => ({ key: t.id, label: t.title, sub: t.artist, img: cover(t, 36), run: () => radio(t) })),
    ...places.filter((p, i) => (text ? p.label.toLowerCase().includes(text) : i !== 2)).slice(0, text ? 5 : 8),
  ];
  const run = (i?: Item) => {
    if (!i) return;
    shut();
    void i.run();
  };
  return (
    <div className="veil dim" onPointerDown={(e) => e.target === e.currentTarget && shut()}>
      <div className="palette glass" role="dialog" aria-label="Find anything">
        <label><Icon name="search" /><input autoFocus value={q} placeholder="Songs, playlists, places" spellCheck={false}
          onChange={(e) => { setQ(e.target.value); setAt(0); }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') setAt((at + 1) % Math.max(1, items.length));
            else if (e.key === 'ArrowUp') setAt((at + items.length - 1) % Math.max(1, items.length));
            else if (e.key === 'Enter') run(items[at]);
            else return;
            e.preventDefault();
          }} /></label>
        <div>
          {items.map((i, n) => (
            <button key={i.key} className={n === at ? 'on' : ''} onPointerMove={() => n !== at && setAt(n)} onClick={() => run(i)}>
              {i.img ? <img src={i.img} alt="" /> : <span className="glyph"><Icon name={i.icon!} size={17} /></span>}
              <strong>{i.label}</strong><span>{i.sub}</span>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

function onKey(e: KeyboardEvent) {
  const v = view.get();
  if (e.ctrlKey && e.key.toLowerCase() === 'k') {
    e.preventDefault();
    return view.set({ palette: !v.palette });
  }
  if (e.key === 'Escape') {
    if (v.menu) return view.set({ menu: null });
    if (v.palette) return view.set({ palette: false });
    if (v.queue) return view.set({ queue: false });
    if (v.stage) return glide({ stage: false });
    return;
  }
  if ((e.target as HTMLElement).closest('input') || v.palette || e.altKey) return;
  const key = e.key.toLowerCase();
  if (e.ctrlKey) {
    if (key === 'arrowright') dispatch({ type: 'next' });
    else if (key === 'arrowleft') dispatch({ type: 'prev' });
    return;
  }
  const seek = (by: number) => dispatch({ type: 'seek', time: Math.max(0, audio.currentTime + by) });
  const keys: Record<string, () => unknown> = {
    ' ': toggle,
    arrowright: () => seek(5),
    arrowleft: () => seek(-5),
    arrowup: () => setLevel(vol.get().level + 0.05),
    arrowdown: () => setLevel(vol.get().level - 0.05),
    m: mute,
    q: () => view.set({ queue: !v.queue }),
    l: toggleLyrics,
    f: () => audio.src && glide({ stage: !v.stage }),
    '/': () => open('search'),
  };
  if (!keys[key]) return;
  e.preventDefault();
  keys[key]();
}

// The window takes on the colour of the song.
function useTint(t?: Track) {
  useEffect(() => {
    if (!t) return;
    let live = true;
    void colours(t).then((c) => {
      if (!live) return;
      const s = document.documentElement.style;
      s.setProperty('--tint', `rgb(${bright(c[0])})`);
      s.setProperty('--deep', `rgb(${c[1]})`);
    });
    return () => void (live = false);
  }, [t?.id]);
}

export default function App() {
  const t = useTrack();
  const mini = shell.pick((s) => s.mini);
  const awake = shell.pick((s) => s.awake);
  const stage = view.pick((v) => v.stage) && Boolean(t);
  const palette = view.pick((v) => v.palette);
  const queue = view.pick((v) => v.queue);
  const calm = view.pick((v) => v.calm);
  const where = view.pick((v) => v.page + v.id);
  const message = ui.pick((u) => u.toast);
  const main = useRef<HTMLElement>(null);
  useTint(t);
  useEffect(() => {
    addEventListener('keydown', onKey);
    const stop = (e: Event) => (e.target as HTMLElement).closest('input') || e.preventDefault();
    addEventListener('contextmenu', stop);
    return () => {
      removeEventListener('keydown', onKey);
      removeEventListener('contextmenu', stop);
    };
  }, []);
  useLayoutEffect(() => void main.current?.scrollTo(0, 0), [where]);
  const cls = `app${calm ? ' calm' : ''}${awake ? '' : ' asleep'}`;
  if (mini) return <div className={cls}><Mini /></div>;
  return (
    <div className={`${cls}${t ? ' playing' : ''}${stage ? ' staged' : ''}`}>
      <div className="glow" />
      <TitleBar />
      {stage ? <Stage /> : <><Sidebar /><main ref={main} key={where}><Page /></main></>}
      {queue && t && <Queue />}
      <Dock />
      <ContextMenu />
      {palette && <Palette />}
      {message && <div className="toast glass" key={message}>{message}</div>}
    </div>
  );
}
