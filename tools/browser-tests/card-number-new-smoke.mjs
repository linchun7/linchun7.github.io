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

// Compare the visible input outline, not the editable area inside the counter.
async function formGeometry(page) {
    return page.evaluate(() => ['header', '.tool-card', '.rule-input', '#calcBtn'].flatMap(selector => {
        const { x, y, width, height } = document.querySelector(selector).getBoundingClientRect();
        return [x, y, width, height];
    }));
}

try {
    const context = await browser.newContext({ colorScheme: 'dark' });
    const page = await context.newPage();
    const pageErrors = [];
    page.on('pageerror', (error) => pageErrors.push(error));
    await page.route('**/googletagmanager.com/**', (route) => route.abort());
    // Simulate returning from the version that persisted a manual dark preference.
    await page.addInitScript(() => {
        localStorage.setItem('card-rule-theme', 'dark');
        window.calculatorWorkers = [];
        const OriginalWorker = window.Worker;
        window.Worker = class extends OriginalWorker {
            constructor(...args) {
                super(...args);
                window.calculatorWorkers.push({ created: performance.now() });
            }
        };
    });

    await page.goto(`${baseUrl}/tools/card_number_new/`, { waitUntil: 'domcontentloaded' });
    assert.match(await page.locator('.stat-item').nth(1).textContent(), /生成结果/);
    assert.equal(await page.locator('#themeMode,header a,[data-theme]').count(), 0);
    assert.doesNotMatch(await page.innerText('body'), /Luhn|请使用测试数据|首页|生成结果 0 条/);
    assert.equal(await page.innerText('footer'), '© 2026 林春写字的地方');
    assert.equal(await page.getAttribute('footer a', 'href'), 'https://www.linchun.com.cn/');
    assert.equal(await page.locator('footer').evaluate(el => getComputedStyle(el).position), 'static');
    const example = '6218 1357 **aa bbbb';
    assert.equal(await page.getAttribute('#inputField', 'placeholder'), '示例：' + example);
    assert.equal(await page.locator('.tool-card').evaluate(el => getComputedStyle(el).backgroundColor), 'rgb(255, 255, 255)');
    assert.equal(await page.evaluate(() => window.calculatorWorkers.length), 0, 'initial render does not start a Worker');
    const initial = new Map();
    const screens = [[1536, 864], [1366, 900], [961, 768], [960, 768], [768, 1024], [390, 844], [320, 640]];
    for (const [width, height] of screens) {
        await page.setViewportSize({ width, height });
        assert.equal(await page.isVisible('#helpPanel'), true, 'rules visible on first load at ' + width);
        const helpGeometry = await page.locator('#helpPanel').evaluate(el => {
            const style = getComputedStyle(el), r = el.getBoundingClientRect();
            const field = document.querySelector('.rule-input').getBoundingClientRect();
            const group = el.closest('.rule-explainer');
            const title = group.querySelector('.rule-explainer-title');
            const button = title.querySelector('button');
            return {
                transparent: style.backgroundColor === 'rgba(0, 0, 0, 0)',
                grouped: group.getAttribute('aria-labelledby') === button.id
                    && button.getAttribute('aria-controls') === el.id && title.nextElementSibling === el,
                dividerAboveTitle: getComputedStyle(group).borderTopWidth === '1px' && style.borderTopWidth === '0px',
                closeToTitle: Math.abs(r.top - title.getBoundingClientRect().bottom) <= 4,
                readable: parseFloat(style.lineHeight) / parseFloat(style.fontSize) >= 1.5,
                aligned: Math.abs(r.left - field.left) <= 1 && Math.abs(r.right - field.right) <= 1
            };
        });
        assert.deepEqual(helpGeometry, { transparent: true, grouped: true, dividerAboveTitle: true, closeToTitle: true, readable: true, aligned: true });
        await page.click('#helpBtn');
        initial.set(width, await formGeometry(page));
        const info = await page.evaluate(() => {
            const rect = s => document.querySelector(s).getBoundingClientRect();
            const form = rect('.tool-card'), head = rect('header'), body = rect('body');
            return {
                centered: Math.abs(form.left + form.right - body.left - body.right) <= 1,
                aligned: Math.abs(form.left - head.left) < 1 && Math.abs(form.right - head.right) < 1,
                noOverflow: document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1,
                formWidth: form.width, formBottom: form.bottom,
                footerAtBottom: rect('footer').top >= form.bottom && Math.abs(rect('footer').bottom - innerHeight) <= 1,
                actionsFit: ['#helpBtn', '#clearBtn', '#calcBtn'].every(s => {
                    const b = rect(s);
                    return b.left >= form.left && b.right <= form.right && b.height >= 44;
                })
            };
        });
        console.log('card-start', JSON.stringify({ browserName, width, ...info }));
        assert.ok(info.centered && info.aligned && info.noOverflow && info.actionsFit, 'form layout at ' + width);
        assert.ok(info.formWidth <= 720 && info.formBottom <= height && info.footerAtBottom, 'compact initial form at ' + width);
        assert.equal(await page.isVisible('#resultPanel'), false);
        await page.click('#helpBtn');
    }
    assert.match(await page.innerText('#ruleHint'), /任意数字[\s\S]*相同字母代表同一数字/);
    assert.equal((await page.innerText('#helpBtn')).trim(), '规则说明');
    assert.equal(await page.innerText('#toggleAdvLabel'), '高级筛选');
    assert.equal(await page.getAttribute('#helpBtn', 'aria-expanded'), 'true');
    await page.focus('#helpBtn');
    await page.keyboard.press('Enter');
    assert.equal(await page.getAttribute('#helpBtn', 'aria-expanded'), 'false');
    await page.keyboard.press('Space');
    assert.equal(await page.getAttribute('#helpBtn', 'aria-expanded'), 'true');
    const help = await page.innerText('#helpPanel');
    assert.equal(await page.locator('#helpPanel li').count(), 2);
    assert.equal(await page.locator('#helpPanel > p').count(), 1);
    assert.deepEqual((await page.locator('#helpPanel li').allTextContents()).map(text => text.trim()), [
        '输入的数字原样保留。每个 * 各占一位，彼此独立，例如 12** 可得到 1206、1214 等；相同字母对应同一个数字，例如 12aa 可得到 1222、1255 等。',
        '支持全角输入，字母不区分大小写。空格不计入位数，最多输入 100 位。'
    ]);
    assert.doesNotMatch(help, /12–19|复制/);
    assert.equal(await page.locator('#helpPanel > p').textContent(), '注：通过校验不代表卡号真实有效。');
    const spacingOverride = await page.addStyleTag({ content: '#helpPanel :is(p,li) {line-height:1.5!important;letter-spacing:.12em!important;word-spacing:.16em!important;margin-bottom:2em!important}' });
    assert.equal(await page.locator('#helpPanel').evaluate(el => {
        const box = el.getBoundingClientRect();
        return document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1
            && [...el.querySelectorAll('p,li')].every(p => p.scrollWidth <= p.clientWidth + 1
                && p.getBoundingClientRect().bottom <= box.bottom + 1);
    }), true, '320px help text remains readable with user spacing overrides');
    await spacingOverride.evaluate(el => el.remove());
    await page.click('#toggleAdvBtn');
    assert.equal(await page.isVisible('#advPanel'), true);
    assert.match(await page.innerText('#advPanel'), /排除指定数字/);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1), true);
    await page.click('#clearBtn');
    assert.equal(await page.evaluate(() => window.calculatorWorkers.length), 1, 'input focus prepares one Worker');
    assert.equal(await page.isVisible('#advPanel'), false);
    assert.equal(await page.isVisible('#helpPanel'), false);
    assert.equal(await page.innerText('#rule-title'), '卡号规则');
    assert.equal(await page.locator('#exampleBtn').count(), 0);
    await page.click('#helpBtn');
    await page.fill('#inputField', ' ');
    await page.click('#calcBtn');
    assert.equal(await page.isVisible('#helpPanel'), true, 'invalid input leaves open rules visible');
    assert.equal(await page.innerText('#lenWarning'), '请至少输入一位数字、星号或字母。');
    assert.equal(await page.getAttribute('#inputField', 'aria-invalid'), 'true');
    await page.fill('#inputField', '0'.repeat(101));
    assert.match(await page.innerText('#lenWarning'), /超过 100/);
    assert.equal(await page.isVisible('#resultPanel'), false, 'overlength is not repeated in results');
    await page.fill('#inputField', '1');
    await page.click('#calcBtn');
    assert.match(await page.innerText('#lenWarning'), /请核对数字/);
    assert.equal(await page.getAttribute('#inputField', 'aria-invalid'), 'true');
    assert.equal(await page.isVisible('#resultPanel'), false, 'failed number is only explained at the input');
    assert.equal(await page.isVisible('#helpPanel'), true);
    await page.fill('#inputField', '0');
    assert.equal(await page.isVisible('#lenWarning'), false);
    const startedFirst = await page.evaluate(() => performance.now());
    await page.click('#calcBtn');
    await waitForDone(page);
    const warmInfo = await page.evaluate(start => ({
        workerCount: window.calculatorWorkers.length,
        warmLeadMs: Math.round(start - window.calculatorWorkers[0].created),
        actionToObservedMs: Math.round(performance.now() - start)
    }), startedFirst);
    console.log('card-first-generation', JSON.stringify({ browserName, ...warmInfo }));
    assert.equal(warmInfo.workerCount, 1, 'first generation reuses the prepared Worker');
    assert.equal(await page.locator('.result-row').count(), 1, 'valid fixed number still reaches results');
    await page.fill('#inputField', '*');
    await page.click('#toggleAdvBtn');
    await page.check('#excludeEven');
    await page.click('#calcBtn');
    await waitForDone(page);
    assert.match(await page.innerText('#status-bar'), /调整筛选条件/);
    await page.click('#clearBtn');
    await page.setViewportSize({ width: 1366, height: 900 });
    await page.emulateMedia({ colorScheme: 'light' });

    const ruleInput = page.locator('#inputField');
    const spaceHint = page.locator('#spacingHint');
    for (const [width, height] of [[1366, 900], [390, 844], [320, 640]]) {
        await page.setViewportSize({ width, height });
        const mobile = width <= 680;
        assert.equal(await page.locator('.rule-digit-range').isVisible(), !mobile);
        assert.equal(await page.locator('#mobileSpacingHint').count(), 0);
        await ruleInput.fill('123456789012');
        const beforeSpace = await formGeometry(page);
        assert.equal(await spaceHint.isVisible(), false);
        await ruleInput.fill('123456　789012');
        assert.equal(await ruleInput.inputValue(), '123456 789012');
        assert.equal(await spaceHint.isVisible(), true);
        assert.equal(await spaceHint.textContent(), '空格不计入位数');
        assert.equal(await page.locator('#validCount').textContent(), '12');
        assert.deepEqual(await formGeometry(page), beforeSpace, 'showing the hint does not move the form');
        const position = await spaceHint.evaluate(el => {
            const note = el.getBoundingClientRect();
            const hints = el.parentElement.getBoundingClientRect();
            const labels = [...el.parentElement.querySelectorAll('.rule-hint-items > span')];
            return Math.abs(note.right - hints.right) <= 1
                && labels.every(label => label.getBoundingClientRect().right <= note.left)
                && note.bottom <= document.getElementById('toggleAdvBtn').getBoundingClientRect().top
                && getComputedStyle(el).whiteSpace === 'nowrap';
        });
        assert.ok(position, 'space note stays right in one line without overlapping the rules');
        if (mobile) {
            await ruleInput.fill('1234 5678 9012 3456 789');
            const room = await ruleInput.evaluate(el => {
                const style = getComputedStyle(el);
                const text = document.createElement('canvas').getContext('2d');
                text.font = style.font;
                return { width: el.clientWidth, pixels: text.measureText(el.value).width };
            });
            assert.equal(await ruleInput.inputValue(), '1234 5678 9012 3456 789');
            if (width > 370) assert.ok(room.width >= room.pixels, '19 spaced positions fit the mobile input');
            assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1));
        }
        await ruleInput.fill('123456789012');
        assert.equal(await spaceHint.isVisible(), false);
        assert.deepEqual(await formGeometry(page), beforeSpace, 'hiding the hint does not move the form');
        await ruleInput.fill('12　34');
        assert.equal(await page.locator('#lenWarning').isVisible(), false, 'short but valid rules do not show a warning');
        assert.deepEqual(await formGeometry(page), beforeSpace, 'short valid rules do not add layout rows');
        await ruleInput.fill('1'.repeat(101));
        assert.equal(await page.locator('#lenWarning').isVisible(), true, 'the blocking length error remains visible');
    }
    await page.click('#clearBtn');
    assert.equal(await spaceHint.isVisible(), false);
    await ruleInput.fill(example);
    assert.equal(await spaceHint.isVisible(), true);
    await page.setViewportSize({ width: 390, height: 844 });
    assert.equal(await spaceHint.isVisible(), true);
    await page.click('#clearBtn');
    await page.setViewportSize({ width: 1366, height: 900 });
    await ruleInput.pressSequentially('12?  aa');
    assert.equal(await ruleInput.inputValue(), '12 aa');
    await ruleInput.press('Home');
    await ruleInput.press('ArrowRight');
    await ruleInput.pressSequentially('?');
    assert.equal(await ruleInput.inputValue(), '12 aa');
    assert.equal(await ruleInput.evaluate(el => el.selectionStart), 1, 'dropping a character keeps the caret');

    // Model an input event from paste, including full-width symbols and consecutive spaces.
    await ruleInput.evaluate(el => {
        el.setRangeText('７９９２　 ７３９８７１＊?🙂', 0, el.value.length, 'end');
        el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertFromPaste' }));
    });
    assert.equal(await ruleInput.inputValue(), '7992 739871*');
    assert.match(await page.locator('#toast').textContent(), /已忽略不支持的字符“\?”/);
    await ruleInput.evaluate(el => {
        el.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
        const value = el.value;
        el.value = value + '中';
        el.dispatchEvent(new InputEvent('input', { bubbles: true, isComposing: true }));
        if (el.value !== value + '中') throw new Error('Composition was modified before commit');
        el.value = value + '　Ａ';
        el.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));
    });
    assert.equal(await ruleInput.inputValue(), '7992 739871* A');
    assert.equal(await ruleInput.evaluate(el => {
        const event = new Event('paste', { bubbles: true, cancelable: true });
        Object.defineProperty(event, 'clipboardData', { value: { getData: () => ' '.repeat(9000) } });
        return !el.dispatchEvent(event);
    }), true, 'oversized paste is blocked before modifying the field');
    assert.equal(await ruleInput.inputValue(), '7992 739871* A');
    // fill() selects the entire draft before inserting; a rejected insertion
    // preserves that selection rather than moving the caret.
    await ruleInput.fill(' '.repeat(9000));
    assert.equal(await ruleInput.inputValue(), '7992 739871* A', 'oversized insertion retains the entire last draft');
    // Test fallback separately: composition/autofill can deliver an input
    // event after an oversized value has already reached the control.
    await ruleInput.evaluate(el => {
        el.value = ' '.repeat(9000);
        el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertReplacementText' }));
    });
    assert.equal(await ruleInput.inputValue(), '7992 739871* A', 'noncancelable input restores the last draft');
    assert.equal(await ruleInput.evaluate(el => el.selectionStart), '7992 739871* A'.length);
    await ruleInput.press('Backspace');
    await ruleInput.press('Backspace');
    assert.equal(await ruleInput.inputValue(), '7992 739871*');

    await page.click('#calcBtn');
    await waitForDone(page);
    assert.equal(await page.locator('#expectedCount').textContent(), '1');
    assert.equal(await page.locator('#resultCount').textContent(), '1');
    assert.equal(await page.locator('.result-row').getAttribute('data-clipboard'), '79927398713');

    await page.click('#clearBtn');
    await page.fill('#inputField', '12aa');
    const beforeShort = await formGeometry(page);
    await page.click('#calcBtn');
    await waitForDone(page);
    assert.equal(await page.locator('#expectedCount').textContent(), '2');
    assert.deepEqual(await formGeometry(page), beforeShort, 'no movement when displaying two results');
    assert.deepEqual(await page.locator('.number-part').allTextContents(), ['1222', '1255']);
    const shortForm = await page.locator('.tool-card').boundingBox();
    const shortResult = await page.locator('#resultPanel').boundingBox();
    assert.ok(shortResult.y >= shortForm.y + shortForm.height);
    assert.ok(Math.abs(shortForm.x - shortResult.x) < 1 && Math.abs(shortForm.width - shortResult.width) < 1);

    await page.click('#clearBtn');
    await page.fill('#inputField', 'a1A');
    await page.click('#calcBtn');
    await waitForDone(page);
    assert.deepEqual(await page.locator('.number-part').allTextContents(), ['414', '919']);

    await page.click('#clearBtn');
    await page.fill('#inputField', '12**');
    await page.click('#calcBtn');
    await waitForDone(page);
    assert.equal(await page.locator('#expectedCount').textContent(), '10');

    const matches = await page.locator('.number-part').allTextContents();
    assert.ok(matches.includes('1206') && matches.includes('1222'), 'stars allow both different and repeated digits');
    assert.equal(await page.isVisible('#pagination'), false);
    assert.equal(await page.isVisible('#bottomPagination'), false);
    for (const invalid of ['0'.repeat(101), '   ']) {
        await ruleInput.fill(invalid);
        assert.equal(await page.locator('.result-row').count(), 10, 'invalid edit preserves results');
        await page.click('#calcBtn');
        assert.equal(await ruleInput.getAttribute('aria-invalid'), 'true');
        assert.equal(await page.locator('.result-row').count(), 10, 'invalid submission preserves results');
        assert.equal(await page.innerText('#copyLabel'), '复制上次结果');
    }
    await ruleInput.fill('1');
    await page.click('#calcBtn');
    assert.match(await page.innerText('#lenWarning'), /请核对数字/);
    assert.equal(await page.locator('.result-row').count(), 10, 'failed number preserves earlier results');
    assert.equal(await page.isVisible('#status-bar'), false, 'number warning is not repeated beside results');
    await ruleInput.fill('12**');
    await page.click('#toggleAdvBtn');
    for (let digit = 0; digit < 10; digit++) await page.check(`#numberCheckboxes input[value="${digit}"]`);
    await page.click('#helpBtn');
    await page.click('#calcBtn');
    assert.match(await page.innerText('#filterWarning'), /至少保留一个可用数字/);
    assert.equal(await page.isVisible('#lenWarning'), false);
    assert.equal(await page.getAttribute('#helpBtn', 'aria-expanded'), 'true');
    await page.click('#helpBtn');
    assert.equal(await page.locator('.result-row').count(), 10, 'excluding every digit preserves results');
    await page.click('#resetFilters');
    assert.equal(await page.isVisible('#filterWarning'), false);
    await page.check('#numberCheckboxes input[value="0"]');
    assert.equal(await page.locator('#expectedCount').textContent(), '10', 'Changing a filter should not invalidate existing results before recalculation');
    assert.equal(await page.locator('#resultCount').textContent(), '10');
    assert.equal(await page.isVisible('#staleNotice'), true);
    assert.equal(await page.innerText('#copyLabel'), '复制上次结果');
    assert.equal(await page.locator('#previousRule').isVisible(), true);
    for (const width of [320, 390]) {
        await page.setViewportSize({ width, height: 844 });
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth),
            'stale actions fit a ' + width + 'px viewport');
        assert.match(await page.innerText('#staleNotice'), /以下为上次结果/);
        assert.equal(await page.locator('#previousRule').isVisible(), true);
        assert.equal(await page.locator('#previousRule').innerText(), '上次规则 12**');
        assert.equal(await page.locator('#previousRule').evaluate(el => {
            const prior = el.getBoundingClientRect();
            const refresh = document.getElementById('refreshBtn').getBoundingClientRect();
            const label = document.getElementById('staleLabel').getBoundingClientRect();
            return prior.top >= refresh.bottom - 1 && prior.top >= label.bottom - 1
                && Math.abs(prior.left - label.left) <= 1 && refresh.height >= 44;
        }), true, 'the full-width previous rule sits below the stale status and regenerate button');
        assert.equal(await page.locator('#copyHint').count(), 0);
        assert.equal(await page.locator('#refreshBtn').isVisible(), true);
    }
    await page.setViewportSize({ width: 1366, height: 900 });
    assert.match(await page.textContent('#filterSummary'), /排除 0/);
    await page.click('#toggleAdvBtn');
    assert.equal(await page.isVisible('#advPanel'), false);
    assert.equal(await page.isVisible('#filterSummary'), true);
    await page.click('#refreshBtn');
    await waitForDone(page);
    assert.equal(await page.isVisible('#staleNotice'), false);
    assert.equal(await page.innerText('#copyLabel'), '复制本页');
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
    // Short synthetic Luhn-valid strings, not real payment identifiers.
    await page.setViewportSize({ width: 320, height: 800 });
    for (const [rule, tags] of [
        ['08888', ['4A']], ['61234', ['4 顺']], ['44321', ['4 倒顺']],
        ['11122', []], ['21212', []], ['412121212', []]
    ]) {
        await page.fill('#inputField', rule);
        await page.click('#calcBtn');
        await waitForDone(page);
        assert.equal(await page.locator('.result-row').count(), 1);
        assert.deepEqual(await page.locator('.result-row .tag').allTextContents(), tags);
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth));
        if (rule === '61234') {
            await page.evaluate(() => {
                window.__tagCopy = '';
                Object.defineProperty(navigator, 'clipboard', {
                    configurable: true,
                    value: { writeText: async value => { window.__tagCopy = value; } }
                });
            });
            await page.click('#copyPageBtn');
            await page.waitForFunction(() => window.__tagCopy.includes('[4 顺]'));
            const expectedDownload = page.waitForEvent('download');
            await page.click('#downloadBtn');
            const csv = await expectedDownload;
            const chunks = [];
            for await (const chunk of await csv.createReadStream()) chunks.push(chunk);
            assert.match(Buffer.concat(chunks).toString('utf8'), /"6123 4","4 顺"/);
        }
    }
    await page.setViewportSize({ width: 1366, height: 900 });

    await page.click('#clearBtn');
    assert.equal(await page.inputValue('#inputField'), '');
    const beforeExample = await formGeometry(page);
    await page.click('#helpBtn');
    await page.locator('#inputField').press('Enter');
    await waitForDone(page);
    assert.equal(await page.getAttribute('#helpBtn', 'aria-expanded'), 'false');
    assert.equal(await page.isVisible('#helpPanel'), false);
    await page.click('#helpBtn');
    assert.equal(await page.isVisible('#helpPanel'), true, 'rules can be reopened after generating');
    await page.click('#helpBtn');
    assert.equal(await page.textContent('#expectedCount'), '1,000');
    assert.equal(await page.innerText('#totalStat'), '示例 · 1,000 条');
    assert.equal(await page.inputValue('#inputField'), '', 'example does not enter the editable field');
    assert.equal(await page.isVisible('#staleNotice'), false, 'the default result matches an empty draft');
    assert.equal(await page.locator('#copyHint').count(), 0);
    assert.equal(await page.innerText('#downloadLabel'), '导出 CSV');
    assert.equal(await page.locator('.result-row').count(), 200);
    assert.equal(await page.locator('.hl-star,.hl-letter').count(), 600);
    assert.match(await page.innerText('.result-row:first-child .number-part'), /^6218 1357 \d{2}(\d)\1 (\d)\2{3}$/);
    assert.deepEqual(await formGeometry(page), beforeExample, 'generating a long list must not move the form');

    // Pointer hit testing includes both former gutters; only that row is highlighted.
    const hoverRow = page.locator('.result-row').first();
    await hoverRow.scrollIntoViewIfNeeded();
    const bounds = await page.locator('#result-container').boundingBox();
    const rowBounds = await hoverRow.boundingBox();
    for (const x of [bounds.x + 2, bounds.x + bounds.width / 2, bounds.x + bounds.width - 2]) {
        await page.mouse.move(x, rowBounds.y + rowBounds.height / 2);
        assert.equal(await hoverRow.evaluate(el => el.matches(':hover')
            && getComputedStyle(el).backgroundColor !== getComputedStyle(el.nextElementSibling).backgroundColor), true,
        'hover highlights the entire result row, including the edges');
    }

    for (const [width, height] of screens) {
        await page.setViewportSize({ width, height });
        await page.evaluate(() => window.scrollTo(0, 0));
        const info = await page.evaluate(() => {
            const rect = selector => document.querySelector(selector).getBoundingClientRect();
            return {
                scrollWidth: document.documentElement.scrollWidth,
                clientWidth: document.documentElement.clientWidth,
                below: rect('.result-card').top >= rect('.tool-card').bottom,
                aligned: rect('.result-card').x === rect('.tool-card').x && rect('.result-card').width === rect('.tool-card').width,
                footerAfterList: rect('footer').top >= rect('.result-card').bottom,
                firstRow: Math.round(rect('.result-row').top),
                visibleRows: [...document.querySelectorAll('.result-row')].filter(el => el.getBoundingClientRect().bottom <= innerHeight).length,
                pagerBottom: rect('#pagination').bottom,
                inputSize: getComputedStyle(document.querySelector('#inputField')).fontSize,
                headingAndFirstRowAlign: Math.abs(rect('#result-title').left - rect('.result-row').left
                    - parseFloat(getComputedStyle(document.querySelector('.result-row')).paddingLeft)) <= 1,
                inputAndResultAlign: Math.abs(rect('.rule-input').left - rect('#result-title').left) <= 1,
                pageTargets: ['#prevBtn', '#nextBtn', '#pageInput', '#bottomPrev', '#bottomNext'].every(s => {
                    const b = rect(s);
                    return b.width >= 44 && b.height >= 44;
                })
            };
        });
        console.log('card-layout', JSON.stringify({ browserName, width, ...info }));
        assert.ok(info.scrollWidth <= info.clientWidth + 1, 'no document overflow at ' + width);
        assert.deepEqual(await formGeometry(page), initial.get(width), 'stable heading, form and actions at ' + width);
        assert.ok(info.below && info.aligned && info.footerAfterList, 'results and footer follow the form at ' + width);
        assert.ok(info.headingAndFirstRowAlign && info.inputAndResultAlign, 'form and results share an inner edge at ' + width);
        assert.equal(await page.evaluate(() => {
            const color = id => getComputedStyle(document.getElementById(id)).color;
            const rgb = (token) => {
                const hex = getComputedStyle(document.documentElement).getPropertyValue(token).trim().slice(1);
                return 'rgb(' + [0, 2, 4].map(i => parseInt(hex.slice(i, i + 2), 16)).join(', ') + ')';
            };
            return color('nextBtn') === rgb('--text') && color('bottomNext') === rgb('--text')
                && color('prevBtn') === rgb('--muted') && color('bottomPrev') === rgb('--muted');
        }), true, 'top and bottom pagination use neutral text but distinguish disabled controls');
        if (width <= 680) assert.ok(info.pageTargets, 'mobile pagination has 44px targets at ' + width);
        if (width === 1366) assert.ok(info.visibleRows >= 7, 'at least seven desktop results above the fold');
        assert.ok(info.pagerBottom < height, 'paging controls above the fold');
        if (width === 390) assert.ok(info.visibleRows >= 6, 'enough space for results on a phone');
        if (width === 320) assert.ok(info.visibleRows >= 1, 'a full row fits even on a narrow screen');
    }

    await page.click('#bottomNext');
    assert.equal(await page.inputValue('#pageInput'), '2');
    assert.equal(await page.evaluate(() => document.activeElement.id), 'result-title');
    assert.ok(await page.locator('#result-title').evaluate(el => el.getBoundingClientRect().top >= -1 && el.getBoundingClientRect().bottom <= innerHeight));
    await page.click('#prevBtn');
    assert.equal(await page.inputValue('#pageInput'), '1');
    await page.fill('#inputField', '*'.repeat(100));
    assert.equal(await page.inputValue('#inputField'), '*'.repeat(100));
    assert.equal(await page.locator('#inputField').evaluate(el => el.matches(':placeholder-shown')), false);
    assert.equal(await page.isVisible('#staleNotice'), true, 'custom input marks the old example stale');
    assert.equal(await page.locator('#previousRule').textContent(), '上次规则 6218 1357 **aa bbbb');
    await page.click('#calcBtn');
    await waitForDone(page);
    assert.equal(await page.textContent('#totalPages'), '5,000');
    assert.equal(await page.locator('.result-row').count(), 200);
    assert.equal(await page.innerText('#totalStat'), '总数为 100 位数');
    await page.click('#expandCount');
    assert.equal((await page.textContent('#exactCount')).replaceAll(',', ''), '1' + '0'.repeat(99));
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1));

    await page.fill('#inputField', '12**');
    assert.equal(await page.locator('#previousRule').textContent(), '上次规则 ' + Array(25).fill('****').join(' '));
    assert.equal(await page.locator('#previousRule').evaluate(el => el.getBoundingClientRect().height > 2 * parseFloat(getComputedStyle(el).lineHeight)
        && document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1), true, 'a 100-position previous rule wraps on a 320px screen');
    await page.fill('#inputField', '*'.repeat(100));
    assert.equal(await page.isVisible('#staleNotice'), false);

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
    assert.equal(await page.isVisible('#resultPanel'), false);
    assert.equal(await page.getAttribute('#calculator', 'data-view'), 'start');
    assert.equal(await page.evaluate(() => document.activeElement.id), 'inputField');

    assert.equal(pageErrors.length, 0, `card number page errors: ${pageErrors.map(String).join('; ')}`);
    await context.close();
    console.log(`Card number smoke tests passed in ${browserName}.`);
} finally {
    await browser.close();
}


