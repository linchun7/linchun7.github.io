import assert from 'node:assert/strict';
import test from 'node:test';
import { parseApplePrices } from '../scripts/parse-prices.mjs';

const CURRENT_TABLE_HTML = `<!doctype html>
<html lang="en">
  <body>
    <h3 id="nasalac">North America, South America, Latin America, and the Caribbean</h3>
    <table>
      <thead><tr><th>Country (Currency)</th><th>50 GB</th><th>200 GB</th><th>2 TB</th><th>6 TB</th><th>12 TB</th></tr></thead>
      <tbody>
        <tr><td>Bahamas²𝄒³ (USD)</td><td>$0.99</td><td>$3.49</td><td>$10.99</td><td>$32.99</td><td>$64.99</td></tr>
      </tbody>
    </table>
    <h3 id="emea">Europe, the Middle East, and Africa</h3>
    <table>
      <thead><tr><th>Country (Currency)</th><th>50 GB</th><th>200 GB</th><th>2 TB</th><th>6 TB</th><th>12 TB</th></tr></thead>
      <tbody>
        <tr><td>Euro<sup>3</sup> (Euro)</td><td>0.99 €</td><td>2.99 €</td><td>9.99 €</td><td>29.99 €</td><td>59.99 €</td></tr>
      </tbody>
    </table>
    <h3 id="ap">Asia Pacific</h3>
    <table>
      <thead><tr><th>Country (Currency)</th><th>50 GB</th><th>200 GB</th><th>2 TB</th><th>6 TB</th><th>12 TB</th></tr></thead>
      <tbody>
        <tr><td>China mainland<sup>3</sup> (CNY)</td><td>¥6</td><td>¥21</td><td>¥68</td><td>¥198</td><td>¥398</td></tr>
      </tbody>
    </table>
    <p>Published Date: September 15, 2026</p>
  </body>
</html>`;

test('parses Apple September 2026 table pricing through both association paths', () => {
  const parsed = parseApplePrices(CURRENT_TABLE_HTML);
  assert.equal(parsed.parser, 'cross-checked');
  assert.equal(parsed.parserStatus, 'Both DOM association paths agreed');
  assert.equal(parsed.sourcePublishedDate, 'September 15, 2026');
  assert.deepEqual(parsed.tiers.map(({ id }) => id), ['50GB', '200GB', '2TB', '6TB', '12TB']);
  assert.deepEqual(parsed.countries.map(({ country }) => country), ['Bahamas', 'Euro Zone', 'China mainland']);
  assert.equal(parsed.countries[0].plans['2TB'].price, 10.99);
  assert.equal(parsed.countries[1].currency, 'EUR');
  assert.equal(parsed.countries[2].plans['12TB'].price, 398);
});

test('keeps explicit confirmation mode for newly published table markets', () => {
  const html = CURRENT_TABLE_HTML.replace('Bahamas²𝄒³ (USD)', 'New Market² (USD)');
  assert.throws(() => parseApplePrices(html), /Unknown Apple country heading/);
  const parsed = parseApplePrices(html, { allowUnknownCountries: true });
  assert.equal(parsed.parser, 'cross-checked');
  assert.equal(parsed.countries[0].country, 'New Market');
});

test('fails closed on malformed table prices', () => {
  const html = CURRENT_TABLE_HTML.replace('<td>¥6</td>', '<td>¥-6</td>');
  assert.throws(() => parseApplePrices(html), /Unable to parse table price/);
});

test('fails closed on unsupported table storage units', () => {
  const html = CURRENT_TABLE_HTML.replaceAll('<th>12 TB</th>', '<th>12 PB</th>');
  assert.throws(() => parseApplePrices(html), /Unsupported Apple table storage tier/);
});

test('rejects incomplete regions, non-rectangular cells and changing interior headers', async (t) => {
  const { load } = await import('../scripts/html-document.mjs');
  const mutations = {
    'missing entire region table': ($) => $('table').first().remove(),
    'unrecognized region header': ($) => $('table').first().find('th').first().text('Market (Currency)'),
    'colspan changes physical meaning': ($) => $('table').first().find('td').eq(1).attr('colspan', '2'),
    'rowspan changes physical meaning': ($) => $('table').first().find('td').first().attr('rowspan', '0'),
    'missing price cell': ($) => $('table').first().find('td').last().remove(),
    'extra price cell': ($) => $('table').first().find('tbody tr').append('<td>$1</td>'),
    'duplicate country': ($) => $('table').first().find('tbody').append($('table').first().find('tbody tr').clone()),
    'changed interior tier header': ($) => {
      const header = $('table').first().find('thead tr').clone();
      header.children().eq(1).text('100 GB');
      $('table').first().find('tbody tr').after(header);
    },
    'reordered interior header': ($) => {
      const header = $('table').first().find('thead tr').clone();
      header.children().eq(1).before(header.children().eq(2));
      $('table').first().find('tbody tr').after(header);
    },
    'nested table': ($) => $('table').first().find('td').eq(1).append('<table><tr><td>$0.99</td></tr></table>')
  };
  for (const [name, mutate] of Object.entries(mutations)) {
    await t.test(name, () => {
      const $ = load(CURRENT_TABLE_HTML); mutate($);
      assert.throws(() => parseApplePrices($.html()), /table|Duplicate/);
    });
  }
});

