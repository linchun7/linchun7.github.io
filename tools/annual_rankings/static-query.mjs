export function mount({validateIndex,validateRows,queryRows,kind}) {
  const el=id=>document.getElementById(id);
  const sel=el("editions"),search=el("companySearch"),table=el("resultTable"),body=el("resultRows"),status=el("resultStatus"),source=el("datasetSource");
  const buttons=[...table.querySelectorAll("button[data-sort]")], sc=kind==="sichuan", market=kind==="supermarket";
  const integers=new Intl.NumberFormat("zh-CN"), decimals=new Intl.NumberFormat("zh-CN",{minimumFractionDigits:2,maximumFractionDigits:sc?2:4});
  const amt=(v,c)=>v===null?"—":c==="sales"||c==="revenueWan"?decimals.format(v/10000):c==="stores"?integers.format(v):v;
  const fields={sales:"salesWan"};
  const cols=e=>sc?["rank","name",...e.columns,"revenueWan"]:market?["rank","name","brand","sales","stores"]:["rank","name","sales","stores"];
  let sort="rank",direction="asc",active=null,rows=[],editions=[],loaded=new Map();
  function describe(e) {
    el("tableCaption").textContent=`${e.edition} 版 · ${e.dataYear} 年统计`;
    const a=document.createElement("a");a.href=e.source;a.textContent=sc?"本版发布资料":"协会原榜";
    source.replaceChildren(a,document.createTextNode(` · ${e.publishedYear} 年发布${e.notes?" · "+e.notes:""}`));
    if(sc){
      el("threshold").textContent=amt(Math.min(...rows.map(r=>r.revenueWan)),"revenueWan")+" 亿元";
      el("totalRevenue").textContent=amt(rows.reduce((n,r)=>n+r.revenueWan,0),"revenueWan")+" 亿元";
      search.placeholder=e.columns.length===2?"企业、注册地或行业":e.columns.length===1?"企业或注册地":"输入企业名称";
    }
  }
  function render(){
    if(!active)return;
    const columns=cols(active),matched=queryRows(rows,search.value,sort,direction,active.columns);
    status.textContent=`${active.edition} 版 · 统计 ${active.dataYear} 年 · ${matched.length} / ${rows.length} 家`;
    for(const b of buttons){
      const k=b.dataset.sort,th=b.closest("th");th.hidden=!columns.includes(k);
      if(k===sort)th.setAttribute("aria-sort",direction==="asc"?"ascending":"descending");
      else th.removeAttribute("aria-sort");
    }
    const view=matched.map(r=>{
      const tr=document.createElement("tr");
      for(const c of columns){
        const td=document.createElement("td");if(sc)td.dataset.col=c;
        td.textContent=amt(r[fields[c]??c],c);tr.append(td);
      }
      return tr;
    });
    if(!view.length){
      const tr=document.createElement("tr"),td=document.createElement("td");td.colSpan=columns.length;
      td.textContent=market?"没有匹配的企业或品牌。":"没有匹配企业。";tr.append(td);view.push(tr);
    }
    body.replaceChildren(...view);
  }
  try {
    const payload=JSON.parse(el("rankingData").textContent);
    editions=validateIndex(payload.index);
    loaded=new Map(editions.map(e=>[e.edition,validateRows(payload.documents[e.edition],e)]));
    active=editions[0];rows=loaded.get(active.edition);
    sel.value=String(active.edition);
  } catch {status.textContent="查询暂不可用，下方仍显示最新完整榜单。";return;}
  // Do not rebuild the first paint: the published HTML already contains the latest table.
  sel.disabled=false;search.disabled=false;
  sel.addEventListener("change",()=>{
    const next=editions.find(e=>String(e.edition)===sel.value);if(!next)return;
    active=next;rows=loaded.get(next.edition);
    if(!cols(next).includes(sort)){sort="rank";direction="asc";}
    describe(next);render();
  });
  search.addEventListener("input",render);
  for(const b of buttons)b.addEventListener("click",()=>{
    const k=b.dataset.sort;
    direction=sort===k?(direction==="asc"?"desc":"asc"):["sales","stores","revenueWan"].includes(k)?"desc":"asc";
    sort=k;render();
  });
  if(search.value)render();
}
