import {readFileSync} from "node:fs";
import assert from "node:assert/strict";
import {test} from "node:test";
import {validateIndex,validateRows,queryRows} from "./model.mjs";
import {priorFor,changeFor,historyFor,companyDisplayName,sourceNote} from "../annual_rankings/comparison.mjs";
const json=file=>JSON.parse(readFileSync(new URL(file,import.meta.url),"utf8"));
const index=json("data/index.json");
const editions=validateIndex(index), latest=editions[0], latestRows=validateRows(json(latest.file),latest);
const expected = new Map([
  [2026,[25589465,400670,171799435,["city"]]], [2025,[24137998,394489,173573594,["city","sector"]]],
  [2024,[28308461,376045,189140955,["city","sector"]]], [2023,[27866414,354652,173499329,["city","sector"]]],
  [2022,[25265247,297810,142006471,["city"]]], [2021,[21807950,208064,115330826,["city","sector"]]]
]);
test("publishes six complete editions; totals, first and last rows, and available columns match verified baselines",()=>{
  assert.deepEqual(editions.map(e=>e.edition),[...expected.keys()]);
  for(const e of editions){
    const rows=validateRows(json(e.file),e), [top,bottom,total,columns]=expected.get(e.edition);
    assert.deepEqual(e.columns,columns);
    assert.equal(rows.find(r=>r.rank===1).revenueWan,top);
    assert.equal(rows.find(r=>r.rank===100).revenueWan,bottom);
    assert.equal(rows.reduce((sum,r)=>sum+r.revenueWan,0),total);
    assert.ok(rows.every((r,i)=>!i||r.revenueWan<=rows[i-1].revenueWan));
  }
});
test("search, raw-number sorting, and unavailable fields",()=>{
  assert.equal(queryRows(latestRows,"通威","rank","asc",latest.columns)[0].rank,1);
  assert.equal(queryRows(latestRows,"","revenueWan","asc",latest.columns)[0].rank,100);
  assert.equal(queryRows(latestRows,"不存在","rank","asc",latest.columns).length,0);
  const e=editions[1], rows=validateRows(json(e.file),e);
  assert.equal(queryRows(rows,"成都市","rank","asc",e.columns)[0].rank,1);
  assert.equal(queryRows(rows,"电气机械","rank","asc",e.columns)[0].rank,1);
  const e23=editions[3];
  assert.equal(queryRows(validateRows(json(e23.file),e23),"四川宏达（集团）","rank","asc",e23.columns)[0].rank,100);
});
test("rejects partial editions, wrong data year, malformed source, and unexpected fields",()=>{
  for(const x of [{...latest,dataYear:2026},{...latest,source:"https://www.sctyzx.gov.cn.evil.example/"},{...latest,file:"data/2025.json"}])
    assert.throws(()=>validateIndex({version:1,editions:[x]}));
  const doc=json(latest.file);
  assert.throws(()=>validateRows({...doc,rows:doc.rows.slice(1)},latest));
  assert.throws(()=>validateRows({...doc,rows:[{...doc.rows[0],sector:"unsupported"},...doc.rows.slice(1)]},latest));
  assert.throws(()=>validateRows({...doc,rows:[{...doc.rows[0],revenueWan:"25589465"},...doc.rows.slice(1)]},latest));
});

test("supports verified city filter with no borrowed values or changed rank",()=>{
  assert.equal(latestRows.length,100);
  assert.equal(latestRows.find(r=>r.rank===20).city,"宜宾市");
  assert.equal(latestRows.find(r=>r.rank===25).city,"绵阳市");
  assert.equal(latestRows.find(r=>r.rank===92).city,"攀枝花市");
  assert.ok(queryRows(latestRows,"宜宾市","rank","asc",latest.columns).some(r=>r.rank===20));
  const html=readFileSync(new URL("index.html",import.meta.url),"utf8");
  const snapshot=JSON.parse(html.match(/<script type="application\/json" id="rankingData">(.*?)<\/script>/s)[1]);
  assert.deepEqual(snapshot.index,index);
  assert.deepEqual(snapshot.documents["2026"],json(latest.file));
  assert.equal([...html.matchAll(/<td data-col="city">/g)].length,100);
});

test("reading notes match the static page and identify 2026 registration provenance",()=>{
  const note="按原榜营业收入排序。名次变化仅比较相邻两版的同一上榜主体。";
  for(const e of editions){
    assert.equal(sourceNote(e,"sichuan"),note+(e.edition===2026?"2026 年版注册地来自同期分榜和公开资料，不是原综合榜字段。":""));
  }
  const html=readFileSync(new URL("index.html",import.meta.url),"utf8");
  assert.ok(html.includes('<p id="datasetNotes">说明：'+sourceNote(latest,"sichuan")+'</p>'));
});

test("continues verified names and joint entries, but does not connect distinct New Hope applicants",()=>{
  const get=year=>editions.find(e=>e.edition===year);
  const lookup=year=>json(get(year).file).rows;
  const e23=get(2023), e25=get(2025), e26=get(2026);
  const xgimi=lookup(2023).find(r=>r.name==="极米科技股份有限公司");
  const groupChild=lookup(2025).find(r=>r.name==="新希望六和股份有限公司");
  const joint=lookup(2026).find(r=>r.name.startsWith("成都蛟龙港("));
  assert.equal(changeFor(xgimi,priorFor(e23,editions,lookup,"sichuan")).delta,-8);
  assert.equal(changeFor(groupChild,priorFor(e25,editions,lookup,"sichuan")).delta,null);
  assert.deepEqual(historyFor(groupChild,e25,editions,lookup,"sichuan").map(x=>x.edition.edition),[2026,2025]);
  assert.equal(companyDisplayName(joint.name,"sichuan"),"成都蛟龙港");
  assert.equal(changeFor(joint,priorFor(e26,editions,lookup,"sichuan")).delta,2);
});
