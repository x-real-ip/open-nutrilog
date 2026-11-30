// Suggestions in the diary, in both languages: what you usually eat in a meal shows under it, one tap logs it with its
// usual amount, "add all" logs the rest, and it can be hidden for the day or turned off in the profile.
import { expect, test, type Page } from '@playwright/test';

function collectErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  return errors;
}

const addDays = (day: string, n: number) => {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
const per100 = (kcal: number) => ({ kcal, protein: 10, carbs: 5, sugars: 4, fat: 2, satFat: 1, fibre: 0, salt: 0.1 });

test.beforeEach(async ({ request }) => {
  const res = await request.post('/api/import/json', { data: { app: 'open-nutrilog', tables: {} } });
  expect(res.ok()).toBeTruthy();
});

for (const lang of ['en', 'nl'] as const) {
  const T = (en: string, nl: string) => (lang === 'nl' ? nl : en);

  test(`suggestions from your own diary (${lang})`, async ({ page, request }) => {
    const errors = collectErrors(page);
    await request.put('/api/profile', { data: { name: 'Test', language: lang, timeZone: '' } });
    const today: string = (await (await request.get('/api/info')).json()).today;
    const product = async (name: string, kcal: number) =>
      (await (await request.post('/api/products', { data: { nameEn: name, nameNl: '', per100: per100(kcal) } })).json()).product;
    const kwark = await product('Kwark', 60);
    const noten = await product('Walnoten', 650);
    // A breakfast habit: kwark 250 g every day, walnuts 30 g on most.
    for (let i = 1; i <= 5; i++) {
      const day = addDays(today, -i);
      await request.put(`/api/diary/entries/${crypto.randomUUID()}`, { data: { day, mealId: 1, productId: kwark.id, amount: 250, unit: 'g' } });
      if (i <= 4) await request.put(`/api/diary/entries/${crypto.randomUUID()}`, { data: { day, mealId: 1, productId: noten.id, amount: 30, unit: 'g' } });
    }

    await page.goto('/diary');
    const breakfast = page.getByRole('region', { name: T('Breakfast', 'Ontbijt'), exact: true });
    const strip = breakfast.getByRole('group', { name: T('Suggestions for Breakfast', 'Suggesties voor ontbijt') });
    await expect(strip.getByRole('button', { name: new RegExp(T('^Add Kwark, 250 g', '^Kwark toevoegen, 250 g')) })).toBeVisible();
    await expect(strip.getByRole('button', { name: new RegExp(T('Walnoten, 30 g. 4 of your last 5 times', 'Walnoten toevoegen, 30 g. 4 van je laatste 5 keer')) })).toBeVisible();

    // One tap logs it with the usual amount; it then leaves the suggestions.
    await strip.getByRole('button', { name: new RegExp(T('^Add Kwark', '^Kwark toevoegen')) }).click();
    await expect(breakfast.getByRole('button', { name: /Kwark/ }).filter({ hasText: '250 g' })).toBeVisible();
    await expect(strip.getByRole('button', { name: new RegExp(T('^Add Kwark', '^Kwark toevoegen')) })).toHaveCount(0);
    await strip.getByRole('button', { name: new RegExp(T('^Add Walnoten', '^Walnoten toevoegen')) }).click();
    await expect(strip).toHaveCount(0);
    const total = page.getByRole('region', { name: T('Total of the day', 'Totaal van de dag') });
    await expect(total).toContainText('345 kcal'); // 150 + 195

    // Hidden for a day; and off in the profile.
    await page.goto(`/diary/${addDays(today, 1)}`);
    await breakfast.getByRole('button', { name: T('Hide suggestions for today', 'Suggesties vandaag verbergen') }).click();
    await expect(strip).toHaveCount(0);
    await page.goto(`/diary/${addDays(today, 2)}`);
    await expect(strip).toBeVisible();
    await strip.getByRole('button', { name: T('Add all 2', 'Alle 2 toevoegen') }).click();
    await expect(page.getByRole('status').filter({ hasText: T('2 foods added', '2 producten toegevoegd') })).toBeVisible();

    await request.put('/api/profile', { data: { name: 'Test', language: lang, timeZone: '', suggestions: false } });
    await page.goto(`/diary/${addDays(today, 3)}`);
    await expect(breakfast).toBeVisible();
    await expect(strip).toHaveCount(0);
    expect(errors).toEqual([]);
  });
}
