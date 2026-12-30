import { useEffect, useMemo, useRef, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, { runOnJS, useAnimatedStyle, useSharedValue, withTiming, type SharedValue } from 'react-native-reanimated';
import { tick } from '../lib/ui';
import { getVolume, onVolume, setVolume } from '../lib/volume';
import { c } from '../theme';
import { Glass, IconBtn } from './ui';

// Volume drawn as a crescendo mark: quiet dots on the left opening into tall bars on the right.
// Slide anywhere and a wave rides the current level. Everything that moves is a transform or
// opacity on the UI thread, and nothing runs while it is idle.
const N = 30;
const H = 40;

export function Swell() {
  const v = useSharedValue(getVolume());
  const press = useSharedValue(0);
  const w = useSharedValue(1);
  const from = useSharedValue(0);
  const sent = useSharedValue(-1);
  const [shown, setShown] = useState(() => Math.round(getVolume() * 100));
  const [held, setHeld] = useState(false);
  const busyUntil = useRef(0); // ignore the phone echoing our own change back
  const before = useRef(0.4); // level to return to after mute

  useEffect(() => {
    const sync = (x: number) => {
      if (Date.now() < busyUntil.current) return;
      v.value = withTiming(x, { duration: 140 });
      setShown(Math.round(x * 100));
    };
    sync(getVolume());
    return onVolume(sync);
  }, []);

  const apply = (x: number) => {
    busyUntil.current = Date.now() + 500;
    const pct = Math.round(x * 100);
    setShown((old) => {
      if (Math.floor(old / 10) !== Math.floor(pct / 10)) tick();
      return pct;
    });
    setVolume(x);
  };

  const mute = () => {
    const next = shown > 0 ? 0 : before.current;
    if (shown > 0) before.current = shown / 100;
    v.value = withTiming(next, { duration: 220 });
    apply(next);
  };

  const gesture = useMemo(() => {
    const send = (x: number) => {
      'worklet';
      const step = Math.round(x * 50);
      if (step === sent.value) return;
      sent.value = step;
      runOnJS(apply)(x);
    };
    // Dragging moves from the current level, so a touch never makes it suddenly loud. A tap jumps.
    const pan = Gesture.Pan()
      .activeOffsetX([-4, 4])
      .failOffsetY([-14, 14])
      .onStart(() => {
        from.value = v.value;
        sent.value = -1;
        press.value = withTiming(1, { duration: 140 });
        runOnJS(setHeld)(true);
      })
      .onUpdate((e) => {
        v.value = Math.max(0, Math.min(1, from.value + e.translationX / w.value));
        send(v.value);
      })
      .onFinalize(() => {
        press.value = withTiming(0, { duration: 260 });
        runOnJS(setHeld)(false);
      });
    const tap = Gesture.Tap().onEnd((e, ok) => {
      if (!ok) return;
      const x = Math.max(0, Math.min(1, e.x / w.value));
      v.value = withTiming(x, { duration: 220 });
      runOnJS(apply)(x);
    });
    return Gesture.Exclusive(pan, tap);
  }, []);

  return (
    <Glass radius={26} style={st.wrap}>
      <IconBtn label={shown ? 'Mute' : 'Unmute'} name={shown === 0 ? 'volume-mute' : shown < 50 ? 'volume-low' : 'volume-high'} size={22} color={shown ? c.text : c.accent} onPress={mute} />
      <GestureDetector gesture={gesture}>
        <View
          style={st.bars}
          onLayout={(e) => (w.value = e.nativeEvent.layout.width)}
          accessible
          accessibilityRole="adjustable"
          accessibilityLabel="Volume"
          accessibilityValue={{ min: 0, max: 100, now: shown }}
          accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
          onAccessibilityAction={(e) => {
            const x = Math.max(0, Math.min(1, shown / 100 + (e.nativeEvent.actionName === 'increment' ? 0.1 : -0.1)));
            v.value = x;
            apply(x);
          }}
        >
          {Array.from({ length: N }, (_, i) => (
            <Bar key={i} at={i / (N - 1)} v={v} press={press} />
          ))}
        </View>
      </GestureDetector>
      <Text style={[st.pct, held && { color: c.accent }]}>{shown}</Text>
    </Glass>
  );
}

function Bar({ at, v, press }: { at: number; v: SharedValue<number>; press: SharedValue<number> }) {
  const base = 0.1 + 0.62 * Math.pow(at, 1.25);
  const a = useAnimatedStyle(() => {
    const d = at - v.value;
    const lit = v.value > 0 && d <= 0.001;
    const crest = press.value * 0.36 * Math.exp(-(d * d) / 0.009);
    return { opacity: lit ? 1 : 0.24, transform: [{ scaleY: Math.min(1, base * (lit ? 1 : 0.7) + crest) }] };
  });
  return <Animated.View style={[st.bar, a]} />;
}

const st = StyleSheet.create({
  wrap: { flexDirection: 'row', alignItems: 'center', height: 54, marginTop: 14, paddingLeft: 3, paddingRight: 14 },
  bars: { flex: 1, height: 54, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 4 },
  bar: { width: 3.5, height: H, borderRadius: 2, backgroundColor: c.accent },
  pct: { width: 34, textAlign: 'right', color: c.muted, fontSize: 13, fontWeight: '700', fontVariant: ['tabular-nums'] },
});
