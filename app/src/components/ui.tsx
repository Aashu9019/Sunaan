import { Ionicons } from '@expo/vector-icons';
import { BlurView } from 'expo-blur';
import { Image } from 'expo-image';
import { useEffect, type ReactNode } from 'react';
import { Dimensions, Platform, Pressable, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import Animated, {
  cancelAnimation,
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withSequence,
  withTiming,
} from 'react-native-reanimated';
import { player } from '../lib/player';
import { ui } from '../lib/ui';
import { artOf, type Track } from '../lib/types';
import { c } from '../theme';

export type IconName = keyof typeof Ionicons.glyphMap;
export const Icon = ({ name, size = 22, color = c.text }: { name: IconName; size?: number; color?: string }) => (
  <Ionicons name={name} size={size} color={color} />
);

// Live blur re-renders everything behind it on every frame, which is what made Android stutter.
// There, glass is a tint with a lit top edge over the already blurred artwork: same look, no cost.
const BLUR = Platform.OS === 'ios';

export function Glass({ style, children, strong, radius = 24 }: { style?: StyleProp<ViewStyle>; children?: ReactNode; strong?: boolean; radius?: number }) {
  return (
    <View style={[{ borderRadius: radius, overflow: 'hidden', borderWidth: StyleSheet.hairlineWidth, borderColor: c.edge, borderTopColor: 'rgba(255,255,255,0.26)' }, !BLUR && { backgroundColor: strong ? 'rgb(34,33,40)' : 'rgba(255,255,255,0.09)' }, style]}>
      {BLUR && (
        <BlurView
          intensity={strong ? 60 : 40}
          tint="dark"
          style={StyleSheet.absoluteFill}
        />
      )}
      {BLUR && <View style={[StyleSheet.absoluteFill, { backgroundColor: strong ? c.glassStrong : c.glass }]} />}
      {children}
    </View>
  );
}

// Blurred artwork that fills the screen. Blurred at 1/8 size and scaled up by the GPU.
export function Backdrop({ track, dim }: { track: Track; dim: number }) {
  const { width, height } = Dimensions.get('screen');
  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="none">
      <Image
        source={artOf(track)}
        style={{ width: width / 8, height: height / 8, transform: [{ scale: 8 }], transformOrigin: 'top left' }}
        blurRadius={9}
        contentFit="cover"
        transition={300}
      />
      <View style={[StyleSheet.absoluteFill, { backgroundColor: `rgba(7,7,10,${dim})` }]} />
    </View>
  );
}

const AnimatedPressable = Animated.createAnimatedComponent(Pressable);

// Button that dips on touch. The style goes on the pressable itself, so flex and size apply to
// the touch area too.
export function Tap({
  onPress,
  onLongPress,
  style,
  children,
  scale = 0.95,
  disabled,
  hitSlop,
  label,
}: {
  onPress?: () => void;
  onLongPress?: () => void;
  style?: StyleProp<ViewStyle>;
  children?: ReactNode;
  scale?: number;
  disabled?: boolean;
  hitSlop?: number;
  label?: string;
}) {
  const s = useSharedValue(1);
  const a = useAnimatedStyle(() => ({ transform: [{ scale: s.value }] }));
  return (
    <AnimatedPressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      onLongPress={onLongPress}
      disabled={disabled}
      hitSlop={hitSlop}
      onPressIn={() => (s.value = withTiming(scale, { duration: 70 }))}
      onPressOut={() => (s.value = withTiming(1, { duration: 150 }))}
      style={[style, disabled && { opacity: 0.35 }, a]}
    >
      {children}
    </AnimatedPressable>
  );
}

export function IconBtn({ name, onPress, size = 22, color, dim, style, label }: { label?: string; name: IconName; onPress?: () => void; size?: number; color?: string; dim?: boolean; style?: StyleProp<ViewStyle> }) {
  return (
    <Tap onPress={onPress} label={label ?? name.replace(/-/g, ' ')} scale={0.86} hitSlop={4} style={[{ width: 48, height: 48, alignItems: 'center', justifyContent: 'center', opacity: dim ? 0.55 : 1 }, style]}>
      <Icon name={name} size={size} color={color} />
    </Tap>
  );
}

export function Art({ uri, size, radius = 12, style }: { uri?: string; size: number; radius?: number; style?: StyleProp<ViewStyle> }) {
  return (
    <View style={[{ width: size, height: size, borderRadius: radius, overflow: 'hidden', backgroundColor: c.fill }, style]}>
      <Image source={uri} style={{ width: '100%', height: '100%' }} contentFit="cover" transition={120} recyclingKey={uri} cachePolicy="memory-disk" />
    </View>
  );
}

// Three bars on whatever is playing. They only bounce where asked (song lists) and in view: bars
// bouncing under the player or on every tile kept cheap phones drawing nonstop.
export function Eq({ id, live }: { id: string; live?: 'list' | 'queue' }) {
  const inView = ui.pick((s) => (live === 'queue' ? s.playerOpen : live === 'list' && !s.playerOpen));
  const active = player.pick((s) => s.queue[s.index]?.id === id);
  const playing = player.pick((s) => active && s.playing) && inView;
  if (!active) return null;
  return (
    <View style={{ flexDirection: 'row', alignItems: 'flex-end', height: 14, gap: 2, marginHorizontal: 6 }}>
      {[0, 1, 2].map((i) => (
        <Bar key={i} rest={[0.55, 1, 0.75][i]} delay={i * 160} playing={playing} />
      ))}
    </View>
  );
}

function Bar({ delay, playing, rest }: { delay: number; playing: boolean; rest: number }) {
  const h = useSharedValue(rest);
  useEffect(() => {
    if (!playing) {
      cancelAnimation(h);
      return;
    }
    const t = setTimeout(() => {
      h.value = withRepeat(withSequence(withTiming(1, { duration: 420 }), withTiming(0.3, { duration: 420 })), -1);
    }, delay);
    return () => {
      clearTimeout(t);
      cancelAnimation(h);
    };
  }, [playing]);
  const a = useAnimatedStyle(() => ({ transform: [{ scaleY: h.value }] }));
  return <Animated.View style={[{ width: 3, height: 14, borderRadius: 2, backgroundColor: c.accent, transformOrigin: 'bottom' }, a]} />;
}

// Loading placeholders: plain boxes inside one pulsing parent, so a full screen of them is one animation.
export function Pulse({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  const o = useSharedValue(0.5);
  useEffect(() => {
    o.value = withRepeat(withSequence(withTiming(1, { duration: 650 }), withTiming(0.5, { duration: 650 })), -1);
    return () => cancelAnimation(o);
  }, []);
  const a = useAnimatedStyle(() => ({ opacity: o.value }));
  return <Animated.View style={[style, a]}>{children}</Animated.View>;
}

export const Skeleton = ({ w, h, radius = 8, style }: { w: number | `${number}%`; h: number; radius?: number; style?: StyleProp<ViewStyle> }) => (
  <View style={[{ width: w, height: h, borderRadius: radius, backgroundColor: c.fill }, style]} />
);
