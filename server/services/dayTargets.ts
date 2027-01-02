// Connects the target engine (targets.ts, pure) to your data: profile, weigh-ins, day marks, the diary and the
// weekly maintenance estimate. Nothing here decides a number on its own; it only gathers the inputs.
import { z } from 'zod';
import type { AdaptiveView, BalanceResponse, DayMark, DayTarget, Profile, ProgressResponse, TargetResponse } from '../../shared/types.ts';
import { all, getPool, one, run, type Queryable } from '../db.ts';
import { langOf, pick, type Lang } from '../i18n.ts';
import { addDays, daySchema, daysBetween, today } from './days.ts';
import { getProfile, timeZoneOf } from './profile.ts';
import { listMeals } from './meals.ts';
import { activityEnergy, adaptiveTdee, bmr, carryNextDay, carryOver, dailyTarget, ewma, mealTargets, sumBalance, weightPeriods, workoutEnergy, type Activity, type Carry, type CarryDay, type AdaptiveResult, type Body, type Target, type TargetSettings, type Workout } from './targets.ts';

/** Monday of the week a day is in. */
export function weekStart(day: string): string {
  const d = new Date(`${day}T00:00:00Z`);
  return addDays(day, -((d.getUTCDay() + 6) % 7));
}

export function settingsOf(p: Profile): TargetSettings {
  return {
    neat: p.neat,
    phase: p.phase,
    ratePctPerWeek: p.ratePctPerWeek,
    proteinGPerKg: p.proteinGPerKg,
    macroSplit: p.macroSplit,
    carbCycling: p.carbCycling,
    metStrength: p.metStrength,
    workoutEnergyShare: p.workoutEnergyShare,
    shiftDays: p.shiftDays,
    shiftKcal: p.shiftKcal,
    kcalOverride: p.kcalOverride,
    maxBelowBmrKcal: p.maxBelowBmrKcal,
  };
}

/** Profile fields a target still needs. A weigh-in counts as a weight. */
export function missingFields(p: Profile | null, hasWeighIn = false): TargetResponse['missing'] {
  const out: TargetResponse['missing'] = [];
  if (!p?.sex) out.push('sex');
  if (!p?.age) out.push('age');
  if (!p?.heightCm) out.push('heightCm');
  if (!p?.weightKg && !hasWeighIn) out.push('weightKg');
  return out;
}

function bodyOf(p: Profile, weightKg: number): Body {
  return { sex: p.sex!, age: p.age!, heightCm: p.heightCm!, weightKg };
}

// ---------- Day marks ----------

export const markSchema = z.object({ training: z.boolean().nullable().optional(), complete: z.boolean().optional() }).strict();

export async function getMarks(from: string, to: string, db: Queryable = getPool()): Promise<Map<string, DayMark>> {
  const rows = await all<{ day: string; training: boolean | null; complete: boolean }>('SELECT day, training, complete FROM day_marks WHERE day BETWEEN $1 AND $2', [from, to], db);
  return new Map(rows.map((r) => [r.day, { training: r.training, complete: r.complete }]));
}

export async function setMark(day: string, raw: unknown): Promise<DayMark> {
  daySchema.parse(day);
  const input = markSchema.parse(raw);
  const current = (await getMarks(day, day)).get(day) ?? { training: null, complete: false };
  const next: DayMark = { training: input.training === undefined ? current.training : input.training, complete: input.complete ?? current.complete };
  if (next.training === null && !next.complete) await run('DELETE FROM day_marks WHERE day = $1', [day]);
  else
    await run(
      `INSERT INTO day_marks (day, training, complete, updated_at) VALUES ($1, $2, $3, now())
       ON CONFLICT (day) DO UPDATE SET training = excluded.training, complete = excluded.complete, updated_at = now()`,
      [day, next.training, next.complete],
    );
  return next;
}

// ---------- Workouts ----------

/**
 * Workouts per day. A day you marked as "training today" counts with your usual training length; a day marked "not
 * a training day" never counts. (The link with Open Strength adds its real workouts here.)
 */
export type WorkoutSource = (from: string, to: string) => Promise<Map<string, Workout>>;

let linkedWorkouts: WorkoutSource = async () => new Map();

/** Used by the Open Strength link; tests can swap it too. */
export function setWorkoutSource(source: WorkoutSource) {
  linkedWorkouts = source;
}

