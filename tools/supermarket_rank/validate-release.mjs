import {readFileSync} from "node:fs";
import {validateIndex,validateRows} from "./model.mjs";
const read = file => JSON.parse(readFileSync(new URL(file,import.meta.url),"utf8"));
const editions = validateIndex(read("data/index.json"));
const baseline = new Map([[2026,[88547512,21027]],[2024,[90020310,25224]],[2023,[86800739,23806]],[2022,[93688697,28413]],[2021,[90763785,28502]],[2020,[96798574,30536]]]);
let n=0;
for(const edition of editions){
  const rows=validateRows(read(edition.file),edition);
  n+=rows.length;
  const checked=baseline.get(edition.edition);
  if(!checked)continue;
  const totals=rows.reduce(([sales,stores],r)=>[sales+r.salesWan,stores+r.stores],[0,0]);
  if(totals.some((v,i)=>v!==checked[i]))throw new Error("Historical edition totals diverged: "+edition.edition);
  if(edition.edition===2026 && !rows.some(r=>r.rank===2 && r.name.includes("盒马") && r.stores===970))throw new Error("Hema store-scope regression");
  if(edition.edition===2023 && !rows.some(r=>r.rank===82 && r.name==="北京优品酷卖科技有限公司" && r.stores===386))throw new Error("Hitgoo tied-rank regression");
  baseline.delete(edition.edition);
}
if(baseline.size)throw new Error("Expected historical edition missing");

console.log(`Release datasets: ${editions.length} editions, ${n} verified-schema rows`);
