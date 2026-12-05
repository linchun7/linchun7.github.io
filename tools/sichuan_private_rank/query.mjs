import {validateIndex,validateRows,queryRows} from "./model.mjs?v=1";
const el=id=>document.getElementById(id);
const sel=el("editions"), search=el("companySearch"), table=el("resultTable"), body=el("resultRows"), status=el("resultStatus"), source=el("datasetSource");
const buttons=[...table.querySelectorAll("button[data-sort]")], cache=new Map();
let rows=[],active=null,sort="rank",dir="asc",generation=0;
const fmt=new Intl.NumberFormat("zh-CN",{minimumFractionDigits:2,maximumFractionDigits:2});
const yuan=wan=>fmt.format(wan/10000);
const visibleCols=e=>["rank","name",...e.columns,"revenueWan"];
async function getData(path) { const r=await fetch(path); if(!r.ok)throw new Error("数据不可用"); return r.json(); }
function render(){
  if(!active)return;
  const cols=visibleCols(active), matched=queryRows(rows,search.value,sort,dir,active.columns);
  status.textContent=`${active.edition} 版 · 统计 ${active.dataYear} 年 · ${matched.length} / ${rows.length} 家`;
  for(const b of buttons){
    const col=b.dataset.sort,th=b.closest("th");
    th.hidden=!cols.includes(col);
    if(col===sort) th.setAttribute("aria-sort",dir==="asc"?"ascending":"descending");
    else th.removeAttribute("aria-sort");
  }
  const data=matched.map(r=>{
    const tr=document.createElement("tr");
    for(const col of cols){const td=document.createElement("td");td.dataset.col=col;td.textContent=col==="revenueWan"?yuan(r[col]):r[col];tr.append(td);}
    return tr;
  });
  if(!data.length){const tr=document.createElement("tr"),td=document.createElement("td");td.colSpan=cols.length;td.textContent="没有匹配企业。";tr.append(td);data.push(tr);}
  body.replaceChildren(...data);
}
function describe(e) {
  const raw=document.createElement("a");raw.href=e.source;raw.textContent="本版发布资料";
  source.replaceChildren(raw,document.createTextNode(` · ${e.publishedYear} 年发布 · ${e.notes}`));
}
async function select(e){
  const ticket=++generation;active=null;
  table.hidden=true;search.disabled=true;status.textContent="正在加载所选版次。";
  el("threshold").textContent="—";el("totalRevenue").textContent="—";
  describe(e);
  try{
    if(!cache.has(e.edition)) cache.set(e.edition,validateRows(await getData(e.file),e));
    if(ticket!==generation)return;
    rows=cache.get(e.edition);active=e;
    if(!visibleCols(e).includes(sort)){sort="rank";dir="asc";}
    el("tableCaption").textContent=`${e.edition} 版 · ${e.dataYear} 年统计`;
    el("threshold").textContent=yuan(Math.min(...rows.map(r=>r.revenueWan)))+" 亿元";
    el("totalRevenue").textContent=yuan(rows.reduce((sum,r)=>sum+r.revenueWan,0))+" 亿元";
    search.placeholder=e.columns.length===2?"企业、注册地或行业":e.columns.length===1?"企业或注册地":"输入企业名称";
    search.disabled=false;table.hidden=false;render();
  }catch{if(ticket===generation)status.textContent="所选版次未能加载或校验未通过，请打开该版发布资料。";}
}
search.addEventListener("input",render);
for(const b of buttons)b.addEventListener("click",()=>{
  const k=b.dataset.sort;dir=k===sort?(dir==="asc"?"desc":"asc"):k==="revenueWan"?"desc":"asc";sort=k;render();
});
try {
  const editions=validateIndex(await getData("data/index.json"));
  sel.replaceChildren(...editions.map(e=>new Option(`${e.edition} 版（${e.dataYear} 年数据）`,e.edition)));
  sel.disabled=false;sel.addEventListener("change",()=>select(editions.find(e=>String(e.edition)===sel.value)));
  await select(editions[0]);
}catch{status.textContent="榜单暂未能加载，可打开官方发布资料。";}
