import {priorFor,changeFor,changeSort,historyFor,companyDisplayName,registrationView,registrationNote,sourceNote,companyDetailNote} from "./comparison.mjs?v=13";
export function mount({validateIndex,validateRows,queryRows,kind,shareUrl=false,subjectNote=null}) {
  const el=id=>document.getElementById(id);
  const sel=el("editions"),search=el("companySearch"),table=el("resultTable"),body=el("resultRows"),status=el("resultStatus"),source=el("datasetSource"),dialog=el("companyDetail");
  const buttons=[...table.querySelectorAll("button[data-sort]")], sc=kind==="sichuan", market=kind==="supermarket", city=el("cityFilter");
  const integer=new Intl.NumberFormat("zh-CN"), decimals=new Intl.NumberFormat("zh-CN",{minimumFractionDigits:2,maximumFractionDigits:2});
  const amt=(v,c)=>v==null?"—":c==="sales"||c==="revenueWan"?decimals.format(v/10000):c==="stores"?integer.format(v):v;
  const moneyFields=["sales","revenueWan"];
  const fullAmt=(v,c)=>v==null?"—":moneyFields.includes(c)?integer.format(v):amt(v,c);
  const paths={none:["m21 16-4 4-4-4","M17 20V4","m3 8 4-4 4 4","M7 4v16"],asc:["m5 12 7-7 7 7","M12 19V5"],desc:["M12 5v14","m19 12-7 7-7-7"]};
  const iconState=(button,dir)=>{const svg=button.querySelector("[data-sort-icon]");if(!svg||svg.dataset.dir===dir)return;svg.dataset.dir=dir;svg.replaceChildren(...paths[dir].map(d=>{const p=document.createElementNS("http://www.w3.org/2000/svg","path");p.setAttribute("d",d);return p;}));};
  const fields={sales:"salesWan"}, names={rank:"排名",name:"企业",sales:"榜单销售规模（亿元）",stores:"门店数（家）",brand:"超市品牌",revenueWan:"营收总额（亿元）",city:"注册地"};
  const fullLabel=k=>moneyFields.includes(k)?names[k].replace("亿元","万元"):names[k];
  const cols=e=>sc?["rank","name",...displayColumns,"revenueWan"]:market?["rank","name","brand","sales","stores"]:["rank","name","sales","stores"];
  let sort="rank",direction="asc",active=null,rows=[],editions=[],loaded=new Map(),prior=null,focusTarget=null,displayColumns=[],historicalYear=null;

  const makeLink=(url,title)=>{const a=document.createElement("a");a.href=url;a.textContent=title;return a;};
  const summary=e=>`${e.publishedYear} 年版`;
  const privateEditionLabels=sc&&shareUrl;
  const priorMsg=change=>!prior.edition?(privateEditionLabels?"本站未收录上一版":"上年未收录"):!change.before?(privateEditionLabels?"上期未匹配同一主体":"上期未匹配同名企业"):change.delta>0?`上升 ${change.delta} 位`:change.delta<0?`下降 ${-change.delta} 位`:"持平";
  function showDetail(row,trigger){
    const change=changeFor(row,prior);
    el("companyDetailTitle").textContent=row.name;
    el("companyDetailMeta").textContent=`${summary(active)} · 第 ${row.rank} 名 · ${priorMsg(change)}`;
    const out=el("companyDetailBody");
    const dl=document.createElement("dl");dl.className="rank-detail-facts";
    function fact(label,value){const dt=document.createElement("dt"),dd=document.createElement("dd");dt.textContent=label;dd.textContent=value;dl.append(dt,dd);}
    for(const c of cols(active)){if(!["name","rank"].includes(c))fact(c==="city"&&historicalYear&&row.city?`注册地（${historicalYear} 年版）`:fullLabel(c),fullAmt(row[fields[c]??c],c));}
    if(change.before)fact(privateEditionLabels?`${prior.edition.edition} 年版原榜名次`:`${prior.edition.dataYear} 年原榜名次`,`第 ${change.before.rank} 名`);
    const history=document.createElement("table");history.className="history-table";
    const caption=history.createCaption();caption.textContent="历年上榜记录";
    const header=history.createTHead().insertRow();
    const keys=sc?["revenueWan"]:["sales","stores"];
    for(const label of ["数据年份","排名",...keys.map(fullLabel)]){
      const th=document.createElement("th");th.scope="col";th.textContent=label;header.append(th);
    }
    const records=history.createTBody();
    for(const entry of historyFor(row,active,editions,y=>loaded.get(y),kind)){
      const tr=records.insertRow();
      tr.insertCell().textContent=entry.edition.dataYear;
      tr.insertCell().textContent=entry.row.rank;
      for(const k of keys)tr.insertCell().textContent=fullAmt(entry.row[fields[k]??k],k);
      if(entry.current)tr.className="current-history-row";
    }
    const hint=document.createElement("p");hint.className="history-source-name";
    hint.textContent="仅列能唯一确认是同一企业的记录。";
    const detail=document.createElement("div");detail.className="enterprise-history-wrap";detail.append(history);
    const note=companyDetailNote(row,active,kind);
    const scope=note?document.createElement("p"):null;
    if(scope){scope.className="history-source-name";scope.textContent=note;}
    const evidence=subjectNote?.(row.name,active.edition,active);
    const verified=evidence?document.createElement("p"):null;
    if(verified){
      verified.className="history-source-name";
      verified.append(evidence.text," ",makeLink(evidence.source,"核对依据"));
    }
    out.replaceChildren(dl,...(scope?[scope]:[]),...(verified?[verified]:[]),detail,hint);
    focusTarget=trigger;dialog.showModal();
  }
  dialog.addEventListener("close",()=>{if(focusTarget?.isConnected)focusTarget.focus();focusTarget=null;});
  function companyCell(td,row){
    const b=document.createElement("button");b.type="button";b.className="bank-history-button";b.setAttribute("aria-haspopup","dialog");
    const name=document.createElement("span");name.className="bank-name";name.textContent=companyDisplayName(row.name,kind);b.title=`查看${row.name}历年上榜记录`;const more=document.createElement("span");more.className="history-affordance";more.setAttribute("aria-hidden","true");more.textContent="›";b.append(name,more);b.addEventListener("click",()=>showDetail(row,b));td.replaceChildren(b);
  }
  function setEdition(e){
    active=e;
    if(sc){
      const view=registrationView(e,editions,y=>loaded.get(y));
      rows=view.rows;displayColumns=view.columns;historicalYear=view.historicalYear;
    }else rows=loaded.get(e.edition);
    prior=priorFor(e,editions,y=>loaded.get(y),kind);
  }
  // The private ranking opts into the comprehensive ranking's public URL vocabulary.
  const sharedFields=new Map([["rank","rank"],["name","name"],["city","city"],["revenue","revenueWan"],["delta","delta"]]);
  function validSort(key){return key==="delta"||cols(active).includes(key);}
  const retail = kind==="chain" || kind==="supermarket";
  function retailEditionFromUrl(){
    const year=new URLSearchParams(location.search).get("year");
    return editions.find(e=>String(e.publishedYear)===year) ?? editions[0];
  }
  function pushRetailYear(){
    const url=new URL(location.href);
    if(active===editions[0])url.searchParams.delete("year");
    else url.searchParams.set("year",active.publishedYear);
    if(url.href!==location.href)history.pushState(null,"",url);
  }
  function readSharedSelection(){
    const params=new URLSearchParams(location.search);
    const year=params.get("year");
    const chosen=/^\d{4}$/.test(year??"")?editions.find(e=>e.edition===Number(year)):null;
    if(chosen&&chosen!==active)setEdition(chosen);
    const requested=params.get("sort");
    const key=sharedFields.get(requested??"rank");
    if(key&&validSort(key)){
      sort=key;
      direction=params.get("dir")==="desc"?"desc":"asc";
    }
  }
  function updateSharedUrl(){
    if(!shareUrl)return;
    const url=new URL(location.href);
    const set=(key,value)=>value==null?url.searchParams.delete(key):url.searchParams.set(key,value);
    const field=[...sharedFields].find(([,key])=>key===sort)?.[0];
    set("year",active===editions[0]?null:active.edition);
    set("sort",field==="rank"?null:field);
    set("dir",direction==="desc"?"desc":null);
    if(url.href!==location.href)history.replaceState(null,"",url);
  }
  function populateFilters(){
    if(!sc)return;
    const enabled=displayColumns.includes("city");
    const values=enabled?[...new Set(rows.map(r=>r.city).filter(Boolean))].sort((a,b)=>a.localeCompare(b,"zh-CN")):[];
    city.replaceChildren(new Option("全部注册地",""),...values.map(v=>new Option(v,v)));
    city.disabled=!enabled;city.closest("label").hidden=!enabled;
    const label=historicalYear?"参考注册地":"注册地";
    el("resultTable").querySelector('button[data-sort="city"]').firstChild.nodeValue=label+" ";
    city.closest("label").querySelector(".filter-label").textContent=label;
    city.options[0].textContent="全部"+label;
    search.placeholder=enabled?"企业或"+label:"输入企业名称";
  }
  function describe(e) {
    el("workspaceTitle").textContent=`${e.publishedYear} 年版${document.body.dataset.rankingName}`;
    el("tableCaption").textContent=`${e.publishedYear} 年版`;
    const a=makeLink(e.source,sc?"四川省工商业联合会":"中国连锁经营协会（CCFA）");
    source.replaceChildren(document.createTextNode("数据来源："),a,document.createTextNode(` · ${e.publishedYear} 年发布`));
    el("datasetNotes").textContent="说明："+sourceNote(e,kind)+registrationNote(historicalYear);
  }
  function render(){
    if(!active)return;
    const columns=cols(active);
    const eligible=sc?rows.filter(r=>(!city.value||r.city===city.value)):rows;
    let matched=queryRows(eligible,search.value,sort==="delta"?"rank":sort,direction,sc?displayColumns:active.columns);
    if(sort==="delta")matched=changeSort(matched,prior,direction);
    status.textContent=`${active.publishedYear} 年版 · 统计 ${active.dataYear} 年 · ${matched.length} / ${rows.length} 家`;
    for(const b of buttons){
      const k=b.dataset.sort,th=b.closest("th");th.hidden=k!=="delta"&&!columns.includes(k);
      if(k===sort)th.setAttribute("aria-sort",direction==="asc"?"ascending":"descending");else th.setAttribute("aria-sort","none");
      iconState(b,k===sort?direction:"none");
    }
    const view=matched.map(r=>{
      const tr=document.createElement("tr");
      for(const c of columns){
        const td=document.createElement("td");if(sc)td.dataset.col=c;
        if(c==="name")companyCell(td,r);else if(c==="rank"){const value=document.createElement("span");value.className="rank-value";value.textContent=r.rank;td.append(value);}else td.textContent=amt(r[fields[c]??c],c);
        tr.append(td);
      }
      const change=changeFor(r,prior),td=document.createElement("td");td.className="rank-delta";const badge=document.createElement("span");badge.className="change "+(change.kind==="missing"?"new":change.kind);badge.textContent=change.label;td.append(badge);tr.append(td);
      return tr;
    });
    if(!view.length){
      const tr=document.createElement("tr"),td=document.createElement("td");td.colSpan=columns.length+1;
      td.textContent=market?"没有匹配的企业或品牌。":"没有匹配企业。";tr.append(td);view.push(tr);
    }
    body.replaceChildren(...view);
  }
  try {
    const payload=JSON.parse(el("rankingData").textContent);
    editions=validateIndex(payload.index);
    loaded=new Map(editions.map(e=>[e.edition,validateRows(payload.documents[e.edition],e)]));
    setEdition(editions[0]);
    if(body.rows.length!==rows.length)throw new Error("static rows differ");
    if(shareUrl)readSharedSelection();
    if(retail)setEdition(retailEditionFromUrl());
    sel.value=String(active.edition);
  } catch {status.textContent="查询暂不可用，下方仍显示最新完整榜单。";return false;}
  const needsDescribe=active!==editions[0];
  const needsRender=needsDescribe||sort!=="rank"||direction!=="asc";
  if(!needsRender)[...body.rows].forEach((tr,i)=>companyCell(tr.cells[1],rows[i]));
  sel.disabled=false;search.disabled=false;populateFilters();
  for(const b of buttons)b.disabled=false;
  function selectEdition(next){
    setEdition(next);
    sel.value=String(next.edition);
    if(!validSort(sort)){sort="rank";direction="asc";}
    populateFilters();describe(next);render();
  }
  sel.addEventListener("change",()=>{
    const next=editions.find(e=>String(e.edition)===sel.value);if(!next)return;
    selectEdition(next);updateSharedUrl();
    if(retail)pushRetailYear();
  });
  if(retail)window.addEventListener("popstate",()=>{
    const next=retailEditionFromUrl();
    if(next!==active)selectEdition(next);
  });
  search.addEventListener("input",render);
  if(sc)city.addEventListener("change",render);
  for(const b of buttons)b.addEventListener("click",()=>{
    const k=b.dataset.sort;
    direction=sort===k?(direction==="asc"?"desc":"asc"):["sales","stores","revenueWan","delta"].includes(k)?"desc":"asc";
    sort=k;render();updateSharedUrl();
  });
  if(needsDescribe)describe(active);
  if(needsRender||search.value){
    render();
  }else if(shareUrl){
    // An inline failure/pending shell may have written the already-reserved status.
    status.textContent=`${active.publishedYear} 年版 · 统计 ${active.dataYear} 年 · ${rows.length} / ${rows.length} 家`;
  }
  updateSharedUrl();
  return true;
}
