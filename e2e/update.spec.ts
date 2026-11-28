// A new release while the app stays open: coming back to it shows a bar to update, which reloads the app.
import { expect, test } from '@playwright/test';

// The service worker would answer /api/info itself, past the test's stand-in for a new release.
test.use({ serviceWorkers: 'block' });

test.beforeEach(async ({ request }) => {
  const res = await request.post('/api/import/json', { data: { app: 'open-nutrilog', tables: {} } });
  expect(res.ok()).toBeTruthy();
});

for (const lang of ['en', 'nl'] as const) {
  const T = (en: string, nl: string) => (lang === 'nl' ? nl : en);

  test(`a new version shows a bar to update (${lang})`, async ({ page, request }) => {
    await request.put('/api/profile', { data: { name: 'Test', language: lang, timeZone: '' } });
    let released = false;
    await page.route('**/api/info', async (route) => {
      const res = await route.fetch();
      const info = await res.json();
      await route.fulfill({ response: res, json: released ? { ...info, version: '99.0.0' } : info });
    });
    await page.goto('/diary');
    const bar = page.getByRole('status').filter({ hasText: T('A new version is ready', 'Er is een nieuwe versie') });
    await expect(page.getByRole('region', { name: T('Total of the day', 'Totaal van de dag') })).toBeVisible();
    await expect(bar).toHaveCount(0);

    // A release goes out; the app comes back to the front.
    released = true;
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await expect(bar).toBeVisible();
    await bar.getByRole('button', { name: T('Update', 'Bijwerken') }).click();
    await expect(page.getByRole('region', { name: T('Total of the day', 'Totaal van de dag') })).toBeVisible();
    await expect(bar).toHaveCount(0);
  });
}
