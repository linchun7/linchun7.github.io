import { installHistoryInteractionProbe, assertHistoryInteractionStress } from './helpers/history-interaction-stress.mjs';
import assert from 'node:assert/strict';
import { access, readFile, stat } from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import test, { after } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium, firefox, webkit } from 'playwright';

import { validatePriceHistoryConsistency, visiblePublicationEntries } from '../data-contract.js';
import { renderStaticFragments, replaceStaticFragments } from '../scripts/static-page.mjs';
import { runBrowserStage } from './helpers/browser-stage.mjs';

const PROJECT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REPOSITORY_DIR = path.resolve(PROJECT_DIR, '../..');
const CONTENT_TYPES = {
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8'
};
const BROWSER_UNDER_TEST = process.env.PLAYWRIGHT_BROWSER || 'chromium';
let sharedBrowserPromise = null;
let sharedServerPromise = null;

if (!['chromium', 'firefox', 'webkit'].includes(BROWSER_UNDER_TEST)) {
  throw new Error(`Unsupported Playwright browser: ${BROWSER_UNDER_TEST}`);
}

async function readFixture(fileName) {
  return JSON.parse(await readFile(path.join(PROJECT_DIR, 'data', fileName), 'utf8'));
}

function parsePublicationDate(value) {
  const text = String(value).trim().replace(/^published\s+date\s*:?\s*/i, '');
  const date = /^\d{4}-\d{2}-\d{2}$/.test(text)
    ? new Date(`${text}T00:00:00Z`)
    : new Date(`${text} 00:00:00 UTC`);
  if (Number.isNaN(date.getTime())) throw new Error(`Invalid publication date fixture: ${value}`);
  return date;
}

function formatUiDate(value) {
  return new Intl.DateTimeFormat('zh-CN', {
    year: 'numeric', month: '2-digit', day: '2-digit', timeZone: 'UTC'
  }).format(parsePublicationDate(value));
}

function setPayloadGeneratedAt(data, generatedAt) {
  data.generatedAt = generatedAt;
  data.run.startedAtUtc = generatedAt;
  data.run.finishedAtUtc = generatedAt;
  data.run.observedAtUtc = generatedAt;
  data.run.observedAtBeijing = new Intl.DateTimeFormat('en-CA', {
    year: 'numeric', month: '2-digit', day: '2-digit', timeZone: 'Asia/Shanghai'
  }).format(new Date(generatedAt));
}

const uiNumberFormatter = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 });
const uiMoneyFormatter = new Intl.NumberFormat('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function compactExpectedSeries(events, tier) {
  const availableEvents = events.filter((event) => Number.isFinite(event.plans[tier]));
  return availableEvents.filter((event, index) => (
    index === 0
    || event.currency !== availableEvents[index - 1].currency
    || event.plans[tier] !== availableEvents[index - 1].plans[tier]
  ));
}

function historyRecords(history) {
  return history.markets ?? history.countries;
}

function historyRecordForCountry(history, data, countryName) {
  const country = data.countries.find((entry) => entry.country === countryName);
  return historyRecords(history)[country?.marketId ?? countryName];
}

function rerankPriceFixture(data) {
  for (const { id } of data.tiers) {
    const ordered = [...data.countries].sort((first, second) => (
      first.plans[id].cnyPrice - second.plans[id].cnyPrice
      || first.marketId.localeCompare(second.marketId, 'en')
    ));
    let rank = 0;
    let previousPrice = null;
    for (const country of ordered) {
      const price = country.plans[id].cnyPrice;
      if (previousPrice === null || Math.abs(price - previousPrice) > 1e-9) {
        rank += 1;
        previousPrice = price;
      }
      country.plans[id].cnyRank = rank;
    }
  }
  return data;
}


// Fixture injection is at the document boundary. No test serves prices.json to
// the application: every accepted main snapshot travels with its static HTML.
function replaceEmbeddedEnvelope(html, envelope) {
  const encoded = JSON.stringify(envelope).replace(/</g, '\\u003c');
  return html.replace(/(<script\b[^>]*\bid="icloud-price-data"[^>]*>)[\s\S]*?(<\/script>)/, (_, open, close) => open + encoded + close);
}

async function snapshotHtml(prices, history = null) {
  const shell = await readFile(path.join(PROJECT_DIR, 'index.html'), 'utf8');
  return replaceStaticFragments(shell, renderStaticFragments(prices, history ?? await readFixture('history.json')));
}

// Keep existing fixture callbacks readable while moving their transport from
// JSON responses to generated documents. Failure cases use explicit raw HTML
// injection below, rather than pretending an optional network response exists.
async function installEmbeddedPriceFixture(page, fixture) {
  await page.route(url => url.pathname === '/', async documentRoute => {
    let payload;
    await fixture({
      fulfill: async response => {
        assert.ok(!response.status || response.status === 200, 'embedded fixture must be an accepted payload');
        payload = response.json ?? JSON.parse(response.body);
      },
      continue: async () => { payload = await readFixture('prices.json'); }
    });
    assert.ok(payload, 'fixture callback must provide an embedded payload');
    await documentRoute.fulfill({ contentType: 'text/html', body: await snapshotHtml(payload) });
  });
}

async function snapshotSession(context, purpose, { width = 390, hasTouch = false, initialDeviceOffsetMs = 3600000 } = {}) {
  const config = await resolveBrowser(context, purpose);
  if (!config) return null;
  const server = await startServer();
  const browser = await config.browserType.launch(config.launchOptions);
  const page = await browser.newPage({ viewport: { width, height: 844 }, hasTouch });
  const data = await readFixture('prices.json');
  const url = `http://127.0.0.1:${server.address().port}/`;
  const errors = [];
  const mainRequests = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', request => {
    if (new URL(request.url()).pathname.endsWith('/data/prices.json')) mainRequests.push(request.url());
  });
  await page.route('https://**/*', route => route.abort());
  await page.route('**/data/prices.json*', route => route.abort());
  await page.addInitScript(now => { Date.now = () => now; }, Date.parse(data.generatedAt) + initialDeviceOffsetMs);
  return { page, browser, data, url, errors, mainRequests };
}

async function waitForAcceptedCountryHistory(page) {
  await page.waitForFunction(() => document.querySelectorAll('#historyRows tr').length > 0
    && !/正在读取|暂无法读取/.test(document.querySelector('#historySubtitle').textContent));
}

async function waitForSnapshot(page) {
  await page.waitForFunction(() => document.querySelector('.workspace.price-ui-ready')
    && document.querySelector('#searchInput')?.disabled === false
    && document.querySelector('#loadStatus')?.hidden === true);
}

async function findChrome() {
  const candidates = [
    process.env.CHROME_PATH,
    process.platform === 'win32' ? 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe' : '/usr/bin/google-chrome',
    process.platform === 'win32' ? 'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe' : '/usr/bin/google-chrome-stable',
    process.platform === 'win32' ? 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe' : '/usr/bin/chromium',
    process.platform === 'win32' ? 'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe' : '/usr/bin/chromium-browser',
    process.platform === 'win32' ? null : '/snap/bin/chromium'
  ].filter(Boolean);
  for (const candidate of candidates) {
    try {
      await access(candidate);
      return candidate;
    } catch {
      // Try the next system browser path.
    }
  }
  return null;
}

async function resolveBrowser(context, purpose) {
  if (BROWSER_UNDER_TEST !== 'chromium') {
    const browserType = BROWSER_UNDER_TEST === 'firefox' ? firefox : webkit;
    const browserName = BROWSER_UNDER_TEST === 'firefox' ? 'Firefox' : 'WebKit';
    try {
      await access(browserType.executablePath());
    } catch {
      if (process.env.CI) assert.fail(`Playwright ${browserName} is required for ${purpose}`);
      context.skip(`Playwright ${browserName} is not installed`);
      return null;
    }
    return { browserType: sharedBrowserType(browserType), launchOptions: { headless: true } };
  }

  try {
    await access(chromium.executablePath());
    return { browserType: sharedBrowserType(chromium), launchOptions: { headless: true } };
  } catch {
    // Fall back to a system browser when Playwright Chromium is not installed.
  }
  if (process.env.GITHUB_ACTIONS === 'true') {
    assert.fail('Pinned Playwright Chromium is required on GitHub Actions; system Chrome fallback is disabled');
  }
  const executablePath = await findChrome();
  if (!executablePath) {
    if (process.env.CI) assert.fail(`Chrome or Chromium is required for ${purpose}`);
    context.skip('Chrome or Chromium is not installed');
    return null;
  }
  return { browserType: sharedBrowserType(chromium), launchOptions: { executablePath, headless: true } };
}

function sharedBrowserType(browserType) {
  return {
    async launch(launchOptions) {
      let pendingLaunch = sharedBrowserPromise;
      if (!pendingLaunch) {
        const launching = browserType.launch(launchOptions);
        pendingLaunch = launching;
        sharedBrowserPromise = launching;
        const forget = () => { if (sharedBrowserPromise === launching) sharedBrowserPromise = null; };
        const signal = launchOptions.signal;
        if (signal?.aborted) forget();
        else signal?.addEventListener('abort', forget, {once: true});
        launching.then(browser => {
          signal?.removeEventListener('abort', forget);
          if (signal?.aborted) void browser.close().catch(error => console.error('Cancelled browser launch cleanup failed:', error.message));
        }, () => {
          signal?.removeEventListener('abort', forget);
          forget();
        });
      }
      const sharedBrowser = await pendingLaunch;
      launchOptions.signal?.throwIfAborted();
      const pages = new Set();
      const contexts = new Set();
      return {
        version: () => sharedBrowser.version(),
        async newContext(options) {
          const owned = await sharedBrowser.newContext(options);
          contexts.add(owned);
          owned.once('close', () => contexts.delete(owned));
          return owned;
        },
        async newPage(options) {
          const page = await sharedBrowser.newPage(options);
          pages.add(page);
          page.once('close', () => pages.delete(page));
          return page;
        },
        async close() {
          await Promise.allSettled([...pages].map((page) => page.close()).concat([...contexts].map((owned) => owned.close())));
          pages.clear();
          contexts.clear();
        }
      };
    }
  };
}

