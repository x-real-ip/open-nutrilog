// The link with Open Strength (the training app). Optional: without STRENGTH_URL and STRENGTH_TOKEN everything
// works on its own. Calls have a short timeout, answers are cached for a minute, and nothing here throws: when
// Open Strength is down the link is "not reachable" and targets fall back to the days you mark yourself.
//
// Data goes one way, from here to Open Strength: your weigh-ins are sent there (queued in integration_outbox while
// it is down) and it reads your nutrition phase. Read from Open Strength: your workouts (in progress or finished, they
// make a day a training day and add their energy to the target), the other activities you log there (they add their
// energy too) and whether your strength holds up (for the pace advice on a cut). Its profile, weigh-ins and steps
// never come here.
import { config } from '../config.ts';
import { all, one, run } from '../db.ts';
import type { LinkedActivities } from './dayTargets.ts';
import type { StrengthTrend, Workout } from './targets.ts';

export type LinkStatus = 'off' | 'ok' | 'unreachable';

export interface StrengthWorkout {
  id: number;
  date: string;
  startedAt: string;
  finishedAt: string | null;
  status: 'in_progress' | 'completed';
  durationMinutes: number;
  dayName: string;
  isDeload: boolean;
  totalSets: number;
  volumeKg: number;
}

export interface StrengthActivity {
  id: number;
  date: string;
  name: string;
  category: 'walking' | 'running' | 'cycling' | 'strength' | 'conditioning' | 'mobility' | 'other';
  minutes: number;
  met: number;
}

class StrengthError extends Error {
  status: number;
  constructor(status: number) {
    super(`Open Strength answered ${status}`);
    this.status = status;
  }
}

export function linked(): boolean {
  return Boolean(config.integration.strengthUrl && config.integration.strengthToken);
}

let lastStatus: LinkStatus = 'off';
const cache = new Map<string, { at: number; value: unknown }>();
const CACHE_MS = 60_000;
/** After a failed call the other app is left alone for a while, so pages don't each wait for the timeout. */
const RETRY_AFTER_MS = 15_000;
let failedAt = 0;

export function clearStrengthCache() {
  cache.clear();
  failedAt = 0;
}

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`${config.integration.strengthUrl}/api/integration/v1${path}`, {
    method,
    headers: {
      authorization: `Bearer ${config.integration.strengthToken}`,
      accept: 'application/json',
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(config.integration.timeoutMs),
  });
  if (!res.ok) throw new StrengthError(res.status);
  lastStatus = 'ok';
  failedAt = 0;
  return (await res.json()) as T;
}

/** null when it can't be read. `missing`: the answer for an older Open Strength that doesn't have this route (404). */
async function cachedGet<T>(path: string, missing?: T): Promise<T | null> {
  if (!linked()) {
    lastStatus = 'off';
    return null;
  }
  const hit = cache.get(path);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.value as T;
  if (Date.now() - failedAt < RETRY_AFTER_MS) {
    lastStatus = 'unreachable';
    return null;
  }
  try {
    const value = await call<T>('GET', path);
    cache.set(path, { at: Date.now(), value });
    return value;
  } catch (err) {
    if (missing !== undefined && err instanceof StrengthError && err.status === 404) {
      cache.set(path, { at: Date.now(), value: missing });
      return missing;
    }
    lastStatus = 'unreachable';
    failedAt = Date.now();
    return null;
  }
}

/** Whether Open Strength answers, checked with today's workouts (cached like every read). */
export async function linkStatus(day: string): Promise<LinkStatus> {
  if (!linked()) return 'off';
  await strengthWorkouts(day, day);
  return lastStatus;
}

export async function strengthWorkouts(from: string, to: string): Promise<StrengthWorkout[]> {
  return (await cachedGet<StrengthWorkout[]>(`/workouts?from=${from}&to=${to}`)) ?? [];
}

/**
 * Workouts per day for the target engine: the minutes of that day's workouts added up (the engine caps them at
 * two hours), "in progress" while one is running.
 */
export async function workoutsByDay(from: string, to: string): Promise<Map<string, Workout>> {
  const out = new Map<string, Workout>();
  for (const w of await strengthWorkouts(from, to)) {
    const cur = out.get(w.date);
    out.set(w.date, {
      minutes: (cur?.minutes ?? 0) + w.durationMinutes,
      source: cur?.source === 'in_progress' || w.status === 'in_progress' ? 'in_progress' : 'finished',
    });
  }
  return out;
}

