import { useEffect, useRef } from 'react';
import type { Track } from '../lib/db';
import { toggleLike, useLiked } from '../lib/library';
import { audio, cycleRepeat, dispatch, player, toggleShuffle } from '../lib/player';
import { roomStore } from '../lib/room';
import { fmt } from '../lib/ui';
import { Icon } from './Icon';
import { shell, toggleMini } from './shell';
import { cover, glide, mute, open, setLevel, toggle, toggleLyrics, useTrack, view, vol } from './state';

const Btn = ({ icon, label, on, size, onClick, className = '' }: { icon: string; label: string; on?: boolean; size?: number; onClick: () => void; className?: string }) => (
  <button className={`ib ${className}${on ? ' on' : ''}`} aria-label={label} title={label} onClick={onClick}>
    <Icon name={icon} size={size} />
  </button>
);

function Heart({ t }: { t: Track }) {
  const liked = useLiked(t.id);
  return <Btn className="heart" icon={liked ? 'heartFill' : 'heart'} label={liked ? 'Unlike' : 'Like'} on={liked} size={18} onClick={() => void toggleLike(t)} />;
}

export function PlayButton() {
  const playing = player.pick((p) => p.playing);
  const busy = player.pick((p) => p.buffering);
  return (
    <button className={`play${busy ? ' busy' : ''}`} aria-label={playing ? 'Pause' : 'Play'} onClick={toggle}>
      <Icon name={playing ? 'pause' : 'play'} size={20} />
    </button>
  );
}

// Moves its own elements instead of re-rendering, because this runs all day in the background.
export function Seek() {
  const box = useRef<HTMLDivElement>(null);
  const now = useRef<HTMLSpanElement>(null);
  const end = useRef<HTMLSpanElement>(null);
  const drag = useRef<number | null>(null);
  const awake = shell.pick((s) => s.awake);
  const paint = () => {
    const total = player.get().duration || 0;
    const at = drag.current ?? audio.currentTime;
    box.current?.style.setProperty('--at', String(total ? Math.min(1, at / total) : 0));
    if (now.current) now.current.textContent = fmt(at);
    if (end.current) end.current.textContent = fmt(total);
  };
  useEffect(() => {
    if (!awake) return;
    paint();
    audio.addEventListener('timeupdate', paint);
    const off = player.subscribe(paint);
    return () => {
      audio.removeEventListener('timeupdate', paint);
      off();
    };
  }, [awake]);
  const spot = (e: React.PointerEvent) => {
    const r = box.current!.getBoundingClientRect();
    return Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * (player.get().duration || 0);
  };
  const move = (e: React.PointerEvent) => {
    if (drag.current == null) return;
    drag.current = spot(e);
    paint();
  };
  return (
    <div className="seek">
      <span ref={now} className="time" />
      <div
        ref={box}
        className="track"
        role="slider"
        aria-label="Seek"
        aria-valuenow={0}
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          drag.current = spot(e);
          paint();
        }}
        onPointerMove={move}
        onPointerUp={() => {
          if (drag.current != null) dispatch({ type: 'seek', time: drag.current });
          setTimeout(() => (drag.current = null), 120);
        }}
        onPointerCancel={() => (drag.current = null)}
      >
        <i />
        <b />
      </div>
      <span ref={end} className="time" />
    </div>
  );
}

