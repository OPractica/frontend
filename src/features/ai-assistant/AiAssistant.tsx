import { useEffect, useRef, useState } from "react";
import { Button, Input, Tooltip, message, theme as antdTheme } from "antd";
import {
  AudioOutlined,
  BorderOutlined,
  CloseOutlined,
  CustomerServiceOutlined,
  FullscreenExitOutlined,
  FullscreenOutlined,
  MutedOutlined,
  RobotOutlined,
  SendOutlined,
  SoundOutlined,
} from "@ant-design/icons";
import { ApiError } from "../../shared/api/client";
import { useLanguage } from "../../shared/i18n/language";
import { sendChat, transcribe, type SpeechLang } from "./aiApi";
import { remember, rememberClosed, takeAfterRemount, type ChatMessage, type Mode } from "./assistantMemory";
import { audioContext, canRecord, createRecorder, type AudioRecorder } from "./audioRecorder";
import { EDGE, MIN_SIZE, useChatWindow } from "./useChatWindow";
import { useHandsFree } from "./useHandsFree";
import { useSpeech, type Voice } from "./useSpeech";
import { watchVoiceActivity, type VoiceActivity } from "./voiceActivity";

// După atâtea secunde înregistrarea se oprește singură (serverul primește cel mult un minut)
const MAX_RECORDING_SECONDS = 60;
// Limita lui POST /ai/chat pentru text
const MAX_TEXT = 2000;

// Alegerea „citește răspunsurile cu voce tare” se ține minte în browser
const SPEAK_ANSWERS_KEY = "ai.speakAnswers";

function readSpeakAnswers() {
  try {
    return localStorage.getItem(SPEAK_ANSWERS_KEY) === "on";
  } catch {
    return false;
  }
}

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
 *
 * Părțile lui: useChatWindow (fereastra), useSpeech (citirea cu voce tare), useHandsFree (modul fără mâini),
 * voiceActivity.ts (când omul vorbește și când face pauză), assistantMemory.ts (chat-ul la schimbarea limbii).
 */