test('independent row and column decoders preserve prices under wrappers, column permutations, footnotes and added tiers', async () => {
  const { load } = await import('../scripts/html-document.mjs');
  const baseline = parseApplePrices(CURRENT_TABLE_HTML);
  for (const order of [[1, 0, 4, 2, 3], [4, 3, 2, 1, 0], [0, 2, 4, 3, 1]]) {
    const $ = load(CURRENT_TABLE_HTML);
    $('table tr').each((_, row) => {
      const cells = $(row).children().toArray();
      $(row).empty().append(cells[0], ...order.map((i) => cells[i + 1]));
    });
    $('td, th').wrapInner('<div><span></span></div>');
    const result = parseApplePrices($.html());
    assert.equal(result.parser, 'cross-checked');
    for (const country of baseline.countries) {
      assert.deepEqual(result.countries.find((c) => c.country === country.country), country);
    }
    assert.deepEqual(result.tiers, baseline.tiers);
  }
  const $ = load(CURRENT_TABLE_HTML);
  $('table thead tr').append('<th>24 TB</th>');
  $('table tbody tr').append('<td>999.99<sup>3</sup></td>');
  $('table').each((_, table) => $(table).find('tbody tr').after($(table).find('thead tr').clone()));
  const result = parseApplePrices($.html());
  assert.equal(result.parser, 'cross-checked');
  assert.equal(result.tiers.at(-1).id, '24TB');
  assert.ok(result.countries.every((c) => c.plans['24TB'].price === 999.99));
});


test('accounts for every table in a pricing region rather than silently dropping an unfamiliar fragment', async (t) => {
  const { load } = await import('../scripts/html-document.mjs');
  for (const id of ['nasalac', 'emea', 'ap']) {
    for (const label of ['Market (Currency)', 'Country / Currency', '']) {
      await t.test(`${id}: ${label || 'missing header'}`, () => {
        const $ = load(CURRENT_TABLE_HTML);
        const table = $(`#${id}`).next('table');
        const fragment = table.clone();
        if (label) fragment.find('thead th').first().text(label);
        else fragment.find('thead').remove();
        table.after(fragment);
        assert.throws(() => parseApplePrices($.html()), /Unrecognized table inside Apple/);
      });
    }
  }
});

test('ignores unrelated tables outside explicitly bounded pricing sections', async () => {
  const { load } = await import('../scripts/html-document.mjs');
  const $ = load(CURRENT_TABLE_HTML);
  $('body').prepend('<h2>About iCloud+</h2><table><tr><td>Storage features</td></tr></table>');
  $('body').append('<h2>Billing information</h2><table><tr><td>Help topics</td></tr></table>');
  const parsed = parseApplePrices($.html());
  assert.equal(parsed.parser, 'cross-checked');
  assert.deepEqual(parsed.countries, parseApplePrices(CURRENT_TABLE_HTML).countries);
});


test('review: mixed table and legacy list pricing fails closed', () => {
  const legacy = `<h4 class="gb-header">New Market (USD)</h4><ul><li>50GB: $0.99</li><li>200GB: $2.99</li></ul>`;
  const variants = [
    CURRENT_TABLE_HTML.replace('<table>', `${legacy}<table>`),
    CURRENT_TABLE_HTML.replace('</table>', `</table>${legacy}`),
    CURRENT_TABLE_HTML.replace('</body>', `${legacy}</body>`),
    CURRENT_TABLE_HTML.replace('</body>', `${legacy.replaceAll('<ul>', '<ol>').replaceAll('</ul>', '</ol>')}</body>`)
  ];
  for (const html of variants) {
    assert.notEqual(html, CURRENT_TABLE_HTML, 'mixed fixture insertion must change HTML');
    assert.throws(() => parseApplePrices(html, { allowUnknownCountries: true }), /Mixed Apple pricing layouts/);
  }
  const unrelated = CURRENT_TABLE_HTML.replace('</body>', '<ul><li>Learn about iCloud</li><li>Contact Apple Support</li></ul></body>');
  assert.notEqual(unrelated, CURRENT_TABLE_HTML);
  assert.deepEqual(parseApplePrices(unrelated), parseApplePrices(CURRENT_TABLE_HTML));
});

