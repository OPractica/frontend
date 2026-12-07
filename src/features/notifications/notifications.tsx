import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import dayjs from "dayjs";
import { Button, Drawer, Empty, List, message } from "antd";
import { CheckCircleOutlined, ClockCircleOutlined, CloseCircleOutlined, LoginOutlined } from "@ant-design/icons";
import { timeLabel, useBookings } from "../../entities/booking/bookings";
import { useLanguage } from "../../shared/i18n/language";
import { dayMonth, floorName, placeName } from "../../shared/i18n/format";
import { locationOf } from "../../entities/office/offices";
import { checkIn, fetchMyBookings, inOfficeTime } from "../../entities/booking/bookingsApi";
import { checkInState } from "../../entities/booking/checkIn";
import { checkInRoom, fetchMyRoomBookings, fetchRooms } from "../../entities/meeting-room/roomsApi";
import { fetchSeats } from "../../entities/seat/seatsApi";
import { ApiError } from "../../shared/api/client";
import CheckInButton from "../../entities/booking/CheckInButton";

const sameEmail = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

export type NoticeKind = "booked" | "cancelled" | "reminder" | "checkin";

/**
 * Notificarea ține minte datele (locul, ziua, orele), nu textul gata scris.
 * Textul se compune la afișare, în limba aleasă atunci, ca la schimbarea limbii să se traducă și notificările vechi.
 */
type NoticeData = {
  place: string;
  /** Ziua, AAAA-LL-ZZ. */
  date: string;
  /** Orele, de forma "09:00". */
  from: string;
  to: string;
  /** Etajul, pentru „unde” (doar la rezervare). */
  floorId?: string;
  /** Doar la check-in: felul rezervării, id-ul ei și începutul (ISO), ca butonul să știe fereastra. */
  bookingKind?: "seat" | "room";
  bookingId?: number;
  startsAt?: string;
};

export type Notice = NoticeData & { id: string; kind: NoticeKind; createdAt: string; read: boolean; resolved?: boolean };
type NewNotice = NoticeData & { id?: string; kind: NoticeKind };

type NotificationsApi = {
  items: Notice[];
  unread: number;
  push: (n: NewNotice) => void;
  markAllRead: () => void;
  clear: () => void;
  /** Check-in făcut: butonul din notificare devine „confirmat”. */
  resolve: (id: string) => void;
  remove: (id: string) => void;
};

const NotificationsContext = createContext<NotificationsApi | null>(null);
// v2: notificările țin date, nu text (cele din v1 erau texte gata scrise și nu se pot traduce)
const storageKey = (email: string) => `workplace-booking.notifications.v2.${email}`;

function load(email: string): Notice[] {
  try {
    const raw = window.localStorage.getItem(storageKey(email));
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (n): n is Notice =>
        typeof n === "object" &&
        n !== null &&
        typeof n.id === "string" &&
        typeof n.place === "string" &&
        typeof n.date === "string" &&
        typeof n.from === "string" &&
        typeof n.to === "string" &&
        typeof n.createdAt === "string" &&
        typeof n.read === "boolean" &&
        (n.kind === "booked" || n.kind === "cancelled" || n.kind === "reminder" || n.kind === "checkin")
    );
  } catch {
    return [];
  }
}

