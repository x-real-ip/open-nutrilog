// Meals of a day: breakfast, lunch, dinner and snacks by default; you can rename, hide, add and delete them.
// Default names are stored in both languages; a name you type is stored as you typed it.
import { z } from 'zod';
import type { Meal } from '../../shared/types.ts';
import { all, one, run, tx, type Queryable, getPool } from '../db.ts';
import { encode, loc, pick, UserError, type Lang } from '../i18n.ts';

export const DEFAULT_MEALS = [loc('Breakfast', 'Ontbijt'), loc('Lunch', 'Lunch'), loc('Dinner', 'Avondeten'), loc('Snacks', 'Tussendoortjes')];

export async function listMeals(lang: Lang, db: Queryable = getPool()): Promise<Meal[]> {
  const rows = await all<{ id: number; name: string; position: number; hidden: boolean }>('SELECT * FROM meals ORDER BY position, id', [], db);
  return rows.map((r) => ({ id: r.id, name: pick(r.name, lang), position: r.position, hidden: r.hidden }));
}

/** After an import without meals (or an empty one) the day needs its meals back. */
export async function ensureMeals(db: Queryable = getPool()): Promise<void> {
  const n = (await one<{ n: number }>('SELECT count(*)::int AS n FROM meals', [], db))!.n;
  if (n > 0) return;
  for (const [i, name] of DEFAULT_MEALS.entries()) {
    await run('INSERT INTO meals (id, name, position) VALUES ($1, $2, $3)', [i + 1, encode(name), i + 1], db);
  }
  await run(`SELECT setval(pg_get_serial_sequence('meals', 'id'), (SELECT max(id) FROM meals))`, [], db);
}

const mealInput = z.object({ name: z.string().trim().min(1).max(40), hidden: z.boolean().default(false) }).strict();

export async function addMeal(raw: unknown, lang: Lang): Promise<Meal[]> {
  const { name } = mealInput.parse(raw);
  const n = (await one<{ n: number }>('SELECT count(*)::int AS n FROM meals'))!.n;
  if (n >= 10) throw new UserError(400, 'You can have at most 10 meals.', 'Je kunt maximaal 10 maaltijden hebben.');
  await run('INSERT INTO meals (name, position) VALUES ($1, (SELECT coalesce(max(position), 0) + 1 FROM meals))', [name]);
  return listMeals(lang);
}

export async function updateMeal(id: number, raw: unknown, lang: Lang): Promise<Meal[]> {
  const input = mealInput.parse(raw);
  const current = await one<{ name: string }>('SELECT name FROM meals WHERE id = $1', [id]);
  if (!current) throw new UserError(404, 'Meal not found', 'Maaltijd niet gevonden');
  // Keep the stored two-language name when only "hidden" changed, so a default name keeps following the language.
  const name = pick(current.name, lang) === input.name ? current.name : input.name;
  await run('UPDATE meals SET name = $2, hidden = $3 WHERE id = $1', [id, name, input.hidden]);
  return listMeals(lang);
}

type Share = { mealId: number; pct: number };

/** The shares left after a meal goes, scaled back to 100 % (the rounding goes to the largest), or none at all. */
export function toHundred(shares: Share[]): Share[] {
  const total = shares.reduce((sum, x) => sum + x.pct, 0);
  if (total === 0) return [];
  const out = shares.map((x) => ({ mealId: x.mealId, pct: Math.floor((x.pct * 100) / total) }));
  const largest = out.reduce((a, b) => (b.pct > a.pct ? b : a));
  largest.pct += 100 - out.reduce((sum, x) => sum + x.pct, 0);
  return out;
}

/**
 * Deletes a meal that has nothing logged on any day; one with logged items can only be hidden, so no entry loses its
 * meal. At least one shown meal stays. The meal's share of the day's target and its reminder go with it.
 */
export async function deleteMeal(id: number, lang: Lang): Promise<Meal[]> {
  const meal = await one<{ name: string; hidden: boolean }>('SELECT name, hidden FROM meals WHERE id = $1', [id]);
  if (!meal) throw new UserError(404, 'Meal not found', 'Maaltijd niet gevonden');
  const name = pick(meal.name, lang);
  const { n } = (await one<{ n: number }>('SELECT count(*)::int AS n FROM diary_entries WHERE meal_id = $1', [id]))!;
  if (n > 0) {
    throw new UserError(
      409,
      `${name} has ${n} logged ${n === 1 ? 'item' : 'items'}. Delete or move ${n === 1 ? 'it' : 'them'} first, or hide the meal.`,
      `${name} heeft ${n} gelogde ${n === 1 ? 'item' : 'items'}. Verwijder of verplaats ${n === 1 ? 'dat' : 'die'} eerst, of verberg de maaltijd.`,
    );
  }
  const { shown } = (await one<{ shown: number }>('SELECT count(*)::int AS shown FROM meals WHERE NOT hidden AND id <> $1', [id]))!;
  if (shown === 0) throw new UserError(400, 'At least one meal has to stay in the diary.', 'Er moet minstens één maaltijd in het dagboek blijven.');
  await tx(async (c) => {
    await run('DELETE FROM meals WHERE id = $1', [id], c);
    const row = await one<{ data: Record<string, any> }>('SELECT data FROM profile WHERE id = 1', [], c);
    if (!row) return;
    const data = row.data;
    const other = (list: unknown) => (Array.isArray(list) ? list.filter((x: { mealId?: number }) => x?.mealId !== id) : list);
    if (Array.isArray(data.mealShares)) data.mealShares = toHundred(other(data.mealShares) as Share[]);
    if (data.reminders?.meals) data.reminders.meals = other(data.reminders.meals);
    await run('UPDATE profile SET data = $1 WHERE id = 1', [JSON.stringify(data)], c);
  });
  return listMeals(lang);
}
