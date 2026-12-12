import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

async function signIn(page, locale = 'en') {
  await page.goto('/' + locale);
  const turkish = locale === 'tr';
  await page.getByLabel(turkish ? 'Hesap' : 'Account').fill('dispatcher');
  await page.getByLabel(turkish ? 'Parola' : 'Password').fill(process.env.DISPATCHER_PASSWORD ?? '');
  await page.getByRole('button', { name: turkish ? 'Giriş yap' : 'Sign in', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: turkish ? 'Sevkiyat olayları' : 'Exception desk' })).toBeVisible();
}

test('an operator can receive, deduplicate, assign and resolve a shipment', async ({ page }) => {
  await signIn(page);
  const simulator = page.locator('.simulator');
  await simulator.getByLabel('Scenario').selectOption('damaged');
  await simulator.getByRole('button', { name: 'Simulate event' }).click();
  await expect(simulator.getByRole('status')).toHaveText('Carrier event accepted.');
  const shipment = simulator.getByRole('link', { name: /View created case/ });
  const tracking = (await shipment.innerText()).split(' · ')[1];
  await simulator.getByRole('button', { name: 'Replay last event' }).click();
  await expect(simulator.getByRole('status')).toHaveText('Duplicate event ignored.');
  await expect(page.locator('.records').getByRole('link', { name: new RegExp(tracking) })).toHaveCount(1);
  await shipment.click();
  await expect(page.getByRole('heading', { level: 1, name: tracking })).toBeVisible();
  await expect(page.getByText('Assign this case to an operator before resolving it.')).toBeVisible();
  await page.getByLabel('Assignee', { exact: true }).selectOption('deniz');
  await page.getByLabel('Assignment note (optional)').fill('Carrier confirmed package damage.');
  await page.getByRole('button', { name: 'Assign exception' }).click();
  await expect(page.getByText('Assignment saved.')).toBeVisible();
  await page.getByLabel('Resolution note').fill('Replacement shipment booked.');
  await page.getByRole('button', { name: 'Resolve exception' }).click();
  await expect(page.getByText('Exception resolved.', { exact: true })).toBeVisible();
  await expect(page.getByText('Replacement shipment booked.')).toBeVisible();
  await page.getByRole('link', { name: /Türkçe/ }).click();
  await expect(page.locator('html')).toHaveAttribute('lang', 'tr');
  await expect(page.getByRole('heading', { name: 'Olay geçmişi' })).toBeVisible();
  await expect(page.getByRole('heading', { level: 1, name: tracking })).toBeVisible();
});

test('the Turkish queue supports narrow screens and persistent filters', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page, 'tr');
  await page.getByLabel('Takip no, olay no veya taşıyıcı ara').fill('FRT-48215');
  await page.getByLabel('Olay türü', { exact: true }).selectOption('damaged');
  await page.getByRole('button', { name: 'Filtrele', exact: true }).click();
  const queue = page.locator('.records');
  await expect(queue.getByRole('link')).toHaveCount(1);
  await expect(queue.getByRole('link')).toContainText('FRT-48215');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.getByRole('link', { name: /English/ }).click();
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await expect(queue.getByRole('link')).toHaveCount(1);
  await expect(queue.getByRole('link')).toContainText('FRT-48215');
  await expect(page.getByLabel('Exception', { exact: true })).toHaveValue('damaged');
});

test('the dashboard provides a skip link and passes automated accessibility checks', async ({ page }) => {
  await signIn(page);
  await page.reload();
  await expect(page.getByRole('heading', { level: 1, name: 'Exception desk' })).toBeVisible();
  await expect(page.locator('.hero img')).toHaveJSProperty('complete', true);
  expect(await page.locator('.hero img').evaluate((image) => image.naturalWidth)).toBeGreaterThan(0);
  await page.keyboard.press('Tab');
  await expect(page.getByRole('link', { name: 'Skip to content' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('main')).toBeFocused();
  const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  expect(results.violations).toEqual([]);
});