if (process.env.GITHUB_ACTIONS === 'true' || process.env.CARD_WARMUP_BENCH === '1') {
    const { execFileSync } = await import('node:child_process');
    const baseline = execFileSync('git', ['show', 'ff2271a3f6dfe0b0b651422e9e8899dc19615a5c:tools/card_number_new/app.js'], { encoding: 'utf8' });
    const perfBrowser = await browserType.launch({ headless: true });
    const median = xs => xs.sort((a, b) => a - b)[Math.floor(xs.length / 2)];
    async function sample(candidate, scenario, wait) {
        const context = await perfBrowser.newContext({ viewport: { width: 375, height: 812 }, deviceScaleFactor: 2, hasTouch: true });
        try {
            const page = await context.newPage();
            const errors = [];
            page.on('pageerror', err => errors.push(err.message));
            await context.route('**/googletagmanager.com/**', route => route.abort());
            await context.route('**/card_number_new/app.js?*', async route => {
                const response = await route.fetch();
                if (candidate) await route.fulfill({ response });
                else await route.fulfill({ response, body: baseline });
            });
            if (scenario === 'weak' && browserName === 'chromium') {
                const cdp = await context.newCDPSession(page);
                await cdp.send('Network.enable');
                await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 150, downloadThroughput: 180000, uploadThroughput: 75000 });
                await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
            }
            await page.addInitScript(() => {
                window.perfTest = { started: [], firstRow: null, click: null };
                const original = window.Worker;
                window.Worker = class extends original {
                    constructor(...args) {
                        super(...args);
                        window.perfTest.started.push(performance.now());
                    }
                };
                new MutationObserver(() => {
                    const t = window.perfTest;
                    if (t.click === null || t.firstRow !== null || !document.querySelector('.result-row')) return;
                    requestAnimationFrame(() => requestAnimationFrame(() => { t.firstRow ??= performance.now() - t.click; }));
                }).observe(document, { childList: true, subtree: true });
            });
            await page.goto(baseUrl + '/tools/card_number_new/', { waitUntil: 'domcontentloaded' });
            if (wait) await page.waitForTimeout(wait);
            await page.evaluate(() => {
                document.querySelector('#inputField').value = '12**';
                window.perfTest.click = performance.now();
                document.querySelector('#calcBtn').click();
            });
            await page.waitForFunction(() => window.perfTest.firstRow !== null, null, { timeout: 10000 });
            const t = await page.evaluate(() => ({
                firstRow: Math.round(window.perfTest.firstRow),
                firstPaint: performance.getEntriesByName('first-contentful-paint')[0]?.startTime ?? null,
                started: window.perfTest.started.length,
                beforeClick: window.perfTest.started[0] < window.perfTest.click,
                rows: Array.from(document.querySelectorAll('.result-row'), row => row.getAttribute('data-clipboard'))
            }));
            assert.deepEqual(errors, []);
            assert.equal(t.rows.length, 10);
            assert.equal(t.started, 1);
            return t;
        } finally { await context.close(); }
    }
    try {
        for (const scenario of browserName === 'chromium' ? ['normal', 'weak'] : ['normal']) {
            for (const wait of [0, 700]) {
                const pair = { base: [], candidate: [] };
                for (let i = 0; i < 5; ++i) {
                    for (const name of i % 2 ? ['candidate', 'base'] : ['base', 'candidate']) {
                        pair[name].push(await sample(name === 'candidate', scenario, wait));
                    }
                    assert.deepEqual(pair.base[i].rows, pair.candidate[i].rows);
                }
                const summary = Object.fromEntries(Object.entries(pair).map(([name, xs]) => {
                    const paints = xs.map(x => x.firstPaint).filter(x => x !== null);
                    return [name, { firstRowMedian: median(xs.map(x => x.firstRow)), firstRowSamples: xs.map(x => x.firstRow), firstPaintMedian: paints.length ? median(paints) : null, firstPaintSamples: paints, beforeClick: xs.filter(x => x.beforeClick).length }];
                }));
                console.log('CARD_WARMUP_AB', JSON.stringify({ browserName, scenario, wait, ...summary }));
            }
        }
    } finally { await perfBrowser.close(); }
}