async function workoutsBetween(p: Profile, from: string, to: string, marks: Map<string, DayMark>): Promise<Map<string, Workout>> {
  const linked = await linkedWorkouts(from, to).catch(() => new Map<string, Workout>());
  const out = new Map<string, Workout>();
  for (let d = from; d <= to; d = addDays(d, 1)) {
    const mark = marks.get(d);
    if (mark?.training === false) continue;
    const w = linked.get(d);
    if (w) out.set(d, w);
    else if (mark?.training === true) out.set(d, { minutes: p.trainingMinutes, source: 'planned' });
  }
  return out;
}

/**
 * Other activities per day, logged in Open Strength. `off`: not linked (or an Open Strength that doesn't share them),
 * so they are part of the maintenance; `down`: linked, but not reachable right now.
 */
export interface LinkedActivities {
  status: 'off' | 'down' | 'ok';
  days: Map<string, Activity[]>;
}
export type ActivitySource = (from: string, to: string) => Promise<LinkedActivities>;

const NO_ACTIVITIES: LinkedActivities = { status: 'off', days: new Map() };
let linkedActivities: ActivitySource = async () => NO_ACTIVITIES;

/** Used by the Open Strength link; tests can swap it too. */
export function setActivitySource(source: ActivitySource) {
  linkedActivities = source;
}

/**
 * The activities that count for a day's target. They come on top only in weeks whose maintenance leaves them out: this
 * week and later when the setting is on, an earlier week as it was worked out then. So they are never counted twice.
 */
async function activitiesBetween(p: Profile, from: string, to: string, now: string): Promise<Map<string, Activity[]>> {
  const { days } = await linkedActivities(from, to).catch(() => NO_ACTIVITIES);
  if (!days.size) return days;
  const rows = await all<{ week_start: string }>('SELECT week_start FROM tdee_history WHERE activities_counted');
  const counted = new Set(rows.map((r) => r.week_start));
  return new Map([...days].filter(([d]) => (weekStart(d) >= weekStart(now) ? p.countActivities : counted.has(weekStart(d)))));
}

// ---------- Weights ----------

async function weighIns(db: Queryable = getPool()): Promise<{ date: string; kg: number }[]> {
  return all('SELECT measured_on AS date, weight_kg AS kg FROM body_weights ORDER BY measured_on', [], db);
}

/** The weight on a day: the last weigh-in on or before it, else the first one after it, else the profile's. */
function weightOn(day: string, weights: { date: string; kg: number }[], fallback: number | null): number | null {
  let found: number | null = null;
  for (const w of weights) {
    if (w.date <= day) found = w.kg;
    else break;
  }
  return found ?? weights[0]?.kg ?? fallback;
}

// ---------- Maintenance ----------

async function intakeByDay(from: string, to: string): Promise<Map<string, { kcal: number; protein: number; carbs: number; fat: number; n: number }>> {
  const rows = await all<{ day: string; kcal: number; protein: number; carbs: number; fat: number; n: number }>(
    `SELECT day, sum(kcal) AS kcal, coalesce(sum(protein), 0) AS protein, coalesce(sum(carbs), 0) AS carbs, coalesce(sum(fat), 0) AS fat, count(*)::int AS n
     FROM diary_entries WHERE day BETWEEN $1 AND $2 GROUP BY day`,
    [from, to],
  );
  return new Map(rows.map((r) => [r.day, r]));
}

/**
 * This week's maintenance without training: the formula, or the adaptive estimate from the last 28 days (today
 * left out: it isn't finished). Stored once per week so it moves at most 150 kcal from the week before.
 */
