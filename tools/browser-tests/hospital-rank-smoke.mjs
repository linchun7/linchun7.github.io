import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium, firefox, webkit } from 'playwright';

const browserName = process.env.PLAYWRIGHT_BROWSER || 'chromium';
const browserType = { chromium, firefox, webkit }[browserName];
if (!browserType) throw new Error(`Unsupported browser: ${browserName}`);

const renderStaticScript = fileURLToPath(new URL('../hospital_rank/scripts/render_static.py', import.meta.url));
const futureYearScript = fileURLToPath(new URL('../hospital_rank/scripts/test_future_year.py', import.meta.url));
const python = process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
const pythonOptions = { stdio: 'inherit', windowsHide: true };
execFileSync(python, [renderStaticScript, '--check'], pythonOptions);
execFileSync(python, ['-B', futureYearScript], pythonOptions);
execFileSync(python, ['-B', fileURLToPath(new URL('../hospital_rank/scripts/test_contract.py', import.meta.url))], pythonOptions);

const rankings = JSON.parse(await readFile(new URL('../hospital_rank/data/rankings.json', import.meta.url), 'utf8'));
assert.equal(rankings.schemaVersion, 1, 'normalized ranking schema should be v1');
const recordsThrough2023 = rankings.years
    .filter(year => Number(year.year) <= 2023)
    .reduce((sum, year) => sum + year.records.length, 0);
assert.equal(recordsThrough2023, 1430, 'the verified 2009–2023 historical baseline should remain complete');
assert.ok(rankings.hospitals.length >= 127, 'hospital entities should retain the verified historical baseline');
assert.equal(rankings.years.find(year => year.year === 2011)?.records.length, 100, '2011 missing legacy year should be recovered');
const totalRecords = rankings.years.reduce((sum, year) => sum + year.records.length, 0);
const totalHospitals = new Set(rankings.years.flatMap(year => year.records.map(record => record.hospitalId))).size;
const totalPages = Math.ceil(totalRecords / 100);
const latestYearBlock = [...rankings.years].sort((a, b) => Number(b.year) - Number(a.year))[0];
const latestYear = Number(latestYearBlock.year);
const xijing = rankings.hospitals.find(hospital => /西京医院|第一附属医院/.test(hospital.name) && hospital.aliases.includes('第四军医大学西京医院'));
assert.ok(xijing, 'original 2011 published hospital name should be preserved as an alias');

const baseUrl = (process.env.BASE_URL || 'http://127.0.0.1:4173').replace(/\/$/, '');
const browser = await browserType.launch({ headless: true });

const noJsContext = await browser.newContext({ viewport: { width: 1365, height: 900 }, javaScriptEnabled: false });
try {
    const staticPage = await noJsContext.newPage();
    await staticPage.goto(`${baseUrl}/tools/hospital_rank/`, { waitUntil: 'domcontentloaded' });
    const staticRows = staticPage.locator('#hospitalList tr.data-row[data-static-prerendered="true"]');
    assert.equal(await staticRows.count(), latestYearBlock.records.length, 'static HTML should contain the complete latest-year ranking before JavaScript runs');
    assert.equal((await staticPage.locator('#workspaceTitle').innerText()).trim(), `${latestYear} 年医院榜单 · 共 ${latestYearBlock.records.length} 家医院`, 'static title should already be in its final hydrated form');
    assert.match(await staticPage.locator('#resultSummary').textContent(), new RegExp(`共 ${latestYearBlock.records.length} 家医院`));
    assert.equal(await staticPage.locator('#yearSelect').inputValue(), String(latestYear), 'static HTML should preselect the latest year from rankings.json');
    assert.equal(await staticRows.first().getAttribute('data-year'), String(latestYear), 'static HTML rows should come from the latest year in rankings.json');
    assert.match(await staticPage.locator('noscript').innerText(), /最新年度静态榜单/);
    assert.equal((await staticPage.locator('#rankColumnLabel').innerText()).trim(), latestYearBlock.rankingMode === 'grade' ? '等级' : '排名', 'no-JS static header should match the latest ranking mode');
    assert.equal(await staticPage.locator('#hospitalTable thead .sort-indicator').count(), 0, 'static HTML must not expose legacy text sort arrows');
    assert.equal(await staticPage.locator('#hospitalTable thead svg.lucide-arrow-up-down[data-sort-icon]').count(), 8, 'all static sort headers should already contain final Lucide SVGs');
    assert.equal(await staticPage.locator('#hospitalTable thead i[data-lucide]').count(), 0, 'static sort icons must not depend on async Lucide placeholders');
    assert.equal(await staticPage.locator('#hospitalList .hospital-history-button').count(), 0, 'no-JS static hospital names must not be dead buttons');
    assert.equal(await staticPage.locator('head > style').count(), 0, 'hospital page-specific CSS should stay in the versioned external stylesheet');
    assert.match((await staticPage.locator('html').getAttribute('data-rankings-version')) || '', /^[0-9a-f]{8}$/, 'static HTML should carry a rankings content version');
} finally {
    await noJsContext.close();
}

