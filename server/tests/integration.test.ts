// The link with Open Strength: token-only integration API, workouts making training days, other activities adding their
// energy (never twice), the pace advice, weigh-ins going there (with an outbox while it is down), and quiet degradation.
import { test, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import { startTestDb } from './helpers.ts';

process.env.WEB_DIR = '/nonexistent';
const testDb = await startTestDb();

// A fake Open Strength.
const received: { method: string; url: string; auth: string; body: string }[] = [];
let strengthDown = false;
/** Days whose weigh-in Open Strength refuses for good (400). */
let refuseDay = '';
let workouts: unknown[] = [];
/** null: an older Open Strength without the route. */
let activities: unknown[] | null = [];
let trend: unknown = { exercises: 0, changePct: null, down: 0, up: 0 };
const strengthWeights = [
  { date: '2026-10-01', weightKg: 82.4 },
  { date: '2026-10-08', weightKg: 81.9 },
];
const fake = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    if (strengthDown) {
      res.writeHead(503).end();
      return;
    }
    if (refuseDay && req.url!.endsWith(refuseDay)) {
      res.writeHead(400, { 'content-type': 'application/json' }).end('{"error":"no"}');
      return;
    }
    received.push({ method: req.method!, url: req.url!, auth: String(req.headers.authorization), body });
    res.setHeader('content-type', 'application/json');
    const url = new URL(req.url!, 'http://x');
    if (url.pathname === '/api/integration/v1/profile') res.end(JSON.stringify({ goal: 'hypertrophy', level: 'intermediate', age: 40, heightCm: 180, weightKg: 82, language: 'en' }));
    else if (url.pathname === '/api/integration/v1/workouts') res.end(JSON.stringify(workouts));
    else if (url.pathname === '/api/integration/v1/activities') activities ? res.end(JSON.stringify(activities)) : res.writeHead(404).end('{}');
    else if (url.pathname === '/api/integration/v1/strength-trend') res.end(JSON.stringify(trend));
    else if (url.pathname === '/api/integration/v1/body-weights' && req.method === 'GET') res.end(JSON.stringify(strengthWeights));
    else res.end(JSON.stringify({ ok: true }));
  });
});
await new Promise<void>((r) => fake.listen(0, '127.0.0.1', r));
const fakeUrl = `http://127.0.0.1:${(fake.address() as any).port}`;

const { config } = await import('../config.ts');
const { openDb, closeDb, run } = await import('../db.ts');
const { initAuth } = await import('../auth.ts');
const { buildApp } = await import('../app.ts');
const { addDays } = await import('../services/days.ts');
const { weekStart } = await import('../services/dayTargets.ts');
const { clearStrengthCache, flushOutbox } = await import('../services/strength.ts');
const { coachTools } = await import('../services/coachTools.ts');

await openDb(testDb.url);
await initAuth();
const app = await buildApp();

after(async () => {
  await app.close();
  fake.close();
  await closeDb();
  await testDb.stop();
});

const TOKEN = 'strength-to-nutrilog-token';
const bearer = { authorization: `Bearer ${TOKEN}` };
const call = async (method: string, url: string, payload?: unknown, headers: Record<string, string> = {}) => {
  const res = await app.inject({ method: method as any, url, payload: payload as any, headers });
  return { status: res.statusCode, body: res.headers['content-type']?.toString().includes('json') ? res.json() : res.body };
};

const spec = { name: 'Spec', language: 'en', timeZone: '', sex: 'male', age: 40, heightCm: 180, weightKg: 80, neat: 1.4, phase: 'cut', ratePctPerWeek: 0.5, trainingMinutes: 60 };

function link(on: boolean) {
  config.integration.token = on ? TOKEN : '';
  config.integration.strengthUrl = on ? fakeUrl : '';
  config.integration.strengthToken = on ? 'nutrilog-to-strength-token' : '';
  clearStrengthCache();
}

let today = '';
beforeEach(async () => {
  config.auth.mode = 'none';
  link(false);
  strengthDown = false;
  refuseDay = '';
  workouts = [];
  activities = [];
  trend = { exercises: 0, changePct: null, down: 0, up: 0 };
  await run("DELETE FROM settings WHERE key = 'pace_advice_answered'");
  received.length = 0;
  await call('POST', '/api/import/json', { app: 'open-nutrilog', tables: {} });
  await run('DELETE FROM integration_outbox');
  today = (await call('GET', '/api/info')).body.today;
});

