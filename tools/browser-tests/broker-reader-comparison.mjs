import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, webkit, firefox } from 'playwright';

// Usage: ROUND1_ROOT=<first-round checkout> [BROKER_EVIDENCE=<output>] [PLAYWRIGHT_BROWSER=webkit] node this-file.mjs
const root = fileURLToPath(new URL('../../', import.meta.url));
assert.ok(process.env.ROUND1_ROOT, 'ROUND1_ROOT must be an independent baseline checkout');
const roots = { base: resolve(process.env.ROUND1_ROOT), candidate: resolve(root) };
const engineName = process.env.PLAYWRIGHT_BROWSER || 'chromium';
const out = process.env.BROKER_EVIDENCE;
if (out) await mkdir(out,{ recursive: true });
const server = createServer(async (req,res) => {
  const [version,...rest] = new URL(req.url,'http://localhost').pathname.split('/').slice(1);
  if (!Object.hasOwn(roots,version)) { res.writeHead(404).end();return; }
  let name = decodeURIComponent(rest.join('/'));
  if (name.endsWith('/')) name += 'index.html';
  const file = resolve(roots[version],name);
  if (!file.startsWith(roots[version]+sep)) { res.writeHead(403).end();return; }
  try {
    const body = await readFile(file);
    const types={'.html':'text/html; charset=utf-8','.css':'text/css; charset=utf-8','.js':'text/javascript','.json':'application/json'};
    res.writeHead(200,{'Content-Type':types[extname(file)] || 'application/octet-stream','Cache-Control':'no-store'}).end(body);
  } catch {res.writeHead(404).end();}
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const host='http://127.0.0.1:'+server.address().port;
const url=v=>host+'/'+v+'/tools/broker_rank/';
const browser=await ({chromium,webkit,firefox}[engineName]).launch();
const report={engine:engineName,views:{},business:{},performance:{}};
async function pageFor(width,height) {
  const mobile=width<=680;
  const ctx=await browser.newContext({viewport:{width,height},hasTouch:mobile,isMobile:mobile&&engineName!=='firefox'});
  await ctx.route('**/*',r=>r.request().url().startsWith(host+'/') ? r.continue():r.abort());
  return ctx.newPage();
}
async function open(p,v){await p.goto(url(v)); await p.locator('#editions:enabled').waitFor();}
async function shot(p,tag){if(out) await p.screenshot({path:join(out,engineName+'-'+tag+'.png')});}
const digest = value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const snap=p=>p.evaluate(()=>({
 rows:[...document.querySelectorAll('#resultRows tr')].map(r=>[...r.cells].map(c=>c.textContent)),
 heads:[...document.querySelectorAll('.enterprise-table th')].map(x=>[x.innerText,x.getAttribute('aria-sort')]),
 status:document.querySelector('#resultStatus').textContent, notes:document.querySelector('#datasetNotes').textContent,
 sources:[...document.querySelectorAll('#datasetSource a')].map(a=>[a.textContent,a.getAttribute('href')])
}));
async function state(p){
  return p.evaluate(()=>({
    values:['editions','metric','regionFilter','regionCityFilter','companySearch','rank-full-table'].map(id=>{const e=document.getElementById(id);return [e.value,e.checked];}),
    query:location.search,scrollY:scrollY
  }));
}
async function metrics(p){
  return p.evaluate(()=>{
    const rect=s=>document.querySelector(s).getBoundingClientRect();
    const table=rect('.enterprise-table'), filters=rect('.filters');
    const rows=[...document.querySelectorAll('#resultRows tr')].map(e=>e.getBoundingClientRect());
    return {fullyVisibleRows:rows.filter(r=>r.top>=0&&r.bottom<=innerHeight).length,
      firstRowTop:Math.round(rows[0].top),medianFirst10RowHeight:rows.slice(0,10).map(r=>Math.round(r.height)).sort((a,b)=>a-b)[5],
      tableWidth:Math.round(table.width),filterWidth:Math.round(filters.width),
      searchWidth:Math.round(rect('#companySearch').width),pageOverflow:document.documentElement.scrollWidth>document.documentElement.clientWidth+1};
  });
}
async function year(p,y){
 await p.locator('#editions').selectOption(String(y)); await p.waitForFunction(y=>document.querySelector('#tableCaption').textContent.startsWith(y+' 年')&&!document.querySelector('#editions').disabled,String(y));
}
async function measure(p,v){
 await open(p,v);
 return p.evaluate(()=>{
   const nav=performance.getEntriesByType('navigation')[0],resources=performance.getEntriesByType('resource').filter(e=>e.name.startsWith(location.origin));
   return {dom:Math.round(nav.domContentLoadedEventEnd),load:Math.round(nav.loadEventEnd),localAssetCount:resources.length,
     uncompressedBytes:nav.decodedBodySize+resources.reduce((a,e)=>a+e.decodedBodySize,0)};
 });
}
try {
  for(const [w,h] of [[320,640],[390,844],[768,900],[1024,900],[1366,900]]){
   const p=await pageFor(w,h);
   for(const v of Object.keys(roots)){
     await open(p,v);report.views[v+'-'+w]=await metrics(p);assert.ok(!report.views[v+'-'+w].pageOverflow);
     if(v==='candidate' && w>=681){
       const geometry=await p.evaluate(()=>{
         const table=document.querySelector('.enterprise-table').getBoundingClientRect(), filters=document.querySelector('.filters').getBoundingClientRect();
         const frame=document.querySelector('.page-main').getBoundingClientRect();
         return {rowsAfterControls:table.top>=filters.bottom-1, fourMetrics:document.querySelectorAll('thead th[data-metric]').length===4,
           fullWidth:Math.abs(frame.width-table.width)<=2, noTableOverflow:document.querySelector('.table-scroll').scrollWidth<=document.querySelector('.table-scroll').clientWidth+1};
       });
       assert.ok(Object.values(geometry).every(Boolean),'all four metrics fit below the toolbar at '+w+': '+JSON.stringify(geometry));
     }
     await shot(p,v+'-'+w);
     if(w===320){
       await p.addStyleTag({content:'html{font-size:200%}'});
       await p.locator('#metric').selectOption('assets');
       await p.locator('.table-scroll').scrollIntoViewIfNeeded(); // reveal rows below an enlarged toolbar
       await p.evaluate(()=>scrollTo(0,document.querySelector('.enterprise-table').getBoundingClientRect().top+scrollY-120));
       if(v==='candidate') {
         // Every rendered monetary value must fit its own cell. A local scrollbar is intentional.
         const geometry=await p.evaluate(()=>{
           const cells=[...document.querySelectorAll('#resultRows td[data-metric]')].filter(c=>c.offsetWidth);
           return {tooWide:cells.filter(c=>{const t=document.createRange();t.selectNodeContents(c);return t.getBoundingClientRect().width>c.clientWidth-1;}).length,
             minTouch:document.querySelector('.bank-history-button').getBoundingClientRect().height,
             localOverflow:document.querySelector('.table-scroll').scrollWidth>document.querySelector('.table-scroll').clientWidth,
             pageOverflow:document.documentElement.scrollWidth>document.documentElement.clientWidth+1};
         });
         assert.equal(geometry.tooWide,0,'large text spills across a monetary cell');
         assert.ok(geometry.localOverflow&&!geometry.pageOverflow&&geometry.minTouch>=44);
         report.views.largeType=geometry;
         await p.locator('.table-scroll').evaluate(e=>{e.scrollLeft=e.scrollWidth;});
         assert.ok(await p.locator('#resultRows tr').first().evaluate(r=>{
           const issuer=r.cells[1].getBoundingClientRect(),range=document.createRange();
           range.selectNodeContents(r.querySelector('.is-metric'));
           const amount=range.getBoundingClientRect();
           return issuer.left>=-1 && issuer.right<=amount.left+1 && amount.right<=innerWidth+1;
         }),'large text must keep issuer and its whole selected amount simultaneously readable');
       }
       await shot(p,v+'-320-text200');
     }
   }
   await p.context().close();
  }
  const pages={base:await pageFor(1366,900),candidate:await pageFor(1366,900)};
  await Promise.all(Object.entries(pages).map(([v,p])=>open(p,v)));
  const pp=Object.values(pages);
  const checks=[];
  const compare=async label=>{
    const [a,b]=await Promise.all(pp.map(snap));
    // Header unit is announced via caption/toolbar in V2; data/sort labels are independently entailed.
    const strip=s=>({...s,heads:s.heads.map(([n,o])=>[n.replace(/（亿元）/g,'').replace(/\s+/g,''),o])});
    assert.deepEqual(strip(a),strip(b),label);checks.push([label,a.rows.length,digest(strip(a))]);
  };
  const years=await pages.base.locator('#editions option').evaluateAll(els=>els.map(e=>e.value));
  for(const y of years){
    await Promise.all(pp.map(p=>year(p,y)));
    for(const metric of ['revenue','profit','assets','equity']){
      await Promise.all(pp.map(p=>p.locator('#metric').selectOption(metric)));await compare(y+':'+metric);
    }
  }
  await Promise.all(pp.map(p=>year(p,'2025')));
  await Promise.all(pp.map(p=>p.locator('#regionFilter').selectOption('广东'))); await compare('广东');
  await Promise.all(pp.map(p=>p.locator('#regionCityFilter').selectOption('深圳')));await compare('广东/深圳');
  await Promise.all(pp.map(p=>p.locator('#regionFilter').selectOption('')));
  for(const sort of ['name','name','rank','rank','assets','assets']){
   await Promise.all(pp.map(p=>p.locator('button[data-sort="'+sort+'"]').click()));await compare('sort:'+sort);
  }
  for(const q of ['海通证券股份有限公司','中信','不应匹配99999999']){
    await Promise.all(pp.map(p=>p.locator('#companySearch').fill(q)));await compare('search:'+q);
  }
  await Promise.all(pp.map(p=>p.locator('#companySearch').fill('中信证券股份有限公司')));
  for(const [v,p] of Object.entries(pages)){
    const before=await state(p);const btn=p.locator('#resultRows .bank-history-button').first();
    await btn.focus();await p.keyboard.press('Enter');await p.locator('#issuerDetail[open] .detail-table tbody tr').first().waitFor();
    report.business[v+'-historyHash']=digest(await p.locator('#issuerRows').textContent());await shot(p,v+'-detail');
    await p.keyboard.press('Escape');await p.locator('#issuerDetail[open]').waitFor({state:'hidden'});
    assert.ok(await btn.evaluate(e=>e===document.activeElement),'detail returns to initiating issuer');
    assert.deepEqual(await state(p),before,'closing history loses table state');
  }
  assert.equal(report.business['base-historyHash'],report.business['candidate-historyHash']);
  report.business.comparisons=checks.length;report.business.snapshotHash=digest(checks);report.business.yearMetricCases=years.length*4;
  for(const p of pp)await p.context().close();
  const perf=await pageFor(1366,900);
  const times={base:[],candidate:[]};
  for(let i=0;i<7;i++)for(const v of i%2?['candidate','base']:['base','candidate'])times[v].push(await measure(perf,v));
  for(const [v,obs] of Object.entries(times)){
   const median=k=>obs.map(x=>x[k]).sort((a,b)=>a-b)[3];
   report.performance[v]={runs:obs,medianDomMs:median('dom'),medianLoadMs:median('load'),uncompressedBytes:median('uncompressedBytes'),localAssetCount:median('localAssetCount')};
  }
  if(out)await writeFile(join(out,engineName+'-broker-summary.json'),JSON.stringify(report,null,2)+'\n');
  console.log(JSON.stringify({engine:engineName,views:report.views,business:report.business,performance:Object.fromEntries(Object.entries(report.performance).map(([v,{runs,...rest}])=>[v,rest]))},null,2));
} finally {await browser.close();await new Promise(r=>server.close(r));}
