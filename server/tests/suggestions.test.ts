// Suggestions for logging: plain counting over your own diary, so these are exact.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { DiaryEntry } from '../../shared/types.ts';
import { foodKey, suggest } from '../services/suggestions.ts';

const D0 = Date.parse('2026-11-02T00:00:00Z'); // a Monday
const dayOf = (i: number) => new Date(D0 + i * 86_400_000).toISOString().slice(0, 10);
let n = 0;
function entry(i: number, mealId: number, productId: number | null, name: string, amount = 100, unit: DiaryEntry['unit'] = 'g', kcal = 100): DiaryEntry {
  n++;
  return {
    id: `e${n}`,
    day: dayOf(i),
    mealId,
    productId,
    name,
    brand: '',
    source: productId ? 'custom' : null,
    amount,
    unit,
    servingLabel: null,
    quantity: unit === 'kcal' ? 0 : amount,
    nutrients: { kcal, protein: 1, carbs: 1, sugars: 0, fat: 1, satFat: 0, fibre: 0, salt: 0 } as DiaryEntry['nutrients'],
    aiEstimate: false,
    createdAt: `${dayOf(i)}T08:00:${String(n % 60).padStart(2, '0')}Z`,
  };
}

test('a food you usually eat in a meal is suggested with the amount you take most often', () => {
  const past: DiaryEntry[] = [];
  for (let i = 0; i < 10; i++) {
    past.push(entry(i, 1, 1, 'Kwark', i < 7 ? 250 : 200)); // every breakfast, mostly 250 g
    if (i % 2 === 0) past.push(entry(i, 1, 2, 'Walnoten', 30)); // half of them
    if (i === 3) past.push(entry(i, 1, 3, 'Croissant')); // once: not a habit
    if (i < 2) past.push(entry(i, 2, 4, 'Soep')); // lunch only twice: too little to go on
  }
  const [breakfast, ...rest] = suggest(dayOf(10), past, [1, 2]);
  assert.equal(breakfast.mealId, 1);
  assert.deepEqual(breakfast.items.map((s) => [s.name, s.amount, s.days, s.of]), [
    ['Kwark', 250, 10, 10],
    ['Walnoten', 30, 5, 10],
  ]);
  assert.equal(breakfast.items[0].key, 'p:1');
  assert.equal(breakfast.items[0].quick, null);
  assert.deepEqual(rest, [], 'lunch has no pattern yet');
});

test('a weekday habit counts even when it is rare overall; days on or after the day itself never count', () => {
  const past: DiaryEntry[] = [];
  for (let i = 0; i < 28; i++) {
    past.push(entry(i, 3, 10, 'Rijst')); // dinner every day
    if (i % 7 === 4) past.push(entry(i, 3, 11, 'Pizza', 1, 'serving', 800)); // every Friday
  }
  past.push(entry(32, 3, 12, 'Taart')); // the Friday itself and later: ignored
  const friday = dayOf(32);
  const [dinner] = suggest(friday, past, [3]);
  const pizza = dinner.items.find((s) => s.name === 'Pizza')!;
  assert.ok(pizza, JSON.stringify(dinner.items.map((s) => s.name)));
  assert.equal(pizza.weekday, 5, 'shown as a Friday habit');
  assert.equal(pizza.days, 4);
  assert.ok(!dinner.items.some((s) => s.name === 'Taart'));
  // On a Tuesday the pizza is only 4 of 28: no suggestion.
  const [tuesday] = suggest(dayOf(29), past, [3]);
  assert.deepEqual(tuesday.items.map((s) => s.name), ['Rijst']);
});

test('quick adds are suggested by name; unnamed ones never', () => {
  const past: DiaryEntry[] = [];
  for (let i = 0; i < 5; i++) {
    past.push(entry(i, 4, null, 'Koffie met melk', 40, 'kcal', 40));
    past.push(entry(i, 4, null, '', 250, 'kcal', 250));
  }
  const [snacks] = suggest(dayOf(5), past, [4]);
  assert.deepEqual(snacks.items.map((s) => [s.key, s.quick?.kcal]), [['q:koffie met melk', 40]]);
  assert.equal(foodKey({ productId: null, quick: null, name: '', unit: 'kcal' }), null);
});
