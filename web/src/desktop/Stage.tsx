import { useEffect, useRef, useState } from 'react';
import type { Track } from '../lib/db';
import { audio, dispatch, player } from '../lib/player';
import { shell, web } from './shell';
import { bright, colours, cover, readLyrics, useTrack, view, type Lyrics, type Rgb } from './state';

const VERT = 'attribute vec2 p;void main(){gl_Position=vec4(p,0.,1.);}';
const FRAG = `precision mediump float;uniform vec2 r;uniform float t,b;uniform vec3 c[4];
void main(){vec2 p=gl_FragCoord.xy/r.y,q=p*1.5;
for(int i=1;i<4;i++){float f=float(i);q+=vec2(sin(q.y*1.3*f+t*.23+f),cos(q.x*1.1*f-t*.19+f*2.))*.6/f;}
float x=.5+.5*sin(q.x*1.7+t*.11),y=.5+.5*cos(q.y*1.9-t*.13),z=.5+.5*sin((q.x+q.y)*1.2);
vec3 k=mix(mix(c[3],c[1],x),mix(c[2],c[0],y),z);
vec2 v=gl_FragCoord.xy/r-.5;
gl_FragColor=vec4(k*(.4+.22*b)*(1.-dot(v,v)*.9),1.);}`;

// Drawn at an eighth of the size and stretched: it is only soft colour, so nobody can tell, and the
// graphics chip barely notices.
function paintbox(canvas: HTMLCanvasElement) {
  const gl = canvas.getContext('webgl', { alpha: false, antialias: false, depth: false, powerPreference: 'low-power' });
  if (!gl) return null;
  const prog = gl.createProgram()!;
  for (const [kind, src] of [[gl.VERTEX_SHADER, VERT], [gl.FRAGMENT_SHADER, FRAG]] as const) {
    const s = gl.createShader(kind)!;
    gl.shaderSource(s, src);
    gl.compileShader(s);
    gl.attachShader(prog, s);
  }
  gl.linkProgram(prog);
  gl.useProgram(prog);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.bindAttribLocation(prog, 0, 'p');
  gl.vertexAttribPointer(gl.getAttribLocation(prog, 'p'), 2, gl.FLOAT, false, 0, 0);
  const at = (n: string) => gl.getUniformLocation(prog, n);
  const [r, t, b, c] = [at('r'), at('t'), at('b'), at('c')];
  return {
    draw(time: number, beat: number, mix: Float32Array) {
      const w = Math.max(1, innerWidth >> 3);
      const h = Math.max(1, innerHeight >> 3);
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
        gl.viewport(0, 0, w, h);
      }
      gl.uniform2f(r, w, h);
      gl.uniform1f(t, time);
      gl.uniform1f(b, beat);
      gl.uniform3fv(c, mix);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    },
    end: () => gl.getExtension('WEBGL_lose_context')?.loseContext(),
  };
}

// Listens to a copy of the sound, so playback itself never goes through here.
function listener() {
  const ctx = new AudioContext({ latencyHint: 'playback' });
  const an = ctx.createAnalyser();
  an.fftSize = 512;
  an.smoothingTimeConstant = 0.78;
  const bins = new Uint8Array(an.frequencyBinCount);
  let from: MediaStreamAudioSourceNode | null = null;
  const attach = () => {
    from?.disconnect();
    from = null;
    try {
      const s: MediaStream = (audio as any).captureStream();
      if (!s.getAudioTracks().length) return;
      from = ctx.createMediaStreamSource(s);
      from.connect(an);
    } catch {}
  };
  attach();
  audio.addEventListener('playing', attach);
  return {
    read() {
      an.getByteFrequencyData(bins);
      return bins;
    },
    end() {
      audio.removeEventListener('playing', attach);
      from?.disconnect();
      void ctx.close();
    },
  };
}

