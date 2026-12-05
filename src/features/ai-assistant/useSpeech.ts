import { useCallback, useRef, useState, type Dispatch, type MutableRefObject, type SetStateAction } from "react";
import { speak, type SpeechLang } from "./aiApi";

export type Voice = "idle" | "recording" | "transcribing" | "speaking";

const BROWSER_VOICE_LANG: Record<SpeechLang, string> = { ru: "ru-RU", ro: "ro-RO", en: "en-US" };

/** Citește textul cu vocea browserului; se folosește când serverul nu are voce. */
export function speakInBrowser(text: string, language: SpeechLang) {
  return new Promise<void>((resolve) => {
    if (typeof window.speechSynthesis === "undefined") return resolve();
    const utterance = new SpeechSynthesisUtterance(text.replace(/[*_#`>]/g, ""));
    utterance.lang = BROWSER_VOICE_LANG[language];
    utterance.onend = () => resolve();
    utterance.onerror = () => resolve();
    window.speechSynthesis.cancel();
    window.speechSynthesis.speak(utterance);
  });
}

/**
 * Citirea răspunsurilor cu voce tare: întâi vocea serverului (POST /ai/speak, Azure),
 * iar dacă serverul nu are voce sau nu răspunde, vocea browserului. Fără sunet chat-ul merge mai departe.
 * Un răspuns nou sau o înregistrare nouă oprește ce se citea, ca microfonul să nu audă difuzorul.
 */
export function useSpeech(mountedRef: MutableRefObject<boolean>, setVoice: Dispatch<SetStateAction<Voice>>) {
  // Id-ul răspunsului care se citește acum, ca a doua apăsare pe „Ascultă” să-l oprească
  const [playing, setPlaying] = useState<number | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const stopSpeakingRef = useRef<(() => void) | null>(null);

  const stopSpeaking = useCallback(() => {
    stopSpeakingRef.current?.();
    stopSpeakingRef.current = null;
    setPlaying(null);
    setVoice((v) => (v === "speaking" ? "idle" : v));
  }, [setVoice]);

  const sayAloud = async (answer: string, language: SpeechLang, id: number | null = null) => {
    stopSpeaking();
    setVoice("speaking");
    setPlaying(id);
    let stopped = false;
    stopSpeakingRef.current = () => {
      stopped = true;
      audioRef.current?.pause();
      if (typeof window.speechSynthesis !== "undefined") window.speechSynthesis.cancel();
    };
    try {
      const sound = await speak(answer, language);
      if (stopped || !mountedRef.current) return;
      const url = URL.createObjectURL(sound);
      try {
        await new Promise<void>((resolve, reject) => {
          const audio = new Audio(url);
          audioRef.current = audio;
          audio.onended = () => resolve();
          audio.onpause = () => resolve();
          audio.onerror = () => reject(new Error("audio"));
          audio.play().catch(reject);
        });
      } finally {
        audioRef.current = null;
        URL.revokeObjectURL(url);
      }
    } catch {
      if (!stopped && mountedRef.current) await speakInBrowser(answer, language);
    } finally {
      if (!stopped) {
        stopSpeakingRef.current = null;
        setPlaying(null);
        setVoice((v) => (v === "speaking" ? "idle" : v));
      }
    }
  };

  return { playing, sayAloud, stopSpeaking };
}
