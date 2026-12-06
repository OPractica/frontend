import { useEffect, useRef, useState } from "react";
import { DatePicker, Input, Select, Spin, Tag, theme as antdTheme } from "antd";
import { RetweetOutlined } from "@ant-design/icons";
import dayjs, { type Dayjs } from "dayjs";
import {
  MEETING_OFFICES,
  searchUsers,
  type MeetingDetails,
  type Person,
  type Recurrence,
} from "../../entities/meeting-room/roomsApi";
import { useLanguage } from "../../shared/i18n/language";
import { AGENDA_MAX, SUBJECT_MAX, repeatUntilAllowed, seriesDays } from "./meetingDetails";

const SEARCH_MIN = 2;
const SEARCH_DELAY_MS = 300;


type Props = {
  value: MeetingDetails;
  onChange: (value: MeetingDetails) => void;
  /** Ziua ședinței (prima, pentru o serie). */
  date: Dayjs;
  officeId: number;
  onOfficeChange: (officeId: number) => void;
  /** Erori de la backend, afișate lângă câmpul lor. */
  attendeesError?: string | null;
  repeatError?: string | null;
};

export default function RoomBookingForm({ value, onChange, date, officeId, onOfficeChange, attendeesError, repeatError }: Props) {
  const { t } = useLanguage();
  const { token } = antdTheme.useToken();
  const set = (patch: Partial<MeetingDetails>) => onChange({ ...value, ...patch });

  // Căutarea colegilor: după 2 caractere, cu o pauză de 300 ms; răspunsul vechi se anulează
  const [query, setQuery] = useState("");
  const [found, setFound] = useState<Person[]>([]);
  const [searching, setSearching] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const controller = useRef<AbortController | null>(null);

  // La demontare nu mai rămâne nicio căutare în curs
  useEffect(
    () => () => {
      clearTimeout(timer.current);
      controller.current?.abort();
    },
    []
  );

  const search = (text: string) => {
    setQuery(text);
    clearTimeout(timer.current);
    controller.current?.abort();
    const q = text.trim();
    if (q.length < SEARCH_MIN) {
      // Sub 2 caractere backendul răspunde 422, așa că cererea nu se trimite
      setFound([]);
      setSearching(false);
      return;
    }
    setSearching(true);
    timer.current = setTimeout(() => {
      const c = new AbortController();
      controller.current = c;
      searchUsers(q, c.signal)
        .then((rows) => {
          if (!c.signal.aborted) setFound(rows);
        })
        .catch(() => {
          if (!c.signal.aborted) setFound([]);
        })
        .finally(() => {
          if (!c.signal.aborted) setSearching(false);
        });
    }, SEARCH_DELAY_MS);
  };

  const chosen = new Set(value.attendees.map((p) => p.id));
  const options = found
    .filter((p) => !chosen.has(p.id))
    .map((p) => ({
      value: p.id,
      label: (
        <div style={{ lineHeight: 1.3 }}>
          <div>{p.full_name}</div>
          <div style={{ fontSize: 12, color: token.colorTextSecondary }}>{p.email}</div>
        </div>
      ),
    }));

  const addAttendee = (id: number | null) => {
    const person = found.find((p) => p.id === id);
    if (person && !chosen.has(person.id)) set({ attendees: [...value.attendees, person] });
    search("");
  };

  const repeats = value.recurrence !== "none";
  const count = seriesDays(date, value.recurrence, value.repeatUntil).length;
  const errorText = { color: token.colorErrorText, fontSize: 12, marginTop: 4 } as const;
  const label = { fontWeight: 600, marginBottom: 4, marginTop: 12 } as const;

  return (
    <div>
      <div style={{ ...label, marginTop: 0 }}>{t.room.subject}</div>
      <Input
        value={value.subject}
        onChange={(e) => set({ subject: e.target.value })}
        maxLength={SUBJECT_MAX}
        placeholder={t.room.subjectPlaceholder}
        status={value.subject.trim() ? undefined : "warning"}
      />

      <div style={label}>{t.room.agenda}</div>
      <Input.TextArea
        value={value.agenda}
        onChange={(e) => set({ agenda: e.target.value })}
        maxLength={AGENDA_MAX}
        autoSize={{ minRows: 2, maxRows: 6 }}
        placeholder={t.room.agendaPlaceholder}
      />

      <div style={label}>{t.room.attendees}</div>
      <Select<number | null>
        showSearch
        value={null}
        searchValue={query}
        onSearch={search}
        onSelect={addAttendee}
        filterOption={false}
        options={options}
        placeholder={t.room.attendeesPlaceholder}
        suffixIcon={null}
        style={{ width: "100%" }}
        notFoundContent={
          searching ? <Spin size="small" /> : query.trim().length >= SEARCH_MIN ? t.room.noOneFound : null
        }
      />
      {value.attendees.length > 0 && (
        <div style={{ display: "flex", flexWrap: "wrap", gap: 4, marginTop: 6 }}>
          {value.attendees.map((p) => (
            <Tag
              key={p.id}
              closable
              title={p.email}
              onClose={(e) => {
                e.preventDefault();
                set({ attendees: value.attendees.filter((x) => x.id !== p.id) });
              }}
              style={{ marginInlineEnd: 0 }}
            >
              {p.full_name}
            </Tag>
          ))}
        </div>
      )}
      {attendeesError && <div style={errorText}>{attendeesError}</div>}

      <div style={label}>{t.room.location}</div>
      <Select
        value={officeId}
        onChange={onOfficeChange}
        options={MEETING_OFFICES.map((o) => ({ value: o.id, label: o.name }))}
        style={{ width: "100%" }}
      />

      <div style={label}>{t.room.recurrent}</div>
      <Select<Recurrence>
        value={value.recurrence}
        onChange={(recurrence) =>
          set({ recurrence, repeatUntil: recurrence === "none" ? null : value.repeatUntil })
        }
        options={(["none", "daily", "weekly", "biweekly"] as const).map((r) => ({ value: r, label: t.room.repeat[r] }))}
        style={{ width: "100%" }}
      />
      {repeats && (
        <>
          <div style={{ ...label, fontWeight: 400 }}>{t.room.repeatUntil}</div>
          <DatePicker
            value={value.repeatUntil ? dayjs(value.repeatUntil) : null}
            onChange={(d) => set({ repeatUntil: d ? d.format("YYYY-MM-DD") : null })}
            disabledDate={(d) => !repeatUntilAllowed(date, d)}
            defaultPickerValue={date}
            format="DD.MM.YYYY"
            status={value.repeatUntil ? undefined : "warning"}
            style={{ width: "100%" }}
          />
          {value.repeatUntil ? (
            <div style={{ fontSize: 12, color: token.colorTextSecondary, marginTop: 4 }}>
              <RetweetOutlined /> {t.room.seriesCount(count, dayjs(value.repeatUntil).format("DD.MM"))}
            </div>
          ) : (
            <div style={{ fontSize: 12, color: token.colorWarningText, marginTop: 4 }}>{t.room.repeatUntilRequired}</div>
          )}
          {repeatError && <div style={errorText}>{repeatError}</div>}
        </>
      )}
    </div>
  );
}
