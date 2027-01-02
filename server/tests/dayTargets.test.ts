// Targets through the API: profile, weigh-ins, training marks, the adaptive maintenance and progress.
import { test, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { startTestDb } from './helpers.ts';

process.env.WEB_DIR = '/nonexistent';
const testDb = await startTestDb();

const { config } = await import('../config.ts');
const { openDb, closeDb, run, all } = await import('../db.ts');
const { initAuth } = await import('../auth.ts');
const { buildApp } = await import('../app.ts');
const { addDays } = await import('../services/days.ts');
const { weekStart, setWorkoutSource } = await import('../services/dayTargets.ts');

await openDb(testDb.url);
await initAuth();
const app = await buildApp();
config.auth.mode = 'none';

after(async () => {
  await app.close();
  await closeDb();
  await testDb.stop();
});

const call = async (method: string, url: string, payload?: unknown) => {
  const res = await app.inject({ method: method as any, url, payload: payload as any });
  return { status: res.statusCode, body: res.json() };
};

/** The spec example's person. */
const spec = { name: 'Spec', language: 'en', timeZone: '', sex: 'male', age: 40, heightCm: 180, weightKg: 80, neat: 1.4, phase: 'cut', ratePctPerWeek: 0.5, trainingMinutes: 45 };

let today = '';
beforeEach(async () => {
  await call('POST', '/api/import/json', { app: 'open-nutrilog', tables: {} });
  setWorkoutSource(async () => new Map());
  today = (await call('GET', '/api/info')).body.today;
});

/** Logs food on a day and, unless told otherwise, ticks the day as complete (only complete days count). */
async function eat(day: string, kcal: number, protein = 100, name = 'x', complete = true) {
  await run(
    `INSERT INTO diary_entries (id, day, meal_id, name, amount, unit, quantity, kcal, protein, carbs, fat, created_at, updated_at)
     VALUES ($1, $2, 1, $4, $3, 'kcal', 0, $3, $5, 250, 80, now(), now())`,
    [crypto.randomUUID(), day, kcal, name, protein],
  );
  if (complete)
    await run(
      `INSERT INTO day_marks (day, training, complete, updated_at) VALUES ($1, NULL, true, now()) ON CONFLICT (day) DO UPDATE SET complete = true`,
      [day],
    );
}

test('no target until sex, age, height and weight are known', async () => {
  let r = (await call('GET', `/api/targets/${today}`)).body;
  assert.equal(r.target, null);
  assert.deepEqual(r.missing, ['sex', 'age', 'heightCm', 'weightKg']);
  await call('PUT', '/api/profile', { name: '', language: 'en', sex: 'female', age: 30, heightCm: 165 });
  r = (await call('GET', `/api/targets/${today}`)).body;
  assert.deepEqual(r.missing, ['weightKg']);
  await call('POST', '/api/body-weights', { weightKg: 60 });
  r = (await call('GET', `/api/targets/${today}`)).body;
  assert.deepEqual(r.missing, [], 'a weigh-in is a weight');
  assert.ok(r.target.kcal > 0);
});

test('spec example through the API: 1982 on a rest day, 2222 once marked as a training day', async () => {
  await call('PUT', '/api/profile', spec);
  let r = (await call('GET', `/api/targets/${today}`)).body;
  assert.equal(r.target.kcal, 1982);
  assert.equal(r.target.proteinG, 160);
  assert.equal(r.target.isTrainingDay, false);
  assert.equal(r.target.baseSource, 'formula');
  assert.equal(r.adaptive.status, 'not_enough');
  assert.ok(r.target.steps.some((s: any) => s.id === 'bmr' && /1730 kcal/.test(s.text)));

  r = (await call('PUT', `/api/days/${today}/mark`, { training: true })).body;
  assert.equal(r.mark.training, true);
  assert.equal(r.target.kcal, 2222);
  assert.deepEqual(r.target.workout, { minutes: 45, source: 'planned' });

  r = (await call('PUT', `/api/days/${today}/mark`, { training: null })).body;
  assert.equal(r.target.kcal, 1982);
  assert.equal((await call('PUT', `/api/days/${today}/mark`, { training: 'yes' })).status, 400);
});

test('how far below the BMR the target may go is a profile setting, 0 by default, at most 1000', async () => {
  const fast = { ...spec, ratePctPerWeek: 1 };
  let r = (await call('PUT', '/api/profile', fast)).body;
  assert.equal(r.profile.maxBelowBmrKcal, 0);
  assert.equal((await call('GET', `/api/targets/${today}`)).body.target.kcal, 1730);
  await call('PUT', '/api/profile', { ...fast, maxBelowBmrKcal: 100 });
  assert.equal((await call('GET', `/api/targets/${today}`)).body.target.kcal, 1630);
  await call('PUT', '/api/profile', { ...fast, maxBelowBmrKcal: 500 });
  assert.equal((await call('GET', `/api/targets/${today}`)).body.target.kcal, 1542);
  assert.equal((await call('PUT', '/api/profile', { ...fast, maxBelowBmrKcal: 1001 })).status, 400);
  r = (await call('GET', '/api/profile')).body;
  assert.equal(r.profile.maxBelowBmrKcal, 500);
});

test('the profile sends its limits along; training energy is any whole % from 0 to 100', async () => {
  const r = (await call('GET', '/api/profile')).body;
  assert.deepEqual(r.limits.maxBelowBmrKcal, { min: 0, max: 1000 });
  assert.deepEqual(r.limits.ratePctPerWeekByPhase, { cut: 1, maintain: 0, bulk: 0.5 });
  assert.equal((await call('PUT', '/api/profile', { ...spec, workoutEnergyShare: 75 })).status, 200);
  assert.equal((await call('PUT', '/api/profile', { ...spec, workoutEnergyShare: 101 })).status, 400);
  assert.equal((await call('PUT', '/api/profile', { ...spec, neat: r.limits.neat.max + 0.1 })).status, 400);
  // 75 % of a 45-minute workout (240 kcal) is 180.
  await call('PUT', '/api/profile', { ...spec, workoutEnergyShare: 75 });
  assert.equal((await call('PUT', `/api/days/${today}/mark`, { training: true })).body.target.kcal, 1982 + 180);
});

test('what-if: today\'s target with unsaved settings, without saving them', async () => {
  await call('PUT', '/api/profile', spec);
  const r = (await call('POST', '/api/targets/what-if', { ...spec, ratePctPerWeek: 1, maxBelowBmrKcal: 500 })).body;
  assert.equal(r.target.kcal, 1542);
  assert.equal(r.target.bmr, 1730);
  assert.equal((await call('GET', `/api/targets/${today}`)).body.target.kcal, 1982, 'the saved profile is unchanged');
  // Not even as this week's maintenance, which later weeks build on.
  const history = async () => all('SELECT * FROM tdee_history ORDER BY week_start');
  const before = await history();
  await call('POST', '/api/targets/what-if', { ...spec, weightKg: 120, heightCm: 200 });
  assert.deepEqual(await history(), before);
  assert.equal((await call('GET', '/api/profile')).body.profile.ratePctPerWeek, 0.5);
  assert.equal((await call('POST', '/api/targets/what-if', { ...spec, neat: 5 })).status, 400);
  // Without sex, age, height or weight there is no target yet, just what is missing.
  assert.deepEqual((await call('POST', '/api/targets/what-if', { ...spec, age: null })).body.missing, ['age']);
});

test('higher days and meal shares through the API; shares must add up to 100 %', async () => {
  await call('PUT', '/api/profile', { ...spec, shiftDays: [6, 7], shiftKcal: 300, mealShares: [{ mealId: 1, pct: 25 }, { mealId: 2, pct: 35 }, { mealId: 3, pct: 30 }, { mealId: 4, pct: 10 }] });
  const sat = (await call('GET', '/api/targets/2026-11-28')).body;
  assert.equal(sat.target.kcal, 2282);
  assert.ok(sat.target.steps.some((x: any) => x.id === 'shift'));
  assert.deepEqual(sat.meals.map((m: any) => [m.mealId, m.kcal]), [[1, 571], [2, 799], [3, 685], [4, 228]]);
  assert.equal((await call('GET', '/api/targets/2026-11-23')).body.target.kcal, 1862);

  // A hidden meal's share goes to the others.
  await call('PUT', '/api/meals/4', { name: 'Snacks', hidden: true });
  assert.deepEqual((await call('GET', '/api/targets/2026-11-28')).body.meals.map((m: any) => m.mealId), [1, 2, 3]);

  assert.equal((await call('PUT', '/api/profile', { ...spec, mealShares: [{ mealId: 1, pct: 50 }, { mealId: 2, pct: 40 }] })).status, 400);
  assert.equal((await call('PUT', '/api/profile', { ...spec, shiftDays: [6, 6], shiftKcal: 300 })).status, 400);
  assert.equal((await call('PUT', '/api/profile', { ...spec, shiftDays: [1, 2, 3, 4, 5, 6, 7], shiftKcal: 300 })).status, 400);
  // Without shares, no meal targets.
  await call('PUT', '/api/profile', spec);
  assert.deepEqual((await call('GET', '/api/targets/2026-11-28')).body.meals, []);
});

test('a linked workout makes it a training day; "not a training day" overrides it', async () => {
  await call('PUT', '/api/profile', spec);
  setWorkoutSource(async (from, to) => new Map(from <= today && today <= to ? [[today, { minutes: 45, source: 'finished' as const }]] : []));
  let r = (await call('GET', `/api/targets/${today}`)).body;
  assert.equal(r.target.kcal, 2222);
  assert.equal(r.target.workout.source, 'finished');
  r = (await call('PUT', `/api/days/${today}/mark`, { training: false })).body;
  assert.equal(r.target.kcal, 1982);
  // An unreachable source just means no linked workouts.
  setWorkoutSource(async () => {
    throw new Error('down');
  });
  await call('PUT', `/api/days/${today}/mark`, { training: null });
  assert.equal((await call('GET', `/api/targets/${today}`)).body.target.kcal, 1982);
});

test('body weight: the latest weigh-in is the profile weight; editing the profile weight logs it', async () => {
  await call('PUT', '/api/profile', spec);
  let entries = (await call('GET', '/api/body-weights')).body.entries;
  assert.deepEqual(entries.map((e: any) => [e.date, e.weightKg]), [[today, 80]], 'the profile weight was logged for today');

  await call('POST', '/api/body-weights', { weightKg: 79.04, date: addDays(today, -1) });
  await call('POST', '/api/body-weights', { weightKg: 78.5 });
  entries = (await call('GET', '/api/body-weights')).body.entries;
  assert.deepEqual(entries.map((e: any) => e.weightKg), [79, 78.5], 'one per day, one decimal');
  assert.equal((await call('GET', '/api/profile')).body.profile.weightKg, 78.5);
  // Yesterday's target uses yesterday's weight.
  const y = (await call('GET', `/api/targets/${addDays(today, -1)}`)).body.target;
  assert.ok(y.steps[0].text.includes('79 kg'));

  entries = (await call('DELETE', `/api/body-weights/${entries[1].id}`)).body.entries;
  assert.equal((await call('GET', '/api/profile')).body.profile.weightKg, 79);
  assert.equal((await call('POST', '/api/body-weights', { weightKg: 10 })).status, 400);
  assert.equal((await call('POST', '/api/body-weights', { weightKg: 80, date: addDays(today, 1) })).status, 400, 'not in the future');
  assert.equal((await call('POST', '/api/body-weights', { weightKg: 80, date: '2026-02-30' })).status, 400);
});

test('importing weigh-ins: added, days that have one kept unless overwriting, the future refused, the profile follows', async () => {
  await call('PUT', '/api/profile', spec); // logs 80 kg today
  const history = [
    { date: addDays(today, -30), weightKg: 84.2 },
    { date: addDays(today, -20), weightKg: 83.1 },
    { date: today, weightKg: 81.5 },
  ];
  let r = (await call('POST', '/api/body-weights/import', { entries: history })).body;
  assert.deepEqual([r.added, r.updated, r.skipped], [2, 0, 1], 'today already had one');
  assert.deepEqual(r.entries.map((e: any) => e.weightKg), [84.2, 83.1, 80]);

  r = (await call('POST', '/api/body-weights/import', { entries: history, overwrite: true })).body;
  assert.deepEqual([r.added, r.updated, r.skipped], [0, 3, 0]);
  assert.equal((await call('GET', '/api/profile')).body.profile.weightKg, 81.5, 'the profile follows the latest');

  assert.equal((await call('POST', '/api/body-weights/import', { entries: [{ date: addDays(today, 1), weightKg: 80 }] })).status, 400, 'not in the future');
  assert.equal((await call('POST', '/api/body-weights/import', { entries: [{ date: today, weightKg: 12 }] })).status, 400);
  assert.equal((await call('POST', '/api/body-weights/import', { entries: [] })).status, 400);
});

test('adaptive maintenance after 28 days of stable weight on 2600 kcal, at most 150 kcal from last week', async () => {
  await call('PUT', '/api/profile', spec);
  for (let i = 1; i <= 28; i++) {
    await eat(addDays(today, -i), 2600);
    await run('INSERT INTO body_weights (measured_on, weight_kg, created_at) VALUES ($1, 80, now()) ON CONFLICT DO NOTHING', [addDays(today, -i)]);
  }
  let r = (await call('GET', `/api/targets/${today}`)).body;
  assert.equal(r.adaptive.status, 'ok');
  assert.equal(r.adaptive.base, 2600);
  assert.equal(r.target.baseSource, 'adaptive');
  assert.equal(r.target.kcal, 2600 - 440);

  // Last week the estimate was 2422: this week it may only move 150 kcal.
  await run(`INSERT INTO tdee_history (week_start, base_kcal, formula_kcal, adaptive_kcal, updated_at) VALUES ($1, 2422, 2422, 2422, now())`, [addDays(weekStart(today), -7)]);
  r = (await call('GET', `/api/targets/${today}`)).body;
  assert.equal(r.adaptive.base, 2572);
  assert.equal(r.target.kcal, 2572 - 440);

  // Days not ticked as complete are left out: untick enough of them and it falls back to the formula.
  for (let i = 1; i <= 20; i++) await call('PUT', `/api/days/${addDays(today, -i)}/mark`, { complete: false });
  r = (await call('GET', `/api/targets/${today}`)).body;
  assert.equal(r.adaptive.status, 'not_enough');
  assert.equal(r.target.kcal, 1982);
});

test('total balance: every day ticked as complete, however long ago, against what it burned', async () => {
  const none = [{ id: '4w', direction: null, source: null, scale: null, calories: null }];
  assert.deepEqual((await call('GET', '/api/balance')).body, { missing: true, total: null, line: [], periods: none, trainingUnknown: false });
  await call('PUT', '/api/profile', { ...spec, carryMode: 'day' });
  assert.deepEqual((await call('GET', '/api/balance')).body, { missing: false, total: null, line: [], periods: none, trainingUnknown: false });

  // Maintenance is 2422 for this person: 1422 less on each of six days, spread over more than a year.
  const days = [400, 300, 200, 100, 50, 2].map((n) => addDays(today, -n));
  for (const d of days) await eat(d, 1000);
  await eat(addDays(today, -1), 9000, 100, 'x', false); // logged, not ticked
  await call('PUT', `/api/days/${addDays(today, -3)}/mark`, { complete: true }); // ticked, nothing logged
  await eat(addDays(today, 1), 5000); // still to come
  const total = async () => (await call('GET', '/api/balance')).body.total;
  assert.deepEqual(await total(), {
    days: 6,
    from: days[0],
    eatenKcal: 6000,
    burnedKcal: 6 * 2422,
    balanceKcal: -8532,
    weightKg: -1.1,
    steps: [{ kcal: -7700, date: days[5] }],
    toNextKcal: 15400 - 8532,
  });
  const { line } = (await call('GET', '/api/balance')).body;
  assert.deepEqual([line.length, line[0], line[5]], [6, { date: days[0], balanceKcal: -1422, totalKcal: -1422 }, { date: days[5], balanceKcal: -1422, totalKcal: -8532 }]);

  // Today counts once it is ticked; taking a tick away takes the day out again. Training counts as burned.
  await eat(today, 2422);
  assert.equal((await total()).days, 7);
  assert.equal((await total()).balanceKcal, -8532);
  await call('PUT', `/api/days/${today}/mark`, { training: true });
  assert.equal((await total()).balanceKcal, -8772);
  await call('PUT', `/api/days/${days[0]}/mark`, { complete: false });
  assert.equal((await total()).days, 6);
  assert.deepEqual((await total()).steps, []);
});

test('progress: intake against target per day and week, weight trend, averages', async () => {
  await call('PUT', '/api/profile', spec);
  for (let i = 1; i <= 10; i++) {
    await eat(addDays(today, -i), 2000);
    await run('INSERT INTO body_weights (measured_on, weight_kg, created_at) VALUES ($1, $2, now()) ON CONFLICT (measured_on) DO NOTHING', [addDays(today, -i), 80 + i * 0.1]);
  }
  await call('PUT', `/api/days/${addDays(today, -2)}/mark`, { training: true });
  const p = (await call('GET', '/api/progress?days=14')).body;
  assert.equal(p.days.length, 14);
  assert.equal(p.days.at(-1).date, today);
  const yesterday = p.days.at(-2);
  assert.equal(yesterday.kcal, 2000);
  assert.equal(yesterday.logged, true);
  // Each day's target uses that day's weight (80.1 kg yesterday), so it is close to the spec's 1982.
  assert.ok(Math.abs(yesterday.targetKcal - 1982) <= 3, String(yesterday.targetKcal));
  assert.ok(p.days.at(-3).targetKcal - yesterday.targetKcal >= 240, 'the training day has the higher target');
  assert.equal(p.days.at(-3).isTrainingDay, true);
  assert.equal(p.days[0].logged, false);

  assert.equal(p.weights.length, 11, 'ten weigh-ins plus today from the profile');
  assert.ok(p.weights.every((w: any) => typeof w.trendKg === 'number'));
  assert.ok(p.weeklyChangeKg < 0, 'losing weight');
  assert.deepEqual(p.averages, { days: 7, kcal: 2000, proteinG: 100, carbsG: 250, fatG: 80 });
  assert.ok(p.weeks.length >= 2);
  assert.ok(p.weeks.some((w: any) => w.avgKcal === 2000));
  assert.ok(p.tdee.some((t: any) => t.weekStart === weekStart(today) && t.baseKcal === 2422));
  assert.equal((await call('GET', '/api/progress?days=2')).status, 400);
});

test('fasting: start (also back in time), change, end (also planned ahead); one at a time; history; export', async () => {
  const hoursAgo = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString();
  assert.deepEqual((await call('GET', '/api/fasting')).body, { current: null, recent: [] });

  let r = (await call('POST', '/api/fasting/start', { goalHours: 16, startedAt: hoursAgo(10) })).body;
  assert.equal(r.current.goalHours, 16);
  assert.ok(Math.abs(r.current.hours - 10) < 0.05, String(r.current.hours));
  assert.equal(r.current.reached, false);
  assert.equal((await call('POST', '/api/fasting/start', { goalHours: 16 })).status, 400, 'one at a time');

  // You started earlier than you said: change the start; and the goal.
  r = (await call('PUT', '/api/fasting/current', { startedAt: hoursAgo(17), goalHours: 18 })).body;
  assert.ok(Math.abs(r.current.hours - 17) < 0.05);
  assert.equal(r.current.goalHours, 18);

  r = (await call('POST', '/api/fasting/end', { endedAt: hoursAgo(-0) })).body;
  assert.equal(r.current, null);
  assert.equal(r.recent.length, 1);
  assert.equal(r.recent[0].reached, false, '17 of 18 hours');
  r = (await call('POST', '/api/fasting/start', { goalHours: 12 })).body;
  r = (await call('POST', '/api/fasting/end', {})).body;
  assert.equal(r.recent.length, 2);
  assert.equal(r.recent[0].goalHours, 12, 'newest first');

  // Bad times and states.
  assert.equal((await call('POST', '/api/fasting/end', {})).status, 400, 'nothing running');
  assert.equal((await call('POST', '/api/fasting/start', { goalHours: 16, startedAt: hoursAgo(-2) })).status, 400, 'not in the future');
  assert.equal((await call('POST', '/api/fasting/start', { goalHours: 16, startedAt: hoursAgo(100) })).status, 400, 'at most 72 hours back');
  assert.equal((await call('POST', '/api/fasting/start', { goalHours: 0 })).status, 400);
  await call('POST', '/api/fasting/start', { goalHours: 16, startedAt: hoursAgo(2) });
  assert.equal((await call('POST', '/api/fasting/end', { endedAt: hoursAgo(3) })).status, 400, 'end before start');

  // A planned end: the fast keeps running until then, and ends by itself at that time.
  await call('POST', '/api/fasting/end', { endedAt: hoursAgo(-0) });
  r = (await call('POST', '/api/fasting/start', { goalHours: 16, startedAt: hoursAgo(5) })).body;
  r = (await call('POST', '/api/fasting/end', { endedAt: hoursAgo(-3) })).body;
  assert.ok(r.current, 'still running');
  assert.ok(Math.abs(Date.parse(r.current.plannedEndAt) - (Date.now() + 3 * 3_600_000)) < 60_000, r.current.plannedEndAt);
  assert.equal((await call('POST', '/api/fasting/end', { endedAt: hoursAgo(-100) })).status, 400, 'at most 72 hours ahead');
  r = (await call('PUT', '/api/fasting/current', { plannedEndAt: null })).body;
  assert.equal(r.current.plannedEndAt, null, 'the plan can be dropped');
  r = (await call('PUT', '/api/fasting/current', { plannedEndAt: hoursAgo(-1) })).body;
  assert.ok(r.current.plannedEndAt);
  assert.equal((await call('PUT', '/api/fasting/current', { plannedEndAt: hoursAgo(1) })).status, 400, 'a planned end lies ahead');
  // Its time comes: the fast ended at the planned time (moved into the past here).
  await run("UPDATE fasts SET planned_end_at = now() - interval '1 minute' WHERE ended_at IS NULL");
  r = (await call('GET', '/api/fasting')).body;
  assert.equal(r.current, null);
  const planned = r.recent.find((x: any) => Math.abs(x.hours - (5 - 1 / 60)) < 0.05);
  assert.ok(planned, JSON.stringify(r.recent));
  assert.equal(planned.plannedEndAt, null);
  r = (await call('POST', '/api/fasting/start', { goalHours: 16, startedAt: hoursAgo(2) })).body;
  assert.ok(r.current, 'a new fast can start after a planned end passed');

  // Export and import keep them; delete one.
  const exported = (await call('GET', '/api/export/json')).body;
  await call('POST', '/api/import/json', { app: 'open-nutrilog', tables: {} });
  assert.deepEqual((await call('GET', '/api/fasting')).body, { current: null, recent: [] });
  await call('POST', '/api/import/json', exported);
  r = (await call('GET', '/api/fasting')).body;
  assert.ok(r.current);
  assert.equal(r.recent.length, 4);
  r = (await call('DELETE', `/api/fasting/${r.recent[0].id}`)).body;
  assert.equal(r.recent.length, 3);
});

test('week report: last week by default; complete days only; protein days; trend; top foods', async () => {
  await call('PUT', '/api/profile', spec);
  const wk = weekStart(addDays(today, -7));
  const weigh = (d: string, kg: number) => run('INSERT INTO body_weights (measured_on, weight_kg, created_at) VALUES ($1, $2, now())', [d, kg]);
  await weigh(addDays(wk, -3), 80);
  await weigh(addDays(wk, 6), 78);
  await eat(wk, 1800);
  await eat(addDays(wk, 1), 1500);
  await eat(addDays(wk, 1), 300, 0, '{"en":"Cake","nl":"Taart"}');
  await eat(addDays(wk, 2), 2100);
  await call('PUT', `/api/days/${addDays(wk, 2)}/mark`, { complete: false });
  await eat(addDays(wk, 3), 1900, 170);
  // Logged but never ticked as complete: it doesn't count either.
  await eat(addDays(wk, 4), 900, 100, 'x', false);

  const r = (await call('GET', '/api/week-report')).body;
  assert.equal(r.weekStart, wk);
  assert.equal(r.weekEnd, addDays(wk, 6));
  assert.equal(r.previous, addDays(wk, -7));
  assert.equal(r.next, weekStart(today));
  assert.equal(r.days.length, 7);
  assert.deepEqual([r.daysSoFar, r.loggedDays, r.completeDays], [7, 5, 3], 'the unticked days are logged but not complete');
  assert.equal(r.avgKcal, 1833);
  assert.equal(r.avgTargetKcal, 1982);
  assert.equal(r.balanceKcal, 1800 - 1982 + (1800 - 1982) + (1900 - 1982));
  assert.deepEqual([r.proteinHitDays, r.proteinTargetDays], [1, 3], '170 g reaches 95 % of 160 g; 100 g does not');
  assert.equal(r.avgProteinG, 123);
  assert.equal(r.trainingDays, 0);
  assert.deepEqual([r.trendStartKg, r.trendEndKg, r.trendChangeKg, r.weighIns], [80, 78.77, -1.23, 1], 'nine days on, the trend moves 1 − 0.9^9 of the way');
  assert.deepEqual(r.topFoods, [
    { name: 'x', kcal: 8200, times: 5 },
    { name: 'Cake', kcal: 300, times: 1 },
  ]);

  // This week has no next; a week still to come gives this week; a bad day is refused.
  const now = (await call('GET', `/api/week-report?day=${today}`)).body;
  assert.equal(now.weekStart, weekStart(today));
  assert.equal(now.next, null);
  assert.equal(now.days.filter((d: any) => d.date <= today).length, now.daysSoFar);
  // Today is still going: what it ate so far is logged but not complete, so it adds nothing to the balance.
  await eat(today, 500);
  const going = (await call('GET', `/api/week-report?day=${today}`)).body;
  assert.ok(going.loggedDays >= 1);
  assert.equal(going.days.find((d: any) => d.date === today).kcal, 500);
  assert.equal(going.completeDays, now.completeDays);
  assert.deepEqual([going.balanceKcal, going.energyBalanceKcal, going.avgKcal], [now.balanceKcal, now.energyBalanceKcal, now.avgKcal]);
  assert.equal((await call('GET', `/api/week-report?day=${addDays(today, 30)}`)).body.weekStart, weekStart(today));
  assert.equal((await call('GET', '/api/week-report?day=yesterday')).status, 400);
});

test('weekly average and an own target through the API; the week report measures against each day\'s own target', async () => {
  // A profile from before the choice had `weekAverage: true`: that is the weekly average with 300 kcal at most.
  await call('PUT', '/api/profile', { ...spec, weekAverage: true });
  const saved = (await call('GET', '/api/profile')).body.profile;
  assert.deepEqual([saved.carryMode, saved.carryMaxKcal, saved.weekAverage], ['week', 300, undefined]);
  assert.equal((await call('GET', '/api/profile')).body.defaults.carryMode, 'off');
  assert.equal((await call('GET', '/api/profile')).body.defaults.carryMaxKcal, 200);
  assert.equal((await call('PUT', '/api/profile', { ...spec, carryMaxKcal: 20 })).status, 400);
  await call('PUT', '/api/profile', { ...spec, carryMode: 'week', carryMaxKcal: 300 });
  const wk = weekStart(addDays(today, -7));
  await eat(wk, 2582); // 600 over on Monday

  let tue = (await call('GET', `/api/targets/${addDays(wk, 1)}`)).body.target;
  assert.equal(tue.kcal, 1882, '600 over 6 days left');
  assert.deepEqual(tue.carry, { mode: 'week', balance: 600, daysLeft: 6, perDay: -100, capped: false, max: 300 });
  assert.ok(tue.steps.some((x: any) => x.id === 'carry'));
  // Tuesday not logged: it counts as on target; Wednesday spreads the 600 over 5 days.
  assert.equal((await call('GET', `/api/targets/${addDays(wk, 2)}`)).body.target.kcal, 1862);
  assert.equal((await call('GET', `/api/targets/${wk}`)).body.target.kcal, 1982, 'Monday itself has nothing before it');
  // A day not ticked as complete doesn't count.
  await call('PUT', `/api/days/${wk}/mark`, { complete: false });
  assert.equal((await call('GET', `/api/targets/${addDays(wk, 1)}`)).body.target.kcal, 1982);
  await call('PUT', `/api/days/${wk}/mark`, { complete: true });

  // The same in progress and the week report, which measures against the day's own target.
  const r = (await call('GET', `/api/week-report?day=${wk}`)).body;
  assert.deepEqual(r.days.slice(0, 3).map((d: any) => d.targetKcal), [1982, 1882, 1862]);
  assert.equal(r.balanceKcal, 600);
  assert.equal(r.avgTargetKcal, 1982);
  // The energy balance is measured against what the day burns (maintenance and training), not the target.
  assert.deepEqual(r.days.slice(0, 2).map((d: any) => d.burnKcal), [2422, 2422]);
  assert.equal(r.energyBalanceKcal, 2582 - 2422);
  assert.equal((await call('GET', `/api/targets/${addDays(wk, 1)}`)).body.target.burnKcal, 2422, 'making up for other days leaves the burn alone');

  // A day in a week still to come starts fresh: the whole week ahead of it.
  const nextMonday = addDays(weekStart(today), 7);
  assert.equal((await call('GET', `/api/targets/${nextMonday}`)).body.target.carry.daysLeft, 7);
  assert.equal((await call('GET', `/api/targets/${addDays(nextMonday, 2)}`)).body.target.carry.daysLeft, 7);

  // Off again: no carry.
  await call('PUT', '/api/profile', spec);
  tue = (await call('GET', `/api/targets/${addDays(wk, 1)}`)).body.target;
  assert.equal(tue.kcal, 1982);
  assert.equal(tue.carry, null);

  // Your own target.
  await call('PUT', '/api/profile', { ...spec, kcalOverride: 2100 });
  assert.equal((await call('GET', `/api/targets/${today}`)).body.target.kcal, 2100);
  assert.equal((await call('PUT', '/api/profile', { ...spec, kcalOverride: 500 })).status, 400);
});

test('marks, weights and the maintenance history survive export and import', async () => {
  await call('PUT', '/api/profile', spec);
  await call('PUT', `/api/days/${today}/mark`, { training: true, complete: true });
  await call('GET', `/api/targets/${today}`);
  const exported = (await call('GET', '/api/export/json')).body;
  assert.equal(exported.tables.day_marks.length, 1);
  assert.equal(exported.tables.tdee_history.length, 1);
  await call('POST', '/api/import/json', { app: 'open-nutrilog', tables: {} });
  await call('POST', '/api/import/json', exported);
  const r = (await call('GET', `/api/targets/${today}`)).body;
  assert.deepEqual(r.mark, { training: true, complete: true });
  assert.equal(r.target.kcal, 2222);
  assert.equal((await call('GET', '/api/body-weights')).body.entries.length, 1);
});

test('an export from before ticking days as complete: logged days come in complete, unless marked incomplete', async () => {
  await call('PUT', '/api/profile', spec);
  await eat(addDays(today, -3), 2000, 100, 'x', false);
  await eat(addDays(today, -2), 2000, 100, 'x', false);
  await eat(addDays(today, 2), 2000, 100, 'x', false); // copied ahead
  await call('PUT', `/api/days/${addDays(today, -1)}/mark`, { training: true });
  const exported = (await call('GET', '/api/export/json')).body;
  // As the app wrote it before: `incomplete` on the marks, and only for days that had a mark.
  const old = {
    ...exported,
    schemaVersion: 10,
    tables: {
      ...exported.tables,
      day_marks: [
        { day: addDays(today, -2), training: null, incomplete: true, updated_at: exported.exportedAt },
        { day: addDays(today, -1), training: true, incomplete: false, updated_at: exported.exportedAt },
      ],
    },
  };
  assert.equal((await call('POST', '/api/import/json', old)).status, 200);
  const marks = await all<{ day: string; training: boolean | null; complete: boolean }>('SELECT day, training, complete FROM day_marks ORDER BY day');
  assert.deepEqual(marks, [
    { day: addDays(today, -3), training: null, complete: true },
    { day: addDays(today, -2), training: null, complete: false },
    { day: addDays(today, -1), training: true, complete: true },
  ]);
  // A current export passes through as it is.
  const again = (await call('GET', '/api/export/json')).body;
  await call('POST', '/api/import/json', again);
  assert.deepEqual(await all('SELECT day, training, complete FROM day_marks ORDER BY day'), marks);
});

test('next day: over or under yesterday\'s target moves today, up to your limit, the same in progress', async () => {
  await call('PUT', '/api/profile', { ...spec, carryMode: 'day', carryMaxKcal: 200 });
  const d = (n: number) => addDays(today, n - 10);
  const kcalOn = async (day: string) => (await call('GET', `/api/targets/${day}`)).body.target;
  await eat(d(0), 2582); // 600 over 1982
  let t = await kcalOn(d(1));
  assert.equal(t.kcal, 1782, 'at most 200 less');
  assert.deepEqual(t.carry, { mode: 'day', balance: 600, daysLeft: 1, perDay: -200, capped: true, max: 200 });
  assert.match(t.steps.find((x: any) => x.id === 'carry').text, /^Next day: the day before you ate 600 kcal more than its target/);
  assert.equal((await kcalOn(d(0))).kcal, 1982, 'nothing logged before it');

  await eat(d(1), 1782); // eaten what that day was shown: evened out
  assert.equal((await kcalOn(d(2))).kcal, 1982);
  assert.equal((await kcalOn(d(2))).carry.perDay, 0);
  await eat(d(2), 1882); // 100 under
  assert.equal((await kcalOn(d(3))).kcal, 2082);
  // d(3) not logged: d(4) starts fresh.
  assert.equal((await kcalOn(d(4))).carry, null);
  await eat(d(4), 3000);
  assert.equal((await kcalOn(d(5))).kcal, 1782);
  // Not ticked as complete: it doesn't count.
  await call('PUT', `/api/days/${d(4)}/mark`, { complete: false });
  assert.equal((await kcalOn(d(5))).kcal, 1982);
  assert.equal((await kcalOn(d(5))).carry, null);
  await call('PUT', `/api/days/${d(4)}/mark`, { complete: true });
  // A bigger limit moves more, and the chain follows the shown target: d(1) would be 1382 but stops at the resting
  // energy (1730), so its 1782 is 52 over.
  await call('PUT', '/api/profile', { ...spec, carryMode: 'day', carryMaxKcal: 1000 });
  assert.deepEqual([(await kcalOn(d(1))).kcal, (await kcalOn(d(2))).kcal], [1730, 1930]);
  await call('PUT', '/api/profile', { ...spec, carryMode: 'day', carryMaxKcal: 200 });

  // Progress and the week report give the same days.
  const p = (await call('GET', '/api/progress?days=14')).body;
  const byDay = new Map(p.days.map((x: any) => [x.date, x.targetKcal]));
  assert.deepEqual([1, 2, 3, 4, 5].map((n) => byDay.get(d(n))), [1782, 1982, 2082, 1982, 1782]);
  const week = (await call('GET', `/api/week-report?day=${d(5)}`)).body;
  assert.equal(week.days.find((x: any) => x.date === d(5)).targetKcal, 1782);

  // Today follows yesterday; tomorrow follows today as soon as today is ticked as complete, not before.
  await eat(addDays(today, -1), 1500);
  assert.equal((await kcalOn(today)).kcal, 2182);
  const tomorrow = addDays(today, 1);
  await eat(today, 4000, 100, 'x', false);
  assert.equal((await kcalOn(tomorrow)).carry, null);
  assert.equal((await kcalOn(tomorrow)).kcal, 1982);
  await call('PUT', `/api/days/${today}/mark`, { complete: true });
  assert.equal((await kcalOn(today)).kcal, 2182, 'ticking today leaves its own target alone');
  assert.deepEqual((await kcalOn(tomorrow)).carry, { mode: 'day', balance: 4000 - 2182, daysLeft: 1, perDay: -200, capped: true, max: 200 });
  assert.equal((await kcalOn(tomorrow)).kcal, 1782);
  assert.equal((await kcalOn(addDays(today, 2))).carry, null, 'tomorrow is not finished');
  // Unticking takes it back.
  await call('PUT', `/api/days/${today}/mark`, { complete: false });
  assert.equal((await kcalOn(tomorrow)).kcal, 1982);
});

test('weekly average: today counts for the days after it as soon as it is ticked as complete', async () => {
  await call('PUT', '/api/profile', { ...spec, carryMode: 'week', carryMaxKcal: 300 });
  const tomorrow = addDays(today, 1);
  const carryOn = async (day: string) => (await call('GET', `/api/targets/${day}`)).body.target.carry;
  await eat(today, 2082, 100, 'x', false); // 100 over
  const before = await carryOn(today);
  assert.equal((await carryOn(tomorrow)).balance, 0, 'not ticked: nothing to make up for');
  await call('PUT', `/api/days/${today}/mark`, { complete: true });
  assert.deepEqual(await carryOn(today), before, 'today itself stays as it was');
  const next = await carryOn(tomorrow);
  if (weekStart(tomorrow) === weekStart(today)) {
    // Spread over tomorrow through Sunday.
    const left = before.daysLeft - 1;
    assert.deepEqual([next.balance, next.daysLeft, next.perDay], [100, left, Math.round(-100 / left)]);
  } else assert.deepEqual([next.balance, next.daysLeft], [0, 7], 'a new week starts fresh');
});
