import { useEffect, useState, type ReactNode } from "react";
import { Button, Select, Switch, theme as antdTheme } from "antd";
import dayjs, { type Dayjs } from "dayjs";
import { Calendar } from "../../shared/ui/molecules/Calendar";
import { useLanguage } from "../../shared/i18n/language";
import { dayMonth } from "../../shared/i18n/format";
import { timeLabel } from "../../entities/booking";
import { isClosedDay } from "../../entities/booking/holidays";

export type BookingSelection = {
  date: Dayjs;
  hourly: boolean;
  minutes: boolean; // rezervare din 15 în 15 minute
  from: number; // ora de start (pe ore sau pe minute); 9.25 = 09:15
  to: number; // ora de final
};

type Props = {
  placeLabel: string | null; // locul ales pe hartă (deocamdată null)
  placeDetails?: ReactNode; // afișat sub locul ales, de exemplu capacitatea și echipamentul sălii
  form?: ReactNode; // câmpuri în plus înainte de buton, de exemplu detaliile ședinței pentru o sală
  bookDisabled?: boolean; // de exemplu cât timp ședința nu are subiect
  onBook: (selection: BookingSelection) => void;
  // Anunță pagina de fiecare dată când se schimbă data sau orele, ca harta să arate ce e liber.
  // Trebuie să fie o funcție stabilă (de exemplu setState), altfel se reapelează la fiecare randare.
  onSelectionChange?: (selection: BookingSelection) => void;
  // Valorile de pornire (de exemplu din căutarea cu AI). Se aplică doar la montare; schimbă `key` ca să le reiei.
  initial?: BookingSelection;
};

// Orele posibile: 9..18
const HOURS = Array.from({ length: 10 }, (_, i) => 9 + i).map((h) => ({ value: h, label: timeLabel(h) }));

// Pe minute: din 15 în 15 minute, 09:00..18:00 (cea mai scurtă rezervare este de 15 minute)
const QUARTERS = Array.from({ length: 37 }, (_, i) => 9 + i * 0.25).map((h) => ({ value: h, label: timeLabel(h) }));

// Regulile de rezervare: nu în trecut, nu sâmbăta și duminica, nu de sărbători.
const isDisabled = (d: Dayjs) => d.isBefore(dayjs(), "day") || isClosedDay(d);

// Ziua de start: azi, sau prima zi lucrătoare după azi.
const firstWorkingDay = (): Dayjs => {
  let d = dayjs();
  while (isClosedDay(d)) d = d.add(1, "day");
  return d;
};

export default function BookingPanel({ placeLabel, placeDetails, form, bookDisabled, onBook, onSelectionChange, initial }: Props) {
  const { token } = antdTheme.useToken();
  const { t } = useLanguage();
  const [date, setDate] = useState<Dayjs>(initial?.date ?? firstWorkingDay());
  const [hourly, setHourly] = useState(initial?.hourly ?? false);
  const [minutes, setMinutes] = useState(initial?.minutes ?? false);
  const [from, setFrom] = useState(initial?.from ?? 9);
  const [to, setTo] = useState(initial?.to ?? 18);

  useEffect(() => {
    onSelectionChange?.({ date, hourly, minutes, from, to });
  }, [date, hourly, minutes, from, to, onSelectionChange]);

  // „Pe ore” și „Pe minute” nu pot fi pornite în același timp
  const toggleHourly = (on: boolean) => {
    setHourly(on);
    if (on && minutes) {
      // Din minute înapoi la ore întregi: startul în jos, finalul în sus
      setMinutes(false);
      setFrom(Math.floor(from));
      setTo(Math.min(18, Math.ceil(to)));
    }
  };
  const toggleMinutes = (on: boolean) => {
    setMinutes(on);
    if (on) setHourly(false);
  };

  const custom = hourly || minutes;
  const invalidRange = custom && to <= from;
  const canBook = placeLabel !== null && !invalidRange && !bookDisabled;
  const when = custom ? `${timeLabel(from)}–${timeLabel(to)}` : "09:00–18:00";
  const options = minutes ? QUARTERS : HOURS;

  return (
    <div style={{ width: 320 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 8 }}>
        <Switch checked={hourly} onChange={toggleHourly} />
        <span>{t.panel.hourly}</span>
        <Switch checked={minutes} onChange={toggleMinutes} style={{ marginLeft: 12 }} />
        <span>{t.panel.minutes}</span>
      </div>

      {custom && (
        <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 8 }}>
          <Select value={from} onChange={setFrom} options={options} style={{ width: 100 }} />
          <span>{t.panel.to}</span>
          <Select value={to} onChange={setTo} options={options} style={{ width: 100 }} />
        </div>
      )}
      {invalidRange && <div style={{ color: "#cf1322", marginBottom: 8 }}>{t.panel.invalidRange}</div>}

      <Calendar value={date} onChange={setDate} disabledDate={isDisabled} />

      <div style={{ border: `1px dashed ${token.colorBorder}`, borderRadius: 8, padding: 12, fontSize: 12, margin: "12px 0" }}>
        {placeLabel
          ? t.panel.selectedPlace(dayMonth(date), placeLabel, when)
          : t.panel.selectPlace(dayMonth(date))}
        {placeLabel && placeDetails && <div style={{ marginTop: 6 }}>{placeDetails}</div>}
      </div>

      {placeLabel && form && <div style={{ marginBottom: 12 }}>{form}</div>}

      <Button type="primary" block disabled={!canBook} onClick={() => onBook({ date, hourly, minutes, from, to })}>
        {t.panel.book}
      </Button>
    </div>
  );
}