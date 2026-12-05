import {metrics,getYear,money} from './rank.mjs';
const $ = id => document.getElementById(id);
const ed = $('editions'), metric=$('metric'), search=$('companySearch'), body=$('resultRows');
const detail=$('issuerDetail'), detailTable=$('issuerRows'), title=$('issuerTitle');
const create = (tag,text,className) => {
  const node=document.createElement(tag);
  if(text!==undefined) node.textContent=text;
  if(className) node.className=className;
  return node;
};
function external(url,label) {
  const link=create('a',label);
  const candidate=new URL(url);
  if(candidate.protocol!=='https:') throw Error('Unexpected source');
  link.href=candidate.href; link.target='_blank'; link.rel='noopener noreferrer';
  return link;
}
function showDetail(yearRows,name) {
  title.textContent=name;
  const frag=document.createDocumentFragment();
  for(const row of yearRows.toSorted((a,b)=>b.year-a.year)) {
    const block=create('section',undefined,'broker-detail-year');
    block.append(create('h3',row.year+' 年度'));
    const dl=create('dl');
    for(const [key,label] of Object.entries(metrics)) {
      dl.append(create('dt',label),create('dd',money(row[key])+' 亿元'));
    }
    block.append(dl);
    const p=create('p');
    if (row.balance===row.income) p.append(external(row.balance,'审计原表'));
    else p.append(external(row.balance,'资产负债表'),document.createTextNode(' · '),external(row.income,'利润表'));
    block.append(p); frag.append(block);
  }
  detailTable.replaceChildren(frag);
  detail.showModal();
}
function deltaLabel(row) {
  if(row.delta===null) return create('span','–','change none');
  if(row.delta===0) return create('span','持平','change same');
  return create('span',(row.delta>0?'↑ ':'↓ ')+Math.abs(row.delta),'change '+(row.delta>0?'up':'down'));
}
try {
  const response=await fetch('./data.json?v=1');
  if(!response.ok) throw Error('Data load failed');
  const {rows}=await response.json();
  const aliases=new Map();
  for (const row of rows) {
    if(!aliases.has(row.id)) aliases.set(row.id,new Set());
    aliases.get(row.id).add(row.name.normalize('NFKC').toLowerCase());
  }
  aliases.get('sdic-securities')?.add('安信证券');
  function render() {
    const year=Number(ed.value), chosen=metric.value;
    const columns=[chosen,...Object.keys(metrics).filter(key=>key!==chosen)];
    const all=getYear(rows,year,chosen);
    const q=search.value.trim().normalize('NFKC').toLowerCase();
    const filtered=all.filter(r=>[...aliases.get(r.id)].some(name=>name.includes(q)));
    const frag=document.createDocumentFragment();
    for(const row of filtered) {
      const tr=create('tr'), rank=create('td');
      rank.append(create('span',String(row.rank),'rank-value')); tr.append(rank);
      const name=create('td'), btn=create('button',row.name,'bank-history-button bank-name');
      btn.type='button'; btn.addEventListener('click',()=>showDetail(rows.filter(r=>r.id===row.id),row.name));
      name.append(btn); tr.append(name);
      for(const key of columns) tr.append(create('td',money(row[key])));
      const delta=create('td',undefined,'rank-delta'); delta.append(deltaLabel(row)); tr.append(delta); frag.append(tr);
    }
    if(!filtered.length) {
      const tr=create('tr'), td=create('td','没有匹配的券商');
      td.colSpan=7; tr.append(td); frag.append(tr);
    }
    body.replaceChildren(frag);
    const heads=body.closest('table').tHead.rows[0].cells;
    columns.forEach((key,i)=>{heads[i+2].textContent=metrics[key]+'（亿元）';});
    $('resultStatus').textContent=year+' 年 · '+filtered.length+' / '+all.length+' 家 · 非全行业';
    $('tableCaption').textContent=year+' 年券商样本，按'+metrics[chosen]+'排名';
  }
  render();
  for(const element of [ed,metric,search]) element.disabled=false;
  ed.addEventListener('change',render); metric.addEventListener('change',render); search.addEventListener('input',render);
} catch {
  $('resultStatus').append(document.createTextNode(' · 暂不能筛选，可阅读下方最新年度'));
}