async function createServer() {
  const server = http.createServer(async (request, response) => {
    try {
      const pathname = decodeURIComponent(new URL(request.url, 'http://127.0.0.1').pathname);
      if (pathname === '/data/history.json' && request.headers['x-icloud-test-history-response'] === 'redirect') {
        response.writeHead(302, { location: '/__history_redirect_target' }).end();
        return;
      }
      const publicRoot = pathname.startsWith('/images/') ? REPOSITORY_DIR : PROJECT_DIR;
      const requestedPath = path.resolve(publicRoot, `.${pathname === '/' ? '/index.html' : pathname}`);
      if (!requestedPath.startsWith(`${publicRoot}${path.sep}`)) {
        response.writeHead(403).end();
        return;
      }
      const fileStat = await stat(requestedPath);
      if (!fileStat.isFile()) throw new Error('Not a file');
      response.writeHead(200, { 'content-type': CONTENT_TYPES[path.extname(requestedPath)] ?? 'application/octet-stream' });
      response.end(await readFile(requestedPath));
    } catch {
      response.writeHead(404).end();
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return server;
}

async function startServer() {
  if (!sharedServerPromise) sharedServerPromise = createServer();
  const sharedServer = await sharedServerPromise;
  return {
    address: () => sharedServer.address(),
    close: (callback) => queueMicrotask(() => callback?.())
  };
}

after(async () => {
  const cleanup = [];
  if (sharedBrowserPromise) cleanup.push(sharedBrowserPromise.then((browser) => browser.close()));
  if (sharedServerPromise) {
    cleanup.push(sharedServerPromise.then((server) => new Promise((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    })));
  }
  await Promise.allSettled(cleanup);
});


for (const ageHours of [1, 37, 169, 365 * 24, 3650 * 24]) {
  test(`embedded snapshots remain interactive with absolute dates at ${ageHours}h`, { timeout: 30000 }, async context => {
    const session = await snapshotSession(context, 'offline embedded snapshot');
    if (!session) return;
    const { page, browser, data, url, errors, mainRequests } = session;
    try {
      await page.addInitScript(now => { Date.now = () => now; }, Date.parse(data.generatedAt) + ageHours * 3600000);
      await page.goto(url, { waitUntil: 'domcontentloaded' });
      await waitForSnapshot(page);
      const dates = await page.locator('#updatedAt, #fxStatus, #applePublishedDate').allTextContents();
      assert.match(dates[0], /更新于.*\d{4}/);
      assert.equal(await page.locator('#priceRows tr[data-market-id]').count(), data.countries.length);
      assert.equal(await page.locator('#minimumSummary .minimum-card').count(), data.tiers.length);
      assert.equal(await page.locator('#priceRows tr[data-market-id] > td:first-child').first().textContent(), '1');
      assert.equal(await page.locator('.cache-warning, .freshness-warning').count(), 0);
      // The complete document/modules have arrived; losing every later network
      // resource must not disable search, sorting, minimum navigation or tiers.
      await page.context().setOffline(true);
      await page.locator('#searchInput').fill('美国');
      await page.waitForFunction(() => document.querySelectorAll('#priceRows tr[data-market-id]').length === 1);
      assert.equal(await page.locator('#priceRows tr[data-market-id]').count(), 1);
      await page.locator('button[data-sort="country"]').click();
      await page.locator('#searchInput').fill('');
      await page.locator('#mobileTierControl button').last().click();
      assert.equal(await page.locator('#mobileTierControl button').last().getAttribute('aria-pressed'), 'true');
      for (const days of [2, 8, 365, 3650]) {
        await page.evaluate(now => {
          Date.now = () => now;
          document.dispatchEvent(new Event('visibilitychange'));
          window.dispatchEvent(new Event('pageshow'));
        }, Date.parse(data.generatedAt) + days * 86400000);
        assert.deepEqual(await page.locator('#updatedAt, #fxStatus, #applePublishedDate').allTextContents(), dates);
        assert.equal(await page.locator('#searchInput').isEnabled(), true);
        assert.equal(await page.locator('.minimum-card').count(), data.tiers.length);
        assert.equal(await page.locator('.cache-warning, .freshness-warning').count(), 0);
      }
      assert.deepEqual(mainRequests, [], 'startup, offline interactions and lifecycle events never fetch a second price snapshot');
      assert.deepEqual(errors, []);
    } finally { await browser.close(); }
  });
}

test('ships static prices and one embedded snapshot without a main-data network path', async () => {
  const [html, moduleSource, styleSource] = await Promise.all([
    readFile(path.join(PROJECT_DIR, 'index.html'), 'utf8'),
    readFile(path.join(PROJECT_DIR, 'script.js'), 'utf8'),
    readFile(path.join(PROJECT_DIR, 'style.css'), 'utf8')
  ]);
  const moduleScript = html.match(/<script data-cfasync="false" type="module" src="script\.js\?v=[0-9a-f]{8}"><\/script>/)?.[0];
  assert.ok(moduleScript, 'the application module should use a content hash');
  assert.doesNotMatch(html, /price-bootstrap\.js/, 'static first paint must not require a separate price bootstrap');
  assert.match(html, /<tbody id="priceRows">[\s\S]*?<tr data-market-id=/, 'validated static prices must be present before module or network work');
  assert.doesNotMatch(html, /rel="preload" href="data\/prices\.json"/, 'cross-browser loading should not rely on a fetch preload that WebKit may duplicate');
  assert.doesNotMatch(html, /<script[^>]+src="https:\/\/www\.googletagmanager\.com/, 'analytics must not block HTML parsing');
  assert.doesNotMatch(html, /analyticsConsent|privacySettings|允许匿名统计/, 'analytics consent overlay and its settings entry must be absent');
  assert.match(html, /Content-Security-Policy/);
  assert.match(html, /<meta name="referrer" content="origin">/, 'subresource requests must not receive URL paths or query parameters in Referer');
  assert.match(html, /<input id="searchInput"[^>]+maxlength="160"/, 'free-text search input must have a bounded length');
  assert.match(html, /script-src[^;]+www\.googletagmanager\.com/, 'the deferred GA4 loader must be explicitly allowed by CSP');
  assert.match(html, /script-src[^;]+static\.cloudflareinsights\.com/, 'Cloudflare Web Analytics must be explicitly allowed by CSP');
  assert.match(html, /connect-src[^;]+google-analytics\.com[^;]+analytics\.google\.com[^;]+www\.googletagmanager\.com/, 'GA4 collection endpoints must be explicitly allowed by CSP');
  assert.match(html, /img-src[^;]+google-analytics\.com[^;]+www\.googletagmanager\.com/, 'GA4 image endpoints must be explicitly allowed by CSP');
  assert.doesNotMatch(html, /访问统计使用 Google Analytics 和 Cloudflare Web Analytics；站内搜索词不会发送给统计服务。/);
  assert.doesNotMatch(html, /raw\.githubusercontent\.com/, 'frontend data must not fall back to a mutable branch URL');
  assert.match(html, /汇率来源：[\s\S]*?ExchangeRate-API/);
  assert.match(html, /data-cfasync="false" type="module"/, 'Rocket Loader must not rewrite the module entry point');
  assert.doesNotMatch(moduleSource, /__icloudInitialPriceRequest|__icloudInitialQuery|initialPriceRequest|finishInitialRequest/, 'the module must not retain a bootstrap bridge');
  assert.match(moduleSource, /MAX_RESPONSE_BYTES[\s\S]*?'history\.json': 8 \* 1024 \* 1024/);
  assert.match(html, /<script id="icloud-price-data" type="application\/json">/);
  const embeddedAt = html.indexOf('<script id="icloud-price-data"');
  for (const entry of ['<link rel="stylesheet"', '<link rel="modulepreload" href="script.js',
    '<link rel="modulepreload" href="data-contract.js', '<link rel="modulepreload" href="data-model.js', moduleScript]) {
    assert.ok(html.indexOf(entry) >= 0 && html.indexOf(entry) < embeddedAt,
      'critical styles/modules must be discoverable before the embedded snapshot');
  }
  assert.doesNotMatch(moduleSource, /fetchJson\('prices\.json'|loadPrices\(|refreshPrices\(/, 'there is no second main snapshot fetch path');
  assert.match(moduleSource, /TextDecoder\('utf-8', \{ fatal: true \}\)/, 'network JSON must use strict UTF-8 decoding');
  assert.match(moduleSource, /fetch\(`\.\/data\/\$\{fileName\}`, \{[\s\S]*?redirect:\s*'error'/, 'optional history JSON requests must reject redirects');
  assert.match(moduleSource, /fetch\(new URL\('\.\/data\/minimum-history\.json', import\.meta\.url\), \{[^}]*redirect:\s*'error'/, 'minimum history JSON requests must reject redirects');
  assert.doesNotMatch(moduleSource, /PRICE_FRESH_MAX_AGE_MS|PRICE_HARD_MAX_AGE_MS/);
  assert.doesNotMatch(moduleSource, /MAX_PRICE_FUTURE_SKEW_MS|future-data|freshness\.ageMs/,
    'visitor clock offsets must not determine price validity');
  for (const name of ['classifyPriceFreshness', 'minimumHistoryTimeUsable', 'loadMinimumHistory']) {
    const implementation = moduleSource.match(new RegExp('(?:export )?(?:async )?function ' + name + '\\([^]*?\\n\\}'));
    assert.ok(implementation, name);
    assert.doesNotMatch(implementation[0], /Date\.now\(|nowMs/,
      name + ': accepted data is independent from the visitor device clock');
  }
  assert.doesNotMatch(moduleSource, /setInterval\(/, 'freshness lifecycle must not poll or expire accepted snapshots');
  assert.match(moduleSource, /document\.addEventListener\('visibilitychange'/);
  assert.match(moduleSource, /window\.addEventListener\('pageshow'/);
  assert.match(moduleSource, /location\.reload\(/, 'manual recovery reloads the document');
  assert.match(moduleSource, /const ANALYTICS_ID = 'G-K2S9L4CHNP'/, 'the approved GA4 measurement ID must remain configured');
  assert.match(moduleSource, /page_location:\s*analyticsUrl\.href/, 'GA4 must receive only the sanitized page location');
  assert.match(moduleSource, /allow_google_signals:\s*false/, 'Google Signals must remain disabled');
  assert.match(moduleSource, /allow_ad_personalization_signals:\s*false/, 'ad personalization signals must remain disabled');
  assert.match(moduleSource, /absoluteChangePercent < 0\.01[\s\S]*?'< 0\.01'/, 'non-zero sub-basis-point trends must not be displayed as 0%');
  assert.match(styleSource, /@media \(forced-colors: active\)/, 'high-contrast mode must retain explicit selection and minimum-price cues');
  assert.match(styleSource, /th button:hover/);
  assert.match(styleSource, /\.segmented button:hover/);
  assert.doesNotMatch(styleSource, /\.overview h1/);
  assert.doesNotMatch(styleSource, /\.workspace\s*\{[^}]*overflow:\s*visible/);
});

test('preserves sorting and minimum-price cues in forced-colors mode', { timeout: 30_000 }, async (context) => {
  if (BROWSER_UNDER_TEST !== 'chromium') {
    context.skip('forced-colors emulation is covered in Chromium');
    return;
  }
  const browserConfig = await resolveBrowser(context, 'the forced-colors accessibility regression test');
  if (!browserConfig) return;
  const server = await startServer();
  const { port } = server.address();
  const browser = await browserConfig.browserType.launch(browserConfig.launchOptions);
  const page = await browser.newPage({ viewport: { width: 1365, height: 900 }, forcedColors: 'active' });
  await page.route('https://**/*', (route) => {
    if (route.request().url().startsWith('https://www.googletagmanager.com/')) {
      return route.fulfill({ status: 200, contentType: 'text/javascript', body: '' });
    }
    return route.abort();
  });
  try {
    await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => document.querySelectorAll('#priceRows tr[data-market-id]').length > 0);
    assert.equal(await page.evaluate(() => matchMedia('(forced-colors: active)').matches), true);
    const sortedHeader = page.locator('th[aria-sort="ascending"], th[aria-sort="descending"]').first();
    const minimumCell = page.locator('.price-cell.is-minimum').first();
    assert.equal(await sortedHeader.count(), 1, 'the active sort must remain exposed semantically');
    assert.equal(await page.locator('.minimum-card.is-active-tier').count(), 0, 'minimum cards must remain neutral action buttons');
    assert.equal(await page.locator('.minimum-card[aria-pressed]').count(), 0, 'minimum cards must not expose a pressed state');
    assert.equal(await minimumCell.count(), 1, 'the minimum-price cell must be present');
    const cues = await page.evaluate(() => {
      const sorted = document.querySelector('th[aria-sort="ascending"], th[aria-sort="descending"]');
      const minimum = document.querySelector('.price-cell.is-minimum');
      return {
        sortedBorder: getComputedStyle(sorted).borderBottomStyle,
        sortedBorderWidth: getComputedStyle(sorted).borderBottomWidth,
        minimumOutline: getComputedStyle(minimum).outlineStyle,
        minimumOutlineWidth: getComputedStyle(minimum).outlineWidth
      };
    });
    assert.deepEqual(cues, {
      sortedBorder: 'solid',
      sortedBorderWidth: '3px',
      minimumOutline: 'solid',
      minimumOutlineWidth: '1px'
    });
  } finally {
    await browser.close();
  }
});

test('loads deferred GA4 with a sanitized page location and no consent overlay', { timeout: 30_000 }, async (context) => {
  const browserConfig = await resolveBrowser(context, 'the deferred analytics privacy regression test');
  if (!browserConfig) return;
  const server = await startServer();
  const { port } = server.address();
  const browser = await browserConfig.browserType.launch(browserConfig.launchOptions);
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const origin = `http://127.0.0.1:${port}`;
  const privateQuery = `privateSearchTerm${'x'.repeat(200)}`;
  const expectedQuery = [...privateQuery].slice(0, 160).join('');
  const googleRequests = [];
  const sameOriginSubresourceReferrers = [];
  page.on('request', (request) => {
    if (/googletagmanager\.com|google-analytics\.com/i.test(request.url())) googleRequests.push(request.url());
    const requestUrl = new URL(request.url());
    if (requestUrl.origin === origin && request.resourceType() !== 'document') {
      sameOriginSubresourceReferrers.push({
        url: request.url(),
        referrer: request.headers().referer || ''
      });
    }
  });
  await page.route('https://**/*', (route) => {
    if (route.request().url().startsWith('https://www.googletagmanager.com/')) {
      return route.fulfill({ status: 200, contentType: 'text/javascript', body: '' });
    }
    return route.abort();
  });
  try {
    const privateUrl = new URL(origin);
    privateUrl.searchParams.append('q', privateQuery);
    privateUrl.searchParams.append('privateToken', 'sensitiveValue');
    privateUrl.searchParams.append('tier', '200GB');
    privateUrl.searchParams.append('tier', 'sensitiveTier');
    privateUrl.searchParams.append('sort', 'tier');
    privateUrl.searchParams.append('sort', 'sensitiveSort');
    privateUrl.searchParams.append('dir', 'asc');
    privateUrl.searchParams.append('dir', 'sensitiveDirection');
    privateUrl.searchParams.append('region', 'sensitiveRegion');
    privateUrl.hash = 'sensitiveFragment';
    await page.goto(privateUrl.href, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => document.querySelector('#marketCount')?.textContent !== '--');
    assert.equal(await page.locator('#analyticsConsent, #privacySettings').count(), 0);
    await page.locator('script[data-analytics-loader]').waitFor({ state: 'attached' });
    assert.equal(await page.locator('script[data-analytics-loader]').count(), 1);
    assert.equal(
      await page.locator('script[data-analytics-loader]').getAttribute('src'),
      'https://www.googletagmanager.com/gtag/js?id=G-K2S9L4CHNP'
    );
    assert.equal(googleRequests.length, 1, 'the test stub must observe exactly one deferred Google tag request');
    assert.match(googleRequests[0], /^https:\/\/www\.googletagmanager\.com\/gtag\/js\?id=G-K2S9L4CHNP$/);
    assert.equal(await page.locator('#searchInput').inputValue(), expectedQuery);
    const sanitizedUrl = new URL(page.url());
    assert.equal(sanitizedUrl.searchParams.has('q'), false);
    assert.equal(sanitizedUrl.searchParams.has('privateToken'), false);
    assert.equal(sanitizedUrl.searchParams.get('tier'), '200GB', 'the current tier must remain explicit');
    assert.equal(sanitizedUrl.searchParams.has('sort'), false, 'the default sort must be omitted');
    assert.equal(sanitizedUrl.searchParams.has('dir'), false, 'the default direction must be omitted');
    assert.equal(sanitizedUrl.searchParams.has('region'), false, 'invalid values of public URL keys must be removed');
    assert.equal(sanitizedUrl.hash, '', 'unknown fragments must be removed before analytics can observe them');
    assert.doesNotMatch(page.url(), /privateSearchTerm|sensitive/i);
    const analyticsCommands = await page.evaluate(() => globalThis.dataLayer.map((entry) => Array.from(entry)));
    const configCommand = analyticsCommands.find(([command]) => command === 'config');
    assert.ok(configCommand, 'GA4 config command must be queued before the deferred loader executes');
    assert.equal(configCommand[1], 'G-K2S9L4CHNP');
    assert.equal(configCommand[2].page_location, sanitizedUrl.href);
    assert.match(configCommand[2].page_location, /[?&]tier=200GB(?:&|$)/);
    assert.equal(configCommand[2].allow_google_signals, false);
    assert.equal(configCommand[2].allow_ad_personalization_signals, false);
    assert.doesNotMatch(configCommand[2].page_location, /privateSearchTerm|privateToken|sensitive|[?&]q=/i);
    assert.ok(sameOriginSubresourceReferrers.length > 0, 'the privacy test must observe same-origin subresources');
    for (const { url, referrer } of sameOriginSubresourceReferrers) {
      assert.doesNotMatch(referrer, /privateSearchTerm|privateToken|sensitive|[?&]q=/i, `private URL state leaked in the Referer for ${url}`);
      if (referrer) {
        const referrerUrl = new URL(referrer);
        assert.equal(referrerUrl.origin, origin, `unexpected Referer origin for ${url}`);
        assert.equal(referrerUrl.pathname, '/', `same-origin subresource Referer must be origin-only for ${url}`);
        assert.equal(referrerUrl.search, '', `same-origin subresource Referer must not include a query for ${url}`);
      }
    }
    const googleCookiesBeforeStubbedLibrary = (await page.context().cookies()).filter(({ name }) => /^_ga(?:_|$)/.test(name));
    assert.deepEqual(googleCookiesBeforeStubbedLibrary, [], 'the local loader must not write analytics cookies itself');
    const footerText = await page.locator('.page-footer').innerText();
    assert.match(footerText, /本工具与 Apple Inc\. 无关联，数据仅供参考。/);
    assert.doesNotMatch(footerText, /访问统计使用 Google Analytics 和 Cloudflare Web Analytics；站内搜索词不会发送给统计服务。/);
    const csp = await page.locator('meta[http-equiv="Content-Security-Policy"]').getAttribute('content');
    assert.match(csp, /script-src[^;]+www\.googletagmanager\.com/);
    assert.match(csp, /connect-src[^;]+google-analytics\.com[^;]+analytics\.google\.com[^;]+www\.googletagmanager\.com/);
    assert.match(csp, /img-src[^;]+google-analytics\.com[^;]+www\.googletagmanager\.com/);
    for (const directive of [
      "base-uri 'none'",
      "form-action 'none'",
      "object-src 'none'",
      "frame-src 'none'",
      "worker-src 'none'",
      "media-src 'none'",
      "manifest-src 'none'"
    ]) assert.ok(csp.includes(directive), `missing restrictive CSP directive: ${directive}`);
  } finally {
    await browser.close();
  }
});

test('keeps keyboard focus inside modal dialogs and exposes the skip link in both browsers', { timeout: 30_000 }, async (context) => {
  const browserConfig = await resolveBrowser(context, 'the modal focus and skip-link keyboard test');
  if (!browserConfig) return;
  const server = await startServer();
  const { port } = server.address();
  const browser = await browserConfig.browserType.launch(browserConfig.launchOptions);
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await page.route('https://**/*', (route) => route.abort());

  const assertFocusLoop = async (dialogSelector, iterations) => {
    await page.waitForFunction((selector) => {
      const dialog = document.querySelector(selector);
      return dialog?.open && dialog.contains(document.activeElement);
    }, dialogSelector);
    for (const key of ['Tab', 'Shift+Tab']) {
      for (let index = 0; index < iterations; index += 1) {
        await page.keyboard.press(key);
        const focusState = await page.locator(dialogSelector).evaluate((dialog) => ({
          activeTag: document.activeElement?.tagName || '',
          activeId: document.activeElement?.id || '',
          inside: dialog.contains(document.activeElement)
        }));
        assert.equal(focusState.inside, true, `${key} moved focus outside ${dialogSelector}: ${JSON.stringify(focusState)}`);
      }
    }
  };

  try {
    await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => document.querySelector('#priceRows tr[data-market-id]'));

    await page.keyboard.press('Tab');
    assert.equal(await page.locator('.skip-link').evaluate((element) => document.activeElement === element), true, 'the first Tab stop must be the skip link');
    await page.keyboard.press('Enter');
    assert.equal(await page.locator('#priceWorkspace').evaluate((element) => document.activeElement === element), true, 'activating the skip link must move focus to the price workspace');
    assert.equal(new URL(page.url()).hash, '#priceWorkspace');

    const historyTrigger = page.locator('.country-history-button').first();
    await historyTrigger.click();
    await assertFocusLoop('#historyDialog', 10);
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.querySelector('#historyDialog')?.open === false);
    await page.waitForFunction(() => document.activeElement === document.querySelector('.country-history-button'));
    assert.equal(await historyTrigger.evaluate((element) => document.activeElement === element), true, 'closing price history must restore its trigger focus');

    const publicationTrigger = page.locator('#publishedDateButton');
    await publicationTrigger.click();
    await assertFocusLoop('#publishedDateDialog', 4);
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.querySelector('#publishedDateDialog')?.open === false);
    await page.waitForFunction(() => document.activeElement === document.querySelector('#publishedDateButton'));
    assert.equal(await publicationTrigger.evaluate((element) => document.activeElement === element), true, 'closing publication history must restore its trigger focus');
  } finally {
    await browser.close();
  }
});

test('shows a usable explanation when JavaScript is disabled', { timeout: 30_000 }, async (context) => {
  const browserConfig = await resolveBrowser(context, 'the no-JavaScript fallback test');
  if (!browserConfig) return;
  const validData = await readFixture('prices.json');
  const server = await startServer();
  const { port } = server.address();
  const browser = await browserConfig.browserType.launch(browserConfig.launchOptions);
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, javaScriptEnabled: false });
  await page.route('https://**/*', (route) => route.abort());
  try {
    await page.goto(`http://127.0.0.1:${port}/?tier=6TB`, { waitUntil: 'domcontentloaded' });
    const notice = page.locator('.noscript-notice');
    await notice.waitFor({ state: 'visible' });
    assert.equal(await notice.isVisible(), true);
    assert.match(await notice.innerText(), /JavaScript/);
    assert.equal(await page.locator('#priceRows tr[data-market-id]').count(), validData.countries.length);
    assert.equal(await page.locator('#minimumSummary .minimum-card').count(), validData.tiers.length);
    assert.equal(await page.locator('th[data-tier="200GB"]').getAttribute('aria-sort'), 'ascending');
    assert.equal(await page.locator('.price-cell[data-tier="200GB"].is-active-tier.is-sorted').count(), validData.countries.length);
    assert.equal(await page.locator('#loadStatus').isHidden(), true);
    assert.equal(await page.locator('#priceWorkspace').getAttribute('aria-busy'), 'false');
    assert.equal(await page.locator('#minimumSummary').getAttribute('aria-busy'), 'false');
    assert.equal(await page.locator('.spinner:visible').count(), 0);
    assert.equal(await page.getByText('中国大陆', { exact: true }).count(), 1);
    assert.equal(await page.getByText('日本', { exact: true }).count(), 1);
    assert.equal(await page.getByText('美国', { exact: true }).count(), 1);
  } finally {
    await browser.close();
  }
});


test('reconciles a non-default tier directly from the embedded snapshot', { timeout: 30000 }, async context => {
  const session = await snapshotSession(context, 'non-default embedded tier', { width: 1024 });
  if (!session) return;
  const { page, browser, data, url, mainRequests } = session;
  const tierId = '6TB';
  const tier = data.tiers.find(({ id }) => id === tierId);
  const ordered = [...data.countries].sort((a, b) => a.plans[tierId].cnyRank - b.plans[tierId].cnyRank || a.marketId.localeCompare(b.marketId, 'en'));
  try {
    await page.goto(url + '?tier=' + tierId, { waitUntil: 'domcontentloaded' });
    await waitForSnapshot(page);
    assert.equal(new URL(page.url()).search, '?tier=' + tierId);
    assert.equal(await page.locator(`th[data-tier="${tierId}"]`).getAttribute('aria-sort'), 'ascending');
    assert.equal(await page.locator('th[data-tier="200GB"]').getAttribute('aria-sort'), 'none');
    assert.equal(await page.locator(`.price-cell[data-tier="${tierId}"].is-active-tier.is-sorted`).count(), data.countries.length);
    assert.equal(await page.locator('.price-cell[data-tier="200GB"].is-active-tier').count(), 0);
    assert.equal(await page.locator('#priceRows tr').first().getAttribute('data-market-id'), ordered[0].marketId);
    assert.equal(await page.locator('#priceRows tr').first().locator('td').first().textContent(), String(ordered[0].plans[tierId].cnyRank));
    assert.equal(await page.locator('#resultSummary').textContent(), `${data.countries.length} 个地区 · ${tier.label} 从低到高`);
    assert.deepEqual(mainRequests, []);
  } finally { await browser.close(); }
});

test('keeps accepted static FX and minimums without any main-data request', { timeout: 30_000 }, async (context) => {
  const browserConfig = await resolveBrowser(context, 'the stale-FX static fallback test');
  if (!browserConfig) return;
  const [shell, current] = await Promise.all([
    readFile(path.join(PROJECT_DIR, 'index.html'), 'utf8'),
    readFixture('prices.json')
  ]);
  const payload = structuredClone(current);
  payload.fx.stale = true;
  payload.fx.fallbackReason = 'request-failed';
  delete payload.fx.comparisonFingerprint;
  const html = replaceStaticFragments(shell, renderStaticFragments(payload));
  const server = await startServer();
  const { port } = server.address();
  const browser = await browserConfig.browserType.launch(browserConfig.launchOptions);
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await page.route(`http://127.0.0.1:${port}/`, (route) => route.fulfill({ status: 200, contentType: 'text/html', body: html }));
  await page.route('**/data/prices.json*', route => route.abort());
  await page.route('https://**/*', (route) => route.abort());
  try {
    await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'domcontentloaded' });
    await waitForSnapshot(page);
    assert.equal(await page.locator('.minimum-card').count(), payload.tiers.length);
    assert.ok(await page.locator('.minimum-badge, .is-minimum, .rank-top').count() > 0);
    assert.match(await page.locator('#fxStatus').innerText(), /汇率沿用/);
    assert.match(await page.locator('#updatedAt').innerText(), /沿用上次汇率/);
    assert.ok(await page.locator('.price-local').count() > 0);
    assert.ok(await page.locator('.price-cny').count() > 0);
  } finally {
    await browser.close();
  }
});

test('renders current prices, sorting, and country history in a real browser', { timeout: 60_000 }, async (context) => {
  const browserConfig = await resolveBrowser(context, 'the UI smoke test');
  if (!browserConfig) return;

  const expectedData = await readFixture('prices.json');
  const expectedHistory = await readFixture('history.json');
  const historyCountry = Object.values(historyRecords(expectedHistory))
    .find((record) => record.events.length > 1)?.country;
  const server = await startServer();
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  const browser = await browserConfig.browserType.launch(browserConfig.launchOptions);

  try {
    for (const viewport of [
      { name: 'wide-desktop', width: 1920, height: 1080 },
      { name: 'desktop', width: 1365, height: 900 },
      { name: 'tablet', width: 768, height: 1024 },
      { name: 'mobile', width: 390, height: 844 },
      { name: 'narrow-mobile', width: 320, height: 720 }
    ]) {
      const page = await browser.newPage({ viewport: { width: viewport.width, height: viewport.height } });
      if (viewport.name === 'narrow-mobile') await page.emulateMedia({ reducedMotion: 'reduce' });
      const errors = [];
      page.on('pageerror', (error) => errors.push(error.message));
      page.on('console', (message) => {
        if (message.type() === 'error') errors.push(message.text());
      });
      page.on('response', (response) => {
        if (response.url().startsWith(baseUrl)
          && response.status() >= 400) {
          errors.push(`${response.status()} ${response.url()}`);
        }
      });
      await page.route('https://**/*', (route) => {
        if (route.request().url().startsWith('https://www.googletagmanager.com/')) {
          return route.fulfill({ status: 200, contentType: 'text/javascript', body: '' });
        }
        return route.abort();
      });
      const releasePriceRequest = () => {};
      try {
        await page.goto(`${baseUrl}/`, { waitUntil: 'domcontentloaded' });
        await waitForSnapshot(page);
        await page.waitForFunction(
          (count) => document.querySelectorAll('#priceRows tr[data-market-id]').length === count,
          expectedData.countries.length
        );
        await page.waitForFunction(() => document.querySelector('#loadStatus')?.hidden === true);
        assert.equal(await page.locator('th[data-tier-placeholder]').count(), 0, `${viewport.name} price header placeholders must be replaced after data validation`);
        await page.waitForSelector('.search-field svg');
        const initialResources = await page.evaluate(() => performance.getEntriesByType('resource').map(({ name }) => name));
        assert.equal(initialResources.some((url) => url.includes('/data/prices.json')), false, 'main prices require no second request');
        assert.equal(initialResources.some((url) => url.includes('/data/history.json')), false, `${viewport.name} must defer history data`);
        assert.equal(initialResources.some((url) => /chart/i.test(url)), false, `${viewport.name} must not request a chart dependency`);
        assert.equal(initialResources.some((url) => url.includes('/vendor/lucide.min.js')), false, `${viewport.name} must not load the full Lucide bundle`);
        assert.equal(initialResources.some((url) => url.includes('/vendor/lucide-subset.js')), true, `${viewport.name} must load the Lucide subset`);

        assert.equal(await page.locator('#marketCount').textContent(), `${expectedData.countries.length} 个地区`);
        assert.equal(await page.locator('#tierCount').textContent(), `${expectedData.tiers.length} 档`);
        assert.equal(await page.locator('#loadStatus').isVisible(), false, `${viewport.name} should hide loading status after price data arrives`);
        assert.equal(await page.locator('.workspace').getAttribute('aria-busy'), 'false');
        assert.equal(await page.locator('#searchInput').isEnabled(), true);
        assert.equal(await page.locator('#regionSelect').isEnabled(), true);
        assert.equal(await page.locator('#priceRows .history-affordance').count(), expectedData.countries.length);
        const hydratedAccessibleCopy = await page.locator('#minimumSummary, #priceRows').allInnerTexts();
        assert.equal(hydratedAccessibleCopy.join(' ').includes('启用 JavaScript 后'), false);
        assert.equal(await page.locator('.app-brand h1').textContent(), 'iCloud+ 全球价格对比');
        const brandUrl = new URL(await page.locator('.app-brand').getAttribute('href'), page.url());
        assert.equal(brandUrl.pathname, '/');
        assert.equal(brandUrl.search, '');
        assert.equal(brandUrl.hash, '');
        assert.equal(await page.locator('#overviewTitle').textContent(), '各容量全球最低价');
        assert.equal(await page.locator('.workspace-heading h2').textContent(), '全球 iCloud+ 月费');
        assert.equal(await page.locator('button[data-sort-tier]').count(), expectedData.tiers.length);
        if (viewport.width > 900) {
          const referenceBox = await page.locator('.overview-reference').boundingBox();
          const statsBox = await page.locator('.overview-stats').boundingBox();
          assert.ok(referenceBox && statsBox && statsBox.y >= referenceBox.y + referenceBox.height, `${viewport.name} metrics should form a separate row below the minimum summary`);
          assert.ok(referenceBox && statsBox && Math.abs(referenceBox.width - statsBox.width) <= 2, `${viewport.name} overview rows should share the same width`);
        }
        const sectionGaps = await page.evaluate(() => {
          const header = document.querySelector('.app-header').getBoundingClientRect();
          const reference = document.querySelector('.overview-reference').getBoundingClientRect();
          const stats = document.querySelector('.overview-stats').getBoundingClientRect();
          const workspace = document.querySelector('.workspace').getBoundingClientRect();
          return [reference.top - header.bottom, stats.top - reference.bottom, workspace.top - stats.bottom];
        });
        assert.ok(sectionGaps.every((gap) => gap >= 11 && gap <= 15), `${viewport.name} section gaps should stay compact: ${sectionGaps.join(', ')}`);
        assert.ok(Math.max(...sectionGaps) - Math.min(...sectionGaps) <= 1, `${viewport.name} section gaps should share one vertical rhythm: ${sectionGaps.join(', ')}`);
        const statValues = await page.locator('.overview-stats dd').evaluateAll((elements) => elements.map((element) => {
          const style = getComputedStyle(element);
          return {
            text: element.textContent,
            color: style.color,
            fontSize: Number.parseFloat(style.fontSize)
          };
        }));
        assert.deepEqual(statValues.map(({ text }) => text), [`${expectedData.countries.length} 个地区`, `${new Set(expectedData.countries.map(({ currency }) => currency)).size} 种`, `${expectedData.tiers.length} 档`]);
        assert.equal(new Set(statValues.map(({ color }) => color)).size, 1, `${viewport.name} stat colors should have equal emphasis`);
        assert.equal(new Set(statValues.map(({ fontSize }) => fontSize)).size, 1, `${viewport.name} stat sizes should have equal emphasis`);
        assert.ok(statValues.every(({ fontSize }) => fontSize >= 13), `${viewport.name} compact stats should remain readable`);
        const statCards = await page.locator('.overview-stats > div').evaluateAll((elements) => elements.map((element) => {
          const style = getComputedStyle(element);
          return { backgroundColor: style.backgroundColor, borderColor: style.borderColor };
        }));
        assert.equal(new Set(statCards.map(({ backgroundColor }) => backgroundColor)).size, 1, `${viewport.name} stat backgrounds should have equal emphasis`);
        assert.equal(new Set(statCards.map(({ borderColor }) => borderColor)).size, 1, `${viewport.name} stat borders should have equal emphasis`);
        assert.equal(await page.locator('#minimumSummary > button').count(), expectedData.tiers.length);
        for (const tier of expectedData.tiers) {
          const lowest = expectedData.countries.find((country) => country.plans[tier.id].cnyRank === 1);
          const summaryText = await page.locator('#minimumSummary > button').evaluateAll((items, label) => {
            const item = items.find((element) => element.querySelector('.minimum-tier-label')?.textContent === label);
            return item?.textContent ?? '';
          }, tier.label);
          assert.ok(summaryText.includes(lowest.nameZh || lowest.country));
        }
        const minimumCountrySize = await page.locator('#minimumSummary .minimum-country').first().evaluate((element) => Number.parseFloat(getComputedStyle(element).fontSize));
        const minimumPriceSize = await page.locator('#minimumSummary .minimum-price').first().evaluate((element) => Number.parseFloat(getComputedStyle(element).fontSize));
        assert.ok(minimumCountrySize > minimumPriceSize, 'minimum country should be the visual focus');
        assert.equal(await page.locator('#minimumSummary .minimum-tier-label').count(), expectedData.tiers.length);
        assert.equal(await page.locator('#minimumSummary .minimum-tier-label svg').count(), 0);
        if (viewport.name === 'tablet') {
          const countryVisibility = await page.evaluate(() => {
            const scroller = document.querySelector('.table-scroll').getBoundingClientRect();
            const countryHeader = document.querySelector('.price-table th:nth-child(2)').getBoundingClientRect();
            return { scrollerLeft: scroller.left, scrollerRight: scroller.right, countryLeft: countryHeader.left, countryRight: countryHeader.right };
          });
          assert.ok(countryVisibility.countryLeft >= countryVisibility.scrollerLeft - 1, 'tablet country column must not be shifted off-screen');
          assert.ok(countryVisibility.countryRight <= countryVisibility.scrollerRight + 1, 'tablet country column must remain visible inside the table scroller');
        }
        if (viewport.width <= 1100) {
          const mobileControlMetrics = await page.locator('#searchInput, #regionSelect').evaluateAll((controls) => controls.map((control) => ({
            fontSize: Number.parseFloat(getComputedStyle(control).fontSize),
            height: control.getBoundingClientRect().height
          })));
          assert.ok(mobileControlMetrics.every(({ fontSize }) => fontSize >= 16), `${viewport.name} form controls must not trigger iOS focus zoom`);
          assert.ok(mobileControlMetrics.every(({ height }) => height >= 44), `${viewport.name} form controls must retain comfortable touch targets`);
          const mobileTierHeights = await page.locator('#mobileTierControl button').evaluateAll((buttons) => buttons.map((button) => button.getBoundingClientRect().height));
          assert.ok(mobileTierHeights.every((height) => height >= 44), `${viewport.name} tier controls must retain comfortable touch targets`);
        }
        if (viewport.width <= 640) {
          const sourceActionHeight = await page.locator('.source-meta-button').evaluate((target) => target.getBoundingClientRect().height);
          assert.ok(sourceActionHeight >= 32, `${viewport.name} source action must remain comfortably clickable without restoring toolbar-like rows`);
          const mobileTypography = await page.evaluate(() => ({
            status: Number.parseFloat(getComputedStyle(document.querySelector('.data-status')).fontSize),
            local: Number.parseFloat(getComputedStyle(document.querySelector('.price-local')).fontSize),
            tier: Number.parseFloat(getComputedStyle(document.querySelector('.minimum-tier-label')).fontSize)
          }));
          assert.ok(Object.values(mobileTypography).every((size) => size >= 12), `${viewport.name} core mobile text must be at least 12px`);
          const touchTargets = await page.evaluate(() => {
            const retry = document.querySelector('#retryButton');
            document.querySelector('#loadStatus').hidden = false;
            retry.hidden = false;
            const heights = [retry].map((button) => button.getBoundingClientRect().height);
            document.querySelector('#loadStatus').hidden = true;
            retry.hidden = true;
            return heights;
          });
          assert.ok(touchTargets.every((height) => height >= 44), `${viewport.name} retry target must be at least 44px`);
        }
        if (viewport.name === 'narrow-mobile') {
          const metricLabels = await page.locator('.overview-stats dt > span:last-child').evaluateAll((labels) => labels.map((label) => ({
            height: label.getBoundingClientRect().height,
            lineHeight: Number.parseFloat(getComputedStyle(label).lineHeight)
          })));
          assert.ok(metricLabels.every(({ height, lineHeight }) => height <= lineHeight * 1.2), '320px metric labels must stay on one line');
        }
        const semanticAlignments = await page.evaluate(() => ({
          minimumCard: getComputedStyle(document.querySelector('#minimumSummary .minimum-card')).textAlign,
          metricCard: getComputedStyle(document.querySelector('.overview-stats > div')).textAlign,
          rankHeader: getComputedStyle(document.querySelector('.price-table .rank-column')).textAlign,
          countryHeader: getComputedStyle(document.querySelector('.price-table th:nth-child(2)')).textAlign,
          priceHeader: getComputedStyle(document.querySelector('.price-table th[data-tier-header]')).textAlign,
          countryCell: getComputedStyle(document.querySelector('#priceRows tr[data-market-id] td:nth-child(2)')).textAlign,
          priceCell: getComputedStyle(document.querySelector('#priceRows tr[data-market-id] .price-cell')).textAlign
        }));
        assert.deepEqual(semanticAlignments, {
          minimumCard: 'left',
          metricCard: 'start',
          rankHeader: 'center',
          countryHeader: 'left',
          priceHeader: 'right',
          countryCell: 'left',
          priceCell: 'right'
        }, 'cards and the main comparison table must follow semantic alignment rules');
        const minimumBadges = page.locator('.price-cell.is-minimum .minimum-badge');
        assert.ok(await minimumBadges.count() >= expectedData.tiers.length, 'each tier should expose at least one minimum-price badge');
        const minimumBadgePosition = await minimumBadges.first().evaluate((badge) => ({
          badgeIndex: [...badge.parentElement.children].indexOf(badge),
          gapToPrice: badge.nextElementSibling.getBoundingClientRect().left - badge.getBoundingClientRect().right,
          text: badge.textContent
        }));
        assert.equal(minimumBadgePosition.badgeIndex, 0, 'minimum badge should sit directly before the price');
        assert.equal(minimumBadgePosition.text, '最低');
        assert.ok(minimumBadgePosition.gapToPrice >= 0 && minimumBadgePosition.gapToPrice <= 6, `${viewport.name} minimum badge should stay close to the price`);
        const minimumCellBackground = await page.locator('.price-cell.is-minimum').first().evaluate((cell) => getComputedStyle(cell).backgroundColor);
        const standardCellBackground = await page.locator('.price-cell:not(.is-minimum):not(.is-sorted)').first().evaluate((cell) => getComputedStyle(cell).backgroundColor);
        assert.notEqual(minimumCellBackground, standardCellBackground, 'minimum cell should use a restrained green tint');
        const sourceText = await page.locator('#sourceLinks').innerText();
        assert.equal(await page.locator('#sourceLinks .source-group').count(), 2);
        const sourceGroups = await page.locator('#sourceLinks .source-group').allInnerTexts();
        assert.match(sourceGroups[0], /价格来源：Apple/);
        assert.match(sourceGroups[0], /页面发布日期：/);
        assert.match(sourceGroups[0], /查看发布日期记录/);
        assert.doesNotMatch(sourceGroups[1], /页面发布日期：/);
        assert.match(sourceGroups[1], /汇率来源：ExchangeRate-API/);
        assert.equal(await page.locator('#sourceLinks svg').count(), 0);
        assert.match(sourceText, /价格来源：Apple/);
        assert.match(sourceText, /页面发布日期/);
        const fxAttribution = page.locator('a[href="https://www.exchangerate-api.com/"]');
        assert.equal((await fxAttribution.textContent()).trim(), 'ExchangeRate-API');
        assert.equal(await fxAttribution.getAttribute('aria-label'), null);
        assert.equal(await page.getByRole('link', { name: 'ExchangeRate-API', exact: true }).count(), 1);
        const appleAttribution = page.locator('a[href="https://support.apple.com/en-us/108047"]');
        assert.equal(await appleAttribution.getAttribute('target'), '_blank');
        assert.equal(await appleAttribution.getAttribute('rel'), 'noopener noreferrer');
        assert.equal(await fxAttribution.getAttribute('target'), '_blank');
        assert.equal(await fxAttribution.getAttribute('rel'), 'noopener noreferrer');
        assert.match(sourceText, /汇率更新：/);
        const labelInNameFailures = await page.locator('#minimumSummary .minimum-card, .country-history-button, #publishedDateButton').evaluateAll((controls) => controls.flatMap((control) => {
          const normalize = (value) => value.replace(/\s+/g, ' ').trim();
          const visibleText = normalize(control.innerText);
          const accessibleName = normalize(control.getAttribute('aria-label') || visibleText);
          return accessibleName.includes(visibleText) ? [] : [{ visibleText, accessibleName }];
        }));
        assert.deepEqual(labelInNameFailures, [], `${viewport.name} interactive labels must contain their visible text in order`);
        const layout = await page.evaluate(() => ({
          documentWidth: document.documentElement.scrollWidth,
          viewportWidth: document.documentElement.clientWidth
        }));
        assert.ok(layout.documentWidth <= layout.viewportWidth + 1, `${viewport.name} page has unexpected body overflow`);
        if (process.env.SCREENSHOT_DIR) {
          await page.screenshot({ path: path.join(process.env.SCREENSHOT_DIR, `${viewport.name}.png`) });
        }

        const searchableCountry = expectedData.countries.find(({ nameZh, country }) => nameZh && nameZh !== country) ?? expectedData.countries[0];
        const firstCountry = searchableCountry.country;
        const firstTier = expectedData.tiers[0].id;
        const tierSortControl = viewport.width <= 1100
          ? page.locator(`#mobileTierControl button[data-tier="${firstTier}"]`)
          : page.locator(`button[data-sort-tier="${firstTier}"]`);
        await page.locator('#searchInput').fill(searchableCountry.nameZh || firstCountry);
        await page.waitForFunction(() => document.querySelectorAll('#priceRows tr[data-market-id]').length === 1);
        await page.locator('#searchInput').fill('不存在的国家或币种');
        await page.waitForFunction(() => document.querySelectorAll('#priceRows tr[data-market-id]').length === 0);
        const emptyResultCell = page.locator('#priceRows .empty-cell');
        assert.match(await emptyResultCell.textContent(), /没有符合当前条件的结果/);
        assert.equal(await emptyResultCell.isVisible(), true, `${viewport.name} empty-result message must remain visible`);
        await page.locator('#searchInput').fill('');
        await page.waitForFunction((count) => document.querySelectorAll('#priceRows tr[data-market-id]').length === count, expectedData.countries.length);
        await page.locator('#regionSelect').selectOption(searchableCountry.region);
        await page.locator('#searchInput').fill(searchableCountry.nameZh || firstCountry);
        await page.waitForFunction(() => document.querySelectorAll('#priceRows tr[data-market-id]').length === 1);
        await tierSortControl.click();
        assert.equal(await page.locator('#priceRows tr[data-market-id]').count(), 1, 'combined search, region, and tier sorting should retain the matching country');
        await page.locator('#searchInput').fill('');
        await page.locator('#regionSelect').selectOption('all');

        await page.locator('button[data-sort="country"]').click();
        assert.equal(await page.locator('button[data-sort="country"]').locator('xpath=ancestor::th').getAttribute('aria-sort'), 'ascending');
        await page.locator('button[data-sort="country"]').click();
        assert.equal(await page.locator('button[data-sort="country"]').locator('xpath=ancestor::th').getAttribute('aria-sort'), 'descending');

        await tierSortControl.click();
        assert.equal(
          await page.locator(`button[data-sort-tier="${firstTier}"]`).locator('xpath=ancestor::th').getAttribute('aria-sort'),
          'ascending'
        );

        const historySearch = historyCountry ?? firstCountry;
        const expectedRecord = historyRecordForCountry(expectedHistory, expectedData, historySearch);
        await page.locator('#searchInput').fill(historySearch);
        await page.waitForFunction(() => document.querySelectorAll('#priceRows tr[data-market-id]').length === 1);
        const historyRow = page.locator('#priceRows tr[data-market-id]').first();
        const historyButton = historyRow.locator('button.country-history-button');
        assert.equal(await historyRow.getAttribute('tabindex'), null, 'table rows should not masquerade as interactive controls');
        assert.equal(await historyButton.count(), 1, 'each country should expose a real history button');
        if (viewport.name === 'desktop') {
          await page.evaluate(() => {
            document.body.tabIndex = -1;
            document.body.focus();
            document.body.removeAttribute('tabindex');
          });
          if (BROWSER_UNDER_TEST === 'webkit') {
            await page.locator('.skip-link').focus();
          } else {
            await page.keyboard.press('Tab');
          }
          assert.equal(await page.locator('.skip-link').evaluate((element) => document.activeElement === element), true, 'skip link must be the first keyboard stop');
          await page.keyboard.press('Enter');
          assert.equal(await page.locator('#priceWorkspace').evaluate((element) => document.activeElement === element), true, 'skip link must move focus to the price workspace');
          await historyButton.focus();
          await page.keyboard.press('Enter');
        } else {
          await historyRow.locator('.price-cell').first().click();
        }
        await page.waitForFunction(() => document.querySelector('#historyDialog')?.open === true);
        if (expectedRecord) {
          await waitForAcceptedCountryHistory(page);
        }
        assert.equal(await page.locator('#historyDialog thead th').count(), 3, `${viewport.name} history table must use one selected-tier column`);
        assert.equal((await page.locator('#historyDialog .dialog-eyebrow').textContent()).trim(), '价格历史');
        assert.equal(await page.locator('#historyDialog .history-explanation').count(), 0);
        assert.equal((await page.locator('#historyEventCount').locator('xpath=preceding-sibling::*[1]').textContent()).trim(), '价格变更次数');
        const expectedDialogName = expectedData.countries.find(({ country }) => country === historySearch)?.nameZh || historySearch;
        assert.equal(await page.getByRole('dialog', { name: expectedDialogName }).count(), 1, 'history dialog must have an accessible name');
        assert.ok(await page.locator('#historyRows tr').count() > 0);
        assert.deepEqual(
          await page.locator('#historyDialog thead th').evaluateAll((headers) => headers.slice(0, 3).map((header) => getComputedStyle(header).textAlign)),
          ['left', 'left', 'right'],
          'history dates and currency labels must align left while comparable prices align right'
        );
        assert.deepEqual(
          await page.locator('#historyDialog thead th').evaluateAll((headers) => headers.map((header) => header.getAttribute('scope'))),
          ['col', 'col', 'col'],
          'all three history headers need column scope'
        );
        assert.equal(await page.locator('#historyTierControl button').count(), expectedData.tiers.length);
        assert.deepEqual(await page.locator('#historyTierControl button').allTextContents(), expectedData.tiers.map(({ label }) => label));
        if (viewport.width <= 1100) {
          const dialogTouchTargets = await page.locator('#closeHistory, #historyTierControl button').evaluateAll((targets) => targets.map((target) => ({
            width: target.getBoundingClientRect().width,
            height: target.getBoundingClientRect().height
          })));
          assert.ok(dialogTouchTargets.every(({ width, height }) => width >= 44 && height >= 44), `${viewport.name} history dialog controls must retain comfortable touch targets`);
        }
        const historyLayout = await page.locator('#historyDialog .history-table-scroll').evaluate((scroller) => ({
          clientWidth: scroller.clientWidth,
          scrollWidth: scroller.scrollWidth
        }));
        assert.ok(historyLayout.scrollWidth <= historyLayout.clientWidth + 1, `${viewport.name} history table must not require horizontal scrolling`);
        const tierLayout = await page.locator('#historyTierControl').evaluate((control) => ({
          declaredCount: control.style.getPropertyValue('--tier-count'),
          renderedColumns: getComputedStyle(control).gridTemplateColumns.trim().split(/\s+/).filter(Boolean).length
        }));
        assert.equal(tierLayout.declaredCount, String(expectedData.tiers.length));
        assert.equal(tierLayout.renderedColumns, expectedData.tiers.length);
        const expectedCountry = expectedData.countries.find(({ country }) => country === historySearch);
        for (const tier of expectedData.tiers) {
          await page.locator(`#historyTierControl button[data-tier="${tier.id}"]`).click();
          assert.deepEqual(
            await page.locator('#historyDialog thead th').allTextContents(),
            ['记录日期', '币种', tier.label],
            `${viewport.name} history header must identify only the selected tier`
          );
          if (expectedCountry) {
            assert.match(await page.locator('#historyLocalPrice').textContent(), new RegExp(expectedCountry.plans[tier.id].formattedPrice.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
            assert.match(await page.locator('#historyCnyPrice').textContent(), new RegExp(uiNumberFormatter.format(expectedCountry.plans[tier.id].cnyPrice).replace('.', '\\.')));
          }
          if (expectedRecord) {
            const expectedRows = [...compactExpectedSeries(expectedRecord.events, tier.id)].reverse().map((event) => [
              formatUiDate(event.observedAt),
              event.currency,
              uiNumberFormatter.format(event.plans[tier.id])
            ]);
            assert.deepEqual(
              await page.locator('#historyRows tr').evaluateAll((rows) => rows.map((row) => (
                [...row.cells].map((cell) => cell.textContent.trim())
              ))),
              expectedRows,
              `${viewport.name} history rows must project only ${tier.id}`
            );
            assert.equal(await page.locator('#historyEventCount').textContent(), `${Math.max(0, compactExpectedSeries(expectedRecord.events, tier.id).length - 1)} 次`);
          }
          const expectedHistoryRowCount = expectedRecord
            ? compactExpectedSeries(expectedRecord.events, tier.id).length
            : 1;
          assert.equal(await page.locator('#historyRows tr td').count(), expectedHistoryRowCount * 3, `${viewport.name} history rows must contain exactly three cells`);
        }
        assert.equal(await page.locator('#historyDialog canvas').count(), 0, `${viewport.name} history dialog must not contain a chart canvas`);
        if (viewport.name === 'desktop') await page.keyboard.press('Escape');
        else await page.locator('#closeHistory').click();
        await page.waitForFunction(() => document.querySelector('#historyDialog')?.open === false);
        await page.waitForFunction(() => document.activeElement?.classList?.contains('country-history-button'));
        assert.equal(await historyButton.evaluate((element) => document.activeElement === element), true, 'closing history must restore the real history button focus');

        const publishedDateAffordance = await page.locator('#publishedDateButton').evaluate((button) => ({
          cursor: getComputedStyle(button).cursor,
          iconCount: button.querySelectorAll('svg').length
        }));
        assert.equal(publishedDateAffordance.cursor, 'pointer');
        assert.equal(publishedDateAffordance.iconCount, 0, 'publication-date control should remain a text action');

        await page.locator('#publishedDateButton').focus();
        await page.locator('#publishedDateButton').click();
        await page.waitForFunction(() => document.querySelector('#publishedDateDialog')?.open === true);
        assert.equal(await page.getByRole('dialog', { name: 'Apple 页面发布日期记录' }).count(), 1, 'publication-date dialog must have an accessible name');
        assert.equal(await page.locator('#publishedDateDialog .dialog-eyebrow').count(), 0);
        assert.equal(await page.locator('#publishedDateDialog').getByText('数据来源', { exact: true }).count(), 0);
        if (viewport.width <= 1100) {
          const closePublishedDateBox = await page.locator('#closePublishedDate').boundingBox();
          assert.ok(closePublishedDateBox && closePublishedDateBox.width >= 44 && closePublishedDateBox.height >= 44, `${viewport.name} publication dialog close control must retain a comfortable touch target`);
        }
        const visiblePublishedDates = visiblePublicationEntries(expectedHistory.sourcePublishedDates);
        assert.equal(await page.locator('#publishedDateRows tr').count(), visiblePublishedDates.length);
        assert.equal(
          (await page.locator('#publishedDateRows tr').first().locator('td').first().textContent()).trim(),
          formatUiDate(visiblePublishedDates.at(-1).publishedDate)
        );
        assert.equal((await page.locator('#applePublishedDate').textContent()).trim(), formatUiDate(visiblePublishedDates.at(-1).publishedDate));
        assert.equal(await page.locator('#publishedDateRows tr').filter({ hasText: formatUiDate('2026-09-16') }).count(), 0);
        const septemberRenameRow = page.locator('#publishedDateRows tr').filter({ hasText: formatUiDate('2026-09-15') });
        assert.equal(await septemberRenameRow.count(), 1, 'the September publication evidence row must remain available');
        const septemberChangeText = await septemberRenameRow.locator('td').nth(1).innerText();
        assert.match(septemberChangeText, /地区名称变化：/);
        assert.match(septemberChangeText, /科特迪瓦（Ivory Coast → Cote D'Ivoire）/);
        assert.match(septemberChangeText, /所属分区变化：/);
        assert.match(septemberChangeText, /巴基斯坦/);
        const removedCountryGroup = septemberChangeText.split('\n').find((line) => line.startsWith('移除地区：')) ?? '';
        assert.equal(removedCountryGroup.includes('科特迪瓦'), false);
        await page.keyboard.press('Escape');
        await page.waitForFunction(() => document.querySelector('#publishedDateDialog')?.open === false);
        await page.waitForFunction(() => document.activeElement?.id === 'publishedDateButton');

        assert.deepEqual(errors, []);
      } finally {
        releasePriceRequest?.();
        await page.close();
      }
    }
  } finally {
    await browser.close();
    await new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  }
});

test('keeps the simplified price table hierarchy and affordances consistent', { timeout: 30_000 }, async (context) => {
  const browserConfig = await resolveBrowser(context, 'the simplified price-table presentation test');
  if (!browserConfig) return;
  const data = await readFixture('prices.json');
  const server = await startServer();
  const { port } = server.address();
  const browser = await browserConfig.browserType.launch(browserConfig.launchOptions);
  const page = await browser.newPage({ viewport: { width: 1365, height: 900 } });
  await page.route('https://**/*', (route) => route.abort());
  try {
    await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction((count) => document.querySelectorAll('#priceRows tr[data-market-id]').length === count, data.countries.length);
    assert.equal(await page.locator('.price-table caption').count(), 0);
    assert.equal(await page.locator('#resultSummary').textContent(), `${data.countries.length} 个地区 · 200 GB 从低到高`);
    assert.equal(await page.locator('#rankHeaderLabel > [aria-hidden="true"]').textContent(), '排名');
    assert.equal(await page.locator('#rankHeaderLabel .visually-hidden').textContent(), '全球参考排名');

    for (const tier of data.tiers) {
      const button = page.locator(`button[data-sort-tier="${tier.id}"]`);
      await button.click();
      const coverage = await button.evaluate((element) => {
        const buttonRect = element.getBoundingClientRect();
        const headerRect = element.closest('th').getBoundingClientRect();
        return {
          left: Math.abs(buttonRect.left - headerRect.left),
          right: Math.abs(buttonRect.right - headerRect.right),
          top: Math.abs(buttonRect.top - headerRect.top),
          bottom: Math.abs(buttonRect.bottom - headerRect.bottom),
          ariaSort: element.closest('th').getAttribute('aria-sort')
        };
      });
      assert.ok(Math.max(coverage.left, coverage.right, coverage.top, coverage.bottom) <= 1, `${tier.id} sort control must cover its header cell`);
      assert.equal(coverage.ariaSort, 'ascending');
    }

    await page.locator('button[data-sort="country"]').click();
    assert.equal(await page.locator('#rankHeaderLabel > [aria-hidden="true"]').textContent(), '序号');
    assert.equal(await page.locator('#rankHeaderLabel .visually-hidden').textContent(), '当前列表序号');

    const historyButton = page.locator('.country-history-button').first();
    assert.equal((await historyButton.locator('.history-affordance').textContent()).trim(), '›');
    assert.doesNotMatch((await historyButton.locator(':scope > span:not(.visually-hidden)').allInnerTexts()).join(' '), /历史/);
    assert.match(await historyButton.getAttribute('aria-label') ?? await historyButton.textContent(), /查看价格历史/);
    await historyButton.click();
    assert.equal(await page.locator('#historyDialog').evaluate((dialog) => dialog.open), true);
    await page.locator('#closeHistory').click();

    assert.equal(await page.locator('.source-heading').count(), 0);
    assert.equal(await page.locator('#sourceLinks svg').count(), 0);
    assert.equal(
      (await page.locator('.data-disclaimer > p').first().textContent()).trim(),
      '价格来自 Apple 官方支持页，人民币金额按参考汇率换算，仅用于比较。实际费用可能受税费、账号地区等因素影响，请以 Apple 实际结算为准。'
    );
    assert.equal(await page.locator('.workspace .data-disclaimer > p').count(), 1);
    assert.doesNotMatch(await page.locator('#sourceLinks').innerText(), /保加利亚|欧元切换/);
    const notes = page.locator('#historyDialog [data-history-market-note]:visible');
    for (const [id, description, source] of [
      ['bg', /2026 年 1 月 1 日.*欧元计费/, 'https://www.apple.com/legal/currency/Bulgaria-Euro-Adoption.pdf#page=1'],
      ['kr', /2024 年 8 月 21 日.*新订阅.*原订阅价格/, 'https://support.apple.com/zh-cn/108047'],
    ]) {
      await page.locator(`tr[data-market-id="${id}"] .country-history-button`).click();
      await notes.waitFor({ state: 'visible' });
      assert.equal(await notes.count(), 1);
      assert.equal(await notes.getAttribute('data-history-market-note'), id);
      assert.match(await notes.textContent(), description);
      assert.equal(await notes.locator('a').getAttribute('href'), source);
      await page.locator('#closeHistory').click();
    }
    await page.locator('tr[data-market-id]:not([data-market-id="bg"]):not([data-market-id="kr"]) .country-history-button').first().click();
    assert.equal(await notes.count(), 0);
    await page.locator('#closeHistory').click();
  } finally {
    await page.close();
    await browser.close();
    await new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  }
});

test('shows only real selected-tier price changes and labels Apple publication price changes accurately', { timeout: 30_000 }, async (context) => {
  const browserConfig = await resolveBrowser(context, 'the Indonesia price-history projection regression');
  if (!browserConfig) return;
  const expectedData = await readFixture('prices.json');
  const expectedHistory = await readFixture('history.json');
  const indonesia = expectedData.countries.find(({ country }) => country === 'Indonesia');
  const record = historyRecordForCountry(expectedHistory, expectedData, 'Indonesia');
  assert.ok(indonesia && record, 'Indonesia regression fixture must exist');

  const server = await startServer();
  const { port } = server.address();
  const browser = await browserConfig.browserType.launch(browserConfig.launchOptions);
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await page.route('https://**/*', (route) => {
    if (route.request().url().startsWith('https://www.googletagmanager.com/')) {
      return route.fulfill({ status: 200, contentType: 'text/javascript', body: '' });
    }
    return route.abort();
  });
  try {
    await page.goto(`http://127.0.0.1:${port}/?tier=50GB`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction((count) => document.querySelectorAll('#priceRows tr[data-market-id]').length === count, expectedData.countries.length);
    await page.locator('#searchInput').fill('印度尼西亚');
    const historyButton = page.locator('#priceRows tr[data-market-id="id"] .country-history-button');
    await historyButton.click();
    await page.waitForFunction(() => document.querySelector('#historyDialog')?.open === true);
    await waitForAcceptedCountryHistory(page);

    await page.locator('#historyTierControl button[data-tier="50GB"]').click();
    assert.equal(await page.locator('#historyEventCount').textContent(), '0 次');
    assert.deepEqual(
      await page.locator('#historyRows tr').evaluateAll((rows) => rows.map((row) => [...row.cells].map((cell) => cell.textContent.trim()))),
      [[formatUiDate('2024-12-05'), 'IDR', '15,000']],
      'unchanged 50GB must not acquire a fake 2026-07-17 history row'
    );

    await page.locator('#historyTierControl button[data-tier="200GB"]').click();
    assert.equal(await page.locator('#historyEventCount').textContent(), '1 次');
    assert.deepEqual(
      await page.locator('#historyRows tr').evaluateAll((rows) => rows.map((row) => [...row.cells].map((cell) => cell.textContent.trim()))),
      [
        [formatUiDate('2026-07-17'), 'IDR', '59,000'],
        [formatUiDate('2024-12-05'), 'IDR', '49,000']
      ],
      'Indonesia 200GB must show the real 49,000 -> 59,000 price change'
    );

    await page.locator('#closeHistory').click();
    await page.locator('#publishedDateButton').click();
    await page.waitForFunction(() => document.querySelector('#publishedDateDialog')?.open === true);
    const julyRow = page.locator('#publishedDateRows tr').filter({ hasText: formatUiDate('2026-07-17') });
    assert.equal(await julyRow.count(), 1);
    const julyText = await julyRow.locator('td').nth(1).innerText();
    assert.match(julyText, /价格变化：/);
    assert.doesNotMatch(julyText, /地区内容变化：/);
    assert.match(julyText, /印度尼西亚/);
    assert.match(julyText, /200 GB 49,000 IDR→59,000 IDR/);
  } finally {
    await page.close();
    await browser.close();
    await new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  }
});

test('excludes history events from before a tier was introduced', { timeout: 30_000 }, async (context) => {
  const browserConfig = await resolveBrowser(context, 'the tier introduction history regression test');
  if (!browserConfig) return;

  const expectedData = await readFixture('prices.json');
  const history = await readFixture('history.json');
  const countryName = '\u0054\u00fcrkiye';
  const tierId = '200GB';
  const patchedHistory = structuredClone(history);
  const targetRecord = historyRecordForCountry(patchedHistory, expectedData, countryName);
  assert.ok(targetRecord?.events.length >= 3, 'the regression fixture needs multiple history events');
  delete targetRecord.events[0].plans[tierId];
  const expectedSeries = compactExpectedSeries(targetRecord.events, tierId);
  assert.equal(expectedSeries.length, 2, 'the fixture should produce two comparable tier events');

  const server = await startServer();
  const { port } = server.address();
  const browser = await browserConfig.browserType.launch(browserConfig.launchOptions);
  const page = await browser.newPage({ viewport: { width: 1365, height: 900 } });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  await page.route('https://**/*', (route) => {
    if (route.request().url().startsWith('https://www.googletagmanager.com/')) {
      return route.fulfill({ status: 200, contentType: 'text/javascript', body: '' });
    }
    return route.abort();
  });
  await page.route('**/data/history.json*', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify(patchedHistory)
  }));

  try {
    await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction((count) => document.querySelectorAll('#priceRows tr[data-market-id]').length === count, expectedData.countries.length);
    await page.locator('#searchInput').fill(countryName);
    const historyButton = page.locator('#priceRows tr[data-market-id]').first().locator('button.country-history-button');
    await historyButton.click();
    await page.waitForFunction(() => document.querySelector('#historyDialog')?.open === true);
    await page.locator(`#historyTierControl button[data-tier="${tierId}"]`).click();
    assert.equal(await page.locator('#historyEventCount').textContent(), `${expectedSeries.length - 1} 次`);
    assert.equal(await page.locator('#historyDialog canvas').count(), 0);

    const oldEventDate = formatUiDate(targetRecord.events[0].observedAt);
    const renderedDates = await page.locator('#historyRows tr').evaluateAll((rows) => rows.map((row) => row.cells[0]?.textContent.trim()));
    assert.equal(renderedDates.includes(oldEventDate), false, 'pre-introduction observations must not appear as fake price-history rows');
    assert.equal(await page.locator('#historyRows tr').count(), expectedSeries.length);
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
    await browser.close();
  }
});

test('adapts table and history controls to a different tier count', { timeout: 30_000 }, async (context) => {
  const browserConfig = await resolveBrowser(context, 'the dynamic-tier UI test');
  if (!browserConfig) return;
  const expectedData = await readFixture('prices.json');
  const expectedHistory = await readFixture('history.json');
  const threeTierData = structuredClone(expectedData);
  threeTierData.tiers = threeTierData.tiers.slice(0, 3);
  const retainedTierIds = new Set(threeTierData.tiers.map(({ id }) => id));
  for (const country of threeTierData.countries) {
    country.plans = Object.fromEntries(
      Object.entries(country.plans).filter(([tierId]) => retainedTierIds.has(tierId))
    );
  }
  threeTierData.run.pricePoints = threeTierData.countries.length * threeTierData.tiers.length;
  const threeTierHistory = structuredClone(expectedHistory);
  for (const record of Object.values(historyRecords(threeTierHistory))) {
    for (const event of record.events) {
      event.plans = Object.fromEntries(
        Object.entries(event.plans).filter(([tierId]) => retainedTierIds.has(tierId))
      );
    }
  }
  const server = await startServer();
  const { port } = server.address();
  const browser = await browserConfig.browserType.launch(browserConfig.launchOptions);
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    await page.route('https://**/*', (route) => route.abort());
    await installEmbeddedPriceFixture(page, (route) => route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(threeTierData)
    }));
    await page.route('**/data/history.json*', (route) => route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(threeTierHistory)
    }));
    await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => document.querySelector('#loadStatus')?.hidden === true);
    assert.equal(await page.locator('th[data-tier-header]').count(), 3);
    await page.locator('button.country-history-button').first().click();
    await page.waitForFunction(() => document.querySelector('#historyDialog')?.open === true);
    const layout = await page.locator('#historyTierControl').evaluate((control) => ({
      buttons: control.querySelectorAll('button').length,
      declaredCount: control.style.getPropertyValue('--tier-count'),
      renderedColumns: getComputedStyle(control).gridTemplateColumns.trim().split(/\s+/).filter(Boolean).length
    }));
    assert.deepEqual(layout, { buttons: 3, declaredCount: '3', renderedColumns: 3 });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1));
    await page.close();
  } finally {
    await browser.close();
    await new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  }
});

test('renders every rank-one market without inventing a single winner', { timeout: 30_000 }, async (context) => {
  const browserConfig = await resolveBrowser(context, 'the tied reference-minimum UI test');
  if (!browserConfig) return;
  const data = await readFixture('prices.json');
  const tier = data.tiers[0];
  const winners = [...data.countries]
    .sort((first, second) => first.marketId.localeCompare(second.marketId, 'en'))
    .slice(0, 4);
  for (const country of winners) country.plans[tier.id].cnyPrice = 1;
  rerankPriceFixture(data);
  const server = await startServer();
  const { port } = server.address();
  const browser = await browserConfig.browserType.launch(browserConfig.launchOptions);
  const page = await browser.newPage({ viewport: { width: 1365, height: 900 } });
  await page.route('https://**/*', (route) => route.abort());
  await installEmbeddedPriceFixture(page, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify(data)
  }));
  try {
    await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction((count) => document.querySelectorAll('#priceRows tr[data-market-id]').length === count, data.countries.length);
    const expectedNames = winners.slice(0, 3).map((country) => country.nameZh || country.country).join('、');
    const card = page.locator(`#minimumSummary button[data-tier="${tier.id}"]`);
    assert.match(await card.locator('.minimum-country').textContent(), new RegExp(`^${expectedNames}等 4 个地区$`));
    assert.equal(await page.locator(`.price-cell[data-tier="${tier.id}"].is-minimum`).count(), 4);
  } finally {
    await page.close();
    await browser.close();
  }
});