export async function currentMaintenance(p: Profile, todayDay: string, weights?: { date: string; kg: number }[], opts: { store?: boolean } = {}): Promise<AdaptiveResult> {
  const ws = weights ?? (await weighIns());
  const kg = weightOn(todayDay, ws, p.weightKg)!;
  const formulaBase = Math.round(bmr(bodyOf(p, kg)) * p.neat);
  const from = addDays(todayDay, -28);
  const to = addDays(todayDay, -1);
  const marks = await getMarks(from, to);
  const workouts = await workoutsBetween(p, from, to, marks);
  const activities = await linkedActivities(from, to).catch(() => NO_ACTIVITIES);
  const countActivities = p.countActivities && activities.status === 'ok';
  const intake = await intakeByDay(from, to);
  const days = [];
  for (let d = from; d <= to; d = addDays(d, 1)) {
    const w = workouts.get(d);
    days.push({
      date: d,
      kcal: intake.get(d)?.kcal ?? null,
      complete: marks.get(d)?.complete ?? false,
      workoutKcal: w ? workoutEnergy(p.metStrength, weightOn(d, ws, kg)!, w.minutes, p.workoutEnergyShare) : 0,
      activityKcal: activityEnergy(activities.days.get(d) ?? [], weightOn(d, ws, kg)!, p.workoutEnergyShare),
    });
  }
  const week = weekStart(todayDay);
  const prev = await one<{ week_start: string; base_kcal: number; activities_counted: boolean }>(
    'SELECT week_start, base_kcal, activities_counted FROM tdee_history WHERE week_start < $1 AND adaptive_kcal IS NOT NULL ORDER BY week_start DESC LIMIT 1',
    [week],
  );
  const result = adaptiveTdee({
    days,
    weights: ws.filter((w) => w.date >= from && w.date <= to),
    formulaBase,
    previous: prev ? { base: prev.base_kcal, weeksAgo: Math.max(1, Math.round(daysBetween(prev.week_start, week) / 7)), countActivities: prev.activities_counted } : null,
    countActivities,
  });
  // Open Strength is down, so training and activities are missing from the sum: this week's earlier answer stands.
  if (activities.status === 'down' && result.status === 'ok') {
    const kept = await one<{ base_kcal: number }>('SELECT base_kcal FROM tdee_history WHERE week_start = $1 AND adaptive_kcal IS NOT NULL', [week]);
    if (kept) return { ...result, base: kept.base_kcal };
  }
  // Unsaved settings (the profile page's preview) must not become this week's maintenance.
  if (opts.store === false) return result;
  await run(
    `INSERT INTO tdee_history (week_start, base_kcal, formula_kcal, adaptive_kcal, activities_counted, updated_at) VALUES ($1, $2, $3, $4, $5, now())
     ON CONFLICT (week_start) DO UPDATE SET base_kcal = excluded.base_kcal, formula_kcal = excluded.formula_kcal,
       adaptive_kcal = excluded.adaptive_kcal, activities_counted = excluded.activities_counted, updated_at = now()`,
    [week, result.base, result.formulaBase, result.status === 'ok' ? result.base : null, countActivities],
  );
  return result;
}

function adaptiveView(r: AdaptiveResult, lang: Lang): AdaptiveView {
  return { status: r.status, base: r.base, formulaBase: r.formulaBase, loggedDays: r.loggedDays, weighIns: r.weighIns, spanDays: r.spanDays, text: pick(r.text, lang) };
}

function targetView(t: Target, workout: Workout | null, activities: Activity[], lang: Lang): DayTarget {
  const { steps, ...rest } = t;
  return { ...rest, workout, activities: activities.map((a) => ({ name: a.name, minutes: a.minutes })), steps: steps.map((s) => ({ id: s.id, kcal: s.kcal, text: pick(s.text, lang) })) };
}

// ---------- Targets ----------

type Base = { kcal: number; source: 'adaptive' } | null;

/**
 * The maintenance a day's target uses: a week before this one has its own stored maintenance (the formula without
 * one); this week and the weeks to come use this week's.
 */
async function baseLookup(now: string, current: AdaptiveResult): Promise<(d: string) => Base> {
  const rows = await all<{ week_start: string; base_kcal: number; adaptive_kcal: number | null }>(
    'SELECT week_start, base_kcal, adaptive_kcal FROM tdee_history WHERE week_start < $1',
    [weekStart(now)],
  );
  const byWeek = new Map(rows.map((r) => [r.week_start, r]));
  const thisWeek: Base = current.status === 'ok' ? { kcal: current.base, source: 'adaptive' } : null;
  return (d) => {
    if (weekStart(d) >= weekStart(now)) return thisWeek;
    const h = byWeek.get(weekStart(d));
    return h?.adaptive_kcal != null ? { kcal: h.base_kcal, source: 'adaptive' } : null;
  };
}

