import { memo, useCallback, useEffect, useState } from 'react';
import { Dimensions, FlatList, StyleSheet, Text, View } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, { FadeIn, interpolate, runOnJS, useAnimatedStyle, useSharedValue, withSpring, withTiming, ZoomIn } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { toggleLike, useLiked } from '../lib/library';
import { cycleRepeat, dispatch, player, toggleAutoplay, toggleShuffle } from '../lib/player';
import { roomStore } from '../lib/room';
import { artOf, fmt, type Track } from '../lib/types';
import { thump, tick, ui } from '../lib/ui';
import { c, spring } from '../theme';
import { Swell } from './Swell';
import { Art, Backdrop, Eq, Glass, Icon, IconBtn, Tap } from './ui';

const H = Dimensions.get('screen').height;

const useTrack = () => player.pick((s) => s.queue[s.index]);
const usePlaying = () => player.pick((s) => s.playing);
const togglePlay = () => dispatch({ type: player.get().playing ? 'pause' : 'play' });

export function MiniPlayer() {
  const t = useTrack();
  const playing = usePlaying();
  if (!t) return null;
  return (
    <Animated.View entering={FadeIn.duration(200)}>
      <Glass strong radius={22} style={st.mini}>
        <Tap scale={0.98} label="Open player" style={st.miniMain} onPress={() => ui.set({ playerOpen: true })}>
          <Art uri={t.thumb} size={46} radius={12} />
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text numberOfLines={1} style={st.title}>
              {t.title}
            </Text>
            <Text numberOfLines={1} style={st.sub}>
              {t.artist}
            </Text>
          </View>
        </Tap>
        <IconBtn
          label={playing ? 'Pause' : 'Play'}
          name={playing ? 'pause' : 'play'}
          size={27}
          onPress={() => {
            tick();
            togglePlay();
          }}
        />
        <IconBtn label="Next" name="play-skip-forward" size={22} onPress={() => (tick(), dispatch({ type: 'next' }))} />
        <MiniBar />
      </Glass>
    </Animated.View>
  );
}

// Whole percents only, so it re-renders at most a hundred times per song.
function MiniBar() {
  const p = player.pick((s) => (s.duration ? Math.min(100, Math.round((s.time / s.duration) * 100)) : 0));
  return <View style={[st.miniBar, { transform: [{ scaleX: p / 100 }] }]} />;
}

// Full screen player: slides up, follows your finger when you drag it down.
// It is built once, shortly after the first song starts, and then only slides, so opening is instant.
export function FullPlayer() {
  const open = ui.pick((s) => s.playerOpen);
  const hasTrack = Boolean(useTrack());
  const y = useSharedValue(H);
  const [mounted, setMounted] = useState(false);
  const [showQueue, setShowQueue] = useState(false);

  useEffect(() => {
    if (!hasTrack || mounted) return;
    const id = setTimeout(() => setMounted(true), 900);
    return () => clearTimeout(id);
  }, [hasTrack, mounted]);

  useEffect(() => {
    if (open) {
      setMounted(true);
      y.value = withSpring(0, spring);
    } else y.value = withTiming(H, { duration: 230 });
  }, [open]);

  const close = useCallback(() => ui.set({ playerOpen: false }), []);
  const toggleQueue = useCallback(() => setShowQueue((v) => !v), []);
  // Off while the queue shows, so scrolling the list never drags the player away.
  const pan = Gesture.Pan()
    .enabled(!showQueue)
    .activeOffsetY(12)
    .failOffsetX([-20, 20])
    .onUpdate((e) => {
      y.value = Math.max(0, e.translationY);
    })
    .onEnd((e) => {
      if (e.translationY > 140 || e.velocityY > 900) runOnJS(close)();
      else y.value = withSpring(0, spring);
    });

  const sheet = useAnimatedStyle(() => ({ transform: [{ translateY: y.value }] }));

  if (!mounted || !hasTrack) return null;
  return (
    <GestureDetector gesture={pan}>
      <Animated.View style={[StyleSheet.absoluteFill, st.full, sheet]} importantForAccessibility={open ? 'auto' : 'no-hide-descendants'}>
        <PlayerBody onClose={close} showQueue={showQueue} onQueue={toggleQueue} />
      </Animated.View>
    </GestureDetector>
  );
}

