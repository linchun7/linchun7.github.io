import assert from 'node:assert/strict';
import { chromium, firefox, webkit } from 'playwright';

const base = (process.env.BASE_URL || 'http://127.0.0.1:4173').replace(/\/$/, '');
const url = base + '/tools/sichuan_enterprise_rank/';
const engine = { chromium, firefox, webkit }[process.env.PLAYWRIGHT_BROWSER || 'chromium'];
const browser = await engine.launch();
const moduleUrl = '**/tools/sichuan_enterprise_rank/query.mjs*';
try {
  for (const width of [390, 1348]) {
    const context = await browser.newContext({ viewport: { width, height: 800 } });
    const page = await context.newPage();
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    const held = async route => { await gate; await route.continue(); };
    await page.route(moduleUrl, held);
    await page.goto(url + '?year=2020', { waitUntil: 'commit' });
    await page.getByRole('status').filter({ hasText: '正在载入所选年版' }).waitFor();
    assert.equal(await page.locator('#results').isVisible(), false);
    assert.equal(await page.locator('#workspaceTitle').isVisible(), false);
    assert.equal(await page.locator('#datasetSource').isVisible(), false);
    const top = await page.locator('thead').evaluate(el => el.getBoundingClientRect().top);
    release();
    await page.getByRole('heading', { name: '2020 年版四川企业 100 强' }).waitFor();
    assert.equal(await page.locator('#resultRows tr').count(), 100);
    assert.match(await page.locator('#datasetSource a').getAttribute('href'), /58011923/);
    assert.equal(await page.locator('#archiveBoot').isVisible(), false);
    const finalTop = await page.locator('thead').evaluate(el => el.getBoundingClientRect().top);
    assert.ok(Math.abs(top - finalTop) <= 2, 'Viewport '+width+'px: expected stable thead; before='+top+', after='+finalTop);
    await page.unroute(moduleUrl, held);
    await page.route(moduleUrl, route => route.abort());
    await page.goto(url + '?year=2019');
    await page.getByRole('link', { name: '查看最新版' }).waitFor();
    assert.equal(await page.locator('#results').isVisible(), false);
    assert.equal(await page.locator('#datasetSource').isVisible(), false);
    await page.goto(url + '?year=2099&sort=invalid&dir=sideways');
    assert.equal(await page.locator('#results').isVisible(), true);
    assert.match(await page.locator('#workspaceTitle').innerText(), /2025/);
    assert.equal(await page.locator('#archiveBoot').isVisible(), false);
    await context.close();
  }
  const noScript = await browser.newContext({ javaScriptEnabled: false });
  const page = await noScript.newPage();
  await page.goto(url + '?year=2020');
  assert.equal(await page.locator('#resultRows tr').count(), 100);
  assert.match(await page.locator('noscript p').innerText(), /仅显示最新 2025 年版/);
} finally {
  await browser.close();
}
