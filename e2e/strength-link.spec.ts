// What the link with Open Strength adds: activities in today's target, the setting for them, and the pace advice.
import { expect, test } from '@playwright/test';

// The other app is faked in the browser; a service worker would fetch past the fake.
test.use({ serviceWorkers: 'block' });

for (const lang of ['en', 'nl'] as const) {
  const T = (en: string, nl: string) => (lang === 'nl' ? nl : en);

  test(`activities and pace advice from Open Strength (${lang})`, async ({ page, request }) => {
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
    expect((await request.post('/api/import/json', { data: { app: 'open-nutrilog', tables: {} } })).ok()).toBeTruthy();
    await request.put('/api/profile', {
      data: { name: 'Test', language: lang, timeZone: '', sex: 'male', age: 40, heightCm: 180, weightKg: 80, neat: 1.4, phase: 'cut', ratePctPerWeek: 0.5 },
    });
    let paceAdvice: unknown = { text: T('Your strength is down 4 %.', 'Je kracht is 4 % gedaald.'), suggestion: { phase: 'cut', ratePctPerWeek: 0.25 } };
    await page.route('**/api/linked/strength', (route) => route.fulfill({ json: { status: 'ok', todayWorkouts: [], pendingWeights: 0, paceAdvice } }));
    await page.route('**/api/targets/2*', async (route) => {
      const response = await route.fetch();
      const body = await response.json();
      if (body.target) Object.assign(body.target, { kcal: body.target.kcal + 309, burnKcal: body.target.burnKcal + 309, activityKcal: 309, activities: [{ name: 'Cycling, commute', minutes: 40 }] });
      await route.fulfill({ response, json: body });
    });

    await page.goto('/today');
    const budget = page.getByRole('region', { name: T('Today’s budget', 'Budget van vandaag') });
    await expect(budget).toContainText(T('incl. 309 kcal activities', 'incl. 309 kcal activiteiten'));
    await expect(budget).toContainText('Cycling, commute 40 min');
    await expect(page.getByRole('region', { name: T('Energy balance', 'Energiebalans') })).toContainText(T('+ other activities 309 kcal', '+ andere activiteiten 309 kcal'));

    // The advice changes nothing until it is confirmed.
    const strength = page.getByRole('region', { name: T('Your strength', 'Je kracht') });
    await expect(strength).toContainText(T('Suggestion: lose fat, 0.25 % a week', 'Voorstel: afvallen, 0,25 % per week'));
    await page.screenshot({ path: `test-results/shots/today-${lang}-${test.info().project.name}.png`, fullPage: true });
    await strength.getByRole('button', { name: T('Apply…', 'Toepassen…') }).click();
    expect((await (await request.get('/api/profile')).json()).profile.ratePctPerWeek).toBe(0.5);
    const answered = page.waitForResponse((r) => r.url().endsWith('/api/pace-advice/answered') && r.ok());
    await strength.getByRole('button', { name: T('Confirm', 'Bevestigen') }).click();
    await answered;
    expect((await (await request.get('/api/profile')).json()).profile.ratePctPerWeek).toBe(0.25);

    // Hiding it asks the server again, which stays quiet.
    await page.reload();
    await expect(strength).toBeVisible();
    paceAdvice = null;
    await strength.getByRole('button', { name: T('Hide for three weeks', 'Drie weken verbergen') }).click();
    await expect(strength).toHaveCount(0);

    // The setting is on the profile page while the apps are linked.
    await page.goto('/profile');
    const count = page.getByLabel(T('Count cycling, running and other activities too', 'Tel fietsen, hardlopen en andere activiteiten ook mee'));
    await expect(count).toBeChecked();
    await count.uncheck();
    await page.getByRole('region', { name: 'Open Strength' }).screenshot({ path: `test-results/shots/profile-${lang}-${test.info().project.name}.png` });
    await Promise.all([
      page.waitForResponse((r) => r.url().endsWith('/api/profile') && r.request().method() === 'PUT' && r.ok()),
      page.getByRole('button', { name: T('Save', 'Opslaan'), exact: true }).click(),
    ]);
    expect((await (await request.get('/api/profile')).json()).profile.countActivities).toBe(false);
    expect(errors).toEqual([]);
  });
}
