// The target engine: pure functions, no database. The spec example must stay green.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  adaptiveTdee,
  bmr,
  carryNextDay,
  carryOver,
  dailyTarget,
  dayShift,
  isoWeekday,
  mealTargets,
  paceAdvice,
  effectiveRate,
  ewma,
  phaseAdjustment,
  proteinPerKg,
  workoutEnergy,
  type Body,
  type DayIntake,
  type TargetSettings,
  sumBalance,
  weightPeriods,
} from '../services/targets.ts';

const man: Body = { sex: 'male', age: 40, heightCm: 180, weightKg: 80 };
const cut: TargetSettings = { neat: 1.4, phase: 'cut', ratePctPerWeek: 0.5, proteinGPerKg: null, carbCycling: true, metStrength: 5, workoutEnergyShare: 100 };

test('spec example: rest day 1982 kcal, training day 2222 kcal, protein 160 g', () => {
  const rest = dailyTarget(man, cut);
  assert.equal(rest.bmr, 1730);
  assert.equal(rest.base, 2422);
  assert.equal(rest.phaseAdjust, -440);
  assert.equal(rest.kcal, 1982);
  assert.equal(rest.proteinG, 160);
  assert.equal(rest.isTrainingDay, false);
  assert.equal(rest.floorHit, false);
  assert.equal(rest.burnKcal, 2422, 'a rest day burns its maintenance');

  const training = dailyTarget(man, cut, { workout: { minutes: 45, source: 'finished' } });
  assert.equal(training.workoutKcal, 240);
  assert.equal(training.kcal, 2222);
  assert.equal(training.restKcal, 1982);
  assert.equal(training.burnKcal, 2662, 'maintenance plus the workout');
  assert.equal(training.proteinG, 160);
  assert.equal(training.carbsG - rest.carbsG, 60, 'the training energy goes to carbs');
  assert.equal(training.fatG, rest.fatG);
});

test('macros: protein per kg, fat at least 25 %, carbs the rest', () => {
  const t = dailyTarget(man, cut);
  assert.equal(t.fatG, Math.round((0.25 * 1982) / 9));
  assert.equal(t.carbsG, Math.round((1982 - 160 * 4 - t.fatG * 9) / 4));
  const kcalFromMacros = t.proteinG * 4 + t.carbsG * 4 + t.fatG * 9;
  assert.ok(Math.abs(kcalFromMacros - t.kcal) <= 6, 'macros add up to the target (rounding aside)');

  assert.equal(proteinPerKg({ phase: 'maintain', proteinGPerKg: null }), 1.8);
  assert.equal(proteinPerKg({ phase: 'bulk', proteinGPerKg: null }), 1.8);
  assert.equal(proteinPerKg({ phase: 'cut', proteinGPerKg: null }), 2.0);
  assert.equal(proteinPerKg({ phase: 'cut', proteinGPerKg: 1.6 }), 1.6, 'your own setting wins');
});

test('an own split in %: grams of the whole day, also on a training day', () => {
  const own = { ...cut, macroSplit: { protein: 30, carbs: 45, fat: 25 } };
  const rest = dailyTarget(man, own);
  assert.deepEqual([rest.kcal, rest.proteinG, rest.carbsG, rest.fatG], [1982, 149, 223, 55], '30 % of 1982 / 4, 45 % / 4, 25 % / 9');
  const training = dailyTarget(man, own, { workout: { minutes: 45, source: 'finished' } });
  assert.deepEqual([training.kcal, training.proteinG, training.carbsG, training.fatG], [2222, 167, 250, 62], 'the split stays the same, whatever carb cycling says');
  assert.deepEqual(rest.steps.slice(-3).map((s) => s.id), ['protein', 'fat', 'carbs']);
  assert.equal(rest.steps.at(-3)!.text.nl, 'Eiwit: 30 % van 1982 kcal (je eigen verhouding) = 149 g, 1,9 g per kg.');
  assert.equal(dailyTarget(man, { ...cut, macroSplit: null }).proteinG, 160, 'off: protein per kg');
});

test('without carb cycling the training energy is shared over carbs and fat', () => {
  const t = dailyTarget(man, { ...cut, carbCycling: false }, { workout: { minutes: 45, source: 'finished' } });
  const rest = dailyTarget(man, cut);
  assert.equal(t.fatG - rest.fatG, Math.round((240 * 0.25) / 9));
  assert.equal(t.carbsG - rest.carbsG, Math.round((240 * 0.75) / 4));
});

