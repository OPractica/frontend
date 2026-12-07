import { useEffect, useState } from "react";
import { Button, Popconfirm, Popover, Space, Table, Tag, Tooltip, Typography, message, theme as antdTheme, type TableColumnsType } from "antd";
import { RetweetOutlined } from "@ant-design/icons";
import { cancelBooking, checkIn, fetchMyBookings, inOfficeTime } from "../../entities/booking/bookingsApi";
import { checkInState } from "../../entities/booking/checkIn";
import CheckInButton from "../../entities/booking/CheckInButton";
import { locationOf } from "../../entities/office/offices";
import { fetchSeats } from "../../entities/seat/seatsApi";
import {
  cancelRoomBooking,
  cancelRoomSeries,
  checkInRoom,
  fetchMyRoomBookings,
  fetchRooms,
  type Person,
} from "../../entities/meeting-room/roomsApi";
import { useAuth } from "../../features/auth/auth";
import { useNotifications } from "../../features/notifications/notifications";
import { ApiError } from "../../shared/api/client";
import { useLanguage } from "../../shared/i18n/language";
import { floorName, longDate, placeName } from "../../shared/i18n/format";

// Backendul are locuri doar pentru etajul cu plan desenat
const BOOKABLE_FLOOR_ID = "zity-mall-7";

/** Un rând din tabel: o rezervare de loc sau de sală; ambele au check-in. */
type Row = {
  key: string;
  kind: "seat" | "room";
  id: number;
  place: string; // numele de pe hartă: „A01”, „Chili”
  starts_at: string;
  ends_at: string;
  is_checked_in: boolean;
  // Doar pentru săli
  subject?: string;
  attendees?: Person[];
  series_id?: string | null;
  /** Ședința e a altcuiva, iar eu sunt invitat: o vede, dar n-o anulează și nu face check-in. */
  organizer?: Person | null;
};

const timeOf = (b: Row) =>
  `${inOfficeTime(b.starts_at).format("HH:mm")}–${inOfficeTime(b.ends_at).format("HH:mm")}`;

