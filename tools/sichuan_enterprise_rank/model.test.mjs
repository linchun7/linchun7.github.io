import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {cityAllLabel, compareEdition, formatRevenue, identityKey, publishedRenameFor, key, query, sameHistoryScope, unpackEditions, validateEdition} from './model.mjs';
const read = async n => JSON.parse(await readFile(new URL(n,import.meta.url),'utf8'));
const meta = await read('./data/index.json');
const datasets = new Map();
const totals = [24089614200,23778601800,27923791800,31561432773,36391910400,33748855648,34347062920];
const cutoffs = [34620000,39542000,53563400,54188369,56513700,75921700,82397631];
test('seven published editions have exact source totals, dates and stable ranks', async ()=>{
  assert.deepEqual(meta.editions.map(m=>m.edition), [2019,2020,2021,2022,2023,2024,2025]);
  assert.equal(meta.latest,2025);
  for(const [i,m] of meta.editions.entries()){
    const record = await read('./data/'+m.edition+'.json');
    assert.equal(record.edition,m.edition);
    if(m.edition===2019)assert.equal(m.fiscalYear,undefined); else assert.equal(m.fiscalYear,m.edition-1);
    assert.equal(m.count,100);
    assert.equal(m.hasCity,m.edition>=2021);
    if (m.hasCity) {
      assert.equal(cityAllLabel(m),'全部注册地');
      assert.equal(record.rows.filter(r=>r.city).length,m.cityCoverage);
    } else {
      assert.ok(record.rows.every(r=>!Object.hasOwn(r,'city') && !Object.hasOwn(r,'sourceCity')));
    }
    if(m.edition>=2024)assert.ok(record.rows.every(r=>typeof r.sourceCity==='string' && r.sourceCity));
    assert.ok(m.sources.length && m.sources.every(s=>s.url.startsWith('https://')));
    const rows=validateEdition(record.rows,m);
    datasets.set(m.edition,rows);
    assert.equal(rows.reduce((sum,row)=>sum+row.revenueHundredYuan,0),totals[i]);
    assert.equal(rows.at(-1).revenueHundredYuan,cutoffs[i]);
  }
  assert.equal(datasets.get(2025)[82].revenueHundredYuan,104626320);
  assert.equal(datasets.get(2025)[98].revenueHundredYuan,83299561);
});
test('exact decimal and representation data, conservative yearly links', ()=>{
  assert.equal(formatRevenue(83299561),'832,995.61');
  assert.equal(formatRevenue(104626320),'1,046,263.20');
  assert.equal(formatRevenue(56513700),'565,137.00');
  assert.equal(formatRevenue(100101),'1,001.01');
  assert.notEqual(key('新希望控股集团有限公司'),key('新希望六和股份有限公司'));
  assert.equal(key('益海（广汉）粮油饲料有限公司'),key('益海 ( 广汉 ) 粮油饲料有限公司'));
  const compared=compareEdition(datasets.get(2023),datasets.get(2022));
  assert.equal(compared.find(r=>r.name==='通威集团有限公司').delta,3);
  assert.ok(compareEdition(datasets.get(2021),null).every(r=>r.delta===null));
  assert.ok(compareEdition(datasets.get(2024),datasets.get(2023)).every(r=>r.name!=='蜀道投资集团有限责任公司'));
});
test('filter, stable ranks and unknown deltas last in either direction', ()=>{
  const rows=compareEdition(datasets.get(2025),datasets.get(2024));
  const search=query(rows,{search:'成都', city:'成都'});
  assert.ok(search.length>0 && search.every(r=>r.name.includes('成都') && r.city==='成都'));
  const actual=query(rows,{field:'revenue',direction:'desc'});
  assert.equal(actual[0].rank,1);
  assert.equal(actual.at(-1).rank,100);
  for(const direction of ['asc','desc']){
    const sorted=query(rows,{field:'delta',direction});
    assert.equal(sorted.at(-1).delta,null);
    assert.equal(new Set(sorted.map(r=>r.rank)).size,100);
  }
});

test('embedded editions preserve source precision and only connect evidenced identity', ()=>{
  const data=Object.fromEntries(meta.editions.map(m=>[m.edition,datasets.get(m.edition).map(r=>m.hasCity?[r.name,r.revenueHundredYuan,r.city]:[r.name,r.revenueHundredYuan])]));
  const rows=unpackEditions(data,meta);
  const result=compareEdition(rows.get(2025),rows.get(2024));
  assert.equal(query(result,{search:'成都世纪贸易'})[0].name,'成都京东世纪贸易有限公司');
  assert.equal(query(result,{search:'成都世纪贸易'})[0].delta,0);
  assert.equal(query(rows.get(2024),{search:'京东世纪'})[0].name,'成都世纪贸易有限公司');
  assert.equal(identityKey('成都世纪贸易有限公司',2026),'成都世纪贸易有限公司');
  assert.equal(result.find(r=>r.name==='四川能源发展集团有限责任公司').delta,null);
  assert.equal(result.find(r=>r.name==='新希望六和股份有限公司').delta,null);
  assert.notEqual(identityKey('中国东方电气集团有限公司',2021),identityKey('东方电气股份有限公司',2022));
  assert.deepEqual(rows.get(2025).map(r=>r.revenueHundredYuan),datasets.get(2025).map(r=>r.revenueHundredYuan));
});

