// Short synthesized stings for the play intro: original motifs, no samples.
import { getClientSettings } from "../../hooks/useSettings";
import { hasNotificationSound } from "../../threadNotifications";

type Voice = OscillatorType | "noise";

interface Note {
  readonly at: number;
  readonly length: number;
  readonly hz: number;
  readonly voice: Voice;
  readonly gain: number;
  /** Ends at this pitch: a slide. */
  readonly to?: number;
}

const n = (at: number, length: number, hz: number, voice: Voice, gain = 0.18, to?: number): Note =>
  to === undefined ? { at, length, hz, voice, gain } : { at, length, hz, voice, gain, to };

const STINGS: Readonly<Record<string, ReadonlyArray<Note>>> = {
  commune: [
    n(0, 0.16, 261.6, "sawtooth"),
    n(0.16, 0.16, 329.6, "sawtooth"),
    n(0.32, 0.16, 392, "sawtooth"),
    n(0.48, 0.7, 523.3, "sawtooth"),
    n(0.48, 0.7, 392, "square", 0.08),
    n(0, 0.08, 0, "noise", 0.12),
    n(0.48, 0.12, 0, "noise", 0.16),
  ],
  coop: [n(0, 0.35, 659.3, "sine", 0.22), n(0.3, 0.6, 523.3, "sine", 0.22)],
  chicago: [
    n(0, 0.06, 0, "noise", 0.2),
    n(0.05, 0.25, 2093, "sine", 0.18),
    n(0.12, 0.45, 2637, "sine", 0.16),
    n(0.12, 0.45, 1318.5, "triangle", 0.06),
  ],
  desert: [
    n(0, 1.4, 70, "sawtooth", 0.16, 38),
    n(0, 1.2, 0, "noise", 0.14),
    n(0.6, 0.6, 110, "sine", 0.22, 55),
  ],
  presbyterian: [
    n(0, 1.3, 261.6, "sine", 0.12),
    n(0.05, 1.25, 329.6, "sine", 0.1),
    n(0.1, 1.2, 392, "sine", 0.1),
    n(0.1, 1.2, 130.8, "triangle", 0.08),
  ],
};

let context: AudioContext | null = null;

function noise(audio: AudioContext, seconds: number): AudioBufferSourceNode {
  const buffer = audio.createBuffer(1, Math.ceil(audio.sampleRate * seconds), audio.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < data.length; i += 1) data[i] = Math.random() * 2 - 1;
  const source = audio.createBufferSource();
  source.buffer = buffer;
  return source;
}

/** Plays from the play-button click, so browsers allow it; silent when notification sounds are off. */
export function playSkinSting(themeId: string): void {
  const notes = STINGS[themeId];
  if (!notes || typeof AudioContext === "undefined") return;
  if (!hasNotificationSound(getClientSettings().notificationMode)) return;
  context ??= new AudioContext();
  const audio = context;
  void audio.resume();
  const start = audio.currentTime + 0.02;
  for (const note of notes) {
    const gain = audio.createGain();
    const begin = start + note.at;
    const end = begin + note.length;
    gain.gain.setValueAtTime(0.0001, begin);
    gain.gain.exponentialRampToValueAtTime(note.gain, begin + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, end);
    gain.connect(audio.destination);
    if (note.voice === "noise") {
      const source = noise(audio, note.length);
      const filter = audio.createBiquadFilter();
      filter.type = themeId === "desert" ? "lowpass" : "highpass";
      filter.frequency.value = themeId === "desert" ? 400 : 3000;
      source.connect(filter).connect(gain);
      source.start(begin);
      source.stop(end);
      continue;
    }
    const oscillator = audio.createOscillator();
    oscillator.type = note.voice;
    oscillator.frequency.setValueAtTime(note.hz, begin);
    if (note.to !== undefined) oscillator.frequency.exponentialRampToValueAtTime(note.to, end);
    oscillator.connect(gain);
    oscillator.start(begin);
    oscillator.stop(end + 0.02);
  }
}
