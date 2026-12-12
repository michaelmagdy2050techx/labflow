import { z } from 'zod';

/** "HH:MM", 24-hour. */
export const HHMM = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'الوقت بصيغة HH:MM');
export const minutesOf = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
export const hhmm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
/** 0 = Sunday, of a calendar date "YYYY-MM-DD". */
export const weekdayOf = (date: string) => new Date(`${date}T00:00:00Z`).getUTCDay();
export const addDays = (date: string, n: number) => new Date(Date.parse(`${date}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

const parts = (at: Date, timeZone: string) => {
  const p = new Intl.DateTimeFormat('en-US', {
    timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(at);
  const g = (t: string) => Number(p.find((x) => x.type === t)!.value);
  return { y: g('year'), mo: g('month'), d: g('day'), h: g('hour'), mi: g('minute'), s: g('second') };
};

/** Milliseconds the zone is ahead of UTC at that instant (DST aware). */
function offsetAt(at: Date, timeZone: string): number {
  const x = parts(at, timeZone);
  return Date.UTC(x.y, x.mo - 1, x.d, x.h, x.mi, x.s) - Math.floor(at.getTime() / 1000) * 1000;
}

/** The instant of a wall-clock time on a date in the lab's time zone. */
export function labInstant(date: string, time: string, timeZone: string): Date {
  const [y, mo, d] = date.split('-').map(Number) as [number, number, number];
  const wall = Date.UTC(y, mo - 1, d, Math.floor(minutesOf(time) / 60), minutesOf(time) % 60);
  const first = wall - offsetAt(new Date(wall), timeZone);
  const second = wall - offsetAt(new Date(first), timeZone);
  return new Date(second);
}

/** Date and wall-clock time of an instant in the lab's time zone. */
export function labWall(at: Date, timeZone: string): { date: string; time: string } {
  const x = parts(at, timeZone);
  return { date: `${x.y}-${String(x.mo).padStart(2, '0')}-${String(x.d).padStart(2, '0')}`, time: hhmm(x.h * 60 + x.mi) };
}