/** A day's target in kcal with a given carry, remembered per day and carry (the chains below share most steps). */
function kcalWithCarry(p: Profile, ws: { date: string; kg: number }[], baseFor: (d: string) => Base, workouts: Map<string, Workout>, activities: Map<string, Activity[]>) {
  const memo = new Map<string, number>();
  return (d: string, carry: Carry | null): number => {
    const key = `${d} ${carry?.perDay ?? 0}`;
    let kcal = memo.get(key);
    if (kcal === undefined) {
      kcal = dailyTarget(bodyOf(p, weightOn(d, ws, p.weightKg)!), settingsOf(p), { base: baseFor(d), workout: workouts.get(d) ?? null, activities: activities.get(d), day: d, carry }).kcal;
      memo.set(key, kcal);
    }
    return kcal;
  };
}

/** How far back a chain of next-day carries reaches. */
export const CARRY_CHAIN_DAYS = 28;

/**
 * Next day: each complete day before `day` moves the next one's target by what it ate over or under the target it
 * was shown (so with its own carry). The chain starts on the first complete day after a gap (a day not logged, or
 * not ticked as complete), at most 28 days back. Today counts as soon as it is ticked as complete, so tomorrow follows
 * right away; days ahead never count. Only gathers; carryNextDay() works out each step. null: the day before doesn't
 * count (still to come, not logged, not ticked as complete).
 */
function nextDayCarry(day: string, now: string, eaten: (d: string) => number | null, targetKcal: (d: string, carry: Carry | null) => number, max: number): Carry | null {
  const prev = addDays(day, -1);
  if (prev > now || eaten(prev) === null) return null;
  const limit = addDays(day, -CARRY_CHAIN_DAYS);
  let start = prev;
  while (start > limit && eaten(addDays(start, -1)) !== null) start = addDays(start, -1);
  let carry: Carry | null = null;
  for (let d = start; d < day; d = addDays(d, 1)) carry = carryNextDay(targetKcal(d, carry), eaten(d)!, max);
  return carry;
}

/**
 * The weekly average for a day: the days of its week before it (for a day still to come: the finished ones, so today
 * too once it is ticked as complete) with their own targets and what was eaten. Only gathers; carryOver() works it out.
 */
function carryFrom(day: string, now: string, baseKcal: Map<string, number>, eaten: (d: string) => number | null, max: number): Carry {
  const start = weekStart(day);
  // The first day that isn't finished: today, or tomorrow once today is ticked as complete.
  const open = eaten(now) === null ? now : addDays(now, 1);
  // From the day itself when all before it is finished, else from the open day; a week still to come starts fresh on its Monday.
  const ref = day < open ? day : open < start ? start : open;
  const past: CarryDay[] = [];
  for (let d = start; d < ref; d = addDays(d, 1)) {
    const b = baseKcal.get(d);
    if (b !== undefined) past.push({ baseKcal: b, eatenKcal: eaten(d) });
  }
  return carryOver(past, daysBetween(ref, addDays(start, 6)) + 1, max);
}

/** What counts as eaten for making up: a logged day ticked as complete. */
const eatenOf = (intake: Awaited<ReturnType<typeof intakeByDay>>, marks: Map<string, DayMark>) => (d: string) => {
  const i = intake.get(d);
  return i?.n && marks.get(d)?.complete ? i.kcal : null;
};

