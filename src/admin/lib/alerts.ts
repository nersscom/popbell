import { signal } from '@preact/signals';
import { store, stored } from './store.ts';

// ---------------------------------------------------------------- sound

const MUTED = 'popbell-admin-live-muted';
export const muted = signal(stored(MUTED) === '1');

export function setMuted(value: boolean): void {
  muted.value = value;
  store(MUTED, value ? '1' : '');
  if (!value) chime('message');
}

/** Frequency in Hz and start in seconds. */
const TUNES = {
  waiting: [
    [659, 0],
    [880, 0.16],
    [659, 0.55],
    [880, 0.71],
  ],
  message: [[784, 0]],
} as const;

let audio: AudioContext | null = null;
let last = 0;

export async function chime(kind: keyof typeof TUNES): Promise<void> {
  // Several messages at once, such as after a lost connection, are one sound.
  if (kind === 'message' && Date.now() - last < 1000) return;
  last = Date.now();
  // Browsers stay silent until the first click on a page. A sound that was held back would then come too late.
  if (muted.value || navigator.userActivation?.hasBeenActive === false) return;
  try {
    audio ??= new AudioContext();
    await audio.resume();
    for (const [frequency, start] of TUNES[kind]) {
      const at = audio.currentTime + start;
      const tone = audio.createOscillator();
      const volume = audio.createGain();
      tone.frequency.value = frequency;
      volume.gain.setValueAtTime(0, at);
      volume.gain.linearRampToValueAtTime(0.14, at + 0.012);
      volume.gain.exponentialRampToValueAtTime(0.0005, at + 0.42);
      tone.connect(volume).connect(audio.destination);
      tone.start(at);
      tone.stop(at + 0.45);
    }
  } catch {
    // No audio device: the badge, the tab title and the notification remain.
  }
}

// ---------------------------------------------------------------- browser notifications

/** Browsers offer them only on https pages and on localhost. */
const supported = () => typeof Notification !== 'undefined';

export const permission = signal<NotificationPermission>(supported() ? Notification.permission : 'denied');

/** Has to run inside a click. */
export async function askPermission(): Promise<void> {
  if (supported() && Notification.permission === 'default') {
    permission.value = await Notification.requestPermission();
  }
}

const shown = new Map<string, Notification>();

export function notify(tag: string, title: string, body: string, open: () => void): void {
  if (permission.value !== 'granted') return;
  try {
    withdraw(tag);
    const notification = new Notification(title, { tag, body });
    notification.onclick = () => {
      window.focus();
      notification.close();
      open();
    };
    shown.set(tag, notification);
  } catch {
    // Chrome on Android knows the permission but not this kind of notification.
  }
}

/** Takes back a notification that no longer matters. */
export function withdraw(tag: string): void {
  shown.get(tag)?.close();
  shown.delete(tag);
}
