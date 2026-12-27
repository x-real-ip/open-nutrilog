// Products: your own, recipes, Open Food Facts (cached) and NEVO. All live in one table with a `source`.
// A local edit of an OFF/NEVO product is an override row that points at it; the source row stays as it came.
import { z } from 'zod';
import type { Product, ProductInput, ProductLists, ProductPreference } from '../../shared/types.ts';
import type { Nutrients } from '../../shared/nutrition.ts';
import { config } from '../config.ts';
import { all, one, run, tx, type Queryable, getPool } from '../db.ts';
import { UserError, type Lang } from '../i18n.ts';
import { addDays } from './days.ts';
import { fetchOffProduct, normalizeBarcode, searchOff, type OffProduct } from './off.ts';

const COLUMNS = `p.id, p.source, p.source_id, p.barcode, p.name_en, p.name_nl, p.brand, p.unit, p.kcal, p.protein, p.carbs, p.sugars,
  p.fat, p.sat_fat, p.fibre, p.salt, p.extra, p.servings, p.override_of, p.source_version, p.fetched_at, p.recipe_portions, pp.preference,
  (SELECT json_build_object('amount', d.amount, 'unit', d.unit, 'servingLabel', d.serving_label) FROM diary_entries d
   WHERE d.product_id IN (p.id, p.override_of) AND d.unit <> 'kcal' ORDER BY d.created_at DESC LIMIT 1) AS last_used`;

const FROM = 'products p LEFT JOIN product_prefs pp ON pp.product_id = p.id';

/** An original that has a local edit is shown as that edit. */
const NOT_OVERRIDDEN = 'NOT EXISTS (SELECT 1 FROM products o WHERE o.override_of = p.id)';

export function nutrientsOf(r: any): Nutrients {
  return { kcal: r.kcal, protein: r.protein, carbs: r.carbs, sugars: r.sugars, fat: r.fat, satFat: r.sat_fat, fibre: r.fibre, salt: r.salt };
}

export function productName(nameEn: string, nameNl: string, lang: Lang): string {
  return lang === 'nl' ? nameNl || nameEn : nameEn || nameNl;
}

function toProduct(r: any, lang: Lang): Product {
  return {
    id: r.id,
    source: r.source,
    name: productName(r.name_en, r.name_nl, lang),
    nameEn: r.name_en,
    nameNl: r.name_nl,
    brand: r.brand,
    barcode: r.barcode,
    unit: r.unit,
    per100: nutrientsOf(r),
    extra: r.extra ?? {},
    servings: r.servings ?? [],
    preference: r.preference ?? null,
    overrideOf: r.override_of,
    sourceVersion: r.source_version ?? (r.fetched_at ? String(r.fetched_at).slice(0, 10) : null),
    portions: r.recipe_portions ?? null,
    lastUsed: r.last_used ?? null,
  };
}

export async function getProduct(id: number, lang: Lang, db: Queryable = getPool()): Promise<Product | null> {
  const r = await one(`SELECT ${COLUMNS} FROM ${FROM} WHERE p.id = $1`, [id], db);
  return r ? toProduct(r, lang) : null;
}

/** Products by id in the given order, each replaced by its local edit when there is one, without duplicates. */
export async function loadEffective(ids: number[], lang: Lang, db: Queryable = getPool()): Promise<Product[]> {
  if (!ids.length) return [];
  const rows = await all(
    `SELECT ${COLUMNS}, coalesce(e.original, p.id) AS key
     FROM unnest($1::int[]) WITH ORDINALITY AS wanted(id, ord)
     LEFT JOIN (SELECT o.id AS edit, o.override_of AS original FROM products o WHERE o.override_of IS NOT NULL) e ON e.original = wanted.id
     JOIN products p ON p.id = coalesce(e.edit, wanted.id)
     LEFT JOIN product_prefs pp ON pp.product_id = p.id
     ORDER BY wanted.ord`,
    [ids],
    db,
  );
  const seen = new Set<number>();
  return rows.filter((r) => !seen.has(r.id) && seen.add(r.id)).map((r) => toProduct(r, lang));
}