test('integration API: 404 without a token, 401 with a wrong one or only a session, 200 with the right one', async () => {
  assert.equal((await call('GET', '/api/integration/v1/phase', undefined, bearer)).status, 404);
  link(true);
  assert.equal((await call('GET', '/api/integration/v1/phase')).status, 401);
  assert.equal((await call('GET', '/api/integration/v1/phase', undefined, { authorization: 'Bearer nope' })).status, 401);
  assert.equal((await call('GET', '/api/integration/v1/phase', undefined, bearer)).status, 200);

  config.auth.mode = 'password';
  config.auth.password = 'pw';
  const login = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { password: 'pw' } });
  const cookie = login.cookies.map((c) => `${c.name}=${c.value}`).join('; ');
  assert.equal((await call('GET', '/api/profile', undefined, { cookie })).status, 200);
  assert.equal((await call('GET', '/api/integration/v1/phase', undefined, { cookie })).status, 401, 'a session is not a token');
  config.auth.mode = 'proxy';
  assert.equal((await call('GET', '/api/integration/v1/phase', undefined, { 'x-authentik-username': 'coen' })).status, 401);
});

test('days and phase: intake against target, deficit against maintenance, protein per kg', async () => {
  link(true);
  assert.equal((await call('GET', '/api/integration/v1/phase', undefined, bearer)).body, null, 'no profile: no phase');
  await call('PUT', '/api/profile', spec);
  for (let i = 1; i <= 3; i++) {
    await call('PUT', `/api/diary/entries/${crypto.randomUUID()}`, { day: addDays(today, -i), mealId: 1, productId: null, amount: 1800, unit: 'kcal', quick: { name: '', kcal: 1800, protein: 120, carbs: null, fat: null } });
    await call('PUT', `/api/days/${addDays(today, -i)}/mark`, { complete: true });
  }
  // Logged but not ticked as complete: not complete for Open Strength either.
  await call('PUT', `/api/diary/entries/${crypto.randomUUID()}`, { day: addDays(today, -4), mealId: 1, productId: null, amount: 500, unit: 'kcal', quick: { name: '', kcal: 500, protein: 20, carbs: null, fat: null } });
  assert.equal((await call('GET', `/api/integration/v1/days?from=${addDays(today, -4)}&to=${addDays(today, -4)}`, undefined, bearer)).body[0].complete, false);
  const days = (await call('GET', `/api/integration/v1/days?from=${addDays(today, -3)}&to=${today}`, undefined, bearer)).body;
  assert.equal(days.length, 4);
  assert.deepEqual(days[0], { date: addDays(today, -3), kcal: 1800, proteinG: 120, carbsG: 0, fatG: 0, targetKcal: 1982, targetProteinG: 160, isTrainingDay: false, complete: true });
  assert.equal(days[3].complete, false, 'nothing logged today');

  const phase = (await call('GET', '/api/integration/v1/phase', undefined, bearer)).body;
  assert.deepEqual(phase, {
    phase: 'cut',
    ratePctPerWeek: 0.5,
    estimatedTdee: 2422,
    proteinGPerKg: 2,
    avgProteinGPerKg14d: 1.5,
    avgEnergyBalance14d: 1800 - 2422,
    loggedDays14d: 3,
  });
  // With an own split the protein target per kg follows from it: 40 % of 1982 kcal is 198 g for 80 kg.
  await call('PUT', '/api/profile', { ...spec, macroSplit: { protein: 40, carbs: 35, fat: 25 } });
  assert.equal((await call('GET', '/api/integration/v1/phase', undefined, bearer)).body.proteinGPerKg, 2.48);
  assert.equal((await call('PUT', '/api/profile', { ...spec, macroSplit: { protein: 40, carbs: 40, fat: 25 } })).status, 400, 'has to add up to 100 %');
  await call('PUT', '/api/profile', spec);
  assert.equal((await call('GET', `/api/integration/v1/days?from=${today}&to=${addDays(today, -1)}`, undefined, bearer)).status, 400);
});