// Malformed/missing embedded snapshots and whole-page recovery are covered below.

test('unknown history is not zero changes and recovers to accepted records', { timeout: 45000 }, async (context) => {
  const config = await resolveBrowser(context, 'the unknown-history recovery test');
  if (!config) return;
  const data = await readFixture('prices.json');
  const history = await readFixture('history.json');
  const country = data.countries.find((item) => compactExpectedSeries(historyRecords(history)[item.marketId].events, '200GB').length > 1);
  assert.ok(country, 'fixture needs a market with a real price change');
  const server = await startServer();
  const browser = await config.browserType.launch(config.launchOptions);
  try {
    for (const width of [390, 1280]) {
      const page = await browser.newPage({ viewport: { width, height: 844 } });
      let releasePending;
      let pendingSeen;
      const seen = new Promise((resolve) => { pendingSeen = resolve; });
      const gate = new Promise((resolve) => { releasePending = resolve; });
      let recover = false;
      await page.route('https://**/*', (route) => route.abort());
      await page.route('**/data/history.json*', async (route) => {
        if (recover) return route.fulfill({ json: history });
        pendingSeen();
        await gate;
        return route.fulfill({ status: 503, contentType: 'application/json', body: '{}' });
      });
      try {
        await page.goto(`http://127.0.0.1:${server.address().port}/`, { waitUntil: 'domcontentloaded' });
        await waitForSnapshot(page);
        const button = page.locator(`tr[data-market-id="${country.marketId}"] .country-history-button`);
        await button.click();
        await seen;
        assert.equal(await page.locator('#historyEventCount').textContent(), '—');
        assert.match(await page.locator('#historyRows').textContent(), /当前快照/);
        releasePending();
        await page.waitForFunction(() => document.querySelector('#historySubtitle').textContent.includes('历史暂无法读取'));
        assert.equal(await page.locator('#historyEventCount').textContent(), '—');
        assert.match(await page.locator('#historyRows').textContent(), /当前快照/);
        assert.ok((await page.locator('#historyLocalPrice').textContent()).includes(country.plans['200GB'].formattedPrice));
        await page.locator('#closeHistory').click();
        recover = true;
        await button.click();
        await page.waitForFunction(() => document.querySelector('#historySubtitle').textContent.includes('记录自'));
        const expectedCount = compactExpectedSeries(historyRecords(history)[country.marketId].events, '200GB').length - 1;
        assert.equal(await page.locator('#historyEventCount').textContent(), `${expectedCount} 次`);
        assert.doesNotMatch(await page.locator('#historyRows').textContent(), /当前快照/);
        await page.locator('#closeHistory').click();
      } finally {
        releasePending();
        await page.close();
      }
    }
  } finally {
    await browser.close();
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});

test('keeps current prices usable when optional history data is unavailable or malformed', { timeout: 30_000 }, async (context) => {
  const browserConfig = await resolveBrowser(context, 'the history fallback test');
  if (!browserConfig) return;
  const expectedData = await readFixture('prices.json');
  const validHistory = await readFixture('history.json');
  const expectedFrontendPublishedDate = formatUiDate(
    visiblePublicationEntries(validHistory.sourcePublishedDates).at(-1).publishedDate
  );
  const staleHistory = structuredClone(validHistory);
  staleHistory.sourcePublishedDates = staleHistory.sourcePublishedDates.slice(0, 1);
  const reversedHistory = structuredClone(validHistory);
  const reversibleRecord = Object.values(historyRecords(reversedHistory)).find((record) => record.events.length > 1);
  reversibleRecord.events.reverse();
  const server = await startServer();
  const { port } = server.address();
  const browser = await browserConfig.browserType.launch(browserConfig.launchOptions);
  try {
    const scenarios = [
      { status: 503, body: '{"error":"history temporarily unavailable"}', unavailable: true },
      {
        status: 200,
        body: JSON.stringify({
          schemaVersion: 2,
          countries: {},
          sourcePublishedDates: [{
            publishedDate: 'July 17, 2026',
            observedAt: '2026-08-01',
            kind: 'change',
            changes: { addedCountries: 'not-an-array' }
          }]
        }),
        unavailable: true
      },
      {
        status: 200,
        body: JSON.stringify(staleHistory)
      },
      {
        status: 200,
        body: JSON.stringify(reversedHistory),
        unavailable: true
      }
    ];
    for (const scenario of scenarios) {
      const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
      await page.route('https://**/*', (route) => route.abort());
      await page.route('**/data/history.json*', (route) => route.fulfill({
        status: scenario.status,
        contentType: 'application/json',
        body: scenario.body
      }));
      try {
        await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'domcontentloaded' });
        await page.waitForFunction((count) => document.querySelectorAll('#priceRows tr[data-market-id]').length === count, expectedData.countries.length);
        assert.equal(await page.locator('#loadStatus').isVisible(), false);
        assert.equal(await page.locator('#marketCount').textContent(), `${expectedData.countries.length} 个地区`);
        assert.equal(await page.locator('#publishedDateButton').isVisible(), true);
        assert.equal(
          await page.locator('#applePublishedDate').textContent(),
          expectedFrontendPublishedDate,
          'raw date-only observations must not leak into the frontend when history is unavailable or stale'
        );
        if (scenario.unavailable) {
          await page.locator('#priceRows tr[data-market-id]').first().click();
          await page.waitForFunction(() => document.querySelector('#historySubtitle')?.textContent.includes('历史暂无法读取'));
          assert.equal(await page.locator('#historyEventCount').textContent(), '—', 'unavailable history must not claim zero changes');
          assert.match(await page.locator('#historyRows').textContent(), /当前快照/, 'fallback prices must be explicitly identified as the current snapshot');
          await page.locator('#closeHistory').click();
          await page.locator('#publishedDateButton').click();
          await page.waitForFunction(() => document.querySelector('#publishedDateRows')?.textContent.includes('暂时无法读取发布日期记录'));
          await page.locator('#closePublishedDate').click();
        }
      } finally {
        await page.close();
      }
    }
  } finally {
    await browser.close();
    await new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  }
});


test('rejects damaged embedded snapshots without a network fallback and recovers by reloading', { timeout: 90000 }, async context => {
  const config = await resolveBrowser(context, 'embedded corruption matrix');
  if (!config) return;
  const data = await readFixture('prices.json');
  const shell = await readFile(path.join(PROJECT_DIR, 'index.html'), 'utf8');
  const corruptions = [
    ['missing snapshot', html => html.replace(/<script\b[^>]*\bid="icloud-price-data"[^>]*>[\s\S]*?<\/script>/, '')],
    ['duplicate snapshot', html => html.replace(/(<script\b[^>]*\bid="icloud-price-data"[^>]*>[\s\S]*?<\/script>)/, '$1$1')],
    ['wrong snapshot type', html => html.replace('id="icloud-price-data" type="application/json"', 'id="icloud-price-data" type="text/plain"')],
    ['oversized snapshot', html => html.replace(/(<script\b[^>]*\bid="icloud-price-data"[^>]*>)[\s\S]*?(<\/script>)/, (_, open, close) => open + ' '.repeat(1024 * 1024 + 1) + close)],
    ['malformed JSON', html => html.replace(/(<script\b[^>]*\bid="icloud-price-data"[^>]*>)[\s\S]*?(<\/script>)/, '$1{$2')],
    ...[
      ['wrong envelope version', envelope => { envelope.schemaVersion = 99; }],
      ['unexpected envelope field', envelope => { envelope.unexpected = true; }],
      ['invalid projected publication date', envelope => { envelope.publishedDate = 'February 30, 2026'; }],
      ['duplicate country', envelope => { envelope.prices.countries.push(structuredClone(envelope.prices.countries[0])); }],
      ['missing derived CNY price', envelope => { delete envelope.prices.countries[0].plans[data.tiers[0].id].cnyPrice; }],
      ['forbidden raw FX rates', envelope => { envelope.prices.fx.rates = { USD: 1, CNY: 7 }; }],
      ['invalid generated timestamp', envelope => { envelope.prices.generatedAt = '2026-02-30T00:00:00.000Z'; }],
      ['invalid FX timestamp', envelope => { envelope.prices.fx.fetchedAt = '2026-02-30'; }],
      ['FX timestamp after package generation', envelope => {
        envelope.prices.fx.fetchedAt = new Date(Date.parse(envelope.prices.generatedAt) + 6 * 60000).toISOString();
      }],
      ['invalid Apple publication date', envelope => { envelope.prices.source.publishedDate = 'February 30, 2026'; }],
      ['missing region', envelope => { envelope.prices.countries[0].region = ''; }],
      ['unknown region', envelope => { envelope.prices.countries[0].region = 'Unknown Region'; }],
      ['empty formatted price', envelope => { envelope.prices.countries[0].plans[data.tiers[0].id].formattedPrice = '   '; }],
      ['meta snapshot mismatch', envelope => {
        setPayloadGeneratedAt(envelope.prices, new Date(Date.parse(data.generatedAt) + 60000).toISOString());
      }]
    ].map(([label, mutate]) => [label, html => {
      const envelope = JSON.parse(html.match(/<script\b[^>]*\bid="icloud-price-data"[^>]*>([\s\S]*?)<\/script>/)[1]);
      mutate(envelope);
      return replaceEmbeddedEnvelope(html, envelope);
    }])
  ];
  for (const [label, corrupt] of corruptions) {
    const session = await snapshotSession(context, label);
    if (!session) return;
    const { page, browser, url, mainRequests, errors } = session;
    let documents = 0;
    await page.route(target => target.pathname === '/', route => route.fulfill({
      contentType: 'text/html', body: ++documents === 1 ? corrupt(shell) : shell
    }));
    try {
      await page.goto(url, { waitUntil: 'domcontentloaded' });
      await page.waitForFunction(() => document.querySelector('#retryButton')?.hidden === false);
      assert.equal(await page.locator('.workspace').getAttribute('aria-busy'), 'false', label);
      assert.equal(await page.locator('#priceRows tr[data-market-id]').count(), data.countries.length, label);
      assert.equal(await page.locator('.minimum-card').count(), data.tiers.length, label);
      for (const selector of ['#searchInput', '#regionSelect', 'button[data-sort]', 'button[data-sort-tier]', '.minimum-card', '.country-history-button', '#publishedDateButton']) {
        assert.equal(await page.locator(selector).first().isEnabled(), false, label + ': ' + selector);
      }
      await reviewAssertAllStaticTiers(page, data);
      assert.match(await page.locator('#retryButton').textContent(), /刷新/);
      const navigation = page.waitForNavigation({ waitUntil: 'domcontentloaded' });
      await page.locator('#retryButton').click();
      await navigation;
      await waitForSnapshot(page);
      assert.equal(documents, 2, label + ': recovery must load a new document');
      assert.equal(await page.locator('#mobileTierControl button').count(), data.tiers.length);
      assert.equal(await page.locator('#priceRows tr[data-market-id]').count(), data.countries.length);
      assert.equal(await page.locator('#regionSelect').isEnabled(), true);
      assert.equal(await page.locator('#publishedDateButton').isEnabled(), true);
      assert.deepEqual(mainRequests, [], label + ': no hidden prices.json recovery');
      assert.deepEqual(errors, [], label);
    } finally { await browser.close(); }
  }
});

test('keeps old and retained-FX snapshots usable and falls back from an invalid tier query', { timeout: 30_000 }, async (context) => {
  const browserConfig = await resolveBrowser(context, 'the stale-data UI test');
  if (!browserConfig) return;
  const validData = await readFixture('prices.json');
  const referenceNow = Date.parse(validData.generatedAt) + (373 * 24 * 60 * 60 * 1_000);
  const scenarios = [
    {
      label: 'old snapshot',
      mutate: (data) => {
        setPayloadGeneratedAt(data, new Date(referenceNow - (48 * 60 * 60 * 1_000)).toISOString());
        data.fx.fetchedAt = data.generatedAt;
        data.fx.stale = false;
      },
      expected: /更新于/,
      minimumDegraded: false
    },
    {
      label: 'snapshot four minutes later than device clock',
      mutate: (data) => {
        setPayloadGeneratedAt(data, new Date(referenceNow + (4 * 60 * 1_000)).toISOString());
        data.fx.fetchedAt = data.generatedAt;
        data.fx.stale = false;
      },
      expected: /更新于/,
      expectedStale: false
    },
    {
      label: 'snapshot one year later than device clock',
      mutate: (data) => {
        setPayloadGeneratedAt(data, new Date(referenceNow + (365 * 24 * 60 * 60 * 1_000)).toISOString());
        data.fx.fetchedAt = data.generatedAt;
        data.fx.stale = false;
      },
      expected: /更新于/,
      expectedStale: false
    },
    {
      label: 'one year old snapshot',
      mutate: (data) => {
        setPayloadGeneratedAt(data, new Date(referenceNow - (365 * 24 * 60 * 60 * 1_000)).toISOString());
        data.fx.fetchedAt = data.generatedAt;
        data.fx.stale = false;
      },
      expected: /更新于/,
      minimumDegraded: false
    },
    {
      label: 'fallback rates',
      mutate: (data) => {
        setPayloadGeneratedAt(data, new Date(referenceNow).toISOString());
        data.fx.fetchedAt = data.generatedAt;
        data.fx.stale = true;
        data.fx.fallbackReason = 'request-failed';
        delete data.fx.comparisonFingerprint;
      },
      expected: /更新于/,
      minimumDegraded: false
    },
    {
      label: 'old snapshot with fallback rates',
      mutate: (data) => {
        setPayloadGeneratedAt(data, new Date(referenceNow - (48 * 60 * 60 * 1_000)).toISOString());
        data.fx.fetchedAt = data.generatedAt;
        data.fx.stale = true;
        data.fx.fallbackReason = 'request-failed';
        delete data.fx.comparisonFingerprint;
      },
      expected: /更新于/,
      minimumDegraded: false
    }
  ];
  const server = await startServer();
  const { port } = server.address();
  const browser = await browserConfig.browserType.launch(browserConfig.launchOptions);
  try {
    for (const { label, mutate, expected, expectedPublishedDate, minimumDegraded = false, expectedStale = false } of scenarios) {
      const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
      await page.addInitScript((nowMs) => { Date.now = () => nowMs; }, referenceNow);
      const payload = structuredClone(validData);
      mutate(payload);
      const shell = await readFile(path.join(PROJECT_DIR, 'index.html'), 'utf8');
      const html = replaceStaticFragments(shell, renderStaticFragments(payload));
      await page.route(`http://127.0.0.1:${port}/?tier=not-a-real-tier`, (route) => route.fulfill({ status: 200, contentType: 'text/html', body: html }));
      await page.route('https://**/*', (route) => route.abort());
      await installEmbeddedPriceFixture(page, (route) => route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(payload)
      }));
      try {
        await page.goto(`http://127.0.0.1:${port}/?tier=not-a-real-tier`, { waitUntil: 'domcontentloaded' });
        await page.waitForFunction((count) => document.querySelectorAll('#priceRows tr[data-market-id]').length === count, validData.countries.length);
        await page.waitForFunction(() => !document.querySelector('#minimumHistoryButton').disabled);
        assert.match(await page.locator('#updatedAt').textContent(), expected, label);
        assert.equal((await page.locator('#updatedAt').textContent()).includes('沿用上次汇率'), payload.fx.stale, label);
        if (expectedPublishedDate) {
          assert.equal(await page.locator('#applePublishedDate').textContent(), expectedPublishedDate, label);
        }
        assert.equal(await page.locator('.data-status').evaluate((element) => element.classList.contains('is-stale')), expectedStale, label);
        assert.equal(await page.locator('.minimum-badge').count(), minimumDegraded ? 0 : validData.tiers.length, label);
        assert.equal(await page.locator('.rank-top').count(), minimumDegraded ? 0 : 3, label);
        if (minimumDegraded) {
          assert.match(
            await page.locator('#minimumSummary').textContent(),
            label.includes('snapshot') || label.includes('historical')
              ? /价格暂未更新/
              : /参考汇率暂未更新.*最近一次可用汇率/,
            label
          );
        }
        const statusLayout = await page.evaluate(() => {
          const rect = document.querySelector('.data-status').getBoundingClientRect();
          return {
            right: rect.right,
            viewportWidth: document.documentElement.clientWidth,
            documentWidth: document.documentElement.scrollWidth
          };
        });
        assert.ok(statusLayout.right <= statusLayout.viewportWidth + 1, `${label} status text must stay inside the viewport`);
        assert.ok(statusLayout.documentWidth <= statusLayout.viewportWidth + 1, `${label} must not create page-level horizontal overflow`);
        assert.equal(await page.locator('button[data-sort-tier="200GB"]').locator('xpath=ancestor::th').getAttribute('aria-sort'), 'ascending');
        assert.match(await page.locator('#resultSummary').textContent(), /200 GB/);
        if (process.env.SCREENSHOT_DIR && label === 'old snapshot with fallback rates') {
          await page.screenshot({ path: path.join(process.env.SCREENSHOT_DIR, 'stale-combined.png') });
        }
      } finally {
        await page.close();
      }
    }
  } finally {
    await browser.close();
    await new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  }
});


test('device clock offsets and rollback preserve the embedded snapshot and accepted history without requests', { timeout: 60000 }, async context => {
  for (const initialOffsetHours of [-3650 * 24, 3650 * 24]) {
    const session = await snapshotSession(context, 'device-clock independent snapshot',
      { width: 1024, initialDeviceOffsetMs: initialOffsetHours * 3600000 });
    if (!session) return;
    const { page, browser, data, url, mainRequests, errors } = session;
    const rankingCountry = data.countries.find(country => Object.values(country.plans).some(plan => plan.cnyRank === 1));
    const generatedAt = Date.parse(data.generatedAt);
    let historyCalls = 0;
    await page.route('**/data/history.json*', route => { historyCalls++; return route.continue(); });
    try {
      await page.goto(url, { waitUntil: 'domcontentloaded' });
      assert.equal(await page.evaluate(() => Date.now()), generatedAt + initialOffsetHours * 3600000,
        'the initial device clock offset is installed before the module');
      await waitForSnapshot(page);
      await page.locator('#searchInput').fill(rankingCountry.country);
      await page.locator('#regionSelect').selectOption(rankingCountry.region);
      await page.locator('.country-history-button').first().click();
      await waitForAcceptedCountryHistory(page);
      const dates = await page.locator('#updatedAt, #fxStatus, #applePublishedDate').allTextContents();
      const rows = await page.locator('#priceRows').textContent();
      const historyRows = await page.locator('#historyRows').textContent();
      const badges = await page.locator('.minimum-badge').count();
      const acceptedHistoryCalls = historyCalls;
      await page.context().setOffline(true);
      await page.bringToFront();
      for (const offsetHours of [-3650 * 24, -1, 1, 3650 * 24, -3650 * 24]) {
        for (const trigger of ['pageshow', 'visibilitychange']) {
          await page.evaluate(({ now, trigger }) => {
            Date.now = () => now;
            if (trigger === 'pageshow') window.dispatchEvent(new Event(trigger));
            else document.dispatchEvent(new Event(trigger));
          }, { now: generatedAt + offsetHours * 3600000, trigger });
          assert.equal(await page.locator('#historyDialog').evaluate(dialog => dialog.open), true);
          assert.equal(await page.locator('#historyRows').textContent(), historyRows);
          assert.equal(await page.locator('#priceRows').textContent(), rows);
          assert.deepEqual(await page.locator('#updatedAt, #fxStatus, #applePublishedDate').allTextContents(), dates);
          assert.equal(await page.locator('.minimum-card').count(), data.tiers.length);
          assert.equal(await page.locator('.minimum-badge').count(), badges);
          assert.equal(await page.locator('#searchInput').inputValue(), rankingCountry.country);
          assert.equal(await page.locator('#regionSelect').inputValue(), rankingCountry.region);
          assert.equal(await page.locator('#searchInput').isEnabled(), true);
          assert.equal(await page.locator('#regionSelect').isEnabled(), true);
          assert.equal(historyCalls, acceptedHistoryCalls, trigger + ': clock changes reuse accepted history');
        }
      }
      await page.locator('#closeHistory').click();
      for (const selector of ['#searchInput', '#regionSelect', '#publishedDateButton', '#backToTableButton', 'button[data-sort="country"]', 'button[data-sort-tier]', '.country-history-button']) {
        assert.equal(await page.locator(selector).first().isEnabled(), true, selector);
      }
      await page.locator('.country-history-button').first().click();
      await waitForAcceptedCountryHistory(page);
      assert.equal(historyCalls, acceptedHistoryCalls, 'offline reopen reuses the same accepted history');
      assert.match(await page.locator('#updatedAt').textContent(), /更新于/);
      assert.equal(await page.locator('.cache-warning, .freshness-warning').count(), 0);
      assert.deepEqual(mainRequests, []);
      assert.deepEqual(errors, []);
    } finally { await browser.close(); }
  }
});

test('damaged embedded data keeps static evidence and disabled interactions through device clock changes', { timeout: 30000 }, async context => {
  const session = await snapshotSession(context, 'damaged snapshot with arbitrary device clock',
    { initialDeviceOffsetMs: -3650 * 86400000 });
  if (!session) return;
  const { page, browser, data, url, mainRequests, errors } = session;
  const shell = await readFile(path.join(PROJECT_DIR, 'index.html'), 'utf8');
  const html = shell.replace(/(<script\b[^>]*\bid="icloud-price-data"[^>]*>)[\s\S]*?(<\/script>)/, '$1{$2');
  await page.route(target => target.pathname === '/', route => route.fulfill({ contentType: 'text/html', body: html }));
  try {
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await page.locator('#retryButton').waitFor({ state: 'visible' });
    const rows = await page.locator('#priceRows').textContent();
    const dates = await page.locator('#updatedAt, #fxStatus, #applePublishedDate').allTextContents();
    const badges = await page.locator('.minimum-badge, .rank-top').count();
    for (const days of [-3650, 3650, -3650]) {
      await page.evaluate(now => {
        Date.now = () => now;
        window.dispatchEvent(new Event('pageshow'));
        document.dispatchEvent(new Event('visibilitychange'));
      }, Date.parse(data.generatedAt) + days * 86400000);
      assert.deepEqual(await page.locator('#updatedAt, #fxStatus, #applePublishedDate').allTextContents(), dates);
      assert.equal(await page.locator('#priceRows').textContent(), rows);
      assert.equal(await page.locator('.minimum-card').count(), data.tiers.length);
      assert.equal(await page.locator('.minimum-badge, .rank-top').count(), badges);
      assert.ok(badges > 0, 'readable static evidence does not depend on the device clock');
      for (const selector of ['#searchInput', '#regionSelect', '#publishedDateButton']) {
        assert.equal(await page.locator(selector).isDisabled(), true, selector + ': malformed JSON never enables interactions');
      }
      assert.equal(await page.locator('#loadStatus').isVisible(), true);
      assert.match(await page.locator('#loadStatusText').textContent(), /刷新/);
      assert.equal(await page.locator('#retryButton').isVisible(), true);
    }
    assert.deepEqual(mainRequests, []);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

test('an open history and absolute dates survive years and lifecycle events without background refresh', { timeout: 30000 }, async context => {
  const session = await snapshotSession(context, 'long-lived embedded page', { width: 1024 });
  if (!session) return;
  const { page, browser, data, url, mainRequests } = session;
  try {
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await waitForSnapshot(page);
    await page.locator('.country-history-button').first().click();
    await waitForAcceptedCountryHistory(page);
    const rows = await page.locator('#historyRows').textContent();
    const dates = await page.locator('#updatedAt, #fxStatus, #applePublishedDate').allTextContents();
    for (const days of [7, 8, 365, 3650]) {
      await page.evaluate(now => {
        Date.now = () => now;
        window.dispatchEvent(new Event('pageshow'));
        document.dispatchEvent(new Event('visibilitychange'));
      }, Date.parse(data.generatedAt) + days * 86400000);
      assert.equal(await page.locator('#historyDialog').evaluate(dialog => dialog.open), true);
      assert.equal(await page.locator('#historyRows').textContent(), rows);
      assert.deepEqual(await page.locator('#updatedAt, #fxStatus, #applePublishedDate').allTextContents(), dates);
      assert.equal(await page.locator('#searchInput').isEnabled(), true);
      assert.equal(await page.locator('.minimum-card').count(), data.tiers.length);
      assert.equal(await page.locator('.cache-warning, .freshness-warning').count(), 0);
    }
    assert.deepEqual(mainRequests, []);
  } finally { await browser.close(); }
});

test('retries only valid but inconsistent history once without cache', { timeout: 45_000 }, async (context) => {
  const browserConfig = await resolveBrowser(context, 'the history cache-generation recovery test');
  if (!browserConfig) return;
  const prices = await readFixture('prices.json');
  const validHistory = await readFixture('history.json');
  const inconsistentHistory = structuredClone(validHistory);
  inconsistentHistory.sourcePublishedDates = inconsistentHistory.sourcePublishedDates.slice(0, 1);
  const server = await startServer();
  const { port } = server.address();
  const browser = await browserConfig.browserType.launch(browserConfig.launchOptions);
  try {
    const scenarios = [
      { responses: [inconsistentHistory, validHistory], expectedCalls: 2, unavailable: false },
      { responses: [inconsistentHistory, inconsistentHistory], expectedCalls: 2, unavailable: true },
      { status: 503, expectedCalls: 1, unavailable: true }
    ];
    for (const scenario of scenarios) {
      const page = await browser.newPage({ viewport: { width: 1024, height: 768 } });
      let historyCalls = 0;
      await page.route('https://**/*', (route) => route.abort());
      await installEmbeddedPriceFixture(page, (route) => route.fulfill({
        status: 200, contentType: 'application/json', body: JSON.stringify(prices)
      }));
      await page.route('**/data/history.json*', (route) => {
        const responseIndex = historyCalls;
        historyCalls += 1;
        if (scenario.status) return route.fulfill({ status: scenario.status, body: '{}' });
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify(scenario.responses[Math.min(responseIndex, scenario.responses.length - 1)])
        });
      });
      try {
        await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'domcontentloaded' });
        await page.waitForFunction((count) => document.querySelectorAll('#priceRows tr[data-market-id]').length === count, prices.countries.length);
        await page.locator('#publishedDateButton').click();
        await page.waitForFunction((unavailable) => {
          const text = document.querySelector('#publishedDateRows')?.textContent ?? '';
          return unavailable ? text.includes('暂时无法读取发布日期记录') : document.querySelectorAll('#publishedDateRows tr').length > 1;
        }, scenario.unavailable);
        assert.equal(historyCalls, scenario.expectedCalls);
      } finally {
        await page.close();
      }
    }
  } finally {
    await browser.close();
    await new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  }
});


test('late optional history follows the current dialog selection and never reopens a closed dialog', { timeout: 30000 }, async context => {
  const session = await snapshotSession(context, 'optional history race', { width: 1024 });
  if (!session) return;
  const { page, browser, data, url, errors, mainRequests } = session;
  const history = await readFixture('history.json');
  let heldRoute;
  let calls = 0;
  await page.route('**/data/history.json*', route => { calls++; heldRoute = route; });
  const [first, second] = data.countries;
  try {
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await waitForSnapshot(page);
    await page.locator('tr[data-market-id="' + first.marketId + '"] .country-history-button').click();
    await page.locator('#closeHistory').click();
    await page.locator('tr[data-market-id="' + second.marketId + '"] .country-history-button').click();
    assert.equal(await page.locator('#historyTitle').textContent(), second.nameZh || second.country);
    await page.locator('#closeHistory').click();
    while (!heldRoute) await page.waitForTimeout(10);
    const responseReady = page.waitForResponse(response => response.url().includes('/data/history.json'));
    await heldRoute.fulfill({ json: history });
    await responseReady;
    // Await an observable rendering boundary, rather than racing fulfillment.
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.equal(await page.locator('#historyDialog').evaluate(dialog => dialog.open), false);
    await page.locator('tr[data-market-id="' + second.marketId + '"] .country-history-button').click();
    await waitForAcceptedCountryHistory(page);
    assert.equal(await page.locator('#historyTitle').textContent(), second.nameZh || second.country);
    assert.ok(await page.locator('#historyRows tr').count() > 0);
    assert.equal(calls, 1, 'changing selection shares one optional history request');
    assert.deepEqual(mainRequests, []);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

test('keeps the page and publication history bounded with a single-tier table on narrow screens', { timeout: 30_000 }, async (context) => {
  const browserConfig = await resolveBrowser(context, 'the narrow mobile UI test');
  if (!browserConfig) return;
  const validData = await readFixture('prices.json');
  const validHistory = await readFixture('history.json');
  const server = await startServer();
  const { port } = server.address();
  const browser = await browserConfig.browserType.launch(browserConfig.launchOptions);
  const page = await browser.newPage({ viewport: { width: 280, height: 844 } });
  await page.route('https://**/*', (route) => route.abort());
  await installEmbeddedPriceFixture(page, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify(validData)
  }));
  await page.route('**/data/history.json*', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify(validHistory)
  }));
  try {
    await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction((count) => document.querySelectorAll('#priceRows tr[data-market-id]').length === count, validData.countries.length);
    const layout = await page.evaluate(() => {
      const table = document.querySelector('.table-scroll');
      return {
        documentWidth: document.documentElement.scrollWidth,
        viewportWidth: document.documentElement.clientWidth,
        tableWidth: table.scrollWidth,
        tableClientWidth: table.clientWidth,
        visibleTierHeaders: [...document.querySelectorAll('th[data-tier]')].filter((header) => getComputedStyle(header).display !== 'none').length,
        visibleTierCells: [...document.querySelector('#priceRows tr[data-market-id]').querySelectorAll('td[data-tier]')].filter((cell) => getComputedStyle(cell).display !== 'none').length,
        tierButtons: document.querySelectorAll('#mobileTierControl button').length
      };
    });
    assert.ok(layout.documentWidth <= layout.viewportWidth + 1);
    assert.ok(layout.tableWidth <= layout.tableClientWidth + 1);
    assert.equal(layout.visibleTierHeaders, 1);
    assert.equal(layout.visibleTierCells, 1);
    assert.equal(layout.tierButtons, validData.tiers.length);
    assert.equal(await page.locator('#tableHint').count(), 0);
    assert.equal(await page.locator('#compareDock, #compareDialog, .compare-column, .compare-cell, .row-compare-button').count(), 0);

    const minimumBadgeLayout = await page.locator('.price-cell.is-minimum.is-active-tier .minimum-badge').first().evaluate((badge) => {
      const badgeBox = badge.getBoundingClientRect();
      const cellBox = badge.closest('td').getBoundingClientRect();
      return {
        text: badge.textContent,
        badgeLeft: badgeBox.left,
        badgeRight: badgeBox.right,
        cellLeft: cellBox.left,
        cellRight: cellBox.right
      };
    });
    assert.equal(minimumBadgeLayout.text, '最低');
    assert.ok(minimumBadgeLayout.badgeLeft >= minimumBadgeLayout.cellLeft - 1, 'minimum badge must stay inside the active price cell on narrow screens');
    assert.ok(minimumBadgeLayout.badgeRight <= minimumBadgeLayout.cellRight + 1, 'minimum badge must not overflow the table on narrow screens');

    const nextTier = validData.tiers.find(({ id }) => id === '200GB');
    assert.ok(nextTier);
    await page.locator(`#mobileTierControl button[data-tier="${nextTier.id}"]`).click();
    assert.equal(await page.locator('th[data-tier].is-active-tier').getAttribute('data-tier'), nextTier.id);
    assert.equal(new URL(page.url()).searchParams.get('tier'), nextTier.id);

    await page.locator('#priceRows tr[data-market-id]').nth(35).scrollIntoViewIfNeeded();
    await page.evaluate(() => scrollBy(0, 180));
    const stickyHeaders = await page.locator('.price-table th:nth-child(2), .price-table th[data-tier].is-active-tier').evaluateAll((headers) => (
      headers.map((header) => ({
        top: header.getBoundingClientRect().top,
        height: header.getBoundingClientRect().height,
        position: getComputedStyle(header).position
      }))
    ));
    assert.equal(stickyHeaders.length, 2);
    for (const header of stickyHeaders) {
      assert.equal(header.position, 'sticky');
      assert.ok(header.height > 0, 'mobile sticky header cells must remain visible');
      assert.ok(header.top >= -1 && header.top <= 1, `mobile header should remain sticky at the viewport top, got ${header.top}`);
    }

    await page.locator('#publishedDateButton').click();
    await page.waitForFunction(() => document.querySelector('#publishedDateDialog')?.open === true);
    await page.waitForFunction(() => document.querySelector('#publishedDateRows tr')?.cells.length === 2);
    const publicationLayout = await page.locator('#publishedDateDialog').evaluate((dialog) => {
      const scroller = dialog.querySelector('.history-table-scroll');
      const cells = [...dialog.querySelector('#publishedDateRows tr').cells].map((cell) => cell.getBoundingClientRect());
      return {
        clientWidth: scroller.clientWidth,
        scrollWidth: scroller.scrollWidth,
        stacked: cells[1].top >= cells[0].bottom - 1
      };
    });
    assert.ok(publicationLayout.scrollWidth <= publicationLayout.clientWidth + 1, 'production publication history must not scroll horizontally at 280px');
    assert.equal(publicationLayout.stacked, true, 'production publication history must stack date above details at 280px');

    await page.setViewportSize({ width: 390, height: 844 });
    const mobilePublicationLayout = await page.locator('#publishedDateDialog').evaluate((dialog) => {
      const scroller = dialog.querySelector('.history-table-scroll');
      const cells = [...dialog.querySelector('#publishedDateRows tr').cells].map((cell) => cell.getBoundingClientRect());
      return {
        clientWidth: scroller.clientWidth,
        scrollWidth: scroller.scrollWidth,
        stacked: cells[1].top >= cells[0].bottom - 1
      };
    });
    assert.ok(mobilePublicationLayout.scrollWidth <= mobilePublicationLayout.clientWidth + 1, 'production publication history must not scroll horizontally at 390px');
    assert.equal(mobilePublicationLayout.stacked, true, 'production publication history must stack date above details at 390px');
  } finally {
    await page.close();
    await browser.close();
    await new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  }
});

