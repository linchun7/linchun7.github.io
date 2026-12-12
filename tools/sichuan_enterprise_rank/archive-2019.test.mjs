import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {compareEdition, compile2020Comparisons, compile2021Comparisons, editionSummary, historicalNameMatches, identityKey, sameHistoryScope, unpackEditions} from './model.mjs';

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

test('2019 and 2020 archives stay independent without an explicit display-only exception', () => {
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


test('2012 stays out of the public editions and 2024 keeps its publisher news source', () => {
  assert.equal(editions.has(2012), false);
  assert.ok(!manifest.editions.some(m => m.edition === 2012));
  const recent = manifest.editions.find(m => m.edition === 2024);
  assert.deepEqual(recent.sources.map(s => s.url), ['https://sichuan.scol.com.cn/ggxw/202409/82616541.html']);
});

test('2021 changes are limited to approved exact one-to-one pairs; archive scope stays independent', async () => {
  const pairs = await read('2021-comparisons');
  const before = editions.get(2020), current = editions.get(2021);
  const compiled = compile2021Comparisons(pairs, before, current);
  assert.equal(compiled.size, 69);
  const rows = compareEdition(current, before, compiled);
  assert.equal(rows.length, 100);
  for (const [a, , b] of pairs) assert.equal(rows[b-1].delta, a-b);
  assert.equal(rows[2].delta, -1, '四川长虹');
  assert.equal(rows[3].delta, 0, '五粮液保持名次');
  assert.equal(rows[59].delta, 15, '四川邦泰既有同主体证据');
  assert.equal(rows[82].delta, -2, '泸天化仅原榜括号不同');
  assert.equal(rows[87].delta, -10, '中国通信服务四川主体');
  for (const name of ['新希望控股集团有限公司','蜀道投资集团有限责任公司','四川九洲投资控股集团有限公司','成都蛟龙港']) {
    assert.equal(rows.find(r => r.name === name).delta, null, name);
  }
  assert.ok(compareEdition(before, editions.get(2019), compiled).every(r => r.delta === null));
  assert.deepEqual(compareEdition(editions.get(2022),current,compiled), compareEdition(editions.get(2022),current));
  assert.throws(() => compile2021Comparisons([...pairs,pairs[0]],before,current), /duplicate/);
  const [[a,name,b,target], next] = pairs;
  assert.throws(() => compile2021Comparisons([[a,name,b,target],[a,name,next[2],next[3]]],before,current), /duplicate/);
  assert.throws(() => compile2021Comparisons([[a,name,b,target],[next[0],next[1],b,target]],before,current), /duplicate/);
  assert.throws(() => compile2021Comparisons([[a,name+' ',b,target]],before,current), /Invalid/);
  assert.throws(() => compile2021Comparisons([[String(a),name,b,target]],before,current), /Invalid/);
  assert.throws(() => compile2021Comparisons(pairs,editions.get(2019),current), /inputs/);
});

test('2020 uses only the 74 approved exact pairs and one verified joint applicant bridge', async () => {
  const pairs = await read('2020-comparisons');
  const prior = editions.get(2019), current = editions.get(2020), next = editions.get(2021);
  const changes = compile2020Comparisons(pairs, prior, current);
  const historical = compareEdition(current, prior, undefined, changes);
  assert.deepEqual([historical.filter(r => r.delta > 0).length, historical.filter(r => r.delta < 0).length,
    historical.filter(r => r.delta === 0).length, historical.filter(r => r.delta === null).length], [58,11,5,26]);
  assert.equal(historical.find(r => r.name === '成都蛟龙港').delta, 2);
  assert.equal(historical.find(r => r.rank === 75).delta, 22);
  assert.equal(changes.has(19),false);
  assert.equal(sameHistoryScope(2020,2019),false);
  assert.equal(sameHistoryScope(2020,2021),false);
  assert.ok(compareEdition(prior, undefined, undefined, changes).every(r => r.delta === null));
  assert.throws(() => compile2020Comparisons([...pairs,pairs[0]],prior,current), /duplicate/);
  assert.throws(() => compile2020Comparisons([[36,'成都蛟龙港',33,current[32].name]],prior,current), /Invalid/);
  assert.throws(() => compile2020Comparisons([[35,prior[34].name,34,'成都蛟龙港']],prior,current), /Invalid/);
  assert.throws(() => compile2020Comparisons(pairs,current,next), /inputs/);
  const existing = compile2021Comparisons(await read('2021-comparisons'),current,next);
  assert.equal(existing.size,69);
  const nextRows = compareEdition(next,current,existing,changes);
  assert.equal(nextRows.filter(r => r.delta === null).length,31);
  assert.equal(nextRows.find(r => r.name === '成都蛟龙港').delta,null);
});
