import AsyncStorage from '@react-native-async-storage/async-storage';
import { createAudioPlaylist, requestNotificationPermissionsAsync, setAudioModeAsync, type AudioPlaylist, type AudioPlaylistStatus } from 'expo-audio';
import { pushHistory } from './history';
import { localUri } from './library';
import { toast } from './ui';
import { createStore } from './store';
import { createSync } from './sync';
import { artOf, type Track } from './types';
import { keepRunning, prepareSongs, related, songProblem, songUrl } from './youtube';

// Playback runs on expo-audio's native playlist: it keeps playing with the screen off,
// moves to the next song by itself, and shows controls in the notification / lock screen.
// Our queue (below) is the source of truth; the native playlist mirrors it.

export type Action =
  | { type: 'setQueue'; queue: Track[]; index: number }
  | { type: 'playIndex'; index: number }
  | { type: 'play' }
  | { type: 'pause' }
  | { type: 'seek'; time: number }
  | { type: 'next' }
  | { type: 'prev' }
  | { type: 'enqueue'; track: Track }
  | { type: 'remove'; index: number }
  | { type: 'ended'; index: number }
  | { type: 'reorder'; queue: Track[] };

export type RoomState = {
  code: string;
  queue: Track[];
  index: number;
  paused: boolean;
  position: number;
  startedAt: number;
  waiting: boolean;
  seq: number;
  members: string[];
};

export const player = createStore({
  queue: [] as Track[],
  index: 0,
  playing: false,
  time: 0,
  duration: 0,
  buffering: false,
  repeat: 'off' as 'off' | 'all' | 'one',
  shuffle: false,
  autoplay: true,
});

let pl: AudioPlaylist;
let nativeIds: string[] = []; // what the native playlist currently holds
let lockScreenOn = false;
let ignoreTrackChange = 0;
let wanted = false; // should music be playing, as far as the listener is concerned
let dead = false; // the native player hit an error and stopped for good

const source = (t: Track) => ({ uri: localUri(t.id) ?? songUrl(t.id) });
const meta = (t: Track) => ({ title: t.title, artist: t.artist, artworkUrl: artOf(t) });
const loopMode = (r: string) => (r === 'one' ? 'single' : r === 'all' ? 'all' : 'none') as 'single' | 'all' | 'none';

// Used by the volume control where the phone's own volume is not available.
export const appVolume = { get: () => pl?.volume ?? 1, set: (v: number) => void (pl.volume = v) };

export async function initPlayer() {
  // Swiping the app away closes the screen, but the music and this code live on. Coming back must
  // pick up the same player: a second one would play over the first.
  if (pl as AudioPlaylist | undefined) return;
  await setAudioModeAsync({ playsInSilentMode: true, shouldPlayInBackground: true, interruptionMode: 'doNotMix' });
  requestNotificationPermissionsAsync().catch(() => {}); // Android 13+: needed for the media notification
  build([]);
  const [[, repeat], [, autoplay]] = await AsyncStorage.multiGet(['sunaan:repeat', 'sunaan:autoplay']);
  player.set({ repeat: (repeat as 'off' | 'all' | 'one') || 'off', autoplay: autoplay !== 'off' });
  pl.loop = loopMode(player.get().repeat);
}

function build(queue: Track[]) {
  const volume = pl?.volume;
  if (pl) {
    // destroy() alone only drops the lock screen controls: the song would keep playing
    pl.removeAllListeners('playlistStatusUpdate');
    pl.removeAllListeners('trackChanged');
    pl.pause();
    pl.destroy();
    pl.release();
  }
  pl = createAudioPlaylist({ sources: queue.map(source), updateInterval: 500, loop: loopMode(player.get().repeat) });
  if (volume != null) pl.volume = volume;
  pl.addListener('playlistStatusUpdate', onStatus);
  pl.addListener('trackChanged', ({ currentIndex }) => onTrackChanged(currentIndex));
  lockScreenOn = false;
  dead = false;
}

// After any stream error (slow server, lost signal) the native player goes idle and ignores every
// later song, so replace it: wait until the server really has the song, then carry on where it stopped.
let healing = false;
let healFor = '';
let heals = 0;
async function heal() {
  if (healing) return;
  healing = true;
  let why: string | null = '';
  try {
    for (;;) {
      const { queue, index, time } = player.get();
      const t = queue[index];
      if (!t || !dead) return;
      if (healFor !== t.id) [healFor, heals] = [t.id, 0];
      if (++heals > 5) {
        player.set({ buffering: false, playing: false });
        toast(why || "Can't play this song");
        keepRunning(false);
        if (!room && wanted && index < queue.length - 1) dispatch({ type: 'next' });
        return;
      }
      player.set({ buffering: true });
      if (!localUri(t.id)) {
        why = await songProblem(t.id, 60000).catch(() => '');
        if (!dead) return; // another song was started meanwhile
        if (why !== null) {
          await new Promise((done) => setTimeout(done, 1500 * heals));
          continue;
        }
      }
      if (player.get().queue[player.get().index]?.id !== t.id) continue;
      loadNative(queue, index);
      if (room) {
        phase = '';
        return void syncRoom();
      }
      await pl.seekTo(time);
      if (wanted) pl.play();
      return;
    }
  } finally {
    healing = false;
  }
}

