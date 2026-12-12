import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {compareEdition, editionSummary, historicalNameMatches, identityKey, sameHistoryScope, unpackEditions} from './model.mjs';

const read = async name => JSON.parse(await readFile(new URL('./data/'+name+'.json', import.meta.url),'utf8'));
const manifest = await read('index');
const docs = Object.fromEntries(await Promise.all(manifest.editions.map(async meta => [meta.edition, await read(meta.edition)])));
const editions = unpackEditions(Object.fromEntries(manifest.editions.map(meta => [
  meta.edition, docs[meta.edition].rows.map(r => meta.hasCity ? [r.name,r.revenueHundredYuan,r.city] : [r.name,r.revenueHundredYuan]),
])), manifest);

test('2019 restores 100 original ranks without declaring a verified fiscal year or registered city', () => {
  assert.equal(manifest.latest, 2025);
  const meta = manifest.editions.find(m => m.edition === 2019);
  assert.equal(meta.releaseDate, '2019-12-17');
  assert.equal(meta.fiscalYear, undefined);
  assert.equal(meta.hasCity, false);
  assert.equal(editionSummary(meta, 100), '2019 年版 · 发布于 2019-12-17 · 100 / 100 家');
  const rows = editions.get(2019);
  assert.equal(rows.length, 100);
  assert.deepEqual([rows[0].name,rows[0].revenueHundredYuan], ['新希望集团有限公司',1311771800]);
  assert.deepEqual([rows[99].name,rows[99].revenueHundredYuan], ['四川省高宇集团有限公司',34620000]);
  assert.equal(rows.reduce((sum,r) => sum+r.revenueHundredYuan,0), 24089614200);
  assert.ok(rows.every(r => !Object.hasOwn(r, 'city')));
  assert.ok(docs[2019].rows.every(r => !Object.hasOwn(r, 'city') && !Object.hasOwn(r, 'sourceCity')));
});

test('2019 and 2020 archives compare to neither a neighboring archive nor the live series', () => {
  assert.ok(editions.get(2019).some(r => r.name === '四川长虹电子控股集团有限公司'));
  assert.ok(editions.get(2020).some(r => r.name === '四川长虹电子控股集团有限公司'));
  assert.ok(editions.get(2021).some(r => r.name === '四川长虹电子控股集团有限公司'));
  for (const [year, before] of [[2020,2019],[2021,2020]]) {
    assert.equal(sameHistoryScope(year,before), false);
    assert.equal(sameHistoryScope(before,year), false);
    assert.ok(compareEdition(editions.get(year),editions.get(before)).every(r => r.delta === null));
  }
  for (const year of [2019,2020]) {
    assert.deepEqual(manifest.editions.filter(m => sameHistoryScope(year,m.edition)).map(m => m.edition),[year]);
    assert.ok(historicalNameMatches('新希望集团有限公司','新希望',year));
    assert.equal(historicalNameMatches('新希望集团有限公司','新希望控股集团',year),false);
  }
});

test('2022–2025 comparison remains same-identity and adjacent-edition only', () => {
  for (const year of [2022,2023,2024,2025]) {
    const rows = editions.get(year);
    const expected = new Map(editions.get(year-1).map(r => [identityKey(r.name,year-1),r.rank]));
    const changes = compareEdition(rows,editions.get(year-1));
    assert.equal(changes.length,100);
    assert.ok(changes.some(r => r.delta !== null));
    assert.deepEqual(changes.map(r => r.delta),rows.map(r => {
      if (r.name === '成都蛟龙港') return null; // Joint entry, not one year-over-year entity.
      const before = expected.get(identityKey(r.name,year));
      return before == null ? null : before - r.rank;
    }));
  }
  assert.equal(editionSummary(manifest.editions.find(m => m.edition===2025),100),'2025 年版 · 统计 2024 年 · 100 / 100 家');
});


test('2012 is an isolated reproduction with explicit inferred period and stable exact source values', () => {
  const meta = manifest.editions.find(m => m.edition === 2012);
  assert.equal(meta.fiscalYear, undefined);
  assert.equal(meta.estimatedFiscalYear, 2011);
  assert.equal(meta.hasCity, false);
  assert.equal(editionSummary(meta, 100), '2012 年版 · 发布于 2012-11-28 · 统计期据同期资料推定为 2011 年 · 100 / 100 家');
  assert.deepEqual(meta.sources, [
    { label: '同期发布报道', url: 'https://news.sina.com.cn/o/2012-11-29/035925686368.shtml' },
  ]);
  const recent = manifest.editions.find(m => m.edition === 2024);
  assert.deepEqual(recent.sources.map(s => s.url), ['https://sichuan.scol.com.cn/ggxw/202409/82616541.html']);
  const rows = editions.get(2012);
  assert.deepEqual([rows[0].revenueHundredYuan, rows[96].revenueHundredYuan, rows[99].revenueHundredYuan], [765536900, 13969500, 12440000]);
  assert.equal(rows.reduce((sum, r) => sum + r.revenueHundredYuan, 0), 12469006400);
  assert.ok(docs[2012].rows.every(r => !Object.hasOwn(r, 'city') && !Object.hasOwn(r, 'sourceCity')));
  const adjacentDummy = rows.map(r => ({ ...r, edition: 2011 }));
  assert.ok(compareEdition(rows, adjacentDummy).every(r => r.delta === null));
  assert.deepEqual(manifest.editions.filter(m => sameHistoryScope(2012, m.edition)).map(m => m.edition), [2012]);
});