test('keeps 100 price and publication history records inside scrollable dialogs', { timeout: 30_000 }, async (context) => {
  const browserConfig = await resolveBrowser(context, 'the long-history UI test');
  if (!browserConfig) return;

  const data = await readFixture('prices.json');
  const country = data.countries[0];
  const firstTier = data.tiers[0];
  const dayMs = 86_400_000;
  const priceEnd = Date.UTC(2026, 7, 1);
  const publicationEnd = parsePublicationDate(data.source.publishedDate).getTime();
  const priceEvents = Array.from({ length: 100 }, (_, index) => {
    const observedAt = new Date(priceEnd - (99 - index) * dayMs).toISOString().slice(0, 10);
    return {
      observedAt,
      currency: country.currency,
      plans: Object.fromEntries(data.tiers.map(({ id }) => [id, country.plans[id].price + (99 - index) / 100]))
    };
  });
  const verboseCountries = Array.from({ length: 24 }, (_, index) => ({
    country: `SyntheticCountry${index}${'UnbrokenName'.repeat(8)}`,
    nameZh: index === 0 ? undefined : `测试地区${index}${'超长变化内容'.repeat(8)}`
  }));
  const verboseChanges = {
    addedTiers: Array.from({ length: 12 }, (_, index) => ({ id: `${100 + index}TB`, label: `${100 + index} TB` })),
    removedTiers: Array.from({ length: 12 }, (_, index) => ({ id: `${200 + index}TB`, label: `${200 + index} TB` })),
    addedCountries: verboseCountries,
    removedCountries: verboseCountries.map((entry, index) => ({ ...entry, country: `Removed${index}${entry.country}` })),
    changedCountries: verboseCountries.map((entry, index) => ({
      ...entry,
      fromCurrency: 'USD',
      toCurrency: 'CNY',
      fromRegion: 'Americas',
      toRegion: 'Asia Pacific',
      tiers: data.tiers.map(({ id }, tierIndex) => ({ id, from: index + tierIndex + 1, to: index + tierIndex + 2 }))
    }))
  };
  const sourcePublishedDates = Array.from({ length: 100 }, (_, index) => {
    const date = new Date(publicationEnd - (99 - index) * dayMs);
    const publishedDate = new Intl.DateTimeFormat('en-US', {
      timeZone: 'UTC', year: 'numeric', month: 'long', day: 'numeric'
    }).format(date);
    const emptyChanges = { addedTiers: [], removedTiers: [], addedCountries: [], removedCountries: [] };
    return {
      publishedDate,
      observedAt: date.toISOString().slice(0, 10),
      kind: index === 0 ? 'initial' : 'change',
      changes: index === 99 ? verboseChanges : {
        ...emptyChanges,
        changedCountries: index === 0 ? [] : [{
          country: country.country,
          nameZh: country.nameZh,
          fromCurrency: country.currency,
          toCurrency: country.currency,
          fromRegion: country.region,
          toRegion: country.region,
          tiers: [{ id: firstTier.id, from: index, to: index + 1 }]
        }]
      }
    };
  });
  const history = {
    schemaVersion: 4,
    updatedAt: data.generatedAt,
    markets: Object.fromEntries(data.countries.map((entry) => [entry.marketId, {
      country: entry.country,
      nameZh: entry.nameZh,
      region: entry.region,
      events: entry.country === country.country ? priceEvents : [{
        observedAt: '2026-08-01',
        currency: entry.currency,
        plans: Object.fromEntries(data.tiers.map(({ id }) => [id, entry.plans[id].price]))
      }]
    }])),
    sourcePublishedDates
  };
  assert.doesNotThrow(
    () => validatePriceHistoryConsistency(data, history),
    'long-history fixture must satisfy the same cross-file contract as production data'
  );
  const server = await startServer();
  const { port } = server.address();
  const browser = await browserConfig.browserType.launch(browserConfig.launchOptions);

  const assertScrollableDialog = async (page, dialogSelector, closeSelector, label) => {
    const dialog = page.locator(dialogSelector);
    await dialog.evaluate(() => new Promise((resolve) => {
      requestAnimationFrame(() => requestAnimationFrame(resolve));
    }));
    const before = await dialog.evaluate((element) => {
      const rect = element.getBoundingClientRect();
      return {
        top: rect.top,
        right: rect.right,
        bottom: rect.bottom,
        left: rect.left,
        clientHeight: element.clientHeight,
        scrollHeight: element.scrollHeight,
        clientWidth: element.clientWidth,
        scrollWidth: element.scrollWidth,
        viewportHeight: innerHeight,
        viewportWidth: innerWidth,
        documentWidth: document.documentElement.scrollWidth
      };
    });
    assert.ok(before.top >= -1 && before.bottom <= before.viewportHeight + 1, `${label} dialog must stay inside the viewport`);
    assert.ok(before.left >= -1 && before.right <= before.viewportWidth + 1, `${label} dialog width must stay inside the viewport`);
    assert.ok(before.scrollHeight > before.clientHeight, `${label} dialog must scroll vertically`);
    assert.ok(
      before.scrollWidth <= before.clientWidth + 1,
      `${label} dialog must not scroll horizontally (${before.scrollWidth}/${before.clientWidth})`
    );
    assert.ok(before.documentWidth <= before.viewportWidth + 1, `${label} must not overflow the page`);
    assert.equal(
      await dialog.locator('.dialog-header').evaluate((header) => getComputedStyle(header).backgroundColor),
      'rgb(255, 255, 255)',
      `${label} sticky header must hide scrolling content behind it`
    );

    await dialog.evaluate((element) => { element.scrollTop = element.scrollHeight; });
    const sticky = await page.locator(closeSelector).evaluate((button) => {
      const buttonRect = button.getBoundingClientRect();
      const dialogRect = button.closest('dialog').getBoundingClientRect();
      return {
        buttonTop: buttonRect.top,
        buttonBottom: buttonRect.bottom,
        dialogTop: dialogRect.top,
        dialogBottom: dialogRect.bottom,
        viewportHeight: innerHeight
      };
    });
    assert.ok(sticky.buttonTop >= sticky.dialogTop - 1, `${label} close button must remain in the dialog`);
    assert.ok(sticky.buttonBottom <= Math.min(sticky.dialogBottom, sticky.viewportHeight) + 1, `${label} close button must remain visible after scrolling`);
  };

  try {
    for (const viewport of [
      { name: 'desktop', width: 1365, height: 900 },
      { name: 'mobile', width: 390, height: 844 },
      { name: 'narrow-mobile', width: 320, height: 720 },
      { name: 'compact-mobile', width: 280, height: 720 }
    ]) {
      const page = await browser.newPage({ viewport: { width: viewport.width, height: viewport.height } });
      await page.route('https://**/*', (route) => route.abort());
      await page.route('**/data/history.json*', (route) => route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(history)
      }));
      try {
        await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'domcontentloaded' });
        await page.waitForFunction((count) => document.querySelectorAll('#priceRows tr[data-market-id]').length === count, data.countries.length);

        await page.locator('#searchInput').fill(country.country);
        await page.waitForFunction(() => document.querySelectorAll('#priceRows tr[data-market-id]').length === 1);
        await page.locator('#priceRows tr[data-market-id]').click();
        await page.waitForFunction(() => document.querySelectorAll('#historyRows tr').length === 100);
        await assertScrollableDialog(page, '#historyDialog', '#closeHistory', `${viewport.name} price history`);
        const priceTableScroller = page.locator('#historyDialog .history-table-scroll');
        if (viewport.width <= 640) {
          const mobileHistoryLayout = await priceTableScroller.evaluate((element) => ({
            clientWidth: element.clientWidth,
            scrollWidth: element.scrollWidth,
            visibleHeaders: [...element.querySelectorAll('thead th')].filter((header) => getComputedStyle(header).display !== 'none').length
          }));
          assert.ok(mobileHistoryLayout.scrollWidth <= mobileHistoryLayout.clientWidth + 1, 'mobile price history must avoid nested horizontal scrolling');
          assert.equal(mobileHistoryLayout.visibleHeaders, 3, 'mobile price history must show only date, currency, and the active tier');
        } else {
          assert.ok(await priceTableScroller.evaluate((element) => element.scrollWidth <= element.clientWidth + 1), 'desktop price history must not scroll horizontally');
        }
        if (process.env.SCREENSHOT_DIR) {
          await page.screenshot({ path: path.join(process.env.SCREENSHOT_DIR, `long-price-history-${viewport.name}.png`) });
        }
        await page.locator('#closeHistory').click();

        await page.locator('#publishedDateButton').click();
        await page.waitForFunction(() => document.querySelectorAll('#publishedDateRows tr').length === 100);
        await assertScrollableDialog(page, '#publishedDateDialog', '#closePublishedDate', `${viewport.name} publication history`);
        const publicationHeaders = await page.locator('#publishedDateDialog thead th').evaluateAll((headers) => headers.map((header) => ({
          text: header.textContent.trim(),
          clientWidth: header.clientWidth,
          scrollWidth: header.scrollWidth,
          whiteSpace: getComputedStyle(header).whiteSpace,
          overflowWrap: getComputedStyle(header).overflowWrap,
          wordBreak: getComputedStyle(header).wordBreak,
          position: getComputedStyle(header).position,
          containerPosition: getComputedStyle(header.closest('thead')).position
        })));
        assert.equal(publicationHeaders[0].text, 'Apple 页面发布日期');
        assert.equal(publicationHeaders[1].text, '检测到的变化');
        assert.equal(publicationHeaders.length, 2, 'internal confirmation dates must not be shown to end users');
        assert.equal(await page.locator('#publishedDateRows tr').first().locator('td').count(), 2, 'publication rows must omit the internal confirmation date');
        assert.equal(publicationHeaders[0].whiteSpace, 'normal', 'Apple publication-date header must be allowed to wrap');
        assert.equal(publicationHeaders[0].overflowWrap, 'normal', 'Apple publication-date header must not split individual date characters');
        assert.equal(publicationHeaders[0].wordBreak, 'keep-all', 'Apple publication-date header must keep the Chinese date label together');
        assert.equal(publicationHeaders[0].position, 'static', 'publication history header cells must not overlap the sticky dialog header');
        if (viewport.width <= 640) {
          assert.equal(publicationHeaders[0].containerPosition, 'absolute', 'mobile widths must visually hide the table header without removing it');
          const mobileLabels = await page.locator('#publishedDateRows tr').first().locator('td').evaluateAll((cells) => (
            cells.map((cell) => getComputedStyle(cell, '::before').content)
          ));
          assert.deepEqual(mobileLabels, ['"发布日期"', '"本次内容变化"'], 'stacked mobile records must retain visible field labels');
        } else {
          assert.equal(publicationHeaders[0].containerPosition, 'static', 'publication history header must remain visible above two-column records');
          assert.ok(publicationHeaders[0].scrollWidth <= publicationHeaders[0].clientWidth + 1, 'Apple publication-date header must not clip horizontally');
        }
        const publicationDateCell = await page.locator('#publishedDateRows tr').first().locator('td').first().evaluate((cell) => ({
          clientWidth: cell.clientWidth,
          scrollWidth: cell.scrollWidth,
          whiteSpace: getComputedStyle(cell).whiteSpace
        }));
        assert.equal(publicationDateCell.whiteSpace, 'nowrap', 'publication dates must stay on one line');
        assert.ok(publicationDateCell.scrollWidth <= publicationDateCell.clientWidth + 1, 'publication dates must fit their column without clipping');
        const tableScroller = page.locator('#publishedDateDialog .history-table-scroll');
        const verboseCell = page.locator('#publishedDateRows .published-change-cell').first();
        const verboseMetrics = await verboseCell.evaluate((element) => ({
          textLength: element.textContent.length,
          includesCurrencyUnit: element.textContent.includes('USD'),
          changeGroups: element.querySelectorAll('.published-change-group').length,
          changeBullets: element.querySelectorAll('.published-change-country').length,
          boldChangedCountries: element.querySelectorAll('.published-change-country > strong').length,
          boldAddedCountries: element.querySelectorAll('.published-change-group:not(.published-change-country-group) strong ~ strong').length,
          groupsFitCell: [...element.querySelectorAll('.published-change-group')].every((group) => (
            group.getBoundingClientRect().right <= element.getBoundingClientRect().right + 1
          )),
          height: element.getBoundingClientRect().height,
          lineHeight: Number.parseFloat(getComputedStyle(element).lineHeight)
        }));
        assert.ok(verboseMetrics.textLength > 5_000, 'publication history must render the complete long change description');
        assert.ok(verboseMetrics.changeGroups > 1, 'publication change groups must render as separate blocks');
        assert.equal(verboseMetrics.includesCurrencyUnit, true, 'publication price changes must include currency units');
        assert.ok(verboseMetrics.changeBullets > 10, 'changed countries must have visible list markers');
        assert.equal(verboseMetrics.boldChangedCountries, verboseMetrics.changeBullets, 'each changed country name must be bold');
        assert.equal(verboseMetrics.boldAddedCountries, 0, 'added country names must remain regular weight');
        assert.equal(verboseMetrics.groupsFitCell, true, 'long change groups must stay inside their cell');
        assert.ok(verboseMetrics.height > verboseMetrics.lineHeight * 5, 'long change text must use multiple lines');
        const tableWidths = await tableScroller.evaluate((element) => ({ clientWidth: element.clientWidth, scrollWidth: element.scrollWidth }));
        assert.ok(tableWidths.scrollWidth <= tableWidths.clientWidth + 1, `${viewport.name} publication table must show both columns without horizontal scrolling (${tableWidths.scrollWidth}/${tableWidths.clientWidth})`);
        assert.equal(await verboseCell.evaluate((element) => getComputedStyle(element).textAlign), 'left', 'publication details must remain easy to scan');
        assert.deepEqual(
          await page.locator('#publishedDateDialog thead th').evaluateAll((headers) => headers.map((header) => getComputedStyle(header).textAlign)),
          ['left', 'left'],
          'publication history text headers must align left'
        );
        if (viewport.width <= 640) {
          const stackedCells = await page.locator('#publishedDateRows tr').first().locator('td').evaluateAll((cells) => cells.map((cell) => cell.getBoundingClientRect()));
          assert.ok(stackedCells[1].top >= stackedCells[0].bottom - 1, 'mobile publication records must stack date above details');
        }
        if (process.env.SCREENSHOT_DIR) {
          await verboseCell.scrollIntoViewIfNeeded();
          await page.screenshot({ path: path.join(process.env.SCREENSHOT_DIR, `long-publication-history-${viewport.name}.png`) });
        }
        await page.locator('#closePublishedDate').click();
      } finally {
        await page.close();
      }
    }
  } finally {
    await browser.close();
    await new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  }
});


test('manual reload accepts changed tiers and markets while canonicalizing removed URL filters', { timeout: 60000 }, async context => {
  const data = await readFixture('prices.json');
  const reduced = structuredClone(data);
  const removedTier = reduced.tiers.pop();
  for (const country of reduced.countries) delete country.plans[removedTier.id];
  reduced.run.pricePoints = reduced.countries.length * reduced.tiers.length;
  const removedRegion = data.countries[0].region;
  const replacement = structuredClone(data);
  replacement.countries = replacement.countries.filter(country => country.region !== removedRegion);
  rerankPriceFixture(replacement);
  replacement.run.countries = replacement.countries.length;
  replacement.run.pricePoints = replacement.countries.length * replacement.tiers.length;
  for (const scenario of [
    { label: 'removed tier', next: reduced, query: '?tier=' + removedTier.id },
    { label: 'removed region and markets', next: replacement, query: '?region=' + encodeURIComponent(removedRegion) }
  ]) {
    const session = await snapshotSession(context, scenario.label, { width: 1024 });
    if (!session) return;
    const { page, browser, url, mainRequests, errors } = session;
    let documents = 0;
    await page.route(target => target.pathname === '/', async route => route.fulfill({
      contentType: 'text/html', body: await snapshotHtml(++documents === 1 ? data : scenario.next)
    }));
    try {
      await page.goto(url + scenario.query, { waitUntil: 'domcontentloaded' });
      await waitForSnapshot(page);
      await page.locator('.country-history-button').first().click();
      assert.equal(await page.locator('#historyDialog').evaluate(dialog => dialog.open), true);
      await page.reload({ waitUntil: 'domcontentloaded' });
      await waitForSnapshot(page);
      assert.equal(documents, 2);
      assert.equal(await page.locator('#historyDialog').evaluate(dialog => dialog.open), false, 'a document reload cannot retain a stale active market');
      assert.equal(await page.locator('#priceRows tr[data-market-id]').count(), scenario.next.countries.length);
      assert.equal(await page.locator('.price-table thead th').count(), scenario.next.tiers.length + 2);
      assert.equal(await page.locator('#priceRows tr').first().locator('td').count(), scenario.next.tiers.length + 2);
      assert.deepEqual(await page.locator('.price-table thead button[data-sort-tier]').evaluateAll(buttons => buttons.map(button => button.dataset.sortTier)), scenario.next.tiers.map(tier => tier.id));
      assert.equal(await page.locator('#regionSelect option').count(), new Set(scenario.next.countries.map(country => country.region)).size + 1);
      if (scenario.next === reduced) assert.equal(new URL(page.url()).searchParams.get('tier'), '200GB');
      else {
        assert.equal(await page.locator('#regionSelect').inputValue(), 'all');
        assert.equal(new URL(page.url()).searchParams.get('region'), null);
      }
      assert.deepEqual(mainRequests, []);
      assert.deepEqual(errors, []);
    } finally { await browser.close(); }
  }
});

test('keeps the minimum-price overview stable and the desktop table header sticky', { timeout: 30_000 }, async (context) => {
  const browserConfig = await resolveBrowser(context, 'the stable-layout UI test');
  if (!browserConfig) return;
  const validData = await readFixture('prices.json');
  const server = await startServer();
  const { port } = server.address();
  const browser = await browserConfig.browserType.launch(browserConfig.launchOptions);
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const releaseRequest = () => {};
  await page.route('https://**/*', route => route.abort());
  try {
    await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'domcontentloaded' });
    await waitForSnapshot(page);
    assert.equal(await page.locator('#minimumSummary .minimum-card').count(), validData.tiers.length);
    assert.equal(await page.locator('h1').count(), 1);
    assert.equal(await page.locator('h1').textContent(), 'iCloud+ \u5168\u7403\u4ef7\u683c\u5bf9\u6bd4');
    assert.equal(await page.locator('#overviewTitle').evaluate((element) => element.tagName), 'H2');
    const moduleSource = await page.locator('head script[type="module"][src^="script.js?v="][data-cfasync="false"]').getAttribute('src');
    assert.match(moduleSource, /^script\.js\?v=[0-9a-f]{8}$/);
    assert.equal(await page.locator('head link[rel="modulepreload"]').count(), 4);
    const before = await page.locator('#minimumSummary').boundingBox();
    const loadingLayout = await page.evaluate(() => ({
      footerTop: document.querySelector('.workspace-footer').getBoundingClientRect().top,
      viewportHeight: innerHeight
    }));
    assert.ok(loadingLayout.footerTop >= loadingLayout.viewportHeight, `the loading table must keep the footer below the desktop viewport; footer=${loadingLayout.footerTop}, viewport=${loadingLayout.viewportHeight}`);
    releaseRequest();
    await page.waitForFunction((count) => document.querySelectorAll('#priceRows tr[data-market-id]').length === count, validData.countries.length);
    const afterBox = await page.locator('#minimumSummary').boundingBox();
    assert.ok(before && afterBox && Math.abs(before.height - afterBox.height) <= 2, 'minimum summary height should stay stable across loading');
    assert.equal(await page.locator('#minimumSummary .minimum-card.is-loading').count(), 0);
    const assertMinimumCardSpacing = async (viewport) => {
      const gaps = await page.locator('#minimumSummary .minimum-card').evaluateAll((cards) => cards.map((card) => {
        const tierBox = card.querySelector('.minimum-tier-label').getBoundingClientRect();
        const countryBox = card.querySelector('.minimum-country').getBoundingClientRect();
        const priceBox = card.querySelector('.minimum-price').getBoundingClientRect();
        return {
          tierToCountry: countryBox.top - tierBox.bottom,
          countryToPrice: priceBox.top - countryBox.bottom
        };
      }));
      const smallestGap = Math.min(...gaps.flatMap(({ tierToCountry, countryToPrice }) => [tierToCountry, countryToPrice]));
      const largestImbalance = Math.max(...gaps.map(({ tierToCountry, countryToPrice }) => Math.abs(tierToCountry - countryToPrice)));
      assert.ok(smallestGap >= 3, `${viewport} card labels must remain separated; smallest gap was ${smallestGap}px`);
      assert.ok(largestImbalance <= 1, `${viewport} card spacing must stay balanced; largest difference was ${largestImbalance}px`);
    };
    await page.setViewportSize({ width: 390, height: 844 });
    await assertMinimumCardSpacing('mobile');
    const mobileTableInsets = await page.locator('#priceRows tr[data-market-id]').first().evaluate((row) => {
      const tableBox = row.closest('.price-table').getBoundingClientRect();
      const countryBox = row.querySelector('.country-name').getBoundingClientRect();
      const priceBox = row.querySelector('td[data-tier].is-active-tier .price-cny').getBoundingClientRect();
      return {
        country: countryBox.left - tableBox.left,
        price: tableBox.right - priceBox.right
      };
    });
    assert.ok(mobileTableInsets.country >= 16, `mobile country names need comfortable left padding; got ${mobileTableInsets.country}px`);
    assert.ok(Math.abs(mobileTableInsets.country - mobileTableInsets.price) <= 1, `mobile table edge spacing must be balanced; country=${mobileTableInsets.country}px, price=${mobileTableInsets.price}px`);

    await page.setViewportSize({ width: 1440, height: 800 });
    await assertMinimumCardSpacing('desktop');
    await page.locator('#priceRows tr[data-market-id]').nth(35).scrollIntoViewIfNeeded();
    await page.evaluate(() => scrollBy(0, 220));
    const stickyTop = await page.locator('.price-table thead th').first().evaluate((header) => header.getBoundingClientRect().top);
    assert.ok(stickyTop >= -1 && stickyTop <= 1, `desktop header should remain sticky at the viewport top, got ${stickyTop}`);
    const tableChrome = await page.evaluate(() => {
      const header = document.querySelector('.price-table th[data-tier]');
      const lastHeader = document.querySelector('.price-table th:last-child');
      const lastCell = document.querySelector('#priceRows tr[data-market-id] td:last-child');
      const headerStyle = getComputedStyle(header);
      return {
        fontSize: Number.parseFloat(headerStyle.fontSize),
        background: headerStyle.backgroundColor,
        rowBackground: getComputedStyle(document.querySelector('#priceRows tr[data-market-id] td')).backgroundColor,
        lastHeaderPadding: Number.parseFloat(getComputedStyle(lastHeader.querySelector('button')).paddingRight),
        lastCellPadding: Number.parseFloat(getComputedStyle(lastCell).paddingRight)
      };
    });
    assert.ok(tableChrome.fontSize >= 13, 'desktop price headers should be visually prominent');
    assert.notEqual(tableChrome.background, tableChrome.rowBackground, 'price headers should remain distinct from table rows');
    assert.ok(tableChrome.lastHeaderPadding >= 25, 'the rightmost header should keep balanced space from the table edge');
    assert.ok(tableChrome.lastCellPadding >= 25, 'the rightmost price should keep balanced space from the table edge');
  } finally {
    releaseRequest();
    await page.close();
    await browser.close();
    await new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  }
});

test('canonicalizes URL state with an explicit current tier and resets brand navigation to 200GB', { timeout: 60_000 }, async (context) => {
  const browserConfig = await resolveBrowser(context, 'the canonical URL and brand-home regression test');
  if (!browserConfig) return;
  const validData = await readFixture('prices.json');
  const server = await startServer();
  const { port } = server.address();
  const browser = await browserConfig.browserType.launch(browserConfig.launchOptions);
  const page = await browser.newPage({ viewport: { width: 1024, height: 768 } });
  await page.route('https://**/*', (route) => route.abort());
  await installEmbeddedPriceFixture(page, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify(validData)
  }));
  const openAndWait = async (query = '') => {
    await page.goto(`http://127.0.0.1:${port}/${query}`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => document.querySelector('#marketCount')?.textContent !== '--');
  };
  try {
    await openAndWait();
    let url = new URL(page.url());
    assert.equal(url.search, '?tier=200GB');
    assert.equal(url.searchParams.get('sort'), null);
    assert.equal(url.searchParams.get('dir'), null);
    assert.equal(url.searchParams.get('region'), null);
    assert.equal(await page.locator('th[data-tier="200GB"]').getAttribute('aria-sort'), 'ascending');

    await openAndWait('?tier=200GB&sort=tier&dir=asc');
    assert.equal(new URL(page.url()).search, '?tier=200GB');

    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => document.querySelector('#marketCount')?.textContent !== '--');
    assert.equal(new URL(page.url()).search, '?tier=200GB');
    assert.equal(await page.locator('th[data-tier="200GB"]').getAttribute('aria-sort'), 'ascending');

    await openAndWait('?dir=desc');
    assert.equal(new URL(page.url()).search, '?tier=200GB&dir=desc');
    assert.equal(await page.locator('th[data-tier="200GB"]').getAttribute('aria-sort'), 'descending');

    await openAndWait('?tier=2TB&sort=tier&dir=asc');
    assert.equal(new URL(page.url()).search, '?tier=2TB');

    await openAndWait('?sort=country&dir=desc');
    assert.equal(new URL(page.url()).search, '?tier=200GB&sort=country&dir=desc');
    assert.equal(await page.locator('th:has(button[data-sort="country"])').getAttribute('aria-sort'), 'descending');

    await openAndWait('?sort=country');
    assert.equal(new URL(page.url()).search, '?tier=200GB&sort=country');
    assert.equal(await page.locator('th:has(button[data-sort="country"])').getAttribute('aria-sort'), 'ascending');

    await openAndWait('?tier=6TB');
    await page.locator('button[data-sort="country"]').click();
    assert.equal(new URL(page.url()).search, '?tier=6TB&sort=country');
    await page.locator('button[data-sort="country"]').click();
    assert.equal(new URL(page.url()).search, '?tier=6TB&sort=country&dir=desc');

    for (const { id: tier } of validData.tiers) {
      await openAndWait(`?tier=${tier}`);
      assert.equal(new URL(page.url()).search, `?tier=${tier}`);
      await page.locator(`th[data-tier="${tier}"] button`).click();
      assert.equal(new URL(page.url()).search, `?tier=${tier}&dir=desc`);
      await page.locator(`th[data-tier="${tier}"] button`).click();
      assert.equal(new URL(page.url()).search, `?tier=${tier}`);
    }

    await openAndWait('?tier=banana');
    assert.equal(new URL(page.url()).search, '?tier=200GB');

    await openAndWait('?tier=banana&dir=desc');
    assert.equal(new URL(page.url()).search, '?tier=200GB&dir=desc');

    await openAndWait('?tier=banana&sort=country');
    assert.equal(new URL(page.url()).search, '?tier=200GB&sort=country');

    await openAndWait('?tier=banana&sort=country&dir=desc&region=Asia+Pacific');
    assert.equal(new URL(page.url()).search, '?tier=200GB&sort=country&dir=desc&region=Asia+Pacific');

    await openAndWait('?q=Japan');
    assert.equal(await page.locator('#searchInput').inputValue(), 'Japan');
    assert.equal(new URL(page.url()).search, '?tier=200GB');

    await openAndWait('?tier=2TB&sort=country&dir=desc&region=Asia+Pacific#priceWorkspace');
    const brand = page.locator('.app-brand');
    assert.equal(await brand.getAttribute('href'), './');
    await brand.click();
    await page.waitForURL((current) => current.pathname === '/' && current.search === '?tier=200GB' && current.hash === '');
    await page.waitForFunction(() => document.querySelector('#marketCount')?.textContent !== '--');
    url = new URL(page.url());
    assert.equal(url.pathname, '/');
    assert.equal(url.search, '?tier=200GB');
    assert.equal(url.hash, '');
    assert.equal(await page.locator('#regionSelect').inputValue(), 'all');
    assert.equal(await page.locator('#searchInput').inputValue(), '');
    assert.equal(await page.locator('th[data-tier="200GB"]').getAttribute('aria-sort'), 'ascending');
  } finally {
    await page.close();
    await browser.close();
    await new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  }
});

test('restores URL state, removes the floating search bar, and supports table return plus minimum navigation', { timeout: 30_000 }, async (context) => {
  const browserConfig = await resolveBrowser(context, 'the URL, table-return, and minimum-navigation UI test');
  if (!browserConfig) return;
  const validData = await readFixture('prices.json');
  const initialCountry = validData.countries.find(({ nameZh }) => nameZh) || validData.countries[0];
  const params = new URLSearchParams({
    tier: validData.tiers.at(-1).id,
    sort: 'tier',
    dir: 'asc',
    q: initialCountry.nameZh || initialCountry.country,
    region: initialCountry.region,
    compare: validData.countries.slice(0, 2).map(({ country }) => country).join(',')
  });
  const server = await startServer();
  const { port } = server.address();
  const browser = await browserConfig.browserType.launch(browserConfig.launchOptions);
  const page = await browser.newPage({ viewport: { width: 1365, height: 760 } });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.route('https://**/*', (route) => route.abort());
  await installEmbeddedPriceFixture(page, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify(validData)
  }));
  try {
    await page.goto(`http://127.0.0.1:${port}/?${params}`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => document.querySelector('#marketCount')?.textContent !== '--');
    assert.equal(await page.locator('#searchInput').inputValue(), initialCountry.nameZh || initialCountry.country);
    assert.equal(await page.locator('#regionSelect').inputValue(), initialCountry.region);
    assert.equal(new URL(page.url()).searchParams.has('q'), false, 'free-text search terms must not remain in a shareable URL');
    assert.equal(new URL(page.url()).searchParams.has('compare'), false, 'legacy comparison state should be removed from the URL');
    assert.equal(await page.locator('#compareDock, #compareDialog, .compare-column, .compare-cell, .row-compare-button').count(), 0);
    assert.equal(
      await page.locator('#compactControls, #compactSearchInput, #compactSortButton').count(),
      0,
      'the floating search and sort toolbar should be removed'
    );

    const initialTier = params.get('tier');
    const initialMinimumCard = page.locator(`#minimumSummary .minimum-card[data-tier="${initialTier}"]`);
    assert.equal(await initialMinimumCard.getAttribute('aria-pressed'), null);
    assert.equal(await initialMinimumCard.evaluate((card) => card.classList.contains('is-active-tier')), false);
    assert.equal(await page.locator('#minimumSummary .minimum-card[aria-pressed]').count(), 0);
    assert.equal(await page.locator('#minimumSummary .minimum-card.is-active-tier').count(), 0);

    const alternateTier = validData.tiers.find(({ id }) => id !== initialTier).id;
    const alternateMinimumCard = page.locator(`#minimumSummary .minimum-card[data-tier="${alternateTier}"]`);
    await page.locator(`th[data-tier="${alternateTier}"] button`).click();
    assert.equal(await page.locator(`th[data-tier="${alternateTier}"]`).getAttribute('aria-sort'), 'ascending');
    assert.equal(new URL(page.url()).searchParams.has('sort'), false);
    assert.equal(new URL(page.url()).searchParams.has('dir'), false);
    assert.equal(await alternateMinimumCard.getAttribute('aria-pressed'), null);
    assert.equal(await alternateMinimumCard.evaluate((card) => card.classList.contains('is-active-tier')), false);
    assert.equal(await page.locator('#minimumSummary .minimum-card[aria-pressed]').count(), 0);
    assert.equal(await page.locator('#minimumSummary .minimum-card.is-active-tier').count(), 0);

    await page.locator(`th[data-tier="${alternateTier}"] button`).click();
    assert.equal(await page.locator(`th[data-tier="${alternateTier}"]`).getAttribute('aria-sort'), 'descending');
    assert.equal(new URL(page.url()).searchParams.get('dir'), 'desc');
    assert.equal(await alternateMinimumCard.getAttribute('aria-pressed'), null);
    assert.equal(await alternateMinimumCard.evaluate((card) => card.classList.contains('is-active-tier')), false);
    assert.equal(await page.locator('#minimumSummary .minimum-card[aria-pressed]').count(), 0);

    await page.locator('button[data-sort="country"]').click();
    assert.equal(await page.locator('#minimumSummary .minimum-card[aria-pressed]').count(), 0);
    assert.equal(new URL(page.url()).searchParams.get('sort'), 'country');
    assert.equal(new URL(page.url()).searchParams.has('dir'), false);
    assert.equal(new URL(page.url()).searchParams.get('tier'), alternateTier, 'country sorting must retain the selected comparison tier');
    await page.locator('button[data-sort="country"]').click();
    assert.equal(await page.locator('th:has(button[data-sort="country"])').getAttribute('aria-sort'), 'descending');
    assert.equal(new URL(page.url()).searchParams.get('dir'), 'desc');
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => document.querySelector('#marketCount')?.textContent !== '--');
    assert.equal(await page.locator('th:has(button[data-sort="country"])').getAttribute('aria-sort'), 'descending');
    assert.equal(new URL(page.url()).searchParams.get('sort'), 'country');
    assert.equal(new URL(page.url()).searchParams.get('dir'), 'desc');

    await page.locator('#searchInput').fill('');
    await page.locator('#regionSelect').selectOption('all');
    await page.waitForFunction((count) => document.querySelectorAll('#priceRows tr[data-market-id]').length === count, validData.countries.length);

    const backToTableButton = page.locator('#backToTableButton');
    assert.equal(await backToTableButton.count(), 1);
    assert.equal(await backToTableButton.getAttribute('aria-hidden'), 'true');
    await page.evaluate(() => {
      scrollTo(0, document.scrollingElement?.scrollHeight ?? 0);
      document.querySelector('#backToTableButton')?.focus({ preventScroll: true });
    });
    await page.waitForFunction(() => {
      const button = document.querySelector('#backToTableButton');
      return button?.classList.contains('is-visible') && button.getAttribute('aria-hidden') === 'false';
    });
    await backToTableButton.click();
    assert.equal(await page.locator('#priceWorkspace').evaluate((element) => document.activeElement === element), true, 'table return should move keyboard focus to the visible workspace');
    await page.waitForFunction(() => {
      const toolbar = document.querySelector('.workspace-toolbar');
      if (!toolbar) return false;
      const top = toolbar.getBoundingClientRect().top;
      return top >= -1 && top <= 2;
    });

    await page.locator('#searchInput').fill(initialCountry.nameZh || initialCountry.country);
    await page.locator('#regionSelect').selectOption(initialCountry.region);
    await page.waitForFunction(() => document.querySelectorAll('#priceRows tr[data-market-id]').length === 1);
    const minimumCard = page.locator('#minimumSummary .minimum-card').filter({ hasText: '200 GB' });
    const minimumTier = await minimumCard.getAttribute('data-tier');
    const minimumMarketId = await minimumCard.getAttribute('data-market-id');
    await minimumCard.click();
    assert.equal(minimumTier, '200GB');
    assert.equal(new URL(page.url()).searchParams.get('tier'), '200GB');
    assert.equal(new URL(page.url()).searchParams.has('sort'), false);
    assert.equal(new URL(page.url()).searchParams.has('dir'), false);
    assert.equal(new URL(page.url()).searchParams.has('q'), false);
    assert.equal(new URL(page.url()).searchParams.has('region'), false);
    assert.equal(await page.locator('#searchInput').inputValue(), '');
    assert.equal(await page.locator('#regionSelect').inputValue(), 'all');
    assert.equal(await page.locator(`th[data-tier="${minimumTier}"]`).getAttribute('aria-sort'), 'ascending');
    assert.equal(await minimumCard.getAttribute('aria-pressed'), null);
    assert.equal(await minimumCard.evaluate((card) => card.classList.contains('is-active-tier')), false);
    assert.equal(await page.locator('#minimumSummary .minimum-card[aria-pressed]').count(), 0);
    assert.equal(await page.locator('#minimumSummary .minimum-card.is-active-tier').count(), 0);
    await page.waitForFunction(({ marketId, tierId }) => {
      const row = [...document.querySelectorAll('#priceRows tr[data-market-id]')].find((item) => item.dataset.marketId === marketId);
      if (!row) return false;
      const cell = row.querySelector(`.price-cell[data-tier="${tierId}"]`);
      const historyButton = row.querySelector('.country-history-button');
      if (!cell || !historyButton) return false;
      const rowRect = row.getBoundingClientRect();
      const cellRect = cell.getBoundingClientRect();
      const rowCenter = rowRect.top + rowRect.height / 2;
      const fullyVisible = rowRect.top >= 0 && rowRect.bottom <= innerHeight;
      const meaningfullyPositioned = rowCenter >= innerHeight * 0.25 && rowCenter <= innerHeight * 0.75;
      const targetCellVisible = cellRect.right > 0 && cellRect.left < innerWidth;
      const focused = document.activeElement === historyButton;
      const highlighted = row.classList.contains('is-highlighted');
      return fullyVisible && meaningfullyPositioned && targetCellVisible && focused && highlighted;
    }, { marketId: minimumMarketId, tierId: minimumTier });
  } finally {
    await page.close();
    await browser.close();
    await new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  }
});