/** Notificările sunt separate pentru fiecare utilizator; provider-ul se reia cu `key={email}`. */
export function NotificationsProvider({ userEmail, children }: { userEmail: string; children: ReactNode }) {
  const [items, setItems] = useState<Notice[]>(() => load(userEmail));

  useEffect(() => {
    try {
      window.localStorage.setItem(storageKey(userEmail), JSON.stringify(items));
    } catch {
      /* fără salvare */
    }
  }, [items, userEmail]);

  const push = useCallback((n: NewNotice) => {
    setItems((prev) => {
      const id = n.id ?? `n-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      if (prev.some((p) => p.id === id)) return prev;
      const next: Notice = { ...n, id, createdAt: new Date().toISOString(), read: false };
      return [next, ...prev].slice(0, 50);
    });
  }, []);

  const markAllRead = useCallback(() => {
    setItems((prev) => (prev.every((i) => i.read) ? prev : prev.map((i) => ({ ...i, read: true }))));
  }, []);

  const clear = useCallback(() => setItems([]), []);

  const resolve = useCallback((id: string) => {
    setItems((prev) => prev.map((i) => (i.id === id ? { ...i, resolved: true } : i)));
  }, []);

  const remove = useCallback((id: string) => {
    setItems((prev) => prev.filter((i) => i.id !== id));
  }, []);

  const value = useMemo(
    () => ({ items, unread: items.filter((i) => !i.read).length, push, markAllRead, clear, resolve, remove }),
    [items, push, markAllRead, clear, resolve, remove]
  );

  return <NotificationsContext.Provider value={value}>{children}</NotificationsContext.Provider>;
}

// eslint-disable-next-line react-refresh/only-export-components
export function useNotifications(): NotificationsApi {
  const api = useContext(NotificationsContext);
  if (!api) throw new Error("useNotifications must be used inside NotificationsProvider");
  return api;
}

/**
 * Când se deschide fereastra de check-in a unei rezervări (loc sau sală), apare o notificare cu butonul de confirmare.
 * Lista se cere la 30 de secunde; id-ul notificării e fix pentru rezervare, deci apare o singură dată.
 */
function useCheckInNotices(userEmail: string) {
  const { push } = useNotifications();
  const labels = useRef<{ seats: Record<number, string>; rooms: Record<number, string> } | null>(null);

  useEffect(() => {
    let cancelled = false;

    const loadLabels = async () => {
      if (labels.current) return labels.current;
      const today = inOfficeTime(new Date().toISOString()).format("YYYY-MM-DD");
      const [seats, rooms] = await Promise.all([
        fetchSeats(),
        fetchRooms(`${today}T00:00:00`, `${today}T00:01:00`),
      ]);
      labels.current = {
        seats: Object.fromEntries(seats.map((s) => [s.id, s.label])),
        rooms: Object.fromEntries(rooms.map((r) => [r.roomId, r.roomAlias])),
      };
      return labels.current;
    };

    const tick = async () => {
      try {
        const [seatBookings, roomBookings] = await Promise.all([fetchMyBookings(), fetchMyRoomBookings()]);
        const now = inOfficeTime(new Date().toISOString());
        const isOpen = (startsAt: string, checkedIn: boolean) =>
          checkInState(inOfficeTime(startsAt), now, checkedIn) === "open";

        const dueSeats = seatBookings.filter((b) => isOpen(b.starts_at, b.is_checked_in));
        // Check-in-ul îl face doar organizatorul; ședințele la care e invitat nu-l privesc
        const dueRooms = roomBookings.filter(
          (b) => sameEmail(b.organizer.email, userEmail) && isOpen(b.starts_at, b.is_checked_in)
        );
        if (cancelled || (dueSeats.length === 0 && dueRooms.length === 0)) return;

        const names = await loadLabels();
        if (cancelled) return;

        dueSeats.forEach((b) => {
          const start = inOfficeTime(b.starts_at);
          push({
            id: `checkin-seat-${b.id}`,
            kind: "checkin",
            bookingKind: "seat",
            bookingId: b.id,
            startsAt: b.starts_at,
            place: names.seats[b.seat_id] ?? `#${b.seat_id}`,
            date: start.format("YYYY-MM-DD"),
            from: start.format("HH:mm"),
            to: inOfficeTime(b.ends_at).format("HH:mm"),
          });
        });
        dueRooms.forEach((b) => {
          const start = inOfficeTime(b.starts_at);
          push({
            id: `checkin-room-${b.id}`,
            kind: "checkin",
            bookingKind: "room",
            bookingId: b.id,
            startsAt: b.starts_at,
            place: names.rooms[b.room_id] ?? `#${b.room_id}`,
            date: start.format("YYYY-MM-DD"),
            from: start.format("HH:mm"),
            to: inOfficeTime(b.ends_at).format("HH:mm"),
          });
        });
      } catch {
        /* fără rețea sau neautentificat: se încearcă din nou la următorul ciclu */
      }
    };

    void tick();
    const id = setInterval(() => void tick(), 30_000);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [push, userEmail]);
}

/** La fiecare rezervare proprie de azi care nu s-a încheiat, apare o reamintire (o singură dată pe rezervare). */
export function RemindersWatcher({ userEmail }: { userEmail: string }) {
  const { bookings } = useBookings();
  const { push } = useNotifications();
  useCheckInNotices(userEmail);

  useEffect(() => {
    const now = new Date();
    const today = dayjs(now).format("YYYY-MM-DD");
    bookings.forEach((b) => {
      if (b.userId === userEmail && b.date === today && b.to > now.getHours() + now.getMinutes() / 60) {
        push({
          id: `reminder-${b.id}`,
          kind: "reminder",
          place: b.placeId,
          date: b.date,
          from: timeLabel(b.from),
          to: timeLabel(b.to),
        });
      }
    });
  }, [bookings, userEmail, push]);

  return null;
}

