import {cityAllLabel, cityLabel, compareEdition, compile2020Comparisons, compile2021Comparisons, displayCity, editionSummary, mobileEditionSummary, formatRevenue, historyEvidenceFor, identityKey, isArchiveEdition, isJointRankingEntry, mainSource, publishedRenameFor, query, sameHistoryScope, sortFields, unpackEditions} from './model.mjs?v=15';
import {sichuanSubjectNote} from '../annual_rankings/sichuan-subject-notes.mjs?v=1';
const $ = id => document.getElementById(id);
const {manifest,documents,approved2020,approved2021} = JSON.parse($('rankManifest').textContent);
const metaByYear = new Map(manifest.editions.map(meta => [meta.edition, meta]));
const editions = unpackEditions(documents,manifest);
const rankChanges2020 = compile2020Comparisons(approved2020, editions.get(2019), editions.get(2020));
const rankChanges2021 = compile2021Comparisons(approved2021, editions.get(2020), editions.get(2021));
const headings = [...document.querySelectorAll('[data-sort]')];
const searchBox = $('companySearch'), editionBox = $('editions'), cityBox = $('cityFilter');
const detail = $('companyDetails');
const validYear = year => metaByYear.has(year) ? year : manifest.latest;
const params = new URLSearchParams(location.search);
const state = { year: validYear(Number(params.get('year'))), search: '', city: '',
  field: sortFields.includes(params.get('sort')) ? params.get('sort') : 'rank',
  direction: params.get('dir') === 'desc' ? 'desc' : 'asc' };
