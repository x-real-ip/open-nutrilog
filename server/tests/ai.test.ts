// The AI features against a local fake of the Anthropic Messages API: reading a meal from text and from a photo
// (matched to products, estimates only without a match), the coach (looking things up in the log, read-only; a
// suggestion only through the target engine),
// usage and the monthly budget.
import { test, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import { startTestDb } from './helpers.ts';

const requests: any[] = [];
let reply = '';
/** Answers to give first, one per request; after them `reply`. A body, or a status with a body. */
const script: { status?: number; body: unknown }[] = [];
const server = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    const sent = JSON.parse(body);
    requests.push({ url: req.url, body: sent });
    const next = script.shift();
    if (next) {
      res.writeHead(next.status ?? 200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(next.body));
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(
      JSON.stringify({
        id: `msg_${requests.length}`,
        type: 'message',
        role: 'assistant',
        model: sent.model,
        content: [{ type: 'text', text: reply }],
        stop_reason: 'end_turn',
        usage: { input_tokens: 2000, output_tokens: 400 },
      }),
    );
  });
});
await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));

process.env.WEB_DIR = '/nonexistent';
const testDb = await startTestDb();
process.env.AI_PROVIDER = 'anthropic';
process.env.AI_API_KEY = 'test-key';
process.env.AI_BASE_URL = `http://127.0.0.1:${(server.address() as any).port}`;
process.env.AI_MODEL = 'claude-haiku-5-5';

const { config } = await import('../config.ts');
const { openDb, closeDb, one, run } = await import('../db.ts');
const { initAuth } = await import('../auth.ts');
const { buildApp } = await import('../app.ts');
const { loadAiSettings } = await import('../services/aiSettings.ts');
const { splitSuggestion } = await import('../services/coach.ts');
const { addDays } = await import('../services/days.ts');
const { coachTools } = await import('../services/coachTools.ts');

await openDb(testDb.url);
await initAuth();
await loadAiSettings();
const app = await buildApp();
config.auth.mode = 'none';

after(async () => {
  await app.close();
  server.close();
  await closeDb();
  await testDb.stop();
});

const call = async (method: string, url: string, payload?: unknown) => {
  const res = await app.inject({ method: method as any, url, payload: payload as any });
  return { status: res.statusCode, body: res.json() };
};

const spec = { name: 'Spec', language: 'en', timeZone: '', sex: 'male', age: 40, heightCm: 180, weightKg: 80, neat: 1.4, phase: 'cut', ratePctPerWeek: 0.5, trainingMinutes: 45 };
const nevo = fs.readFileSync(new URL('./fixtures/nevo-synthetic.csv', import.meta.url));
const meal = (items: unknown[]) => '```json\n' + JSON.stringify({ items }) + '\n```';

beforeEach(async () => {
  requests.length = 0;
  script.length = 0;
  await call('POST', '/api/import/json', { app: 'open-nutrilog', tables: {} });
  await call('PUT', '/api/settings/ai', { monthlyBudgetUsd: null, storePhotos: false });
  await call('PUT', '/api/profile', spec);
});

test('info says AI is on, with the model; the key never reaches the browser', async () => {
  const info = (await call('GET', '/api/info')).body;
  assert.equal(info.aiConfigured, true);
  assert.equal(info.aiModel, 'claude-haiku-5-5');
  const settings = (await call('GET', '/api/settings/ai')).body;
  assert.equal(settings.keyHint, '…-key');
  assert.ok(!JSON.stringify(settings).includes('test-key'));
  assert.equal(settings.parseEffort, 'low');
  assert.equal(settings.storePhotos, false);
});