test('embedded hydration retains static nodes, stays independent of data requests, and records startup evidence', { timeout: 30000 }, async context => {
  const session = await snapshotSession(context, 'static-node and startup evidence', { width: 1024 });
  if (!session) return;
  const { page, browser, data, url, mainRequests, errors } = session;
  let release;
  const held = new Promise(resolve => { release = resolve; });
  await page.route('**/script.js?v=*', async route => { await held; await route.continue(); });
  try {
    await page.goto(url, { waitUntil: 'commit' });
    await page.waitForSelector('#priceRows tr[data-market-id]');
    assert.equal(await page.locator('#priceRows tr[data-market-id]').count(), data.countries.length);
    assert.equal(await page.locator('.minimum-card').count(), data.tiers.length);
    await page.locator('#priceRows tr[data-market-id]').first().evaluate(row => { row.dataset.renderMarker = 'static'; });
    const before = await page.locator('#minimumSummary').boundingBox();
    await page.evaluate(() => { window.__moduleReleasedAt = performance.now(); });
    release();
    await waitForSnapshot(page);
    const evidence = await page.evaluate(() => ({
      interactiveAfterModuleReleaseMs: performance.now() - window.__moduleReleasedAt,
      resourceCount: performance.getEntriesByType('resource').length,
      mainDataRequests: performance.getEntriesByType('resource').filter(entry => /\/data\/prices\.json/.test(entry.name)).length,
      optionalHistoryRequests: performance.getEntriesByType('resource').filter(entry => /\/data\/(?:history|minimum-history)\.json/.test(entry.name)).length,
      transferBytes: performance.getEntriesByType('resource').reduce((sum, entry) => sum + entry.transferSize, 0),
      rows: document.querySelectorAll('#priceRows tr[data-market-id]').length,
      embeddedBytes: new TextEncoder().encode(document.querySelector('#icloud-price-data').textContent).byteLength
    }));
    console.log('[embedded-startup-evidence] ' + JSON.stringify({ browser: BROWSER_UNDER_TEST, ...evidence }));
    assert.equal(await page.locator('[data-render-marker="static"]').count(), 1, 'identical embedded snapshot must not rebuild static rows');
    const after = await page.locator('#minimumSummary').boundingBox();
    assert.ok(before && after && Math.abs(before.height - after.height) <= 2);
    assert.equal(evidence.mainDataRequests, 0);
    assert.equal(evidence.optionalHistoryRequests, 0);
    assert.ok(evidence.embeddedBytes > 0 && evidence.embeddedBytes <= 1024 * 1024);
    assert.deepEqual(mainRequests, []);
    assert.deepEqual(errors, []);
  } finally { release(); await browser.close(); }
});

test('validated embedded data rebuilds inconsistent static table labels and missing static rows', { timeout: 30000 }, async context => {
  const data = await readFixture('prices.json');
  const shell = await snapshotHtml(data);
  for (const mode of ['label', 'missing rows']) {
    const session = await snapshotSession(context, 'embedded DOM reconciliation', { width: 1024 });
    if (!session) return;
    const { page, browser, url, mainRequests } = session;
    const html = mode === 'label'
      ? shell.replace(/(<span class="country-name">)[^<]+/, '$1错误静态标签')
      : shell.replace(/(<tbody id="priceRows">)[\s\S]*?(<\/tbody>)/, '$1$2');
    await page.route(target => target.pathname === '/', route => route.fulfill({ contentType: 'text/html', body: html }));
    try {
      await page.goto(url, { waitUntil: 'domcontentloaded' });
      await waitForSnapshot(page);
      assert.equal(await page.locator('#priceRows tr[data-market-id]').count(), data.countries.length);
      assert.doesNotMatch(await page.locator('#priceRows').textContent(), /错误静态标签/);
      for (const country of data.countries) assert.equal(await page.locator('tr[data-market-id="' + country.marketId + '"] .country-name').textContent(), country.nameZh || country.country);
      assert.deepEqual(mainRequests, []);
    } finally { await browser.close(); }
  }
});

test('does not depend on browser storage for static hydration or controls', { timeout: 30_000 }, async (context) => {
  const browserConfig = await resolveBrowser(context, 'the storage-disabled UI test');
  if (!browserConfig) return;
  const validData = await readFixture('prices.json');
  const server = await startServer();
  const { port } = server.address();
  const browser = await browserConfig.browserType.launch(browserConfig.launchOptions);
  const page = await browser.newPage({ viewport: { width: 1024, height: 768 } });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  await page.addInitScript(() => {
    for (const method of ['getItem', 'setItem', 'removeItem']) {
      Object.defineProperty(Storage.prototype, method, {
        configurable: true,
        value() { throw new Error(`storage-disabled:${method}`); }
      });
    }
  });
  await page.route('https://**/*', (route) => {
    if (route.request().url().startsWith('https://www.googletagmanager.com/')) {
      return route.fulfill({ status: 200, contentType: 'text/javascript', body: '' });
    }
    return route.abort();
  });
  await installEmbeddedPriceFixture(page, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify(validData)
  }));
  try {
    await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction((count) => document.querySelectorAll('#priceRows tr[data-market-id]').length === count, validData.countries.length);
    await page.waitForFunction(() => document.querySelector('#loadStatus')?.hidden === true);
    assert.equal(await page.locator('#searchInput').isEnabled(), true);
    assert.equal(await page.locator('#regionSelect').isEnabled(), true);
    assert.equal(await page.locator('button[data-sort-tier]:visible').first().isEnabled(), true);
    const country = validData.countries[0];
    await page.locator('#searchInput').fill(country.nameZh || country.country);
    await page.locator('#regionSelect').selectOption(country.region);
    await page.waitForFunction(() => document.querySelectorAll('#priceRows tr[data-market-id]').length === 1);
    await page.locator('button[data-sort-tier]:visible').first().click();
    assert.equal(await page.locator('#priceRows tr[data-market-id]').count(), 1);
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
    await browser.close();
    await new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  }
});


test('optional history still rejects redirects, oversized bytes and malformed UTF-8', { timeout: 30000 }, async context => {
  for (const mode of ['redirect', 'oversized', 'invalid UTF-8']) {
    const session = await snapshotSession(context, 'optional history transport safety');
    if (!session) return;
    const { page, browser, url, mainRequests } = session;
    let redirected = false;
    page.on('request', request => { if (request.url().includes('/__history_redirect_target')) redirected = true; });
    if (mode === 'redirect') await page.setExtraHTTPHeaders({ 'x-icloud-test-history-response': 'redirect' });
    else await page.route('**/data/history.json*', route => route.fulfill({
      contentType: 'application/json',
      body: mode === 'oversized' ? ' '.repeat(8 * 1024 * 1024 + 1) : Buffer.from([0xff, 0xfe, 0xfd])
    }));
    try {
      await page.goto(url, { waitUntil: 'domcontentloaded' });
      await waitForSnapshot(page);
      const dates = await page.locator('#updatedAt, #fxStatus, #applePublishedDate').allTextContents();
      await page.locator('.country-history-button').first().click();
      await page.waitForFunction(() => document.querySelector('#historySubtitle').textContent.includes('历史暂无法读取'));
      assert.equal(redirected, false);
      assert.equal(await page.locator('#searchInput').isEnabled(), true);
      assert.deepEqual(await page.locator('#updatedAt, #fxStatus, #applePublishedDate').allTextContents(), dates);
      assert.deepEqual(mainRequests, []);
    } finally { await browser.close(); }
  }
});

async function waitForInteractiveMinimumCards(page) {
  await page.waitForFunction(() => {
    const cards = [...document.querySelectorAll('#minimumSummary .minimum-card')];
    return cards.length > 0 && cards.every((card) => !card.disabled);
  });
}

async function assertMinimumCardsNeutral(page) {
  assert.equal(await page.locator('#minimumSummary .minimum-card').count() > 0, true);
  assert.equal(await page.locator('#minimumSummary .minimum-card.is-active-tier').count(), 0);
  assert.equal(await page.locator('#minimumSummary .minimum-card[aria-pressed]').count(), 0);
}

async function assertMinimumNavigation(page, marketId, tierId) {
  const parsed = new URL(page.url());
  assert.equal(parsed.searchParams.get('tier'), tierId);
  assert.equal(parsed.searchParams.has('q'), false);
  assert.equal(parsed.searchParams.has('sort'), false);
  assert.equal(parsed.searchParams.has('dir'), false);
  assert.equal(parsed.searchParams.has('region'), false);
  assert.equal(await page.locator('#searchInput').inputValue(), '');
  assert.equal(await page.locator('#regionSelect').inputValue(), 'all');
  assert.equal(await page.locator('th[data-tier="' + tierId + '"]').getAttribute('aria-sort'), 'ascending');
  assert.equal(await page.locator('#minimumSummary .minimum-card[aria-pressed]').count(), 0);
  assert.equal(await page.locator('#minimumSummary .minimum-card.is-active-tier').count(), 0);
  await page.waitForFunction(({ marketId, tierId }) => {
    const row = [...document.querySelectorAll('#priceRows tr[data-market-id]')].find((item) => item.dataset.marketId === marketId);
    if (!row) return false;
    const cell = row.querySelector(`.price-cell[data-tier="${tierId}"]`);
    const historyButton = row.querySelector('.country-history-button');
    if (!cell || !historyButton) return false;
    const rowRect = row.getBoundingClientRect();
    const cellRect = cell.getBoundingClientRect();
    const rowCenter = rowRect.top + rowRect.height / 2;
    const fullyVisible = rowRect.top >= 0 && rowRect.bottom <= innerHeight;
    const meaningfullyPositioned = rowCenter >= innerHeight * 0.25 && rowCenter <= innerHeight * 0.75;
    const targetCellVisible = cellRect.right > 0 && cellRect.left < innerWidth;
    const focused = document.activeElement === historyButton;
    const highlighted = row.classList.contains('is-highlighted');
    return fullyVisible && meaningfullyPositioned && targetCellVisible && focused && highlighted;
  }, { marketId, tierId });
  const row = page.locator('#priceRows tr[data-market-id="' + marketId + '"]');
  assert.equal(await row.evaluate((element) => element.classList.contains('is-highlighted')), true);
  assert.equal(await row.locator('.price-cell[data-tier="' + tierId + '"]').evaluate((cell) => cell.classList.contains('is-minimum')), true);
}

test('home canonicalizes to the explicit default 200GB tier while minimum actions stay neutral', { timeout: 30_000 }, async (context) => {
  const browserConfig = await resolveBrowser(context, 'the explicit-default minimum action regression');
  if (!browserConfig) return;
  const validData = await readFixture('prices.json');
  const server = await startServer();
  const { port } = server.address();
  const browser = await browserConfig.browserType.launch(browserConfig.launchOptions);
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  try {
    await page.goto('http://127.0.0.1:' + port + '/', { waitUntil: 'domcontentloaded' });
    await waitForInteractiveMinimumCards(page);
    assert.equal(new URL(page.url()).search, '?tier=200GB');
    assert.equal(await page.locator('th[data-tier="200GB"]').getAttribute('aria-sort'), 'ascending');
    assert.match(await page.locator('#resultSummary').textContent(), /200 GB 从低到高/);
    await assertMinimumCardsNeutral(page);
    const expectedWinner = validData.countries
      .filter((country) => country.plans['200GB']?.cnyRank === 1)
      .sort((first, second) => first.marketId.localeCompare(second.marketId, 'en'))[0]?.marketId;
    assert.ok(expectedWinner);
    assert.equal(await page.locator('#priceRows tr[data-market-id]').first().getAttribute('data-market-id'), expectedWinner);
  } finally {
    await page.close();
    await browser.close();
    await new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  }
});

test('manual sorting does not activate minimum cards', { timeout: 30_000 }, async (context) => {
  const browserConfig = await resolveBrowser(context, 'the manual-sort minimum action regression');
  if (!browserConfig) return;
  const validData = await readFixture('prices.json');
  const server = await startServer();
  const { port } = server.address();
  const browser = await browserConfig.browserType.launch(browserConfig.launchOptions);
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  try {
    await page.goto('http://127.0.0.1:' + port + '/', { waitUntil: 'domcontentloaded' });
    await waitForInteractiveMinimumCards(page);
    const nonDefaultTier = validData.tiers.find(({ id }) => id !== '200GB').id;
    await page.locator(`th[data-tier="${nonDefaultTier}"] button`).click();
    assert.equal(await page.locator(`th[data-tier="${nonDefaultTier}"]`).getAttribute('aria-sort'), 'ascending');
    await assertMinimumCardsNeutral(page);
    await page.locator('button[data-sort="country"]').click();
    assert.equal(await page.locator('th:has(button[data-sort="country"])').getAttribute('aria-sort'), 'ascending');
    await assertMinimumCardsNeutral(page);
  } finally {
    await page.close();
    await browser.close();
    await new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  }
});

test('minimum-card click clears conflicting filters and reveals the target market on desktop', { timeout: 30_000 }, async (context) => {
  const browserConfig = await resolveBrowser(context, 'the minimum-card desktop navigation regression');
  if (!browserConfig) return;
  const server = await startServer();
  const { port } = server.address();
  const browser = await browserConfig.browserType.launch(browserConfig.launchOptions);
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  try {
    await page.goto('http://127.0.0.1:' + port + '/?tier=2TB&sort=country&dir=desc&region=Asia%20Pacific&q=Japan', { waitUntil: 'domcontentloaded' });
    await waitForInteractiveMinimumCards(page);
    const card = page.locator('#minimumSummary .minimum-card[data-tier="200GB"]');
    const marketId = await card.getAttribute('data-market-id');
    await card.click();
    await assertMinimumNavigation(page, marketId, '200GB');
  } finally {
    await page.close();
    await browser.close();
    await new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  }
});

test('minimum-card navigation works on mobile for a non-default tier', { timeout: 30_000 }, async (context) => {
  const browserConfig = await resolveBrowser(context, 'the minimum-card mobile navigation regression');
  if (!browserConfig) return;
  const server = await startServer();
  const { port } = server.address();
  const browser = await browserConfig.browserType.launch(browserConfig.launchOptions);
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  try {
    await page.goto('http://127.0.0.1:' + port + '/', { waitUntil: 'domcontentloaded' });
    await waitForInteractiveMinimumCards(page);
    const card = page.locator('#minimumSummary .minimum-card[data-tier="50GB"]');
    const marketId = await card.getAttribute('data-market-id');
    await card.click();
    await assertMinimumNavigation(page, marketId, '50GB');
    assert.equal(await page.locator('#mobileTierControl button[data-tier="50GB"]').getAttribute('aria-pressed'), 'true');
  } finally {
    await page.close();
    await browser.close();
    await new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  }
});

test('minimum-card controls stay enabled after returning to default home', { timeout: 30_000 }, async (context) => {
  const browserConfig = await resolveBrowser(context, 'the minimum-card brand-navigation regression');
  if (!browserConfig) return;
  const server = await startServer();
  const { port } = server.address();
  const browser = await browserConfig.browserType.launch(browserConfig.launchOptions);
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const origin = 'http://127.0.0.1:' + port;
  try {
    await page.goto(origin + '/?tier=2TB', { waitUntil: 'domcontentloaded' });
    await waitForInteractiveMinimumCards(page);
    await page.locator('.app-brand').click();
    await page.waitForURL((url) => url.origin === origin && url.pathname === '/' && url.search === '?tier=200GB');
    await waitForInteractiveMinimumCards(page);
    assert.equal(await page.locator('th[data-tier="200GB"]').getAttribute('aria-sort'), 'ascending');
    await assertMinimumCardsNeutral(page);
    const card = page.locator('#minimumSummary .minimum-card[data-tier="50GB"]');
    const marketId = await card.getAttribute('data-market-id');
    await card.click();
    await assertMinimumNavigation(page, marketId, '50GB');
  } finally {
    await page.close();
    await browser.close();
    await new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  }
});

test('keeps mobile ranking visible and UX fallbacks stable', { timeout: 60_000 }, async (context) => {
  const browserConfig = await resolveBrowser(context, 'the mobile ranking and UX regression test');
  if (!browserConfig) return;
  const data = await readFixture('prices.json');
  // Pending-name behavior is a fixture, not a requirement on production translations.
  const fallbackCountry = data.countries.find(({ marketId }) => !['us', 'jp'].includes(marketId));
  assert.ok(fallbackCountry);
  fallbackCountry.nameZh = fallbackCountry.country;
  const server = await startServer();
  const { port } = server.address();
  const browser = await browserConfig.browserType.launch(browserConfig.launchOptions);
  try {
    for (const viewport of [
      { width: 641, height: 844, minimumColumns: 5 },
      { width: 390, height: 844, minimumColumns: 3 },
      { width: 320, height: 720, minimumColumns: 2 }
    ]) {
      const page = await browser.newPage({ viewport: { width: viewport.width, height: viewport.height } });
      await page.route('https://**/*', (route) => {
        if (route.request().url().startsWith('https://www.googletagmanager.com/')) {
          return route.fulfill({ status: 200, contentType: 'text/javascript', body: '' });
        }
        return route.abort();
      });
      await installEmbeddedPriceFixture(page, route => route.fulfill({ json: data }));
      try {
        await page.goto('http://127.0.0.1:' + port + '/', { waitUntil: 'domcontentloaded' });
        await page.waitForFunction((count) => document.querySelectorAll('#priceRows tr[data-market-id]').length === count, data.countries.length);
        await page.waitForFunction(() => document.querySelector('#loadStatus')?.hidden === true);

        const firstHistoryButton = page.locator('#priceRows tr[data-market-id] .country-history-button').first();
        const rankBadge = firstHistoryButton.locator('.mobile-rank');
        const rankCue = await firstHistoryButton.evaluate((button) => {
          const name = button.querySelector('.country-name').getBoundingClientRect();
          const subtitle = button.querySelector('.country-name-en')?.getBoundingClientRect();
          const rank = button.querySelector('.mobile-rank').getBoundingClientRect();
          return {
            nameBottom: name.bottom,
            rankTop: rank.top,
            subtitleCenter: subtitle ? (subtitle.top + subtitle.bottom) / 2 : null,
            rankCenter: (rank.top + rank.bottom) / 2
          };
        });
        assert.equal(await rankBadge.isVisible(), true, String(viewport.width) + 'px must expose the current rank or sequence');
        assert.match((await rankBadge.textContent()).trim(), /^\d+|—$/, String(viewport.width) + 'px rank badge must contain the current rank or sequence');
        assert.ok(rankCue.rankTop >= rankCue.nameBottom - 1, String(viewport.width) + 'px rank badge must sit below the primary country name');
        if (rankCue.subtitleCenter !== null) {
          assert.ok(Math.abs(rankCue.rankCenter - rankCue.subtitleCenter) <= 3,
            String(viewport.width) + 'px rank badge should be vertically centered with the subtitle row');
        }

        const countryColumnShare = await page.locator('.price-table').evaluate((table) => {
          const row = table.querySelector('#priceRows tr[data-market-id]');
          const countryCell = row?.cells?.[1];
          if (!countryCell) return 0;
          return countryCell.getBoundingClientRect().width / table.getBoundingClientRect().width;
        });
        const countryColumnRange = viewport.width <= 640 ? [0.46, 0.49] : [0.45, 0.47];
        assert.ok(
          countryColumnShare >= countryColumnRange[0] && countryColumnShare <= countryColumnRange[1],
          String(viewport.width) + 'px country column should follow its responsive width rule'
        );

        const minimumColumns = await page.locator('#minimumSummary').evaluate((element) => (
          getComputedStyle(element).gridTemplateColumns.trim().split(/\s+/).filter(Boolean).length
        ));
        assert.equal(minimumColumns, viewport.minimumColumns, String(viewport.width) + 'px minimum-price cards should use the intended compact grid');

        await page.locator('#searchInput').fill('us');
        await page.waitForFunction((id) => document.querySelector('#priceRows tr[data-market-id]')?.dataset.marketId === id, 'us');
        assert.equal(await page.locator('#priceRows tr[data-market-id]').first().getAttribute('data-market-id'), 'us', 'exact marketId search must outrank substring matches such as Russia');

        await page.locator('#searchInput').fill('jp');
        await page.waitForFunction((id) => document.querySelector('#priceRows tr[data-market-id]')?.dataset.marketId === id, 'jp');
        assert.equal(await page.locator('#priceRows tr[data-market-id]').first().getAttribute('data-market-id'), 'jp');

        await page.locator('#searchInput').fill(fallbackCountry.country);
        await page.waitForFunction((id) => document.querySelector('#priceRows tr[data-market-id]')?.dataset.marketId === id, fallbackCountry.marketId);
        assert.equal((await page.locator('#priceRows .country-name-en').first().textContent()).trim(), fallbackCountry.currency, 'pending Chinese names must keep the currency subtitle after dynamic rendering');

        const layout = await page.evaluate(() => ({
          documentWidth: document.documentElement.scrollWidth,
          viewportWidth: document.documentElement.clientWidth
        }));
        assert.ok(layout.documentWidth <= layout.viewportWidth + 1, String(viewport.width) + 'px page must not gain horizontal overflow');
      } finally {
        await page.close();
      }
    }
  } finally {
    await browser.close();
  }
});


test('prioritizes exact market IDs without hiding partial matches and distinguishes mobile sequence numbers', { timeout: 30_000 }, async (context) => {
  const browserConfig = await resolveBrowser(context, 'search priority and mobile sequence regression coverage');
  if (!browserConfig) return;
  const server = await startServer();
  const { port } = server.address();
  const browser = await browserConfig.browserType.launch(browserConfig.launchOptions);
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await page.route('https://**/*', (route) => {
    if (route.request().url().startsWith('https://www.googletagmanager.com/')) return route.fulfill({ status: 200, contentType: 'text/javascript', body: '' });
    return route.abort();
  });
  try {
    await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => document.querySelectorAll('#priceRows tr[data-market-id]').length > 0);
    const search = page.locator('#searchInput');

    await search.fill('us');
    await page.waitForFunction(() => document.querySelector('#priceRows tr[data-market-id]')?.dataset.marketId === 'us');
    const usResults = page.locator('#priceRows tr[data-market-id]');
    assert.equal(await usResults.first().getAttribute('data-market-id'), 'us');
    assert.ok(await usResults.count() > 1);
    assert.match(await page.locator('#priceRows').innerText(), /Russia/);

    await search.fill('rus');
    await page.waitForFunction(() => document.querySelector('#priceRows')?.textContent?.includes('Russia'));
    assert.match(await page.locator('#priceRows').innerText(), /Russia/);

    await search.fill('大利');
    await page.waitForFunction(() => document.querySelector('#priceRows')?.textContent?.includes('澳大利亚'));
    assert.match(await page.locator('#priceRows').innerText(), /澳大利亚/);

    const priceRows = page.locator('#priceRows tr[data-market-id]');
    const expectIds = async (query, expected) => {
      await search.fill(query);
      const targetIds = [...expected].sort();
      await page.waitForFunction(ids => {
        const visibleIds = [...document.querySelectorAll('#priceRows tr[data-market-id]')]
          .map(row => row.dataset.marketId).sort();
        return JSON.stringify(visibleIds) === JSON.stringify(ids);
      }, targetIds);
      assert.deepEqual((await priceRows.evaluateAll(rows => rows.map(row => row.dataset.marketId))).sort(), targetIds);
    };
    const prices = await readFixture('prices.json');
    await expectIds('EUR', prices.countries.filter(country => country.currency === 'EUR').map(country => country.marketId));
    await expectIds('UK', ['gb']);
    await expectIds('South Korea', ['kr']);

    await search.fill('');
    await page.locator('button[data-sort="country"]').click();
    await page.waitForFunction(() => document.querySelector('.mobile-rank')?.textContent === '序1');
    assert.deepEqual(
      await page.locator('#priceRows .mobile-rank').evaluateAll((nodes) => nodes.slice(0, 3).map((node) => node.textContent)),
      ['序1', '序2', '序3']
    );
    assert.equal(await page.locator('#rankHeaderLabel > span[aria-hidden="true"]').innerText(), '序号');
    const sequenceLayout = await page.locator('#priceRows .country-history-button').evaluateAll((buttons) => (
      buttons.slice(0, 40).map((button) => {
        const nameElement = button.querySelector('.country-name');
        const rankElement = button.querySelector('.mobile-rank');
        const name = nameElement.getBoundingClientRect();
        const rank = rankElement.getBoundingClientRect();
        return {
          overlap: Math.max(0, Math.min(name.right, rank.right) - Math.max(name.left, rank.left))
            * Math.max(0, Math.min(name.bottom, rank.bottom) - Math.max(name.top, rank.top)),
          nameGridRow: getComputedStyle(nameElement).gridRowStart,
          rankGridRow: getComputedStyle(rankElement).gridRowStart
        };
      })
    ));
    assert.ok(sequenceLayout.every(({ overlap, nameGridRow, rankGridRow }) => (
      overlap === 0 && nameGridRow === '1' && rankGridRow === '2'
    )), 'mobile country sorting must keep sequence badges out of the primary country-name row');

    await page.locator('button[data-sort-tier="200GB"]').click();
    await page.waitForFunction(() => document.querySelector('.mobile-rank')?.textContent === '1');
    assert.equal((await page.locator('#priceRows .mobile-rank').first().innerText()).startsWith('序'), false);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1), true);
  } finally {
    await browser.close();
    await server.close(() => {});
  }
});


test('normalizes compatibility search and exposes mobile rank semantics', { timeout: 30_000 }, async (context) => {
  const browserConfig = await resolveBrowser(context, 'the search normalization and mobile accessibility regression test');
  if (!browserConfig) return;
  const server = await startServer();
  const { port } = server.address();
  const browser = await browserConfig.browserType.launch(browserConfig.launchOptions);
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await page.route('https://**/*', (route) => route.abort());
  try {
    await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => document.querySelectorAll('#priceRows tr[data-market-id]').length > 0);
    const search = page.locator('#searchInput');

    await search.fill('ＵＳ');
    await page.waitForFunction(() => document.querySelector('#priceRows tr[data-market-id]')?.dataset.marketId === 'us');
    assert.equal(await page.locator('#priceRows tr[data-market-id]').first().getAttribute('data-market-id'), 'us');

    await search.fill('Americas');
    await page.waitForFunction(() => document.querySelector('#priceRows tr[data-market-id="us"]'));
    assert.equal(await page.locator('#priceRows tr[data-market-id="us"]').count(), 1);
    assert.equal(await page.locator('#priceRows tr[data-market-id="ng"]').count(), 0);

    await search.fill('Asia Pacific');
    await page.waitForFunction(() => document.querySelector('#priceRows tr[data-market-id="jp"]'));
    assert.equal(await page.locator('#priceRows tr[data-market-id="jp"]').count(), 1);
    assert.equal(await page.locator('#priceRows tr[data-market-id="ng"]').count(), 0);

    await search.fill('');
    const rankText = page.locator('#priceRows .mobile-rank-sr').first();
    assert.match((await rankText.textContent()).trim(), /^全球价格排名第 \d+$/);
    assert.notEqual(await rankText.evaluate((element) => getComputedStyle(element).display), 'none');

    await page.locator('button[data-sort="country"]').click();
    await page.waitForFunction(() => document.querySelector('#priceRows .mobile-rank-sr')?.textContent === '当前列表序号第 1');
    assert.equal((await page.locator('#priceRows .mobile-rank-sr').first().textContent()).trim(), '当前列表序号第 1');
  } finally {
    await browser.close();
    await server.close(() => {});
  }
});

async function minimumHistoryTestPage(context, { width = 390, historyRoute } = {}) {
  const config = await resolveBrowser(context, 'minimum history');
  if (!config) return null;
  const browser = await config.browserType.launch(config.launchOptions);
  const page = await browser.newPage({viewport:{width,height:860}});
  const data = await readFixture('prices.json');
  await page.addInitScript((now) => { Date.now = () => now; }, Date.parse(data.generatedAt) + 3600000);
  await page.route('https://**/*', route => route.fulfill({status:200,contentType:'text/javascript',body:''}));
  if (historyRoute) await page.route('**/data/minimum-history.json*',historyRoute);
  const server = await startServer();
  await page.goto(`http://127.0.0.1:${server.address().port}/`, {waitUntil:'domcontentloaded'});
  await page.waitForFunction(() => !document.querySelector('#searchInput').disabled && document.querySelector('.minimum-card:not(:disabled)'));
  return {page,browser,data};
}

test('minimum history defaults to one dense timeline, filters optionally, and stays mobile safe', {timeout:60000}, async(context) => {
  const history = await readFixture('minimum-history.json');
  const allChanges = [...history.events]
    .filter((event) => event.kind === 'change')
    .sort((first, second) => Date.parse(second.at) - Date.parse(first.at));
  for (const width of [320,390,1280]) {
    let requests=0;
    const session=await minimumHistoryTestPage(context,{width,historyRoute:route=>{
      requests++;return route.fulfill({status:200,contentType:'application/json',body:JSON.stringify(history)});
    }});
    if (!session) return;
    const {page,browser,data}=session;
    const errors=[];page.on('pageerror',error=>errors.push(error.message));
    try {
      assert.equal(requests,0,'no history request on initial load');
      await page.locator('.minimum-card[data-tier="6TB"]').click();
      assert.equal(new URL(page.url()).searchParams.get('tier'),'6TB','card still sorts/navigates');
      assert.equal(await page.locator('#minimumHistoryDialog').count(),0,'card must not open history');

      await page.locator('#searchInput').fill('不会命中的搜索');
      await page.waitForFunction(() => document.querySelector('#resultSummary').textContent.includes('找到 0 个地区'));
      const before=await page.evaluate(()=>({url:location.href,query:document.querySelector('#searchInput').value,
        region:document.querySelector('#regionSelect').value,summary:document.querySelector('#resultSummary').textContent}));

      await page.locator('#minimumHistoryButton').click();
      await page.waitForFunction((count)=>document.querySelectorAll('#minimumHistoryEvents .minimum-history-event').length===count,allChanges.length);
      assert.equal(requests,1);
      assert.equal(await page.locator('#minimumHistoryTierFilter').inputValue(),'all','history must open on all capacities');
      assert.deepEqual(
        await page.locator('#minimumHistoryTierFilter option').allTextContents(),
        ['全部容量', ...data.tiers.map(({label})=>label)],
        'capacity is an optional filter, not a required navigation step'
      );
      assert.equal(
        await page.locator('#minimumHistoryToolbar').evaluate((toolbar) => toolbar.parentElement?.classList.contains('dialog-header')),
        true,
        'minimum-history filter belongs to the dialog header'
      );
      const headerLayout = await page.locator('#minimumHistoryDialog .dialog-header').evaluate((header) => {
        const title = header.querySelector('#minimumHistoryTitle').getBoundingClientRect();
        const toolbar = header.querySelector('#minimumHistoryToolbar').getBoundingClientRect();
        const close = header.querySelector('#closeMinimumHistory').getBoundingClientRect();
        return { titleTop:title.top, titleBottom:title.bottom, toolbarTop:toolbar.top, toolbarBottom:toolbar.bottom, closeTop:close.top };
      });
      if (width > 640) {
        assert.ok(Math.abs(headerLayout.titleTop - headerLayout.toolbarTop) < 12,
          'desktop history filter should share the title row');
      } else {
        assert.ok(headerLayout.toolbarTop >= headerLayout.titleBottom + 4,
          'mobile history filter should move below the title row');
      }
      assert.equal(await page.locator('#minimumHistoryCurrent').count(),0,'history must not duplicate current-minimum navigation');
      assert.equal(await page.locator('#minimumHistoryTierControl').count(),0,'segmented capacity navigation must be removed');
      assert.equal(await page.locator('.minimum-history-event').count(),allChanges.length);
      assert.deepEqual(
        await page.locator('.minimum-history-event').evaluateAll((items)=>items.map((item)=>item.dataset.tier)),
        allChanges.map((event)=>event.tier),
        'all-capacity timeline must be globally chronological'
      );
      assert.match(await page.locator('#minimumHistoryNote').textContent(),/此前并列最低的地区，更新后的金额可能已不同。缺失价格会注明。金额保留两位小数，显示相同不代表实际价格相同。/);
      const priceTransitions = await page.locator('.minimum-history-change').allTextContents();
      assert.ok(priceTransitions.includes('巴基斯坦（¥4.86） → 俄罗斯（¥4.86）'));
      assert.ok(priceTransitions.includes('台湾（¥189.96） → 墨西哥（¥189.67）'));
      assert.ok(priceTransitions.every(text=>!text.includes('¥190.36')&&!text.includes('¥4.87')),
        'prior-observation amounts must never appear as same-observation prices');
      const separatorLayout = await page.locator('#minimumHistoryDialog').evaluate((dialog) => {
        const list = dialog.querySelector('#minimumHistoryEvents');
        const events = [...dialog.querySelectorAll('.minimum-history-event')];
        const note = dialog.querySelector('#minimumHistoryNote');
        const content = dialog.querySelector('.history-list');
        return {
          listBorderTop: getComputedStyle(list).borderTopWidth,
          eventTopBorders: events.map((event) => getComputedStyle(event).borderTopWidth),
          eventBottomBorders: events.map((event) => getComputedStyle(event).borderBottomWidth),
          noteBorderTop: getComputedStyle(note).borderTopWidth,
          noteBackground: getComputedStyle(note).backgroundColor,
          contentPaddingTop: Number.parseFloat(getComputedStyle(content).paddingTop)
        };
      });
      assert.equal(separatorLayout.listBorderTop,'0px','history list must not add a redundant top divider');
      assert.equal(separatorLayout.noteBorderTop,'0px','history note must not add another horizontal divider');
      assert.ok(separatorLayout.eventBottomBorders.every((value)=>value==='0px'),'history rows must not each add a bottom divider');
      assert.equal(
        separatorLayout.eventTopBorders.filter((value)=>value!=='0px').length,
        Math.max(0, allChanges.length - 1),
        'only adjacent history rows should have separators'
      );
      assert.notEqual(separatorLayout.noteBackground,'rgba(0, 0, 0, 0)','history note should use a soft background instead of another rule');
      assert.ok(separatorLayout.contentPaddingTop <= 12,'minimum-history content should avoid excess empty space below the header');
      assert.match(await page.locator('#minimumHistoryStatus').textContent(), /记录截至/, 'history has one truthful cutoff date');
      assert.equal(await page.locator('.minimum-history-event details').count(),0);
      assert.equal(await page.getByText(/起始最低价|首次可核验记录/).count(),0);
      assert.match(await page.locator('.minimum-history-event').first().innerText(),/¥\d/);

      const filter=page.locator('#minimumHistoryTierFilter');
      await filter.focus();
      await filter.selectOption('50GB');
      const fiftyChanges=allChanges.filter((event)=>event.tier==='50GB');
      await page.waitForFunction((count)=>document.querySelectorAll('.minimum-history-event').length===count,fiftyChanges.length);
      assert.equal(await filter.evaluate((element)=>document.activeElement===element),true,'filter must retain keyboard focus');
      assert.equal(await page.locator('.minimum-history-event').count(),fiftyChanges.length);
      assert.deepEqual(await page.locator('.minimum-history-event').evaluateAll((items)=>items.map((item)=>item.dataset.tier)),fiftyChanges.map(()=> '50GB'));
      assert.deepEqual(await page.evaluate(()=>({url:location.href,query:document.querySelector('#searchInput').value,
        region:document.querySelector('#regionSelect').value,summary:document.querySelector('#resultSummary').textContent})),before,'history filtering cannot change the price table');

      await filter.selectOption('200GB');
      await page.waitForFunction(()=>document.querySelectorAll('.minimum-history-event').length===0);
      assert.match(await page.locator('#minimumHistoryEvents').textContent(),/暂无最低价变更记录/);

      await filter.selectOption('all');
      await page.waitForFunction((count)=>document.querySelectorAll('.minimum-history-event').length===count,allChanges.length);
      const layout=await page.locator('#minimumHistoryDialog').evaluate((dialog)=>({scrollWidth:dialog.scrollWidth,clientWidth:dialog.clientWidth}));
      assert.ok(layout.scrollWidth<=layout.clientWidth+1,`dialog must fit ${width}px`);

      const eventLayout=await page.locator('.minimum-history-event').first().evaluate((item)=>{
        const meta=item.querySelector('.minimum-history-event-meta').getBoundingClientRect();
        const change=item.querySelector('.minimum-history-change').getBoundingClientRect();
        const cause=item.querySelector('.minimum-history-cause').getBoundingClientRect();
        return {height:item.getBoundingClientRect().height,metaTop:meta.top,changeTop:change.top,causeTop:cause.top};
      });
      if(width>640){
        assert.ok(eventLayout.height<64,'desktop history should remain a compact single-row timeline');
        assert.ok(Math.abs(eventLayout.metaTop-eventLayout.changeTop)<10 && Math.abs(eventLayout.metaTop-eventLayout.causeTop)<10);
      }else{
        assert.ok(eventLayout.changeTop>eventLayout.metaTop,'mobile history should put the price transition on a second line');
        assert.ok(Math.abs(eventLayout.metaTop-eventLayout.causeTop)<10,'mobile metadata and cause should share the first line');
      }

      await page.keyboard.press('Escape');
      await page.waitForFunction(()=>!document.querySelector('#minimumHistoryDialog').open);
      assert.equal(await page.locator('#minimumHistoryButton').evaluate(el=>document.activeElement===el),true);
      assert.equal(page.url(),before.url);

      await page.locator('#minimumHistoryButton').click();
      assert.equal(requests,1,'reopening should reuse in-memory history');
      assert.equal(await page.locator('#minimumHistoryTierFilter').inputValue(),'all','each open returns to the complete timeline');
      await page.evaluate(now => { Date.now = () => now; window.dispatchEvent(new Event('pageshow')); }, Date.parse(history.checkedAt) + 48 * 3600000);
      await page.waitForFunction((count)=>document.querySelectorAll('.minimum-history-event').length===count,allChanges.length);
      assert.equal(await page.evaluate(()=>document.querySelector('#minimumHistoryDialog').contains(document.activeElement)),true,'history stays usable when the device clock changes');
      await page.keyboard.press('Escape');
      assert.deepEqual(errors,[]);
    } finally {await browser.close();}
  }
});

