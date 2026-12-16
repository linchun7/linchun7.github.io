// Dependency-free smoke tests against the runner's installed Chrome via CDP.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {createServer} from 'node:net';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import { plansFor, offerFor, comparisonFor } from './browser-oracle.mjs';

import { createRuntimeExceptionGuard } from './runtime-exception-guard.mjs';
const runtimeExceptions = createRuntimeExceptionGuard();

const scope = process.env.BROWSER_TEST_SCOPE || 'full';
assert.ok(['full', 'state'].includes(scope), 'Unknown BROWSER_TEST_SCOPE');
const fullUi = scope === 'full';
const responsiveUi = fullUi || ['pending', 'aliases'].includes(process.env.BROWSER_STATE_FIXTURE);

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const chrome = process.env.CHROME_BIN || ['/usr/bin/google-chrome','/usr/bin/chromium','/usr/bin/chromium-browser'].find(existsSync);
assert.ok(chrome, 'A local Chrome/Chromium installation is required');
const profile = await mkdtemp(path.join(tmpdir(), 'chatgpt-browser-'));
const server = spawn('python3', ['-m','http.server','4177','--bind','127.0.0.1'], {cwd: root, stdio:'ignore'});
async function freePort() {
  const probe=createServer();
  await new Promise((resolve,reject)=>{probe.once('error',reject);probe.listen(0,'127.0.0.1',resolve);});
  const address=probe.address();
  assert.ok(address && typeof address === 'object', 'Could not allocate Chrome debugging port');
  await new Promise((resolve,reject)=>probe.close(error=>error?reject(error):resolve()));
  return address.port;
}
const debugPort = process.env.CHROME_DEBUG_PORT ? Number(process.env.CHROME_DEBUG_PORT) : await freePort();
assert.ok(Number.isInteger(debugPort) && debugPort > 0 && debugPort < 65536, 'Invalid Chrome debugging port');
const browserEnv={...process.env};
delete browserEnv.DBUS_SESSION_BUS_ADDRESS; delete browserEnv.DBUS_STARTER_ADDRESS; delete browserEnv.DBUS_STARTER_BUS_TYPE;
const browser = spawn(chrome, ['--headless=new','--no-sandbox','--disable-dev-shm-usage','--disable-gpu','--no-first-run','--no-default-browser-check','--disable-background-networking','--remote-debugging-address=127.0.0.1',`--remote-debugging-port=${debugPort}`,`--user-data-dir=${profile}`], {stdio:['ignore','ignore','pipe'],env:browserEnv});
let diagnostics = '', launchError;
browser.stderr.on('data', chunk => { diagnostics = (diagnostics + chunk).slice(-12000); });
browser.once('error', error => { launchError = error; });
const delay = ms => new Promise(r => setTimeout(r, ms));
let socket, serial = 0; const pending = new Map();
async function until(test, label, timeout=15000) {
  const deadline=Date.now()+timeout;
  do { try { const value=await test(); if(value) return value; } catch {} await delay(100); } while(Date.now()<deadline);
  throw Error('Timed out: '+label);
}
async function command(method, params={}) {
  const id=++serial;
  const response=new Promise((resolve,reject)=>{const timer=setTimeout(()=>{pending.delete(id); reject(Error('CDP timeout: '+method));},15000);pending.set(id,{resolve,reject,timer});});
  socket.send(JSON.stringify({id,method,params})); return response;
}
async function evaluate(expression) {
  const result = await command('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});
  if(result.exceptionDetails) throw Error(JSON.stringify(result.exceptionDetails));
  return result.result.value;
}
async function settleSearch() {
  await evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
}
async function pressKey(key) {
  const code = key === ' ' ? 'Space' : key;
  const virtualKey = key === ' ' ? 32 : key === 'Tab' ? 9 : 13;
  await command('Input.dispatchKeyEvent', { type: 'keyDown', key, code, windowsVirtualKeyCode: virtualKey });
  await command('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: virtualKey });
}
try {
  // Use an isolated free loopback port; this avoids collisions with runner services.
  let port;
  // Hosted runners can take over 30 seconds to launch Chrome under load.
  // Only startup receives this bounded grace period; page assertions stay strict.
  const launchDeadline = Date.now() + 60000;
  while (Date.now() < launchDeadline) {
    if (launchError || browser.exitCode !== null) throw Error('Chrome exited before ready: ' + (launchError || browser.exitCode) + '\n' + diagnostics);
    try {
      const response = await fetch(`http://127.0.0.1:${debugPort}/json/version`, {signal: AbortSignal.timeout(1000)});
      if (response.ok) { port = String(debugPort); break; }
    } catch {}
    await delay(100);
  }
  assert.ok(port, 'Chrome readiness failed: ' + diagnostics);
  const origin = `http://127.0.0.1:${port}`;
  const tab=await (await fetch(origin+'/json/new?about:blank',{method:'PUT'})).json();
  socket=new WebSocket(tab.webSocketDebuggerUrl);
  await new Promise((resolve,reject)=>{socket.addEventListener('open',resolve,{once:true});socket.addEventListener('error',reject,{once:true});});
  socket.addEventListener('message', ({data}) => {const m=JSON.parse(data), p=pending.get(m.id);runtimeExceptions.record(m);if(m.method === 'Runtime.exceptionThrown') console.error('PAGE ERROR',JSON.stringify(m.params));if(p){clearTimeout(p.timer);pending.delete(m.id);m.error?p.reject(Error(JSON.stringify(m.error))):p.resolve(m.result);}});
  await command('Page.enable'); await command('Runtime.enable'); await command('Network.enable');
  await command('Emulation.setTimezoneOverride', {timezoneId: 'Asia/Tokyo'});
  const url='http://127.0.0.1:4177/tools/chatgpt_price_comparison/';
  await until(async()=> (await fetch(url)).ok,'HTTP server');
  const testNow = Date.now();
  await command('Page.addScriptToEvaluateOnNewDocument', { source: `
    Date.now = () => ${testNow};
    globalThis.__chatgptTestIntervals = [];
    const originalSetInterval = globalThis.setInterval.bind(globalThis);
    globalThis.setInterval = (callback, milliseconds, ...args) => {
      globalThis.__chatgptTestIntervals.push(milliseconds);
      return originalSetInterval(callback, milliseconds, ...args);
    };
    globalThis.__chatgptVisibilityListeners = 0;
    const originalAddEventListener = document.addEventListener.bind(document);
    document.addEventListener = (type, ...args) => {
      if (type === 'visibilitychange') globalThis.__chatgptVisibilityListeners += 1;
      return originalAddEventListener(type, ...args);
    };
  ` });
  await command('Page.navigate',{url});
  await until(()=>evaluate('document.querySelectorAll("#priceRows tr[data-market-id]").length > 0 && document.querySelector(".country-history-button:not(:disabled)")'),'interactive matrix');
  const expected = JSON.parse(await readFile(path.join(root, 'tools/chatgpt_price_comparison/data/prices.json'), 'utf8'));
  const plans = plansFor(expected);
  const defaultPlan = plans.includes('ChatGPT Plus') ? 'ChatGPT Plus' : plans[0];
  const sampleMarket = expected.markets.find(m => offerFor(m, defaultPlan)) || expected.markets.find(m => m.offers.length);
  assert.ok(defaultPlan && sampleMarket, 'at least one observed plan and market');
  const sampleOffer = offerFor(sampleMarket, defaultPlan);
  async function clickPlan(plan) {
    await evaluate(`{
      const button = [...document.querySelectorAll('button[data-sort-plan]')].find(node => node.dataset.sortPlan === ${JSON.stringify(plan)});
      if (!button) throw Error('Missing plan sort button');
      button.click();
    }`);
  }
  async function assertRanks(plan, expectedDirection = null) {
    const oracle = comparisonFor(expected, plan, testNow);
    const actual = await evaluate(`[...document.querySelectorAll('#priceRows tr[data-market-id]')].map(row => ({ code: row.dataset.marketId, rank: row.querySelector('td:first-child').textContent, accessible: row.querySelector('.mobile-rank-sr').textContent }))`);
    const direction = await evaluate(`[...document.querySelectorAll('th[data-plan-header]')].find(header => header.dataset.plan === ${JSON.stringify(plan)}).getAttribute('aria-sort')`);
    if (expectedDirection) assert.equal(direction, expectedDirection, `${plan}: sort click changes direction`);
    const ordered = [...oracle.rows].sort((a, b) => {
      if (a.cents == null && b.cents == null) return a.market.code.localeCompare(b.market.code, 'en');
      if (a.cents == null) return 1;
      if (b.cents == null) return -1;
      if (a.cents === b.cents) return a.market.code.localeCompare(b.market.code, 'en');
      return direction === 'ascending' ? a.cents - b.cents : b.cents - a.cents;
    });
    assert.deepEqual(actual.map(row => row.code), ordered.map(row => row.market.code), `${plan}: exact ${direction} order, ties and unavailable prices`);
    assert.equal(actual.length, expected.markets.length, 'every market remains visible');
    assert.equal(new Set(actual.map(row => row.code)).size, actual.length, 'no duplicate market rows');
    for (const row of actual) {
      const reference = oracle.rows.find(item => item.market.code === row.code);
      assert.ok(reference, `unexpected market ${row.code}`);
      const rank = reference.cents == null ? null : oracle.ranks.get(reference.cents);
      assert.equal(row.rank, rank == null ? '—' : String(rank), `${plan}/${row.code}: exact eligible rank`);
      assert.equal(row.accessible, rank == null ? '排名暂不可用' : `全球价格排名第 ${rank}`, `${plan}/${row.code}: accessible rank follows eligibility`);
    }
  }
  async function assertMinimums() {
    const actual = await evaluate(`[...document.querySelectorAll('.minimum-card')].map(card => ({ disabled: card.disabled, plan: card.dataset.plan || '', marketId: card.dataset.marketId || '', label: card.querySelector('.minimum-plan-label').textContent, country: card.querySelector('.minimum-country').textContent, price: card.querySelector('.minimum-price').textContent }))`);
    assert.equal(actual.length, plans.length);
    let expectedEnabled = 0;
    for (let index = 0; index < plans.length; index += 1) {
      const plan = plans[index]; const oracle = comparisonFor(expected, plan, testNow); const card = actual[index];
      assert.equal(card.label, plan.replace(/^ChatGPT\s+/, ''));
      const badges = await evaluate(`[...document.querySelectorAll('#priceRows td[data-plan].is-minimum')].filter(cell => cell.dataset.plan === ${JSON.stringify(plan)}).map(cell => cell.closest('tr').dataset.marketId).sort()`);
      assert.deepEqual(badges, oracle.winners.map(m => m.code).sort(), `${plan}: exact minimum badge winners`);
      if (oracle.minimum == null) {
        assert.equal(card.disabled, true, `${plan}: no eligible price disables card`);
        assert.equal(card.country, '暂无可比较价格'); assert.equal(card.price, '—'); assert.equal(card.marketId, '');
      } else {
        expectedEnabled += 1;
        assert.equal(card.disabled, false); assert.equal(card.plan, plan); assert.equal(card.marketId, oracle.winners[0].code);
        assert.equal(card.country, oracle.winners.length > 3 ? `${oracle.winners.length} 个地区并列最低` : oracle.winners.map(m => m.name).join('、'));
        assert.equal(card.price, `¥${(oracle.minimum / 100).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
      }
    }
    assert.equal(actual.filter(card => !card.disabled).length, expectedEnabled);
    return expectedEnabled;
  }

  if(process.env.REQUIRE_FUTURE_PLAN==='1') {
    assert.ok(plans.length>=5,'future-plan fixture exercises at least five plans');
  }
  assert.equal(await evaluate('document.querySelectorAll("[data-plan-header]").length'),plans.length,'one column per plan');
  assert.equal(await evaluate('document.querySelectorAll(".minimum-card").length'),plans.length,'one minimum card per plan');
  const comparison = await evaluate(`(() => {
    const status = document.querySelector('#comparisonStatus');
    return {hidden:status.hidden, text:status.textContent, caveat:document.querySelector('#overviewTitle').parentElement.nextElementSibling.textContent};
  })()`);
  const sourceWarnings = expected.markets.some(m => m.status === 'pending' || m.status === 'unavailable') || !expected.fx || expected.fx.fallback
    || expected.markets.some(m => m.offers.some(o => /^(ChatGPT Pro (?:5[xX]|20[xX]|[$]100|[$]200|100|200))$/.test(o.label))
      && [m.offers.filter(o => /^ChatGPT Pro (?:5[xX]|[$]100|100)$/.test(o.label)).length,
          m.offers.filter(o => /^ChatGPT Pro (?:20[xX]|[$]200|200)$/.test(o.label)).length].some(n => n > 1));
  assert.equal(comparison.hidden, !sourceWarnings, 'actionable notices remain visible without expiry or ranking changes');
  assert.match(comparison.caveat, /Plus.*不代表月费/);
  if (sourceWarnings) assert.match(comparison.text, /^按最近已核验报价比较：.+。$/);
  const staticPage = await readFile(path.join(root, 'tools/chatgpt_price_comparison/index.html'), 'utf8');
  const staticStatus = staticPage.match(/<p id="comparisonStatus" class="overview-note"( hidden)?>([^<]*)<\/p>/);
  assert.ok(staticStatus, 'static HTML has a degradation status');
  const visibleDate = await evaluate('document.querySelector("#updatedAt").textContent');
  const snapshotDate = new Intl.DateTimeFormat('zh-CN', {timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false}).format(new Date(expected.generated_at));
  assert.equal(visibleDate, expected.markets.some(m => m.offers.length) ? '更新于 ' + snapshotDate : '暂无价格记录');
  assert.ok(staticPage.includes('>' + visibleDate + '</span>'), 'static date label matches hydrated date');
  assert.equal(await evaluate('document.querySelector("#priceRows").textContent.includes("沿用旧价")'), false);
  assert.doesNotMatch(staticPage, /沿用旧价/);
  assert.equal(Boolean(staticStatus[1]), comparison.hidden, 'static and hydrated degradation visibility agrees');
  assert.equal(staticStatus[2], comparison.text, 'static and hydrated degradation wording agrees');
  assert.equal(await evaluate(`document.querySelector('#overviewTitle').textContent`),'各套餐全球最低价','overview wording matches iCloud pattern');
  assert.equal(await evaluate(`document.querySelector('#priceWorkspace .workspace-heading h2').textContent`),'全球 ChatGPT App Store 标价','workspace wording matches iCloud pattern');
  assert.equal(await evaluate(`document.querySelector('#marketCount').textContent`),`${expected.markets.filter(m=>m.offers.length).length} 个地区`,'coverage uses the compact iCloud count wording');
  assert.equal(await evaluate('document.querySelectorAll("#mobilePlanControl button").length'),plans.length,'mobile plan selector includes every plan');
  await until(() => evaluate('document.querySelector(".search-field svg")!==null && document.querySelector("button[data-sort=country] svg")!==null'), 'optional Lucide search and sort icons render');
  assert.equal(await evaluate('document.querySelector("#refresh")===null && document.querySelector("#plan")===null && document.querySelector("#status")===null'),true,'legacy reload and filters removed');
  assert.equal(await evaluate('document.querySelector("#minimumHistoryButton").disabled'),false,'minimum history action becomes interactive');
  for (const plan of plans) {
    await evaluate(`document.querySelector('button[data-sort="country"]').click()`);
    await clickPlan(plan); await assertRanks(plan, 'ascending');
    await clickPlan(plan); await assertRanks(plan, 'descending');
  }
  await evaluate(`document.querySelector('button[data-sort="country"]').click()`);
  await clickPlan(defaultPlan);

  await evaluate('document.querySelector("#minimumHistoryButton").click()');
  await until(()=>evaluate('document.querySelector("#minimumHistoryDialog")?.open===true'),'minimum history dialog');
  await until(()=>evaluate(`document.querySelector("#minimumHistoryEvents").textContent.trim().length>0 || !document.querySelector("#minimumHistoryRetry").hidden`),'minimum history load');
  assert.equal(await evaluate('document.querySelector("#minimumHistoryRetry").hidden'),true,'committed minimum history loads without entering the isolated error state');
  assert.match(await evaluate('document.querySelector("#minimumHistoryEvents").textContent'),/暂无最低价变更记录|暂无可核验记录|→/,'minimum history renders an auditable timeline or explicit empty state');
  assert.equal(await evaluate('document.querySelector("#minimumHistoryNote").hidden'),false,'minimum history displays its scope note');
  const acceptedHistoryText = await evaluate('document.querySelector("#minimumHistoryEvents").textContent');
  const acceptedHistoryDate = await evaluate('document.querySelector("#minimumHistoryStatus").textContent');
  const badHistory = JSON.parse(await readFile(path.join(root,'tools/chatgpt_price_comparison/data/minimum-history.json'),'utf8'));
  const validHistoryJson = JSON.stringify(badHistory);
  if (badHistory.checkpoint) assert.match(acceptedHistoryDate, /记录截至/);
  else {
    assert.equal(acceptedHistoryDate, '', 'a failed/degraded check without accepted evidence is not a record cutoff');
    assert.match(acceptedHistoryText, /暂无可核验记录/);
  }
  const futureHistoryTime = new Date(Date.parse(expected.generated_at)+86400e3).toISOString();
  if (badHistory.events.length) badHistory.events.at(-1).at = futureHistoryTime;
  else badHistory.gaps = [{from:expected.generated_at,to:futureHistoryTime}];
  await evaluate(`{
    globalThis.__originalHistoryFetch = globalThis.fetch;
    const bad = ${JSON.stringify(badHistory)};
    globalThis.fetch = (input,init) => new URL(input.url || input,location.href).pathname.endsWith('/minimum-history.json')
      ? new Promise(resolve => { globalThis.__releaseHistory = () => resolve(new Response(JSON.stringify(bad),{status:200,headers:{'content-type':'application/json'}})); })
      : globalThis.__originalHistoryFetch(input,init);
    document.querySelector('#minimumHistoryRetry').click();
  }`);
  await until(()=>evaluate('typeof globalThis.__releaseHistory === "function"'), 'deferred history request');
  assert.equal(await evaluate('document.querySelector("#minimumHistoryEvents").textContent'), acceptedHistoryText, 'pending refresh preserves accepted history');
  await evaluate('document.querySelector("#closeMinimumHistory").click(); document.querySelector("#minimumHistoryButton").click();');
  assert.equal(await evaluate('document.querySelector("#minimumHistoryEvents").textContent'), acceptedHistoryText, 'pending reopen preserves accepted history');
  await evaluate('globalThis.__releaseHistory(); delete globalThis.__releaseHistory;');
  await until(()=>evaluate(`!document.querySelector('#minimumHistoryRetry').hidden && document.querySelector('#minimumHistoryStatus').textContent.includes('暂无法刷新')`),'future history is rejected without dropping old records');
  assert.equal(await evaluate('document.querySelector("#minimumHistoryEvents").textContent'), acceptedHistoryText);
  assert.ok((await evaluate('document.querySelector("#minimumHistoryStatus").textContent')).startsWith(acceptedHistoryDate), 'failed refresh preserves actual cutoff');
  await evaluate('document.querySelector("#minimumHistoryPlanFilter").dispatchEvent(new Event("change")); document.querySelector("#minimumHistoryMore").click(); document.querySelector("#minimumHistoryPlanFilter").dispatchEvent(new Event("change"));');
  assert.equal(await evaluate('document.querySelector("#minimumHistoryRetry").hidden'), false, 'filter/pagination retain retry');
  await evaluate(`globalThis.fetch = (input, init) => new URL(input.url || input, location.href).pathname.endsWith('/minimum-history.json') ? Promise.reject(Error('offline')) : globalThis.__originalHistoryFetch(input, init); document.querySelector('#minimumHistoryRetry').click();`);
  await until(()=>evaluate(`document.querySelector('#minimumHistoryStatus').textContent.includes('暂无法刷新') && !document.querySelector('#minimumHistoryRetry').disabled`), 'network failure preserves history');
  assert.equal(await evaluate('document.querySelector("#minimumHistoryEvents").textContent'), acceptedHistoryText);
  assert.ok(await evaluate('document.querySelectorAll("#priceRows tr[data-market-id]").length>0'),'bad history never removes current prices');
  if (fullUi) {
    for (const mode of ['oversized-stream', 'oversized-declared', 'invalid-utf8']) {
      await evaluate(`{
        globalThis.__historyStreamCancelled = false;
        globalThis.__historyReadAttempts = 0;
        const mode = ${JSON.stringify(mode)};
        globalThis.fetch = (input, init) => {
          if (!new URL(input.url || input, location.href).pathname.endsWith('/minimum-history.json')) return globalThis.__originalHistoryFetch(input, init);
          const stream = new ReadableStream({
            pull(controller) {
              globalThis.__historyReadAttempts += 1;
              controller.enqueue(mode === 'invalid-utf8' ? new Uint8Array([0xff]) : new Uint8Array(1_000_001).fill(32));
              if (globalThis.__historyReadAttempts > 4) controller.close();
            },
            cancel() { globalThis.__historyStreamCancelled = true; }
          }, { highWaterMark: 0 });
          return Promise.resolve(new Response(stream, {headers: {'content-type': 'application/json', ...(mode === 'oversized-declared' ? {'content-length':'2000001'} : {})}}));
        };
        document.querySelector('#minimumHistoryRetry').click();
      }`);
      await until(() => evaluate(`globalThis.__historyStreamCancelled && !document.querySelector('#minimumHistoryRetry').disabled`), mode + ' cancels unread body');
      assert.ok(await evaluate('globalThis.__historyReadAttempts <= 2'), mode + ': stops reading before draining oversized body');
      assert.equal(await evaluate('document.querySelector("#minimumHistoryEvents").textContent'), acceptedHistoryText, mode + ': preserves accepted history');
    }
  }
  if (fullUi) {
    // Exercise failures after a prefix was consumed and the next read is pending.
    // The timeout case invokes the application's registered 8000ms callback;
    // it tests abort wiring, not eight seconds of elapsed time or real networking.
    const tableBeforeStreamFailures = await evaluate('document.querySelector("#priceRows").innerHTML');
    for (const mode of ['mid-read-error', 'mid-read-timeout']) {
      await evaluate(`{
        const mode = ${JSON.stringify(mode)};
        globalThis.__historyPendingReads = 0;
        globalThis.__historyFailureFetches = 0;
        globalThis.__historyAbortSeen = false;
        globalThis.__historyDeadlineCallback = null;
        globalThis.__historyFailRead = null;
        globalThis.fetch = (input, init) => {
          if (!new URL(input.url || input, location.href).pathname.endsWith('/minimum-history.json')) return globalThis.__originalHistoryFetch(input, init);
          globalThis.__historyFailureFetches += 1;
          const stream = new ReadableStream({
            start(controller) {
              globalThis.__historyFailRead = () => controller.error(new Error('connection lost after prefix'));
              init.signal.addEventListener('abort', () => {
                globalThis.__historyAbortSeen = true;
                controller.error(new DOMException('Mock response aborted', 'AbortError'));
              }, {once: true});
            },
            pull(controller) {
              globalThis.__historyPendingReads += 1;
              if (globalThis.__historyPendingReads === 1) controller.enqueue(new TextEncoder().encode('{"schema":1,'));
              // No enqueue/close on the second pull: reader.read() stays pending.
            }
          }, {highWaterMark: 0});
          return Promise.resolve(new Response(stream, {headers: {'content-type':'application/json'}}));
        };
        const originalTimeout = globalThis.setTimeout;
        if (mode === 'mid-read-timeout') globalThis.setTimeout = (callback, milliseconds, ...args) => {
          if (milliseconds === 8000) {
            if (globalThis.__historyDeadlineCallback) throw Error('Duplicate history deadline');
            globalThis.__historyDeadlineCallback = () => callback(...args);
            // Keep a real clearable timer handle without racing slow CDP calls.
            return originalTimeout(() => {}, 2_147_483_647);
          }
          return originalTimeout(callback, milliseconds, ...args);
        };
        try { document.querySelector('#minimumHistoryRetry').click(); }
        finally { globalThis.setTimeout = originalTimeout; }
      }`);
      await until(() => evaluate('globalThis.__historyPendingReads === 2'), mode + ': prefix consumed before pending read');
      assert.equal(await evaluate('globalThis.__historyFailureFetches'), 1, mode + ': one in-flight request');
      assert.equal(await evaluate('document.querySelector("#minimumHistoryRetry").disabled'), true, mode + ': pending read retains loading state');
      assert.equal(await evaluate('document.querySelector("#minimumHistoryEvents").textContent'), acceptedHistoryText, mode + ': pending read preserves accepted history');
      if (mode === 'mid-read-timeout') {
        assert.equal(await evaluate('typeof globalThis.__historyDeadlineCallback'), 'function', 'history registers its 8000ms abort deadline');
        await evaluate('globalThis.__historyDeadlineCallback()');
      } else await evaluate('globalThis.__historyFailRead()');
      await until(() => evaluate(`!document.querySelector('#minimumHistoryRetry').hidden && !document.querySelector('#minimumHistoryRetry').disabled && document.querySelector('#minimumHistoryStatus').textContent.includes('暂无法刷新')`), mode + ': failed read releases loading state');
      assert.equal(await evaluate('globalThis.__historyAbortSeen'), mode === 'mid-read-timeout', mode + ': abort signal follows only the deadline path');
      assert.equal(await evaluate('document.querySelector("#minimumHistoryEvents").textContent'), acceptedHistoryText, mode + ': failure preserves accepted history');
      assert.equal(await evaluate('document.querySelector("#minimumHistoryStatus").textContent'), [acceptedHistoryDate, '暂无法刷新'].filter(Boolean).join(' · '), mode + ': failure preserves exact cutoff');
      assert.equal(await evaluate('document.querySelector("#priceRows").innerHTML'), tableBeforeStreamFailures, mode + ': history failure leaves current table intact');
      await evaluate(`{
        globalThis.fetch = (input, init) => {
          if (!new URL(input.url || input, location.href).pathname.endsWith('/minimum-history.json')) return globalThis.__originalHistoryFetch(input, init);
          globalThis.__historyFailureFetches += 1;
          return Promise.resolve(new Response(${JSON.stringify(validHistoryJson)}, {headers: {'content-type':'application/json'}}));
        };
        document.querySelector('#minimumHistoryRetry').click();
      }`);
      await until(() => evaluate(`globalThis.__historyFailureFetches === 2 && document.querySelector('#minimumHistoryRetry').hidden && !document.querySelector('#minimumHistoryRetry').disabled`), mode + ': a fresh retry succeeds after failed promise');
      assert.equal(await evaluate('document.querySelector("#minimumHistoryEvents").textContent'), acceptedHistoryText, mode + ': retry restores accepted history');
      assert.equal(await evaluate('document.querySelector("#minimumHistoryStatus").textContent'), acceptedHistoryDate, mode + ': retry clears error without changing cutoff');
      assert.equal(await evaluate('document.querySelector("#priceRows").innerHTML'), tableBeforeStreamFailures, mode + ': recovery leaves current table intact');
    }
    await evaluate(`delete globalThis.__historyPendingReads; delete globalThis.__historyFailureFetches; delete globalThis.__historyAbortSeen; delete globalThis.__historyDeadlineCallback; delete globalThis.__historyFailRead;`);
    await evaluate(`{
      const bytes = new TextEncoder().encode(${JSON.stringify(validHistoryJson)});
      const nonAscii = bytes.findIndex(value => value >= 128);
      const split = nonAscii >= 0 ? nonAscii + 1 : Math.floor(bytes.length / 2);
      globalThis.fetch = (input, init) => new URL(input.url || input, location.href).pathname.endsWith('/minimum-history.json')
        ? Promise.resolve(new Response(new ReadableStream({start(controller) {controller.enqueue(bytes.slice(0, split)); controller.enqueue(bytes.slice(split)); controller.close();}}), {headers:{'content-type':'application/json'}}))
        : globalThis.__originalHistoryFetch(input, init);
      document.querySelector('#minimumHistoryRetry').click();
    }`);
    await until(() => evaluate(`document.querySelector('#minimumHistoryRetry').hidden && !document.querySelector('#minimumHistoryRetry').disabled`), 'valid streamed UTF-8 recovers after rejected history');
    assert.equal(await evaluate('document.querySelector("#minimumHistoryEvents").textContent'), acceptedHistoryText, 'split multibyte response preserves history');
  }
  await evaluate(`{globalThis.fetch=globalThis.__originalHistoryFetch;delete globalThis.__originalHistoryFetch;document.querySelector('#minimumHistoryRetry').click();}`);
  await until(()=>evaluate(`document.querySelector('#minimumHistoryRetry').hidden && !document.querySelector('#minimumHistoryRetry').disabled && !document.querySelector('#minimumHistoryNote').hidden`),'valid history recovers after retry');

  await evaluate('document.querySelector("#closeMinimumHistory").click()');

  assert.equal(await evaluate('document.activeElement?.id'), 'minimumHistoryButton', 'minimum history restores focus synchronously');
  await evaluate(`document.querySelector('button[data-sort="country"]').click()`);
  assert.equal(await evaluate(`document.querySelector('#rankHeaderLabel > [aria-hidden="true"]').textContent`),'序号','country sort switches rank header to sequence');
  assert.equal(await evaluate(`document.querySelector('#priceRows .mobile-rank').textContent`),'序1','country sort uses mobile sequence label');
  assert.equal(await evaluate(`document.querySelector('#priceRows .mobile-rank-sr').textContent`),'当前列表序号第 1','country sort exposes accessible sequence label');
  await clickPlan(defaultPlan);
  if (fullUi) for (const key of ['Enter', ' ']) {
    await evaluate(`[...document.querySelectorAll('button[data-sort-plan]')].find(button => button.dataset.sortPlan === ${JSON.stringify(defaultPlan)}).focus()`);
    await pressKey(key);
    assert.equal(await evaluate('document.activeElement?.dataset.sortPlan'), defaultPlan, 'keyboard sorting preserves the replaced header focus');
  }
  assert.equal(await evaluate(`document.querySelector('#rankHeaderLabel > [aria-hidden="true"]').textContent`),'排名','plan sort restores ranking header');
  assert.equal(await evaluate(`document.querySelector('#rankHeaderLabel .visually-hidden').textContent`),'全球参考排名','ranking label follows the global comparison wording');
  await assertRanks(defaultPlan);

  await evaluate(`document.querySelector('button[data-sort="country"]').click();
    globalThis.__countrySearchHeaders = [...document.querySelectorAll('.price-table thead th, .price-table thead button')];
    document.querySelector('#searchInput').focus();
    document.querySelector('#searchInput').value=${JSON.stringify(sampleMarket.name)};
    document.querySelector('#searchInput').dispatchEvent(new Event('input'));
  `);
  await settleSearch();
  assert.equal(await evaluate(`globalThis.__countrySearchHeaders.every((node, index) => node === document.querySelectorAll('.price-table thead th, .price-table thead button')[index])`), true, 'country-mode search retains headers and buttons');
  assert.equal(await evaluate(`document.querySelector('#rankHeaderLabel > [aria-hidden="true"]').textContent`), '序号', 'country-mode search preserves sequence header');
  assert.equal(await evaluate('document.activeElement.id'), 'searchInput', 'country-mode search preserves focus');
  await evaluate(`delete globalThis.__countrySearchHeaders; document.querySelector('#searchInput').value='';document.querySelector('#searchInput').dispatchEvent(new Event('input'));`);
  await settleSearch();
  await clickPlan(defaultPlan);
  if (fullUi) {
    for (const [query, code] of [['UK', 'gb'], ['South Korea', 'kr'], ['Ｓｏｕｔｈ   Ｋｏｒｅａ', 'kr'], ['GBP', 'gb']]) {
      assert.ok(expected.markets.some(market => market.code === code), 'required fixture market: ' + code);
      await evaluate(`{const searchAliasInput = document.querySelector('#searchInput'); searchAliasInput.value = ${JSON.stringify(query)}; searchAliasInput.dispatchEvent(new Event('input'));}`);
      await settleSearch();
      const found = await evaluate(`[...document.querySelectorAll('#priceRows tr[data-market-id]')].map(row => row.dataset.marketId)`);
      assert.deepEqual(found, [code], 'search: ' + query);
    }
    await evaluate(`document.querySelector('#searchInput').value='';document.querySelector('#searchInput').dispatchEvent(new Event('input'));`);
    await settleSearch();
  }
  await evaluate(`globalThis.__chatgptHeaderNodes = [...document.querySelectorAll('.price-table thead th')]; document.querySelector('#searchInput').focus();`);
  await evaluate(`document.querySelector('#searchInput').value=${JSON.stringify(sampleMarket.name)};document.querySelector('#searchInput').dispatchEvent(new Event('input'))`);
  await settleSearch();
  await until(()=>evaluate('document.querySelectorAll("#priceRows tr[data-market-id]").length===1'),'sample market filter');
  assert.equal(await evaluate(`globalThis.__chatgptHeaderNodes.every((node, index) => node === document.querySelectorAll('.price-table thead th')[index])`), true, 'search retains existing table headers');
  assert.equal(await evaluate('document.activeElement.id'), 'searchInput', 'search retains input focus');
  await evaluate('delete globalThis.__chatgptHeaderNodes');
  assert.ok(await evaluate(`document.querySelector('#priceRows').textContent.includes(${JSON.stringify(sampleMarket.name)})`));
  assert.equal(await evaluate(`document.querySelector('#priceRows tr[data-market-id="${sampleMarket.code}"] td:nth-child(2) a')===null`),true,'country is not an App Store link');
  if(sampleOffer?.amounts.length) {
    const sortedAmounts=[...sampleOffer.amounts].sort((a,b)=>Number(a.amount)-Number(b.amount));
    const comparisonDisplay=sortedAmounts[0].display;
    const comparisonCellText = await evaluate(`{
      const row = document.querySelector(${JSON.stringify(`#priceRows tr[data-market-id="${sampleMarket.code}"]`)});
      [...row.querySelectorAll('[data-plan]')].find(cell => cell.dataset.plan === ${JSON.stringify(defaultPlan)}).textContent;
    }`);
    assert.ok(comparisonCellText.includes(comparisonDisplay),'main table shows the plan-local minimum public amount');
    for(const other of sortedAmounts.slice(1)) {
      assert.equal(comparisonCellText.includes(other.display),false,'main table excludes non-minimum same-label amounts');
    }
  }

  await evaluate(`document.querySelector('#priceRows tr[data-market-id="${sampleMarket.code}"] .country-history-button').click()`);
  await until(()=>evaluate('document.querySelector("#historyDialog").open'),'history dialog');
  assert.equal(await evaluate(`document.querySelector('#historyTitle').textContent`),sampleMarket.name,'history opens for country');
  assert.ok(await evaluate(`document.querySelector('#historyRows').children.length >= 1`),'history has at least current observation');
  if(sampleOffer?.amounts.length) {
    const historyLocal=await evaluate(`document.querySelector('#historyLocalPrice').textContent`);
    for(const amount of sampleOffer.amounts) assert.ok(historyLocal.includes(amount.display),'history preserves every same-label public amount');
  }
  if (process.env.BROWSER_STATE_FIXTURE === 'long_history') {
    const changes = expected.changes.filter(change => change.code === sampleMarket.code);
    assert.equal(changes.length, 202, 'fixture crosses the former global 200-event cap');
    assert.equal(await evaluate('document.querySelectorAll("#historyRows tr").length'), 203, 'all changes and original baseline are rendered');
    assert.equal(await evaluate('document.querySelector("#historyEventCount").textContent'), '202 次');
    const earliest = sampleMarket.history_baseline;
    assert.ok(earliest?.at, 'long history keeps the original observation time');
    const earliestDate = await evaluate(`new Date(${JSON.stringify(earliest.at)}).toLocaleString('zh-CN', {timeZone:'Asia/Shanghai',hour12:false,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'})`);
    assert.equal(await evaluate('document.querySelector("#historyRows tr:last-child td").textContent'), earliestDate, 'earliest observation remains available after more than 200 changes');
    assert.equal(await evaluate('document.querySelector("#historyRows tr:last-child td:nth-child(3)").textContent'), '17 USD', 'earliest price is not replaced by a later baseline');
    assert.equal(await evaluate(`(() => {
      const scroll = document.querySelector('#historyDialog .history-table-scroll');
      const earliest = document.querySelector('#historyRows tr:last-child');
      earliest.scrollIntoView({block:'end'});
      const row = earliest.getBoundingClientRect();
      const viewport = scroll.getBoundingClientRect();
      return row.top >= Math.max(viewport.top, 0) && row.bottom <= Math.min(viewport.bottom, innerHeight);
    })()`), true, 'earliest row can be scrolled into view');
  }
  const sampleVerifiedDate = await evaluate(`new Date(${JSON.stringify(sampleMarket.last_verified_at)}).toLocaleString('zh-CN', {timeZone:'Asia/Shanghai',hour12:false,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'})`);
  assert.ok(await evaluate(`document.querySelector('#historySubtitle').textContent.includes(${JSON.stringify('价格更新于 ' + sampleVerifiedDate)})`), 'history exposes the actual market observation date');
  if (fullUi) for (const key of ['Enter', ' ']) {
    await evaluate(`[...document.querySelectorAll('#historyPlanControl button')].find(button => button.dataset.plan === ${JSON.stringify(defaultPlan)}).focus()`);
    await pressKey(key);
    assert.equal(await evaluate('document.activeElement?.dataset.plan'), defaultPlan, 'history plan activation retains keyboard focus');
    assert.equal(await evaluate('document.querySelector("#historyPlanControl").contains(document.activeElement)'), true);
    await pressKey('Tab');
    assert.equal(await evaluate('document.querySelector("#historyDialog").contains(document.activeElement)'), true, 'Tab after a plan change remains inside the modal');
  }
  assert.equal(await evaluate(`document.querySelector('.history-current div:nth-child(3) span').textContent`),'变更次数','history count is scoped to retained events');
  await evaluate(`document.querySelector('#closeHistory').click()`);

  if (process.env.BROWSER_STATE_FIXTURE === 'retired_plan') {
    await evaluate(`document.querySelector(${JSON.stringify(`#priceRows tr[data-market-id="${sampleMarket.code}"] .country-history-button`)}).click()`);
    await until(() => evaluate('document.querySelector("#historyDialog").open'), 'retired-plan country history');
    assert.equal(await evaluate(`[...document.querySelectorAll('#historyPlanControl button')].some(button => button.textContent === 'Retired Fixture')`), true, 'retired plan remains selectable in country history');
    await evaluate(`[...document.querySelectorAll('#historyPlanControl button')].find(button => button.textContent === 'Retired Fixture').click()`);
    assert.equal(await evaluate(`document.querySelector('#historyLocalPrice').textContent`), '—', 'retired plan has no invented current price');
    assert.ok(await evaluate(`document.querySelector('#historyRows').textContent.includes('42 USD')`), 'retired plan retains its historical amount');
    assert.equal(await evaluate(`[...document.querySelectorAll('[data-plan-header]')].some(header => header.dataset.plan === 'ChatGPT Retired Fixture')`), false, 'retired plan does not become a current comparison column');
    await evaluate(`document.querySelector('#closeHistory').click()`);
  }

  await evaluate(`document.querySelector('#searchInput').value='';document.querySelector('#searchInput').dispatchEvent(new Event('input'))`);
  await settleSearch();
  assert.equal(await evaluate('globalThis.__chatgptTestIntervals.length'), 0, 'static snapshot registers no periodic refresh');
  assert.equal(await evaluate('globalThis.__chatgptVisibilityListeners'), 1, 'tab return retains clock-validity recovery without polling');
  const observationTimes = [Date.parse(expected.generated_at), Date.parse(expected.fx?.updated_at || ''), ...expected.markets.filter(market => market.offers.length).map(market => Date.parse(market.last_verified_at))].filter(Number.isFinite);
  const latestObservation = Math.max(...observationTimes);
  const retainedUi = await evaluate(`JSON.stringify({
    table: document.querySelector('#priceRows').innerHTML,
    minimums: document.querySelector('#minimumSummary').innerHTML,
    priceDate: document.querySelector('#updatedAt').textContent,
    fxDate: document.querySelector('#fxStatus').textContent
  })`);
  await evaluate(`globalThis.__chatgptBeforeAgeTest = Date.now`);
  for (const days of [2, 8, 365, 3650]) {
    await evaluate(`{ Date.now = () => ${latestObservation + days * 86400e3}; document.dispatchEvent(new Event('visibilitychange')); }`);
    assert.equal(await evaluate(`JSON.stringify({
      table: document.querySelector('#priceRows').innerHTML,
      minimums: document.querySelector('#minimumSummary').innerHTML,
      priceDate: document.querySelector('#updatedAt').textContent,
      fxDate: document.querySelector('#fxStatus').textContent
    })`), retainedUi, days + '-day age must not erase or relabel accepted prices');
    assert.equal(await evaluate(`document.querySelector('#freshnessWarning').hidden`), true);
    await evaluate(`document.querySelector(${JSON.stringify(`#priceRows tr[data-market-id="${sampleMarket.code}"] .country-history-button`)}).click()`);
    await until(() => evaluate('document.querySelector("#historyDialog").open'), 'old prices keep country history usable');
    assert.ok(await evaluate(`document.querySelector('#historySubtitle').textContent.includes('价格更新于')`));
    await evaluate(`document.querySelector('#closeHistory').click()`);
  }
  // Visitor wall-clock changes must not change accepted comparison evidence.
  for (const clock of [Math.min(...observationTimes) - 600_000, latestObservation + 3650 * 86400e3]) {
    await evaluate(`{ Date.now = () => ${clock}; document.querySelector('#searchInput').dispatchEvent(new Event('input')); document.dispatchEvent(new Event('visibilitychange')); }`);
  await settleSearch();
    await assertRanks(defaultPlan); await assertMinimums();
    assert.equal(await evaluate(`document.querySelector('#freshnessWarning').hidden`), true, 'device clock cannot create an availability warning');
    assert.equal(await evaluate(`JSON.stringify({
      table: document.querySelector('#priceRows').innerHTML,
      minimums: document.querySelector('#minimumSummary').innerHTML,
      priceDate: document.querySelector('#updatedAt').textContent,
      fxDate: document.querySelector('#fxStatus').textContent
    })`), retainedUi, 'clock changes preserve prices, ranks, minimums and evidence dates');
  }
  await evaluate('Date.now = globalThis.__chatgptBeforeAgeTest; delete globalThis.__chatgptBeforeAgeTest');

  if (fullUi) {
  await evaluate(`document.querySelector('#searchInput').value='<img src=x onerror=alert(1)>';document.querySelector('#searchInput').dispatchEvent(new Event('input'))`);
  await settleSearch();
  assert.equal(await evaluate(`document.querySelector('#emptyState').hidden`),false,'empty search state');
  assert.equal(await evaluate(`document.querySelectorAll('#priceRows img').length`),0,'search never becomes HTML');
  await evaluate(`document.querySelector('#searchInput').value='';document.querySelector('#searchInput').dispatchEvent(new Event('input'))`);
  await settleSearch();
  }

  const missingFxMarket=expected.markets.find(m=>m.name==='缺汇率测试');
  if(missingFxMarket){
    await evaluate(`document.querySelector('#searchInput').value='缺汇率测试';document.querySelector('#searchInput').dispatchEvent(new Event('input'))`);
  await settleSearch();
    await until(()=>evaluate('document.querySelectorAll("#priceRows tr[data-market-id]").length===1'),'missing FX filter');
    const missingRow=await evaluate(`document.querySelector('#priceRows tr[data-market-id="de"]').textContent`);
    assert.ok(missingRow.includes('—'),'missing FX renders an unavailable CNY marker');
    assert.equal(missingRow.includes('¥0.00'),false,'missing FX never becomes zero');
    assert.equal(await evaluate(`document.querySelector('#priceRows tr[data-market-id="de"] td:first-child').textContent`),'—','missing FX has no price rank');
    await evaluate(`document.querySelector('#searchInput').value='';document.querySelector('#searchInput').dispatchEvent(new Event('input'))`);
  await settleSearch();
  }

  for (const plan of plans) { await clickPlan(plan); await assertRanks(plan); }
  const enabledMinimumCount = await assertMinimums();
  if (enabledMinimumCount > 0) {
    await evaluate(`document.querySelector('.minimum-card:not(:disabled)').click()`);
    await until(() => evaluate(`document.querySelector('#priceRows tr.is-highlighted') !== null`), 'minimum card row focus');
  } else {
    assert.equal(await evaluate(`document.querySelectorAll('.minimum-card:not(:disabled)').length`), 0, 'degraded data never advertises an actionable minimum');
  }
  await clickPlan(defaultPlan);

  if (responsiveUi) {
  await command('Emulation.setDeviceMetricsOverride',{width:641,height:844,deviceScaleFactor:1,mobile:true});
  await delay(150);
  assert.ok(await evaluate('document.documentElement.scrollWidth <= innerWidth + 1'),'no body overflow at the 641px responsive seam');
  assert.equal(await evaluate(`getComputedStyle(document.querySelector('.data-status')).whiteSpace`),'normal','641px update status can wrap instead of overflowing');

  await command('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true});
  await delay(150);
  assert.ok(await evaluate('document.documentElement.scrollWidth <= innerWidth + 1'),'no body overflow on narrow screens');
  // Check the rendered edge, not the browser's serialization of CSS alignment keywords.
  const statusEdges = await evaluate(`(() => {
    const status = document.querySelector('.data-status');
    const rightGap = () => {
      const style = getComputedStyle(status);
      const rightEdge = status.getBoundingClientRect().right
        - parseFloat(style.borderRightWidth) - parseFloat(style.paddingRight);
      const visible = [...status.children].filter(child => !child.hidden && child.getClientRects().length);
      if (!visible.length) throw new Error('No visible mobile update status');
      return rightEdge - Math.max(...visible.map(child => child.getBoundingClientRect().right));
    };
    const actual = rightGap();
    // Confirm this fixture leaves enough room to distinguish a left-aligned regression.
    const previous = status.getAttribute('style');
    status.style.setProperty('justify-content', 'flex-start', 'important');
    try { return {actual, leftAligned: rightGap()}; }
    finally {
      if (previous === null) status.removeAttribute('style');
      else status.setAttribute('style', previous);
    }
  })()`);
  assert.ok(Math.abs(statusEdges.actual) <= 1,`mobile update status is right-aligned (right gap: ${statusEdges.actual}px)`);
  assert.ok(statusEdges.leftAligned > 1,'mobile alignment check distinguishes a left-aligned status');
  assert.equal(await evaluate(`getComputedStyle(document.querySelector('.data-status')).textAlign`),'right','mobile update status text is right-aligned');
  assert.equal(await evaluate(`getComputedStyle(document.querySelector('.brand-copy h1')).fontSize`),'17px','mobile title matches the iCloud scale');
  assert.equal(await evaluate(`getComputedStyle(document.querySelector('.page-main')).rowGap`),'12px','mobile vertical rhythm matches the iCloud spacing');
  assert.equal(await evaluate(`getComputedStyle(document.querySelector('#mobilePlanControl')).overflowX`),'auto','future plan selector stays internally scrollable');
  assert.equal(await evaluate(`[...document.querySelectorAll('#priceRows tr[data-market-id]')].every(row => [...row.querySelectorAll('td[data-plan]')].filter(td => getComputedStyle(td).display !== 'none').length === 1)`),true,'mobile shows one active plan column');
  if (fullUi) for (const key of ['Enter', ' ']) {
    await evaluate(`[...document.querySelectorAll('#mobilePlanControl button')].find(button => button.dataset.plan === ${JSON.stringify(defaultPlan)}).focus()`);
    await pressKey(key);
    assert.equal(await evaluate('document.activeElement?.dataset.plan'), defaultPlan, 'mobile plan activation retains keyboard focus');
    assert.equal(await evaluate('document.querySelector("#mobilePlanControl").contains(document.activeElement)'), true);
  }
  const mobileCountryShare=await evaluate(`{const table=document.querySelector('.price-table');const cell=document.querySelector('#priceRows tr[data-market-id] td:nth-child(2)');cell.getBoundingClientRect().width/table.getBoundingClientRect().width}`);
  assert.ok(mobileCountryShare>=0.46&&mobileCountryShare<=0.49,'mobile country column stays near the iCloud-aligned 47% width');
  await evaluate(`document.querySelector('button[data-sort="country"]').click()`);
  assert.equal(await evaluate(`document.querySelector('#priceRows .mobile-rank').textContent`),'序1','mobile country sort exposes sequence text');
  const rankLayout=await evaluate(`{const row=document.querySelector('#priceRows tr[data-market-id]');const name=row.querySelector('.country-name').getBoundingClientRect();const sub=row.querySelector('.country-name-en').getBoundingClientRect();const rank=row.querySelector('.mobile-rank').getBoundingClientRect();({nameBottom:name.bottom,subTop:sub.top,rankTop:rank.top,rankBottom:rank.bottom,subBottom:sub.bottom})}`);
  assert.ok(rankLayout.rankTop>=rankLayout.nameBottom-1,'mobile sequence badge no longer competes with the primary country-name row');
  assert.ok(Math.abs(rankLayout.rankTop-rankLayout.subTop)<=4,'mobile sequence badge sits on the subtitle row');
  await clickPlan(defaultPlan);

  await command('Emulation.setDeviceMetricsOverride',{width:320,height:568,deviceScaleFactor:1,mobile:true});
  await delay(150);
  assert.ok(await evaluate('document.documentElement.scrollWidth <= innerWidth + 1'),'no body overflow on 320px screens');
  assert.ok(await evaluate('document.querySelector(".minimum-stats").scrollWidth <= document.querySelector(".minimum-stats").clientWidth + 1'),'minimum cards stay inside the 320px overview');
  assert.ok(await evaluate('document.querySelector(".workspace").scrollWidth <= document.querySelector(".workspace").clientWidth + 1'),'workspace shell stays inside the 320px viewport');

  } else {
    await command('Emulation.setDeviceMetricsOverride', {width:390,height:844,deviceScaleFactor:1,mobile:true});
    await delay(150);
    assert.equal(await evaluate(`[...document.querySelectorAll('#priceRows tr[data-market-id]')].every(row => [...row.querySelectorAll('td[data-plan]')].filter(td => getComputedStyle(td).display !== 'none').length === 1)`), true, 'each data state shows exactly one mobile plan column');
  }

  if(process.env.SCREENSHOT) {
    const result=await command('Page.captureScreenshot',{format:'png'});
    await writeFile(process.env.SCREENSHOT,Buffer.from(result.data,'base64'));
  }

  await command('Emulation.setScriptExecutionDisabled',{value:true});
  for (const width of [390, 960]) {
    await command('Emulation.setDeviceMetricsOverride',{width,height:844,deviceScaleFactor:1,mobile:true});
    await command('Page.reload',{ignoreCache:true});
    await until(()=>evaluate(`document.querySelectorAll('#priceRows tr[data-market-id]').length>0`),'no-JS static matrix');
    const fallback = await evaluate(`({
      ready: document.querySelector('#priceWorkspace').classList.contains('price-ui-ready'),
      overflow: getComputedStyle(document.querySelector('.table-scroll')).overflowX,
      picker: getComputedStyle(document.querySelector('.mobile-plan-picker')).display,
      headers: [...document.querySelectorAll('th[data-plan-header]')].filter(cell => getComputedStyle(cell).display !== 'none').map(cell => cell.dataset.plan),
      rows: [...document.querySelectorAll('#priceRows tr[data-market-id]')].map(row => [...row.querySelectorAll('td[data-plan]')].filter(cell => getComputedStyle(cell).display !== 'none').map(cell => cell.dataset.plan))
    })`);
    assert.equal(fallback.ready, false, width + 'px: no-JS never activates enhanced mode');
    assert.equal(fallback.overflow, 'auto', width + 'px: no-JS full table scrolls internally');
    assert.equal(fallback.picker, 'none', width + 'px: no-JS does not expose an empty switcher');
    assert.deepEqual(fallback.headers, plans, width + 'px: no-JS shows every plan header');
    assert.equal(fallback.rows.length, expected.markets.length, width + 'px: no-JS shows every market');
    assert.ok(fallback.rows.every(columns => JSON.stringify(columns) === JSON.stringify(plans)), width + 'px: no-JS shows every price column');
    assert.equal(await evaluate(`document.querySelector('.country-history-button').disabled`),true,'no-JS country history is safely disabled');
    assert.equal(await evaluate(`document.querySelector('i[data-lucide="search"]')!==null`),true,'no-JS keeps Lucide placeholder in static HTML');
    assert.equal(await evaluate(`document.querySelector('#refresh')===null`),true,'no-JS has no reload button');
  }
  runtimeExceptions.assertClean();
  console.log(`Browser tests passed (scope=${scope}): prices, ranks, minima, history, dates, mobile data and static fallback${fullUi ? '; complete keyboard, XSS and responsive checks' : ''}.`);
} catch(error) {
  if (socket?.readyState === 1) console.error('PAGE STATE',await evaluate('({url:location.href,rows:document.querySelectorAll("#priceRows tr").length,dialog:document.querySelector("#historyDialog")?.open,body:document.body?.textContent.slice(0,1200)})'));
  throw error;
} finally {
  socket?.close(); browser.kill('SIGTERM'); server.kill('SIGTERM');
  for(const p of pending.values()){clearTimeout(p.timer);p.reject(Error('Browser closed'));}
  await delay(300); await rm(profile,{recursive:true,force:true,maxRetries:3,retryDelay:200});
}
