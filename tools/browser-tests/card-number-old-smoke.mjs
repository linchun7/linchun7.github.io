import assert from 'node:assert/strict';
import { checkCardInputRecovery } from './card-input-recovery.mjs';
import { chromium, firefox, webkit } from 'playwright';

const browserName = process.env.PLAYWRIGHT_BROWSER || 'chromium';
const browserType = { chromium, firefox, webkit }[browserName];
if (!browserType) throw new Error(`Unsupported browser: ${browserName}`);

const baseUrl = (process.env.BASE_URL || 'http://127.0.0.1:4173').replace(/\/$/, '');
const browser = await browserType.launch({ headless: true });

function luhnValid(value) {
    const digits = String(value).replace(/\s/g, '');
    let sum = 0;
    for (let index = 0; index < digits.length; index++) {
        let digit = Number(digits[index]);
        if (((digits.length - 1 - index) & 1) === 1) {
            digit *= 2;
            if (digit > 9) digit -= 9;
        }
        sum += digit;
    }
    return sum % 10 === 0;
}

async function fillAndWait(page, rule, expectedCount) {
    await page.fill('#inputField', rule);
    await page.waitForFunction(
        (count) => document.querySelector('#count')?.textContent?.trim() === String(count),
        expectedCount
    );
}

try {
    const context = await browser.newContext();
    const page = await context.newPage();
    const pageErrors = [];
    page.on('pageerror', (error) => pageErrors.push(error));
    await page.route('**/googletagmanager.com/**', (route) => route.abort());

    await page.goto(`${baseUrl}/tools/card_number/`, { waitUntil: 'domcontentloaded' });

    // Classic is a one-field page, not a smaller copy of the advanced tool.
    // Preserve native text zoom, the whole result list and keyboard affordances.
    for (const [width, height, textScale] of [[320, 640, 100], [390, 844, 100], [1366, 900, 100], [320, 640, 200]]) {
        await page.setViewportSize({ width, height });
        await page.evaluate(scale => document.documentElement.style.fontSize = scale + '%', textScale);
        const input = page.locator('#inputField');
        const clear = page.locator('#generateButton');
        const inputBox = await input.boundingBox();
        const clearBox = await clear.boundingBox();
        assert.ok(inputBox && clearBox && inputBox.height >= 44 && clearBox.height >= 44 && clearBox.width >= 44);
        assert.ok(inputBox.x + inputBox.width <= clearBox.x + 1, 'rule and clear remain distinct controls');
        await input.focus();
        await page.keyboard.press('Tab');
        assert.ok(await clear.evaluate(el => document.activeElement === el && el.matches(':focus-visible') &&
            getComputedStyle(el).outlineStyle !== 'none' && parseFloat(getComputedStyle(el).outlineWidth) >= 2));
        await page.keyboard.press('Enter');
        assert.ok(await input.evaluate(el => document.activeElement === el));
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
            `horizontal overflow at ${width}px and ${textScale}% text`);
    }
    await page.evaluate(() => document.documentElement.style.removeProperty('font-size'));
    await page.setViewportSize({ width: 390, height: 844 });

    await fillAndWait(page, '7992739871*', 1);
    assert.match(await page.locator('#result').textContent(), /7992 7398 713/);

    await page.click('#generateButton');
    assert.equal(await page.locator('#count').textContent(), '0');

    await fillAndWait(page, '12aa', 2);
    const repeatedLetterResults = (await page.locator('#result').textContent())
        .split(/\n+/)
        .map((line) => line.replace(/\s/g, ''))
        .filter(Boolean);
    assert.equal(repeatedLetterResults.length, 2);
    for (const result of repeatedLetterResults) {
        assert.equal(result[2], result[3], `Repeated-letter rule broken for ${result}`);
        assert.equal(luhnValid(result), true, `Invalid Luhn result: ${result}`);
    }

    await page.click('#generateButton');
    await fillAndWait(page, '12**', 10);
    const independentStarResults = (await page.locator('#result').textContent())
        .split(/\n+/)
        .map((line) => line.replace(/\s/g, ''))
        .filter(Boolean);
    assert.equal(independentStarResults.length, 10);
    assert.ok(await page.locator('#result').evaluate(el => el.scrollHeight <= el.clientHeight + 1), 'whole result list is visible without an inner scroll box');
    assert.ok(independentStarResults.some((result) => result[2] !== result[3]), 'Independent * positions unexpectedly behave like one shared variable');
    assert.ok(independentStarResults.every(luhnValid), 'Old generator emitted a non-Luhn result');

    assert.equal(pageErrors.length, 0, `old card number page errors: ${pageErrors.map(String).join('; ')}`);
    await context.close();
    await checkCardInputRecovery(browser, baseUrl, browserName);
    console.log(`Old card number smoke tests passed in ${browserName}.`);
} finally {
    await browser.close();
}