// ---------- Search ----------

/** Words of a query, lower case, letters and digits only (safe to put in a tsquery). */
export function queryWords(q: string): string[] {
  return (q.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).slice(0, 8);
}

/**
 * Local search: full text with prefixes ("volk brood" finds "volkoren brood") plus trigram similarity for typos.
 * Ranking: your own products and recipes, favourites and what you ate in the last 90 days first, then NEVO (generic
 * foods), then OFF.
 */
export async function searchProducts(q: string, lang: Lang, today: string, limit = 30): Promise<Product[]> {
  const words = queryWords(q);
  if (!words.length) return [];
  const tsquery = words.map((w) => `${w}:*`).join(' & ');
  // pg_trgm's default word similarity threshold (0.6) misses one-letter typos in short words ("yoghrt"); 0.45 finds
  // them without flooding the results. SET LOCAL keeps it to this query and still lets <% use the trigram index.
  const rows = await tx(async (c) => {
    await c.query(`SELECT set_config('pg_trgm.word_similarity_threshold', '0.45', true)`);
    return all(
      `WITH usage AS (
         SELECT product_id, count(*)::int AS uses FROM diary_entries
         WHERE product_id IS NOT NULL AND day >= $3::date GROUP BY product_id)
       SELECT ${COLUMNS},
         ts_rank(to_tsvector('simple', p.search_text), to_tsquery('simple', $1)) + word_similarity($2, p.search_text) AS score,
         coalesce(u.uses, 0) AS uses
       FROM ${FROM} LEFT JOIN usage u ON u.product_id = p.id
       WHERE (to_tsvector('simple', p.search_text) @@ to_tsquery('simple', $1) OR $2 <% p.search_text)
         AND ${NOT_OVERRIDDEN}
         AND pp.preference IS DISTINCT FROM 'hidden'
       ORDER BY CASE WHEN p.source IN ('custom', 'recipe') OR u.uses > 0 OR pp.preference = 'favorite' THEN 0 WHEN p.source = 'nevo' THEN 1 ELSE 2 END,
         uses DESC, score DESC, length(p.search_text), p.id
       LIMIT $4`,
      [tsquery, words.join(' '), addDays(today, -90), limit],
      c,
    );
  });
  return rows.map((r) => toProduct(r, lang));
}

export async function productLists(lang: Lang, today: string): Promise<ProductLists> {
  const recent = await all<{ product_id: number }>(
    `SELECT product_id FROM diary_entries WHERE product_id IS NOT NULL
     GROUP BY product_id ORDER BY max(created_at) DESC LIMIT 25`,
  );
  const frequent = await all<{ product_id: number }>(
    `SELECT product_id FROM diary_entries WHERE product_id IS NOT NULL AND day >= $1::date
     GROUP BY product_id HAVING count(*) > 1 ORDER BY count(*) DESC, max(created_at) DESC LIMIT 25`,
    [addDays(today, -90)],
  );
  const byPref = async (pref: ProductPreference) =>
    (await all(`SELECT ${COLUMNS} FROM ${FROM} WHERE pp.preference = $1 AND ${NOT_OVERRIDDEN} ORDER BY lower(p.name_en)`, [pref])).map((r) =>
      toProduct(r, lang),
    );
  const mine = (await all(`SELECT ${COLUMNS} FROM ${FROM} WHERE p.source IN ('custom', 'recipe') ORDER BY lower(p.name_${lang}), p.id`)).map((r) =>
    toProduct(r, lang),
  );
  return {
    recent: (await loadEffective(recent.map((r) => r.product_id), lang)).filter((p) => p.preference !== 'hidden'),
    frequent: (await loadEffective(frequent.map((r) => r.product_id), lang)).filter((p) => p.preference !== 'hidden'),
    favorites: await byPref('favorite'),
    mine: mine.filter((p) => p.preference !== 'hidden'),
    hidden: await byPref('hidden'),
  };
}

// ---------- Your own products and local edits ----------

const nutrient = z.number().min(0).max(1000).nullable();

