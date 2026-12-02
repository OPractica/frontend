import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { Button, Input, Tooltip, message, theme as antdTheme } from "antd";
import {
  AudioOutlined,
  BorderOutlined,
  CloseOutlined,
  FullscreenExitOutlined,
  FullscreenOutlined,
  RobotOutlined,
  SendOutlined,
} from "@ant-design/icons";
import { ApiError } from "../../shared/api/client";
import { useLanguage } from "../../shared/i18n/language";
import { sendChat, transcribe } from "./aiApi";

type Mode = "closed" | "choose" | "text";
type ChatMessage = { from: "user" | "ai"; text: string; error?: boolean };
type Voice = "idle" | "recording" | "transcribing";

// După atâtea secunde înregistrarea se oprește singură
const MAX_RECORDING_SECONDS = 60;
// Limita lui POST /ai/chat pentru text
const MAX_TEXT = 2000;

// Ant Design nu are o iconiță de tastatură, așa că e desenată aici
const KeyboardIcon = () => (
  <span className="anticon" role="img" aria-hidden="true">
    <svg viewBox="0 0 24 24" width="1em" height="1em" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
      <rect x="2" y="5" width="20" height="14" rx="2" />
      <path d="M6 9h.01M10 9h.01M14 9h.01M18 9h.01M6 13h.01M10 13h4M18 13h.01M8 16h8" />
    </svg>
  </span>
);

const ROUND = { width: 56, height: 56, fontSize: 22, boxShadow: "0 4px 12px rgba(0,0,0,0.2)" } as const;

// Fereastra chat-ului: mărimea de pornire și cea mai mică mărime
type Size = { w: number; h: number };
type Pos = { x: number; y: number };
const DEFAULT_SIZE: Size = { w: 320, h: 380 };
const MIN_SIZE: Size = { w: 300, h: 320 };
// Distanța minimă de la marginea ecranului
const EDGE = 8;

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

type Props = {
  /** Asistentul cere logare (POST /ai/chat e protejat). */
  signedIn: boolean;
  /** Se cheamă după fiecare răspuns, ca pagina să reîncarce harta (asistentul poate rezerva sau anula). */
  onReply?: () => void;
};

/**
 * Butonul rotund din colțul de jos: la apăsare se desface în microfon și tastatură.
 * Tastatura deschide un mic chat cu asistentul. Microfonul înregistrează vocea, o trimite la POST /voice/transcribe,
 * iar textul recunoscut apare în același chat și pleacă la asistent, ca un mesaj scris.
 */
