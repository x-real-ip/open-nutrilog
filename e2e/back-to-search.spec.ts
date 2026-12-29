// Picking the wrong product, in both languages: back from the amount sheet to the search or list as you left it, and
// the energy of one piece in those lists.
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
  const per100 = (kcal: number) => ({ kcal, protein: null, carbs: null, sugars: null, fat: null, satFat: null, fibre: null, salt: null });

  test(`back to the search and the lists (${lang})`, async ({ page, request }) => {
    const errors = collectErrors(page);
    await request.put('/api/profile', { data: { name: 'Test', language: lang, timeZone: '' } });
    // Enough results to scroll.
    for (let i = 10; i < 30; i++) await request.post('/api/products', { data: { nameEn: `Testroll ${i}`, nameNl: `Testroll ${i}`, per100: per100(300) } });

    const sheet = page.getByRole('dialog');
    const search = sheet.getByLabel(T('Search foods', 'Zoek een product'));
    const back = sheet.getByRole('button', { name: T('Back', 'Terug'), exact: true });
    const amount = sheet.getByLabel(T('Amount', 'Hoeveelheid'));
    const breakfast = page.getByRole('region', { name: T('Breakfast', 'Ontbijt'), exact: true });
    const addFood = () => breakfast.getByRole('button', { name: T('Add food', 'Eten toevoegen') }).click();
    const scrollTop = () => sheet.evaluate((el) => el.scrollTop);
    const noSheetInHistory = () => page.waitForFunction(() => !(history.state as { nutrilogSheet?: number } | null)?.nutrilogSheet);

    await page.goto('/today');
    await page.getByRole('navigation', { name: T('Main menu', 'Hoofdmenu') }).getByRole('link', { name: T('Diary', 'Dagboek') }).click();
    await addFood();
    await search.fill('testroll');
    // The lists make way for the results (My foods holds the same 20).
    await expect(sheet.getByRole('tab')).toHaveCount(0);
    const rows = sheet.getByRole('button', { name: /Testroll/ });
    // Far enough down to need scrolling, not at the very end.
    const picked = rows.nth(15);
    await expect(rows).toHaveCount(20);
    let searches = 0;
    page.on('request', (r) => r.url().includes('/api/products/search') && searches++);

    // The back button: the same query, results and scroll position, without a new search.
    // Measured at the tap itself: the sheet still moves a little for the search field, and for the click.
    await sheet.evaluate((el) => el.addEventListener('click', () => (document.body.dataset.scrolled = String(el.scrollTop)), true));
    await picked.click();
    const before = Number(await page.evaluate(() => document.body.dataset.scrolled));
    expect(before).toBeGreaterThan(0);
    await expect(amount).toBeVisible();
    // Starred here: the list shows it.
    await sheet.getByRole('button', { name: T('Favourite', 'Favoriet') }).click();
    await expect(sheet.getByRole('button', { name: T('Favourite', 'Favoriet') })).toHaveAttribute('aria-pressed', 'true');
    await back.click();
    await expect(search).toHaveValue('testroll');
    await expect(rows).toHaveCount(20);
    await expect(picked.getByLabel(T('Favourite', 'Favoriet'))).toBeVisible();
    expect(Math.abs((await scrollTop()) - before)).toBeLessThan(3);

    // The phone's back button does the same, then closes the search, then leaves the page.
    await picked.click();
    await expect(amount).toBeVisible();
    await page.goBack();
    await expect(search).toHaveValue('testroll');
    await expect(rows).toHaveCount(20);
    expect(searches).toBe(0);
    await page.goBack();
    await expect(sheet).toHaveCount(0);
    await expect(page).toHaveURL(/\/diary$/);

    // A new "add food" starts empty; a product from a tab goes back to that tab.
    await addFood();
    await expect(search).toHaveValue('');
    await sheet.getByRole('tab', { name: T('My foods', 'Mijn producten') }).click();
    await rows.first().click();
    await back.click();
    await expect(sheet.getByRole('tab', { name: T('My foods', 'Mijn producten') })).toHaveAttribute('aria-selected', 'true');
    await expect(rows).toHaveCount(20);

    // After logging, the diary is back with nothing of the sheets left in the history.
    await rows.first().click();
    await sheet.getByRole('button', { name: T('Add', 'Toevoegen'), exact: true }).click();
    await expect(sheet).toHaveCount(0);
    await noSheetInHistory();
    await addFood();
    await expect(search).toHaveValue('');
    await page.goBack();
    await expect(sheet).toHaveCount(0);

    // An entry in the diary has no back button and closes to the diary.
    await breakfast.getByRole('button', { name: /Testroll/ }).click();
    await expect(amount).toBeVisible();
    await expect(back).toHaveCount(0);
    await page.goBack();
    await expect(sheet).toHaveCount(0);
    await expect(page).toHaveURL(/\/diary$/);
    await page.goBack();
    await expect(page).toHaveURL(/\/today$/);
    expect(errors).toEqual([]);
  });

  test(`energy per piece in the lists (${lang})`, async ({ page, request }) => {
    const errors = collectErrors(page);
    await request.put('/api/profile', { data: { name: 'Test', language: lang, timeZone: '' } });
    const add = (name: string, data: object) => request.post('/api/products', { data: { nameEn: name, nameNl: name, ...data } });
    await add('Testfood bread', { per100: per100(240), servings: [{ label: '1 slice', grams: 35 }, { label: '1 bun', grams: 62.5 }] });
    await add('Testfood drink', { unit: 'ml', per100: per100(42), servings: [{ label: '250 ml', grams: 250 }] });
    await add('Testfood pastry', { per100: per100(360) });

    const sheet = page.getByRole('dialog');
    const row = (name: string) => sheet.getByRole('button', { name: new RegExp(`^${name}`) });
    const breakfast = page.getByRole('region', { name: T('Breakfast', 'Ontbijt'), exact: true });
    const addFood = async () => {
      await breakfast.getByRole('button', { name: T('Add food', 'Eten toevoegen') }).click();
      await sheet.getByLabel(T('Search foods', 'Zoek een product')).fill('testfood');
    };
    await page.goto('/diary');
    await addFood();
    await expect(row('Testfood bread')).toContainText('1 slice (35 g) · 84 kcal · 240 kcal / 100 g');
    // A name that is the weight itself isn't repeated.
    await expect(row('Testfood drink')).toContainText('250 ml · 105 kcal · 42 kcal / 100 ml');
    await expect(row('Testfood pastry')).toContainText('360 kcal / 100 g');
    await expect(row('Testfood pastry')).not.toContainText('·');

    // No piece yet: add its weight from the amount sheet, and the list you go back to shows it.
    await row('Testfood pastry').click();
    await sheet.getByRole('button', { name: T('Add the weight of one piece', 'Gewicht per stuk toevoegen') }).click();
    await expect(sheet.getByLabel(T('Serving name', 'Naam van de portie'))).toHaveValue(T('1 piece', '1 stuk'));
    await expect(sheet.getByLabel(T('Grams', 'Gram'))).toBeFocused();
    await sheet.getByLabel(T('Grams', 'Gram')).fill('75');
    await sheet.getByRole('button', { name: T('Save', 'Opslaan'), exact: true }).click();
    await expect(sheet.getByRole('button', { name: T('1 piece', '1 stuk'), exact: true })).toHaveAttribute('aria-pressed', 'true');
    await expect(sheet.getByText('270 kcal')).toBeVisible();
    await sheet.getByRole('button', { name: T('Back', 'Terug'), exact: true }).click();
    await expect(row('Testfood pastry')).toContainText(T('1 piece (75 g) · 270 kcal', '1 stuk (75 g) · 270 kcal'));

    // The serving you logged last is the one shown.
    await row('Testfood bread').click();
    await sheet.getByRole('button', { name: '1 bun', exact: true }).click();
    await sheet.getByRole('button', { name: T('Add', 'Toevoegen'), exact: true }).click();
    await expect(breakfast).toContainText('150 kcal');
    await addFood();
    await expect(row('Testfood bread')).toContainText(T('1 bun (62.5 g) · 150 kcal', '1 bun (62,5 g) · 150 kcal'));
    if (process.env.SHOTS) await page.waitForTimeout(500), await page.screenshot({ path: `${process.env.SHOTS}/list-${lang}-${test.info().project.name}.png` });
    await row('Testfood bread').click();
    if (process.env.SHOTS) await page.waitForTimeout(500), await page.screenshot({ path: `${process.env.SHOTS}/amount-${lang}-${test.info().project.name}.png` });
    expect(errors).toEqual([]);
  });
}
