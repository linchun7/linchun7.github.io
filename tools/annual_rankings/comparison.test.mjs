import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {queryRows as chainRows} from "../chain_rank/model.mjs";
import {queryRows as marketRows} from "../supermarket_rank/model.mjs";
import {priorFor,changeFor,changeSort,historyFor,companyDisplayName,registrationView,entityKey,companyDetailNote} from "./comparison.mjs";
test("compare reporting years, even when editions are 2026 and 2024",()=>{
 const e={edition:2026,dataYear:2025},p={edition:2024,dataYear:2024};
 const now=[{rank:1,name:"甲（中国） "},{rank:2,name:"乙"},{rank:3,name:"改名公司"}],last=[{rank:2,name:"甲(中国)"},{rank:1,name:"乙"}];
 const prior=priorFor(e,[e,p],y=>y===2026?now:last);
 assert.deepEqual(now.map(r=>changeFor(r,prior).label),["↑ 1","↓ 1","-"]);
 assert.deepEqual(changeSort(now,prior,"asc").map(r=>r.rank),[2,1,3]);
 assert.deepEqual(changeSort(now,prior,"desc").map(r=>r.rank),[1,2,3]);
});
test("a missing year or an ambiguous match cannot produce a change",()=>{
 const e={edition:2026,dataYear:2025},p={edition:2024,dataYear:2024},now=[{rank:1,name:"甲"}];
 assert.equal(changeFor(now[0],priorFor(e,[e,{edition:2023,dataYear:2023}],()=>now)).label,"-");
 assert.equal(changeFor(now[0],priorFor(e,[e,p],y=>y===2026?now:[{rank:2,name:"甲"},{rank:3,name:"甲"}])).label,"-");
});

test("history follows the data years and never joins ambiguous names",()=>{
  const editions=[
    {edition:2023,dataYear:2023,publishedYear:2024},
    {edition:2026,dataYear:2025,publishedYear:2026},
    {edition:2024,dataYear:2024,publishedYear:2025},
    {edition:2022,dataYear:2022,publishedYear:2023}
  ];
  const current={name:"示例（中国）",rank:2};
  const documents={2026:[current],2024:[{name:"示例(中国)",rank:5}],2023:[{name:"不相干公司",rank:6}],2022:[{name:"示例(中国)",rank:7},{name:"示例（中国）",rank:8}]};
  const lookup=year=>documents[year];
  assert.deepEqual(historyFor(current,editions[1],editions,lookup).map(x=>[x.edition.dataYear,x.row.rank,x.current]),[[2025,2,true],[2024,5,false]]);
  const dup=documents[2022][1];
  assert.deepEqual(historyFor(dup,editions[3],editions,lookup).map(x=>x.row.rank),[8]);
});

test("display names hide only the verified compound-name explanation",()=>{
  const compound="成都蛟龙港(成都蛟龙投资有限责任公司、成都蛟龙经济开发有限公司)";
  assert.equal(companyDisplayName(compound,"sichuan"),"成都蛟龙港");
  assert.equal(companyDisplayName(compound.replace("、","，"),"sichuan"),"成都蛟龙港");
  assert.equal(companyDisplayName(compound,"chain"),compound);
  assert.equal(companyDisplayName("沃尔玛（中国）投资有限公司","sichuan"),"沃尔玛（中国）投资有限公司");
});

test("registration carry-forward uses adjacent same-name records only, without touching originals",()=>{
  const now={edition:2026,publishedYear:2026,dataYear:2025,columns:[]};
  const prev={edition:2025,publishedYear:2025,dataYear:2024,columns:["city","sector"]};
  const old={edition:2024,publishedYear:2024,dataYear:2023,columns:["city"]};
  const a=[{name:"已知企业",rank:1},{name:"只有更老记录",rank:2},{name:"歧义企业",rank:3}];
  const docs={2026:a,2025:[{name:"已知企业",city:"成都市",rank:2},{name:"歧义企业",city:"自贡市",rank:3},{name:"歧义企业",city:"德阳市",rank:4}],2024:[{name:"只有更老记录",city:"达州市",rank:1}]};
  const find=y=>docs[y];
  const view=registrationView(now,[now,prev,old],find);
  assert.deepEqual(view.columns,["city"]);
  assert.equal(view.historicalYear,2025);
  assert.deepEqual(view.rows.map(r=>r.city),["成都市",null,null]);
  assert.equal(a[0].city,undefined);
  assert.deepEqual(registrationView(prev,[now,prev,old],find).columns,["city"]);
});

test("verified aliases join histories without joining unrelated group companies",()=>{
  const e={edition:2026,dataYear:2025}, p={edition:2024,dataYear:2024};
  const n={name:"福建万辰食品集团股份有限公司",rank:4};
  const before={name:"福建万辰生物科技集团股份有限公司",rank:23};
  const lookup=y=>y===2026?[n]:[before];
  assert.equal(changeFor(n,priorFor(e,[e,p],lookup,"chain")).label,"↑ 19");
  assert.deepEqual(historyFor(n,e,[e,p],lookup,"chain").map(x=>x.row.rank),[4,23]);
  assert.equal(changeFor(n,priorFor(e,[e,p],lookup,"supermarket")).delta,null);
  assert.notEqual(entityKey("成都蛟龙投资有限责任公司","sichuan"),entityKey("成都蛟龙港","sichuan"));
  assert.notEqual(entityKey("重庆商社（集团）有限公司","chain"),entityKey("重庆重百科技集团股份有限公司","chain"));
});

const retailData=(slug,year)=>JSON.parse(readFileSync(new URL(`../${slug}/data/${year}.json`,import.meta.url))).rows;
test("published Wushang editions reconnect only the same chain entity",()=>{
  const before=retailData("chain_rank",2020),after=retailData("chain_rank",2021);
  const newName="武商集团股份有限公司",oldName="武汉武商集团股份有限公司";
  assert.deepEqual(chainRows(after,oldName,"rank","asc").map(r=>[r.name,r.rank]),[[newName,16]]);
  assert.deepEqual(chainRows(before,newName,"rank","asc").map(r=>[r.name,r.rank]),[[oldName,19]]);
  assert.equal(marketRows(retailData("supermarket_rank",2026),oldName,"rank","asc").length,0);
  const prev={dataYear:2020,edition:2020},now={dataYear:2021,edition:2021};
  assert.equal(changeFor(after.find(r=>r.name===newName),priorFor(now,[prev,now],y=>y===2021?after:before,"chain")).delta,3);
});
test("the Hema note describes the original 2026 published totals, not other rows or years",()=>{
  for(const kind of ["chain","supermarket"]){
    const rows=retailData(kind+"_rank",2026);
    const hema=rows.find(r=>r.name==="盒马(中国)有限公司");
    assert.deepEqual([rows.length,hema.rank,hema.stores,hema.salesWan],[100,2,970,10700000]);
    assert.equal(companyDetailNote(hema,{edition:2026},kind),"970 家含盒马鲜生和超盒算 NB；盒马鲜生超过 490 家。");
    assert.equal(companyDetailNote(hema,{edition:2024},kind),null);
    assert.equal(companyDetailNote(rows[0],{edition:2026},kind),null);
  }
});
