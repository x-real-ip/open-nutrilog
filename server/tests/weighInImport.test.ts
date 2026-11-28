// Reading weigh-ins from pasted text or a CSV (shared/weighInImport.ts): dates and weights in the usual notations,
// Dutch and English, and everything else on a line ignored.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseWeighIns } from '../../shared/weighInImport.ts';

const TODAY = '2026-11-28';

test('a weight history copied from a web page: weekdays, month names, the change and a BMI ignored', () => {
  const r = parseWeighIns(
    `Date\tWeight\tChange
Saturday, November 28, 2026\t82.4 kg\t-0.3 kg
Friday, November 27, 2026\t82.7 kg\t+0.1 kg
Thursday, November 26, 2026\t82.6 kg\tBMI 25.5`,
    TODAY,
  );
  assert.deepEqual(r.entries, [
    { date: '2026-11-26', weightKg: 82.6 },
    { date: '2026-11-27', weightKg: 82.7 },
    { date: '2026-11-28', weightKg: 82.4 },
  ]);
  assert.equal(r.skipped, 0, 'the header has no digits');
});

test('Dutch: day-month, comma decimals, months without a year are the most recent one', () => {
  const r = parseWeighIns(
    `zaterdag 28 november 2026  82,4 kg
27 nov 82,7
3 december 81,9 kg
mrt 15, 2025 85,0`,
    TODAY,
  );
  assert.deepEqual(r.entries, [
    { date: '2025-03-15', weightKg: 85 },
    { date: '2025-12-03', weightKg: 81.9 },
    { date: '2026-11-27', weightKg: 82.7 },
    { date: '2026-11-28', weightKg: 82.4 },
  ]);
});

test('CSV and spreadsheets: ISO dates, day-first by default, month-first when a date says so, pounds', () => {
  assert.deepEqual(parseWeighIns('date,weight\n2026-11-20,83.1\n2026-11-21;83,0', TODAY).entries, [
    { date: '2026-11-20', weightKg: 83.1 },
    { date: '2026-11-21', weightKg: 83 },
  ]);
  assert.deepEqual(parseWeighIns('03/04/2026 80\n05.04.2026 79,8', TODAY).entries.map((e) => e.date), ['2026-04-03', '2026-04-05'], 'day first');
  assert.deepEqual(parseWeighIns('03/04/2026 80\n04/13/2026 79', TODAY).entries.map((e) => e.date), ['2026-03-04', '2026-04-13'], 'month first: there is a 13th month day');
  assert.deepEqual(parseWeighIns('2026-11-01 181.6 lbs', TODAY).entries, [{ date: '2026-11-01', weightKg: 82.4 }]);
});

test('lines without a date or weight are skipped and counted; a day twice counts once; the future is left out', () => {
  const r = parseWeighIns('28-11-2026 82,4\n28-11-2026 90\nhello 12\n2026-11-25 kg\n2026-12-01 80\n2026-02-30 80', TODAY);
  assert.deepEqual(r.entries, [{ date: '2026-11-28', weightKg: 82.4 }]);
  assert.equal(r.duplicates, 1);
  assert.equal(r.skipped, 4, 'no date, no weight, the future, a day that doesn\'t exist');
  assert.deepEqual(parseWeighIns('2026-11-27 08:15 82,4 kg 18% fat', TODAY).entries, [{ date: '2026-11-27', weightKg: 82.4 }], 'the time and body fat are not the weight');
});

test('FatSecret\'s weight history (Dutch, two-digit years, a "how well followed" column, the menu around it)', () => {
  const r = parseWeighIns(
    `Startdatum: 03 mrt 23
Datum \tGewicht \tHoe goed gevolgd? \t
Streefgewicht: 80 kg
Startgewicht: 95 kg \t
24 jul 26 \t84,1 kg \tRedelijk Goed \t
\t
29 mei 25 \t86,4 kg \tRedelijk Goed \t
01 feb 25 \t92 kg \tRedelijk Goed \t
29 dec 24 \t93 kg \tGoed \t
03 mrt 23 \t95 kg \tRedelijk Goed \t
 Mijn fatsecret
 Mijn Gewicht Geschiedenis`,
    TODAY,
  );
  assert.deepEqual(r.entries, [
    { date: '2023-03-03', weightKg: 95 },
    { date: '2024-12-29', weightKg: 93 },
    { date: '2025-02-01', weightKg: 92 },
    { date: '2025-05-29', weightKg: 86.4 },
    { date: '2026-07-24', weightKg: 84.1 },
  ]);
  assert.equal(r.skipped, 3, 'the start date without a weight, and the goal and start weight without a date');
  // A two-digit number after the month that would be a future year is the weight.
  assert.deepEqual(parseWeighIns('27 nov 82 kg', TODAY).entries, [{ date: '2026-11-27', weightKg: 82 }]);
});