/** The target for one day, with how it was built. Without sex, age, height and weight there is no target yet. */
export async function targetFor(
  day: string,
  changes: Partial<Pick<Profile, 'phase' | 'ratePctPerWeek'>> = {},
  /** A profile to use instead of the saved one: the profile page's unsaved settings, to show what they give. */
  opts: { profile?: Profile } = {},
): Promise<TargetResponse> {
  daySchema.parse(day);
  const saved = opts.profile ?? (await getProfile());
  // `changes` shows what a different phase would give (the coach's suggestion), without saving anything.
  const p = saved ? { ...saved, ...changes } : null;
  const lang = langOf(p);
  const mark = (await getMarks(day, day)).get(day) ?? { training: null, complete: false };
  const ws = await weighIns();
  const missing = missingFields(p, ws.length > 0);
  if (!p || missing.length) return { day, target: null, missing, mark, adaptive: null, meals: [] };

  const kg = weightOn(day, ws, p.weightKg)!;
  const now = today(timeZoneOf(p));
  const maintenance = await currentMaintenance(p, now, ws, { store: !opts.profile });
  // Days before this week use the maintenance stored for their week.
  const baseFor = await baseLookup(now, maintenance);
  const base = baseFor(day);
  const workout = (await workoutsBetween(p, day, day, new Map([[day, mark]]))).get(day) ?? null;
  const activities = (await activitiesBetween(p, day, day, now)).get(day) ?? [];
  let carry: Carry | null = null;
  if (p.carryMode === 'day') {
    // The days before it, back as far as a chain can reach; up to today (which counts once ticked as complete).
    const from = addDays(day, -CARRY_CHAIN_DAYS);
    const end = day <= now ? addDays(day, -1) : now;
    if (from <= end) {
      const marks = await getMarks(from, end);
      const workouts = await workoutsBetween(p, from, end, marks);
      carry = nextDayCarry(day, now, eatenOf(await intakeByDay(from, end), marks), kcalWithCarry(p, ws, baseFor, workouts, await activitiesBetween(p, from, end, now)), p.carryMaxKcal);
    }
  } else if (p.carryMode === 'week') {
    // The earlier days of the same week share this day's maintenance.
    const start = weekStart(day);
    // Up to today, which counts once ticked as complete; nothing yet for a week still to come.
    const end = day <= now ? addDays(day, -1) : now < start ? addDays(start, -1) : now;
    const marks = await getMarks(start, end);
    const workouts = await workoutsBetween(p, start, end, marks);
    const moved = await activitiesBetween(p, start, end, now);
    const baseKcal = new Map<string, number>();
    for (let d = start; d <= end; d = addDays(d, 1)) {
      baseKcal.set(d, dailyTarget(bodyOf(p, weightOn(d, ws, p.weightKg)!), settingsOf(p), { base, workout: workouts.get(d) ?? null, activities: moved.get(d), day: d }).kcal);
    }
    carry = carryFrom(day, now, baseKcal, eatenOf(await intakeByDay(start, end), marks), p.carryMaxKcal);
  }
  const target = dailyTarget(bodyOf(p, kg), settingsOf(p), { base, workout, activities, day, carry });
  const shown = (await listMeals(lang)).filter((m) => !m.hidden).map((m) => m.id);
  const meals = mealTargets(target, p.mealShares, shown);
  return { day, target: targetView(target, workout, activities, lang), missing, mark, adaptive: adaptiveView(maintenance, lang), meals };
}

// ---------- Days and progress ----------

/** One day: what was eaten and what the target was (null without a complete profile). */
export interface DaySummary {
  date: string;
  kcal: number;
  proteinG: number;
  carbsG: number;
  fatG: number;
  logged: boolean;
  /** Ticked as complete in the diary; only complete days count. */
  complete: boolean;
  /** The day's target, with making up for other days when that is on. */
  targetKcal: number | null;
  /** The day's own target, without making up for other days: what the week is measured against. */
  baseTargetKcal: number | null;
  targetProteinG: number | null;
  /** Maintenance with that day's training (`Target.burnKcal`): what eating "at maintenance" would have been. */
  maintenanceKcal: number | null;
  weightKg: number | null;
  isTrainingDay: boolean;
}

interface History {
  week_start: string;
  base_kcal: number;
  formula_kcal: number;
  adaptive_kcal: number | null;
}