export default function AiAssistant({ signedIn, onReply }: Props) {
  const { t, lang } = useLanguage();
  const { token } = antdTheme.useToken();
  const [messageApi, contextHolder] = message.useMessage();

  // Starea lăsată de asistentul de dinainte, dacă pagina s-a reconstruit la schimbarea limbii
  const [restored] = useState(takeAfterRemount);

  const [mode, setMode] = useState<Mode>(restored?.mode ?? "closed");
  const [messages, setMessages] = useState<ChatMessage[]>(restored?.messages ?? []);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  // Id-ul conversației: cu el asistentul ține minte mesajele de dinainte. E un ref, nu o stare:
  // în modul fără mâini întrebările următoare pleacă din funcții create la prima înregistrare,
  // și tot trebuie să ducă id-ul ultimului răspuns
  const sessionIdRef = useRef<string | null>(restored?.sessionId ?? null);
  const busyRef = useRef(false);
  const signedInRef = useRef(signedIn);
  useEffect(() => {
    signedInRef.current = signedIn;
  }, [signedIn]);
  // Limba site-ului, în care se recunoaște vorbirea: înregistrările din modul fără mâini
  // pornesc din funcții vechi, așa că limba se ia din ref, nu din closure
  const langRef = useRef(lang as SpeechLang);
  useEffect(() => {
    langRef.current = lang as SpeechLang;
  }, [lang]);
  // După închiderea paginii nu mai pornesc nici microfonul, nici vocea
  const mountedRef = useRef(true);
  // Crește la fiecare închidere a asistentului: o recunoaștere sau un răspuns pornit înainte
  // nu mai trimite nimic asistentului, nu mai citește și nu mai pornește microfonul
  const turnRef = useRef(0);
  // Cererea de recunoaștere în curs, ca închiderea s-o poată opri
  const transcribeAbortRef = useRef<AbortController | null>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const { chatRef, size, place, enlarged, startDrag, drag, endDrag, toggleEnlarge } = useChatWindow(mode);

  const [voice, setVoice] = useState<Voice>("idle");
  const recorderRef = useRef<AudioRecorder | null>(null);
  const timerRef = useRef<number | undefined>(undefined);
  // La închiderea asistentului în timpul înregistrării, sunetul nu se mai trimite
  const discardRef = useRef(false);
  // Urmărirea vorbirii în înregistrarea de acum; autoRef: înregistrarea e din modul fără mâini
  const activityRef = useRef<VoiceActivity | null>(null);
  const autoRef = useRef(false);

  // „Citește răspunsurile cu voce tare”: fiecare răspuns nou se citește singur. Oprit implicit
  const [speakAnswers, setSpeakAnswers] = useState(readSpeakAnswers);
  const answerIdRef = useRef(restored?.answerId ?? 0);
  const speakAnswersRef = useRef(speakAnswers);
  const { playing, sayAloud, stopSpeaking } = useSpeech(mountedRef, setVoice);
  const hands = useHandsFree(restored?.handsFreeStartedAt ?? null);
  const { handsFree, handsFreeRef } = hands;

  // Ce se lasă pentru asistentul de după reconstruirea paginii (assistantMemory.ts). Id-ul conversației
  // se schimbă odată cu mesajele (vine cu răspunsul), așa că se scrie și el aici.
  useEffect(() => {
    remember({
      mode,
      messages,
      sessionId: sessionIdRef.current,
      answerId: answerIdRef.current,
      handsFreeStartedAt: handsFree ? hands.startedAtRef.current : null,
    });
  }, [mode, messages, handsFree, hands.startedAtRef]);

  // Lista de mesaje coboară singură la ultimul mesaj
  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight });
  }, [messages, busy, voice]);

  const stopActivityWatch = () => {
    activityRef.current?.stop();
    activityRef.current = null;
  };

  // Dacă pagina se închide în timpul înregistrării, microfonul se eliberează și vocea tace.
  // Dacă pagina doar se reconstruiește (schimbarea limbii), chat-ul și modul fără mâini rămân.
  useEffect(() => {
    mountedRef.current = true;
    // React (StrictMode) poate închide și redeschide asistentul imediat: modul fără mâini rămâne cum era
    handsFreeRef.current = handsFree;
    return () => {
      rememberClosed();
      mountedRef.current = false;
      turnRef.current += 1;
      transcribeAbortRef.current?.abort();
      discardRef.current = true;
      handsFreeRef.current = false;
      window.clearTimeout(timerRef.current);
      stopActivityWatch();
      stopSpeaking();
      if (recorderRef.current?.state === "recording") recorderRef.current.stop();
    };
    // Doar la apariția și dispariția asistentului
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const addError = (error: string) => setMessages((m) => [...m, { from: "ai", text: error, error: true }]);

  // Butonul „Ascultă” de lângă un răspuns: prima apăsare citește, a doua oprește
  const listen = (m: ChatMessage) => {
    if (m.id !== undefined && playing === m.id) {
      stopSpeaking();
      return;
    }
    void sayAloud(m.text, m.language ?? (lang as SpeechLang), m.id ?? null);
  };

  // În modul fără mâini, după fiecare răspuns asistentul ascultă din nou, dar nu mai mult decât
  // HANDS_FREE_MAX_MS de la pornirea modului
  const listenAgain = () => {
    if (!handsFreeRef.current || !mountedRef.current || recorderRef.current !== null || busyRef.current) return;
    if (hands.timeIsUp()) {
      setHandsFreeMode(false);
      messageApi.info(t.ai.handsFreeTimeUp);
      return;
    }
    void startRecording(true);
  };

  // O înregistrare fără folos (liniște sau vorbire neînțeleasă): se ascultă din nou, dar nu la nesfârșit,
  // ca microfonul să nu rămână pornit fără capăt și zgomotul să nu consume recunoașterea
  const missed = () => {
    if (hands.addMiss() && handsFreeRef.current) {
      setHandsFreeMode(false);
      messageApi.warning(t.ai.handsFreeOff);
      return;
    }
    listenAgain();
  };

  const notUnderstood = (error: string) => {
    addError(error);
    missed();
  };

  // spokenLanguage: limba recunoscută în voce, dacă întrebarea a fost spusă
  const ask = async (q: string, spokenLanguage?: SpeechLang) => {
    const turn = turnRef.current;
    setMessages((m) => [...m, { from: "user", text: q }]);
    setBusy(true);
    busyRef.current = true;
    let answer: { text: string; language: SpeechLang; id: number } | null = null;
    try {
      const reply = await sendChat(q, sessionIdRef.current, spokenLanguage);
      sessionIdRef.current = reply.session_id;
      const id = ++answerIdRef.current;
      answer = { text: reply.answer, language: reply.language, id };
      setMessages((m) => [...m, { from: "ai", text: reply.answer, language: reply.language, id }]);
      onReply?.();
    } catch (e) {
      const code = e instanceof ApiError ? e.code : "";
      const status = e instanceof ApiError ? e.status : 0;
      const error =
        status === 401 ? t.ai.signIn : code === "ai_busy" ? t.ai.busy : code === "ai_unavailable" ? t.ai.unavailable : t.ai.failed;
      addError(error);
      if (status === 401) setHandsFreeMode(false);
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
    // Asistentul s-a închis cât se aștepta răspunsul: răspunsul rămâne în chat, dar nu se citește
    if (!mountedRef.current || turn !== turnRef.current) return;
    if (answer && (handsFreeRef.current || speakAnswersRef.current)) {
      await sayAloud(answer.text, answer.language, answer.id);
    }
    if (turn !== turnRef.current) return;
    listenAgain();
  };

  const send = () => {
    const q = text.trim();
    if (!q || busy) return;
    setText("");
    void ask(q);
  };

  // Înregistrarea terminată: se transformă în text, iar textul pleacă la asistent
  const handleAudio = async (audio: Blob) => {
    const turn = turnRef.current;
    const abort = new AbortController();
    transcribeAbortRef.current = abort;
    setVoice("transcribing");
    try {
      const reply = await transcribe(audio, langRef.current, abort.signal);
      // Asistentul s-a închis cât se recunoștea vorbirea: textul nu mai pleacă la asistent
      if (!mountedRef.current || turn !== turnRef.current) return;
      const q = reply.transcription.trim();
      // La liniște sau zgomot, recunoașterea poate întoarce doar semne („.”); fără nicio literă nu e un mesaj
      if (!/\p{L}/u.test(q)) {
        notUnderstood(t.ai.voiceNotUnderstood);
      } else if (q.length > MAX_TEXT) {
        notUnderstood(t.ai.voiceTooLong);
      } else {
        hands.resetMisses();
        setVoice("idle");
        await ask(q, reply.language);
      }
    } catch (e) {
      if (!mountedRef.current || turn !== turnRef.current) return;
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
      // Vorbirea neînțeleasă nu oprește modul fără mâini (decât de mai multe ori la rând);
      // o eroare a serviciului îl oprește
      if (status === 415 || status === 422) notUnderstood(error);
      else {
        addError(error);
        setHandsFreeMode(false);
      }
    } finally {
      if (transcribeAbortRef.current === abort) transcribeAbortRef.current = null;
      setVoice((v) => (v === "transcribing" ? "idle" : v));
    }
  };

  const startingRef = useRef(false);

  const startRecording = async (auto = false) => {
    if (startingRef.current || recorderRef.current) return;
    if (!signedInRef.current) {
      messageApi.warning(t.ai.signIn);
      setHandsFreeMode(false);
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia || !canRecord()) {
      messageApi.error(t.ai.noMic);
      setHandsFreeMode(false);
      return;
    }
    // Contextul audio pornește încă în clic: Safari nu-l lasă să pornească mai târziu
    audioContext();
    stopSpeaking(); // apăsarea pe microfon întrerupe răspunsul citit
    startingRef.current = true;
    const turn = turnRef.current;
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch {
      messageApi.error(t.ai.micDenied);
      setHandsFreeMode(false);
      return;
    } finally {
      startingRef.current = false;
    }
    // Pagina s-a închis, asistentul s-a închis sau modul fără mâini s-a oprit cât se aștepta microfonul
    if (!mountedRef.current || turn !== turnRef.current || (auto && !handsFreeRef.current)) {
      stream.getTracks().forEach((track) => track.stop());
      return;
    }

    // webm/ogg acolo unde browserul le știe, altfel WAV (Safari): ambele merg direct la Azure
    let recorder: AudioRecorder;
    try {
      recorder = createRecorder(stream);
    } catch {
      stream.getTracks().forEach((track) => track.stop());
      messageApi.error(t.ai.noMic);
      setHandsFreeMode(false);
      return;
    }
    const chunks: Blob[] = [];
    recorder.ondataavailable = (e) => {
      if (e.data.size > 0) chunks.push(e.data);
    };
    // Urmărirea vorbirii: în modul fără mâini fraza se încheie la o pauză; în ambele moduri
    // microfonul se oprește dacă omul n-a început să vorbească în câteva secunde
    const activity = watchVoiceActivity(stream, {
      onPause: auto ? () => stopRecording() : undefined,
      onNoSpeech: () => stopRecording(),
    });
    recorder.onstop = () => {
      // heard: s-a auzit vorbire; fără Web Audio nu se știe, așa că înregistrarea se trimite
      const heard = activity ? activity.heard : true;
      activity?.stop();
      if (activityRef.current === activity) activityRef.current = null;
      stream.getTracks().forEach((track) => track.stop()); // se stinge indicatorul de microfon al browserului
      recorderRef.current = null;
      if (discardRef.current) return;
      // În modul fără mâini, o înregistrare fără vorbire (doar liniște) nu se trimite: se ascultă din nou
      if (auto && !heard) {
        missed();
        return;
      }
      const audio = new Blob(chunks, { type: recorder.mimeType });
      if (audio.size === 0) notUnderstood(t.ai.voiceNotUnderstood);
      else void handleAudio(audio);
    };

    discardRef.current = false;
    recorderRef.current = recorder;
    activityRef.current = activity;
    autoRef.current = auto;
    recorder.start();
    setVoice("recording");
    setMode("text"); // chat-ul se deschide, ca să se vadă ce s-a înțeles și ce răspunde asistentul
    timerRef.current = window.setTimeout(() => stopRecording(), MAX_RECORDING_SECONDS * 1000);
  };

  const stopRecording = (discard = false) => {
    window.clearTimeout(timerRef.current);
    stopActivityWatch();
    discardRef.current = discard;
    // „idle” înainte de stop: în Safari (WAV) stop() trimite înregistrarea imediat,
    // iar starea „se recunoaște” nu trebuie suprascrisă
    setVoice((v) => (v === "recording" ? "idle" : v));
    if (recorderRef.current?.state === "recording") recorderRef.current.stop();
  };

  function setHandsFreeMode(on: boolean) {
    hands.setOn(on);
    // O înregistrare din modul fără mâini în curs se aruncă
    if (!on && recorderRef.current && autoRef.current) stopRecording(true);
  }

  // Butonul „Stop” al înregistrării. În modul fără mâini el oprește și modul: altfel înregistrarea
  // s-ar număra ca neînțeleasă și microfonul ar porni din nou. Ce s-a spus până acum se trimite.
  const stopByButton = () => {
    if (handsFreeRef.current) hands.setOn(false);
    stopRecording();
  };

  const toggleHandsFree = () => {
    if (handsFreeRef.current) {
      setHandsFreeMode(false);
      stopSpeaking();
      return;
    }
    setHandsFreeMode(true);
    setMode("text");
    messageApi.info(t.ai.handsFreeOn);
    // Un răspuns citit acum se oprește: startRecording oprește vocea înainte să asculte
    if ((voice === "idle" || voice === "speaking") && !busy) void startRecording(true);
  };

  const toggleSpeakAnswers = () => {
    const next = !speakAnswers;
    speakAnswersRef.current = next;
    setSpeakAnswers(next);
    try {
      localStorage.setItem(SPEAK_ANSWERS_KEY, next ? "on" : "off");
    } catch {
      /* alegerea ține doar până la reîncărcarea paginii */
    }
    if (!next) stopSpeaking();
  };

  // Modul fără mâini era pornit înainte de reconstruirea paginii: se ascultă din nou, în noua limbă
  useEffect(() => {
    if (!handsFreeRef.current) return;
    const resume = window.setTimeout(() => listenAgain(), 0);
    return () => window.clearTimeout(resume);
    // Doar la apariția asistentului
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const close = () => {
    // Ce era pornit înainte (recunoașterea, răspunsul așteptat) nu mai trimite și nu mai citește nimic
    turnRef.current += 1;
    transcribeAbortRef.current?.abort();
    setHandsFreeMode(false);
    stopSpeaking();
    if (recorderRef.current) stopRecording(true);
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
        <Tooltip title={speakAnswers ? t.ai.speakOff : t.ai.speakOn}>
          <Button
            type="text"
            size="small"
            icon={speakAnswers ? <SoundOutlined /> : <MutedOutlined />}
            aria-label={speakAnswers ? t.ai.speakOff : t.ai.speakOn}
            aria-pressed={speakAnswers}
            onClick={toggleSpeakAnswers}
          />
        </Tooltip>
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
            {m.from === "ai" && m.id !== undefined && (
              <div style={{ marginTop: 4, whiteSpace: "normal" }}>
                <Button
                  type="link"
                  size="small"
                  style={{ padding: 0, height: "auto" }}
                  icon={playing === m.id ? <BorderOutlined /> : <SoundOutlined />}
                  aria-pressed={playing === m.id}
                  disabled={voice === "recording"}
                  onClick={() => listen(m)}
                >
                  {playing === m.id ? t.ai.stopListening : t.ai.listen}
                </Button>
              </div>
            )}
          </div>
        ))}
        {voice === "recording" && (
          <div style={{ color: token.colorError, fontSize: textSize }}>{handsFree ? t.ai.handsFreeListening : t.ai.listening}</div>
        )}
        {voice === "transcribing" && <div style={{ color: token.colorTextSecondary, fontSize: textSize }}>{t.ai.transcribing}</div>}
        {voice === "speaking" && <div style={{ color: token.colorTextSecondary, fontSize: textSize }}>{t.ai.speaking}</div>}
        {busy && <div style={{ color: token.colorTextSecondary, fontSize: textSize }}>{t.ai.thinking}</div>}
      </div>

      {signedIn && (
        <div style={{ display: "flex", gap: 8, padding: 12, borderTop: `1px solid ${token.colorBorderSecondary}` }}>
          <Input
            autoFocus
            size={enlarged ? "large" : "middle"}
            value={text}
            maxLength={MAX_TEXT}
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
              <Button type="primary" danger shape="circle" icon={<BorderOutlined />} aria-label={t.ai.stop} style={ROUND} onClick={stopByButton} />
            ) : (
              <Button
                shape="circle"
                icon={<AudioOutlined />}
                aria-label={t.ai.voice}
                style={ROUND}
                loading={voice === "transcribing"}
                disabled={busy}
                onClick={() => void startRecording(handsFree)}
              />
            )}
          </Tooltip>
          <Tooltip title={t.ai.handsFree}>
            <Button
              type={handsFree ? "primary" : "default"}
              shape="circle"
              icon={<CustomerServiceOutlined />}
              aria-label={t.ai.handsFree}
              aria-pressed={handsFree}
              style={ROUND}
              onClick={toggleHandsFree}
            />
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