import {readFile, writeFile} from 'node:fs/promises';
import {cityAllLabel, cityLabel, compareEdition, compile2020Comparisons, compile2021Comparisons, displayCity, editionSummary, mobileEditionSummary, formatRevenue, mainSource, unpackEditions} from './model.mjs';
const read = async name => JSON.parse(await readFile(new URL(name, import.meta.url),'utf8'));
const manifest = await read('./data/index.json');
const publicManifest = {...manifest, editions: manifest.editions.map(({cityCoverage, ...edition})=>edition)};
const newest = manifest.editions.find(y => y.edition === manifest.latest);
const documents = Object.fromEntries(await Promise.all(manifest.editions.map(async e=>{
  const doc = await read('./data/'+e.edition+'.json');
  if (doc.edition!==e.edition || doc.rows.some((r,i)=>r.rank!==i+1)) throw new Error('Invalid source edition');
  return [e.edition,doc.rows.map(r=>e.hasCity?[r.name,r.revenueHundredYuan,r.city]:[r.name,r.revenueHundredYuan])];
})));
const editions = unpackEditions(documents, manifest);
const approved2020 = await read('./data/2020-comparisons.json');
compile2020Comparisons(approved2020, editions.get(2019), editions.get(2020));
const approved2021 = await read('./data/2021-comparisons.json');
compile2021Comparisons(approved2021, editions.get(2020), editions.get(2021));
const rows = compareEdition(editions.get(newest.edition), editions.get(newest.edition-1));
const esc = s => String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const svgOpen='<svg data-sort-icon viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">';
const arrows = active => svgOpen + (active ? '<path d="m5 12 7-7 7 7"/><path d="M12 19V5"/>' : '<path d="m21 16-4 4-4-4"/><path d="M17 20V4"/><path d="m3 8 4-4 4 4"/><path d="M7 4v16"/>')+'</svg>';
const header = (field, name, attr='') => '<th scope="col" '+attr+'><button data-sort="'+field+'" type="button" disabled>'+name+' '+arrows(field==='rank')+'</button></th>';
const defaultDesc='四川省企业联合会、四川省企业家协会发布的历年四川企业 100 强综合榜。查看营业收入、所在地区、名次变化及企业历年记录。';
const summary = editionSummary(newest, newest.count);
const source = mainSource(newest);
const cityOptions = '<option value="">'+cityAllLabel(newest)+'</option>'+[...new Set((editions.get(newest.edition)||[]).map(r=>r.city).filter(Boolean))].sort((a,b)=>a.localeCompare(b,'zh-CN')).map(c=>'<option value="'+esc(c)+'">'+esc(c)+'</option>').join('');
const rowHtml = rows.map(r => {
  const delta = r.delta==null?'—':r.delta===0?'持平':(r.delta>0?'↑ ':'↓ ')+Math.abs(r.delta);
  return '<tr><td data-col="rank"><span class="rank-value">'+r.rank+'</span></td><td data-col="name">'+esc(r.name)+'</td>'
  +(newest.hasCity?'<td data-col="city">'+esc(displayCity(r))+'</td>':'')+'<td data-col="revenueWan">'+formatRevenue(r.revenueHundredYuan)
  +'</td><td data-col="delta" class="rank-delta"><span class="change '+(r.delta>0?'up':r.delta<0?'down':'same')+'">'+delta+'</span></td></tr>';
}).join('\n');
const options = manifest.editions.slice().reverse().map(m=>'<option'+(m.edition===manifest.latest?' selected':'')+' value="'+m.edition+'">'+m.edition+' 年版</option>').join('');
const page = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>四川企业 100 强｜历年企业营业收入排名</title>
<meta name="description" content="${esc(defaultDesc)}">
<link rel="canonical" href="https://www.linchun.com.cn/tools/sichuan_enterprise_rank/">
<link rel="icon" href="/images/favicon.ico">
<link rel="stylesheet" href="../bank_rank/style.css?v=6b5edb3e">
<link rel="stylesheet" href="../annual_rankings/bank-ui-overrides.css?v=7">
<link rel="stylesheet" href="../annual_rankings/mobile-table.css?v=2">
<link rel="stylesheet" href="../annual_rankings/sichuan-scroll.css?v=1">
<link rel="stylesheet" href="./query.css?v=10">
<link rel="stylesheet" href="../annual_rankings/report-reading.css?v=1">
<style>
#archiveBoot { display:none }
html.archive-pending #archiveBoot, html.archive-failed #archiveBoot { display:block; position:absolute; inset:0; z-index:1 }
html.archive-pending .workspace-heading, html.archive-failed .workspace-heading { position:relative }
html.archive-pending :is(#workspaceTitle,#resultStatus,#mobileTitlePeriod,#mobileResultStatus,.filters,.rank-mobile-mode,#results,.workspace-footer),
html.archive-failed :is(#workspaceTitle,#resultStatus,#mobileTitlePeriod,#mobileResultStatus,.filters,.rank-mobile-mode,#results,.workspace-footer) { visibility:hidden }
#archiveBootError, html.archive-failed #archiveBootLoading { display:none }
html.archive-failed #archiveBootError { display:inline }
</style>
<script>
(() => {
  const year = Number(new URLSearchParams(location.search).get('year'));
  if (year === ${manifest.latest} || !${JSON.stringify(manifest.editions.map(meta=>meta.edition))}.includes(year)) return;
  const root = document.documentElement;
  root.classList.add('archive-pending');
  if (${JSON.stringify(manifest.editions.filter(meta=>!meta.hasCity).map(meta=>meta.edition))}.includes(year)) root.classList.add('archive-no-city');
  const fail = () => {
    if (root.classList.contains('archive-pending')) root.classList.replace('archive-pending','archive-failed');
  };
  document.addEventListener('error', event => {
    if (event.target.id === 'enterpriseQuery') fail();
  }, true);
  setTimeout(fail, 8000);
})();
</script>
<script type="module" id="enterpriseQuery" src="./query.mjs?v=36"></script>
<script src="../annual_rankings/mobile-table.js?v=2" defer></script>
<script src="../annual_rankings/sichuan-scroll.js?v=2" defer></script>
</head>
<body class="enterprise-ranking sichuan sichuan-all" data-sichuan-scroll data-ranking-name="四川企业 100 强">
<a class="skip-link" href="#results">跳到企业榜单</a>
<header class="app-header"><div class="app-header-inner">
<a class="app-brand" href="./" aria-label="四川企业 100 强首页"><span class="brand-mark" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M3 21h18M5 21V8l7-4 7 4v13M9 11h.01M15 11h.01M9 15h.01M15 15h.01"/></svg></span><span class="brand-copy"><strong>四川企业 100 强</strong></span></a>
<div class="data-status">最新榜单 ${manifest.latest} 年版</div>
</div></header>
<main class="page-main">
<section class="workspace" id="workspace" aria-label="四川企业 100 强榜单">
<div class="workspace-toolbar"><div class="workspace-heading"><p id="archiveBoot" role="status"><span id="archiveBootLoading">正在载入所选年版…</span><span id="archiveBootError">暂未载入所选年版。<a href="./">查看最新版</a></span></p><h1 tabindex="-1" id="workspaceTitle" aria-label="${manifest.latest} 年版四川企业 100 强"><span id="titleEdition">${manifest.latest} 年版</span>四川企业 100 强</h1><p id="resultStatus" role="status">${summary}</p><p id="mobileTitlePeriod" aria-hidden="true">${esc(mobileEditionSummary(newest,newest.count))}</p></div>
<div class="filters" aria-label="榜单筛选">
<label class="filter-field year-field" for="editions"><span class="filter-label">榜单版次</span><span class="field-control"><svg  viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="5" width="18" height="16" rx="2"/><path d="M16 3v4M8 3v4M3 10h18"/></svg><select id="editions" disabled>${options}</select></span></label>
<label class="filter-field" id="cityField"${newest.hasCity?'':' hidden'} for="cityFilter"><span id="cityFilterLabel" class="filter-label">${cityLabel(newest)}</span><span class="field-control"><svg  viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 10c0 5-8 10-8 10S4 15 4 10a8 8 0 1 1 16 0Z"/><circle cx="12" cy="10" r="2"/></svg><select id="cityFilter" disabled>${cityOptions}</select></span></label>
<label class="filter-field search-field" for="companySearch"><span class="filter-label">搜索企业</span><span class="field-control"><svg  viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/></svg><input id="companySearch" type="search" autocomplete="off" placeholder="搜索企业名称" disabled></span></label></div></div>
<script>
if (document.documentElement.classList.contains('archive-no-city')) document.getElementById('cityField').hidden = true;
</script>
<noscript><p class="noscript-notice">当前静态页面仅显示最新 ${manifest.latest} 年版。启用 JavaScript 可查看历史榜单、搜索及排序。</p></noscript>
<p id="mobileResultStatus" aria-hidden="true"></p>
<label class="rank-mobile-mode"><input type="checkbox" id="rank-full-table" aria-label="完整表格"><span class="mobile-mode-expanded" aria-hidden="true">查看完整表格 <span class="mobile-mode-arrow">›</span></span><span class="mobile-mode-collapsed" aria-hidden="true">返回简版 <span class="mobile-mode-arrow">›</span></span></label>
<div id="results" class="table-scroll" data-rank-mobile="sichuan" role="region" tabindex="0" aria-label="四川企业百强榜，可左右滚动">
<table class="bank-table enterprise-table"><caption class="visually-hidden" id="tableCaption">${summary}</caption><thead><tr>
${header('rank','排名','data-col="rank" aria-sort="ascending"')}
${header('name','企业名称','data-col="name"')}
${header('city',cityLabel(newest),'data-col="city" id="cityColumn"'+(newest.hasCity?'':' hidden'))}
${header('revenue','<span class="revenue-heading-label"><span class="revenue-heading-long">营业收入</span><span class="revenue-heading-short">营收</span><span class="revenue-heading-unit">（万元）</span></span>','data-col="revenueWan"')}
${header('delta','较上年','data-col="delta"')}
</tr></thead><tbody id="resultRows">
${rowHtml}
</tbody></table><p id="emptyResult" hidden>没有符合条件的企业。</p></div>
<div class="workspace-footer">
<p class="source-summary" id="datasetSource">来源：四川省企业联合会、四川省企业家协会 · <a href="${esc(source.url)}">${newest.edition} 年版榜单</a></p>
<p id="registrationNote">注册地据登记及公开披露资料补录；未确认的以「—」显示。</p>
<p id="archiveNote" hidden>本版按原榜收录，不显示名次变化。</p>
<p id="comparisonNote">按对应统计年度的营业收入排名。“较上年”由本站计算，仅比较连续上榜的同一主体；已确认的更名可接续，合并形成的新主体不接续。</p>
</div></section>
</main>
<button type="button" class="rank-top" id="rankTop" aria-label="返回顶部" title="返回顶部" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 19V5m-6 6 6-6 6 6"/></svg></button>
<footer class="page-footer"><p><a href="/">林春写字的地方</a></p></footer>
<dialog id="companyDetails" class="history-dialog" aria-labelledby="detailTitle"><div class="history-dialog-shell"><header class="history-dialog-header"><div class="history-dialog-title"><h2 id="detailTitle">企业详情</h2><p id="detailMessage"></p></div><form method="dialog"><button class="dialog-close" type="submit" autofocus aria-label="关闭详情" title="关闭">×</button></form></header><div id="detailBody" class="history-dialog-body"></div></div></dialog>
<script type="application/json" id="rankManifest">${JSON.stringify({manifest:publicManifest,documents,approved2020,approved2021}).replace(/</g,'\\u003c')}</script>
</body></html>
`;
const path=new URL('./index.html',import.meta.url);
if(process.argv.includes('--check')){
  if(await readFile(path,'utf8')!==page){console.error('Static index is not current');process.exitCode=1;}
}else await writeFile(path,page,'utf8');