let data, loadedYear = manifest.latest, opener = null;
const paths = {
  none: ['m21 16-4 4-4-4','M17 20V4','m3 8 4-4 4 4','M7 4v16'],
  asc: ['m5 12 7-7 7 7','M12 19V5'], desc: ['M12 5v14','m19 12-7 7-7-7']
};
function sortIcon(button,dir) {
  const svg=button.querySelector('[data-sort-icon]');
  if (svg.dataset.dir===dir) return;
  svg.dataset.dir=dir;
  svg.replaceChildren(...paths[dir].map(d=>{const p=document.createElementNS('http://www.w3.org/2000/svg','path');p.setAttribute('d',d);return p;}));
}
function make(tag, content, attrs = {}) {
  const node = document.createElement(tag);
  if (content !== undefined) node.textContent = content;
  for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, value);
  return node;
}
function cell(content, field) {
  const td = make('td', undefined, {'data-col': field});
  if (content instanceof Node) td.append(content); else td.textContent = content;
  return td;
}
function setUrl() {
  const url = new URL(location.href);
  if (loadedYear === manifest.latest) url.searchParams.delete('year'); else url.searchParams.set('year', loadedYear);
  if (state.field === 'rank') url.searchParams.delete('sort'); else url.searchParams.set('sort', state.field);
  if (state.direction === 'asc') url.searchParams.delete('dir'); else url.searchParams.set('dir', 'desc');
  if (url.href !== location.href) history.replaceState(null, '', url);
}
function companyButton(r) {
  const b=make('button',undefined,{type:'button',class:'bank-history-button','data-rank':r.rank,'aria-haspopup':'dialog',title:'查看'+r.name+'历年上榜记录'});
  b.append(make('span',r.name,{class:'bank-name'}),make('span','›',{class:'history-affordance','aria-hidden':'true'}));
  return b;
}
function paint() {
  if (!data) return;
  const meta = metaByYear.get(loadedYear), items = query(data, state), rows = document.createDocumentFragment();
  for (const r of items) {
    const tr = make('tr');
    const b = companyButton(r);
    const delta = r.delta == null ? '—' : r.delta === 0 ? '持平' : (r.delta > 0 ? '↑ ' : '↓ ') + Math.abs(r.delta);
    tr.append(cell(make('span', String(r.rank), {class:'rank-value'}),'rank'), cell(b,'name'));
    if (meta.hasCity) tr.append(cell(displayCity(r),'city'));
    tr.append(cell(formatRevenue(r.revenueHundredYuan),'revenueWan'), cell(make('span',delta,{class:'change '+(r.delta > 0 ? 'up' : r.delta < 0 ? 'down' : 'same')}),'delta'));
    rows.append(tr);
  }
  $('resultRows').replaceChildren(rows);
  $('emptyResult').hidden = items.length !== 0;
  const summary = editionSummary(meta, items.length);
  $('resultStatus').textContent = summary;
  $('tableCaption').textContent = summary;
  $('titleEdition').textContent = loadedYear + ' 年版';
  $('workspaceTitle').setAttribute('aria-label', loadedYear + ' 年版四川企业 100 强');
  $('mobileTitlePeriod').textContent = mobileEditionSummary(meta);
  $('mobileResultStatus').textContent = state.city || state.search.trim() ? '找到 ' + items.length + ' 家' : '';
  for (const b of headings) {
    const active = b.dataset.sort === state.field;
    if (active) b.parentElement.setAttribute('aria-sort',state.direction === 'asc' ? 'ascending':'descending');
    else b.parentElement.removeAttribute('aria-sort');
    sortIcon(b,active ? state.direction:'none');
  }
}
function updateSources(meta) {
  const src=mainSource(meta);
  $('datasetSource').replaceChildren('来源：四川省企业联合会、四川省企业家协会 · ',make('a',meta.edition+' 年版榜单',{href:src.url}));
}
function changeYear(year, initial=false) {
  const rows=editions.get(year), meta=metaByYear.get(year);
  loadedYear=year;
  state.year=year;
  data=compareEdition(rows,editions.get(year - 1),rankChanges2021,rankChanges2020);
  const cities=[...new Set(rows.map(r=>r.city).filter(Boolean))].sort((a,b)=>a.localeCompare(b,'zh-CN'));
  if (!cities.includes(state.city)) state.city='';
  if (!meta.hasCity && state.field==='city') {state.field='rank';state.direction='asc';}
  const hydrate=initial && year===manifest.latest && state.field==='rank' && state.direction==='asc';
  if (!hydrate) cityBox.replaceChildren(new Option(cityAllLabel(meta),''),...cities.map(city=>new Option(city,city)));
  cityBox.value=state.city;
  $('cityColumn').hidden=!meta.hasCity;
  $('cityField').hidden=!meta.hasCity;
  $('registrationNote').hidden=!meta.hasCity;
  $('archiveNote').hidden=!(isArchiveEdition(year) || year===2021);
  $('archiveNote').textContent=year===2020 || year===2021
    ? '名次变化仅比较与 '+(year-1)+' 年版核实为同一申报主体的企业。'
    : '本版按原榜收录，不显示名次变化。';
  $('comparisonNote').hidden=isArchiveEdition(year) || year===2021;
  $('cityFilterLabel').textContent=cityLabel(meta);
  $('cityColumn').querySelector('[data-sort=city]').firstChild.nodeValue=cityLabel(meta)+' ';
  updateSources(meta);
  searchBox.disabled=false;
  cityBox.disabled=!cities.length;
  headings.forEach(b=>b.disabled=false);
  editionBox.value=year;
  editionBox.disabled=false;
  if (hydrate) {
    // First paint is already complete. Upgrade only the name cells, not the table body or heading.
    [...$('resultRows').rows].forEach((tr,i)=>tr.cells[1].replaceChildren(companyButton(data[i])));
  } else {
    paint();
  }
  setUrl();
}
function showCompany(row) {
  const id=identityKey(row.name,loadedYear);
  $('detailTitle').textContent=row.name;
  $('detailMessage').textContent=loadedYear+' 年版 · 第 '+row.rank+' 名';
  const joint=isJointRankingEntry(row);
  const jointRegistered=joint && (loadedYear===2021 || loadedYear===2025);
  const history=manifest.editions.filter(meta=>joint ? meta.edition===loadedYear : sameHistoryScope(loadedYear,meta.edition)).reverse().flatMap(meta=>{
    const r=editions.get(meta.edition).find(r=>identityKey(r.name,meta.edition)===id);
    return r ? [{meta,row:r}] : [];
  });
  const facts=make('dl',undefined,{class:'rank-detail-facts'});
  function fact(label,value){facts.append(make('dt',label),make('dd',value));}
  if(row.city)fact(joint?(jointRegistered?'共同注册地':'民企榜载注册地'):cityLabel(metaByYear.get(loadedYear)),row.city);
  fact('营业收入（万元）',formatRevenue(row.revenueHundredYuan));
  const body=$('detailBody');
  const table=make('table',undefined,{class:'history-table'});
  table.createCaption().textContent=joint?'本年上榜记录':isArchiveEdition(loadedYear)?'本版上榜记录':'历年上榜记录';
  const names=history.some(x=>x.row.name!==row.name);
  const withCity=history.some(x=>x.row.city);
  const registeredCities=withCity && !joint && history.every(x=>x.meta.cityKind==='registeredSupplement');
  const headings=table.createTHead().insertRow();
  for(const label of ['榜单版次','排名',...(names?['原榜名称']:[]),...(withCity?[registeredCities?'注册地':'地区']:[]),'营业收入（万元）'])
    headings.append(make('th',label,{scope:'col'}));
  const rows=table.createTBody(); rows.id='detailHistory';
  for(const rec of history){
    const tr=rows.insertRow();
    if(rec.meta.edition===loadedYear)tr.className='current-history-row';
    for(const value of [rec.meta.edition+' 年版',String(rec.row.rank),...(names?[rec.row.name]:[]),...(withCity?[rec.row.city ? rec.row.city+(joint?(jointRegistered?'（联合申报）':'（民企榜载）'):registeredCities?'':rec.meta.cityKind==='registeredSupplement'?'（注册地）':'（原榜）') : '—']:[]),formatRevenue(rec.row.revenueHundredYuan)])tr.insertCell().textContent=value;
  }
  const wrap=make('div',undefined,{class:'enterprise-history-wrap'});wrap.append(table);
  body.replaceChildren(facts,wrap);
  if (joint) {
    const source = loadedYear===2022 ? 'https://imgcdn.scol.com.cn/NEWS_E966FEF68322937EA3A6FB2087ED9B9C.JPG' : loadedYear===2023 ? 'https://imgcdn.scol.com.cn/NEWS_ABFB92379782FD242C20BE728F0064B3.JPG' : loadedYear===2024 ? 'https://www.sctyzx.gov.cn/tzzx/202410/54310159.html' : null;
    const jointSource = jointRegistered ? (loadedYear===2021 ? 'https://m.thepaper.cn/newsDetail_forward_14739672' : 'https://www.sczgb.org.cn/nd.jsp?id=3702') : null;
    const note=make('p',jointRegistered
      ? '成都蛟龙投资有限责任公司、成都蛟龙经济开发有限公司联合申报。成都为两家共同注册城市，不等同于单一法人的工商登记；不比较跨年名次。'
      : source
      ? loadedYear===2024 ? '此为榜单合报名。城市来自同期四川民企榜，不等同于单一法人的工商登记。' : '成都蛟龙投资有限责任公司、成都蛟龙经济开发有限公司联合申报。城市来自同期四川民企榜，不代表两家各自的工商登记。'
      : '此为榜单合报名，不等同于单一法人。未补录注册地，不比较跨年名次。',{class:'history-source-name'});
    if (jointSource) note.append(' ',make('a','合报主体依据',{href:jointSource}));
    if (source) note.append(' ',make('a',loadedYear===2024?'民企榜发布':'民企榜原图',{href:source}));
    body.append(note);
  }
  const publishedRename=publishedRenameFor(row.name,loadedYear);
  if(publishedRename){
    const {former,current,source}=publishedRename;
    const note=make('p','企业更名：'+former+' → '+current+'。',{class:'history-source-name'});
    note.append(' ',make('a','能源监管部门更名依据',{href:source}));body.append(note);
  }
  const evidence=names && historyEvidenceFor(id);
  if(evidence){
    const [description,url]=evidence;
    const note=make('p',description,{class:'history-source-name'});
    note.append(' ',make('a','核对依据',{href:url}));body.append(note);
  }
  const subjectNote=sichuanSubjectNote(row.name,loadedYear,'enterprise');
  if(!publishedRename && !evidence && subjectNote){
    const note=make('p',subjectNote.text,{class:'history-source-name'});
    note.append(' ',make('a','核对依据',{href:subjectNote.source}));body.append(note);
  }
  if(id===identityKey('四川能源发展集团有限责任公司')){
    const note=make('p','2025 年由原川投集团和四川能投集团新设合并，不直接接续原企业排名。',{class:'history-source-name'});
    note.append(' ',make('a','合并公告',{href:'https://static.sse.com.cn/disclosure/bond/announcement/company/c/new/2025-07-24/185943_20250724_UHFV.pdf#page=2'}));body.append(note);
  }
  detail.showModal();
}
editionBox.addEventListener('change',()=>changeYear(validYear(+editionBox.value)));
searchBox.addEventListener('input',()=>{state.search=searchBox.value;paint();});
cityBox.addEventListener('change',()=>{state.city=cityBox.value;paint();});
headings.forEach(button=>button.addEventListener('click',()=>{
  const field=button.dataset.sort;
  state.direction=field===state.field ? (state.direction==='asc'?'desc':'asc') : (field==='revenue'||field==='delta'?'desc':'asc');
  state.field=field;
  paint();
  setUrl();
}));
$('resultRows').addEventListener('click',event=>{
  const btn=event.target.closest('button[data-rank]');
  const row=btn&&data.find(r=>r.rank===+btn.dataset.rank);
  if(row){opener=btn;showCompany(row);}
});
detail.addEventListener('close',()=>{if(opener?.isConnected)opener.focus();opener=null;});
// The historical URL shield remains in place until title, source, rows and URL agree.
changeYear(state.year,true);
document.documentElement.classList.remove('archive-pending','archive-failed','archive-no-city');