const hydrationContext = await browser.newContext({ viewport: { width: 1365, height: 900 } });
try {
    const hydrationPage = await hydrationContext.newPage();
    let releaseRankings;
    const rankingsGate = new Promise(resolve => { releaseRankings = resolve; });
    await hydrationPage.route('**/tools/hospital_rank/data/rankings.json*', async route => {
        await rankingsGate;
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(rankings) });
    });
    await hydrationPage.route('**/googletagmanager.com/**', route => route.abort());
    await hydrationPage.goto(`${baseUrl}/tools/hospital_rank/`, { waitUntil: 'domcontentloaded' });
    assert.equal((await hydrationPage.locator('#rankColumnLabel').innerText()).trim(), latestYearBlock.rankingMode === 'grade' ? '等级' : '排名', 'rank label must not flash a generic mixed-mode placeholder while data is loading');
    assert.equal((await hydrationPage.locator('#workspaceTitle').innerText()).trim(), `${latestYear} 年医院榜单 · 共 ${latestYearBlock.records.length} 家医院`, 'title must not change during initial data hydration');
    assert.equal((await hydrationPage.locator('.data-disclaimer').innerText()).trim(), '榜单说明：数字年份按官方名次展示；等级内官方不分先后。本站按最近一次数字排名作同等级参考排序，不代表当年名次。', 'disclaimer must already be final before interactive data loads');
    assert.equal(await hydrationPage.locator('#hospitalTable thead .sort-indicator').count(), 0, 'legacy sort arrows must never appear during hydration');
    assert.equal(await hydrationPage.locator('#hospitalTable thead svg.lucide-arrow-up-down[data-sort-icon]').count(), 8, 'final Lucide sort icons should exist before rankings JSON is released');
    const beforeNameBox = await hydrationPage.locator('#hospitalList tr.data-row').first().locator('.hospital-name').boundingBox();
    const beforeTableBox = await hydrationPage.locator('#hospitalTable').boundingBox();
    const visibleRankIcon = hydrationPage.locator('#hospitalTable thead button[data-sort="排名"] [data-sort-icon]');
    const beforeIconBox = await visibleRankIcon.boundingBox();
    const beforeIconHtml = await visibleRankIcon.evaluate(element => element.outerHTML);
    assert.ok(beforeNameBox && beforeTableBox && beforeIconBox, 'pre-hydration geometry should be measurable');
    releaseRankings();
    await hydrationPage.waitForSelector('#hospitalList .hospital-history-button');
    assert.equal((await hydrationPage.locator('#rankColumnLabel').innerText()).trim(), latestYearBlock.rankingMode === 'grade' ? '等级' : '排名', 'rank label should remain stable after hydration');
    assert.equal(await hydrationPage.locator('#hospitalTable thead .sort-indicator').count(), 0, 'legacy sort arrows must stay removed after hydration');
    assert.equal(await hydrationPage.locator('#hospitalTable thead i[data-lucide]').count(), 0, 'sort states must be rendered synchronously as SVGs');
    const afterNameBox = await hydrationPage.locator('#hospitalList tr.data-row').first().locator('.hospital-name').boundingBox();
    const afterTableBox = await hydrationPage.locator('#hospitalTable').boundingBox();
    const afterIconBox = await visibleRankIcon.boundingBox();
    const afterIconHtml = await visibleRankIcon.evaluate(element => element.outerHTML);
    assert.ok(afterNameBox && afterTableBox && afterIconBox, 'post-hydration geometry should be measurable');
    const maxDelta = (before, after) => Math.max(...['x', 'y', 'width', 'height'].map(key => Math.abs(before[key] - after[key])));
    assert.ok(maxDelta(beforeNameBox, afterNameBox) <= 1, `hospital-name geometry must stay stable through hydration, delta=${maxDelta(beforeNameBox, afterNameBox)}`);
    assert.ok(maxDelta(beforeTableBox, afterTableBox) <= 1, `table geometry must stay stable through hydration, delta=${maxDelta(beforeTableBox, afterTableBox)}`);
    assert.ok(maxDelta(beforeIconBox, afterIconBox) <= 1, `sort-icon geometry must stay stable through hydration, delta=${maxDelta(beforeIconBox, afterIconBox)}`);
    assert.equal(afterIconHtml, beforeIconHtml, 'initial hydration must not replace an already-final sort SVG');
} finally {
    await hydrationContext.close();
}

const mobileContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
try {
    const mobile = await mobileContext.newPage();
    await mobile.route('**/googletagmanager.com/**', route => route.abort());
    await mobile.goto(`${baseUrl}/tools/hospital_rank/`, { waitUntil: 'domcontentloaded' });
    await mobile.waitForSelector('#hospitalList .hospital-history-button');
    assert.equal(await mobile.locator('#dataStatus').isVisible(), false, 'normal mobile header should not repeat the latest year');
    assert.match(await mobile.locator('#workspaceTitle').innerText(), new RegExp(String(latestYear)));
    const olderYear = latestYear - 1;
    await mobile.locator('#yearSelect').selectOption(String(olderYear));
    await mobile.waitForFunction(year => document.getElementById('workspaceTitle').textContent.startsWith(String(year)), olderYear);
    assert.equal(await mobile.locator('#dataStatus').isVisible(), false, 'viewing an older edition should not reintroduce the latest-year badge');
} finally {
    await mobileContext.close();
}

const failureContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
try {
    const failurePage = await failureContext.newPage();
    await failurePage.route('**/googletagmanager.com/**', route => route.abort());
    await failurePage.route('**/tools/hospital_rank/data/rankings.json*', route => route.abort());
    await failurePage.goto(`${baseUrl}/tools/hospital_rank/`, { waitUntil: 'domcontentloaded' });
    await failurePage.waitForFunction(() => document.querySelector('#dataStatus')?.textContent.includes('交互加载失败'));
    const fallbackRows = failurePage.locator('#hospitalList tr.data-row[data-static-prerendered="true"]');
    assert.equal(await fallbackRows.count(), latestYearBlock.records.length, 'failed interactive data load should preserve the static latest-year ranking');
    assert.match(await failurePage.locator('#dataStatus').innerText(), /已显示静态最新榜单/);
    assert.equal(await failurePage.locator('#dataStatus').isVisible(), true, 'mobile must retain the fallback warning');
    assert.equal(await failurePage.locator('#yearSelect').isDisabled(), true, 'failed interactive data load should disable inactive filters');
    assert.equal(await fallbackRows.locator('.hospital-history-button').count(), 0, 'static fallback should not expose a dead history action');
} finally {
    await failureContext.close();
}

const context = await browser.newContext({ viewport: { width: 1365, height: 900 } });
const page = await context.newPage();
const pageErrors = [];
const rankingRequests = [];
const lucideRequests = [];
page.on('pageerror', error => pageErrors.push(error));
page.on('request', request => {
    if (request.url().includes('/tools/hospital_rank/data/rankings.json')) rankingRequests.push(request.url());
    if (request.url().includes('lucide-subset.js')) lucideRequests.push(request.url());
});
await page.route('**/googletagmanager.com/**', route => route.abort());

