// Runs on a local static fixture (GitHub Actions); never faults production URLs.
// Set BASELINE_URL to a second local checkout server for same-runner comparisons.
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { chromium, firefox, webkit } from 'playwright';

const engineName = process.env.PLAYWRIGHT_BROWSER || 'chromium';
const engine = { chromium, firefox, webkit }[engineName];
assert.ok(engine, 'unsupported PLAYWRIGHT_BROWSER');
function fixture(value) {
  const u = new URL(value);
  assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname), 'acceptance must target a local static server');
  return u.href.replace(/\/$/, '');
}
const target = fixture(process.env.BASE_URL || 'http://127.0.0.1:4173');
const baseline = process.env.BASELINE_URL ? fixture(process.env.BASELINE_URL) : null;
const variants = [['sichuan_enterprise_rank', '2019'], ['sichuan_private_rank', '2022']];
const widths = [320, 390, 1348];
const browser = await engine.launch();
const median = xs => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
const readiness = page => page.waitForFunction(() => {
  const edition = document.querySelector('#editions');
  return edition && !edition.disabled && !!document.querySelector('#resultRows tr');
});
const firstPaint = page => page.locator('#resultRows tr').first().waitFor({ state: 'visible' });
const noPageOverflow = page => page.evaluate(() =>
  document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1);
const moduleRequest = name => new RegExp('/tools/' + name + '/query\\.mjs(?:\\?|$)');
const url = (host, name, year) => host + '/tools/' + name + '/' + (year ? '?year=' + year : '');

async function withPage(width, fn) {
  const page = await browser.newPage({ viewport: { width, height: 844 } });
  page.setDefaultTimeout(8000);
  page.setDefaultNavigationTimeout(10000);
  try { return await fn(page); }
  finally { await page.close(); }
}

async function normal(name, historical, width) {
  for (const year of [null, historical]) {
    await withPage(width, async page => {
      const response = await page.goto(url(target, name, year), { waitUntil: 'domcontentloaded' });
      assert.ok(response?.ok(), 'direct link did not load: ' + name + ' ' + (year || 'default'));
      await readiness(page);
      const first = page.locator('#resultRows tr').first();
      assert.equal(await page.locator('#resultRows tr').count(), 100);
      if (year) {
        await page.waitForFunction(y => document.querySelector('#editions').value === y && document.querySelector('#resultStatus').textContent.includes(y), year);
      }
      assert.ok(await noPageOverflow(page), name + ' viewport overflow at ' + width);
      const detailTrigger = first.locator('[data-col=name] button').first();
      await detailTrigger.focus();
      await page.keyboard.press('Enter');
      const dialog = page.getByRole('dialog');
      await dialog.waitFor({ state: 'visible' });
      await page.keyboard.press('Escape');
      await dialog.waitFor({ state: 'hidden' });
    });
  }
}

async function startup(name, historical) {
  await withPage(390, async page => {
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    let hit = false;
    await page.route(moduleRequest(name), async route => {
      hit = true;
      await gate;
      await route.continue();
    });
    try {
      await page.goto(url(target, name), { waitUntil: 'commit' });
      await firstPaint(page);
      assert.equal(await page.locator('#resultRows tr').count(), 100, 'default must render before delayed query module');
      const top = () => page.locator('#resultTable').evaluate(table => table.getBoundingClientRect().top);
      const before = await top();
      release();
      await readiness(page);
      assert.ok(hit, 'slow-module route must run');
      assert.ok(Math.abs((await top()) - before) <= 1, 'query readiness must not shift the table');
    } finally { release(); }
  });

  for (const year of [null, historical]) {
    await withPage(390, async page => {
      let hit = false;
      await page.route(moduleRequest(name), async route => { hit = true; await route.abort(); });
      await page.goto(url(target, name, year), { waitUntil: 'domcontentloaded' });
      assert.ok(hit, 'failed-module route must run');
      await firstPaint(page);
      assert.ok(await noPageOverflow(page));
      if (year) {
        const status = await page.locator('#resultStatus').textContent();
        assert.ok(status.includes(year) || /无法|未能|失败|重试/.test(status),
          'unavailable historical link must not silently present the default as the requested year');
      } else {
        assert.equal(await page.locator('#resultRows tr').count(), 100);
      }
    });
  }
}

async function timing(host, name, year, width) {
  return withPage(width, async page => {
    const begin = performance.now();
    await page.goto(url(host, name, year), { waitUntil: 'commit' });
    await firstPaint(page);
    const firstRowsMs = performance.now() - begin;
    await readiness(page);
    return { firstRowsMs, queryReadyMs: performance.now() - begin };
  });
}

try {
  // Same browser runner, fresh context per cold sample; alternates the order when a baseline server is supplied.
  for (const [name, year] of variants) {
    for (const width of widths) await normal(name, year, width);
    await startup(name, year);
    for (const edition of [null, year]) {
      const samples = { target: [], ...(baseline ? { baseline: [] } : {}) };
      for (let i = 0; i < 5; i++) {
        const names = Object.keys(samples);
        for (const key of (i % 2 ? names.reverse() : names)) {
          samples[key].push(await timing(key === 'baseline' ? baseline : target, name, edition, 390));
        }
      }
      for (const [variant, values] of Object.entries(samples)) {
        console.log(JSON.stringify({
          engine: engineName, name, edition: edition || 'default', variant, width: 390,
          samples: values, medianFirstRowsMs: median(values.map(x => x.firstRowsMs)),
          medianQueryReadyMs: median(values.map(x => x.queryReadyMs)),
        }));
      }
    }
  }
} finally { await browser.close(); }
