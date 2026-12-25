import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { chromium, firefox, webkit } from 'playwright';

const base = (process.env.BASE_URL || 'http://127.0.0.1:4173').replace(/\/$/, '');
const engine = { chromium, firefox, webkit }[process.env.PLAYWRIGHT_BROWSER || 'chromium'];
execFileSync(process.execPath, ['tools/broker_rank/generate-static.mjs', '--check'], { stdio: 'inherit' });
const browser = await engine.launch();
// A native dialog becoming hidden precedes its asynchronous close event. The
// production close handler restores focus, which can steal the next fill if
// the test starts typing before that event. Wait for the actual event, never a
// timer; keep each original close action and following assertion intact.
async function waitForNativeDialogClose(dialog, page, action) {
  try {
    await dialog.evaluate(el => {
      if (!(el instanceof HTMLDialogElement) || !el.open) throw new Error('expected the currently open native dialog');
      el.__rankingSmokeCloseComplete = false;
      el.addEventListener('close', () => queueMicrotask(() => {
        el.__rankingSmokeCloseComplete = true;
      }), { once: true });
    });
    await action();
    await page.waitForFunction(el => el.__rankingSmokeCloseComplete === true && !el.open, dialog);
  } finally {
    await dialog.dispose();
  }
}
async function clickDialogClose(button) {
  const dialog = await button.evaluateHandle(el => el.closest('dialog'));
  await waitForNativeDialogClose(dialog, button.page(), () => button.click());
}
const brokerData = JSON.parse(readFileSync(new URL('../broker_rank/_source/rank-data.json', import.meta.url), 'utf8'));
const inspectBrokerData = read => read(brokerData);
const brokerDataRequest = /\/tools\/broker_rank\/data\/(?:year-[0-9]{4}|details-[0-9a-f]+)-[0-9a-f]{16}\.json(?:\?|$)/;
const selectBrokerYear = async (page, year) => {
  const value = String(year);
  await page.locator('#editions').selectOption(value);
  await page.waitForFunction(year =>
    !document.querySelector('#editions').disabled &&
    new URL(location.href).searchParams.get('year') === year, value);
};
const testCityProvince = { 广州: '广东', 深圳: '广东', 珠海: '广东', 东莞: '广东', 惠州: '广东', 厦门: '福建', 乌鲁木齐: '新疆' };
const testAreaLabel = area => testCityProvince[area] ? testCityProvince[area] + ' · ' + area : area;
function brokerAreaQuery(area) {
  const province = testCityProvince[area];
  return '&' + new URLSearchParams(province ? { province, city: area } : { province: area });
}
async function selectBrokerArea(page, area) {
  const province = testCityProvince[area];
  const region = page.locator('#regionFilter');
  if (await region.inputValue() !== (province || area)) await region.selectOption(province || area);
  const city = page.locator('#regionCityFilter');
  if (province) await city.selectOption(area);
  else if (await city.isVisible() && await city.inputValue()) await city.selectOption('');
}
const guangdongCounts = {2005:[23,5],2010:[22,0],2012:[22,0],2013:[22,0],2014:[23,2],2015:[25,2],2016:[26,1],2017:[28,2],2018:[28,0],2019:[28,0],2020:[29,1],2021:[28,0],2022:[28,0],2023:[29,1],2024:[30,0],2025:[31,0]};
async function assertGuangdongProvince(page, year) {
  const rows = page.locator('#resultRows tr');
  const params = new URL(page.url()).searchParams;
  const [total, reference] = guangdongCounts[year];
  assert.equal(await page.locator('#regionFilter').inputValue(), '广东');
  assert.equal(await page.locator('#regionCityFilter').inputValue(), '');
  assert.equal(params.get('province'), '广东');
  assert.equal(params.has('city'), false);
  assert.equal(await rows.count(), total);
  assert.equal(await rows.locator('.rank-value').filter({ hasText: /^—$/ }).count(), reference);
}
const specs = [
  ['bank_rank', 'yearSelect', 'bankSearch', 'coreTier1Capital', 3],
  ['hospital_rank', 'yearSelect', 'hospitalSearch', '排名', 2],
  ['chain_rank', 'editions', 'companySearch', 'sales', 3],
  ['supermarket_rank', 'editions', 'companySearch', 'sales', 3],
  ['sichuan_private_rank', 'editions', 'companySearch', 'revenueWan', 3],
];
try {
  // An older edition must round-trip through the public URL, reload and browser history.
  for (const [slug, yearId, latest, old, label] of [
    ['bank_rank', 'yearSelect', '2025', '2024', '2024 年'],
    ['hospital_rank', 'yearSelect', '2023', '2022', '2022 年'],
    ['chain_rank', 'editions', '2026', '2025', '2025 年版'],
    ['supermarket_rank', 'editions', '2026', '2025', '2025 年版'],
  ]) {
    const page = await browser.newPage();
    try {
      const entry = base + '/tools/' + slug + '/';
      const picker = page.locator('#' + yearId);
      const heading = page.locator('#workspaceTitle');
      const waitReady = () => page.locator('#' + yearId + ':enabled').waitFor();
      await page.goto(entry + '?keep=1');
      await waitReady();
      assert.match(await heading.innerText(), new RegExp(latest));
      await picker.selectOption({ label });
      assert.match(await heading.innerText(), new RegExp(old));
      assert.equal(new URL(page.url()).searchParams.get('year'), old);
      assert.equal(new URL(page.url()).searchParams.get('keep'), '1');
      await page.goBack();
      assert.match(await heading.innerText(), new RegExp(latest));
      await page.goForward();
      assert.match(await heading.innerText(), new RegExp(old));
      await page.reload();
      await waitReady();
      assert.match(await heading.innerText(), new RegExp(old));
      await page.goto(entry + '?year=' + old);
      await waitReady();
      assert.match(await heading.innerText(), new RegExp(old));
      await page.goto(entry + '?year=0000');
      await waitReady();
      assert.match(await heading.innerText(), new RegExp(latest));
      if (slug === 'hospital_rank') {
        await picker.selectOption({ label: '全部年份' });
        assert.equal(new URL(page.url()).searchParams.get('year'), 'all');
        await page.reload();
        await waitReady();
        assert.equal(await picker.inputValue(), '');
      }
      if (slug === 'bank_rank') {
        const source = page.locator('#rankingSource');
        assert.equal(await source.getAttribute('href'),
          'https://www.china-cba.net/Index/show/catid/14/id/45489.html');
        await picker.selectOption({ label });
        assert.equal(await source.getAttribute('href'),
          'https://www.china-cba.net/Index/show/catid/14/id/43906.html');
      }
    } finally {
      await page.close();
    }
  }
  // Shared ranking header rollout: test every entry point, with and without full-table mode.
  for (const [slug, yearId] of [...specs, ['broker_rank', 'editions']]) {
    for (const width of [320, 390]) {
      const page = await browser.newPage({ viewport: { width, height: 760 } });
      try {
        await page.goto(`${base}/tools/${slug}/`);
        await page.waitForFunction(id => !document.getElementById(id)?.disabled, yearId);
        const stats = await page.evaluate(() => {
          const title = document.querySelector('.app-header .brand-copy strong, .rank-title .brand-copy strong');
          const mark = document.querySelector('.app-header .brand-mark, .rank-title .brand-mark');
          return {
            titleSize: getComputedStyle(title).fontSize,
            markWidth: mark.getBoundingClientRect().width,
            overflow: document.documentElement.scrollWidth > innerWidth + 1,
            filterHeights: [...document.querySelectorAll('.filters select, .filters input[type=search]')]
              .map(field => field.getBoundingClientRect().height).filter(Boolean),
          };
        });
        if (slug === 'broker_rank' && width === 320) assert.ok(parseFloat(stats.titleSize) >= 21 && parseFloat(stats.titleSize) <= 24);
        else assert.equal(stats.titleSize, '24px', slug + ' main title scale');
        assert.ok(Math.abs(stats.markWidth - 34) <= 1, slug + ' brand mark size');
        assert.equal(stats.overflow, false, slug + ' no page overflow');
        assert.ok(stats.filterHeights.length >= 2 && stats.filterHeights.every(h => h >= 43.9), slug + ' filter touch targets');

        const toggle = page.getByRole('checkbox', { name: '完整表格', exact: true });
        const openLabel = page.locator('.rank-mode-expand');
        const closeLabel = page.locator('.rank-mode-collapse');
        assert.equal(await openLabel.isVisible(), true, slug);
        assert.equal(await openLabel.innerText(), '查看完整表格');
        assert.equal(await closeLabel.isVisible(), false);
        await toggle.check();
        assert.equal(await openLabel.isVisible(), false);
        assert.equal(await closeLabel.isVisible(), true);
        assert.equal(await closeLabel.innerText(), '收起完整表格');
        assert.equal(await page.evaluate(() => {
          const table = document.querySelector('.table-scroll');
          return table.scrollWidth > table.clientWidth;
        }), true, slug + ' full view scrolls horizontally');
        await toggle.uncheck();
        await page.evaluate(() => window.scrollTo(0, innerHeight + 180));
        const returnButton = page.getByRole('button', { name: '返回顶部', exact: true });
        await returnButton.waitFor({ state: 'visible' });
        const positions = await page.evaluate(() => {
          const bar = document.querySelector('.app-header, .rank-title').getBoundingClientRect();
          const column = document.querySelector('.table-scroll thead th:not([hidden])');
          const headings = [...column.parentElement.cells].filter(cell => cell.getClientRects().length);
          return [bar.top, bar.bottom, headings[0].getBoundingClientRect().top];
        });
        assert.ok(Math.abs(positions[0]) <= 1 && Math.abs(positions[1] - positions[2]) <= 1, slug + ' compact header stays below title');
        await returnButton.click();
        await page.waitForFunction(() => scrollY < 2);
      } finally { await page.close(); }
    }
  }
  const retailDetailsPage = await browser.newPage({ viewport: { width: 390, height: 760 } });
  try {
    const scopeText = '970 家含盒马鲜生和超盒算 NB；盒马鲜生超过 490 家。';
    for (const slug of ['chain_rank', 'supermarket_rank']) {
      await retailDetailsPage.goto(`${base}/tools/${slug}/`);
      await retailDetailsPage.locator('#companySearch').fill('盒马');
      const openHema = () => retailDetailsPage.locator('#resultRows tr').filter({ hasText: '盒马' }).getByRole('button').click();
      await openHema();
      await retailDetailsPage.locator('#companyDetailBody').getByText(scopeText, { exact: true }).waitFor();
      await clickDialogClose(retailDetailsPage.locator('#companyDetail form button'));
      await retailDetailsPage.locator('#editions').selectOption('2024');
      await openHema();
      assert.equal(await retailDetailsPage.locator('#companyDetailBody').getByText(scopeText, { exact: true }).count(), 0, slug);
      await clickDialogClose(retailDetailsPage.locator('#companyDetail form button'));
    }
    await retailDetailsPage.goto(`${base}/tools/chain_rank/`);
    await retailDetailsPage.locator('#editions').selectOption('2021');
    await retailDetailsPage.locator('#companySearch').fill('武汉武商集团股份有限公司');
    const result = retailDetailsPage.locator('#resultRows tr').filter({ hasText: '武商集团股份有限公司' });
    await result.getByRole('button').click();
    assert.match(await retailDetailsPage.locator('#companyDetailMeta').innerText(), /上升 3 位/);
  } finally { await retailDetailsPage.close(); }

  const lineagePage = await browser.newPage({ viewport: { width: 390, height: 844 } });
  try {
    for (const [slug, year, query, note] of [
      ['chain_rank', '2026', '孩子王', /并非全部为母婴门店/],
      ['supermarket_rank', '2026', '新华都', /并非该上市公司更名/],
      ['sichuan_enterprise_rank', '2021', '蜀道投资', /新设合并组建蜀道集团/],
      ['sichuan_private_rank', '2024', '成都治金实验厂', /企业官网使用「成都冶金实验厂有限公司」/],
    ]) {
      await lineagePage.goto(base + '/tools/' + slug + '/');
      await lineagePage.locator('#editions').selectOption(year);
      await lineagePage.locator('#companySearch').fill(query);
      await lineagePage.locator('#resultRows tr').filter({ hasText: query }).getByRole('button').click();
      const detail = lineagePage.locator(slug === 'sichuan_enterprise_rank' ? '#detailBody' : '#companyDetailBody');
      await detail.getByText(note).waitFor();
      assert.equal(await detail.getByText(note).count(), 1, slug);
    }
    await lineagePage.goto(base + '/tools/hospital_rank/');
    await lineagePage.locator('#yearSelect').selectOption('2010');
    await lineagePage.locator('#hospitalSearch').fill('孙逸仙');
    await lineagePage.locator('.hospital-history-button').filter({ hasText: '孙逸仙' }).click();
    const history = lineagePage.locator('#historyDialogBody');
    await history.getByText(/获批更名为中山大学孙逸仙纪念医院/).waitFor();
    assert.equal(await history.getByRole('link', { name: '来源：中山大学', exact: true }).count(), 1);
    await clickDialogClose(lineagePage.locator('#historyDialogClose'));
    await lineagePage.locator('#historyDialog').waitFor({ state: 'hidden' });
    await lineagePage.locator('#hospitalSearch').fill('阜外');
    await lineagePage.locator('.hospital-history-button').filter({ hasText: '中国医学科学院阜外医院' }).click();
    const sources = history.locator('details.history-source-details');
    const toggle = sources.locator('summary');
    await toggle.waitFor();
    assert.equal(await toggle.innerText(), '来源');
    assert.equal(await sources.locator('ul').isVisible(), false);
    await toggle.press('Enter');
    await sources.getByRole('link', { name: '院方年报' }).waitFor();
    assert.equal(await sources.getByRole('link').count(), 2);
  } finally { await lineagePage.close(); }

  const privateRefreshPage = await browser.newPage({ viewport: { width: 1348, height: 844 } });
  let resumePrivateQuery;
  const privateQueryGate = new Promise(resolve => { resumePrivateQuery = resolve; });
  try {
    // Start with a fresh page so Firefox cannot reuse the already-evaluated query module.
    await privateRefreshPage.route(/\/tools\/sichuan_private_rank\/query\.mjs(?:\?|$)/, async route => {
      await privateQueryGate;
      await route.continue();
    });
    const measure = () => privateRefreshPage.evaluate(() => {
      const filters = document.querySelector('.filters');
      const thead = document.querySelector('#resultTable thead');
      return {
        columns: getComputedStyle(filters).gridTemplateColumns.trim().split(/\s+/).length,
        filterHeight: filters.getBoundingClientRect().height,
        tableHeaderY: thead.getBoundingClientRect().top,
      };
    });
    await privateRefreshPage.goto(base + '/tools/sichuan_private_rank/', { waitUntil: 'commit' });
    await privateRefreshPage.waitForFunction(() => {
      const filters = document.querySelector('.filters');
      return filters && [...document.querySelectorAll('link[rel=stylesheet]')].every(link => link.sheet)
        && getComputedStyle(filters).display === 'grid' && document.querySelector('#resultRows')?.rows.length === 100;
    });
    assert.equal(await privateRefreshPage.locator('#cityFilter').isDisabled(), true);
    const beforeQuery = await measure();
    resumePrivateQuery();
    await privateRefreshPage.waitForFunction(() => !document.querySelector('#cityFilter').disabled);
    const afterQuery = await measure();
    assert.equal(beforeQuery.columns, 3);
    assert.deepEqual(afterQuery, beforeQuery, 'enabling the desktop filters after refresh must not move the table header');
  } finally {
    resumePrivateQuery();
    await privateRefreshPage.close();
  }

  const privateLinkPage = await browser.newPage({ viewport: { width: 390, height: 844 } });
  try {
    const route = '/tools/sichuan_private_rank/';
    const testHash = '#results';
    const edition = privateLinkPage.locator('#editions');
    const status = privateLinkPage.locator('#resultStatus');
    const rank = privateLinkPage.locator('th:has(button[data-sort="rank"])');
    const revenue = privateLinkPage.locator('th:has(button[data-sort="revenueWan"])');
    const controls = value => privateLinkPage.waitForFunction(year => {
      const select = document.querySelector('#editions');
      return select && !select.disabled && select.value === year &&
        document.querySelector('#resultStatus').textContent.includes(year);
    }, value);
    const parsed = () => new URL(privateLinkPage.url());

    await privateLinkPage.goto(base + route + '?year=2024&sort=revenue&dir=desc&utm_source=qa' + testHash);
    await controls('2024');
    assert.match(await status.textContent(), /2024/);
    assert.equal(await revenue.getAttribute('aria-sort'), 'descending');
    assert.equal(parsed().searchParams.get('year'), '2024');
    assert.equal(parsed().searchParams.get('sort'), 'revenue');
    assert.equal(parsed().searchParams.get('dir'), 'desc');
    assert.equal(parsed().searchParams.get('utm_source'), 'qa');
    assert.equal(parsed().hash, testHash);
    const amounts = (await privateLinkPage.locator('#resultRows td[data-col=revenueWan]').allTextContents())
      .map(value => Number(value.replaceAll(',', '').trim()));
    assert.equal(amounts.length, 100);
    assert.ok(amounts.every(Number.isFinite) && amounts.every((value, index) => index === 0 || amounts[index - 1] >= value));

    const shareURL = privateLinkPage.url();
    const city = privateLinkPage.locator('#cityFilter');
    const nonemptyCity = await city.locator('option:not([value=""])').first().getAttribute('value');
    await city.selectOption(nonemptyCity);
    assert.equal(privateLinkPage.url(), shareURL);
    await city.selectOption('');
    await privateLinkPage.locator('#companySearch').fill('四川');
    assert.equal(privateLinkPage.url(), shareURL);

    const defaultYear = await edition.locator('option').evaluateAll(options => String(Math.max(...options.map(option => Number(option.value)))));
    await privateLinkPage.goto(base + route + '?year=' + defaultYear + '&sort=rank&dir=asc&utm_source=qa' + testHash);
    await controls(defaultYear);
    await privateLinkPage.waitForFunction(() => {
      const params = new URL(location.href).searchParams;
      return !['year', 'sort', 'dir'].some(key => params.has(key));
    });
    assert.equal(await rank.getAttribute('aria-sort'), 'ascending');
    assert.equal(parsed().search, '?utm_source=qa');
    assert.equal(parsed().hash, testHash);
    for (const [year, href] of [
      ['2023', 'https://sichuan.scol.com.cn/ggxw/202311/82406431.html'],
      [defaultYear, 'https://sichuan.scol.com.cn/ggxw/202610/83338600.html'],
    ]) {
      await edition.selectOption(year);
      await controls(year);
      assert.equal(await privateLinkPage.locator('#datasetSource a').getAttribute('href'), href);
    }
    await edition.selectOption('2022');
    await controls('2022');
    const jiaolong = privateLinkPage.locator('#resultRows tr').filter({
      has: privateLinkPage.getByRole('button', { name: '成都蛟龙港', exact: true }),
    });
    assert.equal(await jiaolong.count(), 1);
    assert.equal((await jiaolong.locator('.rank-value').textContent()).trim(), '10');
    assert.match((await jiaolong.locator('.rank-delta').textContent()).trim(), /^↓\s*1$/);
  } finally {
    await privateLinkPage.close();
  }

  const privateCityPage = await browser.newPage({ viewport: { width: 1280, height: 844 } });
  try {
    await privateCityPage.goto(base + '/tools/sichuan_private_rank/');
    const city = privateCityPage.locator('#cityFilter');
    const rows = privateCityPage.locator('#resultRows tr');
    await city.locator('option[value="宜宾市"]').waitFor({ state: 'attached' });
    assert.equal(await rows.count(), 100);
    await city.selectOption('宜宾市');
    assert.ok(await rows.count() > 0);
    assert.ok((await rows.locator('[data-col=city]').allTextContents()).every(value => value === '宜宾市'));
    assert.equal(await rows.getByRole('button', { name: '四川英发睿能科技股份有限公司', exact: true }).count(), 1);
    await city.selectOption('');
    const privateEdition = privateCityPage.locator('#editions');
    const privateSearch = privateCityPage.locator('#companySearch');
    const metal = '中国金属资源利用有限公司';
    assert.equal(await city.locator('option[value="开曼群岛"]').count(), 0);
    for (const [year, rank, revenue] of [['2021', '14', '166.99'], ['2022', '27', '127.91']]) {
      await privateEdition.selectOption(year);
      await privateCityPage.waitForFunction(value => new URL(location.href).searchParams.get('year') === value, year);
      const historicalURL = privateCityPage.url();
      assert.equal(await rows.count(), 100);
      await city.selectOption('绵阳市');
      assert.equal(await rows.getByRole('button', {name:metal, exact:true}).count(), 0);
      await city.selectOption('开曼群岛');
      assert.equal(await rows.count(), 1);
      assert.equal(await rows.first().locator('[data-col=rank]').textContent(), rank);
      assert.equal(await rows.first().locator('[data-col=city]').textContent(), '开曼群岛');
      assert.equal(await rows.first().locator('[data-col=revenueWan]').textContent(), revenue);
      assert.equal((await rows.first().locator('.rank-delta').textContent()).trim(), year === '2021' ? '-' : '↓ 13');
      await rows.getByRole('button', {name:metal, exact:true}).click();
      const facts = privateCityPage.locator('#companyDetailBody dl');
      assert.equal(await facts.getByText('开曼群岛', {exact:true}).count(), 1);
      await clickDialogClose(privateCityPage.locator('#companyDetail form button'));
      await city.selectOption('');
      await privateSearch.fill('开曼群岛');
      assert.equal(await rows.getByRole('button', {name:metal, exact:true}).count(), 1);
      await privateSearch.fill('');
      assert.equal(privateCityPage.url(), historicalURL, 'search, region and detail must not alter the selected year URL');
    }
    await city.selectOption('开曼群岛');
    await privateEdition.selectOption('2026');
    assert.equal(await city.locator('option[value="开曼群岛"]').count(), 0);
    assert.equal(await rows.count(), 100);
    await privateEdition.selectOption('2022');
    assert.equal(await city.locator('option[value="开曼群岛"]').count(), 1);
    assert.equal(await rows.count(), 100);
    await privateSearch.fill('龙佰四川矿冶有限公司');
    const mining = rows.filter({hasText:'龙佰四川矿冶有限公司'});
    await mining.getByRole('button', {name:'龙佰四川矿冶有限公司', exact:true}).click();
    const priorMiningYear = privateCityPage.locator('#companyDetailBody tr').filter({has:privateCityPage.getByRole('cell',{name:'2020',exact:true})});
    assert.deepEqual(await priorMiningYear.getByRole('cell').allTextContents(), ['2020','79','284,927']);
    await clickDialogClose(privateCityPage.locator('#companyDetail form button'));
    for (const [year, name, priorDataYear, priorRank, priorRevenue] of [
      ['2023','四川邦泰投资集团有限责任公司','2021','17','1,716,251'],
      ['2024','四川盛屯锌锗科技有限公司','2022','56','633,818'],
    ]) {
      await privateSearch.fill('');
      await privateEdition.selectOption(year);
      await privateSearch.fill(name);
      assert.equal(await rows.count(), 1);
      await rows.getByRole('button',{name, exact:true}).click();
      const prior = privateCityPage.locator('#companyDetailBody tr').filter({has:privateCityPage.getByRole('cell',{name:priorDataYear,exact:true})});
      assert.deepEqual(await prior.getByRole('cell').allTextContents(), [priorDataYear,priorRank,priorRevenue]);
      await clickDialogClose(privateCityPage.locator('#companyDetail form button'));
    }
    await privateSearch.fill('');
    await privateEdition.selectOption('2026');
    for (const [name, delta, priorYears] of [
      ['益海嘉里(广汉)粮油食品工业有限公司', /↓\s*2/, ['2025','2024','2023','2022','2021']],
      ['楷德电子工程设计有限公司', /↓\s*23/, ['2025','2024','2022']],
    ]) {
      await privateSearch.fill(name);
      const row = rows.filter({has:privateCityPage.getByRole('button',{name,exact:true})});
      assert.equal(await row.count(), 1);
      assert.match(await row.locator('.rank-delta').textContent(), delta);
      await row.getByRole('button',{name,exact:true}).click();
      await privateCityPage.locator('#companyDetailBody tr').first().waitFor();
      const historyYears = await privateCityPage.locator('#companyDetailBody tr td:first-child').allTextContents();
      assert.deepEqual(historyYears, priorYears);
      await clickDialogClose(privateCityPage.locator('#companyDetail form button'));
    }
    const aliasRow = async (year, term, name, rank) => {
      await privateSearch.fill('');
      await privateEdition.selectOption(year);
      await privateSearch.fill(term);
      assert.equal(await rows.locator('[data-col=name] button').count(), name ? 1 : 0, term);
      if (!name) return;
      const row = rows.filter({ has: privateCityPage.getByRole('button', { name, exact: true }) });
      assert.equal(await row.count(), 1, term);
      assert.equal((await row.locator('.rank-value').textContent()).trim(), rank, term);
      return row;
    };
    const quxin = '四川渠心科技集团有限公司';
    await aliasRow('2026', '广东心里程投资集团有限公司', quxin, '9');
    await city.selectOption('成都市');
    assert.equal(await rows.getByRole('button', { name: quxin, exact: true }).count(), 0);
    await city.selectOption('达州市');
    assert.equal(await rows.getByRole('button', { name: quxin, exact: true }).count(), 1);
    await city.selectOption('');
    await aliasRow('2022', '广东心里程投资集团有限公司', quxin, '9');
    const shengxin = '盛新锂能集团股份有限公司';
    await aliasRow('2023', '广东威华股份有限公司', shengxin, '30');
    await aliasRow('2026', '深圳盛新锂能集团股份有限公司', shengxin, '79');
    const dekang = '四川德康控股集团有限公司';
    await aliasRow('2026', '四川德盛荣和实业有限公司', dekang, '8');
    await aliasRow('2024', '四川德盛荣和实业集团有限公司', null);
    await aliasRow('2024', '四川德康农牧食品集团股份有限公司', '四川德康农牧食品集团股份有限公司', '26');
    await aliasRow('2026', '心里程控股集团有限公司', null);
    const privateQueryModules = await privateCityPage.locator('script[type="module"][src]').evaluateAll(scripts =>
      scripts.filter(script => new URL(script.src).pathname === '/tools/sichuan_private_rank/query.mjs').length);
    assert.equal(privateQueryModules, 1);
    const yingfaOld = '安徽英发睿能科技股份有限公司';
    await aliasRow('2025', yingfaOld, null);
    await aliasRow('2025', '宜宾英发德耀科技有限公司', '宜宾英发德耀科技有限公司', '78');
    const yingfa = await aliasRow('2026', yingfaOld, '四川英发睿能科技股份有限公司', '20');
    assert.equal((await yingfa.locator('.rank-delta').textContent()).trim(), '-');
    const kanghong = '成都康弘药业集团股份有限公司';
    await aliasRow('2021', '成都伊尔康制药有限公司', kanghong, '63');
    await aliasRow('2023', '成都大西南制药有限公司', null);
    await aliasRow('2026', '成都大西南制药股份有限公司', kanghong, '87');
    await aliasRow('2026', '成都康弘制药有限公司', null);
    const renruiOld = '成都西南人瑞人力资源服务有限公司';
    const renrui = '人瑞人才科技集团有限公司';
    await aliasRow('2024', renruiOld, null);
    await aliasRow('2025', renruiOld, renrui, '69');
    const renruiRow = await aliasRow('2026', renruiOld, renrui, '90');
    assert.equal((await renruiRow.locator('.rank-delta').textContent()).trim(), '↓ 21');
    await aliasRow('2026', '人瑞人才科技控股有限公司', null);
    await aliasRow('2025', '四川豫恒实业有限公司', null);
    await aliasRow('2025', '广元中孚高精铝材有限公司', '广元中孚高精铝材有限公司', '92');
    await aliasRow('2024', '四川新希望农业股份有限公司', null);
    await aliasRow('2024', '新希望控股集团有限公司', '新希望控股集团有限公司', '1');
    await aliasRow('2026', '成都天齐实业（集团）有限公司', null);
    await aliasRow('2026', '张家港天齐锂业有限公司', null);
    const libaoOld = '宜宾锂宝新材料有限公司';
    const libaoNew = '宜宾锂宝新材料股份有限公司';
    await aliasRow('2023', libaoNew, libaoOld, '66');
    const libao = await aliasRow('2024', libaoNew, libaoOld, '76');
    assert.equal((await libao.locator('.rank-delta').textContent()).trim(), '↓ 10');
    await aliasRow('2025', libaoNew, null);
    await aliasRow('2026', libaoOld, null);
    await aliasRow('2024', '广州锂宝新材料有限公司', null);
    await aliasRow('2024', '宜宾光原锂电材料有限公司', null);
    await aliasRow('2025', '成都市新都化工股份有限公司', '成都云图控股股份有限公司', '19');
    await aliasRow('2026', '成都云图生活电子商务有限公司', null);
    await aliasRow('2022', '四川雅化实业集团有限公司', '四川雅化实业集团股份有限公司', '62');
    await aliasRow('2026', '四川雅化实业集团运输有限公司', null);
    const hongqiOld = '成都红旗连锁有限公司';
    const hongqiNew = '成都红旗连锁股份有限公司';
    const hongqi = await aliasRow('2024', hongqiOld, hongqiNew, '23');
    assert.equal((await hongqi.locator('.rank-delta').textContent()).trim(), '↓ 4');
    await aliasRow('2021', hongqiOld, hongqiNew, '15');
    await aliasRow('2025', hongqiOld, null);
    await aliasRow('2024', '成都红旗商厦有限责任公司', null);
    await aliasRow('2024', '成都红旗资产管理（集团）有限公司', null);
    const wineOld = '四川壹玖壹玖酒类供应链管理股份有限公司';
    const wineNew = '壹玖壹玖酒类平台科技股份有限公司';
    const wine = await aliasRow('2025', wineOld, wineNew, '93');
    assert.equal((await wine.locator('.rank-delta').textContent()).trim(), '↓ 18');
    await aliasRow('2021', wineOld, wineNew, '50');
    await aliasRow('2026', wineOld, null);
    await aliasRow('2025', '壹玖壹玖集团有限公司', null);
    await aliasRow('2025', '成都壹玖壹玖酒类供应链管理有限公司', null);
    const jinxiangOld = '四川金象化工股份有限公司';
    const jinxiang = '四川金象化工产业集团股份有限公司';
    const sairuiOld = '四川金圣赛瑞化工有限责任公司';
    const sairui = '四川金象赛瑞化工股份有限公司';
    await aliasRow('2021', jinxiangOld, null);
    await aliasRow('2021', sairuiOld, sairui, '33');
    await aliasRow('2022', sairuiOld, null);
    const jinxiangRow = await aliasRow('2022', jinxiangOld, jinxiang, '39');
    assert.equal((await jinxiangRow.locator('.rank-delta').textContent()).trim(), '-');
    await aliasRow('2026', jinxiangOld, jinxiang, '39');
    await aliasRow('2026', sairuiOld, null);
    await aliasRow('2021', '新疆金象赛瑞煤化工科技有限公司', null);
    const teway = '四川天味食品集团股份有限公司';
    await aliasRow('2021', '四川天味食品股份有限公司', teway, '91');
    await aliasRow('2021', '四川天味实业有限公司', teway, '91');
    await aliasRow('2022', '四川天味实业有限公司', null);
    const kelunOld = '四川科伦大药厂有限责任公司';
    const kelun = '四川科伦药业股份有限公司';
    await aliasRow('2023', kelunOld, null);
    await aliasRow('2023', '四川科伦实业集团有限公司', '四川科伦实业集团有限公司', '7');
    const kelunRow = await aliasRow('2024', kelunOld, kelun, '17');
    assert.equal((await kelunRow.locator('.rank-delta').textContent()).trim(), '-');
    await aliasRow('2025', kelunOld, kelun, '16');
    const jinluOld = '四川金路集团股份有限公司';
    const jinlu = '四川新金路集团股份有限公司';
    await aliasRow('2021', jinluOld, jinlu, '94');
    const jinluRow = await aliasRow('2022', jinluOld, jinlu, '100');
    assert.equal((await jinluRow.locator('.rank-delta').textContent()).trim(), '↓ 6');
    await aliasRow('2023', jinluOld, null);
    await aliasRow('2022', '四川省金路树脂有限公司', null);
    await aliasRow('2024', '成都玖壹叁零网络科技有限公司', '成都星邦互娱网络科技有限公司', '73');
    await aliasRow('2025', '成都玖壹叁零网络科技有限公司', null);
    await aliasRow('2026', '成都倍特制药有限公司', '成都倍特药业股份有限公司', '96');
    await aliasRow('2026', '四川沱牌集团有限公司', '四川沱牌舍得集团有限公司', '89');
    await aliasRow('2026', '舍得酒业股份有限公司', null);
    for (const [term, name, rank, delta, history] of [
      ['四川豫恒实业有限公司', '四川中孚科技发展有限公司', '44', '-', ['2025']],
      ['四川新希望农业股份有限公司', '新希望六和股份有限公司', '3', '持平', ['2025','2024']],
      ['四川天齐锂业股份有限公司', '天齐锂业股份有限公司', '38', '↓ 11', ['2025','2024','2023','2022','2021','2020']],
      ['成都市新都化工股份有限公司', '成都云图控股股份有限公司', '16', '↑ 3', ['2025','2024','2023']],
      ['四川雅化实业集团有限公司', '四川雅化实业集团股份有限公司', '45', '↑ 4', ['2025','2024','2023','2022','2021','2020']],
    ]) {
      const row = await aliasRow('2026', term, name, rank);
      assert.equal((await row.locator('.rank-delta').textContent()).trim(), delta, term);
      await row.getByRole('button', { name, exact: true }).click();
      const dialog = privateCityPage.locator('#companyDetail');
      assert.equal(await dialog.locator('#companyDetailTitle').textContent(), name, term);
      assert.deepEqual(await dialog.locator('#companyDetailBody tr td:first-child').allTextContents(), history, term);
      await clickDialogClose(dialog.locator('form button'));
      await dialog.waitFor({ state: 'hidden' });
      await privateCityPage.waitForFunction(() => document.activeElement?.matches('#resultRows button'));
    }
    await privateSearch.click();
    await privateSearch.fill('');
    assert.equal(await privateSearch.inputValue(), '');
    await privateCityPage.waitForFunction(() => document.querySelector('#resultRows').rows.length === 100);
    assert.equal(await rows.count(), 100);
  } finally {
    await privateCityPage.close();
  }
  const sichuanComprehensiveURL = base + '/tools/sichuan_enterprise_rank/';
  const staticSichuan = await browser.newPage({ javaScriptEnabled: false });
  try {
    await staticSichuan.goto(sichuanComprehensiveURL);
    assert.equal(await staticSichuan.locator('#resultRows tr').count(), 100);
    const staticAmounts = await staticSichuan.locator('#resultRows td[data-col=revenueWan]').allTextContents();
    assert.ok(staticAmounts.every(value => /^[\d,]+\.\d{2}$/.test(value)));
    assert.ok(staticAmounts.some(value => value.endsWith('.00')));
    assert.equal(await staticSichuan.locator('#resultRows tr').first().locator('[data-col=name]').textContent(), '通威集团有限公司');
    assert.match(await staticSichuan.locator('#resultStatus').textContent(), /2025 年版 · 统计 2024 年/);
    assert.equal(await staticSichuan.locator('#cityFilterLabel').textContent(), '注册地');
    assert.equal(await staticSichuan.locator('#cityFilter option[value=""]').textContent(), '全部注册地');
    assert.equal(await staticSichuan.locator('#registrationScope').count(), 0);
    assert.doesNotMatch(await staticSichuan.locator('.workspace-footer').textContent(), /注册地已核|核对补录/);
    assert.match(await staticSichuan.locator('.workspace-footer').textContent(), /“较上年”由本站计算/);
    const publicRankManifest = JSON.parse(await staticSichuan.locator('#rankManifest').textContent());
    assert.ok(publicRankManifest.manifest.editions.every(edition => !Object.hasOwn(edition, 'cityCoverage')));
    assert.deepEqual(Object.fromEntries([2021,2022,2023,2024,2025].map(year=>[year,publicRankManifest.documents[year].flatMap(([name,,city], i)=>city?[]:[[i+1,name]])])), {
      2021:[],
      2022:[],
      2023:[],
      2024:[],
      2025:[],
    });
    assert.deepEqual(await staticSichuan.locator('#resultRows tr').filter({has:staticSichuan.locator('td[data-col=city]').getByText('—',{exact:true})}).locator('td[data-col=name]').allTextContents(), []);
    assert.equal(await staticSichuan.locator('link[rel=canonical]').getAttribute('href'), 'https://www.linchun.com.cn/tools/sichuan_enterprise_rank/');
    for (const [year, articlePath, headers] of [
      [2021, '/posts/757e4b51.html', ['排名', '公司名称', '营业收入（万元）']],
      [2022, '/posts/1a0b935c.html', ['2022 版排名', '企业名称', '2021 年度营收（万元）', '2021 版排名', '2020 年度营收（万元）', '排名变化', '变化幅度']],
    ]) {
      await staticSichuan.goto(base + articlePath);
      const title = year + ' 年版四川企业 100 强';
      assert.equal(await staticSichuan.locator('h1.posttitle').textContent(), title);
      assert.equal(await staticSichuan.title(), title);
      assert.equal(await staticSichuan.locator('meta[property="og:title"]').getAttribute('content'), title);
      assert.equal(await staticSichuan.locator('link[rel=canonical]').getAttribute('href'), 'https://www.linchun.com.cn' + articlePath);
      assert.deepEqual(await staticSichuan.locator('table thead th').allTextContents(), headers);
    }
    const dongfangElectric = staticSichuan.locator('tbody tr').filter({ has: staticSichuan.getByRole('cell', { name:'东方电气股份有限公司', exact:true }) });
    assert.deepEqual(await dongfangElectric.locator('td').allTextContents(), ['19','东方电气股份有限公司','4782000','-','-','-','-']);
    const jointEntry = staticSichuan.locator('tbody tr').filter({
      has: staticSichuan.getByRole('cell', { name: '成都蛟龙港', exact: true }),
    });
    assert.deepEqual(await jointEntry.locator('td').allTextContents(),
      ['30', '成都蛟龙港', '2697738', '35', '2545036', '不直接比较', '-']);
    assert.match(await staticSichuan.locator('.content.e-content').textContent(),
      /成都蛟龙港两版均为联合申报.+不将两次申报视为同一统计口径/);
    await staticSichuan.goto(base + '/posts/73c5ae0.html');
    for (const [bank, caption, href] of [
      ['渤海银行', '分行简介', 'https://www.cbhb.com.cn/cbhbank/jrwm/cdfx/index.shtml'],
      ['长城华西银行', '官方网点分布', 'https://www.gwbank.com.cn/main/gywm/wdfb/index.html'],
      ['第一商业银行（台湾）', '成都分行与开户资料', 'https://www.firstbank.com.tw/sites/fcb/zh_TW/1565683451624'],
    ]) {
      const row = staticSichuan.getByRole('row').filter({
        has: staticSichuan.getByRole('cell', {name:bank, exact:true}),
      });
      assert.equal(await row.getByRole('link', {name:caption, exact:true}).getAttribute('href'), href);
    }
    assert.deepEqual(await staticSichuan.locator('[id="成都市银行机构速览"] + table tbody td:nth-child(2)').allTextContents(),
      ['18', '19', '7', '15', '3']);
  } finally {
    await staticSichuan.close();
  }
  for (const width of [390, 1280]) {
    const page = await browser.newPage({ viewport: { width, height: 844 } });
    try {
      const rankDataRequests = [];
      page.on('request',request=>{if (/sichuan_enterprise_rank\/data\//.test(request.url())) rankDataRequests.push(request.url());});
      await page.goto(sichuanComprehensiveURL);
      const rows = page.locator('#resultRows tr');
      const city = page.locator('#cityFilter');
      const search = page.locator('#companySearch');
      const edition = page.locator('#editions');
      await city.locator('option[value="成都"]').waitFor({ state: 'attached' });
      for (const [year, name, rank, amount] of [
        ['2021', '四川邦泰投资有限责任公司', '60', '1,164,030.00'],
        ['2021', '四川新派餐饮管理有限公司', '32', '2,642,192.00'],
        ['2021', '中国石油天然气股份有限公司西南油气田分公司', '16', '5,335,878.00'],
        ['2024', '成都世纪贸易有限公司', '26', '3,759,780.54'],
        ['2023', '四川越盛能源集团有限公司', '86', '719,178.00'],
        ['2024', '四川越盛能源集团有限公司', '98', '761,623.05'],
        ['2023', '陕西延长石油集团四川销售有限公司', '49', '1,509,935.00'],
        ['2024', '中建三局集团西南有限公司', '56', '1,638,695.65'],
        ['2022', '四川众心乐旅游资源开发有限公司', '50', '1,449,409.43'],
        ['2025', '中建三局集团有限公司西南分公司', '52', '1,839,932.40'],
        ['2021', '中国石油天然气股份有限公司西南化工销售分公司', '37', '2,323,977.00'],
        ['2023', '中国华电集团有限公司四川分公司', '47', '1,550,620.00'],
        ['2025', '中国华电集团有限公司四川分公司', '61', '1,442,292.00'],
        ['2025', '中国石油天然气股份有限公司西南化工销售分公司', '29', '3,670,688.09'],
      ]) {
        await edition.selectOption(year);
        await page.waitForFunction(year => document.querySelector('#resultStatus').textContent.startsWith(year + ' 年版'), year);
        await city.selectOption('成都');
        await search.fill(name);
        assert.equal(await rows.count(), 1);
        assert.equal(await rows.first().locator('[data-col=rank] .rank-value').textContent(), rank);
        assert.equal(await rows.first().locator('[data-col=city]').textContent(), '成都');
        assert.equal(await rows.first().locator('[data-col=revenueWan]').textContent(), amount);
        assert.equal(await rows.first().getByRole('button',{name,exact:true}).count(), 1);
        await search.fill('');
        await city.selectOption('');
      }
      await edition.selectOption('2025');
      await page.waitForFunction(() => document.querySelector('#resultStatus').textContent.startsWith('2025 年版'));
      for (const [year,rank,amount,known] of [
        ['2021','35','2,545,036.00',true], ['2022','30','2,697,738.00',true],
        ['2023','31','3,059,768.00',true], ['2024','32','3,396,366.00',true], ['2025','28','3,673,188.00',true],
      ]) {
        await edition.selectOption(year);
        await page.waitForFunction(y => document.querySelector('#resultStatus').textContent.startsWith(y+' 年版'),year);
        if (known) await city.selectOption('成都');
        await search.fill('成都蛟龙港');
        assert.equal(await rows.count(),1);
        assert.equal(await rows.first().locator('[data-col=rank]').textContent(),rank);
        assert.equal(await rows.first().locator('[data-col=revenueWan]').textContent(),amount);
        assert.equal(await rows.first().locator('[data-col=city]').textContent(),known?'成都':'—');
        assert.equal(await rows.first().locator('[data-col=delta]').textContent(),'—');
        await rows.first().getByRole('button',{name:'成都蛟龙港',exact:true}).click();
        const jointDetail=page.locator('#companyDetails');
        assert.equal(await jointDetail.locator('#detailHistory tr').count(),1);
        if (year==='2021' || year==='2025') {
          assert.match(await jointDetail.textContent(),/联合申报。成都为两家共同注册城市/);
          assert.equal(await jointDetail.getByRole('link',{name:'合报主体依据'}).count(),1);
          assert.equal(await jointDetail.getByRole('link',{name:'民企榜原图'}).count(),0);
        } else if (year==='2024') {
          assert.match(await jointDetail.textContent(),/城市来自同期四川民企榜/);
          assert.equal(await jointDetail.getByRole('link',{name:'民企榜发布'}).count(),1);
        } else if (known) {
          assert.match(await jointDetail.textContent(),/成都蛟龙投资有限责任公司、成都蛟龙经济开发有限公司联合申报/);
          assert.equal(await jointDetail.getByRole('link',{name:'民企榜原图'}).count(),1);
        } else assert.equal(await jointDetail.getByRole('link',{name:'民企榜原图'}).count(),0);
        await clickDialogClose(jointDetail.getByRole('button',{name:'关闭详情'}));
        await jointDetail.waitFor({state:'hidden'});
        await search.fill('');
        if (known) await city.selectOption('');
      }
      for (const [year, notPresent] of [['2024', '中建三局集团有限公司西南分公司'], ['2025', '中建三局集团西南有限公司']]) {
        await edition.selectOption(year);
        await page.waitForFunction(year => document.querySelector('#resultStatus').textContent.startsWith(year + ' 年版'), year);
        await search.fill(notPresent);
        assert.equal(await rows.getByRole('button', {name:notPresent, exact:true}).count(), 0);
        await search.fill('');
      }
      // The joint detail tests above change filters and dialog focus; restart the baseline checks from the public URL.
      await page.goto(sichuanComprehensiveURL);
      await city.locator('option[value="宜宾"]').waitFor({state:'attached'});
      await city.selectOption('宜宾');
      const yibinFuel = rows.getByRole('button',{name:'中核建中核燃料元件有限公司',exact:true});
      await yibinFuel.waitFor({state:'attached'});
      assert.equal(await yibinFuel.count(),1);
      await city.selectOption('成都');
      assert.equal(await rows.count(), 64);
      for (const name of ['中国石油天然气股份有限公司四川销售分公司', '四川省交通运输集团有限责任公司', '太平人寿保险有限公司四川分公司', '中国石油天然气股份有限公司西南化工销售分公司', '中国华电集团有限公司四川分公司']) {
        const registeredRow = rows.filter({has:page.getByRole('button',{name,exact:true})});
        assert.equal(await registeredRow.count(), 1);
        assert.equal(await registeredRow.locator('[data-col=city]').textContent(), '成都');
      }
      assert.equal(await rows.getByRole('button',{name:'中邮人寿保险股份有限公司四川分公司',exact:true}).count(),1);
      assert.equal(await rows.getByRole('button',{name:'四川中烟工业有限责任公司',exact:true}).count(),1);
      assert.equal(await rows.getByRole('button',{name:'陕西延长石油集团四川销售有限公司',exact:true}).count(),1);
      assert.equal(await rows.getByRole('button',{name:'中国电子科技集团第十研究所',exact:true}).count(),1);
      assert.equal(await rows.getByRole('button',{name:'四川德康农牧食品集团股份有限公司',exact:true}).count(),1);
      assert.equal(await rows.getByRole('button',{name:'四川省高宇集团有限公司',exact:true}).count(),1);
      assert.equal(await rows.getByRole('button',{name:'四川特驱投资集团有限公司',exact:true}).count(),1);
      assert.equal(await rows.getByRole('button',{name:'中国电子科技集团公司第二十九研究所',exact:true}).count(),1);
      assert.equal(await rows.getByRole('button',{name:'中国电建集团成都勘测设计研究院有限公司',exact:true}).count(),1);
      assert.equal(await rows.getByRole('button', {name:'四川新华出版发行集团有限公司', exact:true}).count(), 1);
      assert.equal(await rows.getByRole('button', {name:'成都京东世纪贸易有限公司', exact:true}).count(), 1);
      for (const name of ['成都红旗连锁股份有限公司', '成都轨道交通集团有限公司']) {
        assert.equal(await rows.getByRole('button', {name, exact:true}).count(), 1);
      }
      await city.selectOption('');
      await search.fill('通威');
      assert.equal(await rows.count(), 1);
      await rows.first().getByRole('button', { name: '通威集团有限公司' }).click();
      await page.waitForFunction(() => document.querySelectorAll('#detailHistory tr').length === 5);
      const detailAmounts = await page.locator('#detailHistory tr td:last-child').allTextContents();
      assert.ok(detailAmounts.every(value => /^[\d,]+\.\d{2}$/.test(value)));
      assert.ok(detailAmounts.includes('24,137,998.00'));
      assert.equal(await page.locator('#detailBody .rank-detail-facts dd').last().textContent(), await rows.first().locator('[data-col=revenueWan]').textContent());
      await clickDialogClose(page.locator('#companyDetails').getByRole('button', { name: '关闭详情' }));
      await page.locator('#companyDetails').waitFor({ state: 'hidden' });
      await search.fill('成都世纪贸易');
      const jdRow = rows.filter({ has: page.getByRole('button', { name: '成都京东世纪贸易有限公司', exact: true }) });
      await jdRow.waitFor({ state: 'visible' });
      assert.equal(await rows.count(),1);
      assert.equal(await jdRow.locator('[data-col=delta]').textContent(),'持平');
      await jdRow.getByRole('button',{name:'成都京东世纪贸易有限公司',exact:true}).click();
      assert.match(await page.locator('#detailHistory').textContent(),/2024 年版.*成都世纪贸易有限公司/s);
      await clickDialogClose(page.locator('#companyDetails').getByRole('button',{name:'关闭详情'}));
      await page.locator('#companyDetails').waitFor({ state: 'hidden' });
      await search.fill('四川新派餐饮管理有限公司');
      assert.equal(await rows.count(),1);
      assert.match(await rows.first().locator('[data-col=delta]').textContent(),/↓\s*2/);
      await rows.first().getByRole('button',{name:'四川新派餐饮管理集团有限公司',exact:true}).click();
      assert.match(await page.locator('#detailHistory').textContent(),/2024 年版.*四川新派餐饮管理有限公司/s);
      assert.equal(await page.locator('#companyDetails').getByRole('link',{name:'核对依据'}).getAttribute('href'),'https://www.hkexnews.hk/listedco/listconews/sehk/2026/0424/2026042401135_c.pdf#page=10');
      await clickDialogClose(page.locator('#companyDetails').getByRole('button',{name:'关闭详情'}));
      await page.locator('#companyDetails').waitFor({ state: 'hidden' });
      await search.fill('');
      await page.waitForFunction(() => document.querySelector('#resultRows').rows.length === 100);
      if (width === 390) {
        const toggle = page.locator('#rank-full-table');
        await toggle.check();
        assert.equal(await rows.first().locator('[data-col=delta]').isVisible(), true);
      }
      const revenue = page.locator('button[data-sort=revenue]');
      await revenue.click();
      assert.equal(await revenue.locator('..').getAttribute('aria-sort'), 'descending');
      await revenue.click();
      assert.equal(await revenue.locator('..').getAttribute('aria-sort'), 'ascending');
      assert.equal(await rows.first().locator('[data-col=revenueWan]').textContent(), '823,976.31');
      await edition.selectOption('2023');
      await page.waitForFunction(() => document.querySelector('#resultStatus').textContent.startsWith('2023 年版'));
      assert.equal(await rows.count(), 100);
      assert.equal(await city.isVisible(), true);
      assert.equal(await page.locator('#cityFilterLabel').textContent(),'注册地');
      assert.equal(await city.locator('option[value=""]').textContent(),'全部注册地');
      assert.equal(await page.locator('#registrationScope').count(), 0);
      assert.doesNotMatch(await page.locator('.workspace-footer').textContent(), /注册地已核|核对补录/);
      assert.ok((await rows.locator('td[data-col=revenueWan]').allTextContents()).every(value => /^[\d,]+\.\d{2}$/.test(value)));
      await city.selectOption('攀枝花');
      await city.selectOption('攀枝花');
      for (const name of ['中国十九冶集团有限公司','四川川煤华荣能源有限责任公司']) {
        assert.equal(await rows.getByRole('button',{name,exact:true}).count(),1);
      }
      await city.selectOption('遂宁');
      assert.ok(await rows.count()>0);
      assert.ok((await rows.locator('[data-col=city]').allTextContents()).every(x=>x==='遂宁'));
      await city.selectOption('成都');
      const huadianIn2023 = rows.filter({has:page.getByRole('button',{name:'中国华电集团有限公司四川分公司',exact:true})});
      assert.equal(await huadianIn2023.count(), 1);
      assert.equal(await huadianIn2023.locator('[data-col=rank] .rank-value').textContent(), '47');
      assert.equal(await huadianIn2023.locator('[data-col=city]').textContent(), '成都');
      assert.equal(await huadianIn2023.locator('[data-col=revenueWan]').textContent(), '1,550,620.00');
      const taipingIn2023 = rows.filter({has:page.getByRole('button',{name:'太平人寿保险有限公司四川分公司',exact:true})});
      assert.equal(await taipingIn2023.locator('[data-col=city]').textContent(), '成都');
      const newChengduRow = rows.filter({has:page.getByRole('button',{name:'四川新派餐饮管理有限公司',exact:true})});
      assert.equal(await newChengduRow.count(), 1);
      assert.equal(await newChengduRow.locator('[data-col=city]').textContent(), '成都');
      await city.selectOption('');
      assert.equal(new URL(page.url()).searchParams.get('year'), '2023');
      await page.reload();
      await edition.locator('option:checked').waitFor({state:'attached'});
      await page.waitForFunction(()=>document.querySelector('#resultStatus').textContent.startsWith('2023 年版'));
      assert.deepEqual(rankDataRequests,[]);
      assert.equal(await page.locator('#datasetSource a').count(),1);
      for (const year of ['2021', '2022']) {
        await edition.selectOption(year);
        await page.waitForFunction(y => document.querySelector('#resultStatus').textContent.startsWith(y + ' 年版'), year);
        assert.equal(await rows.count(), 100);
        assert.equal(await page.locator('#cityFilterLabel').textContent(), '注册地');
        assert.equal(await city.locator('option[value=""]').textContent(), '全部注册地');
        assert.equal(await page.locator('#registrationScope').count(), 0);
        assert.doesNotMatch(await page.locator('.workspace-footer').textContent(), /注册地已核|核对补录/);
        if (year === '2022') {
          await city.selectOption('成都');
          for (const name of ['中嘉汽车制造（成都）有限公司', '太平人寿保险有限公司四川分公司', '中国石油天然气股份有限公司四川销售分公司']) {
            const newChengduRow = rows.filter({has:page.getByRole('button',{name,exact:true})});
            assert.equal(await newChengduRow.count(), 1);
            assert.equal(await newChengduRow.locator('[data-col=city]').textContent(), '成都');
          }
          await city.selectOption('');
        }
        if (year === '2021') {
          await city.selectOption('成都');
          const chemicalSales = rows.filter({has:page.getByRole('button',{name:'中国石油天然气股份有限公司西南化工销售分公司',exact:true})});
          assert.equal(await chemicalSales.count(), 1);
          assert.equal(await chemicalSales.locator('[data-col=rank] .rank-value').textContent(), '37');
          assert.equal(await chemicalSales.locator('[data-col=city]').textContent(), '成都');
          assert.equal(await chemicalSales.locator('[data-col=revenueWan]').textContent(), '2,323,977.00');
          await city.selectOption('');
        }
        await search.fill('凉山矿业股份有限公司');
        assert.equal(await rows.count(), 1);
        assert.equal(await rows.first().locator('[data-col=city]').textContent(), '凉山');
        await search.fill('');
      }
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true);

      await page.goto(sichuanComprehensiveURL + '?year=2012');
      await page.waitForFunction(() => !new URL(location.href).searchParams.has('year'));
      assert.equal(await edition.inputValue(), '2025');
      assert.equal(await edition.locator('option[value="2012"]').count(), 0);
      assert.equal(await rows.count(), 100);

      await page.goto(sichuanComprehensiveURL + '?year=2019');
      await page.waitForFunction(() => document.querySelector('#resultStatus').textContent.startsWith('2019 年版 · 发布于 2019-12-17'));
      assert.equal(await rows.count(), 100);
      assert.equal(await city.isVisible(), false);
      assert.equal(await rows.first().locator('[data-col=revenueWan]').textContent(), '13,117,718.00');
      assert.equal(await rows.last().locator('[data-col=revenueWan]').textContent(), '346,200.00');
      assert.deepEqual(new Set(await rows.locator('[data-col=delta]').allTextContents()), new Set(['—']));
      await page.reload();
      await page.waitForFunction(() => document.querySelector('#resultStatus').textContent.startsWith('2019 年版'));
      await search.fill('四川长虹电子控股集团');
      await rows.getByRole('button',{name:'四川长虹电子控股集团有限公司',exact:true}).click();
      assert.deepEqual(await page.locator('#detailHistory tr td:first-child').allTextContents(), ['2019 年版']);
      await clickDialogClose(page.locator('#companyDetails').getByRole('button',{name:'关闭详情'}));
      await page.goto(sichuanComprehensiveURL + '?year=2020');
      await page.waitForFunction(() => document.querySelector('#resultStatus').textContent.startsWith('2020 年版 · 统计 2019 年'));
      assert.equal(await rows.count(), 100);
      assert.equal(await city.isVisible(), false);
      assert.equal(await rows.first().locator('[data-col=revenueWan]').textContent(), '16,188,706.00');
      assert.equal(await rows.last().locator('[data-col=revenueWan]').textContent(), '395,420.00');
      assert.equal(await page.locator('#archiveNote').isVisible(), true);
      assert.equal(await page.locator('#datasetSource a').getAttribute('href'), 'https://sichuan.scol.com.cn/ggxw/202101/58011923.html');
      await page.reload();
      await page.waitForFunction(() => document.querySelector('#resultStatus').textContent.startsWith('2020 年版'));
      await search.fill('通威集团');
      await rows.getByRole('button',{name:'通威集团有限公司',exact:true}).click();
      assert.deepEqual(await page.locator('#detailHistory tr td:first-child').allTextContents(), ['2020 年版']);
      const companyDialog = page.locator('#companyDetails');
      // Native dialog close restores focus asynchronously. Register the close listener
      // before clicking, then wait for the opening row before clearing the search.
      await companyDialog.evaluate(dialog => {
        dialog.dataset.smokeCloseObserved = 'false';
        dialog.addEventListener('close', () => { dialog.dataset.smokeCloseObserved = 'true'; }, { once: true });
      });
      await clickDialogClose(companyDialog.getByRole('button',{name:'关闭详情'}));
      await page.waitForFunction(() => document.querySelector('#companyDetails').dataset.smokeCloseObserved === 'true' &&
        document.activeElement?.closest('#resultRows'));
      await search.fill('');
      await page.waitForFunction(() => document.querySelector('#companySearch')?.value === '' &&
        document.querySelector('#resultRows')?.rows.length === 100);
      await edition.selectOption('2021');
      await page.waitForFunction(() => document.querySelector('#resultStatus').textContent.startsWith('2021 年版'));
      assert.equal(await rows.count(), 100);
      assert.deepEqual((await rows.locator('[data-col=delta]').allTextContents()).slice(0,4), ['—','—','↓ 1','持平']);
      await search.fill('通威集团');
      await rows.getByRole('button',{name:'通威集团有限公司',exact:true}).click();
      assert.ok(!(await page.locator('#detailHistory tr td:first-child').allTextContents()).some(y=>y==='2020 年版'||y==='2019 年版'||y==='2012 年版'));
      assert.deepEqual(rankDataRequests,[]);
    } finally {
      await page.close();
    }
  }
  // FY2014 Minzu is discoverable, but its qualified figures only belong in its own annual detail.
  for (const width of [1280, 390]) {
    const page = await browser.newPage({ viewport: { width, height: 844 } });
    try {
      await page.goto(base + '/tools/broker_rank/?year=2014');
      const key = page.locator('#companySearch');
      const detail = page.locator('#issuerDetail');
      const company = (name) => page.locator('tbody tr').filter({
        has: page.getByRole('button', { name, exact: true }),
      });
      const check = async (name, expected, reference) => {
        const row = company(name);
        await row.getByRole('button', { name, exact: true }).waitFor();
        const cells = ['revenue','profit','assets','equity'];
        if (reference) {
          assert.equal(await row.locator('td').first().textContent(), '—');
          assert.deepEqual(await row.locator('td[data-metric]').allTextContents(), cells.map(() => '—'));
        } else {
          assert.match(await row.locator('td').first().textContent(), /^\d+$/);
        }
        await row.getByRole('button', { name, exact: true }).click();
        const current = detail.locator('.detail-active-year');
        await detail.locator('.detail-active-year').filter({ has: page.getByText(expected[0], { exact: true }) }).waitFor({ state: 'attached' });
        const amounts = await current.locator('td[data-detail-metric]').allTextContents();
        assert.deepEqual(amounts, expected);
        const note = detail.locator('.detail-reference-notes li').filter({ hasText: /^2014 年：2014 年审计报告为保留意见；次年报告重列货币资金、可供出售金融资产及相关收益，营业收入、净利润、总资产、净资产未变，仅供查阅，不参与排名。$/ });
        assert.equal(await note.count(), name === '中国民族证券有限责任公司' ? 1 : 0);
        assert.equal((await current.locator('th, td').first().textContent()).slice(0, 4), reference || name === '方正证券股份有限公司' ? '2014' : '2015');
        await clickDialogClose(detail.getByRole('button', { name: '关闭详情' }));
        await detail.waitFor({ state: 'hidden' });
      };
      await page.locator('#datasetNotes').getByText(/112 家参与排名、8 家未参与排名/).waitFor();
      const figures = ['19.35','5.77','266.20','75.37'];
      await key.fill('民族');
      await check('中国民族证券有限责任公司', figures, true);
      await key.fill('方正');
      await check('方正证券股份有限公司', ['40.46','16.46','762.00','299.77'], false);
      await selectBrokerYear(page, 2015);
      await key.fill('民族');
      await check('中国民族证券有限责任公司', ['29.65','6.16','312.75','81.45'], false);
    } finally {
      await page.close();
    }
  }
  // Exact signed-source precision and the additional restatement note must not alter ranking eligibility.
  for (const width of [320, 390, 1280]) {
    const page = await browser.newPage({ viewport: { width, height: 844 } });
    try {
      await page.goto(base + '/tools/broker_rank/?year=2020');
      const detail = page.locator('#issuerDetail');
      for (const [year, name, amounts, note, ranked] of [
        [2020, '安信证券资产管理有限公司', ['3.81', '1.17', '14.16', '11.17'], '采用公司 2020 年度经审计单体数据。报告期为 1 月 16 日至 12 月 31 日，不参与排名。', false],
        [2021, '民生证券股份有限公司', ['29.96', '4.30', '511.38', '141.46'], '采用公司在 2024 年正式追溯重述的经审计母公司数据。', true],
        [2022, '银河金汇证券资产管理有限公司', ['4.72', '0.13', '15.99', '13.51'], '采用公司 2023 年审计报告按《企业会计准则解释第 16 号》追溯重述的 2022 年单体数据。', true],
      ]) {
        if (year !== 2020) await selectBrokerYear(page, year);
        await page.locator('#companySearch').fill(name);
        const button = page.getByRole('button', { name, exact: true });
        await button.waitFor();
        const row = page.locator('#resultRows tr').filter({ has: button });
        if (ranked) assert.match(await row.locator('.rank-value').innerText(), /^\d+$/);
        else {
          assert.equal(await row.locator('.rank-value').innerText(), '—');
          assert.deepEqual(await row.locator('td[data-metric]').allTextContents(), ['—', '—', '—', '—']);
        }
        await button.click();
        const current = detail.locator('.detail-active-year');
        const noteItem = (y) => detail.locator('.detail-reference-notes li').getByText(y + ' 年：' + note, { exact: true });
        await noteItem(year).waitFor({ state: 'attached' });
        assert.deepEqual(await current.locator('td[data-detail-metric]').allTextContents(), amounts);
        assert.equal((await current.locator('th, td').first().textContent()).slice(0, 4), String(year));
        if (year === 2021) for (const y of [2022, 2023]) assert.equal(await noteItem(y).count(), 1);
        if (year === 2022) assert.equal(await detail.locator('.detail-reference-notes li').filter({ hasText: /^2023 年：/ }).count(), 0);
        await clickDialogClose(detail.getByRole('button', { name: '关闭详情' }));
        await detail.waitFor({ state: 'hidden' });
      }
    } finally {
      await page.close();
    }
  }
  // Corporate events after FY2025 do not change the original entities or their rankings.
  for (const width of [320, 390, 1280]) {
    const page = await browser.newPage({ viewport: { width, height: 844 } });
    try {
      await page.goto(base + '/tools/broker_rank/?year=2025&metric=revenue&dir=desc');
      const detail = page.locator('#issuerDetail');
      const eventText = (date) => detail.locator('.detail-important-changes dt').evaluateAll(
        (labels, expected) => labels.filter(label => label.textContent === expected)
          .map(label => label.nextElementSibling.textContent), date);
      for (const [name, rank, origin, date, statement, extra] of [
        ['中国国际金融股份有限公司', '14', null, '2026-10-26', '吸收合并：中金公司换股吸收合并东兴证券、信达证券并完成交割；东兴证券、信达证券 A 股已于 10 月 19 日终止上市。', null],
        ['东兴证券股份有限公司', '28', null, '2026-10-26', '吸收合并：中金公司换股吸收合并东兴证券、信达证券并完成交割；东兴证券、信达证券 A 股已于 10 月 19 日终止上市。', null],
        ['信达证券股份有限公司', '35', null, '2026-10-26', '吸收合并：中金公司换股吸收合并东兴证券、信达证券并完成交割；东兴证券、信达证券 A 股已于 10 月 19 日终止上市。', null],
        ['中信证券（山东）有限责任公司', '50', '2004 年 4 月，中信证券受让万通证券股权并增资，万通证券更名为中信万通证券有限责任公司。2014 年 4 月更名为中信证券（山东）。', null, null, 'moved'],
        ['国海证券股份有限公司', '42', null, '2011-08-09', '桂林集琦药业吸收合并原国海证券，存续公司更名为国海证券股份有限公司，原国海证券随后注销。', null],
      ]) {
        await page.locator('#companySearch').fill(name);
        const button = page.getByRole('button', { name, exact: true });
        await button.waitFor();
        assert.equal(await page.locator('#resultRows tr').filter({ has: button }).locator('.rank-value').innerText(), rank);
        await button.click();
        const positive = date ? detail.getByText(statement, { exact: true }) : detail.locator('.detail-profile-origin').getByText(origin, { exact: true });
        await positive.waitFor({ state: 'attached' });
        if (date) assert.deepEqual(await eventText(date), [statement]);
        if (extra) assert.deepEqual(await eventText('2014-04'), []);
        if (date === '2026-10-26') {
          assert.deepEqual(await eventText('2026-10-19'), []);
          assert.doesNotMatch(await detail.locator('.detail-important-changes').innerText(), /注销/);
        }
        assert.equal((await detail.locator('.detail-active-year').locator('th, td').first().textContent()).slice(0, 4), '2025');
        await clickDialogClose(detail.getByRole('button', { name: '关闭详情' }));
        await detail.waitFor({ state: 'hidden' });
      }
    } finally {
      await page.close();
    }
  }
  // Keep the disclosure basis and the four company histories distinct from financial ranking data.
  for (const width of [320, 390, 1280]) {
    const page = await browser.newPage({ viewport: { width, height: 844 } });
    try {
      const url = base + '/tools/broker_rank/?year=2025&metric=revenue&dir=desc';
      const currentMethod = '部分数据采用后续报告中的比较数据或追溯调整数。';
      const raw = await (await page.request.get(url)).text();
      assert.ok(raw.split('<p id="datasetNotes">')[1].split('</p>')[0].includes(currentMethod));
      await page.goto(url);
      const notes = page.locator('#datasetNotes');
      const detail = page.locator('#issuerDetail');
      const eventText = (date) => detail.locator('.detail-important-changes dt').evaluateAll(
        (labels, expected) => labels.filter(label => label.textContent === expected)
          .map(label => label.nextElementSibling.textContent), date);
      const open = async (name, rank, heading = name) => {
        await page.locator('#companySearch').fill(name);
        const button = page.getByRole('button', { name, exact: true });
        await button.waitFor();
        if (rank) assert.equal(await page.locator('#resultRows tr').filter({ has: button }).locator('.rank-value').innerText(), rank);
        await button.click();
        await detail.getByRole('heading', { name: heading, exact: true }).waitFor({ state: 'visible' });
        await detail.locator('.detail-financials').waitFor({ state: 'visible' });
      };
      const close = async () => {
        await clickDialogClose(detail.getByRole('button', { name: '关闭详情' }));
        await detail.waitFor({ state: 'hidden' });
      };
      for (const [name, rank, date, statement] of [
        ['国盛证券股份有限公司', '137', '2025-10-24', '国盛金控吸收合并全资子公司原国盛证券，存续上市主体于 10 月 24 日完成工商更名。'],
        ['东方证券股份有限公司', '12', '2024-09-02', '业务承接：在吸收合并全资子公司东方证券承销保荐有限公司过程中，承接其客户、业务及债权债务。'],
        ['北京证券有限责任公司', '144', '2025-07-23', '完成股权工商变更，北京国资公司取得控制权；瑞信证券（中国）更名为北京证券。'],
        ['金融街证券股份有限公司', '53', '2023-02-17', '华融投资完成股份过户，金融街集团成为实际控制人。'],
      ]) {
        await open(name, rank);
        await detail.locator('.detail-important-changes').getByText(statement, { exact: true }).waitFor({ state: 'visible' });
        assert.deepEqual(await eventText(date), [statement]);
        assert.equal((await detail.locator('.detail-active-year').locator('th, td').first().textContent()).slice(0, 4), '2025');
        if (name.startsWith('东方证券')) {
          assert.deepEqual(await eventText('2026-11-24'), ['完成对上海证券的全资收购。']);
          assert.deepEqual(await eventText('2026-11-30'), []);
          assert.equal(await detail.locator('.detail-company-profile').getByText(/申能集团（26\.63%）/).count(), 1);
          assert.doesNotMatch(await detail.locator('.detail-important-changes').innerText(), /20\.98%/);
        }
        if (name.startsWith('金融街')) {
          assert.deepEqual(await eventText('2025-09-09'), []);
          assert.equal(await detail.locator('.detail-profile-origin').innerText(), '前身为 1992 年组建的内蒙古自治区证券公司，1998 年改制为有限责任公司，2002 年更名为恒泰证券，2008 年 11 月获批改制为股份有限公司。2015 年在港交所上市，2025 年 9 月 9 日更名为金融街证券。');
        }
        await close();
      }
      for (const [name, date, statement] of [
        ['摩根士丹利证券（中国）有限公司', '2021-08-20', '完成股权变更，摩根士丹利持股增至 90%，华鑫证券继续参股。'],
        ['德邦证券资产管理有限公司', '2020-03-13', '证监会再次核准设立资管子公司。'],
        ['麦高证券有限责任公司', '2022-07-21', '指南针受让网信证券全部股权并完成工商变更。'],
      ]) {
        await open(name);
        await detail.locator('.detail-important-changes').getByText(statement, { exact: true }).waitFor({ state: 'visible' });
        assert.deepEqual(await eventText(date), [statement]);
        if (name.startsWith('摩根士丹利')) {
          assert.deepEqual(await eventText('2021-07-13'), []);
          assert.equal(await detail.locator('.detail-profile-origin').innerText(), '2011 年取得营业执照，2021 年 7 月 13 日由摩根士丹利华鑫证券更为现名。2022 年 2 月完成增资，注册资本增至 17.18 亿元；摩根士丹利持股增至 94.06%，控股股东未变。');
          assert.deepEqual(await eventText('2020-04'), ['完成股权变更，摩根士丹利成为控股股东。']);
          assert.deepEqual(await eventText('2022-02-09'), []);
        }
        if (name.startsWith('德邦')) {
          assert.deepEqual(await eventText('2020-12-21'), ['获准开业，随后承接母公司资管业务。']);
          assert.equal(await detail.getByText('2014 年获批设立，2015 年 3 月在上海登记。', { exact: true }).count(), 1);
        }
        if (name.startsWith('麦高')) assert.deepEqual(await eventText('2023-01-12'), ['网信证券有限责任公司完成工商更名，改称麦高证券有限责任公司。2022 年度审计报告使用更名后的名称。']);
        assert.equal((await detail.locator('.detail-active-year').locator('th, td').first().textContent()).slice(0, 4), '2025');
        await close();
      }
      await selectBrokerYear(page, 2024);
      await open('国盛证券有限责任公司');
      assert.deepEqual(await eventText('2025-10-24'), []);
      assert.deepEqual(await eventText('2026-01-30'), ['注销：被国盛金控吸收合并后，完成注销登记。']);
      await close();
      await open('瑞信证券（中国）有限公司', null, '北京证券有限责任公司');
      assert.equal(await detail.locator('.detail-company-profile').getByText('瑞士信贷银行（由瑞士银行承继）、方正证券', { exact: true }).count(), 1);
      await close();
      await selectBrokerYear(page, 2023);
      await open('东方证券承销保荐有限公司');
      assert.equal(await detail.locator('.detail-profile-origin').innerText(), '2012 年 6 月由东方证券与花旗亚洲合资设立，原名东方花旗证券；2020 年成为东方证券全资子公司并更名。2024 年 9 月，客户和业务并入东方证券。');
      assert.deepEqual(await eventText('2024-09-02'), []);
      await close();
      await page.locator('#companySearch').fill('');
      for (const year of [2021, 2022, 2025]) {
        await selectBrokerYear(page, year);
        const copy = await notes.innerText();
        assert.ok(copy.includes(currentMethod));
        assert.match(copy, /全年单体数据排名，金额单位：亿元。/);
        assert.doesNotMatch(copy, /经正式追溯调整的/);
      }
      for (const [year, ownText] of [[2005,/采用当年境内会计制度/],[2006,/不与后续新准则重列数混用/]]) {
        await selectBrokerYear(page, year);
        const copy = await notes.innerText();
        assert.match(copy, ownText);
        assert.ok(!copy.includes(currentMethod));
      }
    } finally {
      await page.close();
    }
  }
  const limitedHistory = await browser.newPage();
  try {
    await limitedHistory.goto(base + '/tools/broker_rank/?year=2020');
    await selectBrokerYear(limitedHistory, '2020');
    await limitedHistory.evaluate(() => {
      window.originalBrokerReplaceState = history.replaceState;
      history.replaceState = () => {
        throw new DOMException('Synthetic browser history limit', 'SecurityError');
      };
    });
    const fetched = limitedHistory.waitForResponse(response => /year-2024-[a-f0-9]+\.json$/.test(response.url()), { timeout: 30000 });
    await limitedHistory.locator('#editions').selectOption('2024');
    assert.equal((await fetched).status(), 200);
    await limitedHistory.waitForFunction(() => !document.querySelector('#editions').disabled);
    assert.equal(await limitedHistory.locator('#editions').inputValue(), '2024');
    assert.match(await limitedHistory.locator('#tableCaption').textContent(), /^2024 年券商榜/);
    assert.equal(await limitedHistory.locator('#resultRows .bank-name').filter({hasText: /^华福证券有限责任公司$/}).count(), 1);
    assert.equal(await limitedHistory.locator('.rank-load-status.year-load-error').count(), 0);
    assert.equal(new URL(limitedHistory.url()).searchParams.get('year'), '2020');
    await limitedHistory.evaluate(() => { history.replaceState = window.originalBrokerReplaceState; });
    await selectBrokerYear(limitedHistory, '2023');
  } finally {
    await limitedHistory.close();
  }
  // Independent issuer lookup coverage, not part of the long ranking/History chain.
  const formerNamePage = await browser.newPage();
  try {
    await formerNamePage.goto(base + '/tools/broker_rank/?year=2006');
    for (const [year, query, annualName] of [
      [2005,"江门证券公司","华林证券有限责任公司"],
      [2005,"江门证券有限责任公司","华林证券有限责任公司"],
      [2005,"无锡证券有限责任公司","国联证券有限责任公司"],
      [2005,"陕西省开源证券公司","陕西开源证券经纪有限责任公司"],
      [2025,"江门证券公司","华林证券股份有限公司"],
      [2025,"江门证券有限责任公司","华林证券股份有限公司"],
      [2025,"无锡证券有限责任公司","国联民生证券股份有限公司"],
      [2025,"陕西省开源证券公司","开源证券股份有限公司"],
    ]) {
      await selectBrokerYear(formerNamePage, year);
      await formerNamePage.locator('#companySearch').fill(query);
      assert.deepEqual(await formerNamePage.locator('#resultRows .bank-name').allTextContents(), [annualName]);
    }
  } finally {
    await formerNamePage.close();
  }
  const datongSearch = await browser.newPage();
  try {
    await datongSearch.goto(base + '/tools/broker_rank/?year=2006');
    for (const [year, query, name] of [[2005,"晋冀内蒙古地盟市大同证券公司","大同证券经纪有限责任公司"],[2005,"大同证券公司","大同证券经纪有限责任公司"],[2025,"晋冀内蒙古地盟市大同证券公司","大同证券有限责任公司"],[2025,"大同证券公司","大同证券有限责任公司"]]) {
      await selectBrokerYear(datongSearch, year);
      await datongSearch.locator('#companySearch').fill(query);
      assert.deepEqual(await datongSearch.locator('#resultRows .bank-name').allTextContents(), [name]);
    }
  } finally {
    await datongSearch.close();
  }
  const rosterPage = await browser.newPage();
  await rosterPage.goto(base + '/tools/broker_rank/');
  await selectBrokerYear(rosterPage, '2005');
  const resultRows = rosterPage.locator('#resultRows');
  const ranks = () => resultRows.locator('tr td:first-child').allTextContents();
  let numbers = await ranks();
  const rankedCount = numbers.filter(text => text !== '—').length;
  assert.equal(rankedCount, 82);
  const exactFY05 = inspectBrokerData(dataModel => dataModel.rows
    .filter(x => x.year === 2005 && ['众成证券经纪有限公司', '广州证券有限责任公司'].includes(x.name))
    .map(x => [x.name, x.revenue, x.profit, x.assets, x.equity]));
  assert.deepEqual(exactFY05.sort(), [
    ['众成证券经纪有限公司', '2705436867', '-2231075072', '32230918561', '4392181354'],
    ['广州证券有限责任公司', '-3835487085', '-1970651291', '133409650945', '42705132159'],
  ].sort());
  assert.equal(numbers.length, 116);
  assert.equal(numbers.slice(rankedCount).length, 34);
  const xianhuahong2005 = inspectBrokerData(dataModel => {
    const model = dataModel;
    const idMatches = row => row.year === 2005 && row.id === 'issuer-f60f54517331b3c5d1a69ae7';
    return {
      values: model.rows.filter(idMatches).map(x => [x.revenue, x.profit, x.assets, x.equity]),
      lookup: model.references.filter(idMatches).length,
      full: model.years[2005].full,
      industry: model.years[2005].industry,
    };
  });
  assert.deepEqual(xianhuahong2005, {
    values: [['1270156331', '-1880547441', '15403814308', '256280122']],
    lookup: 0, full: 82, industry: 116,
  });
  await rosterPage.locator('#regionFilter').selectOption('陕西');
  const huahong = resultRows.locator('tr').filter({
    has: rosterPage.locator('.bank-name').filter({ hasText: /^西安华弘证券经纪有限责任公司$/ }),
  });
  for (const [k, rank] of [['revenue','65'], ['profit','40'], ['assets','79'], ['equity','72']]) {
    await rosterPage.locator('#metric').selectOption(k);
    await rosterPage.locator('#companySearch').fill(k === 'revenue' ? '西安华弘' : '中邮');
    assert.equal(await huahong.count(), 1);
    assert.equal(await huahong.locator('td').first().innerText(), rank);
    assert.equal(await huahong.locator('.rank-delta').textContent(), '—');
  }
  await huahong.getByRole('button').click();
  await rosterPage.locator('#issuerDetail[open]').waitFor();
  const huahongDetail = rosterPage.locator('#issuerDetail');
  assert.match(await huahongDetail.locator('.detail-reference-notes').innerText(), /2005 年数据取自 2006 年审计报告的公司报表比较数/);
  await clickDialogClose(huahongDetail.getByRole('button', { name: '关闭详情' }));
  await rosterPage.locator('#companySearch').fill('');
  await rosterPage.locator('#regionFilter').selectOption('');
  await rosterPage.locator('#metric').selectOption('revenue');
  assert.ok(numbers.slice(rankedCount).every(x => x === '—'));
  await rosterPage.locator('button[data-sort="revenue"]').click();
  numbers = await ranks();
  assert.ok(numbers.slice(rankedCount).every(x => x === '—'));
  await rosterPage.locator('#companySearch').fill('方正证券');
  const founder = resultRows.locator('tr').filter({
    has: rosterPage.locator('.bank-name').filter({ hasText: /^方正证券有限责任公司$/ }),
  });
  assert.equal(await founder.locator('td').first().innerText(), '—');
  await rosterPage.locator('#regionFilter').selectOption('浙江');
  assert.equal(await founder.locator('button .row-region').innerText(), '浙江 · 杭州');
  await rosterPage.locator('#regionFilter').selectOption('');
  await rosterPage.locator('#companySearch').fill('英大证券');
  const historical = resultRows.getByRole('button', { name: '蔚深证券有限责任公司', exact: true });
  await historical.click();
  await rosterPage.locator('#issuerDetail[open]').waitFor();
  const detail = rosterPage.locator('#issuerDetail');
  assert.match(await detail.innerText(), /2006 年更名为英大证券/);
  await clickDialogClose(detail.getByRole('button', { name: '关闭详情' }));
  await rosterPage.locator('#companySearch').fill('');
  await selectBrokerArea(rosterPage, '深圳');
  assert.equal(new URL(rosterPage.url()).searchParams.get('province'), '广东');
  assert.equal(new URL(rosterPage.url()).searchParams.get('city'), '深圳');
  assert.ok((await resultRows.locator('.bank-name').allTextContents()).includes('蔚深证券有限责任公司'));
  await selectBrokerYear(rosterPage, '2015');
  await selectBrokerArea(rosterPage, '乌鲁木齐');
  assert.ok((await resultRows.locator('.bank-name').allTextContents()).includes('申万宏源证券承销保荐有限责任公司'));
  for (const [year, ranked, total, lookup] of [
    ['2006', 91, 104, '国泰君安证券股份有限公司'],
    ['2007', 97, 106, '信泰证券有限责任公司'],
  ]) {
    await selectBrokerYear(rosterPage, year);
    await rosterPage.locator('#regionFilter').selectOption('');
    const displayedRanks = await ranks();
    assert.equal(displayedRanks.length, total);
    assert.equal(displayedRanks.filter(x => x !== '—').length, ranked);
    assert.ok(displayedRanks.slice(ranked).every(x => x === '—'));
    await rosterPage.locator('#companySearch').fill(lookup);
    const lookupRow = resultRows.locator('tr').filter({
      has: rosterPage.locator('.bank-name').filter({ hasText: lookup }),
    });
    assert.equal(await lookupRow.locator('td').first().innerText(), '—');
    await rosterPage.locator('#companySearch').fill('');
  }
  await selectBrokerYear(rosterPage, '2006');
  await rosterPage.locator('#metric').selectOption('revenue');
  await rosterPage.locator('#companySearch').fill('大同证券');
  const datong2006 = resultRows.locator('tr').filter({
    has: rosterPage.locator('.bank-name').filter({ hasText: /^大同证券经纪有限责任公司$/ }),
  });
  assert.equal(await datong2006.count(), 1);
  assert.equal(await datong2006.locator('td').first().innerText(), '71');
  const dx2006 = inspectBrokerData(dataModel => {
    const data = dataModel;
    const same = x => x.year === 2006 && x.id === 'issuer-7ce1329f13c64aee76bd7464';
    return { values: data.rows.filter(same).map(x => [x.revenue, x.profit, x.assets, x.equity]), lookup: data.references.filter(same).length };
  });
  assert.deepEqual(dx2006, { values: [['10834900294', '4248799876', '131183225811', '14035783075']], lookup: 0 });
  await rosterPage.locator('#companySearch').fill('');
  await selectBrokerYear(rosterPage, '2008');
  const ranks2008 = await ranks();
  assert.equal(ranks2008.filter(x => x !== '—').length, 105);
  assert.deepEqual(ranks2008.slice(105), ['—', '—']);
  const restatements2008 = inspectBrokerData(dataModel => {
    const peers = dataModel.rows.filter(r => r.year === 2008);
    const metrics = ['revenue', 'profit', 'assets', 'equity'];
    return [
      'issuer-f60f54517331b3c5d1a69ae7',
      'issuer-62807069f7a616426338533a',
      'issuer-7ce1329f13c64aee76bd7464',
    ].map(id => {
      const row = peers.find(r => r.id === id);
      return {
        values: metrics.map(key => row[key]),
        ranks: metrics.map(key => 1 + peers.filter(r => BigInt(r[key]) > BigInt(row[key])).length),
      };
    });
  });
  assert.deepEqual(restatements2008, [
    { values: ['8570990786', '3204110318', '118124248343', '58588424505'], ranks: [90, 80, 91, 83] },
    { values: ['2100761511', '-1166356662', '31268981457', '9855577409'], ranks: [98, 96, 104, 105] },
    { values: ['28298209380', '10274311306', '196172255807', '33900186750'], ranks: [71, 59, 85, 92] },
  ]);
  await rosterPage.locator('#metric').selectOption('profit');
  for (const [name, rank] of [['西安华弘证券经纪有限责任公司', '80'], ['万联证券有限责任公司', '79']]) {
    const row = resultRows.locator('tr').filter({
      has: rosterPage.getByText(name, { exact: true }).and(rosterPage.locator('.bank-name')),
    });
    assert.equal(await row.locator('td').first().innerText(), rank);
  }
  const farEast2007And2008 = inspectBrokerData(dataModel => {
    const id = 'issuer-historical-shanghai-far-east-securities';
    const metrics = ['revenue', 'profit', 'assets', 'equity'];
    return {
      references: dataModel.references.filter(r => r.id === id).map(r => r.year).sort(),
      ranked: [2007, 2008].map(year => {
        const peers = dataModel.rows.filter(r => r.year === year);
        const row = peers.find(r => r.id === id);
        return {
          name: row.name,
          region: dataModel.historicalRegions[year][id],
          values: metrics.map(key => row[key]),
          ranks: metrics.map(key => 1 + peers.filter(r => BigInt(r[key]) > BigInt(row[key])).length),
        };
      }),
    };
  });
  assert.deepEqual(farEast2007And2008, {
    references: [2005, 2006],
    ranked: [
      { name: '上海远东证券有限公司', region: '上海', values: ['108569270000', '74288190000', '349819340000', '137463290000'], ranks: [58, 42, 72, 49] },
      { name: '上海远东证券有限公司', region: '上海', values: ['-35508010000', '-41534690000', '273038920000', '95928600000'], ranks: [103, 103, 80, 73] },
    ],
  });
  const dx2008 = inspectBrokerData(dataModel => {
    const data = dataModel;
    const hasId = x => x.year === 2008 && x.id === 'issuer-a2ea93af56373e83ea996da2';
    const found = data.rows.filter(hasId);
    return { values: found.map(x => [x.revenue, x.profit, x.assets, x.equity]), lookup: data.references.filter(hasId).length };
  });
  assert.deepEqual(dx2008, { values: [['86928926026','41474361602','710075107056','208449993939']], lookup: 0 });
  await rosterPage.locator('#metric').selectOption('revenue');
  await rosterPage.locator('#companySearch').fill('东兴证券');
  const dongxing = resultRows.locator('tr').filter({
    has: rosterPage.getByText('东兴证券股份有限公司', { exact: true }).and(rosterPage.locator('.bank-name')),
  });
  assert.equal(await dongxing.count(), 1);
  assert.equal(await dongxing.locator('td').first().innerText(), '36');
  await dongxing.getByRole('button').click();
  await rosterPage.locator('#issuerDetail[open]').waitFor();
  assert.match(await detail.locator('.detail-reference-notes').innerText(), /2008 年有全年审计数据，采用次年经审计的追溯调整数/);
  await detail.evaluate(el => {
    delete el.dataset.testCloseComplete;
    el.addEventListener('close', () => { el.dataset.testCloseComplete = 'true'; }, { once: true });
  });
  await clickDialogClose(detail.getByRole('button', { name: '关闭详情' }));
  await rosterPage.locator('#issuerDetail[data-test-close-complete="true"]').waitFor({ state: 'attached' });
  for (const name of ['信泰证券有限责任公司']) {
    const search = rosterPage.locator('#companySearch');
    await search.fill(name);
    assert.equal(await search.inputValue(), name);
    const lookupRow = resultRows.locator('tr').filter({
      has: rosterPage.locator('.bank-name').and(rosterPage.getByText(name, { exact: true })),
    });
    assert.equal(await lookupRow.locator('td').first().innerText(), '—');
    for (const metric of ['revenue', 'profit', 'assets', 'equity']) {
      assert.equal(await lookupRow.locator(`td[data-metric="${metric}"]`).innerText(), '—');
    }
  }
  await rosterPage.locator('#companySearch').fill('');
  await selectBrokerYear(rosterPage, '2010');
  await rosterPage.locator('#metric').selectOption('revenue');
  const ranks2010 = await ranks();
  assert.equal(ranks2010.length, 108);
  assert.equal(ranks2010.filter(x => x !== '—').length, 106);
  assert.deepEqual(ranks2010.slice(106), ['—', '—']);
  const coverage2010 = await rosterPage.locator('#datasetNotes').innerText();
  assert.match(coverage2010, /106 家参与排名，另列 2 家.*证监会行业统计为 106 家.*107 份附件，其中 1 份为次年报告/);
  await rosterPage.locator('#regionFilter').selectOption('上海');
  for (const [manager, expectedNote] of [
    ['上海东方证券资产管理有限公司', /2010 年 7 月开业，首年经营不足全年/],
    ['上海国泰君安证券资产管理有限公司', /2010 年 8 月设立，首年数据仅供查阅/],
  ]) {
    await rosterPage.locator('#companySearch').fill(manager);
    const lookupManager = resultRows.locator('tr').filter({
      has: rosterPage.locator('.bank-name').filter({ hasText: manager }),
    });
    assert.equal(await lookupManager.count(), 1);
    assert.match(await rosterPage.locator('#resultStatus').innerText(), /找到 0 家有排名 · 1 家仅供查阅/);
    assert.equal(await lookupManager.locator('td').first().innerText(), '—');
    assert.equal(await lookupManager.locator('td[data-metric="revenue"]').innerText(), '—');
    assert.equal(await rosterPage.locator('#datasetNotes').innerText(), coverage2010);
    await lookupManager.getByRole('button').click();
    await rosterPage.locator('#issuerDetail[open]').waitFor();
    assert.match(await detail.locator('.detail-reference-notes').innerText(), expectedNote);
    await clickDialogClose(detail.getByRole('button', { name: '关闭详情' }));
  }
  await rosterPage.locator('#companySearch').fill('');
  await selectBrokerYear(rosterPage, '2014');
  await rosterPage.locator('#metric').selectOption('equity');
  await rosterPage.locator('#companySearch').fill('大同证券');
  const datong2014 = resultRows.locator('tr').filter({
    has: rosterPage.locator('.bank-name').filter({ hasText: /^大同证券经纪有限责任公司$/ }),
  });
  assert.equal(await datong2014.count(), 1);
  assert.equal(await datong2014.locator('td').first().innerText(), '97');
  assert.equal(await datong2014.locator('td[data-metric="assets"]').textContent(), '46.32');
  assert.equal(await datong2014.locator('td[data-metric="equity"]').textContent(), '8.76');
  const exactDatong = inspectBrokerData(dataModel => {
    const item = dataModel.rows.find(row => row.year === 2014 && row.id === 'issuer-7ce1329f13c64aee76bd7464');
    return [item.revenue, item.profit, item.assets, item.equity];
  });
  assert.deepEqual(exactDatong, ['45113559245', '15712911211', '463215507733', '87587043897']);
  await rosterPage.locator('#companySearch').fill('');
  await selectBrokerYear(rosterPage, '2011');
  const hongta2010 = inspectBrokerData(dataModel => {
    const item = dataModel.rows.find(x => x.year === 2010 && x.id === 'issuer-50686dbad40088069e8f4765');
    return [item.revenue, item.profit, item.assets, item.equity];
  });
  assert.deepEqual(hongta2010, ['107508820378', '48434015643', '750046378485', '366500106285']);
  const exactCITIC = inspectBrokerData(dataModel => {
    const item = dataModel.rows.find(x => x.year === 2011 && x.id === 'citic-securities');
    return [item.revenue, item.profit, item.assets, item.equity];
  });
  assert.deepEqual(exactCITIC, ['1479401128640', '736090991794', '11439040507304', '7377050938501']);
  await rosterPage.locator('#metric').selectOption('revenue');
  const ranks2011 = await ranks();
  assert.equal(ranks2011.length, 111);
  assert.equal(ranks2011.filter(x => x !== '—').length, 108);
  assert.deepEqual(ranks2011.slice(108), ['—', '—', '—']);
  assert.match(await rosterPage.locator('#datasetNotes').innerText(), /108 家参与排名，另列 3 家.*2011 年末全国共有 109 家.*未逐家列名/);
  const manager2011 = inspectBrokerData(dataModel => {
    const data = dataModel;
    const matching = x => x.year === 2011 && x.id === 'issuer-0428b57ace6fd9086e72f9e3';
    return {
      values: data.rows.filter(matching).map(x => [x.revenue, x.profit, x.assets, x.equity]),
      lookupCount: data.references.filter(matching).length,
    };
  });
  assert.deepEqual(manager2011, {
    values: [['33919478600', '9200423300', '106441090800', '92407455300']],
    lookupCount: 0,
  });
  await rosterPage.locator('#companySearch').fill('上海国泰君安证券资产管理有限公司');
  const historicalManager = resultRows.locator('tr').filter({
    has: rosterPage.locator('.bank-name').filter({ hasText: /^上海国泰君安证券资产管理有限公司$/ }),
  });
  assert.equal(await historicalManager.count(), 1);
  assert.equal(await historicalManager.locator('td').first().innerText(), '74');
  assert.equal(await historicalManager.locator('td[data-metric="revenue"]').innerText(), '3.39');
  await historicalManager.getByRole('button').click();
  await rosterPage.locator('#issuerDetail[open]').waitFor();
  const historicalDetail = rosterPage.locator('#issuerDetail');
  assert.equal(await historicalDetail.getByRole('combobox', { name: '详情年度' }).inputValue(), '2011');
  const activeManagerYear = historicalDetail.locator('.detail-active-year');
  assert.equal(await activeManagerYear.count(), 1);
  for (const [metric, shown] of Object.entries({ revenue: '3.39', profit: '0.92', assets: '10.64', equity: '9.24' })) {
    assert.equal(await activeManagerYear.locator(`td[data-detail-metric="${metric}"]`).textContent(), shown);
  }
  await clickDialogClose(historicalDetail.getByRole('button', { name: '关闭详情' }));
  const aijian2015 = inspectBrokerData(dataModel => {
    const x = dataModel.rows.find(row => row.year === 2015 && row.id === 'issuer-6e362f5bc3846fb1be26aef9');
    return { values: [x.revenue, x.profit, x.assets, x.equity], note: x.sourceNote };
  });
  assert.deepEqual(aijian2015.values, ['54392749506', '17573424779', '635414135978', '134187784879']);
  assert.match(aijian2015.note, /前期差错更正/);
  await selectBrokerYear(rosterPage, '2024');
  await rosterPage.locator('#companySearch').fill('原海通证券');
  const legacyHaitong = resultRows.locator('tr').filter({
    has: rosterPage.locator('.bank-name').filter({ hasText: /^原海通证券$/ }),
  });
  await rosterPage.locator('#regionFilter').selectOption('上海');
  assert.equal(await legacyHaitong.count(), 1);
  assert.equal(await legacyHaitong.locator('td').first().innerText(), '—');
  await legacyHaitong.getByRole('button').click();
  await rosterPage.locator('#issuerDetail[open]').waitFor();
  const oldHaitongDetail = rosterPage.locator('#issuerDetail');
  const missingHaitongYear = oldHaitongDetail.locator('.detail-active-year');
  assert.equal(await missingHaitongYear.count(), 1);
  assert.match(await missingHaitongYear.locator('th').innerText(), /2024 年/);
  assert.deepEqual(await missingHaitongYear.locator('td').allTextContents(), ['—', '—', '—', '—']);
  assert.match(await oldHaitongDetail.locator('.detail-reference-notes').innerText(), /2024 年：尚未取得可核验的全年公司单体财务数据/);
  assert.equal(await oldHaitongDetail.locator('.detail-reference-notes').getByText('2025 年：原海通证券仅供查阅，不参与当年排名。', { exact: true }).count(), 1);
  const oldHaitongClosing = oldHaitongDetail.locator('.detail-important-changes').getByText('吸收合并：国泰君安吸收合并海通证券，双方完成交割。', { exact: true });
  assert.equal(await oldHaitongClosing.evaluate(el => el.previousElementSibling.textContent), '2025-03-14');
  assert.equal(await oldHaitongDetail.locator('.detail-important-changes').getByText('吸收合并后完成工商注销，并交回证券业务许可证。', { exact: true }).count(), 1);
  await clickDialogClose(oldHaitongDetail.getByRole('button', { name: '关闭详情' }));
  await rosterPage.locator('#regionFilter').selectOption('北京');
  assert.equal(await legacyHaitong.count(), 0);
  await rosterPage.locator('#regionFilter').selectOption('');
  assert.equal(await legacyHaitong.count(), 1);
  await rosterPage.locator('#companySearch').fill('');
  await selectBrokerYear(rosterPage, '2016');
  const names2016 = await resultRows.locator('.bank-name').allTextContents();
  assert.ok(names2016.includes('华林证券股份有限公司'));
  assert.ok(names2016.includes('万和证券股份有限公司'));
  assert.ok(!names2016.includes('华林证券有限责任公司'));
  assert.ok(!names2016.includes('万和证券有限责任公司'));
  await selectBrokerYear(rosterPage, '2024');
  await rosterPage.locator('#metric').selectOption('revenue');
  const rowNamed = name => resultRows.locator('tr').filter({
    has: rosterPage.getByText(name, { exact: true }).and(rosterPage.locator('.bank-name')),
  });
  assert.equal(await rowNamed('国泰君安证券股份有限公司').locator('.rank-delta').textContent(), '↑ 1');
  assert.equal(await rowNamed('华泰证券股份有限公司').locator('.rank-delta').textContent(), '↓ 1');
  await rosterPage.locator('#metric').selectOption('profit');
  assert.equal(await rowNamed('国泰君安证券股份有限公司').locator('.rank-delta').textContent(), '↑ 4');
  await selectBrokerYear(rosterPage, '2025');
  await rosterPage.locator('#metric').selectOption('revenue');
  for (const [metric, delta] of [['revenue','↑ 1'], ['profit','↓ 4'], ['assets','↓ 2'], ['equity','持平']]) {
    await rosterPage.locator('#metric').selectOption(metric);
    assert.equal(await rowNamed('上海国泰海通证券资产管理有限公司').locator('.rank-delta').textContent(), delta);
    assert.equal(await rowNamed('国泰海通证券股份有限公司').locator('.rank-delta').textContent(), '—');
  }
  // Oriental's 2024 transfer changes the standalone reporting perimeter, not its absolute ranking.
  const orientalRow = rowNamed('东方证券股份有限公司');
  const orientalMetrics = ['revenue','profit','assets','equity'];
  for (const [year, changes] of [['2024',['—','—','—','—']], ['2025',['—','—','↑ 1','持平']]]) {
    await selectBrokerYear(rosterPage, year);
    for (const [i, metric] of orientalMetrics.entries()) {
      await rosterPage.locator('#metric').selectOption(metric);
      assert.equal(await orientalRow.locator('.rank-delta').textContent(), changes[i], year + ' 东方证券 ' + metric);
    }
  }
  await selectBrokerYear(rosterPage, '2024');
  for (const [name, changes] of [
    ['北京高华证券有限责任公司',['—','—','↑ 1','↓ 4']],
    ['高盛（中国）证券有限责任公司',['—','—','↓ 1','↑ 2']],
  ]) {
    for (const [i, metric] of orientalMetrics.entries()) {
      await rosterPage.locator('#metric').selectOption(metric);
      assert.equal(await rowNamed(name).locator('.rank-delta').textContent(), changes[i], name + ' ' + metric);
    }
  }
  await orientalRow.getByRole('button').click();
  await rosterPage.locator('#issuerDetail[open]').waitFor();
  const orientalDetail = rosterPage.locator('#issuerDetail');
  assert.match(await orientalDetail.locator('.detail-reference-notes').innerText(), /2024 年：吸收合并改变单体财务范围/);
  assert.match(await orientalDetail.locator('.detail-reference-notes').innerText(), /2025 年：上年仅自 9 月承接东方投行业务/);
  await clickDialogClose(orientalDetail.getByRole('button', { name: '关闭详情' }));
  for (const [year, expected] of [
    ['2023', [['山西证券股份有限公司','↓ 1','持平']]],
    ['2024', [['山西证券股份有限公司','↓ 2','↓ 6'], ['山证（上海）资产管理有限公司','持平','↑ 2'], ['华安证券股份有限公司','↑ 3','持平']]],
    ['2025', [['山西证券股份有限公司','↓ 4','持平'], ['山证（上海）资产管理有限公司','↑ 3','持平'], ['华安证券股份有限公司','↓ 4','↓ 2'], ['华安证券资产管理有限公司','↑ 7','↑ 9']]],
  ]) {
    await selectBrokerYear(rosterPage, year);
    const counts = {2023:[125,123,129,129],2024:[119,119,130,130],2025:[123,123,134,134]}[year];
    for (const [i, metric] of orientalMetrics.entries()) {
      await rosterPage.locator('#metric').selectOption(metric);
      assert.equal((await resultRows.locator('.rank-delta').allTextContents()).filter(v=>v!=='—').length, counts[i], year + ' ' + metric);
      for (const [name, assets, equity] of expected) {
        assert.equal(await rowNamed(name).locator('.rank-delta').textContent(), ['—','—',assets,equity][i], year + ' ' + name + ' ' + metric);
      }
    }
  }
  for (const [name, note] of [['华安证券股份有限公司', '7 月起资管业务迁至华安资管'], ['山西证券股份有限公司', '部分公募基金转由山证资管管理']]) {
    await rowNamed(name).getByRole('button').click();
    await rosterPage.locator('#issuerDetail[open]').waitFor();
    assert.ok((await orientalDetail.locator('.detail-reference-notes').innerText()).includes(note));
    await clickDialogClose(orientalDetail.getByRole('button', { name: '关闭详情' }));
  }
  // Branch transfers include balance-sheet assets; product management moves do not.
  const transferChecks = {
    2023: [['国金证券股份有限公司',['—','—','持平','↓ 2']], ['中信证券股份有限公司',['—','—','持平','持平']]],
    2024: [['中信证券股份有限公司',['—','—','—','—']], ['中信证券华南股份有限公司',['—','—','—','—']], ['申万宏源证券资产管理有限公司',['—','—','持平','↑ 2']], ['万联证券股份有限公司',['—','—','↑ 3','持平']]],
    2025: [['中信证券华南股份有限公司',['—','—','↑ 2','持平']], ['国信证券股份有限公司',['—','—','持平','↑ 1']], ['长城证券资产管理有限公司',['—','—','↑ 2','持平']], ['华福证券股份有限公司',['—','—','↑ 4','↓ 1']]],
  };
  for (const [year, checks] of Object.entries(transferChecks)) {
    await selectBrokerYear(rosterPage, year);
    for (const [i, metric] of orientalMetrics.entries()) {
      await rosterPage.locator('#metric').selectOption(metric);
      for (const [name, delta] of checks) {
        assert.equal(await rowNamed(name).locator('.rank-delta').textContent(), delta[i], year+' '+name+' '+metric);
      }
    }
  }
  // Search-only aliases do not combine the two broker statements or include the absorbed company.
  for (const [year, queryText, expectedName, absentName] of [
    ['2024', '国泰海通证券股份有限公司', '国泰君安证券股份有限公司', '国泰海通证券股份有限公司'],
    ['2025', '国泰君安证券股份有限公司', '国泰海通证券股份有限公司', '国泰君安证券股份有限公司'],
  ]) {
    await selectBrokerYear(rosterPage, year);
    await rosterPage.locator('#companySearch').fill(queryText);
    assert.equal(await rowNamed(expectedName).count(), 1);
    assert.equal(await rowNamed(absentName).count(), 0);
    assert.equal(await rowNamed('海通证券股份有限公司').count(), 0);
  }
  await rosterPage.locator('#companySearch').fill('原海通');
  assert.equal(await rowNamed('海通证券股份有限公司').count(), 1);
  assert.equal(await rowNamed('海通证券股份有限公司').locator('td').first().innerText(), '—');
  assert.equal(await rowNamed('国泰海通证券股份有限公司').count(), 0);

  await selectBrokerYear(rosterPage, '2024');
  await rosterPage.locator('#companySearch').fill('国盛证券有限责任公司');
  await rowNamed('国盛证券有限责任公司').getByRole('button').click();
  await rosterPage.locator('#issuerDetail[open]').waitFor();
  const oldGuoshengChanges = oldHaitongDetail.locator('.detail-important-changes');
  assert.equal(await oldGuoshengChanges.getByText('注销：被国盛金控吸收合并后，完成注销登记。', { exact: true }).count(), 1);
  assert.equal(await oldGuoshengChanges.getByText('2026-01-30', { exact: true }).count(), 1);
  await clickDialogClose(oldHaitongDetail.getByRole('button', { name: '关闭详情' }));
  await oldHaitongDetail.waitFor({ state: 'hidden' });
  await selectBrokerYear(rosterPage, '2025');
  assert.equal(await rowNamed('国盛证券股份有限公司').count(), 0);
  await rosterPage.locator('#companySearch').fill('');
  await selectBrokerYear(rosterPage, '2007');
  for (const [name, sourceNote] of [
    ['长江证券股份有限公司', '资产、净资产采用 2008 年年报追溯调整后的 2007 年单体数据；营业收入、净利润未调整。'],
    ['国元证券股份有限公司', '2007 年完成吸收合并，详情列示重组后主体年报的母公司数据，不参与排名。'],
  ]) {
    await rosterPage.locator('#companySearch').fill(name);
    await rowNamed(name).getByRole('button').click();
    const dialog = rosterPage.locator('#issuerDetail[open]');
    await dialog.waitFor();
    const merger = '公司当年完成吸收合并，财务口径与其他公司不可比。';
    if (name === '长江证券股份有限公司') assert.equal(await dialog.locator('.detail-profile-origin').innerText(), '业务前身湖北证券于 1991 年成立，2000 年更名为长江证券有限责任公司。2007 年 12 月，已在深交所上市的石炼化吸收合并原长江证券，存续公司更名为长江证券股份有限公司。');
    assert.equal(await dialog.locator('.detail-reference-notes li').getByText('2007 年：'+merger+' '+sourceNote, { exact: true }).count(), 1);
    assert.equal(await dialog.locator('.detail-company-profile').getByText(merger, { exact: false }).count(), 0);
    assert.equal(await dialog.locator('.detail-financials .detail-reference-notes').count(), 1);
    assert.equal(await dialog.getByRole('list', { name: '数据说明' }).count(), 1);
    assert.equal(await dialog.locator('.detail-important-changes').getByText(merger, { exact: false }).count(), 0);
    await clickDialogClose(dialog.getByRole('button', { name: '关闭详情' }));
  }
  await rosterPage.locator('#companySearch').fill('');
  await selectBrokerYear(rosterPage, '2024');

  const changedHistoryReferences = inspectBrokerData(dataModel => {
    return dataModel.references.filter(x => x.detailFinancials)
      .map(x => [x.id, x.year, x.detailFinancials, x.sourceNote]);
  });
  const expectedHistoryReferences = [["issuer-b59df51f163c2f0899a7093b",2019,{"revenue":"15532773845","profit":"-129168137484","assets":"261124417869","equity":"-351628260233"},"审计报告对持续经营相关披露出具保留意见，财务数据仅供查阅。"],["issuer-a9926e6c345372b000b4edf4",2007,{"revenue":"32313912305","profit":"11353712242","assets":"526673108061","equity":"166476202961"},"据公司 2007 年审计财务报表，筹备期间收购的证券业务相关资产已纳入报表。"],["issuer-f86f7350a3525d4db0a71d23",2007,{"revenue":"43239746249","profit":"42350374734","assets":"1067067418288","equity":"193450374734"},"2007 年 9 月获批开业。此处采用 2008 年年报列示的 2007 年单体比较数据，不参与排名。"],["issuer-9fff24fdf4052a9b3eb4ab4f",2009,{"revenue":"12316657400","profit":"2056116300","assets":"112913087200","equity":"102056116300"},"首期财务期间为 2009 年 4 月 10 日至 12 月 31 日，不参与排名。"],["issuer-2a28a912970415ab094d8c90",2020,{"revenue":"3564292224","profit":"1314985608","assets":"54313470994","equity":"51314985608"},"2020 年 8 月新设，数据未覆盖全年经营，不参与排名。"],["issuer-e65cbd10b6e1fda21f07eec3",2020,{"revenue":"780630043","profit":"515634975","assets":"100791472266","equity":"100515634975"},"首期财务期间为 2020 年 8 月 17 日至 12 月 31 日，不参与排名。"],["issuer-5597bcfda7a164a95a4d9db8",2020,{"revenue":"236806523","profit":"-516648699","assets":"19639296207","equity":"19483351301"},"首期财务期间为 2020 年 4 月 2 日至 12 月 31 日，不参与排名。"],["issuer-e538b0b394a4fd810cb072a5",2016,{"revenue":"4485974892","profit":"1380777474","assets":"24369012360","equity":"21389770091"},"首期财务期间为 2016 年 5 月 18 日至 12 月 31 日，不参与排名。"],["issuer-8b21f83b9cd0887c79e69bc1",2016,{"revenue":"6274850518","profit":"-3332724057","assets":"351890651732","equity":"346667275943"},"首期财务期间为 2016 年 4 月 8 日至 12 月 31 日，不参与排名。"],["issuer-0fe017e447a0e3db13247ad5",2016,{"revenue":"3663529712","profit":"-4950041893","assets":"100139857186","equity":"95049958107"},"首期财务期间为 2016 年 8 月 19 日至 12 月 31 日，不参与排名。"],["issuer-5b3e8b7d8735dde7b3ec8904",2017,{"revenue":"1950335839","profit":"-17691749498","assets":"176139701163","equity":"162308250502"},"首期财务期间为 2017 年 8 月 28 日至 12 月 31 日，不参与排名。"],["issuer-8054508066acf563a6ad4006",2017,{"revenue":"2339241481","profit":"-4467729010","assets":"149084448815","equity":"145532270990"},"首期财务期间为 2017 年 8 月 9 日至 12 月 31 日，不参与排名。"],["issuer-0c3781dc44877e9d649c27e2",2019,{"revenue":"5662173117","profit":"-5435048727","assets":"205168347465","equity":"194564951273"},"首期财务期间为 2019 年 8 月 20 日至 12 月 31 日，不参与排名。"],["issuer-3967c6d9ac7ace3a6779ff9a",2019,{"revenue":"247131221","profit":"-8589893612","assets":"79288283519","equity":"71410106388"},"首期财务期间为 2019 年 8 月 22 日至 12 月 31 日，不参与排名。"],["issuer-824c63f3c2ae61b1c187e1fe",2020,{"revenue":"38133400552","profit":"11729518149","assets":"141597838347","equity":"111729518149"},"采用公司 2020 年度经审计单体数据。报告期为 1 月 16 日至 12 月 31 日，不参与排名。"],["issuer-85bb52b7b200b6d3371f2f57",2020,{"revenue":"1739108787","profit":"-1947795001","assets":"120624186591","equity":"118052204999"},"首期财务期间为 2020 年 6 月 18 日至 12 月 31 日，不参与排名。"],["issuer-44e9d09aa83e2843ec28c823",2020,{"revenue":"8773555650","profit":"-9058056722","assets":"248073353323","equity":"190941943278"},"首期财务期间为 2020 年 3 月 16 日至 12 月 31 日，不参与排名。"],["sdic-securities",2006,{"revenue":"37888568981","profit":"8046941048","assets":"1468145376991","equity":"159046941048"},"2006 年 8 月成立，首期数据不足全年，不参与排名。"],["issuer-4b4f492e23e5d6c54d376d18",2006,{"assets":"158474069571","equity":"149000000000"},"2006 年 12 月 11 日至 12 月 31 日尚未开始经营，报告未披露营收和净利润，不参与排名。"],["issuer-00f373a35bd29c20de859a8d",2006,{"revenue":"12207454222","profit":"1277152163","assets":"280524525557","equity":"33354654752"},"列示初报数据。后续重述是否包含前身 1 至 5 月损益，尚未确认。"]];
  expectedHistoryReferences.push(["issuer-0cf7fc0e13b2bdceda09f977",2014,{"revenue":"193468311018","profit":"57701950228","assets":"2662019690931","equity":"753683005148"},"2014 年审计报告为保留意见；次年报告重列货币资金、可供出售金融资产及相关收益，营业收入、净利润、总资产、净资产未变，仅供查阅，不参与排名。"]);
  expectedHistoryReferences.push(["issuer-e47045998edac93d49fc2132",2014,{"revenue":"3929185623","profit":"15742855","assets":"14067095682","equity":"10040152992"},"采用公司 2014 年度经审计单体数据。首年报告期不足全年，不参与排名。"]);
  expectedHistoryReferences.push(
    ["issuer-c30f97aec313b24979a4f7ab",2014,{"revenue":"16814488719","profit":"6887208236","assets":"73495965399","equity":"63899616954"},"采用公司 2014 年度经审计单体数据。首年报告期不足全年，不参与排名。"],
    ["issuer-0831351dbd0f6811f4a8d2f1",2014,{"revenue":"36327792736","profit":"19042260217","assets":"77955302865","equity":"69703163849"},"采用公司 2014 年度经审计单体数据。首年报告期不足全年，不参与排名。"],
    ["issuer-9d20c46870f15a969741d5bc",2014,{"revenue":"12421570792","profit":"912615590","assets":"54905516530","equity":"50912615590"},"2014 年 4 月 25 日成立，报告期不足全年，不参与排名。银河金汇经审计的首期财务数据。"],
  );
  expectedHistoryReferences.push(
    ["issuer-2886389085d0151ae61602e9",2012,{"revenue":"7523281263","profit":"2819826427","assets":"25188928544","equity":"22819826427"},"据公司 2012 年审计财务报表。公司于 2 月出资设立，4 月取得证券业务许可证。"],
    ["issuer-6d326849c395ce4436fbf46d",2012,{"revenue":"2725627671","profit":"954512905","assets":"102172963908","equity":"100965677410"},"2012 年 6 月成立，首年不足全年，不参与排名。详情列示经审计的公司财务数据。"],
    ["issuer-e97e6f61c6dc6a9bb240ef9f",2013,{"revenue":"8907192101","profit":"1699193928","assets":"56309064064","equity":"51692022996"},"2013 年 4 月成立，首年不足全年，不参与排名。详情列示经审计的公司财务数据。"],
  );
  expectedHistoryReferences.push(
    ["issuer-8f41259cee8e85986c8de3dc",2011,{"revenue":"1814300604","profit":"-15068785941","assets":"102513461251","equity":"86931214062"},"2011 年 5 月成立，首年不足全年，不参与排名。"],
    ["issuer-b68a30999aa55d84c75f6a4e",2011,{"revenue":"8955683220","profit":"-2457730835","assets":"126482003717","equity":"77602269169"},"2011 年 4 月成立，首年不足全年，不参与排名。"],
    ["fy2018-csrc-022",2012,{"revenue":"5856669110","profit":"-5596336870","assets":"77301749086","equity":"74403663130"},"采用公司 2012 年度经审计单体数据。首年报告期不足全年，不参与排名。"],
  );
  expectedHistoryReferences.push(
    ["issuer-7c2f2c8ab3704c082b7c204e",2006,{"revenue":"2325796819","profit":"219406356","assets":"103665102611","equity":"12219406356"},"2006 年 9 月注册成立，首期不足全年，不参与排名。"],
    ["china-galaxy",2007,{"revenue":"1446900300000","profit":"512501300000","assets":"9442202100000","equity":"1135380100000"},"2007 年 1 月成立并承接原银河证券部分业务，首年不参与排名。"],
    ["fy2018-csrc-076",2008,{"revenue":"196639234","profit":"-481321791","assets":"79739363157","equity":"79582414005"},"据公司 2008 年审计财务报表，损益涵盖 10 月 24 日至 12 月 31 日。"],
  );
  expectedHistoryReferences.push(
    ["csc-financial",2005,{"revenue":"3889604811","profit":"-19536662070","assets":"923070877722","equity":"250511260071"},"2005 年 11 月成立。数据取自 2006 年度财务报表的 2005 年母公司比较栏，不参与排名。"],
    ["fy2018-csrc-114",2005,{"revenue":"5762925176","profit":"-2872492651","assets":"554179311514","equity":"147127507349"},"数据取自 2006 年度财务报表，2005 年损益仅涵盖 11–12 月，不参与排名。"],
    ["issuer-c3d00c1e5c5afb22e1cf6909",2007,{"revenue":"400212172260","profit":"224959122482","assets":"1860089334988","equity":"514405194489"},"2007 年完成吸收合并，详情列示重组后主体年报的母公司数据，不参与排名。"],
  );
  expectedHistoryReferences.push(
    ["issuer-18427b13aca70d9070be794b",2015,{"revenue":"550169687","profit":"128770237","assets":"20446255716","equity":"20128770237"},"2015 年 5 月成立、10 月开业，首年不足全年，不参与排名。"],
    ["issuer-0a2eedf1380a5cc9d2ee9186",2015,{"revenue":"77732527231","profit":"42841231722","assets":"94889373867","equity":"73792205011"},"数据覆盖 2015 年 4 月 3 日至 12 月 31 日，不参与排名。"],
    ["issuer-ffeb358ad5bd81dbfe6b9548",2015,{"revenue":"60129314249","profit":"13459726319","assets":"148358601535","equity":"113483726319"},"数据覆盖 2015 年 1 月 20 日至 12 月 31 日，营业收入按报表分项合计，不参与排名。"],
  );
  expectedHistoryReferences.push(
    ["issuer-a434c7ae5145d34e1b2bc00f",2014,{"revenue":"186823304","profit":"-92300740","assets":"9940052847","equity":"9907699260"},"数据覆盖 2014 年 8 月 27 日至 12 月 31 日，不参与排名。"],
    ["issuer-a6c87062c411a4b41bfe2e06",2015,{"revenue":"2333896468538","profit":"1004615300968","assets":"27679331112716","equity":"4679015018462"},"数据覆盖 2015 年 1 月 16 日至 12 月 31 日，采用公司单体财务报表，不参与排名。"],
    ["issuer-cee434b6fb2803e346fe3985",2007,{"revenue":"487639616193","profit":"235882676315","assets":"2458232211046","equity":"547595900076"},"资产、净资产采用 2008 年年报追溯调整后的 2007 年单体数据；营业收入、净利润未调整。"],
  );
  expectedHistoryReferences.push(
    ["issuer-a2f42240d96a6aa769cb660e",2007,{"revenue":"252411636753","profit":"111310129429","assets":"1308585063263","equity":"193260756397"},"采用 2008 年年报追溯调整后的 2007 年单体数据；营业收入未调整。"],
    ["issuer-74f85b559faece8e199f61d5",2007,{"revenue":"1047070308539","profit":"535332567447","assets":"9457301562143","equity":"3649194172686"},"详情列示重组后主体 2007 年报的母公司数据，不参与排名。"],
    ["issuer-3bb26d5641f690d1047242c5",2011,{"revenue":"7968320121","profit":"-3759040927","assets":"80558262925","equity":"76258406673"},"据公司 2011 年审计财务报表，损益涵盖 5 月 26 日至 12 月 31 日。"],
  );
  expectedHistoryReferences.push(
    ["issuer-7f5b6f5cd0e9af760175daf1",2006,{"revenue":"384795640100","profit":"120819893400","assets":"3828925386400","equity":"406870373900"},"数据取自 2007 年年报按新会计准则调整后的 2006 年单体比较栏，与本榜 2006 年原口径不同，不参与排名。"],
    ["issuer-historical-northeast-limited",2006,{"revenue":"43473225437","profit":"8610768944","assets":"567052673353","equity":"59964552736"},"数据取自 2007 年年报中归属原东北证券有限责任公司的 2006 年单体比较栏。原公司后来被锦州六陆吸收合并，和更名后的东北证券股份有限公司分列，本条不参与排名。"],
    ["issuer-7a47d756b86e27021db4ca36",2006,{"revenue":"86669561392","profit":"22632733884","assets":"726161470772","equity":"88443843058"},"数据取自 2007 年年报调整后的 2006 年单体比较栏，与本榜 2006 年原口径不同，不参与排名。"],
  );
  expectedHistoryReferences.push(
    ["issuer-6e362f5bc3846fb1be26aef9",2005,{"revenue":"7727571367","profit":"-3106962096","assets":"142719226475","equity":"59059438346"},"数据取自 2006 年报的公司比较栏。"],
    ["issuer-d10a17931a7cd23d0fef443b",2005,{"revenue":"264682883","profit":"-16172813001","assets":"155271835323","equity":"-92290924839"},"数据取自 2006 年报的公司比较栏；其中一项长期挂账资产未获次年审计确认，仅供查阅。"],
    ["issuer-9bf8dc8da71bbbfd3abf65f3",2005,{"revenue":"13627263411","profit":"-2825023620","assets":"156054665694","equity":"38522992121"},"数据取自 2006 年报的母公司比较栏，仅供查阅。"],
  );
  expectedHistoryReferences.push(["issuer-40251a99cd179d0fa367ccd6",2005,{"revenue":"5733958582","profit":"-10438810333","assets":"50287377536","equity":"-46387665524"},"2006 年更名为英大证券。2005 年数据取自次年年报的单体比较栏，仅供查阅，不参与排名。"]);
  const supplementalReferences = [
    ["issuer-b3cb4dd1a3e74eaa33cd1eff",2005,"江南证券有限责任公司",{"revenue":"8772855015","profit":"-8115723908","assets":"166391581288","equity":"16904611496"},["0.88","−0.81","16.64","1.69"],"据次年审计报告比较数列示。审计保留事项涉及历史经营损益，仅供查阅。"],
    ["issuer-historical-xintai-securities",2006,"信泰证券有限责任公司",{"revenue":"25077500909","profit":"8545028524","assets":"373990290612","equity":"78956713615"},["2.51","0.85","37.40","7.90"],"据江苏舜天公告披露。未注明单体或合并口径，仅供查阅。"],
    ["issuer-historical-taiyang-securities",2007,"泰阳证券有限责任公司",{"revenue":"234596690000","assets":"979243230000"},["23.46","—","97.92","—"],"营业收入和总资产据方正证券招股说明书列示；净利润和净资产暂缺，不参与排名。"],
    ["issuer-b8c788c18381491e48bad14e",2015,"申万宏源西部证券有限公司",{"revenue":"332826939107","profit":"178127707954","assets":"2323820259048","equity":"298127707954"},["33.28","17.81","232.38","29.81"],"首期财务期间为 2015 年 1 月 20 日（营业执照签发日）至 12 月 31 日，不参与排名。"],
    ["issuer-b59df51f163c2f0899a7093b",2020,"网信证券有限责任公司",{"revenue":"5169167420","profit":"-6117924378","assets":"70507386760","equity":"-362667203270"},["0.52","−0.61","7.05","−36.27"],"财务数据采用后续审计披露的更正数；审计报告为保留意见，仅供查阅。"],
    ["issuer-b94ef16262c56748be2ba75a",2005,"航空证券有限责任公司",{"revenue":"2462449570","profit":"-32118712352","assets":"60845232900","equity":"15553132720"},["0.25","−3.21","6.08","1.56"],"按当年原报告列示；国债诉讼相关预计负债存在审计保留，仅供查阅。"],
    ["issuer-historical-fucheng-brokerage",2005,"富成证券经纪有限公司",{"revenue":"2091599564","profit":"-17665623365","assets":"18541212497","equity":"-7563897658"},["0.21","−1.77","1.85","−0.76"],"按原报告口径列示；债务重组收益的会计处理存在审计保留，仅供查阅。"],
    ["issuer-56670b093303e7b0a0ca2b32",2010,"上海东方证券资产管理有限公司",{"profit":"1576054739","equity":"31576054739"},["—","0.16","—","3.16"],"2010 年 7 月开业，首年经营不足全年。净利润和净资产据东方证券同年审计附注列示，不参与排名。"],
    ["issuer-0428b57ace6fd9086e72f9e3",2010,"上海国泰君安证券资产管理有限公司",{"profit":"6812630800","equity":"86812630800"},["—","0.68","—","8.68"],"2010 年 8 月设立，首年数据仅供查阅。净利润和净资产据母公司同年审计报告附注。"],
    ["issuer-d10a17931a7cd23d0fef443b",2006,"世纪证券有限责任公司",{"revenue":"14305398792","profit":"-1505117052","assets":"145594773923","equity":"-18615754479"},["1.43","−0.15","14.56","−1.86"],"当年审计对部分长期挂账资产的可收回性有保留，不参与排名。"],
    ["issuer-9bf8dc8da71bbbfd3abf65f3",2006,"方正证券有限责任公司",{"revenue":"44435172522","profit":"25218056449","assets":"404553954707","equity":"63756548770"},["4.44","2.52","40.46","6.38"],"当年审计对未充分计提的行政罚没款有保留，不参与排名。"],
    ["issuer-historical-galaxy-old-limited",2006,"中国银河证券有限责任公司",{"revenue":"342933839157","profit":"163280498334","assets":"4320215159093","equity":"-614594090467"},["34.29","16.33","432.02","−61.46"],"当年审计对部分客户账户资料及托管记录有保留，不参与排名。"],
  ];
  for (const [id, year, , financials, , sourceNote] of supplementalReferences) {
    expectedHistoryReferences.push([id, year, financials, sourceNote]);
  }
  const compareReference = (a, b) => (a[1] - b[1]) || a[0].localeCompare(b[0]);
  assert.deepEqual(changedHistoryReferences.sort(compareReference), expectedHistoryReferences.sort(compareReference));

  const amountPrecisionPage = await browser.newPage({ viewport: { width: 320, height: 780 } });
  try {
    await amountPrecisionPage.goto(base + '/tools/broker_rank/?year=2014&metric=profit&sort=rank');
    await selectBrokerYear(amountPrecisionPage, '2014');
    const smallLoss = '摩根士丹利华鑫证券有限责任公司';
    await amountPrecisionPage.locator('#companySearch').fill(smallLoss);
    const company = amountPrecisionPage.getByRole('button', { name: smallLoss, exact: true });
    const row = amountPrecisionPage.locator('#resultRows tr').filter({ has: company });
    assert.equal(await row.locator('.rank-value').innerText(), '110');
    const amount = row.locator('td[data-metric=profit]');
    assert.equal(await amount.innerText(), '−0.0047');
    assert.ok(await amount.evaluate(el => {
      const text = document.createRange();
      text.selectNodeContents(el);
      const cell = el.getBoundingClientRect(), ink = text.getBoundingClientRect();
      return text.getClientRects().length === 1 && ink.left >= cell.left && ink.right <= cell.right;
    }));
    await company.click();
    const dialog = amountPrecisionPage.locator('#issuerDetail[open]');
    await dialog.waitFor();
    assert.equal(await dialog.locator('.detail-active-year td[data-detail-metric=profit]').innerText(), '−0.0047');
    await clickDialogClose(dialog.getByRole('button', { name: '关闭详情' }));
    await selectBrokerYear(amountPrecisionPage, '2024');
    await amountPrecisionPage.locator('#companySearch').fill('金通证券有限责任公司');
    assert.equal(await amountPrecisionPage.locator('#resultRows td[data-metric=profit]').innerText(), '0.0023');
    for (const year of ['2009', '2010', '2025']) {
      await selectBrokerYear(amountPrecisionPage, year);
      await amountPrecisionPage.locator('#companySearch').fill('东证资管');
      const names = await amountPrecisionPage.locator('#resultRows .bank-name').allTextContents();
      assert.deepEqual(names, year === '2009' ? [] : ['上海东方证券资产管理有限公司']);
    }
  } finally {
    await amountPrecisionPage.close();
  }

  const syntheticPrecision = await browser.newPage();
  try {
    const samples = [
      [['0', '-1', '1', '50000000'], ['0.00', '−0.0000000001', '0.0000000001', '0.01']],
      [['499999', '-499999', '500000', '-500000'], ['0.00005', '−0.00005', '0.0001', '−0.0001']],
      [['49999999', '-49999999', '-50000000', '100207829179'], ['0.0050', '−0.0050', '−0.01', '10.02']],
    ];
    const columns = ['revenue', 'profit', 'assets', 'equity'];
    const names = ['Synthetic Amount AA', 'Synthetic Amount BB', 'Synthetic Amount CC'];
    await syntheticPrecision.route(/\/data\/year-2014-[0-9a-f]{16}\.json$/, async route => {
      const response = await route.fetch();
      const data = await response.json();
      for (const [i, [input]] of samples.entries()) {
        const row = data.rows[i];
        Object.assign(row, Object.fromEntries(columns.map((column, j) => [column, input[j]])), { name: names[i] });
        data.aliases[row.id] = [names[i].toLowerCase().replace(/\s/g, '')];
      }
      await route.fulfill({ response, json: data });
    });
    await syntheticPrecision.goto(base + '/tools/broker_rank/?year=2014');
    await selectBrokerYear(syntheticPrecision, '2014');
    for (const [i, [, expected]] of samples.entries()) {
      await syntheticPrecision.locator('#companySearch').fill(names[i]);
      assert.deepEqual(await syntheticPrecision.locator('#resultRows td[data-metric]').allTextContents(), expected);
    }
  } finally {
    await syntheticPrecision.close();
  }

  const supplementalReferencePage = await browser.newPage();
  try {
    for (const [, year, name, , formatted, sourceNote] of supplementalReferences) {
      await supplementalReferencePage.goto(base + '/tools/broker_rank/?year=' + year);
      await selectBrokerYear(supplementalReferencePage, year);
      await supplementalReferencePage.locator('#companySearch').fill(name);
      const company = supplementalReferencePage.getByRole('button', { name, exact: true });
      const rankRow = supplementalReferencePage.locator('#resultRows tr').filter({ has: company });
      assert.equal((await rankRow.locator('td').first().textContent()).trim(), '—');
      assert.deepEqual(await rankRow.locator('td').evaluateAll(cells => cells.slice(2, 6).map(cell => cell.textContent.trim())), ['—','—','—','—']);
      await company.click();
      const detail = supplementalReferencePage.locator('#issuerDetail[open]');
      await detail.waitFor();
      const history = detail.locator('.detail-table .detail-active-year');
      assert.deepEqual((await history.locator('td').allTextContents()).map(value => value.trim()), formatted);
      assert.equal(await history.getByText('未排名', { exact: true }).count(), 1);
      assert.equal(await detail.locator('.detail-reference-notes li').getByText(year + ' 年：' + sourceNote, { exact: true }).count(), 1);
    }
  } finally {
    await supplementalReferencePage.close();
  }

  const ownershipPage = await browser.newPage({ viewport: { width: 390, height: 844 } });
  try {
    const detail = ownershipPage.locator('#issuerDetail[open]');
    const openCompany = async name => {
      await ownershipPage.locator('#companySearch').fill(name);
      await ownershipPage.getByRole('button', { name, exact: true }).click();
    };
    await ownershipPage.goto(base + '/tools/broker_rank/?year=2014');
    await selectBrokerYear(ownershipPage, 2014);
    for (const [name, group, direct, controller] of [
      ['国金证券股份有限公司', '长沙九芝堂集团、清华控股、涌金投资控股', '长沙九芝堂（集团）有限公司', '陈金霞'],
      ['东吴证券股份有限公司', '苏州国际发展集团', '苏州国际发展集团', '苏州市国有资产监督管理委员会'],
      ['西部证券股份有限公司', '陕西省电力建设投资开发公司、上海城投控股、西部信托', '陕西省电力建设投资开发公司', null],
    ]) {
      await openCompany(name);
      const profile = detail.locator('.detail-company-profile');
      await profile.getByText('股权数据截至 2014-12-31', { exact: true }).waitFor();
      const fields = await profile.locator('dl').evaluateAll(lists => Object.fromEntries(
        lists.flatMap(list => [...list.querySelectorAll('dt')].map(dt => [dt.textContent, dt.nextElementSibling.textContent]))
      ));
      assert.equal(fields['主要股东'], group);
      assert.equal(fields['控股股东'], direct);
      assert.equal(fields['实际控制人'] ?? null, controller);
      await clickDialogClose(detail.getByRole('button', { name: '关闭详情' }));
    }
    await selectBrokerYear(ownershipPage, 2025);
    await openCompany('国都证券股份有限公司');
    const changes = detail.locator('.detail-important-changes');
    const transfer = '浙商证券完成股份过户，成为第一大股东';
    await changes.getByText(transfer, { exact: false }).waitFor();
    const entries = await changes.locator('dd').allTextContents();
    const board = entries.findIndex(entry => entry.includes('董事会换届后，浙商证券取得控制权'));
    assert.ok(board >= 0 && entries.findIndex(entry => entry.includes(transfer)) > board);
    assert.equal(entries.filter(entry => entry.includes(transfer)).length, 1);
    await clickDialogClose(detail.getByRole('button', { name: '关闭详情' }));
    await selectBrokerYear(ownershipPage, 2014);
    await openCompany('国海证券股份有限公司');
    const profile = detail.locator('.detail-company-profile');
    await profile.getByText('广西投资集团、广西桂东电力、广西荣桂贸易', { exact: true }).waitFor();
    assert.equal(await profile.getByText('实际控制人', { exact: true }).count(), 0);
    await clickDialogClose(detail.getByRole('button', { name: '关闭详情' }));
    await openCompany('国信证券股份有限公司');
    await profile.getByText('深圳市国资委', { exact: true }).waitFor();
    assert.equal(await profile.getByText('深圳市投资控股', { exact: true }).count(), 1);
    assert.equal(await profile.getByText('股权数据截至 2014-12-31', { exact: true }).count(), 1);
    await clickDialogClose(detail.getByRole('button', { name: '关闭详情' }));
    await selectBrokerYear(ownershipPage, 2015);
    await openCompany('华泰证券股份有限公司');
    await profile.getByText('江苏省国资委', { exact: true }).waitFor();
    assert.equal(await profile.getByText('江苏省国信资产管理集团、江苏交通控股', { exact: true }).count(), 1);
    assert.equal(await profile.getByText('股权数据截至 2015-12-31', { exact: true }).count(), 1);
    await clickDialogClose(detail.getByRole('button', { name: '关闭详情' }));
    await selectBrokerYear(ownershipPage, 2025);
    await openCompany('国海证券股份有限公司');
    await profile.locator('.detail-region-note').getByText('最终控制方：广西壮族自治区国资委', { exact: true }).waitFor();
    await clickDialogClose(detail.getByRole('button', { name: '关闭详情' }));
    await openCompany('东莞证券股份有限公司');
    const dongguan = detail.locator('.detail-important-changes');
    await dongguan.locator('dt').getByText('2025-06-26', { exact: true }).waitFor();
    assert.deepEqual(await dongguan.locator('dd').allTextContents(), ['东莞金控（后更名为东莞市投控集团）与东莞控股合计受让锦龙股份所持 20% 股份，东莞金控成为第一大股东，实际控制人仍为东莞市国资委。']);
    await clickDialogClose(detail.getByRole('button', { name: '关闭详情' }));
    await openCompany('上海证券有限责任公司');
    const shanghai = detail.locator('.detail-important-changes');
    await shanghai.getByText('百联集团通过增资成为控股股东，国泰君安不再控股。', { exact: true }).waitFor();
    assert.equal(await shanghai.locator('dt').getByText('2021-02-07', { exact: true }).count(), 1);
    await clickDialogClose(detail.getByRole('button', { name: '关闭详情' }));
    const rename = '2011 年 11 月更名为中国中投证券';
    for (const [year, name] of [[2018, '中国中投证券有限责任公司'], [2019, '中国中金财富证券有限公司']]) {
      await selectBrokerYear(ownershipPage, year);
      await openCompany(name);
      const origin = detail.locator('.detail-profile-origin');
      await origin.getByText(rename, { exact: false }).waitFor();
      assert.equal((await origin.innerText()).split(rename).length, 2);
      assert.equal(await detail.locator('.detail-important-changes dt').getByText('2019-08-13', { exact: true }).count(), 0);
      assert.equal(await origin.innerText(), '2005年9月以承接原南方证券相关证券类资产为基础设立，初名中国建银投资证券；2011 年 11 月更名为中国中投证券；2017年成为中金公司全资子公司。2019 年 8 月 13 日，中国中投证券完成工商更名，改称中国中金财富证券。');
      assert.equal(await detail.locator('.detail-important-changes dd').getByText(rename, { exact: false }).count(), 0);
      await clickDialogClose(detail.getByRole('button', { name: '关闭详情' }));
    }
    await openCompany('中国国际金融股份有限公司');
    await detail.locator('.detail-profile-origin').waitFor();
    assert.equal(await detail.getByText(rename, { exact: false }).count(), 0);
  } finally {
    await ownershipPage.close();
  }

  const controlsPage = await browser.newPage({ viewport: { width: 390, height: 844 } });
  try {
    await controlsPage.goto(base + '/tools/broker_rank/?year=2014');
    const detail = controlsPage.locator('#issuerDetail[open]');
    const open = async name => {
      await controlsPage.locator('#companySearch').fill(name);
      await controlsPage.getByRole('button', { name, exact: true }).click();
    };
    const close = () => clickDialogClose(detail.getByRole('button', { name: '关闭详情' }));
    for (const [year, name, role, primary, direct, controller] of [
      [2014, '西南证券股份有限公司', '主要股东', '重庆渝富资产经营管理集团、重庆市城市建设投资集团', '重庆渝富资产经营管理集团', '重庆市国资委'],
      [2014, '国元证券股份有限公司', '主要股东', '安徽国元控股集团、安徽国元信托、安徽省粮油食品进出口集团', '安徽国元控股（集团）', '安徽省国资委'],
      [2015, '东兴证券股份有限公司', '控股股东', '中国东方资产管理公司', '中国东方资产管理公司', '财政部'],
    ]) {
      await selectBrokerYear(controlsPage, year);
      await open(name);
      const profile = detail.locator('.detail-company-profile');
      await profile.getByText('股权数据截至 ' + year + '-12-31', { exact: true }).waitFor();
      const fields = await profile.locator('dl').evaluateAll(lists => Object.fromEntries(
        lists.flatMap(list => [...list.querySelectorAll('dt')].map(dt => [dt.textContent, dt.nextElementSibling.textContent]))
      ));
      assert.equal(fields[role], primary);
      assert.equal(fields['控股股东'], direct);
      assert.equal(fields['实际控制人'], controller);
      await close();
    }
    for (const [year, name] of [[2009, '中信建投证券有限责任公司'], [2025, '中信建投证券股份有限公司']]) {
      await selectBrokerYear(controlsPage, year);
      await open(name);
      const changes = detail.locator('.detail-important-changes');
      const event = changes.getByText('中信证券转让大部分股权，不再控股，但仍为股东。', { exact: true });
      await event.waitFor();
      assert.equal(await event.count(), 1);
      assert.equal(await event.evaluate(el => el.previousElementSibling.textContent), '2010');
      await close();
    }
  } finally {
    await controlsPage.close();
  }

  const evidencePage = await browser.newPage({ viewport: { width: 390, height: 844 } });
  try {
    await evidencePage.goto(base + '/tools/broker_rank/?year=2012');
    const detail = evidencePage.locator('#issuerDetail[open]');
    const close = () => clickDialogClose(detail.getByRole('button', { name: '关闭详情' }));
    const open = async (year, name) => {
      await selectBrokerYear(evidencePage, year);
      await evidencePage.locator('#companySearch').fill(name);
      await evidencePage.getByRole('button', { name, exact: true }).click();
      const profile = detail.locator('.detail-company-profile');
      await profile.getByText('股权数据截至 ' + year + '-12-31', { exact: true }).waitFor();
      return Object.fromEntries(await profile.locator('dt').evaluateAll(terms =>
        terms.map(dt => [dt.textContent, dt.nextElementSibling.textContent])));
    };
    const exact = [
      [2012, '方正证券股份有限公司', '控股股东', '北大方正集团', '北大方正集团', '北京大学'],
      [2013, '兴业证券股份有限公司', '主要股东', '福建省财政厅、福建省投资开发集团、上海申新', '福建省财政厅', '福建省财政厅'],
      [2014, '兴业证券股份有限公司', '主要股东', '福建省财政厅、福建省投资开发集团', undefined, '福建省财政厅'],
      [2014, '国泰君安证券股份有限公司', '主要股东', '上海国有资产经营有限公司（上海国际集团全资子公司）、上海国际集团、深圳市投资控股', undefined, undefined],
      [2014, '中原证券股份有限公司', '主要股东', '河南投资集团、渤海产业投资基金、安阳钢铁集团', '河南投资集团', undefined],
      [2016, '东兴证券股份有限公司', '控股股东', '中国东方资产管理', '中国东方资产管理', '财政部'],
      [2017, '国联证券股份有限公司', '控股股东', '无锡市国联发展（集团）', '无锡市国联发展（集团）', '无锡市国资委'],
      [2018, '国联证券股份有限公司', '主要股东', '无锡国联集团及其控制的持股主体', undefined, '无锡市国资委'],
      [2019, '国联证券股份有限公司', '控股股东', '无锡市国联发展（集团）', '无锡市国联发展（集团）', '无锡市国资委'],
      [2017, '国元证券股份有限公司', '主要股东', '安徽国元控股（集团）〔含一致行动人〕', '安徽国元控股（集团）', '安徽省国资委'],
      [2017, '东吴证券股份有限公司', '控股股东', '苏州国际发展集团', '苏州国际发展集团', '苏州市国资委'],
      [2014, '南京证券股份有限公司', '主要股东', '南京紫金投资、江苏凤凰置业、南京新工投资', undefined, '南京市国有资产投资管理控股（集团）'],
      [2015, '华安证券股份有限公司', '主要股东', '安徽省国有资产运营有限公司、安徽出版集团、东方国际创业、安徽皖能股份', undefined, '安徽省国资委'],
      [2015, '长城证券股份有限公司', '控股股东', '华能资本服务', '华能资本服务', '中国华能集团'],
      [2017, '中泰证券股份有限公司', '主要股东', '莱芜钢铁集团、兖矿集团', undefined, '山东省国资委'],
      [2018, '中泰证券股份有限公司', '控股股东', '莱芜钢铁集团', '莱芜钢铁集团', '山东省国资委'],
      [2014, '华安证券股份有限公司', '主要股东', '安徽省国有资产运营、安徽出版集团、东方国际创业', undefined, undefined],
      [2017, '西南证券股份有限公司', '控股股东', '重庆渝富资产经营管理集团', '重庆渝富资产经营管理集团', '重庆市国资委'],
      [2016, '西部证券股份有限公司', '主要股东', '陕西省电力建设投资开发公司、上海城投控股、西部信托', '陕西省电力建设投资开发公司', '陕西能源集团（有限）公司'],
      [2017, '华泰证券股份有限公司', '主要股东', '江苏省国信资产管理集团、江苏交通控股', undefined, '江苏省国资委'],
      [2016, '长城证券股份有限公司', '控股股东', '华能资本服务', '华能资本服务', '中国华能集团'],
      [2019, '中泰证券股份有限公司', '控股股东', '莱芜钢铁集团', '莱芜钢铁集团', '山东省国资委'],
    ];
    for (const [year, name, role, group, controlling, controller] of exact) {
      const fields = await open(year, name);
      assert.equal(fields[role], group);
      assert.equal(fields['控股股东'], controlling);
      assert.equal(fields['实际控制人'], controller);
      await close();
    }
    assert.equal((await open(2014, '财通证券股份有限公司'))['主要股东'], '浙江省金融控股、浙江天堂硅谷银嘉、杭州万丰锦源京新');
    await close();
    const everbright = await open(2012, '光大证券股份有限公司');
    assert.equal(everbright['主要股东'], '中国光大（集团）总公司、中国光大控股');
    assert.equal(everbright['实际控制人'], '国务院及财政部');
    await close();
    assert.equal((await open(2011, '光大证券股份有限公司'))['实际控制人'], '中国光大（集团）总公司');
    await close();
    for (const [year, name] of [[2008, '银泰证券经纪有限责任公司'], [2009, '银泰证券有限责任公司']]) {
      await open(year, name);
      assert.match(await detail.locator('.detail-profile-origin').textContent(), /2009 年 3 月，银泰证券经纪更名为银泰证券。/);
      await close();
    }
    for (const [year, controller] of [[2019, undefined], [2020, '河南省财政厅']]) {
      assert.equal((await open(year, '中原证券股份有限公司'))['实际控制人'], controller);
      const event = detail.locator('.detail-important-changes').getByText('实控人由河南省发改委变更为河南省财政厅，控股股东不变。', { exact: true });
      assert.equal(await event.count(), 1);
      assert.equal(await event.evaluate(el => el.previousElementSibling.textContent), '2020-01-10');
      await close();
    }
    for (const [year, name, date, text] of [[2019,"西部证券股份有限公司","2019-08","股权划转完成，陕西投资集团成为控股股东，实际控制人不变。"],[2019,"国海证券股份有限公司","2019-07","广西投资集团获核准成为公司实际控制人。"],[2020,"恒泰证券股份有限公司","2020-03","天风证券完成首批股份过户，持股 20.43%，成为主要股东，未取得控制权。"]]) {
      await open(year, name);
      const event = detail.locator(".detail-important-changes").getByText(text, { exact: true });
      assert.equal(await event.count(), 1);
      assert.equal(await event.evaluate(el => el.previousElementSibling.textContent), date);
      await close();
    }
    await open(2018, "天风证券股份有限公司");
    assert.equal(await detail.locator(".detail-profile-origin").textContent(), "2000 年 3 月在成都成立，原名四川省天风证券经纪有限责任公司。2006 年 11 月更名为天风证券经纪有限责任公司，2009 年 9 月恢复天风证券有限责任公司名称。2012 年 2 月整体变更为股份有限公司，2018 年 10 月在上交所上市。");
    assert.equal(await detail.locator(".detail-important-changes").getByText(/在上交所上市/).count(), 0);
    const tianfengMove = detail.locator('.detail-important-changes').getByText('迁址：注册地由四川成都迁至湖北武汉。', { exact: true });
    assert.equal(await tianfengMove.evaluate(el => el.previousElementSibling.textContent), '2008-02-27');
    await close();
    for (const [year, name, copy] of [[2016,"东方证券股份有限公司","前身东方证券有限责任公司于 1997 年 12 月登记，1998 年 3 月开业。2003 年完成股份制整体变更并换领营业执照。2015 年在上交所上市，2016 年在港交所上市。"],[2016,"招商证券股份有限公司","前身为招商银行证券业务部，1993 年登记为企业法人。后称招银证券、国通证券，2001 年改制为股份有限公司，2002 年更为现名。2009 年在上交所上市，2016 年在港交所上市。"],[2010,"兴业证券股份有限公司","沿革始于 1991 年设立的福建兴业银行证券业务部。1994 年改组设立福建兴业证券公司，1999 年获批与福建兴业银行脱钩，2000 年完成股份制改造并更为现名，2010 年在上交所上市。"]]) {
      await open(year, name);
      assert.ok((await detail.locator(".detail-profile-origin").textContent()).includes(copy));
      assert.equal(await detail.locator(".detail-important-changes").getByText(/在(上交所|港交所)上市/).count(), 0);
      await close();
    }
    await open(2016, "华创证券有限责任公司");
    const huachuang = detail.locator(".detail-important-changes").getByText("宝硕股份完成股权收购，成为控股股东。", { exact: true });
    assert.equal(await huachuang.count(), 1);
    assert.equal(await huachuang.evaluate(el => el.previousElementSibling.textContent), "2016-09");
    await close();
    for (const [year, name, copy] of [[2014,"国信证券股份有限公司","1994 年 6 月，深圳国投证券有限公司领取营业执照；1997 年更名为国信证券有限公司，2000 年更名为国信证券有限责任公司，2008 年改制为股份有限公司。2014 年在深交所上市。"],[2018,"中信建投证券股份有限公司","2005 年 11 月 2 日由中信证券与中国建银共同出资设立，受让华夏证券的证券业务及相关资产。2016 年在港交所上市，2018 年在上交所上市。"],[2023,"信达证券股份有限公司","由中国信达等发起，2007 年 9 月 3 日获准开业，9 月 4 日登记成立。承接中国信达的投行业务，并受让辽宁证券和汉唐证券（贵州以外）的相关证券类资产。2023 年在上交所上市。"],[2016,"华安证券股份有限公司","前身安徽省证券公司于 1991 年设立；华安证券有限责任公司于 2001 年 1 月登记成立。2012 年 12 月完成工商变更，整体改制为股份有限公司。2016 年在上交所上市。"]]) {
      await open(year, name);
      assert.ok((await detail.locator(".detail-profile-origin").textContent()).includes(copy));
      assert.equal(await detail.locator(".detail-important-changes").getByText(/在(上交所|深交所|港交所)上市/).count(), 0);
      await close();
    }
    await open(2017, "浙商证券股份有限公司");
    assert.match(await detail.locator(".detail-profile-origin").textContent(), /前身金信证券于 2002 年 5 月成立。2006 年 8 月，金信证券完成工商更名，改称浙商证券有限责任公司。2017 年在上交所上市。/);
    assert.equal(await detail.locator(".detail-important-changes").getByText(/在上交所上市/).count(), 0);
    await close();
    for (const [year, name, date, copy] of [[2020,"湘财证券股份有限公司","2020-06","哈高科（现湘财股份）完成股份过户，成为控股股东。"],[2015,"安信证券股份有限公司","2015-02-13","中纺投资（现国投资本）及其全资子公司完成安信证券全部股份过户，中纺投资成为直接控股股东。"],[2013,"中山证券有限责任公司","2013-09","锦龙股份完成首批股权过户，成为控股股东。"]]) {
      await open(year, name);
      const transfer = detail.locator(".detail-important-changes").getByText(copy, { exact: true });
      assert.equal(await transfer.count(), 1);
      assert.equal(await transfer.evaluate(el => el.previousElementSibling.textContent), date);
      await close();
    }
    for (const [year, name, copy] of [[2025,"国泰海通证券股份有限公司","原国泰君安 1999 年成立，2015 年在上交所上市，2017 年在港交所上市；2025 年更名为国泰海通。"],[2015,"东海证券股份有限公司","前身常州市证券公司于 1993 年登记成立，后改制为常州证券有限责任公司。2003 年更名为东海证券，2013 年整体变更为股份有限公司，2015 年在新三板挂牌。"]]) {
      await open(year, name);
      assert.ok((await detail.locator(".detail-profile-origin").textContent()).includes(copy));
      await close();
    }
    for (const [year, name, date, copy] of [[2017,"华英证券有限责任公司","2017-09","完成工商变更，成为国联证券全资子公司。"],[2025,"国联民生证券承销保荐有限公司","2017-09","完成工商变更，成为国联证券全资子公司。"],[2017,"开源证券股份有限公司","2007-06","完成增资扩股，陕煤集团成为控股股东。"]]) {
      await open(year, name);
      const event = detail.locator(".detail-important-changes").getByText(copy, { exact: true });
      assert.equal(await event.count(), 1);
      assert.equal(await event.evaluate(el => el.previousElementSibling.textContent), date);
      await close();
    }
    for (const name of ["国联民生证券股份有限公司", "民生证券股份有限公司"]) {
      await open(2025, name);
      assert.equal(await detail.locator(".detail-important-changes").getByText("完成工商变更，成为国联证券全资子公司。", { exact: true }).count(), 0);
      await close();
    }
    for (const [year, name, copy] of [[2025,"渤海证券股份有限公司","2001 年 5 月在天津设立，由原天津证券与四家信托机构的证券营业部重组而来，原名渤海证券有限责任公司；2008 年 7 月改制为股份公司。"],[2008,"国金证券股份有限公司","证券业务源自 1990 年成立的成都证券。已在上交所上市的成都建投于 2008 年吸收合并原国金证券后更为现名。"],[2025,"财信证券股份有限公司","2002 年 8 月由湖南信托与湖南国投共同发起设立，原名财富证券有限责任公司。"]]) {
      await open(year, name);
      assert.ok((await detail.locator(".detail-profile-origin").textContent()).includes(copy));
      await close();
    }
    await open(2019, "华创证券有限责任公司");
    const fullOwnership = detail.locator(".detail-important-changes").getByText("华创阳安完成收购剩余股权，华创证券成为其全资子公司。", { exact: true });
    assert.equal(await fullOwnership.count(), 1);
    assert.equal(await fullOwnership.evaluate(el => el.previousElementSibling.textContent), "2019-09");
    await close();
    await selectBrokerYear(evidencePage, 2007);
    await evidencePage.locator("#companySearch").fill("国金证券");
    await evidencePage.getByRole("button", { name: "国金证券有限责任公司", exact: true }).click();
    assert.match(await detail.locator(".detail-profile-origin").textContent(), /2005 年 11 月获批更名为国金证券有限责任公司/);
    assert.doesNotMatch(await detail.locator(".detail-profile-origin").textContent(), /已在上交所上市的成都建投/);
    await close();
    for (const [year, name, copy] of [[2025,"广发证券股份有限公司","证券业务始于 1991 年设立的广东发展银行证券业务部，后组建广东广发证券公司。1999 年获准成为国内首批综合类证券公司之一，2001 年原广发证券完成股份制改造。2010 年，已在深交所上市的延边公路吸收合并原广发证券，存续公司更为现名，原广发证券注销。2015 年在港交所上市。"],[2025,"华泰证券股份有限公司","前身江苏省证券公司于 1991 年开业。1998 年获准更名为江苏证券有限责任公司，1999 年更名为华泰证券有限责任公司，2007 年整体变更为股份有限公司。2010 年在上交所上市，2015 年在港交所上市。2019 年发行沪伦通首只全球存托凭证（GDR），在伦交所挂牌。"],[2015,"东吴证券股份有限公司","前身苏州证券公司于 1993 年 4 月登记成立。2002 年 4 月工商更名为东吴证券有限责任公司，2010 年 5 月完成工商变更，整体改制为股份有限公司。2011 年 12 月在上交所上市。"],[2015,"平安证券有限责任公司","前身为 1991 年成立的平安保险证券业务部。1996 年 7 月由平安信托发起设立，原名平安证券有限责任公司；2016 年 9 月改制并更为现名。"]]) {
      await selectBrokerYear(evidencePage, year);
      await evidencePage.locator("#companySearch").fill(name);
      await evidencePage.getByRole("button", { name, exact: true }).click();
      assert.ok((await detail.locator(".detail-profile-origin").textContent()).includes(copy));
      await close();
    }
    await open(2014, "方正证券股份有限公司");
    const ethnicAcquisition = detail.locator(".detail-important-changes").getByText("完成对民族证券的收购，民族证券成为其全资子公司。", { exact: true });
    assert.equal(await ethnicAcquisition.count(), 1);
    assert.equal(await ethnicAcquisition.evaluate(el => el.previousElementSibling.textContent), "2014-08");
    await close();
    await open(2015, "中国民族证券有限责任公司");
    assert.equal(await ethnicAcquisition.count(), 0);
    assert.match(await detail.locator(".detail-profile-origin").textContent(), /前身中国民族证券于 2002 年 4 月设立/);
    await close();
    for (const [name, milestones] of [["万联证券股份有限公司",[["2002-11","获准更名为万联证券有限责任公司，业务范围比照综合类证券公司执行。"]]],["世纪证券有限责任公司",[["2019-03","前海金控与厦门国贸受让股权，完成工商变更。"]]],["华金证券股份有限公司",[["2021-02-22","证监会核准珠海华发投资控股集团成为控股股东。"]]]]) {
      await selectBrokerYear(evidencePage, 2025);
      await evidencePage.locator("#companySearch").fill(name);
      await evidencePage.getByRole("button", { name, exact: true }).click();
      for (const [date, copy] of milestones) {
        const event = detail.locator(".detail-important-changes").getByText(copy, { exact: true });
        await event.waitFor();
        assert.equal(await event.count(), 1);
        assert.equal(await event.evaluate(el => el.previousElementSibling.textContent), date);
      }
      await close();
    }
    const openBrokerFact = async (year, name) => {
      await selectBrokerYear(evidencePage, year);
      await evidencePage.locator("#companySearch").fill(name);
      await evidencePage.getByRole("button", { name, exact: true }).click();
    };
    for (const [year, name, date, copy] of [[2021,"高盛高华证券有限责任公司","2021-11","完成股权变更登记，成为高盛集团全资子公司。"],[2025,"高盛（中国）证券有限责任公司","2021-11","完成股权变更登记，成为高盛集团全资子公司。"],[2020,"摩根士丹利华鑫证券有限责任公司","2020-04","完成股权变更，摩根士丹利成为控股股东。"],[2025,"摩根士丹利证券（中国）有限公司","2020-04","完成股权变更，摩根士丹利成为控股股东。"]]) {
      await openBrokerFact(year, name);
      const milestone = detail.locator(".detail-important-changes").getByText(copy, { exact: true });
      await milestone.waitFor();
      assert.equal(await milestone.count(), 1);
      assert.equal(await milestone.evaluate(el => el.previousElementSibling.textContent), date);
      if (year === 2025 && name.startsWith("摩根士丹利")) {
        const owner = detail.locator(".detail-company-profile dt").filter({ hasText: /^控股股东$/ });
        assert.deepEqual(await owner.evaluate(el => [el.nextElementSibling.firstChild.textContent, el.nextElementSibling.querySelector("small")?.textContent]), ["摩根士丹利", "其他主要股东：华鑫证券"]);
      }
      await close();
    }
    for (const [name, excluded] of [["北京高华证券有限责任公司","完成股权变更登记，成为高盛集团全资子公司。"],["摩根大通证券（中国）有限公司","完成股权变更，摩根士丹利成为控股股东。"]]) {
      await openBrokerFact(2025, name);
      await detail.locator(".detail-company-profile").waitFor();
      assert.equal(await detail.locator(".detail-important-changes").getByText(excluded, { exact: true }).count(), 0);
      await close();
    }
    await openBrokerFact(2025, "野村东方国际证券有限公司");
    assert.equal(await detail.locator(".detail-profile-origin").textContent(), "由野村控股、东方国际集团与上海黄浦投控合资设立，2019 年 8 月 20 日在上海登记并领取营业执照。11 月 18 日取得经营证券期货业务许可证，12 月 20 日正式营业。");
    await close();
    for (const [year, name] of [[2025, "东方证券股份有限公司"], [2017, "东方花旗证券有限公司"]]) {
      await openBrokerFact(year, name);
      await detail.locator(".detail-company-profile").waitFor();
      assert.doesNotMatch(await detail.innerText(), /东方国际集团与上海黄浦投控合资设立/);
      await close();
    }
    for (const [name, expected] of [["国泰海通证券股份有限公司", 1], ["上海国泰海通证券资产管理有限公司", 0]]) {
      await openBrokerFact(2025, name);
      const event = detail.locator(".detail-important-changes").getByText(/国泰君安完成吸收合并海通证券交割。/);
      assert.equal(await detail.locator(".detail-reference-notes").getByText(/2024 年为原国泰君安单体；2025 年单体自交割日起包含承接的原海通业务及相关资产负债/).count(), expected);
      assert.equal(await event.count(), expected);
      if (expected) assert.equal(await event.evaluate(el => el.previousElementSibling.textContent), "2025-03-14");
      await close();
    }
    await openBrokerFact(2025, "红塔证券股份有限公司");
    assert.equal(await detail.locator(".detail-profile-origin").textContent(), "在云南三家信托机构证券业务重组的基础上，由红塔集团等企业共同发起设立。2002 年 1 月取得营业执照，3 月正式开业；2019 年 7 月在上交所上市。");
    await close();
    await openBrokerFact(2025, "五矿证券有限公司");
    assert.equal(await detail.locator(".detail-profile-origin").textContent(), "2000 年 8 月，在原深圳市有色金属联合交易所基础上改制设立，原名深圳市金牛证券经纪有限责任公司。2004 年 12 月更名为五矿证券经纪有限责任公司，2010 年 8 月更为现名。");
    await close();
    await openBrokerFact(2025, "第一创业证券股份有限公司");
    assert.equal(await detail.locator(".detail-profile-origin").textContent(), "前身佛山证券公司于 1993 年 4 月领取营业执照，2012 年 3 月整体变更为股份有限公司，2016 年在深交所上市。");
    const firstCapitalName = detail.locator(".detail-important-changes").getByText("佛山证券有限责任公司获准增资扩股、更名为第一创业证券有限责任公司并迁址深圳。同年 7 月领取深圳营业执照。", { exact: true });
    await firstCapitalName.waitFor();
    assert.equal(await firstCapitalName.count(), 1);
    assert.equal(await firstCapitalName.evaluate(el => el.previousElementSibling.textContent), "2002-04");
    await close();
    await openBrokerFact(2025, "第一创业证券承销保荐有限责任公司");
    await detail.locator(".detail-company-profile").waitFor();
    assert.equal(await firstCapitalName.count(), 0);
    await close();
    await openBrokerFact(2025, "德邦证券股份有限公司");
    const debonMove = detail.locator(".detail-important-changes").getByText("注册地由上海迁至山东济南。", { exact: true });
    await debonMove.waitFor();
    assert.equal(await debonMove.count(), 1);
    assert.equal(await debonMove.evaluate(el => el.previousElementSibling.textContent), "2025-11");
    await close();
    await openBrokerFact(2025, "德邦证券资产管理有限公司");
    await detail.locator(".detail-company-profile").waitFor();
    assert.equal(await debonMove.count(), 0);
    await close();
    for (const [year, name, copy] of [[2025,"申港证券股份有限公司","2016 年 3 月获批，为首家按 CEPA 设立的合资多牌照券商；4 月在上海自贸区完成登记，10 月开业。"],[2025,"东亚前海证券有限责任公司","按 CEPA 补充协议十设立，为内地与香港合资多牌照券商。2017 年 6 月获批，8 月在深圳前海成立，12 月开业。"],[2025,"大和证券（中国）有限责任公司","2020 年 8 月获准设立，为北京首家新设外资控股券商；12 月 18 日取得营业执照。2021 年 6 月 10 日取得经营证券期货业务许可证。"]]) {
      await openBrokerFact(year, name);
      assert.equal(await detail.locator(".detail-profile-origin").textContent(), copy);
      await close();
    }
    await openBrokerFact(2011, "华泰联合证券有限责任公司");
    const branchTransfer = detail.locator(".detail-important-changes").getByText("77 家证券营业部转入母公司华泰证券，华泰联合承接母公司的相关投行业务。", { exact: true });
    await branchTransfer.waitFor();
    assert.equal(await branchTransfer.count(), 1);
    assert.equal(await branchTransfer.evaluate(el => el.previousElementSibling.textContent), "2011-09");
    await close();
    for (const name of ["华泰证券股份有限公司", "华泰证券（上海）资产管理有限公司"]) {
      await openBrokerFact(2025, name);
      await detail.locator(".detail-company-profile").waitFor();
      assert.equal(await branchTransfer.count(), 0);
      await close();
    }
    await openBrokerFact(2025, "华鑫证券有限责任公司");
    assert.equal(await detail.locator(".detail-profile-origin").textContent(), "在原西安证券重组基础上新设。2001 年 2 月获证监会批准，3 月在深圳登记成立。");
    await close();
    for (const [year, name, date, copy] of [[2013,"山西证券股份有限公司","2013-11","完成格林期货收购；格林期货吸收合并大华期货，更名为格林大华期货。"],[2025,"国新证券股份有限公司","2022-06-24","国新资本完成股权交割，成为控股股东；中国国新成为实际控制人。"]]) {
      await openBrokerFact(year, name);
      const milestone = detail.locator(".detail-important-changes").getByText(copy, { exact: true });
      await milestone.waitFor();
      assert.equal(await milestone.count(), 1);
      assert.equal(await milestone.evaluate(el => el.previousElementSibling.textContent), date);
      if (year === 2025) {
        assert.equal(await detail.locator(".detail-important-changes").getByText("完成工商更名，由华融证券更为国新证券。", { exact: true }).count(), 0);
        assert.equal(await detail.locator(".detail-profile-origin").innerText(), "2007 年 9 月在北京成立，原名华融证券，由中国华融和葛洲坝集团共同发起。2022 年 7 月 29 日，华融证券完成工商更名，改称国新证券。");
      }
      await close();
    }
    await openBrokerFact(2025, '金元证券股份有限公司');
    assert.equal(await detail.locator('.detail-profile-origin').textContent(), '2002 年 8 月由原海南省国际信托投资公司与海口市信托投资公司的证券营业部重组设立，2007 年 8 月整体改制为股份有限公司。');
    await close();
    await openBrokerFact(2007, '长江证券承销保荐有限公司');
    const adviserChange = detail.locator('.detail-important-changes').getByText('股权变更：长江证券受让法国巴黎银行所持股权，公司成为长江证券全资子公司。', { exact: true });
    await adviserChange.waitFor();
    assert.equal(await adviserChange.count(), 1);
    assert.equal(await adviserChange.evaluate(el => el.previousElementSibling.textContent), '2007-02-15');
    assert.equal(await detail.locator('.detail-profile-origin').innerText(), '2003 年 9 月登记设立，原名长江巴黎百富勤证券有限责任公司；2007 年 2 月 15 日更为现名。');
    await close();
    await openBrokerFact(2025, '华源证券股份有限公司');
    const huayuanChanges = detail.locator('.detail-important-changes');
    const huayuanOwnership = huayuanChanges.getByText('股权变更：股权转让完成工商变更，武汉金融控股集团成为实际控制人。',{ exact: true });
    await huayuanOwnership.waitFor();
    assert.equal(await huayuanOwnership.count(), 1);
    assert.equal(await huayuanOwnership.evaluate(el => el.previousElementSibling.textContent), '2023-01-19');
    assert.equal(await huayuanChanges.getByText('更名：九州证券更名为华源证券，法人主体不变。',{ exact: true }).count(), 0);
    assert.equal(await detail.locator('.detail-profile-origin').innerText(), '前身三江源证券经纪有限公司于 2002 年 12 月设立。2007 年 5 月 28 日更名为天源证券经纪有限公司，2012 年 6 月 26 日更名为天源证券有限公司，2015 年 4 月 1 日更名为九州证券有限公司。2016 年 2 月整体改制为股份有限公司。2023 年 9 月 18 日更名为华源证券股份有限公司，法人主体不变。');
    await close();
    await openBrokerFact(2025, '粤开证券股份有限公司');
    assert.equal(await detail.locator('.detail-profile-origin').textContent(), '前身为惠州证券公司。2009 年 11 月更名为联讯证券有限责任公司，2014 年完成股份制改造，同年在新三板挂牌。2019 年 12 月 4 日完成工商更名，改称粤开证券股份有限公司。2020 年，注册地由惠州迁至广州。');
    await close();
    await openBrokerFact(2025, '诚通证券股份有限公司');
    const chengtongHistory = detail.locator('.detail-important-changes');
    const chengtongControl = chengtongHistory.getByText('中国诚通完成受让股份的工商备案，成为控股股东。', { exact: true });
    await chengtongControl.waitFor();
    assert.equal(await chengtongControl.count(), 1);
    assert.equal(await chengtongControl.evaluate(el => el.previousElementSibling.textContent),'2022-04');
    assert.equal(await chengtongHistory.getByText('证监会结束对新时代证券的行政接管。', { exact: true }).count(),1);
    await close();
    await openBrokerFact(2025, '国开证券股份有限公司');
    const cdbHistory = detail.locator('.detail-important-changes');
    const cdbControl = cdbHistory.getByText('国家开发银行受让航空证券全部股权，完成工商变更。', { exact: true });
    await cdbControl.waitFor();
    assert.equal(await cdbControl.count(), 1);
    assert.equal(await cdbControl.evaluate(el => el.previousElementSibling.textContent), '2010-02');
    assert.equal(await cdbHistory.getByText('由航空证券更名为国开证券。', { exact: true }).count(), 0);
    assert.equal(await detail.locator('.detail-profile-origin').innerText(), '2003 年 12 月在北京成立，原名航空证券。2010 年 6 月 17 日更名为国开证券；2017 年 9 月 25 日完成股份制改造。');
    await close();
    await openBrokerFact(2025, '中航证券有限公司');
    await detail.locator('.detail-company-profile').waitFor();
    assert.equal(await detail.getByText('国家开发银行受让航空证券全部股权，完成工商变更。', { exact: true }).count(), 0);
    await close();
    for (const [name, origin] of [
      ['华泰证券（上海）资产管理有限公司','2014年10月登记成立，为华泰证券设立的资产管理子公司。2016 年 7 月获批开展公募基金管理业务。'],
      ['中泰证券（上海）资产管理有限公司','2014 年 8 月由齐鲁证券出资设立，原名齐鲁证券（上海）资产管理有限公司。2017 年 9 月更为现名。2017 年 12 月获批开展公募基金管理业务。'],
    ]) {
      await openBrokerFact(2025, name);
      assert.equal(await detail.locator('.detail-profile-origin').innerText(), origin);
      assert.equal(await detail.locator('.detail-important-changes').getByText('获批开展公募基金管理业务。', { exact: true }).count(), 0);
      await close();
    }
    await openBrokerFact(2025, '上海东方证券资产管理有限公司');
    assert.equal(await detail.locator('.detail-profile-origin').innerText(), '2010 年 6 月在上海登记成立，7 月开业，是首家获证监会批准设立的券商系资产管理公司；2013 年 8 月获批公开募集证券投资基金管理业务资格。');
    assert.equal(await detail.locator('.detail-important-changes').getByText('获批开展公募基金管理业务。', { exact: true }).count(), 0);
    await close();
    for (const [name, origin, copy] of [
      ['渤海汇金证券资产管理有限公司','2016-05-18 设立，前身为渤海证券资管总部。2016 年 8 月取得经营证券期货业务许可证。','取得经营证券期货业务许可证。'],
      ['浙江浙商证券资产管理有限公司','2013年4月成立，同年7月正式营业。2014 年 8 月获批开展公募基金管理业务。','获批开展公募基金管理业务。'],
    ]) {
      await openBrokerFact(2025, name);
      assert.equal(await detail.locator('.detail-profile-origin').innerText(), origin);
      assert.equal(await detail.locator('.detail-important-changes').getByText(copy, { exact: true }).count(), 0);
      await close();
    }
    await openBrokerFact(2025, '财通证券资产管理有限公司');
    assert.equal(await detail.locator('.detail-profile-origin').innerText(), '2014 年 12 月成立；2025 年 3 月获合格境内机构投资者（QDII）资格。');
    assert.equal(await detail.locator('.detail-important-changes').getByText(/QDII/).count(), 0);
    await close();
    await openBrokerFact(2025, '广发证券资产管理（广东）有限公司');
    assert.equal(await detail.locator('.detail-profile-origin').textContent(), '2014-01-02 成立。筹设时获批合格境内机构投资者（QDII）资格，后承接广发证券相关业务。');
    await close();
    for (const [name, date, copy, earlierDates] of [
      ['上海国泰海通证券资产管理有限公司', '2020-12', '获批开展公募基金管理业务。', ['2025-07-25', '2026-04-30']],
      ['中信证券资产管理有限公司', '2023-11', '承接中信证券的大集合产品及符合条件的存续私募资产管理计划。', []],
    ]) {
      await openBrokerFact(2025, name);
      const changes = detail.locator('.detail-important-changes');
      const event = changes.getByText(copy, { exact: true });
      await event.waitFor();
      assert.equal(await event.count(), 1);
      assert.equal(await event.evaluate(el => el.previousElementSibling.textContent), date);
      const dates = await changes.locator('dt').allTextContents();
      for (const retained of earlierDates) assert.equal(dates.filter(value => value === retained).length, 1);
      await close();
    }
    const fields = await open(2014, '上海证券有限责任公司');
    assert.equal(fields['控股股东'], '国泰君安证券');
    const changes = detail.locator('.detail-important-changes');
    const transfer = changes.getByText(/国泰君安受让上海证券51%股权/);
    assert.equal(await transfer.count(), 1);
    assert.equal(await transfer.evaluate(el => el.previousElementSibling.textContent), '2014-07-08');
    assert.equal(await changes.getByText('2026-11-24', { exact: true }).count(), 1);
  } finally {
    await evidencePage.close();
  }

  for (const [year, search, name] of [
    [2008,"四川省天风证券经纪有限责任公司","天风证券经纪有限责任公司"],
    [2008,"四川省天风证券有限责任公司","天风证券经纪有限责任公司"],
    [2014,"厦门证券公司","厦门证券有限公司"],
    [2015,"厦门证券公司","长城国瑞证券有限公司"],
    [2005,"招银证券公司","招商证券股份有限公司"],
    [2025,"招银证券公司","招商证券股份有限公司"],
    [2005,"国通证券有限责任公司","招商证券股份有限公司"],
    [2025,"国通证券有限责任公司","招商证券股份有限公司"],
    [2005,"国通证券股份有限公司","招商证券股份有限公司"],
    [2025,"国通证券股份有限公司","招商证券股份有限公司"],
    [2008,"苏州证券公司","东吴证券有限责任公司"],
    [2008,"苏州证券有限责任公司","东吴证券有限责任公司"],
    [2008,"常州市证券公司","东海证券有限责任公司"],
    [2008,"常州证券有限责任公司","东海证券有限责任公司"],
    [2005,"南京市证券公司","南京证券有限责任公司"],
    [2025,"南京市证券公司","南京证券股份有限公司"],
    [2005,"山西省证券公司","山西证券有限责任公司"],
    [2025,"山西省证券公司","山西证券股份有限公司"],
    [2005,"郑州市证券公司","民生证券有限责任公司"],
    [2005,"郑州证券有限责任公司","民生证券有限责任公司"],
    [2005,"黄河证券有限责任公司","民生证券有限责任公司"],
    [2025,"郑州市证券公司","民生证券股份有限公司"],
    [2025,"郑州证券有限责任公司","民生证券股份有限公司"],
    [2025,"黄河证券有限责任公司","民生证券股份有限公司"],
    [2005, "江苏省证券公司", "华泰证券有限责任公司"],
    [2025, "江苏省证券公司", "华泰证券股份有限公司"],
    [2005,"深圳国投证券有限公司","国信证券有限责任公司"],
    [2025,"深圳国投证券有限公司","国信证券股份有限公司"],
    [2005,"成都证券公司","国金证券有限责任公司"],
    [2005,"成都证券有限责任公司","国金证券有限责任公司"],
    [2005,"成都证券经纪有限责任公司","国金证券有限责任公司"],
    [2005,"福建兴业证券公司","兴业证券股份有限公司"],
    [2006,"福建兴业证券公司","兴业证券股份有限公司"],
    [2025,"福建兴业证券公司","兴业证券股份有限公司"],
    [2005,"福建省华福证券公司","广发华福证券有限责任公司"],
    [2025,"福建省华福证券公司","华福证券股份有限公司"],
    [2005,"首创证券经纪有限责任公司","首创证券有限责任公司"],
    [2025,"首创证券经纪有限责任公司","首创证券股份有限公司"],
    [2023, '国证资管', '安信证券资产管理有限公司'],
    [2023, '安信资管', '安信证券资产管理有限公司'],
    [2024, '国证资管', '国投证券资产管理有限公司'],
    [2024, '安信资管', '国投证券资产管理有限公司'],
    [2024, '内蒙古日信证券经纪有限责任公司', '国融证券股份有限公司'],
    [2005, '川财证券有限责任公司', '川财证券经纪有限公司'],
    [2011, '川财证券有限责任公司', '川财证券经纪有限公司'],
    [2013, '川财证券经纪有限公司', '川财证券有限责任公司'],
    [2008, '联储', '众成证券经纪有限公司'],
    [2006, '国联证券', '国联证券有限责任公司'],
    [2015, '大同证券经纪有限责任公司', '大同证券有限责任公司'],
  ]) {
    await selectBrokerYear(rosterPage, String(year));
    await rosterPage.locator('#companySearch').fill(search);
    assert.equal(await rowNamed(name).count(), 1);
    if (/^(福建兴业证券公司|福建省华福证券公司|首创证券经纪有限责任公司)$/.test(search)) {
      assert.deepEqual(await resultRows.locator(".bank-name").allTextContents(), [name]);
      if (search === "福建兴业证券公司" && year < 2007) assert.equal(await rowNamed(name).locator(".rank-value").textContent(), "—");
    }
    if (/^(深圳国投证券有限公司|成都证券公司|成都证券有限责任公司|成都证券经纪有限责任公司)$/.test(search)) {
      assert.deepEqual(await resultRows.locator(".bank-name").allTextContents(), [name]);
    }
    if (search === "江苏省证券公司") {
      assert.deepEqual(await resultRows.locator(".bank-name").allTextContents(), [name]);
    }
    if (/^(郑州市证券公司|郑州证券有限责任公司|黄河证券有限责任公司)$/.test(search)) {
      assert.equal(await resultRows.getByRole("button", {name: /国联民生|承销保荐/}).count(), 0);
    }
  }
  await selectBrokerYear(rosterPage, '2008');
  for (const former of ["成都证券公司","成都证券有限责任公司","成都证券经纪有限责任公司"]) {
    await rosterPage.locator('#companySearch').fill(former);
    assert.equal(await rowNamed('国金证券股份有限公司').count(), 0);
  }
  await selectBrokerYear(rosterPage, '2024');
  await rosterPage.locator('#companySearch').fill('安信资管');
  for (const [metric, rank, change] of [
    // Absolute rank stays 115; the transfer-year exclusions change the common cohort.
    ['revenue', '115', '↓ 4'],
    ['profit', '100', '↓ 11'],
    ['assets', '119', '持平'],
    ['equity', '112', '持平'],
  ]) {
    await rosterPage.locator('#metric').selectOption(metric);
    const sdic = rowNamed('国投证券资产管理有限公司');
    assert.equal(await sdic.locator('.rank-value').textContent(), rank);
    assert.equal(await sdic.locator('.rank-delta').textContent(), change);
  }
  await rosterPage.locator('#metric').selectOption('revenue');
  await rosterPage.locator('#companySearch').fill('');
  await selectBrokerYear(rosterPage, '2008');
  const xiangcai2016 = inspectBrokerData(dataModel => {
    const rows = dataModel.rows.filter(r => r.year === 2016);
    const row = rows.find(r => r.id === 'issuer-a901968dbaab96fb86e5d02b');
    return [row, ...['assets', 'equity'].map(k => 1 + rows.filter(r => BigInt(r[k]) > BigInt(row[k])).length)];
  });
  assert.deepEqual(xiangcai2016, [{"id":"issuer-a901968dbaab96fb86e5d02b","year":2016,"name":"湘财证券股份有限公司","revenue":"151559612677","profit":"46530086500","assets":"2543824405310","equity":"593488458510","sourceNote":"依据 2018 年年报披露的调整额计算 2016 年单体总资产；净资产采用年报列示的调整后期初数。"}, 55, 65]);
  const xiangcai2017 = inspectBrokerData(dataModel => {
    const rows = dataModel.rows.filter(row => row.year === 2017);
    const row = rows.find(r => r.id === 'issuer-a901968dbaab96fb86e5d02b');
    return [row, ...['revenue', 'profit', 'assets', 'equity'].map(k => 1 + rows.filter(peer => BigInt(peer[k]) > BigInt(row[k])).length)];
  });
  assert.deepEqual(xiangcai2017, [{"id":"issuer-a901968dbaab96fb86e5d02b","year":2017,"name":"湘财证券股份有限公司","revenue":"135800643609","profit":"41989165125","assets":"2404227450324","equity":"808817464005","sourceNote":"按 2018 年年报列示的 2017 年单体比较数据。"}, 59, 57, 58, 61]);
  const guoyuan2013 = inspectBrokerData(dataModel => {
    const rows = dataModel.rows.filter(row => row.year === 2013);
    const row = rows.find(r => r.id === 'issuer-c3d00c1e5c5afb22e1cf6909');
    return [row, ...['issuer-c3d00c1e5c5afb22e1cf6909', 'issuer-9bf8dc8da71bbbfd3abf65f3'].map(id => {
      const r = rows.find(row => row.id === id);
      return 1 + rows.filter(peer => BigInt(peer.equity) > BigInt(r.equity)).length;
    })];
  });
  assert.deepEqual(guoyuan2013, [{"id":"issuer-c3d00c1e5c5afb22e1cf6909","year":2013,"name":"国元证券股份有限公司","revenue":"170664821801","profit":"55236082316","assets":"2875932942100","equity":"1533967081024","sourceNote":"按 2014 年年报披露的调整后母公司数据。"}, 12, 13]);
  const everbright2008 = inspectBrokerData(dataModel => {
    const rows = dataModel.rows.filter(row => row.year === 2008);
    const row = rows.find(row => row.id === 'everbright-securities');
    return [row, ...['profit', 'equity'].map(k => 1 + rows.filter(peer => BigInt(peer[k]) > BigInt(row[k])).length)];
  });
  assert.deepEqual(everbright2008, [{"id":"everbright-securities","name":"光大证券股份有限公司","year":2008,"revenue":"307851767796","profit":"113036881963","assets":"3216320289116","equity":"1024216502885","sourceNote":"依据 2010 年报披露的所得税调整，更新 2008 年单体净利润及净资产。"}, 12, 7]);
  // Exact signed annual-report corrections; published places remain unchanged.
  const corrections2014 = inspectBrokerData(dataModel => {
    const peers = dataModel.rows.filter(row => row.year === 2014);
    return [
      ['issuer-3bd3dc60cc52da61f5fe5719', 'revenue', '513376405527'],
      ['issuer-e97e6f61c6dc6a9bb240ef9f', 'profit', '11374009426'],
    ].map(([id, metric, previous]) => {
      const row = peers.find(item => item.id === id);
      const order = rows => [...rows].sort((a, b) => {
        const l = BigInt(a[metric]), r = BigInt(b[metric]);
        return l === r ? 0 : l > r ? -1 : 1;
      }).map(item => item.id);
      const currentOrder = order(peers);
      const previousOrder = order(peers.map(item => item.id === id ? { ...item, [metric]: previous } : item));
      return [row.name, row[metric], currentOrder.indexOf(id) + 1,
        currentOrder.every((item, index) => item === previousOrder[index])];
    });
  });
  assert.deepEqual(corrections2014, [
    ['齐鲁证券有限公司', '513376405627', 12, true],
    ['浙江浙商证券资产管理有限公司', '11378009426', 87, true],
  ]);

  const oldestStandaloneCorrections = inspectBrokerData(dataModel => {
    const { rows } = dataModel;
    const rank = (group, row, metric, value) =>
      1 + group.filter(peer => peer.id !== row.id && BigInt(peer[metric]) > BigInt(value)).length;
    const samples = [
      [2006, 'fy2013-sac-201404281620300', 'assets', '762037322098'],
      [2007, 'issuer-2ca805c92d88b955cf3a21c8', 'assets', '1366771849100'],
      [2007, 'issuer-2ca805c92d88b955cf3a21c8', 'equity', '291746012700'],
    ];
    return samples.map(([year, id, metric, previous]) => {
      const group = rows.filter(row => row.year === year);
      const row = group.find(row => row.id === id);
      return [group.length, row[metric], rank(group, row, metric, previous),
        rank(group, row, metric, row[metric]), row.revenue, row.profit, row.equity];
    });
  });
  assert.deepEqual(oldestStandaloneCorrections, [
    [91, '760181587175', 18, 18, '55917762497', '22790405805', '351881456945'],
    [97, '2413709905800', 26, 14, '496324006800', '122910813400', '250324618800'],
    [97, '250324618800', 22, 27, '496324006800', '122910813400', '250324618800'],
  ]);
  const additionalSignedCorrections = inspectBrokerData(dataModel => {
    const { rows } = dataModel;
    return [
      [2014, 'issuer-970e7118df29b835ab76b223', 'equity', '78418475134'],
      [2016, 'issuer-3bd3dc60cc52da61f5fe5719', 'revenue', '620633818582'],
      [2016, 'issuer-7f5b6f5cd0e9af760175daf1', 'profit', '738778609200'],
    ].map(([year, id, metric, before]) => {
      const group = rows.filter(row => row.year === year);
      const order = peers => [...peers].sort((a, b) => {
        const left = BigInt(a[metric]), right = BigInt(b[metric]);
        return left === right ? 0 : left > right ? -1 : 1;
      }).map(row => row.id);
      const actual = order(group);
      const previous = order(group.map(row => row.id === id ? { ...row, [metric]: before } : row));
      return [group.find(row => row.id === id)[metric], actual.indexOf(id) + 1,
        actual.every((other, index) => other === previous[index])];
    });
  });
  assert.deepEqual(additionalSignedCorrections, [
    ['78418477134', 101, true],
    ['620633818552', 13, true],
    ['739778609200', 2, true],
  ]);
  const standaloneFinancialFixes = inspectBrokerData(dataModel => {
    const { rows } = dataModel;
    const corrections = [[2017,"issuer-99aac9eeea58e04c34b3932b","assets","4362856167871"],[2017,"issuer-99aac9eeea58e04c34b3932b","equity","1391529302346"],[2016,"issuer-3bd3dc60cc52da61f5fe5719","profit","240918365684"]];
    const criteria = ['revenue', 'profit', 'assets', 'equity'];
    return corrections.map(([year, id, metric, old]) => {
      const peers = rows.filter(row => row.year === year);
      const order = input => [...input].sort((a, b) => {
        const left = BigInt(a[metric]), right = BigInt(b[metric]);
        return left === right ? 0 : left > right ? -1 : 1;
      }).map(row => row.id);
      const current = order(peers);
      const former = order(peers.map(row => row.id === id ? { ...row, [metric]: old } : row));
      const displaced = former.filter((company, i) => company !== current[i]);
      const moved = former.splice(former.indexOf(id), 1)[0];
      former.splice(current.indexOf(id), 0, moved);
      const row = peers.find(item => item.id === id);
      return [row[metric], current.indexOf(id) + 1, displaced.length,
        former.every((company, i) => company === current[i]),
        criteria.map(field => row[field])];
    });
  });
  assert.deepEqual(standaloneFinancialFixes, [
    ['4144162731220', 38, 5, true, ['265114070539', '86286567954', '4144162731220', '1422448558640']],
    ['1422448558640', 31, 2, true, ['265114070539', '86286567954', '4144162731220', '1422448558640']],
    ['240918366684', 13, 0, true, ['620633818552', '240918366684', '10651366092485', '3053228681808']],
  ]);
  for (const [year, query, display] of [
    [2013, '东莞证券股份有限公司', '东莞证券有限责任公司'],
    [2014, '东莞证券有限责任公司', '东莞证券股份有限公司'],
  ]) {
    await selectBrokerYear(rosterPage, String(year));
    await rosterPage.locator('#companySearch').fill(query);
    assert.equal(await rowNamed(display).count(), 1);
  }
  await selectBrokerYear(rosterPage, '2014');
  await rosterPage.locator('#companySearch').fill('恒泰长财证券有限责任公司');
  await rowNamed('恒泰长财证券有限责任公司').getByRole('button').click();
  await rosterPage.locator('#issuerDetail[open]').waitFor();
  const hengtaiChanges = detail.locator('.detail-important-changes');
  const hengtaiSwap = hengtaiChanges.locator('dt').filter({ hasText: /^2014$/ });
  assert.equal(await hengtaiSwap.count(), 1);
  assert.equal(await hengtaiSwap.evaluate(node => node.nextElementSibling.textContent),
    '完成与恒泰证券的业务及资产置换，转出证券经纪业务，承接投资银行业务。');
  assert.equal(await hengtaiChanges.getByText('恒泰证券完成全资收购。', { exact: true }).count(), 1);
  await clickDialogClose(detail.getByRole('button', { name: '关闭详情' }));
  await detail.waitFor({ state: 'hidden' });

  const correctedHistoricalFinancials = inspectBrokerData(dataModel => {
    const { rows } = dataModel;
    return [[2012, 'fy2013-sac-201404291714160', 'revenue'], [2013, 'issuer-3bd3dc60cc52da61f5fe5719', 'equity'],
      [2017, 'issuer-e7c5a0ff8f0ed401fd7a786d', 'equity'], [2018, 'csc-financial', 'equity'],
      [2018, 'issuer-dd871ed570854a0620536807', 'equity'], [2020, 'issuer-dd871ed570854a0620536807', 'assets'],
      [2021, 'issuer-b59df51f163c2f0899a7093b', 'equity'], [2021, 'issuer-56670b093303e7b0a0ca2b32', 'profit'],
      [2024, 'issuer-ffeb358ad5bd81dbfe6b9548', 'revenue'], [2025, 'issuer-258961784b6eef7c94a17028', 'profit'],
      [2025, 'issuer-f461ef95bae544d579ead76d', 'revenue']]
      .map(([year, id, metric]) => {
        const peers = rows.filter(row => row.year === year);
        const row = peers.find(item => item.id === id);
        return [row.name, row[metric], 1 + peers.filter(item => BigInt(item[metric]) > BigInt(row[metric])).length];
      });
  });
  assert.deepEqual(correctedHistoricalFinancials, [
    ['华龙证券有限责任公司', '60698485360', 60],
    ['齐鲁证券有限公司', '1158516854587', 18],
    ['华金证券股份有限公司', '390714914280', 87],
    ['中信建投证券股份有限公司', '4605485449960', 12],
    ['川财证券有限责任公司', '140542614827', 110],
    ['川财证券有限责任公司', '301408711216', 111],
    ['网信证券有限责任公司', '-413262837297', 139],
    ['上海东方证券资产管理有限公司', '143792323648', 30],
    ['申万宏源证券承销保荐有限责任公司', '21481928646', 126],
    ['东莞证券股份有限公司', '122705037709', 35],
    ['国新证券股份有限公司', '178397770087', 65],
  ]);
  // Independent rank matrix: give rapid History API updates a fresh document window.
  await rosterPage.goto(base + '/tools/broker_rank/');
  await rosterPage.locator('#companySearch').fill('');
  for (const [year, metric, name, position] of [
    [2006, 'assets', '宏源证券股份有限公司', '18'],
    [2007, 'assets', '中国国际金融有限公司', '14'],
    [2007, 'equity', '中国国际金融有限公司', '27'],
    [2012, 'revenue', '华龙证券有限责任公司', '60'],
    [2013, 'equity', '齐鲁证券有限公司', '18'],
    [2014, 'revenue', '齐鲁证券有限公司', '12'],
    [2014, 'profit', '浙江浙商证券资产管理有限公司', '87'],
    [2016, 'profit', '中泰证券股份有限公司', '13'],
    [2017, 'assets', '长城证券股份有限公司', '38'],
    [2017, 'equity', '长城证券股份有限公司', '31'],
    [2017, 'equity', '首创证券有限责任公司', '86'],
    [2017, 'equity', '华金证券股份有限公司', '87'],
    [2018, 'equity', '中信建投证券股份有限公司', '12'],
    [2018, 'equity', '川财证券有限责任公司', '110'],
    [2020, 'assets', '川财证券有限责任公司', '111'],
    [2024, 'revenue', '申万宏源证券承销保荐有限责任公司', '126'],
    [2025, 'profit', '上海证券有限责任公司', '34'],
    [2025, 'profit', '东莞证券股份有限公司', '35'],
    [2025, 'revenue', '国新证券股份有限公司', '65'],
  ]) {
    await selectBrokerYear(rosterPage, String(year));
    await rosterPage.locator('#metric').selectOption(metric);
    assert.equal(await rowNamed(name).locator('td').first().innerText(), position);
  }
  await rosterPage.locator('#metric').selectOption('revenue');
  for (const [year, search, name] of [
    [2018, '粤开证券股份有限公司', '联讯证券股份有限公司'],
    [2019, '联讯证券股份有限公司', '粤开证券股份有限公司'],
  ]) {
    await selectBrokerYear(rosterPage, String(year));
    await rosterPage.locator('#companySearch').fill(search);
    await rowNamed(name).getByRole('button').click();
    await rosterPage.locator('#issuerDetail[open]').waitFor();
    const changes = detail.locator('.detail-important-changes');
    const eventLabel = changes.locator('dt').filter({ hasText: /^2019-12-04$/ });
    assert.equal(await eventLabel.count(), 0);
    assert.equal(await detail.locator('.detail-profile-origin').innerText(), '前身为惠州证券公司。2009 年 11 月更名为联讯证券有限责任公司，2014 年完成股份制改造，同年在新三板挂牌。2019 年 12 月 4 日完成工商更名，改称粤开证券股份有限公司。2020 年，注册地由惠州迁至广州。');
    assert.equal(await changes.getByText('完成工商更名，由联讯证券更为粤开证券。', { exact: true }).count(), 0);
    await clickDialogClose(detail.getByRole('button', { name: '关闭详情' }));
    await detail.waitFor({ state: 'hidden' });
  }
  // A later company name must open the same legal entity in older annual rows.
  for (const [year, search, name, origin, events] of [
    [2007,"宏源证券股份有限公司","宏源证券股份有限公司","前身为 1993 年设立的新疆宏源信托投资股份有限公司，1994 年 2 月 2 日在深交所上市。2000 年改组为综合类证券公司，更名为宏源证券。2015 年 1 月被申银万国证券吸收合并。",[["2015-01-26","宏源证券股票终止上市；本次重组由申银万国换股吸收合并宏源证券。"]]],
    [2007,"申银万国证券股份有限公司","申银万国证券股份有限公司","1996 年 9 月 16 日由上海申银证券与上海万国证券合并设立。2015 年 1 月吸收合并宏源证券，证券业务由新设证券子公司承继。",[["2015-01-16","申银万国在与宏源证券的换股合并中更名为申万宏源集团。"]]],
    [2025,"长城证券股份有限公司","长城证券股份有限公司","1996 年在原深圳长城证券部与海南汇通旗下证券机构合并的基础上成立。2015 年 4 月改制为股份有限公司，2018 年 10 月在深交所上市。",[]],
    [2008,"广发证券股份有限公司","广发证券股份有限公司","证券业务始于 1991 年设立的广东发展银行证券业务部，后组建广东广发证券公司。1999 年获准成为国内首批综合类证券公司之一，2001 年原广发证券完成股份制改造。2010 年，已在深交所上市的延边公路吸收合并原广发证券，存续公司更为现名，原广发证券注销。2015 年在港交所上市。",[["2009-01-06","迁址"]]],
    [2025,"申万宏源证券有限公司","申万宏源证券有限公司","2015 年 1 月在上海新设。原申银万国与宏源证券的证券业务由申万宏源证券及其承销保荐、西部两家子公司分别承继。",[["2015-01","申银万国吸收合并宏源证券后更名为申万宏源集团。"]]],
    [2025,"招商证券股份有限公司","招商证券股份有限公司","前身为招商银行证券业务部，1993 年登记为企业法人。后称招银证券、国通证券，2001 年改制为股份有限公司，2002 年更为现名。2009 年在上交所上市，2016 年在港交所上市。",[]],
    [2025,"国信证券股份有限公司","国信证券股份有限公司","1994 年 6 月，深圳国投证券有限公司领取营业执照；1997 年更名为国信证券有限公司，2000 年更名为国信证券有限责任公司，2008 年改制为股份有限公司。2014 年在深交所上市。",[["2025-08-26","万和证券"]]],
    [2025,"华泰证券股份有限公司","华泰证券股份有限公司","前身江苏省证券公司于 1991 年开业。1998 年获准更名为江苏证券有限责任公司，1999 年更名为华泰证券有限责任公司，2007 年整体变更为股份有限公司。2010 年在上交所上市，2015 年在港交所上市。2019 年发行沪伦通首只全球存托凭证（GDR），在伦交所挂牌。",[]],
    [2025,"世纪证券有限责任公司","世纪证券有限责任公司","1990 年，前身江西省证券公司在南昌获批成立。2001 年 7 月，经证监会批准更名为世纪证券有限责任公司，注册地由南昌迁至深圳。",[]],
    [2025,"中国国际金融股份有限公司","中国国际金融股份有限公司","1995 年 7 月以中国国际金融有限公司的名称成立（国内首家中外合资投资银行）。2015 年 6 月整体变更为股份有限公司，同年在港交所上市，2020 年在上交所上市。",[["2017-03-21","完成股东变更登记，原中投证券（现中金财富）成为中金公司全资子公司。"]]],
    [2025,"国元证券股份有限公司","国元证券股份有限公司","原国元证券有限责任公司于 2001 年 10 月登记。2007 年，上市公司北京化二吸收合并原国元证券有限责任公司，存续公司更名为国元证券股份有限公司，同年 10 月在深交所复牌。",[]],
    [2025,"财通证券股份有限公司","财通证券股份有限公司","前身浙江财政证券公司成立于 1993 年。2003 年，以其为基础设立财通证券经纪有限责任公司；2009 年 3 月 17 日更名为财通证券有限责任公司，2013 年整体变更为股份有限公司。2017 年 10 月 24 日在上交所上市。",[]],
    [2014,"华林证券股份有限公司","华林证券有限责任公司","前身为1988年设立的江门证券。2003年更名为华林证券，2016年改制为股份公司。2019 年 1 月在深交所上市。",[["2014-04-14","注册地址由深圳迁至北京。"],["2015-08-13","注册地址由北京迁至拉萨。"]]],
    [2008,"方正证券股份有限公司","方正证券有限责任公司","前身浙江省证券公司于 1988 年获批设立，1994 年改制为浙江证券有限责任公司，2003 年更名为方正证券有限责任公司，2010 年 9 月整体变更为股份有限公司。2011 年 8 月 10 日在上交所上市。",[["2008","吸收合并泰阳证券。"],["2008-03","注册地由浙江杭州迁至湖南长沙"]]],
    [2008,"中泰证券股份有限公司","齐鲁证券有限公司","2001 年 5 月以山东省齐鲁证券经纪有限公司的名称成立，2004 年 12 月更名为齐鲁证券有限公司。2015 年 9 月整体改制并更名为中泰证券股份有限公司，2020 年 6 月在上交所上市。",[["2007","齐鲁证券承接天同证券经纪业务及相关资产。"]]],
    [2008,"中信建投证券股份有限公司","中信建投证券有限责任公司","2005 年 11 月 2 日由中信证券与中国建银共同出资设立，受让华夏证券的证券业务及相关资产。2016 年在港交所上市，2018 年在上交所上市。",[]],
    [2025,"兴业证券股份有限公司","兴业证券股份有限公司","沿革始于 1991 年设立的福建兴业银行证券业务部。1994 年改组设立福建兴业证券公司，1999 年获批与福建兴业银行脱钩，2000 年完成股份制改造并更为现名，2010 年在上交所上市。",[]],
  ]) {
    await selectBrokerYear(rosterPage, String(year));
    await rosterPage.locator('#companySearch').fill(search);
    await rowNamed(name).getByRole('button').click();
    await rosterPage.locator('#issuerDetail[open]').waitFor();
    assert.equal(await detail.locator('.detail-profile-origin').innerText(), origin);
    for (const [date, text] of events) {
      const statements = await detail.locator('.detail-important-changes dt').evaluateAll(
        (labels, expectedDate) => labels.filter(label => label.textContent === expectedDate)
          .map(label => label.nextElementSibling.textContent), date);
      assert.equal(statements.filter(value => value.includes(text)).length, 1, name + ': ' + date + ' ' + text);
    }
    await clickDialogClose(detail.getByRole('button', { name: '关闭详情' }));
    await detail.waitFor({ state: 'hidden' });
  }
  await rosterPage.locator('#companySearch').fill('');
  for (const [year, counts] of [
    [2006, /91 家参排、13 家仅供查阅/],
    [2014, /112 家参与排名、8 家未参与排名（含 1 家全年单体数据待核验）/],
    [2015, /统计年末 125 家，年报附表列名 124 家.*119 家参与排名、6 家未参与排名/],
  ]) {
    await selectBrokerYear(rosterPage, String(year));
    assert.match(await rosterPage.locator('#datasetNotes').innerText(), counts);
  }
  for (const [year, search, name, detailValues, note] of [
    [2006, '瑞银', '瑞银证券有限责任公司', ['—','—','15.85','14.90'], /未披露营收和净利润/],
    [2012, "上海光大证券资产管理有限公司", "上海光大证券资产管理有限公司", ["0.75","0.28","2.52","2.28"], /据公司 2012 年审计财务报表。公司于 2 月出资设立，4 月取得证券业务许可证/],
    [2012, "上海海通证券资产管理有限公司", "上海海通证券资产管理有限公司", ["0.27","0.10","10.22","10.10"], /2012 年 6 月成立，首年不足全年，不参与排名。详情列示经审计的公司财务数据/],
    [2013, "浙江浙商证券资产管理有限公司", "浙江浙商证券资产管理有限公司", ["0.89","0.17","5.63","5.17"], /2013 年 4 月成立，首年不足全年，不参与排名。详情列示经审计的公司财务数据/],
    [2014, "兴证证券资产管理有限公司", "兴证证券资产管理有限公司", ["1.68","0.69","7.35","6.39"], /采用公司 2014 年度经审计单体数据。首年报告期不足全年，不参与排名。/],
    [2014, "广发证券资产管理（广东）有限公司", "广发证券资产管理（广东）有限公司", ["3.63","1.90","7.80","6.97"], /采用公司 2014 年度经审计单体数据。首年报告期不足全年，不参与排名。/],
    [2014, "银河金汇证券资产管理有限公司", "银河金汇证券资产管理有限公司", ["1.24","0.09","5.49","5.09"], /2014 年 4 月 25 日成立，报告期不足全年，不参与排名。银河金汇经审计的首期财务数据/],
    [2019, '麦高', '网信证券有限责任公司', ['1.55','−12.92','26.11','−35.16'], /持续经营相关披露出具保留意见/],
    [2020, '安信证券资产管理', '安信证券资产管理有限公司', ['3.81','1.17','14.16','11.17'], /^2020 年：采用公司 2020 年度经审计单体数据。报告期为 1 月 16 日至 12 月 31 日，不参与排名。$/],
    [2020, '天风（上海）', '天风（上海）证券资产管理有限公司', ['0.36','0.13','5.43','5.13'], /新设，数据未覆盖全年经营/],
    [2018, '上海华信', '上海华信证券有限责任公司', ['—','—','—','—'], null],
  ]) {
    await selectBrokerYear(rosterPage, String(year));
    await rosterPage.locator('#companySearch').fill(search);
    const result = rowNamed(name);
    assert.equal(await result.locator('td').first().innerText(), '—');
    assert.deepEqual(await result.locator('td[data-metric]').allTextContents(), ['—','—','—','—']);
    await result.getByRole('button').click();
    await rosterPage.locator('#issuerDetail[open]').waitFor();
    const current = detail.locator('.detail-active-year');
    assert.deepEqual(await current.locator('td[data-detail-metric]').allTextContents(), detailValues);
    if (note) assert.match(await detail.locator('.detail-reference-notes').innerText(), note);
    await clickDialogClose(detail.getByRole('button', { name: '关闭详情' }));
  }
  await detail.waitFor({ state: 'hidden' });
  const rosterSearch = rosterPage.locator('#companySearch');
  await rosterSearch.fill('');
  assert.equal(await rosterSearch.inputValue(), '');
  await selectBrokerYear(rosterPage, '2023');
  const metricKeys = ['revenue','profit','assets','equity'];
  for (const [year, counts, guotai, haitong] of [
    ['2022', [128, 128, 127, 128], ['持平','↓ 2','持平','↓ 1'], ['持平','持平','—','持平']],
    ['2023', [125, 123, 129, 129], ['↓ 1','—','—','—'], ['↓ 2','↓ 2','持平','↓ 1']],
  ]) {
    await selectBrokerYear(rosterPage, year);
    for (const [i, metric] of metricKeys.entries()) {
      await rosterPage.locator('#metric').selectOption(metric);
      assert.equal((await resultRows.locator('.rank-delta').allTextContents()).filter(v => v !== '—').length, counts[i], year + ' ' + metric);
      assert.equal(await rowNamed('国泰君安证券股份有限公司').locator('.rank-delta').textContent(), guotai[i], year + ' 国泰君安 ' + metric);
      assert.equal(await rowNamed('海通证券股份有限公司').locator('.rank-delta').textContent(), haitong[i], year + ' 海通 ' + metric);
    }
  }
  const deltas = [
    ['民生证券股份有限公司', ['↑ 4','↑ 28','↓ 4','↑ 1']],
    ['东海证券股份有限公司', ['↓ 39','↓ 42','↓ 7','↓ 3']],
    ['中山证券有限责任公司', ['↑ 7','↑ 2','↓ 3','↓ 3']],
    ['华金证券股份有限公司', ['↓ 11','↓ 16','↓ 3','↓ 4']],
    ['大同证券有限责任公司', ['↓ 5','↑ 6','持平','↑ 3']],
    ['宏信证券有限责任公司', ['↑ 5','↑ 14','持平','持平']],
    ['中信证券股份有限公司', ['—','—','持平','持平']],
    ['北京高华证券有限责任公司', ['—','—','—','—']],
    ['麦高证券有限责任公司', ['↑ 11','—','↑ 7','持平']],
  ];
  for (const [i, metric] of metricKeys.entries()) {
    await rosterPage.locator('#metric').selectOption(metric);
    for (const [name, expected] of deltas) assert.equal(await rowNamed(name).locator('.rank-delta').textContent(), expected[i], name + ' ' + metric);
  }
  for (const [year, name, note, movedToOrigin] of [
    [2023, '北京高华证券有限责任公司', /证券经纪等业务迁至高盛高华.*独立法人/],
    [2023, '高盛（中国）证券有限责任公司', /承接北京高华迁移的证券经纪等业务/],
    [2023, '麦高证券有限责任公司', /一次性收益，2023 年净利润名次不与上年比较/],
    [2006, '天风证券经纪有限责任公司', /2006 年 11 月更名为天风证券经纪有限责任公司/, true],
    [2009, '财通证券有限责任公司', /2009 年 3 月 17 日更名为财通证券有限责任公司/, true],
    [2007, '长江证券承销保荐有限公司', /原名长江巴黎百富勤证券有限责任公司；2007 年 2 月 15 日更为现名/, true],
  ]) {
    await selectBrokerYear(rosterPage, String(year));
    await rosterPage.locator('#companySearch').fill(name);
    await rowNamed(name).getByRole('button').click();
    await rosterPage.locator('#issuerDetail[open]').waitFor();
    const important = detail.locator('.detail-important-changes');
    if (movedToOrigin) {
      assert.equal(await detail.locator('.detail-company-history').getByText(note).count(), 1);
      assert.equal(await important.getByText(note).count(), 0);
    } else assert.equal(await important.getByText(note).count(), 1);
    if (name === '北京高华证券有限责任公司') {
      assert.equal(await important.getByText(/名次不与上年比较/).count(), 0);
      assert.equal(await detail.locator('.detail-reference-notes').getByText(/因证券经纪等业务迁出，2023 年名次不与上年比较/).count(), 1);
    }
    await clickDialogClose(detail.getByRole('button', { name: '关闭详情' }));
  }
  const expectedShortRoster = [
    [2021, '星展证券（中国）有限公司', '2021-01-14'],
    [2023, '渣打证券（中国）有限公司', '2023-05-05'],
    [2023, '万联证券资产管理（广东）有限公司', '2023-02-01'],
    [2023, '中信证券资产管理有限公司', '2023-03-01'],
    [2024, '法巴证券（中国）有限公司', '2024-07-16'],
    [2024, '华福证券资产管理有限公司', '2024-03 至 2024-12'],
  ];
  const setBrokerView = async (year, q = '', region = '') => {
    await selectBrokerYear(rosterPage, String(year));
    await selectBrokerArea(rosterPage, region);
    await rosterPage.locator('#companySearch').fill(q);
  };
  const getBrokerCounts = async () => {
    const values = await ranks(); // Empty-state colspan is not a company row.
    return [values.filter(v => /^\d+$/.test(v)).length,
      values.filter(v => v === '—').length];
  };
  for (const [year, ranked, lookup] of [
    [2020, 131, 7], [2021, 139, 1], [2022, 140, 0], [2023, 143, 3], [2024, 147, 3], [2025, 149, 2]
  ]) {
    await setBrokerView(year);
    for (const metric of ['revenue', 'profit', 'assets', 'equity']) {
      await rosterPage.locator('#metric').selectOption(metric);
      assert.deepEqual(await getBrokerCounts(), [ranked, lookup]);
      await rosterPage.locator('button[data-sort="' + metric + '"]').click();
      const sorted = await ranks();
      assert.ok(sorted.slice(ranked).every(text => text === '—'), year + ' ' + metric);
    }
  }
  for (const [year, region, q, counts] of [
    [2021, '上海', '', [30, 1]], [2023, '北京', '', [18, 2]],
    [2023, '广州', '', [4, 1]], [2023, '珠海', '', [1, 0]], [2023, '东莞', '', [1, 0]],
    [2023, '北京', '渣打', [0, 1]], [2023, '广州', '渣打', [0, 0]],
    [2024, '上海', '', [32, 2]], [2024, '福建', '', [5, 1]]
  ]) {
    await setBrokerView(year, q, region);
    assert.deepEqual(await getBrokerCounts(), counts, year + ' ' + region + ' ' + q);
    assert.match(await rosterPage.locator('#resultStatus').innerText(), new RegExp('找到 ' + counts[0] + ' 家有排名'));
  }
  await setBrokerView(2020);
  assert.doesNotMatch(await rosterPage.locator('#resultStatus').innerText(), /7 家仅供查阅/);
  await setBrokerView(2024, '', '@asc');
  assert.doesNotMatch(await rosterPage.locator('#resultStatus').innerText(), /找到/);
  for (const [year, name, period] of expectedShortRoster) {
    await setBrokerView(year, name);
    if (year === 2021) {
      const notes = await rosterPage.locator('#datasetNotes').innerText();
      assert.match(notes, /本年度不提供较上年名次变化。/);
      assert.match(notes, /本表收录 140 家，其中 139 家参与排名。星展证券首期财报不足全年，仅供查阅。/);
      assert.doesNotMatch(notes, /共同可比|仅显示到省级/);
      assert.equal(await rosterPage.locator('#deltaHeader').getAttribute('title'), '本年度不提供较上年名次变化');
    }
    const match = rowNamed(name);
    assert.equal(await match.count(), 1);
    assert.deepEqual(await match.locator('td[data-metric]').allTextContents(), ['—','—','—','—']);
    assert.equal(await match.locator('.rank-delta').innerText(), '—');
    assert.equal(await rosterPage.locator('#referenceRows .detail-reference-link').count(), 0);
    assert.match(await rosterPage.locator('#resultStatus').innerText(), /找到 0 家有排名 · 1 家仅供查阅/);
    await match.getByRole('button').click();
    await rosterPage.locator('#issuerDetail[open]').waitFor();
    assert.ok((await detail.locator('.detail-reference-notes').innerText()).includes(period));
    const shownAmounts = await detail.locator('.detail-active-year td[data-detail-metric]').allTextContents();
    assert.equal(shownAmounts.length, 4);
    assert.ok(shownAmounts.every(x => x !== '—' && x.trim()));
    await clickDialogClose(detail.getByRole('button', { name: '关闭详情' }));
  }
  await setBrokerView(2005, '中信证券股份有限公司', '深圳');
  assert.equal(await rowNamed('中信证券股份有限公司').count(), 1);
  for (const [year, query, name, expect, exclude] of [
    [2005, '中信证券股份有限公司', '中信证券股份有限公司', /2000 年获批将注册地由北京迁至深圳/, null],
    [2024, '国盛证券有限责任公司', '国盛证券有限责任公司', /被国盛金控吸收合并后，完成注销登记/, /广东佛山迁至江西南昌/],
    [2025, '广州证券', '中信证券华南股份有限公司', /中信证券完成对广州证券的股权交割，广州证券同日更名为中信证券华南/, null],
    [2005, '长江证券有限责任公司', '长江证券有限责任公司', /2005 年：取自公司 2006 年度审计报告的 2005 年单体报表比较数。/, null],
    [2005, '天元', '天元证券经纪有限责任公司', /证监会批准江海证券吸收合并天元证券经纪/, /更名为九州|更名为天源/],
    [2005, '天源', '三江源证券经纪有限公司', /更名为九州证券有限公司/, /批准吸收合并天元/],
    [2006, '江海证券', '江海证券经纪有限责任公司', /获证监会批准吸收合并天元证券经纪/, /曾用名：天元/],
    [2005, '中国银河', '中国银河证券有限责任公司', /后更名为中国银河投资管理有限公司/, /2007 年 1 月 26 日新设/],
    [2007, '中国银河', '中国银河证券股份有限公司', /2007 年 1 月 26 日新设/, /后更名为中国银河投资管理有限公司/],
    [2014, '中信证券（浙江）', '中信证券（浙江）有限责任公司', /2014 年分立新设金通证券/, null],
    [2015, '金通证券', '金通证券有限责任公司', /2014 年 8 月 27 日由中信证券（浙江）分立设立/, /2015 年 9 月并入/],
    [2024, '长城证券资产管理', '长城证券资产管理有限公司', /2025 年 4 月正式开展资产管理业务/, null],
    [2011, '信达证券', '信达证券股份有限公司', /2012 年报追溯更正 2011 年部分收入及商誉/, /第 47 名/],
    [2025, '万和证券', '万和证券股份有限公司', /2024 年数据采用当年单体原报，与 2025 年报列示的比较数不同。/, /前期差错/],
    [2025, '中天国富', '中天国富证券有限公司', /公开文件未附编制基础说明/, null]
  ]) {
    await setBrokerView(year, query);
    await rowNamed(name).getByRole('button').click();
    await rosterPage.locator('#issuerDetail[open]').waitFor();
    const msg = await detail.innerText();
    assert.match(msg, expect);
    if (exclude) assert.doesNotMatch(msg, exclude);
    if (name === '中信证券华南股份有限公司') {
      const dates = await detail.locator('.detail-important-changes dt').allTextContents();
      assert.equal(dates.filter(date => date === '2020-01-10').length, 1);
    }
    await clickDialogClose(detail.getByRole('button', { name: '关闭详情' }));
  }
  await setBrokerView(2014, '齐鲁证券（上海）资产管理');
  const qiluPartial = rowNamed('齐鲁证券（上海）资产管理有限公司');
  assert.deepEqual(await qiluPartial.locator('td[data-metric]').allTextContents(), ['—', '—', '—', '—']);
  assert.equal(await qiluPartial.locator('.rank-value').innerText(), '—');
  await qiluPartial.getByRole('button').click();
  await rosterPage.locator('#issuerDetail[open]').waitFor();
  assert.match(await detail.locator('.detail-reference-notes').innerText(), /采用公司 2014 年度经审计单体数据。首年报告期不足全年，不参与排名。/);
  assert.deepEqual(await detail.locator('.detail-active-year td[data-detail-metric]').allTextContents(), ['0.39', '0.0016', '1.41', '1.00']);
  await clickDialogClose(detail.getByRole('button', { name: '关闭详情' }));

  await setBrokerView(2025, '国盛证券股份有限公司');
  await rowNamed('国盛证券股份有限公司').getByRole('button').click();
  await rosterPage.locator('#issuerDetail[open]').waitFor();
  assert.match(await detail.innerText(), /2023 年，原国盛金控注册地由广东佛山迁至江西南昌/);
  const guoshengController = detail.locator('.detail-important-changes');
  assert.equal(await guoshengController.getByText('2025-12-31', { exact: true }).count(), 1);
  assert.match(await guoshengController.innerText(), /实际控制人由江西省交通运输厅变更为江西省国资委/);
  await clickDialogClose(detail.getByRole('button', { name: '关闭详情' }));

  await setBrokerView(2025, '国泰海通证券资产管理');
  await rowNamed('上海国泰海通证券资产管理有限公司').getByRole('button').click();
  await rosterPage.locator('#issuerDetail[open]').waitFor();
  const dates = await detail.locator('.detail-important-changes dt').allTextContents();
  assert.equal(dates.filter(x => x === '2025-07-25').length, 1);
  assert.equal(dates.filter(x => x === '2026-04-30').length, 1);
  await clickDialogClose(detail.getByRole('button', { name: '关闭详情' }));
  await rosterPage.close();
} catch (error) {
  await browser.close();
  throw error;
}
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
  assert.equal(await ownershipPage.locator('[id="rankData"]').count(), 1);

  // Archived company details retain original issuer boundaries and same-year ownership.
  function detailSections(detail) {
    return detail.locator('#issuerRows > section').evaluateAll(sections => sections.map(section =>
      section.querySelector('h3, caption')?.textContent.split(' · ')[0]));
  }
  const archivedProfileCases = [
    ['2006', '国元证券有限责任公司', /2001 年成立/, /由北京化二吸收合并/],
    ['2005', '中国科技证券有限责任公司', /2002 年获准筹建/, /部分证券经纪业务由安信证券受让/],
    ['2008', '上海远东证券有限公司', null, /2008 年获准由新时代证券吸收合并；2009 年完成相关工商变更/],
  ];
  for (const [year, company, origin, event] of archivedProfileCases) {
    await selectBrokerYear(ownershipPage, year);
    await ownershipPage.locator('#companySearch').fill(company);
    await ownershipPage.getByRole('button', { name: company, exact: true }).click();
    await ownershipPage.locator('#issuerDetail[open]').waitFor();
    const detail = ownershipPage.locator('#issuerDetail');
    if (origin) assert.match(await detail.locator('.detail-profile-origin').innerText(), origin);
    else assert.equal(await detail.locator('.detail-profile-origin').count(), 0);
    assert.equal(await detail.locator('.detail-important-changes dd').filter({ hasText: event }).count(), 1);
    if (year === '2006') {
      assert.deepEqual(await detailSections(detail), ['公司信息', '成立与沿革', '重要变更', '历年财务']);
      assert.equal(await detail.locator('.detail-financials .detail-metric-picker').isVisible(), false);
    }
    if (year === '2008') assert.deepEqual(await detailSections(detail), ['公司信息', '重要变更', '历年财务']);
    if (year === '2008') {
      const scope = await detail.locator('.detail-reference-notes').innerText();
      assert.match(scope, /2007 年：.*2007 年比较数据，经立信审计。原披露精确至 100 元/);
      assert.match(scope, /2008 年：.*单列数据，经立信审计。原披露精确至 100 元/);
    }
    await clickDialogClose(detail.getByRole('button', { name: '关闭详情' }));
  }
  await ownershipPage.setViewportSize({ width: 390, height: 844 });
  await selectBrokerYear(ownershipPage, '2006');
  await ownershipPage.locator('#companySearch').fill('国元证券有限责任公司');
  const profileOpener = ownershipPage.getByRole('button', { name: '国元证券有限责任公司', exact: true });
  await profileOpener.click();
  const mobileProfile = ownershipPage.locator('#issuerDetail[open]');
  await mobileProfile.waitFor();
  assert.deepEqual(await detailSections(mobileProfile), ['公司信息', '成立与沿革', '重要变更', '历年财务']);
  const financials = mobileProfile.locator('.detail-financials');
  assert.equal(await mobileProfile.getByRole('combobox', { name: '详情年度' }).inputValue(), '2006');
  assert.equal(await mobileProfile.locator('.detail-overview .detail-selected-alias').count(), 0);
  assert.equal(await mobileProfile.evaluate(dialog => dialog.scrollWidth <= dialog.clientWidth + 1), true, 'long detail content should wrap without horizontal dialog scrolling');
  await financials.getByLabel('查看指标').selectOption('assets');
  assert.equal(await financials.locator('.detail-table-wrap').getAttribute('data-mobile-metric'), 'assets');
  await financials.getByRole('button', { name: '财务年度' }).click();
  assert.equal(await financials.getByRole('columnheader', { name: '财务年度' }).getAttribute('aria-sort'), 'ascending');
  await clickDialogClose(mobileProfile.getByRole('button', { name: '关闭详情' }));
  assert.equal(await profileOpener.evaluate(button => document.activeElement === button), true);
  await ownershipPage.setViewportSize({ width: 1280, height: 720 });
  await selectBrokerYear(ownershipPage, '2025');
  await ownershipPage.locator('#companySearch').fill('中天国富');
  const zhongtianRef = ownershipPage.locator('tr').filter({
    has: ownershipPage.getByRole('button', { name: '中天国富证券有限公司', exact: true }),
  });
  assert.equal(await zhongtianRef.locator('td').first().innerText(), '—');
  await zhongtianRef.getByRole('button').click();
  await ownershipPage.locator('#issuerDetail[open]').waitFor();
  const zhongtianDetail = ownershipPage.locator('#issuerDetail');
  assert.match(await zhongtianDetail.innerText(), /中天金融集团/);
  assert.match(await zhongtianDetail.innerText(), /2025-12-31/);
  assert.doesNotMatch(await zhongtianDetail.innerText(), /实际控制人|94\.92%/);
  await clickDialogClose(zhongtianDetail.getByRole('button', { name: '关闭详情' }));
  await ownershipPage.locator('#companySearch').fill('');
  const incompleteOwners = inspectBrokerData(dataModel => {
    const model = dataModel;
    return model.rows.filter(r => r.year === 2025 && !model.profilesById[r.id]?.ownership?.group).map(r => r.name);
  });
  assert.deepEqual(incompleteOwners, []);
  for (const [company, owner, control] of [
    ['华泰证券股份有限公司', '江苏国信集团', '江苏省国资委'],
    ['中银国际证券股份有限公司', '中银国际控股', null],
    ['招商证券资产管理有限公司', '招商证券', null],
    ['天府证券有限责任公司', '四川天府信托', '蜀道投资集团'],
    ['申万宏源西部证券有限公司', '申万宏源证券', null],
    ['德邦证券股份有限公司', '亚东兴业', '山东财金'],
  ]) {
    await ownershipPage.locator('#companySearch').fill(company);
    await ownershipPage.getByRole('button', { name: company, exact: true }).click();
    await ownershipPage.locator('#issuerDetail[open]').waitFor();
    const dialog = ownershipPage.locator('#issuerDetail');
    assert.ok((await dialog.innerText()).includes(owner));
    assert.ok((await dialog.innerText()).includes('股权数据截至 2025-12-31'));
    const controllerLabel = dialog.locator('dt').filter({ hasText: /^实际控制人$/ });
    if (control) assert.ok((await dialog.locator('.detail-company-profile').innerText()).includes(control));
    else assert.equal(await controllerLabel.count(), 0);
    await clickDialogClose(dialog.getByRole('button', { name: '关闭详情' }));
    await dialog.waitFor({ state: 'hidden' });
  }
  // Historical ownership is limited to the row's issuer and selected financial year.
  const ownershipCoverage = inspectBrokerData(dataModel => {
    const model = dataModel;
    const allowed = ['控股股东','主要股东','控股股东及实际控制人','全资股东','控股股东兼实际控制人'];
    return [2005, 2006, 2007, 2008, 2009, 2010, 2011, 2012, 2013, 2014, 2015, 2016, 2017, 2018, 2019, 2020, 2021, 2022, 2023, 2024].map(year => {
      const ranked = model.rows.filter(r => r.year === year);
      const identities = new Set(ranked.map(r => r.id));
      const missing = ranked.filter(({ id }) => {
        const p = model.profilesById[id];
        const o = p?.ownershipByYear?.[year] ?? p?.ownership;
        return o?.asOf !== year + '-12-31' || !(allowed.includes(o.role) || ((year === 2010 || year === 2011) && id === 'issuer-a4caabf5ce74669f4dc7acaa' && o.role === '母公司')) || !o.group?.trim();
      });
      return { year, total: ranked.length, unique: identities.size, covered: ranked.length - missing.length,
        missing: missing.map(r => r.name) };
    });
  });
  assert.deepEqual(ownershipCoverage, [
    { year: 2005, total: 82, unique: 82, covered: 80, missing: ["金通证券股份有限公司","大通证券股份有限公司"] },
    { year: 2006, total: 91, unique: 91, covered: 90, missing: ["大同证券经纪有限责任公司"] },
    { year: 2007, total: 97, unique: 97, covered: 95, missing: ["大同证券经纪有限责任公司","上海远东证券有限公司"] },
    { year: 2008, total: 105, unique: 105, covered: 103, missing: ["大同证券经纪有限责任公司","上海远东证券有限公司"] },
    { year: 2009, total: 105, unique: 105, covered: 104, missing: ["大同证券经纪有限责任公司"] },
    { year: 2010, total: 106, unique: 106, covered: 105, missing: ["大同证券经纪有限责任公司"] },
    { year: 2011, total: 108, unique: 108, covered: 108, missing: [] },
    { year: 2012, total: 110, unique: 110, covered: 110, missing: [] },
    { year: 2013, total: 113, unique: 113, covered: 113, missing: [] },
    { year: 2014, total: 112, unique: 112, covered: 112, missing: [] },
    { year: 2015, total: 119, unique: 119, covered: 119, missing: [] },
    { year: 2016, total: 125, unique: 125, covered: 125, missing: [] },
    { year: 2017, total: 127, unique: 127, covered: 127, missing: [] },
    { year: 2018, total: 130, unique: 130, covered: 130, missing: [] },
    { year: 2019, total: 129, unique: 129, covered: 129, missing: [] },
    { year: 2020, total: 131, unique: 131, covered: 131, missing: [] },
    { year: 2021, total: 139, unique: 139, covered: 139, missing: [] },
    { year: 2022, total: 140, unique: 140, covered: 140, missing: [] },
    { year: 2023, total: 143, unique: 143, covered: 143, missing: [] },
    { year: 2024, total: 147, unique: 147, covered: 147, missing: [] },
  ]);
  assert.deepEqual(inspectBrokerData(dataModel => {
    const model = dataModel;
    const ids = [2021, 2022].map(year =>
      model.rows.find(row => row.year === year && row.name === '网信证券有限责任公司').id);
    const linked = model.detailHistoryGroups.some(group => ids.every(id => group.includes(id)));
    const groups = ids.map((id, index) => model.profilesById[id].ownershipByYear[2021 + index].group);
    return { ids, linked, groups };
  }), {
    ids: ['issuer-b59df51f163c2f0899a7093b', 'issuer-30db92b3409bb29b4930104b'],
    linked: true,
    groups: ['联合创业集团', '指南针']
  });
  const limits2019 = inspectBrokerData(dataModel => {
    const model = dataModel;
    return ['issuer-0428b57ace6fd9086e72f9e3', 'issuer-6f0d0df4d24d7f4fd564f1c4',
      'issuer-a9926e6c345372b000b4edf4', 'issuer-e47045998edac93d49fc2132'].map(id =>
        model.profilesById[id].ownershipByYear[2019]);
  });
  assert.deepEqual(limits2019.map(p => [p.role, p.group, p.controller]), [
    ['控股股东', '国泰君安证券', undefined],
    ['控股股东', '河南投资集团', undefined],
    ['控股股东', '中国华融资产管理', undefined],
    ['控股股东', '中泰证券', undefined],
  ]);
  assert.deepEqual(inspectBrokerData(dataModel => {
    const model = dataModel;
    return [2015, 2016].map(year => {
      const { id } = model.rows.find(row => row.year === year && row.name === '瑞信方正证券有限责任公司');
      const owner = model.profilesById[id].ownershipByYear[year];
      return [id, owner.role, owner.group, owner.controller];
    });
  }), [
    ['issuer-9cc21fd50ebb5d595e796508', '主要股东', '方正证券、瑞士信贷', undefined],
    ['fy2018-csrc-076', '控股股东', '方正证券', undefined]
  ]);
  const aeronautical2008 = inspectBrokerData(dataModel => {
    const peers = dataModel.rows.filter(r => r.year === 2008);
    const issuer = peers.find(r => r.id === 'issuer-b94ef16262c56748be2ba75a');
    const metrics = ['revenue', 'profit', 'assets', 'equity'];
    return {
      name: issuer.name,
      values: metrics.map(key => issuer[key]),
      ranks: metrics.map(key => 1 + peers.filter(row => BigInt(row[key]) > BigInt(issuer[key])).length)
    };
  });
  assert.deepEqual(aeronautical2008, {
    name: '航空证券有限责任公司',
    values: ['12696853068', '-1323677447', '162756117114', '38695711087'],
    ranks: [84, 97, 87, 90]
  });
  const debangNetAssets2008 = inspectBrokerData(dataModel => {
    const ranked = dataModel.rows.filter(r => r.year === 2008)
      .sort((a, b) => b.equity - a.equity);
    return ranked[54];
  });
  assert.equal(debangNetAssets2008.id, 'issuer-1b90ac021571366aed53a83f');
  assert.equal(debangNetAssets2008.equity, '166323246014');
  const zheshang2008 = inspectBrokerData(dataModel => {
    const ranked = dataModel.rows.filter(r => r.year === 2008)
      .sort((a, b) => b.revenue - a.revenue);
    return ranked[41];
  });
  assert.equal(zheshang2008.id, 'issuer-a776592df20da30e76d4267f');
  assert.equal(zheshang2008.revenue, '76364233831');
  for (const [year, company, owner, control, excluded, role] of [
    [2013, '中信证券股份有限公司', '中信股份〔中信集团旗下〕、中国人寿保险', null, null, '主要股东'],
    [2014, '中信证券股份有限公司', '中信有限、中国人寿保险', null, null, '主要股东'],
    [2013, '上海证券有限责任公司', '上海国际集团', null, null, '控股股东'],
    [2014, '上海证券有限责任公司', '国泰君安证券', null, null, '控股股东'],
    [2013, '西藏同信证券股份有限公司', '郑州宇通集团', null, null, '控股股东'],
    [2014, '西藏同信证券股份有限公司', '郑州宇通集团', null, null, '控股股东'],
    [2013, '中国民族证券有限责任公司', '北京政泉控股', null, null, '控股股东'],
    [2014, '国泰君安证券股份有限公司', '上海国有资产经营有限公司（上海国际集团全资子公司）、上海国际集团、深圳市投资控股', null, null, '主要股东'],
    [2015, '中信证券股份有限公司', '中信有限', null, '中信股份', '主要股东'],
    [2016, '中信证券股份有限公司', '中信有限', null, '中信股份', '主要股东'],
    [2010, '中国建银投资证券有限责任公司', '中国建银投资', null, '中央汇金', '全资股东'],
    [2011, '中国中投证券有限责任公司', '中央汇金', null, '中国建银投资', '全资股东'],
    [2012, '中国中投证券有限责任公司', '中央汇金', null, '中国建银投资', '全资股东'],
    [2013, '中国中投证券有限责任公司', '中央汇金', null, '中国建银投资', '全资股东'],
    [2015, '中国中投证券有限责任公司', '中央汇金', null, null, '全资股东'],
    [2016, '中国中投证券有限责任公司', '中央汇金', null, null, '全资股东'],
    [2017, '中国中投证券有限责任公司', '中金公司', null, null, '全资股东'],
    [2015, '平安证券有限责任公司', '平安信托', null, null, '控股股东'],
    [2016, '平安证券股份有限公司', '平安信托', null, null, '控股股东'],
    [2015, '瑞信方正证券有限责任公司', '方正证券、瑞士信贷', null, null, '主要股东'],
    [2016, '瑞信方正证券有限责任公司', '方正证券', null, null, '控股股东'],
    [2016, '海际证券有限责任公司', '贵阳金融控股', null, null, '控股股东'],
    [2017, '中信证券股份有限公司', '中信有限', null, '中信金控', '主要股东'],
    [2018, '中信证券股份有限公司', '中信有限', null, '中信股份', '主要股东'],
    [2017, '申港证券股份有限公司', '茂宸集团控股有限公司、民众证券有限公司', null, null, '主要股东'],
    [2017, '中天国富证券有限公司', '贵阳金融控股有限公司', null, null, '控股股东'],
    [2018, '中天国富证券有限公司', '中天金融集团', null, null, '控股股东'],
    [2018, '招商证券股份有限公司', '深圳市招融投资控股有限公司', '招商局集团', '深圳市招商投资控股有限公司', '控股股东'],
    [2020, '招商证券股份有限公司', '深圳市招融投资控股有限公司', '招商局集团', '深圳市招商投资控股有限公司', '控股股东'],
    [2019, '中信证券股份有限公司', '中信有限', null, '中信金控', '主要股东'],
    [2020, '中信证券股份有限公司', '中信有限', null, '中信金控', '主要股东'],
    [2019, '中原证券股份有限公司', '河南投资集团', null, '河南省财政厅', '控股股东'],
    [2020, '中原证券股份有限公司', '河南投资集团', '河南省财政厅', null, '控股股东'],
    [2019, '国都证券股份有限公司', '中诚信托', null, '浙商证券', '主要股东'],
    [2020, '平安证券股份有限公司', '平安信托', null, null, '控股股东'],
    [2020, '上海证券有限责任公司', '国泰君安证券', '上海市国资委', '百联集团', '控股股东'],
    [2021, '上海证券有限责任公司', '百联集团', null, '国泰君安证券', '控股股东'],
    [2019, '高盛高华证券有限责任公司', '北京高华证券', null, '高盛集团', '控股股东'],
    [2020, '高盛高华证券有限责任公司', '高盛集团有限公司', null, '北京高华证券', '控股股东'],
    [2019, '摩根士丹利华鑫证券有限责任公司', '华鑫证券', null, null, '控股股东'],
    [2020, '摩根士丹利华鑫证券有限责任公司', '摩根士丹利', null, null, '控股股东'],
    [2021, '中信证券股份有限公司', '中信有限', null, '中信金控', '主要股东'],
    [2022, '中信证券股份有限公司', '中信有限', null, '中信金控', '主要股东'],
    [2021, '招商证券股份有限公司', '深圳市招融投资控股', '招商局集团', '招商局金融控股', '控股股东'],
    [2022, '招商证券股份有限公司', '招商局金融控股', '招商局集团', '深圳市招融投资控股', '控股股东'],
    [2021, '方正证券股份有限公司', '北大方正集团', '北京大学', '新方正集团', '控股股东'],
    [2022, '方正证券股份有限公司', '新方正集团（中国平安间接控股）', null, '北大方正集团', '控股股东'],
    [2023, '方正证券股份有限公司', '新方正集团（中国平安间接控股）', null, '北大方正集团', '控股股东'],
    [2021, '九州证券股份有限公司', '同创九鼎集团', null, '武汉开发投资', '控股股东'],
    [2022, '九州证券股份有限公司', '同创九鼎投资管理集团股份有限公司', null, '武汉开发投资', '控股股东'],
    [2021, '网信证券有限责任公司', '联合创业集团', null, '指南针', '控股股东'],
    [2022, '网信证券有限责任公司', '指南针', null, '联合创业集团', '全资股东'],
    [2024, '中信证券股份有限公司', '越秀资本系', null, '19.84%'],
    [2025, '中信证券股份有限公司', '中信金控（19.84%）〔中信集团旗下〕、越秀资本系', null, '6.1%'],
    [2024, '华泰证券股份有限公司', '江苏国信集团、江苏交通控股', '江苏省国资委'],
    [2024, '国泰君安证券股份有限公司', '上海国有资产经营有限公司', '上海国际集团'],
    [2024, '长江证券股份有限公司', '新理益集团、湖北能源、三峡资本', null, '长江产业投资集团'],
    [2025, '长江证券股份有限公司', '长江产业投资集团、新理益集团', null, '湖北能源'],
    [2024, '财通证券股份有限公司', '浙江省金融控股有限公司', '浙江省财政厅', '浙江省创新投资集团'],
    [2025, '财通证券股份有限公司', '浙江省创新投资集团', '浙江省财政厅', '浙江省金融控股有限公司'],
    [2023, '中信证券股份有限公司', '中信金控〔中信集团旗下〕、越秀资本系', null, '19.84%'],
    [2023, '中国银河证券股份有限公司', '中国银河金融控股', '中央汇金'],
    [2023, '中国国际金融股份有限公司', '中央汇金', null, null, '控股股东'],
    [2024, '中国国际金融股份有限公司', '中央汇金', null, null, '控股股东及实际控制人'],
    [2023, '平安证券股份有限公司', '平安信托', '中国平安'],
    [2024, '东兴证券股份有限公司', '中国东方资产', '财政部', '中央汇金'],
    [2025, '东兴证券股份有限公司', '中国东方资产', '中央汇金', '财政部'],
    [2023, '民生证券股份有限公司', '无锡国联集团', null, '国联证券', '主要股东'],
    [2024, '华福证券有限责任公司', '福建省金融投资公司', '福建省人民政府'],
    [2023, '国海证券股份有限公司', '最终控制方：广西壮族自治区国资委', null, null, '控股股东及实际控制人'],
    [2024, '信达证券股份有限公司', '中国信达', '财政部', '中央汇金'],
    [2025, '信达证券股份有限公司', '中国信达', '中央汇金', '财政部'],
    [2023, '万联证券股份有限公司', '广州金控', '广州市财政局', null, '控股股东'],
    [2023, '五矿证券有限公司', '五矿资本控股', null, null, '控股股东'],
    [2024, '国新证券股份有限公司', '国新资本', '中国国新', null, '控股股东'],
    [2024, '华宝证券股份有限公司', '中国宝武旗下', '国务院国资委', null, '控股股东'],
    [2024, '太平洋证券股份有限公司', '北京嘉裕投资', null, null, '主要股东'],
    [2024, '第一创业证券股份有限公司', '北京国管、北京京国瑞基金、首农食品集团', null, null, '主要股东'],
    [2024, '国都证券股份有限公司', '浙商证券', null, '浙江省交通投资集团', '主要股东'],
    [2025, '国都证券股份有限公司', '浙商证券', '浙江省交通投资集团', null, '控股股东'],
    [2023, '申港证券股份有限公司', '茂宸集团控股、裕承环球市场、上海长甲投资、中诚信投资集团', null, null, '主要股东'],
    [2023, '高盛（中国）证券有限责任公司', '高盛集团有限公司', null, '北京高望', '全资股东'],
    [2023, '北京高华证券有限责任公司', '北京厚丰、北京高望、北京德尚', null, '高盛集团有限公司', '主要股东'],
    [2023, '德邦证券股份有限公司', '上海兴业投资发展', '郭广昌', '山东财金', '控股股东'],
    [2024, '德邦证券股份有限公司', '山东财金', '山东财金', '郭广昌', '主要股东'],
    [2023, '联储证券股份有限公司', '青岛全球财富中心开发建设', null, '青岛金家岭', '主要股东'],
    [2024, '联储证券股份有限公司', '青岛金家岭', null, '青岛全球财富中心开发建设', '主要股东'],
    [2023, '银泰证券有限责任公司', '国银金融租赁', null, '绵阳久盛', '控股股东'],
    [2024, '银泰证券有限责任公司', '绵阳久盛', null, '国银金融租赁', '控股股东'],
    [2024, '宏信证券有限责任公司', '四川信托', null, '蜀道', '控股股东'],
    [2023, '瑞银证券有限责任公司', '瑞士银行有限公司', '瑞银集团（UBS Group AG）', null, '控股股东'],
    [2024, '瑞银证券有限责任公司', '瑞士银行有限公司', '瑞银集团（UBS Group AG）', null, '控股股东'],
    [2025, '瑞银证券有限责任公司', '瑞士银行（UBS AG）', null, '北京市国有资产经营', '全资股东'],
    [2024, '国开证券股份有限公司', '国家开发银行', null, null, '控股股东及实际控制人'],
    [2024, '高盛（中国）证券有限责任公司', '高盛集团有限公司', null, '高盛（亚洲）'],
    [2024, '上海国泰君安证券资产管理有限公司', '国泰君安证券', null, '国泰海通证券'],
    [2023, '天风证券股份有限公司', '湖北宏泰集团', '湖北省财政厅'],
    [2023, '信达证券股份有限公司', '中国信达资产管理', '财政部', '中央汇金'],
    [2024, '东莞证券股份有限公司', '锦龙股份、东莞控股、东莞金控集团、东莞金控资本', '东莞市国资委', '75.40%'],
    [2025, '东莞证券股份有限公司', '东莞市投控集团、东莞控股、锦龙股份、东莞市投控资本', '东莞市国资委', '75.40%', '主要股东'],
    [2024, '东北证券股份有限公司', '亚泰集团、吉林省信托', null, '30.81%', '主要股东'],
    [2024, '民生证券股份有限公司', '国联证券', '无锡国联集团', '国联民生证券'],
    [2025, '民生证券股份有限公司', '国联民生证券', '无锡国联集团'],
    [2023, '长江证券股份有限公司', '新理益集团及国华人寿', null, '长江产业投资集团'],
    [2011, '中信证券股份有限公司', '中国中信集团公司', null, '中国人寿', '主要股东'],
    [2012, '中信证券股份有限公司', '中国中信集团、中国人寿保险', null, '越秀资本系', '主要股东'],
    [2011, '海际大和证券有限责任公司', '上海证券有限责任公司', null, '国泰君安', '主要股东'],
    [2011, '华泰联合证券有限责任公司', '华泰证券', '华泰证券', '97.43%', '母公司'],
    [2011, '英大证券有限责任公司', '英大国际控股集团', '国家电网公司', '55%', '控股股东'],
    [2009, '东海证券有限责任公司', '巨凝集团有限公司', null, '常州市巨凝建材', '主要股东'],
    [2009, '广发证券股份有限公司', '吉林敖东', null, '辽宁成大', '主要股东'],
    [2010, '广发证券股份有限公司', '辽宁成大、吉林敖东、中山公用、香江集团', null, null, '主要股东'],
    [2010, '华泰联合证券有限责任公司', '华泰证券', '华泰证券', '97.43%', '母公司'],
    [2009, '大同证券经纪有限责任公司', null, null, '大同银星'],
    [2010, '东海证券有限责任公司', '常州投资集团、巨凝集团有限公司、吉林昊融有色金属集团、江苏华西集团公司', null, '常州市巨凝建材', '主要股东'],
    [2010, '西部证券股份有限公司', '陕西省电力建设投资开发公司、陕西省电力公司、西部信托有限公司', null, '上海城投', '主要股东'],
    [2010, '大同证券经纪有限责任公司', null, null, '大同银星'],
    [2005, '广发证券股份有限公司', '辽宁成大、吉林敖东', null, null, '主要股东'],
    [2005, '申银万国证券股份有限公司', '中央汇金投资有限责任公司、中国光大（集团）总公司、上海久事公司、上海国际集团有限公司、上海国有资产经营有限公司', null, null, '主要股东'],
    [2005, '海通证券股份有限公司', '申能（集团）有限公司', null, null, '主要股东'],
    [2005, '联讯证券经纪有限责任公司', '昆山中联综合开发公司、北京恒兆科贸有限责任公司', null, null, '主要股东'],
    [2005, '国盛证券有限责任公司', '赣粤高速', null, null, '主要股东'],
    [2005, '金通证券股份有限公司', null, null, null],
    [2005, '大通证券股份有限公司', null, null, null],
    [2006, '东海证券有限责任公司', '常州投资集团有限公司', null, null, '主要股东'],
    [2006, '国海证券有限责任公司', '中恒集团', null, null, '主要股东'],
    [2006, '民生证券有限责任公司', '中国泛海控股、山东省高新技术投资、南阳金冠集团、河南花园集团', null, null, '主要股东'],
    [2006, '恒泰证券有限责任公司', '内蒙古吉兰泰盐化集团石材有限公司', null, null, '主要股东'],
    [2006, '大同证券经纪有限责任公司', null, null, null],
    [2005, '联合证券有限责任公司', '中国华闻投资控股、中国广东核电集团、中国国际航空', null, '华泰证券', '主要股东'],
    [2006, '联合证券有限责任公司', '华泰证券有限责任公司', null, '中国华闻投资控股', '控股股东'],
    [2006, '大通证券股份有限公司', '大连华信信托', null, '34.74%', '主要股东'],
    [2005, '西安华弘证券经纪有限责任公司', '西安市财政局', null, '国家邮政局', '控股股东'],
    [2006, '西安华弘证券经纪有限责任公司', '国家邮政局、北京邮政局、中国集邮总公司', null, '西安市财政局', '主要股东'],
    [2007, '北京高华证券有限责任公司', '北京德尚创业投资、北京厚丰创业投资、北京高望创业投资、联想控股', null, '高盛（亚洲）', '主要股东'],
    [2007, '华欧国际证券有限责任公司', '财富证券有限责任公司〔控股〕、里昂证券资本市场有限公司', null, '湖南财信', '主要股东'],
    [2007, '大同证券经纪有限责任公司', null, null, '大同银星'],
    [2008, '大同证券经纪有限责任公司', null, null, '大同银星'],
    [2008, '和兴证券经纪有限责任公司', '凉山州投资公司', null, '四川信托', '主要股东'],
    [2008, '东海证券有限责任公司', '常州市巨凝建材', null, '巨凝集团有限公司', '主要股东'],
  ]) {
    await selectBrokerYear(ownershipPage, String(year));
    await ownershipPage.locator('#companySearch').fill(company);
    await ownershipPage.getByRole('button', { name: company, exact: true }).click();
    await ownershipPage.locator('#issuerDetail[open]').waitFor();
    const dialog = ownershipPage.locator('#issuerDetail');
    const profile = dialog.locator('.detail-company-profile');
    const asOf = profile.locator('.detail-profile-asof');
    if (owner) {
      assert.equal(await asOf.innerText(), '股权数据截至 ' + year + '-12-31');
      assert.ok((await profile.innerText()).includes(owner));
    } else assert.equal(await asOf.count(), 0);
    if (excluded) assert.ok(!(await profile.innerText()).includes(excluded), year + ' ' + company + ': unexpected profile text ' + excluded);
    if (role) assert.equal(await profile.getByText(role, { exact: true }).count(), 1);
    if (owner && role && ((year >= 2005 && year <= 2020) || (year === 2022 && company === '九州证券股份有限公司'))) {
      const shownOwner = await profile.locator('dt').filter({ hasText: new RegExp('^' + role + '$') })
        .evaluate(label => label.nextElementSibling.textContent);
      assert.ok(shownOwner.includes(owner), year + ' ' + company + ': ' + shownOwner);
      if ((year === 2005 && ['申银万国证券股份有限公司', '广发证券股份有限公司', '海通证券股份有限公司', '国盛证券有限责任公司', '联讯证券经纪有限责任公司'].includes(company)) ||
          (year === 2006 && ['民生证券有限责任公司', '东海证券有限责任公司', '国海证券有限责任公司', '恒泰证券有限责任公司'].includes(company)) ||
          (year === 2008 && company === '和兴证券经纪有限责任公司')) {
        assert.ok(!shownOwner.includes('%') && !shownOwner.includes('％'), year + ' ' + company + ': no shareholder percentages');
      }
    }
    const controllerLabel = profile.locator('dt').filter({ hasText: /^实际控制人$/ });
    if (control) {
      assert.equal(await controllerLabel.count(), 1);
      assert.ok((await profile.innerText()).includes(control));
    } else assert.equal(await controllerLabel.count(), 0);
    await clickDialogClose(dialog.getByRole('button', { name: '关闭详情' }));
    await dialog.waitFor({ state: 'hidden' });
  }
  // Historical direct shareholders and actual controllers remain separate.
  for (const [year, name, role, owner, controller, currentName] of [
    [2007, '浙商证券有限责任公司', '控股股东', '浙江上三高速公路有限公司', null],
    [2017, '中信证券股份有限公司', '主要股东', '中信有限', null],
    [2017, '华林证券股份有限公司', '控股股东', '深圳立业集团', '林立'],
    [2018, '华林证券股份有限公司', '控股股东', '深圳立业集团', '林立'],
    [2019, '华林证券股份有限公司', '控股股东', '深圳立业集团', '林立'],
    [2015, '东吴证券股份有限公司', '控股股东', '苏州国际发展集团', '苏州市国资委'],
    [2016, '东吴证券股份有限公司', '控股股东', '苏州国际发展集团', '苏州市国资委'],
    [2017, '东吴证券股份有限公司', '控股股东', '苏州国际发展集团', '苏州市国资委'],
    [2019, '华创证券有限责任公司', '全资股东', '华创阳安', null],
    [2020, '华创证券有限责任公司', '全资股东', '华创阳安', null],
    [2021, '华创证券有限责任公司', '全资股东', '华创阳安', null],
    [2021, '兴证证券资产管理有限公司', '全资股东', '兴业证券', null],
    [2022, '兴证证券资产管理有限公司', '全资股东', '兴业证券', null],
    [2023, '兴证证券资产管理有限公司', '全资股东', '兴业证券', null],
    [2020, '江海证券有限公司', '全资股东', '哈尔滨哈投投资股份有限公司', '哈尔滨市国资委'],
    [2021, '江海证券有限公司', '全资股东', '哈尔滨哈投投资', '哈尔滨市国资委'],
    [2022, '江海证券有限公司', '全资股东', '哈尔滨哈投投资', '哈尔滨市国资委'],
    [2020, '东兴证券股份有限公司', '控股股东', '中国东方资产管理股份有限公司', '财政部'],
    [2021, '东兴证券股份有限公司', '控股股东', '中国东方资产', '财政部'],
    [2022, '东兴证券股份有限公司', '控股股东', '中国东方资产', '财政部'],
    [2020, '安信证券股份有限公司', '控股股东', '国投资本', '国务院国资委', '国投证券股份有限公司'],
    [2021, '安信证券股份有限公司', '控股股东', '国投资本', '国务院国资委', '国投证券股份有限公司'],
    [2022, '安信证券股份有限公司', '控股股东', '国投资本', '国务院国资委', '国投证券股份有限公司'],
  ]) {
    await selectBrokerYear(ownershipPage, year);
    await ownershipPage.locator('#companySearch').fill(name);
    await ownershipPage.getByRole('button', { name, exact: true }).click();
    const dialog = ownershipPage.locator('#issuerDetail[open]');
    const heading = currentName ?? (name.startsWith('浙商') ? '浙商证券股份有限公司' : name);
    await dialog.getByRole('heading', { name: heading, exact: true }).waitFor({ state: 'visible' });
    const profile = dialog.locator('.detail-company-profile');
    await profile.getByText('股权数据截至 ' + year + '-12-31', { exact: true }).waitFor({ state: 'visible' });
    const term = label => profile.locator('dt').filter({ hasText: new RegExp('^' + label + '$') });
    assert.equal(await term(role).evaluate(dt => dt.nextElementSibling.textContent), owner);
    assert.equal(await term('实际控制人').count(), controller ? 1 : 0);
    if (controller) assert.equal(await term('实际控制人').evaluate(dt => dt.nextElementSibling.textContent), controller);
    assert.equal(await term('控股股东及实际控制人').count(), 0);
    if (role === '全资股东') assert.equal(await term('控股股东').count(), 0);
    if (role === '主要股东') assert.equal(await term('控股股东').count(), 0);
    await clickDialogClose(dialog.getByRole('button', { name: '关闭详情' }));
    await dialog.waitFor({ state: 'hidden' });
  }
  for (const [year, role, owner, controller, other] of [
    [2022, '控股股东', '瑞士银行', '瑞银集团', null],
    [2023, '控股股东', '瑞士银行有限公司', '瑞银集团（UBS Group AG）', '其他主要股东：北京市国有资产经营'],
    [2024, '控股股东', '瑞士银行有限公司', '瑞银集团（UBS Group AG）', '其他主要股东：北京市国有资产经营'],
    [2025, '全资股东', '瑞士银行（UBS AG）', null, null],
  ]) {
    await selectBrokerYear(ownershipPage, year);
    await ownershipPage.locator('#companySearch').fill('瑞银证券');
    await ownershipPage.getByRole('button', { name: '瑞银证券有限责任公司', exact: true }).click();
    const ubs = ownershipPage.locator('#issuerDetail[open] .detail-company-profile');
    await ubs.getByText('股权数据截至 ' + year + '-12-31', { exact: true }).waitFor();
    const ownerTerm = ubs.locator('dt').filter({ hasText: new RegExp('^' + role + '$') });
    assert.equal(await ownerTerm.count(), 1);
    assert.deepEqual(await ownerTerm.evaluate(dt => {
      const value = dt.nextElementSibling;
      return [value.firstChild.textContent, value.querySelector('small')?.textContent ?? null];
    }), [owner, other]);
    const controllerTerm = ubs.locator('dt').filter({ hasText: /^实际控制人$/ });
    assert.equal(await controllerTerm.count(), controller ? 1 : 0);
    if (controller) assert.equal(await controllerTerm.evaluate(dt => dt.nextElementSibling.textContent), controller);
    await clickDialogClose(ownershipPage.locator('#issuerDetail[open]').getByRole('button', { name: '关闭详情' }));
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
    await waitForNativeDialogClose(await dialog.elementHandle(), page, () => page.keyboard.press('Escape'));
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
    await fallback.goto(`${base}/tools/${slug}/`, { waitUntil: 'load' });
    await compact(fallback.locator('[data-rank-mobile]'), count, `${slug}: static first paint`);
    await fallback.getByRole('checkbox', { name: '完整表格' }).check();
    assert.ok((await widths(fallback.locator('[data-rank-mobile]'))).fields > count);
    await fallback.close();
  }
  const broker = await browser.newPage({ viewport: { width: 1365, height: 900 } });
  // Keep the original on-demand request counts separate from speculative loading.
  await broker.addInitScript(() => {
    Object.defineProperty(navigator, 'connection', { value: { saveData: true } });
  });
  const brokerErrors = [];
  const requests = [];
  broker.on('request', request => {
    if (brokerDataRequest.test(request.url())) requests.push(request.url());
  });
  broker.on('pageerror', err => brokerErrors.push(err.message));
  const brokerUrl = base + '/tools/broker_rank/';
  const openBroker = async (url = brokerUrl) => {
    await broker.goto(url);
    await broker.waitForFunction(() => !document.querySelector('#editions').disabled);
  };
  const params = () => new URL(broker.url()).searchParams;
  const read = id => broker.locator('#' + id).inputValue();
  const header = key => broker.locator('button[data-sort="' + key + '"]');
  const sortDirection = key => header(key).locator('..').getAttribute('aria-sort');
  const tbody = broker.locator('#resultRows');
  const metricFill = metric => tbody.locator('td[data-metric="' + metric + '"]').first().evaluate(cell => getComputedStyle(cell).backgroundColor);
  await openBroker();
  const topButton = broker.locator('#rankTop');
  async function assertStickyNavigation(compact = false, stickyColumns = true, rightGutter = false) {
    await broker.emulateMedia({ reducedMotion: 'reduce' });
    const sharedView = broker.url();
    const inset = () => broker.evaluate((compact) => {
      const bar = document.querySelector(compact ? '.rank-title' : '.workspace-toolbar').getBoundingClientRect();
      const head = document.querySelector('.enterprise-table thead th').getBoundingClientRect();
      return [bar.top, bar.bottom, bar.height, head.top, window.scrollY, document.querySelector('.filters').getBoundingClientRect().bottom];
    }, compact);
    assert.equal(await topButton.isVisible(), false, 'return button is not shown at top');
    await broker.evaluate(() => window.scrollTo(0, innerHeight + 80));
    await topButton.waitFor({ state: 'visible' });
    const [barTop, barBottom, height, headerTop, scrollY, filtersBottom] = await inset();
    assert.ok(scrollY >= 844, 'main document scrolls past the first viewport');
    assert.ok(Math.abs(barTop) <= 1, 'title remains at viewport top');
    if (stickyColumns) assert.ok(Math.abs(headerTop - barBottom) <= 1, 'column header sits below the title without overlap');
    else assert.ok(headerTop < barTop, 'narrow horizontally scrolling header does not cover any data rows');
    assert.ok(await broker.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'no page-wide horizontal overflow');
    if (compact) {
      assert.ok(height <= 58, 'only the compact title remains sticky on narrower screens');
      assert.ok(filtersBottom <= 0, 'compact filters scroll with the page');
    }
    const rect = await topButton.boundingBox();
    assert.ok(rect.width >= 44 && rect.height >= 44);
    assert.equal(await broker.locator('#workspaceTitle').locator('#rankTop').count(), 0);
    assert.ok(rect.y >= 650, 'return button is near the bottom, not in the title');
    assert.ok(rect.x > (await broker.viewportSize()).width / 2, 'return button is always on the right');
    if (rightGutter) {
      const table = await broker.locator('.enterprise-table').boundingBox();
      assert.ok(rect.x >= table.x + table.width - 1, 'wide desktop places the control outside the table');
    } else {
      const issuer = await header('name').boundingBox();
      assert.ok(rect.x >= issuer.x + issuer.width - 1, 'narrow lower-right button stays clear of issuer actions');
    }
    assert.ok(await broker.evaluate(({ x, y, width, height }) =>
      Boolean(document.elementFromPoint(x + width / 2, y + height / 2)?.closest('#rankTop')), rect),
    'sticky return button stays above the table and filters');
    if (compact) await topButton.click();
    else {
      await topButton.evaluate(el => el.focus({preventScroll:true}));
      assert.equal(await broker.evaluate(() => document.activeElement.id), 'rankTop');
      await broker.keyboard.press('Enter');
    }
    await broker.waitForFunction(() => window.scrollY < 2);
    await topButton.waitFor({ state: 'hidden' });
    assert.equal(await broker.evaluate(() => document.activeElement.id), 'workspaceTitle');
    assert.equal(broker.url(), sharedView, 'back to top does not alter ranking state');
  }
  const latest = await read('editions');
  await assertStickyNavigation();
  await broker.setViewportSize({ width: 1440, height: 900 });
  await assertStickyNavigation(false, true, true);
  await broker.setViewportSize({ width: 320, height: 820 });
  await assertStickyNavigation(true);
  await broker.setViewportSize({ width: 821, height: 844 });
  await assertStickyNavigation(true, false);
  for (const width of [900, 950]) {
    await broker.setViewportSize({ width, height: 844 });
    await assertStickyNavigation(true);
  }
  await broker.setViewportSize({ width: 1280, height: 900 });
  assert.equal(await header('rank').locator('.rank-basis-label').count(), 0);
  assert.ok((await tbody.locator('.bank-name').count()) > 100, 'latest rows render immediately');
  assert.equal(await broker.locator('h1').count(), 1);
  assert.equal(await broker.locator('#workspaceTitle .app-brand').isVisible(), true);
  const boardHeading = await broker.locator('#workspaceTitle').innerText();
  assert.doesNotMatch(boardHeading, /\b20\d{2}\b/);
  assert.doesNotMatch(await broker.locator('#resultStatus').innerText(), /\b20\d{2}\b/);
  assert.deepEqual(requests, [], 'default first paint must not request data shards');
  assert.equal(params().get('year'), latest);
  assert.equal(await read('metric'), 'revenue');
  assert.equal(await metricFill('revenue'), 'rgb(245, 250, 255)', 'default numeric order highlights the full column');
  assert.equal(await broker.locator('link[rel=canonical]').getAttribute('href'), 'https://www.linchun.com.cn/tools/broker_rank/');
  assert.equal(await broker.getByRole('button', { name: '复制当前榜单链接' }).count(), 0);

  await selectBrokerYear(broker, '2024');
  assert.equal(requests.length, 1, 'switch fetches only the selected year');
  assert.match(requests[0], /year-2024-/);
  await broker.locator('#metric').selectOption('profit');
  await header('profit').click();
  assert.equal(await sortDirection('profit'), 'ascending');
  assert.equal(await metricFill('profit'), 'rgb(245, 250, 255)', 'clicking a metric highlights its full column');
  assert.notEqual(await metricFill('revenue'), 'rgb(245, 250, 255)');
  const visibleRows = await tbody.locator('tr .bank-name').allTextContents();
  assert.ok(visibleRows.length > 10);
  assert.match(await tbody.locator('tr').last().locator('td').first().innerText(), /^—$/);
  assert.equal(params().get('year'), '2024');
  assert.equal(params().get('metric'), 'profit');
  assert.equal(params().get('dir'), 'asc');
  const shared = broker.url();
  await broker.locator('#companySearch').fill('不进入地址栏');
  assert.equal(broker.url(), shared);
  requests.length = 0;
  await openBroker(shared);
  assert.equal(requests.length, 1, 'old shared link loads only its year');
  assert.match(requests[0], /year-2024-/);
  assert.equal(await read('companySearch'), '');
  assert.equal(await sortDirection('profit'), 'ascending');
  assert.deepEqual(await tbody.locator('tr .bank-name').allTextContents(), visibleRows);
  await selectBrokerYear(broker, latest);
  await selectBrokerYear(broker, '2024');
  assert.equal(requests.length, 1, 'revisiting an already loaded year uses the in-page cache');
  await header('rank').click();
  assert.equal(await sortDirection('rank'), 'ascending');
  assert.equal(await sortDirection('profit'), null);
  assert.equal(await broker.locator('thead th[aria-sort]').count(), 1);
  assert.equal(await metricFill('profit'), 'rgb(245, 250, 255)');
  assert.notEqual(await metricFill('assets'), 'rgb(245, 250, 255)');

  const regional = await broker.locator('#regionFilter').evaluate(el => [...el.options].slice(3).map(o => o.value));
  assert.ok(regional.length);
  await broker.locator('#regionFilter').selectOption(regional[0]);
  assert.equal(params().get('province'), regional[0]);
  await header('name').click();
  await header('name').click();
  assert.equal(params().get('sort'), 'name');
  assert.notEqual(await metricFill('profit'), 'rgb(245, 250, 255)', 'name order does not highlight a numeric metric');
  assert.equal(params().get('dir'), 'desc');
  await broker.setViewportSize({ width: 390, height: 844 });
  await openBroker(broker.url());
  assert.equal(await read('regionFilter'), regional[0]);
  assert.equal(await sortDirection('name'), 'descending');
  assert.equal(await broker.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true);
  assert.equal(await broker.locator('#workspaceTitle').innerText(), boardHeading);
  assert.match(await broker.locator('#resultStatus').innerText(), /\d+/);
  assert.doesNotMatch(await broker.locator('#resultStatus').innerText(), /\b2024\b/);
  assert.equal(await read('editions'), '2024');
  const fullTable = broker.locator('#rank-full-table');
  assert.equal(await header('rank').locator('.rank-basis-label').count(), 0);
  await openBroker(brokerUrl + '?year=2024&metric=profit&dir=asc');
  await assertStickyNavigation(true);
  const fullScroll = broker.locator('.table-scroll');
  await fullTable.check();
  assert.ok(await fullScroll.evaluate(el => el.scrollWidth > el.clientWidth), 'mobile full mode still scrolls horizontally');
  await fullTable.uncheck();
  await broker.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await topButton.waitFor({ state: 'visible' });
  await broker.waitForFunction(() =>
    document.querySelector('#rankTop').getBoundingClientRect().bottom <=
    document.querySelector('.workspace-footer').getBoundingClientRect().top - 7);
  await topButton.click();
  await broker.evaluate(() => window.scrollTo(0, innerHeight + 80));
  await topButton.waitFor({ state: 'visible' });
  const visibleIssuer = await tbody.locator('.bank-history-button').evaluateAll(buttons =>
    buttons.findIndex(button => {
      const box = button.getBoundingClientRect();
      return box.top > 145 && box.bottom < innerHeight / 2;
    }));
  assert.ok(visibleIssuer >= 0);
  await tbody.locator('.bank-history-button').nth(visibleIssuer).click();
  await broker.locator('#issuerDetail[open]').waitFor();
  await topButton.waitFor({ state: 'hidden' });
  assert.equal(await broker.locator('#issuerDetail').evaluate(el => el.matches(':modal')), true, 'drawer remains above sticky navigation');
  await broker.locator('#issuerDetail button[type=submit]').click();
  const mobileOriginalView = new URL(shared);
  mobileOriginalView.searchParams.set('region', regional[0]);
  mobileOriginalView.searchParams.set('sort', 'name');
  mobileOriginalView.searchParams.set('dir', 'desc');
  await openBroker(mobileOriginalView.href);
  await fullTable.check();
  assert.notEqual(await metricFill('profit'), 'rgb(245, 250, 255)', 'name sort has no tinted metric');
  await header('rank').click();
  assert.equal(await metricFill('profit'), 'rgb(245, 250, 255)', 'full-table mode shows selected basis including rank sorting');
  assert.equal(await broker.locator('thead th[aria-sort]').count(), 1);
  assert.equal(await sortDirection('profit'), null);
  await header('assets').click();
  assert.equal(await metricFill('assets'), 'rgb(245, 250, 255)', 'direct metric click moves the full column highlight');
  assert.notEqual(await metricFill('profit'), 'rgb(245, 250, 255)');
  assert.equal(await sortDirection('assets'), 'descending');
  await fullTable.uncheck();
  assert.notEqual(await metricFill('assets'), 'rgb(245, 250, 255)', 'compact mode has no full-column tint');
  await fullTable.check();
  assert.equal(await metricFill('assets'), 'rgb(245, 250, 255)', 'toggle preserves both ranking and tint');
  await broker.locator('#regionFilter').selectOption('@desc');
  assert.notEqual(await metricFill('assets'), 'rgb(245, 250, 255)', 'region sort has no tinted metric');
  await fullTable.uncheck();
  assert.equal(params().get('regionOrder'), 'desc');
  assert.equal(params().has('province'), false);
  assert.equal(params().has('city'), false);
  await openBroker(broker.url());
  assert.equal(await read('regionFilter'), '@desc');

  await openBroker(brokerUrl + '?year=1200&metric=constructor&sort=unknown&dir=bad&province=not-a-province&city=深圳');
  assert.equal(await read('editions'), latest);
  assert.equal(await read('metric'), 'revenue');
  assert.equal(await read('regionFilter'), '');
  assert.equal(params().has('province'), false);
  assert.equal(params().has('city'), false);
  assert.equal(await sortDirection('revenue'), 'descending');
  // A failed shard must leave the previously committed year visible and permit a retry.
  const retryPage = await browser.newPage({ viewport: { width: 390, height: 844 } });
  let failYearOnce = true;
  let failedYearCount = 0;
  let releaseYear;
  const yearResponseGate = new Promise(resolve => { releaseYear = resolve; });
  await retryPage.route(/\/data\/year-2005-[0-9a-f]{16}\.json$/, async route => {
    failedYearCount++;
    if (failYearOnce) { failYearOnce = false; await route.abort('failed'); }
    else { await yearResponseGate; await route.continue(); }
  });
  await retryPage.goto(brokerUrl);
  await retryPage.waitForFunction(() => !document.querySelector('#editions').disabled);
  const priorNames = await retryPage.locator('#resultRows .bank-name').allTextContents();
  const tableTop = () => retryPage.locator('.enterprise-table').evaluate(table => table.getBoundingClientRect().top);
  const initialTableTop = await tableTop();
  await retryPage.locator('#editions').selectOption('2005');
  await retryPage.locator('.rank-load-status', { hasText: /暂未加载 2005 年榜单/ }).waitFor();
  assert.ok(Math.abs((await tableTop()) - initialTableTop) <= 1, 'a year error must not push the table down');
  assert.equal(await retryPage.locator('.rank-load-status').evaluate(el => getComputedStyle(el).pointerEvents), 'none');
  assert.equal(await retryPage.locator('#editions').inputValue(), latest);
  assert.equal(new URL(retryPage.url()).searchParams.get('year'), latest);
  assert.deepEqual(await retryPage.locator('#resultRows .bank-name').allTextContents(), priorNames);
  await retryPage.locator('#editions').selectOption('2005');
  try {
    await retryPage.waitForFunction(() => document.querySelector('#results').getAttribute('aria-busy') === 'true');
    await retryPage.waitForFunction(() => {
      const control = document.querySelector('#results .year-field .field-control');
      if (!control) return false;
      const activity = getComputedStyle(control, '::after');
      return activity.content !== 'none' && activity.visibility === 'visible';
    });
    assert.ok(Math.abs((await tableTop()) - initialTableTop) <= 1, 'waiting for a year must not push the table down');
    assert.deepEqual(await retryPage.locator('#resultRows .bank-name').allTextContents(), priorNames);
    assert.equal(await retryPage.locator('#editions').isDisabled(), true);
  } finally {
    releaseYear();
  }
  await retryPage.waitForFunction(() => !document.querySelector('#editions').disabled && document.querySelector('#editions').value === '2005');
  // Historic coverage copy may wrap. Compare the committed year with a direct link to the same view.
  const settledLayout = page => page.locator('.enterprise-table').evaluate(table => table.getBoundingClientRect().top + scrollY);
  const directEdition = await browser.newPage({ viewport: { width: 390, height: 844 } });
  try {
    await directEdition.goto(brokerUrl + '?year=2005');
    await directEdition.waitForFunction(() => !document.querySelector('#editions').disabled && document.querySelector('#editions').value === '2005');
    assert.equal(await retryPage.locator('#resultStatus').textContent(), await directEdition.locator('#resultStatus').textContent());
    assert.ok(Math.abs((await settledLayout(retryPage)) - (await settledLayout(directEdition))) <= 1, 'after switching, match the normal layout of the selected year');
  } finally {
    await directEdition.close();
  }
  assert.equal(failedYearCount, 2);
  assert.equal(await retryPage.locator('#resultRows .bank-name').count(), 116);
  let detailRequests = 0;
  await retryPage.route(/\/data\/details-[0-9a-f]+-[0-9a-f]{16}\.json$/, async route => {
    detailRequests++;
    if (detailRequests === 1) await route.abort('failed');
    else await route.continue();
  });
  const firstCompany = retryPage.locator('#resultRows tr button').first();
  await firstCompany.click();
  await retryPage.locator('.rank-load-status', { hasText: /公司详情暂未加载/ }).waitFor();
  assert.equal(await retryPage.locator('#issuerDetail[open]').count(), 0);
  await firstCompany.click();
  await retryPage.locator('#issuerDetail[open]').waitFor();
  assert.equal(detailRequests, 2);
  assert.ok(await retryPage.locator('#issuerDetail .detail-active-year').count());
  await retryPage.close();

  for (const connection of [{ effectiveType: '4g' }, { effectiveType: '4g', stall: true }, { saveData: true }, { effectiveType: '3g' }]) {
    const warmPage = await browser.newPage();
    const constrained = connection.saveData || connection.effectiveType === '3g';
    if (constrained) await warmPage.clock.install();
    await warmPage.addInitScript(connection => {
      Object.defineProperty(navigator, 'connection', { value: connection });
      window.requestIdleCallback = callback => { window.runRankingIdle = callback; };
      if (connection.stall) {
        const fetchPage = window.fetch;
        window.fetch = (url, options) => {
          if (options?.priority !== 'low') return fetchPage(url, options);
          return new Promise((_, reject) => options.signal.addEventListener('abort', () => {
            window.rankingPrefetchAborted = true;
            reject(new DOMException('Aborted', 'AbortError'));
          }, { once: true }));
        };
      }
    }, connection);
    const warmRequests = [];
    warmPage.on('request', request => {
      if (brokerDataRequest.test(request.url())) warmRequests.push(request.url());
    });
    await warmPage.goto(brokerUrl);
    await warmPage.waitForFunction(() => !document.querySelector('#editions').disabled);
    assert.equal(warmRequests.length, 0, 'first usable rows request no shards');
    if (connection.stall) {
      await warmPage.waitForFunction(() => typeof window.runRankingIdle === 'function');
      await warmPage.evaluate(() => window.runRankingIdle());
      await selectBrokerYear(warmPage, latest - 1);
      assert.equal(await warmPage.evaluate(() => window.rankingPrefetchAborted), true);
      assert.equal(warmRequests.length, 1, 'explicit selection replaces stalled speculation');
    } else if (!constrained) {
      await warmPage.waitForFunction(() => typeof window.runRankingIdle === 'function');
      const adjacent = latest - 1;
      const responseReady = warmPage.waitForResponse(response => response.url().includes('/year-' + adjacent + '-'));
      await warmPage.evaluate(() => window.runRankingIdle());
      const response = await responseReady;
      assert.equal(response.ok(), true);
      await response.finished();
      // The fetch's body parser and cache-completion microtask run before selection.
      await warmPage.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      await selectBrokerYear(warmPage, adjacent);
      assert.equal(warmRequests.length, 1, 'completed idle fetch supplies the explicitly selected year');
    } else {
      await warmPage.clock.runFor(3000);
      assert.equal(await warmPage.evaluate(() => typeof window.runRankingIdle), 'undefined');
      assert.deepEqual(warmRequests, [], 'constrained connections schedule no speculation');
    }
    await warmPage.close();
  }

  // Entering through a historical link does not start speculative traversal.
  const neighborPage = await browser.newPage();
  await neighborPage.addInitScript(() => {
    Object.defineProperty(navigator, 'connection', { value: { effectiveType: '4g' } });
    window.rankingIdleQueue = [];
    window.requestIdleCallback = callback => window.rankingIdleQueue.push(callback);
  });
  const neighborRequests = [];
  neighborPage.on('request', request => {
    const match = request.url().match(/\/year-(\d{4})-/);
    if (match) neighborRequests.push(Number(match[1]));
  });
  await neighborPage.goto(brokerUrl + '?year=2008');
  await neighborPage.waitForFunction(() => !document.querySelector('#editions').disabled);
  await neighborPage.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 650)))));
  assert.deepEqual(neighborRequests, [2008]);
  assert.equal(await neighborPage.evaluate(() => window.rankingIdleQueue.length), 0);
  const warmNeighbor = async year => {
    await neighborPage.waitForFunction(() => window.rankingIdleQueue.length > 0);
    const response = neighborPage.waitForResponse(res => res.url().includes('/year-' + year + '-'));
    await neighborPage.evaluate(() => window.rankingIdleQueue.shift()());
    await (await response).finished();
    await neighborPage.waitForFunction(() => !document.querySelector('#editions').disabled);
  };
  await selectBrokerYear(neighborPage, 2018);
  await warmNeighbor(2019); // Browse in the direction of travel first.
  await warmNeighbor(2017);
  await selectBrokerYear(neighborPage, 2019); // Prefetched neighbor is reused.
  await warmNeighbor(2020);
  await neighborPage.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 650)))));
  assert.deepEqual(neighborRequests, [2008, 2018, 2019, 2017, 2020]);
  assert.equal(await neighborPage.evaluate(() => window.rankingIdleQueue.length), 0, 'historical speculation stops at three requests');
  await neighborPage.close();

  for (const regionViewport of [{width: 320, height: 844}, {width: 390, height: 844}, {width: 1280, height: 900}]) {
    const page = await browser.newPage({ viewport: regionViewport });
    try {
      for (const [year, shenzhen] of [[2010,17],[2011,17],[2012,17]]) {
        await page.goto(base + '/tools/broker_rank/?year=' + year + brokerAreaQuery('深圳'));
        await page.waitForFunction(y => !document.querySelector('#editions').disabled && document.querySelector('#editions').value === String(y), year);
        const region = page.locator('#regionFilter');
        const rows = page.locator('#resultRows tr');
        assert.equal(await region.inputValue(), '广东');
        assert.equal(await page.locator('#regionCityFilter').inputValue(), '深圳');
        assert.equal(await rows.count(), shenzhen);
        assert.deepEqual(await rows.locator('.row-region').allTextContents(), Array(shenzhen).fill('广东 · 深圳'));
        assert.match(await page.locator('#datasetNotes').textContent(), /地区据当年公开披露和注册变更资料核实。/);
        const citic = rows.filter({has: page.locator('.bank-name').getByText('中信证券股份有限公司', {exact:true})});
        await citic.getByRole('button').click();
        const drawer = page.locator('#issuerDetail[open]');
        const area = drawer.locator('.detail-company-profile dt').getByText('所在地区', {exact:true});
        await area.waitFor();
        assert.equal(await area.evaluate(e => e.nextElementSibling.textContent), '深圳');
        await clickDialogClose(drawer.getByRole('button',{name:'关闭详情'}));
        await drawer.waitFor({state:'hidden'});
        assert.equal(await region.locator('option[value="广东"]').count(), 1);
        if (year <= 2011) assert.equal(await rows.filter({has: page.locator('.bank-name').getByText('众成证券经纪有限公司', {exact:true})}).locator('.row-region').innerText(), '广东 · 深圳');
        for (const [order, direction] of [['@asc',1],['@desc',-1]]) {
          await region.selectOption(order);
          const areas = await rows.evaluateAll(list => list.filter(tr => tr.querySelector('.rank-value')?.textContent !== '—').map(tr => tr.querySelector('.row-region')?.textContent || ''));
          assert.ok(areas.includes('广东 · 深圳'));
          assert.ok(!areas.includes('广东'));
          assert.ok(areas.every((v, i) => i === 0 || (!v || (areas[i - 1] && direction * areas[i - 1].localeCompare(v, 'zh-CN') <= 0))));
        }
      }
      const region = page.locator('#regionFilter');
      const rows = page.locator('#resultRows tr');
      const search = page.locator('#companySearch');
      const company = name => rows.filter({ has: page.locator('.bank-name').getByText(name, { exact: true }) });
      await page.goto(base + '/tools/broker_rank/?year=2010&metric=revenue&dir=desc');
      await page.waitForFunction(() => !document.querySelector('#editions').disabled && document.querySelector('#editions').value === '2010');
      for (const [name, heading, city] of [
        ['广发证券股份有限公司', '广发证券股份有限公司', '广州'],
        ['东莞证券有限责任公司', '东莞证券股份有限公司', '东莞'],
        ['万联证券有限责任公司', '万联证券股份有限公司', '广州'],
        ['广州证券有限责任公司', '中信证券华南股份有限公司', '广州'],
        ['联讯证券有限责任公司', '粤开证券股份有限公司', '惠州'],
      ]) {
        const row = company(name);
        const currentRank = await row.locator('.rank-value').innerText();
        await selectBrokerArea(page, city);
        assert.equal(await row.locator('.row-region').innerText(), testAreaLabel(city));
        assert.equal(await row.locator('.rank-value').innerText(), currentRank);
        if (name === '广州证券有限责任公司') {
          assert.equal(await rows.count(), 3);
          await search.fill('中信证券华南');
          assert.equal(await row.count(), 1);
        }
        if (name.startsWith('联讯')) {
          await search.fill('粤开证券');
          assert.equal(await row.count(), 1);
        }
        await row.getByRole('button').click();
        const drawer = page.locator('#issuerDetail[open]');
        await drawer.getByRole('heading', { name: heading, exact: true }).waitFor({ state: 'visible' });
        const area = drawer.locator('.detail-company-profile dt').getByText('所在地区', { exact: true });
        assert.equal(await area.evaluate(e => e.nextElementSibling.textContent), city);
        await clickDialogClose(drawer.getByRole('button', { name: '关闭详情' }));
        await drawer.waitFor({ state: 'hidden' });
        await search.fill('');
        await selectBrokerArea(page, '深圳');
        assert.equal(await row.count(), 0);
        await region.selectOption('');
        await search.fill('广东');
        assert.equal(await row.count(), 1);
        await search.fill(city);
        assert.equal(await row.locator('.row-region').innerText(), testAreaLabel(city));
        await search.fill('');
      }
      for (const [year, city, name, expectedCount, heading] of [
        [2009, '广州', '广州证券有限责任公司', 3],
        [2011, '广州', '广州证券有限责任公司', 3, '中信证券华南股份有限公司'],
        [2011, '广州', '广发证券股份有限公司', 3, '广发证券股份有限公司'],
        [2011, '广州', '万联证券有限责任公司', 3, '万联证券股份有限公司'],
        [2011, '惠州', '联讯证券有限责任公司', 1, '粤开证券股份有限公司'],
        [2011, '深圳', '众成证券经纪有限公司', 17, '联储证券股份有限公司'],
        [2011, '东莞', '东莞证券有限责任公司', 1, '东莞证券股份有限公司'],
        [2012, '广州', '广州证券有限责任公司', 3, '中信证券华南股份有限公司'],
        [2012, '广州', '广发证券股份有限公司', 3, '广发证券股份有限公司'],
        [2012, '广州', '万联证券有限责任公司', 3, '万联证券股份有限公司'],
        [2012, '惠州', '联讯证券有限责任公司', 1, '粤开证券股份有限公司'],
        [2012, '东莞', '东莞证券有限责任公司', 1, '东莞证券股份有限公司'],
        [2013, '广州', '万联证券有限责任公司', 3, '万联证券股份有限公司'],
        [2013, '广州', '广发证券股份有限公司', 3, '广发证券股份有限公司'],
        [2013, '深圳', '平安证券有限责任公司', 17, '平安证券股份有限公司'],
        [2013, '惠州', '联讯证券有限责任公司', 1, '粤开证券股份有限公司'],
        [2013, '东莞', '东莞证券有限责任公司', 1, '东莞证券股份有限公司'],
        [2013, '深圳', '华泰联合证券有限责任公司', 17, '华泰联合证券有限责任公司'],
        [2013, '广州', '广州证券有限责任公司', 3, '中信证券华南股份有限公司'],
        [2013, '深圳', '第一创业证券股份有限公司', 17, '第一创业证券股份有限公司'],
        [2013, '深圳', '英大证券有限责任公司', 17, '英大证券有限责任公司'],
        [2013, '深圳', '世纪证券有限责任公司', 17, '世纪证券有限责任公司'],
        [2013, '深圳', '五矿证券有限公司', 17, '五矿证券有限公司'],
        [2014, '东莞', '东莞证券股份有限公司', 1, '东莞证券股份有限公司'],
        [2014, '广州', '广发证券股份有限公司', 3, '广发证券股份有限公司'],
        [2014, '广州', '广州证券股份有限公司', 3, '中信证券华南股份有限公司'],
        [2014, '惠州', '联讯证券股份有限公司', 1, '粤开证券股份有限公司'],
        [2014, '广州', '万联证券有限责任公司', 3, '万联证券股份有限公司'],
        [2014, '珠海', '广发证券资产管理（广东）有限公司', 1, '广发证券资产管理（广东）有限公司'],
        [2015, '广州', '广发证券股份有限公司', 3, '广发证券股份有限公司'],
        [2015, '广州', '广州证券股份有限公司', 3, '中信证券华南股份有限公司'],
        [2015, '广州', '万联证券有限责任公司', 3, '万联证券股份有限公司'],
        [2015, '惠州', '联讯证券股份有限公司', 1, '粤开证券股份有限公司'],
        [2015, '珠海', '广发证券资产管理（广东）有限公司', 1, '广发证券资产管理（广东）有限公司'],
        [2016, '广州', '广发证券股份有限公司', 3, '广发证券股份有限公司'],
        [2016, '广州', '广州证券股份有限公司', 3, '中信证券华南股份有限公司'],
        [2016, '广州', '万联证券有限责任公司', 3, '万联证券股份有限公司'],
        [2016, '惠州', '联讯证券股份有限公司', 1, '粤开证券股份有限公司'],
        [2016, '珠海', '广发证券资产管理（广东）有限公司', 1, '广发证券资产管理（广东）有限公司'],
      ]) {
        await page.goto(base + '/tools/broker_rank/?year=' + year + brokerAreaQuery(city));
        await page.waitForFunction(y => !document.querySelector('#editions').disabled && document.querySelector('#editions').value === String(y), year);
        const row = company(name);
        assert.equal(await rows.count(), expectedCount);
        assert.deepEqual(await row.locator('.row-region').allTextContents(), year === 2014 && city === '珠海' ? [testAreaLabel(city), '不参与排名'] : [testAreaLabel(city)]);
        if (year >= 2011) {
          const rank = await row.locator('.rank-value').innerText();
          const metrics = year >= 2013 ? (await row.locator('td').allTextContents()).slice(2) : null;
          await row.getByRole('button').click();
          const drawer = page.locator('#issuerDetail[open]');
          await drawer.getByRole('heading', { name: heading, exact: true }).waitFor({ state: 'visible' });
          const area = drawer.locator('.detail-company-profile dt').getByText('所在地区', { exact: true });
          assert.equal(await area.evaluate(e => e.nextElementSibling.textContent), city);
          if (year === 2014 && city === '珠海') {
            assert.equal(rank, '—');
            assert.deepEqual(await row.locator('td[data-metric]').allTextContents(), ['—', '—', '—', '—']);
            await drawer.getByText('2014 年：采用公司 2014 年度经审计单体数据。首年报告期不足全年，不参与排名。', { exact: true }).waitFor();
            assert.deepEqual(await drawer.locator('.detail-active-year td[data-detail-metric]').allTextContents(), ['3.63', '1.90', '7.80', '6.97']);
          }
          await clickDialogClose(drawer.getByRole('button', { name: '关闭详情' }));
          await drawer.waitFor({ state: 'hidden' });
          assert.equal(await region.locator('option[value="广东"]').count(), 1);
          const alternateCity = city === '深圳' ? '广州' : '深圳';
          await selectBrokerArea(page, alternateCity);
          assert.equal(await row.count(), 0);
          await region.selectOption('');
          assert.equal(await row.locator('.rank-value').innerText(), rank);
          assert.equal(await rows.count(), ({2011: 111, 2012: 114, 2013: 115, 2014: 120, 2015: 125, 2016: 129})[year]);
          if (metrics) assert.deepEqual((await row.locator('td').allTextContents()).slice(2), metrics);
          if (name.startsWith('联讯') || name.startsWith('万联') || (year >= 2012 && name.startsWith('广州证券')) || (year === 2013 && name.startsWith('东莞证券'))) {
            await search.fill(name.startsWith('联讯') ? '粤开证券' : name.startsWith('万联') ? '万联证券股份有限公司' : name.startsWith('东莞证券') ? '东莞证券股份有限公司' : '中信证券华南');
            await row.waitFor({ state: 'visible' });
            await search.fill('');
          }
        }
      }
      await page.goto(base + '/tools/broker_rank/?year=2009' + brokerAreaQuery('广州'));
      await page.waitForFunction(() => !document.querySelector('#editions').disabled && document.querySelector('#editions').value === '2009');
      assert.equal(await company('万联证券有限责任公司').locator('.row-region').innerText(), '广东 · 广州');
      for (const [year, shenzhen, thirdGuangzhou, changedName, changedCity] of [
        [2017, 22, '广州证券股份有限公司', '联讯证券股份有限公司', '惠州'],
        [2018, 22, '广州证券股份有限公司', '联讯证券股份有限公司', '惠州'],
        [2019, 22, '广州证券股份有限公司', '粤开证券股份有限公司', '惠州'],
        [2020, 23, '中信证券华南股份有限公司', '粤开证券股份有限公司', '广州'],
        [2021, 22, '中信证券华南股份有限公司', '粤开证券股份有限公司', '广州'],
      ]) {
        await page.goto(base + '/tools/broker_rank/?year=' + year + brokerAreaQuery('广东'));
        await page.waitForFunction(y => !document.querySelector('#editions').disabled && document.querySelector('#editions').value === String(y), year);
        await assertGuangdongProvince(page, year);

        const names = ['广发证券股份有限公司', '万联证券股份有限公司', thirdGuangzhou, '广发证券资产管理（广东）有限公司', '东莞证券股份有限公司', changedName];
        const before = await Promise.all(names.map(name => company(name).locator('td:first-child,td[data-metric],td.rank-delta').allTextContents()));
        await selectBrokerArea(page, '深圳');
        assert.equal(await rows.count(), shenzhen);
        for (const [city, expected] of [
          ['广州', [...names.slice(0, 3), ...(changedCity === '广州' ? [changedName] : [])]],
          ['珠海', [names[3]]],
          ['东莞', [names[4]]],
          ...(changedCity === '惠州' ? [['惠州', [changedName]]] : []),
        ]) {
          await selectBrokerArea(page, city);
          assert.deepEqual((await rows.locator('.bank-name').allTextContents()).sort(), [...expected].sort());
          for (const name of expected) assert.equal(await company(name).locator('button .row-region').innerText(), testAreaLabel(city));
        }
        await region.selectOption('');
        assert.deepEqual(await Promise.all(names.map(name => company(name).locator('td:first-child,td[data-metric],td.rank-delta').allTextContents())), before);
        if (year === 2019 || year === 2020) {
          await search.fill(changedCity);
          const row = company(changedName);
          assert.equal(await row.locator('button .row-region').innerText(), testAreaLabel(changedCity));
          await row.getByRole('button').click();
          const drawer = page.locator('#issuerDetail[open]');
          const label = drawer.locator('.detail-company-profile dt').getByText('所在地区', { exact: true });
          assert.equal(await label.evaluate(e => e.nextElementSibling.textContent), changedCity);
          await clickDialogClose(drawer.getByRole('button', { name: '关闭详情' }));
          await drawer.waitFor({ state: 'hidden' });
          await search.fill('');
        }
      }
      for (const [year, shenzhen, assetManagerRanked] of [
        [2022, 22, null], [2023, 22, false], [2024, 23, true],
      ]) {
        await page.goto(base + '/tools/broker_rank/?year=' + year + brokerAreaQuery('广东'));
        await page.waitForFunction(y => !document.querySelector('#editions').disabled && document.querySelector('#editions').value === String(y), year);
        await assertGuangdongProvince(page, year);

        const wlAsset = '万联证券资产管理（广东）有限公司';
        const gz = ['万联证券股份有限公司', '中信证券华南股份有限公司', '广发证券股份有限公司', '粤开证券股份有限公司'];
        if (assetManagerRanked !== null) gz.push(wlAsset);
        await selectBrokerArea(page, '深圳');
        assert.equal(await rows.count(), shenzhen);
        for (const [city, names] of [
          ['广州', gz], ['珠海', ['广发证券资产管理（广东）有限公司']], ['东莞', ['东莞证券股份有限公司']],
        ]) {
          await selectBrokerArea(page, city);
          assert.deepEqual((await rows.locator('.bank-name').allTextContents()).sort(), [...names].sort());
          for (const name of names) assert.equal(await company(name).locator('button .row-region').innerText(), testAreaLabel(city));
        }
        await selectBrokerArea(page, '广州');
        if (assetManagerRanked !== null) {
          const row = company(wlAsset);
          const rank = await row.locator('.rank-value').innerText();
          if (assetManagerRanked) assert.match(rank, /^\d+$/);
          else assert.equal(rank, '—');
          await row.getByRole('button').click();
          const drawer = page.locator('#issuerDetail[open]');
          const area = drawer.locator('.detail-company-profile dt').getByText('所在地区', { exact: true });
          assert.equal(await area.evaluate(e => e.nextElementSibling.textContent), '广州');
          await clickDialogClose(drawer.getByRole('button', { name: '关闭详情' }));
          await drawer.waitFor({ state: 'hidden' });
        } else assert.equal(await company(wlAsset).count(), 0);
      }
      for (const year of [2005, 2010, 2025]) {
        await page.goto(base + '/tools/broker_rank/?year=' + year + brokerAreaQuery('广东'));
        await page.waitForFunction(y => !document.querySelector('#editions').disabled && document.querySelector('#editions').value === String(y), year);
        await assertGuangdongProvince(page, year);

        if (year === 2010) {
          await selectBrokerArea(page, '深圳');
          assert.equal(await rows.count(), 17);
          const zhongcheng = company('众成证券经纪有限公司');
          assert.equal(await zhongcheng.locator('button .row-region').innerText(), '广东 · 深圳');
          assert.match(await zhongcheng.locator('.rank-value').innerText(), /^\d+$/);
        } else {
          const zhuhai = year === 2005 ? ['广发证券股份有限公司', '第一证券有限公司'] : ['广发证券资产管理（广东）有限公司'];
          await selectBrokerArea(page, '珠海');
          assert.deepEqual((await rows.locator('.bank-name').allTextContents()).sort(), [...zhuhai].sort());
          const firm = company(zhuhai.at(-1));
          assert.equal(await firm.locator('button .row-region').innerText(), '广东 · 珠海');
          if (year === 2005) assert.equal(await firm.locator('.rank-value').innerText(), '—');
          await firm.getByRole('button').click();
          const drawer = page.locator('#issuerDetail[open]');
          const area = drawer.locator('.detail-company-profile dt').getByText('所在地区', { exact: true });
          assert.equal(await area.evaluate(e => e.nextElementSibling.textContent), '珠海');
          await clickDialogClose(drawer.getByRole('button', { name: '关闭详情' }));
          await drawer.waitFor({ state: 'hidden' });
          if (year === 2025) {
            await selectBrokerArea(page, '广州');
            assert.deepEqual((await rows.locator('.bank-name').allTextContents()).sort(), [
              '中信证券华南股份有限公司', '万联证券股份有限公司', '万联证券资产管理（广东）有限公司',
              '广发证券股份有限公司', '粤开证券股份有限公司',
            ].sort());
            await selectBrokerArea(page, '东莞');
            assert.deepEqual(await rows.locator('.bank-name').allTextContents(), ['东莞证券股份有限公司']);
          }
        }
      }
      for (const year of [2012, 2013, 2014, 2015, 2016, 2017]) {
        await page.goto(base + '/tools/broker_rank/?year=' + year);
        await page.waitForFunction(y => !document.querySelector('#editions').disabled && document.querySelector('#editions').value === String(y), year);
        await selectBrokerArea(page, '江苏');
        assert.equal(await region.inputValue(), '江苏');
        assert.equal(new URL(page.url()).searchParams.get('province'), '江苏');
        const firm = company('东吴证券股份有限公司');
        assert.equal(await firm.locator('button .row-region').innerText(), '江苏 · 苏州');
        const rank = await firm.locator('.rank-value').innerText();
        await page.locator('#regionCityFilter').selectOption('苏州');
        assert.equal(await page.locator('#regionCityFilter').inputValue(), '苏州');
        assert.equal(new URL(page.url()).searchParams.get('city'), '苏州');
        assert.equal(await firm.count(), 1);
        assert.equal(await firm.locator('.rank-value').innerText(), rank);
      }
      for (const [year, name, province, city, rank, revenue] of [
        [2010, '太平洋证券股份有限公司', '云南', '昆明', '66', ''],
        [2010, '东吴证券股份有限公司', '江苏', '苏州', '30', ''],
        [2010, '长江证券股份有限公司', '湖北', '武汉', '19', ''],
        [2010, '西部证券股份有限公司', '陕西', '西安', '34', ''],
        [2010, '中信万通证券有限责任公司', '山东', '青岛', '29', ''],
        [2010, '国盛证券有限责任公司', '江西', '南昌', '71', ''],
        [2010, '财通证券有限责任公司', '浙江', '杭州', '41', ''],
        [2010, '东海证券有限责任公司', '江苏', '常州', '26', ''],
        [2010, '南京证券有限责任公司', '江苏', '南京', '', ''],
        [2010, '国海证券有限责任公司', '广西', '南宁', '', ''],
        [2010,"华龙证券有限责任公司","甘肃","兰州","64",""],
        [2010,"红塔证券股份有限公司","云南","昆明","51",""],
        [2010,"财达证券有限责任公司","河北","石家庄","32",""],
        [2010,"中天证券有限责任公司","辽宁","沈阳","88",""],
        [2010,"厦门证券有限公司","福建","厦门","90",""],
        [2010,"江海证券有限公司","黑龙江","哈尔滨","68",""],
        [2010,"日信证券有限责任公司","内蒙古","呼和浩特","97",""],
        [2010,"广发华福证券有限责任公司","福建","福州","56",""],
        [2010,"大通证券股份有限公司","辽宁","大连","75",""],
        [2010,"浙商证券有限责任公司","浙江","杭州","36",""],
        [2010,"财富证券有限责任公司","湖南","长沙","67",""],
        [2010,"国联证券股份有限公司","江苏","无锡","52",""],
        [2010,"湘财证券有限责任公司","湖南","长沙","53",""],
        [2010,"宏源证券股份有限公司","新疆","乌鲁木齐","18",""],
        [2010,"华安证券有限责任公司","安徽","合肥","49",""],
        [2010,"中信金通证券有限责任公司","浙江","杭州","28",""],
        [2010,"恒泰证券股份有限公司","内蒙古","呼和浩特","54",""],
        [2010,"华西证券有限责任公司","四川","成都","23",""],
        [2010,"川财证券经纪有限公司","四川","成都","100",""],
        [2010,"和兴证券经纪有限责任公司","四川","成都","77",""],
        [2010,"大同证券经纪有限责任公司","山西","大同","79",""],
        [2011,"宏源证券股份有限公司","新疆","乌鲁木齐","18",""],
        [2011,"中信证券（浙江）有限责任公司","浙江","杭州","26",""],
        [2011,"南京证券有限责任公司","江苏","南京","40",""],
        [2011,"湘财证券有限责任公司","湖南","长沙","55",""],
        [2011,"红塔证券股份有限公司","云南","昆明","64",""],
        [2011,"华福证券有限责任公司","福建","福州","65",""],
        [2011,"大通证券股份有限公司","辽宁","大连","76",""],
        [2011,"大同证券经纪有限责任公司","山西","大同","81",""],
        [2011,"厦门证券有限公司","福建","厦门","92",""],
        [2011,"中天证券有限责任公司","辽宁","沈阳","93",""],
        [2011,"华西证券有限责任公司","四川","成都","23",""],
        [2011,"浙商证券有限责任公司","浙江","杭州","32",""],
        [2011,"西部证券股份有限公司","陕西","西安","37",""],
        [2011,"财通证券有限责任公司","浙江","杭州","46",""],
        [2011,"华龙证券有限责任公司","甘肃","兰州","54",""],
        [2011,"华安证券有限责任公司","安徽","合肥","57",""],
        [2011,"恒泰证券股份有限公司","内蒙古","呼和浩特","59",""],
        [2011,"国盛证券有限责任公司","江西","南昌","75",""],
        [2011,"江海证券有限公司","黑龙江","哈尔滨","85",""],
        [2011,"日信证券有限责任公司","内蒙古","呼和浩特","104",""],
        [2012,"大通证券股份有限公司","辽宁","大连","71",""],
        [2012,"中天证券有限责任公司","辽宁","沈阳","85",""],
        [2012,"中信万通证券有限责任公司","山东","青岛","58",""],
        [2012,"红塔证券股份有限公司","云南","昆明","72",""],
        [2012,"大同证券经纪有限责任公司","山西","大同","87",""],
        [2012,"华福证券有限责任公司","福建","福州","55",""],
        [2012,"国盛证券有限责任公司","江西","南昌","74",""],
        [2012,"东北证券股份有限公司","吉林","长春","30",""],
        [2012,"中航证券有限公司","江西","南昌","66",""],
        [2012,"财富证券有限责任公司","湖南","长沙","69",""],
        [2013,"华西证券有限责任公司","四川","成都","24",""],
        [2013,"恒泰证券股份有限公司","内蒙古","呼和浩特","41",""],
        [2013,"华福证券有限责任公司","福建","福州","48",""],
        [2013,"华安证券股份有限公司","安徽","合肥","52",""],
        [2013,"国联证券股份有限公司","江苏","无锡","53",""],
        [2013,"华龙证券有限责任公司","甘肃","兰州","60",""],
        [2013,"红塔证券股份有限公司","云南","昆明","66",""],
        [2013,"江海证券有限公司","黑龙江","哈尔滨","69",""],
        [2013,"大同证券经纪有限责任公司","山西","大同","85",""],
        [2013,"日信证券有限责任公司","内蒙古","呼和浩特","98",""],
        [2012,"开源证券有限责任公司","陕西","西安","99",""],
        [2012,"华龙证券有限责任公司","甘肃","兰州","60",""],
        [2012,"湘财证券有限责任公司","湖南","长沙","42",""],
        [2012,"中信证券（浙江）有限责任公司","浙江","杭州","32",""],
        [2012,"浙商证券股份有限公司","浙江","杭州","40",""],
        [2012,"华西证券有限责任公司","四川","成都","23",""],
        [2012,"恒泰长财证券有限责任公司","吉林","长春","100",""],
        [2012,"江海证券有限公司","黑龙江","哈尔滨","70",""],
        [2012,"日信证券有限责任公司","内蒙古","呼和浩特","88",""],
        [2012,"恒泰证券股份有限公司","内蒙古","呼和浩特","59",""],
        [2013,"财达证券有限责任公司","河北","石家庄","43",""],
        [2013,"财富证券有限责任公司","湖南","长沙","70",""],
        [2013,"西部证券股份有限公司","陕西","西安","42",""],
        [2013,"中航证券有限公司","江西","南昌","74",""],
        [2013,"中天证券有限责任公司","辽宁","沈阳","93",""],
        [2013,"东海证券股份有限公司","江苏","常州","38",""],
        [2013,"浙商证券股份有限公司","浙江","杭州","33",""],
        [2013,"恒泰长财证券有限责任公司","吉林","长春","107",""],
        [2013,"华创证券有限责任公司","贵州","贵阳","62",""],
        [2013,"开源证券有限责任公司","陕西","西安","103",""],
        [2014,"恒泰长财证券有限责任公司","吉林","长春","112",""],
        [2014,"大同证券经纪有限责任公司","山西","大同","85",""],
        [2014,"东海证券股份有限公司","江苏","常州","27",""],
        [2014,"红塔证券股份有限公司","云南","昆明","62",""],
        [2014,"华福证券有限责任公司","福建","福州","49",""],
        [2014,"齐鲁证券有限公司","山东","济南","12",""],
        [2014,"中原证券股份有限公司","河南","郑州","42",""],
        [2014,"国盛证券有限责任公司","江西","南昌","73",""],
        [2014,"日信证券有限责任公司","内蒙古","呼和浩特","84",""],
        [2014,"中天证券有限责任公司","辽宁","沈阳","90",""],
        [2014,"方正证券股份有限公司","湖南","长沙","16",""],
        [2014,"恒泰证券股份有限公司","内蒙古","呼和浩特","43",""],
        [2014,"华安证券股份有限公司","安徽","合肥","47",""],
        [2014,"江海证券有限公司","黑龙江","哈尔滨","61",""],
        [2014,"中航证券有限公司","江西","南昌","69",""],
        [2014,"中信证券（浙江）有限责任公司","浙江","杭州","29",""],
        [2014,"湘财证券股份有限公司","湖南","长沙","36",""],
        [2014,"财富证券有限责任公司","湖南","长沙","60",""],
        [2014,"华创证券有限责任公司","贵州","贵阳","65",""],
        [2014,"西藏同信证券股份有限公司","西藏","拉萨","75",""],
        [2014, '浙商证券股份有限公司', '浙江', '杭州', '39', '18.67'],
        [2015,"兴业证券股份有限公司","福建","福州","15",""],
        [2015,"国金证券股份有限公司","四川","成都","20",""],
        [2015,"华西证券股份有限公司","四川","成都","24",""],
        [2015,"西部证券股份有限公司","陕西","西安","26",""],
        [2015,"财通证券股份有限公司","浙江","杭州","30",""],
        [2015,"东海证券股份有限公司","江苏","常州","32",""],
        [2015,"华福证券有限责任公司","福建","福州","42",""],
        [2015,"国盛证券有限责任公司","江西","南昌","66",""],
        [2015,"川财证券有限责任公司","四川","成都","93",""],
        [2015,"九州证券有限公司","青海","西宁","99",""],
        [2015,"华林证券有限责任公司","西藏","拉萨","68",""],
        [2015,"西藏同信证券股份有限公司","西藏","拉萨","80",""],
        [2015,"恒泰证券股份有限公司","内蒙古","呼和浩特","35",""],
        [2015,"恒泰长财证券有限责任公司","吉林","长春","115",""],
        [2015,"大同证券有限责任公司","山西","大同","88",""],
        [2015,"红塔证券股份有限公司","云南","昆明","69",""],
        [2015,"中泰证券股份有限公司","山东","济南","11",""],
        [2015,"日信证券有限责任公司","内蒙古","呼和浩特","91",""],
        [2015,"中邮证券有限责任公司","陕西","西安","106",""],
        [2015,"江海证券有限公司","黑龙江","哈尔滨","62",""],
        [2015, '浙商证券股份有限公司', '浙江', '杭州', '34', '43.67'],
        [2016,"西部证券股份有限公司","陕西","西安","30",""],
        [2016,"国元证券股份有限公司","安徽","合肥","32",""],
        [2016,"江海证券有限公司","黑龙江","哈尔滨","69",""],
        [2016,"财通证券股份有限公司","浙江","杭州","28",""],
        [2016,"华龙证券股份有限公司","甘肃","兰州","67",""],
        [2016,"国盛证券有限责任公司","江西","南昌","70",""],
        [2016,"华西证券股份有限公司","四川","成都","36",""],
        [2016,"恒泰证券股份有限公司","内蒙古","呼和浩特","54",""],
        [2016,"湘财证券股份有限公司","湖南","长沙","55",""],
        [2016,"中航证券有限公司","江西","南昌","83",""],
        [2016,"财富证券有限责任公司","湖南","长沙","68",""],
        [2016,"中天证券股份有限公司","辽宁","沈阳","112",""],
        [2016,"恒泰长财证券有限责任公司","吉林","长春","116",""],
        [2016,"中邮证券有限责任公司","陕西","西安","121",""],
        [2016,"申万宏源证券承销保荐有限责任公司","新疆","乌鲁木齐","77",""],
        [2016,"开源证券股份有限公司","陕西","西安","78",""],
        [2016,"川财证券有限责任公司","四川","成都","102",""],
        [2016,"大同证券有限责任公司","山西","大同","109",""],
        [2016,"申万宏源西部证券有限公司","新疆","乌鲁木齐","65",""],
        [2016,"华林证券股份有限公司","西藏","拉萨","66",""],
        [2016, '浙商证券股份有限公司', '浙江', '杭州', '34', '26.92'],
        [2017,"兴业证券股份有限公司","福建","福州","12",""],
        [2017,"方正证券股份有限公司","湖南","长沙","20",""],
        [2017,"恒泰证券股份有限公司","内蒙古","呼和浩特","39",""],
        [2017,"东海证券股份有限公司","江苏","常州","41",""],
        [2017,"华福证券有限责任公司","福建","福州","45",""],
        [2017,"华龙证券股份有限公司","甘肃","兰州","60",""],
        [2017,"江海证券有限公司","黑龙江","哈尔滨","62",""],
        [2017,"国盛证券有限责任公司","江西","南昌","63",""],
        [2017,"太平洋证券股份有限公司","云南","昆明","64",""],
        [2017,"财富证券有限责任公司","湖南","长沙","65",""],
        [2017,"开源证券股份有限公司","陕西","西安","78",""],
        [2017,"红塔证券股份有限公司","云南","昆明","81",""],
        [2017,"中邮证券有限责任公司","陕西","西安","110",""],
        [2017,"恒泰长财证券有限责任公司","吉林","长春","119",""],
        [2017,"中天证券股份有限公司","辽宁","沈阳","126",""],
        [2017,"申万宏源西部证券有限公司","新疆","乌鲁木齐","77",""],
        [2017,"中航证券有限公司","江西","南昌","86",""],
        [2017,"国融证券股份有限公司","内蒙古","呼和浩特","94",""],
        [2017,"大同证券有限责任公司","山西","大同","105",""],
        [2017,"川财证券有限责任公司","四川","成都","112",""],
        [2017, '浙商证券股份有限公司', '浙江', '杭州', '33', '23.98'],
        [2015, '华泰证券股份有限公司', '江苏', '南京', '8', '216.11'],
        [2016, '华泰证券股份有限公司', '江苏', '南京', '9', '111.10'],
        [2017, '华泰证券股份有限公司', '江苏', '南京', '3', '155.53'],
        [2018,"中泰证券股份有限公司","山东","济南","15",""],
        [2018,"兴业证券股份有限公司","福建","福州","16",""],
        [2018,"方正证券股份有限公司","湖南","长沙","17",""],
        [2018,"长江证券股份有限公司","湖北","武汉","19",""],
        [2018,"天风证券股份有限公司","湖北","武汉","31",""],
        [2018,"西藏东方财富证券股份有限公司","西藏","拉萨","39",""],
        [2018,"红塔证券股份有限公司","云南","昆明","61",""],
        [2018,"华林证券股份有限公司","西藏","拉萨","65",""],
        [2018,"申万宏源证券承销保荐有限责任公司","新疆","乌鲁木齐","108",""],
        [2018,"恒泰长财证券有限责任公司","吉林","长春","125",""],
        [2018,"国元证券股份有限公司","安徽","合肥","32",""],
        [2018,"华福证券有限责任公司","福建","福州","42",""],
        [2018,"江海证券有限公司","黑龙江","哈尔滨","55",""],
        [2018,"东海证券股份有限公司","江苏","常州","57",""],
        [2018,"中信证券（山东）有限责任公司","山东","青岛","59",""],
        [2018,"申万宏源西部证券有限公司","新疆","乌鲁木齐","71",""],
        [2018,"中航证券有限公司","江西","南昌","80",""],
        [2018,"国融证券股份有限公司","内蒙古","呼和浩特","81",""],
        [2018,"中邮证券有限责任公司","陕西","西安","97",""],
        [2018,"大同证券有限责任公司","山西","大同","109",""],
        [2018, '华泰证券股份有限公司', '江苏', '南京', '5', '107.48'],
        [2019,"兴业证券股份有限公司","福建","福州","15",""],
        [2019,"中泰证券股份有限公司","山东","济南","16",""],
        [2019,"长江证券股份有限公司","湖北","武汉","18",""],
        [2019,"方正证券股份有限公司","湖南","长沙","19",""],
        [2019,"西藏东方财富证券股份有限公司","西藏","拉萨","33",""],
        [2019,"华福证券有限责任公司","福建","福州","40",""],
        [2019,"恒泰证券股份有限公司","内蒙古","呼和浩特","41",""],
        [2019,"开源证券股份有限公司","陕西","西安","44",""],
        [2019,"国盛证券有限责任公司","江西","南昌","49",""],
        [2019,"太平洋证券股份有限公司","云南","昆明","52",""],
        [2019,"江海证券有限公司","黑龙江","哈尔滨","59",""],
        [2019,"财富证券有限责任公司","湖南","长沙","60",""],
        [2019,"华龙证券股份有限公司","甘肃","兰州","61",""],
        [2019,"东海证券股份有限公司","江苏","常州","62",""],
        [2019,"中信证券（山东）有限责任公司","山东","青岛","72",""],
        [2019,"中航证券有限公司","江西","南昌","74",""],
        [2019,"财通证券资产管理有限公司","浙江","杭州","78",""],
        [2019,"国融证券股份有限公司","内蒙古","呼和浩特","79",""],
        [2019,"华林证券股份有限公司","西藏","拉萨","81",""],
        [2019,"申万宏源西部证券有限公司","新疆","乌鲁木齐","82",""],
        [2019, '华泰证券股份有限公司', '江苏', '南京', '', ''],
        [2020,"华泰证券股份有限公司","江苏","南京","9",""],
        [2020,"兴业证券股份有限公司","福建","福州","16",""],
        [2020,"长江证券股份有限公司","湖北","武汉","18",""],
        [2020,"方正证券股份有限公司","湖南","长沙","19",""],
        [2020,"东方财富证券股份有限公司","西藏","拉萨","24",""],
        [2020,"国元证券股份有限公司","安徽","合肥","29",""],
        [2020,"天风证券股份有限公司","湖北","武汉","33",""],
        [2020,"开源证券股份有限公司","陕西","西安","41",""],
        [2020,"恒泰证券股份有限公司","内蒙古","呼和浩特","53",""],
        [2020,"中信证券（山东）有限责任公司","山东","青岛","55",""],
        [2020,"财信证券有限责任公司","湖南","长沙","56",""],
        [2020,"江海证券有限公司","黑龙江","哈尔滨","61",""],
        [2020,"中原证券股份有限公司","河南","郑州","63",""],
        [2020,"中航证券有限公司","江西","南昌","66",""],
        [2020,"华龙证券股份有限公司","甘肃","兰州","67",""],
        [2020,"华林证券股份有限公司","西藏","拉萨","75",""],
        [2020,"申万宏源西部证券有限公司","新疆","乌鲁木齐","77",""],
        [2020,"财通证券资产管理有限公司","浙江","杭州","79",""],
        [2020,"中天国富证券有限公司","贵州","贵阳","84",""],
        [2020,"国融证券股份有限公司","内蒙古","呼和浩特","87",""],
        [2021,"兴业证券股份有限公司","福建","福州","15",""],
        [2021,"东方财富证券股份有限公司","西藏","拉萨","18",""],
        [2021,"方正证券股份有限公司","湖南","长沙","19",""],
        [2021,"长江证券股份有限公司","湖北","武汉","21",""],
        [2021,"国元证券股份有限公司","安徽","合肥","26",""],
        [2021,"华福证券有限责任公司","福建","福州","35",""],
        [2021,"国海证券股份有限公司","广西","桂林","40",""],
        [2021,"中原证券股份有限公司","河南","郑州","42",""],
        [2021,"天风证券股份有限公司","湖北","武汉","44",""],
        [2021,"财信证券股份有限公司","湖南","长沙","46",""],
        [2021,"开源证券股份有限公司","陕西","西安","47",""],
        [2021,"财达证券股份有限公司","河北","石家庄","53",""],
        [2021,"国盛证券有限责任公司","江西","南昌","60",""],
        [2021,"中航证券有限公司","江西","南昌","64",""],
        [2021,"恒泰证券股份有限公司","内蒙古","呼和浩特","65",""],
        [2021,"财通证券资产管理有限公司","浙江","杭州","70",""],
        [2021,"申万宏源西部证券有限公司","新疆","乌鲁木齐","71",""],
        [2021,"江海证券有限公司","黑龙江","哈尔滨","75",""],
        [2021,"申万宏源证券承销保荐有限责任公司","新疆","乌鲁木齐","82",""],
        [2021,"万和证券股份有限公司","海南","海口","87",""],
        ...[2021, 2022, 2023, 2024, 2025].map(year => [year, '华泰证券股份有限公司', '江苏', '南京', '', '']),
        [2021, '国融证券股份有限公司', '内蒙古', '呼和浩特', '76', ''],
        [2023, '国融证券股份有限公司', '内蒙古', '呼和浩特', '83', ''],
        [2025, '国融证券股份有限公司', '内蒙古', '呼和浩特', '84', ''],
      ]) {
        await page.goto(base + '/tools/broker_rank/?year=' + year + '&metric=revenue&dir=desc');
        await page.waitForFunction(y => {
          const select = document.querySelector('#editions');
          return select && !select.disabled && select.value === String(y);
        }, year);
        const firm = company(name);
        const expectedRegion = city ? province + ' · ' + city : province;
        const citySelect = page.locator('#regionCityFilter');
        await firm.waitFor();
        const originalRank = await firm.locator('.rank-value').innerText();
        const originalRevenue = await firm.locator('td[data-metric=revenue]').innerText();
        if (rank) assert.equal(originalRank, rank);
        if (revenue) assert.equal(originalRevenue, revenue);
        await selectBrokerArea(page, province);
        assert.equal(await region.inputValue(), province);
        assert.equal(new URL(page.url()).searchParams.get('province'), province);
        assert.equal(await firm.locator('.row-region').innerText(), expectedRegion);
        if (city) {
          await citySelect.selectOption(city);
          assert.equal(await citySelect.inputValue(), city);
          assert.equal(new URL(page.url()).searchParams.get('city'), city);
        }
        assert.equal(await firm.count(), 1);
        assert.equal(await firm.locator('.row-region').innerText(), expectedRegion);
        assert.equal(await firm.locator('.rank-value').innerText(), originalRank);
        assert.equal(await firm.locator('td[data-metric=revenue]').innerText(), originalRevenue);
      }

      // Load each edition once and group exact row assertions by province and city.
      const auditedRegisteredCities = [
        [2005,"河南","许昌","中原证券股份有限公司","20"],
        [2005,"福建","福州","广发华福证券有限责任公司","30"],
        [2005,"四川","成都","国金证券有限责任公司","35"],
        [2005,"浙江","杭州","财通证券经纪有限责任公司","44"],
        [2005,"云南","昆明","太平洋证券有限责任公司","47"],
        [2005,"黑龙江","哈尔滨","江海证券经纪有限责任公司","—"],
        [2005,"江苏","南京","信泰证券有限责任公司","—"],
        [2005,"江苏","苏州","中期证券经纪有限责任公司","—"],
        [2005,"黑龙江","哈尔滨","天元证券经纪有限责任公司","—"],
        [2010,"吉林","长春","恒泰长财证券有限责任公司","92"],
        [2005,"山西","大同","大同证券经纪有限责任公司","—"],
        [2005,"山东","济南","齐鲁证券有限公司","31"],
        [2006,"山西","大同","大同证券经纪有限责任公司","71"],
        [2006,"江苏","南京","信泰证券有限责任公司","—"],
        [2011,"陕西","西安","开源证券有限责任公司","100"],
        [2010,"海南","海口","万和证券经纪有限公司","101"],
        [2010,"贵州","贵阳","华创证券有限责任公司","70"],
        [2011,"海南","海口","万和证券有限责任公司","101"],
        [2011,"贵州","贵阳","华创证券有限责任公司","66"],
        [2011,"辽宁","沈阳","诚浩证券有限责任公司","102"],
        [2011,"四川","成都","川财证券经纪有限公司","98"],
        [2011,"四川","成都","和兴证券经纪有限责任公司","77"],
        [2012,"四川","成都","宏信证券有限责任公司","81"],
        [2013,"四川","成都","宏信证券有限责任公司","81"],
        [2013,"辽宁","沈阳","诚浩证券有限责任公司","—"],
        [2010,"青海","西宁","天源证券经纪有限公司","98"],
        [2010,"陕西","西安","中邮证券有限责任公司","93"],
        [2011,"陕西","西安","中邮证券有限责任公司","108"],
        [2012,"江苏","无锡","华英证券有限责任公司","96"],
        [2013,"浙江","杭州","财通证券股份有限公司","34"],
        [2005,"海南","海口","万和证券经纪有限公司","58"],
        [2005,"陕西","西安","西安华弘证券经纪有限责任公司","65"],
        [2005,"江西","南昌","国盛证券有限责任公司","71"],
        [2005,"河北","石家庄","河北证券有限责任公司","—"],
        [2005,"湖南","长沙","泰阳证券有限责任公司","—"],
        [2005,"陕西","西安","健桥证券股份有限公司","—"],
        [2005,"浙江","杭州","方正证券有限责任公司","—"],
        [2005,"新疆","乌鲁木齐","新疆证券有限责任公司","—"],
        [2009,"河南","许昌","中原证券股份有限公司","32"],
        [2010,"河南","郑州","中原证券股份有限公司","39"],
        [2010,"湖南","长沙","方正证券股份有限公司","21"],
        [2010,"西藏","拉萨","西藏同信证券有限责任公司","82"],
        [2010,"辽宁","沈阳","诚浩证券有限责任公司","104"],
        [2010,"陕西","西安","开源证券有限责任公司","103"],
        [2011,"吉林","长春","恒泰长财证券有限责任公司","94"],
        [2011,"山东","济南","齐鲁证券有限公司","14"],
        [2011,"山东","青岛","中信万通证券有限责任公司","45"],
        [2011,"江苏","常州","东海证券有限责任公司","33"],
        [2011,"江苏","无锡","华英证券有限责任公司","—"],
        [2011,"江西","南昌","中航证券有限公司","58"],
        [2011,"河南","郑州","中原证券股份有限公司","50"],
        [2011,"海南","海口","金元证券股份有限公司","72"],
        [2011,"湖南","长沙","方正证券股份有限公司","25"],
        [2011,"湖南","长沙","财富证券有限责任公司","71"],
        [2011,"西藏","拉萨","西藏同信证券有限责任公司","83"],
        [2011,"青海","西宁","天源证券经纪有限公司","97"],
        [2012,"四川","成都","川财证券经纪有限公司","104"],
        [2012,"安徽","合肥","华安证券股份有限公司","48"],
        [2012,"新疆","乌鲁木齐","宏源证券股份有限公司","11"],
        [2012,"海南","海口","金元证券股份有限公司","63"],
        [2012,"海南","海口","万和证券有限责任公司","108"],
        [2012,"西藏","拉萨","西藏同信证券有限责任公司","78"],
        [2012,"贵州","贵阳","华创证券有限责任公司","68"],
        [2012,"陕西","西安","中邮证券有限责任公司","109"],
        [2012,"青海","西宁","天源证券有限公司","103"],
        [2013,"四川","成都","川财证券有限责任公司","99"],
        [2013,"山东","济南","齐鲁证券有限公司","12"],
        [2013,"江苏","无锡","华英证券有限责任公司","105"],
        [2013,"河南","郑州","中原证券股份有限公司","40"],
        [2013,"浙江","杭州","浙江浙商证券资产管理有限公司","—"],
        [2013,"海南","海口","金元证券股份有限公司","67"],
        [2013,"海南","海口","万和证券有限责任公司","109"],
        [2013,"湖北","武汉","长江证券股份有限公司","17"],
        [2013,"湖南","长沙","湘财证券股份有限公司","55"],
        [2013,"西藏","拉萨","西藏同信证券股份有限公司","83"],
        [2013,"陕西","西安","中邮证券有限责任公司","104"],
        [2013,"青海","西宁","天源证券有限公司","108"],
        [2014,"四川","成都","华西证券股份有限公司","23"],
        [2014,"四川","成都","宏信证券有限责任公司","72"],
        [2014,"四川","成都","川财证券有限责任公司","93"],
        [2014,"江苏","无锡","华英证券有限责任公司","103"],
        [2014,"浙江","杭州","浙江浙商证券资产管理有限公司","99"],
        [2014,"海南","海口","万和证券有限责任公司","107"],
        [2014,"甘肃","兰州","华龙证券股份有限公司","58"],
        [2014,"福建","福州","兴证证券资产管理有限公司","—"],
        [2014,"陕西","西安","开源证券股份有限公司","92"],
        [2014,"陕西","西安","中邮证券有限责任公司","101"],
        [2014,"青海","西宁","天源证券有限公司","106"],
        [2015,"新疆","乌鲁木齐","申万宏源西部证券有限公司","—"],
        [2015,"江苏","无锡","华英证券有限责任公司","111"],
        [2015,"江西","南昌","中航证券有限公司","64"],
        [2015,"浙江","杭州","浙江浙商证券资产管理有限公司","97"],
        [2015,"浙江","杭州","财通证券资产管理有限公司","100"],
        [2015,"浙江","杭州","金通证券有限责任公司","119"],
        [2015,"海南","海口","万和证券有限责任公司","110"],
        [2015,"湖南","长沙","方正证券股份有限公司","14"],
        [2015,"湖南","长沙","湘财证券股份有限公司","44"],
        [2015,"湖南","长沙","财富证券有限责任公司","59"],
        [2015,"甘肃","兰州","华龙证券股份有限公司","58"],
        [2015,"福建","福州","兴证证券资产管理有限公司","89"],
        [2015,"辽宁","沈阳","中天证券有限责任公司","90"],
        [2015,"陕西","西安","开源证券股份有限公司","92"],
        [2016,"内蒙古","呼和浩特","国融证券股份有限公司","97"],
        [2016,"江苏","无锡","华英证券有限责任公司","111"],
        [2016,"浙江","杭州","财通证券资产管理有限公司","90"],
        [2016,"浙江","杭州","浙江浙商证券资产管理有限公司","99"],
        [2016,"浙江","杭州","金通证券有限责任公司","125"],
        [2016,"海南","海口","金元证券股份有限公司","91"],
        [2016,"海南","海口","万和证券股份有限公司","120"],
        [2016,"福建","福州","兴证证券资产管理有限公司","94"],
        [2016,"贵州","贵阳","海际证券有限责任公司","123"],
        [2016,"青海","西宁","九州证券股份有限公司","89"],
        [2017,"四川","成都","宏信证券有限责任公司","89"],
        [2017,"山东","济南","中泰证券股份有限公司","16"],
        [2017,"新疆","乌鲁木齐","申万宏源证券承销保荐有限责任公司","92"],
        [2017,"江苏","无锡","华英证券有限责任公司","122"],
        [2017,"浙江","杭州","财通证券资产管理有限公司","87"],
        [2017,"浙江","杭州","浙江浙商证券资产管理有限公司","108"],
        [2017,"浙江","杭州","金通证券有限责任公司","127"],
        [2017,"海南","海口","金元证券股份有限公司","88"],
        [2017,"海南","海口","万和证券股份有限公司","117"],
        [2017,"湖北","武汉","长江证券股份有限公司","18"],
        [2017,"湖北","武汉","天风证券股份有限公司","32"],
        [2017,"福建","福州","兴证证券资产管理有限公司","103"],
        [2017,"西藏","拉萨","西藏东方财富证券股份有限公司","51"],
        [2017,"西藏","拉萨","华林证券股份有限公司","76"],
        [2017,"贵州","贵阳","中天国富证券有限公司","107"],
        [2017,"辽宁","沈阳","网信证券有限责任公司","—"],
        [2017,"青海","西宁","九州证券股份有限公司","71"],
        [2018,"云南","昆明","太平洋证券股份有限公司","98"],
        [2018,"内蒙古","呼和浩特","恒泰证券股份有限公司","102"],
        [2018,"四川","成都","宏信证券有限责任公司","84"],
        [2018,"四川","成都","川财证券有限责任公司","104"],
        [2018,"江苏","无锡","华英证券有限责任公司","115"],
        [2018,"江西","南昌","国盛证券有限责任公司","99"],
        [2018,"浙江","杭州","财通证券资产管理有限公司","82"],
        [2018,"浙江","杭州","浙江浙商证券资产管理有限公司","113"],
        [2018,"浙江","杭州","金通证券有限责任公司","128"],
        [2018,"海南","海口","金元证券股份有限公司","79"],
        [2018,"海南","海口","万和证券股份有限公司","91"],
        [2018,"湖南","长沙","财富证券有限责任公司","103"],
        [2018,"甘肃","兰州","华龙证券股份有限公司","62"],
        [2018,"福建","福州","兴证证券资产管理有限公司","105"],
        [2018,"贵州","贵阳","华创证券有限责任公司","41"],
        [2018,"贵州","贵阳","中天国富证券有限公司","129"],
        [2018,"辽宁","沈阳","中天证券股份有限公司","114"],
        [2018,"辽宁","沈阳","网信证券有限责任公司","130"],
        [2018,"陕西","西安","开源证券股份有限公司","52"],
        [2018,"青海","西宁","九州证券股份有限公司","85"],
        [2019,"吉林","长春","恒泰长财证券有限责任公司","117"],
        [2019,"四川","成都","宏信证券有限责任公司","87"],
        [2019,"四川","成都","川财证券有限责任公司","112"],
        [2019,"山西","大同","大同证券有限责任公司","116"],
        [2019,"新疆","乌鲁木齐","申万宏源证券承销保荐有限责任公司","100"],
        [2019,"江苏","无锡","华英证券有限责任公司","118"],
        [2019,"浙江","杭州","浙江浙商证券资产管理有限公司","113"],
        [2019,"浙江","杭州","金通证券有限责任公司","129"],
        [2019,"海南","海口","金元证券股份有限公司","93"],
        [2019,"海南","海口","万和证券股份有限公司","102"],
        [2019,"福建","福州","兴证证券资产管理有限公司","119"],
        [2019,"贵州","贵阳","中天国富证券有限公司","92"],
        [2019,"辽宁","沈阳","网信证券有限责任公司","—"],
        [2019,"辽宁","沈阳","中天证券股份有限公司","103"],
        [2019,"陕西","西安","中邮证券有限责任公司","97"],
        [2019,"青海","西宁","九州证券股份有限公司","109"],
        [2020,"吉林","长春","恒泰长财证券有限责任公司","119"],
        [2020,"四川","成都","宏信证券有限责任公司","97"],
        [2020,"四川","成都","川财证券有限责任公司","118"],
        [2020,"山西","大同","大同证券有限责任公司","106"],
        [2020,"新疆","乌鲁木齐","申万宏源证券承销保荐有限责任公司","88"],
        [2020,"江苏","无锡","华英证券有限责任公司","117"],
        [2020,"浙江","杭州","浙江浙商证券资产管理有限公司","111"],
        [2020,"浙江","杭州","金通证券有限责任公司","131"],
        [2020,"海南","海口","金元证券股份有限公司","96"],
        [2020,"海南","海口","万和证券股份有限公司","105"],
        [2020,"福建","福州","兴证证券资产管理有限公司","125"],
        [2020,"辽宁","沈阳","网信证券有限责任公司","—"],
        [2020,"辽宁","沈阳","中天证券股份有限公司","102"],
        [2020,"陕西","西安","中邮证券有限责任公司","99"],
        [2020,"青海","西宁","九州证券股份有限公司","116"],
        [2021,"吉林","长春","恒泰长财证券有限责任公司","123"],
        [2021,"四川","成都","宏信证券有限责任公司","102"],
        [2021,"四川","成都","川财证券有限责任公司","126"],
        [2021,"山西","大同","大同证券有限责任公司","119"],
        [2021,"江苏","无锡","华英证券有限责任公司","106"],
        [2021,"浙江","杭州","浙江浙商证券资产管理有限公司","115"],
        [2021,"浙江","杭州","金通证券有限责任公司","139"],
        [2021,"海南","海口","金元证券股份有限公司","96"],
        [2021,"福建","福州","兴证证券资产管理有限公司","127"],
        [2021,"贵州","贵阳","中天国富证券有限公司","92"],
        [2021,"辽宁","沈阳","中天证券股份有限公司","104"],
        [2021,"辽宁","沈阳","网信证券有限责任公司","136"],
        [2021,"陕西","西安","中邮证券有限责任公司","99"],
        [2021,"青海","西宁","九州证券股份有限公司","114"],
        [2022,"吉林","长春","恒泰长财证券有限责任公司","125"],
        [2022,"四川","成都","宏信证券有限责任公司","107"],
        [2022,"四川","成都","川财证券有限责任公司","118"],
        [2022,"安徽","合肥","国元证券股份有限公司","26"],
        [2022,"山西","大同","大同证券有限责任公司","108"],
        [2022,"新疆","乌鲁木齐","申万宏源西部证券有限公司","64"],
        [2022,"新疆","乌鲁木齐","申万宏源证券承销保荐有限责任公司","68"],
        [2022,"江苏","无锡","华英证券有限责任公司","98"],
        [2022,"河北","石家庄","财达证券股份有限公司","54"],
        [2022,"河南","郑州","中原证券股份有限公司","51"],
        [2022,"浙江","杭州","财通证券资产管理有限公司","55"],
        [2022,"浙江","杭州","浙江浙商证券资产管理有限公司","103"],
        [2022,"浙江","杭州","金通证券有限责任公司","138"],
        [2022,"海南","海口","万和证券股份有限公司","128"],
        [2022,"湖北","武汉","长江证券股份有限公司","22"],
        [2022,"湖北","武汉","天风证券股份有限公司","102"],
        [2022,"湖南","长沙","方正证券股份有限公司","20"],
        [2022,"湖南","长沙","财信证券股份有限公司","46"],
        [2022,"甘肃","兰州","华龙证券股份有限公司","70"],
        [2022,"福建","福州","兴业证券股份有限公司","16"],
        [2022,"福建","福州","兴证证券资产管理有限公司","120"],
        [2022,"西藏","拉萨","东方财富证券股份有限公司","13"],
        [2022,"贵州","贵阳","中天国富证券有限公司","140"],
        [2022,"辽宁","沈阳","中天证券股份有限公司","112"],
        [2022,"辽宁","沈阳","网信证券有限责任公司","133"],
        [2022,"陕西","西安","开源证券股份有限公司","38"],
        [2022,"陕西","西安","中邮证券有限责任公司","99"],
        [2022,"青海","西宁","九州证券股份有限公司","119"],
        [2022,"黑龙江","哈尔滨","江海证券有限公司","139"],
        [2023,"内蒙古","呼和浩特","恒泰证券股份有限公司","70"],
        [2023,"吉林","长春","恒泰长财证券有限责任公司","121"],
        [2023,"四川","成都","宏信证券有限责任公司","104"],
        [2023,"四川","成都","川财证券有限责任公司","111"],
        [2023,"安徽","合肥","国元证券股份有限公司","26"],
        [2023,"山西","大同","大同证券有限责任公司","115"],
        [2023,"新疆","乌鲁木齐","申万宏源西部证券有限公司","69"],
        [2023,"新疆","乌鲁木齐","申万宏源证券承销保荐有限责任公司","84"],
        [2023,"江苏","无锡","华英证券有限责任公司","98"],
        [2023,"江苏","苏州","东吴证券股份有限公司","19"],
        [2023,"江西","南昌","国盛证券有限责任公司","54"],
        [2023,"江西","南昌","中航证券有限公司","72"],
        [2023,"河北","石家庄","财达证券股份有限公司","41"],
        [2023,"浙江","杭州","财通证券资产管理有限公司","57"],
        [2023,"浙江","杭州","浙江浙商证券资产管理有限公司","101"],
        [2023,"浙江","杭州","金通证券有限责任公司","143"],
        [2023,"海南","海口","万和证券股份有限公司","102"],
        [2023,"湖北","武汉","长江证券股份有限公司","23"],
        [2023,"湖北","武汉","天风证券股份有限公司","48"],
        [2023,"湖南","长沙","方正证券股份有限公司","22"],
        [2023,"湖南","长沙","财信证券股份有限公司","42"],
        [2023,"甘肃","兰州","华龙证券股份有限公司","73"],
        [2023,"福建","福州","兴业证券股份有限公司","20"],
        [2023,"福建","福州","兴证证券资产管理有限公司","130"],
        [2023,"西藏","拉萨","东方财富证券股份有限公司","13"],
        [2023,"贵州","贵阳","中天国富证券有限公司","137"],
        [2023,"辽宁","沈阳","中天证券股份有限公司","106"],
        [2023,"辽宁","沈阳","麦高证券有限责任公司","122"],
        [2023,"陕西","西安","开源证券股份有限公司","34"],
        [2023,"陕西","西安","中邮证券有限责任公司","87"],
        [2023,"青海","西宁","华源证券股份有限公司","134"],
        [2023,"黑龙江","哈尔滨","江海证券有限公司","85"],
        [2024,"吉林","长春","恒泰长财证券有限责任公司","134"],
        [2024,"安徽","合肥","国元证券股份有限公司","24"],
        [2024,"安徽","合肥","华安证券资产管理有限公司","120"],
        [2024,"山西","大同","大同证券有限责任公司","109"],
        [2024,"新疆","乌鲁木齐","申万宏源西部证券有限公司","74"],
        [2024,"新疆","乌鲁木齐","申万宏源证券承销保荐有限责任公司","126"],
        [2024,"江苏","无锡","华英证券有限责任公司","114"],
        [2024,"江西","南昌","国盛证券有限责任公司","54"],
        [2024,"河北","石家庄","财达证券股份有限公司","45"],
        [2024,"浙江","杭州","财通证券资产管理有限公司","60"],
        [2024,"浙江","杭州","浙江浙商证券资产管理有限公司","100"],
        [2024,"浙江","杭州","金通证券有限责任公司","145"],
        [2024,"海南","海口","金元证券股份有限公司","96"],
        [2024,"湖北","武汉","长江证券股份有限公司","22"],
        [2024,"湖北","武汉","天风证券股份有限公司","79"],
        [2024,"湖南","长沙","方正证券股份有限公司","15"],
        [2024,"湖南","长沙","财信证券股份有限公司","39"],
        [2024,"福建","福州","华福证券资产管理有限公司","—"],
        [2024,"福建","福州","兴业证券股份有限公司","17"],
        [2024,"福建","福州","兴证证券资产管理有限公司","131"],
        [2024,"西藏","拉萨","东方财富证券股份有限公司","11"],
        [2024,"贵州","贵阳","中天国富证券有限公司","92"],
        [2024,"辽宁","沈阳","中天证券股份有限公司","98"],
        [2024,"辽宁","沈阳","麦高证券有限责任公司","102"],
        [2024,"陕西","西安","开源证券股份有限公司","34"],
        [2024,"陕西","西安","中邮证券有限责任公司","80"],
        [2024,"青海","西宁","华源证券股份有限公司","89"],
        [2024,"黑龙江","哈尔滨","江海证券有限公司","73"],
        [2025,"云南","昆明","红塔证券股份有限公司","56"],
        [2025,"云南","昆明","太平洋证券股份有限公司","78"],
        [2025,"内蒙古","呼和浩特","金融街证券股份有限公司","53"],
        [2025,"吉林","长春","东北证券股份有限公司","31"],
        [2025,"吉林","长春","恒泰长财证券有限责任公司","132"],
        [2025,"四川","成都","国金证券股份有限公司","22"],
        [2025,"四川","成都","华西证券股份有限公司","27"],
        [2025,"四川","成都","天府证券有限责任公司","100"],
        [2025,"安徽","合肥","国元证券股份有限公司","25"],
        [2025,"安徽","合肥","华安证券股份有限公司","30"],
        [2025,"安徽","合肥","华安证券资产管理有限公司","94"],
        [2025,"山东","济南","中泰证券股份有限公司","15"],
        [2025,"山东","济南","德邦证券股份有限公司","89"],
        [2025,"山西","大同","大同证券有限责任公司","104"],
        [2025,"山西","太原","山西证券股份有限公司","44"],
        [2025,"广西","桂林","国海证券股份有限公司","42"],
        [2025,"新疆","乌鲁木齐","申万宏源西部证券有限公司","73"],
        [2025,"新疆","乌鲁木齐","申万宏源证券承销保荐有限责任公司","113"],
        [2025,"江苏","南京","南京证券股份有限公司","41"],
        [2025,"江苏","常州","东海证券股份有限公司","68"],
        [2025,"江苏","无锡","国联民生证券股份有限公司","33"],
        [2025,"江苏","苏州","东吴证券股份有限公司","21"],
        [2025,"江西","南昌","中航证券有限公司","74"],
        [2025,"江西","南昌","国盛证券股份有限公司","137"],
        [2025,"河北","石家庄","财达证券股份有限公司","46"],
        [2025,"河南","郑州","中原证券股份有限公司","63"],
        [2025,"浙江","杭州","浙商证券股份有限公司","23"],
        [2025,"浙江","杭州","财通证券股份有限公司","24"],
        [2025,"浙江","杭州","财通证券资产管理有限公司","76"],
        [2025,"浙江","杭州","浙江浙商证券资产管理有限公司","111"],
        [2025,"浙江","杭州","金通证券有限责任公司","147"],
        [2025,"湖北","武汉","长江证券股份有限公司","17"],
        [2025,"湖北","武汉","天风证券股份有限公司","61"],
        [2025,"湖南","长沙","方正证券股份有限公司","13"],
        [2025,"湖南","长沙","财信证券股份有限公司","47"],
        [2025,"湖南","长沙","湘财证券股份有限公司","59"],
        [2025,"福建","福州","兴业证券股份有限公司","18"],
        [2025,"福建","福州","华福证券股份有限公司","32"],
        [2025,"福建","福州","华福证券资产管理有限公司","117"],
        [2025,"福建","福州","兴证证券资产管理有限公司","123"],
        [2025,"西藏","拉萨","东方财富证券股份有限公司","10"],
        [2025,"贵州","贵阳","中天国富证券有限公司","—"],
        [2025,"贵州","贵阳","华创证券有限责任公司","43"],
        [2025,"辽宁","沈阳","麦高证券有限责任公司","90"],
        [2025,"辽宁","沈阳","中天证券股份有限公司","112"],
        [2025,"陕西","西安","西部证券股份有限公司","29"],
        [2025,"陕西","西安","开源证券股份有限公司","40"],
        [2025,"陕西","西安","中邮证券有限责任公司","81"],
        [2025,"黑龙江","哈尔滨","江海证券有限公司","77"],
      ];
      for (const [year, ranked, refs] of [[2005,82,34],[2006,91,13],[2009,105,1],[2010,106,2],[2011,108,3],[2012,110,4],[2013,113,2],[2014,112,8],[2015,119,6],[2016,125,4],[2017,127,4],[2018,130,1],[2019,129,4],[2020,131,7],[2021,139,1],[2022,140,0],[2023,143,3],[2024,147,3],[2025,149,2]]) {
        await page.goto(base + '/tools/broker_rank/?year=' + year + '&metric=revenue&dir=desc');
        await page.waitForFunction(y => !document.querySelector('#editions').disabled && document.querySelector('#editions').value === String(y), year);
        assert.equal(await rows.count(), ranked + refs, year + ' total count');
        assert.equal(await rows.locator('.rank-value').filter({ hasText: /^—$/ }).count(), refs, year + ' reference count');
        const byArea = new Map();
        for (const [edition, p, c, name, rank] of auditedRegisteredCities) {
          if (edition !== year) continue;
          const key = p + ' · ' + c;
          if (!byArea.has(key)) byArea.set(key, {province: p, city: c, expected: []});
          byArea.get(key).expected.push([name, rank]);
        }
        let selectedProvince;
        for (const [label, {province, city, expected}] of byArea) {
          if (selectedProvince !== province) {
            await region.selectOption(province);
            selectedProvince = province;
          }
          await page.locator('#regionCityFilter').selectOption(city);
          const actual = await rows.evaluateAll(list => list.map(row => [
            row.querySelector('.bank-name')?.textContent,
            row.querySelector('.rank-value')?.textContent,
            row.querySelector('.row-region')?.textContent,
          ]));
          for (const [name, rank] of expected) {
            assert.deepEqual(actual.filter(row => row[0] === name), [[name, rank, label]], year + ' ' + name);
          }
        }
      }
      for (const [year, shenzhen, gfAssetRank] of [[2015, 19, '79'], [2016, 20, '43']]) {
        for (const [city, cityCount] of [['东莞', 1], ['深圳', shenzhen], ['广东', guangdongCounts[year][0]]]) {
          await page.goto(base + '/tools/broker_rank/?year=' + year + '&metric=revenue&dir=desc' + brokerAreaQuery(city));
          await page.waitForFunction(y => !document.querySelector('#editions').disabled && document.querySelector('#editions').value === String(y), year);
          assert.equal(await rows.count(), cityCount);
          assert.equal(await region.inputValue(), '广东');
          assert.equal(await page.locator('#regionCityFilter').inputValue(), city === '广东' ? '' : city);
        }
        await assertGuangdongProvince(page, year);

        assert.equal(new URL(page.url()).searchParams.get('year'), String(year));

        const assetManager = company('广发证券资产管理（广东）有限公司');
        assert.equal(await assetManager.locator('.rank-value').innerText(), gfAssetRank);
        assert.equal(await assetManager.locator('td[data-metric]').filter({ hasText: /^—$/ }).count(), 0);
      }
      await page.goto(base + '/tools/broker_rank/?year=2014' + brokerAreaQuery('深圳'));
      await page.waitForFunction(() => !document.querySelector('#editions').disabled && document.querySelector('#editions').value === '2014');
      assert.equal(await region.inputValue(), '广东');
      assert.equal(await page.locator('#regionCityFilter').inputValue(), '深圳');
      assert.equal(await rows.count(), 17);
      await page.goto(base + '/tools/broker_rank/?year=2014' + brokerAreaQuery('广东'));
      await page.waitForFunction(() => !document.querySelector('#editions').disabled && document.querySelector('#editions').value === '2014');
      await assertGuangdongProvince(page, 2014);

      assert.equal(new URL(page.url()).searchParams.get('year'), '2014');

      await page.goto(base + '/tools/broker_rank/?year=2013' + brokerAreaQuery('广东'));
      await page.waitForFunction(() => !document.querySelector('#editions').disabled && document.querySelector('#editions').value === '2013');
      await assertGuangdongProvince(page, 2013);

      assert.equal(new URL(page.url()).searchParams.get('year'), '2013');

      await page.goto(base + '/tools/broker_rank/?year=2012' + brokerAreaQuery('广东'));
      await page.waitForFunction(() => !document.querySelector('#editions').disabled && document.querySelector('#editions').value === '2012');
      await assertGuangdongProvince(page, 2012);

      assert.equal(new URL(page.url()).searchParams.get('year'), '2012');

      // Registered cities are independent of an issuer's office or headquarters.
      const cityFilter = page.locator('#regionCityFilter');
      const areaParams = () => new URL(page.url()).searchParams;
      const openArea = async (query) => {
        await page.goto(base + '/tools/broker_rank/?year=2025' + query);
        await page.waitForFunction(() => !document.querySelector('#editions').disabled && document.querySelector('#editions').value === '2025');
      };
      for (const [name, province, city, officeProvince, officeCity] of [
        ['华源证券股份有限公司', '青海', '西宁', '湖北', '武汉'],
        ['华林证券股份有限公司', '西藏', '拉萨', '广东', '深圳'],
        ['华龙证券股份有限公司', '甘肃', '兰州', '', ''],
        ['金元证券股份有限公司', '海南', '海口', '广东', '深圳'],
        ['川财证券有限责任公司', '四川', '成都', '', ''],
        ['万和证券股份有限公司', '海南', '海口', '广东', '深圳'],
      ]) {
        const companyRow = rows.filter({ has: page.locator('.bank-name').getByText(name, { exact: true }) });
        await openArea(brokerAreaQuery(province));
        assert.equal(await region.inputValue(), province);
        assert.equal(await companyRow.count(), 1, name);
        await cityFilter.selectOption(city);
        assert.equal(await companyRow.count(), 1, name);
        assert.equal(await companyRow.locator('button .row-region').innerText(), province + ' · ' + city, name);
        assert.equal(areaParams().get('province'), province);
        assert.equal(areaParams().get('city'), city);
        if (officeProvince) {
          await openArea('&' + new URLSearchParams({ province: officeProvince, city: officeCity }));
          assert.equal(await region.inputValue(), officeProvince);
          assert.equal(await cityFilter.inputValue(), officeCity);
          assert.equal(await companyRow.count(), 0, name + ' office/HQ is not the registered city');
        }
      }
      const openBroker2024Area = async (province, city) => {
        await page.goto(base + '/tools/broker_rank/?year=2024&' + new URLSearchParams({ province, ...(city ? {city} : {}) }));
        await page.waitForFunction(() => !document.querySelector('#editions').disabled && document.querySelector('#editions').value === '2024');
        assert.equal(await region.inputValue(), province);
        assert.equal(await cityFilter.inputValue(), city);
      };
      await openBroker2024Area('海南', '');
      assert.equal(await company('万和证券股份有限公司').count(), 1);
      await cityFilter.selectOption('海口');
      assert.equal(await company('万和证券股份有限公司').locator('button .row-region').innerText(), '海南 · 海口');
      await openBroker2024Area('广东', '深圳');
      assert.equal(await company('万和证券股份有限公司').count(), 0);
      await openBroker2024Area('四川', '成都');
      for (const name of ['宏信证券有限责任公司', '川财证券有限责任公司']) {
        assert.equal(await company(name).locator('button .row-region').innerText(), '四川 · 成都', name);
      }
      await openArea(brokerAreaQuery('福建'));
      assert.equal(await region.inputValue(), '福建');
      assert.equal(await cityFilter.isVisible(), true);
      assert.equal(await cityFilter.inputValue(), '');
      assert.equal(await cityFilter.locator('option[value="厦门"]').count(), 1);
      assert.equal(await cityFilter.locator('option[value="深圳"]').count(), 0);
      assert.equal(await rows.count(), 6);
      const fuJianLabels = await rows.locator('button .row-region').allTextContents();
      assert.equal(fuJianLabels.filter(v => v === '福建 · 福州').length, 4);
      assert.equal(fuJianLabels.filter(v => v === '福建 · 厦门').length, 2);
      await cityFilter.selectOption('厦门');
      assert.equal(await rows.count(), 2);
      assert.equal(areaParams().get('province'), '福建');
      assert.equal(areaParams().get('city'), '厦门');
      await cityFilter.selectOption('');
      assert.equal(await rows.count(), 6);
      assert.equal(areaParams().has('city'), false);
      await cityFilter.selectOption('厦门');
      await region.selectOption('上海');
      assert.equal(await rows.count(), 34);
      assert.equal(await cityFilter.isVisible(), false, 'municipalities should not repeat as a city option');
      assert.deepEqual(await rows.locator('button .row-region').allTextContents(), Array(34).fill('上海'));
      assert.equal(areaParams().get('province'), '上海');
      assert.equal(areaParams().has('city'), false);
      await region.selectOption('');
      assert.equal(await cityFilter.isVisible(), false);
      await search.fill('福建');
      assert.equal(await rows.count(), 6);
      await search.fill('福建 · 厦门');
      assert.equal(await rows.count(), 2);
      await openArea('&' + new URLSearchParams({ province: '福建', city: '深圳' }));
      assert.equal(await region.inputValue(), '福建');
      assert.equal(await cityFilter.inputValue(), '');
      assert.equal(await rows.count(), 6);
      assert.equal(areaParams().has('city'), false);
      await openArea('&' + new URLSearchParams({ city: '深圳' }));
      assert.equal(await rows.count(), 151);
      assert.equal(await cityFilter.isVisible(), false);
      assert.equal(areaParams().has('city'), false);
      await openArea(brokerAreaQuery('深圳'));
      assert.equal(await rows.count(), 24);
      assert.equal(await cityFilter.inputValue(), '深圳');
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'province and city controls do not widen the page');
      await page.locator('#editions').selectOption('2024');
      await page.waitForFunction(() => !document.querySelector('#editions').disabled && document.querySelector('#editions').value === '2024');
      assert.equal(await region.inputValue(), '');
      assert.equal(await cityFilter.isVisible(), false);
      assert.equal(areaParams().has('province'), false);
      assert.equal(areaParams().has('city'), false);
      await page.goto(base + '/tools/broker_rank/?year=2005&metric=revenue&dir=desc');
      await page.waitForFunction(() => !document.querySelector('#editions').disabled && document.querySelector('#editions').value === '2005');
      const fy05Notes = await page.locator('#datasetNotes').innerText();
      assert.match(fy05Notes, /对照 2005 年末年鉴名册收录 116 家，82 家参排，34 家仅供查阅/);
      assert.match(fy05Notes, /不同于中证协当年 99 家参评榜单/);
      const fy05Roster = page.locator('#historicalRosterSource');
      assert.equal(await fy05Roster.innerText(), '2005 年末名册（年鉴表 8-15）');
      assert.equal(await fy05Roster.getAttribute('href'), 'https://www.econ.sdu.edu.cn/jrtzx/info/1432/24860.htm');
      assert.equal(await rows.count(), 116);
      assert.equal(await rows.locator('.rank-value').filter({ hasText: /^—$/ }).count(), 34);
      for (const [name, heading, note] of [
        ['中关村证券股份有限公司', '中关村证券股份有限公司', '尚未取得可比全年单体数据。'],
        ['航空证券有限责任公司', '国开证券股份有限公司', '按当年原报告列示；国债诉讼相关预计负债存在审计保留，仅供查阅。'],
      ]) {
        await company(name).getByRole('button').click();
        const drawer = page.locator('#issuerDetail[open]');
        await drawer.getByRole('heading', { name: heading, exact: true }).waitFor({ state: 'visible' });
        const notes = drawer.locator('.detail-reference-notes li');
        await notes.getByText('2005 年：' + note, { exact: true }).waitFor({ state: 'visible' });
        assert.equal(await notes.getByText('列于当年名册', { exact: false }).count(), 0);
        await clickDialogClose(drawer.getByRole('button', { name: '关闭详情' }));
        await drawer.waitFor({ state: 'hidden' });
      }
      for (const [name, heading, note] of [
        ['渤海证券有限责任公司', '渤海证券股份有限公司', '采用次年审计报告中列示的本公司比较数据。'],
        ['招商证券股份有限公司', '招商证券股份有限公司', '采用次年审计报告中追溯调整后的本公司比较数据。'],
        ['中国国际金融有限公司', '中国国际金融股份有限公司', '采用次年披露中追溯调整后的本公司比较数据。'],
        ['国信证券有限责任公司', '国信证券股份有限公司', '采用次年审计报告中追溯调整后的本公司比较数据。'],
      ]) {
        const row = company(name);
        assert.match(await row.locator('.rank-value').innerText(), /^\d+$/);
        await row.getByRole('button').click();
        const drawer = page.locator('#issuerDetail[open]');
        await drawer.getByRole('heading', { name: heading, exact: true }).waitFor({ state: 'visible' });
        const notes = drawer.locator('.detail-reference-notes li');
        await notes.getByText('2005 年：' + note, { exact: true }).waitFor({ state: 'visible' });
        assert.equal(await notes.filter({ hasText: /^2006 年：/ }).count(), 0);
        await clickDialogClose(drawer.getByRole('button', { name: '关闭详情' }));
        await drawer.waitFor({ state: 'hidden' });
      }
      await page.goto(base + '/tools/broker_rank/?year=2006&metric=revenue&dir=desc');
      await page.waitForFunction(() => !document.querySelector('#editions').disabled && document.querySelector('#editions').value === '2006');
      const fy06Notes = await page.locator('#datasetNotes').innerText();
      assert.match(fy06Notes, /本榜 91 家参排、13 家仅供查阅。年鉴列示 104 家/);
      assert.match(fy06Notes, /原中国银河证券有限责任公司列示，不与 2007 年成立的股份公司混用/);
      const fy06Roster = page.locator('#historicalRosterSource');
      assert.equal(await fy06Roster.innerText(), '2006 年券商名册（年鉴表 8-15）');
      assert.equal(await fy06Roster.getAttribute('href'), 'https://www.econ.sdu.edu.cn/jrtzx/info/1432/24857.htm');
      for (const [y, ranks, refs, href, method] of [
        [2007, 97, 9, 'https://finance.sina.com.cn/stock/data/20080731/21165154334.shtml', /中证协业绩表的 106 家.*证监会另统计年末 106 家/],
        [2008, 105, 2, 'https://www.csrc.gov.cn/csrc/c101860/c1022458/content.shtml', /次年 3 月证监会公示.*不是 2008 年末名册/],
        [2009, 105, 1, 'https://www.csrc.gov.cn/csrc/c101860/c1022458/content.shtml', /信泰证券于当年 7 月注销/],
      ]) {
        await page.goto(base + '/tools/broker_rank/?year=' + y + '&metric=revenue&dir=desc');
        await page.waitForFunction(expected => !document.querySelector('#editions').disabled && document.querySelector('#editions').value === expected, String(y));
        assert.equal(await page.locator('#historicalRosterSource').getAttribute('href'), href);
        assert.match(await page.locator('#datasetNotes').innerText(), method);
        assert.equal(await rows.count(), ranks + refs);
        assert.equal(await rows.locator('.rank-value').filter({ hasText: /^—$/ }).count(), refs);
      }
    } finally {
      await page.close();
    }
  }
  assert.deepEqual(brokerErrors, []);
  await broker.close();
  // The detail controls are independent of the live ranking filters and use actual issuer/year records.
  for (const viewport of [{ width: 320, height: 800 }, { width: 390, height: 844 }, { width: 1280, height: 900 }]) {
    const detailYearPage = await browser.newPage({ viewport });
    try {
      const brokerPath = base + '/tools/broker_rank/';
      const dialog = detailYearPage.locator('#issuerDetail');
      const yearSelect = dialog.getByRole('combobox', { name: '详情年度' });
      const mainRows = detailYearPage.locator('#resultRows');
      const searchDetail = detailYearPage.locator('#companySearch');
      const mainState = () => detailYearPage.evaluate(() => ({
        url: location.href, year: document.querySelector('#editions').value,
        search: document.querySelector('#companySearch').value,
        region: document.querySelector('#regionFilter').value,
        city: document.querySelector('#regionCityFilter').value,
        sort: document.querySelector('#resultRows').innerHTML,
        y: window.scrollY,
      }));
      const financial = dialog.locator('.detail-financials');
      const activeYear = dialog.locator('.detail-active-year th');
      const profile = dialog.locator('.detail-company-profile');
      const date = profile.locator('.detail-profile-asof');
      const area = profile.locator('dt').filter({ hasText: /^所在地区$/ }).locator('+ dd');
      await detailYearPage.goto(brokerPath + '?year=2013&metric=assets&sort=rank' + brokerAreaQuery('深圳'));
      await detailYearPage.waitForFunction(() => !document.querySelector('#editions').disabled && document.querySelector('#editions').value === '2013');
      await searchDetail.fill('华林证券');
      const opener = mainRows.locator('button').filter({ hasText: '华林证券有限责任公司' });
      await opener.click();
      await dialog.getByRole('heading', { name: '华林证券股份有限公司', exact: true }).waitFor();
      // Pre-opening auto-scroll is allowed; subsequent work inside the dialog must not affect the main view.
      const state = await mainState();
      assert.equal(await yearSelect.inputValue(), '2013');
      assert.equal(await dialog.locator('.detail-selected-alias').innerText(), '当年名称：华林证券有限责任公司');
      assert.equal(await area.innerText(), '深圳');
      assert.equal(await date.innerText(), '股权数据截至 2013-12-31');
      assert.deepEqual(await detailSections(dialog), ['公司信息', '成立与沿革', '重要变更', '历年财务']);
      const historyBefore = await dialog.locator('.detail-company-history').innerText();
      const eventsBefore = await dialog.locator('.detail-important-changes').innerText();
      if (viewport.width < 590) {
        await financial.getByLabel('查看指标').selectOption('profit');
        assert.equal(await financial.getByRole('button', { name: '营业收入' }).isVisible(), false);
      }
      const profitButton = financial.getByRole('button', { name: '净利润' });
      await profitButton.click();
      assert.equal(await financial.locator('th[aria-sort="descending"] button').innerText(), '净利润');
      await yearSelect.selectOption('2014');
      await area.getByText('北京', { exact: true }).waitFor();
      assert.match(await activeYear.innerText(), /^2014 年/);
      assert.equal(await date.innerText(), '股权数据截至 2014-12-31');
      assert.equal(await financial.locator('th[aria-sort="descending"] button').innerText(), '净利润');
      if (viewport.width < 590) assert.equal(await financial.getByLabel('查看指标').inputValue(), 'profit');
      await yearSelect.selectOption('2016');
      await area.getByText('拉萨', { exact: true }).waitFor();
      assert.match(await activeYear.innerText(), /^2016 年/);
      assert.equal(await dialog.locator('.detail-selected-alias').count(), 0);
      assert.deepEqual(await date.evaluate(el => [el.parentElement.tagName, el.previousElementSibling.textContent]), ['DL', '林立']);
      assert.equal(await dialog.locator('.detail-company-history').innerText(), historyBefore);
      assert.equal(await dialog.locator('.detail-important-changes').innerText(), eventsBefore);
      assert.deepEqual(await mainState(), state);
      await clickDialogClose(dialog.getByRole('button', { name: '关闭详情' }));
      await dialog.waitFor({ state: 'hidden' });
      assert.equal(await opener.evaluate(el => document.activeElement === el), true);
      assert.deepEqual(await mainState(), state);

      await detailYearPage.goto(brokerPath + '?year=2025&metric=profit');
      await detailYearPage.waitForFunction(() => !document.querySelector('#editions').disabled && document.querySelector('#editions').value === '2025');
      await searchDetail.fill('东方证券股份有限公司');
      await mainRows.locator('button').filter({ has: detailYearPage.getByText('东方证券股份有限公司', { exact: true }) }).click();
      await dialog.getByRole('heading', { name: '东方证券股份有限公司', exact: true }).waitFor();
      assert.equal(await profile.getByText('上海', { exact: true }).count(), 1);
      assert.equal(await date.innerText(), '股权数据截至 2025-12-31');
      assert.match(await date.evaluate(el => el.previousElementSibling.textContent), /^申能集团（26\.63%）/);
      await clickDialogClose(dialog.getByRole('button', { name: '关闭详情' }));
      await dialog.waitFor({ state: 'hidden' });

      await searchDetail.fill('麦高证券');
      await mainRows.locator('button').filter({ has: detailYearPage.getByText('麦高证券有限责任公司', { exact: true }) }).click();
      await dialog.getByRole('heading', { name: '麦高证券有限责任公司', exact: true }).waitFor();
      const years = await yearSelect.locator('option').evaluateAll(options => options.map(option => option.value));
      assert.equal(years[0], '2025');
      assert.equal(years.includes('2020'), true, 'an actual reference-only history year is selectable');
      assert.equal(years.includes('2004'), false);
      await yearSelect.selectOption('2021');
      await profile.getByText('联合创业集团', { exact: true }).waitFor();
      assert.equal(await date.innerText(), '股权数据截至 2021-12-31');
      await yearSelect.selectOption('2022');
      await profile.getByText('指南针', { exact: true }).waitFor();
      assert.equal(await date.innerText(), '股权数据截至 2022-12-31');
      await yearSelect.selectOption('2008');
      await area.getByText('沈阳', { exact: true }).waitFor();
      assert.equal(await date.innerText(), '股权数据截至 2008-12-31');
      assert.match(await profile.innerText(), /大连大显控股与沈阳恒信共同控制/);
      assert.equal(await dialog.locator('.detail-selected-alias').innerText(), '当年名称：沈阳诚浩证券经纪有限责任公司');
      await yearSelect.selectOption('2020');
      assert.equal(await date.count(), 0);
      assert.match(await activeYear.innerText(), /2020 年.*未排名/s);
      assert.equal(await activeYear.locator('~ td[data-detail-metric="profit"]').innerText(), '−0.61');
      await profitButton.click();
      await profitButton.click();
      assert.equal(await financial.locator('th[aria-sort="ascending"] button').innerText(), '净利润');
      const sortedProfit = await financial.locator('tbody tr').evaluateAll(rows => rows.map(row => [
        Number(row.querySelector('th').textContent.slice(0, 4)), row.querySelector('td[data-detail-metric="profit"]').textContent,
      ]));
      const order = new Map(sortedProfit.map(([year], index) => [year,index]));
      assert.ok(order.get(2019) < order.get(2021) && order.get(2021) < order.get(2020) && order.get(2020) < order.get(2022));
      const missing = sortedProfit.findIndex(([, value]) => value === '—');
      assert.ok(missing > 0);
      assert.deepEqual(sortedProfit.slice(missing).map(([, value]) => value), Array(sortedProfit.length - missing).fill('—'));
      if (viewport.width < 590) await financial.getByLabel('查看指标').selectOption('all');
      const equityButton = financial.getByRole('button', { name: '净资产' });
      await equityButton.click();
      assert.equal(await financial.locator('th[aria-sort="descending"] button').innerText(), '净资产');
      assert.equal(await financial.locator('th[aria-sort]').count(), 1);
      await clickDialogClose(dialog.getByRole('button', { name: '关闭详情' }));
      await dialog.waitFor({ state: 'hidden' });

      await searchDetail.fill('国信证券资产管理');
      await mainRows.locator('button').filter({ has: detailYearPage.getByText('国信证券资产管理有限公司', { exact: true }) }).click();
      await dialog.getByRole('heading', { name: '国信证券资产管理有限公司', exact: true }).waitFor();
      assert.equal(await yearSelect.isDisabled(), true);
      assert.deepEqual(await yearSelect.locator('option').evaluateAll(options => options.map(o => o.value)), ['2025']);
      await clickDialogClose(dialog.getByRole('button', { name: '关闭详情' }));
      await dialog.waitFor({ state: 'hidden' });

      await searchDetail.fill('高盛（中国）');
      await mainRows.locator('button').filter({ has: detailYearPage.getByText('高盛（中国）证券有限责任公司', { exact: true }) }).click();
      const goldmanHeading = dialog.getByRole('heading', { name: '高盛（中国）证券有限责任公司', exact: true });
      await goldmanHeading.waitFor();
      assert.equal(await financial.locator('tbody tr').count(), 21);
      assert.match(await financial.locator('tbody tr:last-child th').innerText(), /^2005 年/);
      const gap = await dialog.evaluate(el => {
        el.scrollTop = el.scrollHeight;
        const frame = el.querySelector('.detail-table-wrap').getBoundingClientRect();
        return el.getBoundingClientRect().top + el.clientTop + el.clientHeight - frame.bottom;
      });
      assert.ok(gap >= (viewport.width < 590 ? 27 : 31), 'last table row retains scrollable bottom breathing room: ' + gap);
      const closeButton = dialog.getByRole('button', { name: '关闭详情' });
      assert.ok(await closeButton.evaluate(button => {
        const rect = button.getBoundingClientRect();
        const viewport = button.closest('dialog').getBoundingClientRect();
        return rect.top >= viewport.top && rect.bottom <= viewport.bottom;
      }), 'sticky close button remains reachable at maximum scroll');
      await clickDialogClose(closeButton);
      await dialog.waitFor({ state: 'hidden' });

    } finally { await detailYearPage.close(); }
  }
  // Exercise ties, real zero, missing amounts, exact sub-display precision, and an ambiguous merged group in a browser-only fixture.
  const detailEdgePage = await browser.newPage({ viewport: { width: 390, height: 844 } });
  try {
    const path = base + '/tools/broker_rank/?year=2025&metric=profit';
    const issuer = 'issuer-30db92b3409bb29b4930104b';
    let emptyHistory = false;
    await detailEdgePage.route(/\/tools\/broker_rank\/data\/details-[0-9a-f]+-[0-9a-f]{16}\.json$/, async route => {
      const response = await route.fetch();
      const data = await response.json();
      if (data[issuer]) {
        const item = data[issuer];
        if (emptyHistory) item.history = [];
        else {
          const sample = item.history.filter(x => [2025,2024,2023,2022,2021,2020,2019].includes(x.year));
          const cents = {2025:'100000001',2024:'100000002',2023:'100000001',2022:'0',2021:'-1'};
          for (const record of sample) {
            if (cents[record.year] !== undefined) record.profit = cents[record.year];
            if (record.year === 2020) {
              record.profit = '99999999999';
              record.detailFinancials = { ...record.detailFinancials, profit: '100000003' };
            }
            if (record.year === 2019) delete record.detailFinancials;
          }
          // A duplicate year does not borrow facts or the legal name of either record.
          sample.push({...sample[4], id: issuer, name: '测试同年度另一主体', profit: '0'});
          item.history = sample;
        }
      }
      await route.fulfill({ response, json: data });
    });
    const openEdge = async () => {
      await detailEdgePage.goto(path);
      await detailEdgePage.waitForFunction(() => !document.querySelector('#editions').disabled && document.querySelector('#editions').value === '2025');
      await detailEdgePage.locator('#companySearch').fill('麦高证券');
      await detailEdgePage.locator('#resultRows button').filter({ has: detailEdgePage.getByText('麦高证券有限责任公司', { exact: true }) }).click();
    };
    await openEdge();
    const detail = detailEdgePage.locator('#issuerDetail');
    await detail.getByRole('heading', { name: '麦高证券有限责任公司', exact: true }).waitFor();
    const chooser = detail.getByRole('combobox', { name: '详情年度' });
    assert.equal(await chooser.locator('option[value="2021"]').count(), 1);
    await chooser.selectOption('2021');
    assert.equal(await detail.locator('.detail-company-profile').count(), 0);
    assert.equal(await detail.locator('.detail-selected-alias').count(), 0);
    assert.equal(await detail.locator('.detail-active-year').count(), 2);
    const getMoneyOrder = () => detail.locator('tbody tr').evaluateAll(rows => rows.map(row => [
      Number(row.querySelector('th').textContent.slice(0,4)), row.querySelector('td[data-detail-metric="profit"]').textContent,
    ]));
    const profit = detail.getByRole('button', { name: '净利润' });
    await profit.click();
    assert.deepEqual(await getMoneyOrder(), [[2020,'0.01'],[2024,'0.01'],[2025,'0.01'],[2023,'0.01'],[2022,'0.00'],[2021,'0.00'],[2021,'−0.0000000001'],[2019,'—']]);
    await profit.click();
    assert.deepEqual(await getMoneyOrder(), [[2021,'−0.0000000001'],[2022,'0.00'],[2021,'0.00'],[2025,'0.01'],[2023,'0.01'],[2024,'0.01'],[2020,'0.01'],[2019,'—']]);
    await clickDialogClose(detail.getByRole('button', { name: '关闭详情' }));
    await detail.waitFor({ state: 'hidden' });
    emptyHistory = true;
    await openEdge();
    await detailEdgePage.getByText('公司详情暂未加载，点公司名称可重试。', { exact: true }).waitFor();
    assert.equal(await detail.isVisible(), false);
  } finally { await detailEdgePage.close(); }
  // One home for each moved milestone; material changes remain in their dated section.
  for (const viewport of [{ width: 320, height: 800 }, { width: 390, height: 844 }, { width: 1280, height: 900 }]) {
    const copyPage = await browser.newPage({ viewport });
    try {
      await copyPage.goto(base + '/tools/broker_rank/?year=2025');
      await copyPage.waitForFunction(() => !document.querySelector('#editions').disabled && document.querySelector('#editions').value === '2025');
      const dialog = copyPage.locator('#issuerDetail');
      for (const [name, origin, absent, retained] of [
        ['国联民生证券承销保荐有限公司',
         '2011 年 4 月由国联证券与苏格兰皇家银行合资设立，原名华英证券有限责任公司。2025 年 4 月 18 日更名为国联民生证券承销保荐有限公司。',
         ['2025-04', '2025-04-18'],
         [['2025-03-10','注册地址变更：华英证券注册地由江苏无锡迁至上海。'],
          ['2025-09','业务范围变化：承接民生证券投行业务，2025年与此前年度业务范围不同。'],
          ['2017-09','完成工商变更，成为国联证券全资子公司。']]],
        ['中泰证券（上海）资产管理有限公司',
         '2014 年 8 月由齐鲁证券出资设立，原名齐鲁证券（上海）资产管理有限公司。2017 年 9 月更为现名。2017 年 12 月获批开展公募基金管理业务。',
         ['2017-09','2017-12'],
         []],
        ['中天国富证券有限公司',
         '2004 年 9 月由上海证券与日本大和证券共同设立，原名海际大和证券；后更名为海际证券，2017 年 8 月 1 日更为现名。',
         ['2017-08-01'],
         [['2016-07','迁址：注册地由上海迁至贵州贵阳。']]],
      ]) {
        await copyPage.locator('#companySearch').fill(name);
        await copyPage.locator('#resultRows button').filter({ has: copyPage.getByText(name, { exact: true }) }).click();
        await dialog.getByRole('heading', { name, exact: true }).waitFor();
        assert.equal(await dialog.getByLabel('详情年度').inputValue(), '2025');
        assert.equal(await dialog.locator('.detail-profile-origin').innerText(), origin);
        const important = dialog.locator('.detail-important-changes');
        for (const dt of absent) assert.equal(await important.getByText(dt, { exact: true }).count(), 0);
        for (const [dt, text] of retained) {
          const entry = important.getByText(text, { exact: true });
          assert.equal(await entry.evaluate(el => el.previousElementSibling.textContent), dt);
        }
        await clickDialogClose(dialog.getByRole('button', { name: '关闭详情' }));
        await dialog.waitFor({ state: 'hidden' });
      }
    } finally { await copyPage.close(); }
  }
  // Verify exact placement or removal of the reviewed public copy, not just that the dialog opens.
  const materialCopyCases = [
    {"name":"湘财证券股份有限公司","present":[["2020-06","哈高科（现湘财股份）完成股份过户，成为控股股东。"]],"absent":[],"origin":"前身湖南省湘财证券营业部于 1992 年获准设立，1995 年获准改组。1996 年 8 月登记设立湘财证券有限责任公司，2013 年 11 月整体变更为湘财证券股份有限公司。"},
    {"name":"摩根大通证券（中国）有限公司","present":[["2021-08-25","摩根大通国际金融成为唯一股东，公司转为国内首家外资全资控股券商。"]],"absent":["完成股权工商变更。"],"origin":"2019 年 8 月在上海登记成立，设立时由摩根大通控股；2020 年 3 月正式开业。","originOnlyAbsent":"外资全资"},
    {"name":"东莞证券股份有限公司","present":[["2025-06-26","东莞金控（后更名为东莞市投控集团）与东莞控股合计受让锦龙股份所持 20% 股份，东莞金控成为第一大股东，实际控制人仍为东莞市国资委。"]],"absent":["东莞金控与东莞控股受让锦龙股份所持部分股权，实际控制人不变。"]},
    {"name":"首创证券股份有限公司","present":[],"absent":["首创集团向京投公司划转股份完成过户，控股股东及实际控制人不变。"],"origin":"前身首创证券经纪有限责任公司于 2000 年 1 月 21 日获准开业，2 月 3 日登记成立。2004 年完成工商更名，2020 年 8 月改制为股份公司，2022 年 12 月 22 日在上交所上市。"},
    {"name":"长城国瑞证券有限公司","present":[["2015-01","中国长城资产增资取得 67% 股权，完成工商变更，公司转为国有控股。"]],"absent":["中国长城资产入主。"]},
    {"name":"大通证券股份有限公司","present":[["2006-12","完成法院主导的破产重整。"]],"absent":["实施重整。"]},
    {"name":"德邦证券股份有限公司","present":[["2024-11-12","完成股权变更，山东财金持股 35%，与其他股东一致行动，成为实际控制人。"]],"absent":["完成相关股权变更。"]},
    {"name":"民生证券股份有限公司","present":[["2024-12-30","股权交割：国联证券完成收购民生证券 99.26% 股份。"]],"absent":["新股权证确认国联民生证券追加受让股份。"]},
    {"name":"财通证券资产管理有限公司","present":[],"absent":["获批合格境内机构投资者（QDII）资格。"],"origin":"2014 年 12 月成立；2025 年 3 月获合格境内机构投资者（QDII）资格。","noChanges":true},
    {"name":"中天证券股份有限公司","present":[],"absent":["证监会核准辽宁交投成为主要股东。"],"noChanges":true},
    {"name":"星展证券（中国）有限公司","present":[["2024-12","星展集团将持股比例由 51% 提高至 91%，保持控股。"]],"absent":["星展银行完成增持。"]},
    {"name":"天风证券股份有限公司","present":[["2008-02-27","迁址：注册地由四川成都迁至湖北武汉。"]],"absent":["一致行动协议到期，控股股东及实际控制人不变。"]},
    {"name":"中信建投证券股份有限公司","present":[["2020-11-30","北京国管所持股份无偿划转至北京金控，北京金控成为第一大股东。"],["2010","中信证券转让大部分股权，不再控股，但仍为股东。"]],"absent":["证监会核准北京金控成为主要股东。","中信金控受让镜湖控股持有的公司 H 股。"]},
    {"name":"金融街证券股份有限公司","present":[["2020-03","天风证券完成首批股份过户，持股 20.43%，成为主要股东，未取得控制权。"]],"absent":["天风证券完成首批股份过户，成为主要股东。"]},
    {"name":"华源证券股份有限公司","present":[["2024-05","业务协议：签约受让北京中植基金销售的部分基金销售业务及相关资产；相关基金销售服务随后分批迁移。"]],"absent":["业务协议：与北京中植基金销售签约，受让部分基金销售业务及相关资产。"]},
    {"name":"摩根士丹利证券（中国）有限公司","present":[["2020-04","完成股权变更，摩根士丹利成为控股股东。"],["2021-08-20","完成股权变更，摩根士丹利持股增至 90%，华鑫证券继续参股。"]],"absent":["增资：完成增资登记，注册资本增至 17.18 亿元。"],"origin":"2011 年取得营业执照，2021 年 7 月 13 日由摩根士丹利华鑫证券更为现名。2022 年 2 月完成增资，注册资本增至 17.18 亿元；摩根士丹利持股增至 94.06%，控股股东未变。"},
  ];
  const thinCopyCases = [
    ["中期证券经纪有限责任公司","曾名恒远证券经纪有限责任公司。",null],
    ["第一证券有限公司",null,["2006-06-02","风险处置：被纳入风险处置，由广发证券托管。"]],
    ["新疆证券有限责任公司","1998 年 12 月，证监会批准新疆证券公司增资改制，更名为新疆证券有限责任公司。",null],
    ["河北证券有限责任公司",null,["2006-01-13","风险处置：被纳入风险处置，由广发证券托管。"]],
    ["中富证券有限责任公司","2000 年 3 月，原中富证券经纪有限责任公司获准开业；2002 年 2 月登记更名为中富证券有限责任公司。",null],
    ["北京证券有限责任公司",null,["2006-08-30","业务许可撤销：向招商证券出售部分经纪业务资产后，证监会撤销其证券经纪业务许可；2007 年 2 月，其他证券业务许可也被撤销。"]],
    ["广发北方证券经纪有限责任公司","2001 年 10 月获准开业，为广发证券控股的独立证券法人。",null],
    ["天和证券经纪有限公司","2002 年 2 月获准筹建。",null],
  ];
  for (const viewport of [{ width: 320, height: 800 }, { width: 390, height: 844 }, { width: 1280, height: 900 }]) {
    const copyPage = await browser.newPage({ viewport });
    const dialog = copyPage.locator('#issuerDetail');
    const important = dialog.locator('.detail-important-changes');
    const openCopy = async (name) => {
      await copyPage.locator('#companySearch').fill(name);
      const row = copyPage.locator('#resultRows tr').filter({ has: copyPage.getByText(name, { exact: true }) });
      await row.getByRole('button').click();
      await dialog.getByRole('heading', { name, exact: true }).waitFor();
      return row;
    };
    const closeCopy = async () => {
      await clickDialogClose(dialog.getByRole('button', { name: '关闭详情' }));
      await dialog.waitFor({ state: 'hidden' });
    };
    const eventAt = async (date, text) => {
      const event = important.getByText(text, { exact: true });
      assert.equal(await event.count(), 1, text);
      assert.equal(await event.evaluate(el => el.previousElementSibling.textContent), date);
    };
    const loadCopyYear = async (year) => {
      await copyPage.goto(base + '/tools/broker_rank/?year=' + year);
      await copyPage.waitForFunction(y => !document.querySelector('#editions').disabled && document.querySelector('#editions').value === String(y), year);
    };
    try {
      await loadCopyYear(2025);
      await openCopy('财达证券股份有限公司');
      assert.match(await dialog.locator('.detail-profile-origin').innerText(), /前身为 1995 年成立的河北财达证券公司，2002 年 4 月转制设立河北财达证券经纪有限责任公司/);
      await closeCopy();
      for (const c of materialCopyCases) {
        await openCopy(c.name);
        if (c.origin) assert.equal(await dialog.locator('.detail-profile-origin').innerText(), c.origin);
        if (c.originOnlyAbsent) assert.ok(!(await dialog.locator('.detail-profile-origin').innerText()).includes(c.originOnlyAbsent));
        if (c.noChanges) assert.equal(await important.count(), 0);
        for (const [date, text] of c.present) await eventAt(date, text);
        for (const text of c.absent) assert.equal(await important.getByText(text, { exact: true }).count(), 0, text);
        await closeCopy();
      }
      await openCopy('北京证券有限责任公司');
      assert.equal(await important.getByText(/撤销其证券经纪业务许可/).count(), 0);
      await closeCopy();
      await loadCopyYear(2005);
      for (const [name, origin, event] of thinCopyCases) {
        const row = await openCopy(name);
        assert.equal(await dialog.getByLabel('详情年度').inputValue(), '2005');
        assert.equal(await dialog.getByLabel('详情年度').isDisabled(), true);
        assert.equal(await row.locator('.rank-value').innerText(), '—');
        assert.deepEqual(await row.locator('td[data-metric]').allTextContents(), ['—', '—', '—', '—']);
        assert.equal(await dialog.locator('.detail-reference-notes li').count(), 1);
        if (origin) {
          assert.equal(await dialog.locator('.detail-profile-origin').innerText(), origin);
          const newLegacyEvent = {
            "中期证券经纪有限责任公司": ["2006-11-24","业务处置：获准自行关闭并撤销营业部；其 9 家证券营业部由信泰证券收购。"],
            "新疆证券有限责任公司": ["2006-11-07","业务许可撤销：被撤销业务许可；同月与宏源证券签署证券类资产转让协议，原公司债权债务不在转让范围内。"],
            "中富证券有限责任公司": ["2007","业务处置：风险处置期间，原中富证券的 13 家证券营业部由上海证券收购。"],
            "广发北方证券经纪有限责任公司": ["2006-11","吸收合并获批：获准由广发证券吸收合并，合并后终止证券业协会会员资格。"],
          }[name];
          if (newLegacyEvent) {
            assert.equal(await important.locator('dd').count(), 1);
            await eventAt(...newLegacyEvent);
          } else assert.equal(await important.count(), 0, name);
        } else {
          assert.equal(await dialog.locator('.detail-company-history').count(), 0);
          const oldHebei = name === '河北证券有限责任公司';
          assert.equal(await important.locator('dd').count(), oldHebei ? 2 : 1);
          await eventAt(...event);
          if (oldHebei) await eventAt('2007-03-07', '资产转让：与财达经纪签约出售证券类资产；双方为独立法人。');
        }
        if (name === '北京证券有限责任公司') assert.match(await dialog.locator('.detail-reference-notes').innerText(), /与现同名公司是不同法人/);
        await closeCopy();
      }
    } finally { await copyPage.close(); }
  }
  // A dated milestone is displayed once in the appropriate section; material events and identities stay put.
  const ordinaryCopyCases = [
    ["山西证券股份有限公司","前身山西省证券公司于 1988 年成立，2008 年 1 月整体改制为股份有限公司。2010 年 11 月 15 日在深交所上市。",["2010-11-15"],[["2013-11","完成格林期货收购；格林期货吸收合并大华期货，更名为格林大华期货。"]]],
    ["首创证券股份有限公司","前身首创证券经纪有限责任公司于 2000 年 1 月 21 日获准开业，2 月 3 日登记成立。2004 年完成工商更名，2020 年 8 月改制为股份公司，2022 年 12 月 22 日在上交所上市。",["2022-12-22"],[]],
    ["招商证券资产管理有限公司","2015-04-03 在深圳前海注册。2023 年 7 月 24 日获核准公募基金管理业务资格，2024 年 4 月 3 日正式开展公募业务。",["2023-07-24","2024-04-03"],[]],
    ["国金证券资产管理有限公司","2022-09-28 在上海成立。2023 年 4 月 10 日取得经营证券期货业务许可证，4 月 11 日正式展业。",["2023-04-10","2023-04-11"],[]],
    ["兴证证券资产管理有限公司","2014-06-09 成立，前身为兴业证券资产管理部。2023 年 11 月 8 日获核准公募基金管理业务资格，2024 年 6 月 20 日正式开展公募业务。",["2023-11-08","2024-06-20"],[]],
    ["南京证券股份有限公司","1990 年由中国人民银行南京分行发起设立。2012 年 9 月由南京证券有限责任公司整体改制为股份有限公司。2018 年 6 月 13 日在上交所上市。",["2018-06-13"],[]],
    ["方正证券股份有限公司","前身浙江省证券公司于 1988 年获批设立，1994 年改制为浙江证券有限责任公司，2003 年更名为方正证券有限责任公司，2010 年 9 月整体变更为股份有限公司。2011 年 8 月 10 日在上交所上市。",["2011-08-10"],[["2008","吸收合并泰阳证券。"],["2014-08","完成对民族证券的收购，民族证券成为其全资子公司。"]]],
    ["财通证券股份有限公司","前身浙江财政证券公司成立于 1993 年。2003 年，以其为基础设立财通证券经纪有限责任公司；2009 年 3 月 17 日更名为财通证券有限责任公司，2013 年整体变更为股份有限公司。2017 年 10 月 24 日在上交所上市。",["2017-10-24"],[]],
    ["华西证券股份有限公司","2000 年 7 月由原四川省证券与四川证券交易中心合并重组设立，2014 年 7 月改制为股份有限公司。2018 年 2 月 5 日在深交所上市。",["2018-02-05"],[]],
    ["汇丰前海证券有限责任公司","2017 年 8 月 28 日成立，12 月 7 日揭牌开业，为境内首家外资控股的综合类证券公司。",["2017-12-07"],[["2022-04","香港上海汇丰银行将持股增至 90%。"]]],
    ["金圆统一证券有限公司","2020 年 2 月 17 日获批设立，9 月 25 日揭牌开业，为全国首家两岸合资证券公司。",["2020-09-25"],[]],
    ["上海东方证券资产管理有限公司","2010 年 6 月在上海登记成立，7 月开业，是首家获证监会批准设立的券商系资产管理公司；2013 年 8 月获批公开募集证券投资基金管理业务资格。",["2013-08"],[]],
    ["华源证券股份有限公司","前身三江源证券经纪有限公司于 2002 年 12 月设立。2007 年 5 月 28 日更名为天源证券经纪有限公司，2012 年 6 月 26 日更名为天源证券有限公司，2015 年 4 月 1 日更名为九州证券有限公司。2016 年 2 月整体改制为股份有限公司。2023 年 9 月 18 日更名为华源证券股份有限公司，法人主体不变。",["2023-09-18","2007-05-28","2012-06-26","2015-04-01"],[["2023-01-19","股权变更：股权转让完成工商变更，武汉金融控股集团成为实际控制人。"],["2024-05","业务协议：签约受让北京中植基金销售的部分基金销售业务及相关资产；相关基金销售服务随后分批迁移。"]]],
  ];
  for (const viewport of [{ width: 320, height: 800 }, { width: 390, height: 844 }, { width: 1280, height: 900 }]) {
    const copyPage = await browser.newPage({ viewport });
    const dialog = copyPage.locator('#issuerDetail');
    const origin = dialog.locator('.detail-profile-origin');
    const important = dialog.locator('.detail-important-changes');
    const loadYear = async (year) => {
      await copyPage.goto(base + '/tools/broker_rank/?year=' + year);
      await copyPage.waitForFunction(y => !document.querySelector('#editions').disabled && document.querySelector('#editions').value === String(y), year);
    };
    const open = async (name, heading = name, query = name) => {
      await copyPage.locator('#companySearch').fill(query);
      const row = copyPage.locator('#resultRows tr').filter({ has: copyPage.getByText(name, { exact: true }) });
      await row.getByRole('button').click();
      await dialog.getByRole('heading', { name: heading, exact: true }).waitFor();
    };
    const close = async () => {
      await clickDialogClose(dialog.getByRole('button', { name: '关闭详情' }));
      await dialog.waitFor({ state: 'hidden' });
    };
    try {
      await loadYear(2025);
      for (const [name, copy, moved, retained] of ordinaryCopyCases) {
        await open(name);
        assert.equal(await origin.innerText(), copy);
        assert.equal(await dialog.getByText(copy, { exact: true }).count(), 1);
        for (const date of moved) assert.equal(await important.getByText(date, { exact: true }).count(), 0, name + ' ' + date);
        for (const [date, text] of retained) {
          const entry = important.getByText(text, { exact: true });
          assert.equal(await entry.count(), 1, text);
          assert.equal(await entry.evaluate(el => el.previousElementSibling.textContent), date);
        }
        if (name === '金圆统一证券有限公司') assert.doesNotMatch(await dialog.innerText(), /全牌照/);
        await close();
      }
      await loadYear(2005);
      await open('三江源证券经纪有限公司', '华源证券股份有限公司', '华源证券');
      assert.equal(await dialog.getByLabel('详情年度').inputValue(), '2005');
      assert.equal(await dialog.locator('.detail-selected-alias').innerText(), '当年名称：三江源证券经纪有限公司');
      assert.equal(await origin.innerText(), ordinaryCopyCases.find(row => row[0] === '华源证券股份有限公司')[1]);
      await close();
      await open('天元证券经纪有限责任公司');
      assert.equal(await origin.count(), 0);
      assert.match(await important.innerText(), /证监会批准江海证券吸收合并天元证券经纪/);
      assert.doesNotMatch(await dialog.innerText(), /华源证券|九州证券/);
      await close();
    } finally { await copyPage.close(); }
  }
  // Verify every exact move at the real ranking entry, including all protected neighboring events.
  const laterOrdinaryCases = [
    ["华福证券股份有限公司","前身福建省华福证券公司于 1988 年 8 月成立；2003 年改制并更名为广发华福证券，2011 年更名为华福证券。2025 年 12 月 22 日完成股份制工商变更，更名为华福证券股份有限公司。",["2025-12-22"],[["2010-12-28","广发证券转让所持全部股权，不再控股。"]]],
    ["国联民生证券股份有限公司","前身无锡市证券公司于 1992 年 11 月获批成立，2008 年获批改制并更名为国联证券；2015 年 7 月在港交所上市，2020 年 7 月在上交所上市。2025 年 2 月 7 日更名为国联民生证券。",["2025-02-07"],[["2024-12-30","股权交割：国联证券完成收购民生证券 99.26% 股份。"]]],
    ["国开证券股份有限公司","2003 年 12 月在北京成立，原名航空证券。2010 年 6 月 17 日更名为国开证券；2017 年 9 月 25 日完成股份制改造。",["2010-06-17","2017-09-25"],[["2010-02","国家开发银行受让航空证券全部股权，完成工商变更。"]]],
    ["中泰证券（上海）资产管理有限公司","2014 年 8 月由齐鲁证券出资设立，原名齐鲁证券（上海）资产管理有限公司。2017 年 9 月更为现名。2017 年 12 月获批开展公募基金管理业务。",["2017-12"],[]],
    ["申万宏源证券资产管理有限公司","2022-12-20 完成工商登记。2023 年 10 月 9 日正式展业。",["2023-10-09"],[]],
    ["甬兴证券有限公司","2020-03-16 在宁波注册。2020 年 11 月 9 日揭牌开业。",["2020-11-09"],[]],
    ["国联证券资产管理有限公司","2023-09-20 完成工商登记。2024 年 5 月 23 日揭牌运营。",["2024-05-23"],[["2025-10","业务承接：接任民生证券资管产品的管理人。"]]],
    ["山证（上海）资产管理有限公司","2021-11-09 成立。2023 年 8 月 31 日取得业务许可证并展业。",["2023-08-31"],[]],
    ["渤海汇金证券资产管理有限公司","2016-05-18 设立，前身为渤海证券资管总部。2016 年 8 月取得经营证券期货业务许可证。",["2016-08"],[]],
    ["中德证券有限责任公司","2009-04-10 设立。2009 年 7 月取得经营证券业务许可证。",["2009-07"],[]],
    ["国盛证券资产管理有限公司","2015-05-20 在深圳登记，前身为国盛证券资管总部。2015 年 10 月 21 日取得业务许可证。",["2015-10-21"],[]],
    ["中信证券（山东）有限责任公司","2004 年 4 月，中信证券受让万通证券股权并增资，万通证券更名为中信万通证券有限责任公司。2014 年 4 月更名为中信证券（山东）。",["2014-04"],[]],
    ["华泰证券（上海）资产管理有限公司","2014年10月登记成立，为华泰证券设立的资产管理子公司。2016 年 7 月获批开展公募基金管理业务。",["2016-07"],[]],
    ["中信证券资产管理有限公司","2023年3月在北京登记成立。2023 年 10 月 30 日取得证券期货业务许可证。",["2023-10-30"],[["2023-11","承接中信证券的大集合产品及符合条件的存续私募资产管理计划。"]]],
    ["浙江浙商证券资产管理有限公司","2013年4月成立，同年7月正式营业。2014 年 8 月获批开展公募基金管理业务。",["2014-08"],[]],
    ["华金证券股份有限公司","前身上海久联证券经纪于2000年9月设立。2005年重组为航天证券，2014年引入珠海华发。2014 年 11 月获准由航天证券更名为华金证券有限责任公司，2016 年 12 月完成股份制改造，更名为华金证券股份有限公司。",["2014-11","2016-12"],[["2021-02-22","证监会核准珠海华发投资控股集团成为控股股东。"]]],
    ["万和证券股份有限公司","2002年1月18日设立，初名万和证券经纪有限公司。2011 年 3 月更名为万和证券有限责任公司。2016 年 7 月整体改制为万和证券股份有限公司。",["2011-03"],[["2025-08-26","完成股权过户，国信证券成为控股股东。"]]],
    ["长城证券资产管理有限公司","2023年6月完成工商登记。2024 年 11 月 18 日取得经营证券期货业务许可证；2025 年 4 月正式开展资产管理业务。",["2024-11-18","2025-04"],[]],
    ["万联证券股份有限公司","前身万联证券经纪有限责任公司于2001年8月领取营业执照。2017 年 2 月 7 日完成股份制改造，更名为万联证券股份有限公司。",["2017-02-07"],[["2002-11","获准更名为万联证券有限责任公司，业务范围比照综合类证券公司执行。"]]],
    ["大同证券有限责任公司","1988-05-03 获中国人民银行批准设立。2015 年 5 月 26 日由大同证券经纪有限责任公司更名为大同证券有限责任公司。",["2015-05-26"],[]],
    ["浙商证券股份有限公司","前身金信证券于 2002 年 5 月成立。2006 年 8 月，金信证券完成工商更名，改称浙商证券有限责任公司。2017 年在上交所上市。",["2006-08"],[]],
    ["华安证券资产管理有限公司","2023 年 9 月 1 日获批设立；同年 12 月在合肥登记成立，为华安证券全资子公司。",["2023-09-01"],[["2024-07-22","正式展业并承接母公司资管业务。"]]],
    ["华福证券资产管理有限公司","2023 年 12 月 8 日获批设立，2024 年 2 月设立，9 月正式展业。",["2023-12-08","2024-09"],[]],
    ["天风（上海）证券资产管理有限公司","2020 年 4 月 10 日获批设立，8 月 24 日完成工商登记并领取营业执照。",["2020-04-10"],[]],
    ["第一创业证券承销保荐有限责任公司","原名第一创业摩根大通证券有限责任公司。2010 年 12 月 31 日获准筹备，2011 年 6 月 28 日领取经营证券业务许可证。",["2010-12-31","2011-06-28"],[["2017-10-23","第一创业受让摩根大通所持股权，一创摩根成为其全资子公司并更名。"]]],
    ["野村东方国际证券有限公司","由野村控股、东方国际集团与上海黄浦投控合资设立，2019 年 8 月 20 日在上海登记并领取营业执照。11 月 18 日取得经营证券期货业务许可证，12 月 20 日正式营业。",["2019-11-18","2019-12-20"],[]],
    ["大和证券（中国）有限责任公司","2020 年 8 月获准设立，为北京首家新设外资控股券商；12 月 18 日取得营业执照。2021 年 6 月 10 日取得经营证券期货业务许可证。",["2021-06-10"],[]],
    ["粤开证券股份有限公司","前身为惠州证券公司。2009 年 11 月更名为联讯证券有限责任公司，2014 年完成股份制改造，同年在新三板挂牌。2019 年 12 月 4 日完成工商更名，改称粤开证券股份有限公司。2020 年，注册地由惠州迁至广州。",["2019-12-04"],[]],
  ];
  for (const viewport of [{ width: 320, height: 800 }, { width: 390, height: 844 }, { width: 1280, height: 900 }]) {
    const page = await browser.newPage({ viewport });
    const dialog = page.locator('#issuerDetail');
    const origin = dialog.locator('.detail-profile-origin');
    const important = dialog.locator('.detail-important-changes');
    const loadYear = async (year) => {
      await page.goto(base + '/tools/broker_rank/?year=' + year);
      await page.waitForFunction(y => !document.querySelector('#editions').disabled && document.querySelector('#editions').value === String(y), year);
    };
    const open = async (name, heading = name, query = name) => {
      await page.locator('#companySearch').fill(query);
      const chooser = page.locator('#resultRows button').filter({ has: page.getByText(name, { exact: true }) });
      await chooser.click();
      await dialog.getByRole('heading', { name: heading, exact: true }).waitFor();
    };
    const close = async () => {
      // The dialog restores the opener's focus on its native close event, after it first becomes hidden.
      await dialog.evaluate(el => {
        el.removeAttribute('data-test-closed');
        el.addEventListener('close', () => el.setAttribute('data-test-closed', ''), { once: true });
      });
      await clickDialogClose(dialog.getByRole('button', { name: '关闭详情' }));
      await page.locator('#issuerDetail[data-test-closed]').waitFor({ state: 'attached' });
      await dialog.waitFor({ state: 'hidden' });
    };
    try {
      await loadYear(2025);
      for (const [name, copy, movedDates, retained] of laterOrdinaryCases) {
        await open(name);
        assert.equal(await origin.innerText(), copy);
        assert.equal(await dialog.getByText(copy, { exact: true }).count(), 1);
        for (const date of movedDates) assert.equal(await important.getByText(date, { exact: true }).count(), 0, name + ' ' + date);
        for (const [date, text] of retained) {
          const entry = important.getByText(text, { exact: true });
          assert.equal(await entry.count(), 1, name + ' ' + text);
          assert.equal(await entry.evaluate(el => el.previousElementSibling.textContent), date);
        }
        await close();
      }
      await open('摩根大通证券（中国）有限公司');
      assert.equal(await origin.innerText(), '2019 年 8 月在上海登记成立，设立时由摩根大通控股；2020 年 3 月正式开业。');
      assert.equal(await important.getByText('摩根大通国际金融成为唯一股东，公司转为国内首家外资全资控股券商。', { exact: true }).count(), 1);
      assert.doesNotMatch(await dialog.innerText(), /2010 年 12 月 31 日获准筹备/);
      await close();
      await open('华安证券股份有限公司');
      assert.doesNotMatch(await dialog.innerText(), /2023 年 9 月 1 日获批设立/);
      await close();
      await open('东方证券股份有限公司');
      assert.doesNotMatch(await dialog.innerText(), /2019 年 8 月 20 日在上海登记并领取营业执照/);
      await close();
      await loadYear(2013);
      await open('联讯证券有限责任公司', '粤开证券股份有限公司', '粤开证券');
      assert.equal(await dialog.getByLabel('详情年度').inputValue(), '2013');
      assert.equal(await dialog.locator('.detail-selected-alias').innerText(), '当年名称：联讯证券有限责任公司');
      assert.equal(await origin.innerText(), laterOrdinaryCases.find(row => row[0] === '粤开证券股份有限公司')[1]);
      await close();
    } finally { await page.close(); }
  }
  // Check the same shared origin from historical and current rows without changing either annual identity.
  const groupedOrigins = [
    ["万和证券股份有限公司","2002年1月18日设立，初名万和证券经纪有限公司。2011 年 3 月更名为万和证券有限责任公司。2016 年 7 月整体改制为万和证券股份有限公司。",[],["万和证券经纪有限公司"],[[2025,"万和证券股份有限公司"],[2006,"万和证券经纪有限公司"]],[]],
    ["中山证券有限责任公司","前身中山证券公司于1993年4月设立。2001 年获批将注册地由中山迁至深圳，2003 年更名为中山证券有限责任公司。",[],["中山证券有限责任公司"],[[2025,"中山证券有限责任公司"],[2005,"中山证券有限责任公司"]],[]],
    ["中天证券股份有限公司","2004 年 7 月，经辽宁省政府批准，由原辽宁东方证券公司等四家机构的证券类资产重组设立。2016 年 3 月由中天证券有限责任公司改制为中天证券股份有限公司。",[],["中天证券有限责任公司"],[[2025,"中天证券股份有限公司"],[2015,"中天证券有限责任公司"]],[]],
    ["南京证券股份有限公司","1990 年由中国人民银行南京分行发起设立。2012 年 9 月由南京证券有限责任公司整体改制为股份有限公司。2018 年 6 月 13 日在上交所上市。",[],["南京证券有限责任公司"],[[2025,"南京证券股份有限公司"],[2011,"南京证券有限责任公司"]],[]],
    ["太平洋证券股份有限公司","2004 年 1 月在昆明新设，成立后承接原云南证券的客户资产和员工。2007 年 4 月由太平洋证券有限责任公司整体改制为股份有限公司。2007 年 12 月在上交所上市。",[],["太平洋证券有限责任公司"],[[2025,"太平洋证券股份有限公司"],[2006,"太平洋证券有限责任公司"]],[]],
    ["中国中金财富证券有限公司","2005年9月以承接原南方证券相关证券类资产为基础设立，初名中国建银投资证券；2011 年 11 月更名为中国中投证券；2017年成为中金公司全资子公司。2019 年 8 月 13 日，中国中投证券完成工商更名，改称中国中金财富证券。",["2019-08-13"],["中国建银投资证券","中国中投证券","中国中金财富"],[[2025,"中国中金财富证券有限公司"],[2019,"中国中金财富证券有限公司"],[2018,"中国中投证券有限责任公司"],[2005,"中国建银投资证券有限责任公司"]],[]],
    ["金融街证券股份有限公司","前身为 1992 年组建的内蒙古自治区证券公司，1998 年改制为有限责任公司，2002 年更名为恒泰证券，2008 年 11 月获批改制为股份有限公司。2015 年在港交所上市，2025 年 9 月 9 日更名为金融街证券。",["2025-09-09"],["恒泰证券","金融街证券"],[[2025,"金融街证券股份有限公司"],[2024,"恒泰证券股份有限公司"],[2020,"恒泰证券股份有限公司"],[2005,"恒泰证券有限责任公司"]],[["2023-02-17","华融投资完成股份过户，金融街集团成为实际控制人。"],["2020-03","天风证券完成首批股份过户，持股 20.43%，成为主要股东，未取得控制权。"]]],
    ["诚通证券股份有限公司","2003 年 6 月成立，原名新时代证券有限责任公司。2022 年 6 月 2 日，新时代证券股份有限公司完成工商更名，改称诚通证券股份有限公司。",["2022-06-02"],["新时代证券","诚通证券"],[[2025,"诚通证券股份有限公司"],[2022,"诚通证券股份有限公司"],[2021,"新时代证券股份有限公司"],[2005,"新时代证券有限责任公司"]],[["2022-04","中国诚通完成受让股份的工商备案，成为控股股东。"],["2022-05-27","证监会结束对新时代证券的行政接管。"]]],
    ["华龙证券股份有限公司","2001-04-30 前身华龙证券有限责任公司完成工商登记。由甘肃省信托投资公司等四家信托机构所属证券营业部联合组建。2014 年 12 月 9 日，华龙证券有限责任公司整体变更为华龙证券股份有限公司。",["2014-12-09"],["华龙证券有限责任公司","华龙证券股份有限公司"],[[2025,"华龙证券股份有限公司"],[2014,"华龙证券股份有限公司"],[2013,"华龙证券有限责任公司"],[2005,"华龙证券有限责任公司"]],[]],
    ["联储证券股份有限公司","2001 年在深圳由五家证券交易中心联合改组设立，原名众成证券经纪；2016 年 2 月更名为联储证券。2023 年 8 月 28 日完成股份制工商变更。",["2023-08-28"],["众成证券","联储证券"],[[2025,"联储证券股份有限公司"],[2023,"联储证券股份有限公司"],[2022,"联储证券有限责任公司"],[2016,"联储证券有限责任公司"],[2005,"众成证券经纪有限公司"]],[["2021-05-18","注册地由广东深圳迁至山东青岛。"]]],
    ["财信证券股份有限公司","2002 年 8 月由湖南信托与湖南国投共同发起设立，原名财富证券有限责任公司。2020 年 3 月 6 日，财富证券有限责任公司更名为财信证券有限责任公司；2021 年 12 月完成股份制改造，改称财信证券股份有限公司。",["2020-03-06","2021-12"],["财富证券","财信证券"],[[2025,"财信证券股份有限公司"],[2021,"财信证券股份有限公司"],[2020,"财信证券有限责任公司"],[2019,"财富证券有限责任公司"],[2005,"财富证券有限责任公司"]],[]],
    ["国新证券股份有限公司","2007 年 9 月在北京成立，原名华融证券，由中国华融和葛洲坝集团共同发起。2022 年 7 月 29 日，华融证券完成工商更名，改称国新证券。",["2022-07-29"],["华融证券","国新证券"],[[2025,"国新证券股份有限公司"],[2022,"国新证券股份有限公司"],[2021,"华融证券股份有限公司"],[2016,"华融证券股份有限公司"],[2015,"华融证券股份有限公司"],[2008,"华融证券股份有限公司"],[2007,"华融证券股份有限公司"]],[["2022-06-24","国新资本完成股权交割，成为控股股东；中国国新成为实际控制人。"]]],
    ["华兴证券有限公司","2016 年 8 月在上海登记成立，原名华菁证券，同年 10 月取得证券期货业务许可证。2020 年 12 月，华菁证券更名为华兴证券。",["2020-12"],["华菁证券","华兴证券"],[[2025,"华兴证券有限公司"],[2020,"华兴证券有限公司"],[2019,"华菁证券有限公司"],[2017,"华菁证券有限公司"],[2016,"华菁证券有限公司"]],[]],
  ];
  const heldGroupedOrigins = [
    ["上海国泰海通证券资产管理有限公司","由国泰君安证券出资设立，2010 年 8 月 27 日在上海登记成立，10 月 18 日开业。原名上海国泰君安证券资产管理有限公司。",[["2020-12","获批开展公募基金管理业务。"],["2025-07-25","更名：由上海国泰君安证券资产管理有限公司更为现名。"],["2026-04-30","吸收合并交割：吸收合并上海海通证券资产管理有限公司完成交割。2025年度财务不包含这次合并。"]]],
    ["国投证券资产管理有限公司","2020-01-16 在深圳成立，原名安信证券资产管理有限公司。",[["2020-06","获业务许可证并开业。"],["2024-11-25","安信证券资产管理有限公司完成工商更名，改称国投证券资产管理有限公司。"]]],
    ["华宝证券股份有限公司","前身富成证券经纪于2002年3月4日在上海登记成立。",[["2007-06","富成证券经纪更名为华宝证券经纪。"],["2009-08","更名为华宝证券有限责任公司。"],["2021-03-05","整体变更为华宝证券股份有限公司并获换发营业执照。"]]],
  ];
  for (const viewport of [{ width: 320, height: 800 }, { width: 390, height: 844 }, { width: 1280, height: 900 }]) {
    const page = await browser.newPage({ viewport });
    const dialog = page.locator('#issuerDetail');
    const events = dialog.locator('.detail-important-changes');
    const origin = dialog.locator('.detail-profile-origin');
    const yearChoice = dialog.getByLabel('详情年度');
    const search = page.locator('#companySearch');
    const loadYear = async (year) => {
      await page.goto(base + '/tools/broker_rank/?year=' + year);
      await page.waitForFunction(y => !document.querySelector('#editions').disabled && document.querySelector('#editions').value === String(y), year);
    };
    const close = async () => {
      await dialog.evaluate(el => {
        el.removeAttribute('data-test-closed');
        el.addEventListener('close', () => el.setAttribute('data-test-closed', ''), { once: true });
      });
      await clickDialogClose(dialog.getByRole('button', { name: '关闭详情' }));
      await page.locator('#issuerDetail[data-test-closed]').waitFor({ state: 'attached' });
      await dialog.waitFor({ state: 'hidden' });
    };
    const exactHistory = async (copy, moved, retained) => {
      assert.equal(await origin.innerText(), copy);
      assert.equal(await dialog.getByText(copy, { exact: true }).count(), 1);
      for (const date of moved) assert.equal(await events.getByText(date, { exact: true }).count(), 0);
      for (const [date, text] of retained) {
        const entry = events.getByText(text, { exact: true });
        assert.equal(await entry.count(), 1, text);
        assert.equal(await entry.evaluate(el => el.previousElementSibling.textContent), date);
      }
    };
    const row = name => page.locator('#resultRows tr').filter({ has: page.locator('.bank-name').getByText(name, { exact: true }) });
    const checkYear = async (year, name, latest) => {
      assert.equal(await yearChoice.inputValue(), String(year));
      assert.match(await dialog.locator('.detail-active-year th').innerText(), new RegExp('^' + year + ' 年'));
      const alias = dialog.locator('.detail-selected-alias');
      if (name === latest) assert.equal(await alias.count(), 0);
      else assert.equal(await alias.innerText(), '当年名称：' + name);
    };
    try {
      for (const [latest, copy, moved, queries, yearNames, retained] of groupedOrigins) {
        const oldest = yearNames[yearNames.length - 1];
        for (const [year, name] of yearNames) {
          await loadYear(year);
          const result = row(name);
          for (const query of queries) {
            await search.fill(query);
            await result.waitFor({ state: 'visible' });
            assert.equal(await result.count(), 1, [year, query, name]);
            assert.equal(await search.inputValue(), query);
          }
          const before = await result.innerText();
          const address = page.url();
          await result.getByRole('button').click();
          await dialog.getByRole('heading', { name: latest, exact: true }).waitFor();
          await checkYear(year, name, latest);
          await exactHistory(copy, moved, retained);
          if (year === 2025 || year === oldest[0]) {
            const other = year === 2025 ? oldest : yearNames[0];
            await yearChoice.selectOption(String(other[0]));
            await checkYear(other[0], other[1], latest);
            await exactHistory(copy, moved, retained);
          }
          assert.equal(page.url(), address);
          await close();
          assert.equal(await result.innerText(), before);
          assert.equal(await search.inputValue(), queries[queries.length - 1]);
        }
      }
      await loadYear(2025);
      for (const [name, copy, stillImportant] of heldGroupedOrigins) {
        await search.fill(name);
        await row(name).getByRole('button').click();
        await dialog.getByRole('heading', { name, exact: true }).waitFor();
        await exactHistory(copy, [], stillImportant);
        await close();
      }
    } finally { await page.close(); }
  }
  console.log('Mobile ranking tables pass at 320px, 390px and desktop: ' + specs.map(([name]) => name).join(', '));
} finally {
  await browser.close();
}
