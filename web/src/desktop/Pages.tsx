import { memo, useEffect, useRef, useState } from 'react';
import { call, getToken, setToken } from '../lib/auth';
import type { Playlist, Track } from '../lib/db';
import { history } from '../lib/history';
import { download, library, LIKED, loadGroup, removePlaylist, renamePlaylist, shareToGroup, unshare } from '../lib/library';
import { dispatch, player } from '../lib/player';
import { joinRoom, leaveRoom, randomCode, roomStore } from '../lib/room';
import { fetchShelf, SHELVES } from '../lib/shelves';
import { fmt, toast } from '../lib/ui';
import { Icon } from './Icon';
import { cover, open, play, toggle, view } from './state';

const useNow = (id: string) => player.pick((p) => (p.queue[p.index]?.id === id ? (p.playing ? 2 : 1) : 0));
const menu = (e: React.MouseEvent, track: Track, playlist?: Playlist, index?: number) => {
  e.preventDefault();
  view.set({ menu: { x: e.clientX, y: e.clientY, track, playlist, index } });
};

const Bars = ({ on }: { on: boolean }) => <span className={`bars${on ? ' on' : ''}`}><i /><i /><i /></span>;

const Card = memo(function Card({ list, i }: { list: Track[]; i: number }) {
  const t = list[i];
  const now = useNow(t.id);
  return (
    <button className={`card${now ? ' now' : ''}`} style={{ '--i': Math.min(i, 9) } as React.CSSProperties} onClick={() => (now ? toggle() : play(list, i))} onContextMenu={(e) => menu(e, t)}>
      <span className="card-art">
        <img src={cover(t, 168)} alt="" loading="lazy" draggable={false} />
        <span className="card-play"><Icon name={now === 2 ? 'pause' : 'play'} size={18} /></span>
      </span>
      <strong>{t.title}</strong>
      <span>{t.artist}</span>
    </button>
  );
});

const Row = memo(function Row({ list, i, playlist }: { list: Track[]; i: number; playlist?: Playlist }) {
  const t = list[i];
  const now = useNow(t.id);
  const saved = library.pick((l) => Boolean(l.downloads[t.id]));
  const progress = library.pick((l) => l.progress[t.id]);
  return (
    <div className={`row${now ? ' now' : ''}`} style={{ '--i': Math.min(i, 14) } as React.CSSProperties} onDoubleClick={() => play(list, i)} onContextMenu={(e) => menu(e, t, playlist, i)}>
      <button className="num" aria-label={now === 2 ? 'Pause' : `Play ${t.title}`} onClick={() => (now ? toggle() : play(list, i))}>
        {now ? <Bars on={now === 2} /> : <em>{i + 1}</em>}
        <Icon name={now === 2 ? 'pause' : 'play'} size={15} />
      </button>
      <img src={cover(t, 42)} alt="" loading="lazy" draggable={false} />
      <span className="names"><strong>{t.title}</strong><span>{t.artist}</span></span>
      <span className="state">
        {progress != null ? <i className="pie" style={{ '--p': progress } as React.CSSProperties} /> : saved && <Icon name="check" size={15} />}
      </span>
      <span className="time">{fmt(t.duration)}</span>
      <button className="ib" aria-label="More" onClick={(e) => menu(e, t, playlist, i)}><Icon name="more" size={17} /></button>
    </div>
  );
});

const Rows = ({ list, playlist }: { list: Track[]; playlist?: Playlist }) => (
  <div className="rows">{list.map((t, i) => <Row key={`${t.id}${i}`} list={list} i={i} playlist={playlist} />)}</div>
);