test('meal from text: foods matched through the normal search; an estimate only where nothing matches', async () => {
  await app.inject({ method: 'POST', url: '/api/nevo/import?filename=NEVO2025_9.0.csv', payload: nevo, headers: { 'content-type': 'application/octet-stream' } });
  const bread = (await call('POST', '/api/products', { nameEn: 'Wholemeal bread', nameNl: 'Volkorenbrood', per100: { kcal: 240, protein: 10, carbs: 40, sugars: 3, fat: 3, satFat: 0.5, fibre: 7, salt: 1.1 } })).body.product;
  reply = meal([
    { name: 'wholemeal bread', grams: 70, estimate: { kcal: 170, protein: 7, carbs: 28, fat: 2 } },
    { name: 'test cheese', grams: 20, estimate: { kcal: 72, protein: 5, carbs: 0, fat: 6 } },
    { name: 'dragon fruit', grams: 150, estimate: { kcal: 90, protein: 2, carbs: 20, fat: 0 } },
  ]);
  const res = await call('POST', '/api/ai/meal/text', { text: '2 slices of wholemeal bread with cheese and a dragon fruit' });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const [l1, l2, l3] = res.body.lines;
  assert.equal(l1.candidates[0].id, bread.id, 'your own product first');
  assert.equal(l1.grams, 70);
  assert.equal(l2.candidates[0].source, 'nevo');
  assert.equal(l2.candidates[0].name, 'Test cheese matured');
  assert.deepEqual(l3.candidates, [], 'nothing matches');
  assert.deepEqual(l3.estimate, { kcal: 90, protein: 2, carbs: 20, fat: 0 });

  // What went to the AI: the user's text, a JSON-only system prompt in the profile language, low effort.
  const sent = requests[0].body;
  assert.equal(sent.messages[0].content, '2 slices of wholemeal bread with cheese and a dragon fruit');
  assert.match(sent.system, /in English/);
  assert.deepEqual(sent.output_config, { effort: 'low' });

  // Logging the unmatched line as an AI estimate marks the entry.
  const entry = (await call('PUT', `/api/diary/entries/${crypto.randomUUID()}`, { day: '2026-11-27', mealId: 1, productId: null, amount: 90, unit: 'kcal', quick: { name: 'dragon fruit', kcal: 90, protein: 2, carbs: 20, fat: 0, aiEstimate: true } })).body.entry;
  assert.equal(entry.aiEstimate, true);
  assert.equal((await call('GET', '/api/diary/2026-11-27')).body.entries[0].aiEstimate, true);
});

test('meal from text in Dutch, and a bad answer is reported, not guessed', async () => {
  await call('PUT', '/api/profile', { ...spec, language: 'nl' });
  reply = meal([]);
  await call('POST', '/api/ai/meal/text', { text: 'niks' });
  assert.match(requests[0].body.system, /in Dutch/);
  reply = 'I am not sure what you ate.';
  const bad = await call('POST', '/api/ai/meal/text', { text: 'iets' });
  assert.equal(bad.status, 502);
  assert.match(bad.body.error, /onleesbaar|geen JSON|no JSON/i);
});

test('meal from a photo: the image goes to the AI; kept only when the setting says so', async () => {
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]).toString('base64');
  reply = meal([{ name: 'apple', grams: 150, estimate: { kcal: 78, protein: 0, carbs: 18, fat: 0 } }]);
  const res = await call('POST', '/api/ai/meal/photo', { image: `data:image/jpeg;base64,${jpeg}`, note: 'lunch' });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const content = requests[0].body.messages[0].content;
  assert.deepEqual(content[0], { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: jpeg } });
  assert.deepEqual(content[1], { type: 'text', text: 'lunch' });
  assert.match(requests[0].body.system, /photo/);
  assert.equal((await one<{ n: number }>('SELECT count(*)::int AS n FROM meal_photos'))!.n, 0, 'not kept by default');

  await call('PUT', '/api/settings/ai', { storePhotos: true });
  await call('POST', '/api/ai/meal/photo', { image: `data:image/jpeg;base64,${jpeg}` });
  assert.equal((await one<{ n: number }>('SELECT count(*)::int AS n FROM meal_photos'))!.n, 1);

  assert.equal((await call('POST', '/api/ai/meal/photo', { image: 'data:text/html;base64,PGI+' })).status, 400);
});