function loadNative(queue: Track[], index: number) {
  ignoreTrackChange++;
  if (dead) build(queue);
  else {
    pl.clear();
    queue.forEach((t) => pl.add(source(t)));
  }
  nativeIds = queue.map((t) => t.id);
  if (index > 0) pl.skipTo(index);
  setTimeout(() => ignoreTrackChange--, 300);
  showTrack(queue[index]);
}

function skipNative(index: number) {
  if (dead) return loadNative(player.get().queue, index);
  ignoreTrackChange++;
  pl.skipTo(index);
  setTimeout(() => ignoreTrackChange--, 300);
  showTrack(player.get().queue[index]);
}

// The native player fails silently, so ask the server about streamed songs and say why if it can't.
function checkStream(t: Track) {
  if (localUri(t.id)) return;
  songProblem(t.id, 30000)
    .then((problem) => {
      if (problem && player.get().queue[player.get().index]?.id === t.id) toast(problem);
    })
    .catch(() => {});
}

// The server needs ~30s to unlock a song it has not seen, so ask it to start on the next ones
// while this one plays. With autoplay, fetch the up-next list early so there is a next song to warm.
function prepareNext(again = true) {
  const { queue, index } = player.get();
  const next = queue.slice(index + 1, index + 3).filter((t) => !localUri(t.id));
  if (next.length) prepareSongs(next.map((t) => t.id));
  else if (again && !room && index === queue.length - 1) void extendQueue().then((ok) => ok && prepareNext(false));
}

function showTrack(t?: Track) {
  if (!t) return;
  pushHistory(t);
  checkStream(t);
  prepareNext();
  if (!lockScreenOn) {
    pl.setActiveForLockScreen(true, meta(t), { showNextTrack: true, showPreviousTrack: true });
    lockScreenOn = true;
  } else pl.updateLockScreenMetadata(meta(t));
}

function appendNative(tracks: Track[]) {
  tracks.forEach((t) => pl.add(source(t)));
  nativeIds.push(...tracks.map((t) => t.id));
}

// ---------- status from native ----------

let fakeEndFor = '';
function onStatus(s: AudioPlaylistStatus & { error?: { message?: string } | null }) {
  const { queue, index } = player.get();
  keepRunning(s.playing || (wanted && (s.isBuffering || Boolean(s.error))) || Boolean(room && !room.paused));
  if (s.error) {
    dead = true;
    return void heal();
  }
  if (dead) return;
  if (heals && s.playing && !s.isBuffering && s.currentTime > 20) heals = 0;
  // YouTube audio is fragmented MP4 and some players read it as ~twice as long, then play silence.
  // Trust YouTube's length when they disagree, and move on when the real song is over.
  const meta = queue[index]?.duration || 0;
  const tooLong = meta > 0 && s.duration > meta * 1.25;
  if (tooLong && s.currentTime >= meta + 1 && fakeEndFor !== queue[index]?.id) {
    fakeEndFor = queue[index]?.id || '';
    if (player.get().repeat === 'one') dispatch({ type: 'seek', time: 0 });
    else if (room) remote?.({ type: 'ended', index });
    else if (index < queue.length - 1) dispatch({ type: 'next' });
    else if (player.get().autoplay) void extendQueue().then((ok) => ok && dispatch({ type: 'playIndex', index: index + 1 }));
    else dispatch({ type: 'pause' });
    return;
  }
  player.set({
    playing: s.playing,
    time: s.currentTime,
    duration: tooLong ? meta : s.duration || meta,
    buffering: s.isBuffering,
  });
  // autoplay: fetch more songs before the last one ends so the native player never runs dry
  if (!room && index === queue.length - 1 && s.duration > 0 && s.duration - s.currentTime < 30) void extendQueue();
  if (s.didJustFinish && index === queue.length - 1) {
    if (room) remote?.({ type: 'ended', index });
    else if (player.get().autoplay) void extendQueue().then((ok) => ok && dispatch({ type: 'playIndex', index: index + 1 }));
  }
}

