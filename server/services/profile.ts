import { z } from 'zod';
import type { Profile } from '../../shared/types.ts';
import { config, validTimeZone } from '../config.ts';
import { nowIso, one, run } from '../db.ts';
import type { ProfileLimits } from '../../shared/types.ts';
import { BELOW_BMR_RANGE, CARRY_KCAL_RANGE, DEFAULT_BELOW_BMR_KCAL, DEFAULT_CARRY_KCAL, DEFAULT_MET, DEFAULT_NEAT, MAX_RATE, MAX_SHIFT_KCAL, OWN_TARGET_RANGE } from './targets.ts';

/**
 * The range of every number in the profile. The schema below checks against it, and GET /api/profile sends it along,
 * so the profile page shows the same limits without a copy of them.
 */
export const PROFILE_LIMITS: ProfileLimits = {
  age: { min: 12, max: 100 },
  heightCm: { min: 100, max: 250 },
  weightKg: { min: 30, max: 300 },
  neat: { min: 1.1, max: 2 },
  ratePctPerWeek: { min: 0, max: Math.max(MAX_RATE.cut, MAX_RATE.bulk) },
  ratePctPerWeekByPhase: { cut: MAX_RATE.cut, maintain: MAX_RATE.maintain, bulk: MAX_RATE.bulk },
  proteinGPerKg: { min: 0.8, max: 3 },
  macroPct: { min: 0, max: 100 },
  metStrength: { min: 2, max: 10 },
  trainingMinutes: { min: 10, max: 180 },
  workoutEnergyShare: { min: 0, max: 100 },
  kcalOverride: OWN_TARGET_RANGE,
  maxBelowBmrKcal: BELOW_BMR_RANGE,
  carryMaxKcal: CARRY_KCAL_RANGE,
  fastingGoalHours: { min: 1, max: 72 },
  shiftKcal: { min: 0, max: MAX_SHIFT_KCAL },
};
const L = PROFILE_LIMITS;

const clockTime = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);

const macroPct = z.number().int().min(L.macroPct.min).max(L.macroPct.max);