const PlayerBody = memo(function PlayerBody({ onClose, showQueue, onQueue }: { onClose: () => void; showQueue: boolean; onQueue: () => void }) {
  const t = useTrack();
  const { code, members } = roomStore.use();
  const autoplay = player.pick((s) => s.autoplay);
  const insets = useSafeAreaInsets();
  if (!t) return null;

  return (
    <View style={{ flex: 1, paddingTop: insets.top + 6, paddingBottom: insets.bottom + 14, paddingHorizontal: 24 }}>
      <Backdrop track={t} dim={0.58} />

      <View style={st.grabber} />
      <View style={st.top}>
        <IconBtn label="Close" name="chevron-down" size={26} onPress={onClose} />
        {code ? (
          <Glass radius={99} style={{ paddingHorizontal: 12, paddingVertical: 5 }}>
            <Text style={{ color: c.accent, fontWeight: '800', letterSpacing: 2, fontSize: 12 }}>
              {code} · {members.length}
            </Text>
          </Glass>
        ) : null}
        <View style={{ flexDirection: 'row' }}>
          <IconBtn label={`Autoplay ${autoplay ? 'on' : 'off'}`} name="infinite" dim={!autoplay} color={autoplay ? c.accent : c.text} onPress={toggleAutoplay} />
          <IconBtn label="Queue" name="list" dim={!showQueue} color={showQueue ? c.accent : c.text} onPress={onQueue} />
          <IconBtn label="More" name="ellipsis-horizontal" onPress={() => ui.set({ sheet: { track: t } })} />
        </View>
      </View>

      {showQueue ? <Queue /> : <Cover t={t} />}

      <View style={st.metaRow}>
        <View style={{ flex: 1 }}>
          <Text numberOfLines={1} style={st.bigTitle}>
            {t.title}
          </Text>
          <Text numberOfLines={1} style={st.sub}>
            {t.artist}
          </Text>
        </View>
        <Like track={t} />
      </View>

      <Seek />
      <Controls />
      <Swell />
    </View>
  );
});

// Artwork takes whatever room is left, so nothing is cut off on short screens.
function Cover({ t }: { t: Track }) {
  const playing = usePlaying();
  const [size, setSize] = useState(0);
  const scale = useSharedValue(playing ? 1 : 0.9);
  useEffect(() => {
    scale.value = withTiming(playing ? 1 : 0.9, { duration: 240 });
  }, [playing]);
  const a = useAnimatedStyle(() => ({ transform: [{ scale: scale.value }] }));
  return (
    <View
      style={st.artWrap}
      onLayout={(e) => {
        const { width, height } = e.nativeEvent.layout;
        setSize(Math.floor(Math.min(width, height - 20, 420)));
      }}
    >
      {size > 0 && (
        <Animated.View style={a}>
          <Art uri={artOf(t)} size={size} radius={24} />
        </Animated.View>
      )}
    </View>
  );
}

function Queue() {
  const queue = player.pick((s) => s.queue);
  const index = player.pick((s) => s.index);
  return (
    <FlatList
      style={{ flex: 1, marginVertical: 12 }}
      data={queue}
      keyExtractor={(q, i) => q.id + i}
      initialScrollIndex={Math.max(0, index - 1)}
      getItemLayout={(_, i) => ({ length: 64, offset: 64 * i, index: i })}
      initialNumToRender={8}
      maxToRenderPerBatch={8}
      windowSize={5}
      renderItem={({ item, index: i }) => <QueueRow item={item} i={i} active={i === index} />}
    />
  );
}