function Shelf({ title, list }: { title: string; list: Track[] | null }) {
  const box = useRef<HTMLDivElement>(null);
  const go = (by: number) => box.current?.scrollBy({ left: by * box.current.clientWidth * 0.8, behavior: 'smooth' });
  if (list && !list.length) return null;
  return (
    <section className="shelf">
      <header>
        <h2>{title}</h2>
        <button className="ib" aria-label="Back" onClick={() => go(-1)}><Icon name="back" size={18} /></button>
        <button className="ib flip" aria-label="Forward" onClick={() => go(1)}><Icon name="back" size={18} /></button>
      </header>
      <div className="cards" ref={box}>
        {list ? list.map((t, i) => <Card key={t.id} list={list} i={i} />) : Array.from({ length: 8 }, (_, i) => <span key={i} className="card ghost"><span className="card-art" /></span>)}
      </div>
    </section>
  );
}

function Fetched({ title, q, onEmpty }: { title: string; q: string; onEmpty: () => void }) {
  const [list, setList] = useState<Track[] | null>(null);
  useEffect(() => {
    void fetchShelf(q).then((l) => {
      setList(l);
      if (!l.length) onEmpty();
    });
  }, [q]);
  return <Shelf title={title} list={list} />;
}

function Home() {
  // Read once: the row should not shuffle around under the pointer when a song starts.
  const [recent] = useState(() => history.get().recent.slice(0, 15));
  const [round, setRound] = useState(0);
  const [empty, setEmpty] = useState(0);
  return (
    <>
      <Shelf title="Listen again" list={recent} />
      {SHELVES.map((s) => <Fetched key={s.title + round} {...s} onEmpty={() => setEmpty((n) => n + 1)} />)}
      {empty >= SHELVES.length && (
        <div className="actions">
          <span className="empty">{navigator.onLine ? "Couldn't reach YouTube" : 'Offline'}</span>
          <button className="ghost-btn" onClick={() => { setEmpty(0); setRound(round + 1); }}>Retry</button>
        </div>
      )}
    </>
  );
}

const RECENT = 'groove:recent';
const readRecent = (): string[] => {
  try {
    return JSON.parse(localStorage.getItem(RECENT) || '[]');
  } catch {
    return [];
  }
};

let lastSearch = { q: '', list: [] as Track[] };
function Search() {
  const [q, setQ] = useState(lastSearch.q);
  const [list, setList] = useState<Track[]>(lastSearch.list);
  const [hints, setHints] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [recent, setRecent] = useState(readRecent);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const text = q.trim();
    if (text.length < 2) {
      setHints([]);
      setList([]);
      lastSearch = { q, list: [] };
      return;
    }
    if (lastSearch.q === q && lastSearch.list.length) return;
    let live = true;
    const a = setTimeout(() => call(`/api/suggest?q=${encodeURIComponent(text)}`).then((r) => r.json()).then((h) => live && setHints(h)).catch(() => {}), 120);
    const b = setTimeout(async () => {
      setBusy(true);
      setFailed(false);
      try {
        const r = await call(`/api/search?q=${encodeURIComponent(text)}`);
        if (!r.ok) throw new Error();
        const found = await r.json();
        if (!live) return;
        setList(found);
        lastSearch = { q, list: found };
      } catch {
        if (live) setFailed(true);
      }
      if (live) setBusy(false);
    }, 300);
    return () => {
      live = false;
      clearTimeout(a);
      clearTimeout(b);
    };
  }, [q]);
  const remember = () => {
    const text = q.trim();
    if (!text) return;
    const next = [text, ...recent.filter((x) => x.toLowerCase() !== text.toLowerCase())].slice(0, 8);
    setRecent(next);
    localStorage.setItem(RECENT, JSON.stringify(next));
  };
  const chips = q.trim() ? hints.filter((h) => h !== q.trim().toLowerCase()) : recent;
  return (
    <div onPointerDown={() => list.length && remember()}>
      <label className={`search${busy ? ' busy' : ''}`}>
        <Icon name="search" />
        <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && remember()} placeholder="Songs, artists" spellCheck={false} />
        {q && <button className="ib" aria-label="Clear" onClick={() => setQ('')}><Icon name="x" size={17} /></button>}
      </label>
      <div className="chips">{chips.map((c) => <button key={c} onClick={() => setQ(c)}>{c}</button>)}</div>
      {failed ? <p className="empty">{navigator.onLine ? 'Search failed' : 'Offline'}</p> : <Rows key={lastSearch.q} list={list} />}
    </div>
  );
}

