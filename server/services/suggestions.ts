// Suggestions for logging: what you usually eat in a meal, found in your own diary. No AI: plain counting, so the
// same diary always gives the same suggestions. A food is suggested for a meal when you logged it there on at least
// 3 of the days you logged that meal in the last 6 weeks and on at least 30 % of them, or on at least 2 of the last 3
// times that weekday came with the meal logged ("on Mondays"). It comes with the amount you take most often.
import type { DiaryEntry, MealSuggestions, Suggestion } from '../../shared/types.ts';
import { all } from '../db.ts';
import type { Lang } from '../i18n.ts';
import { addDays, daySchema } from './days.ts';
import { toEntry } from './diary.ts';
import { isoWeekday } from './targets.ts';

/** How far back the diary is read. */
export const SUGGEST_DAYS = 42;
const MIN_DAYS = 3;
const MIN_SHARE = 0.3;
const MAX_PER_MEAL = 6;

/** The same food: a product, or a quick add by its name (an unnamed quick add is never suggested). */
export function foodKey(e: Pick<DiaryEntry, 'productId' | 'quick' | 'name' | 'unit'>): string | null {
  if (e.productId) return `p:${e.productId}`;
  if (e.unit === 'kcal' && e.name.trim()) return `q:${e.name.trim().toLowerCase()}`;
  return null;
}

/**
 * What to suggest per meal for `day`, from the entries of the days before it (pure: the caller picks the days). Foods
 * already logged in a meal on that day are left to the app to filter, so a just-logged entry drops out at once.
 */
export function suggest(day: string, past: DiaryEntry[], mealIds: number[]): MealSuggestions[] {
  const weekday = isoWeekday(day);
  const out: MealSuggestions[] = [];
  for (const mealId of mealIds) {
    const inMeal = past.filter((e) => e.mealId === mealId && e.day < day);
    const mealDays = [...new Set(inMeal.map((e) => e.day))].sort();
    if (mealDays.length < MIN_DAYS && mealDays.filter((d) => isoWeekday(d) === weekday).length < 2) continue;
    // The last 3 days on this weekday that had this meal logged.
    const sameWeekday = mealDays.filter((d) => isoWeekday(d) === weekday).slice(-3);

    const byFood = new Map<string, DiaryEntry[]>();
    for (const e of inMeal) {
      const key = foodKey(e);
      if (key) byFood.set(key, [...(byFood.get(key) ?? []), e]);
    }

    const items: Suggestion[] = [];
    for (const [key, entries] of byFood) {
      const days = new Set(entries.map((e) => e.day));
      const share = days.size / mealDays.length;
      const onWeekday = sameWeekday.filter((d) => days.has(d)).length;
      const weekdayPattern = sameWeekday.length >= 2 && onWeekday >= 2;
      if (!((days.size >= MIN_DAYS && share >= MIN_SHARE) || weekdayPattern)) continue;

      // The amount you take most often; on a tie the latest. The latest entry with it stands for the food.
      const byAmount = new Map<string, DiaryEntry[]>();
      for (const e of entries) {
        const a = `${e.amount}|${e.unit}|${e.servingLabel ?? ''}`;
        byAmount.set(a, [...(byAmount.get(a) ?? []), e]);
      }
      const latest = (list: DiaryEntry[]) => list.reduce((a, b) => (`${b.day}${b.createdAt}` > `${a.day}${a.createdAt}` ? b : a));
      const usual = [...byAmount.values()].reduce((a, b) => (b.length > a.length || (b.length === a.length && `${latest(b).day}${latest(b).createdAt}` > `${latest(a).day}${latest(a).createdAt}`) ? b : a));
      const e = latest(usual);
      items.push({
        key,
        productId: e.productId,
        name: e.name,
        brand: e.brand,
        source: e.source,
        amount: e.amount,
        unit: e.unit,
        servingLabel: e.servingLabel ?? null,
        quantity: e.quantity,
        nutrients: e.nutrients,
        aiEstimate: e.aiEstimate,
        quick: e.productId ? null : { name: e.name, kcal: e.nutrients.kcal, protein: e.nutrients.protein ?? null, carbs: e.nutrients.carbs ?? null, fat: e.nutrients.fat ?? null },
        days: days.size,
        of: mealDays.length,
        weekday: weekdayPattern && share < 0.5 ? weekday : null,
        score: share + (weekdayPattern ? 0.5 : 0),
      });
    }
    items.sort((a, b) => b.score - a.score || b.days - a.days || a.name.localeCompare(b.name));
    if (items.length) out.push({ mealId, items: items.slice(0, MAX_PER_MEAL) });
  }
  return out;
}

/** Suggestions for a day from the 6 weeks before it, never from days still to come (copied ahead, not eaten yet). */
export async function suggestionsFor(day: string, today: string, lang: Lang): Promise<{ day: string; meals: MealSuggestions[] }> {
  daySchema.parse(day);
  const until = addDays(day < today ? day : today, day <= today ? -1 : 0);
  const from = addDays(day, -SUGGEST_DAYS);
  const rows = await all(
    `SELECT e.* FROM diary_entries e LEFT JOIN product_prefs pp ON pp.product_id = e.product_id
      WHERE e.day BETWEEN $1 AND $2 AND coalesce(pp.preference, '') <> 'hidden'
      ORDER BY e.day, e.created_at`,
    [from, until],
  );
  const meals = await all<{ id: number }>('SELECT id FROM meals WHERE NOT hidden ORDER BY position, id');
  return { day, meals: suggest(day, rows.map((r) => toEntry(r, lang)), meals.map((m) => m.id)) };
}
