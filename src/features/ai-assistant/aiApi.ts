import { request, requestBlob } from "../../shared/api/client";

/** Limbile pe care le recunoaște și le vorbește asistentul. */
export type SpeechLang = "ru" | "ro" | "en";

/**
 * Răspunsul asistentului: textul, id-ul conversației, care se trimite înapoi la mesajul următor,
 * și limba dialogului, după care se alege vocea la POST /ai/speak.
 */
export type ChatReply = { answer: string; session_id: string; language: SpeechLang };

/**
 * POST /ai/chat (vezi API_CONTRACT.md, secțiunea AI chat).
 * language: limba recunoscută în voce, ca asistentul să răspundă în limba în care s-a vorbit.
 */
export function sendChat(text: string, sessionId: string | null, language?: SpeechLang) {
  return request<ChatReply>("/ai/chat", {
    method: "POST",
    body: JSON.stringify(language ? { text, session_id: sessionId, language } : { text, session_id: sessionId }),
  });
}

/** Din răspunsul lui POST /voice/transcribe folosim textul recunoscut, care apoi merge la chat, și limba lui. */
export type VoiceReply = { transcription: string; language: SpeechLang };

// Backend-ul verifică extensia fișierului, așa că numele trebuie să corespundă formatului înregistrat de browser
function fileName(type: string) {
  if (type.includes("ogg")) return "recording.ogg";
  if (type.includes("wav")) return "recording.wav";
  return "recording.webm";
}

/**
 * POST /voice/transcribe: înregistrarea se trimite ca fișier (multipart/form-data).
 * language: limba interfeței. Vorbirea se recunoaște în această limbă: ghicită automat, limba
 * se încurca la vorbirea scurtă și rapidă (româna ieșea cu litere chirilice). Pentru altă limbă
 * se schimbă limba site-ului.
 * signal: oprește cererea, de exemplu la închiderea asistentului.
 */
export function transcribe(audio: Blob, language: SpeechLang, signal?: AbortSignal) {
  const form = new FormData();
  form.append("file", audio, fileName(audio.type));
  form.append("language", language);
  return request<VoiceReply>("/voice/transcribe", { method: "POST", body: form, signal });
}

/** POST /ai/speak: sunetul MP3 al răspunsului, cu vocea limbii lui. */
export function speak(text: string, language: SpeechLang) {
  return requestBlob("/ai/speak", {
    method: "POST",
    body: JSON.stringify({ text, language }),
  });
}
