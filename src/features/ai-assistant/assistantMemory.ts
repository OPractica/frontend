import type { SpeechLang } from "./aiApi";

/**
 * Ce ține minte asistentul cât pagina se reconstruiește.
 *
 * La schimbarea limbii site-ului toată pagina se construiește din nou (language.tsx, key={lang}),
 * iar asistentul ar pierde chat-ul și modul fără mâini. El își scrie aici starea la fiecare schimbare;
 * asistentul nou, care apare chiar atunci, o ia înapoi. React desenează asistentul nou înainte să-l
 * închidă pe cel vechi, de aceea starea se scrie mereu, nu doar la închidere. Dacă asistentul apare
 * mai târziu, de exemplu după o trecere pe altă pagină, starea nu se mai ia: pornește gol, ca înainte.
 */

export type Mode = "closed" | "choose" | "text";
// language: limba răspunsului asistentului, ca butonul „Ascultă” să ceară vocea potrivită
export type ChatMessage = { from: "user" | "ai"; text: string; error?: boolean; language?: SpeechLang; id?: number };

export type AssistantMemory = {
  mode: Mode;
  messages: ChatMessage[];
  sessionId: string | null;
  answerId: number;
  /** Când a pornit modul fără mâini, sau null dacă era oprit. */
  handsFreeStartedAt: number | null;
};

// Reconstruirea paginii la schimbarea limbii durează o clipă
const REMOUNT_MS = 2000;

let kept: { memory: AssistantMemory; closedAt: number | null } | null = null;

/** Starea de acum a asistentului care e pe pagină. */
export function remember(memory: AssistantMemory) {
  kept = { memory, closedAt: null };
}

/** Asistentul s-a închis: starea lui mai poate fi luată doar o clipă. */
export function rememberClosed() {
  if (kept && kept.closedAt === null) kept = { ...kept, closedAt: Date.now() };
}

/** Starea asistentului de dinainte, dacă pagina se reconstruiește chiar acum, altfel null. */
export function takeAfterRemount(): AssistantMemory | null {
  if (!kept) return null;
  if (kept.closedAt !== null && Date.now() - kept.closedAt > REMOUNT_MS) return null;
  return kept.memory;
}
