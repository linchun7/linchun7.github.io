import {readFileSync} from "node:fs";
import assert from "node:assert/strict";
import {test} from "node:test";
import {validateIndex,validateRows,queryRows} from "./model.mjs";
const json=file=>JSON.parse(readFileSync(new URL(file,import.meta.url),"utf8"));
const index=json("data/index.json");
const editions=validateIndex(index), latest=editions[0], latestRows=validateRows(json(latest.file),latest);
const expected = new Map([
  [2026,[25589465,400670,171799435,[]]], [2025,[24137998,394489,173573594,["city","sector"]]],
  [2024,[28308461,376045,189140955,["city","sector"]]], [2023,[27866414,354652,173499329,["city","sector"]]],
  [2022,[25265247,297810,142006471,["city"]]], [2021,[21807950,208064,115330826,["city","sector"]]]
]);
test("publishes six complete editions; totals, first and last rows, and available columns match verified baselines",()=>{
  assert.deepEqual(editions.map(e=>e.edition),[...expected.keys(),2020,2019]);
  for(const e of editions.filter(e=>!e.rankOnly)){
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
test("rejects partial editions, wrong data year, malformed source, and inferred city",()=>{
  for(const x of [{...latest,dataYear:2026},{...latest,source:"https://www.sctyzx.gov.cn.evil.example/"},{...latest,file:"data/2025.json"}])
    assert.throws(()=>validateIndex({version:1,editions:[x]}));
  const doc=json(latest.file);
  assert.throws(()=>validateRows({...doc,rows:doc.rows.slice(1)},latest));
  assert.throws(()=>validateRows({...doc,rows:[{...doc.rows[0],city:"成都市"},...doc.rows.slice(1)]},latest));
  assert.throws(()=>validateRows({...doc,rows:[{...doc.rows[0],revenueWan:"25589465"},...doc.rows.slice(1)]},latest));
});

test("early rankings contain all rows but may not invent revenues",()=>{
  const historic=editions.filter(e=>e.rankOnly);
  assert.deepEqual(historic.map(e=>e.edition),[2020,2019]);
  for(const e of historic){
    const doc=json(e.file),rows=validateRows(doc,e);
    assert.equal(rows.length,100);
    assert.equal(rows[0].name,"新希望集团有限公司");
    assert.ok(rows.every((row,i)=>row.rank===i+1&&row.revenueWan===null));
    assert.throws(()=>validateRows({...doc,rows:[{...rows[0],revenueWan:1},...rows.slice(1)]},e));
    if(e.edition===2020)assert.equal(rows.filter(r=>r.city==="成都市").length,47);
  }
});