test('minimum history failures are isolated, retryable and restore the complete timeline', {timeout:30000}, async(context)=>{
  const h=await readFixture('minimum-history.json');let attempt=0;
  const expectedChanges=h.events.filter((event)=>event.kind==='change').length;
  const session=await minimumHistoryTestPage(context,{historyRoute:route=>{
    attempt++;
    return route.fulfill({status:200,contentType:'application/json',body:attempt===1?'{"schemaVersion":1}':JSON.stringify(h)});
  }});
  if(!session)return;
  const {page,browser}=session;
  try {
    const rows=await page.locator('#priceRows tr').count();
    await page.locator('#minimumHistoryButton').click();
    await page.locator('#minimumHistoryRetry').waitFor({state:'visible'});
    assert.match(await page.locator('#minimumHistoryStatus').textContent(),/暂无法读取/);
    assert.equal(await page.locator('#minimumHistoryToolbar').isHidden(),true);
    assert.equal(await page.locator('#minimumHistoryNote').isHidden(),true);
    assert.equal(await page.locator('#priceRows tr').count(),rows);
    assert.equal(await page.locator('#searchInput').isDisabled(),false);

    await page.locator('#minimumHistoryRetry').click();
    await page.waitForFunction((count)=>document.querySelectorAll('.minimum-history-event').length===count,expectedChanges);
    assert.equal(await page.locator('#minimumHistoryTierFilter').inputValue(),'all');
    assert.equal(attempt,2);
    assert.equal(await page.locator('#minimumHistoryRetry').isHidden(),true);
    assert.equal(await page.locator('#minimumHistoryToolbar').isHidden(),false);
    assert.equal(await page.locator('#minimumHistoryNote').isHidden(),false);
    await page.keyboard.press('Escape');
  } finally {await browser.close();}
});

test('minimum history keeps all-capacity pagination, cause labels and optional filtering bounded', {timeout:30000}, async(context)=>{
  const { advanceMinimumHistory, emptyMinimumHistory }=await import('../scripts/minimum-history.mjs');
  const { validateMinimumHistoryPayload }=await import('../data-contract.js');
  const source=await readFixture('prices.json');
  let h=emptyMinimumHistory();
  const base=Date.parse(source.generatedAt)-25*86400000;
  for(let i=0;i<25;i++){
    const d=structuredClone(source);const at=new Date(base+i*86400000).toISOString();
    setPayloadGeneratedAt(d,at);
    d.source.publishedDate='July 17, 2026'; d.fx.fetchedAt=at;
    d.fx.comparisonFingerprint=(i%2?'a':'b').repeat(64);
    d.countries=d.countries.slice(0,2);
    d.tiers=d.tiers.filter(t=>t.id==='6TB');
    d.countries.forEach((c,j)=>{
      const amount=j===0?100:100+i;
      c.plans={'6TB':{price:amount,formattedPrice:String(amount),cnyPrice:j===0?10:i%2?10:20,cnyRank:j===0?1:i%2?1:2}};
    });
    d.run.countries=2;d.run.pricePoints=2;
    h=advanceMinimumHistory(h,d);
  }
  validateMinimumHistoryPayload(h);
  const changes=h.events.filter((event)=>event.kind==='change');
  const session=await minimumHistoryTestPage(context,{width:320,historyRoute:route=>route.fulfill({status:200,contentType:'application/json',body:JSON.stringify(h)})});
  if(!session)return;
  const {page,browser}=session;
  try{
    await page.locator('#minimumHistoryButton').click();
    await page.waitForFunction(()=>document.querySelectorAll('.minimum-history-event').length===20);
    assert.equal(await page.locator('#minimumHistoryTierFilter').inputValue(),'all');
    assert.match(await page.locator('#minimumHistoryStatus').textContent(),/记录截至/);
    assert.match(await page.locator('#minimumHistoryNote').textContent(),/此前并列最低的地区，更新后的金额可能已不同。缺失价格会注明。金额保留两位小数，显示相同不代表实际价格相同。/);
    assert.equal(await page.locator('.minimum-history-event[data-cause="mixed"]').count()>0,true);
    assert.match(await page.locator('.minimum-history-event[data-cause="mixed"]').first().innerText(),/汇率 \+ Apple 调价/);
    assert.match(await page.locator('.minimum-history-event').first().innerText(),/¥\d/);

    await page.locator('#minimumHistoryMore').focus();
    await page.keyboard.press('Enter');
    assert.equal(await page.locator('.minimum-history-event').count(),changes.length);
    assert.equal(await page.locator('#minimumHistoryMore').isHidden(),true);
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'minimumHistoryTierFilter', 'last pagination batch hands off focus before hiding More');

    await page.locator('#minimumHistoryTierFilter').selectOption('50GB');
    await page.waitForFunction(()=>document.querySelectorAll('.minimum-history-event').length===0);
    assert.match(await page.locator('#minimumHistoryEvents').textContent(),/暂无最低价变更记录/);
    await page.locator('#minimumHistoryTierFilter').selectOption('6TB');
    assert.equal(await page.locator('.minimum-history-event').count(),20,'changing filters resets the pagination window');
    assert.equal(await page.locator('#minimumHistoryMore').isHidden(),false);
    assert.equal(await page.evaluate(()=>document.querySelector('#minimumHistoryDialog').scrollWidth<=document.querySelector('#minimumHistoryDialog').clientWidth+1),true);
  } finally{await browser.close();}
});


async function reviewOpenPage(context, { javaScriptEnabled = true } = {}) {
  const config = await resolveBrowser(context, 'the review regression tests');
  if (!config) return null;
  const data = await readFixture('prices.json');
  const server = await startServer();
  const browser = await config.browserType.launch(config.launchOptions);
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, javaScriptEnabled });
  await page.addInitScript((nowMs) => { Date.now = () => nowMs; }, Date.parse(data.generatedAt) + 60 * 60 * 1000);
  await page.route('https://**/*', (route) => route.abort());
  return { page, browser, data, url: `http://127.0.0.1:${server.address().port}/` };
}
async function reviewAssertAllStaticTiers(page, data) {
  for (const { id } of data.tiers) {
    assert.equal(await page.locator(`th[data-tier="${id}"]`).isVisible(), true, `${id} header must remain accessible in static fallback`);
    assert.equal(await page.locator(`.price-cell[data-tier="${id}"]`).first().isVisible(), true, `${id} prices must remain accessible in static fallback`);
  }
  const geometry = await page.evaluate(() => {
    const scroller = document.querySelector('.table-scroll');
    scroller.scrollLeft = scroller.scrollWidth;
    return { overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth, scrollWidth: scroller.scrollWidth, clientWidth: scroller.clientWidth, scrollLeft: scroller.scrollLeft };
  });
  assert.ok(geometry.overflow <= 2, JSON.stringify(geometry));
  assert.ok(geometry.scrollWidth > geometry.clientWidth, JSON.stringify(geometry));
  assert.ok(geometry.scrollLeft > 0, JSON.stringify(geometry));
}
test('review: all mobile static tiers remain accessible without JavaScript', { timeout: 30000 }, async (context) => {
  const env = await reviewOpenPage(context, { javaScriptEnabled: false });
  if (!env) return;
  const { page, browser, data, url } = env;
  try {
    await page.goto(`${url}?tier=6TB`, { waitUntil: 'domcontentloaded' });
    // Styles may still be settling in Firefox immediately after DOMContentLoaded.
    await page.locator('.noscript-notice').waitFor({ state: 'visible', timeout: 5_000 });
    assert.equal(await page.locator('.workspace.price-ui-ready').count(), 0);
    await reviewAssertAllStaticTiers(page, data);
    assert.equal(await page.locator('th[data-tier="200GB"]').getAttribute('aria-sort'), 'ascending');
  } finally { await browser.close(); }
});
// Mobile all-tier fallback and picker recovery are included in the corruption matrix.

test('review: keyboard tier activation preserves focus in mobile and history controls', { timeout: 30000 }, async (context) => {
  const env = await reviewOpenPage(context);
  if (!env) return;
  const { page, browser, data, url } = env;
  await installEmbeddedPriceFixture(page, (route) => route.fulfill({ json: data }));
  try {
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => document.querySelector('.workspace.price-ui-ready'));
    const [first, second] = data.tiers;
    assert.ok(first && second);
    for (const [tier, key] of [[first.id, 'Enter'], [second.id, 'Space']]) {
      const button = page.locator(`#mobileTierControl button[data-tier="${tier}"]`);
      await button.focus();
      await page.keyboard.press(key);
      assert.equal(await button.getAttribute('aria-pressed'), 'true');
      assert.equal(await button.evaluate((node) => document.activeElement === node), true);
    }
    const trigger = page.locator('.country-history-button').first();
    await trigger.click();
    await page.waitForFunction(() => document.querySelector('#historyDialog')?.open === true);
    for (const [tier, key] of [[first.id, 'Enter'], [second.id, 'Space']]) {
      const button = page.locator(`#historyTierControl button[data-tier="${tier}"]`);
      await button.focus();
      await page.keyboard.press(key);
      assert.equal(await button.getAttribute('aria-pressed'), 'true');
      assert.equal(await button.evaluate((node) => document.activeElement === node), true);
      await page.keyboard.press('Tab');
      assert.equal(await page.locator('#historyDialog').evaluate((dialog) => dialog.contains(document.activeElement)), true);
      await page.keyboard.press('Shift+Tab');
      assert.equal(await page.locator('#historyDialog').evaluate((dialog) => dialog.contains(document.activeElement)), true);
    }
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.querySelector('#historyDialog')?.open === false);
    assert.equal(await trigger.evaluate((node) => document.activeElement === node), true);
  } finally { await browser.close(); }
});

test('review: unsupported valid tier is canonicalized without rebuilding static rows', { timeout: 30000 }, async context => {
  const session = await snapshotSession(context, 'unsupported tier canonicalization');
  if (!session) return;
  const { page, browser, data, url } = session;
  const absentTier = ['100GB', '300GB', '400GB'].find(id => !data.tiers.some(tier => tier.id === id));
  const expectedTier = data.tiers.find(tier => tier.id === '200GB')?.id ?? data.tiers[0].id;
  let release;
  const held = new Promise(resolve => { release = resolve; });
  await page.route('**/script.js?v=*', async route => { await held; await route.continue(); });
  try {
    await page.goto(url + '?tier=' + absentTier, { waitUntil: 'commit' });
    await page.waitForSelector('#priceRows tr[data-market-id]');
    await page.locator('#priceRows tr[data-market-id]').first().evaluate(row => { row.dataset.reviewStaticMarker = 'retained'; });
    release();
    await waitForSnapshot(page);
    assert.equal(new URL(page.url()).searchParams.get('tier'), expectedTier);
    assert.equal(await page.locator('[data-review-static-marker="retained"]').count(), 1);
    assert.equal(await page.locator('th[data-tier="' + expectedTier + '"]').getAttribute('aria-sort'), 'ascending');
    assert.equal(await page.locator('#mobileTierControl button[aria-pressed="true"]').getAttribute('data-tier'), expectedTier);
  } finally { release(); await browser.close(); }
});

test('review: changed snapshot preserves the last recorded date while history stays deferred', { timeout: 60000 }, async (context) => {
  const config = await resolveBrowser(context, 'the changed publication-date regression');
  if (!config) return;
  const original = await readFixture('prices.json');
  const oldHistory = await readFixture('history.json');
  const next = structuredClone(original);
  const nextHistory = structuredClone(oldHistory);
  const nextAt = new Date(Date.parse(original.generatedAt) + 60000).toISOString();
  setPayloadGeneratedAt(next, nextAt);
  next.source.publishedDate = next.run.observedAtBeijing;
  assert.ok(parsePublicationDate(next.source.publishedDate) > parsePublicationDate(original.source.publishedDate), 'fixture requires an observation date later than the previous Apple publication');
  const country = next.countries[0];
  const tier = next.tiers[0].id;
  const previousPrice = country.plans[tier].price;
  country.plans[tier].price = Number((previousPrice + 1).toFixed(2));
  country.plans[tier].formattedPrice = String(country.plans[tier].price);
  country.plans[tier].cnyPrice = Number((country.plans[tier].cnyPrice * country.plans[tier].price / previousPrice).toFixed(2));
  rerankPriceFixture(next);
  nextHistory.updatedAt = nextAt;
  nextHistory.markets[country.marketId].events.push({
    observedAt: next.run.observedAtBeijing, observedAtBeijing: next.run.observedAtBeijing, observedAtUtc: nextAt, currency: country.currency,
    plans: Object.fromEntries(next.tiers.map(({ id }) => [id, country.plans[id].price]))
  });
  nextHistory.sourcePublishedDates.push({
    publishedDate: next.source.publishedDate, observedAt: next.run.observedAtBeijing, observedAtBeijing: next.run.observedAtBeijing, observedAtUtc: nextAt, kind: 'change',
    changes: { addedTiers: [], removedTiers: [], addedCountries: [], removedCountries: [], changedCountries: [{
      country: country.country, nameZh: country.nameZh, fromCurrency: country.currency, toCurrency: country.currency, fromRegion: country.region, toRegion: country.region,
      tiers: [{ id: tier, from: previousPrice, to: country.plans[tier].price }]
    }] }
  });
  validatePriceHistoryConsistency(next, nextHistory);
  const oldDate = formatUiDate(visiblePublicationEntries(oldHistory.sourcePublishedDates).at(-1).publishedDate);
  const nextDate = formatUiDate(next.source.publishedDate);
  const server = await startServer();
  const url = `http://127.0.0.1:${server.address().port}/`;
  const browser = await config.browserType.launch(config.launchOptions);
  try {
    for (const unavailable of [false, true]) {
      const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
      let priceCalls = 0; let historyCalls = 0;
      await page.addInitScript((nowMs) => { Date.now = () => nowMs; }, Date.parse(nextAt) + 60000);
      await page.route('https://**/*', (route) => route.abort());
      await installEmbeddedPriceFixture(page, (route) => { priceCalls += 1; return route.fulfill({ json: priceCalls === 1 ? original : next }); });
      await page.route('**/data/history.json*', (route) => { historyCalls += 1; return unavailable ? route.fulfill({ status: 503, body: '{}' }) : route.fulfill({ json: nextHistory }); });
      try {
        await page.goto(url, { waitUntil: 'domcontentloaded' });
        await page.waitForFunction(() => document.querySelector('.workspace.price-ui-ready'));
        assert.equal(await page.locator('#applePublishedDate').textContent(), oldDate);
        assert.equal(historyCalls, 0, 'unchanged initial hydration must defer history');
        await page.reload({ waitUntil: 'domcontentloaded' });
        await waitForSnapshot(page);
        await page.waitForFunction((at) => document.querySelector('#updatedAt')?.textContent === `更新于 ${new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Asia/Shanghai' }).format(new Date(at))}`, nextAt);
        assert.equal(historyCalls, 0, 'changed prices must not eagerly fetch the history ledger');
        assert.equal(await page.locator('#applePublishedDate').textContent(), oldDate);
        await page.locator('#publishedDateButton').click();
        const expected = unavailable ? oldDate : nextDate;
        await page.waitForFunction((text) => document.querySelector('#applePublishedDate')?.textContent === text, expected);
        assert.equal(historyCalls, 1);
        assert.equal(await page.locator('#searchInput').isEnabled(), true);
        await page.keyboard.press('Escape');
      } finally { await page.close(); }
    }
  } finally { await browser.close(); }
});

test('country history retains removal and restoration even at the same price', {timeout:60000}, async context => {
  const config = await resolveBrowser(context, 'restored tier history');
  if (!config) return;
  const data = await readFixture('prices.json');
  const baseHistory = await readFixture('history.json');
  const country = data.countries[0];
  const tier = data.tiers.find(item => item.id === '200GB') || data.tiers[0];
  const server = await startServer();
  const browser = await config.browserType.launch(config.launchOptions);
  try {
    for (const difference of [0, 0.25]) {
      const history = structuredClone(baseHistory);
      history.updatedAt = data.generatedAt;
      const currentPlans = Object.fromEntries(data.tiers.map(item => [item.id, country.plans[item.id].price]));
      const missing = {...currentPlans}; delete missing[tier.id];
      const earlier = {...currentPlans, [tier.id]: currentPlans[tier.id] + difference};
      history.markets[country.marketId].events = [missing, earlier, missing, currentPlans].map((plans,index) => ({
        observedAt: new Date(Date.parse(data.generatedAt) - (3-index)*86400000).toISOString().slice(0,10),
        currency: country.currency, plans
      }));
      validatePriceHistoryConsistency(data, history);
      const page = await browser.newPage();
      try {
        await page.route('https://**/*', route => route.abort());
        await page.route('**/data/history.json*', route => route.fulfill({status:200,contentType:'application/json',body:JSON.stringify(history)}));
        await page.goto('http://127.0.0.1:' + server.address().port + '/?tier=' + tier.id, {waitUntil:'domcontentloaded'});
        await page.waitForFunction(() => !document.querySelector('#searchInput').disabled);
        await page.locator('#priceRows tr[data-market-id="' + country.marketId + '"] .country-history-button').click();
        await page.waitForFunction(() => document.querySelectorAll('#historyRows tr').length === 3);
        assert.equal(await page.locator('#historyRows tr').nth(1).locator('td').last().textContent(), '—');
        assert.match(await page.locator('#historyLocalPrice').textContent(), /恢复提供/);
        assert.doesNotMatch(await page.locator('#historyLocalPrice').textContent(), /[↑↓]/);
      } finally { await page.close(); }
    }
  } finally { await browser.close(); }
});


test('minimum history reuses accepted same/newer checks across arbitrary device clocks', { timeout: 60000 }, async context => {
  const { advanceMinimumHistory, emptyMinimumHistory } = await import('../scripts/minimum-history.mjs');
  for (const mode of ['unchecked', 'older', 'same', 'newer']) {
    const session = await snapshotSession(context, 'minimum-history request reuse',
      { initialDeviceOffsetMs: mode === 'newer' ? -3650 * 86400000 : 3600000 });
    if (!session) return;
    const { page, browser, data, url, mainRequests, errors } = session;
    const generatedAt = Date.parse(data.generatedAt);
    const observed = structuredClone(data);
    setPayloadGeneratedAt(observed, new Date(generatedAt + (mode === 'newer' ? 600000 : 0)).toISOString());
    observed.fx.fetchedAt = observed.generatedAt;
    const history = ['unchecked', 'older'].includes(mode)
      ? emptyMinimumHistory()
      : advanceMinimumHistory(emptyMinimumHistory(), observed);
    if (mode === 'older') history.checkedAt = new Date(generatedAt - 60000).toISOString();
    await page.addInitScript(() => {
      const originalFetch = globalThis.fetch;
      globalThis.__minimumHistoryFetches = 0;
      globalThis.fetch = (input, init) => {
        if (new URL(input.url || input, location.href).pathname.endsWith('/minimum-history.json')) {
          globalThis.__minimumHistoryFetches++;
        }
        return originalFetch(input, init);
      };
    });
    await page.route('**/data/minimum-history.json*', route => route.fulfill({ json: history }));
    const calls = () => page.evaluate(() => globalThis.__minimumHistoryFetches);
    try {
      await page.goto(url, { waitUntil: 'domcontentloaded' });
      await waitForSnapshot(page);
      assert.equal(await calls(), 0, mode + ': startup leaves history on demand');
      await page.locator('#minimumHistoryButton').click();
      await page.waitForFunction(() => !document.querySelector('#minimumHistoryRetry').disabled
        && !document.querySelector('#minimumHistoryNote').hidden);
      const records = await page.locator('#minimumHistoryEvents').textContent();
      const cutoff = await page.locator('#minimumHistoryStatus').textContent();
      assert.equal(await calls(), 1);
      await page.locator('#closeMinimumHistory').click();
      await page.locator('#minimumHistoryButton').click();
      await page.waitForFunction(() => !document.querySelector('#minimumHistoryRetry').disabled);
      const expectedCalls = ['unchecked', 'older'].includes(mode) ? 2 : 1;
      assert.equal(await calls(), expectedCalls, mode + ': only unchecked/older history is read again');
      assert.equal(await page.locator('#minimumHistoryEvents').textContent(), records);
      assert.equal(await page.locator('#minimumHistoryStatus').textContent(), cutoff);
      if (mode === 'newer') {
        await page.context().setOffline(true);
        const dates = await page.locator('#updatedAt, #fxStatus, #applePublishedDate').allTextContents();
        const ranks = await page.locator('#priceRows tr[data-market-id] > td:first-child').allTextContents();
        const moreHidden = await page.locator('#minimumHistoryMore').isHidden();
        await page.bringToFront();
        for (const days of [-3650, 3650, -3650]) {
          await page.locator('#closeMinimumHistory').click();
          await page.evaluate(now => { Date.now = () => now; }, generatedAt + days * 86400000);
          await page.locator('#minimumHistoryButton').click();
          assert.equal(await calls(), 1, 'offline reopen reuses accepted later history at every device time');
          assert.equal(await page.locator('#minimumHistoryEvents').textContent(), records);
          assert.equal(await page.locator('#minimumHistoryStatus').textContent(), cutoff);
          assert.equal(await page.locator('#minimumHistoryToolbar').isVisible(), true);
          assert.equal(await page.locator('#minimumHistoryNote').isVisible(), true);
          assert.equal(await page.locator('#minimumHistoryMore').isHidden(), moreHidden);
          await page.locator('#minimumHistoryTierFilter').focus();
          for (const trigger of ['visibilitychange', 'pageshow']) {
            await page.locator('#minimumHistoryEvents > *').first().evaluate(node => { node.dataset.lifecycleKeep = 'true'; });
            await page.evaluate(({ now, type }) => {
              Date.now = () => now;
              if (type === 'pageshow') window.dispatchEvent(new Event(type));
              else document.dispatchEvent(new Event(type));
            }, { now: generatedAt - days * 86400000, type: trigger });
            assert.equal(await page.locator('#minimumHistoryDialog').evaluate(dialog => dialog.open), true);
            assert.equal(await page.locator('[data-lifecycle-keep]').count(), 1, trigger + ': device time cannot replace accepted history DOM');
            assert.equal(await page.locator('#minimumHistoryEvents').textContent(), records);
            assert.equal(await page.locator('#minimumHistoryStatus').textContent(), cutoff);
            assert.equal(await page.locator('#minimumHistoryToolbar').isVisible(), true);
            assert.equal(await page.locator('#minimumHistoryNote').isVisible(), true);
            assert.equal(await page.locator('#minimumHistoryTierFilter').evaluate(node => node === document.activeElement), true,
              trigger + ': lifecycle events preserve keyboard focus');
            assert.equal(await page.locator('#searchInput').isEnabled(), true);
            assert.deepEqual(await page.locator('#updatedAt, #fxStatus, #applePublishedDate').allTextContents(), dates);
            assert.deepEqual(await page.locator('#priceRows tr[data-market-id] > td:first-child').allTextContents(), ranks);
            assert.equal(await calls(), 1, trigger + ': clock changes never fetch history');
          }
        }
      }
      assert.deepEqual(mainRequests, []);
      assert.deepEqual(errors, []);
    } finally { await browser.close(); }
  }
});

// Initial and later device clock offsets never invalidate an accepted price or history snapshot.

test('accepted minimum history survives pending, failed and older refreshes', { timeout: 60000 }, async (context) => {
  const history = await readFixture('minimum-history.json');
  const { emptyMinimumHistory } = await import('../scripts/minimum-history.mjs');
  let response = { json: history };
  let pendingRoute = null;
  let defer = false;
  let calls = 0;
  const session = await minimumHistoryTestPage(context, { historyRoute: route => {
    calls += 1;
    if (defer) { pendingRoute = route; return; }
    return route.fulfill(response);
  }});
  if (!session) return;
  const { page, browser } = session;
  try {
    await page.locator('#minimumHistoryButton').click();
    await page.locator('#minimumHistoryNote').waitFor({ state: 'visible' });
    const original = await page.locator('#minimumHistoryEvents').textContent();
    const priceDate = await page.locator('#updatedAt').textContent();
    for (const failure of [
      { status: 503, body: '{}' },
      { status: 200, contentType: 'application/json', body: '{' },
      { json: { schemaVersion: 1 } },
      { json: { ...history, checkedAt: 'not-an-iso-timestamp' } },
      { json: { ...history, checkpoint: { ...history.checkpoint,
        at: new Date(Date.parse(history.checkedAt) + 1).toISOString() } } },
      { json: emptyMinimumHistory() }
    ]) {
      defer = true; pendingRoute = null;
      const before = calls;
      await page.locator('#minimumHistoryRetry').dispatchEvent('click');
      await page.waitForTimeout(20);
      assert.equal(await page.locator('#minimumHistoryEvents').textContent(), original, 'pending request retains accepted records');
      await page.locator('#minimumHistoryRetry').dispatchEvent('click');
      await page.locator('#closeMinimumHistory').click();
      await page.locator('#minimumHistoryButton').click();
      assert.equal(await page.locator('#minimumHistoryEvents').textContent(), original, 'reopen retains records');
      for (let i = 0; !pendingRoute && i < 100; i += 1) await page.waitForTimeout(10);
      assert.ok(pendingRoute);
      assert.equal(calls, before + 1, 'repeated clicks deduplicate requests');
      defer = false;
      await pendingRoute.fulfill(failure);
      await page.locator('#minimumHistoryRetry').waitFor({ state: 'visible' });
      assert.equal(await page.locator('#minimumHistoryEvents').textContent(), original);
      assert.match(await page.locator('#minimumHistoryStatus').textContent(), /记录截至.*暂无法刷新/);
      await page.locator('#minimumHistoryTierFilter').selectOption('all');
      await page.locator('#minimumHistoryMore').dispatchEvent('click');
      assert.equal(await page.locator('#minimumHistoryRetry').isVisible(), true, 'filter and pagination preserve retry');
      assert.equal(await page.locator('#updatedAt').textContent(), priceDate);
      response = { json: history };
      await page.locator('#minimumHistoryRetry').click();
      await page.waitForFunction(() => document.querySelector('#minimumHistoryRetry').hidden && !document.querySelector('#minimumHistoryRetry').disabled);
      assert.doesNotMatch(await page.locator('#minimumHistoryStatus').textContent(), /暂无法/);
      await page.locator('#minimumHistoryTierFilter').selectOption('all');
    }
  } finally { await browser.close(); }
});


test('accepted country and publication histories remain available across offline reopen and lifecycle events', { timeout: 30000 }, async context => {
  const session = await snapshotSession(context, 'accepted optional history retention');
  if (!session) return;
  const { page, browser, url, mainRequests } = session;
  let historyCalls = 0;
  await page.route('**/data/history.json*', route => { historyCalls++; return route.continue(); });
  try {
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await waitForSnapshot(page);
    await page.locator('.country-history-button').first().click();
    await waitForAcceptedCountryHistory(page);
    const rows = await page.locator('#historyRows').textContent();
    await page.locator('#closeHistory').click();
    await page.locator('#publishedDateButton').click();
    await page.waitForFunction(() => document.querySelectorAll('#publishedDateRows tr').length > 0);
    const publicationRows = await page.locator('#publishedDateRows').textContent();
    const published = await page.locator('#applePublishedDate').textContent();
    await page.locator('#closePublishedDate').click();
    const acceptedCalls = historyCalls;
    await page.context().setOffline(true);
    await page.evaluate(() => {
      document.dispatchEvent(new Event('visibilitychange'));
      window.dispatchEvent(new Event('pageshow'));
    });
    await page.locator('.country-history-button').first().click();
    assert.equal(await page.locator('#historyRows').textContent(), rows);
    await page.locator('#closeHistory').click();
    await page.locator('#publishedDateButton').click();
    assert.equal(await page.locator('#publishedDateRows').textContent(), publicationRows);
    assert.equal(await page.locator('#applePublishedDate').textContent(), published);
    assert.equal(historyCalls, acceptedCalls);
    assert.deepEqual(mainRequests, []);
  } finally { await browser.close(); }
});

test('newer history check cannot replace a newer accepted checkpoint with older evidence', { timeout: 30000 }, async context => {
  const { advanceMinimumHistory, emptyMinimumHistory } = await import('../scripts/minimum-history.mjs');
  const { validateMinimumHistoryPayload } = await import('../data-contract.js');
  const data = await readFixture('prices.json');
  const earlier = structuredClone(data);
  setPayloadGeneratedAt(earlier, new Date(Date.parse(data.generatedAt) - 3600000).toISOString());
  earlier.fx.fetchedAt = earlier.generatedAt;
  const old = advanceMinimumHistory(emptyMinimumHistory(), earlier);
  const accepted = advanceMinimumHistory(old, data);
  const rollback = { ...old, pendingGap: true, checkedAt: new Date(Date.parse(data.generatedAt) + 1000).toISOString() };
  validateMinimumHistoryPayload(rollback);
  let calls = 0;
  const session = await minimumHistoryTestPage(context, { historyRoute: route => route.fulfill({ json: ++calls === 1 ? accepted : rollback }) });
  if (!session) return;
  const { page, browser } = session;
  try {
    await page.locator('#minimumHistoryButton').click();
    await page.locator('#minimumHistoryNote').waitFor({ state: 'visible' });
    const cutoff = await page.locator('#minimumHistoryStatus').textContent();
    const rows = await page.locator('#minimumHistoryEvents').textContent();
    await page.locator('#minimumHistoryRetry').dispatchEvent('click');
    await page.locator('#minimumHistoryRetry').waitFor({ state: 'visible' });
    assert.match(await page.locator('#minimumHistoryStatus').textContent(), /暂无法刷新/);
    assert.ok((await page.locator('#minimumHistoryStatus').textContent()).startsWith(cutoff));
    assert.equal(await page.locator('#minimumHistoryEvents').textContent(), rows);
  } finally { await browser.close(); }
});

test('empty minimum history never presents a failed check as an accepted cutoff', { timeout: 30000 }, async context => {
  const { emptyMinimumHistory } = await import('../scripts/minimum-history.mjs');
  const data = await readFixture('prices.json');
  for (const checkedAt of [null, data.generatedAt]) {
    const history = { ...emptyMinimumHistory(), checkedAt, pendingGap: checkedAt !== null };
    let fail = false;
    const session = await minimumHistoryTestPage(context, { historyRoute: route => fail
      ? route.fulfill({ status: 503, body: '{}' }) : route.fulfill({ json: history }) });
    if (!session) return;
    const { page, browser } = session;
    try {
      await page.locator('#minimumHistoryButton').click();
      await page.locator('#minimumHistoryNote').waitFor({ state: 'visible' });
      assert.match(await page.locator('#minimumHistoryEvents').textContent(), /暂无可核验记录/);
      assert.equal(await page.locator('#minimumHistoryStatus').textContent(), '');
      fail = true;
      await page.locator('#minimumHistoryRetry').dispatchEvent('click');
      await page.locator('#minimumHistoryRetry').waitFor({ state: 'visible' });
      assert.doesNotMatch(await page.locator('#minimumHistoryStatus').textContent(), /记录截至/);
      assert.match(await page.locator('#minimumHistoryEvents').textContent(), /暂无可核验记录/);
    } finally { await browser.close(); }
  }
});


test('optional icons never block validated price interactions', { timeout: 60_000 }, async (context) => {
  const config = await resolveBrowser(context, 'optional icon isolation');
  if (!config) return;
  const server = await startServer();
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const browser = await config.browserType.launch(config.launchOptions);
  try {
    for (const mode of ['pending', 'failed', 'malformed']) {
      const page = await browser.newPage();
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      let releaseIcons;
      const held = new Promise(resolve => { releaseIcons = resolve; });
      let requested = false;
      await page.route('https://**/*', route => route.abort());
      await page.route('**/vendor/lucide-subset.js?v=*', async route => {
        requested = true;
        if (mode === 'failed') return route.abort();
        if (mode === 'malformed') return route.fulfill({ contentType: 'text/javascript', body: 'export {' });
        await held;
        return route.continue();
      });
      try {
        await page.goto(baseUrl + '/', { waitUntil: 'commit' });
        await page.waitForFunction(() => document.querySelector('#searchInput')?.disabled === false);
        assert.equal(requested, true, mode + ': icon delivery was intercepted');
        await page.locator('#searchInput').fill('美国');
        await page.waitForFunction(() => document.querySelectorAll('#priceRows tr[data-market-id]').length === 1);
        const marketId = await page.locator('#priceRows tr').getAttribute('data-market-id');
        await page.locator('button[data-sort="country"]').click();
        await page.locator('#priceRows .country-history-button').click();
        await page.waitForSelector('#historyDialog[open]');
        await page.locator('#closeHistory').click();
        await page.locator('#publishedDateButton').click();
        await page.waitForSelector('#publishedDateDialog[open]');
        await page.locator('#closePublishedDate').click();
        await page.locator('#minimumHistoryButton').click();
        await page.waitForSelector('#minimumHistoryDialog[open]');
        await page.waitForFunction(() => document.querySelector('#minimumHistoryEvents').textContent.trim().length > 0);
        await page.locator('#closeMinimumHistory').click();
        if (mode === 'pending') {
          assert.equal(await page.locator('.search-field svg').count(), 0);
          releaseIcons();
          await page.waitForSelector('.search-field svg');
          assert.equal(await page.locator('#searchInput').inputValue(), '美国');
          assert.equal(await page.locator('#priceRows tr[data-market-id]').count(), 1);
          assert.equal(await page.locator('#priceRows tr').getAttribute('data-market-id'), marketId);
          assert.equal(await page.locator('#rankHeaderLabel > [aria-hidden="true"]').textContent(), '序号');
        }
        assert.deepEqual(errors, [], mode + ': no uncaught optional-icon error');
      } finally {
        releaseIcons();
        await page.close();
      }
    }
  } finally {
    await browser.close();
    await new Promise(resolve => server.close(resolve));
  }
});

