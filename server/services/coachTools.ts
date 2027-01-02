// What the coach can look up: read-only views on everything you logged, for any period. The AI picks a tool and a
// period (services/ai.ts runs the loop); nothing here writes, and no number is worked out here that the app doesn't
// show too. Answers are compact text tables, so a long period stays affordable.
import { z } from 'zod';
import type { Profile } from '../../shared/types.ts';
import { all } from '../db.ts';
import { langOf, pick, type Lang } from '../i18n.ts';
import type { AiTool } from './ai.ts';
import { addDays, dayOf, daySchema, daysBetween, today } from './days.ts';
import { daySummaries, weekStart, type DaySummary } from './dayTargets.ts';
import { fastsBetween } from './fasting.ts';
import { getProfile, timeZoneOf } from './profile.ts';
import { listSavedMeals } from './savedMeals.ts';
import { activitiesByDay, linked, linkStatus, strengthWorkouts } from './strength.ts';
import { ewma } from './targets.ts';

/** More days than this are given per week instead of per day. */
const MAX_DAILY = 62;
/** Rows of food at most in one answer; the coach is told when there is more. */
const MAX_FOODS = 300;
/** Workouts, and other activities, at most in one answer: the latest. */
const MAX_TRAINING = 150;
const MAX_YEARS = 5;

const period = z
  .object({
    from: daySchema.describe('First day, YYYY-MM-DD'),
    to: daySchema.describe('Last day (included), YYYY-MM-DD'),
  })
  .strict();
type Period = z.infer<typeof period>;

function checked<T extends Period>(p: T): T {
  if (p.to < p.from) throw new ToolInputError('"to" is before "from".');
  if (daysBetween(p.from, p.to) > MAX_YEARS * 366) throw new ToolInputError(`At most ${MAX_YEARS} years at a time.`);
  return p;
}

/** A mistake in what the AI asked for; the message goes back to it, so it can ask again. */
export class ToolInputError extends Error {}

const n = (v: number | null | undefined, digits = 0) => (v === null || v === undefined ? '' : String(Math.round(v * 10 ** digits) / 10 ** digits));
/** One field of a table: a name can't break the row. */
const cell = (s: string) => s.replace(/[|\s]+/g, ' ').trim().slice(0, 100);
const table = (head: string[], rows: string[][]) => [head.join(' | '), ...rows.map((r) => r.join(' | '))].join('\n');
const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);

async function context(): Promise<{ profile: Profile | null; lang: Lang; now: string; zone: string }> {
  const profile = await getProfile();
  const zone = timeZoneOf(profile);
  return { profile, lang: langOf(profile), now: today(zone), zone };
}

async function days(p: Period): Promise<string> {
  const { now } = await context();
  const first = await all<{ day: string | null }>('SELECT min(day) AS day FROM diary_entries');
  const start = first[0]?.day ?? null;
  // Before the first entry there is nothing to tell; days ahead aren't eaten yet.
  const from = start && p.from < start ? start : p.from;
  const to = p.to > now ? now : p.to;
  if (!start || to < from) return 'Nothing logged in this period.';
  const list = (await daySummaries(from, to)).days;
  if (list.length <= MAX_DAILY) {
    const logged = list.filter((d) => d.logged);
    if (!logged.length) return 'Nothing logged in this period.';
    return `One row per logged day. "complete": the user ticked that everything was logged; other days may miss food.\n${table(
      ['day', 'kcal eaten', 'protein g', 'carbs g', 'fat g', 'target kcal', 'burned kcal', 'training', 'complete'],
      logged.map((d) => [d.date, n(d.kcal), n(d.proteinG), n(d.carbsG), n(d.fatG), n(d.targetKcal), n(d.maintenanceKcal), d.isTrainingDay ? 'yes' : 'no', d.complete ? 'yes' : 'no']),
    )}`;
  }
  const weeks = new Map<string, DaySummary[]>();
  for (const d of list) weeks.set(weekStart(d.date), [...(weeks.get(weekStart(d.date)) ?? []), d]);
  const rows: string[][] = [];
  for (const [week, ds] of weeks) {
    const done = ds.filter((d) => d.logged && d.complete);
    if (!ds.some((d) => d.logged)) continue;
    const of = (f: (d: DaySummary) => number | null) => n(avg(done.map(f).filter((v): v is number => v !== null)));
    rows.push([week, String(ds.filter((d) => d.logged).length), String(done.length), of((d) => d.kcal), of((d) => d.proteinG), of((d) => d.carbsG), of((d) => d.fatG), of((d) => d.targetKcal), of((d) => d.maintenanceKcal)]);
  }
  if (!rows.length) return 'Nothing logged in this period.';
  return `Longer than ${MAX_DAILY} days, so per week (Monday): averages a day over the complete days only.\n${table(
    ['week of', 'days logged', 'complete days', 'kcal eaten', 'protein g', 'carbs g', 'fat g', 'target kcal', 'burned kcal'],
    rows,
  )}`;
}

