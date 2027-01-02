// The AI flows against a fake AI provider (e2e/fake-ai.mjs), in both languages: describe a meal, confirm the
// matched lines (one product, one AI estimate), and apply a coach suggestion through the target engine.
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

  test(`describe a meal and apply a coach suggestion (${lang})`, async ({ page, request }) => {
    const errors = collectErrors(page);
    await request.put('/api/profile', {
      data: { name: 'Test', language: lang, timeZone: '', sex: 'male', age: 40, heightCm: 180, weightKg: 80, neat: 1.4, phase: 'cut', ratePctPerWeek: 0.5 },
    });
    await request.post('/api/products', {
      data: { nameEn: 'Test bread', nameNl: 'Testbrood', per100: { kcal: 240, protein: 10, carbs: 40, sugars: 3, fat: 3, satFat: 0.5, fibre: 7, salt: 1.1 } },
    });

    // Describe breakfast; the AI's foods come back matched to products here.
    await page.goto('/diary');
    await page.getByRole('region', { name: T('Breakfast', 'Ontbijt'), exact: true }).getByRole('button', { name: T('Add food', 'Eten toevoegen') }).click();
    const sheet = page.getByRole('dialog');
    await sheet.getByRole('button', { name: T('Describe', 'Beschrijven') }).click();
    await sheet.getByRole('textbox').fill(T('two slices of test bread and a dragon fruit', 'twee sneetjes testbrood en een drakenvrucht'));
    await sheet.getByRole('button', { name: T('Read', 'Lezen'), exact: true }).click();

    const bread = sheet.getByLabel(T('test bread', 'testbrood'), { exact: true });
    // Your own product is the first match (the synthetic NEVO bread from another test may be offered too).
    await expect(bread.getByRole('button', { name: T('Test bread Mine', 'Testbrood Eigen'), exact: true })).toHaveAttribute('aria-pressed', 'true');
    const fruit = sheet.getByLabel(T('dragon fruit', 'drakenvrucht'), { exact: true });
    await expect(fruit.getByRole('button', { name: new RegExp(T('AI estimate', 'AI-schatting')) })).toHaveAttribute('aria-pressed', 'true');
    await sheet.getByRole('button', { name: T('Log 2 · 258 kcal', '2 loggen · 258 kcal') }).click();

    await expect(page.getByRole('region', { name: T('Total of the day', 'Totaal van de dag') })).toContainText('1724 / 1982 kcal');
    await expect(page.getByRole('button', { name: new RegExp(T('dragon fruit', 'drakenvrucht')) })).toContainText(T('AI estimate', 'AI-schatting'));

    // The coach looks up what was logged.
    await page.getByRole('navigation', { name: T('Main menu', 'Hoofdmenu') }).getByRole('link', { name: 'Coach' }).click();
    await expect(page.getByText(T('What it looks up is sent to your AI provider.', 'Wat hij opzoekt, gaat naar je AI-provider.'))).toBeVisible();
    await page.getByRole('button', { name: T('Which foods give me the most calories?', 'Waar krijg ik de meeste calorieën van?') }).click();
    await expect(page.getByText(T('Mostly from Test bread: 168 kcal.', 'Vooral van Testbrood: 168 kcal.'))).toBeVisible();

    // It suggests a slower cut; Apply shows what the target engine makes of it; Confirm saves it.
    await page.getByRole('button', { name: T('How am I doing?', 'Hoe gaat het?') }).click();
    const suggestion = page.getByRole('region', { name: T('Suggestion', 'Voorstel') }).or(page.locator('.suggestion'));
    await expect(suggestion).toContainText(T('lose fat, 0.25 % a week', 'afvallen, 0,25 % per week'));
    await suggestion.getByRole('button', { name: T('Apply…', 'Toepassen…') }).click();
    await expect(suggestion).toContainText(T('from 1982 kcal to 2202 kcal', 'van 1982 kcal naar 2202 kcal'));
    await suggestion.getByRole('button', { name: T('Confirm', 'Bevestigen') }).click();
    await expect(page.getByText(T('Your phase is changed', 'Je fase is aangepast'))).toBeVisible();
    const profile = await (await request.get('/api/profile')).json();
    expect(profile.profile.ratePctPerWeek).toBe(0.25);

    expect(errors).toEqual([]);
  });
}

// A 1×1 PNG: the fake AI doesn't look at it, the browser only has to be able to resize it.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

