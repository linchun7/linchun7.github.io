import {priorFor,changeFor,historyFor} from "../annual_rankings/comparison.mjs";
import {readFileSync} from "node:fs";
import assert from "node:assert/strict";
import {test} from "node:test";
import {validateIndex,validateRows,queryRows} from "./model.mjs";
const edition={edition:2026,dataYear:2025,publishedYear:2026,source:"https://www.ccfa.org.cn/portal/cn/xiangxi.jsp?id=447216",notes:"",file:"data/2026.json"};
const example={edition:2026,rows:Array.from({length:100},(_,i)=>({rank:i+1,name:i===0?"测试（中国）":"样例 "+i,salesWan:i===0?null:i*10000,stores:100-i}))};
test("an edition defines its own verified years and source",()=>{
  const e={...edition,edition:2024,dataYear:2024,publishedYear:2025,file:"data/2024.json"};
  assert.deepEqual(validateIndex({version:1,editions:[e,edition]}).map(x=>x.edition),[2026,2024]);
  for(const editions of [[edition,edition],[{...edition,file:"../bad.json"}],[{...edition,source:"https://example.org/"}],[{...edition,dataYear:2030}]])assert.throws(()=>validateIndex({version:1,editions}));
});
test("partial, duplicate, wrong edition and string metrics are rejected",()=>{
  assert.equal(validateRows(example,edition).length,100);
  for(const doc of [{...example,edition:2024},{...example,rows:example.rows.slice(1)},{...example,rows:[example.rows[1],...example.rows.slice(1)]},{...example,rows:[{...example.rows[0],stores:"100"},...example.rows.slice(1)]}])assert.throws(()=>validateRows(doc,edition));
});
test("query normalizes punctuation; missing values always last; sort retains official ranks",()=>{
  assert.equal(queryRows(example.rows,"(中国)","rank","asc")[0].rank,1);
  assert.equal(queryRows(example.rows,"","sales","desc")[0].rank,100);
  assert.equal(queryRows(example.rows,"","sales","asc").at(-1).rank,1);
  assert.equal(queryRows(example.rows,"","stores","desc")[0].rank,1);
  assert.equal(queryRows(example.rows,"不存在","rank","asc").length,0);
});
test("2016 archive preserves the printed tie and rejects undocumented duplicate ranks",()=>{
  const read=p=>JSON.parse(readFileSync(new URL(p,import.meta.url),"utf8"));
  const official=validateIndex(read("data/index.json")).find(e=>e.edition===2016);
  assert.deepEqual(official.tiedRanks,[74]);
  const doc=read(official.file),rows=validateRows(doc,official);
  assert.equal(rows.filter(r=>r.rank===74).length,2);
  assert.equal(rows.some(r=>r.rank===75),false);
  assert.deepEqual(rows.reduce((a,r)=>[a[0]+r.salesWan,a[1]+r.stores],[0,0]),[211397464,114224]);
  assert.throws(()=>validateRows(doc,{...official,tiedRanks:[]}));
});

test("2018 ranks and corrected official totals",()=>{
  const read=p=>JSON.parse(readFileSync(new URL(p,import.meta.url),"utf8"));
  const issue=validateIndex(read("data/index.json")).find(e=>e.edition===2018);
  const rows=validateRows(read(issue.file),issue);
  assert.equal(rows[23].salesWan,2592670);
  assert.equal(rows[58].stores,3880);
  assert.deepEqual(rows.reduce((a,r)=>[a[0]+r.salesWan,a[1]+r.stores],[0,0]),[239282709,138325]);
});

test("verified legal renames preserve 2019–2020 ranks, search and history",()=>{
  const read=file=>JSON.parse(readFileSync(new URL(file,import.meta.url),"utf8"));
  const editions=read("data/index.json").editions;
  const lookup=id=>read(`data/${id}.json`).rows;
  const current=editions.find(e=>e.edition===2020);
  const prior=priorFor(current,editions,lookup,"chain");
  for(const [oldName,newName,oldRank,newRank] of [["天虹商场股份有限公司","天虹数科商业股份有限公司",24,18],["深圳百果园实业发展有限公司","深圳百果园实业(集团)股份有限公司",50,44]]){
    const oldRows=lookup(2019),currentRows=lookup(2020);
    assert.deepEqual(queryRows(oldRows,newName,"rank","asc").map(r=>[r.name,r.rank]),[[oldName,oldRank]]);
    assert.deepEqual(queryRows(currentRows,oldName,"rank","asc").map(r=>[r.name,r.rank]),[[newName,newRank]]);
    const row=currentRows.find(r=>r.name===newName);
    const change=changeFor(row,prior);
    assert.equal(change.delta,oldRank-newRank);
    assert.equal(change.before.name,oldName);
    assert.ok(historyFor(row,current,editions,lookup,"chain").some(h=>h.edition.edition===2019&&h.row.name===oldName));
  }
  assert.deepEqual(queryRows(lookup(2020),"康成投资(中国)有限公司","rank","asc"),[]);
  assert.equal(changeFor(lookup(2020).find(r=>r.name==="高鑫零售有限公司"),prior).before?.name,"高鑫零售有限公司");
});
