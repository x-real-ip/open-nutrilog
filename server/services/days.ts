// "A day" is a calendar day in the user's time zone (Europe/Amsterdam by default). Every diary day,
// day total, training day and date range goes through here, so they all agree.
import { z } from 'zod';

/** The calendar date (YYYY-MM-DD) of an instant in a time zone. */
export function dayOf(instant: Date | string | number, timeZone: string): string {
  // en-CA formats as YYYY-MM-DD.
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(instant));
}

/** The time of day (HH:MM, 24 h) of an instant in a time zone. */
export function timeOf(instant: Date | string | number, timeZone: string): string {
  return new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(instant));
}

/** Today in a time zone. */
export function today(timeZone: string): string {
  return dayOf(new Date(), timeZone);
}

/** A date string shifted by whole days (calendar arithmetic, no time zone involved). */
export function addDays(day: string, n: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** Whole days from `a` to `b` (positive when b is later). */
export function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
}

export const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/** Whether a string is a day that exists (YYYY-MM-DD; not 2026-02-30). */
export function isDay(s: string): boolean {
  if (!DAY_PATTERN.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

/** A day in a request: a calendar date that exists, so the database never gets one it can't read. */
export const daySchema = z.string().refine(isDay, 'not a valid date (YYYY-MM-DD)');
