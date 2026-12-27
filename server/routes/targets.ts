import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { deleteBodyWeight, importBodyWeights, listBodyWeights, logBodyWeight } from '../services/bodyWeight.ts';
import { progress, setMark, targetFor, totalBalance } from '../services/dayTargets.ts';
import { changeFast, deleteFast, endFast, getFasting, startFast } from '../services/fasting.ts';
import { daySchema, today } from '../services/days.ts';
import { getProfile, profileSchema, timeZoneOf } from '../services/profile.ts';
import { weekReport } from '../services/weekReport.ts';
import { langOf } from '../i18n.ts';

/** Targets, day marks, body weight and progress. */
export async function targetRoutes(app: FastifyInstance) {
  app.get('/api/targets/:day', async (req) => {
    const { day } = z.object({ day: z.string() }).parse(req.params);
    return targetFor(day);
  });

  // What today's target would be with the profile page's settings, before they are saved. Nothing is stored.
  app.post('/api/targets/what-if', async (req) => {
    const profile = profileSchema.parse(req.body);
    const saved = await getProfile();
    return targetFor(today(timeZoneOf(saved ?? profile)), {}, { profile });
  });

  // "Training today" (also before the workout), "not a training day", and "I logged everything this day".
  app.put('/api/days/:day/mark', async (req) => {
    const { day } = z.object({ day: z.string() }).parse(req.params);
    await setMark(day, req.body);
    return targetFor(day);
  });

  app.get('/api/body-weights', async () => ({ entries: await listBodyWeights() }));
  app.post('/api/body-weights', async (req) => ({ entries: await logBodyWeight(req.body) }));
  // A weight history from another app, parsed in the PWA (shared/weighInImport.ts) and checked here.
  app.post('/api/body-weights/import', { bodyLimit: 2 * 1024 * 1024 }, async (req) => importBodyWeights(req.body));
  app.delete('/api/body-weights/:id', async (req) => {
    const { id } = z.object({ id: z.coerce.number().int() }).parse(req.params);
    return { entries: await deleteBodyWeight(id) };
  });

  // Fasting: one fast runs at a time; a start or end can be set back up to 72 hours, an end planned up to 72 hours ahead.
  app.get('/api/fasting', async () => getFasting());
  app.post('/api/fasting/start', async (req) => startFast(req.body));
  app.put('/api/fasting/current', async (req) => changeFast(req.body));
  app.post('/api/fasting/end', async (req) => endFast(req.body));
  app.delete('/api/fasting/:id', async (req) => {
    const { id } = z.object({ id: z.coerce.number().int().positive() }).parse(req.params);
    return deleteFast(id);
  });

  // The week that holds `day` (Monday to Sunday); without it, last week.
  app.get('/api/week-report', async (req) => {
    const { day } = z.object({ day: daySchema.optional() }).parse(req.query);
    return weekReport(day, langOf(await getProfile()));
  });

  // Eaten against burned over all days ticked as complete.
  app.get('/api/balance', async () => totalBalance());

  app.get('/api/progress', async (req) => {
    const { days } = z.object({ days: z.coerce.number().int().min(7).max(366).default(56) }).parse(req.query);
    return progress(days);
  });
}
