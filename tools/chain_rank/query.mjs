import {validateIndex, validateRows, queryRows} from "./model.mjs?v=1";
const el = id => document.getElementById(id);
const sel=el("editions"), search=el("companySearch"), table=el("resultTable"), body=el("resultRows"), status=el("resultStatus"), source=el("datasetSource");
const buttons=[...table.querySelectorAll("button[data-sort]")], memory=new Map();
let rows=[], active=null, sort="rank", direction="asc", generation=0;
const integers = new Intl.NumberFormat("zh-CN");
const sales = new Intl.NumberFormat("zh-CN",{minimumFractionDigits:2,maximumFractionDigits:4});
const amount = (value,fmt,div=1)=>value===null?"—":fmt.format(value/div);
async function json(file) { const r=await fetch(file); if(!r.ok) throw new Error("load failed"); return r.json(); }
function render() {
  if (!active) return;
  const matched=queryRows(rows,search.value,sort,direction);
  status.textContent=`${active.edition} 版 · 统计 ${active.dataYear} 年 · ${matched.length} / ${rows.length} 家`;
  for(const b of buttons) b.closest("th").setAttribute("aria-sort",b.dataset.sort===sort?(direction==="asc"?"ascending":"descending"):"none");
  body.replaceChildren(...matched.map(r=>{
    const tr=document.createElement("tr");
    for(const v of [r.rank,r.name,amount(r.salesWan,sales,10000),amount(r.stores,integers)]) {
      const td=document.createElement("td");td.textContent=v;tr.append(td);
    }
    return tr;
  }));
  if(!matched.length){const tr=body.insertRow();const td=tr.insertCell();td.colSpan=4;td.textContent="没有匹配企业。";}
}
async function select(e) {
  const stamp=++generation;active=null;table.hidden=true;source.hidden=true;search.disabled=true;status.textContent="正在加载所选版次。";
  try {
    if(!memory.has(e.edition)) memory.set(e.edition,validateRows(await json(e.file),e));
    if(stamp!==generation)return;
    rows=memory.get(e.edition);active=e;
    el("tableCaption").textContent=`${e.edition} 版 · ${e.dataYear} 年统计`;
    const a=document.createElement("a");a.href=e.source;a.textContent="协会原榜";
    source.replaceChildren(a,document.createTextNode(` · ${e.publishedYear} 年发布${e.notes ? " · "+e.notes : ""}`));
    search.disabled=false;table.hidden=false;source.hidden=false;render();
  }catch{if(stamp===generation)status.textContent="所选版次未能加载或校验未通过，请使用下方协会原榜。";}
}
search.addEventListener("input",render);
for(const b of buttons)b.addEventListener("click",()=>{
  const k=b.dataset.sort;direction=sort===k?(direction==="asc"?"desc":"asc"):["sales","stores"].includes(k)?"desc":"asc";sort=k;render();
});
try {
  const editions=validateIndex(await json("data/index.json"));
  sel.replaceChildren(...editions.map(e=>new Option(`${e.edition} 版（${e.dataYear} 年数据）`,e.edition)));
  sel.disabled=false;
  sel.addEventListener("change",()=>select(editions.find(e=>String(e.edition)===sel.value)));
  await select(editions[0]);
} catch { status.textContent="本站暂未开放企业明细查询，下方原榜入口仍可使用。"; }
