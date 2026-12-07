import { request } from "../../shared/api/client";

/**
 * Clădirile cu săli de ședință. Backendul nu are încă o listă de oficii, așa că ea stă aici, într-un singur loc;
 * asistentul vocal folosește același officeId = 1. Când apare lista în backend, se înlocuiește doar constanta.
 */
export const MEETING_OFFICES: { id: number; name: string }[] = [{ id: 1, name: "Zity Mall" }];

// Sălile din backend aparțin oficiului 1: Zity Mall, etajul 7, singurul etaj cu plan desenat
export const ROOMS_OFFICE_ID = MEETING_OFFICES[0].id;

/** O sală cu starea ei în intervalul cerut. Aici câmpurile vin în stilul roomId, iar capacitatea e text. */
export type RoomStatus = {
  roomId: number;
  roomAlias: string; // același nume ca pe hartă: „Chili”, „Cabină 1”
  roomCapacity: string;
  roomEquipments: string;
  isBusy: boolean;
};

/** Echipamentul sălii ca listă: „TV,  Whiteboard” → ["TV", "Whiteboard"]. */
export const roomEquipment = (room: RoomStatus): string[] =>
  room.roomEquipments
    .split(",")
    .map((item) => item.trim().replace(/\s+/g, " "))
    .filter(Boolean);

/** Sala încape toți oamenii și are tot echipamentul cerut; literele mari nu contează. */
export function roomFits(room: RoomStatus, people: number | null, equipment: readonly string[]): boolean {
  const has = new Set(roomEquipment(room).map((item) => item.toLowerCase()));
  const enoughSeats = people === null || parseInt(room.roomCapacity, 10) >= people;
  return enoughSeats && equipment.every((item) => has.has(item.toLowerCase()));
}

/** Un coleg, din căutare sau din lista participanților unei ședințe. */
export type Person = { id: number; email: string; full_name: string };

/** "daily" = de luni până vineri, weekendul se sare. */
export type Recurrence = "none" | "daily" | "weekly" | "biweekly";

export type ApiRoomBooking = {
  id: number;
  room_id: number;
  user_id: number;
  starts_at: string;
  ends_at: string;
  status: "confirmed" | "cancelled";
  created_at: string;
  is_checked_in: boolean;
  subject: string;
  agenda: string | null;
  attendees: Person[];
  series_id: string | null;
  recurrence: Recurrence;
};

/** Ce se trimite la rezervarea unei săli, pe lângă sală și interval. */
export type MeetingDetails = {
  subject: string;
  agenda: string;
  attendees: Person[];
  recurrence: Recurrence;
  /** Ultima zi a seriei, AAAA-LL-ZZ, în ora biroului; doar pentru o ședință care se repetă. */
  repeatUntil: string | null;
};

/** GET /meeting/getMeetingRoomsWithStatusByOfficeId: toate sălile, cu ocupat / liber. Ora fără fus = ora biroului. */
export function fetchRooms(fromDate: string, toDate: string, officeId: number = ROOMS_OFFICE_ID) {
  const query = new URLSearchParams({ officeId: String(officeId), fromDate, toDate });
  return request<RoomStatus[]>(`/meeting/getMeetingRoomsWithStatusByOfficeId?${query}`);
}

/** GET /meeting/getBusyMeetingRoomsByOfficeId: doar id-urile sălilor ocupate în interval. */
export function fetchBusyRoomIds(fromDate: string, toDate: string, officeId: number = ROOMS_OFFICE_ID) {
  const query = new URLSearchParams({ officeId: String(officeId), fromDate, toDate });
  return request<number[]>(`/meeting/getBusyMeetingRoomsByOfficeId?${query}`);
}

/** Răspunsul e prima ședință; celelalte dintr-o serie au același series_id. */
export function createRoomBooking(roomId: number, startsAt: string, endsAt: string, details: MeetingDetails) {
  const repeats = details.recurrence !== "none";
  return request<ApiRoomBooking>("/meeting/bookings", {
    method: "POST",
    body: JSON.stringify({
      room_id: roomId,
      starts_at: startsAt,
      ends_at: endsAt,
      subject: details.subject.trim(),
      agenda: details.agenda.trim() || null,
      attendee_ids: details.attendees.map((p) => p.id),
      recurrence: details.recurrence,
      ...(repeats ? { repeat_until: details.repeatUntil } : {}),
    }),
  });
}

/** GET /users/search: până la 10 colegi activi după o parte din nume sau e-mail; cel puțin 2 caractere. */
export function searchUsers(q: string, signal?: AbortSignal) {
  return request<Person[]>(`/users/search?${new URLSearchParams({ q })}`, { signal });
}

/** O ședință din lista mea: rezervată de mine sau la care sunt invitat; doar organizatorul o poate anula. */
export type MyRoomBooking = ApiRoomBooking & { organizer: Person };

/** Ședințele rezervate de utilizator și cele la care e invitat. */
export function fetchMyRoomBookings() {
  return request<MyRoomBooking[]>("/meeting/bookings/me");
}

export function cancelRoomBooking(id: number) {
  return request<ApiRoomBooking>(`/meeting/bookings/${id}/cancel`, { method: "PATCH" });
}

/** Anulează toate ședințele seriei care nu s-au încheiat încă. */
export function cancelRoomSeries(seriesId: string) {
  return request<ApiRoomBooking[]>(`/meeting/bookings/series/${encodeURIComponent(seriesId)}/cancel`, { method: "PATCH" });
}

/** POST /meeting/bookings/{id}/check-in: confirmă prezența în sală, ca la locuri (de la 5 minute înainte de început). */
export function checkInRoom(id: number) {
  return request<ApiRoomBooking>(`/meeting/bookings/${id}/check-in`, { method: "POST" });
}