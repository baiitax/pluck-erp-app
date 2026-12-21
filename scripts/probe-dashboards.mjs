// Smoke-test the two analytical dashboards + the PDF pack against a running dev server.
import { createRequire } from 'node:module';
const require = createRequire('/home/user/pluck-erp-app/');
const { chromium } = require('playwright-core');

const BASE = process.env.BASE_URL ?? "http://localhost:3131";
const USER = process.env.PROBE_USER ?? 'cfo.manual@pluckagro.com';
const PASS = process.env.PROBE_PASS ?? 'MANUAL_PASSWORD_REDACTED';

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH, args: ['--no-sandbox'] });
const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
page.on('console', (m) => { if (m.type() === 'error') errors.push(`console: ${m.text()}`); });

// login
await page.goto(`${BASE}/login`, { waitUntil: 'domcontentloaded', timeout: 180000 });
await page.fill('#login-identifier', USER);
await page.fill('#login-password', PASS);
// The login form is a server action; the button can take a while on a cold
// compile, so submit with a long timeout and then wait for the URL to change.
await page.click('button[type="submit"]', { timeout: 180000, noWaitAfter: true });
await page.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 240000 }).catch(() => {});
console.log('after login:', page.url());

for (const path of ['/', '/dashboard/executive']) {
  errors.length = 0;
  const resp = await page.goto(`${BASE}${path}`, { waitUntil: 'domcontentloaded', timeout: 240000 });
  const title = await page.title();
  const h1 = await page.locator('h1').first().textContent().catch(() => '(no h1)');
  const kpiCards = await page.locator('article.cfo-card').count();
  const zones = await page.locator('section[id^="zone-"], section[id^="exec-"]').count();
  const bodyLen = (await page.locator('body').innerText()).length;
  console.log(`\n${path} → HTTP ${resp?.status()} · title="${title}" · h1="${h1?.trim()}" · kpiCards=${kpiCards} · zones=${zones} · textLen=${bodyLen}`);
  if (errors.length) console.log('  ERRORS:', errors.slice(0, 8).join('\n  '));
  await page.screenshot({ path: `/home/user/prodcheck/analytics-${path === '/' ? 'cfo' : 'exec'}.png`, fullPage: true });
}

// PDF pack
for (const t of ['cfo', 'executive']) {
  const r = await ctx.request.get(`${BASE}/api/pdf/cfo-executive-pack?type=${t}&season=MAIN_SEASON&year=2027`, { timeout: 180000 });
  const ct = r.headers()['content-type'];
  const len = (await r.body()).length;
  console.log(`\nPDF ${t} → ${r.status()} · ${ct} · ${len} bytes · ${r.status() === 200 && ct?.includes('pdf') ? 'OK' : 'FAIL'}`);
  if (r.status() === 200 && ct?.includes('pdf')) {
    const fs = await import('node:fs');
    fs.writeFileSync(`/home/user/prodcheck/pack-${t}.pdf`, await r.body());
  }
}

await browser.close();
