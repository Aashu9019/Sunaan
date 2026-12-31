import AsyncStorage from '@react-native-async-storage/async-storage';
import * as NavigationBar from 'expo-navigation-bar';
import { StatusBar } from 'expo-status-bar';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, BackHandler, Platform, StyleSheet, Text, View } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import Animated, { Easing, FadeIn, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { SafeAreaProvider, useSafeAreaInsets } from 'react-native-safe-area-context';
import KeyForm from './src/components/KeyForm';
import { ActionSheet, AskModal, Toast } from './src/components/Overlays';
import { FullPlayer, MiniPlayer } from './src/components/Player';
import { Backdrop, Glass, Icon, Tap, type IconName } from './src/components/ui';
import { loadHistory } from './src/lib/history';
import { loadLibrary } from './src/lib/library';
import { initPlayer, player } from './src/lib/player';
import { joinRoom, roomStore } from './src/lib/room';
import { conn, connect, initServer } from './src/lib/server';
import { tick, ui } from './src/lib/ui';
import { direct } from './src/lib/youtube';
import Home from './src/screens/Home';
import Library from './src/screens/Library';
import Room from './src/screens/Room';
import Search from './src/screens/Search';
import { c } from './src/theme';

const TABS: { id: 'home' | 'search' | 'library' | 'room'; icon: IconName; on: IconName }[] = [
  { id: 'home', icon: 'home-outline', on: 'home' },
  { id: 'search', icon: 'search-outline', on: 'search' },
  { id: 'library', icon: 'library-outline', on: 'library' },
  { id: 'room', icon: 'people-outline', on: 'people' },
];

// Created once, so switching tabs never re-renders the screens themselves.
const SCREENS = { home: <Home />, search: <Search />, library: <Library />, room: <Room /> };

export default function App() {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    (async () => {
      await Promise.all([loadLibrary(), loadHistory(), initPlayer()]);
      setReady(true);
      if (roomStore.get().code) return; // the app was only swiped away: still in the room
      await initServer();
      const [room, name] = await Promise.all([AsyncStorage.getItem('sunaan:room'), AsyncStorage.getItem('sunaan:name')]);
      if (direct && !(room && name)) return; // nothing needs a server yet
      await connect();
      if (room && name && conn.get().status === 'ok') joinRoom(room, name);
    })();
    if (Platform.OS === 'android') NavigationBar.setStyle('light');
  }, []);

  return (
    <GestureHandlerRootView style={{ flex: 1, backgroundColor: c.bg }}>
      <SafeAreaProvider>
        <StatusBar style="light" />
        {ready ? <Shell /> : <View style={{ flex: 1, backgroundColor: c.bg }} />}
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}

function Shell() {
  const { status } = conn.use();
  useEffect(() => {
    // Back closes what is on top first, then returns to Home, then leaves the app.
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      const { sheet, playerOpen, tab } = ui.get();
      if (sheet) ui.set({ sheet: null });
      else if (playerOpen) ui.set({ playerOpen: false });
      else if (tab !== 'home') ui.set({ tab: 'home' });
      else return false;
      return true;
    });
    return () => sub.remove();
  }, []);
  // Listening alone needs no server. Reach for it when a shared part of the app is opened.
  const shared = ui.pick((s) => s.tab === 'library' || s.tab === 'room');
  useEffect(() => {
    const now = conn.get().status;
    if (direct && shared && (now === 'init' || now === 'offline')) void connect();
  }, [shared]);
  if (status === 'locked' && !direct) return <Lock />;
  return (
    <View style={{ flex: 1 }}>
      <Ambient />
      <Screens />
      <Dock status={status} />
      <FullPlayer />
      <ActionSheet />
      <AskModal />
      <Toast />
    </View>
  );
}

// Blurred artwork of the current song behind everything, so the glass has colour.
function Ambient() {
  const t = player.pick((s) => s.queue[s.index]);
  return t ? <Backdrop track={t} dim={0.78} /> : null;
}