test('nutrition label from a photo: values per 100 checked; kJ and sodium converted; no table is an error', async () => {
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]).toString('base64');
  const image = `data:image/jpeg;base64,${jpeg}`;
  reply = JSON.stringify({
    found: true,
    name: 'Granola bar',
    brand: 'Test',
    unit: 'g',
    per100: { kcal: 380, protein: 8.54, carbs: 62, sugars: 21, fat: 9.8, satFat: 4.1, fibre: null, salt: 0.4 },
    serving: { label: '1 bar', grams: 35 },
  });
  let res = await call('POST', '/api/ai/label', { image });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.deepEqual(res.body.label, {
    name: 'Granola bar',
    brand: 'Test',
    unit: 'g',
    per100: { kcal: 380, protein: 8.5, carbs: 62, sugars: 21, fat: 9.8, satFat: 4.1, fibre: null, salt: 0.4 },
    serving: { label: '1 bar', grams: 35 },
  });
  assert.equal(requests[0].body.messages[0].content[0].type, 'image');
  assert.match(requests[0].body.system, /nutrition labels/);
  assert.equal((await one<{ n: number }>(`SELECT count(*)::int AS n FROM ai_usage WHERE feature = 'label'`))!.n, 1);

  // Only kJ and sodium, per 100 ml.
  reply = '```json\n' + JSON.stringify({ found: true, unit: 'ml', per100: { kj: 188, carbs: 10.2, sodium: 0.004 }, serving: null }) + '\n```';
  res = await call('POST', '/api/ai/label', { image });
  assert.deepEqual(res.body.label, {
    name: null,
    brand: null,
    unit: 'ml',
    per100: { kcal: 45, protein: null, carbs: 10.2, sugars: null, fat: null, satFat: null, fibre: null, salt: 0.01 },
    serving: null,
  });

  reply = JSON.stringify({ found: false });
  res = await call('POST', '/api/ai/label', { image });
  assert.equal(res.status, 422);
  assert.match(res.body.error, /No nutrition table/);
  reply = JSON.stringify({ found: true, per100: { kcal: 5000 } });
  assert.equal((await call('POST', '/api/ai/label', { image })).status, 502, 'a value out of range is not taken');
  assert.equal((await call('POST', '/api/ai/label', { image: 'data:text/html;base64,PGI+' })).status, 400);
});

