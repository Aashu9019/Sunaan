import AsyncStorage from '@react-native-async-storage/async-storage';
import { io, type Socket } from 'socket.io-client';
import { applyRoom, leaveRoomPlayback, player, setReadySender, setRemote, type RoomState } from './player';
import { conn } from './server';
import { createStore } from './store';

export const roomStore = createStore({ code: null as string | null, members: [] as string[], connected: false });

let socket: Socket | null = null;
let offset = 0; // serverTime - localTime
let trusted = { rtt: Infinity, at: 0 };
let clockTimer: ReturnType<typeof setInterval> | undefined;
const serverNow = () => Date.now() + offset;

// NTP-style: keep the sample with the lowest round trip.
async function syncClock(s: Socket) {
  let best = Infinity;
  let found = offset;
  for (let i = 0; i < 10; i++) {
    const t0 = Date.now();
    const server: number = await s.timeout(3000).emitWithAck('time').catch(() => NaN);
    const t1 = Date.now();
    if (Number.isNaN(server)) continue;
    if (t1 - t0 < best) {
      best = t1 - t0;
      found = server + (t1 - t0) / 2 - t1;
    }
  }
  // A round taken on a bad connection must not move a clock that was measured on a good one.
  if (best > trusted.rtt + 40 && Date.now() - trusted.at < 5 * 60e3) return;
  if (best === Infinity) return;
  offset = found;
  trusted = { rtt: best, at: Date.now() };
}

export function randomCode() {
  const abc = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  return Array.from({ length: 4 }, () => abc[Math.floor(Math.random() * abc.length)]).join('');
}

export function joinRoom(code: string, name: string) {
  leaveRoom();
  code = code.toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (!code) return;
  const { base, token } = conn.get();
  const s = io(base, { transports: ['websocket'], auth: { t: token } });
  socket = s;
  roomStore.set({ code, members: [], connected: false });
  AsyncStorage.setItem('sunaan:room', code).catch(() => {});

  s.on('connect', async () => {
    trusted = { rtt: Infinity, at: 0 };
    await syncClock(s);
    const { queue, index, time } = player.get();
    s.emit('join', { code, name, seed: { queue, index, position: time } });
    roomStore.set({ connected: true });
  });
  s.on('disconnect', () => roomStore.set({ connected: false }));
  s.on('state', (rs: RoomState) => {
    roomStore.set({ members: rs.members });
    applyRoom(rs, serverNow);
  });

  setRemote((a) => s.emit('control', a));
  setReadySender((seq) => s.emit('ready', { seq }));
  clockTimer = setInterval(() => s.connected && syncClock(s), 30000);
}

export function leaveRoom() {
  if (!socket) return;
  clearInterval(clockTimer);
  socket.emit('leave');
  socket.disconnect();
  socket = null;
  setRemote(null);
  setReadySender(null);
  leaveRoomPlayback();
  AsyncStorage.removeItem('sunaan:room').catch(() => {});
  roomStore.set({ code: null, members: [], connected: false });
}
