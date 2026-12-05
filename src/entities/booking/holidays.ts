import type { Dayjs } from "dayjs";

/** Sărbătorile cu dată fixă (LL-ZZ), în care oficiul e închis; aceeași listă ca în backend. */
export const PUBLIC_HOLIDAYS: readonly string[] = [
  "01-01",
  "01-07",
  "01-08",
  "03-08",
  "05-01",
  "05-09",
  "06-01",
  "08-27",
  "08-31",
  "10-14",
  "12-25",
];

export const isHoliday = (d: Dayjs) => PUBLIC_HOLIDAYS.includes(d.format("MM-DD"));

/** Oficiul e închis sâmbăta, duminica și de sărbători. */
export const isClosedDay = (d: Dayjs) => d.day() === 0 || d.day() === 6 || isHoliday(d);