export const productInputSchema = z
  .object({
    nameEn: z.string().trim().max(160).default(''),
    nameNl: z.string().trim().max(160).default(''),
    brand: z.string().trim().max(120).default(''),
    barcode: z
      .string()
      .trim()
      .max(20)
      .nullable()
      .default(null)
      .transform((b) => (b ? normalizeBarcode(b) ?? b : null)),
    unit: z.enum(['g', 'ml']).default('g'),
    per100: z.object({
      kcal: z.number().min(0).max(1000),
      protein: nutrient,
      carbs: nutrient,
      sugars: nutrient,
      fat: nutrient,
      satFat: nutrient,
      fibre: nutrient,
      salt: nutrient,
    }),
    servings: z
      .array(z.object({ label: z.string().trim().min(1).max(60), grams: z.number().positive().max(5000) }))
      .max(12)
      .default([]),
  })
  .strict()
  .refine((p) => p.nameEn || p.nameNl, { message: 'a name is required', path: ['nameEn'] })
  .refine((p) => new Set(p.servings.map((s) => s.label)).size === p.servings.length, { message: 'serving names must differ', path: ['servings'] });

function values(input: ProductInput): unknown[] {
  const n = input.per100;
  return [
    input.nameEn || input.nameNl,
    input.nameNl || input.nameEn,
    input.brand,
    input.barcode,
    input.unit,
    n.kcal,
    n.protein,
    n.carbs,
    n.sugars,
    n.fat,
    n.satFat,
    n.fibre,
    n.salt,
    JSON.stringify(input.servings),
  ];
}

/** Set by the recipes service: recipes that use a changed product are worked out again. */
type ProductChangeHook = (productIds: number[], db?: Queryable) => Promise<void>;
let onProductChange: ProductChangeHook = async () => {};
export function setProductChangeHook(fn: ProductChangeHook) {
  onProductChange = fn;
}

export async function createProduct(raw: unknown, lang: Lang): Promise<Product> {
  const input = productInputSchema.parse(raw);
  const row = await one<{ id: number }>(
    `INSERT INTO products (source, name_en, name_nl, brand, barcode, unit, kcal, protein, carbs, sugars, fat, sat_fat, fibre, salt, servings)
     VALUES ('custom', $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14) RETURNING id`,
    values(input),
  );
  return (await getProduct(row!.id, lang))!;
}

/**
 * Saves changes. Your own product is changed in place. An OFF or NEVO product is never edited: the change is stored
 * as (or updates) a local edit that links to it, and from then on that edit stands in for it everywhere.
 */
export async function updateProduct(id: number, raw: unknown, lang: Lang): Promise<Product> {
  const input = productInputSchema.parse(raw);
  const current = await one<{ source: string; override_of: number | null }>('SELECT source, override_of FROM products WHERE id = $1', [id]);
  if (!current) throw new UserError(404, 'Product not found', 'Product niet gevonden');
  if (current.source === 'recipe') throw new UserError(400, 'Change a recipe in the recipe editor.', 'Pas een recept aan in de recepteditor.');
  const set = `name_en = $2, name_nl = $3, brand = $4, barcode = $5, unit = $6, kcal = $7, protein = $8, carbs = $9, sugars = $10,
    fat = $11, sat_fat = $12, fibre = $13, salt = $14, servings = $15, updated_at = now()`;
  let savedId: number;
  if (current.source === 'custom') {
    await run(`UPDATE products SET ${set} WHERE id = $1`, [id, ...values(input)]);
    savedId = id;
  } else {
    const existing = await one<{ id: number }>('SELECT id FROM products WHERE override_of = $1', [id]);
    if (existing) {
      await run(`UPDATE products SET ${set} WHERE id = $1`, [existing.id, ...values(input)]);
      savedId = existing.id;
    } else {
      const row = await one<{ id: number }>(
        `INSERT INTO products (source, override_of, name_en, name_nl, brand, barcode, unit, kcal, protein, carbs, sugars, fat, sat_fat, fibre, salt, servings, extra)
         SELECT 'custom', $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, extra FROM products WHERE id = $1
         RETURNING id`,
        [id, ...values(input)],
      );
      savedId = row!.id;
      // Marks follow the product you see.
      await run('UPDATE product_prefs SET product_id = $2 WHERE product_id = $1', [id, savedId]);
    }
  }
  await onProductChange([id]);
  return (await getProduct(savedId, lang))!;
}

