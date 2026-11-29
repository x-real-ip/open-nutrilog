// Going over the day's target in the diary is plain to see, in both languages: the total turns red, a bar runs on
// in red past the target, and a line says by how much.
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

for (const lang of ['en', 'nl'] as const) {
  const T = (en: string, nl: string) => (lang === 'nl' ? nl : en);

  test(`the diary shows clearly when the day's target is passed (${lang})`, async ({ page, request }) => {
    const errors = collectErrors(page);
    await request.put('/api/profile', {
      data: { name: 'Test', language: lang, timeZone: '', sex: 'male', age: 40, heightCm: 180, weightKg: 80, neat: 1.4, phase: 'maintain', kcalOverride: 2000 },
    });
    const total = page.getByRole('region', { name: T('Total of the day', 'Totaal van de dag') });
    const quickAdd = async (kcal: string) => {
      await page.getByRole('region', { name: T('Dinner', 'Avondeten'), exact: true }).getByRole('button', { name: T('Add food', 'Eten toevoegen') }).click();
      const sheet = page.getByRole('dialog');
      await sheet.getByRole('button', { name: T('Quick add', 'Snel toevoegen') }).click();
      await sheet.getByLabel(T('Energy (kcal)', 'Energie (kcal)')).fill(kcal);
      await sheet.getByRole('button', { name: T('Add', 'Toevoegen'), exact: true }).click();
      await expect(sheet).toHaveCount(0);
    };

    await page.goto('/diary');
    await expect(total).toContainText('/ 2');
    await quickAdd('1500');
    await expect(total.getByText(T('500 kcal left', 'nog 500 kcal'))).toBeVisible();
    await expect(total).not.toHaveClass(/\bover\b/);

    await quickAdd('800');
    await expect(total.getByText(T('300 kcal over your target', '300 kcal boven je doel'))).toBeVisible();
    await expect(total).toHaveClass(/\bover\b/);
    await expect(total.locator('.kcal-bar .past')).toBeVisible();
    expect(errors).toEqual([]);
  });
}