/**
 * Other activities per day for the target engine (cycling, running, …). Walks are left out, like steps: ordinary
 * walking is in the activity factor of the profile already.
 */
export async function activitiesByDay(from: string, to: string): Promise<LinkedActivities> {
  const days: LinkedActivities['days'] = new Map();
  if (!linked()) return { status: 'off', days };
  const list = await cachedGet<StrengthActivity[] | 'none'>(`/activities?from=${from}&to=${to}`, 'none');
  if (list === null) return { status: 'down', days };
  if (list === 'none') return { status: 'off', days };
  for (const a of list) {
    if (a.category === 'walking') continue;
    days.set(a.date, [...(days.get(a.date) ?? []), { name: a.name, minutes: a.minutes, met: a.met }]);
  }
  return { status: 'ok', days };
}

export async function strengthTrend(): Promise<StrengthTrend | null> {
  return cachedGet<StrengthTrend>('/strength-trend', { exercises: 0, changePct: null, down: 0, up: 0 });
}

// ---------- Body weight: this app owns it ----------

/** Sends a weigh-in (or its removal) to Open Strength; queues it when that fails. Never throws. */
export async function sendWeight(day: string, weightKg: number | null): Promise<void> {
  if (!linked()) return;
  const queue = async (error: string): Promise<void> => {
    await run('INSERT INTO integration_outbox (kind, day, weight_kg, last_error) VALUES ($1, $2, $3, $4)', [
      weightKg === null ? 'weight_delete' : 'weight_put',
      day,
      weightKg,
      error.slice(0, 200),
    ]).catch(() => {});
  };
  // Behind older changes that still wait, so the order stays right; and while Open Strength was just unreachable,
  // so an import of many weigh-ins doesn't wait for a timeout on each one.
  if (Date.now() - failedAt < RETRY_AFTER_MS) return queue('Open Strength was not reachable');
  if (await one('SELECT 1 FROM integration_outbox LIMIT 1').catch(() => null)) return queue('Waiting behind earlier changes');
  try {
    if (weightKg === null) await call('DELETE', `/body-weights/${day}`);
    else await call('PUT', `/body-weights/${day}`, { weightKg });
  } catch (err) {
    if (refused(err)) return console.error(`Open Strength refused the weigh-in of ${day}; it is not sent again`);
    lastStatus = 'unreachable';
    failedAt = Date.now();
    await queue((err as Error).message);
  }
}

let flushing: Promise<number> | null = null;

/** Retries what is queued, oldest first; stops at the first failure so the order is kept. One run at a time. */
export function flushOutbox(): Promise<number> {
  flushing ??= sendQueued().finally(() => {
    flushing = null;
  });
  return flushing;
}

/** Open Strength read the change and refuses it: sending it again gives the same answer. */
const refused = (err: unknown) => err instanceof StrengthError && err.status === 400;

async function sendQueued(): Promise<number> {
  if (!linked()) return 0;
  const rows = await all<{ id: number; kind: string; day: string; weight_kg: number | null }>('SELECT id, kind, day, weight_kg FROM integration_outbox ORDER BY id');
  let sent = 0;
  for (const r of rows) {
    try {
      if (r.kind === 'weight_delete') await call('DELETE', `/body-weights/${r.day}`);
      else await call('PUT', `/body-weights/${r.day}`, { weightKg: r.weight_kg });
      await run('DELETE FROM integration_outbox WHERE id = $1', [r.id]);
      sent++;
    } catch (err) {
      if (refused(err)) {
        // Dropped, or it would hold up every weigh-in after it for good.
        console.error(`Open Strength refused the weigh-in of ${r.day}; it is not sent again`);
        await run('DELETE FROM integration_outbox WHERE id = $1', [r.id]);
        continue;
      }
      lastStatus = 'unreachable';
      await run('UPDATE integration_outbox SET attempts = attempts + 1, last_error = $2 WHERE id = $1', [r.id, (err as Error).message.slice(0, 200)]);
      break;
    }
  }
  return sent;
}

export async function outboxSize(): Promise<number> {
  return (await one<{ n: number }>('SELECT count(*)::int AS n FROM integration_outbox'))!.n;
}

let timer: NodeJS.Timeout | null = null;

/** Retries the outbox every minute (one replica; started by index.ts). */
export function startOutboxRetry() {
  if (timer || !linked()) return;
  timer = setInterval(() => void flushOutbox().catch(() => {}), 60_000);
  timer.unref();
}
