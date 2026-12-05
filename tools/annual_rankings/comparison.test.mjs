import {test} from "node:test";
import assert from "node:assert/strict";
import {priorFor,changeFor,changeSort} from "./comparison.mjs";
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