test('BMR for a woman (−161 instead of +5)', () => {
  assert.equal(bmr({ sex: 'female', age: 30, heightCm: 165, weightKg: 60 }), 600 + 1031.25 - 150 - 161);
});

test('phase: maintain is zero, a bulk adds, rates are capped at 1 %/week (cut) and 0.5 %/week (bulk)', () => {
  assert.equal(phaseAdjustment('maintain', 0.5, 80), 0);
  assert.equal(Math.round(phaseAdjustment('bulk', 0.25, 80)), 220);
  assert.equal(effectiveRate('cut', 2), 1);
  assert.equal(effectiveRate('bulk', 1), 0.5);
  assert.equal(effectiveRate('cut', -1), 0);
  assert.equal(Math.round(phaseAdjustment('cut', 2, 80)), -880, 'a 2 %/week cut is treated as 1 %');
  const t = dailyTarget(man, { ...cut, ratePctPerWeek: 2 });
  assert.match(t.steps.find((s) => s.id === 'phase')!.text.en, /maximum/);
});

test('workout energy: net MET, capped at 120 minutes, and the share setting', () => {
  assert.equal(workoutEnergy(5, 80, 45, 100), 240);
  assert.equal(workoutEnergy(5, 80, 180, 100), workoutEnergy(5, 80, 120, 100), 'capped at two hours');
  assert.equal(workoutEnergy(5, 80, 45, 50), 120);
  assert.equal(workoutEnergy(5, 80, 45, 0), 0);
  assert.equal(workoutEnergy(0.5, 80, 45, 100), 0, 'never negative');
  const t = dailyTarget(man, { ...cut, workoutEnergyShare: 0 }, { workout: { minutes: 45, source: 'planned' } });
  assert.equal(t.kcal, 1982);
  assert.equal(t.isTrainingDay, true);
});

test('safety floor: the target never goes below the BMR, with an explanation', () => {
  const small: Body = { sex: 'female', age: 30, heightCm: 160, weightKg: 55 };
  const t = dailyTarget(small, { ...cut, neat: 1.2, ratePctPerWeek: 1 });
  assert.equal(t.floorHit, true);
  assert.equal(t.restKcal, t.bmr);
  assert.ok(t.steps.some((s) => s.id === 'floor'));
  assert.match(t.steps.find((s) => s.id === 'floor')!.text.nl, /ruststofwisseling/);
});

test('making up starts from the target held at the floor, and says what really moved', () => {
  // 1 %/week: 1542, held at 1630 (100 below the BMR of 1730).
  const held = { ...cut, ratePctPerWeek: 1, maxBelowBmrKcal: 100 };
  const over = dailyTarget(man, held, { carry: carryNextDay(1630, 1830, 300) });
  assert.deepEqual([over.kcal, over.carryKcal, over.floorHit], [1630, 0, true]);
  assert.match(over.steps.find((s) => s.id === 'carry')!.text.nl, /al op de ondergrens, dus er gaat niets af/);
  assert.equal(over.steps.filter((s) => s.id === 'floor').length, 1);
  // Eating under counts in full, on top of the floor.
  const under = dailyTarget(man, held, { carry: carryNextDay(1630, 1430, 300) });
  assert.deepEqual([under.kcal, under.carryKcal, under.floorHit], [1830, 200, false]);
  // Room for part of it: 1542 to 1530.
  const part = dailyTarget(man, { ...held, maxBelowBmrKcal: 200 }, { carry: carryNextDay(1542, 1842, 300) });
  assert.deepEqual([part.kcal, part.carryKcal, part.floorHit], [1530, -12, true]);
  assert.match(part.steps.find((s) => s.id === 'carry')!.text.en, /12 kcal comes off/);
  assert.ok(part.steps.findIndex((s) => s.id === 'floor') > part.steps.findIndex((s) => s.id === 'carry'));
});

