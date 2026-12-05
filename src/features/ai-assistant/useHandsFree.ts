import { useRef, useState } from "react";

// După atâtea înregistrări neînțelese la rând (zgomot, TV) modul se oprește:
// altfel zgomotul ar trimite înregistrări la recunoaștere la nesfârșit
export const MAX_MISSES = 3;
// Modul fără mâini ține cel mult atât, apoi se oprește singur: un televizor sau o discuție
// din cameră nu țin microfonul pornit și nu consumă recunoașterea fără capăt
export const HANDS_FREE_MAX_MS = 10 * 60 * 1000;

/**
 * Starea modului fără mâini: asistentul ascultă, răspunde cu voce și ascultă din nou, fără butoane.
 * Starea e și în ref: înregistrările următoare pornesc din funcții create la prima înregistrare.
 * restoredStartedAt: când a pornit modul, dacă pagina s-a reconstruit în timpul lui (schimbarea limbii).
 */
export function useHandsFree(restoredStartedAt: number | null) {
  const [handsFree, setHandsFree] = useState(restoredStartedAt !== null);
  const handsFreeRef = useRef(restoredStartedAt !== null);
  const missesRef = useRef(0);
  const startedAtRef = useRef<number | null>(restoredStartedAt);

  const setOn = (on: boolean) => {
    handsFreeRef.current = on;
    missesRef.current = 0;
    startedAtRef.current = on ? (startedAtRef.current ?? Date.now()) : null;
    setHandsFree(on);
  };

  /** Încă o înregistrare neînțeleasă; true dacă au fost prea multe la rând. */
  const addMiss = () => {
    missesRef.current += 1;
    return missesRef.current >= MAX_MISSES;
  };

  const resetMisses = () => {
    missesRef.current = 0;
  };

  /** Modul fără mâini ține de prea mult timp. */
  const timeIsUp = () => startedAtRef.current !== null && Date.now() - startedAtRef.current >= HANDS_FREE_MAX_MS;

  return { handsFree, handsFreeRef, startedAtRef, setOn, addMiss, resetMisses, timeIsUp };
}