test('review: mixed layouts account for malformed and table-wrapped storage lists', () => {
  for (const tag of ['ul', 'ol']) {
    for (const label of ['50 GB', '50<sup>1</sup> GB', '1 PB: $999.99', '50 GiB: $0.99', '50GB: $0.99']) {
      const list = `<h4 class="gb-header">New Market (USD)</h4><${tag}><li>${label}</li></${tag}>`;
      for (const fragment of [list, `<h2>More regions</h2><table><tr><td>${list}</td></tr></table>`]) {
        const html = CURRENT_TABLE_HTML.replace('</body>', `${fragment}</body>`);
        assert.notEqual(html, CURRENT_TABLE_HTML, 'fixture insertion must change HTML');
        assert.throws(() => parseApplePrices(html, { allowUnknownCountries: true }), /Mixed Apple pricing layouts/, fragment);
      }
    }
    const help = `<${tag}><li>Learn about iCloud</li><li>Contact Apple Support</li><li>How to use your 50 GB plan</li></${tag}>`;
    for (const fragment of [help, `<h2>Billing information</h2><table><tr><td>${help}</td></tr></table>`]) {
      const html = CURRENT_TABLE_HTML.replace('</body>', `${fragment}</body>`);
      assert.notEqual(html, CURRENT_TABLE_HTML, 'help fixture insertion must change HTML');
      assert.deepEqual(parseApplePrices(html), parseApplePrices(CURRENT_TABLE_HTML));
    }
  }
});

test('live Apple About feature lists are not unexplained market prices', () => {
  // Triggering structure observed at https://support.apple.com/en-us/108047 on 2026-09-30.
  const features = ['50 GB', '200 GB', '2 TB, 6 TB, or 12 TB'].map((capacity) => (
    `<h3 class="gb-header">iCloud+ with ${capacity} storage</h3><ul role="list" class="list gb-list">`
    + `<li role="listitem" class="gb-list_item"><p class="gb-paragraph">${capacity} of storage</p></li>`
    + '<li><p>iCloud Private Relay</p></li><li><p>Hide My Email</p></li></ul>'
  )).join('');
  const intro = `<h2 class="gb-header">About iCloud+</h2>${features}<h2>iCloud+ pricing</h2>`;
  const html = CURRENT_TABLE_HTML.replace('<body>', `<body>${intro}`);
  assert.deepEqual(parseApplePrices(html), parseApplePrices(CURRENT_TABLE_HTML));

  for (const label of [
    '50 GB', '1 PB: $999.99', '50 GiB: $0.99', '50GB: $0.99',
    '$0.99 per month', 'USD 0.99/month', '0,99 €',
    '0.99 USD/month', '<span>USD</span> <span>0.99/month</span>'
  ]) {
    const withPrice = html.replace('<li><p>iCloud Private Relay</p></li>', `<li>${label}</li>`);
    assert.throws(() => parseApplePrices(withPrice), /Mixed Apple pricing layouts/, label);
  }
  for (const changed of [
    html.replace('About iCloud+', 'More regions'),
    html.replace('iCloud+ with 50 GB storage', 'New Market (USD)'),
    html.replace('50 GB of storage', '200 GB of storage'),
    html.replace('iCloud+ with 50 GB storage', 'iCloud+ with 50 GB: $0.99 storage').replace('50 GB of storage', '50 GB: $0.99 of storage'),
    html.replace('<ul role="list"', '<h4>New Market (USD)</h4><ul role="list"')
  ]) {
    assert.throws(() => parseApplePrices(changed), /Mixed Apple pricing layouts/);
  }
  const unrelatedAmount = html.replace('</body>', '<h2>Billing examples</h2><ul><li>Example: $0.99 per month</li></ul></body>');
  assert.deepEqual(parseApplePrices(unrelatedAmount), parseApplePrices(CURRENT_TABLE_HTML));
});

test('rejects ambiguous mixed grouping in the current Apple table format', () => {
  for (const text of ['$12,345.678', '$1.234,567', '$1,234’567']) {
    assert.throws(() => parseApplePrices(CURRENT_TABLE_HTML.replace('$3.49', () => text)), /Unable to parse table price/, text);
  }
  for (const text of ['$1,234.56', '$1.234,56']) {
    assert.equal(parseApplePrices(CURRENT_TABLE_HTML.replace('$3.49', () => text)).countries[0].plans['200GB'].price, 1234.56);
  }
});


test('keeps current price-table data unchanged when an obsolete fallback table is hidden in noscript', () => {
  const visible = parseApplePrices(CURRENT_TABLE_HTML);
  const hiddenTable = CURRENT_TABLE_HTML.match(/<table>[\s\S]*?<\/table>/)[0];
  const withFallback = CURRENT_TABLE_HTML.replace('</body>', `<noscript>${hiddenTable}</noscript></body>`);
  assert.deepEqual(parseApplePrices(withFallback), visible);
});