test('below the BMR: as far as you allow, and making up for other days moves the target both ways', () => {
  // 1 %/week: 2422 − 880 = 1542, 188 below the BMR of 1730.
  const fast = { ...cut, ratePctPerWeek: 1 };
  assert.equal(dailyTarget(man, fast).kcal, 1730, 'never below it by default');
  const t = dailyTarget(man, { ...fast, maxBelowBmrKcal: 500 });
  assert.equal(t.kcal, 1542);
  assert.equal(t.floorHit, false);
  // At most 100 below: kept at 1630, with the reason.
  const held = dailyTarget(man, { ...fast, maxBelowBmrKcal: 100 });
  assert.equal(held.kcal, 1630);
  assert.equal(held.floorHit, true);
  assert.match(held.steps.find((s) => s.id === 'floor')!.text.nl, /meer dan 100 kcal onder je ruststofwisseling \(1730 kcal\)/);
  // Eating more or less the day before moves it, down to the floor (1230) and up.
  assert.equal(dailyTarget(man, { ...fast, maxBelowBmrKcal: 500 }, { carry: carryNextDay(1500, 1631, 300) }).kcal, 1542 - 131);
  assert.equal(dailyTarget(man, { ...fast, maxBelowBmrKcal: 500 }, { carry: carryNextDay(1500, 1369, 300) }).kcal, 1542 + 131);
  assert.equal(dailyTarget(man, { ...fast, maxBelowBmrKcal: 200 }, { carry: carryNextDay(1500, 1800, 300) }).kcal, 1530);
  // Training comes on top of the floor.
  assert.equal(dailyTarget(man, { ...fast, maxBelowBmrKcal: 100 }, { workout: { minutes: 45, source: 'finished' } }).kcal, 1630 + 240);
  // An own target below the floor is still followed.
  assert.equal(dailyTarget(man, { ...cut, kcalOverride: 1100, maxBelowBmrKcal: 200 }).kcal, 1100);
});

test('explanations exist in both languages with the language\'s decimals', () => {
  const t = dailyTarget({ ...man, weightKg: 80.5 }, cut, { workout: { minutes: 45, source: 'finished' } });
  for (const s of t.steps) {
    assert.ok(s.text.en && s.text.nl, s.id);
    assert.notEqual(s.text.en, s.text.nl, s.id);
  }
  assert.match(t.steps[0].text.en, /80\.5 kg/);
  assert.match(t.steps[0].text.nl, /80,5 kg/);
});

test('an adaptive base replaces the formula', () => {
  const t = dailyTarget(man, cut, { base: { kcal: 2600, source: 'adaptive' } });
  assert.equal(t.base, 2600);
  assert.equal(t.baseSource, 'adaptive');
  assert.equal(t.kcal, 2600 - 440);
});

// ---------- Adaptive TDEE ----------

function series(days: number, kcal: number, startKg: number, kgPerDay: number, opts: { weighEvery?: number; incomplete?: number[]; workoutKcal?: number } = {}) {
  const d0 = Date.parse('2026-10-01T00:00:00Z');
  const date = (i: number) => new Date(d0 + i * 86_400_000).toISOString().slice(0, 10);
  const intake: DayIntake[] = Array.from({ length: days }, (_, i) => ({
    date: date(i),
    kcal,
    complete: !(opts.incomplete?.includes(i) ?? false),
    workoutKcal: opts.workoutKcal ?? 0,
  }));
  const weights = Array.from({ length: days }, (_, i) => i)
    .filter((i) => i % (opts.weighEvery ?? 1) === 0)
    .map((i) => ({ date: date(i), kg: startKg + kgPerDay * i }));
  return { intake, weights };
}

test('higher days: Saturday and Sunday +300, the weekdays give it back, the week adds up to the same', () => {
  const shifted = { ...cut, shiftDays: [6, 7], shiftKcal: 300 };
  assert.equal(isoWeekday('2026-11-23'), 1, 'a Monday');
  assert.equal(isoWeekday('2026-11-29'), 7, 'a Sunday');
  assert.deepEqual([1, 2, 3, 4, 5, 6, 7].map((d) => dayShift(shifted, d)), [-120, -120, -120, -120, -120, 300, 300]);

  // A week of targets: the same total as without shifting.
  const week = ['2026-11-23', '2026-11-24', '2026-11-25', '2026-11-26', '2026-11-27', '2026-11-28', '2026-11-29'];
  const total = (s: typeof cut) => week.reduce((sum, day) => sum + dailyTarget(man, s, { day }).kcal, 0);
  assert.equal(total(shifted), total(cut));
  const sat = dailyTarget(man, shifted, { day: '2026-11-28' });
  assert.equal(sat.kcal, 2282);
  assert.equal(sat.proteinG, 160, 'protein stays');
  assert.match(sat.steps.find((x) => x.id === 'shift')!.text.en, /higher day \(Sat, Sun\): 300 kcal more/);
  const mon = dailyTarget(man, shifted, { day: '2026-11-23' });
  assert.equal(mon.kcal, 1862);
  assert.match(mon.steps.find((x) => x.id === 'shift')!.text.nl, /krijgt deze dag 120 kcal minder/);
  // Training comes on top, as always.
  assert.equal(dailyTarget(man, shifted, { day: '2026-11-23', workout: { minutes: 45, source: 'finished' } }).kcal, 1862 + 240);

  // Off without days, with all seven, with 0 kcal, or without a date; the spec example is untouched.
  for (const s of [{ ...cut, shiftDays: [], shiftKcal: 300 }, { ...cut, shiftDays: [1, 2, 3, 4, 5, 6, 7], shiftKcal: 300 }, { ...cut, shiftDays: [6], shiftKcal: 0 }]) {
    assert.equal(dailyTarget(man, s, { day: '2026-11-28' }).kcal, 1982);
  }
  assert.equal(dailyTarget(man, shifted).kcal, 1982);
  assert.equal(dayShift({ shiftDays: [6], shiftKcal: 5000 }, 6), 600, 'capped');
});

