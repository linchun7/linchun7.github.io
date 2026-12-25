import assert from 'node:assert/strict';
import { load } from '../../scripts/html-document.mjs';
import { publicationDateKey } from '../../data-contract.js';

// Shared by the committed-page test and synthetic updater regression tests.
export function assertPublishedDateProjection(html, payload) {
  const $ = load(html);
  const expectedDate = publicationDateKey(payload.source.publishedDate).replaceAll('-', '/');
  assert.equal($('#applePublishedDate').text(), expectedDate);
  assert.equal(
    JSON.parse($('#icloud-price-data').text()).prices.source.publishedDate,
    payload.source.publishedDate,
    'raw Apple observation remains preserved'
  );
}
