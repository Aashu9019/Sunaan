import { requireOptionalNativeModule } from 'expo';
import { appVolume } from './player';

type Native = {
  get(): number;
  set(v: number): void;
  addListener(name: 'onChange', f: (e: { value: number }) => void): { remove(): void };
};

// Android: the phone's media volume (modules/volume). Anywhere else: the player's own volume.
const native = requireOptionalNativeModule<Native>('SunaanVolume');

export const getVolume = () => native?.get() ?? appVolume.get();
export const setVolume = (v: number) => (native ? native.set(v) : appVolume.set(v));
export const onVolume = (f: (v: number) => void) => {
  const sub = native?.addListener('onChange', (e) => f(e.value));
  return () => sub?.remove();
};
