import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";

// Fereastra chat-ului: mărimea de pornire și cea mai mică mărime
export type Size = { w: number; h: number };
type Pos = { x: number; y: number };
const DEFAULT_SIZE: Size = { w: 320, h: 380 };
export const MIN_SIZE: Size = { w: 300, h: 320 };
// Distanța minimă de la marginea ecranului
export const EDGE = 8;

// Locul de pornire: în colțul din dreapta jos, deasupra butoanelor rotunde
const cornerPos = (size: Size): Pos => ({
  x: window.innerWidth - size.w - 24,
  y: window.innerHeight - size.h - 24 - 56 - 12,
});

// Fereastra nu iese din ecran, nici când ecranul se micșorează
const clampPos = (pos: Pos, size: Size): Pos => ({
  x: Math.max(EDGE, Math.min(pos.x, window.innerWidth - size.w - EDGE)),
  y: Math.max(EDGE, Math.min(pos.y, window.innerHeight - size.h - EDGE)),
});

/**
 * Mărimea și locul ferestrei chat-ului: se mută trăgând de bara de sus, se mărește din colț,
 * iar „Mărește” o pune mare în mijlocul ecranului.
 * shownKey: se schimbă când fereastra apare sau dispare, ca mărimea ei să fie urmărită din nou.
 */
export function useChatWindow(shownKey: string) {
  // null înseamnă „în colțul de jos”, până o mută utilizatorul
  const [size, setSize] = useState<Size>(DEFAULT_SIZE);
  const [pos, setPos] = useState<Pos | null>(null);
  const [enlarged, setEnlarged] = useState(false);
  // Mărimea și locul de dinainte de „Mărește”, ca să se poată reveni la ele
  const beforeEnlargeRef = useRef<{ size: Size; pos: Pos | null } | null>(null);
  const chatRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{ dx: number; dy: number } | null>(null);
  // La schimbarea mărimii ecranului fereastra se redesenează, ca să rămână înăuntru
  const [, setViewport] = useState(0);

  useEffect(() => {
    const onResize = () => setViewport((n) => n + 1);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  // Utilizatorul poate trage de colțul din dreapta jos (CSS resize); noua mărime se ține minte
  useEffect(() => {
    const el = chatRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      const next = { w: el.offsetWidth, h: el.offsetHeight };
      setSize((prev) => (prev.w === next.w && prev.h === next.h ? prev : next));
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [shownKey]);

  const place = clampPos(pos ?? cornerPos(size), size);

  // Mutarea ferestrei: se trage de bara de sus
  const startDrag = (e: ReactPointerEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest("button")) return; // butoanele din bară nu mută fereastra
    dragRef.current = { dx: e.clientX - place.x, dy: e.clientY - place.y };
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const drag = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!dragRef.current) return;
    setPos(clampPos({ x: e.clientX - dragRef.current.dx, y: e.clientY - dragRef.current.dy }, size));
  };
  const endDrag = (e: ReactPointerEvent<HTMLDivElement>) => {
    dragRef.current = null;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
  };

  // „Mărește”: fereastră mare în mijlocul ecranului; a doua apăsare o readuce cum era
  const toggleEnlarge = () => {
    if (enlarged && beforeEnlargeRef.current) {
      setSize(beforeEnlargeRef.current.size);
      setPos(beforeEnlargeRef.current.pos);
      setEnlarged(false);
      return;
    }
    beforeEnlargeRef.current = { size, pos };
    const big = {
      w: Math.min(720, window.innerWidth - 2 * EDGE),
      h: Math.min(Math.round(window.innerHeight * 0.8), 760),
    };
    setSize(big);
    setPos({ x: (window.innerWidth - big.w) / 2, y: (window.innerHeight - big.h) / 2 });
    setEnlarged(true);
  };

  return { chatRef, size, place, enlarged, startDrag, drag, endDrag, toggleEnlarge };
}