test('higher days: the floor still holds on the lower days', () => {
  const small: Body = { sex: 'female', age: 30, heightCm: 160, weightKg: 55 };
  const t = dailyTarget(small, { ...cut, neat: 1.2, ratePctPerWeek: 1, shiftDays: [6, 7], shiftKcal: 500 }, { day: '2026-11-23' });
  assert.equal(t.floorHit, true);
  assert.equal(t.kcal, t.bmr);
});

test('meal targets: the day split by your shares, scaled over the meals that are there', () => {
  const day = { kcal: 2000, proteinG: 160 };
  const shares = [
    { mealId: 1, pct: 25 },
    { mealId: 2, pct: 35 },
    { mealId: 3, pct: 30 },
    { mealId: 4, pct: 10 },
  ];
  assert.deepEqual(mealTargets(day, shares, [1, 2, 3, 4]), [
    { mealId: 1, kcal: 500, proteinG: 40 },
    { mealId: 2, kcal: 700, proteinG: 56 },
    { mealId: 3, kcal: 600, proteinG: 48 },
    { mealId: 4, kcal: 200, proteinG: 16 },
  ]);
  // Snacks hidden: its 10 % is spread over the others.
  assert.deepEqual(
    mealTargets(day, shares, [1, 2, 3]).map((m) => m.kcal),
    [556, 778, 667],
  );
  assert.deepEqual(mealTargets(day, [], [1, 2]), []);
  assert.deepEqual(mealTargets(day, [{ mealId: 9, pct: 100 }], [1, 2]), []);
});

test('own target: replaces maintenance plus the phase; training, higher days and the floor still apply', () => {
  const t = dailyTarget(man, { ...cut, kcalOverride: 2100 });
  assert.equal(t.kcal, 2100);
  assert.equal(t.proteinG, 160, 'protein from body weight as before');
  assert.match(t.steps.find((x) => x.id === 'own')!.text.en, /Your own target: 2100 kcal a day \(worked out it would be 1982 kcal\)/);
  assert.equal(dailyTarget(man, { ...cut, kcalOverride: 2100 }, { workout: { minutes: 45, source: 'finished' } }).kcal, 2340);
  assert.equal(dailyTarget(man, { ...cut, kcalOverride: 2100, shiftDays: [6, 7], shiftKcal: 300 }, { day: '2026-11-28' }).kcal, 2400);
  // Below the resting energy (1730): your own choice is followed, with a word about it.
  const low = dailyTarget(man, { ...cut, kcalOverride: 1600 });
  assert.equal(low.kcal, 1600);
  assert.equal(low.floorHit, false);
  assert.match(low.steps.find((x) => x.id === 'own')!.text.en, /below your resting energy \(1730 kcal\)/);
  // Then lower days and the weekly average can't push below your own target...
  const lowered = dailyTarget(man, { ...cut, kcalOverride: 1600, shiftDays: [6, 7], shiftKcal: 300 }, { day: '2026-11-23' });
  assert.equal(lowered.kcal, 1600);
  assert.equal(lowered.floorHit, true);
  assert.match(lowered.steps.find((x) => x.id === 'floor')!.text.en, /below your own target/);
  // ...and with an own target above it, the resting energy stays the floor.
  assert.equal(dailyTarget(man, { ...cut, kcalOverride: 1800 }, { carry: { mode: 'week', balance: 900, daysLeft: 3, perDay: -300, capped: false, max: 300 } }).kcal, 1730);
  assert.equal(dailyTarget(man, { ...cut, kcalOverride: null }).kcal, 1982, 'the spec example without it');
});

