import assert from 'node:assert/strict';
import { chromium, firefox, webkit } from 'playwright';

const base = (process.env.BASE_URL || 'http://127.0.0.1:4173').replace(/\/$/, '');
const engine = { chromium, firefox, webkit }[process.env.PLAYWRIGHT_BROWSER || 'chromium'];
const browser = await engine.launch();
const specs = [
  ['bank_rank', 'yearSelect', 'bankSearch', 'coreTier1Capital', 3],
  ['hospital_rank', 'yearSelect', 'hospitalSearch', '排名', 2],
  ['chain_rank', 'editions', 'companySearch', 'sales', 3],
  ['supermarket_rank', 'editions', 'companySearch', 'sales', 3],
  ['sichuan_private_rank', 'editions', 'companySearch', 'revenueWan', 3],
];
const widths = region => region.evaluate(element => ({
  table: element.scrollWidth - element.clientWidth,
  page: document.documentElement.scrollWidth - innerWidth,
  fields: [...element.querySelectorAll('thead th')].filter(th => getComputedStyle(th).display !== 'none').length,
}));
async function compact(region, count, label) {
  const size = await widths(region);
  assert.ok(size.table <= 1 && size.page <= 1, `${label}: compact table must fit: ${JSON.stringify(size)}`);
  assert.equal(size.fields, count, `${label}: unexpected compact columns`);
}
try {
  const ownershipPage = await browser.newPage();
  await ownershipPage.goto(base + '/tools/broker_rank/');
  await ownershipPage.waitForFunction(() => !document.querySelector('#editions').disabled);
  for (const [company, owner, control] of [
    ['华泰证券股份有限公司', '江苏国信集团', '江苏省国资委'],
    ['中银国际证券股份有限公司', '中银国际控股', null],
    ['招商证券资产管理有限公司', '招商证券', null],
  ]) {
    await ownershipPage.locator('#companySearch').fill(company);
    await ownershipPage.getByRole('button', { name: company, exact: true }).click();
    const dialog = ownershipPage.locator('#issuerDetail');
    assert.ok((await dialog.innerText()).includes(owner));
    assert.ok((await dialog.innerText()).includes('股权数据截至 2025-12-31'));
    const controllerLabel = dialog.locator('dt').getByText('实际控制人', { exact: true });
    if (control) assert.ok((await dialog.locator('.detail-company-profile').innerText()).includes(control));
    else assert.equal(await controllerLabel.count(), 0);
    await dialog.getByRole('button', { name: '关闭详情' }).click();
    await dialog.waitFor({ state: 'hidden' });
  }
  await ownershipPage.close();
  for (const [slug, yearId, searchId, metric, count] of specs) {
    const page = await browser.newPage({ viewport: { width: 320, height: 800 } });
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.goto(`${base}/tools/${slug}/`, { waitUntil: 'domcontentloaded' });
    const search = page.locator('#' + searchId);
    await page.waitForFunction(id => !document.getElementById(id)?.disabled, searchId);
    const year = page.locator('#' + yearId);
    const table = page.locator('[data-rank-mobile]');
    const toggle = page.getByRole('checkbox', { name: '完整表格' });
    const metricButton = table.locator(`button[data-sort="${metric}"]`);
    assert.ok(await metricButton.isVisible());
    await compact(table, count, slug);
    if (slug !== 'hospital_rank') {
      const badge = table.locator('.mobile-rank-delta').first();
      assert.match(await badge.innerText(), /^[↑↓]/);
    }
    const currentYear = await year.inputValue();
    const oldYear = await year.evaluate((select, current) => [...select.options].find(o => o.value && o.value !== current)?.value, currentYear);
    assert.ok(oldYear);
    await year.selectOption(oldYear);
    await table.locator('tbody button[aria-haspopup="dialog"]').first().waitFor();
    const mobileName = table.locator('tbody button[aria-haspopup="dialog"]').first();
    await mobileName.click();
    const dialog = page.locator('dialog[open]');
    assert.ok(await dialog.isVisible());
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'hidden' });

    const historicalColumns = slug === 'hospital_rank' ? 3 : count;
    await compact(table, historicalColumns, `${slug}: another edition`);
    await metricButton.click();
    assert.match(await metricButton.locator('..').getAttribute('aria-sort'), /ascending|descending/);
    await search.fill('没有这个机构zzzz');
    await table.locator('tbody td[colspan]').waitFor();
    await compact(table, historicalColumns, `${slug}: empty state`);
    await search.fill('');
    await table.locator('tbody button[aria-haspopup="dialog"]').first().waitFor();
    await toggle.check();
    const full = await widths(table);
    assert.ok(full.table > 10 && full.page <= 1 && full.fields > historicalColumns, `${slug}: full data must scroll only inside table: ${JSON.stringify(full)}`);
    await table.evaluate(el => { el.scrollLeft = 120; });
    await toggle.uncheck();
    await compact(table, historicalColumns, `${slug}: restored compact`);
    assert.equal(await table.evaluate(el => el.scrollLeft), 0);
    assert.equal(await year.inputValue(), oldYear);
    await page.setViewportSize({ width: 1365, height: 900 });
    assert.equal(await toggle.isVisible(), false);
    assert.equal((await widths(table)).fields, full.fields);
    assert.deepEqual(errors, []);
    await page.close();

    const fallback = await browser.newPage({ viewport: { width: 390, height: 844 }, javaScriptEnabled: false });
    await fallback.goto(`${base}/tools/${slug}/`, { waitUntil: 'domcontentloaded' });
    await compact(fallback.locator('[data-rank-mobile]'), count, `${slug}: static first paint`);
    await fallback.getByRole('checkbox', { name: '完整表格' }).check();
    assert.ok((await widths(fallback.locator('[data-rank-mobile]'))).fields > count);
    await fallback.close();
  }
  console.log('Mobile ranking tables pass at 320px, 390px and desktop: ' + specs.map(([name]) => name).join(', '));
} finally {
  await browser.close();
}
