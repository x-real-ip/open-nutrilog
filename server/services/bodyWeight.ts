// Body weight over time, one entry per day. The latest entry is the profile's weight, so targets always use your
// current weight; editing the weight in the profile also logs it for today.
//
// When linked with Open Strength, this app owns body weight: every weigh-in is also sent there (queued while it is
// down). Weigh-ins Open Strength sends here arrive through applyBodyWeight and are not sent back.
import { z } from 'zod';
import type { BodyWeightEntry, Profile } from '../../shared/types.ts';
import { all, getPool, nowIso, one, run, type Queryable } from '../db.ts';
import { UserError } from '../i18n.ts';
import { daySchema, today } from './days.ts';
import { getProfile, saveProfile, timeZoneOf } from './profile.ts';
import { sendWeight } from './strength.ts';

export const weighInSchema = z
  .object({ weightKg: z.number().min(30).max(300), date: daySchema.optional() })
  .strict();

export async function listBodyWeights(db: Queryable = getPool()): Promise<BodyWeightEntry[]> {
  return all<BodyWeightEntry>('SELECT id, measured_on AS "date", weight_kg AS "weightKg" FROM body_weights ORDER BY measured_on', [], db);
}

/** Record a weight for a day (replacing that day's entry) without touching the profile. */
export async function recordBodyWeight(weightKg: number, date: string, db: Queryable = getPool()): Promise<void> {
  await run(
    `INSERT INTO body_weights (measured_on, weight_kg, created_at) VALUES ($1, $2, $3)
     ON CONFLICT (measured_on) DO UPDATE SET weight_kg = excluded.weight_kg, created_at = excluded.created_at`,
    [date, Math.round(weightKg * 10) / 10, nowIso()],
    db,
  );
}

/** The profile follows the most recent entry. */
export async function syncProfile(): Promise<void> {
  const latest = await one<{ weight_kg: number }>('SELECT weight_kg FROM body_weights ORDER BY measured_on DESC LIMIT 1');
  const profile = await getProfile();
  if (latest && profile && profile.weightKg !== latest.weight_kg) await saveProfile({ ...profile, weightKg: latest.weight_kg });
}

export async function logBodyWeight(raw: unknown): Promise<BodyWeightEntry[]> {
  const { weightKg, date } = weighInSchema.parse(raw);
  const now = today(timeZoneOf(await getProfile()));
  if (date && date > now) throw new UserError(400, 'A weigh-in can’t be in the future.', 'Een weging kan niet in de toekomst liggen.');
  const day = date ?? now;
  await recordBodyWeight(weightKg, day);
  await syncProfile();
  await sendWeight(day, Math.round(weightKg * 10) / 10);
  return listBodyWeights();
}

export async function deleteBodyWeight(id: number): Promise<BodyWeightEntry[]> {
  const row = await one<{ day: string }>('SELECT measured_on AS day FROM body_weights WHERE id = $1', [id]);
  await run('DELETE FROM body_weights WHERE id = $1', [id]);
  await syncProfile();
  if (row) await sendWeight(row.day, null);
  return listBodyWeights();
}

/** Editing the weight in the profile also counts as today's weigh-in. */
export async function noteProfileWeight(before: Profile | null, after: Profile): Promise<void> {
  if (after.weightKg !== null && (!before || before.weightKg !== after.weightKg)) {
    const day = today(timeZoneOf(after));
    await recordBodyWeight(after.weightKg, day);
    await sendWeight(day, Math.round(after.weightKg * 10) / 10);
  }
}

/** A weigh-in from Open Strength (or its removal): stored here, never sent back. */
export async function applyBodyWeight(day: string, weightKg: number | null): Promise<void> {
  if (weightKg === null) await run('DELETE FROM body_weights WHERE measured_on = $1', [day]);
  else await recordBodyWeight(weightKg, day);
  await syncProfile();
}

export const importSchema = z
  .object({
    entries: z.array(z.object({ date: daySchema, weightKg: z.number().min(30).max(300) }).strict()).min(1).max(10_000),
    /** Replace days that already have a weigh-in; else those are kept. */
    overwrite: z.boolean().default(false),
  })
  .strict();

/**
 * Many weigh-ins at once, e.g. a history from another app. Days in the future are refused; days that already have one
 * are kept unless `overwrite`. Each one goes to Open Strength like any weigh-in.
 */
export async function importBodyWeights(raw: unknown): Promise<{ added: number; updated: number; skipped: number; entries: BodyWeightEntry[] }> {
  const { entries, overwrite } = importSchema.parse(raw);
  const now = today(timeZoneOf(await getProfile()));
  if (entries.some((e) => e.date > now)) throw new UserError(400, 'A weigh-in can’t be in the future.', 'Een weging kan niet in de toekomst liggen.');
  const existing = new Set((await all<{ day: string }>('SELECT measured_on AS day FROM body_weights')).map((r) => r.day));
  let added = 0;
  let updated = 0;
  let skipped = 0;
  const seen = new Set<string>();
  for (const e of entries) {
    if (seen.has(e.date)) continue;
    seen.add(e.date);
    if (existing.has(e.date) && !overwrite) {
      skipped++;
      continue;
    }
    await recordBodyWeight(e.weightKg, e.date);
    if (existing.has(e.date)) updated++;
    else added++;
    await sendWeight(e.date, Math.round(e.weightKg * 10) / 10);
  }
  await syncProfile();
  return { added, updated, skipped, entries: await listBodyWeights() };
}
