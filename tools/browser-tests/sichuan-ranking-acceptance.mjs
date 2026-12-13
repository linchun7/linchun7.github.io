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
const measureTiming = !!baseline || process.env.SICHUAN_ACCEPTANCE_TIMING === 'true';
const requestedScope = process.env.SICHUAN_ACCEPTANCE_SCOPE || 'all';
assert.ok(['all', 'enterprise', 'private'].includes(requestedScope), 'invalid SICHUAN_ACCEPTANCE_SCOPE');
const variants = [['sichuan_enterprise_rank', '2019', 'enterprise'], ['sichuan_private_rank', '2022', 'private']]
  .filter(([, , scope]) => requestedScope === 'all' || requestedScope === scope);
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
  const years = name === 'sichuan_private_rank' ? [null, historical, '2021'] : [null, historical, '2020'];
  for (const year of years) {
    await withPage(width, async page => {
      const response = await page.goto(url(target, name, year), { waitUntil: 'domcontentloaded' });
      assert.ok(response?.ok(), 'direct link did not load: ' + name + ' ' + (year || 'default'));
      await readiness(page);
      const first = page.locator('#resultRows tr').first();
      assert.equal(await page.locator('#resultRows tr').count(), 100);
      if (year) await page.waitForFunction(y => document.querySelector('#editions').value === y && document.querySelector('#resultStatus').textContent.includes(y), year);
      assert.ok(await noPageOverflow(page), name + ' viewport overflow at ' + width);
      const detailTrigger = first.locator('[data-col=name] button').first();
      await detailTrigger.focus();
      await page.keyboard.press('Enter');
      const dialog = page.getByRole('dialog');
      await dialog.waitFor({ state: 'visible' });
      if (name === 'sichuan_enterprise_rank') {
        const history = dialog.locator('.history-table');
        if (year) {
          assert.equal(await history.locator('caption').innerText(),'本版上榜记录');
          assert.equal(await history.locator('tbody tr').count(),1);
          assert.equal(await page.locator('#comparisonNote').isVisible(),false);
          assert.match(await page.locator('#archiveNote').innerText(), year === '2019' ? /不显示名次变化/ : /与 2019 年版核实为同一申报主体/);
          assert.match(await page.locator('#resultStatus').innerText(),year === '2019' ? /发布于 2019-12-17/ : /2020 年版 · 统计 2019 年/);
        } else {
          assert.equal(await history.getByRole('columnheader',{name:'注册地',exact:true}).count(),1);
          assert.equal(await history.locator('tbody tr').first().locator('td').nth(2).innerText(),'成都');
          assert.equal(await page.locator('#comparisonNote').isVisible(),true);
          assert.match(await page.locator('#resultStatus').innerText(),/2025 年版 · 统计 2024 年/);
        }
      }
      if (name === 'sichuan_private_rank' && year === '2021') {
        assert.match(await dialog.locator('#companyDetailMeta').innerText(), / · 本站未收录上一版$/);
        assert.equal(await dialog.locator('dt').filter({ hasText: '原榜名次' }).count(), 0);
      }
      await page.keyboard.press('Escape');
      await dialog.waitFor({ state: 'hidden' });
      await page.waitForFunction(() => document.activeElement?.closest('#resultRows tr') === document.querySelector('#resultRows tr'));
      if (name === 'sichuan_private_rank' && year === '2022') {
        const openCompany = async company => {
          await page.locator('#resultRows .bank-history-button').filter({ hasText: company }).click();
          await dialog.waitFor({ state: 'visible' });
        };
        await openCompany('成都蛟龙港');
        assert.match(await dialog.locator('#companyDetailMeta').innerText(), /第 10 名 · 下降 1 位/);
        const priorRank = dialog.getByText('2021 年版原榜名次', { exact: true });
        assert.equal(await priorRank.count(), 1);
        assert.equal(await priorRank.locator('xpath=following-sibling::dd[1]').innerText(), '第 9 名');
        assert.equal(await dialog.getByText('2020 年原榜名次', { exact: true }).count(), 0);
        assert.equal(await dialog.getByRole('columnheader', { name: '数据年份' }).count(), 1);
        await page.keyboard.press('Escape');
        await dialog.waitFor({ state: 'hidden' });
        await openCompany('四川渠心科技集团有限公司');
        assert.match(await dialog.locator('#companyDetailMeta').innerText(), /上期未匹配同一主体/);
        assert.equal(await dialog.locator('dt').filter({ hasText: '原榜名次' }).count(), 0);
      }
    });
  }
}