test('URL synchronization is deduplicated and cannot interrupt table interactions', { timeout: 30_000 }, async (context) => {
  const config = await resolveBrowser(context, 'resilient URL synchronization');
  if (!config) return;
  const data = await readFixture('prices.json');
  const region = data.countries[0].region;
  const server = await startServer();
  const browser = await config.browserType.launch(config.launchOptions);
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  try {
    await page.route('https://**/*', route => route.abort());
    await page.addInitScript(() => {
      const original = history.replaceState.bind(history);
      globalThis.__urlWrites = 0;
      globalThis.__rejectUrlWrites = false;
      history.replaceState = (...args) => {
        globalThis.__urlWrites++;
        if (globalThis.__rejectUrlWrites) throw new DOMException('Simulated browser quota', 'SecurityError');
        return original(...args);
      };
    });
    await page.goto(`http://127.0.0.1:${server.address().port}/`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => document.querySelector('#searchInput')?.disabled === false);
    await page.evaluate(() => {
      globalThis.__urlWrites = 0;
      const input = document.querySelector('#searchInput');
      for (let i = 0; i < 150; i++) {
        input.value = i % 2 ? '美' : '美国';
        input.dispatchEvent(new Event('input'));
      }
      input.value = '美国';
      input.dispatchEvent(new Event('input'));
    });
    await page.waitForFunction(() => document.querySelectorAll('#priceRows tr[data-market-id]').length === 1);
    assert.equal(await page.evaluate(() => globalThis.__urlWrites), 0, 'search never rewrites an unchanged URL');
    await page.locator('button[data-sort="country"]').click();
    assert.equal(new URL(page.url()).searchParams.get('sort'), 'country', 'genuine sort changes still update the URL');
    const acceptedUrl = page.url();
    await page.evaluate(() => { globalThis.__rejectUrlWrites = true; });
    await page.locator('button[data-sort="country"]').click();
    assert.equal(await page.locator('button[data-sort="country"]').evaluate(button => button.closest('th').getAttribute('aria-sort')), 'descending');
    assert.equal(page.url(), acceptedUrl, 'rejected URL writes do not undo working sort state');
    await page.locator('#searchInput').fill('');
    await page.locator('#regionSelect').selectOption(region);
    await page.waitForFunction(count => document.querySelectorAll('#priceRows tr[data-market-id]').length === count,
      data.countries.filter(country => country.region === region).length);
    assert.equal(await page.locator('#regionSelect').inputValue(), region);
    assert.deepEqual(errors, [], 'optional URL synchronization errors are contained');
    await page.evaluate(() => { globalThis.__rejectUrlWrites = false; });
    await page.locator('#regionSelect').selectOption('all');
    assert.equal(new URL(page.url()).searchParams.get('region'), null);
    assert.equal(new URL(page.url()).searchParams.get('dir'), 'desc', 'later URL sync captures current working state');
  } finally {
    await page.close();
    await browser.close();
    await new Promise(resolve => server.close(resolve));
  }
});

test('same-generatedAt label changes rebuild static table labels before enabling history', { timeout: 60_000 }, async (context) => {
  const config = await resolveBrowser(context, 'same-generation visible label reconciliation');
  if (!config) return;
  const original = await readFixture('prices.json');
  const country = original.countries.find(entry => entry.nameZh && entry.nameZh !== entry.country);
  assert.ok(country, 'fixture must contain a translated visible label');
  const server = await startServer();
  const browser = await config.browserType.launch(config.launchOptions);
  try {
    for (const nameZh of [`复核${country.nameZh}`, country.country]) {
      const payload = structuredClone(original);
      const current = payload.countries.find(entry => entry.marketId === country.marketId);
      current.nameZh = nameZh;
      assert.equal(payload.generatedAt, original.generatedAt);
      assert.deepEqual(current.plans, country.plans, 'only the name label may change');
      const page = await browser.newPage({ viewport: { width: 1024, height: 768 } });
      let historyCalls = 0;
      const pageErrors = [];
      page.on('pageerror', error => pageErrors.push(error.message));
      await page.addInitScript(now => { Date.now = () => now; }, Date.parse(original.generatedAt) + 3600000);
      await page.route('https://**/*', route => route.abort());
      await page.route(target => target.pathname === '/', async route => {
        const shell = await readFile(path.join(PROJECT_DIR, 'index.html'), 'utf8');
        const envelope = JSON.parse(shell.match(/<script\b[^>]*\bid="icloud-price-data"[^>]*>([\s\S]*?)<\/script>/)[1]);
        envelope.prices = payload;
        await route.fulfill({ contentType: 'text/html', body: replaceEmbeddedEnvelope(shell, envelope) });
      });
      await page.route('**/data/history.json*', route => {
        historyCalls += 1;
        return route.fulfill({ status: 503, contentType: 'application/json', body: '{}' });
      });
      try {
        await page.goto(`http://127.0.0.1:${server.address().port}/`, { waitUntil: 'domcontentloaded' });
        await page.waitForFunction(() => document.querySelector('.workspace.price-ui-ready') && document.querySelector('#loadStatus').hidden);
        const row = page.locator(`#priceRows tr[data-market-id="${country.marketId}"]`);
        const expectedSecondary = nameZh !== country.country ? `${country.country} · ${country.currency}` : country.currency;
        assert.equal(await row.locator('.country-name').textContent(), nameZh, 'table must not retain the earlier static label');
        assert.equal(await row.locator('.country-name-en').textContent(), expectedSecondary, 'secondary visible label must match the accepted snapshot');
        assert.equal(historyCalls, 0, 'label reconciliation must keep history lazy');
        await row.locator('.country-history-button').click();
        assert.equal(await page.locator('#historyTitle').textContent(), nameZh, 'dialog and table must use the same accepted name');
        await page.locator('#closeHistory').click();
        await page.locator('#searchInput').fill(nameZh);
        try {
          await page.waitForFunction(marketId => document.querySelectorAll('#priceRows tr[data-market-id]').length === 1 && document.querySelector('#priceRows tr[data-market-id]')?.dataset.marketId === marketId, country.marketId);
        } catch (error) {
          console.error('same-generation search failure', { nameZh, marketId: country.marketId,
            pageErrors, ui: await page.evaluate(() => ({
              value: document.querySelector('#searchInput').value,
              disabled: document.querySelector('#searchInput').disabled,
              active: document.activeElement?.outerHTML,
              rows: [...document.querySelectorAll('#priceRows tr[data-market-id]')].map(row => row.dataset.marketId),
              url: location.href, status: document.querySelector('#loadStatus').textContent,
              openDialogs: [...document.querySelectorAll('dialog[open]')].map(dialog => dialog.id)
            }))
          });
          throw error;
        }
        assert.equal(await row.locator('.country-name').textContent(), nameZh, 'search rerender must retain the same visible label');
      } finally {
        await page.close();
      }
    }
  } finally {
    await browser.close();
  }
});


// PR #184's old first/cache-reload x success/failure scenarios now exercise
// the remaining async boundary: optional history across arbitrary device clock changes.
// There is no in-document price generation switch or pending main-data fetch.
for (const lateStage of ['first', 'cache-reload']) {
  for (const lateOutcome of ['success', '503']) {
    test('stress async: ' + lateStage + ' history ' + lateOutcome + ' preserves the snapshot through device clock changes', { timeout: 45000 }, async context => {
      const session = await snapshotSession(context, 'optional history and clock race', { width: 1024 });
      if (!session) return;
      const { page, browser, data, url, errors, mainRequests } = session;
      const history = await readFixture('history.json');
      const inconsistent = structuredClone(history);
      inconsistent.sourcePublishedDates = inconsistent.sourcePublishedDates.slice(0, 1);
      let calls = 0;
      let pending;
      await page.route('**/data/history.json*', route => {
        calls++;
        if (lateStage === 'cache-reload' && calls === 1) return route.fulfill({ json: inconsistent });
        if (calls === (lateStage === 'first' ? 1 : 2)) { pending = route; return; }
        return route.fulfill({ json: history });
      });
      try {
        await page.goto(url, { waitUntil: 'domcontentloaded' });
        await waitForSnapshot(page);
        const dates = await page.locator('#updatedAt, #fxStatus, #applePublishedDate').allTextContents();
        const ranks = await page.locator('#priceRows tr[data-market-id] > td:first-child').allTextContents();
        const badges = await page.locator('.minimum-badge').count();
        await page.locator('.country-history-button').first().click();
        for (let i = 0; !pending && i < 500; i++) await page.waitForTimeout(10);
        assert.ok(pending, 'the requested history stage must actually be pending');
        await page.evaluate(now => {
          Date.now = () => now;
          window.dispatchEvent(new Event('pageshow'));
        }, Date.parse(data.generatedAt) - 3600000);
        assert.equal(await page.locator('#searchInput').isEnabled(), true);
        assert.equal(await page.locator('.minimum-badge').count(), badges);
        assert.equal(await page.locator('#historyDialog').evaluate(dialog => dialog.open), true);
        assert.deepEqual(await page.locator('#priceRows tr[data-market-id] > td:first-child').allTextContents(), ranks);
        assert.deepEqual(await page.locator('#updatedAt, #fxStatus, #applePublishedDate').allTextContents(), dates);
        assert.equal(calls, lateStage === 'first' ? 1 : 2, 'clock rollback leaves the pending request alone');
        await page.evaluate(now => {
          Date.now = () => now;
          window.dispatchEvent(new Event('pageshow'));
          document.dispatchEvent(new Event('visibilitychange'));
          window.dispatchEvent(new Event('pageshow'));
        }, Date.parse(data.generatedAt) + 3600000);
        await waitForSnapshot(page);
        assert.equal(await page.locator('#historyDialog').evaluate(dialog => dialog.open), true);
        await page.locator('#closeHistory').click();
        const second = data.countries[1];
        await page.locator('tr[data-market-id="' + second.marketId + '"] .country-history-button').click();
        const responseReady = page.waitForResponse(response => response.url().includes('/data/history.json'));
        await pending.fulfill(lateOutcome === '503' ? { status: 503, body: '{}' } : { json: history });
        pending = null;
        await responseReady;
        await page.waitForFunction(() => !document.querySelector('#historySubtitle').textContent.includes('正在读取'));
        assert.equal(await page.locator('#historyTitle').textContent(), second.nameZh || second.country);
        assert.equal(await page.locator('#searchInput').isEnabled(), true);
        assert.equal(await page.locator('.minimum-badge').count(), badges);
        assert.deepEqual(await page.locator('#priceRows tr[data-market-id] > td:first-child').allTextContents(), ranks);
        assert.deepEqual(await page.locator('#updatedAt, #fxStatus, #applePublishedDate').allTextContents(), dates);
        assert.equal(calls, lateStage === 'first' ? 1 : 2, 'device clock changes neither duplicate nor restart optional history');
        if (lateOutcome === '503') assert.match(await page.locator('#historySubtitle').textContent(), /暂无法读取/);
        else assert.doesNotMatch(await page.locator('#historySubtitle').textContent(), /暂无法读取/);
        assert.deepEqual(mainRequests, []);
        assert.deepEqual(errors, []);
      } finally {
        if (pending) await pending.abort().catch(() => {});
        await browser.close();
      }
    });
  }
}



test('the first hydrated static country button opens history before any table rerender', { timeout: 30000 }, async context => {
  const session = await snapshotSession(context, 'first-click static history binding', { width: 1024 });
  if (!session) return;
  const { page, browser, data, url, mainRequests, errors } = session;
  let release;
  const pendingModule = new Promise(resolve => { release = resolve; });
  await page.route('**/script.js?v=*', async route => { await pendingModule; await route.continue(); });
  let historyRequests = 0;
  await page.route('**/data/history.json*', route => { historyRequests++; return route.continue(); });
  try {
    await page.goto(url, { waitUntil: 'commit' });
    await page.waitForSelector('#priceRows tr[data-market-id]');
    const marketId = await page.locator('#priceRows tr[data-market-id]').first().getAttribute('data-market-id');
    const expected = data.countries.find(country => country.marketId === marketId);
    await page.locator('#priceRows tr[data-market-id]').first().evaluate(row => { row.dataset.firstClickStatic = 'retained'; });
    release();
    await waitForSnapshot(page);
    assert.equal(await page.locator('[data-first-click-static="retained"]').count(), 1, 'the initial static row must survive hydration');
    assert.equal(historyRequests, 0);
    // No search, sorting, minimum action or filter has rebuilt/bound these rows.
    const button = page.locator('[data-first-click-static="retained"] .country-history-button');
    assert.equal(await button.isEnabled(), true);
    await button.click();
    await page.waitForFunction(() => document.querySelector('#historyDialog').open);
    assert.equal(await page.locator('#historyTitle').textContent(), expected.nameZh || expected.country);
    await waitForAcceptedCountryHistory(page);
    assert.equal(historyRequests, 1);
    await page.locator('#closeHistory').click();
    assert.equal(await button.evaluate(node => node === document.activeElement), true);
    assert.deepEqual(mainRequests, []);
    assert.deepEqual(errors, []);
  } finally { release(); await browser.close(); }
});

for (const corruption of ['duplicate market row', 'swapped market rows', 'duplicate tier cell', 'reordered tier cells', 'minimum badge pollution']) {
  test('embedded projection rejects ' + corruption + ' even when counts match', { timeout: 30000 }, async context => {
    const session = await snapshotSession(context, 'static projection identity', { width: 1024 });
    if (!session) return;
    const { page, browser, data, url, mainRequests, errors } = session;
    let release;
    const pendingModule = new Promise(resolve => { release = resolve; });
    await page.route('**/script.js?v=*', async route => { await pendingModule; await route.continue(); });
    try {
      await page.goto(url, { waitUntil: 'commit' });
      await page.waitForSelector('#priceRows tr[data-market-id]');
      const before = await page.evaluate(mode => {
        const envelope = document.querySelector('#icloud-price-data').textContent;
        const rows = [...document.querySelectorAll('#priceRows tr[data-market-id]')];
        const cells = [...rows[0].querySelectorAll('.price-cell')];
        if (mode === 'duplicate market row') rows[1].replaceWith(rows[0].cloneNode(true));
        else if (mode === 'swapped market rows') rows[1].after(rows[0]);
        else if (mode === 'duplicate tier cell') cells[1].replaceWith(cells[0].cloneNode(true));
        else if (mode === 'minimum badge pollution') {
          const cell = document.querySelector('#priceRows .price-cell:not(.is-minimum)');
          cell.classList.add('is-minimum');
          const badge = document.createElement('span');
          badge.className = 'minimum-badge';
          badge.dataset.adversarialBadge = 'true';
          badge.textContent = '最低';
          cell.append(badge);
        }
        else for (const cell of [...cells].reverse()) rows[0].append(cell);
        return {
          envelope,
          rowCount: document.querySelectorAll('#priceRows tr[data-market-id]').length,
          originalMarkets: rows.map(row => row.dataset.marketId),
          actualMarkets: [...document.querySelectorAll('#priceRows tr[data-market-id]')].map(row => row.dataset.marketId),
          uniqueMarkets: new Set([...document.querySelectorAll('#priceRows tr[data-market-id]')].map(row => row.dataset.marketId)).size,
          tiers: [...document.querySelector('#priceRows tr[data-market-id]').querySelectorAll('.price-cell')].map(cell => cell.dataset.tier)
        };
      }, corruption);
      assert.equal(before.rowCount, data.countries.length, 'the adversarial fixture retains the expected row count');
      if (corruption === 'duplicate market row') assert.equal(before.uniqueMarkets, data.countries.length - 1);
      else if (corruption === 'swapped market rows') {
        assert.equal(before.uniqueMarkets, data.countries.length, 'all market identities remain valid and unique');
        assert.notDeepEqual(before.actualMarkets, before.originalMarkets, 'only the static row ordering is corrupted');
      }
      else if (corruption === 'minimum badge pollution') {
        assert.equal(await page.locator('[data-adversarial-badge="true"]').count(), 1, 'a nonminimum cell now falsely claims a minimum');
        assert.deepEqual(before.actualMarkets, before.originalMarkets);
      }
      else {
        assert.equal(before.tiers.length, data.tiers.length, 'the adversarial fixture retains the expected cell count');
        assert.notDeepEqual(before.tiers, data.tiers.map(tier => tier.id));
      }
      release();
      await waitForSnapshot(page);
      assert.equal(await page.locator('#icloud-price-data').textContent(), before.envelope, 'reconciliation must not rewrite its authority');
      const marketIds = await page.locator('#priceRows tr[data-market-id]').evaluateAll(rows => rows.map(row => row.dataset.marketId));
      const defaultTier = data.tiers.find(tier => tier.id === '200GB')?.id ?? data.tiers[0].id;
      const expected = [...data.countries].sort((a, b) => a.plans[defaultTier].cnyRank - b.plans[defaultTier].cnyRank || a.marketId.localeCompare(b.marketId, 'en'));
      assert.deepEqual(marketIds, expected.map(country => country.marketId), 'the full unique market projection and order must come from the snapshot');
      const rowTiers = await page.locator('#priceRows tr[data-market-id]').evaluateAll(rows => rows.map(row => [...row.querySelectorAll('.price-cell')].map(cell => cell.dataset.tier)));
      assert.deepEqual(rowTiers, expected.map(() => data.tiers.map(tier => tier.id)), 'every row must contain the complete ordered tier projection');
      const visibleProjection = await page.locator('#priceRows tr[data-market-id]').evaluateAll(rows => rows.map(row => ({
        marketId: row.dataset.marketId,
        name: row.querySelector('.country-name').textContent,
        prices: [...row.querySelectorAll('.price-cell .price-local')].map(cell => cell.textContent),
        topRank: row.firstElementChild.classList.contains('rank-top'),
        minimums: [...row.querySelectorAll('.price-cell')].map(cell => ({
          className: cell.classList.contains('is-minimum'),
          badges: cell.querySelectorAll('.minimum-badge').length
        }))
      })));
      assert.deepEqual(visibleProjection, expected.map(country => ({
        marketId: country.marketId,
        name: country.nameZh || country.country,
        prices: data.tiers.map(tier => country.plans[tier.id].formattedPrice),
        topRank: country.plans[defaultTier].cnyRank <= 3,
        minimums: data.tiers.map(tier => ({
          className: country.plans[tier.id].cnyRank === 1,
          badges: country.plans[tier.id].cnyRank === 1 ? 1 : 0
        }))
      })));
      assert.deepEqual(mainRequests, []);
      assert.deepEqual(errors, []);
    } finally { release(); await browser.close(); }
  });
}

for (const corruption of ['amount', 'navigation target']) {
  for (const [fixtureAmount, expectedText] of [[null, null], [4.8, '¥4.80'], [4, '¥4.00'], [4.83, '¥4.83']]) {
    test('minimum cards recover a corrupted static ' + corruption + ' from embedded rank-one prices (' + (fixtureAmount ?? 'current data') + ')', { timeout: 30000 }, async context => {
      const session = await snapshotSession(context, 'minimum card projection', { width: 1024 });
      if (!session) return;
      const { page, browser, data, url, mainRequests, errors } = session;
      const tier = data.tiers[0];
      const winners = data.countries.filter(country => country.plans[tier.id].cnyRank === 1).sort((a, b) => a.marketId.localeCompare(b.marketId, 'en'));
      assert.ok(winners.length > 0);
      const expected = winners[0];
      if (fixtureAmount !== null) {
        // Synthetic display boundary: keep original local prices/history intact.
        // Fixed whole/tenth/cent values catch the regression regardless of daily FX.
        for (const country of data.countries) {
          country.plans[tier.id].cnyPrice = country === expected ? fixtureAmount : fixtureAmount + 10;
        }
        rerankPriceFixture(data);
        await page.route(candidate => candidate.pathname === '/', async route => {
          await route.fulfill({ contentType: 'text/html', body: await snapshotHtml(data) });
        });
      }
      const wrongTarget = data.countries.find(country => country.plans[tier.id].cnyRank !== 1);
      assert.ok(wrongTarget, 'the fixture needs a nonminimum navigation target');
      let release;
      const pendingModule = new Promise(resolve => { release = resolve; });
      await page.route('**/script.js?v=*', async route => { await pendingModule; await route.continue(); });
      try {
        await page.goto(url, { waitUntil: 'commit' });
        await page.waitForSelector('.minimum-card');
        const untouched = await page.evaluate(({ mode, tierId, wrongId }) => {
          const card = document.querySelector('.minimum-card[data-tier="' + tierId + '"]');
          const original = { envelope: document.querySelector('#icloud-price-data').textContent, rows: document.querySelector('#priceRows').innerHTML };
          if (mode === 'amount') card.querySelector('.minimum-price').textContent = '¥0.01';
          else card.dataset.marketId = wrongId;
          return original;
        }, { mode: corruption, tierId: tier.id, wrongId: wrongTarget.marketId });
        release();
        await waitForSnapshot(page);
        assert.equal(await page.locator('#icloud-price-data').textContent(), untouched.envelope);
        const card = page.locator('.minimum-card[data-tier="' + tier.id + '"]');
        assert.equal(await card.locator('.minimum-price').textContent(), expectedText ?? '¥' + uiMoneyFormatter.format(expected.plans[tier.id].cnyPrice));
        assert.equal(await card.getAttribute('data-market-id'), expected.marketId);
        await card.click();
        await assertMinimumNavigation(page, expected.marketId, tier.id);
        assert.deepEqual(mainRequests, []);
        assert.deepEqual(errors, []);
      } finally { release(); await browser.close(); }
    });
  }
}

for (const trigger of ['search', 'country sort', 'tier sort', 'minimum card', 'country history', 'publication history']) {
  test('device clock rollback preserves ' + trigger + ' without lifecycle events', { timeout: 30000 }, async context => {
    const session = await snapshotSession(context, 'clock-independent interactions', { width: 1024 });
    if (!session) return;
    const { page, browser, data, url, mainRequests, errors } = session;
    let historyRequests = 0;
    page.on('request', request => { if (/\/data\/(?:history|minimum-history)\.json/.test(new URL(request.url()).pathname)) historyRequests++; });
    try {
      await page.goto(url, { waitUntil: 'domcontentloaded' });
      await waitForSnapshot(page);
      assert.ok(await page.locator('.minimum-badge').count() > 0);
      const dates = await page.locator('#updatedAt, #fxStatus, #applePublishedDate').allTextContents();
      const minimum = page.locator('.minimum-card').first();
      const minimumTarget = { marketId: await minimum.getAttribute('data-market-id'), tierId: await minimum.getAttribute('data-tier') };
      // Deliberately leave pageshow/visibilitychange idle: interaction guards also ignore device time.
      await page.evaluate(now => { Date.now = () => now; }, Date.parse(data.generatedAt) - 3650 * 86400000);
      if (trigger === 'search') {
        await page.locator('#searchInput').fill('美国');
        await page.waitForFunction(() => document.querySelectorAll('#priceRows tr[data-market-id]').length === 1);
        assert.equal(await page.locator('#searchInput').inputValue(), '美国');
      } else if (trigger === 'country sort') {
        await page.locator('button[data-sort="country"]').click();
        assert.equal(await page.locator('button[data-sort="country"]').locator('xpath=ancestor::th').getAttribute('aria-sort'), 'ascending');
      } else if (trigger === 'tier sort') {
        const sort = page.locator('button[data-sort-tier]:visible').first();
        await sort.click();
        assert.notEqual(await sort.locator('xpath=ancestor::th').getAttribute('aria-sort'), 'none');
      } else if (trigger === 'minimum card') {
        await minimum.click();
        await assertMinimumNavigation(page, minimumTarget.marketId, minimumTarget.tierId);
      } else if (trigger === 'country history') {
        await page.locator('.country-history-button').first().click();
        await waitForAcceptedCountryHistory(page);
        assert.equal(await page.locator('#historyDialog').evaluate(dialog => dialog.open), true);
      } else {
        await page.locator('#publishedDateButton').click();
        await page.waitForFunction(() => document.querySelector('#publishedDateRows tr')?.cells.length === 2);
        assert.equal(await page.locator('#publishedDateDialog').evaluate(dialog => dialog.open), true);
      }
      assert.equal(await page.locator('#searchInput').isEnabled(), true);
      assert.equal(await page.locator('.minimum-card').count(), data.tiers.length);
      assert.ok((await page.locator('#priceRows tr[data-market-id] > td:first-child').allTextContents()).every(text => text !== '—'));
      assert.deepEqual(await page.locator('#updatedAt, #fxStatus, #applePublishedDate').allTextContents(), dates);
      const expectedRequests = ['country history', 'publication history'].includes(trigger) ? 1 : 0;
      assert.equal(historyRequests, expectedRequests, 'only an explicitly requested uncached history may fetch');
      await page.evaluate(now => {
        Date.now = () => now;
        window.dispatchEvent(new Event('pageshow'));
      }, Date.parse(data.generatedAt) + 3650 * 86400000);
      await waitForSnapshot(page);
      assert.equal(await page.locator('.minimum-card').count(), data.tiers.length);
      assert.equal(historyRequests, expectedRequests, 'lifecycle events never add a request');
      assert.deepEqual(mainRequests, []);
      assert.deepEqual(errors, []);
    } finally { await browser.close(); }
  });
}

// Force the delayed focus callback to run after the next user action rather
// than relying on browser/runner timing. This must fail with unconditional
// requestAnimationFrame focus restoration.
for (const kind of ['country', 'publication']) {
  test('closing ' + kind + ' history respects focus moved before its delayed restoration', { timeout: 45000 }, async context => {
    const session = await snapshotSession(context, kind + ' delayed close focus');
    if (!session) return;
    const { page, browser, url, errors } = session;
    await page.route('**/data/history.json*', route => route.fulfill({ status: 503, contentType: 'application/json', body: '{}' }));
    const dialogSelector = kind === 'country' ? '#historyDialog' : '#publishedDateDialog';
    const triggerSelector = kind === 'country' ? '.country-history-button' : '#publishedDateButton';
    try {
      await page.goto(url, { waitUntil: 'domcontentloaded' });
      await waitForSnapshot(page);
      for (const nextAction of ['search', 'new dialog', 'normal restore']) {
        await page.locator(triggerSelector).first().click();
        assert.equal(await page.locator(dialogSelector).evaluate(dialog => dialog.open), true);
        await page.evaluate(async selector => {
          globalThis.__savedCloseRaf = window.requestAnimationFrame;
          globalThis.__closeRafQueue = [];
          window.requestAnimationFrame = callback => {
            globalThis.__closeRafQueue.push(callback);
            return globalThis.__closeRafQueue.length;
          };
          const dialog = document.querySelector(selector);
          dialog.querySelector('button').focus();
          const closed = new Promise(resolve => dialog.addEventListener('close', resolve, { once: true }));
          dialog.close();
          await closed;
        }, dialogSelector);
        await page.waitForFunction(() => globalThis.__closeRafQueue.length > 0, null, { polling: 10 });
        await page.evaluate(({ nextAction }) => {
          if (nextAction === 'search') document.querySelector('#searchInput').focus();
          if (nextAction === 'new dialog') {
            const dialog = document.createElement('dialog');
            dialog.id = 'reviewNewFocusDialog';
            const button = document.createElement('button');
            button.id = 'reviewNewFocusButton';
            button.textContent = 'New dialog action';
            dialog.append(button); document.body.append(dialog);
            dialog.showModal(); button.focus();
          }
          const queued = globalThis.__closeRafQueue;
          window.requestAnimationFrame = globalThis.__savedCloseRaf;
          delete globalThis.__savedCloseRaf; delete globalThis.__closeRafQueue;
          for (const callback of queued) callback(performance.now());
        }, { nextAction });
        if (nextAction === 'search') {
          assert.equal(await page.evaluate(() => document.activeElement?.id), 'searchInput', 'late close callback cannot steal explicitly moved focus');
          await page.locator('#searchInput').fill('zzzz_no_such_market_zzzz');
          await page.waitForFunction(() => document.querySelectorAll('#priceRows tr[data-market-id]').length === 0);
          await page.locator('#searchInput').fill('');
          await page.waitForFunction(() => document.querySelectorAll('#priceRows tr[data-market-id]').length > 0);
        } else if (nextAction === 'new dialog') {
          assert.equal(await page.evaluate(() => document.activeElement?.id), 'reviewNewFocusButton', 'old restoration cannot focus behind a newer modal');
          await page.evaluate(() => { const dialog = document.querySelector('#reviewNewFocusDialog'); dialog.close(); dialog.remove(); });
        } else {
          assert.equal(await page.locator(triggerSelector).first().evaluate(button => document.activeElement === button), true, 'ordinary close still restores its trigger');
        }
      }
      assert.deepEqual(errors, []);
    } finally { await browser.close(); }
  });
}

