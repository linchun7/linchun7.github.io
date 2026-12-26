import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(new URL('../../tools/browser-tests/package.json', import.meta.url));
const { webkit } = require('playwright');
const base = (process.env.BASE_URL || 'http://127.0.0.1:4173').replace(/\/$/, '');
const browser = await webkit.launch({ headless: true });
try {
  const page = await browser.newPage({viewport:{width:1280,height:720}});
  const responses = [], failedRequests = [], errors = [];
  await page.route('**/*', route => route.request().url().startsWith(base + '/') ? route.continue() : route.abort());
  page.on('response', response => {
    if (/\/broker_rank\/data\/year-/.test(response.url())) responses.push([response.status(), response.url()]);
  });
  page.on('requestfailed', request=> {
    if (/\/broker_rank\/data\/year-/.test(request.url())) failedRequests.push([request.url(),request.failure()?.errorText]);
  });
  page.on('pageerror', error=> errors.push(String(error)));
  await page.addInitScript(() => {
    // Read-only tracing of the real History API: do not alter native behavior.
    window.__historyEvidence = [];
    const original = history.replaceState;
    history.replaceState = function(...args) {
      const record = { ms: performance.now(), before: location.href, requested: String(args[2]) };
      try {
        const result = Reflect.apply(original, this, args);
        record.after = location.href;
        return result;
      } catch (error) {
        record.errorName = error.name;
        record.errorMessage = error.message;
        record.after = location.href;
        throw error;
      } finally {
        window.__historyEvidence.push(record);
      }
    };
  });
  await page.goto(base + '/tools/broker_rank/');
  await page.locator('#editions:enabled').waitFor();
  const selectYear = async year => {
    await page.locator('#editions').selectOption(year);
    await page.waitForFunction(y => !document.getElementById('editions').disabled &&
      new URL(location.href).searchParams.get('year')===y, year);
  };
  // Verify the same old-year shard and real ordinary URL transition first.
  await selectYear('2014');
  assert.match(await page.locator('#tableCaption').innerText(), /^2014 年/);
  await selectYear('2025');
  const baseline = await page.evaluate(() => ({
    url:location.href,
    year:document.getElementById('editions').value,
    caption:document.getElementById('tableCaption').textContent
  }));
  // Deliberately stress the real application metric change handler, to reach
  // the native History API limit without fake exceptions or another full suite.
  // Stop at the first actual exception; enqueue the same historical year change
  // immediately, before the quota window expires. The shard is already cached.
  const stress = await page.evaluate(() => {
    const start = performance.now();
    const metric = document.getElementById('metric'), ed = document.getElementById('editions');
    let changes = 0, denied;
    for (; changes < 300 && performance.now()-start < 25000; changes++) {
      metric.value = metric.value === 'revenue' ? 'profit' : 'revenue';
      metric.dispatchEvent(new Event('change',{bubbles:true}));
      denied = window.__historyEvidence.at(-1);
      if (denied?.errorName) break;
    }
    if(denied?.errorName) {
      ed.value='2014';
      ed.dispatchEvent(new Event('change',{bubbles:true}));
    }
    return {changes:changes+1, elapsedMs:performance.now()-start, denied};
  });
  console.log('baseline', JSON.stringify(baseline));
  console.log('stress', JSON.stringify(stress));
  assert.equal(stress.denied?.errorName, 'SecurityError', 'did not observe a native limit; do not infer confirmed rate limiting');
  await page.waitForFunction(() => !document.getElementById('editions').disabled &&
    document.getElementById('tableCaption').textContent.startsWith('2014 年'));
  const state = await page.evaluate(() => ({
    displayedYear:document.getElementById('editions').value,
    caption:document.getElementById('tableCaption').textContent,
    result:document.getElementById('resultStatus').textContent,
    loading:document.querySelector('#results').getAttribute('aria-busy'),
    urlYear:new URL(location.href).searchParams.get('year'),
    historyCallCount:window.__historyEvidence.length,
    exceptions:window.__historyEvidence.filter(x=>x.errorName).slice(-4)
  }));
  console.log('year after quota', JSON.stringify(state));
  console.log('year shard responses',JSON.stringify(responses),'aborted/failed',JSON.stringify(failedRequests),'uncaught',JSON.stringify(errors));
  assert.equal(state.displayedYear,'2014');
  assert.equal(state.loading,'false');
  assert.equal(state.urlYear,'2025','UI/URL mismatch should be observed on the unmodified candidate only');
  assert.equal(state.exceptions.at(-1)?.errorName,'SecurityError');
  assert.match(state.exceptions.at(-1)?.requested??'',/[?&]year=2014(?:&|$)/);
  assert.ok(responses.some(([status,url])=>status===200&&url.includes('year-2014-')));
  assert.deepEqual(errors,[]);
  // A known limit resets with time. Verify that merely waiting leaves the URL
  // stale, and that a subsequent ordinary interaction can synchronize it.
  const seconds = Number(stress.denied.errorMessage.match(/per (\d+) seconds/)?.[1]||30);
  assert.ok(seconds>0&&seconds<=60,'unexpected WebKit quota span');
  await page.waitForTimeout((seconds+1)*1000);
  assert.equal(new URL(page.url()).searchParams.get('year'),'2025','no URL retry is scheduled by current production');
  await page.locator('#metric').selectOption(await page.locator('#metric').inputValue()==='revenue'?'profit':'revenue');
  await page.waitForFunction(()=>new URL(location.href).searchParams.get('year')==='2014');
  console.log('after quota reset, next ordinary action synchronized previously stale year; no automatic retry');
} finally {
  await browser.close();
}