// All tabs stay mounted (keeps scroll position and search results); hidden ones use display:none
// so Android never routes touches or scrolls to them. A tab is first built when you open it.
function Screens() {
  const tab = ui.pick((s) => s.tab);
  const insets = useSafeAreaInsets();
  const seen = useRef(new Set<string>()).current;
  seen.add(tab);
  return (
    <View style={{ flex: 1, paddingTop: insets.top }}>
      {TABS.map(({ id }) => (
        <View key={id} style={[{ flex: 1 }, tab !== id && st.hidden]}>
          {seen.has(id) && SCREENS[id]}
        </View>
      ))}
    </View>
  );
}

function Dock({ status }: { status: string }) {
  const tab = ui.pick((s) => s.tab);
  const code = roomStore.pick((s) => s.code);
  const insets = useSafeAreaInsets();
  const [w, setW] = useState(0);
  const i = TABS.findIndex((x) => x.id === tab);
  const x = useSharedValue(0);
  useEffect(() => {
    x.value = withTiming((i * w) / 4, { duration: 220, easing: Easing.out(Easing.cubic) });
  }, [i, w]);
  const pill = useAnimatedStyle(() => ({ transform: [{ translateX: x.value }] }));

  return (
    <View style={[st.dock, { bottom: Math.max(insets.bottom, 12) + 8 }]} pointerEvents="box-none">
      {!direct && (status === 'finding' || status === 'offline') && <Banner status={status} />}
      <MiniPlayer />
      <Glass strong radius={31} style={st.tabs}>
        <View style={{ flex: 1, flexDirection: 'row' }} onLayout={(e) => setW(e.nativeEvent.layout.width)}>
          {w > 0 && <Animated.View style={[st.pill, { width: w / 4 }, pill]} />}
          {TABS.map((x) => (
            <Tap
              key={x.id}
              scale={0.88}
              label={x.id}
              style={st.tab}
              onPress={() => {
                tick();
                ui.set({ tab: x.id });
              }}
            >
              <Icon name={tab === x.id ? x.on : x.icon} size={23} color={tab === x.id ? c.text : c.muted} />
              {x.id === 'room' && code && <View style={st.badge} />}
            </Tap>
          ))}
        </View>
      </Glass>
    </View>
  );
}

function Banner({ status }: { status: 'finding' | 'offline' }) {
  return (
    <Animated.View entering={FadeIn} style={st.banner}>
      <Tap onPress={() => status === 'offline' && connect()}>
        <Glass strong radius={99} style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 14, paddingVertical: 8 }}>
          {status === 'finding' ? <ActivityIndicator size="small" color={c.accent} /> : <Icon name="cloud-offline-outline" size={16} color={c.muted} />}
          <Text style={{ color: c.text, fontSize: 13, fontWeight: '600' }}>{status === 'finding' ? 'Connecting' : 'Offline · downloads still play · tap to retry'}</Text>
        </Glass>
      </Tap>
    </Animated.View>
  );
}

function Lock() {
  return (
    <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24 }}>
      <Ambient />
      <Animated.View entering={FadeIn.duration(240)} style={{ width: '100%', maxWidth: 360 }}>
        <KeyForm title="Sunaan" />
      </Animated.View>
    </View>
  );
}

const st = StyleSheet.create({
  hidden: { display: 'none' },
  dock: { position: 'absolute', left: 12, right: 12, gap: 8 },
  tabs: { height: 62, alignSelf: 'stretch', padding: 8 },
  tab: { flex: 1, height: 46, alignItems: 'center', justifyContent: 'center' },
  pill: { position: 'absolute', left: 0, top: 0, bottom: 0, borderRadius: 99, backgroundColor: 'rgba(255,255,255,0.13)' },
  badge: { position: 'absolute', top: 10, right: '30%', width: 8, height: 8, borderRadius: 4, backgroundColor: c.accent },
  banner: { alignSelf: 'center' },
});