test('weekly average: over or under so far is spread over the days left, at most your limit a day', () => {
  // Monday 600 over, Tuesday not logged (counts as on target), Wednesday 100 under: 500 over over 5 days left.
  const c = carryOver(
    [
      { baseKcal: 2000, eatenKcal: 2600 },
      { baseKcal: 2000, eatenKcal: null },
      { baseKcal: 2000, eatenKcal: 1900 },
    ],
    4,
    300,
  );
  assert.deepEqual(c, { mode: 'week', balance: 500, daysLeft: 4, perDay: -125, capped: false, max: 300 });
  assert.deepEqual(carryOver([{ baseKcal: 2000, eatenKcal: 1400 }], 2, 300), { mode: 'week', balance: -600, daysLeft: 2, perDay: 300, capped: false, max: 300 });
  assert.deepEqual(carryOver([{ baseKcal: 2000, eatenKcal: 3500 }], 2, 300), { mode: 'week', balance: 1500, daysLeft: 2, perDay: -300, capped: true, max: 300 });
  assert.deepEqual(carryOver([{ baseKcal: 2000, eatenKcal: 1400 }], 2), { mode: 'week', balance: -600, daysLeft: 2, perDay: 200, capped: true, max: 200 }, '200 kcal by default');
  assert.deepEqual(carryOver([], 7), { mode: 'week', balance: 0, daysLeft: 7, perDay: 0, capped: false, max: 200 });

  const t = dailyTarget(man, cut, { carry: c });
  assert.equal(t.kcal, 1982 - 125);
  assert.match(t.steps.find((x) => x.id === 'carry')!.text.en, /you ate 500 kcal more than your targets so far\. Spread over the 4 days left, that is 125 kcal less a day\./);
  const capped = dailyTarget(man, cut, { carry: carryOver([{ baseKcal: 2000, eatenKcal: 3500 }], 2, 300) });
  assert.match(capped.steps.find((x) => x.id === 'carry')!.text.nl, /Meer dan 300 kcal per dag .* de rest laten we gaan/);
  assert.equal(dailyTarget(man, cut, { carry: carryOver([], 7) }).steps.some((x) => x.id === 'carry'), false, 'no step without a balance');
  // The floor still holds.
  assert.equal(dailyTarget(man, { ...cut, ratePctPerWeek: 1 }, { carry: { mode: 'week', balance: 900, daysLeft: 3, perDay: -300, capped: false, max: 300 } }).kcal, 1730);
});

test('next day: over or under the target moves the next day, at most your limit', () => {
  // The user's example: target 1800, eaten 2400, limit 200 → the next day 200 less.
  assert.deepEqual(carryNextDay(1800, 2400, 200), { mode: 'day', balance: 600, daysLeft: 1, perDay: -200, capped: true, max: 200 });
  assert.deepEqual(carryNextDay(1800, 1650, 200), { mode: 'day', balance: -150, daysLeft: 1, perDay: 150, capped: false, max: 200 });
  assert.deepEqual(carryNextDay(1800, 1800, 200), { mode: 'day', balance: 0, daysLeft: 1, perDay: 0, capped: false, max: 200 });
  assert.equal(carryNextDay(1800, 900, 500).perDay, 500);
  assert.equal(carryNextDay(1800, 2400).max, 200, '200 kcal by default');

  const t = dailyTarget(man, cut, { carry: carryNextDay(1800, 2400, 200) });
  assert.equal(t.kcal, 1982 - 200);
  const step = t.steps.find((x) => x.id === 'carry')!;
  assert.equal(step.kcal, -200);
  assert.equal(step.text.en, 'Next day: the day before you ate 600 kcal more than its target, so this day gets 200 kcal less. At most 200 kcal moves to the next day; the rest is let go.');
  assert.match(dailyTarget(man, cut, { carry: carryNextDay(1800, 1650, 200) }).steps.find((x) => x.id === 'carry')!.text.nl, /^Volgende dag: de dag ervoor at je 150 kcal minder dan je doel, dus deze dag krijgt 150 kcal meer\.$/);
  assert.equal(dailyTarget(man, cut, { carry: carryNextDay(1800, 1800, 200) }).steps.some((x) => x.id === 'carry'), false, 'no step on target');
  // The floor still holds.
  assert.equal(dailyTarget(man, { ...cut, ratePctPerWeek: 1 }, { carry: carryNextDay(1500, 2500, 400) }).kcal, 1730);
});