const POINTS = 180;
// The cover's rounded square, pushed outwards by the sound: low notes at the bottom, high at the top.
function aura(g: CanvasRenderingContext2D, size: number, half: number, level: Float32Array, tint: Rgb) {
  g.clearRect(0, 0, size, size);
  for (const [reach, alpha, width] of [[1, 0.9, 2], [0.62, 0.4, 1.5], [0.3, 0.22, 1.5]]) {
    g.beginPath();
    for (let i = 0; i <= POINTS; i++) {
      const a = (i / POINTS) * Math.PI * 2 + Math.PI / 2;
      const [x, y] = [Math.cos(a), Math.sin(a)];
      const edge = half / (Math.abs(x) ** 7 + Math.abs(y) ** 7) ** (1 / 7);
      const side = 1 - Math.abs(1 - (2 * (i % POINTS)) / POINTS);
      const d = edge + 9 + level[Math.round(side * (level.length - 1))] * reach * half * 0.24;
      g.lineTo(size / 2 + x * d, size / 2 + y * d);
    }
    g.strokeStyle = `rgba(${tint},${alpha})`;
    g.lineWidth = width;
    g.stroke();
  }
}

function useVisuals(back: React.RefObject<HTMLCanvasElement>, ring: React.RefObject<HTMLCanvasElement>, art: React.RefObject<HTMLImageElement>, track: Track) {
  const awake = shell.pick((s) => s.awake);
  const calm = view.pick((v) => v.calm);
  const playing = player.pick((p) => p.playing);
  const goal = useRef<Rgb[]>([]);
  const mix = useRef(new Float32Array(12));
  const clock = useRef(Math.random() * 100);
  const gl = useRef<ReturnType<typeof paintbox>>(null);

  useEffect(() => {
    const canvas = back.current!;
    gl.current = paintbox(canvas);
    const lost = (e: Event) => e.preventDefault();
    const found = () => (gl.current = paintbox(canvas));
    canvas.addEventListener('webglcontextlost', lost);
    canvas.addEventListener('webglcontextrestored', found);
    return () => {
      canvas.removeEventListener('webglcontextlost', lost);
      canvas.removeEventListener('webglcontextrestored', found);
    };
  }, []);

  useEffect(() => {
    let live = true;
    void colours(track).then((c) => {
      if (!live) return;
      goal.current = c;
      if (!mix.current.some(Boolean) || calm || !playing) {
        c.forEach((rgb, i) => rgb.forEach((v, j) => (mix.current[i * 3 + j] = v / 255)));
        gl.current?.draw(clock.current, 0, mix.current);
      }
    });
    return () => void (live = false);
  }, [track.id, calm, playing]);

  useEffect(() => {
    if (!awake) return;
    const redraw = () => gl.current?.draw(clock.current, 0, mix.current);
    redraw();
    addEventListener('resize', redraw);
    const g = ring.current!.getContext('2d')!;
    if (calm || !playing) {
      g.clearRect(0, 0, 9999, 9999);
      return () => removeEventListener('resize', redraw);
    }
    const ears = listener();
    const level = new Float32Array(48);
    let beat = 0;
    let last = 0;
    let id = 0;
    const frame = (now: number) => {
      id = requestAnimationFrame(frame);
      if (now - last < 32) return; // 30 a second is plenty for this
      const dt = Math.min(0.1, (now - last) / 1000);
      last = now;
      goal.current.forEach((rgb, i) => rgb.forEach((v, j) => (mix.current[i * 3 + j] += (v / 255 - mix.current[i * 3 + j]) * 0.05)));
      const bins = ears.read();
      for (let i = 0; i < level.length; i++) level[i] = (bins[Math.floor(1 + (i / level.length) ** 1.7 * 150)] / 255) ** 2;
      const bass = (bins[1] + bins[2] + bins[3]) / 765;
      beat += (bass * bass - beat) * 0.3;
      clock.current += dt * (0.7 + beat);
      gl.current?.draw(clock.current, beat, mix.current);
      const half = art.current!.offsetWidth / 2;
      const size = Math.round(half * 3);
      if (g.canvas.width !== size) g.canvas.width = g.canvas.height = size;
      aura(g, size, half, level, bright(goal.current[0] ?? [255, 181, 71]));
      art.current!.style.scale = String(1 + beat * 0.018);
    };
    id = requestAnimationFrame(frame);
    return () => {
      cancelAnimationFrame(id);
      removeEventListener('resize', redraw);
      ears.end();
    };
  }, [awake, calm, playing]);
}