const foodPeriod = period.extend({ search: z.string().trim().max(60).optional().describe('Only foods with this text in their name or brand') });

/** Names are stored in both languages, so a search covers both. */
const SEARCH = `($3 = '' OR position(lower($3) IN lower(e.name || ' ' || e.brand)) > 0)`;

async function foods(p: z.infer<typeof foodPeriod>): Promise<string> {
  const { lang } = await context();
  const rows = await all<any>(
    `SELECT e.*, m.name AS meal FROM diary_entries e JOIN meals m ON m.id = e.meal_id
     WHERE e.day BETWEEN $1 AND $2 AND ${SEARCH} ORDER BY e.day, m.position, e.created_at, e.id LIMIT $4`,
    [p.from, p.to, p.search ?? '', MAX_FOODS + 1],
  );
  if (!rows.length) return 'Nothing logged that matches.';
  const more = rows.length > MAX_FOODS;
  const shown = rows.slice(0, MAX_FOODS);
  const note = more ? `Only the first ${MAX_FOODS} rows, up to ${shown.at(-1).day}; ask for a shorter period for the rest, or use most_eaten_foods.\n` : '';
  return `${note}${table(
    ['day', 'meal', 'food', 'amount', 'kcal', 'protein g', 'carbs g', 'sugars g', 'fat g', 'sat. fat g', 'fibre g', 'salt g', 'note'],
    shown.map((r) => [
      r.day,
      cell(pick(r.meal, lang)),
      cell([pick(r.name, lang), r.brand].filter(Boolean).join(', ')),
      r.unit === 'kcal' ? '' : r.unit === 'serving' ? cell(`${n(r.amount, 2)} x ${r.serving_label ?? 'serving'} (${n(r.quantity)} g/ml)`) : `${n(r.amount)} ${r.unit}`,
      n(r.kcal),
      n(r.protein, 1),
      n(r.carbs, 1),
      n(r.sugars, 1),
      n(r.fat, 1),
      n(r.sat_fat, 1),
      n(r.fibre, 1),
      n(r.salt, 2),
      r.ai_estimate ? 'estimated by AI' : '',
    ]),
  )}`;
}

const SORTS = { kcal: 'sum(e.kcal)', times: 'count(*)', protein: 'sum(e.protein)', carbs: 'sum(e.carbs)', sugars: 'sum(e.sugars)', fat: 'sum(e.fat)', fibre: 'sum(e.fibre)', salt: 'sum(e.salt)' } as const;
const topPeriod = foodPeriod.extend({
  sort: z.enum(Object.keys(SORTS) as [keyof typeof SORTS, ...(keyof typeof SORTS)[]]).optional().describe('What to rank by; kcal by default'),
});

async function topFoods(p: z.infer<typeof topPeriod>): Promise<string> {
  const { lang } = await context();
  const rows = await all<any>(
    `SELECT e.name, e.brand, count(*)::int AS times, count(DISTINCT e.day)::int AS days, sum(e.kcal) AS kcal, sum(e.protein) AS protein, sum(e.carbs) AS carbs,
       sum(e.sugars) AS sugars, sum(e.fat) AS fat, sum(e.fibre) AS fibre, sum(e.salt) AS salt
     FROM diary_entries e WHERE e.day BETWEEN $1 AND $2 AND ${SEARCH}
     GROUP BY e.name, e.brand ORDER BY ${SORTS[p.sort ?? 'kcal']} DESC NULLS LAST, e.name LIMIT 40`,
    [p.from, p.to, p.search ?? ''],
  );
  if (!rows.length) return 'Nothing logged that matches.';
  return `The top 40 at most, each added up over the period.\n${table(
    ['food', 'times', 'days', 'kcal', 'protein g', 'carbs g', 'sugars g', 'fat g', 'fibre g', 'salt g'],
    rows.map((r) => [cell([pick(r.name, lang), r.brand].filter(Boolean).join(', ')), String(r.times), String(r.days), n(r.kcal), n(r.protein), n(r.carbs), n(r.sugars), n(r.fat), n(r.fibre), n(r.salt, 1)]),
  )}`;
}

