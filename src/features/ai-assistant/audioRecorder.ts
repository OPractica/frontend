/**
 * Înregistrarea vocii într-un format pe care Azure Speech îl primește.
 *
 * Chrome, Edge și Firefox înregistrează cu MediaRecorder în webm/ogg (Opus): Azure le acceptă.
 * Safari, pe Mac și iPhone, înregistrează cu MediaRecorder doar în mp4, pe care Azure nu-l are
 * în lista formatelor. Acolo vocea se ia direct prin Web Audio și se scrie ca WAV
 * (PCM 16 biți, mono, 16 kHz), format pe care îl acceptă orice serviciu de recunoaștere.
 */

/** Ce folosește asistentul dintr-un MediaRecorder; WavRecorder are aceeași formă. */
export type AudioRecorder = {
  readonly state: RecordingState;
  readonly mimeType: string;
  ondataavailable: ((event: { data: Blob }) => void) | null;
  onstop: (() => void) | null;
  start(): void;
  stop(): void;
};

// Formatele pe care Azure le primește, în ordinea preferinței
const AZURE_FORMATS = ["audio/webm;codecs=opus", "audio/ogg;codecs=opus", "audio/webm", "audio/ogg"];

// 16 kHz mono ajunge pentru vorbire și ține fișierul mic: un minut are aproape 2 MB
const WAV_SAMPLE_RATE = 16000;
const BUFFER_SIZE = 4096;

let sharedContext: AudioContext | null = null;

/**
 * Un singur AudioContext pentru toată pagina. Safari pornește sunetul doar după un clic:
 * contextul creat la primul clic pe microfon rămâne pornit și pentru înregistrările următoare
 * din modul fără mâini, care încep fără clic.
 */
export function audioContext(): AudioContext | null {
  if (typeof window.AudioContext === "undefined") return null;
  sharedContext ??= new window.AudioContext();
  if (sharedContext.state === "suspended") void sharedContext.resume().catch(() => undefined);
  return sharedContext;
}

function mediaRecorderFormat(): string | null {
  if (typeof MediaRecorder === "undefined" || typeof MediaRecorder.isTypeSupported !== "function") return null;
  return AZURE_FORMATS.find((type) => MediaRecorder.isTypeSupported(type)) ?? null;
}

/** Se poate înregistra în acest browser: cu MediaRecorder în webm/ogg sau prin Web Audio. */
export function canRecord(): boolean {
  return mediaRecorderFormat() !== null || typeof window.AudioContext !== "undefined";
}

/** Recorderul potrivit browserului: MediaRecorder în webm/ogg, altfel WAV prin Web Audio. */
export function createRecorder(stream: MediaStream): AudioRecorder {
  const format = mediaRecorderFormat();
  if (!format) return new WavRecorder(stream);

  const recorder = new MediaRecorder(stream, { mimeType: format });
  const adapter: AudioRecorder = {
    get state() {
      return recorder.state;
    },
    mimeType: recorder.mimeType || format,
    ondataavailable: null,
    onstop: null,
    start: () => recorder.start(),
    stop: () => recorder.stop(),
  };
  recorder.ondataavailable = (event) => adapter.ondataavailable?.(event);
  recorder.onstop = () => adapter.onstop?.();
  return adapter;
}

/** Înregistrează sunetul microfonului prin Web Audio și îl dă la sfârșit ca un fișier WAV. */
export class WavRecorder implements AudioRecorder {
  state: RecordingState = "inactive";
  readonly mimeType = "audio/wav";
  ondataavailable: ((event: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;

  private readonly stream: MediaStream;
  private source: MediaStreamAudioSourceNode | null = null;
  private processor: ScriptProcessorNode | null = null;
  private chunks: Float32Array[] = [];
  private sampleRate = WAV_SAMPLE_RATE;

  constructor(stream: MediaStream) {
    this.stream = stream;
  }

  start() {
    const context = audioContext();
    if (!context) throw new Error("Web Audio is not supported");
    this.sampleRate = context.sampleRate;
    this.chunks = [];
    this.source = context.createMediaStreamSource(this.stream);
    // ScriptProcessor e învechit, dar merge în toate browserele, Safari inclus, fără un fișier separat
    this.processor = context.createScriptProcessor(BUFFER_SIZE, 1, 1);
    this.processor.onaudioprocess = (event) => {
      if (this.state === "recording") this.chunks.push(new Float32Array(event.inputBuffer.getChannelData(0)));
    };
    this.source.connect(this.processor);
    // Procesorul lucrează doar legat la ieșire; el nu scoate niciun sunet în difuzor
    this.processor.connect(context.destination);
    this.state = "recording";
  }

  stop() {
    if (this.state !== "recording") return;
    this.state = "inactive";
    this.processor?.disconnect();
    this.source?.disconnect();
    this.processor = null;
    this.source = null;

    const samples = downsample(merge(this.chunks), this.sampleRate, WAV_SAMPLE_RATE);
    this.chunks = [];
    // Un microfon mai rar de 16 kHz nu se rărește: antetul spune rata lui reală
    const rate = Math.min(this.sampleRate, WAV_SAMPLE_RATE);
    this.ondataavailable?.({ data: encodeWav(samples, rate) });
    this.onstop?.();
  }
}

function merge(chunks: Float32Array[]): Float32Array {
  const result = new Float32Array(chunks.reduce((sum, chunk) => sum + chunk.length, 0));
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.length;
  }
  return result;
}

/** Trece sunetul la o frecvență mai mică, făcând media eșantioanelor din fiecare pas. */
export function downsample(samples: Float32Array, fromRate: number, toRate: number): Float32Array {
  if (fromRate <= toRate) return samples;
  const ratio = fromRate / toRate;
  const result = new Float32Array(Math.floor(samples.length / ratio));
  for (let i = 0; i < result.length; i++) {
    const start = Math.floor(i * ratio);
    const end = Math.min(Math.floor((i + 1) * ratio), samples.length);
    let sum = 0;
    for (let j = start; j < end; j++) sum += samples[j];
    result[i] = end > start ? sum / (end - start) : 0;
  }
  return result;
}

/** Fișier WAV: antet RIFF de 44 de octeți și eșantioane PCM de 16 biți, mono. */
export function encodeWav(samples: Float32Array, sampleRate: number): Blob {
  const buffer = new ArrayBuffer(44 + samples.length * 2);
  const view = new DataView(buffer);
  const text = (offset: number, value: string) => {
    for (let i = 0; i < value.length; i++) view.setUint8(offset + i, value.charCodeAt(i));
  };
  text(0, "RIFF");
  view.setUint32(4, 36 + samples.length * 2, true);
  text(8, "WAVE");
  text(12, "fmt ");
  view.setUint32(16, 16, true); // mărimea părții fmt
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true); // octeți pe secundă
  view.setUint16(32, 2, true); // octeți pe eșantion
  view.setUint16(34, 16, true); // biți pe eșantion
  text(36, "data");
  view.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return new Blob([buffer], { type: "audio/wav" });
}