test('workouts from Open Strength make training days; a finished one counts its real length', async () => {
  link(true);
  await call('PUT', '/api/profile', spec);
  workouts = [{ id: 7, date: today, startedAt: '', finishedAt: '', status: 'completed', durationMinutes: 45, dayName: 'Full body A', isDeload: false, totalSets: 18, volumeKg: 9000 }];
  const r = (await call('GET', `/api/targets/${today}`)).body;
  assert.equal(r.target.kcal, 2222, 'the spec example: 45 minutes add 240 kcal');
  assert.deepEqual(r.target.workout, { minutes: 45, source: 'finished' });
  assert.ok(received.some((x) => x.url.startsWith('/api/integration/v1/workouts?') && x.auth === 'Bearer nutrilog-to-strength-token'));

  // "Not a training day" wins; and the PWA sees today's workout.
  assert.equal((await call('PUT', `/api/days/${today}/mark`, { training: false })).body.target.kcal, 1982);
  const linkedNow = (await call('GET', '/api/linked/strength')).body;
  assert.equal(linkedNow.status, 'ok');
  assert.equal(linkedNow.todayWorkouts[0].dayName, 'Full body A');
  assert.equal(linkedNow.profile, undefined, 'Open Strength\'s profile is not read');
  assert.ok(received.filter((r) => r.method === 'GET').every((r) => /^\/api\/integration\/v1\/(workouts\?|activities\?|strength-trend$)/.test(r.url)), 'only workouts, activities and the strength trend are read');
});

test('other activities from Open Strength add their energy to the day; walks do not', async () => {
  link(true);
  await call('PUT', '/api/profile', spec);
  activities = [
    { id: 1, date: today, name: 'Cycling, commute', category: 'cycling', minutes: 40, met: 6.8 },
    { id: 2, date: today, name: 'Walking, brisk (5.6–6.3 km/h)', category: 'walking', minutes: 60, met: 4.8 },
  ];
  let t = (await call('GET', `/api/targets/${today}`)).body.target;
  assert.deepEqual([t.kcal, t.activityKcal, t.isTrainingDay], [1982 + 309, 309, false]);
  assert.deepEqual(t.activities, [{ name: 'Cycling, commute', minutes: 40 }]);
  const day = (await call('GET', `/api/integration/v1/days?from=${today}&to=${today}`, undefined, bearer)).body[0];
  assert.equal(day.targetKcal, 1982 + 309, 'Open Strength sees the same target');

  await call('PUT', '/api/profile', { ...spec, countActivities: false });
  t = (await call('GET', `/api/targets/${today}`)).body.target;
  assert.deepEqual([t.kcal, t.activities], [1982, []], 'your choice');

  // An older Open Strength without the route: everything else keeps working.
  await call('PUT', '/api/profile', spec);
  clearStrengthCache();
  activities = null;
  workouts = [{ id: 7, date: today, startedAt: '', finishedAt: '', status: 'completed', durationMinutes: 45, dayName: 'A', isDeload: false, totalSets: 18, volumeKg: 9000 }];
  assert.equal((await call('GET', `/api/targets/${today}`)).body.target.kcal, 2222);
  assert.equal((await call('GET', '/api/linked/strength')).body.status, 'ok');
});