// Volume drawn as a crescendo: bars grow towards loud, and a wave follows the pointer.
const N = 26;
const HEIGHT = Array.from({ length: N }, (_, i) => 0.12 + 0.62 * (i / (N - 1)) ** 1.25);
function Swell() {
  const { level, muted } = vol.use();
  const box = useRef<HTMLDivElement>(null);
  const bars = useRef<(HTMLElement | null)[]>([]);
  const lit = muted ? 0 : level;
  const wave = (x: number | null) =>
    bars.current.forEach((b, i) => {
      const lift = x == null ? 0 : 0.34 * Math.exp(-(((i / (N - 1) - x) * 7) ** 2));
      if (b) b.style.transform = `scaleY(${HEIGHT[i] + lift})`;
    });
  useEffect(() => wave(null), []);
  const at = (e: React.PointerEvent) => {
    const r = box.current!.getBoundingClientRect();
    return Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
  };
  return (
    <div className="volume">
      <Btn icon={lit ? 'volume' : 'muted'} label={muted ? 'Unmute' : 'Mute'} size={18} onClick={mute} />
      <div
        ref={box}
        className="swell"
        role="slider"
        aria-label="Volume"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(lit * 100)}
        onWheel={(e) => setLevel(level - Math.sign(e.deltaY) * 0.04)}
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          setLevel(at(e));
          wave(at(e));
        }}
        onPointerMove={(e) => {
          if (e.buttons & 1) setLevel(at(e));
          wave(at(e));
        }}
        onPointerLeave={() => wave(null)}
        onPointerUp={() => wave(null)}
      >
        {HEIGHT.map((_, i) => (
          <i key={i} ref={(el) => void (bars.current[i] = el)} className={lit > 0 && i / (N - 1) <= lit ? 'lit' : ''} />
        ))}
      </div>
    </div>
  );
}

function Controls() {
  const shuffle = player.pick((p) => p.shuffle);
  const repeat = player.pick((p) => p.repeat);
  return (
    <div className="controls">
      <Btn className="extra" icon="shuffle" label="Shuffle" on={shuffle} size={17} onClick={toggleShuffle} />
      <Btn icon="prev" label="Previous" onClick={() => dispatch({ type: 'prev' })} />
      <PlayButton />
      <Btn icon="next" label="Next" onClick={() => dispatch({ type: 'next' })} />
      <Btn className={`extra${repeat === 'one' ? ' one' : ''}`} icon="repeat" label={`Repeat ${repeat}`} on={repeat !== 'off'} size={17} onClick={cycleRepeat} />
    </div>
  );
}

export function Dock() {
  const t = useTrack();
  const stage = view.pick((v) => v.stage);
  const lyrics = view.pick((v) => v.lyrics);
  const queue = view.pick((v) => v.queue);
  const error = player.pick((p) => p.error);
  const waiting = player.pick((p) => p.buffering);
  const code = roomStore.pick((r) => r.code);
  if (!t) return null;
  return (
    <footer className="dock glass">
      <div className="song">
        <button className="peek" aria-label={stage ? 'Close stage' : 'Open stage'} onClick={() => glide({ stage: !stage })}>
          {!stage && <img key={t.id} src={cover(t, 56)} alt="" draggable={false} />}
          <span className="peek-icon"><Icon name={stage ? 'chevron' : 'expand'} size={18} /></span>
        </button>
        <div className="names" key={t.id}>
          <strong title={t.title}>{t.title}</strong>
          <span className={error ? 'bad' : ''}>{error ?? (waiting ? 'Loading' : t.artist)}</span>
        </div>
        <Heart t={t} />
      </div>
      <div className="middle">
        <Controls />
        <Seek />
      </div>
      <div className="side">
        {code && <button className="room-pill" onClick={() => open('room')}><i />{code}</button>}
        <Btn icon="lyrics" label="Lyrics (L)" on={stage && lyrics} size={18} onClick={() => (stage ? toggleLyrics() : (view.get().lyrics || toggleLyrics(), glide({ stage: true })))} />
        <Btn icon="queue" label="Queue (Q)" on={queue} size={19} onClick={() => view.set({ queue: !queue })} />
        <Swell />
        <Btn icon="mini" label="Mini player" size={18} onClick={() => void toggleMini()} />
      </div>
    </footer>
  );
}

export function Mini() {
  const t = useTrack();
  return (
    <div className="mini-player" data-tauri-drag-region>
      {t ? <img src={cover(t, 96)} alt="" draggable={false} data-tauri-drag-region /> : <span className="blank" data-tauri-drag-region />}
      <div className="mini-body" data-tauri-drag-region>
        <div className="names" data-tauri-drag-region>
          <strong data-tauri-drag-region>{t?.title ?? 'Sunaan'}</strong>
          <span data-tauri-drag-region>{t?.artist}</span>
        </div>
        <Controls />
        <Seek />
      </div>
      <Btn className="grow" icon="expand" label="Full window" size={16} onClick={() => void toggleMini()} />
    </div>
  );
}
