// Send window (013): weekdays + "HH:MM" hours in an IANA time zone. Pure functions; `now` is passed in for tests.

export type SendWindow = { days: string[]; hours: [string, string]; timezone: string };

const parts = (at: number, timeZone: string) => {
  const f = new Intl.DateTimeFormat("en-US", {
    timeZone, weekday: "short", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  });
  const o = Object.fromEntries(f.formatToParts(new Date(at)).map((p) => [p.type, p.value]));
  return { day: o.weekday.toLowerCase().slice(0, 3), hhmm: `${o.hour}:${o.minute}`, date: `${o.year}-${o.month}-${o.day}` };
};

export function isOpen(w: SendWindow, at: number): boolean {
  const p = parts(at, w.timezone);
  return w.days.includes(p.day) && p.hhmm >= w.hours[0] && p.hhmm < w.hours[1];
}

/** The calendar day ("YYYY-MM-DD") of `at` in the window's time zone: the daily cap counts per this day. */
export const dayKey = (w: SendWindow, at: number): string => parts(at, w.timezone).date;

/** Start of that calendar day as epoch ms (for "sent today" queries). */
export function startOfDay(w: SendWindow, at: number): number {
  const key = dayKey(w, at);
  // Walk back minute by minute in 15-min steps until the day changes (handles any UTC offset, incl. :30/:45).
  let t = at - (at % 60_000);
  while (dayKey(w, t - 15 * 60_000) === key) t -= 15 * 60_000;
  while (dayKey(w, t - 60_000) === key) t -= 60_000;
  return t;
}

/** The next moment (minute precision) the window is open, at or after `at`; null if it never opens. */
export function nextOpen(w: SendWindow, at: number): number | null {
  if (isOpen(w, at)) return at;
  let t = at - (at % 60_000) + 60_000;
  for (let i = 0; i < 8 * 24 * 4; i++, t += 15 * 60_000) {
    if (isOpen(w, t)) {
      while (isOpen(w, t - 60_000)) t -= 60_000; // back to the exact opening minute
      return t;
    }
  }
  return null;
}

/** "Mon 09:30" in the window's time zone. */
export function label(w: SendWindow, at: number): string {
  const p = parts(at, w.timezone);
  return `${p.day[0].toUpperCase()}${p.day.slice(1)} ${p.hhmm}`;
}