test('activities are never counted twice: maintenance leaves them out, earlier weeks keep their targets', async () => {
  link(true);
  await call('PUT', '/api/profile', { ...spec, countActivities: false });
  activities = [];
  for (let i = 1; i <= 28; i++) {
    const day = addDays(today, -i);
    await call('PUT', `/api/diary/entries/${crypto.randomUUID()}`, { day, mealId: 1, productId: null, amount: 2700, unit: 'kcal', quick: { name: '', kcal: 2700, protein: 120, carbs: null, fat: null } });
    await call('PUT', `/api/days/${day}/mark`, { complete: true });
    await run('INSERT INTO body_weights (measured_on, weight_kg, created_at) VALUES ($1, 80, now()) ON CONFLICT DO NOTHING', [day]);
    activities.push({ id: i, date: day, name: 'Cycling, commute', category: 'cycling', minutes: 40, met: 6.8 });
  }
  activities.push({ id: 99, date: today, name: 'Cycling, commute', category: 'cycling', minutes: 40, met: 6.8 });
  clearStrengthCache();
  const target = async (day = today) => (await call('GET', `/api/targets/${day}`)).body.target;
  let t = await target();
  assert.deepEqual([t.base, t.activityKcal, t.burnKcal], [2700, 0, 2700], 'off: part of the maintenance');
  // Last week was worked out like that too.
  const lastWeek = addDays(weekStart(today), -7);
  await run('INSERT INTO tdee_history (week_start, base_kcal, formula_kcal, adaptive_kcal, updated_at) VALUES ($1, 2700, 2422, 2700, now())', [lastWeek]);

  await call('PUT', '/api/profile', spec);
  t = await target();
  assert.ok(Math.abs(t.base - (2700 - 309)) <= 1, 'the maintenance leaves the rides out, at once');
  assert.ok(Math.abs(t.burnKcal - 2700) <= 1, 'and with today’s ride the day burns what it did');
  const past = await target(lastWeek);
  assert.deepEqual([past.base, past.activityKcal, past.burnKcal], [2700, 0, 2700], 'last week had them in its maintenance');

  // Down: this week's maintenance stands instead of jumping up without the rides.
  strengthDown = true;
  clearStrengthCache();
  assert.ok(Math.abs((await target()).base - (2700 - 309)) <= 1);
});

test('losing strength on a cut suggests a calmer pace, until you answer', async () => {
  link(true);
  await call('PUT', '/api/profile', spec);
  const advice = async () => (await call('GET', '/api/linked/strength')).body.paceAdvice;
  assert.equal(await advice(), null, 'no trend yet');
  trend = { exercises: 6, changePct: -4, down: 5, up: 1 };
  clearStrengthCache();
  const a = await advice();
  assert.deepEqual(a.suggestion, { phase: 'cut', ratePctPerWeek: 0.25 });
  assert.match(a.text, /down 4 % on average/);
  assert.equal((await call('GET', '/api/profile')).body.profile.ratePctPerWeek, 0.5, 'nothing changes by itself');
  assert.equal((await call('POST', '/api/pace-advice/answered')).status, 200);
  assert.equal(await advice(), null, 'quiet for three weeks');
  await run("UPDATE settings SET value = $1 WHERE key = 'pace_advice_answered'", [addDays(today, -21)]);
  assert.notEqual(await advice(), null);
  await call('PUT', '/api/profile', { ...spec, phase: 'maintain' });
  assert.equal(await advice(), null, 'only on a cut');
});

test('Open Strength down: targets fall back quickly to the days you mark yourself', async () => {
  link(true);
  await call('PUT', '/api/profile', spec);
  config.integration.strengthUrl = 'http://127.0.0.1:9';
  const started = Date.now();
  let r = (await call('GET', `/api/targets/${today}`)).body;
  assert.equal(r.target.kcal, 1982);
  assert.ok(Date.now() - started < 3000);
  r = (await call('PUT', `/api/days/${today}/mark`, { training: true })).body;
  assert.equal(r.target.kcal, 1982 + 320, 'your usual 60 minutes');
  assert.equal((await call('GET', '/api/linked/strength')).body.status, 'unreachable');
  link(false);
  assert.equal((await call('GET', '/api/linked/strength')).body.status, 'off');
});