const QueueRow = memo(function QueueRow({ item, i, active }: { item: Track; i: number; active: boolean }) {
  return (
    <View style={[st.qRow, active && { backgroundColor: c.fill }]}>
      <Tap scale={0.98} style={st.qMain} onPress={() => dispatch({ type: 'playIndex', index: i })}>
        <Art uri={item.thumb} size={44} radius={8} />
        <View style={{ flex: 1 }}>
          <Text numberOfLines={1} style={[st.title, active && { color: c.accent }]}>
            {item.title}
          </Text>
          <Text numberOfLines={1} style={st.sub}>
            {item.artist}
          </Text>
        </View>
        <Eq id={item.id} live="queue" />
      </Tap>
      <IconBtn label="Remove" name="close" size={18} dim onPress={() => dispatch({ type: 'remove', index: i })} />
    </View>
  );
});

function Controls() {
  const playing = usePlaying();
  const shuffle = player.pick((s) => s.shuffle);
  const repeat = player.pick((s) => s.repeat);
  return (
    <View style={st.controls}>
      <IconBtn label="Shuffle" name="shuffle" size={24} dim={!shuffle} color={shuffle ? c.accent : c.text} onPress={() => (tick(), toggleShuffle())} />
      <IconBtn label="Previous" name="play-skip-back" size={32} style={st.skip} onPress={() => (tick(), dispatch({ type: 'prev' }))} />
      <Tap
        scale={0.92}
        label={playing ? 'Pause' : 'Play'}
        style={st.playBig}
        onPress={() => {
          thump();
          togglePlay();
        }}
      >
        <Icon name={playing ? 'pause' : 'play'} size={36} color={c.accentInk} />
      </Tap>
      <IconBtn label="Next" name="play-skip-forward" size={32} style={st.skip} onPress={() => (tick(), dispatch({ type: 'next' }))} />
      <View>
        <IconBtn label={`Repeat ${repeat}`} name="repeat" size={24} dim={repeat === 'off'} color={repeat !== 'off' ? c.accent : c.text} onPress={() => (tick(), cycleRepeat())} />
        {repeat === 'one' && <Text style={st.one}>1</Text>}
      </View>
    </View>
  );
}

function Like({ track }: { track: Track }) {
  const liked = useLiked(track.id);
  const [pop, setPop] = useState(0);
  return (
    <Tap
      scale={0.8}
      onPress={() => {
        thump();
        setPop((n) => n + 1);
        toggleLike(track);
      }}
      label={liked ? 'Unlike' : 'Like'}
      style={{ width: 48, height: 48, alignItems: 'center', justifyContent: 'center' }}
    >
      <Animated.View key={pop} entering={pop ? ZoomIn.duration(240) : undefined}>
        <Icon name={liked ? 'heart' : 'heart-outline'} size={28} color={liked ? c.like : c.muted} />
      </Animated.View>
    </Tap>
  );
}

