import {test} from "node:test";
import assert from "node:assert/strict";
import {priorFor,changeFor,changeSort,historyFor} from "./comparison.mjs";
test("compare reporting years, even when editions are 2026 and 2024",()=>{
 const e={edition:2026,dataYear:2025},p={edition:2024,dataYear:2024};
 const now=[{rank:1,name:"甲（中国） "},{rank:2,name:"乙"},{rank:3,name:"改名公司"}],last=[{rank:2,name:"甲(中国)"},{rank:1,name:"乙"}];
 const prior=priorFor(e,[e,p],y=>y===2026?now:last);
 assert.deepEqual(now.map(r=>changeFor(r,prior).label),["↑ 1","↓ 1","未匹配"]);
 assert.deepEqual(changeSort(now,prior,"asc").map(r=>r.rank),[2,1,3]);
 assert.deepEqual(changeSort(now,prior,"desc").map(r=>r.rank),[1,2,3]);
});
test("a missing year or an ambiguous match cannot produce a change",()=>{
 const e={edition:2026,dataYear:2025},p={edition:2024,dataYear:2024},now=[{rank:1,name:"甲"}];
 assert.equal(changeFor(now[0],priorFor(e,[e,{edition:2023,dataYear:2023}],()=>now)).label,"—");
 assert.equal(changeFor(now[0],priorFor(e,[e,p],y=>y===2026?now:[{rank:2,name:"甲"},{rank:3,name:"甲"}])).label,"未匹配");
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
