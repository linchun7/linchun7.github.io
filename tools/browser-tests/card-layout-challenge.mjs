import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { chromium, webkit, firefox } from 'playwright';

// Compare two real builds. No analytics, persisted state or user inputs; examples are only four symbols.
const urls = { baseline: process.env.CARD_BASELINE_URL, candidate: process.env.BASE_URL };
assert.ok(Object.values(urls).every(u=>u && /^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(u)), 'use two loopback-only fixture servers');
const engine = process.env.PLAYWRIGHT_BROWSER || 'chromium';
const out = resolve(process.env.CARD_REVIEW_OUTPUT || '.card-review');
await mkdir(out, { recursive: true });
const browser = await ({ chromium, webkit, firefox }[engine]).launch();
const stats = {};
try {
    for (const [version,base] of Object.entries(urls)) {
        stats[version] = {};
        for (const [name,width,height,scale] of [['320',320,640,1],['390',390,844,1],['1366',1366,900,1],['zoom-equivalent',683,450,1],['text200',320,640,2]]) {
            const mobile = width <= 390;
            const context = await browser.newContext({ viewport:{width,height},hasTouch:mobile,isMobile:mobile&&engine!=='firefox' });
            try {
                await context.route('**/*',route=>route.request().url().startsWith(base+'/')?route.continue():route.abort());
                const page = await context.newPage();
                await page.goto(base+'/tools/card_number_new/',{waitUntil:'load'});
                if (scale===2) await page.addStyleTag({content:'html {font-size:200%}'});
                const snap = async (state) => {
                    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth+1),'overflow: '+[version,name,state]);
                    await page.screenshot({path:join(out,[version,engine,name,state].join('-')+'.png')});
                };
                if (version === 'candidate') {
                    assert.equal(await page.locator('header').innerText(), '银行卡号规则计算器', 'standalone tool title only');
                    assert.ok(await page.locator('header').evaluate(el => {
                        const icon=el.querySelector('.brand-mark').getBoundingClientRect();
                        const title=el.querySelector('h1').getBoundingClientRect();
                        return Math.abs(icon.top+icon.height/2-title.top-title.height/2)<1;
                    }), 'header icon and title share a vertical center');
                }
                await snap('empty');
                await page.locator('#inputField').fill('12 aa');
                await page.locator('#inputField').blur();
                assert.ok(await page.locator('#filterSummary').evaluate(e=>e.clientHeight/parseFloat(getComputedStyle(e).lineHeight)<1.2), 'keep short filter summary on one line');
                await snap('form');
                stats[version][name] = await page.evaluate(() => {
                    const rect = s=>{ const b=document.querySelector(s).getBoundingClientRect();return [b.x,b.y,b.width,b.height].map(Math.round); };
                    return Object.fromEntries([['form','.tool-card'],['filter','#toggleAdvBtn'],['generate','#calcBtn'],['help','#helpBtn'],['input','.rule-input']].map(([k,s])=>[k,rect(s)]));
                });
                await page.locator('#toggleAdvBtn').click();
                await page.locator('#numberCheckboxes input[value="0"]').check();
                assert.ok(await page.locator('#filterSummary').innerText());
                await snap('filters');
                for (let digit=1;digit<=8;digit++) await page.locator('#numberCheckboxes input[value="'+digit+'"]').check();
                await page.locator('#toggleAdvBtn').click();
                const longSummary=await page.locator('#filterSummary').evaluate(e=>({
                    text:e.textContent,width:e.clientWidth,lines:e.clientHeight/parseFloat(getComputedStyle(e).lineHeight)
                }));
                assert.match(longSummary.text,/8/);
                assert.ok(longSummary.lines<4,'collapsed active filters must not become a vertical string: '+[version,name,JSON.stringify(longSummary)]);
                await snap('active-filters');
                await page.locator('#toggleAdvBtn').click();
                await page.locator('#resetFilters').click();
                await page.locator('#toggleAdvBtn').click();
                await page.locator('#calcBtn').click();
                await page.locator('.result-row').first().waitFor();
                assert.equal(await page.locator('#helpBtn').getAttribute('aria-expanded'),'false');
                await page.evaluate(()=>window.scrollTo(0,0));
                await snap('result');
                stats[version][name].firstResultY = Math.round((await page.locator('.result-row').first().boundingBox()).y);
                await page.locator('#inputField').fill('13 aa');
                await page.locator('#inputField').blur();
                await snap('previous');
            } finally { await context.close(); }
        }
    }
    // Test the improvement at ordinary sizes, not just a change of palette.
    for(const name of ['390','1366']){
        const {filter:[fx,fy,fw,fh],generate:[ax,ay]} = stats.candidate[name];
        assert.ok(ax >= fx + fw && Math.abs(fy + fh/2 - (ay + stats.candidate[name].generate[3]/2))<4,'same-row action & filtering at '+name);
        assert.ok(stats.candidate[name].firstResultY<stats.baseline[name].firstResultY,'results should be closer to the task at '+name);
    }
    await writeFile(join(out,'geometry-'+engine+'.json'), JSON.stringify(stats,null,2));
    console.log(engine+' passed 2 builds × 5 viewports × 6 states. JSON and screenshots: '+out);
} finally { await browser.close(); }