async function compactSortHints(name, width) {
  for (const [field, label] of [
    ['city', '注册地'],
    ...(name === 'sichuan_private_rank' ? [['delta', '较上年']] : []),
  ]) {
    await withPage(width, async page => {
      const address = url(target, name) + '?sort=' + field + '&dir=desc';
      await page.goto(address, { waitUntil: 'domcontentloaded' });
      await readiness(page);
      const hint = page.locator('.rank-mobile-sort-hint');
      const heading = page.locator('th').filter({has:page.locator('button[data-sort="' + field + '"]')});
      const mode = page.locator('.rank-mobile-mode');
      const control = page.getByRole('checkbox',{name:'完整表格'});
      const order = () => page.locator('#resultRows [data-col=rank]').allTextContents();
      const startOrder = await order();
      assert.equal(startOrder.length,100);
      assert.equal(await heading.getAttribute('aria-sort'),'descending');
      assert.equal(page.url(),address);
      if (width > 680) {
        assert.equal(await hint.isVisible(),false);
        assert.equal(await heading.isVisible(),true);
        return;
      }
      const before = (await mode.boundingBox()).height;
      const message = '按'+label+'倒序';
      assert.ok(Math.abs(before - 44) < .1, 'mode control remains 44 CSS pixels tall');
      assert.equal(await hint.innerText(),message);
      assert.equal(await heading.isVisible(),false);
      await control.check();
      assert.equal(await hint.isVisible(),false);
      assert.equal(await heading.isVisible(),true);
      assert.ok(Math.abs((await mode.boundingBox()).height - before) < .1);
      assert.deepEqual(await order(),startOrder);
      assert.equal(await heading.getAttribute('aria-sort'),'descending');
      assert.equal(page.url(),address);
      await control.uncheck();
      assert.equal(await hint.innerText(),message);
      assert.equal(await heading.isVisible(),false);
      assert.ok(Math.abs((await mode.boundingBox()).height - before) < .1);
      assert.deepEqual(await order(),startOrder);
      assert.equal(await heading.getAttribute('aria-sort'),'descending');
      assert.equal(page.url(),address);
    });
  }
}

async function snapshot(page) {
  return page.evaluate(() => ({
    title: document.querySelector('#workspaceTitle')?.textContent.trim(),
    status: document.querySelector('#resultStatus')?.textContent.trim(),
    source: document.querySelector('#datasetSource')?.textContent.trim(),
    href: document.querySelector('#datasetSource a')?.getAttribute('href'),
    first: (document.querySelector('#resultRows tr [data-col=name] .bank-name') ??
      document.querySelector('#resultRows tr [data-col=name]'))?.textContent.trim(),
    rows: document.querySelector('#resultRows')?.rows.length,
  }));
}

