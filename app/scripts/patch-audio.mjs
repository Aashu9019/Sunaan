// expo-audio wraps the player it hands to Android's lock screen with `Player.Listener by listener`.
// Kotlin does not delegate Java default methods, and every method there is one, so the lock screen
// never heard about songs added to the queue: pressing Next on one of them crashed the app, and its
// progress bar stayed on the previous song. Pass every event on. Runs after npm install; expo-audio
// is then built from source (package.json, expo.autolinking).
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = process.argv[2] ? `${process.argv[2]}/` : fileURLToPath(new URL('../', import.meta.url));
const file = `${root}node_modules/expo-audio/android/src/main/java/expo/modules/audio/service/MetadataInjectingPlayer.kt`;
const c = 'androidx.media3.common.';
const events = [
  ['onTimelineChanged', `${c}Timeline`, 'Int'],
  ['onMediaItemTransition', `${c}MediaItem?`, 'Int'],
  ['onTracksChanged', `${c}Tracks`],
  ['onPlaylistMetadataChanged', 'MediaMetadata'],
  ['onIsLoadingChanged', 'Boolean'],
  ['onLoadingChanged', 'Boolean'],
  ['onAvailableCommandsChanged', 'Player.Commands'],
  ['onTrackSelectionParametersChanged', `${c}TrackSelectionParameters`],
  ['onPlayerStateChanged', 'Boolean', 'Int'],
  ['onPlaybackStateChanged', 'Int'],
  ['onPlayWhenReadyChanged', 'Boolean', 'Int'],
  ['onPlaybackSuppressionReasonChanged', 'Int'],
  ['onIsPlayingChanged', 'Boolean'],
  ['onRepeatModeChanged', 'Int'],
  ['onShuffleModeEnabledChanged', 'Boolean'],
  ['onPlayerError', `${c}PlaybackException`],
  ['onPlayerErrorChanged', `${c}PlaybackException?`],
  ['onPositionDiscontinuity', 'Int'],
  ['onPositionDiscontinuity', 'Player.PositionInfo', 'Player.PositionInfo', 'Int'],
  ['onPlaybackParametersChanged', `${c}PlaybackParameters`],
  ['onSeekBackIncrementChanged', 'Long'],
  ['onSeekForwardIncrementChanged', 'Long'],
  ['onMaxSeekToPreviousPositionChanged', 'Long'],
  ['onAudioSessionIdChanged', 'Int'],
  ['onAudioAttributesChanged', `${c}AudioAttributes`],
  ['onVolumeChanged', 'Float'],
  ['onSkipSilenceEnabledChanged', 'Boolean'],
  ['onDeviceInfoChanged', `${c}DeviceInfo`],
  ['onDeviceVolumeChanged', 'Int', 'Boolean'],
];
const methods = events
  .map(([name, ...types]) => {
    const names = types.map((_, i) => 'abc'[i]);
    return `    @Suppress("OVERRIDE_DEPRECATION", "DEPRECATION") override fun ${name}(${names.map((n, i) => `${n}: ${types[i]}`).join(', ')}) = listener.${name}(${names.join(', ')})`;
  })
  .join('\n');

const code = readFileSync(file, 'utf8');
if (code.includes('listener.onTimelineChanged')) process.exit();
const before = ') : Player.Listener by listener {\n';
if (!code.includes(before)) throw new Error('expo-audio changed: check whether scripts/patch-audio.mjs is still needed');
writeFileSync(file, code.replace(before, `) : Player.Listener {\n${methods}\n\n`));
