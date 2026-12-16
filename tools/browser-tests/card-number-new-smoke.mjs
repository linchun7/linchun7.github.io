import assert from 'node:assert/strict';
import { chromium, firefox, webkit } from 'playwright';

const browserName = process.env.PLAYWRIGHT_BROWSER || 'chromium';
const browserType = { chromium, firefox, webkit }[browserName];
if (!browserType) throw new Error(`Unsupported browser: ${browserName}`);

const baseUrl = (process.env.BASE_URL || 'http://127.0.0.1:4173').replace(/\/$/, '');
const browser = await browserType.launch({ headless: true });

async function waitForDone(page) {
    await page.waitForFunction(() => {
        const status = document.querySelector('#status-bar');
        const stop = document.querySelector('#stopBtn');
        return status && !status.hidden && stop && stop.hidden;
    });
}

try {
    const context = await browser.newContext();
    const page = await context.newPage();
    const pageErrors = [];
    page.on('pageerror', (error) => pageErrors.push(error));
    await page.route('**/googletagmanager.com/**', (route) => route.abort());

    await page.goto(`${baseUrl}/tools/card_number_new/`, { waitUntil: 'domcontentloaded' });
    assert.match(await page.locator('.stat-item').nth(1).textContent(), /生成结果/);

    await page.fill('#inputField', '７９９２７３９８７１＊?');
    assert.equal(await page.locator('#inputField').inputValue(), '７９９２７３９８７１＊?');
    assert.match(await page.locator('#toast').textContent(), /计算时忽略不支持字符/);
    assert.match(await page.locator('#toast').textContent(), /\?/);

    await page.click('#calcBtn');
    await waitForDone(page);
    assert.equal(await page.locator('#expectedCount').textContent(), '1');
    assert.equal(await page.locator('#resultCount').textContent(), '1');
    assert.equal(await page.locator('.result-row').getAttribute('data-clipboard'), '79927398713');

    await page.click('#clearBtn');
    await page.fill('#inputField', '12aa');
    await page.click('#calcBtn');
    await waitForDone(page);
    assert.equal(await page.locator('#expectedCount').textContent(), '2');

    await page.click('#clearBtn');
    await page.fill('#inputField', '12**');
    await page.click('#calcBtn');
    await waitForDone(page);
    assert.equal(await page.locator('#expectedCount').textContent(), '10');

    assert.equal(await page.isVisible('#pagination'), false);
    assert.equal(await page.isVisible('#bottomPagination'), false);
    await page.click('#toggleAdvBtn');
    await page.check('#numberCheckboxes input[value="0"]');
    assert.equal(await page.locator('#expectedCount').textContent(), '10', 'Changing a filter should not invalidate existing results before recalculation');
    assert.equal(await page.locator('#resultCount').textContent(), '10');
    assert.equal(await page.isVisible('#staleNotice'), true);
    assert.match(await page.textContent('#filterSummary'), /排除 0/);
    await page.click('#toggleAdvBtn');
    assert.equal(await page.isVisible('#advPanel'), false);
    assert.equal(await page.isVisible('#filterSummary'), true);
    await page.click('#refreshBtn');
    await waitForDone(page);
    assert.equal(await page.isVisible('#staleNotice'), false);
    assert.equal(await page.locator('#expectedCount').textContent(), '8');
    assert.equal(await page.locator('#resultCount').textContent(), '8');
    const filteredResults = await page.locator('.result-row').evaluateAll((rows) => rows.map((row) => row.getAttribute('data-clipboard')));
    assert.ok(filteredResults.every((result) => !result.includes('0')), 'Excluded digit 0 appeared in a generated variable position');

    await page.fill('#inputField', '１２ ＊＊');
    assert.equal(await page.isVisible('#staleNotice'), false);
    await page.fill('#inputField', '12aa');
    assert.equal(await page.isVisible('#staleNotice'), true);
    await page.fill('#inputField', '12**');
    assert.equal(await page.isVisible('#staleNotice'), false);
    await page.click('#clearBtn');
    await page.click('#exampleBtn');
    await page.click('#calcBtn');
    await waitForDone(page);
    assert.equal(await page.textContent('#expectedCount'), '1,000');
    assert.equal(await page.locator('.result-row').count(), 200);
    assert.equal(await page.locator('.hl-star,.hl-letter').count(), 600);
    assert.equal(await page.innerText('.result-row:first-child .number-part'), '0000 1357 0011 4444');

    for (const [width, height] of [[1366, 900], [768, 1024], [390, 844], [320, 640]]) {
        await page.setViewportSize({ width, height });
        await page.evaluate(() => window.scrollTo(0, 0));
        const info = await page.evaluate(() => {
            const rect = selector => document.querySelector(selector).getBoundingClientRect();
            return {
                scrollWidth: document.documentElement.scrollWidth,
                clientWidth: document.documentElement.clientWidth,
                sideBySide: rect('.tool-card').right <= rect('.result-card').left,
                firstRow: Math.round(rect('.result-row').top),
                visibleRows: [...document.querySelectorAll('.result-row')].filter(el => el.getBoundingClientRect().bottom <= innerHeight).length,
                pagerBottom: rect('#pagination').bottom,
                inputSize: getComputedStyle(document.querySelector('#inputField')).fontSize
            };
        });
        console.log('card-layout', JSON.stringify({ browserName, width, ...info }));
        assert.ok(info.scrollWidth <= info.clientWidth + 1, 'no document overflow at ' + width);
        assert.equal(info.sideBySide, width === 1366);
        assert.ok(info.pagerBottom < height, 'paging controls above the fold');
        if (width === 390) assert.ok(info.visibleRows >= 4, 'enough space for results on a phone');
    }

    await page.selectOption('#themeMode', 'dark');
    assert.equal(await page.locator('html').getAttribute('data-theme'), 'dark');
    await page.click('#bottomNext');
    assert.equal(await page.inputValue('#pageInput'), '2');
    assert.equal(await page.evaluate(() => document.activeElement.id), 'result-title');
    assert.ok(await page.locator('#result-title').evaluate(el => el.getBoundingClientRect().top >= -1 && el.getBoundingClientRect().bottom <= innerHeight));
    await page.click('#prevBtn');
    assert.equal(await page.inputValue('#pageInput'), '1');
    await page.fill('#inputField', '*'.repeat(100));
    await page.click('#calcBtn');
    await waitForDone(page);
    assert.equal(await page.textContent('#totalPages'), '5,000');
    assert.equal(await page.locator('.result-row').count(), 200);
    await page.click('#expandCount');
    assert.equal((await page.textContent('#exactCount')).replaceAll(',', ''), '1' + '0'.repeat(99));
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1));
    await page.selectOption('#themeMode', 'light');
    assert.equal(await page.locator('html').getAttribute('data-theme'), 'light');

    // A cancelled or superseded export must never initiate a late download.
    await page.evaluate(() => {
        window.savedWorker = window.Worker;
        window.exportsSeen = [];
        window.Worker = class {
            constructor() { window.exportsSeen.push(this); }
            terminate() { this.stopped = true; }
            postMessage(data) {
                this.count = data.limit;
                this.onmessage({ data: { type: 'progress', percent: 42 } });
            }
        };
        window.downloadsSeen = 0;
        document.addEventListener('click', event => {
            if (event.target.closest('a[download]')) {
                event.preventDefault();
                window.downloadsSeen++;
            }
        });
    });
    await page.click('#downloadBtn');
    assert.equal(await page.isVisible('#exportStatus'), true);
    assert.match(await page.textContent('#exportLabel'), /42%/);
    await page.click('#cancelExport');
    await page.click('#downloadBtn');
    await page.click('#clearBtn');
    const stopped = await page.evaluate(() => {
        for (const worker of window.exportsSeen) {
            worker.onmessage({ data: { type: 'file', file: new Blob(['late']), count: worker.count } });
        }
        window.Worker = window.savedWorker;
        return { stopped: window.exportsSeen.map(worker => worker.stopped), saved: window.downloadsSeen };
    });
    assert.deepEqual(stopped, { stopped: [true, true], saved: 0 });
    assert.equal(await page.isVisible('#exportStatus'), false);
    assert.equal(await page.isVisible('#welcome'), true);

    assert.equal(pageErrors.length, 0, `card number page errors: ${pageErrors.map(String).join('; ')}`);
    await context.close();
    console.log(`Card number smoke tests passed in ${browserName}.`);
} finally {
    await browser.close();
}
