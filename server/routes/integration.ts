import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { all } from '../db.ts';
import { currentMaintenance, daySummaries, lastTwoWeeks, missingFields, setActivitySource, setWorkoutSource } from '../services/dayTargets.ts';
import { daySchema, daysBetween, today } from '../services/days.ts';
import { getProfile, timeZoneOf } from '../services/profile.ts';
import { answerPaceAdvice, currentPaceAdvice } from '../services/paceAdvice.ts';
import { activitiesByDay, linked, linkStatus, outboxSize, strengthWorkouts, workoutsByDay } from '../services/strength.ts';
import { proteinPerKg } from '../services/targets.ts';

const range = z
  .object({ from: daySchema, to: daySchema })
  .refine((r) => r.from <= r.to && daysBetween(r.from, r.to) <= 366, 'at most a year, from before to');

// Workouts from Open Strength make training days (when linked; otherwise no workouts, never an error).
setWorkoutSource(async (from, to) => (linked() ? workoutsByDay(from, to) : new Map()));
// Its other activities (cycling, running) add their energy to the day they happen on.
setActivitySource(activitiesByDay);

/**
 * The versioned API for Open Strength (/api/integration/v1/*): a bearer token only, checked in authHook (404 when no
 * token is configured). Read only: Open Strength never writes here. Plus /api/linked/strength, which the PWA calls after
 * the page has rendered.
 */
export async function integrationRoutes(app: FastifyInstance) {
  // Intake and target per day, in this app's time zone.
  app.get('/api/integration/v1/days', async (req) => {
    const { from, to } = range.parse(req.query);
    const { days } = await daySummaries(from, to);
    return days.map((d) => ({
      date: d.date,
      kcal: d.kcal,
      proteinG: d.proteinG,
      carbsG: d.carbsG,
      fatG: d.fatG,
      targetKcal: d.targetKcal,
      targetProteinG: d.targetProteinG,
      isTrainingDay: d.isTrainingDay,
      complete: d.logged && d.complete,
    }));
  });

  // The nutrition phase and the last 14 complete days (today left out: it isn't finished). null without a profile.
  app.get('/api/integration/v1/phase', async () => {
    const p = await getProfile();
    const weights = await all('SELECT 1 FROM body_weights LIMIT 1');
    if (!p || missingFields(p, weights.length > 0).length) return null;
    const now = today(timeZoneOf(p));
    const maintenance = await currentMaintenance(p, now);
    // An own split has no protein per kg of its own: it follows from today's target.
    const current = (await daySummaries(now, now)).days[0];
    const splitPerKg = p.macroSplit && current?.targetProteinG != null && current.weightKg ? Math.round((current.targetProteinG / current.weightKg) * 100) / 100 : null;
    const recent = await lastTwoWeeks(now);
    return {
      phase: p.phase,
      ratePctPerWeek: p.phase === 'maintain' ? 0 : p.ratePctPerWeek,
      estimatedTdee: maintenance.base,
      proteinGPerKg: splitPerKg ?? proteinPerKg(p),
      avgProteinGPerKg14d: recent.proteinGPerKg,
      avgEnergyBalance14d: recent.energyBalance,
      loggedDays14d: recent.completeDays,
    };
  });

  app.get('/api/integration/v1/body-weights', async (req) => {
    const { from, to } = range.parse(req.query);
    return all('SELECT measured_on AS "date", weight_kg AS "weightKg" FROM body_weights WHERE measured_on BETWEEN $1 AND $2 ORDER BY measured_on', [from, to]);
  });

  // The pace advice is applied (by saving the profile) or put off: either way it stays quiet for a while.
  app.post('/api/pace-advice/answered', async () => {
    await answerPaceAdvice();
    return { ok: true };
  });

  // For the PWA: the link's status, today's workouts and the pace advice. Loaded after the page.
  app.get('/api/linked/strength', async () => {
    const now = today(timeZoneOf(await getProfile()));
    const status = await linkStatus(now);
    return {
      status,
      todayWorkouts: status === 'ok' ? await strengthWorkouts(now, now) : [],
      pendingWeights: status === 'off' ? 0 : await outboxSize(),
      paceAdvice: status === 'ok' ? await currentPaceAdvice() : null,
    };
  });
}