export default function AiAssistant({ signedIn, onReply }: Props) {
  const { t, lang } = useLanguage();
  const { token } = antdTheme.useToken();
  const [messageApi, contextHolder] = message.useMessage();

  const [mode, setMode] = useState<Mode>("closed");
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  // Id-ul conversației: cu el asistentul ține minte mesajele de dinainte
  const [sessionId, setSessionId] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement>(null);

  // Mărimea și locul ferestrei; null înseamnă „în colțul de jos”, până o mută utilizatorul
  const [size, setSize] = useState<Size>(DEFAULT_SIZE);
  const [pos, setPos] = useState<Pos | null>(null);
  const [enlarged, setEnlarged] = useState(false);
  // Mărimea și locul de dinainte de „Mărește”, ca să se poată reveni la ele
  const beforeEnlargeRef = useRef<{ size: Size; pos: Pos | null } | null>(null);
  const chatRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{ dx: number; dy: number } | null>(null);
  // La schimbarea mărimii ecranului fereastra se redesenează, ca să rămână înăuntru
  const [, setViewport] = useState(0);

  const [voice, setVoice] = useState<Voice>("idle");
  const recorderRef = useRef<MediaRecorder | null>(null);
  const timerRef = useRef<number | undefined>(undefined);
  // La închiderea asistentului în timpul înregistrării, sunetul nu se mai trimite
  const discardRef = useRef(false);

  // Lista de mesaje coboară singură la ultimul mesaj
  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight });
  }, [messages, busy, voice]);

  // Dacă pagina se închide în timpul înregistrării, microfonul se eliberează
  useEffect(
    () => () => {
      discardRef.current = true;
      window.clearTimeout(timerRef.current);
      if (recorderRef.current?.state === "recording") recorderRef.current.stop();
    },
    [],
  );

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
  }, [mode]);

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

  const addError = (error: string) => setMessages((m) => [...m, { from: "ai", text: error, error: true }]);

  const ask = async (q: string) => {
    setMessages((m) => [...m, { from: "user", text: q }]);
    setBusy(true);
    try {
      const reply = await sendChat(q, sessionId);
      setSessionId(reply.session_id);
      setMessages((m) => [...m, { from: "ai", text: reply.answer }]);
      onReply?.();
    } catch (e) {
      const code = e instanceof ApiError ? e.code : "";
      const status = e instanceof ApiError ? e.status : 0;
      const error =
        status === 401 ? t.ai.signIn : code === "ai_busy" ? t.ai.busy : code === "ai_unavailable" ? t.ai.unavailable : t.ai.failed;
      addError(error);
    } finally {
      setBusy(false);
    }
  };

  const send = () => {
    const q = text.trim();
    if (!q || busy) return;
    setText("");
    void ask(q);
  };

  // Înregistrarea terminată: se transformă în text, iar textul pleacă la asistent
  const handleAudio = async (audio: Blob) => {
    setVoice("transcribing");
    try {
      const q = (await transcribe(audio, lang)).transcription.trim();
      // La liniște sau zgomot, recunoașterea poate întoarce doar semne („.”); fără nicio literă nu e un mesaj
      if (!/\p{L}/u.test(q)) addError(t.ai.voiceNotUnderstood);
      else if (q.length > MAX_TEXT) addError(t.ai.voiceTooLong);
      else {
        setVoice("idle");
        await ask(q);
      }
    } catch (e) {
      const status = e instanceof ApiError ? e.status : 0;
      const error =
        status === 401
          ? t.ai.signIn
          : status === 413
            ? t.ai.voiceTooLong
            : status === 415 || status === 422
              ? t.ai.voiceNotUnderstood
              : status === 429
                ? t.ai.busy
                : status === 503
                  ? t.ai.unavailable
                  : t.ai.failed;
      addError(error);
    } finally {
      setVoice("idle");
    }
  };

  const startRecording = async () => {
    if (!signedIn) {
      messageApi.warning(t.ai.signIn);
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
      messageApi.error(t.ai.noMic);
      return;
    }
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch {
      messageApi.error(t.ai.micDenied);
      return;
    }

    const recorder = new MediaRecorder(stream);
    const chunks: Blob[] = [];
    recorder.ondataavailable = (e) => {
      if (e.data.size > 0) chunks.push(e.data);
    };
    recorder.onstop = () => {
      stream.getTracks().forEach((track) => track.stop()); // se stinge indicatorul de microfon al browserului
      recorderRef.current = null;
      if (discardRef.current) return;
      const audio = new Blob(chunks, { type: recorder.mimeType });
      if (audio.size === 0) addError(t.ai.voiceNotUnderstood);
      else void handleAudio(audio);
    };

    discardRef.current = false;
    recorderRef.current = recorder;
    recorder.start();
    setVoice("recording");
    setMode("text"); // chat-ul se deschide, ca să se vadă ce s-a înțeles și ce răspunde asistentul
    timerRef.current = window.setTimeout(() => stopRecording(), MAX_RECORDING_SECONDS * 1000);
  };

  const stopRecording = (discard = false) => {
    window.clearTimeout(timerRef.current);
    discardRef.current = discard;
    if (recorderRef.current?.state === "recording") recorderRef.current.stop();
    setVoice("idle");
  };

  const close = () => {
    if (voice === "recording") stopRecording(true);
    setMode("closed");
  };

  // Textul din chat: mai mare decât înainte (era 13), iar în fereastra mărită și mai mare
  const textSize = enlarged ? 20 : 17;

  const chat = (
    <div
      ref={chatRef}
      style={{
        position: "fixed",
        left: place.x,
        top: place.y,
        zIndex: 1000,
        boxSizing: "border-box", // mărimea include marginea, altfel fereastra ar crește singură la fiecare măsurare
        fontFamily: token.fontFamily, // același font ca restul aplicației
        width: size.w,
        height: size.h,
        minWidth: MIN_SIZE.w,
        minHeight: MIN_SIZE.h,
        maxWidth: `calc(100vw - ${2 * EDGE}px)`,
        maxHeight: `calc(100vh - ${2 * EDGE}px)`,
        resize: "both", // colțul din dreapta jos se poate trage ca să schimbi mărimea
        background: token.colorBgContainer,
        border: `1px solid ${token.colorBorderSecondary}`,
        borderRadius: 12,
        boxShadow: "0 8px 24px rgba(0,0,0,0.15)",
        display: "flex",
        flexDirection: "column",
        overflow: "hidden",
      }}
    >
      <div
        title={t.ai.move}
        onPointerDown={startDrag}
        onPointerMove={drag}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        style={{
          display: "flex",
          alignItems: "center",
          gap: 8,
          padding: "6px 8px 6px 12px",
          fontWeight: 600,
          borderBottom: `1px solid ${token.colorBorderSecondary}`,
          cursor: "move",
          userSelect: "none",
          touchAction: "none",
        }}
      >
        <RobotOutlined /> <span style={{ flex: 1, fontSize: textSize }}>{t.ai.title}</span>
        <Tooltip title={enlarged ? t.ai.shrink : t.ai.enlarge}>
          <Button
            type="text"
            size="small"
            icon={enlarged ? <FullscreenExitOutlined /> : <FullscreenOutlined />}
            aria-label={enlarged ? t.ai.shrink : t.ai.enlarge}
            onClick={toggleEnlarge}
          />
        </Tooltip>
        <Tooltip title={t.ai.close}>
          <Button type="text" size="small" icon={<CloseOutlined />} aria-label={t.ai.close} onClick={close} />
        </Tooltip>
      </div>

      <div ref={listRef} style={{ flex: 1, minHeight: 0, overflowY: "auto", padding: 12, display: "flex", flexDirection: "column", gap: 8 }}>
        {messages.length === 0 && <div style={{ color: token.colorTextSecondary, fontSize: textSize }}>{signedIn ? t.ai.hint : t.ai.signIn}</div>}
        {messages.map((m, i) => (
          <div
            key={i}
            style={{
              alignSelf: m.from === "user" ? "flex-end" : "flex-start",
              maxWidth: "85%",
              padding: "6px 10px",
              borderRadius: 10,
              fontSize: textSize,
              whiteSpace: "pre-wrap",
              background: m.from === "user" ? token.colorPrimaryBg : token.colorFillTertiary,
              color: m.error ? token.colorError : token.colorText,
            }}
          >
            {m.text}
          </div>
        ))}
        {voice === "recording" && <div style={{ color: token.colorError, fontSize: textSize }}>{t.ai.listening}</div>}
        {voice === "transcribing" && <div style={{ color: token.colorTextSecondary, fontSize: textSize }}>{t.ai.transcribing}</div>}
        {busy && <div style={{ color: token.colorTextSecondary, fontSize: textSize }}>{t.ai.thinking}</div>}
      </div>

      {signedIn && (
        <div style={{ display: "flex", gap: 8, padding: 12, borderTop: `1px solid ${token.colorBorderSecondary}` }}>
          <Input
            autoFocus
            size={enlarged ? "large" : "middle"}
            value={text}
            maxLength={2000}
            placeholder={t.ai.placeholder}
            onChange={(e) => setText(e.target.value)}
            onPressEnter={send}
          />
          <Button
            type="primary"
            size={enlarged ? "large" : "middle"}
            icon={<SendOutlined />}
            aria-label={t.ai.send}
            loading={busy}
            onClick={send}
          />
        </div>
      )}
    </div>
  );

  return (
    <div style={{ position: "fixed", right: 24, bottom: 24, zIndex: 1000, display: "flex", flexDirection: "column", alignItems: "flex-end", gap: 12 }}>
      {contextHolder}
      {mode === "text" && chat}

      {mode === "closed" ? (
        <Tooltip title={t.ai.open} placement="left">
          <Button type="primary" shape="circle" icon={<RobotOutlined />} aria-label={t.ai.open} style={ROUND} onClick={() => setMode("choose")} />
        </Tooltip>
      ) : (
        <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
          <Tooltip title={t.ai.close}>
            <Button shape="circle" icon={<CloseOutlined />} aria-label={t.ai.close} onClick={close} />
          </Tooltip>
          <Tooltip title={voice === "recording" ? t.ai.stop : t.ai.voice}>
            {voice === "recording" ? (
              <Button type="primary" danger shape="circle" icon={<BorderOutlined />} aria-label={t.ai.stop} style={ROUND} onClick={() => stopRecording()} />
            ) : (
              <Button
                shape="circle"
                icon={<AudioOutlined />}
                aria-label={t.ai.voice}
                style={ROUND}
                loading={voice === "transcribing"}
                disabled={busy}
                onClick={startRecording}
              />
            )}
          </Tooltip>
          <Tooltip title={t.ai.keyboard}>
            <Button
              type={mode === "text" ? "primary" : "default"}
              shape="circle"
              icon={<KeyboardIcon />}
              aria-label={t.ai.keyboard}
              style={ROUND}
              onClick={() => setMode(mode === "text" ? "choose" : "text")}
            />
          </Tooltip>
        </div>
      )}
    </div>
  );
}