export default function MyBookingsPage() {
  const { user, isGuest } = useAuth();
  const { t } = useLanguage();
  const { push } = useNotifications();
  const [messageApi, contextHolder] = message.useMessage();
  // Culorile vin din tema antd (light/dark), nu sunt scrise de mână
  const { token } = antdTheme.useToken();

  const [bookings, setBookings] = useState<Row[]>([]);
  const [loading, setLoading] = useState(!isGuest);
  // Crește după fiecare anulare, ca lista să fie cerută din nou
  const [reload, setReload] = useState(0);
  // Rezervarea pentru care se trimite acum check-in-ul
  const [checkingId, setCheckingId] = useState<string | null>(null);

  // Ora de acum, actualizată la 30 de secunde, ca butonul de check-in să-și schimbe singur starea
  const [now, setNow] = useState(() => inOfficeTime(new Date().toISOString()));
  useEffect(() => {
    const id = setInterval(() => setNow(inOfficeTime(new Date().toISOString())), 30_000);
    return () => clearInterval(id);
  }, []);

  // O rezervare fără check-in la timp e anulată de backend în cel mult un minut;
  // cât timp există una expirată, lista se cere din nou, ca ea să dispară.
  const hasExpired = bookings.some(
    (b) => checkInState(inOfficeTime(b.starts_at), now, b.is_checked_in) === "expired"
  );
  useEffect(() => {
    if (!hasExpired) return;
    const id = setInterval(() => setReload((n) => n + 1), 30_000);
    return () => clearInterval(id);
  }, [hasExpired]);

  useEffect(() => {
    if (isGuest) return;
    let cancelled = false;

    // Lista sălilor se cere doar pentru nume; intervalul nu contează aici
    const today = inOfficeTime(new Date().toISOString()).format("YYYY-MM-DD");
    Promise.all([
      fetchMyBookings(),
      fetchSeats(),
      fetchMyRoomBookings(),
      fetchRooms(`${today}T00:00:00`, `${today}T00:01:00`),
    ])
      .then(([mine, seats, myRooms, rooms]) => {
        if (cancelled) return;
        const seatLabels = Object.fromEntries(seats.map((s) => [s.id, s.label]));
        const roomLabels = Object.fromEntries(rooms.map((r) => [r.roomId, r.roomAlias]));
        const rows: Row[] = [
          ...mine.map((b) => ({ ...b, key: `seat-${b.id}`, kind: "seat" as const, place: seatLabels[b.seat_id] ?? `#${b.seat_id}` })),
          ...myRooms.map((b) => ({
            ...b,
            key: `room-${b.id}`,
            kind: "room" as const,
            place: roomLabels[b.room_id] ?? `#${b.room_id}`,
            organizer: b.organizer.email.toLowerCase() === user.email.toLowerCase() ? null : b.organizer,
          })),
        ];
        rows.sort((a, b) => a.starts_at.localeCompare(b.starts_at));
        setBookings(rows);
      })
      .catch(() => {
        if (!cancelled) messageApi.error(t.mine.loadFailed);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [isGuest, user.email, reload, messageApi, t]);

  const placeOf = (b: Row) => placeName(t, b.place);

  // Cu `wholeSeries` se anulează toate ședințele seriei care nu s-au încheiat încă
  const handleCancel = async (b: Row, wholeSeries = false) => {
    let cancelled: { starts_at: string; ends_at: string }[] = [b];
    try {
      if (b.kind === "seat") await cancelBooking(b.id);
      else if (wholeSeries && b.series_id) cancelled = await cancelRoomSeries(b.series_id);
      else await cancelRoomBooking(b.id);
    } catch {
      messageApi.error(t.mine.cancelFailed);
      return;
    }
    cancelled.forEach((c) => {
      const start = inOfficeTime(c.starts_at);
      push({
        kind: "cancelled",
        place: b.place,
        date: start.format("YYYY-MM-DD"),
        from: start.format("HH:mm"),
        to: inOfficeTime(c.ends_at).format("HH:mm"),
      });
    });
    setReload((n) => n + 1);
  };

  const handleCheckIn = async (b: Row) => {
    setCheckingId(b.key);
    try {
      const updated = b.kind === "seat" ? await checkIn(b.id) : await checkInRoom(b.id);
      setBookings((prev) => prev.map((x) => (x.key === b.key ? { ...x, is_checked_in: updated.is_checked_in } : x)));
      messageApi.success(t.checkIn.success(placeOf(b)));
    } catch (e) {
      const status = e instanceof ApiError ? e.status : 0;
      if (status === 422) messageApi.error(t.checkIn.notYet);
      else if (status === 400 || status === 404 || status === 409) {
        // fereastra a trecut, rezervarea a fost anulată sau confirmată deja: lista se ia din nou
        messageApi.error(t.checkIn.notPossible);
        setReload((n) => n + 1);
      } else messageApi.error(t.checkIn.failed);
    } finally {
      setCheckingId(null);
    }
  };

  const columns: TableColumnsType<Row> = [
    {
      title: t.mine.place,
      key: "place",
      render: (_, b) => (
        <Space size={6}>
          {placeOf(b)}
          {b.organizer && (
            <Tooltip title={t.mine.organizer(b.organizer.full_name)}>
              <Tag color="blue" style={{ marginInlineEnd: 0 }}>
                {t.mine.invited}
              </Tag>
            </Tooltip>
          )}
          {b.series_id && (
            <Tooltip title={t.mine.series}>
              <RetweetOutlined aria-label={t.mine.series} style={{ color: token.colorPrimary }} />
            </Tooltip>
          )}
        </Space>
      ),
    },
    { title: t.mine.subject, key: "subject", render: (_, b) => b.subject || "—" },
    {
      title: t.mine.attendees,
      key: "attendees",
      render: (_, b) =>
        b.organizer ? (
          <Typography.Text type="secondary">{t.mine.organizer(b.organizer.full_name)}</Typography.Text>
        ) : b.attendees && b.attendees.length > 0 ? (
          <div style={{ display: "flex", flexWrap: "wrap", gap: 4, maxWidth: 260 }}>
            {b.attendees.map((p) => (
              <Tooltip key={p.id} title={p.email}>
                <Tag style={{ marginInlineEnd: 0 }}>{p.full_name}</Tag>
              </Tooltip>
            ))}
          </div>
        ) : (
          "—"
        ),
    },
    { title: t.mine.location, key: "location", render: () => locationOf(BOOKABLE_FLOOR_ID, (f) => floorName(t, f)) },
    { title: t.mine.date, key: "date", render: (_, b) => longDate(inOfficeTime(b.starts_at)) },
    { title: t.mine.time, key: "time", render: (_, b) => timeOf(b) },
    { title: t.mine.status, key: "status", render: () => <Tag color="orange">{t.mine.upcoming}</Tag> },
    {
      title: t.mine.checkIn,
      key: "checkin",
      render: (_, b) =>
        b.organizer ? (
          "—"
        ) : (
          <CheckInButton
            start={inOfficeTime(b.starts_at)}
            now={now}
            checkedIn={b.is_checked_in}
            busy={checkingId === b.key}
            onCheckIn={() => handleCheckIn(b)}
          />
        ),
    },
    {
      title: t.mine.actions,
      key: "actions",
      render: (_, b) =>
        b.organizer ? (
          "—"
        ) : b.series_id ? (
          // O ședință dintr-o serie: doar aceasta sau toată seria
          <Popover
            trigger="click"
            title={t.mine.cancelWhich}
            content={
              <Space>
                <Button size="small" onClick={() => handleCancel(b)}>
                  {t.mine.cancelOne}
                </Button>
                <Button size="small" danger onClick={() => handleCancel(b, true)}>
                  {t.mine.cancelSeries}
                </Button>
              </Space>
            }
          >
            <Button size="small" danger>
              {t.mine.cancel}
            </Button>
          </Popover>
        ) : (
          <Popconfirm
            title={t.mine.confirm}
            okText={t.mine.confirmOk}
            cancelText={t.mine.keep}
            onConfirm={() => handleCancel(b)}
          >
            <Button size="small" danger>
              {t.mine.cancel}
            </Button>
          </Popconfirm>
        ),
    },
  ];

  return (
    <div
      style={{
        background: token.colorBgContainer,
        border: `1px solid ${token.colorBorderSecondary}`,
        borderRadius: token.borderRadiusLG,
        padding: token.paddingMD,
      }}
    >
      {contextHolder}
      <Typography.Title level={4} style={{ marginTop: 0 }}>
        {t.menu.mine}
      </Typography.Title>
      <Table<Row>
        rowKey="key"
        columns={columns}
        dataSource={isGuest ? [] : bookings}
        loading={loading}
        pagination={false}
        scroll={{ x: true }}
        locale={{ emptyText: isGuest ? t.mine.signInToSee : t.mine.empty }}
      />
    </div>
  );
}