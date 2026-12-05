import assert from 'node:assert/strict';
import {chromium,firefox,webkit} from 'playwright';
const browserName=process.env.PLAYWRIGHT_BROWSER || 'chromium';
const base=(process.env.BASE_URL || 'http://127.0.0.1:4173').replace(/\/$/,'');
const browser=await {chromium,firefox,webkit}[browserName].launch({headless:true});
const systems=['revenue','profit','assets','equity'];
try {
  const nav=await fetch(base+'/tools/').then(r=>r.text());
  assert.match(nav,/href="https:\/\/www\.linchun\.com\.cn\/tools\/broker_rank\/" data-group="榜单"/);
  const {rows,years}=await fetch(base+'/tools/broker_rank/data.json?v=1').then(r=>r.json());
  assert.deepEqual(years,[2025,2024,2023,2022]);
  const size=new Set(rows.map(row=>row.id)).size;
  assert.ok(size>=12);
  assert.equal(rows.length,size*4);
  for (const row of rows) {
    assert.deepEqual(Object.keys(row).sort(),['assets','balance','changedFromPrevious','equity','id','income','name','profit','revenue','year']);
    for(const key of ['balance','income']) assert.equal(new URL(row[key]).protocol,'https:');
  }
  for(const year of years) assert.equal(new Set(rows.filter(r=>r.year===year).map(r=>r.id)).size,size);
  for(const width of [320,390,1280]) {
    const page=await browser.newPage({viewport:{width,height:852}});
    const errors=[]; page.on('pageerror',e=>errors.push(e.message));
    try {
      await page.goto(base+'/tools/broker_rank/');
      await page.waitForFunction(()=>!document.getElementById('metric').disabled);
      assert.equal(await page.locator('#resultRows tr').count(),size);
      assert.match(await page.locator('#resultStatus').textContent(),/2025 年.*非全行业/);
      const cellCount=()=>page.locator('thead th').evaluateAll(cells=>cells.filter(x=>getComputedStyle(x).display!=='none').length);
      assert.equal(await cellCount(),width<=680?3:7);
      if(width<=680){
        await page.locator('#rank-full-table').check();
        assert.equal(await cellCount(),7);
        assert.ok(await page.locator('.table-scroll').evaluate(e=>e.scrollWidth>e.clientWidth));
        await page.locator('#rank-full-table').uncheck();
      }
      for(const year of years) {
        await page.selectOption('#editions',String(year));
        for(const metric of systems) {
          await page.selectOption('#metric',metric);
          const sorted=rows.filter(r=>r.year===year).sort((a,b)=>BigInt(a[metric])>BigInt(b[metric])?-1:1);
          assert.equal(await page.locator('#resultRows tr').first().locator('td').nth(1).textContent(),sorted[0].name);
        }
      }
      await page.selectOption('#editions','2025');
      await page.fill('#companySearch','平安');
      assert.equal(await page.locator('#resultRows button').count(),1);
      await page.getByRole('button',{name:/平安证券/}).click();
      assert.equal(await page.locator('#issuerDetail').evaluate(e=>e.open),true);
      assert.equal(await page.locator('#issuerRows h3').count(),4);
      assert.equal(await page.locator('#issuerRows dt').count(),16);
      assert.ok(await page.locator('#issuerRows a').count()>=4);
      await page.getByRole('button',{name:'关闭',exact:true}).click();
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
      assert.deepEqual(errors,[]);
    } finally {await page.close();}
  }
  console.log('Broker ranking smoke passed for '+browserName+': four years, four metrics, navigation and mobile profiles.');
} finally {await browser.close();}
