#!/usr/bin/env node
/** Финальные скрины indigo @ 390x844 → /opt/cursor/artifacts/indigo_final */
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { chromium } from 'playwright';

const BASE = process.env.BASE_URL || 'http://127.0.0.1:3000';
const BOT = process.env.TELEGRAM_BOT_TOKEN || '123456:ABCDEF-local-dev-token';
const OUT = '/opt/cursor/artifacts/indigo_final';
fs.mkdirSync(OUT, { recursive: true });

function makeInitData() {
  const user = { id: 10001, first_name: 'Мария', username: 'maria_demo', language_code: 'ru' };
  const authDate = Math.floor(Date.now() / 1000);
  const params = new URLSearchParams();
  params.set('user', JSON.stringify(user));
  params.set('auth_date', String(authDate));
  params.set('query_id', 'AAEdemoLocalQuery');
  const keys = [...params.keys()].sort();
  const dataCheckString = keys.map((k) => `${k}=${params.get(k)}`).join('\n');
  const secretKey = crypto.createHmac('sha256', 'WebAppData').update(BOT).digest();
  const hash = crypto.createHmac('sha256', secretKey).update(dataCheckString).digest('hex');
  params.set('hash', hash);
  return params.toString();
}

async function shot(page, name) {
  const file = path.join(OUT, `${name}.png`);
  await page.waitForTimeout(350);
  await page.screenshot({ path: file, fullPage: false });
  console.log('saved', file);
}

async function main() {
  const initData = makeInitData();
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
  });
  await context.route('**/telegram.org/**', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/javascript',
      body: `window.Telegram={WebApp:{initData:${JSON.stringify(initData)},initDataUnsafe:{user:{id:10001,first_name:'Мария',username:'maria_demo'}},ready(){},expand(){},close(){},MainButton:{},BackButton:{},HapticFeedback:{}}};`,
    });
  });
  const page = await context.newPage();

  await page.goto(BASE + '/', { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('text=Привет', { timeout: 15000 });
  await page.evaluate(() => {
    document.documentElement.setAttribute('data-theme', 'light');
    localStorage.setItem('cs-theme', 'light');
    localStorage.removeItem('cs-palette');
  });
  await page.waitForTimeout(400);
  await shot(page, 'mini_event');

  await page.locator('nav.cs-bottom-nav button', { hasText: 'Профиль' }).click();
  await page.waitForTimeout(900);
  await page.evaluate(() => window.scrollTo(0, 0));
  await shot(page, 'mini_profile');

  await page.evaluate(() => {
    document.documentElement.setAttribute('data-theme', 'dark');
    localStorage.setItem('cs-theme', 'dark');
  });
  await page.locator('nav.cs-bottom-nav button', { hasText: 'Мероприятия' }).click();
  await page.waitForTimeout(500);
  await shot(page, 'mini_event_dark');

  await page.evaluate(() => {
    document.documentElement.setAttribute('data-theme', 'light');
    localStorage.setItem('cs-theme', 'light');
  });
  await page.goto(BASE + '/admin', { waitUntil: 'networkidle' });
  const loggedIn = (await page.getByRole('button', { name: /^Выйти$/i }).count()) > 0;
  if (!loggedIn) {
    await page.getByPlaceholder('Логин').fill('demo_admin');
    await page.getByPlaceholder('Пароль').fill('demo1234');
    await page.getByRole('button', { name: /Войти/i }).first().click();
    await page.waitForSelector('button:text("Выйти")', { timeout: 10000 });
  }
  const home = page.locator('button', { hasText: 'Главная' }).first();
  if (await home.count()) await home.click();
  await page.waitForTimeout(600);
  await shot(page, 'admin_home');

  await browser.close();
  console.log('done', OUT);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
