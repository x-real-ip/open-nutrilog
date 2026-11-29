// Importing a weight history (e.g. copied from FatSecret), in both languages: paste, check the preview, import.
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

  test(`import a weight history (${lang})`, async ({ page, request }) => {
    const errors = collectErrors(page);
    await request.put('/api/profile', { data: { name: 'Test', language: lang, timeZone: '' } });
    const today: string = (await (await request.get('/api/info')).json()).today;
    const [a, b, c] = [addDays(today, -40), addDays(today, -20), addDays(today, -1)];
    const dmy = (d: string) => `${d.slice(8, 10)}-${d.slice(5, 7)}-${d.slice(0, 4)}`;
    const pasted = [`Date\tWeight\tChange`, `${a}\t84.2 kg\t`, `${dmy(b)}\t83,1 kg\t-1,1 kg`, `${c} 81.9 kg BMI 25.3`, 'some other line 12'].join('\n');

    await page.goto('/profile');
    await page.getByRole('button', { name: T('Import weigh-ins (FatSecret, CSV)…', 'Wegingen importeren (FatSecret, CSV)…') }).click();
    const sheet = page.getByRole('dialog');
    await sheet.getByLabel(T('Weight history', 'Gewichtsgeschiedenis'), { exact: true }).fill(pasted);
    await expect(sheet.getByRole('region', { name: T('Preview', 'Voorbeeld') })).toContainText(T('Found 3 weigh-ins', '3 wegingen gevonden'));
    await expect(sheet).toContainText(T('1 lines skipped', '1 regels overgeslagen'));
    await sheet.getByRole('button', { name: T('Import 3 weigh-ins', '3 wegingen importeren') }).click();
    await expect(sheet).toHaveCount(0);

    const { entries } = await (await request.get('/api/body-weights')).json();
    expect(entries.map((e: { date: string; weightKg: number }) => [e.date, e.weightKg])).toEqual([
      [a, 84.2],
      [b, 83.1],
      [c, 81.9],
    ]);
    // The profile's weight follows the latest weigh-in.
    await expect(page.getByLabel(T('Weight (kg)', 'Gewicht (kg)'), { exact: true })).toHaveValue(T('81.9', '81,9'));

    await page.goto('/progress');
    const weight = page.getByRole('region', { name: T('Body weight', 'Lichaamsgewicht') });
    await expect(weight).toContainText(T('81.9 kg', '81,9 kg'));
    await expect(weight.getByRole('img', { name: T('Weight', 'Gewicht'), exact: true })).toBeVisible();

    // An older weigh-in: the chart opens on the shortest period with weigh-ins, and "All" reaches it, dated with its year.
    const old = addDays(today, -500);
    await request.post('/api/body-weights/import', { data: { entries: [{ date: old, weightKg: 90 }] } });
    await page.reload();
    await expect(weight.getByRole('button', { name: T('3 months', '3 maanden') })).toHaveAttribute('aria-pressed', 'true');
    await weight.getByRole('button', { name: T('All', 'Alles'), exact: true }).click();
    await expect(weight).toContainText(new RegExp(`${T('from', 'sinds')} \\d+ \\S+ ${old.slice(0, 4)}`));
    expect(errors).toEqual([]);
  });
}
