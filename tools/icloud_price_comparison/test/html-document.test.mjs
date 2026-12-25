import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { load, readHTML } from '../scripts/html-document.mjs';
import { readFile } from 'node:fs/promises';
import { parseApplePrices } from '../scripts/parse-prices.mjs';

test('parses ordinary Apple price fragments as inert documents without executing or fetching resources', async () => {
  let requests = 0;
  const server = createServer((req, res) => {
    requests += 1;
    res.end('document.documentElement.dataset.external = "ran";');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = `http://127.0.0.1:${server.address().port}/external`;
  let $;
  try {
    $ = load(`<!doctype html><html><head>
      <script>document.documentElement.dataset.inline = 'ran'</script>
      <script src="${address}"></script>
      <style>@import url("${address}");</style>
      <link rel="stylesheet" href="${address}">
      </head><body onload="document.documentElement.dataset.onLoad = 'ran'">
      <img src="${address}"><iframe src="${address}"></iframe>
      <table><tr><th>50 GB</th><td>1&nbsp;USD<sup>1</sup></td></tr></table>
      </body></html>`);
    assert.equal($('table tbody tr').length, 1);
    const cell = $('td').clone();
    cell.find('sup').remove();
    assert.equal(cell.text(), '1 USD');
    assert.equal($('td sup').length, 1);
    await delay(80);
    assert.equal($('html').attr('data-inline'), undefined);
    assert.equal($('html').attr('data-external'), undefined);
    assert.equal($('html').attr('data-on-load'), undefined);
    assert.equal(requests, 0);
  } finally {
    $?.close();
    await new Promise((resolve) => server.close(resolve));
  }
});

test('returns detached data from the reader and preserves its failure', () => {
  assert.deepEqual(readHTML('<div>日本 &amp; 中国</div>', ($) => ({ label: $('div').text() })),
    { label: '日本 & 中国' });
  assert.throws(() => readHTML('<p>example</p>', () => { throw new Error('parser rejection'); }), /parser rejection/);
});

test('excludes hidden fallback price markup from visible Apple lists', async () => {
  const html = await readFile(new URL('./fixtures/apple-prices.html', import.meta.url), 'utf8');
  const result = parseApplePrices(html);
  const fallback = `<h3 id="ap">Asia Pacific</h3>
    <h4 class="gb-header">Japan (JPY)</h4>
    <ul><li>50 GB: ¥100</li><li>200 GB: ¥200</li><li>2 TB: ¥300</li>
    <li>6 TB: ¥400</li><li>12 TB: ¥500</li></ul>
    <table><tr><td>Hidden obsolete prices</td></tr></table>`;
  for (const candidate of [
    html.replace('</body>', `<NoScript data-test="hidden">${fallback}</NoScript></body>`),
    html.replace('<body>', `<head><noscript>${fallback}</noscript></head><body>`),
  ]) {
    assert.deepEqual(parseApplePrices(candidate), result);
  }
  assert.throws(() => parseApplePrices(`<noscript>${fallback}</noscript>`), /parser|price|region/i);
  assert.equal(readHTML('<script>const s = "<noscript>"</script><p>visible</p>', ($) => $('p').text()), 'visible');
});