const words = new Map<string, Lyrics | null>();
async function findLyrics(t: Track): Promise<Lyrics | null> {
  if (words.has(t.id)) return words.get(t.id)!;
  const q = (extra: object) => new URLSearchParams({ artist_name: t.artist.split(',')[0], track_name: t.title.replace(/\s*[([].*$/, '') || t.title, ...extra });
  const exact = await web(`https://lrclib.net/api/get?${q({ duration: String(t.duration) })}`);
  let out = exact.ok ? readLyrics(await exact.json()) : null;
  if (!out?.synced) {
    const r = await web(`https://lrclib.net/api/search?${q({})}`);
    const rows: { duration: number; syncedLyrics?: string }[] = r.ok ? await r.json() : [];
    const near = rows.filter((x) => Math.abs(x.duration - t.duration) < 4);
    out = readLyrics(near.find((x) => x.syncedLyrics)) ?? out ?? readLyrics(near[0]);
  }
  words.set(t.id, out);
  return out;
}

function Words({ track }: { track: Track }) {
  const [found, setFound] = useState<Lyrics | null | undefined>(words.get(track.id));
  const [line, setLine] = useState(-1);
  const [shift, setShift] = useState(0);
  const list = useRef<HTMLDivElement>(null);
  const awake = shell.pick((s) => s.awake);
  useEffect(() => {
    let live = true;
    setFound(words.get(track.id));
    setLine(-1);
    findLyrics(track).then((l) => live && setFound(l), () => live && setFound(null));
    return () => void (live = false);
  }, [track.id]);
  useEffect(() => {
    if (!found?.synced || !awake) return;
    const id = setInterval(() => {
      let i = found.lines.length - 1;
      while (i >= 0 && found.lines[i].at > audio.currentTime + 0.25) i--;
      setLine(i);
    }, 150);
    return () => clearInterval(id);
  }, [found, awake]);
  useEffect(() => {
    const el = list.current?.children[Math.max(0, line)] as HTMLElement | undefined;
    if (el && found?.synced) setShift(el.offsetTop + el.offsetHeight / 2);
  }, [line, found]);
  if (found === undefined) return <div className="words" />;
  if (!found) return <div className="words none">No lyrics</div>;
  if (!found.synced) return <div className="words plain">{found.lines.map((l, i) => <p key={i}>{l.text || ' '}</p>)}</div>;
  return (
    <div className="words">
      <div ref={list} className="roll" style={{ transform: `translateY(${-shift}px)` }}>
        {found.lines.map((l, i) => (
          <button key={i} className={i === line ? 'now' : i < line ? 'past' : ''} style={{ transitionDelay: `${Math.min(6, Math.abs(i - line)) * 18}ms` }} onClick={() => dispatch({ type: 'seek', time: l.at })}>
            {l.text || '♪'}
          </button>
        ))}
      </div>
    </div>
  );
}

export function Stage() {
  const t = useTrack()!;
  const lyrics = view.pick((v) => v.lyrics);
  const back = useRef<HTMLCanvasElement>(null);
  const ring = useRef<HTMLCanvasElement>(null);
  const art = useRef<HTMLImageElement>(null);
  const [idle, setIdle] = useState(false);
  useVisuals(back, ring, art, t);
  useEffect(() => {
    let id = 0;
    const wake = () => {
      setIdle(false);
      clearTimeout(id);
      id = window.setTimeout(() => setIdle(true), 3500);
    };
    wake();
    addEventListener('pointermove', wake);
    addEventListener('keydown', wake);
    return () => {
      clearTimeout(id);
      removeEventListener('pointermove', wake);
      removeEventListener('keydown', wake);
    };
  }, []);
  useEffect(() => {
    document.body.classList.toggle('idle', idle);
    return () => document.body.classList.remove('idle');
  }, [idle]);
  return (
    <section className={`stage${lyrics ? ' with-words' : ''}`}>
      <canvas ref={back} className="flow" />
      <div className="centre">
        <div className="disc">
          <canvas ref={ring} />
          <img ref={art} src={cover(t, 440)} alt="" draggable={false} />
        </div>
        <div className="big-names" key={t.id}>
          <h1>{t.title}</h1>
          <p>{t.artist}</p>
        </div>
      </div>
      {lyrics && <Words track={t} />}
    </section>
  );
}