/** Deletes your own product or recipe (or a local edit, which brings back the original). Logged entries keep their values. */
export async function deleteProduct(id: number): Promise<void> {
  const current = await one<{ source: string; override_of: number | null }>('SELECT source, override_of FROM products WHERE id = $1', [id]);
  if (!current) return;
  if (current.source !== 'custom' && current.source !== 'recipe')
    throw new UserError(400, 'Products from a food database cannot be deleted; hide them instead.', 'Producten uit een voedingsdatabase kun je niet verwijderen; verberg ze in plaats daarvan.');
  const usedIn = await one<{ name: string }>(
    'SELECT r.name_en AS name FROM recipe_ingredients i JOIN products r ON r.id = i.recipe_id WHERE i.product_id = $1 LIMIT 1',
    [id],
  );
  if (usedIn)
    throw new UserError(409, `This product is used in the recipe "${usedIn.name}". Hide it instead.`, `Dit product zit in het recept "${usedIn.name}". Verberg het in plaats daarvan.`);
  if (current.override_of) await run('UPDATE product_prefs SET product_id = $2 WHERE product_id = $1', [id, current.override_of]).catch(() => {});
  await run('DELETE FROM products WHERE id = $1', [id]);
  // Recipes that used the original through this edit go back to the original's values.
  if (current.override_of) await onProductChange([current.override_of]);
}

export async function setPreference(id: number, preference: ProductPreference | null): Promise<void> {
  if (!(await one('SELECT 1 FROM products WHERE id = $1', [id]))) throw new UserError(404, 'Product not found', 'Product niet gevonden');
  if (preference === null) await run('DELETE FROM product_prefs WHERE product_id = $1', [id]);
  else
    await run(
      `INSERT INTO product_prefs (product_id, preference, updated_at) VALUES ($1, $2, now())
       ON CONFLICT (product_id) DO UPDATE SET preference = excluded.preference, updated_at = excluded.updated_at`,
      [id, preference],
    );
}

// ---------- Open Food Facts: the cache, barcodes and the live search ----------

const OFF_COLUMNS = ['source_id', 'barcode', 'name_en', 'name_nl', 'brand', 'unit', 'kcal', 'protein', 'carbs', 'sugars', 'fat', 'sat_fat', 'fibre', 'salt', 'extra', 'servings'];

/** Inserts or refreshes OFF products by barcode, many at a time. Own products and local edits are separate rows and stay as they are. */
export async function upsertOffProducts(list: OffProduct[], db: Queryable = getPool()): Promise<number> {
  // One row per barcode: the same barcode twice in one statement would make ON CONFLICT fail.
  const unique = [...new Map(list.map((p) => [p.barcode, p])).values()];
  if (!unique.length) return 0;
  const params: unknown[] = [];
  const rows = unique.map((p) => {
    const n = p.per100;
    const vals = [p.barcode, p.barcode, p.nameEn, p.nameNl, p.brand, p.unit, n.kcal, n.protein, n.carbs, n.sugars, n.fat, n.satFat, n.fibre, n.salt, JSON.stringify(p.extra), JSON.stringify(p.servings)];
    const start = params.length;
    params.push(...vals);
    return `('off', ${vals.map((_, i) => `$${start + i + 1}`).join(', ')}, now(), now())`;
  });
  const res = await all<{ id: number }>(
    `INSERT INTO products (source, ${OFF_COLUMNS.join(', ')}, fetched_at, updated_at) VALUES ${rows.join(', ')}
     ON CONFLICT (source, source_id) WHERE source_id IS NOT NULL DO UPDATE SET
       name_en = excluded.name_en, name_nl = excluded.name_nl, brand = excluded.brand, unit = excluded.unit, kcal = excluded.kcal,
       protein = excluded.protein, carbs = excluded.carbs, sugars = excluded.sugars, fat = excluded.fat, sat_fat = excluded.sat_fat,
       fibre = excluded.fibre, salt = excluded.salt, extra = excluded.extra, servings = excluded.servings, fetched_at = now(), updated_at = now()
     RETURNING id`,
    params,
    db,
  );
  await onProductChange(res.map((r) => r.id), db);
  return res.length;
}