const fields = z.object({
  name: z.string().trim().max(60).default(''),
  language: z.enum(['en', 'nl']).default('en'),
  timeZone: z
    .string()
    .trim()
    .max(64)
    .default('')
    .refine((tz) => tz === '' || validTimeZone(tz) !== undefined, 'unknown time zone'),
  sex: z.enum(['male', 'female']).nullable().default(null),
  age: z.number().int().min(L.age.min).max(L.age.max).nullable().default(null),
  heightCm: z.number().min(L.heightCm.min).max(L.heightCm.max).nullable().default(null),
  weightKg: z.number().min(L.weightKg.min).max(L.weightKg.max).nullable().default(null),
  neat: z.number().min(L.neat.min).max(L.neat.max).default(DEFAULT_NEAT),
  phase: z.enum(['cut', 'maintain', 'bulk']).default('maintain'),
  ratePctPerWeek: z.number().min(L.ratePctPerWeek.min).max(L.ratePctPerWeek.max).default(0.5),
  proteinGPerKg: z.number().min(L.proteinGPerKg.min).max(L.proteinGPerKg.max).nullable().default(null),
  /** An own split of the day's energy in %, instead of protein per kg; null is off. */
  macroSplit: z
    .object({ protein: macroPct, carbs: macroPct, fat: macroPct })
    .nullable()
    .default(null)
    .refine((m) => !m || m.protein + m.carbs + m.fat === 100, 'macros must add up to 100 %'),
  carbCycling: z.boolean().default(true),
  metStrength: z.number().min(L.metStrength.min).max(L.metStrength.max).default(DEFAULT_MET),
  trainingMinutes: z.number().int().min(L.trainingMinutes.min).max(L.trainingMinutes.max).default(60),
  /** How much of the workout energy counts, in %. */
  workoutEnergyShare: z.number().int().min(L.workoutEnergyShare.min).max(L.workoutEnergyShare.max).default(100),
  /** Cycling, running and other activities logged in Open Strength add their energy to that day's target. */
  countActivities: z.boolean().default(true),
  /** The page the app opens on. */
  startPage: z.enum(['diary', 'today']).default('diary'),
  /** Push reminders at a time of day (HH:MM in the profile's time zone); null is off. */
  reminders: z
    .object({
      meals: z.array(z.object({ mealId: z.number().int().positive(), time: clockTime })).max(10).default([]),
      weighIn: clockTime.nullable().default(null),
      summary: clockTime.nullable().default(null),
    })
    .default({ meals: [], weighIn: null, summary: null }),
  /** Your own rest-day target in kcal; null: worked out from your profile. */
  kcalOverride: z.number().int().min(L.kcalOverride.min).max(L.kcalOverride.max).nullable().default(null),
  /** How far below the resting energy (BMR) the target may go, in kcal; 0: never below it. */
  maxBelowBmrKcal: z.number().int().min(L.maxBelowBmrKcal.min).max(L.maxBelowBmrKcal.max).default(DEFAULT_BELOW_BMR_KCAL),
  /**
   * Making up for eating more or less on a day: `day` on the next day, `week` on the days left in the week (the
   * weekly average), `off` not at all. At most `carryMaxKcal` a day either way.
   */
  carryMode: z.enum(['off', 'day', 'week']).default('off'),
  carryMaxKcal: z.number().int().min(L.carryMaxKcal.min).max(L.carryMaxKcal.max).default(DEFAULT_CARRY_KCAL),
  fasting: z.boolean().default(false),
  fastingGoalHours: z.number().int().min(L.fastingGoalHours.min).max(L.fastingGoalHours.max).default(16),
  /** Suggest what you usually eat in a meal (from your own diary). */
  suggestions: z.boolean().default(true),
  /** Higher days (1 = Monday … 7 = Sunday) with their extra energy; the other days give it back. */
  shiftDays: z
    .array(z.number().int().min(1).max(7))
    .max(6)
    .default([])
    .refine((d) => new Set(d).size === d.length, 'each day once'),
  shiftKcal: z.number().int().min(L.shiftKcal.min).max(L.shiftKcal.max).default(0),
  /** The day's target per meal, in % (adding up to 100), or none. */
  mealShares: z
    .array(z.object({ mealId: z.number().int().positive(), pct: z.number().int().min(0).max(100) }))
    .max(10)
    .default([])
    .refine((m) => m.every((x) => x.pct === 0) || m.reduce((sum, x) => sum + x.pct, 0) === 100, 'meal shares must add up to 100 %'),
});

// Every field has a default, so profiles saved by older versions keep parsing when fields are added. A profile from
// before `carryMode` had `weekAverage: true` for the weekly average (with 300 kcal a day at most).
export const profileSchema = z.preprocess((raw) => {
  if (!raw || typeof raw !== 'object' || 'carryMode' in raw || (raw as { weekAverage?: unknown }).weekAverage !== true) return raw;
  return { carryMaxKcal: 300, ...raw, carryMode: 'week' };
}, fields);

export async function getProfile(): Promise<Profile | null> {
  const row = await one<{ data: unknown; updated_at: string }>('SELECT data, updated_at FROM profile WHERE id = 1');
  if (!row) return null;
  const parsed = profileSchema.safeParse(row.data);
  if (!parsed.success) return null;
  return { ...parsed.data, updatedAt: row.updated_at };
}

export async function saveProfile(input: unknown): Promise<Profile> {
  const data = profileSchema.parse(input);
  const ts = nowIso();
  await run(
    'INSERT INTO profile (id, data, updated_at) VALUES (1, $1, $2) ON CONFLICT (id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at',
    [JSON.stringify(data), ts],
  );
  return { ...data, updatedAt: ts };
}

/** The time zone that decides what "a day" is: the profile's, else the server default. */
export function timeZoneOf(profile: Pick<Profile, 'timeZone'> | null | undefined): string {
  return validTimeZone(profile?.timeZone || undefined) ?? config.timeZone;
}
