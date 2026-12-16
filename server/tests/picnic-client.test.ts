// The real Picnic adapter (the picnic-api package) against a local fake of Picnic's API: linking with 2FA must keep
// the key Picnic gives after the code, because the key from before still "must verify their second factor".
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { startTestDb } from './helpers.ts';

const seen: string[] = [];
const server = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    const key = String(req.headers['x-picnic-auth'] ?? '');
    const path = new URL(req.url ?? '/', 'http://x').pathname;
    seen.push(`${req.method} ${path} ${key}`);
    const json = (status: number, data: unknown, headers: Record<string, string> = {}) =>
      res.writeHead(status, { 'content-type': 'application/json', ...headers }).end(JSON.stringify(data));
    if (path === '/user/login') return json(200, { second_factor_authentication_required: true, user_id: 'u1' }, { 'x-picnic-auth': 'key-before-2fa' });
    if (path === '/user/2fa/generate') return json(200, {});
    if (path === '/user/2fa/verify') {
      if (JSON.parse(body).otp !== '123456') return json(400, { error: { code: 'OTP_INVALID', message: 'Wrong code' } });
      return res.writeHead(204, { 'x-picnic-auth': 'key-after-2fa' }).end();
    }
    // Everything else needs the key from after the 2FA step, as at Picnic.
    if (key !== 'key-after-2fa') return json(403, { error: { code: 'UNAUTHORIZED', message: 'User must verify their second factor' } });
    if (path === '/deliveries/summary') return json(200, [{ delivery_id: 'd1', delivery_time: { start: '2026-11-26T17:00:00Z' } }]);
    if (path === '/deliveries/d1') return json(200, { delivery_id: 'd1', orders: [{ id: 'o1', items: [{ id: 'l1', items: [{ id: 's100', name: 'Magere kwark', unit_quantity: '500 g' }] }] }] });
    return json(404, { error: { message: 'not found' } });
  });
});
await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));

process.env.WEB_DIR = '/nonexistent';
process.env.PICNIC_BASE_URL = `http://127.0.0.1:${(server.address() as any).port}`;
const testDb = await startTestDb();
const { config } = await import('../config.ts');
const { openDb, closeDb, one, run } = await import('../db.ts');
const { initAuth } = await import('../auth.ts');
const { buildApp } = await import('../app.ts');
const { setPicnicApi } = await import('../services/picnic.ts');

await openDb(testDb.url);
await initAuth();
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

test('linking keeps the key from after the 2FA step, so reading deliveries works', async () => {
  assert.equal((await call('POST', '/api/picnic/login', { email: 'me@example.com', password: 'secret' })).body.awaiting2fa, true);
  await call('POST', '/api/picnic/2fa/send', { channel: 'SMS' });
  assert.equal((await call('POST', '/api/picnic/2fa/verify', { code: '000000' })).status, 400, 'a wrong code');
  assert.equal((await call('POST', '/api/picnic/2fa/verify', { code: '123456' })).body.linked, true);

  const stored = (await one<{ value: string }>(`SELECT value FROM settings WHERE key = 'picnic'`))!.value;
  assert.match(stored, /key-after-2fa/);

  const r = await call('GET', '/api/picnic/articles');
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(r.body.articles.map((a: any) => a.id), ['s100']);
  assert.ok(seen.includes('POST /deliveries/summary key-after-2fa'));
});

test('a key from before the 2FA step ("must verify their second factor") unlinks, asking to link again', async () => {
  setPicnicApi(null); // the real adapter, with an empty article cache
  await run(`UPDATE settings SET value = $1 WHERE key = 'picnic'`, [JSON.stringify({ authKey: 'key-before-2fa', linkedAt: new Date().toISOString() })]);
  const r = await call('GET', '/api/picnic/articles');
  assert.equal(r.status, 401, JSON.stringify(r.body));
  assert.match(r.body.error, /Link your account again/);
  assert.equal((await call('GET', '/api/picnic')).body.linked, false);
});
