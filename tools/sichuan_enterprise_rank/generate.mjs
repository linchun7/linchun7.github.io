import {readFile, writeFile} from 'node:fs/promises';
import {compareEdition, formatRevenue, validateEdition} from './model.mjs';
const read = async name => JSON.parse(await readFile(new URL(name, import.meta.url),'utf8'));
const manifest = await read('./data/index.json');
const newest = manifest.editions.find(y => y.edition === manifest.latest);
const load = async y => validateEdition((await read('./data/'+y+'.json')).rows,manifest.editions.find(m=>m.edition===y));
const rows = compareEdition(await load(newest.edition), await load(newest.edition - 1));
const esc = s => String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const arrows='<svg data-sort-icon viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m21 16-4 4-4-4M17 20V4m-6 4L7 4 3 8m4-4v16"/></svg>';
const header = (field, name, attr='') => '<th scope="col" '+attr+'><button data-sort="'+field+'" type="button" disabled>'+name+' '+arrows+'</button></th>';
const defaultDesc='四川省企业联合会、四川省企业家协会发布的历年四川企业 100 强综合榜。查看营业收入、所在地区、名次变化及企业历年记录。';
const summary = newest.edition+' 年版 · 统计 '+newest.fiscalYear+' 年 · '+newest.count+' / '+newest.count+' 家';
const sources = newest.sources.map(s=>'<li><a href="'+esc(s.url)+'">'+esc(s.label)+'</a></li>').join('');
const rowHtml = rows.map(r => {
  const delta = r.delta==null?'—':r.delta===0?'持平':(r.delta>0?'↑ ':'↓ ')+Math.abs(r.delta);
  return '<tr><td data-col="rank"><span class="rank-value">'+r.rank+'</span></td><td data-col="name">'+esc(r.name)+'</td>'
  +(newest.hasCity?'<td data-col="city">'+esc(r.city)+'</td>':'')+'<td data-col="revenueWan">'+formatRevenue(r.revenueHundredYuan)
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
<link rel="stylesheet" href="../annual_rankings/mobile-table.css?v=1">
<link rel="stylesheet" href="./query.css">
<script type="module" src="./query.mjs"></script>
</head>
<body class="enterprise-ranking sichuan sichuan-all" data-ranking-name="四川企业 100 强">
<a class="skip-link" href="#results">跳到企业榜单</a>
<header class="app-header"><div class="app-header-inner">
<a class="app-brand" href="./" aria-label="四川企业 100 强首页"><span class="brand-mark" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M3 21h18M5 21V8l7-4 7 4v13M9 11h.01M15 11h.01M9 15h.01M15 15h.01"/></svg></span><span class="brand-copy"><strong>四川企业 100 强</strong></span></a>
<div class="data-status">最新榜单 ${manifest.latest} 年版</div>
</div></header>
<main class="page-main">
<section class="workspace" id="workspace" aria-labelledby="workspaceTitle">
<div class="workspace-toolbar"><div class="workspace-heading"><h1 id="workspaceTitle">${manifest.latest} 年版四川企业 100 强</h1><p id="resultStatus" role="status">${summary}</p></div>
<div class="filters" aria-label="榜单筛选">
<label class="filter-field year-field"><span class="filter-label">榜单版次</span><span class="field-control"><select id="editions" disabled>${options}</select></span></label>
<label class="filter-field" id="cityField"${newest.hasCity?'':' hidden'}><span class="filter-label">所在地区</span><span class="field-control"><select id="cityFilter" disabled><option value="">全部地区</option></select></span></label>
<label class="filter-field search-field"><span class="filter-label">搜索企业</span><span class="field-control"><input id="companySearch" type="search" autocomplete="off" placeholder="搜索企业名称" disabled></span></label>
</div></div>
<div class="result-tools"><span id="loadError" role="alert"></span><button type="button" id="retry" hidden>重试</button></div>
<noscript><p class="noscript-notice">下方为最新榜单。启用 JavaScript 后可切换版次、搜索及排序。</p></noscript>
<label class="rank-mobile-mode"><input type="checkbox" id="rank-full-table">完整表格</label>
<div id="results" class="table-scroll" data-rank-mobile="sichuan" role="region" tabindex="0" aria-label="四川企业百强榜，可左右滚动">
<table class="bank-table enterprise-table"><caption class="visually-hidden" id="tableCaption">${summary}</caption><thead><tr>
${header('rank','排名','data-col="rank" aria-sort="ascending"')}
${header('name','企业名称','data-col="name"')}
${header('city','所在地区','data-col="city" id="cityColumn"'+(newest.hasCity?'':' hidden'))}
${header('revenue','营业收入（万元）','data-col="revenueWan"')}
${header('delta','较上年','data-col="delta"')}
</tr></thead><tbody id="resultRows">
${rowHtml}
</tbody></table><p id="emptyResult" hidden>没有符合条件的企业。</p></div>
</section>
<section class="source-block" aria-labelledby="sourceTitle">
<h2 id="sourceTitle">数据来源与说明</h2>
<ul id="sourceLinks">${sources}</ul>
<p>综合榜由四川省企业联合会、四川省企业家协会发布，涵盖不同所有制企业，按申报企业上一年度营业收入排序，不是四川民营企业 100 强。未上榜不代表企业未达到往年门槛。</p>
<p>所在地区按当年榜单列示，未公布时不补填。名次变化仅比较相邻版中名称一致的企业；“—”表示没有可比名次。</p>
</section>
</main>
<footer class="page-footer"><p><a href="/">林春写字的地方</a></p></footer>
<dialog id="companyDetails" class="enterprise-details" aria-labelledby="detailTitle">
<header class="detail-heading"><h2 id="detailTitle">企业历年记录</h2><form method="dialog"><button type="submit" aria-label="关闭详情" autofocus>×</button></form></header>
<p id="detailMessage" role="status"></p><table id="detailTable" class="detail-table" hidden><thead><tr><th scope="col">榜单版次</th><th scope="col">排名</th><th scope="col">所在地区</th><th scope="col">营业收入（万元）</th></tr></thead><tbody id="detailHistory"></tbody></table>
</dialog>
<script type="application/json" id="rankManifest">${JSON.stringify(manifest).replace(/</g,'\\u003c')}</script>
</body></html>
`;
const path=new URL('./index.html',import.meta.url);
if(process.argv.includes('--check')){
  if(await readFile(path,'utf8')!==page){console.error('Static index is not current');process.exitCode=1;}
}else await writeFile(path,page,'utf8');