async function startup(name, historical) {
  const stable = async year => withPage(390, async page => {
    await page.goto(url(target, name, year), { waitUntil: 'domcontentloaded' });
    await readiness(page);
    if (year) await page.waitForFunction(y => document.querySelector('#editions').value === y && document.querySelector('#resultStatus').textContent.includes(y), year);
    return snapshot(page);
  });
  const newest = await stable(null);
  const expectedHistorical = await stable(historical);
  const newestYear = newest.status.match(/\b\d{4}(?=\s*年版)/)?.[0];
  assert.ok(newestYear && newestYear !== historical);
  assert.notDeepEqual([expectedHistorical.source, expectedHistorical.href], [newest.source, newest.href]);

  const gateHoldMs = 350;
  console.log(JSON.stringify({ engine: engineName, name, faultFixture: 'query.mjs', minimumGateHoldMs: gateHoldMs }));
  for (const year of [null, historical]) {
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
        await page.goto(url(target, name, year), { waitUntil: 'commit' });
        await page.waitForFunction(() => {
          const head = document.querySelector('#resultRows')?.closest('table')?.tHead;
          return head && [...document.querySelectorAll('link[rel=stylesheet]')].every(link => link.sheet);
        });
        if (!year) {
          await firstPaint(page);
          assert.equal(await page.locator('#resultRows tr').count(), 100, 'default pre-query HTML must show 100 rows');
        }
        const top = () => page.locator('#resultRows').evaluate(rows => rows.closest('table').tHead.getBoundingClientRect().top);
        const before = await top();
        await new Promise(resolve => setTimeout(resolve, gateHoldMs)); // intentional delay, not a readiness wait
        if (year && await page.locator('#resultRows tr').first().isVisible()) {
          const pending = await snapshot(page);
          assert.equal(pending.first, newest.first, 'visible fallback stays the latest actual rows');
          assert.equal(pending.href, newest.href);
          const state = [pending.title, pending.status, pending.source].join(' ');
          assert.ok(state.includes(year) && state.includes(newestYear) && /正在加载|加载中|暂时|先显示|当前显示/.test(state),
            'pending deep link needs a visible message distinguishing the fallback from the requested year');
        }
        if (year && name === 'sichuan_enterprise_rank') {
          assert.match(await page.locator('#archiveBoot').innerText(), /正在载入所选年版/);
          assert.equal(await page.locator('#results').isVisible(), false);
          assert.equal(await page.locator('#datasetSource').isVisible(), false);
        }
        release();
        await readiness(page);
        if (year && name === 'sichuan_enterprise_rank') assert.equal(await page.locator('#archiveBoot').isVisible(), false);
        if (year) {
          await page.waitForFunction(y => document.querySelector('#editions').value === y && document.querySelector('#resultStatus').textContent.includes(y), year);
          assert.deepEqual(await snapshot(page), expectedHistorical, 'requested year heading, source, first row and count must match after the swap');
        } else {
          assert.ok(Math.abs((await top()) - before) <= 1, 'query readiness must not shift the table header');
        }
        assert.ok(hit, 'slow-module fixture must intercept its target');
      } finally { release(); }
    });
  }

  for (const year of [null, historical]) {
    await withPage(390, async page => {
      let hit = false;
      await page.route(moduleRequest(name), async route => { hit = true; await route.abort(); });
      await page.goto(url(target, name, year), { waitUntil: 'domcontentloaded' });
      assert.ok(hit, 'failed-module fixture must intercept its target');
      if (year && name === 'sichuan_enterprise_rank') {
        const latestLink = page.getByRole('link', { name: '查看最新版' });
        await latestLink.waitFor();
        assert.match(await page.locator('#archiveBoot').innerText(), /暂未载入所选年版/);
        assert.equal(await page.locator('#results').isVisible(), false);
        assert.equal(await page.locator('#datasetSource').isVisible(), false);
        assert.equal(new URL(await latestLink.getAttribute('href'), page.url()).href, url(target, name));
        assert.ok(await noPageOverflow(page));
        return;
      }
      await firstPaint(page);
      assert.ok(await noPageOverflow(page));
      const fallback = await snapshot(page);
      assert.equal(fallback.rows, 100);
      assert.equal(fallback.first, newest.first);
      assert.equal(fallback.href, newest.href);
      if (year) {
        const state = [fallback.title, fallback.status, fallback.source].join(' ');
        assert.ok(state.includes(year) && state.includes(newestYear) && /无法|未能|失败|重试/.test(state),
          'failed deep link must identify actual latest year and explicitly disclose failure');
      }
    });
  }
}

