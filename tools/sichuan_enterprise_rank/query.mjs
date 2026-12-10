import {compareEdition, formatRevenue, key, query, sortFields, validateEdition} from './model.mjs';
const $ = id => document.getElementById(id);
const manifest = JSON.parse($('rankManifest').textContent);
const metaByYear = new Map(manifest.editions.map(meta => [meta.edition, meta]));
const cache = new Map();
const headings = [...document.querySelectorAll('[data-sort]')];
const searchBox = $('companySearch'), editionBox = $('editions'), cityBox = $('cityFilter');
const detail = $('companyDetails');
const validYear = year => metaByYear.has(year) ? year : manifest.latest;
const params = new URLSearchParams(location.search);
let state = { year: validYear(Number(params.get('year'))), search: '', city: '',
  field: sortFields.includes(params.get('sort')) ? params.get('sort') : 'rank',
  direction: params.get('dir') === 'desc' ? 'desc' : 'asc' };
let data, loadedYear = manifest.latest, request = 0, detailRequest = 0, opener = null;
function load(year) {
  if (!metaByYear.has(year)) return Promise.resolve(null);
  if (!cache.has(year)) {
    const task = fetch(new URL('./data/' + year + '.json', import.meta.url))
      .then(response => { if (!response.ok) throw new Error('Data unavailable'); return response.json(); })
      .then(value => {
        if (value.edition !== year) throw new Error('Wrong edition');
        return validateEdition(value.rows, metaByYear.get(year));
      }).catch(error => { cache.delete(year); throw error; });
    cache.set(year, task);
  }
  return cache.get(year);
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
  history.replaceState(null, '', url);
}
function paint() {
  if (!data) return;
  const meta = metaByYear.get(loadedYear), items = query(data, state), rows = document.createDocumentFragment();
  for (const r of items) {
    const tr = make('tr');
    const b = make('button', undefined, {type:'button', class:'bank-history-button', 'data-name':r.name, 'aria-haspopup':'dialog'});
    b.append(make('span',r.name,{class:'bank-name'}),make('span','›',{class:'history-affordance','aria-hidden':'true'}));
    const delta = r.delta == null ? '—' : r.delta === 0 ? '持平' : (r.delta > 0 ? '↑ ' : '↓ ') + Math.abs(r.delta);
    tr.append(cell(make('span', String(r.rank), {class:'rank-value'}),'rank'), cell(b,'name'));
    if (meta.hasCity) tr.append(cell(r.city,'city'));
    tr.append(cell(formatRevenue(r.revenueHundredYuan),'revenueWan'), cell(make('span',delta,{class:'change '+(r.delta > 0 ? 'up' : r.delta < 0 ? 'down' : 'same')}),'delta'));
    rows.append(tr);
  }
  $('resultRows').replaceChildren(rows);
  $('emptyResult').hidden = items.length !== 0;
  $('cityColumn').hidden = !meta.hasCity;
  $('cityField').hidden = !meta.hasCity;
  const summary = loadedYear + ' 年版 · 统计 ' + meta.fiscalYear + ' 年 · ' + items.length + ' / ' + meta.count + ' 家';
  $('resultStatus').textContent = summary;
  $('tableCaption').textContent = summary;
  $('workspaceTitle').textContent = loadedYear + ' 年版四川企业 100 强';
  const links = meta.sources.map(s => {
    const li = make('li');
    li.append(make('a',s.label,{href:s.url}));
    return li;
  });
  $('sourceLinks').replaceChildren(...links);
  for (const b of headings) {
    const active = b.dataset.sort === state.field;
    if (active) b.parentElement.setAttribute('aria-sort',state.direction === 'asc' ? 'ascending':'descending');
    else b.parentElement.removeAttribute('aria-sort');
  }
}
async function changeYear(year) {
  const id = ++request;
  editionBox.disabled = false;
  $('workspace').setAttribute('aria-busy','true');
  $('loadError').textContent = '';
  $('retry').hidden = true;
  try {
    const [rows, prior] = await Promise.all([load(year),load(year - 1)]);
    if (id !== request) return;
    loadedYear = year;
    data = compareEdition(rows,prior);
    state.year = year;
    const cities = [...new Set(rows.map(r=>r.city).filter(Boolean))].sort((a,b)=>a.localeCompare(b,'zh-CN'));
    if (!cities.includes(state.city)) state.city='';
    if (!cities.length && state.field === 'city') {state.field='rank';state.direction='asc';}
    cityBox.replaceChildren(make('option','全部地区',{value:''}),...cities.map(city=>make('option',city,{value:city})));
    cityBox.value=state.city;
    searchBox.disabled=false;
    cityBox.disabled=!cities.length;
    headings.forEach(b=>b.disabled=false);
    editionBox.value=year;
    paint();
    setUrl();
  } catch {
    if (id !== request) return;
    editionBox.value=loadedYear;
    $('loadError').textContent='选中版次加载失败。';
    $('retry').hidden=false;
    $('retry').dataset.year=String(year);
  } finally {
    if (id === request) $('workspace').removeAttribute('aria-busy');
  }
}
async function showCompany(name) {
  const id = ++detailRequest;
  $('detailTitle').textContent=name;
  $('detailMessage').textContent='正在读取历年记录…';
  $('detailHistory').replaceChildren();
  $('detailTable').hidden=true;
  if (!detail.open) detail.showModal();
  const entries = await Promise.allSettled(manifest.editions.slice().reverse().map(async meta => ({
    meta, row: (await load(meta.edition)).find(r=>key(r.name)===key(name))
  })));
  if (id!==detailRequest || !detail.open) return;
  const failed = entries.some(e=>e.status==='rejected');
  const matched = entries.filter(e=>e.status==='fulfilled' && e.value.row);
  $('detailMessage').textContent=failed ? '部分版次加载失败。仅列已读到的记录。' : '仅按同一企业名称匹配历年记录。';
  for (const {value:{meta,row}} of matched) {
    const tr=make('tr');
    for(const val of [meta.edition + ' 年版', String(row.rank), row.city || '—', formatRevenue(row.revenueHundredYuan)])
      tr.append(make('td',val));
    $('detailHistory').append(tr);
  }
  $('detailTable').hidden=matched.length===0;
}
editionBox.addEventListener('change',()=>changeYear(validYear(+editionBox.value)));
$('retry').addEventListener('click',e=>changeYear(validYear(+e.currentTarget.dataset.year)));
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
  const btn=event.target.closest('button[data-name]');
  if(btn){opener=btn;showCompany(btn.dataset.name);}
});
detail.addEventListener('close',()=>{detailRequest++;opener?.focus();opener=null;});
changeYear(state.year);