async function offIds(codes: string[]): Promise<number[]> {
  if (!codes.length) return [];
  const rows = await all<{ id: number; source_id: string }>(`SELECT id, source_id FROM products WHERE source = 'off' AND source_id = ANY($1::text[])`, [codes]);
  const byCode = new Map(rows.map((r) => [r.source_id, r.id]));
  return codes.flatMap((c) => (byCode.has(c) ? [byCode.get(c)!] : []));
}

/**
 * Search at Open Food Facts itself when the local search doesn't have it: only when you ask, within OFF's search
 * limit. Results are cached like a barcode lookup and come back in OFF's order.
 */
export async function searchOnline(q: string, lang: Lang): Promise<Product[]> {
  if (queryWords(q).length === 0) return [];
  const res = await searchOff(q.trim().slice(0, 100));
  if (res.status === 'throttled')
    throw new UserError(429, 'Too many searches at Open Food Facts. Try again in a minute.', 'Te veel zoekopdrachten bij Open Food Facts. Probeer het over een minuut opnieuw.');
  if (res.status === 'error') throw new UserError(502, 'Open Food Facts cannot be reached right now.', 'Open Food Facts is nu niet bereikbaar.');
  await upsertOffProducts(res.products);
  const products = await loadEffective(await offIds(res.products.map((p) => p.barcode)), lang);
  return products.filter((p) => p.preference !== 'hidden');
}

/** Barcodes OFF doesn't know, so a second scan doesn't cost another request. Forgotten after a day. */
const misses = new Map<string, number>();
const MISS_MS = 86_400_000;

export function clearBarcodeMisses() {
  misses.clear();
}

/**
 * Finds a product by barcode: your own products first, then the OFF cache, then the OFF API (throttled). A cached
 * product older than OFF_REFRESH_DAYS is fetched again; when that fails the cached copy is used.
 */
export async function lookupBarcode(input: string, lang: Lang): Promise<Product> {
  const code = normalizeBarcode(input);
  if (!code) throw new UserError(400, 'That is not a valid barcode (8 to 14 digits).', 'Dat is geen geldige barcode (8 tot 14 cijfers).');

  const own = await one<{ id: number }>(`SELECT id FROM products WHERE source = 'custom' AND barcode = $1 ORDER BY override_of NULLS FIRST, id LIMIT 1`, [code]);
  if (own) return (await loadEffective([own.id], lang))[0];

  const cached = await one<{ id: number; fetched_at: string | null }>(`SELECT id, fetched_at FROM products WHERE source = 'off' AND source_id = $1`, [code]);
  const fresh = cached?.fetched_at && Date.now() - Date.parse(cached.fetched_at) < config.off.refreshDays * 86_400_000;
  if (cached && fresh) return (await loadEffective([cached.id], lang))[0];

  if (!cached && (misses.get(code) ?? 0) > Date.now()) throw notFound();

  const result = await fetchOffProduct(code);
  if (result.status === 'found') {
    misses.delete(code);
    await upsertOffProducts([result.product]);
    return (await loadEffective(await offIds([code]), lang))[0];
  }
  if (cached) return (await loadEffective([cached.id], lang))[0];
  switch (result.status) {
    case 'not_found':
    case 'unusable':
      misses.set(code, Date.now() + MISS_MS);
      throw notFound();
    case 'throttled':
      throw new UserError(429, 'Too many lookups at Open Food Facts. Try again in a minute.', 'Te veel opzoekingen bij Open Food Facts. Probeer het over een minuut opnieuw.');
    default:
      throw new UserError(502, 'Open Food Facts cannot be reached right now.', 'Open Food Facts is nu niet bereikbaar.');
  }
}

function notFound() {
  return new UserError(404, 'No product with this barcode. You can add it yourself.', 'Geen product met deze barcode. Je kunt het zelf toevoegen.');
}