const mosaic = (list: Track[]) => list.filter((t, i) => list.findIndex((x) => cover(x, 60) === cover(t, 60)) === i).slice(0, 4);

export function Mosaic({ list, px, icon = 'library' }: { list: Track[]; px: number; icon?: string }) {
  const four = mosaic(list);
  const use = four.length === 4 ? four : four.slice(0, 1);
  return (
    <span className={`mosaic${use.length === 4 ? ' four' : ''}`} style={{ width: px, height: px }}>
      {use.length ? use.map((t) => <img key={t.id} src={cover(t, use.length === 4 ? px / 2 : px)} alt="" loading="lazy" draggable={false} />) : <Icon name={icon} size={px / 2.4} />}
    </span>
  );
}

function Collection({ name, list, playlist, icon, shared }: { name: string; list: Track[]; playlist?: Playlist; icon?: string; shared?: boolean }) {
  const [editing, setEditing] = useState(false);
  const own = playlist && !shared && playlist.id !== LIKED;
  const total = Math.round(list.reduce((s, t) => s + t.duration, 0) / 60);
  return (
    <>
      <header className="hero">
        <Mosaic list={list} px={176} icon={icon} />
        <div>
          {editing ? (
            <input
              className="rename"
              autoFocus
              defaultValue={name}
              onBlur={(e) => {
                setEditing(false);
                void renamePlaylist(playlist!, e.target.value);
              }}
              onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
            />
          ) : (
            <h1 onDoubleClick={() => own && setEditing(true)}>{name}</h1>
          )}
          <p>{list.length === 1 ? '1 song' : `${list.length} songs`}{total > 0 && ` · ${total} min`}</p>
          {list.length > 0 && (
            <div className="actions">
              <button className="primary" onClick={() => play(list)}><Icon name="play" size={16} />Play</button>
              <button className="ghost-btn" onClick={() => play([...list].sort(() => Math.random() - 0.5))}><Icon name="shuffle" size={16} />Shuffle</button>
              {playlist && <button className="ib" title="Download all" aria-label="Download all" onClick={() => list.forEach(download)}><Icon name="down" size={18} /></button>}
              {playlist && !shared && getToken() && (
                <button className="ib" title="Share with group" aria-label="Share with group" onClick={() => shareToGroup(playlist).then(() => toast('Shared'), () => toast("Couldn't share"))}><Icon name="share" size={18} /></button>
              )}
              {own && <button className="ib" title="Rename" aria-label="Rename" onClick={() => setEditing(true)}><Icon name="edit" size={17} /></button>}
            </div>
          )}
          {own && (
            <button className="quiet" onClick={() => { if (confirm(`Delete ${name}?`)) void removePlaylist(playlist.id).then(() => open('home')); }}>Delete playlist</button>
          )}
          {shared && <button className="quiet" onClick={() => { if (confirm(`Stop sharing ${name}?`)) void unshare(playlist!.id).then(() => open('home')); }}>Stop sharing</button>}
        </div>
      </header>
      {list.length ? <Rows list={list} playlist={shared ? undefined : playlist} /> : <p className="empty">Nothing here yet</p>}
    </>
  );
}

function KeyForm({ done }: { done: () => void }) {
  const [state, setState] = useState<'' | 'busy' | 'bad' | 'down'>('');
  return (
    <form
      className="panel glass"
      onSubmit={async (e) => {
        e.preventDefault();
        const key = String(new FormData(e.currentTarget).get('key') || '');
        setState('busy');
        try {
          const r = await call('/api/unlock', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ key }) });
          if (!r.ok) return setState('bad');
          setToken((await r.json()).token);
          void loadGroup();
          done();
        } catch {
          setState('down');
        }
      }}
    >
      <h2>Listen together</h2>
      <input name="key" type="password" className={state === 'bad' ? 'bad' : ''} placeholder="Group key" autoComplete="off" autoFocus />
      <button className="primary" disabled={state === 'busy'}>{state === 'busy' ? 'Waking the server' : 'Enter'}</button>
      {state === 'down' && <p className="empty">Server isn't answering. Try again.</p>}
    </form>
  );
}