test('coach: real data in the prompt; a suggestion is split off and only previewed through the target engine', async () => {
  reply = 'You are doing fine, but a slower cut keeps your training strong.\nSUGGESTION {"phase":"cut","ratePctPerWeek":0.25}';
  const messages = (await call('POST', '/api/coach/messages', { content: 'Should I change anything?' })).body.messages;
  const answer = messages.at(-1);
  assert.equal(answer.content, 'You are doing fine, but a slower cut keeps your training strong.');
  assert.deepEqual(answer.suggestion, { phase: 'cut', ratePctPerWeek: 0.25 });
  const system = requests[0].body.system;
  assert.match(system, /Today's target: 1982 kcal/);
  assert.match(system, /You do not set targets/);
  assert.match(system, /BMR, Mifflin-St Jeor/);

  // The preview: worked out by the engine, nothing saved.
  const preview = (await call('POST', '/api/targets/preview', { phase: 'cut', ratePctPerWeek: 0.25 })).body;
  assert.equal(preview.target.kcal, 2422 - 220);
  assert.equal((await call('GET', '/api/profile')).body.profile.ratePctPerWeek, 0.5, 'not applied until you confirm');
  assert.equal((await call('POST', '/api/targets/preview', { phase: 'cut', ratePctPerWeek: 3 })).status, 400);

  // Clearing the chat.
  await call('DELETE', '/api/coach/messages');
  assert.deepEqual((await call('GET', '/api/coach/messages')).body.messages, []);
});

const toolUse = (...calls: { id: string; name: string; input: unknown }[]) => ({
  body: {
    id: 'msg_tools',
    type: 'message',
    role: 'assistant',
    model: 'claude-haiku-5-5',
    content: [{ type: 'thinking', thinking: '', signature: 'sig' }, ...calls.map((c) => ({ type: 'tool_use', ...c }))],
    stop_reason: 'tool_use',
    usage: { input_tokens: 1000, output_tokens: 100 },
  },
});
const logFood = async (day: string, mealId: number, name: string, kcal: number, protein: number) => {
  const res = await call('PUT', `/api/diary/entries/${crypto.randomUUID()}`, { day, mealId, productId: null, amount: kcal, unit: 'kcal', quick: { name, kcal, protein, carbs: 10, fat: 5 } });
  assert.equal(res.status, 200, JSON.stringify(res.body));
};
const usageOf = async (feature: string) => (await one<{ n: number }>('SELECT count(*)::int AS n FROM ai_usage WHERE feature = $1', [feature]))!.n;

test('coach: looks up what it needs in the log, in rounds, each counted; only the answer is kept', async () => {
  await logFood('2026-03-02', 1, 'oatmeal', 350, 12);
  await logFood('2026-03-02', 3, 'lasagne | extra', 800, 40);
  await logFood('2026-03-03', 3, 'lasagne | extra', 700, 35);
  await call('POST', '/api/body-weights', { date: '2026-03-02', weightKg: 81.5 });
  const before = await usageOf('coach');
  script.push(
    toolUse({ id: 't1', name: 'get_food_log', input: { from: '2026-03-01', to: '2026-03-31' } }, { id: 't2', name: 'most_eaten_foods', input: { from: '2026-03-01', to: '2026-03-31', search: 'LASAGNE' } }),
    toolUse({ id: 't3', name: 'get_days', input: { from: '2026-03-01', to: '2026-02-01' } }, { id: 't4', name: 'get_days', input: { from: 'March' } }, { id: 't5', name: 'delete_everything', input: {} }, { id: 't6', name: 'get_days', input: { from: '2026-03-01', to: '2026-03-31' } }),
  );
  reply = 'You ate lasagne twice.';
  const messages = (await call('POST', '/api/coach/messages', { content: 'What did I eat in March?' })).body.messages;
  assert.deepEqual(messages.map((m: any) => m.content), ['What did I eat in March?', 'You ate lasagne twice.']);
  assert.equal(requests.length, 3);
  assert.equal((await usageOf('coach')) - before, 3, 'every round is recorded');

  const first = requests[0].body;
  assert.deepEqual(first.tool_choice, { type: 'auto' });
  assert.deepEqual(first.tools.map((t: any) => t.name), ['get_days', 'get_food_log', 'most_eaten_foods', 'get_weight', 'get_fasts', 'get_training', 'get_recipes']);
  for (const t of first.tools) assert.equal(t.input_schema.type, 'object');

  // The conversation only grows, and the model's own turn goes back unchanged.
  const second = requests[1].body.messages;
  assert.deepEqual(second[0], first.messages[0]);
  assert.deepEqual(second[1].content[0], { type: 'thinking', thinking: '', signature: 'sig' });
  assert.deepEqual(requests[2].body.messages.slice(0, 3), second);
  assert.equal(requests[2].body.system, first.system);

  const [log, top] = second[2].content;
  assert.equal(log.tool_use_id, 't1');
  assert.match(log.content, /2026-03-02 \| Breakfast \| oatmeal \|  \| 350 \| 12/);
  assert.match(log.content, /2026-03-03 \| Dinner \| lasagne extra \|/, 'a name cannot break the table');
  assert.match(top.content, /lasagne extra \| 2 \| 2 \| 1500 \| 75/);
  assert.doesNotMatch(top.content, /oatmeal/);

  const [reversed, invalid, unknown, days] = requests[2].body.messages[4].content;
  assert.ok(reversed.is_error && /before/.test(reversed.content));
  assert.ok(invalid.is_error && /Invalid input/.test(invalid.content));
  assert.ok(unknown.is_error && /no tool/.test(unknown.content));
  assert.equal(days.is_error, undefined);
  assert.match(days.content, /2026-03-02 \| 1150 \| 52/);
});

test('coach: weekly averages for a long period, and weight, fasts, training and recipes', async () => {
  await logFood('2026-03-02', 1, 'oatmeal', 1800, 100);
  await logFood('2026-03-03', 1, 'oatmeal', 900, 50);
  await call('PUT', '/api/days/2026-03-02/mark', { complete: true });
  await call('POST', '/api/body-weights', { date: '2026-03-02', weightKg: 81.5 });
  await run(`INSERT INTO fasts (started_at, ended_at, goal_hours) VALUES ('2026-03-04T20:00:00Z', '2026-03-05T12:00:00Z', 16)`);
  const look = async (name: string, input: unknown) => coachTools.find((t) => t.name === name)!.run(input);
  const year = { from: '2026-01-01', to: '2026-12-31' };
  assert.match((await look('get_days', year)).text, /2026-03-02 \| 2 \| 1 \| 1800 \| 100/, 'the day that is not complete is left out of the average');
  assert.match((await look('get_weight', year)).text, /2026-03-02 \| 81\.5 \| 81\.5/);
  assert.match((await look('get_fasts', { from: '2026-03-04', to: '2026-03-04' })).text, /2026-03-04 2\d:00 \| 2026-03-05 1\d:00 \| 16 \| 16 \| yes/);
  assert.equal((await look('get_fasts', { from: '2026-03-05', to: '2026-03-06' })).text, 'No fasts in this period.');
  assert.match((await look('get_training', year)).text, /not linked/);
  assert.equal((await look('get_recipes', {})).text, 'No recipes or saved meals.');
  assert.equal((await look('get_days', { from: '2010-01-01', to: '2026-01-01' })).isError, true);
  for (const t of coachTools) assert.equal((await t.run('nonsense')).isError, true);
});

test('coach: recipes with their ingredients; the summary has today and the direction', async () => {
  const oats = (await call('POST', '/api/products', { nameEn: 'Oats', nameNl: 'Havermout', per100: { kcal: 370, protein: 13, carbs: 60, sugars: 1, fat: 7, satFat: 1, fibre: 10, salt: 0 } })).body.product;
  const made = await call('POST', '/api/recipes', { name: 'Porridge', portions: 2, ingredients: [{ productId: oats.id, amount: 100, unit: 'g' }] });
  assert.equal(made.status, 200, JSON.stringify(made.body));
  assert.match((await coachTools.find((t) => t.name === 'get_recipes')!.run({})).text, /Porridge \| 2 \| 370 \| 13 \|.*100 g\/ml Oats/);

  const today = (await call('GET', '/api/info')).body.today;
  await logFood(today, 1, 'oatmeal', 350, 12);
  await call('POST', '/api/body-weights', { date: addDays(today, -21), weightKg: 84 });
  await call('POST', '/api/body-weights', { date: today, weightKg: 80 });
  reply = 'Fine.';
  await call('POST', '/api/coach/messages', { content: 'How am I doing?' });
  const { system } = requests[0].body;
  assert.ok(system.includes(`Today is ${today}`));
  assert.match(system, /Eaten today so far: 350 kcal \(protein 12 g/);
  assert.match(system, /Direction, last 4 weeks: losing weight \(trend weight -\d/);
});

test('coach: lookups end, and the budget also stops them halfway', async () => {
  const again = () => toolUse({ id: `t${Math.random()}`, name: 'get_recipes', input: {} });
  for (let i = 0; i < 6; i++) script.push(again());
  reply = 'This is what I know.';
  const ok = await call('POST', '/api/coach/messages', { content: 'Look everything up' });
  assert.equal(ok.body.messages.at(-1).content, 'This is what I know.');
  assert.equal(requests.length, 7);
  assert.deepEqual(requests.slice(5).map((r) => r.body.tool_choice.type), ['auto', 'none']);
  assert.match(requests[6].body.messages.at(-1).content[0].content, /last lookup/);

  // The first call spends the budget; there is no second one, and the question is taken back.
  await call('DELETE', '/api/coach/messages');
  await call('PUT', '/api/settings/ai', { monthlyBudgetUsd: 5 });
  requests.length = 0;
  const expensive = again();
  expensive.body.usage.input_tokens = 100_000_000; // $10
  script.push(expensive);
  const blocked = await call('POST', '/api/coach/messages', { content: 'And now?' });
  assert.equal(blocked.status, 503);
  assert.equal(requests.length, 1);
  assert.deepEqual((await call('GET', '/api/coach/messages')).body.messages, []);
});

test('coach on an OpenAI-compatible server: with lookups, and without for a model that has none', async () => {
  const baseUrl = `${process.env.AI_BASE_URL}/v1`;
  const answer = (content: string) => ({ body: { model: 'local', choices: [{ message: { role: 'assistant', content } }], usage: { prompt_tokens: 10, completion_tokens: 5 } } });
  await logFood('2026-03-02', 1, 'oatmeal', 350, 12);
  try {
    await call('PUT', '/api/settings/ai', { provider: 'openai', model: 'local', baseUrl, apiKey: 'local-key' });
    const turn = {
      role: 'assistant',
      content: null,
      tool_calls: [
        { id: 'c1', type: 'function', function: { name: 'get_food_log', arguments: '{"from":"2026-03-01","to":"2026-03-31"}' } },
        { id: 'c2', type: 'function', function: { name: 'get_days', arguments: '{oops' } },
      ],
    };
    script.push({ body: { model: 'local', choices: [{ message: turn }], usage: { prompt_tokens: 10, completion_tokens: 5 } } }, answer('Oatmeal.'));
    const res = await call('POST', '/api/coach/messages', { content: 'What did I eat?' });
    assert.equal(res.body.messages.at(-1).content, 'Oatmeal.');
    assert.equal(requests[0].body.tools[0].type, 'function');
    const sent = requests[1].body.messages;
    assert.deepEqual(sent.at(-3), turn);
    assert.equal(sent.at(-2).tool_call_id, 'c1');
    assert.match(sent.at(-2).content, /oatmeal/);
    assert.match(sent.at(-1).content, /not valid JSON/);

    // Ollama says so when a model can't do it: asked again without, and remembered.
    requests.length = 0;
    await call('PUT', '/api/settings/ai', { model: 'small' });
    script.push({ status: 400, body: { error: { message: 'small does not support tools' } } }, answer('From the summary.'), answer('Again.'));
    const plain = await call('POST', '/api/coach/messages', { content: 'How am I doing?' });
    assert.equal(plain.body.messages.at(-1).content, 'From the summary.');
    await call('POST', '/api/coach/messages', { content: 'And now?' });
    assert.deepEqual(requests.map((r) => Boolean(r.body.tools)), [true, false, false]);
  } finally {
    await call('PUT', '/api/settings/ai', { provider: 'anthropic' });
    await call('PUT', '/api/settings/ai', { model: '', baseUrl: '', apiKey: '' });
  }
});

test('suggestion lines: only valid ones count', () => {
  assert.deepEqual(splitSuggestion('Fine.\nSUGGESTION {"phase":"bulk","ratePctPerWeek":0.25}').suggestion, { phase: 'bulk', ratePctPerWeek: 0.25 });
  assert.deepEqual(splitSuggestion('Fine.\nSUGGESTION {"phase":"maintain","ratePctPerWeek":0.5}').suggestion, { phase: 'maintain', ratePctPerWeek: 0 });
  assert.equal(splitSuggestion('Fine.\nSUGGESTION {"phase":"cut","ratePctPerWeek":5}').suggestion, null);
  assert.equal(splitSuggestion('Fine.\nSUGGESTION not json').suggestion, null);
  assert.equal(splitSuggestion('No change needed.').text, 'No change needed.');
});

test('usage per feature, and the monthly budget stops the AI', async () => {
  reply = meal([]);
  await call('POST', '/api/ai/meal/text', { text: 'water' });
  reply = 'Fine.';
  await call('POST', '/api/coach/messages', { content: 'Hi' });
  const usage = (await call('GET', '/api/usage')).body;
  const features = usage.byFeature.map((f: any) => f.feature).sort();
  assert.ok(features.includes('parse') && features.includes('coach'));
  assert.ok(usage.month.costUsd > 0, 'priced from the list');

  await call('PUT', '/api/settings/ai', { monthlyBudgetUsd: 0.000001 });
  const blocked = await call('POST', '/api/ai/meal/text', { text: 'water' });
  assert.equal(blocked.status, 503);
  assert.match(blocked.body.error, /monthly AI budget/);
});

test('a key is never sent to another provider', async () => {
  // Another provider gets neither the key typed here nor the server's: both belong to the first one.
  await call('PUT', '/api/settings/ai', { apiKey: 'sk-ant-new-1234' });
  const other = (await call('PUT', '/api/settings/ai', { provider: 'openai', model: 'llama', baseUrl: 'http://localhost:1/v1' })).body;
  assert.equal(other.keySource, null);
  assert.equal(other.keyHint, null);
  const back = (await call('PUT', '/api/settings/ai', { provider: 'anthropic' })).body;
  assert.equal(back.keySource, 'env', 'the server key is for this provider');
  // Saving the provider that already applies changes nothing else.
  await call('PUT', '/api/settings/ai', { model: 'claude-haiku-5-5' });
  const same = (await call('PUT', '/api/settings/ai', { provider: 'anthropic' })).body;
  assert.equal(same.model, 'claude-haiku-5-5');
  await call('PUT', '/api/settings/ai', { model: '' });
});