test('weigh-ins go to Open Strength (an outbox while it is down); none come back from there', async () => {
  link(true);
  await call('PUT', '/api/profile', { ...spec, weightKg: null });
  await call('POST', '/api/body-weights', { weightKg: 79.6, date: '2026-11-20' });
  const put = received.find((r) => r.method === 'PUT');
  assert.equal(put?.url, '/api/integration/v1/body-weights/2026-11-20');
  assert.deepEqual(JSON.parse(put!.body), { weightKg: 79.6 });

  strengthDown = true;
  const entries = (await call('POST', '/api/body-weights', { weightKg: 79.2, date: '2026-11-21' })).body.entries;
  await call('DELETE', `/api/body-weights/${entries[0].id}`);
  strengthDown = false;
  // Back up, but older changes still wait: a new one waits behind them, so the order stays right.
  clearStrengthCache();
  received.length = 0;
  await call('POST', '/api/body-weights', { weightKg: 79.4, date: '2026-11-20' });
  assert.equal(received.length, 0, 'queued, not sent past the waiting ones');
  assert.equal(await flushOutbox(), 3);
  assert.deepEqual(received.map((r) => `${r.method} ${r.url}`), [
    'PUT /api/integration/v1/body-weights/2026-11-21',
    'DELETE /api/integration/v1/body-weights/2026-11-20',
    'PUT /api/integration/v1/body-weights/2026-11-20',
  ]);
  // With an empty outbox it goes straight there again.
  received.length = 0;
  await call('POST', '/api/body-weights', { weightKg: 79.3, date: '2026-11-21' });
  assert.deepEqual(received.map((r) => `${r.method} ${r.url}`), ['PUT /api/integration/v1/body-weights/2026-11-21']);

  // Data goes one way: Open Strength can't write weigh-ins here.
  assert.equal((await call('PUT', '/api/integration/v1/body-weights/2026-11-22', { weightKg: 78.9 }, bearer)).status, 404);
  assert.equal((await call('DELETE', '/api/integration/v1/body-weights/2026-11-21', undefined, bearer)).status, 404);
  assert.equal((await call('GET', '/api/profile')).body.profile.weightKg, 79.3);
});

test('a weigh-in Open Strength refuses does not hold up the ones after it; two flushes at once send each once', async () => {
  link(true);
  await call('PUT', '/api/profile', { ...spec, weightKg: null });
  strengthDown = true;
  await call('POST', '/api/body-weights', { weightKg: 79.6, date: '2026-11-20' });
  await call('POST', '/api/body-weights', { weightKg: 79.2, date: '2026-11-21' });
  strengthDown = false;
  refuseDay = '2026-11-20';
  clearStrengthCache();
  received.length = 0;
  await Promise.all([flushOutbox(), flushOutbox()]);
  assert.deepEqual(received.map((r) => `${r.method} ${r.url}`), ['PUT /api/integration/v1/body-weights/2026-11-21']);
  assert.equal(await flushOutbox(), 0, 'nothing is left waiting');
  // Refused straight away: not queued either.
  await call('POST', '/api/body-weights', { weightKg: 79.5, date: '2026-11-20' });
  refuseDay = '';
  assert.equal(await flushOutbox(), 0);
});

test('linking never brings Open Strength\'s weigh-ins or profile here', async () => {
  await call('PUT', '/api/profile', { ...spec, weightKg: null });
  await call('POST', '/api/body-weights', { weightKg: 83, date: '2026-10-08' });
  link(true);
  received.length = 0;
  assert.equal((await call('GET', '/api/linked/strength')).body.status, 'ok');
  const entries = (await call('GET', '/api/body-weights')).body.entries;
  assert.deepEqual(entries.map((e: any) => [e.date, e.weightKg]), [['2026-10-08', 83]], 'only the weigh-ins made here');
  assert.ok(received.length > 0 && received.every((r) => r.method === 'GET' && !/body-weights|profile/.test(r.url)), 'neither is asked for');
});

test('the coach can look up workouts and other activities, and hears when Open Strength is down', async () => {
  const look = async () => (await coachTools.find((t) => t.name === 'get_training')!.run({ from: addDays(today, -7), to: today })).text;
  link(true);
  workouts = [{ id: 1, date: addDays(today, -1), startedAt: '', finishedAt: '', status: 'completed', durationMinutes: 62, dayName: 'Upper A', isDeload: false, totalSets: 18, volumeKg: 7450.4 }];
  activities = [
    { id: 1, date: today, name: 'Cycling', category: 'cycling', minutes: 40, met: 7 },
    { id: 2, date: today, name: 'Walk', category: 'walking', minutes: 30, met: 3.5 },
  ];
  await call('PUT', `/api/days/${addDays(today, -3)}/mark`, { training: true });
  const text = await look();
  assert.ok(text.includes(`${addDays(today, -1)} | Upper A | 62 | 18 | 7450 | no`), text);
  assert.ok(text.includes(`${today} | Cycling | 40 | 7`), text);
  assert.ok(text.includes(`${addDays(today, -3)} training`), text);
  assert.doesNotMatch(text, /Walk /);
  assert.ok(received.every((r) => r.method === 'GET'));
  clearStrengthCache();
  strengthDown = true;
  assert.match(await look(), /not reachable/);
});
