// Not mixing up days while logging, in both languages: today has its own tint, a day ahead another, a day gone by
// none; another day says how far it is and leads back to today, and logging there says for which day.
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

test.beforeEach(async ({ request }) => {
  const res = await request.post('/api/import/json', { data: { app: 'open-nutrilog', tables: {} } });
  expect(res.ok()).toBeTruthy();
});

for (const lang of ['en', 'nl'] as const) {
  const T = (en: string, nl: string) => (lang === 'nl' ? nl : en);

  test(`today, a day ahead and a day gone by look different (${lang})`, async ({ page, request }) => {
    const errors = collectErrors(page);
    await request.put('/api/profile', { data: { name: 'Test', language: lang, timeZone: '' } });
    const today: string = (await (await request.get('/api/info')).json()).today;
    const main = page.getByRole('main');
    const back = page.getByRole('link', { name: T('Back to today', 'Naar vandaag') });

    await page.goto('/diary');
    await expect(main).toHaveClass(/day-today/);
    await expect(back).toHaveCount(0);

    await page.goto(`/diary/${addDays(today, 3)}`);
    await expect(main).toHaveClass(/day-future/);
    await expect(page.getByText(T('in 3 days', 'over 3 dagen'))).toBeVisible();

    await page.goto(`/diary/${addDays(today, -1)}`);
    await expect(main).toHaveClass(/day-past/);
    await expect(page.getByRole('heading', { name: T('Yesterday', 'Gisteren'), level: 1 })).toBeVisible();

    // Logging on another day names that day, in the sheet's title and after adding.
    await page.getByRole('region', { name: T('Breakfast', 'Ontbijt'), exact: true }).getByRole('button', { name: T('Add food', 'Eten toevoegen') }).click();
    const sheet = page.getByRole('dialog');
    await expect(sheet.getByRole('heading', { name: T('Add to breakfast · yesterday', 'Toevoegen aan ontbijt · gisteren') })).toBeVisible();
    await sheet.getByRole('button', { name: T('Quick add', 'Snel toevoegen') }).click();
    await sheet.getByLabel(T('Energy (kcal)', 'Energie (kcal)')).fill('250');
    await sheet.getByRole('button', { name: T('Add', 'Toevoegen'), exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: T('Logged for yesterday', 'Gelogd voor gisteren') })).toBeVisible();

    await back.click();
    await expect(page).toHaveURL(/\/diary$/);
    await expect(main).toHaveClass(/day-today/);
    expect(errors).toEqual([]);
  });
}