const ICONS: Record<NoticeKind, ReactNode> = {
  booked: <CheckCircleOutlined style={{ color: "#52c41a", fontSize: 20 }} />,
  cancelled: <CloseCircleOutlined style={{ color: "#f5222d", fontSize: 20 }} />,
  reminder: <ClockCircleOutlined style={{ color: "#ff7900", fontSize: 20 }} />,
  checkin: <LoginOutlined style={{ color: "#ff7900", fontSize: 20 }} />,
};

export function NotificationsDrawer({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { items, markAllRead, clear, resolve, remove } = useNotifications();
  const { t } = useLanguage();
  const [messageApi, contextHolder] = message.useMessage();

  // Ora de acum, ca butonul de check-in din notificare să-și schimbe singur starea cât timp panoul e deschis
  const [now, setNow] = useState(() => inOfficeTime(new Date().toISOString()));
  useEffect(() => {
    if (!open) return;
    const update = () => setNow(inOfficeTime(new Date().toISOString()));
    const first = setTimeout(update, 0); // la deschidere ora se actualizează imediat
    const id = setInterval(update, 30_000);
    return () => {
      clearTimeout(first);
      clearInterval(id);
    };
  }, [open]);

  const [busyId, setBusyId] = useState<string | null>(null);
  const handleCheckIn = async (n: Notice) => {
    if (n.bookingId === undefined || !n.bookingKind) return;
    setBusyId(n.id);
    try {
      if (n.bookingKind === "seat") await checkIn(n.bookingId);
      else await checkInRoom(n.bookingId);
      resolve(n.id);
      messageApi.success(t.checkIn.success(placeName(t, n.place)));
    } catch (e) {
      const status = e instanceof ApiError ? e.status : 0;
      if (status === 422) messageApi.error(t.checkIn.notYet);
      else if (status === 400 || status === 404 || status === 409) {
        // fereastra a trecut, rezervarea e anulată sau confirmată deja
        messageApi.error(t.checkIn.notPossible);
        remove(n.id);
      } else messageApi.error(t.checkIn.failed);
    } finally {
      setBusyId(null);
    }
  };

  // Textul notificării, în limba de acum
  const textOf = (n: Notice) => {
    const when = `${dayMonth(dayjs(n.date))}, ${n.from}–${n.to}`;
    const place = placeName(t, n.place);
    if (n.kind === "booked") {
      const where = n.floorId ? locationOf(n.floorId, (f) => floorName(t, f)) : "";
      return where ? t.booking.bookedNotice(place, when, where) : t.booking.booked(place, when);
    }
    if (n.kind === "cancelled") return t.mine.cancelledNotice(place, when);
    if (n.kind === "checkin") return `${place}, ${n.from}–${n.to}`;
    return t.notices.today(place, `${n.from}–${n.to}`);
  };

  const close = () => {
    markAllRead(); // ce ai văzut se marchează citit la închidere
    onClose();
  };

  return (
    <Drawer
      title={t.menu.notifications}
      open={open}
      onClose={close}
      width={380}
      extra={
        items.length > 0 ? (
          <Button size="small" onClick={clear}>
            {t.notices.clearAll}
          </Button>
        ) : null
      }
    >
      {contextHolder}
      {items.length === 0 ? (
        <Empty description={t.notices.empty} />
      ) : (
        <List
          itemLayout="horizontal"
          dataSource={items}
          renderItem={(n) => (
            <List.Item
              key={n.id}
              actions={
                n.kind === "checkin" && n.startsAt
                  ? [
                      <CheckInButton
                        key="checkin"
                        start={inOfficeTime(n.startsAt)}
                        now={now}
                        checkedIn={!!n.resolved}
                        busy={busyId === n.id}
                        onCheckIn={() => handleCheckIn(n)}
                      />,
                    ]
                  : undefined
              }
            >
              <List.Item.Meta
                avatar={ICONS[n.kind]}
                title={<span style={{ fontWeight: n.read ? 400 : 600 }}>{textOf(n)}</span>}
                description={`${dayMonth(dayjs(n.createdAt))}, ${dayjs(n.createdAt).format("HH:mm")}`}
              />
            </List.Item>
          )}
        />
      )}
    </Drawer>
  );
}