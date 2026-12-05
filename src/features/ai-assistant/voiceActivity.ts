import { audioContext } from "./audioRecorder";

/**
 * Urmărește nivelul sunetului din microfon: când omul începe să vorbească și când face o pauză.
 *
 * Pragul vorbirii se potrivește camerei: la pornire se măsoară zgomotul de fond, iar vorbirea
 * trebuie să fie de câteva ori mai tare decât el. Într-o cameră liniștită pragul rămâne cel mic,
 * într-una zgomotoasă crește, ca pauza din vorbire să se poată observa.
 */

const LEVEL_CHECK_MS = 100;
// Nivelul sunetului (RMS, 0..1): pragul vorbirii nu coboară sub primul și nu urcă peste al doilea
const MIN_SPEECH_LEVEL = 0.02;
const MAX_SPEECH_LEVEL = 0.2;
// Vorbirea e de atâtea ori mai tare decât zgomotul camerei
const NOISE_FACTOR = 3;
// La pornire, atâtea milisecunde se măsoară zgomotul camerei
const CALIBRATION_MS = 300;
// Cât trebuie să vorbească omul ca să nu fie doar un zgomot scurt
const MIN_SPEECH_MS = 250;
// O liniște mai lungă înainte de vorbire șterge zgomotele scurte adunate până atunci
const SPEECH_RESET_MS = 400;
// Pauza după vorbire care încheie fraza
const PAUSE_MS = 1300;
// Dacă omul nu începe să vorbească în atâtea milisecunde, microfonul se oprește
export const NO_SPEECH_MS = 9000;

export type VoiceActivity = {
  /** S-a auzit vorbire, nu doar liniște sau un zgomot scurt. */
  readonly heard: boolean;
  stop(): void;
};

type Options = {
  /** Se cheamă după vorbire și o pauză (folosit în modul fără mâini). */
  onPause?: () => void;
  /** Se cheamă dacă omul n-a început să vorbească în NO_SPEECH_MS. */
  onNoSpeech: () => void;
};

/** Pragul vorbirii pentru un zgomot de fond dat. */
export function speechThreshold(noise: number): number {
  return Math.min(MAX_SPEECH_LEVEL, Math.max(MIN_SPEECH_LEVEL, noise * NOISE_FACTOR));
}

/** Pornește urmărirea; null dacă browserul nu are Web Audio. */
export function watchVoiceActivity(stream: MediaStream, { onPause, onNoSpeech }: Options): VoiceActivity | null {
  const context = audioContext();
  if (!context) return null;
  const analyser = context.createAnalyser();
  analyser.fftSize = 2048;
  // Contextul audio e comun paginii (vezi audioRecorder.ts): la oprire se deconectează doar sursa
  const source = context.createMediaStreamSource(stream);
  source.connect(analyser);
  const samples = new Float32Array(analyser.fftSize);

  let elapsedMs = 0;
  let noise = Number.POSITIVE_INFINITY;
  let speechMs = 0;
  let silenceMs = 0;
  let heard = false;
  let stopped = false;

  const stop = () => {
    if (stopped) return;
    stopped = true;
    window.clearInterval(timer);
    source.disconnect();
  };

  const timer = window.setInterval(() => {
    analyser.getFloatTimeDomainData(samples);
    let sum = 0;
    for (const s of samples) sum += s * s;
    const level = Math.sqrt(sum / samples.length);
    elapsedMs += LEVEL_CHECK_MS;

    // Zgomotul camerei: cel mai slab sunet din primele clipe, iar apoi urmează liniștea dintre cuvinte.
    // Coboară imediat, urcă încet: o vorbire de la prima clipă nu ridică pragul pentru totdeauna.
    if (elapsedMs <= CALIBRATION_MS) {
      noise = Math.min(noise, level);
      return;
    }
    const threshold = speechThreshold(noise);
    if (level > threshold) {
      speechMs += LEVEL_CHECK_MS;
      silenceMs = 0;
      if (speechMs >= MIN_SPEECH_MS) heard = true;
    } else {
      noise = level < noise ? level : noise * 0.95 + level * 0.05;
      silenceMs += LEVEL_CHECK_MS;
      if (!heard && silenceMs >= SPEECH_RESET_MS) speechMs = 0;
      if (heard && onPause && silenceMs >= PAUSE_MS) {
        stop();
        onPause();
        return;
      }
    }
    if (!heard && elapsedMs >= NO_SPEECH_MS) {
      stop();
      onNoSpeech();
    }
  }, LEVEL_CHECK_MS);

  return {
    get heard() {
      return heard;
    },
    stop,
  };
}