/** Days from `from` to `to` with intake and target. Also returns the weekly maintenance history (this week fresh). */
export async function daySummaries(from: string, to: string, opts: { carry?: boolean } = {}): Promise<{ days: DaySummary[]; history: History[]; weights: { date: string; kg: number }[]; now: string }> {
  const p = await getProfile();
  const now = today(timeZoneOf(p));
  const ws = await weighIns();
  // Without `carry` the targets leave out making up for other days: less work over a long time.
  const carryMode = opts.carry === false ? 'off' : (p?.carryMode ?? 'off');
  // The weekly average needs the days of the first week before `from` too, the next day a chain's days.
  const start = carryMode === 'week' ? weekStart(from) : carryMode === 'day' ? addDays(from, -CARRY_CHAIN_DAYS) : from;
  const intake = await intakeByDay(start, to);
  const marks = await getMarks(start, to);
  const canTarget = p !== null && missingFields(p, ws.length > 0).length === 0;
  const workouts = p ? await workoutsBetween(p, start, to, marks) : new Map<string, Workout>();
  const activities = p ? await activitiesBetween(p, start, to, now) : new Map<string, Activity[]>();
  const history = await all<History>('SELECT week_start, base_kcal, formula_kcal, adaptive_kcal FROM tdee_history ORDER BY week_start');
  if (canTarget) {
    const current = await currentMaintenance(p!, now, ws);
    const week = weekStart(now);
    const row = history.find((h) => h.week_start === week);
    const fresh = { week_start: week, base_kcal: current.base, formula_kcal: current.formulaBase, adaptive_kcal: current.status === 'ok' ? current.base : null };
    if (row) Object.assign(row, fresh);
    else history.push(fresh);
  }
  const byWeek = new Map(history.map((h) => [h.week_start, h]));

  // First every day's own target, then making up for other days on top (it needs the days before).
  // As in targetFor: a week before this one has its own stored maintenance (the formula without one); this week and
  // the weeks to come use this week's.
  const baseFor = (d: string) => {
    const h = weekStart(d) < weekStart(now) ? byWeek.get(weekStart(d)) : byWeek.get(weekStart(now));
    return h?.adaptive_kcal != null ? { kcal: h.base_kcal, source: 'adaptive' as const } : null;
  };
  const own = new Map<string, Target>();
  if (canTarget) {
    for (let d = start; d <= to; d = addDays(d, 1)) {
      const kg = weightOn(d, ws, p!.weightKg);
      if (kg) own.set(d, dailyTarget(bodyOf(p!, kg), settingsOf(p!), { base: baseFor(d), workout: workouts.get(d) ?? null, activities: activities.get(d), day: d }));
    }
  }
  const ownKcal = new Map([...own].map(([d, t]) => [d, t.kcal]));
  const eaten = eatenOf(intake, marks);
  const withCarry = canTarget ? kcalWithCarry(p!, ws, baseFor, workouts, activities) : null;

  const days: DaySummary[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) {
    const i = intake.get(d);
    const mark = marks.get(d);
    const w = workouts.get(d) ?? null;
    const kg = p ? weightOn(d, ws, p.weightKg) : null;
    const base = own.get(d) ?? null;
    let target: Target | null = base;
    if (base && carryMode !== 'off') {
      const carry = carryMode === 'week' ? carryFrom(d, now, ownKcal, eaten, p!.carryMaxKcal) : nextDayCarry(d, now, eaten, withCarry!, p!.carryMaxKcal);
      if (carry && carry.perDay !== 0) target = dailyTarget(bodyOf(p!, kg!), settingsOf(p!), { base: baseFor(d), workout: w, activities: activities.get(d), day: d, carry });
    }
    days.push({
      date: d,
      kcal: Math.round(i?.kcal ?? 0),
      proteinG: Math.round(i?.protein ?? 0),
      carbsG: Math.round(i?.carbs ?? 0),
      fatG: Math.round(i?.fat ?? 0),
      logged: Boolean(i?.n),
      complete: mark?.complete ?? false,
      targetKcal: target?.kcal ?? null,
      baseTargetKcal: base?.kcal ?? null,
      targetProteinG: target?.proteinG ?? null,
      maintenanceKcal: target?.burnKcal ?? null,
      weightKg: kg,
      isTrainingDay: Boolean(w),
    });
  }
  return { days, history, weights: ws, now };
}

/**
 * The energy balance over all days ever ticked as complete, today included once it is ticked, and next to the weigh-ins
 * whether you are losing or gaining. Added up from the days on every read, so correcting an old day is enough.
 */
export async function totalBalance(): Promise<BalanceResponse> {
  const p = await getProfile();
  const weights = await weighIns();
  const missing = missingFields(p, weights.length > 0).length > 0;
  const now = today(timeZoneOf(p));
  const first = await one<{ day: string | null }>(
    'SELECT min(m.day) AS day FROM day_marks m WHERE m.complete AND m.day <= $1 AND EXISTS (SELECT 1 FROM diary_entries e WHERE e.day = m.day)',
    [now],
  );
  if (missing || !first?.day) return { missing, total: null, line: [], periods: weightPeriods(now, weights, []), trainingUnknown: false };
  const { days } = await daySummaries(first.day, now, { carry: false });
  const counted = days.filter((d) => d.logged && d.complete && d.maintenanceKcal !== null).map((d) => ({ date: d.date, eatenKcal: d.kcal, burnKcal: d.maintenanceKcal! }));
  let running = 0;
  // Open Strength is down: its training and activities are missing from what was burned.
  const link = await linkedActivities(first.day, now).catch(() => NO_ACTIVITIES);
  return {
    missing,
    total: sumBalance(counted),
    line: counted.map((d) => ({ date: d.date, balanceKcal: d.eatenKcal - d.burnKcal, totalKcal: (running += d.eatenKcal - d.burnKcal) })),
    periods: weightPeriods(now, weights, counted),
    trainingUnknown: link.status === 'down',
  };
}

