// Your own calorie target and making up for yesterday, in both languages: set in the profile, shown on Today.
import { expect, test, type Page } from '@playwright/test';

function collectErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  return errors;
}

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

  test(`own calorie target and the next day (${lang})`, async ({ page, request }) => {
    const errors = collectErrors(page);
    await request.put('/api/profile', {
      data: { name: 'Test', language: lang, timeZone: '', sex: 'male', age: 40, heightCm: 180, weightKg: 80, neat: 1.4, phase: 'cut', ratePctPerWeek: 0.5 },
    });
    const today: string = (await (await request.get('/api/info')).json()).today;

    await page.goto('/profile');
    await page.locator('.field', { hasText: T('Calorie target', 'Caloriedoel') }).getByRole('button', { name: T('My own', 'Zelf instellen') }).click();
    await page.getByLabel(T('My target on a rest day (kcal)', 'Mijn doel op een rustdag (kcal)')).fill('2100');
    await page.getByRole('radio', { name: T('Next day', 'Volgende dag') }).click();
    await page.getByLabel(T('At most to the next day (kcal)', 'Hoogstens naar de volgende dag (kcal)')).fill('300');
    await expect(page.getByText(T('the next day gets 300 kcal less (1500 kcal)', 'de volgende dag krijg je 300 kcal minder (1500 kcal)'), { exact: false })).toBeVisible();
    // Saved when the server answers (the toast that says so is only shown for a moment).
    await Promise.all([
      page.waitForResponse((r) => r.url().endsWith('/api/profile') && r.request().method() === 'PUT' && r.ok()),
      page.getByRole('button', { name: T('Save', 'Opslaan'), exact: true }).click(),
    ]);
    const { profile } = await (await request.get('/api/profile')).json();
    expect([profile.kcalOverride, profile.carryMode, profile.carryMaxKcal]).toEqual([2100, 'day', 300]);

    const budget = page.getByRole('region', { name: T('Today’s budget', 'Budget van vandaag') });
    // Nothing logged yesterday: Today says that nothing came along, and why.
    await page.goto('/today');
    await expect(budget).toContainText(
      T('Nothing carried over from yesterday: it isn’t logged, or not ticked as complete.', 'Niets meegenomen van gisteren: die dag is niet gelogd of niet als compleet aangevinkt.'),
    );
    await expect(page.getByRole('region', { name: T('Yesterday', 'Gisteren') })).toHaveCount(0);
    // The energy balance: eaten against what the day burns (resting energy and daily activity, not the own target).
    const balance = page.getByRole('region', { name: T('Energy balance', 'Energiebalans') });
    await expect(balance).toContainText('2422');
    await expect(balance).toContainText('−2422');
    await expect(balance).toContainText(T('Burned: resting energy 1730 + daily activity 692 kcal.', 'Verbruik: ruststofwisseling 1730 + dagelijkse activiteit 692 kcal.'));
    // Yesterday 1000 kcal over its 2100: today gets 300 less (the limit), and Today says why.
    await request.put(`/api/diary/entries/${crypto.randomUUID()}`, {
      data: { day: addDays(today, -1), mealId: 3, productId: null, amount: 3100, unit: 'kcal', quick: { name: 'Feest', kcal: 3100, protein: 100, carbs: null, fat: null } },
    });
    // Logged but not ticked as complete yet: it doesn't count, and Today asks about it.
    await page.goto('/today');
    await expect(budget).toContainText('2100 kcal');
    const yesterday = page.getByRole('region', { name: T('Yesterday', 'Gisteren') });
    await expect(yesterday).toContainText(T('Did you log everything yesterday?', 'Heb je gisteren alles gelogd?'));
    await yesterday.getByRole('button', { name: T('Yes, all logged', 'Ja, alles gelogd') }).click();
    await expect(yesterday).toHaveCount(0);
    await expect(budget).toContainText('1800 kcal');
    await expect(budget).toContainText(
      T(
        'Yesterday you ate 1000 kcal more than your target, so today gets 300 kcal less. At most 300 kcal moves to the next day; the rest is let go.',
        'Gisteren at je 1000 kcal meer dan je doel, dus vandaag krijg je 300 kcal minder. Er gaat hoogstens 300 kcal mee naar de volgende dag; de rest laten we gaan.',
      ),
    );
    // Today on Today is still going: what it eats so far against what the day is expected to burn.
    await expect(page.getByRole('region', { name: T('Energy balance', 'Energiebalans') })).toContainText(T('kcal expected burn today', 'kcal verwacht verbruik vandaag'));
    // The diary shows the balance of a logged day that is over, not of an empty one.
    await page.goto(`/diary/${addDays(today, -1)}`);
    await expect(page.getByLabel(T('Energy balance', 'Energiebalans'))).toHaveText(T('Burned 2422 kcal · balance +678 kcal', 'Verbruik 2422 kcal · balans +678 kcal'));
    await page.goto(`/diary/${addDays(today, -2)}`);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await expect(page.getByLabel(T('Energy balance', 'Energiebalans'))).toHaveCount(0);
    // The weekly report adds it up over the complete days.
    await page.goto(`/week/${addDays(today, -1)}`);
    await expect(page.getByLabel(T('Energy balance', 'Energiebalans'))).toContainText(
      T('Energy balance (eaten minus burned, over the complete days): +678 kcal.', 'Energiebalans (gegeten min verbruikt, over de volledige dagen): +678 kcal.'),
    );
    // Ticking today as complete gives tomorrow's target right away: today 1800, eaten 1700, so 100 more.
    await request.put(`/api/diary/entries/${crypto.randomUUID()}`, {
      data: { day: today, mealId: 3, productId: null, amount: 1700, unit: 'kcal', quick: { name: 'Vandaag', kcal: 1700, protein: 100, carbs: null, fat: null } },
    });
    await page.goto('/diary');
    const tomorrow = page.getByRole('status', { name: T('Tomorrow’s target', 'Doel van morgen') });
    const tick = page.getByRole('checkbox', { name: T('I logged everything this day', 'Ik heb deze dag alles gelogd') });
    await expect(tick).not.toBeChecked();
    await expect(tomorrow).toHaveCount(0);
    await tick.click();
    await expect(tomorrow).toContainText(T('Tomorrow’s target: 2200 kcal. That is 100 kcal more', 'Doel van morgen: 2200 kcal. Dat is 100 kcal meer'));
    await page.goto(`/diary/${addDays(today, 1)}`);
    await expect(page.getByRole('region', { name: T('Total of the day', 'Totaal van de dag') })).toContainText('2200 kcal');
    await page.goto('/today');
    await page.getByRole('link', { name: T('How your target is built', 'Hoe je doel is opgebouwd') }).click();
    await expect(page.getByText(T('Your own target: 2100 kcal a day', 'Je eigen doel: 2100 kcal per dag'), { exact: false })).toBeVisible();
    expect(errors).toEqual([]);
  });
}
