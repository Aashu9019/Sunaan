import { requireOptionalNativeModule } from 'expo';
import { AppRegistry } from 'react-native';
import { api, timedFetch } from './server';

type Native = {
  url(id: string): string;
  prepare(ids: string[]): void;
  runInBackground(task: string): void;
};

// Android: songs come straight from YouTube to this phone (modules/youtube). Anywhere else: our server.
const native = requireOptionalNativeModule<Native>('SunaanYoutube');

export const songUrl = (id: string) => native?.url(id) ?? api(`/api/stream/${id}`);

export function prepareSongs(ids: string[]) {
  if (native) native.prepare(ids);
  else fetch(api(`/api/prepare?ids=${ids.join(',')}`)).catch(() => {});
}

// Null when the song can be played, otherwise what to tell the listener.
export async function songProblem(id: string, ms: number) {
  const r = await timedFetch(songUrl(id), { headers: { range: 'bytes=0-1' } }, ms);
  if (r.ok) return null;
  if (native) return (await r.text().catch(() => '')).slice(0, 140) || "Can't play this song";
  return r.status === 502 ? 'YouTube is blocking the server right now' : r.status === 401 ? 'Group key needed' : "Can't play this song";
}

// While music plays, keep our own timers going with the screen locked: rooms and recovery need them.
const TASK = 'SunaanPlaying';
let release: (() => void)[] = [];
let running = false;
AppRegistry.registerHeadlessTask(TASK, () => () => new Promise<void>((done) => (running ? release.push(done) : done())));

export function keepRunning(on: boolean) {
  if (!native || on === running) return;
  running = on;
  if (on) native.runInBackground(TASK);
  else {
    release.forEach((done) => done());
    release = [];
  }
}