try {
    await page.goto(`${baseUrl}/tools/hospital_rank/`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#hospitalList .hospital-history-button');

    assert.equal(await page.locator('script[src*="echarts"]').count(), 0, 'ECharts should stay removed');
    assert.equal(await page.locator('script[src$="data.js"]').count(), 0, 'legacy data.js should stay removed');
    assert.equal(await page.locator('.overview').count(), 0, 'duplicated top ranking explanation should be removed');
    assert.equal((await page.locator('#dataStatus').innerText()).trim(), `最新数据 ${latestYear} 年`, 'latest-data status should stay concise');
    assert.equal(rankingRequests.length, 1, 'rankings JSON should be requested once during initialization');
    assert.match(rankingRequests[0], /rankings\.json\?v=[0-9a-f]{8}(?:&|$)/, 'rankings JSON request should be cache-busted by its content version');
    assert.equal(lucideRequests.length, 0, 'sort icons should not require an async Lucide module request');
    assert.doesNotMatch(await page.locator('#dataStatus').innerText(), /已结构化核验/);

    assert.equal(await page.locator('#yearSelect').inputValue(), String(latestYear), 'latest year should be selected by default');
    let rows = page.locator('#hospitalList tr.data-row');
    assert.equal(await rows.count(), latestYearBlock.records.length, 'default view should render the complete latest-year ranking');
    assert.equal((await page.locator('#workspaceTitle').innerText()).trim(), `${latestYear} 年医院榜单 · 共 ${latestYearBlock.records.length} 家医院`);
    assert.equal(await page.locator('#resultSummary').evaluate(element => getComputedStyle(element).display), 'none', 'duplicate result summary should stay visually hidden');
    assert.equal(await page.locator('#rankingModeNote').evaluate(element => getComputedStyle(element).display), 'none', 'grade methodology must not occupy toolbar height');
    assert.equal((await page.locator('#rankColumnLabel').innerText()).trim(), latestYearBlock.rankingMode === 'grade' ? '等级' : '排名', 'latest-year result label should match its ranking mode');
    assert.equal((await page.locator('#provinceSelect option').first().innerText()).trim(), '全部省份', 'province filter should use the full default label');

    const headingBox = await page.locator('.workspace-heading').boundingBox();
    const filtersBox = await page.locator('.filters').boundingBox();
    assert.ok(headingBox && filtersBox, 'toolbar heading and filters should be measurable');
    const headingCenterY = headingBox.y + headingBox.height / 2;
    const filtersCenterY = filtersBox.y + filtersBox.height / 2;
    assert.ok(Math.abs(headingCenterY - filtersCenterY) <= 2, `toolbar heading should be vertically centered with filters, delta=${Math.abs(headingCenterY - filtersCenterY)}`);

    await page.waitForSelector('#hospitalTable thead button[data-sort="医院名称"] svg.lucide-arrow-up-down');
    const unsortedIconClass = await page.locator('#hospitalTable thead button[data-sort="医院名称"] svg').getAttribute('class');
    assert.match(unsortedIconClass || '', /lucide-arrow-up-down/, 'unsorted header should use the shared iCloud Lucide arrow-up-down icon');

    await page.locator('#yearSelect').selectOption('2023');
    await page.waitForFunction(() => document.querySelector('#workspaceTitle')?.textContent.includes('2023 年医院榜单'));
    const yearHeaderDisplay = await page.locator('#hospitalTable th').nth(0).evaluate(element => getComputedStyle(element).display);
    assert.equal(yearHeaderDisplay, 'none', 'single-year view should hide the repeated year column');
    const scoreHeaderDisplay = await page.locator('#hospitalTable th').nth(3).evaluate(element => getComputedStyle(element).display);
    assert.equal(scoreHeaderDisplay, 'none', 'score columns should be hidden for grade-only years');

    const gradeToolbarHeight = await page.locator('.workspace-toolbar').evaluate(element => element.getBoundingClientRect().height);
    await page.locator('#yearSelect').selectOption('2022');
    await page.waitForFunction(() => document.querySelector('#workspaceTitle')?.textContent.includes('2022 年医院榜单'));
    assert.equal((await page.locator('#rankColumnLabel').innerText()).trim(), '排名', 'numeric year should label the result column as 排名');
    assert.equal((await page.locator('#workspaceTitle').innerText()).trim(), '2022 年医院榜单 · 共 100 家医院');
    const numericToolbarHeight = await page.locator('.workspace-toolbar').evaluate(element => element.getBoundingClientRect().height);
    assert.ok(Math.abs(gradeToolbarHeight - numericToolbarHeight) <= 1, 'switching grade/numeric years must not change toolbar height');

    await page.locator('#yearSelect').selectOption('2023');
    await page.waitForFunction(() => document.querySelector('#workspaceTitle')?.textContent.includes('2023 年医院榜单'));
    rows = page.locator('#hospitalList tr.data-row');
    const firstRow = rows.first();
    assert.equal((await firstRow.locator('td').nth(1).innerText()).trim(), 'A++++', '2023 should render official grade values');
    assert.match(await firstRow.locator('td').nth(2).innerText(), /北京协和医院/, 'same-grade display should use the nearest numeric ranking as historical reference');

    await firstRow.evaluate(element => { element.dataset.performanceSentinel = 'preserve-me'; });
    const firstHistoryButton = firstRow.locator('.hospital-history-button');
    await firstHistoryButton.click();
    await page.locator('#historyDialog').waitFor({ state: 'visible' });
    assert.equal(await page.locator('#hospitalList tr.data-row').first().getAttribute('data-performance-sentinel'), 'preserve-me', 'opening history must not rebuild the ranking table');

    const historyText = await page.locator('#historyDialog').innerText();
    assert.match(historyText, /历年榜单/);
    assert.match(historyText, /2023 年/);
    assert.match(historyText, /2022 年/);
    assert.doesNotMatch(historyText, /同等级内/, 'hospital detail should not repeat global grade-ordering methodology');

    await page.locator('#historyDialogClose').click();
    await page.locator('#historyDialog').waitFor({ state: 'hidden' });
    assert.equal(await firstHistoryButton.evaluate(element => element === document.activeElement), true, 'dialog close should restore focus to the hospital trigger');

    const rankSortButton = page.locator('#hospitalTable thead button[data-sort="排名"]');
    await rankSortButton.click();
    await page.waitForSelector('#hospitalTable thead button[data-sort="排名"] svg.lucide-arrow-up');
    assert.equal(await rankSortButton.locator('svg.lucide-arrow-up').count(), 1, 'ascending sort should use iCloud Lucide arrow-up');
    await rankSortButton.click();
    await page.waitForSelector('#hospitalTable thead button[data-sort="排名"] svg.lucide-arrow-down');
    assert.equal(await rankSortButton.locator('svg.lucide-arrow-down').count(), 1, 'descending sort should use iCloud Lucide arrow-down');

    await page.locator('#yearSelect').selectOption('');
    await page.waitForFunction(() => document.querySelectorAll('#hospitalList tr.data-row').length === 100);
    rows = page.locator('#hospitalList tr.data-row');
    assert.equal(await rows.count(), 100, 'all-years mode should be paginated to 100 rows');
    assert.equal((await page.locator('#workspaceTitle').innerText()).trim(), `历年医院榜单 · 共 ${totalRecords} 条记录 · ${totalHospitals} 家医院`);
    assert.equal((await page.locator('#rankColumnLabel').innerText()).trim(), '排名 / 等级', 'mixed all-years view should explicitly cover both ranking systems');
    assert.equal(await page.locator('#pagination').isVisible(), true, 'pagination should appear for all-years mode');
    assert.equal((await page.locator('#paginationStatus').innerText()).trim(), `第 1 / ${totalPages} 页`);
    assert.equal((await rows.first().locator('td').nth(0).innerText()).trim(), String(latestYear));
    const allYearsHeaderDisplay = await page.locator('#hospitalTable th').nth(0).evaluate(element => getComputedStyle(element).display);
    assert.notEqual(allYearsHeaderDisplay, 'none', 'all-years view should restore the year column');

    await page.locator('#nextPage').click();
    await page.waitForFunction(expected => document.querySelector('#paginationStatus')?.textContent.includes(expected), `第 2 / ${totalPages} 页`);
    rows = page.locator('#hospitalList tr.data-row');
    assert.ok(await rows.count() > 0 && await rows.count() <= 100, 'second all-years page should contain the next page of records');

    await page.locator('#yearSelect').selectOption('2011');
    await page.locator('#hospitalSearch').fill('天津市眼科医院');
    await page.waitForTimeout(220);
    rows = page.locator('#hospitalList tr.data-row');
    assert.equal(await rows.count(), 1, 'source-only 2011 hospital should be searchable');
    assert.equal((await rows.first().locator('td').nth(1).innerText()).trim(), '98');
    assert.match(await rows.first().innerText(), /天津市眼科医院/);

    await page.locator('#yearSelect').selectOption('');
    await page.locator('#hospitalSearch').fill('第四军医大学西京医院');
    await page.waitForTimeout(220);
    rows = page.locator('#hospitalList tr.data-row');
    assert.ok(await rows.count() > 1, 'confirmed historical name should resolve to the same hospital history');
    await rows.first().locator('.hospital-history-button').click();
    await page.locator('#historyDialog').waitFor({ state: 'visible' });
    assert.match(await page.locator('#historyDialog').innerText(), /历史名称\/别名/);
    assert.match(await page.locator('#historyDialog').innerText(), /第四军医大学西京医院/);
    await page.locator('#historyDialogClose').click();
    await page.locator('#historyDialog').waitFor({ state: 'hidden' });
    await page.waitForFunction(() => !document.getElementById('historyDialog').open);

    await page.locator('#hospitalSearch').fill('复旦大学附属儿科医院');
    await page.locator('#yearSelect').selectOption('2014');
    // A row count of one can still describe the previous hospital while a debounced search settles.
    await page.waitForFunction(() => {
        const matches = document.querySelectorAll('#hospitalList tr.data-row');
        return document.getElementById('yearSelect').value === '2014'
            && document.getElementById('hospitalSearch').value === '复旦大学附属儿科医院'
            && matches.length === 1
            && matches[0].querySelector('.hospital-history-button')?.textContent.includes('复旦大学附属儿科医院');
    });
    rows = page.locator('#hospitalList tr.data-row');
    assert.equal(await rows.count(), 1, 'known 2014 source anomaly hospital should be searchable');
    await rows.first().locator('.hospital-history-button').click();
    await page.locator('#historyDialog').waitFor({ state: 'visible' });
    assert.match(await page.locator('#historyDialogTitle').innerText(), /复旦大学附属儿科医院/);
    const anomalyText = await page.locator('#historyDialog').innerText();
    assert.match(anomalyText, /来源数据备注/);
    assert.match(anomalyText, /14\.799/);
    assert.match(anomalyText, /保留来源展示值/);
    await page.locator('#historyDialogClose').click();

    await page.locator('#hospitalSearch').fill('');
    await page.setViewportSize({ width: 390, height: 844 });
    await page.locator('#yearSelect').selectOption('2023');
    await page.waitForFunction(() => document.querySelector('#hospitalTable')?.classList.contains('grade-mode'));
    const tableOverflow = await page.locator('.table-scroll').evaluate(element => element.scrollWidth - element.clientWidth);
    assert.ok(tableOverflow <= 1, `single-year grade table should fit a 390px viewport, overflow=${tableOverflow}`);
    const cityHeader = page.locator('#hospitalTable th').nth(7);
    assert.equal(await cityHeader.isVisible(), false, 'compact mode keeps grade and hospital name');
    const fullTable = page.getByRole('checkbox', { name: '完整表格' });
    await fullTable.check();
    assert.equal(await cityHeader.isVisible(), true, 'full mode restores geography');
    const firstMobileRow = page.locator('#hospitalList tr.data-row').first();
    assert.match(await firstMobileRow.locator('td').nth(6).innerText(), /市|省|区/);
    assert.match(await firstMobileRow.locator('td').nth(7).innerText(), /市|州|区|县/);
    await fullTable.uncheck();

    const bottomNotice = await page.locator('.data-disclaimer').innerText();
    assert.equal(bottomNotice.trim(), '榜单说明：数字年份按官方名次展示；等级内官方不分先后。本站按最近一次数字排名作同等级参考排序，不代表当年名次。', 'bottom explanation should stay concise and final');

    assert.deepEqual(pageErrors.map(error => error.message), [], 'page should not emit runtime errors');
} finally {
    await context.close();
    await browser.close();
}

await import('./hospital-rank-regression.mjs');
await import('./hospital-dialog-pointer-regression.mjs');
