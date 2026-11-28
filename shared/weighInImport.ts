// Reading weigh-ins from pasted text or a CSV: a weight history copied from FatSecret's website, a spreadsheet, or an
// export from another app. Each line needs a date and a weight; anything else on it (the change since last time, a
// BMI, a weekday) is ignored. The PWA parses for the preview and sends the entries; the server checks them again.

export interface ParsedWeighIn {
  date: string;
  weightKg: number;
}

export interface WeighInParse {
  entries: ParsedWeighIn[];
  /** Lines with text but no usable date and weight. */
  skipped: number;
  /** The same day more than once: the first one counts. */
  duplicates: number;
}

const MONTHS: Record<string, number> = {
  jan: 1, january: 1, januari: 1,
  feb: 2, february: 2, februari: 2,
  mar: 3, march: 3, mrt: 3, maart: 3,
  apr: 4, april: 4,
  may: 5, mei: 5,
  jun: 6, june: 6, juni: 6,
  jul: 7, july: 7, juli: 7,
  aug: 8, august: 8, augustus: 8,
  sep: 9, sept: 9, september: 9,
  oct: 10, october: 10, okt: 10, oktober: 10,
  nov: 11, november: 11,
  dec: 12, december: 12,
};
const MONTH_WORD = Object.keys(MONTHS).sort((a, b) => b.length - a.length).join('|');

const KG_PER_LB = 0.45359237;
const pad = (n: number) => String(n).padStart(2, '0');

function validDate(y: number, m: number, d: number): string | null {
  if (m < 1 || m > 12 || d < 1 || d > 31 || y < 1900 || y > 2100) return null;
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCMonth() === m - 1 ? `${y}-${pad(m)}-${pad(d)}` : null;
}

/** A day and month without a year: the most recent one up to `today`. */
function withYear(m: number, d: number, today: string): string | null {
  const y = Number(today.slice(0, 4));
  const thisYear = validDate(y, m, d);
  return thisYear && thisYear <= today ? thisYear : validDate(y - 1, m, d);
}

/** The date on a line and the text around it; `dayFirst` decides 03/04/2026 (true: 3 April). */
function findDate(line: string, dayFirst: boolean, today: string): { date: string; rest: string } | null {
  let m = /(\d{4})-(\d{1,2})-(\d{1,2})/.exec(line);
  if (m) {
    const date = validDate(+m[1], +m[2], +m[3]);
    return date ? { date, rest: line.replace(m[0], ' ') } : null;
  }
  m = /(\d{1,2})[/.-](\d{1,2})[/.-](\d{4}|\d{2})\b/.exec(line);
  if (m) {
    const y = m[3].length === 2 ? 2000 + +m[3] : +m[3];
    const [d, mo] = dayFirst ? [+m[1], +m[2]] : [+m[2], +m[1]];
    const date = validDate(y, mo, d);
    return date ? { date, rest: line.replace(m[0], ' ') } : null;
  }
  // "28 nov 2026", "24 jul 26" (FatSecret), "28 november", "November 28, 2026", "Nov 28". A two-digit year is one
  // only when it stands on its own ("27 nov 82,7" has no year; "82" is the weight) and isn't in the future.
  const year = `(?:\\s+(\\d{4}|\\d{2}(?![\\d.,])))?`;
  const dm = new RegExp(`\\b(\\d{1,2})\\.?\\s+(${MONTH_WORD})\\.?${year}`, 'i').exec(line);
  const md = new RegExp(`\\b(${MONTH_WORD})\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?,?${year}`, 'i').exec(line);
  const hit = dm ? { d: +dm[1], mo: MONTHS[dm[2].toLowerCase()], y: dm[3], text: dm[0] } : md ? { d: +md[2], mo: MONTHS[md[1].toLowerCase()], y: md[3], text: md[0] } : null;
  if (!hit) return null;
  if (hit.y?.length === 2) {
    const date = validDate(2000 + +hit.y, hit.mo, hit.d);
    if (date && date <= today) return { date, rest: line.replace(hit.text, ' ') };
    // Not a year after all: the number stays for the weight.
    const short = hit.text.slice(0, hit.text.length - hit.y.length).trimEnd();
    const guess = withYear(hit.mo, hit.d, today);
    return guess ? { date: guess, rest: line.replace(short, ' ') } : null;
  }
  const date = hit.y ? validDate(+hit.y, hit.mo, hit.d) : withYear(hit.mo, hit.d, today);
  return date ? { date, rest: line.replace(hit.text, ' ') } : null;
}

/** The weight on what is left of a line: a number with kg or lb, else the first number that can be a body weight. */
function findWeight(rest: string): number | null {
  // Whole numbers only (not the "202" of "2026"; a comma before one is a CSV separator); a sign marks a change.
  const numbers = [...rest.matchAll(/(?<![\d.])([-+\u2212])?(\d{1,3}(?:[.,]\d{1,2})?)(?![\d])\s*(kg|kilo|lbs?|pounds?)?\b/gi)];
  const value = (m: RegExpMatchArray) => Number(m[2].replace(',', '.')) * (m[3] && /^l|^p/i.test(m[3]) ? KG_PER_LB : 1);
  // A signed number is a change ("-0,4 kg"), never the weight itself.
  const candidates = numbers.filter((m) => !m[1]);
  const withUnit = candidates.find((m) => m[3] && value(m) >= 30 && value(m) <= 300);
  const plain = candidates.find((m) => value(m) >= 30 && value(m) <= 300);
  const hit = withUnit ?? plain;
  return hit ? Math.round(value(hit) * 10) / 10 : null;
}

/** Reads every line; `today` (YYYY-MM-DD) fills in a missing year, and later dates are left out. */
export function parseWeighIns(text: string, today: string): WeighInParse {
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  // 13/04/2026 can only be day first, 04/13/2026 only month first; Dutch day-first is the default.
  let dayFirst = true;
  for (const l of lines) {
    const m = /\b(\d{1,2})[/.-](\d{1,2})[/.-]\d{2,4}\b/.exec(l);
    if (m && +m[1] <= 12 && +m[2] > 12) dayFirst = false;
    if (m && +m[1] > 12) {
      dayFirst = true;
      break;
    }
  }
  const byDate = new Map<string, number>();
  let skipped = 0;
  let duplicates = 0;
  for (const line of lines) {
    const found = findDate(line, dayFirst, today);
    const weight = found ? findWeight(found.rest) : null;
    if (!found || weight === null || found.date > today) {
      // A header row ("Date, Weight") is not worth mentioning.
      if (/\d/.test(line)) skipped++;
      continue;
    }
    if (byDate.has(found.date)) duplicates++;
    else byDate.set(found.date, weight);
  }
  const entries = [...byDate].map(([date, weightKg]) => ({ date, weightKg })).sort((a, b) => a.date.localeCompare(b.date));
  return { entries, skipped, duplicates };
}
