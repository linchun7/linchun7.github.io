import assert from 'node:assert/strict';
import { fork, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, mkdir, copyFile, cp, readFile, readdir, writeFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import test from 'node:test';
import { load } from '../scripts/html-document.mjs';
import { fileURLToPath } from 'node:url';
import { displayedPublishedDate, publicationDateKey } from '../data-contract.js';
import { assertPublishedDateProjection } from './helpers/published-date-projection.mjs';
import {stagePricePublication} from '../scripts/stage-price-publication.mjs';
import { parseApplePrices } from '../scripts/parse-prices.mjs';
import { createPublishedMarketResolver, resolveMarket } from '../scripts/market-registry.mjs';
import { main, createNetworkBudget, validateAppleMarketRenameReview, buildAppleSnapshotIndex, getExchangeRates, fetchResource } from '../scripts/update-prices.mjs';
import { validateExtractedDataArtifact } from '../scripts/validate-data-artifact.mjs';
import { advanceMinimumHistory, emptyMinimumHistory, writeMinimumHistory, updateMinimumHistory } from '../scripts/minimum-history.mjs';
import { importAppleArchives } from '../scripts/import-apple-archives.mjs';
import { assertStaticPageMatches, renderStaticFragments, replaceStaticFragments } from '../scripts/static-page.mjs';
import { assertSeoProjectionMatches, renderSeoProjection } from '../scripts/render-static-page.mjs';

// Canonical synthetic source: no dependency on production count, FX, publication
// date or current wall clock. Values below are test evidence, not Apple facts.
const TIERS = [['50GB', '50 GB', .99], ['200GB', '200 GB', 2.99], ['2TB', '2 TB', 9.99], ['6TB', '6 TB', 29.99], ['12TB', '12 TB', 59.99]];
const REGIONS = [['nasalac', 'Americas'], ['emea', 'Europe, Middle East & Africa'], ['ap', 'Asia Pacific']];
const escape = (s) => String(s).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('"', '&quot;');
const amount = (currency, price) => ({ BGN: 'лв ', EUR: '€', USD: '$' })[currency] + price.toFixed(2);
const AUTOMATION_ENV_KEYS = ['GITHUB_EVENT_NAME', 'ICLOUD_TRIGGER_SOURCE', 'ICLOUD_AUTOMATIC_RUN_DATE_BEIJING'];
function canonicalCountries() {
  return REGIONS.flatMap(([, region], r) => Array.from({ length: 22 }, (_, i) => ({
    country: r === 1 && i === 0 ? 'Ivory Coast' : `Review Market ${r}-${i}`,
    region, currency: 'USD', prices: TIERS.map(([, , price]) => price)
  })));
}
function sourceHtml(countries, publication, table = true, tiers = TIERS) {
  const body = REGIONS.map(([id, region]) => {
    const header = `<h3 id="${id}">${escape(region)}</h3>`;
    const selected = countries.filter((country) => country.region === region);
    if (!table) return header + selected.map((c) => `<h4 class="gb-header">${escape(c.country)} (${c.currency})</h4><ul>${tiers.map(([, label], i) => `<li><strong>${label}</strong>: ${amount(c.currency, c.prices[i])}</li>`).join('')}</ul>`).join('');
    return header + `<div><table><thead><tr><th>Country (Currency)</th>${tiers.map(([, label]) => `<th><p>${label}</p></th>`).join('')}</tr></thead><tbody>${selected.map((c) => `<tr><td><p>${escape(c.country)} (${c.currency})</p></td>${c.prices.map((price) => `<td><p>${amount(c.currency, price)}</p></td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
  }).join('');
  return `<!doctype html><html><body>${body}<p>Published Date: <time datetime="${publication}">${publication}</time></p><!--${'x'.repeat(20000)}--></body></html>`;
}
async function fixture(t) {
  const root = await mkdtemp(path.join(tmpdir(), 'icloud-loop-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dataDir = path.join(root, 'data');
  const snapshotsDir = path.join(dataDir, 'apple-snapshots');
  await mkdir(snapshotsDir, { recursive: true });
  await writeMinimumHistory(path.join(dataDir, 'minimum-history.json'), emptyMinimumHistory());
  await writeFile(path.join(snapshotsDir, 'README.md'), 'Synthetic evidence for production-loop tests.\n');
  const paths = {
    currentDataPath: path.join(dataDir, 'prices.json'), historyPath: path.join(dataDir, 'history.json'),
    runLogPath: path.join(dataDir, 'run-log.json'), snapshotsDir,
    snapshotIndexPath: path.join(snapshotsDir, 'index.json'), namesPath: path.join(root, 'names.json')
  };
  await copyFile(new URL('../scripts/country-names.zh.json', import.meta.url), paths.namesPath);
  return { root, dataDir, paths };
}
async function allBytes(directory) {
  const entries = [];
  for (const entry of (await readdir(directory, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
    const full = path.join(directory, entry.name);
    entries.push([entry.name, entry.isDirectory() ? await allBytes(full) : (await readFile(full)).toString('base64')]);
  }
  return entries;
}
async function run(t, paths, htmls, now, {fxUnavailable = false} = {}) {
  t.mock.timers.setTime(new Date(now).getTime());
  let appleRequests = 0;
  const original = globalThis.fetch;
  const originalAutomationEnv = new Map(AUTOMATION_ENV_KEYS.map((key) => [key, process.env[key]]));
  for (const key of AUTOMATION_ENV_KEYS) delete process.env[key];
  globalThis.fetch = async (url) => {
    if (String(url).includes('support.apple.com')) {
      const html = htmls[Math.min(appleRequests++, htmls.length - 1)];
      return new Response(html);
    }
    if (fxUnavailable) return new Response(JSON.stringify({result:'error','error-type':'quota-reached'}));
    const rates = { USD: 1, CNY: 7.2, EUR: 0.91, BGN: 1.78 };
    return new Response(JSON.stringify({ result: 'success', base_code: 'USD', time_last_update_unix: Date.now() / 1000, rates, conversion_rates: rates }));
  };
  try {
    await main({ paths, stepSummaryPath: null, dryRun: false, networkBudget: createNetworkBudget({ sleep: async () => {} }) });
    const dataDir = path.dirname(paths.currentDataPath);
    const prices = JSON.parse(await readFile(paths.currentDataPath));
    // Mirror the existing render:static publication stage, outside the Apple transaction.
    await updateMinimumHistory(prices, path.join(dataDir, 'minimum-history.json'));
    await validateExtractedDataArtifact(dataDir); // Different implementation, full public boundary.
    const history = JSON.parse(await readFile(paths.historyPath));
    const shell = await readFile(new URL('../index.html', import.meta.url), 'utf8');
    const rendered = renderSeoProjection(
      replaceStaticFragments(shell, renderStaticFragments(prices, history)),
      prices
    );
    assert.equal(assertStaticPageMatches(rendered, prices, history), true);
    assert.equal(assertSeoProjectionMatches(rendered, prices), true);
    const index = JSON.parse(await readFile(paths.snapshotIndexPath));
    return { appleRequests, prices, history, index };
  } finally {
    globalThis.fetch = original;
    for (const [key, value] of originalAutomationEnv) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

test('synthetic production loop ignores ambient GitHub schedule metadata', async (t) => {
  const originalEventName = process.env.GITHUB_EVENT_NAME;
  process.env.GITHUB_EVENT_NAME = 'schedule';
  t.after(() => {
    if (originalEventName === undefined) delete process.env.GITHUB_EVENT_NAME;
    else process.env.GITHUB_EVENT_NAME = originalEventName;
  });
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-04-10T12:00:00Z') });
  const { paths } = await fixture(t);
  await run(t, paths, [sourceHtml(canonicalCountries(), '2026-04-09')], '2026-04-10T12:00:00Z');
  const runLog = JSON.parse(await readFile(paths.runLogPath, 'utf8'));
  assert.equal(runLog.runs.at(-1).trigger, 'local');
  assert.equal(runLog.runs.at(-1).automaticRunDateBeijing, null);
});

test('Bulgaria EUR notice survives the full publication loop without rewriting BGN history', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2025-12-31T12:00:00Z') });
  const { paths } = await fixture(t);
  const markets = canonicalCountries();
  markets.push({
    country: 'Bulgaria', region: REGIONS[1][1], currency: 'BGN',
    prices: [1.99, 5.99, 20.99, 64.99, 129.99]
  });
  const previous = await run(t, paths, [sourceHtml(markets, '2025-12-30')], '2025-12-31T12:00:00Z');
  assert.equal(previous.prices.countries.find(({ marketId }) => marketId === 'bg').currency, 'BGN');
  const oldSnapshot = previous.index.snapshots[0].revisions[0];
  const oldBytes = await readFile(path.join(paths.snapshotsDir, oldSnapshot.dataFile));
  const staleTable = sourceHtml(markets, '2026-01-02');
  const changed = await run(t, paths, [staleTable], '2026-01-03T12:00:00Z');
  assert.equal(changed.appleRequests, 2, 'use the ordinary independent confirmation gate');
  assert.match(changed.prices.source.parserStatus, /Bulgaria-Euro-Adoption/);
  const live = changed.prices.countries.find(({ marketId }) => marketId === 'bg');
  assert.equal(live.currency, 'EUR');
  assert.equal(live.plans['12TB'].price, 59.99);
  assert.deepEqual(changed.history.markets.bg.events.map(({ currency }) => currency), ['BGN', 'EUR']);
  assert.deepEqual(await readFile(path.join(paths.snapshotsDir, oldSnapshot.dataFile)), oldBytes);
  const later = await run(t, paths, [staleTable], '2026-01-04T12:00:00Z');
  assert.equal(later.appleRequests, 1, 'identical effective prices continue without re-confirming');
  assert.equal(later.prices.countries.find(({ marketId }) => marketId === 'bg').currency, 'EUR');
  assert.deepEqual(later.history.markets.bg.events, changed.history.markets.bg.events);
});

test('same-publication A → B → A reactivates identical evidence with exact Beijing-day observations', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-04-10T12:00:00Z') });
  const { root, paths, dataDir } = await fixture(t);
  const initial = canonicalCountries();
  const other = structuredClone(initial);
  other.find(({ country }) => country === 'Ivory Coast').prices[0] = 1.29;
  const published = '2026-04-09';
  const a = sourceHtml(initial, published);
  const b = sourceHtml(other, published);
  const first = await run(t, paths, [a], '2026-04-10T12:00:00Z');
  const changed = await run(t, paths, [b], '2026-04-10T12:10:00Z');
  const pathA = path.join(paths.snapshotsDir, first.index.snapshots[0].activeDataFile);
  const pathB = path.join(paths.snapshotsDir, changed.index.snapshots[0].activeDataFile);
  const immutable = await Promise.all([readFile(pathA), readFile(pathB)]);
  const prior = await allBytes(dataDir);
  await assert.rejects(run(t, paths, [a, b, a], '2026-04-10T12:15:00Z'), /APPLE_CONFIRMATION_UNSTABLE/);
  assert.deepEqual(await allBytes(dataDir), prior, 'unstable reinstatement must leave all public evidence untouched');

  const restored = await run(t, paths, [a], '2026-04-10T12:20:00Z');
  assert.equal(restored.appleRequests, 2);
  const publication = restored.index.snapshots[0];
  assert.deepEqual(publication.revisions, changed.index.snapshots[0].revisions);
  assert.equal(publication.activeDataFile, first.index.snapshots[0].activeDataFile);
  assert.equal(publication.activeContentHash, first.index.snapshots[0].activeContentHash);
  assert.deepEqual(publication.activations, [
    { contentHash: first.index.snapshots[0].activeContentHash },
    { contentHash: changed.index.snapshots[0].activeContentHash },
    { contentHash: first.index.snapshots[0].activeContentHash, observedAtUtc: '2026-04-10T12:20:00.000Z' }
  ]);
  assert.deepEqual(await Promise.all([readFile(pathA), readFile(pathB)]), immutable);
  assert.deepEqual(restored.history.markets.ci.events.map(({ observedAt, observedAtUtc, plans }) =>
    [observedAt, observedAtUtc, plans['50GB']]), [
    ['2026-04-10', '2026-04-10T12:00:00.000Z', .99],
    ['2026-04-10', '2026-04-10T12:10:00.000Z', 1.29],
    ['2026-04-10', '2026-04-10T12:20:00.000Z', .99]
  ]);
  assert.deepEqual(buildAppleSnapshotIndex(restored.index, publication.revisions[0], {
    observedAtUtc: '2026-04-10T12:20:00.000Z'
  }), restored.index, 'same active blob and exact observation is idempotent');
  const noop = await run(t, paths, [a], '2026-04-10T12:21:00Z');
  assert.equal(noop.appleRequests, 1);
  assert.deepEqual(noop.index, restored.index);
  assert.deepEqual(noop.history, restored.history);

  const archiveDir = path.join(root, 'archive');
  await mkdir(archiveDir);
  await writeFile(path.join(archiveDir, 'current.html'), a
    + '<!-- https://web.archive.org/web/20260410120000/https://support.apple.com/en-us/108047 -->');
  await importAppleArchives(archiveDir, { ...paths, pricesPath: paths.currentDataPath });
  await validateExtractedDataArtifact(dataDir);
  const imported = JSON.parse(await readFile(paths.historyPath));
  const importedIndex = JSON.parse(await readFile(paths.snapshotIndexPath));
  assert.deepEqual(imported.markets.ci.events, restored.history.markets.ci.events);
  assert.deepEqual(importedIndex, restored.index);
  assert.deepEqual(await Promise.all([readFile(pathA), readFile(pathB)]), immutable);
  const third = structuredClone(initial);
  third.find(({ country }) => country === 'Ivory Coast').prices[0] = 1.09;
  const c = sourceHtml(third, published);
  await writeFile(path.join(archiveDir, 'unknown.html'), c
    + '<!-- https://web.archive.org/web/20260410121900/https://support.apple.com/en-us/108047 -->');
  const afterImport = await allBytes(dataDir);
  await assert.rejects(importAppleArchives(archiveDir, { ...paths, pricesPath: paths.currentDataPath }),
    /APPLE_ARCHIVE_ACTIVATION_REVIEW_REQUIRED/);
  assert.deepEqual(await allBytes(dataDir), afterImport, 'unplaced archive must not mutate evidence');
  const novel = await run(t, paths, [c], '2026-04-10T12:30:00Z');
  assert.equal(novel.index.snapshots[0].revisions.length, 3);
  const accepted = novel.index.snapshots[0].activations.at(-1);
  assert.equal(accepted.observedAtUtc, '2026-04-10T12:30:00.000Z');
  assert.equal(novel.index.snapshots[0].activeContentHash, accepted.contentHash);
});

test('canonical full loop binds live observations, revisions, source aliases and first-published fallback IDs', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-04-10T15:59:58Z') });
  const { root, paths, dataDir } = await fixture(t);
  const initial = canonicalCountries();
  const first = await run(t, paths, [sourceHtml(initial, '2026-04-09', false)], '2026-04-10T15:59:58Z');
  assert.equal(first.appleRequests, 2);
  assert.equal(first.history.markets.ci.events[0].observedAt, '2026-04-10');
  const revised = structuredClone(initial);
  revised.find((c) => c.country === 'Ivory Coast').country = "Cote D'Ivoire";
  revised.push({ country: 'Afghanistan', region: REGIONS[1][1], currency: 'USD', prices: TIERS.map(([, , price]) => price) });
  const rollout = structuredClone(revised);
  rollout.at(-1).prices[0] = 1.09;
  const second = await run(t, paths, [sourceHtml(rollout, '2026-04-10'), sourceHtml(revised, '2026-04-10'), sourceHtml(revised, '2026-04-10')], '2026-04-10T16:00:02Z');
  assert.equal(second.appleRequests, 3, 'A/B/B must adopt B, not A');
  assert.equal(second.prices.source.parser, 'cross-checked');
  assert.equal(second.prices.countries.length, revised.length);
  assert.equal(second.history.markets.ci.events.length, 1, 'source rename is not a price event');
  assert.equal(second.history.markets.ci.country, "Cote D'Ivoire");
  const publication = second.history.sourcePublishedDates.at(-1);
  assert.ok(publication.changes.removedCountries.some((c) => c.country === 'Ivory Coast'));
  assert.ok(publication.changes.addedCountries.some((c) => c.country === "Cote D'Ivoire"));
  const marketId = resolveMarket('Afghanistan').id;
  const observed = second.history.markets[marketId].events[0];
  assert.equal(observed.observedAtUtc, '2026-04-10T16:00:02.000Z');
  assert.equal(observed.observedAt, '2026-04-11');
  assert.equal(second.index.snapshots.at(-1).revisions[0].firstConfirmedDate, observed.observedAt);
  assert.equal(second.index.snapshots.at(-1).publishedDate, '2026-04-10');
  assert.equal(observed.plans['50GB'], .99, 'authoritative B price must be retained');

  const forged = structuredClone(second.history);
  forged.markets[marketId].events[0].observedAt = '2026-04-09';
  delete forged.markets[marketId].events[0].observedAtBeijing;
  delete forged.markets[marketId].events[0].observedAtUtc;
  await writeFile(paths.historyPath, JSON.stringify(forged));
  await assert.rejects(validateExtractedDataArtifact(dataDir), /snapshot evidence/);
  await writeFile(paths.historyPath, JSON.stringify(second.history));

  revised.at(-1).country = 'afghanistan';
  revised.at(-1).prices[0] = 1.19;
  const third = await run(t, paths, [sourceHtml(revised, '2026-04-10')], '2026-04-10T16:30:00Z');
  assert.equal(third.prices.countries.find((c) => c.country === 'afghanistan').marketId, marketId);
  assert.equal(third.history.markets[marketId].events.length, 2);
  assert.equal(third.index.snapshots.at(-1).revisions.length, 2, 'same publication date permits distinct confirmed revisions');
  const fourth = await run(t, paths, [sourceHtml(revised, '2026-04-10')], '2026-04-10T16:31:00Z');
  assert.equal(fourth.appleRequests, 1);
  assert.deepEqual(fourth.history.markets, third.history.markets, 'no duplicate price events');
  assert.deepEqual(fourth.index, third.index, 'no overwritten or duplicate evidence');

  const prior = await allBytes(dataDir);
  const broken = load(sourceHtml(revised, '2026-04-10'));
  broken('table').first().remove();
  await assert.rejects(run(t, paths, [broken.html()], '2026-04-10T16:32:00Z'), /no interpretable pricing table/);
  assert.deepEqual(await allBytes(dataDir), prior, 'partial source must not modify any public file');
  // A split regional table must not turn an unrecognized fragment into a
  // confirmed market removal. Even identical network samples cannot prove
  // completeness when both decoders excluded the same DOM evidence.
  const split = load(sourceHtml(revised, '2026-04-10'));
  const table = split('table').first();
  const header = table.find('thead tr').clone();
  header.children().first().text('Market (Currency)');
  const fragment = split('<table><thead></thead><tbody></tbody></table>');
  fragment.find('thead').append(header);
  fragment.find('tbody').append(table.find('tbody tr').first());
  table.after(fragment);
  await assert.rejects(run(t, paths, [split.html(), split.html()], '2026-04-10T16:33:00Z'), /Unrecognized table inside Apple/);
  assert.deepEqual(await allBytes(dataDir), prior, 'ignored source fragments must not publish removals or alter evidence');
  // A later archive backfill must not erase already witnessed live revisions.
  const archiveDir = path.join(root, 'archive');
  await mkdir(archiveDir);
  await writeFile(path.join(archiveDir, 'initial.html'), sourceHtml(initial, '2026-04-09', false)
    + '<!-- https://web.archive.org/web/20260410155958/https://support.apple.com/en-us/108047 -->');
  const older = structuredClone(initial);
  older.find((c) => c.country === 'Ivory Coast').prices[0] = .89;
  await writeFile(path.join(archiveDir, 'older.html'), sourceHtml(older, '2026-04-08', false)
    + '<!-- https://web.archive.org/web/20260409125900/https://support.apple.com/en-us/108047 -->');
  await importAppleArchives(archiveDir, { ...paths, pricesPath: paths.currentDataPath });
  await validateExtractedDataArtifact(dataDir);
  const imported = JSON.parse(await readFile(paths.historyPath));
  assert.equal(imported.markets[marketId].events.length, 2, 'backfill must retain both live revisions');
  assert.equal(imported.markets[marketId].events[0].observedAt, '2026-04-11');
  assert.equal(imported.markets.ci.events[0].observedAt, '2026-04-08', 'new archive event uses publication evidence');
  assert.equal(imported.markets.ci.events[1].observedAtUtc, '2026-04-10T15:59:58.000Z', 'existing live UTC evidence must survive backfill');
  assert.equal(imported.markets[marketId].events[0].observedAtUtc, observed.observedAtUtc);

});

test('reviewed source rename never enters unknown-market rename candidates; real unresolved rename still blocks', () => {
  const old = { country: 'Ivory Coast', marketId: 'ci', region: REGIONS[1][1], currency: 'USD', plans: { '50GB': { price: .99 } } };
  const current = { ...old, country: "Cote D'Ivoire" };
  const added = { ...old, marketId: undefined, country: 'Unreviewed Market' };
  const previous = { schemaVersion: 4, countries: [old] };
  const resolve = createPublishedMarketResolver(previous, null);
  assert.deepEqual(validateAppleMarketRenameReview(previous, [current, added], resolve), { status: 'passed', warnings: [] });
  assert.throws(() => validateAppleMarketRenameReview(previous, [added], resolve), { code: 'MARKET_IDENTITY_RENAME_REVIEW_REQUIRED' });
});

test('provider response bodies and exceptions never leak into FX logs, summaries or public fallback reasons', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-04-11T00:00:00Z') });
  const originalFetch = globalThis.fetch;
  const originalWarn = console.warn;
  const logs = [];
  console.warn = (...parts) => logs.push(parts.join(' '));
  t.after(() => { globalThis.fetch = originalFetch; console.warn = originalWarn; });
  const secret = 'UNTRUSTED_PROVIDER_DETAILS_FAKE_SECRET_123456';
  const previous = { schemaVersion: 3, fx: { fetchedAt: new Date().toISOString(), derivedCurrency: 'CNY' } };
  for (const respond of [
    () => new Response(JSON.stringify({ result: 'error', 'error-type': secret })),
    () => new Response(`{"${secret}": invalid`),
    () => new Response('failed', { status: 503, statusText: secret }),
    () => { throw new Error(`Bearer ${secret}`); }
  ]) {
    globalThis.fetch = async () => respond();
    const result = await getExchangeRates(previous, { apiKey: secret, networkBudget: createNetworkBudget({ sleep: async () => {} }) });
    assert.equal(result.stale, true);
    assert.ok(!JSON.stringify(result).includes(secret));
    assert.ok(!logs.join('\n').includes(secret));
  }
  globalThis.fetch = async () => { throw new Error(secret); };
  await assert.rejects(fetchResource('https://example.test/', { json: true, attempts: 1 }), (error) => {
    assert.ok(!String(error).includes(secret));
    assert.ok(!String(error.cause).includes(secret));
    return true;
  });
});


test('SIGKILL at each public write boundary recovers the exact prior artifact and stale lock', { timeout: 30000 }, async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-04-10T12:00:00Z') });
  for (const target of ['snapshot', 'index', 'prices', 'history', 'run-log']) {
    await t.test(target, async (sub) => {
      const { paths, dataDir } = await fixture(sub);
      const countries = canonicalCountries();
      await run(t, paths, [sourceHtml(countries, '2026-04-09')], '2026-04-10T12:00:00Z');
      const before = await allBytes(dataDir);
      countries[0].prices[0] = 1.09;
      const boundary = { snapshot: path.join(paths.snapshotsDir, '2026-04-11.json'), index: paths.snapshotIndexPath,
        prices: paths.currentDataPath, history: paths.historyPath, 'run-log': paths.runLogPath }[target];
      const child = fork(new URL('./helpers/crash-updater.mjs', import.meta.url), [], {
        env: { ...process.env, ICLOUD_CRASH_FIXTURE: JSON.stringify({ paths, html: sourceHtml(countries, '2026-04-11'), boundary }) },
        stdio: ['ignore', 'ignore', 'pipe', 'ipc']
      });
      let stderr = ''; child.stderr.on('data', (data) => { stderr += data; });
      sub.after(() => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); });
      const exited = once(child, 'exit');
      const reached = await Promise.race([
        once(child, 'message').then(([message]) => message),
        exited.then(([code, signal]) => { throw new Error(`child exited before checkpoint: ${code}/${signal}: ${stderr}`); })
      ]);
      assert.deepEqual(reached, { boundary });
      // The lock must reject another live writer, not steal ownership.
      await assert.rejects(main({ paths, dryRun: false, stepSummaryPath: null }), /lock|already running|another/i);
      child.kill('SIGKILL');
      assert.equal((await exited)[1], 'SIGKILL');
      const originalFetch = globalThis.fetch;
      globalThis.fetch = async () => new Response('<html>broken Apple</html>' + 'x'.repeat(20000));
      try {
        // Recovery runs before parsing. Force the next source to fail so no new
        // commit can hide whether rollback actually restored the old bytes.
        await assert.rejects(main({ paths, dryRun: false, stepSummaryPath: null,
          networkBudget: createNetworkBudget({ sleep: async () => {} }) }));
      } finally { globalThis.fetch = originalFetch; }
      assert.deepEqual(await allBytes(dataDir), before, `${target}: rollback must be byte-exact, without orphan/tmp/index drift`);
      await validateExtractedDataArtifact(dataDir);
    });
  }
});

test('seal: an unfamiliar heading cannot hide a pricing fragment from both production decoders', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-04-10T12:00:00Z') });
  for (const headerMode of ['unrecognized', 'missing']) {
    for (const amount of ['$0.99', 'N/A', '', '-', '$-1', '$1oops']) {
      await t.test(`${headerMode} header / ${amount || 'empty'} prices`, async (child) => {
        const { paths, dataDir } = await fixture(child);
        const initial = canonicalCountries();
        // Do not let digits in a synthetic market name masquerade as amounts.
        initial[0].country = 'Bahamas';
        await run(t, paths, [sourceHtml(initial, '2026-04-09')], '2026-04-10T12:00:00Z');
        const before = await allBytes(dataDir);
        const $ = load(sourceHtml(initial, '2026-04-10'));
        const original = $('table').first();
        const fragment = $('<table><thead></thead><tbody></tbody></table>');
        if (headerMode === 'unrecognized') {
          const header = original.find('thead tr').clone();
          header.children().first().text('Market (Currency)');
          fragment.find('thead').append(header);
        }
        fragment.find('tbody').append(original.find('tbody tr').first());
        fragment.find('tbody td').slice(1).text(amount);
        original.after('<h3>Additional iCloud plans</h3>', fragment);
        await assert.rejects(run(t, paths, [$.html(), $.html()], '2026-04-10T12:01:00Z'), /Unrecognized|Unexplained|unaccounted|pricing/i);
        assert.deepEqual(await allBytes(dataDir), before, 'unaccounted fragment must not publish a deletion or mutate any evidence');
        await validateExtractedDataArtifact(dataDir);
      });
    }
  }
});

test('full publication boundary accepts indefinitely retained FX without inventing history', async t => {
  t.mock.timers.enable({apis:['Date'], now:new Date('2026-04-10T12:00:00Z')});
  for (const days of [2,8,365,3650]) {
    const {paths,dataDir} = await fixture(t);
    const html = sourceHtml(canonicalCountries(), '2026-04-09');
    const first = await run(t,paths,[html],'2026-04-10T12:00:00Z');
    const ledger = JSON.parse(await readFile(path.join(dataDir,'minimum-history.json'),'utf8'));
    const later = new Date(Date.parse(first.prices.generatedAt) + days*86400000).toISOString();
    const result = await run(t,paths,[html],later,{fxUnavailable:true});
    assert.equal(result.prices.fx.stale,true);
    assert.equal(result.prices.fx.fetchedAt,first.prices.fx.fetchedAt);
    for (const [index,country] of result.prices.countries.entries()) {
      assert.deepEqual(country.plans,first.prices.countries[index].plans);
    }
    const after = JSON.parse(await readFile(path.join(dataDir,'minimum-history.json'),'utf8'));
    assert.deepEqual(after.events,ledger.events);
    assert.equal(after.pendingGap,true);
  }
});

test('confirmed market removal remains publishable with retained FX and dense surviving ranks', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-04-10T12:00:00Z') });
  const { paths, dataDir } = await fixture(t);
  const countries = canonicalCountries();
  countries[0].prices = countries[0].prices.map(price => price / 2);
  const first = await run(t, paths, [sourceHtml(countries, '2026-04-09')], '2026-04-10T12:00:00Z');
  const removed = first.prices.countries.find(country => country.country === countries[0].country);
  assert.ok(removed);
  assert.ok(Object.values(removed.plans).every(plan => plan.cnyRank === 1));
  const ledger = JSON.parse(await readFile(path.join(dataDir, 'minimum-history.json'), 'utf8'));

  const html = sourceHtml(countries.slice(1), '2026-04-11');
  const next = await run(t, paths, [html, html], '2026-04-11T12:00:00Z', { fxUnavailable: true });
  assert.equal(next.appleRequests, 2, 'removal must still require an independent identical Apple confirmation');
  assert.equal(next.prices.countries.length, countries.length - 1);
  assert.equal(next.prices.countries.some(country => country.marketId === removed.marketId), false);
  assert.equal(next.prices.fx.stale, true);
  assert.equal(next.prices.fx.fetchedAt, first.prices.fx.fetchedAt);
  for (const country of next.prices.countries) {
    const previous = first.prices.countries.find(row => row.marketId === country.marketId);
    for (const tier of next.prices.tiers) {
      assert.equal(previous.plans[tier.id].cnyRank, 2);
      assert.equal(country.plans[tier.id].cnyRank, 1);
      const { cnyRank: oldRank, ...before } = previous.plans[tier.id];
      const { cnyRank: newRank, ...after } = country.plans[tier.id];
      assert.deepEqual(after, before, 'retained conversion evidence must stay unchanged');
    }
  }
  assert.deepEqual(next.history.markets[removed.marketId], first.history.markets[removed.marketId]);
  const after = JSON.parse(await readFile(path.join(dataDir, 'minimum-history.json'), 'utf8'));
  assert.deepEqual(after.events, ledger.events, 'retained FX must not invent a new minimum observation');
  assert.equal(after.pendingGap, true);
  assert.equal(after.checkedAt, next.prices.generatedAt);
});

test('publication stages the exact tested bytes despite repository Git rules', async t => {
  t.mock.timers.enable({apis:['Date'],now:new Date('2026-04-10T12:00:00Z')});
  for (const attributes of [false,true]) {
    const {root,dataDir,paths} = await fixture(t);
    const first = await run(t,paths,[sourceHtml(canonicalCountries(),'2026-04-09')],'2026-04-10T12:00:00Z');
    const oldSnapshots = await readdir(paths.snapshotsDir);
    const shell = await readFile(new URL('../index.html',import.meta.url),'utf8');
    const firstIndex = renderSeoProjection(replaceStaticFragments(shell,renderStaticFragments(first.prices,first.history)),first.prices);
    const repoRoot = path.join(root,'repo');
    const project = path.join(repoRoot,'tools/icloud_price_comparison');
    await mkdir(project,{recursive:true});
    await cp(dataDir,path.join(project,'data'),{recursive:true});
    await writeFile(path.join(project,'index.html'),firstIndex);
    const git = (...args) => execFileSync('git',args,{cwd:repoRoot,maxBuffer:64*1024*1024,stdio:['pipe','pipe','pipe']}).toString().trim();
    git('init','-b','main'); git('config','user.name','Fixture'); git('config','user.email','fixture@example.invalid');
    git('add','--all'); git('commit','-m','baseline');
    await writeFile(path.join(repoRoot,'.gitignore'),'*.json\n');
    if (attributes) await writeFile(path.join(repoRoot,'.gitattributes'),'*.json working-tree-encoding=ISO-8859-1\n');
    git('add','.gitignore');
    if (attributes) git('add','.gitattributes');
    git('commit','-m','unrelated repository Git rules');
    const before = git('rev-parse','HEAD');
    const candidate = await run(t,paths,[sourceHtml(canonicalCountries(),'2026-04-10')],'2026-04-11T12:00:00Z');
    const validatedIndex = path.join(root,'candidate.html'), baseIndex = path.join(root,'base.html');
    await writeFile(baseIndex,firstIndex);
    await writeFile(validatedIndex,renderSeoProjection(replaceStaticFragments(shell,renderStaticFragments(candidate.prices,candidate.history)),candidate.prices));
    await rm(path.join(project,'data'),{recursive:true,force:true});
    await cp(dataDir,path.join(project,'data'),{recursive:true});
    await copyFile(validatedIndex,path.join(project,'index.html'));
    const newSnapshot = (await readdir(paths.snapshotsDir)).find(name => name.endsWith('.json') && !oldSnapshots.includes(name));
    assert.ok(newSnapshot);
    const relative = 'tools/icloud_price_comparison/data/apple-snapshots/'+newSnapshot;
    git('add','--all','tools/icloud_price_comparison/data','tools/icloud_price_comparison/index.html');
    assert.equal(git('ls-files',relative),'','old staging silently omits an ignored new snapshot');
    const operation = () => stagePricePublication({repoRoot,validatedData:dataDir,validatedIndex,baseIndex});
    if (attributes) {
      await assert.rejects(operation,/STAGED_ARTIFACT_BYTES_CHANGED/);
    } else {
      const result = await operation();
      assert.equal(git('ls-files',relative),relative);
      assert.match(result.tree,/^[a-f0-9]{40}$/);

      // A damaged candidate can still pass every within-artifact check. Match
      // the working copy to it so only the comparison against HEAD can catch it.
      const log = JSON.parse(await readFile(paths.runLogPath));
      const archive = JSON.parse(await readFile(paths.snapshotIndexPath));
      const old = archive.snapshots[0].revisions[0];
      const blob = (await readFile(path.join(paths.snapshotsDir,old.dataFile),'utf8')) + '\n';
      old.dataSha256 = createHash('sha256').update(blob).digest('hex');
      for (const [error, changes] of [
        [/MINIMUM_HISTORY_DISCONTINUITY/, {'minimum-history.json': JSON.stringify(advanceMinimumHistory(null,candidate.prices))}],
        [/RUN_LOG_DISCONTINUITY/, {'run-log.json': JSON.stringify({...log,runs:log.runs.slice(-1)})}],
        [/APPLE_SNAPSHOT_DISCONTINUITY/, {
          ['apple-snapshots/'+old.dataFile]:blob, 'apple-snapshots/index.json':JSON.stringify(archive)
        }]
      ]) {
        for (const [file, bytes] of Object.entries(changes)) {
          await writeFile(path.join(project,'data',file),bytes);
        }
        await assert.rejects(stagePricePublication({
          repoRoot,validatedData:path.join(project,'data'),validatedIndex,baseIndex
        }),error);
        await cp(dataDir,path.join(project,'data'),{recursive:true});
      }
      assert.equal((await operation()).tree,result.tree);
    }
    assert.equal(git('rev-parse','HEAD'),before,'verification never commits or pushes by itself');
  }
});


test('publication date projection follows later validated observations without pinning production dates', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2027-02-11T12:00:00Z') });
  const { paths } = await fixture(t);
  const countries = canonicalCountries();
  const shell = await readFile(new URL('../index.html', import.meta.url), 'utf8');
  const first = await run(t, paths, [sourceHtml(countries, '2027-02-10')], '2027-02-11T12:00:00Z');
  const changedCountries = structuredClone(countries);
  changedCountries[0].prices[0] += 0.10;
  const changed = await run(t, paths, [sourceHtml(changedCountries, '2027-02-11')], '2027-02-12T12:00:00Z');
  const dateOnly = await run(t, paths, [sourceHtml(changedCountries, '2027-02-12')], '2027-02-13T12:00:00Z');
  assert.equal(publicationDateKey(displayedPublishedDate(first.history)), '2027-02-10');
  assert.equal(publicationDateKey(displayedPublishedDate(changed.history)), '2027-02-11');
  assert.equal(publicationDateKey(displayedPublishedDate(dateOnly.history)), '2027-02-11');
  assert.equal(publicationDateKey(dateOnly.prices.source.publishedDate), '2027-02-12');
  assert.deepEqual(dateOnly.history.markets, changed.history.markets, 'official date changes alone do not create any local-price change event');
  for (const [label, snapshot] of [['initial', first], ['substantive', changed], ['date-only', dateOnly]]) {
    await t.test(label + ' uses the exact committed-page date assertions', () => {
      const html = renderSeoProjection(
        replaceStaticFragments(shell, renderStaticFragments(snapshot.prices, snapshot.history)),
        snapshot.prices
      );
      assertStaticPageMatches(html, snapshot.prices, snapshot.history);
      assertSeoProjectionMatches(html, snapshot.prices);
      assertPublishedDateProjection(html, snapshot.prices);
    });
  }
});

test('publication gates accept a validated tier removal and reject unrelated shell changes', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-04-10T12:00:00Z') });
  const { root, dataDir, paths } = await fixture(t);
  const countries = canonicalCountries();
  const first = await run(t, paths, [sourceHtml(countries, '2026-04-09')], '2026-04-10T12:00:00Z');
  const shell = await readFile(new URL('../index.html', import.meta.url), 'utf8');
  const firstIndex = renderSeoProjection(replaceStaticFragments(shell, renderStaticFragments(first.prices, first.history)), first.prices);
  const repoRoot = path.join(root, 'publication-repo');
  const project = path.join(repoRoot, 'tools/icloud_price_comparison');
  await mkdir(project, { recursive: true });
  await cp(dataDir, path.join(project, 'data'), { recursive: true });
  await writeFile(path.join(project, 'index.html'), firstIndex);
  const git = (...args) => execFileSync('git', args, { cwd: repoRoot, maxBuffer: 64 * 1024 * 1024, stdio: ['pipe', 'pipe', 'pipe'] }).toString().trim();
  git('init', '-b', 'main');
  git('config', 'user.name', 'Fixture');
  git('config', 'user.email', 'fixture@example.invalid');
  git('add', '--all');
  git('commit', '-m', 'synthetic publication baseline');
  const originalHead = git('rev-parse', 'HEAD');

  const removedIndex = TIERS.findIndex(([id]) => id === '200GB');
  const nextTiers = TIERS.filter((_, index) => index !== removedIndex);
  const nextCountries = countries.map(country => ({
    ...country, prices: country.prices.filter((_, index) => index !== removedIndex)
  }));
  const candidate = await run(t, paths,
    [sourceHtml(nextCountries, '2026-04-10', true, nextTiers)],
    '2026-04-11T12:00:00Z');
  assert.equal(candidate.prices.tiers.some(({ id }) => id === '200GB'), false);
  assert.ok(candidate.appleRequests >= 2, 'tier removal needs independent source confirmation');
  await validateExtractedDataArtifact(dataDir);
  const candidateIndex = renderSeoProjection(
    replaceStaticFragments(shell, renderStaticFragments(candidate.prices, candidate.history)), candidate.prices);
  const validatedIndex = path.join(root, 'candidate.html');
  const baseIndex = path.join(root, 'base.html');
  await writeFile(baseIndex, firstIndex);
  await rm(path.join(project, 'data'), { recursive: true, force: true });
  await cp(dataDir, path.join(project, 'data'), { recursive: true });
  const cli = fileURLToPath(new URL('../scripts/validate-static-page-update.mjs', import.meta.url));
  const prepare = async html => {
    await writeFile(validatedIndex, html);
    await writeFile(path.join(project, 'index.html'), html);
  };
  const runCli = () => execFileSync(process.execPath, [cli, baseIndex, validatedIndex, paths.currentDataPath],
    { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] });
  const stage = () => stagePricePublication({ repoRoot, validatedData: dataDir, validatedIndex, baseIndex });

  await prepare(candidateIndex);
  await t.test('CLI accepts the exact regenerated tier and SEO projection', () => {
    assert.match(runCli(), /Static page update/);
  });
  await t.test('Git tree gate accepts the same validated candidate bytes', async () => {
    assert.match((await stage()).tree, /^[a-f0-9]{40}$/);
  });
  const changes = [
    ['CSP', html => html.replace("default-src 'self'", "default-src *")],
    ['script reference', html => html.replace(/src="script\.js\?v=[^"]+"/, 'src="unexpected-script.js"')],
    ['non-projection copy', html => html.replace('<title>iCloud+ 全球价格对比｜各地区月费与人民币换算价</title>', '<title>Unreviewed title</title>')],
    ['incorrect SEO', html => html.replace(/(<meta name="description" content=")[^"]*"/, '$1Incorrect projection"')]
  ];
  for (const [label, mutate] of changes) {
    await t.test(label + ' is rejected by both publication gates', async () => {
      const changed = mutate(candidateIndex);
      assert.notEqual(changed, candidateIndex, 'fixture must actually change ' + label);
      await prepare(changed);
      assert.throws(runCli, error => /STATIC_PAGE_SHELL_CHANGED|SEO_PROJECTION_MISMATCH/.test(String(error.stderr)));
      await assert.rejects(stage, /STATIC_PAGE_SHELL_CHANGED|SEO_PROJECTION_MISMATCH/);
    });
  }
  assert.equal(git('rev-parse', 'HEAD'), originalHead, 'gate tests never commit a candidate');
});