test('EWMA: alpha 0.1 a day, so weighing weekly or after a gap does not lag behind', () => {
  const r3 = (xs: number[]) => xs.map((v) => Math.round(v * 1000) / 1000);
  // Daily: the usual 10 % per weigh-in.
  assert.deepEqual(r3(ewma([{ date: '2026-11-01', kg: 80 }, { date: '2026-11-02', kg: 81 }, { date: '2026-11-03', kg: 79 }])), [80, 80.1, 79.99]);
  // A week apart: 1 − 0.9^7 ≈ 52 % of the way.
  assert.deepEqual(r3(ewma([{ date: '2026-11-01', kg: 80 }, { date: '2026-11-08', kg: 78 }])), [80, 78.957]);
  // Weekly weigh-ins of a steady loss: the trend stays within a weigh-in of the latest, not weeks behind.
  const weekly = Array.from({ length: 26 }, (_, i) => ({ date: new Date(Date.UTC(2026, 0, 1 + 7 * i)).toISOString().slice(0, 10), kg: 90 - 0.25 * i }));
  const t = ewma(weekly);
  assert.ok(t[t.length - 1] - weekly[weekly.length - 1].kg < 0.25, `${t[t.length - 1]}`);
  // After a year without weighing, the trend starts again at the new weight.
  assert.equal(Math.round(ewma([{ date: '2025-06-01', kg: 90 }, { date: '2026-06-01', kg: 84 }])[1] * 1000) / 1000, 84);
});

test('adaptive TDEE: not before 14 days, 10 logged days and 8 weigh-ins', () => {
  const short = series(10, 2500, 80, 0);
  const r = adaptiveTdee({ days: short.intake, weights: short.weights, formulaBase: 2422, previous: null });
  assert.equal(r.status, 'not_enough');
  assert.equal(r.base, 2422);
  assert.match(r.text.en, /14 days/);

  const fewWeighIns = series(28, 2500, 80, 0, { weighEvery: 5 });
  assert.equal(adaptiveTdee({ days: fewWeighIns.intake, weights: fewWeighIns.weights, formulaBase: 2422, previous: null }).status, 'not_enough');

  const incomplete = series(20, 2500, 80, 0, { incomplete: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10] });
  assert.equal(adaptiveTdee({ days: incomplete.intake, weights: incomplete.weights, formulaBase: 2422, previous: null }).loggedDays, 9, 'incomplete days are left out');
});

test('adaptive TDEE: stable weight means intake is maintenance; it is blended by logged days', () => {
  const s = series(28, 2600, 80, 0);
  const r = adaptiveTdee({ days: s.intake, weights: s.weights, formulaBase: 2422, previous: null });
  assert.equal(r.status, 'ok');
  assert.equal(r.adaptiveBase, 2600);
  assert.equal(r.weight, 1);
  assert.equal(r.base, 2600);

  const half = series(14, 2600, 80, 0);
  const h = adaptiveTdee({ days: half.intake, weights: half.weights, formulaBase: 2422, previous: null });
  assert.equal(h.weight, 0.5);
  assert.equal(h.base, Math.round(2422 + 0.5 * (2600 - 2422)));
});

test('adaptive TDEE: losing weight on 2000 kcal means maintenance is higher', () => {
  // −0.07 kg/day for 28 days; the EWMA trend lags, so the estimate is conservative.
  const s = series(28, 2000, 82, -0.07);
  const r = adaptiveTdee({ days: s.intake, weights: s.weights, formulaBase: 2422, previous: null });
  assert.equal(r.status, 'ok');
  assert.ok(r.trendChangeKg! < 0);
  assert.ok(r.adaptiveBase! > 2000 && r.adaptiveBase! < 2000 + 0.07 * 7700 + 1, `${r.adaptiveBase}`);
});

test('adaptive TDEE: training energy is taken off, so it is maintenance without training', () => {
  const s = series(28, 2800, 80, 0, { workoutKcal: 200 });
  assert.equal(adaptiveTdee({ days: s.intake, weights: s.weights, formulaBase: 2422, previous: null }).base, 2600);
});

test('adaptive TDEE: moves at most 150 kcal a week from the previous estimate', () => {
  const s = series(28, 3200, 80, 0);
  const up = adaptiveTdee({ days: s.intake, weights: s.weights, formulaBase: 2422, previous: { base: 2500, weeksAgo: 1 } });
  assert.equal(up.base, 2650);
  assert.equal(up.clamped, true);
  const twoWeeks = adaptiveTdee({ days: s.intake, weights: s.weights, formulaBase: 2422, previous: { base: 2500, weeksAgo: 2 } });
  assert.equal(twoWeeks.base, 2800);
  const down = adaptiveTdee({ days: series(28, 1800, 80, 0).intake, weights: s.weights, formulaBase: 2422, previous: { base: 2500, weeksAgo: 1 } });
  assert.equal(down.base, 2350);
  assert.match(down.text.nl, /150 kcal per week/);
});