for (const kind of ['country', 'publication']) {
test(kind + ' history close still restores a replacement trigger when the original is detached', { timeout: 30000 }, async context => {
  const session = await snapshotSession(context, kind + ' detached history trigger restoration');
  if (!session) return;
  const { page, browser, url, errors } = session;
  await page.route('**/data/history.json*', route => route.fulfill({ status: 503, contentType: 'application/json', body: '{}' }));
  try {
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await waitForSnapshot(page);
    const trigger = page.locator(kind === 'country' ? '.country-history-button' : '#publishedDateButton').first();
    const marketId = kind === 'country' ? await trigger.evaluate(button => button.closest('tr').dataset.marketId) : null;
    await trigger.click();
    await page.evaluate(({ kind, marketId }) => {
      const row = kind === 'country' ? [...document.querySelectorAll('#priceRows tr[data-market-id]')].find(row => row.dataset.marketId === marketId) : null;
      const original = kind === 'country' ? row.querySelector('.country-history-button') : document.querySelector('#publishedDateButton');
      const replacement = original.cloneNode(true);
      replacement.dataset.focusReplacement = 'true';
      original.replaceWith(replacement);
      document.querySelector(kind === 'country' ? '#closeHistory' : '#closePublishedDate').focus();
      document.querySelector(kind === 'country' ? '#historyDialog' : '#publishedDateDialog').close();
    }, { kind, marketId });
    await page.waitForFunction(() => document.activeElement?.dataset.focusReplacement === 'true');
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
}


for (const entry of ['country button', 'country price cell', 'publication button']) {
  test('history opened through ' + entry + ' returns focus to its semantic trigger, not an older search focus', { timeout: 30000 }, async context => {
    const session = await snapshotSession(context, entry + ' native focus baseline');
    if (!session) return;
    const { page, browser, url, errors } = session;
    await page.route('**/data/history.json*', route => route.fulfill({ status: 503, contentType: 'application/json', body: '{}' }));
    const publication = entry === 'publication button';
    const dialogSelector = publication ? '#publishedDateDialog' : '#historyDialog';
    const closeSelector = publication ? '#closePublishedDate' : '#closeHistory';
    try {
      await page.goto(url, { waitUntil: 'domcontentloaded' });
      await waitForSnapshot(page);
      const target = publication ? page.locator('#publishedDateButton') : page.locator('.country-history-button').first();
      await page.locator('#searchInput').focus();
      assert.equal(await page.evaluate(() => document.activeElement?.id), 'searchInput');
      const scrollBefore = await page.evaluate(() => ({ x: scrollX, y: scrollY }));
      // HTMLElement.click does not itself focus a button. The price-cell entry
      // also exercises the delegated, non-focusable row click path.
      await page.evaluate(entry => {
        if (entry === 'publication button') document.querySelector('#publishedDateButton').click();
        else if (entry === 'country price cell') document.querySelector('#priceRows .price-cell').click();
        else document.querySelector('.country-history-button').click();
      }, entry);
      assert.equal(await page.locator(dialogSelector).evaluate(dialog => dialog.open), true);
      assert.deepEqual(await page.evaluate(() => ({ x: scrollX, y: scrollY })), scrollBefore, 'priming the return target must not scroll the underlying page');
      await page.locator(closeSelector).click();
      await page.waitForFunction(selector => !document.querySelector(selector).open, dialogSelector);
      await page.waitForFunction(publication => {
        const trigger = document.querySelector(publication ? '#publishedDateButton' : '.country-history-button');
        return document.activeElement === trigger;
      }, publication);
      assert.equal(await target.evaluate(button => document.activeElement === button), true);
      assert.deepEqual(errors, []);
    } finally { await browser.close(); }
  });
}

async function assertCountryHistoryFocus(page, { touch = false, outlineOffset }) {
  const trigger = page.locator('.country-history-button:not(:disabled)').first();
  const close = page.locator('#closeHistory');
  const activate = locator => touch ? locator.tap() : locator.click();
  const settled = async () => {
    await page.waitForFunction(() => !document.querySelector('#historyDialog').open
      && document.activeElement?.matches('.country-history-button'));
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  };
  const assertRing = async (visible, scenario) => {
    const result = await trigger.evaluate(button => {
      const style = getComputedStyle(button);
      return { focused: document.activeElement === button, style: style.outlineStyle,
        width: style.outlineWidth, offset: style.outlineOffset,
        pointerMode: document.documentElement.hasAttribute('data-country-history-pointer') };
    });
    assert.equal(result.focused, true, 'closing history retains semantic trigger focus');
    assert.equal(result.pointerMode, !visible, scenario || 'latest input mode is preserved');
    if (visible) {
      assert.equal(result.style, 'solid', 'keyboard focus remains visibly outlined');
      assert.equal(result.width, '2px');
      assert.equal(result.offset, outlineOffset);
    } else {
      assert.equal(result.style, 'none', 'pointer return must not retain the inherited blue ring');
    }
  };

  // A text input is deliberately focused first: its native visible focus can
  // propagate through showModal()/close() even when the next action is a click.
  await page.locator('#searchInput').focus();
  for (let cycle = 0; cycle < 3; cycle += 1) {
    await activate(trigger);
    await page.waitForSelector('#historyDialog[open]');
    await activate(close);
    await settled();
    await assertRing(false);

    // The reported regression: Escape must not turn a pointer-only
    // history session into keyboard navigation, even after repeated opens.
    await activate(trigger);
    await page.waitForSelector('#historyDialog[open]');
    await page.keyboard.press('Escape');
    await settled();
    await assertRing(false, 'pointer open + Escape remains pointer mode');
    await page.keyboard.press('Shift');
    await page.keyboard.press('Escape');
    await assertRing(false, 'modifiers and dismissal do not start keyboard navigation');
  }

  // Browser/system shortcuts alone do not start page keyboard navigation.
  for (const shortcut of ['Control+c', 'Meta+c', 'Alt+c']) {
    await activate(trigger);
    await page.waitForSelector('#historyDialog[open]');
    await page.keyboard.press(shortcut);
    assert.equal(await page.evaluate(() => document.documentElement.hasAttribute('data-country-history-pointer')), true,
      shortcut + ' preserves pointer presentation');
    await page.keyboard.press('Escape');
    await settled();
    await assertRing(false);
  }
  // Ordinary keys remove the custom suppression; native button focus-visible
  // need not change for a letter alone. Real Tab/activation visibility is tested below.
  await page.keyboard.press('a');
  assert.deepEqual(await trigger.evaluate(button => ({ focused: document.activeElement === button,
    pointerMode: document.documentElement.hasAttribute('data-country-history-pointer') })),
  { focused: true, pointerMode: false }, 'ordinary input removes custom suppression without moving focus');

  // Delegated non-focusable price-cell entry also restores the semantic button.
  await activate(page.locator('#priceRows tr[data-market-id]').first().locator('.price-cell:visible').first());
  await page.waitForSelector('#historyDialog[open]');
  await activate(close);
  await settled();
  await assertRing(false);

  // Direct activation from the retained pointer focus is a real keyboard
  // action; a preceding Tab is not required to restore its indicator.
  for (const key of ['Enter', 'Space']) {
    await activate(trigger);
    await page.waitForSelector('#historyDialog[open]');
    await page.keyboard.press('Escape');
    await settled();
    await assertRing(false);
    await page.keyboard.press(key);
    await page.waitForSelector('#historyDialog[open]');
    await page.keyboard.press('Escape');
    await settled();
    await assertRing(true, key + ' activation + Escape remains keyboard mode');
  }

  // Tab and Shift+Tab restore the current control's visible indicator
  // after an earlier pointer-only session.
  await activate(trigger);
  await page.waitForSelector('#historyDialog[open]');
  await page.keyboard.press('Escape');
  await settled();
  await assertRing(false);
  await page.keyboard.press('Tab');
  await page.keyboard.press('Shift+Tab');
  await assertRing(true);
  await page.keyboard.press('Enter');
  await page.waitForSelector('#historyDialog[open]');
  await page.keyboard.press('Escape');
  await settled();
  await assertRing(true);

  await activate(trigger);
  await page.keyboard.press('Tab');
  assert.equal(await page.locator('#historyDialog').evaluate(dialog => dialog.contains(document.activeElement)), true);
  await page.keyboard.press('Escape');
  await settled();
  await assertRing(true);

  // The most recent navigation/activation wins, not just the opener.
  // A pointer interaction inside a keyboard-opened dialog switches back.
  await page.keyboard.press('Enter');
  await page.waitForSelector('#historyDialog[open]');
  await activate(page.locator('#historyTitle'));
  assert.equal(await page.locator('#historyDialog').evaluate(dialog => dialog.open), true);
  await page.keyboard.press('Escape');
  await settled();
  await assertRing(false, 'keyboard open + pointer interaction + Escape remains pointer mode');

  // Pointer -> keyboard -> pointer -> Escape follows the last pointer,
  // while a further Tab before Escape restores keyboard presentation.
  for (const resumeKeyboard of [false, true]) {
    await activate(trigger);
    await page.waitForSelector('#historyDialog[open]');
    await page.keyboard.press('Tab');
    await activate(page.locator('#historyTitle'));
    assert.equal(await page.locator('#historyDialog').evaluate(dialog => dialog.open), true);
    if (resumeKeyboard) await page.keyboard.press('Tab');
    await page.keyboard.press('Escape');
    await settled();
    await assertRing(resumeKeyboard, 'mixed input follows the latest real navigation/activation');
  }

  // Keyboard activation of the close button must keep a visible return ring.
  await page.keyboard.press('Enter');
  await page.waitForSelector('#historyDialog[open]');
  await close.focus();
  await page.keyboard.press('Enter');
  await settled();
  await assertRing(true);

  // Switching back to pointer input must not leave keyboard styling sticky.
  await activate(trigger);
  await activate(close);
  await settled();
  await assertRing(false);

  // Assistive/synthetic activation may have no pointerdown or keydown. Start
  // from text-input focus, which provides a visible native focus baseline.
  await page.locator('#searchInput').focus();
  assert.equal(await page.locator('#searchInput').evaluate(input => getComputedStyle(input).outlineStyle),
    'solid', 'pointer suppression leaves other controls visibly focusable');
  await trigger.evaluate(button => button.click());
  await page.waitForSelector('#historyDialog[open]');
  await page.keyboard.press('Escape');
  await settled();
  await assertRing(true, 'detail=0 activation + Escape remains keyboard/assistive mode');

  // A detail=0 close clears pointer suppression and retains real focus;
  // it cannot by itself guarantee the browser's native :focus-visible.
  await activate(trigger);
  await page.waitForSelector('#historyDialog[open]');
  await close.evaluate(button => button.click());
  await settled();
  assert.deepEqual(await trigger.evaluate(button => ({
    focused: document.activeElement === button,
    pointerMode: document.documentElement.hasAttribute('data-country-history-pointer')
  })), { focused: true, pointerMode: false }, 'detail=0 close clears pointer mode and retains trigger focus');

  // With a visible text-input baseline, assistive open and close preserve
  // the native indicator as in the existing accessibility regression.
  await page.locator('#searchInput').focus();
  await trigger.evaluate(button => button.click());
  await page.waitForSelector('#historyDialog[open]');
  await close.evaluate(button => button.click());
  await settled();
  await assertRing(true, 'detail=0 open and close preserve the native visible baseline');

  if (!touch) {
    // Click the actual backdrop outside the dialog rectangle, not a rounded
    // border corner (which has different hit testing between browser engines).
    await trigger.click();
    const bounds = await page.locator('#historyDialog').boundingBox();
    assert.ok(bounds && bounds.x > 2, 'desktop dialog leaves a clickable backdrop');
    const point = { x: bounds.x / 2, y: bounds.y + bounds.height / 2 };
    const viewport = page.viewportSize();
    assert.ok(viewport && point.x > 0 && point.x < viewport.width
      && point.y > 0 && point.y < viewport.height, 'backdrop point is inside the viewport');
    assert.ok(point.x < bounds.x, 'backdrop point is outside the dialog rectangle');
    await page.evaluate(() => {
      document.addEventListener('click', event => {
        globalThis.__historyBackdropTarget = event.target.id;
      }, { once: true, capture: true });
    });
    await page.mouse.click(point.x, point.y);
    assert.equal(await page.evaluate(() => globalThis.__historyBackdropTarget), 'historyDialog',
      'native backdrop click must target the history dialog');
    await settled();
    await assertRing(false);
  }

}

for (const touch of [false, true]) {
  test('country history focus indicator follows ' + (touch ? 'touch and keyboard' : 'mouse and keyboard'), { timeout: 60000 }, async context => {
    const session = await snapshotSession(context, 'country history focus presentation', { width: touch ? 390 : 1280, hasTouch: touch });
    if (!session) return;
    const { page, browser, url, errors } = session;
    try {
      await page.goto(url, { waitUntil: 'domcontentloaded' });
      await waitForSnapshot(page);
      await assertCountryHistoryFocus(page, { touch, outlineOffset: '3px' });
      assert.deepEqual(errors, []);
    } finally { await browser.close(); }
  });
}

async function assertHistoryDismissalBoundaries(page, { triggerSelector, dialogSelector, closeSelector, touch }) {
  const trigger = page.locator(triggerSelector).first();
  const dialog = page.locator(dialogSelector);
  const activate = locator => touch ? locator.tap() : locator.click();
  const label = dialogSelector + ' [' + (touch ? 'touch' : 'mouse') + ']';
  const startTrace = () => page.evaluate(selector => {
    globalThis.__historyBoundaryTraceCleanup?.();
    const dialog = document.querySelector(selector);
    globalThis.__historyBoundaryTrace = [];
    const capture = event => {
      const box = dialog.getBoundingClientRect();
      const trace = globalThis.__historyBoundaryTrace;
      const point = event.changedTouches?.[0] || event;
      trace.push({ type: event.type, x: point.clientX, y: point.clientY,
        pointerId: event.pointerId ?? null, pointerType: event.pointerType ?? null,
        eventClass: event.constructor.name, primary: event.isPrimary ?? null,
        button: event.button ?? null, buttons: event.buttons ?? null, detail: event.detail, trusted: event.isTrusted,
        target: event.target.id || event.target.tagName, ownTarget: event.target === dialog,
        inside: dialog.contains(event.target), open: dialog.open,
        outside: point.clientX < box.left || point.clientX > box.right || point.clientY < box.top || point.clientY > box.bottom,
        rect: { left: box.left, right: box.right, top: box.top, bottom: box.bottom } });
      if (trace.length > 20) trace.shift();
    };
    const types = ['pointerdown', 'pointerup', 'pointercancel', 'click',
      'mousedown', 'mousemove', 'mouseup', 'touchend', 'dragstart', 'dragend', 'lostpointercapture'];
    for (const type of types) document.addEventListener(type, capture, true);
    globalThis.__historyBoundaryTraceCleanup = () => {
      for (const type of types) document.removeEventListener(type, capture, true);
    };
  }, dialogSelector);
  const resetTrace = () => page.evaluate(() => { globalThis.__historyBoundaryTrace = []; });
  const diagnostics = () => page.evaluate(selector => ({
    open: document.querySelector(selector).open,
    active: document.activeElement?.id || document.activeElement?.tagName,
    events: globalThis.__historyBoundaryTrace
  }), dialogSelector);
  const assertOpen = async scenario => {
    const result = await diagnostics();
    assert.equal(result.open, true, label + ': ' + scenario + '\n' + JSON.stringify(result));
  };
  const pointClick = async (point, requireDialogTarget = false) => {
    await resetTrace();
    if (touch) await page.touchscreen.tap(point.x, point.y);
    else await page.mouse.click(point.x, point.y);
    await page.waitForFunction(() => globalThis.__historyBoundaryTrace.some(event => event.type === 'click'));
    const result = await diagnostics();
    const hit = result.events.findLast(event => event.type === 'click');
    assert.ok(hit?.inside, label + ': real click/tap targets this dialog or its content\n' + JSON.stringify(result));
    if (requireDialogTarget) assert.equal(hit.ownTarget, true,
      label + ': real boundary click targets the dialog element\n' + JSON.stringify(result));
  };
  const geometry = async () => {
    const result = await dialog.evaluate(node => {
      const box = node.getBoundingClientRect();
      const candidates = [0.25, 0.5, 0.75].flatMap(inset => [
        { x: box.left + inset, y: box.top + box.height / 2 },
        { x: box.right - inset, y: box.top + box.height / 2 },
        { x: box.left + box.width / 2, y: box.top + inset },
        { x: box.left + box.width / 2, y: box.bottom - inset }
      ]);
      // Retain a real subpixel border target whose integer mouse coordinates
      // are also inside, so a legacy mouseup can be geometrically verified.
      const border = candidates.find(point => document.elementFromPoint(point.x, point.y) === node
        && Math.floor(point.x) >= box.left && Math.floor(point.x) <= box.right
        && Math.floor(point.y) >= box.top && Math.floor(point.y) <= box.bottom);
      const title = node.querySelector('h2').getBoundingClientRect();
      const interior = { x: title.left + title.width / 2, y: title.top + title.height / 2 };
      return { border, interior, left: box.left,
        interiorHit: node.contains(document.elementFromPoint(interior.x, interior.y)) };
    });
    assert.ok(result.left > 2, label + ': dialog leaves a real backdrop hit target');
    assert.equal(result.interiorHit, true, label + ': title hit is inside the current dialog geometry');
    if (!touch) assert.ok(result.border, label + ': actual dialog border supplies a verified mouse hit target');
    return result;
  };
  await activate(trigger);
  await page.waitForSelector(dialogSelector + '[open]');
  if (dialogSelector === '#minimumHistoryDialog') {
    await page.waitForSelector('#minimumHistoryRetry:not([hidden]):not(:disabled)');
  } else {
    await page.waitForFunction(selector => !document.querySelector(selector).textContent.includes('正在读取'), dialogSelector);
  }
  await startTrace();
  await pointClick((await geometry()).interior);
  await assertOpen('clicking ordinary dialog content does not dismiss');
  if (!touch) {
    await pointClick((await geometry()).border, true);
    await assertOpen('clicking the actual dialog border does not dismiss');
    // Keep both the reported subpixel-border edge and an ordinary title drag.
    // Pointerup supplies the true endpoint even when click retargets/rounds.
    for (const endpoint of ['interior', 'border']) {
      for (const startOutside of [false, true]) {
        const current = await geometry();
        const inner = current[endpoint];
        const outer = { x: current.left / 2, y: inner.y };
        const from = startOutside ? outer : inner, to = startOutside ? inner : outer;
        await resetTrace();
        await page.mouse.move(from.x, from.y);
        await page.mouse.down();
        await page.mouse.move(to.x, to.y);
        await page.mouse.up();
        // WebKit can acknowledge input before dispatching its terminal event.
        // Wait on this gesture, not elapsed time; cancellation is still diagnosed
        // by the unchanged pointerup geometry and open-state assertions below.
        try {
          await page.waitForFunction(() => {
            const trace = globalThis.__historyBoundaryTrace;
            const pointerDownIndex = trace.findIndex(event => event.type === 'pointerdown');
            const downIndex = pointerDownIndex >= 0 ? pointerDownIndex : trace.findIndex(event =>
              event.trusted && event.type === 'mousedown' && event.button === 0);
            const down = trace[downIndex];
            const nativeStart = trace.findIndex((event, index) => index > downIndex
              && event.trusted && event.type === 'dragstart' && event.ownTarget);
            return down && (trace.some(event => down.type === 'pointerdown' && event.pointerId === down.pointerId
              && (event.type === 'pointerup' || event.type === 'pointercancel')
              || event.trusted && event.type === 'mouseup' && event.button === 0)
              || nativeStart > downIndex && trace.some((event, index) => index > nativeStart
                && event.trusted && event.type === 'dragend' && event.ownTarget));
          }, null, { timeout: 5000 });
        } catch (error) {
          const result = await diagnostics();
          console.error('History drag terminal failure:', label, JSON.stringify(result));
          throw new Error(label + ': matched drag terminal event was not delivered\n'
            + JSON.stringify(result), { cause: error });
        }
        const result = await diagnostics();
        const down = result.events.find(event => event.type === 'pointerdown')
          || result.events.find(event => event.trusted && event.type === 'mousedown' && event.button === 0);
        const up = down?.type === 'pointerdown'
          ? result.events.find(event => event.type === 'pointerup' && event.pointerId === down.pointerId) : null;
        const scenario = (startOutside ? 'outside to ' : 'to outside from ') + endpoint;
        assert.equal(down?.outside, startOutside, label + ': drag start geometry ' + scenario + '\n' + JSON.stringify(result));
        if (up) {
          assert.equal(up.outside, !startOutside, label + ': drag endpoint geometry ' + scenario + '\n' + JSON.stringify(result));
        } else {
          const legacyEnd = result.events.find(event => event.trusted && event.type === 'mouseup' && event.button === 0);
          if (legacyEnd) {
            assert.equal(legacyEnd.inside, true, label + ': real mouseup targets this dialog ' + scenario + '\n' + JSON.stringify(result));
            assert.equal(legacyEnd.outside, !startOutside,
              label + ': delivered mouseup endpoint geometry ' + scenario + '\n' + JSON.stringify(result));
            console.log('History drag without pointerup:', label, scenario, JSON.stringify(result));
          } else {
            // Native HTML dragging can own the gesture and suppress pointer/mouse up.
            // Accept only this trace's trusted, ordered start/end from this dialog.
            const downIndex = result.events.indexOf(down);
            const nativeStartIndex = result.events.findIndex((event, index) => index > downIndex
              && event.trusted && event.type === 'dragstart' && event.ownTarget);
            const nativeStart = result.events[nativeStartIndex];
            const nativeEnd = result.events.find((event, index) => index > nativeStartIndex
              && event.trusted && event.type === 'dragend' && event.ownTarget);
            assert.ok(nativeStart && nativeEnd, label + ': a real ordered drag endpoint was delivered ' + scenario + '\n' + JSON.stringify(result));
            assert.equal(nativeStart.outside, startOutside, label + ': native drag start geometry ' + scenario + '\n' + JSON.stringify(result));
            assert.equal(nativeEnd.outside, !startOutside, label + ': native drag endpoint geometry ' + scenario + '\n' + JSON.stringify(result));
            console.log('History native drag:', label, scenario, JSON.stringify(result));
          }
        }
        await assertOpen('dragging ' + scenario + ' does not dismiss');
      }
    }
  }
  // These isolated sequences exercise bookkeeping, not device emulation.
  const rejected = await dialog.evaluate(node => {
    const box = node.getBoundingClientRect();
    const outer = { clientX: box.left / 2, clientY: box.top + box.height / 2 };
    const inner = { clientX: box.left + box.width / 2, clientY: box.top + box.height / 2 };
    const pointer = (type, pointerId = 71, extra = {}) => node.dispatchEvent(new PointerEvent(type,
      { bubbles: true, pointerId, pointerType: 'mouse', isPrimary: true, button: 0, ...outer, ...extra }));
    const click = (detail = 1, pointerId) => node.dispatchEvent(pointerId === undefined
      ? new MouseEvent('click', { bubbles: true, detail, button: 0, ...outer })
      : new PointerEvent('click', { bubbles: true, detail, button: 0, pointerId, ...outer }));
    const results = [];
    pointer('pointerdown'); pointer('pointercancel'); click(); results.push(['cancelled', node.open]);
    for (const type of ['dragstart', 'dragend']) {
      pointer('pointerdown');
      node.dispatchEvent(new DragEvent(type, { bubbles: true, ...outer }));
      pointer('pointerup'); click();
      results.push([type + ' invalidates an older pointer gesture', node.open]);
    }
    pointer('pointerdown'); pointer('pointerup', 71, inner); click();
    results.push(['inside release with outside click coordinates', node.open]);
    pointer('pointerdown'); pointer('pointerup', 72); click(); results.push(['different pointerup', node.open]);
    pointer('pointerdown'); pointer('pointerup');
    pointer('pointerdown', 71, inner); pointer('pointerup', 71, inner); click(); results.push(['new interior gesture', node.open]);
    pointer('pointerdown', 71, { isPrimary: false }); pointer('pointerup', 71, { isPrimary: false });
    click(); results.push(['nonprimary gesture', node.open]);
    pointer('pointerdown'); pointer('pointerup'); click(0); results.push(['detail-zero activation', node.open]);
    return results;
  });
  for (const [scenario, open] of rejected) assert.equal(open, true, label + ': ' + scenario + ' cannot dismiss');
  // WebKit's real touch path has pointerdown/up ID 2 and compatibility click ID 1.
  const compatibilityClosed = await dialog.evaluate(node => {
    const box = node.getBoundingClientRect();
    const common = { bubbles: true, pointerId: 2, pointerType: 'touch', isPrimary: true,
      button: 0, clientX: box.left / 2, clientY: box.top + box.height / 2 };
    node.dispatchEvent(new PointerEvent('pointerdown', common));
    node.dispatchEvent(new PointerEvent('pointerup', common));
    node.dispatchEvent(new PointerEvent('click', { ...common, pointerId: 1, pointerType: 'mouse', detail: 1 }));
    return !node.open;
  });
  assert.equal(compatibilityClosed, true, label + ': paired primary gesture accepts compatibility click ID');
  await page.waitForFunction(selector => document.activeElement === document.querySelector(selector), triggerSelector);
  await activate(trigger);
  await page.waitForSelector(dialogSelector + '[open]');
  if (dialogSelector === '#minimumHistoryDialog') {
    await page.waitForSelector('#minimumHistoryRetry:not([hidden]):not(:disabled)');
  } else {
    await page.waitForFunction(selector => !document.querySelector(selector).textContent.includes('正在读取'), dialogSelector);
  }
  const current = await geometry();
  await pointClick({ x: current.left / 2, y: current.interior.y }, true);
  console.log('History backdrop input:', label, JSON.stringify(await diagnostics()));
  try {
    await page.waitForFunction(selector => !document.querySelector(selector).open, dialogSelector);
  } catch (error) {
    const result = await diagnostics();
    console.error('History backdrop close failure:', label, JSON.stringify(result));
    throw new Error(label + ': real backdrop click did not dismiss\n'
      + JSON.stringify(result), { cause: error });
  }
  await page.waitForFunction(selector => document.activeElement === document.querySelector(selector), triggerSelector);
  await activate(trigger);
  await page.waitForSelector(dialogSelector + '[open]');
  await page.locator(closeSelector).focus();
  await page.keyboard.press('Enter');
  await page.waitForFunction(selector => !document.querySelector(selector).open, dialogSelector);
  await page.waitForFunction(selector => document.activeElement === document.querySelector(selector), triggerSelector);
  await page.keyboard.press('Tab');
  assert.equal(await trigger.evaluate(node => document.activeElement === node), false, label + ': Tab continues after the returned trigger');
  await page.keyboard.press('Shift+Tab');
  assert.equal(await trigger.evaluate(node => document.activeElement === node), true, label + ': Shift+Tab returns to the same navigation position');
  await page.evaluate(() => globalThis.__historyBoundaryTraceCleanup());
}

async function assertNativeHistoryCloseLifecycle(page, { triggerSelector, dialogSelector, closeSelector }) {
  const trigger = page.locator(triggerSelector).first();
  await trigger.click();
  await page.waitForSelector(dialogSelector + '[open]');
  await page.evaluate(async selector => {
    const dialog = document.querySelector(selector);
    const closed = new Promise(resolve => dialog.addEventListener('close', resolve, { once: true }));
    dialog.close();
    document.querySelector('#searchInput').focus();
    await closed;
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  }, dialogSelector);
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'searchInput', 'queued close cannot steal a newer search focus');

  await trigger.click();
  await page.waitForSelector(dialogSelector + '[open]');
  await page.evaluate(async selector => {
    const dialog = document.querySelector(selector);
    const closed = new Promise(resolve => dialog.addEventListener('close', resolve, { once: true }));
    dialog.close();
    const newer = document.createElement('dialog');
    newer.id = 'newerHistoryFocusDialog';
    const action = document.createElement('button');
    action.id = 'newerHistoryFocusAction'; action.textContent = 'Newer dialog';
    newer.append(action); document.body.append(newer); newer.showModal(); action.focus();
    await closed;
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  }, dialogSelector);
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'newerHistoryFocusAction', 'old close cannot take focus from a newer modal');
  await page.evaluate(() => {
    const newer = document.querySelector('#newerHistoryFocusDialog'); newer.close(); newer.remove();
  });

  await trigger.click();
  await page.waitForSelector(dialogSelector + '[open]');
  await page.evaluate(async ({ selector, triggerSelector }) => {
    const dialog = document.querySelector(selector);
    const oldClosed = new Promise(resolve => dialog.addEventListener('close', resolve, { once: true }));
    const box = dialog.getBoundingClientRect();
    const oldPointer = { bubbles: true, pointerId: 71, pointerType: 'mouse', isPrimary: true,
      button: 0, clientX: box.left / 2, clientY: box.top + box.height / 2 };
    dialog.dispatchEvent(new PointerEvent('pointerdown', oldPointer));
    dialog.close();
    document.querySelector(triggerSelector).click();
    dialog.dispatchEvent(new PointerEvent('pointerup', oldPointer));
    dialog.dispatchEvent(new PointerEvent('click', { ...oldPointer, detail: 1 }));
    await oldClosed;
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  }, { selector: dialogSelector, triggerSelector });
  assert.equal(await page.locator(dialogSelector).evaluate(dialog => dialog.open && dialog.contains(document.activeElement)), true,
    dialogSelector + ': an older close or held pointer cannot clear/dismiss the reopened session or take its focus');
  await trigger.evaluate(node => {
    const replacement = node.cloneNode(true);
    replacement.dataset.focusReplacement = 'true';
    node.replaceWith(replacement);
  });
  await page.locator(closeSelector).click();
  await page.waitForFunction(selector => !document.querySelector(selector).open, dialogSelector);
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const replacementFocus = await page.evaluate(selector => ({
    replacement: document.activeElement?.dataset.focusReplacement === 'true',
    active: document.activeElement?.id || document.activeElement?.tagName,
    open: document.querySelector(selector).open
  }), dialogSelector);
  assert.equal(replacementFocus.replacement, true, dialogSelector + ': reopened replacement trigger owns focus\n' + JSON.stringify(replacementFocus));
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForFunction(selector => document.querySelector(selector) && !document.querySelector(selector).disabled, triggerSelector);
  await trigger.click();
  await page.waitForSelector(dialogSelector + '[open]');
  await page.evaluate(async ({ triggerSelector, dialogSelector }) => {
    const dialog = document.querySelector(dialogSelector);
    const closed = new Promise(resolve => dialog.addEventListener('close', resolve, { once: true }));
    document.querySelector(triggerSelector).disabled = true;
    dialog.close();
    await closed;
  }, { triggerSelector, dialogSelector });
  await page.waitForFunction(() => document.activeElement?.id === 'priceWorkspace');
  await page.reload({ waitUntil: 'domcontentloaded' });
}

for (const touch of [false, true]) {
  test('all history dialogs distinguish real backdrop from interior ' + (touch ? 'touch' : 'mouse'), { timeout: 60000 }, async context => {
    const session = await snapshotSession(context, 'history dismissal boundaries', { width: touch ? 390 : 1280, hasTouch: touch });
    if (!session) return;
    const { page, browser, url, errors } = session;
    await page.route('**/data/history.json*', route => route.fulfill({ status: 503, contentType: 'application/json', body: '{}' }));
    await page.route('**/data/minimum-history.json*', route => route.fulfill({ status: 503, contentType: 'application/json', body: '{}' }));
    try {
      await page.goto(url, { waitUntil: 'domcontentloaded' });
      await waitForSnapshot(page);
      for (const definition of [
        { triggerSelector: '.country-history-button:not(:disabled)', dialogSelector: '#historyDialog', closeSelector: '#closeHistory' },
        { triggerSelector: '#publishedDateButton', dialogSelector: '#publishedDateDialog', closeSelector: '#closePublishedDate' },
        { triggerSelector: '#minimumHistoryButton', dialogSelector: '#minimumHistoryDialog', closeSelector: '#closeMinimumHistory' }
      ]) await assertHistoryDismissalBoundaries(page, { ...definition, touch });
      assert.deepEqual(errors, []);
    } finally { await browser.close(); }
  });
}

test('every history close preserves newer focus and the reopened semantic trigger', { timeout: 60000 }, async context => {
  const session = await snapshotSession(context, 'native history close lifecycle', { width: 1280 });
  if (!session) return;
  const { page, browser, url, errors } = session;
  await page.route('**/data/history.json*', route => route.fulfill({ status: 503, contentType: 'application/json', body: '{}' }));
  await page.route('**/data/minimum-history.json*', route => route.fulfill({ status: 503, contentType: 'application/json', body: '{}' }));
  try {
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await waitForSnapshot(page);
    for (const definition of [
      { triggerSelector: '.country-history-button:not(:disabled)', dialogSelector: '#historyDialog', closeSelector: '#closeHistory' },
      { triggerSelector: '#publishedDateButton', dialogSelector: '#publishedDateDialog', closeSelector: '#closePublishedDate' },
      { triggerSelector: '#minimumHistoryButton', dialogSelector: '#minimumHistoryDialog', closeSelector: '#closeMinimumHistory' }
    ]) {
      await waitForSnapshot(page);
      await assertNativeHistoryCloseLifecycle(page, definition);
    }
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

for (const kind of ['country', 'publication']) {
  test(kind + ' history preserves focus through clock rollback and handles an unavailable return trigger', { timeout: 45000 }, async context => {
    const session = await snapshotSession(context, 'history focus independent from device time', { width: 1280 });
    if (!session) return;
    const { page, browser, data, url, errors, mainRequests } = session;
    const selector = kind === 'country' ? '#historyDialog' : '#publishedDateDialog';
    let historyCalls = 0;
    await page.route('**/data/history.json*', route => { historyCalls++; return route.continue(); });
    try {
      await page.goto(url, { waitUntil: 'domcontentloaded' });
      await waitForSnapshot(page);
      for (const unavailable of [false, true]) {
        const trigger = page.locator(kind === 'country' ? '.country-history-button:not(:disabled)' : '#publishedDateButton').first();
        await trigger.click();
        if (kind === 'country') await waitForAcceptedCountryHistory(page);
        else await page.waitForFunction(() => document.querySelector('#publishedDateRows tr')?.cells.length === 2);
        await page.waitForSelector(selector + '[open]');
        const acceptedCalls = historyCalls;
        await page.locator(kind === 'country' ? '#closeHistory' : '#closePublishedDate').focus();
        const activeId = await page.evaluate(() => document.activeElement.id);
        const records = await page.locator(kind === 'country' ? '#historyRows' : '#publishedDateRows').textContent();
        await page.evaluate(now => {
          Date.now = () => now;
          window.dispatchEvent(new Event('pageshow'));
          document.dispatchEvent(new Event('visibilitychange'));
        }, Date.parse(data.generatedAt) - 3650 * 86400000);
        assert.equal(await trigger.isEnabled(), true, 'clock rollback leaves the semantic trigger enabled');
        assert.equal(await page.locator(selector).evaluate(dialog => dialog.open), true);
        assert.equal(await page.evaluate(() => document.activeElement.id), activeId, 'clock changes do not move focus');
        assert.equal(await page.locator(kind === 'country' ? '#historyRows' : '#publishedDateRows').textContent(), records);
        assert.equal(historyCalls, acceptedCalls, 'clock changes and accepted reopen add no history request');
        // Preserve fallback coverage for a genuinely unavailable target, independently of time.
        if (unavailable) await trigger.evaluate(button => { button.disabled = true; });
        await page.keyboard.press('Escape');
        await page.waitForFunction(selector => !document.querySelector(selector).open, selector);
        if (unavailable) {
          await page.waitForFunction(() => document.activeElement?.id === 'priceWorkspace');
          assert.equal(await page.evaluate(() => document.activeElement?.id), 'priceWorkspace', 'an unavailable trigger returns focus to the workspace');
        } else {
          await page.waitForFunction(button => document.activeElement === button, await trigger.elementHandle());
          assert.equal(await trigger.evaluate(button => document.activeElement === button), true, 'enabled history trigger regains focus');
        }
      }
      assert.deepEqual(mainRequests, []);
      assert.deepEqual(errors, []);
    } finally { await browser.close(); }
  });
}

test('keyboard retry hands off focus during pending, failed and successful minimum history reads', { timeout: 60000 }, async context => {
  const history = await readFixture('minimum-history.json');
  let calls = 0;
  let release;
  let announcePending;
  const session = await minimumHistoryTestPage(context, { width: 1280, historyRoute: async route => {
    calls++;
    if (calls === 1) return route.fulfill({ status: 503, contentType: 'application/json', body: '{}' });
    const success = await new Promise(resolve => { release = resolve; announcePending?.(); });
    return route.fulfill(success ? { json: history } : { status: 503, contentType: 'application/json', body: '{}' });
  } });
  if (!session) return;
  const { page, browser } = session;
  try {
    await page.locator('#minimumHistoryButton').click();
    for (const success of [false, true]) {
      await page.locator('#minimumHistoryRetry').waitFor({ state: 'visible' });
      const pending = new Promise(resolve => { announcePending = resolve; });
      await page.locator('#minimumHistoryRetry').focus();
      await page.keyboard.press('Enter');
      await Promise.race([pending, new Promise((_, reject) => setTimeout(() => reject(Error('retry request did not start')), 5000))]);
      assert.equal(await page.evaluate(() => document.activeElement?.id), 'closeMinimumHistory', 'hiding focused retry transfers focus inside the dialog');
      assert.equal(await page.locator('#minimumHistoryRetry').isHidden(), true);
      assert.equal(await page.locator('#minimumHistoryRetry').isDisabled(), true);
      await page.locator('#closeMinimumHistory').focus();
      release(success);
      if (success) await page.waitForFunction(() => !document.querySelector('#minimumHistoryNote').hidden && !document.querySelector('#minimumHistoryRetry').disabled);
      else await page.locator('#minimumHistoryRetry').waitFor({ state: 'visible' });
      assert.equal(await page.evaluate(() => document.activeElement?.id), 'closeMinimumHistory', 'async result does not reclaim a later focus');
    }
    await page.locator('#minimumHistoryTierFilter').focus();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('5');
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'minimumHistoryTierFilter', 'normal select keyboard input remains usable');
    await page.keyboard.press('Escape');
  } finally { if (release) release(false); await browser.close(); }
});

for (const touch of [false, true]) {
  test('bounded history interaction stress retains focus and settles live resources for ' + (touch ? 'touch' : 'mouse'),
    { timeout: 120000 }, async context => {
      const session = await snapshotSession(context, 'bounded history interaction stress',
        { width: touch ? 390 : 1280, hasTouch: touch });
      if (!session) return;
      const { page, browser, data, url, errors, mainRequests } = session;
      try {
        await installHistoryInteractionProbe(page, 'script.js');
        const history = await readFixture('history.json');
        const minimum = await readFixture('minimum-history.json');
        assert.ok(minimum.checkpoint, 'stress reuse requires an accepted minimum-history checkpoint');
        minimum.checkedAt = data.generatedAt;
        minimum.checkpoint.at = data.generatedAt;
        await page.route('**/data/history.json*', route => route.fulfill({ json: history }));
        await page.route('**/data/minimum-history.json*', route => route.fulfill({ json: minimum }));
        await page.goto(url, { waitUntil: 'domcontentloaded' });
        await waitForSnapshot(page);
        const summary = await assertHistoryInteractionStress(page, [
          { trigger: '.country-history-button:not(:disabled)', dialog: '#historyDialog', close: '#closeHistory', country: true },
          { trigger: '#publishedDateButton', dialog: '#publishedDateDialog', close: '#closePublishedDate' },
          { trigger: '#minimumHistoryButton', dialog: '#minimumHistoryDialog', close: '#closeMinimumHistory' }
        ], { touch });
        assert.deepEqual(mainRequests, [], 'stress never requests a new price version');
        assert.deepEqual(errors, [], 'no uncaught errors through repeated interrupted dialog sessions');
        console.log('Bounded history interaction stress:', BROWSER_UNDER_TEST, JSON.stringify(summary));
      } finally { await browser.close(); }
    });
}

test('opening either history dialog keeps converted icons without another icon scan', { timeout: 30000 }, async context => {
  const session = await snapshotSession(context, 'history dialog icon scans', { width: 1024 });
  if (!session) return;
  const { page, browser, url, errors } = session;
  try {
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await waitForSnapshot(page);
    await page.waitForFunction(() => document.querySelector('#closeHistory svg.lucide-x')
      && document.querySelector('#closePublishedDate svg.lucide-x'));
    await page.evaluate(() => {
      const queryAll = document.querySelectorAll.bind(document);
      globalThis.__historyIconScans = 0;
      document.querySelectorAll = selector => {
        if (selector === 'i[data-lucide]') globalThis.__historyIconScans += 1;
        return queryAll(selector);
      };
    });
    for (const [trigger, dialog, close] of [
      ['#publishedDateButton', '#publishedDateDialog', '#closePublishedDate'],
      ['.country-history-button', '#historyDialog', '#closeHistory'],
    ]) {
      for (let repeat = 0; repeat < 2; repeat += 1) {
        const button = page.locator(trigger).first();
        await button.click();
        assert.equal(await page.locator(dialog).evaluate(node => node.open), true);
        assert.equal(await page.locator(dialog + ' i[data-lucide]').count(), 0);
        assert.equal(await page.locator(close + ' svg.lucide-x').count(), 1);
        await page.locator(close).click();
        await page.waitForFunction(selector => document.activeElement === document.querySelector(selector), trigger);
      }
    }
    assert.equal(await page.evaluate(() => globalThis.__historyIconScans), 0);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});


test('measures gzip streaming head versus tail snapshot without changing production HTML', { timeout: 60000 }, async context => {
  const config = await resolveBrowser(context, 'embedded snapshot position experiment');
  if (!config) return;
  const { gzipSync } = await import('node:zlib');
  const baseline = await readFile(path.join(PROJECT_DIR, 'index.html'), 'utf8');
  const matches = [...baseline.matchAll(/  <script id="icloud-price-data" type="application\/json">[\s\S]*?<\/script>\n/g)];
  assert.equal(matches.length, 1);
  const embedded = matches[0][0];
  const withoutEmbedded = baseline.replace(embedded, '');
  const head = withoutEmbedded.replace('<!-- ICLOUD_STATIC_META:END -->', embedded + '<!-- ICLOUD_STATIC_META:END -->');
  const tail = withoutEmbedded.replace('</body>', embedded + '</body>');
  const variants = { head, tail };
  const payloads = Object.fromEntries(Object.entries(variants).map(([key, html]) => [key, gzipSync(html)]));
  const timers = new Set();
  const server = http.createServer(async (request, response) => {
    try {
      const url = new URL(request.url, 'http://127.0.0.1');
      if (url.pathname === '/') {
        const bytes = payloads[url.searchParams.get('variant') || 'head'];
        response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'content-encoding': 'gzip', 'cache-control': 'no-store' });
        // Controlled compressed transfer: 150 ms initial latency, 50 KiB/s.
        let offset = 0;
        const send = () => {
          if (response.destroyed) return;
          response.write(bytes.subarray(offset, offset + 1024));
          offset += 1024;
          if (offset >= bytes.length) response.end();
          else { const timer = setTimeout(() => { timers.delete(timer); send(); }, 20); timers.add(timer); }
        };
        const timer = setTimeout(() => { timers.delete(timer); send(); }, 150); timers.add(timer);
        return;
      }
      const root = url.pathname.startsWith('/images/') ? REPOSITORY_DIR : PROJECT_DIR;
      const filename = path.resolve(root, '.' + decodeURIComponent(url.pathname));
      if (!filename.startsWith(root + path.sep)) { response.writeHead(403).end(); return; }
      response.writeHead(200, { 'content-type': CONTENT_TYPES[path.extname(filename)] || 'application/octet-stream' });
      response.end(await readFile(filename));
    } catch { response.writeHead(404).end(); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const browser = await config.browserType.launch(config.launchOptions);
  const results = { head: [], tail: [] };
  const expected = await readFixture('prices.json');
  const expectedEmbedded = /<script id="icloud-price-data" type="application\/json">([\s\S]*?)<\/script>/.exec(baseline)[1];
  try {
    // Alternate order to reduce warm-up/order bias; separate contexts disable cache sharing.
    for (const variant of ['head', 'tail', 'tail', 'head', 'head', 'tail']) {
      const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
      const errors = [];
      const priceRequests = [];
      page.on('pageerror', error => errors.push(error.message));
      page.on('request', request => { if (new URL(request.url()).pathname.endsWith('/data/prices.json')) priceRequests.push(request.url()); });
      await page.route('https://**/*', route => route.abort());
      await page.addInitScript(() => {
        globalThis.__paintExperiment = { firstHeader: null, interactive: null };
        const observer = new MutationObserver(() => {
          const sample = globalThis.__paintExperiment;
          if (sample.firstHeader === null && document.querySelector('h1')) sample.firstHeader = performance.now();
          if (sample.interactive === null && document.querySelector('.workspace.price-ui-ready')) sample.interactive = performance.now();
        });
        observer.observe(document, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] });
      });
      try {
        await page.goto('http://127.0.0.1:' + server.address().port + '/?variant=' + variant, { waitUntil: 'load' });
        await waitForSnapshot(page);
        assert.equal(await page.locator('#icloud-price-data').textContent(), expectedEmbedded);
        assert.equal(await page.locator('#priceRows tr[data-market-id]').count(), expected.countries.length);
        await page.locator('#searchInput').fill(expected.countries[0].marketId);
        await page.waitForFunction(id => document.querySelector('#priceRows tr[data-market-id]')?.dataset.marketId === id, expected.countries[0].marketId);
        assert.deepEqual(errors, []);
        assert.deepEqual(priceRequests, []);
        results[variant].push(await page.evaluate(() => ({
          ...globalThis.__paintExperiment,
          fcp: performance.getEntriesByName('first-contentful-paint')[0]?.startTime ?? null,
          domContentLoaded: performance.getEntriesByType('navigation')[0].domContentLoadedEventEnd
        })));
      } finally { await page.close(); }
    }
    for (const variant of ['head', 'tail']) {
      const page = await browser.newPage({ javaScriptEnabled: false, viewport: { width: 390, height: 844 } });
      try {
        await page.goto('http://127.0.0.1:' + server.address().port + '/?variant=' + variant);
        assert.equal(await page.locator('#priceRows tr[data-market-id]').count(), expected.countries.length);
        assert.equal(await page.locator('#icloud-price-data').textContent(), expectedEmbedded);
        assert.equal(await page.locator('#searchInput').isDisabled(), true);
      } finally { await page.close(); }
    }
    console.log('SNAPSHOT_POSITION_BENCHMARK ' + JSON.stringify({
      browser: BROWSER_UNDER_TEST, transfer: 'gzip; 150ms latency; 50KiB/s; HTML only',
      bytes: Object.fromEntries(Object.entries(payloads).map(([key, bytes]) => [key, bytes.length])),
      results,
      caveat: 'Controlled origin experiment, not production CDN or LCP measurement; no performance pass threshold.'
    }));
  } finally {
    for (const timer of timers) clearTimeout(timer);
    await browser.close();
    await new Promise(resolve => server.close(resolve));
  }
});
