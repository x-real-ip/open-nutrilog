// Progress in both languages: losing or gaining, and the total calorie balance (only ticked days, and the day 7700 kcal
// was reached).
import { expect, test } from '@playwright/test';

test.beforeEach(async ({ request }) => {
  const res = await request.post('/api/import/json', { data: { app: 'open-nutrilog', tables: {} } });
  expect(res.ok()).toBeTruthy();
});

const addDays = (day: string, n: number) => {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

for (const lang of ['en', 'nl'] as const) {
  const T = (en: string, nl: string) => (lang === 'nl' ? nl : en);

  test(`total calorie balance (${lang})`, async ({ page, request }) => {
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
    await request.put('/api/profile', {
      data: { name: 'Test', language: lang, timeZone: '', sex: 'male', age: 40, heightCm: 180, weightKg: 80, neat: 1.4, phase: 'cut', ratePctPerWeek: 0.5 },
    });
    const today: string = (await (await request.get('/api/info')).json()).today;
    await page.goto('/progress');
    const balance = page.getByRole('region', { name: T('Total calorie balance', 'Totale caloriebalans') });
    await expect(balance).toContainText(T('No complete day yet.', 'Nog geen complete dag.'));

    // Six days of 1000 kcal against 2422 burned; the seventh is not ticked, so it doesn't count.
    for (let i = 1; i <= 7; i++) {
      const day = addDays(today, -10 * i);
      await request.put(`/api/diary/entries/${crypto.randomUUID()}`, {
        data: { day, mealId: 1, productId: null, amount: 1000, unit: 'kcal', quick: { name: 'x', kcal: 1000, protein: 50, carbs: 100, fat: 40 } },
      });
      if (i < 7) expect((await request.put(`/api/days/${day}/mark`, { data: { complete: true } })).ok()).toBeTruthy();
    }
    await page.reload();
    await expect(balance).toContainText(T('6 complete days', '6 complete dagen'));
    await expect(balance).toContainText('−8532');
    await expect(balance).toContainText(T('You ate 8532 kcal less than you burned: about 1.1 kg.', 'Je at 8532 kcal minder dan je verbruikte: ongeveer 1,1 kg.'));
    await expect(balance).toContainText(T('6868 kcal to go to 15400 kcal less.', 'Nog 6868 kcal tot 15400 kcal minder.'));
    const reached = new Date(`${addDays(today, -10)}T12:00:00Z`).toLocaleDateString(T('en-GB', 'nl-NL'), { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
    await expect(balance.locator('.list-row')).toHaveText([`${reached}−7700 kcal`]);
    await expect(balance.getByRole('img', { name: T('Balance day by day, added up', 'Balans van dag tot dag, opgeteld') })).toBeVisible();

    // Too little to tell yet; with weigh-ins the scale does, and saving one updates it right away.
    const direction = page.getByRole('region', { name: T('Losing or gaining?', 'Val je af of kom je aan?') });
    await expect(direction).toContainText(T('Not enough data yet.', 'Nog te weinig gegevens.'));
    const entries = Array.from({ length: 20 }, (_, i) => ({ date: addDays(today, i - 20), weightKg: 84 - i * 0.1 }));
    expect((await request.post('/api/body-weights/import', { data: { entries } })).ok()).toBeTruthy();
    await page.reload();
    await expect(direction).toContainText(T('You are losing weight', 'Je valt af'));
    await expect(direction).toContainText(T('Calories: fewer than 7 complete days', 'Calorieën: minder dan 7 complete dagen'));
    await page.getByLabel(T('Weight today in kg', 'Gewicht vandaag in kg')).fill('110');
    await page.getByRole('button', { name: T('Save today', 'Vandaag opslaan') }).click();
    await expect(direction).toContainText(T('You are gaining weight', 'Je komt aan'));
    if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}-${lang}.png`, fullPage: true });
    expect(errors).toEqual([]);
  });
}
