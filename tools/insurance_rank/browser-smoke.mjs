import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(new URL('../browser-tests/package.json', import.meta.url));
const browsers = require('playwright');
const engine = process.env.PLAYWRIGHT_BROWSER;
const browser = await browsers[engine].launch();
try {
  const page = await browser.newPage({viewport:{width:1152,height:800}});
  const errors = [], requests = [], failures = [];
  page.on('pageerror',e=>errors.push(e.message));
  page.on('request',r=>requests.push(r.url()));
  page.on('requestfailed',r=>failures.push(r.url()));
  const url = 'http://127.0.0.1:8765/tools/insurance_rank/';
  const res = await page.goto(url);
  assert.equal(res.status(),200);
  await page.locator('#rows tr').nth(3).waitFor();
  const metric = page.locator('#metric'), sort = page.locator('#direction'), search = page.locator('#search');
  const read = ()=>page.locator('#rows tr').allTextContents();
  const status = ()=>page.locator('#status').innerText();
  assert.equal(await metric.inputValue(),'premium');
  assert.deepEqual(await page.locator('thead th').allTextContents(),['名次','公司','原保险保费','净利润','总资产','净资产']);
  assert.match(await status(),/按原保险保费排名 · 3 家参与排名/);
  assert.match((await read()).at(-1),/^—虚构示例丙/);
  assert.equal(await page.locator('thead [aria-sort="descending"]').innerText(),'原保险保费');
  await sort.selectOption('asc');
  assert.match((await read())[0],/^3虚构示例丁/);
  assert.match((await read()).at(-1),/^—虚构示例丙/);
  assert.equal(await page.locator('thead [aria-sort="ascending"]').innerText(),'原保险保费');
  await search.fill('丙');
  assert.equal((await read()).length,1);
  assert.match((await read())[0],/^—虚构示例丙/);
  assert.match(await status(),/3 家参与排名/);
  await search.fill('不存在');
  assert.deepEqual(await read(),['未找到匹配公司']);
  await search.fill('');
  await metric.selectOption('equity');
  assert.match(await status(),/按净资产排名 · 4 家参与排名/);
  assert.match((await read())[0],/^4虚构示例乙/);
  assert.match((await read())[0],/0\.00$/);
  await metric.selectOption('assets');
  assert.match(await status(),/按总资产排名 · 3 家参与排名/);
  assert.match((await read()).at(-1),/^—虚构示例丁/);
  await metric.selectOption('profit');
  assert.match(await status(),/按净利润排名 · 3 家参与排名/);
  assert.match((await read())[0],/^3虚构示例乙/);
  assert.match((await read()).at(-1),/^—虚构示例丁/);
  assert.equal(await page.locator('meta[name=robots]').getAttribute('content'),'noindex,nofollow');
  assert.match(await page.locator('.note').innerText(),/合成测试预览.*均为虚构/);
  assert.doesNotMatch(await page.content(),/github\.com|私仓|工作集|证据台账|evidence_tier|audit_signature_visual/i);
  assert.deepEqual([...new Set(requests)].sort(),[url,url+'model.mjs',url+'preview.mjs'].sort());
  for (const width of [320,390]) {
    await page.setViewportSize({width,height:640});
    const layout = await page.evaluate(()=>({
      doc:document.documentElement.scrollWidth,w:innerWidth,
      table:document.querySelector('.table').getBoundingClientRect().top,
      scrollable:document.querySelector('.table').scrollWidth > document.querySelector('.table').clientWidth,
      client:document.querySelector('.table').clientWidth,
    }));
    assert.equal(layout.doc,layout.w);
    assert.ok(layout.table >= 0 && layout.table < 360);
    assert.ok(layout.scrollable && layout.client > 0);
  }
  assert.deepEqual(errors,[]);
  assert.deepEqual(failures,[]);
  console.log(engine+': synthetic preview browser checks passed');
} finally { await browser.close(); }