function onTrackChanged(currentIndex: number) {
  // Slow phones deliver these late, when the player has already moved on; in a room that used to
  // restart the song for everyone.
  if (ignoreTrackChange > 0 || pl.currentIndex !== currentIndex) return;
  const prev = player.get().index;
  if (currentIndex === prev) return;
  if (room) {
    // the native player moved on its own (song ended, or lock-screen next): let the room decide
    pl.pause(); // no head start on the next song
    const nearEnd = player.get().duration - player.get().time < 3;
    remote?.(currentIndex === prev + 1 && nearEnd ? { type: 'ended', index: prev } : { type: 'playIndex', index: currentIndex });
    return;
  }
  player.set({ index: currentIndex, time: 0 });
  showTrack(player.get().queue[currentIndex]);
}

// ---------- autoplay ----------

let extending: string | null = null;
async function extendQueue() {
  const { queue, index, autoplay } = player.get();
  const cur = queue[index];
  if (!cur || !autoplay || extending === cur.id) return false;
  extending = cur.id;
  try {
    const items = await related(cur.id);
    const have = new Set(player.get().queue.map((t) => t.id));
    const more = items.filter((t) => !have.has(t.id)).slice(0, 15);
    if (!more.length) return false;
    player.set({ queue: [...player.get().queue, ...more] });
    appendNative(more);
    return true;
  } finally {
    extending = null;
  }
}

export function toggleAutoplay() {
  const on = !player.get().autoplay;
  player.set({ autoplay: on });
  AsyncStorage.setItem('sunaan:autoplay', on ? 'on' : 'off').catch(() => {});
}

export function cycleRepeat() {
  const next = ({ off: 'all', all: 'one', one: 'off' } as const)[player.get().repeat];
  player.set({ repeat: next });
  pl.loop = loopMode(next);
  AsyncStorage.setItem('sunaan:repeat', next).catch(() => {});
}

let unshuffled: Track[] | null = null;
export function toggleShuffle() {
  const { queue, index, shuffle } = player.get();
  const cur = queue[index];
  if (!cur) return;
  if (!shuffle) {
    unshuffled = queue;
    const rest = queue.filter((_, i) => i !== index);
    for (let i = rest.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [rest[i], rest[j]] = [rest[j], rest[i]];
    }
    dispatch({ type: 'reorder', queue: [cur, ...rest] });
  } else if (unshuffled) {
    const ids = new Set(queue.map((t) => t.id));
    dispatch({ type: 'reorder', queue: unshuffled.filter((t) => ids.has(t.id)) });
  }
  player.set({ shuffle: !shuffle });
}

// ---------- actions ----------

let remote: ((a: Action) => void) | null = null;
export const setRemote = (r: typeof remote) => (remote = r);

export function dispatch(a: Action) {
  if (a.type === 'pause') wanted = false;
  else if (a.type === 'play' || a.type === 'setQueue' || a.type === 'playIndex' || a.type === 'next' || a.type === 'prev') wanted = true;
  if (remote) {
    if (a.type === 'pause') pl.pause(); // instant; the room confirms for everyone
    remote(a);
  } else local(a);
}

function local(a: Action) {
  const { queue, index } = player.get();
  switch (a.type) {
    case 'setQueue':
      player.set({ queue: a.queue, index: a.index, time: 0 });
      loadNative(a.queue, a.index);
      return pl.play();
    case 'playIndex':
      player.set({ index: a.index, time: 0 });
      skipNative(a.index);
      return pl.play();
    case 'play':
      if (dead) {
        heals = 0;
        return void heal();
      }
      return pl.play();
    case 'pause':
      return pl.pause();
    case 'seek':
      return void pl.seekTo(a.time);
    case 'next':
    case 'ended':
      if (index < queue.length - 1) return local({ type: 'playIndex', index: index + 1 });
      return void extendQueue().then((ok) => ok && local({ type: 'playIndex', index: index + 1 }));
    case 'prev':
      if (player.get().time > 3 || index === 0) return void pl.seekTo(0);
      return local({ type: 'playIndex', index: index - 1 });
    case 'enqueue':
      player.set({ queue: [...queue, a.track] });
      appendNative([a.track]);
      if (!queue.length) local({ type: 'playIndex', index: 0 });
      return;
    case 'remove': {
      const q = queue.filter((_, i) => i !== a.index);
      ignoreTrackChange++;
      pl.remove(a.index);
      nativeIds.splice(a.index, 1);
      setTimeout(() => ignoreTrackChange--, 300);
      player.set({ queue: q, index: a.index < index ? index - 1 : Math.min(index, q.length - 1) });
      return;
    }
    case 'reorder': {
      const cur = queue[index];
      const i = Math.max(0, cur ? a.queue.findIndex((t) => t.id === cur.id) : 0);
      const at = player.get().time;
      const wasPlaying = player.get().playing;
      player.set({ queue: a.queue, index: i });
      loadNative(a.queue, i);
      void pl.seekTo(at);
      if (wasPlaying) pl.play();
      return;
    }
  }
}