async function stickyNavigation(name, width) {
  await withPage(width, async page => {
    const view = url(target, name) + '?sort=revenue&dir=desc';
    await page.goto(view);
    await readiness(page);
    const initial = page.url();
    const top = page.getByRole('button', { name: '返回顶部' });
    const compact = width <= 680;
    const check = page.locator('#rank-full-table');
    const slim = compact && name === 'sichuan_enterprise_rank';
    const bar = compact ? '.app-header' : '.workspace-toolbar';
    if (slim) {
      assert.equal(await page.locator(bar).isVisible(), false);
      assert.match(await page.locator('#mobileTitlePeriod').innerText(), /^统计 2024 年$/);
      assert.equal(await page.locator('#mobileResultStatus').isVisible(), false);
      const [year, city, search, mode, table, meta] = await Promise.all(['#editions','#cityFilter','#companySearch','.rank-mobile-mode','#results','#mobileTitlePeriod']
        .map(selector => page.locator(selector).boundingBox()));
      assert.equal(await page.locator('#workspaceTitle').evaluate(el => getComputedStyle(el).fontSize), '24px');
      const heading = page.locator('.workspace-heading');
      const headingBox = await heading.boundingBox();
      const titleBox = await page.locator('#workspaceTitle').boundingBox();
      const headingStyle = await heading.evaluate(el => {
        const css = getComputedStyle(el), mark = getComputedStyle(el, '::before');
        return [css.borderTopWidth, css.boxShadow, css.backgroundColor, mark.width, mark.backgroundImage !== 'none'];
      });
      assert.deepEqual(headingStyle, ['0px', 'none', 'rgba(0, 0, 0, 0)', '34px', true], 'flat title uses a small brand mark, not an enclosing card');
      assert.ok(headingBox.height <= 72 && headingBox.y + headingBox.height <= year.y + 1, 'heading stays compact and clear of filters');
      assert.ok(Math.abs(headingBox.x - year.x) <= 1 && titleBox.x > year.x && Math.abs(titleBox.x - meta.x) <= 1, 'mark follows filter edge; title and period align');
      assert.ok(Math.abs(year.y - city.y) <= 1 && Math.abs(year.width - city.width) <= 1);
      assert.ok([city, search, mode].every(box => Math.abs(box.height - year.height) <= 1));
      assert.ok(Math.abs(year.x - search.x) <= 1 && Math.abs(city.x + city.width - search.x - search.width) <= 1, 'search spans both filter columns');
      assert.ok(meta.y + meta.height <= year.y && mode.y >= search.y + search.height - 1, 'statistics belongs to the title, not the table mode');
      assert.ok(city.x - (year.x + year.width) >= 7, 'columns maintain a visible gap');
      assert.ok(year.height >= 43.9 && search.height >= 43.9 && table.y < 235);
      assert.equal(await page.locator('.rank-mobile-mode').evaluate(el => getComputedStyle(el).borderTopWidth), '0px');
      assert.equal(await page.locator('.mobile-mode-expanded').isVisible(), true);
      assert.equal(await page.locator('.revenue-heading-label').innerText(), '营收（万元）');
      assert.equal(await page.locator('.revenue-heading-long').isVisible(), false);
      const sameLine = await page.locator('.revenue-heading-label').evaluate(el => {
        const a = el.querySelector('.revenue-heading-short').getBoundingClientRect();
        const b = el.querySelector('.revenue-heading-unit').getBoundingClientRect();
        return a.right <= b.left + 1 && Math.abs((a.top + a.bottom)/2 - (b.top + b.bottom)/2) <= 3;
      });
      assert.equal(sameLine, true, 'revenue and units share a single baseline');
      await page.locator('#companySearch').fill('没有这个机构zzzz');
      assert.match(await page.locator('#mobileResultStatus').innerText(), /^找到 0 家$/);
      assert.match(await page.locator('#mobileTitlePeriod').innerText(), /^统计 2024 年$/);
      await page.locator('#companySearch').fill('');
      const geometry = await page.locator('#resultRows').evaluate(tbody => {
        const rows = [...tbody.rows].filter(row => row.querySelector('.bank-history-button'));
        const heights = rows.map(row => row.getBoundingClientRect().height);
        const offsets = rows.map(row => {
          const cell = row.querySelector('[data-col=name]');
          const box = cell.getBoundingClientRect();
          const button = cell.querySelector('.bank-history-button').getBoundingClientRect();
          const label = cell.querySelector('.bank-name').getBoundingClientRect();
          return [box.y + box.height/2 - button.y - button.height/2, box.y + box.height/2 - label.y - label.height/2];
        });
        return { variation: Math.max(...heights) - Math.min(...heights), offsets };
      });
      assert.equal(geometry.offsets.length, 100);
      assert.ok(geometry.variation <= 1, 'long names must not inflate individual rows');
      assert.ok(geometry.offsets.every(pair => pair.every(offset => Math.abs(offset) <= 1)), 'company names stay vertically centered');
      assert.ok(await noPageOverflow(page));
    }
    const column = '.enterprise-table thead th:first-child';
    const assertScroll = async (columns) => {
      await page.evaluate(() => window.scrollTo(0, innerHeight + 200));
      await top.waitFor({ state: 'visible' });
      const [titleY, barEnd, colY] = await page.evaluate(([bar, column]) => {
        const title = document.querySelector(bar).getBoundingClientRect();
        return [title.top, title.bottom, document.querySelector(column).getBoundingClientRect().top];
      }, [bar, column]);
      assert.ok(Math.abs(titleY) <= 1 && barEnd > 0, 'title reaches viewport top');
      if (slim) {
        assert.equal(await page.locator(bar).isVisible(), true, 'compact title appears only when reading the table');
        const stickyTitle = page.locator(bar + ' .brand-copy strong');
        const [stickySize, titleFits] = await stickyTitle.evaluate(el => [
          getComputedStyle(el).fontSize, el.scrollWidth <= el.clientWidth + 1,
        ]);
        const firstPaintSize = await page.locator('#workspaceTitle').evaluate(el => getComputedStyle(el).fontSize);
        assert.equal(stickySize, firstPaintSize, 'the mobile title keeps its initial font size when pinned');
        assert.ok(titleFits, 'the pinned title remains fully visible on narrow phones');
        assert.ok((await page.locator('#companySearch').boundingBox()).y < 0, 'the filters do not pin');
      }
      assert.ok(columns ? Math.abs(colY - barEnd) <= 1 : colY < 0, 'only non-horizontal tables keep their column headings visible');
      assert.ok(await noPageOverflow(page), 'sticky navigation must not introduce viewport overflow');
      const rect = await top.boundingBox();
      assert.ok(rect.width >= 44 && rect.height >= 44 && rect.x > width / 2 && rect.y > 700);
    };
    assert.equal(await top.isVisible(), false);
    await assertScroll(true);
    const detailTrigger = page.locator('#resultRows .bank-history-button').nth(31);
    await detailTrigger.click();
    await page.getByRole('dialog').waitFor({ state: 'visible' });
    await top.waitFor({ state: 'hidden' });
    await page.keyboard.press('Escape');
    await page.getByRole('dialog').waitFor({ state: 'hidden' });
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await top.waitFor({ state: 'visible' });
    await page.waitForFunction(() =>
      document.querySelector('#rankTop').getBoundingClientRect().bottom + 7 <=
      document.querySelector('.workspace-footer').getBoundingClientRect().top);
    assert.ok(await top.isVisible(), 'return button clears the source footer');
    await top.focus();
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => window.scrollY < 2 && document.activeElement.id === 'workspaceTitle');
    await top.waitFor({ state: 'hidden' });
    assert.equal(page.url(), initial, 'scrolling and keyboard return preserve URL');
    if (slim) {
      await page.locator(bar).waitFor({ state: 'hidden' });
      assert.equal(await page.locator('#workspaceTitle').evaluate(el => getComputedStyle(el).fontSize), '24px');
    }
    if (compact) {
      await check.check();
      const widths = await page.locator('.table-scroll').evaluate(el => [el.clientWidth, el.scrollWidth]);
      assert.ok(widths[1] > widths[0], 'full table preserves native horizontal scrolling');
      await assertScroll(false);
      await top.click();
      await page.waitForFunction(() => window.scrollY < 2);
      assert.ok(await check.isChecked(), 'return preserves full mode');
      if (slim) assert.equal(await page.locator('.mobile-mode-collapsed').isVisible(), true);
    }
  });
}