// Seek bar: tap to jump, drag to scrub. The fill moves on the UI thread; React only updates the clock.
function Seek() {
  // Nothing to draw while the player is closed, so do not follow the clock then.
  const open = ui.pick((s) => s.playerOpen);
  const time = player.pick((s) => (open ? s.time : 0));
  const duration = player.pick((s) => s.duration);
  const buffering = player.pick((s) => s.buffering);
  const [w, setW] = useState(1);
  const [scrub, setScrub] = useState<number | null>(null);
  const active = useSharedValue(0);
  const p = useSharedValue(0);
  const lastSec = useSharedValue(-1);
  const shown = scrub ?? time;

  useEffect(() => {
    if (scrub == null) p.value = duration ? Math.min(1, time / duration) : 0;
  }, [time, duration, scrub]);

  const follow = (x: number) => {
    'worklet';
    p.value = Math.max(0, Math.min(1, x / w));
    const sec = Math.floor(p.value * duration);
    if (sec !== lastSec.value) {
      lastSec.value = sec;
      runOnJS(setScrub)(sec);
    }
  };
  // Tap and drag are separate gestures because a quick tap never activates a pan on Android.
  const pan = Gesture.Pan()
    .activeOffsetX([-3, 3])
    .onStart((e) => {
      active.value = withTiming(1, { duration: 120 });
      lastSec.value = -1;
      follow(e.x);
    })
    .onUpdate((e) => follow(e.x))
    .onEnd(() => runOnJS(commit)(p.value * duration))
    .onFinalize(() => {
      active.value = withTiming(0, { duration: 160 });
    });
  const tap = Gesture.Tap()
    .maxDuration(600)
    .onEnd((e, ok) => {
      if (!ok) return;
      p.value = Math.max(0, Math.min(1, e.x / w));
      runOnJS(commit)(p.value * duration);
    });
  const seek = Gesture.Exclusive(pan, tap);
  function commit(t: number) {
    setScrub(t);
    dispatch({ type: 'seek', time: t });
    setTimeout(() => setScrub(null), 600);
  }
  const track = useAnimatedStyle(() => ({ transform: [{ scaleY: interpolate(active.value, [0, 1], [1, 1.8]) }] }));
  const fill = useAnimatedStyle(() => ({ transform: [{ translateX: (p.value - 1) * w }] }));

  return (
    <View>
      <GestureDetector gesture={seek}>
        <View style={{ height: 34, justifyContent: 'center' }} onLayout={(e) => setW(e.nativeEvent.layout.width)}>
          <Animated.View style={[st.seekTrack, buffering && { opacity: 0.6 }, track]}>
            <Animated.View style={[st.seekFill, fill]} />
          </Animated.View>
        </View>
      </GestureDetector>
      <View style={st.times}>
        <Text style={st.time}>{fmt(shown)}</Text>
        <Text style={st.time}>-{fmt(Math.max(0, duration - shown))}</Text>
      </View>
    </View>
  );
}

const st = StyleSheet.create({
  mini: { flexDirection: 'row', alignItems: 'center', padding: 6, paddingLeft: 8 },
  miniMain: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 10 },
  miniBar: { position: 'absolute', left: 0, right: 0, bottom: 0, transformOrigin: 'left', height: 2, backgroundColor: c.accent },
  title: { color: c.text, fontSize: 15, fontWeight: '600' },
  sub: { color: c.muted, fontSize: 13 },
  full: { backgroundColor: c.bg, overflow: 'hidden', zIndex: 20 },
  grabber: { alignSelf: 'center', width: 38, height: 5, borderRadius: 3, backgroundColor: 'rgba(255,255,255,0.35)' },
  top: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginHorizontal: -10, marginTop: 4 },
  artWrap: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  metaRow: { flexDirection: 'row', alignItems: 'center', marginBottom: 10 },
  bigTitle: { color: c.text, fontSize: 23, fontWeight: '800', letterSpacing: -0.5 },
  seekTrack: { height: 5, borderRadius: 5, backgroundColor: 'rgba(255,255,255,0.2)', overflow: 'hidden' },
  seekFill: { height: '100%', width: '100%', borderRadius: 5, backgroundColor: c.text },
  times: { flexDirection: 'row', justifyContent: 'space-between' },
  time: { color: c.muted, fontSize: 12, fontVariant: ['tabular-nums'] },
  controls: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 10, marginHorizontal: -8 },
  playBig: { width: 76, height: 76, borderRadius: 38, alignItems: 'center', justifyContent: 'center', backgroundColor: c.accent },
  skip: { width: 60, height: 60 },
  one: { position: 'absolute', top: 6, right: 4, fontSize: 9, fontWeight: '900', color: c.accentInk, backgroundColor: c.accent, borderRadius: 6, paddingHorizontal: 3, overflow: 'hidden' },
  qRow: { flexDirection: 'row', alignItems: 'center', height: 64, paddingLeft: 8, borderRadius: 14 },
  qMain: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 12 },
});