async function weight(p: Period): Promise<string> {
  const weights = await all<{ date: string; kg: number }>('SELECT measured_on AS date, weight_kg AS kg FROM body_weights ORDER BY measured_on');
  const trend = ewma(weights);
  let rows = weights.map((w, i) => ({ ...w, trend: trend[i] })).filter((w) => w.date >= p.from && w.date <= p.to);
  if (!rows.length) return 'No weigh-ins in this period.';
  let note = '';
  if (rows.length > 100) {
    // The last weigh-in of each week.
    rows = [...new Map(rows.map((w) => [weekStart(w.date), w])).values()];
    note = 'Many weigh-ins, so the last one of each week.\n';
  }
  return `${note}${table(['day', 'weight kg', 'trend kg'], rows.map((w) => [w.date, n(w.kg, 1), n(w.trend, 2)]))}`;
}

async function fasting(p: Period): Promise<string> {
  const { zone } = await context();
  const list = (await fastsBetween(new Date(`${addDays(p.from, -1)}T00:00:00Z`), new Date(`${addDays(p.to, 2)}T00:00:00Z`))).filter((f) => dayOf(f.startedAt, zone) >= p.from && dayOf(f.startedAt, zone) <= p.to);
  if (!list.length) return 'No fasts in this period.';
  const at = (iso: string) => new Intl.DateTimeFormat('sv-SE', { timeZone: zone, dateStyle: 'short', timeStyle: 'short' }).format(new Date(iso));
  return table(
    ['start', 'end', 'hours', 'goal hours', 'goal reached'],
    list.map((f) => [at(f.startedAt), f.endedAt ? at(f.endedAt) : 'still going', n(f.hours, 1), n(f.goalHours), f.reached ? 'yes' : 'no']),
  );
}

async function training(p: Period): Promise<string> {
  const marks = await all<{ day: string; training: boolean }>('SELECT day, training FROM day_marks WHERE training IS NOT NULL AND day BETWEEN $1 AND $2 ORDER BY day', [p.from, p.to]);
  const own = marks.length ? `Marked by the user: ${marks.map((m) => `${m.day} ${m.training ? 'training' : 'no training'}`).join(', ')}.` : 'No days marked by the user.';
  if (!linked()) return `${own}\nOpen Strength is not linked, so there are no workouts.`;
  const workouts = await strengthWorkouts(p.from, p.to);
  const other = await activitiesByDay(p.from, p.to);
  if (other.status === 'down' || (!workouts.length && (await linkStatus(p.to)) === 'unreachable')) return `${own}\nOpen Strength is not reachable right now, so its workouts are unknown.`;
  const activities = [...other.days].flatMap(([day, list]) => list.map((a) => [day, cell(a.name), n(a.minutes), n(a.met, 1)]));
  const latest = (total: number) => (total > MAX_TRAINING ? `, the latest ${MAX_TRAINING} of ${total}` : '');
  return [
    own,
    workouts.length
      ? `Strength workouts (Open Strength${latest(workouts.length)}):\n${table(['day', 'workout', 'minutes', 'sets', 'volume kg', 'deload'], [...workouts].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0)).slice(-MAX_TRAINING).map((w) => [w.date, cell(w.dayName), n(w.durationMinutes), n(w.totalSets), n(w.volumeKg), w.isDeload ? 'yes' : 'no']))}`
      : 'No strength workouts in this period.',
    activities.length ? `Other activities (Open Strength${latest(activities.length)}):\n${table(['day', 'activity', 'minutes', 'MET'], activities.sort((a, b) => a[0].localeCompare(b[0])).slice(-MAX_TRAINING))}` : 'No other activities in this period.',
    'Exercises, walks and steps stay in Open Strength and are not known here.',
  ].join('\n');
}

