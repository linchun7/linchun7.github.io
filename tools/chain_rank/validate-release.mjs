import {readFileSync} from "node:fs";
import {validateIndex,validateRows} from "./model.mjs";
const read = file => JSON.parse(readFileSync(new URL(file,import.meta.url),"utf8"));
const editions = validateIndex(read("data/index.json"));
const baseline = new Map([[2026,[207299408,289716]],[2024,[213135101,257237]],[2023,[203112736,226630]],[2022,[194184939,209212]],[2021,[228662215,189610]]]);
let n=0;
for(const edition of editions){
  const rows=validateRows(read(edition.file),edition);
  n+=rows.length;
  const checked=baseline.get(edition.edition);
  if(!checked)continue;
  const totals=rows.reduce(([sales,stores],r)=>[sales+r.salesWan,stores+r.stores],[0,0]);
  if(totals.some((v,i)=>v!==checked[i]))throw new Error("Historical edition totals diverged: "+edition.edition);
  if(edition.edition===2026 && !rows.some(r=>r.rank===2 && r.name.includes("盒马") && r.stores===970))throw new Error("Hema store-scope regression");
  baseline.delete(edition.edition);
}
if(baseline.size)throw new Error("Expected historical edition missing");

console.log(`Release datasets: ${editions.length} editions, ${n} verified-schema rows`);