test('documented history names resolve both ways and missing editions are not bridged for rank change', ()=>{
  const data=Object.fromEntries(meta.editions.map(m=>[m.edition,datasets.get(m.edition).map(r=>m.hasCity?[r.name,r.revenueHundredYuan,r.city]:[r.name,r.revenueHundredYuan])]));
  const rows=unpackEditions(data,meta), latest=compareEdition(rows.get(2025),rows.get(2024));
  assert.equal(query(latest,{search:'四川新派餐饮管理有限公司'})[0].delta,-2);
  assert.equal(query(rows.get(2021),{search:'四川新派餐饮管理集团有限公司'})[0].name,'四川新派餐饮管理有限公司');
  assert.equal(query(rows.get(2022),{search:'四川省交通建设集团有限责任公司'})[0].rank,38);
  assert.equal(query(compareEdition(rows.get(2024),rows.get(2023)),{search:'四川省交通建设集团股份有限公司'})[0].delta,null);
  assert.equal(query(compareEdition(rows.get(2022),rows.get(2021)),{search:'四川邦泰投资有限责任公司'})[0].delta,18);
  assert.equal(query(rows.get(2021),{search:'成都城建投资管理集团有限责任公司'})[0].rank,47);
  assert.equal(query(rows.get(2021),{search:'国机重型装备集团股份有限公司'})[0].rank,75);
  assert.equal(latest.find(r=>r.rank===52).delta,null);
});


test('each supplemented registration is traceable to the same ranked row', async () => {
  const evidence = await read('./data/registration-evidence.json');
  for (const m of meta.editions.filter(entry => entry.cityKind === 'registeredSupplement')) {
    const rows = (await read('./data/' + m.edition + '.json')).rows;
    const entries = evidence[m.edition];
    assert.equal(entries.length, m.cityCoverage);
    assert.deepEqual(entries.map(entry => [entry.rank, entry.name, entry.city]), rows.filter(row => row.city).map(row => [row.rank, row.name, row.city]));
    assert.ok(entries.every(entry => entry.source.startsWith('https://')));
  }
});

test('registered city takes precedence over the source locality', async ()=>{
  const row=(await read('./data/2024.json')).rows[95];
  assert.equal(row.name,'四川发展龙蟒股份有限公司');
  assert.equal(row.sourceCity,'德阳');
  assert.equal(row.city,'成都');
});

test('public entry omits registration verification progress in all editions', async ()=>{
  const readText = path => readFile(new URL(path, import.meta.url), 'utf8');
  const html = await readText('./index.html');
  const script = await readText('./query.mjs');
  assert.doesNotMatch(html + script, /注册地已核|registrationScope|cityCoverage/);
  assert.match(html, /未确认的以「—」显示/);
  assert.match(html, /“较上年”由本站计算/);
  const embedded = JSON.parse(html.match(/<script type="application\/json" id="rankManifest">([^<]+)<\/script>/)[1]);
  assert.equal(embedded.manifest.editions.length, 7);
  assert.ok(!Object.hasOwn(embedded.documents, '2012'));
  assert.deepEqual(embedded.approved2021, await read('./data/2021-comparisons.json'));
  for (const edition of embedded.manifest.editions) {
    assert.equal(embedded.documents[edition.edition].length, 100);
    if(edition.edition===2019)assert.equal(edition.fiscalYear,undefined); else assert.equal(edition.fiscalYear, edition.edition - 1);
    assert.ok(!Object.hasOwn(edition, 'cityCoverage'));
  }
});

test('keeps 2020 in its own history scope and preserves 2021 and later rank changes', ()=>{
  const archived=datasets.get(2020).map(r=>({...r,edition:2020}));
  const next=datasets.get(2021).map(r=>({...r,edition:2021}));
  const later=datasets.get(2022).map(r=>({...r,edition:2022}));
  assert.deepEqual([archived[0].name,archived[0].revenueHundredYuan,archived.at(-1).name,archived.at(-1).revenueHundredYuan],
    ['新希望集团有限公司',1618870600,'四川省高宇集团有限公司',39542000]);
  assert.equal(compareEdition(next,archived).every(r=>r.delta===null),true);
  assert.equal(compareEdition(archived,undefined).every(r=>r.delta===null),true);
  assert.ok(compareEdition(later,next).some(r=>r.delta!==null));
  assert.deepEqual(meta.editions.filter(m=>sameHistoryScope(2020,m.edition)).map(m=>m.edition),[2020]);
  assert.deepEqual(meta.editions.filter(m=>sameHistoryScope(2021,m.edition)).map(m=>m.edition),[2021,2022,2023,2024,2025]);
});

test('Daduhe has a narrow registered rename in search and detail metadata without joining archive histories', async ()=>{
  const former='国电大渡河流域水电开发有限公司', current='国能大渡河流域水电开发有限公司';
  const rowsFor=async edition=>(await read('./data/'+edition+'.json')).rows.map(row=>({...row,edition}));
  for (const [edition, search, rank, name] of [[2019,current,61,former],[2020,current,59,former],[2021,former,69,current]]) {
    const hits=query(await rowsFor(edition),{search});
    assert.deepEqual(hits.map(row=>[row.rank,row.name]), [[rank,name]]);
    assert.deepEqual(publishedRenameFor(name,edition),{former,current,source:'https://scb.nea.gov.cn/xxgk/xzxk/202310/t20231009_134856.html'});
  }
  assert.equal(publishedRenameFor(current,2022),null);
  assert.equal(publishedRenameFor('国能大渡河瀑布沟发电有限公司',2021),null);
  assert.equal(sameHistoryScope(2021,2020),false);
  const page=await readFile(new URL('./query.mjs',import.meta.url),'utf8');
  assert.match(page,/publishedRenameFor\(row\.name,loadedYear\)/);
});