async function publicArchiveAndRankChanges(width) {
  await withPage(width, async page => {
    await page.goto(url(target, 'sichuan_enterprise_rank', '2012'));
    await readiness(page);
    await page.waitForFunction(() => !new URL(location.href).searchParams.has('year'));
    assert.equal(await page.locator('#editions').inputValue(), '2025');
    assert.equal(await page.locator('#editions option[value="2012"]').count(), 0);
    const embedded = JSON.parse(await page.locator('#rankManifest').textContent());
    assert.ok(!embedded.documents[2012]);
    const source = page.locator('#datasetSource');
    assert.doesNotMatch(await page.locator('#rankManifest').textContent(), /resource\.emagecompany\.com\/sichuan\/2012sichuan100|upimg\.baike\.so\.com|cnpp\.cn/);
    await page.locator('#editions').selectOption('2024');
    await page.waitForFunction(() => document.querySelector('#datasetSource').textContent.includes('2024 年版榜单'));
    assert.deepEqual(await source.locator('a').evaluateAll(links => links.map(link => link.href)), ['https://sichuan.scol.com.cn/ggxw/202409/82616541.html']);

    await page.locator('#editions').selectOption('2021');
    const rows = page.locator('#resultRows tr');
    const values = await rows.locator('[data-col=delta]').allTextContents();
    assert.equal(values.length, 100);
    assert.equal(values.filter(value => value !== '—').length, embedded.approved2021.length);
    assert.deepEqual(values.slice(0,4), ['—','—','↓ 1','持平']);
    assert.match(await page.locator('#archiveNote').textContent(), /与 2020 年版核实为同一申报主体/);
    if (width <= 680) {
      assert.equal(await rows.nth(2).locator('.mobile-rank-delta').textContent(), '↓ 1');
      assert.equal(await rows.nth(3).locator('.mobile-rank-delta').count(), 0);
      await page.getByRole('checkbox', { name: '完整表格' }).check();
      assert.equal(await rows.nth(3).locator('[data-col=delta]').isVisible(), true);
    }
    assert.equal(embedded.approved2021.length, 69);
    const delta = name => rows.filter({ hasText: name }).locator('[data-col=delta]').textContent();
    assert.equal(await delta('成都蛟龙港'), '—');
    const check2020 = async () => {
      const values2020 = await rows.locator('[data-col=delta]').allTextContents();
      assert.equal(values2020.length, 100);
      assert.equal(values2020.filter(value => value === '—').length, 26);
      assert.equal(await delta('成都蛟龙港'), '↑ 2');
      assert.equal(await delta('四川邦泰投资有限责任公司'), '↑ 22');
      assert.equal(await delta('四川九洲投资控股集团有限公司'), '—');
      assert.equal(await delta('四川郎酒股份有限公司'), '—');
    };
    await page.goto(url(target, 'sichuan_enterprise_rank', '2020'));
    await readiness(page);
    await check2020();
    await page.reload();
    await readiness(page);
    await check2020();
    await page.locator('#editions').selectOption('2021');
    assert.equal(await delta('成都蛟龙港'), '—');
    await page.locator('#editions').selectOption('2019');
    assert.deepEqual(new Set(await rows.locator('[data-col=delta]').allTextContents()), new Set(['—']));
  });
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
    if (measureTiming) for (const edition of [null, year]) {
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
    for (const width of widths) {
      await normal(name, year, width);
      await compactSortHints(name,width);
      await stickyNavigation(name,width);
      if (name === 'sichuan_enterprise_rank') await publicArchiveAndRankChanges(width);
    }
    await startup(name, year);
  }
} finally { await browser.close(); }
