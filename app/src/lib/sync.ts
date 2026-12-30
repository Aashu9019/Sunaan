// Keeps one phone on the room's timeline. Same file in web/src/lib and app/src/lib.
//
// Every speed change or jump makes cheap phones click or rebuffer, so do as few as possible:
//  - look at the middle of five readings, because single readings jitter
//  - up to about a second off: pick one gentle speed and hold it until back in step
//  - further off: jump, aiming ahead by however long jumping took this phone last time,
//    and wait longer before each further jump so a slow phone never gets stuck jumping
export function createSync() {
  let readings: number[] = [];
  let rate = 1;
  let lead = 0.15;
  let jumpedAt = -Infinity;
  let gap = 4000;
  let learning = false;

  const fresh = () => {
    readings = [];
    rate = 1;
  };

  return {
    fresh,
    lead: () => lead,
    // Call about twice a second while the song is really playing. Times are in seconds, now in ms.
    step(now: number, current: number, target: number): { rate: number; jump?: number } {
      readings.push(current - target);
      if (readings.length < 5) return { rate };
      if (readings.length > 5) readings.shift();
      const off = [...readings].sort((a, b) => a - b)[2];
      const far = Math.abs(off);

      if (learning) {
        learning = false;
        lead = Math.max(0, Math.min(5, lead - off));
      }
      if (far < 0.15) gap = 4000;

      if (far > 1.2 && now - jumpedAt > gap) {
        jumpedAt = now;
        gap = Math.min(gap * 2, 30000);
        learning = true;
        fresh();
        return { rate, jump: Math.max(0, target + lead) };
      }

      const before = rate;
      if (rate === 1) {
        if (far > 0.05) rate = off > 0 ? (far > 0.4 ? 0.94 : 0.97) : far > 0.4 ? 1.06 : 1.03;
      } else if (far < 0.02 || off > 0 === rate > 1) rate = 1;
      if (rate !== before) readings = [];
      return { rate };
    },
  };
}
