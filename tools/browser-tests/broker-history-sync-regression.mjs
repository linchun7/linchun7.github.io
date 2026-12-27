import assert from 'node:assert/strict';
import { chromium, firefox, webkit } from 'playwright';

const engineName=process.env.PLAYWRIGHT_BROWSER||'chromium';
const base=(process.env.BASE_URL||'http://127.0.0.1:4173').replace(/\/$/,'');
const browser=await ({chromium,firefox,webkit}[engineName]).launch({headless:true});
try {
    // Controlled failure in all actual browsers: recent native WebKit rejects
    // too-frequent history writes. Never roll back successful data, overwrite
    // a newer filter/view, add a history entry, or mutate non-ranking URL state.
    const historyContext = await browser.newContext({ viewport: { width:1366, height:900 } });
    await historyContext.route('**/*', route => route.request().url().startsWith(base + '/') ? route.continue() : route.abort());
    const historyPage = await historyContext.newPage();
    try {
        await historyPage.goto(base + '/tools/broker_rank/?keep=evidence&year=2025#filter-test');
        await historyPage.locator('#editions:enabled').waitFor();
        await historyPage.evaluate(() => {
            history.replaceState({marker:'original'},'',location.href);
            const native = history.replaceState;
            window.__brokerHistoryControl = { blocked:true, calls:[], length:history.length };
            history.replaceState = function(...args) {
                const control = window.__brokerHistoryControl;
                const call = { target:String(args[2]), denied:control.blocked };
                control.calls.push(call);
                if (control.blocked) throw new DOMException('Controlled browser history limit','SecurityError');
                const result = Reflect.apply(native,this,args);
                call.completed = true;
                return result;
            };
        });
        const waitCommittedYear = year => historyPage.waitForFunction(y =>
            !document.getElementById('editions').disabled &&
            document.getElementById('editions').value===y &&
            document.getElementById('tableCaption').textContent.startsWith(y+' 年'), year);
        await historyPage.locator('#editions').selectOption('2024');
        await waitCommittedYear('2024');
        assert.equal(new URL(historyPage.url()).searchParams.get('year'),'2025',
            'simulated quota holds the URL but must not roll back data');
        assert.equal(await historyPage.locator('#results').getAttribute('data-share-address-state'),'pending');
        await historyPage.locator('#metric').selectOption('profit');
        await historyPage.locator('#editions').selectOption('2014');
        await waitCommittedYear('2014');
        assert.equal(await historyPage.locator('#metric').inputValue(),'profit');
        await historyPage.evaluate(() => { window.__brokerHistoryControl.blocked=false; });
        // No new filters or user interaction: recovery must be automatic.
        await historyPage.waitForFunction(() => {
            const p=new URL(location.href).searchParams;
            return p.get('year')==='2014' && p.get('metric')==='profit' &&
                !document.getElementById('results').hasAttribute('data-share-address-state');
        });
        const recovered = await historyPage.evaluate(() => ({
            url:location.href, state:history.state, length:history.length,
            trace:window.__brokerHistoryControl
        }));
        const recoveredURL=new URL(recovered.url);
        assert.equal(recoveredURL.searchParams.get('keep'),'evidence');
        assert.equal(recoveredURL.hash,'#filter-test');
        assert.deepEqual(recovered.state,{marker:'original'});
        assert.equal(recovered.length,recovered.trace.length,'sync must not add history entries');
        assert.ok(recovered.trace.calls.some(c=>c.denied),'test actually injected a denied write');
        const completed = recovered.trace.calls.filter(c => c.completed);
        assert.ok(completed.length);
        assert.ok(completed.every(c=>new URL(c.target).searchParams.get('year')==='2014'),
            'a recovered write must never apply a superseded year');
        // Changing back to the already synchronized view cancels the timer.
        await historyPage.evaluate(() => { window.__brokerHistoryControl.blocked=true; });
        await historyPage.locator('#metric').selectOption('assets');
        assert.equal(await historyPage.locator('#results').getAttribute('data-share-address-state'),'pending');
        await historyPage.locator('#metric').selectOption('profit');
        assert.equal(await historyPage.locator('#results').getAttribute('data-share-address-state'),null);
        const cancelCount=await historyPage.evaluate(() => {
            window.__brokerHistoryControl.blocked=false;
            return window.__brokerHistoryControl.calls.length;
        });
        await historyPage.waitForTimeout(600); // exceeds the cancelled first retry interval
        assert.equal(await historyPage.evaluate(()=>window.__brokerHistoryControl.calls.length),cancelCount);
        assert.equal(historyPage.url(),recovered.url);
        // A real same-document history traversal takes precedence over a pending view.
        await historyPage.evaluate(() => {
            const u=new URL(location.href);
            u.searchParams.set('keep','forward');
            history.pushState({marker:'forward'},'',u.href);
            window.__brokerHistoryControl.blocked=true;
        });
        await historyPage.locator('#editions').selectOption('2025');
        await waitCommittedYear('2025');
        assert.equal(await historyPage.locator('#results').getAttribute('data-share-address-state'),'pending');
        await historyPage.goBack();
        await waitCommittedYear('2014');
        assert.equal(historyPage.url(),recovered.url);
        assert.equal(await historyPage.locator('#results').getAttribute('data-share-address-state'),null);
        const traversalCount=await historyPage.evaluate(()=>{
            window.__brokerHistoryControl.blocked=false;
            return window.__brokerHistoryControl.calls.length;
        });
        await historyPage.waitForTimeout(600);
        assert.equal(await historyPage.evaluate(()=>window.__brokerHistoryControl.calls.length),traversalCount);
        assert.equal(historyPage.url(),recovered.url);
        assert.deepEqual(await historyPage.evaluate(()=>history.state),{marker:'original'});
        await historyPage.goForward();
        await waitCommittedYear('2014');
        assert.equal(new URL(historyPage.url()).searchParams.get('keep'),'forward');
        assert.deepEqual(await historyPage.evaluate(()=>history.state),{marker:'forward'});
        console.log(engineName,'controlled History SecurityError: automatic latest-view recovery, cancellation and traversal pass');
    } finally { await historyContext.close(); }

    // Exercise the native, unmodified History implementation in real WebKit.
    // Future engines may change their quota; report whether it was observed
    // rather than forcing a synthetic denial or weakening the final URL check.
    if (engineName==='webkit') {
        const nativeContext=await browser.newContext({viewport:{width:1280,height:720}});
        await nativeContext.route('**/*', route => route.request().url().startsWith(base + '/') ? route.continue() : route.abort());
        const nativePage=await nativeContext.newPage();
        try {
            await nativePage.goto(base+'/tools/broker_rank/');
            await nativePage.locator('#editions:enabled').waitFor();
            const length=await nativePage.evaluate(()=>history.length);
            const pressure=await nativePage.evaluate(()=>{
                const record={denial:null,changes:0};
                const original=history.replaceState;
                history.replaceState=function(...args){
                    try{return Reflect.apply(original,this,args);}
                    catch(error){
                        record.denial={name:error.name,message:error.message};
                        throw error;
                    }
                };
                const metric=document.getElementById('metric'), year=document.getElementById('editions');
                const started=performance.now();
                for(;record.changes<300&&performance.now()-started<25000;record.changes++){
                    metric.value=metric.value==='revenue'?'profit':'revenue';
                    metric.dispatchEvent(new Event('change',{bubbles:true}));
                    if(record.denial)break;
                }
                year.value='2014';
                year.dispatchEvent(new Event('change',{bubbles:true}));
                return record;
            });
            if(pressure.denial)assert.equal(pressure.denial.name,'SecurityError');
            await nativePage.waitForFunction(()=>{
                const ed=document.getElementById('editions');
                return !ed.disabled&&ed.value==='2014'&&
                    document.getElementById('tableCaption').textContent.startsWith('2014 年');
            });
            // Wait for the committed year to become shareable, with no help
            // from a later filter action. The old full-suite assertion is intact.
            await nativePage.waitForFunction(()=>
                new URL(location.href).searchParams.get('year')==='2014'&&
                !document.getElementById('results').hasAttribute('data-share-address-state'),
                null,{timeout:45000});
            assert.equal(await nativePage.evaluate(()=>history.length),length);
            console.log('webkit native History pressure: latest year synchronized; quota observation',JSON.stringify(pressure));
        } finally { await nativeContext.close(); }
    }
} finally { await browser.close(); }