// Native Chromium page zoom, separately from user text-size and viewport simulations.
if (engine === 'chromium') {
    const {mkdtemp,unlink,rmdir} = await import('node:fs/promises');
    const {tmpdir} = await import('node:os');
    const dir = await mkdtemp(join(tmpdir(),'linchun-card-zoom-'));
    const files = ['manifest.json','background.js'];
    await writeFile(join(dir,files[0]),JSON.stringify({ manifest_version:3, name:'Local layout check', version:'1.0', permissions:['tabs'], background:{service_worker:files[1]} }));
    await writeFile(join(dir,files[1]),'chrome.runtime.onInstalled.addListener(()=>{});');
    let context;
    try {
        context=await chromium.launchPersistentContext('',{channel:'chromium',headless:true,viewport:{width:1366,height:900},args:['--disable-extensions-except='+dir,'--load-extension='+dir]});
        await context.route(/^https?:/,route=>Object.values(urls).some(u=>route.request().url().startsWith(u+'/'))?route.continue():route.abort());
        const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker',{timeout:10000});
        const zoomReadback = {};
        for(const [version,base] of Object.entries(urls)){
            const page=await context.newPage();
            await page.goto(base+'/tools/card_number_new/',{waitUntil:'load'});
            const zoom = await worker.evaluate(async url=>{
                const tab=(await chrome.tabs.query({})).find(t=>t.url===url);
                if(!tab)throw Error('test tab unavailable');
                await chrome.tabs.setZoom(tab.id,2);
                return chrome.tabs.getZoom(tab.id);
            }, page.url());
            assert.equal(zoom,2);
            await page.waitForFunction(()=>window.innerWidth>600&&window.innerWidth<700);
            await page.locator('#inputField').fill('12 aa');
            await page.locator('#inputField').blur();
            const m=await page.evaluate(()=>({width:innerWidth,height:innerHeight,dpr:devicePixelRatio,overflow:document.documentElement.scrollWidth>document.documentElement.clientWidth+1}));
            assert.ok(!m.overflow);
            zoomReadback[version]={zoom,...m};
            await page.screenshot({path:join(out,version+'-chromium-native200-form.png')});
            await page.locator('#calcBtn').click();
            await page.locator('.result-row').first().waitFor();
            await page.screenshot({path:join(out,version+'-chromium-native200-result.png')});
            await page.close();
        }
        await writeFile(join(out,'native-zoom.json'),JSON.stringify(zoomReadback,null,2));
        console.log('Chromium native browser zoom at 200% passed both builds');
    } finally {
        if(context)await context.close();
        for(const file of files)await unlink(join(dir,file));
        await rmdir(dir);
    }
}
