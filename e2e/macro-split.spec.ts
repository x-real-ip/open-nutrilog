// Your own macro split in %, in both languages: the grams show while typing, and Today uses them.
import { expect, test } from '@playwright/test';

test.beforeEach(async ({ request }) => {
  const res = await request.post('/api/import/json', { data: { app: 'open-nutrilog', tables: {} } });
  expect(res.ok()).toBeTruthy();
});

for (const lang of ['en', 'nl'] as const) {
  const T = (en: string, nl: string) => (lang === 'nl' ? nl : en);

  test(`own macro split (${lang})`, async ({ page, request }) => {
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
    await request.put('/api/profile', {
      data: { name: 'Test', language: lang, timeZone: '', sex: 'male', age: 40, heightCm: 180, weightKg: 80, neat: 1.4, phase: 'cut', ratePctPerWeek: 0.5 },
    });
    await page.goto('/profile');
    const macros = page.getByRole('region', { name: T('Macros', 'Macro’s'), exact: true });
    // The target has to be there first: the split starts from what the macros are now (160 g protein of 1982 kcal).
    await expect(page.locator('.what-if .big')).toHaveText('1982 kcal');
    await macros.getByRole('button', { name: T('My own split (%)', 'Eigen verhouding (%)') }).click();
    const protein = macros.getByLabel(T('Protein (%)', 'Eiwit (%)'));
    const carbs = macros.getByLabel(T('Carbohydrates (%)', 'Koolhydraten (%)'));
    await expect(protein).toHaveValue('32');
    await expect(carbs).toHaveValue('43');

    // Grams follow while typing, also before it adds up to 100 %.
    await protein.fill('40');
    await expect(macros.locator('[data-macro=protein]')).toHaveText('198 g');
    await expect(macros.getByRole('status')).toContainText(T('Total 108 % (has to be 100 %)', 'Totaal 108 % (moet 100 % zijn)'));
    await macros.getByRole('button', { name: T('Make carbohydrates 35 %', 'Maak koolhydraten 35 %') }).click();
    await expect(carbs).toHaveValue('35');
    await expect(macros.locator('[data-macro=carbs]')).toHaveText('173 g');
    await expect(macros.locator('[data-macro=fat]')).toHaveText('55 g');
    await expect(macros).toContainText(T('Protein is then 2.5 g per kg.', 'Eiwit is dan 2,5 g per kg.'));

    await Promise.all([
      page.waitForResponse((r) => r.url().endsWith('/api/profile') && r.request().method() === 'PUT' && r.ok()),
      page.getByRole('button', { name: T('Save', 'Opslaan'), exact: true }).click(),
    ]);
    await page.goto('/today');
    await expect(page.getByRole('meter', { name: T('Protein', 'Eiwit') })).toHaveAttribute('aria-valuemax', '198');
    expect(errors).toEqual([]);
  });
}