// ---------- room sync (same scheme as the website) ----------
//
// The room waits until every phone has buffered the start spot, then the server picks a
// start moment slightly in the future and everyone starts together. After that, sync.ts
// keeps each phone in step.

let room: RoomState | null = null;
let serverNow = () => Date.now();
let startTimer: ReturnType<typeof setTimeout> | undefined;
let sendReady: ((seq: number) => void) | null = null;
let readySent = -1;
let quietUntil = 0;
let phase = '';
let rateNow = 1;
const sync = createSync();

export const setReadySender = (f: typeof sendReady) => (sendReady = f);

const sameQueue = (q: Track[]) => q.length === nativeIds.length && q.every((t, i) => t.id === nativeIds[i]);
const setRate = (r: number) => {
  if (r === rateNow) return;
  rateNow = r;
  pl.playbackRate = r;
};
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

export function applyRoom(rs: RoomState, now: () => number) {
  room = rs;
  serverNow = now;
  wanted = !rs.paused;
  const added = rs.queue.slice(nativeIds.length);
  if (added.length && nativeIds.length && nativeIds.every((id, i) => rs.queue[i]?.id === id)) appendNative(added); // songs added at the end: keep playing
  if (!sameQueue(rs.queue)) {
    phase = '';
    player.set({ queue: rs.queue, index: rs.index });
    pl.pause();
    if (rs.queue.length) loadNative(rs.queue, rs.index);
  } else if (pl.currentIndex !== rs.index) {
    phase = '';
    player.set({ queue: rs.queue, index: rs.index });
    skipNative(rs.index);
  } else {
    const moved = player.get().index !== rs.index;
    player.set({ queue: rs.queue, index: rs.index });
    if (moved) showTrack(rs.queue[rs.index]); // the native player got there first
  }
  void syncRoom();
}

export function leaveRoomPlayback() {
  room = null;
  readySent = -1;
  phase = '';
  clearTimeout(startTimer);
  setRate(1);
}

const target = (rs: RoomState) => (rs.paused || rs.waiting ? rs.position : (serverNow() - rs.startedAt) / 1000);

async function seekTo(t: number) {
  if (Math.abs(pl.currentTime - t) < 0.05) return;
  quietUntil = Date.now() + 1500;
  await pl.seekTo(Math.max(0, t)).catch(() => {});
}

// True once this spot can really play. Loading a song nobody has played can take half a minute.
async function buffered(still: () => boolean) {
  await sleep(250); // the player needs a moment to notice the seek
  for (const end = Date.now() + 45000; Date.now() < end && still(); await sleep(150)) {
    if (!dead && pl.isLoaded && !pl.isBuffering) return true;
  }
  return false;
}

async function syncRoom() {
  const rs = room;
  if (!rs || dead) return;
  if (!rs.queue[rs.index]) return pl.pause();
  // The server also reports things like someone joining. Only touch the music when it is about the music.
  const now = [rs.seq, rs.index, rs.paused, rs.waiting, rs.paused ? rs.position : rs.startedAt].join();
  if (now === phase) return;
  phase = now;
  clearTimeout(startTimer);
  sync.fresh();
  setRate(1);

  if (rs.paused) {
    pl.pause();
    if (Math.abs(pl.currentTime - rs.position) > 0.3) await seekTo(rs.position);
    return;
  }
  if (rs.waiting) {
    pl.pause();
    await seekTo(rs.position);
    const still = () => Boolean(room?.waiting && room.seq === rs.seq);
    if ((await buffered(still)) && still() && readySent !== rs.seq) {
      readySent = rs.seq;
      sendReady?.(rs.seq);
    }
    return;
  }
  const wait = rs.startedAt + rs.position * 1000 - serverNow();
  if (wait > 15) {
    pl.pause();
    await seekTo(rs.position);
    if (phase !== now) return;
    startTimer = setTimeout(() => pl.play(), Math.max(0, rs.startedAt + rs.position * 1000 - serverNow()));
    return;
  }
  if (Math.abs(pl.currentTime - target(rs)) > 0.3) await seekTo(target(rs) + sync.lead());
  if (phase === now) pl.play();
}

setInterval(() => {
  const rs = room;
  if (!rs || rs.paused || rs.waiting || dead || !pl?.playing || pl.isBuffering) return;
  if (Date.now() < quietUntil) return;
  const t = target(rs);
  if (t < 0) return;
  const fix = sync.step(Date.now(), pl.currentTime, t);
  setRate(fix.rate);
  if (fix.jump != null) void seekTo(fix.jump);
}, 500);