for (const lang of ['en', 'nl'] as const) {
  const T = (en: string, nl: string) => (lang === 'nl' ? nl : en);

  test(`a new product from a photo of its nutrition label (${lang})`, async ({ page, request }) => {
    const errors = collectErrors(page);
    await request.put('/api/profile', { data: { name: 'Test', language: lang, timeZone: '' } });
    await page.goto('/diary');
    await page.getByRole('region', { name: T('Snacks', 'Tussendoortjes'), exact: true }).getByRole('button', { name: T('Add food', 'Eten toevoegen') }).click();
    const sheet = page.getByRole('dialog');
    await sheet.getByRole('button', { name: T('New', 'Nieuw') }).click();
    await sheet.getByLabel(T('Photo of the nutrition label', 'Foto van het voedingsetiket')).setInputFiles({ name: 'label.png', mimeType: 'image/png', buffer: PNG });

    await expect(sheet.getByText(T('Read from the photo.', 'Gelezen van de foto.'), { exact: false })).toBeVisible();
    await expect(sheet.getByLabel(T('Name', 'Naam'), { exact: true })).toHaveValue(T('Test granola bar', 'Testmueslireep'));
    await expect(sheet.getByLabel(T('Brand', 'Merk'))).toHaveValue('Testmerk');
    await expect(sheet.getByLabel(T('Energy (kcal)', 'Energie (kcal)'))).toHaveValue('380');
    await expect(sheet.getByLabel(T('Fat (g)', 'Vet (g)'))).toHaveValue(T('9.8', '9,8'));
    await expect(sheet.getByLabel(T('Serving name', 'Naam van de portie'))).toHaveValue(T('1 bar', '1 reep'));
    await sheet.getByRole('button', { name: T('Save', 'Opslaan'), exact: true }).click();

    // Saved, it opens the amount sheet with the serving from the label.
    await expect(sheet.getByRole('heading', { name: T('Test granola bar', 'Testmueslireep') })).toBeVisible();
    await sheet.getByRole('button', { name: T('Add', 'Toevoegen'), exact: true }).click();
    await expect(page.getByRole('region', { name: T('Total of the day', 'Totaal van de dag') })).toContainText('133 kcal');
    expect(errors).toEqual([]);
  });
}

/** A stand-in for the browser's speech recognition that "hears" `said` (none: the browser has no speech recognition). */
function fakeSpeech(said: string | null) {
  const w = window as unknown as Record<string, unknown>;
  delete w.SpeechRecognition;
  delete w.webkitSpeechRecognition;
  if (said === null) return;
  w.webkitSpeechRecognition = class {
    lang = '';
    onresult: ((e: unknown) => void) | null = null;
    onerror: ((e: unknown) => void) | null = null;
    onend: (() => void) | null = null;
    start() {
      setTimeout(() => {
        this.onresult?.({ results: [{ isFinal: true, 0: { transcript: said } }] });
        this.onend?.();
      }, 50);
    }
    stop() {}
    abort() {}
  };
}

for (const lang of ['en', 'nl'] as const) {
  const T = (en: string, nl: string) => (lang === 'nl' ? nl : en);

  test(`speak a meal, and the keyboard's microphone without speech recognition (${lang})`, async ({ page, request }) => {
    const errors = collectErrors(page);
    await request.put('/api/profile', { data: { name: 'Test', language: lang, timeZone: '' } });
    await request.post('/api/products', {
      data: { nameEn: 'Test bread', nameNl: 'Testbrood', per100: { kcal: 240, protein: 10, carbs: 40, sugars: 3, fat: 3, satFat: 0.5, fibre: 7, salt: 1.1 } },
    });
    await page.addInitScript(fakeSpeech, T('two slices of test bread and a dragon fruit', 'twee sneetjes testbrood en een drakenvrucht'));
    await page.goto('/diary');
    const sheet = page.getByRole('dialog');
    await page.getByRole('region', { name: T('Lunch', 'Lunch'), exact: true }).getByRole('button', { name: T('Add food', 'Eten toevoegen') }).click();
    await sheet.getByRole('button', { name: T('Speak', 'Inspreken') }).click();
    // Heard, read by the AI right away, matched: confirm and log.
    await sheet.getByRole('button', { name: T('Log 2 · 258 kcal', '2 loggen · 258 kcal') }).click();
    await expect(page.getByRole('region', { name: T('Lunch', 'Lunch'), exact: true })).toContainText(T('Test bread', 'Testbrood'));

    // A browser without speech recognition: the keyboard's microphone, in the focused field.
    await page.addInitScript(fakeSpeech, null);
    await page.reload();
    await page.getByRole('region', { name: T('Dinner', 'Avondeten'), exact: true }).getByRole('button', { name: T('Add food', 'Eten toevoegen') }).click();
    await sheet.getByRole('button', { name: T('Speak', 'Inspreken') }).click();
    await expect(sheet.getByText(T('Tap the microphone on your keyboard', 'Tik op de microfoon van je toetsenbord'), { exact: false })).toBeVisible();
    await expect(sheet.getByRole('textbox')).toBeFocused();
    expect(errors).toEqual([]);
  });
}

test('the AI settings page shows AI on, the key only as a hint', async ({ page }) => {
  await page.goto('/ai');
  await expect(page.getByText('AI is on')).toBeVisible();
  await expect(page.getByText('e2e-not-a-real-key')).toHaveCount(0);
});