function Room() {
  const { code, members, connected } = roomStore.use();
  const [open_, setOpen] = useState(Boolean(getToken()));
  const [name, setName] = useState(localStorage.getItem('groove:name') || '');
  const [typed, setTyped] = useState('');
  if (!open_) return <KeyForm done={() => setOpen(true)} />;
  const go = (c: string) => {
    if (!name.trim()) return toast('Add your name');
    localStorage.setItem('groove:name', name.trim());
    joinRoom(c, name.trim());
  };
  if (code)
    return (
      <div className="panel glass room">
        <p className="empty">{connected ? 'Room' : 'Connecting'}</p>
        <button className="code" title="Copy" onClick={() => navigator.clipboard.writeText(code).then(() => toast('Copied'))}>
          {[...code].map((c, i) => <span key={i} style={{ '--i': i } as React.CSSProperties}>{c}</span>)}
        </button>
        <div className="people">
          {members.map((m, i) => <span key={i} title={m}><b>{m.slice(0, 1).toUpperCase()}</b>{m}</span>)}
        </div>
        <div className="actions">
          <button className="primary" onClick={() => navigator.clipboard.writeText(`https://aashutoshbhattarai.com.np/sunaan/?room=${code}`).then(() => toast('Link copied'))}>Copy invite</button>
          <button className="ghost-btn" onClick={leaveRoom}>Leave</button>
        </div>
      </div>
    );
  return (
    <div className="panel glass">
      <h2>Listen together</h2>
      <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Your name" maxLength={24} />
      <button className="primary" onClick={() => go(randomCode())}>Start a room</button>
      <form onSubmit={(e) => { e.preventDefault(); if (typed.trim()) go(typed); }}>
        <input value={typed} onChange={(e) => setTyped(e.target.value.toUpperCase())} placeholder="Code" maxLength={8} />
        <button className="ghost-btn">Join</button>
      </form>
    </div>
  );
}

export function Page() {
  const page = view.pick((v) => v.page);
  const id = view.pick((v) => v.id);
  const { playlists, group, downloads } = library.use();
  if (page === 'search') return <Search />;
  if (page === 'room') return <Room />;
  if (page === 'downloads') return <Collection name="Downloads" icon="down" list={Object.values(downloads)} />;
  if (page === 'liked') {
    const p = playlists.find((x) => x.id === LIKED);
    return <Collection name="Liked" icon="heart" list={p?.tracks ?? []} playlist={p} />;
  }
  if (page === 'playlist' || page === 'group') {
    const p = (page === 'group' ? group : playlists).find((x) => x.id === id);
    if (p) return <Collection key={p.id} name={p.name} list={p.tracks} playlist={p} shared={page === 'group'} />;
  }
  return <Home />;
}

export function Queue() {
  const queue = player.pick((p) => p.queue);
  const index = player.pick((p) => p.index);
  return (
    <aside className="queue glass">
      <header><h2>Up next</h2><button className="ib" aria-label="Close" onClick={() => view.set({ queue: false })}><Icon name="x" size={17} /></button></header>
      <div>
        {queue.slice(index, index + 60).map((t, n) => (
          <div key={`${t.id}${index + n}`} className={`q${n ? '' : ' now'}`}>
            <button onClick={() => dispatch({ type: 'playIndex', index: index + n })} onContextMenu={(e) => menu(e, t)}>
              <img src={cover(t, 42)} alt="" loading="lazy" draggable={false} />
              <span className="names"><strong>{t.title}</strong><span>{t.artist}</span></span>
            </button>
            {n > 0 && <button className="ib" aria-label="Remove" onClick={() => dispatch({ type: 'remove', index: index + n })}><Icon name="x" size={14} /></button>}
          </div>
        ))}
      </div>
    </aside>
  );
}