test('other activities add their own net energy, without making it a training day', () => {
  const ride = { name: 'Cycling, commute', minutes: 40, met: 6.8 };
  const t = dailyTarget(man, cut, { activities: [ride] });
  assert.equal(t.activityKcal, 309, '(6.8 − 1) × 80 × 40/60');
  assert.deepEqual([t.kcal, t.restKcal, t.workoutKcal, t.burnKcal, t.isTrainingDay], [1982 + 309, 1982, 0, 2422 + 309, false]);
  assert.equal(t.carbsG - dailyTarget(man, cut).carbsG, 77, 'it goes to carbs like training');
  const step = t.steps.find((s) => s.id === 'activity')!;
  assert.equal(step.text.nl, 'Cycling, commute (Open Strength): 40 minuten met MET 6,8 voegt (6,8 − 1) × 80 kg × 0,67 u toe = 309 kcal.');
  const both = dailyTarget(man, { ...cut, workoutEnergyShare: 50 }, { workout: { minutes: 45, source: 'finished' }, activities: [ride, ride] });
  assert.deepEqual([both.workoutKcal, both.activityKcal, both.kcal], [120, 310, 1982 + 430], 'the same share, on top of the workout');
  assert.equal(dailyTarget(man, cut, { activities: [{ ...ride, minutes: 900 }] }).activityKcal, 2320, 'at most five hours');
});

test('adaptive maintenance leaves counted activities out, also against last week’s value', () => {
  const day = (i: number) => new Date(Date.UTC(2026, 9, 1 + i)).toISOString().slice(0, 10);
  const days: DayIntake[] = Array.from({ length: 28 }, (_, i) => ({ date: day(i), kcal: 2800, complete: true, workoutKcal: 0, activityKcal: 300 }));
  const weights = Array.from({ length: 28 }, (_, i) => ({ date: day(i), kg: 80 }));
  const run = (countActivities: boolean, previous: { base: number; weeksAgo: number; countActivities?: boolean } | null) => adaptiveTdee({ days, weights, formulaBase: 2422, previous, countActivities }).base;
  assert.equal(run(false, null), 2800, 'part of the maintenance');
  assert.equal(run(true, null), 2500, 'added on their own days instead');
  assert.equal(run(true, { base: 2800, weeksAgo: 1 }), 2500, 'last week still had them in it: no 150 kcal limit in the way');
  assert.equal(run(false, { base: 2500, weeksAgo: 1, countActivities: true }), 2800, 'and back');
  assert.equal(run(true, { base: 2800, weeksAgo: 1, countActivities: true }), 2650, 'the same way of counting: at most 150 kcal');
});

test('pace advice: only on a cut with strength clearly falling; slower, or a break from the slowest pace', () => {
  const falling = { exercises: 5, changePct: -4.2, down: 4, up: 1 };
  const s = { phase: 'cut' as const, ratePctPerWeek: 0.75, kcalOverride: null };
  const a = paceAdvice(s, falling, 2)!;
  assert.deepEqual(a.suggestion, { phase: 'cut', ratePctPerWeek: 0.5 });
  assert.match(a.text.nl, /gemiddeld 4,2 % gedaald \(4 van 5 oefeningen\)/);
  assert.doesNotMatch(a.text.en, /protein/);
  assert.match(paceAdvice(s, falling, 1.3)!.text.en, /1\.3 g protein per kg/);
  assert.deepEqual(paceAdvice({ ...s, ratePctPerWeek: 0.4 }, falling, 2)!.suggestion, { phase: 'cut', ratePctPerWeek: 0.25 });
  assert.deepEqual(paceAdvice({ ...s, ratePctPerWeek: 0.25 }, falling, 2)!.suggestion, { phase: 'maintain', ratePctPerWeek: 0 });
  assert.equal(paceAdvice({ ...s, kcalOverride: 1800 }, falling, 2)!.suggestion, null, 'the pace does nothing with an own target');
  assert.equal(paceAdvice({ ...s, phase: 'maintain' }, falling, 2), null);
  assert.equal(paceAdvice(s, { ...falling, changePct: -2.9 }, 2), null, 'a small dip');
  assert.equal(paceAdvice(s, { ...falling, exercises: 2, down: 2 }, 2), null, 'too few exercises');
  assert.equal(paceAdvice(s, { ...falling, down: 2 }, 2), null, 'most hold up');
  assert.equal(paceAdvice(s, null, 2), null);
});

