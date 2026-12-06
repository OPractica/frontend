import dayjs, { type Dayjs } from "dayjs";
import type { MeetingDetails, Recurrence } from "../../entities/meeting-room/roomsApi";

export const SUBJECT_MAX = 200;
export const AGENDA_MAX = 5000;
/** O serie poate ține cel mult 90 de zile după prima ședință (ca în backend). */
export const SERIES_MAX_DAYS = 90;

export const EMPTY_DETAILS: MeetingDetails = { subject: "", agenda: "", attendees: [], recurrence: "none", repeatUntil: null };

const STEP_DAYS: Record<Exclude<Recurrence, "none">, number> = { daily: 1, weekly: 7, biweekly: 14 };

/** Zilele tuturor ședințelor din serie, ca în backend: "daily" sare peste weekend. */
export function seriesDays(first: Dayjs, recurrence: Recurrence, until: string | null): Dayjs[] {
  if (recurrence === "none" || !until) return [first];
  const last = dayjs(until);
  const days: Dayjs[] = [];
  for (let d = first.startOf("day"); !d.isAfter(last, "day"); d = d.add(STEP_DAYS[recurrence], "day")) {
    if (recurrence !== "daily" || (d.day() !== 0 && d.day() !== 6)) days.push(d);
  }
  return days;
}

/** Data de final a seriei se poate alege doar între prima ședință și 90 de zile după ea. */
export const repeatUntilAllowed = (first: Dayjs, d: Dayjs) =>
  !d.isBefore(first, "day") && !d.isAfter(first.add(SERIES_MAX_DAYS, "day"), "day");

/** Formularul nu se poate trimite fără subiect și, pentru o serie, fără data de final. */
export const detailsReady = (v: MeetingDetails) =>
  v.subject.trim().length > 0 && (v.recurrence === "none" || v.repeatUntil !== null);