async function recipes(): Promise<string> {
  const { lang } = await context();
  const rows = await all<any>(
    `SELECT p.id, p.name_en, p.name_nl, p.recipe_portions, p.kcal, p.protein, p.carbs, p.fat,
       (SELECT string_agg(round(i.quantity::numeric) || ' g/ml ' || coalesce(nullif(${lang === 'nl' ? 'x.name_nl' : 'x.name_en'}, ''), x.name_en, x.name_nl), ', ' ORDER BY i.position)
          FROM recipe_ingredients i JOIN products x ON x.id = i.product_id WHERE i.recipe_id = p.id) AS ingredients
     FROM products p WHERE p.source = 'recipe' ORDER BY p.id DESC LIMIT 60`,
  );
  const saved = await listSavedMeals(lang);
  const out: string[] = [];
  if (rows.length)
    out.push(
      `Recipes (values per 100 g):\n${table(
        ['recipe', 'portions', 'kcal', 'protein g', 'carbs g', 'fat g', 'ingredients'],
        rows.map((r) => [cell((lang === 'nl' ? r.name_nl || r.name_en : r.name_en || r.name_nl) ?? ''), n(r.recipe_portions, 1), n(r.kcal), n(r.protein, 1), n(r.carbs, 1), n(r.fat, 1), (r.ingredients ?? '').replace(/[|\s]+/g, ' ').slice(0, 400)]),
      )}`,
    );
  if (saved.length)
    out.push(
      `Saved meals (values for the whole meal):\n${table(
        ['meal', 'kcal', 'protein g', 'foods'],
        saved.slice(0, 60).map((m) => [cell(m.name), n(m.totals.kcal), n(m.totals.protein), m.items.map((i) => cell(i.name)).join(', ').slice(0, 400)]),
      )}`,
    );
  return out.join('\n\n') || 'No recipes or saved meals.';
}

/** A tool that checks what the AI sent before it runs. */
function tool<S extends z.ZodType>(name: string, description: string, schema: S, run: (input: z.infer<S>) => Promise<string>): AiTool {
  const { $schema: _, ...inputSchema } = z.toJSONSchema(schema, { io: 'input' }) as Record<string, unknown>;
  return {
    name,
    description,
    inputSchema,
    async run(raw) {
      const parsed = schema.safeParse(raw);
      if (!parsed.success) return { text: `Invalid input: ${parsed.error.issues.map((i) => `${i.path.join('.') || 'input'}: ${i.message}`).join('; ')}`, isError: true };
      try {
        return { text: await run(parsed.data), isError: false };
      } catch (err) {
        if (err instanceof ToolInputError) return { text: err.message, isError: true };
        // What went wrong inside stays on the server.
        console.error(`[coach] ${name} failed:`, err);
        return { text: 'This could not be looked up.', isError: true };
      }
    },
  };
}

const nothing = z.object({}).strict();

/** The order and texts are fixed, so the provider can cache them. */
export const coachTools: AiTool[] = [
  tool('get_days', `Totals per day: eaten, macros, target, burned, training. Periods over ${MAX_DAILY} days come as weekly averages. Use it for how a period went.`, period, async (p) => days(checked(p))),
  tool('get_food_log', `Every food logged, per day and meal, with its nutrients. At most ${MAX_FOODS} rows: a few weeks at a time. Use it for what was eaten on certain days or in a meal.`, foodPeriod, async (p) => foods(checked(p))),
  tool('most_eaten_foods', 'Foods added up over a period, ranked by energy, how often, or a nutrient. Use it for habits and for where calories, protein, sugar or salt come from.', topPeriod, async (p) => topFoods(checked(p))),
  tool('get_weight', 'Weigh-ins with the smoothed trend.', period, async (p) => weight(checked(p))),
  tool('get_fasts', 'Fasts with start, end, length and goal.', period, async (p) => fasting(checked(p))),
  tool('get_training', 'Strength workouts and other activities (from Open Strength when linked), and days marked as training day.', period, async (p) => training(checked(p))),
  tool('get_recipes', 'The user’s own recipes with ingredients, and their saved meals.', nothing, recipes),
];