test('total balance: added up, in kg, and the day each full 7700 kcal was reached', () => {
  const day = (i: number, balance: number) => ({ date: `2026-11-${String(i).padStart(2, '0')}`, eatenKcal: 2500 + balance, burnKcal: 2500 });
  assert.equal(sumBalance([]), null);

  const short = sumBalance([day(1, -500), day(2, 200)])!;
  assert.deepEqual(short, { days: 2, from: '2026-11-01', eatenKcal: 4700, burnedKcal: 5000, balanceKcal: -300, weightKg: 0, steps: [], toNextKcal: 7400 });

  // Exactly 7700 counts; dropping back takes the step away, and getting there again counts from that day.
  const cut = [day(1, -2500), day(3, -2500), day(5, -2700)];
  assert.deepEqual(sumBalance(cut)!.steps, [{ kcal: -7700, date: '2026-11-05' }]);
  assert.equal(sumBalance(cut)!.toNextKcal, 7700);
  assert.equal(sumBalance(cut)!.weightKg, -1);
  assert.deepEqual(sumBalance([...cut, day(6, 1000)])!.steps, []);
  assert.deepEqual(sumBalance([...cut, day(6, 1000), day(7, -1500)])!.steps, [{ kcal: -7700, date: '2026-11-07' }]);

  // The other way round, two steps on one day.
  const bulk = sumBalance([day(1, -1000), day(2, 16400), day(3, 500)])!;
  assert.deepEqual(bulk.steps, [{ kcal: 7700, date: '2026-11-02' }, { kcal: 15400, date: '2026-11-02' }]);
  assert.equal(bulk.toNextKcal, 7200);
});

test('losing or gaining: the scale decides, per period; the calories only without weigh-ins', () => {
  const now = '2026-12-31';
  const on = (n: number) => new Date(Date.parse(`${now}T00:00:00Z`) - n * 86_400_000).toISOString().slice(0, 10);
  const weigh = (from: number, to: number, kg: (n: number) => number) => Array.from({ length: from - to + 1 }, (_, i) => ({ date: on(from - i), kg: kg(from - i) }));
  const eat = (from: number, to: number, balance: number) => Array.from({ length: from - to + 1 }, (_, i) => ({ date: on(from - i), eatenKcal: 2500 + balance, burnKcal: 2500 }));

  assert.deepEqual(weightPeriods(now, [], []), [{ id: '4w', direction: null, source: null, scale: null, calories: null }]);

  // Half a year of 0.07 kg a day down, then four weeks flat: stable now, down over everything.
  const p = weightPeriods(now, weigh(200, 0, (n) => 80 + Math.max(0, n - 60) * 0.07), eat(200, 1, -500));
  assert.deepEqual(p.map((x) => [x.id, x.direction, x.source]), [['4w', 'stable', 'scale'], ['3m', 'down', 'scale'], ['all', 'down', 'scale']]);
  assert.equal(p[2].scale!.from, on(200));
  assert.deepEqual(p[0].calories, { days: 27, perDayKcal: -500, perWeekKg: -0.45 });

  // The scale wins when the diary says otherwise; gaps in the diary leave the average alone.
  const up = weightPeriods(now, weigh(28, 0, (n) => 82 - n * 0.05), eat(20, 11, -300));
  assert.equal(up.length, 1, 'longer periods hold nothing more');
  assert.deepEqual([up[0].direction, up[0].calories!.days, up[0].calories!.perDayKcal], ['up', 10, -300]);

  // Without weigh-ins the calories tell; fewer than 7 days say nothing.
  assert.deepEqual(weightPeriods(now, [], eat(10, 1, 300)).map((x) => [x.direction, x.source]), [['up', 'calories']]);
  assert.equal(weightPeriods(now, [], eat(10, 1, 50))[0].direction, 'stable');
  assert.equal(weightPeriods(now, weigh(5, 0, () => 80), eat(6, 1, 300))[0].direction, null);

  // Nothing recent: only the longer periods know. An old weigh-in isn't the start of the last 4 weeks.
  const old = weightPeriods(now, weigh(150, 120, (n) => 70 + n * 0.1), []);
  assert.deepEqual(old.map((x) => [x.id, x.direction]), [['4w', null], ['all', 'down']]);
  assert.equal(weightPeriods(now, [{ date: on(150), kg: 90 }, { date: on(3), kg: 80 }], [])[0].scale, null);
});