/** The last 14 days before today: how many are complete, and their average protein per kg and energy balance. */
export async function lastTwoWeeks(now: string): Promise<{ completeDays: number; proteinGPerKg: number | null; energyBalance: number | null }> {
  const { days } = await daySummaries(addDays(now, -14), addDays(now, -1));
  const complete = days.filter((d) => d.logged && d.complete && d.maintenanceKcal !== null);
  const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
  const protein = avg(complete.filter((d) => d.weightKg).map((d) => d.proteinG / d.weightKg!));
  const balance = avg(complete.map((d) => d.kcal - d.maintenanceKcal!));
  return {
    completeDays: complete.length,
    proteinGPerKg: protein === null ? null : Math.round(protein * 100) / 100,
    energyBalance: balance === null ? null : Math.round(balance),
  };
}

/** Intake against target per day and week, weight with its trend, the maintenance per week. */
export async function progress(numDays: number): Promise<ProgressResponse> {
  const p = await getProfile();
  const end = today(timeZoneOf(p));
  const from = addDays(end, -(numDays - 1));
  const { days: summaries, history, weights: ws, now } = await daySummaries(from, end);
  const days: ProgressResponse['days'] = summaries.map((d) => ({
    date: d.date,
    kcal: d.kcal,
    proteinG: d.proteinG,
    carbsG: d.carbsG,
    fatG: d.fatG,
    logged: d.logged,
    complete: d.complete,
    targetKcal: d.targetKcal,
    burnKcal: d.maintenanceKcal,
    isTrainingDay: d.isTrainingDay,
  }));

  const trend = ewma(ws);
  const weights = ws.map((w, i) => ({ date: w.date, weightKg: w.kg, trendKg: Math.round(trend[i] * 100) / 100 }));
  const trendOn = (day: string) => [...weights].reverse().find((w) => w.date <= day)?.trendKg ?? null;
  const nowTrend = trendOn(now);
  const weekAgo = trendOn(addDays(now, -7));
  const weeklyChangeKg = nowTrend !== null && weekAgo !== null && weights[0].date <= addDays(now, -7) ? Math.round((nowTrend - weekAgo) * 100) / 100 : null;

  // Weeks (Monday to Sunday) with their average intake and target over the complete logged days.
  const weekMap = new Map<string, { kcal: number[]; target: number[] }>();
  for (const d of days) {
    const key = weekStart(d.date);
    const w = weekMap.get(key) ?? { kcal: [], target: [] };
    if (d.logged && d.complete) {
      w.kcal.push(d.kcal);
      if (d.targetKcal !== null) w.target.push(d.targetKcal);
    }
    weekMap.set(key, w);
  }
  const avg = (xs: number[]) => (xs.length ? Math.round(xs.reduce((a, b) => a + b, 0) / xs.length) : null);
  const weeks = [...weekMap.entries()].map(([weekStartDay, w]) => ({ weekStart: weekStartDay, avgKcal: avg(w.kcal), avgTargetKcal: avg(w.target), loggedDays: w.kcal.length }));

  // Averages over the last 7 complete logged days before today.
  const recent = days.filter((d) => d.date < now && d.logged && d.complete).slice(-7);
  const averages = recent.length
    ? {
        days: recent.length,
        kcal: avg(recent.map((d) => d.kcal))!,
        proteinG: avg(recent.map((d) => d.proteinG))!,
        carbsG: avg(recent.map((d) => d.carbsG))!,
        fatG: avg(recent.map((d) => d.fatG))!,
      }
    : null;

  return {
    days,
    weights,
    weeklyChangeKg,
    weeks,
    averages,
    tdee: history.map((h) => ({ weekStart: h.week_start, baseKcal: h.base_kcal, formulaKcal: h.formula_kcal, adaptiveKcal: h.adaptive_kcal })),
  };
}
