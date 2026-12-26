import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, mkdir } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { chromium, firefox, webkit } from 'playwright';

const engineName = process.env.PLAYWRIGHT_BROWSER || 'chromium';
const base = (process.env.BASE_URL || 'http://127.0.0.1:4173').replace(/\/$/, '');
const browserType = { chromium, firefox, webkit }[engineName];
const output = process.env.TOOL_UI_SCREENSHOTS || '';
if (output) await mkdir(output, { recursive: true });
// The URL version is derived from the repository's LF text, not a Windows checkout's CRLF conversion.
const css = (await readFile(new URL('../css/tool-layout.css', import.meta.url), 'utf8')).replaceAll('\r\n', '\n');
const tokenVersion = createHash('sha256').update(css).digest('hex').slice(0, 10);
for (const slug of ['card_number_new', 'broker_rank']) {
    const html = await readFile(new URL('../' + slug + '/index.html', import.meta.url), 'utf8');
    assert.ok(html.includes('../css/tool-layout.css?v=' + tokenVersion), 'stale shared layout token URL: ' + slug);
}
const browser = await browserType.launch({ headless: true });
async function noPageOverflow(page) {
    assert.ok(await page.evaluate(() =>
        document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1), 'document scrolls horizontally');
}
async function minTouch(locator) {
    const box = await locator.boundingBox();
    assert.ok(box && box.width >= 43.9 && box.height >= 43.9, 'touch target: ' + locator);
}
// Compare actual border boxes for native search/select controls. Testing the
// declared CSS height alone missed the iOS select's different native painting.
async function brokerFilterGeometry(page, mobile, largeText = false) {
    const stats = await page.locator('.ledger-controls .filters').evaluate(group => {
        const bounds = group.getBoundingClientRect();
        return [...group.querySelectorAll('select, input[type=search]')].flatMap(control => {
            const r = control.getBoundingClientRect();
            if (!r.width || !r.height) return [];
            const style = getComputedStyle(control);
            const chevron = getComputedStyle(control.parentElement, '::before');
            return [{
                id: control.id, kind: control.tagName, height: r.height, width: r.width,
                left: r.left, right: r.right, top: r.top, bottom: r.bottom,
                groupLeft: bounds.left, groupRight: bounds.right,
                font: parseFloat(style.fontSize), appearance: style.appearance,
                arrow: chevron.content !== 'none' && chevron.pointerEvents === 'none'
            }];
        });
    });
    const search = stats.find(field => field.id === 'companySearch');
    assert.ok(search && stats.length >= 3, 'expected the search, year and metric filters');
    for (const field of stats) {
        assert.ok(Math.abs(field.height - search.height) <= .5, JSON.stringify({field, search}));
        assert.ok(field.left >= field.groupLeft - 1 && field.right <= field.groupRight + 1,
            'filter extends outside its group: ' + field.id);
        if (mobile) {
            assert.ok(field.height >= 43.9 && field.width >= 43.9, '44px filter target: ' + field.id);
            assert.ok(field.font >= 16, 'mobile selector text must not trigger focus zoom: ' + field.id);
            if (field.kind === 'SELECT') {
                assert.equal(field.appearance, 'none', 'native picker retains its own control with a stable displayed box');
                assert.ok(field.arrow, 'visible non-intercepting select chevron: ' + field.id);
            }
        }
        if (largeText) assert.ok(field.height >= 59.9, 'filter height grows for twice-sized text: ' + field.id);
        for (const other of stats) {
            if (other === field) continue;
            const overlapX = Math.min(field.right, other.right) - Math.max(field.left, other.left);
            const overlapY = Math.min(field.bottom, other.bottom) - Math.max(field.top, other.top);
            assert.ok(overlapX <= .5 || overlapY <= .5, 'overlapping filters: ' + field.id + ' and ' + other.id);
        }
    }
}
async function brokerRegionFilterGeometry(page, mobile, largeText = false) {
    await brokerFilterGeometry(page, mobile, largeText);
    const region = page.locator('#regionFilter');
    await region.waitFor({state:'visible'});
    await region.selectOption('广东');
    const city = page.locator('#regionCityFilter:enabled');
    await city.waitFor({state:'visible'});
    await city.selectOption('广州');
    await brokerFilterGeometry(page, mobile, largeText);
    await noPageOverflow(page);
    await region.selectOption('');
    await city.waitFor({state:'hidden'});
    await brokerFilterGeometry(page, mobile, largeText);
}
async function attachPage(slug, width, height) {
    const mobile = width <= 680;
    const context = await browser.newContext({ viewport: { width, height }, hasTouch: mobile, isMobile: mobile && engineName !== 'firefox' });
    // These are local deterministic fixture checks; do not emit analytics.
    await context.route('**/*', route => route.request().url().startsWith(base + '/') ? route.continue() : route.abort());
    const page = await context.newPage();
    await page.goto(base + '/tools/' + slug + '/', { waitUntil: 'load' });
    assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--tool-touch-target').trim()), '44px');
    return { page, context, mobile };
}
async function shot(page, slug, width, variant = 'after') {
    if (output) await page.screenshot({ path: join(resolve(output), engineName + '-' + variant + '-' + slug + '-' + width + '.png') });
}
try {
    for (const [width, height] of [[320,640],[375,812],[390,844],[1366,900],[683,450]]) {
        const {page, context, mobile} = await attachPage('card_number_new', width, height);
        try {
            const input = page.locator('#inputField');
            await input.fill('12 aa');
            const note = page.locator('#spacingHint');
            assert.ok(await note.isVisible());
            assert.equal(await page.locator('#validCount').textContent(), '4');
            assert.ok(await note.evaluate(e => {
                const r = e.getBoundingClientRect(), group = e.parentElement.getBoundingClientRect();
                return Math.abs(r.right - group.right) <= 1 &&
                    [...e.parentElement.querySelectorAll('.rule-hint-items > span')].every(x => x.getBoundingClientRect().right <= r.left + 1);
            }), 'space note stays at the right of its two rules');
            await input.fill('12aa');
            assert.equal(await note.isVisible(), false);
            await input.fill('12 aa');
            if (mobile) {
                await minTouch(page.locator('#calcBtn'));
                await page.locator('#toggleAdvBtn').tap();
                await minTouch(page.locator('.checkbox-grid input').first());
                await minTouch(page.locator('#resetFilters'));
                await page.locator('.checkbox-grid input').first().tap();
                assert.ok(await page.locator('.checkbox-grid input').first().isChecked());
                await page.locator('#resetFilters').tap();
                assert.ok(!(await page.locator('.checkbox-grid input').first().isChecked()));
                await page.locator('#toggleAdvBtn').tap();
            } else {
                await input.focus();
                await page.keyboard.press('Tab');
                assert.equal(await page.evaluate(() => document.activeElement.id), 'toggleAdvBtn');
                assert.ok(await page.locator('#toggleAdvBtn').evaluate(e => e.matches(':focus-visible')));
            }
            await noPageOverflow(page);
            await shot(page,'card_number_new',width);
            if (mobile) await page.locator('#calcBtn').tap();
            else await page.locator('#calcBtn').click();
            await page.locator('.result-row').first().waitFor();
            assert.ok((await page.locator('.result-row').first().innerText()).replace(/\s/g,'').includes('12'));
            await noPageOverflow(page);
            await shot(page,'card_number_new',width,'result');
        } finally { await context.close(); }
        const rank = await attachPage('broker_rank', width, height);
        try {
            const page = rank.page;
            const search = page.locator('#companySearch');
            await page.locator('#editions:enabled').waitFor();
            const row = page.locator('#resultRows tr').first();
            await brokerRegionFilterGeometry(page, rank.mobile);
            const original = await row.locator('.bank-name').innerText();
            assert.ok(original);
            if (rank.mobile) {
                await minTouch(search);
                await minTouch(row.locator('.bank-history-button'));
                const toggle = page.locator('#rank-full-table');
                await search.focus();
                await page.keyboard.press('Tab');
                assert.equal(await page.evaluate(() => document.activeElement.id), 'rank-full-table');
                assert.ok(await toggle.evaluate(e => getComputedStyle(e.parentElement).outlineStyle === 'solid'));
                await page.keyboard.press('Space');
                assert.equal(await toggle.isChecked(), true);
                assert.equal(await page.locator('thead th[data-metric]').filter({visible:true}).count(), 4);
                assert.ok(await page.locator('.table-scroll').evaluate(e=>e.scrollWidth>e.clientWidth));
                await minTouch(row.locator('.bank-history-button'));
                await noPageOverflow(page);
                await page.keyboard.press('Space');
                assert.equal(await toggle.isChecked(), false);
                assert.equal(await page.locator('thead th[data-metric]').filter({visible:true}).count(), 1);
                if (width <= 384) {
                    assert.ok(await search.evaluate(e=>e.getBoundingClientRect().width > e.closest('.filters').clientWidth - 30));
                }
            }
            await noPageOverflow(page);
            await shot(page,'broker_rank',width);
            await page.locator('#metric').selectOption('profit');
            await search.fill(original);
            const hit = page.locator('#resultRows tr').filter({hasText:original});
            await hit.waitFor();
            const url = page.url();
            const opener=hit.locator('.bank-history-button');
            if (rank.mobile) await opener.tap();
            else await opener.click();
            await page.locator('#issuerDetail[open]').waitFor();
            await shot(page,'broker_rank',width,'detail');
            // Native dialog returns to the opening row without losing search/year/metric.
            await page.locator('#issuerDetail form button').click();
            await page.locator('#issuerDetail[open]').waitFor({state:'hidden'});
            await page.waitForFunction(() => document.activeElement?.classList.contains('bank-history-button'));
            assert.equal(await search.inputValue(), original);
            assert.equal(await page.locator('#metric').inputValue(), 'profit');
            assert.equal(page.url(),url);
            await noPageOverflow(page);
        } finally { await rank.context.close(); }
        console.log(engineName, width, 'layout, touch/keyboard and source workflow pass');
    }
    // 200% text preference: root-relative primary labels must grow without document overflow.
    // Paired 683x450 and 320x640 cases above cover the CSS viewport equivalent of 200% page zoom.
    for (const [slug, selector] of [['card_number_new','h1'],['broker_rank','#workspaceTitle .brand-copy strong']]) {
        const {page,context}=await attachPage(slug,320,640);
        try {
            if (slug==='card_number_new') await page.locator('#inputField').fill('12 aa');
            else await page.locator('#editions:enabled').waitFor();
            const old=await page.locator(selector).evaluate(e=>parseFloat(getComputedStyle(e).fontSize));
            await page.addStyleTag({content:'html {font-size:200%}'});
            const enlarged=await page.locator(selector).evaluate(e=>parseFloat(getComputedStyle(e).fontSize));
            assert.ok(enlarged >= old*1.8, 'primary title respects larger text preference');
            await noPageOverflow(page);
            if(slug==='card_number_new'){
                assert.ok(await page.locator('.rule-hint-items').evaluate(e=>{
                    const r=e.getBoundingClientRect(), n=document.getElementById('spacingHint').getBoundingClientRect();
                    return r.width>=180 && n.y>=r.bottom-1;
                }), 'large text must not force the hint into single-character lines');
            } else {
                assert.ok(await page.locator('#metric').evaluate(e=>e.getBoundingClientRect().width>=200),
                    'large text must give the metric selector a legible column');
                await brokerRegionFilterGeometry(page, true, true);
            }
            await shot(page,slug,320,'text200');
            if(slug==='card_number_new'){
                await page.locator('#calcBtn').tap();
                await page.locator('.result-row').first().waitFor();
                await noPageOverflow(page);
            } else {
                await page.locator('#rank-full-table').check();
                await noPageOverflow(page);
            }
            console.log(engineName, slug, '200% root text and primary interaction pass');
        } finally { await context.close(); }
    }
} finally { await browser.close(); }
