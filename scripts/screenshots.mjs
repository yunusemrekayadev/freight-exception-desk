import { mkdir } from 'node:fs/promises';
import { chromium } from '@playwright/test';

try { process.loadEnvFile(); } catch (error) { if (error.code !== 'ENOENT') throw error; }
await mkdir('docs/screenshots', { recursive: true });
const browser = await chromium.launch();
const base = process.env.FREIGHT_TEST_URL ?? 'http://127.0.0.1:4205';
try {
  const desktop = await browser.newPage({ viewport: { width: 1440, height: 1100 }, deviceScaleFactor: 1 });
  await openDesk(desktop, 'en');
  await desktop.screenshot({ path: 'docs/screenshots/desk-en.png', fullPage: true });
  await desktop.locator('.records').getByRole('link', { name: /FRT-48215/ }).click();
  await desktop.getByRole('heading', { name: 'Shipment details' }).waitFor();
  await desktop.screenshot({ path: 'docs/screenshots/case-en.png', fullPage: true });
  const mobile = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, isMobile: true, hasTouch: true });
  await openDesk(mobile, 'tr');
  await mobile.screenshot({ path: 'docs/screenshots/desk-tr-mobile.png', fullPage: true });
} finally { await browser.close(); }

async function openDesk(page, language) {
  const english = language === 'en';
  await page.goto(base + '/' + language);
  await page.getByLabel(english ? 'Account' : 'Hesap').fill('dispatcher');
  await page.getByLabel(english ? 'Password' : 'Parola').fill(process.env.DISPATCHER_PASSWORD ?? '');
  await page.getByRole('button', { name: english ? 'Sign in' : 'Giriş yap', exact: true }).click();
  await page.getByRole('heading', { name: english ? 'Exception desk' : 'Sevkiyat olayları', level: 1 }).waitFor();
  await page.evaluate(async () => { await document.fonts.ready; await document.querySelector('.hero img')?.decode(); });
}
