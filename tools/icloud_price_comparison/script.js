import {
  canonicalTierDefinition,
  MINIMUM_CAUSE_LABELS,
  validateMinimumHistoryPayload,
  displayedPublishedDate,
  isValidPublishedDate,
  publicationDateKey,
  validatePayload,
  assertValidatedPriceHistoryConsistency,
  visiblePublicationEntries
} from './data-contract.js?v=607d62c4';
let createIcons = null;
import { foldPublicationCountryRenames, marketSearchPriority, matchesMarketSearch, normalizeMarketSearchText, REGION_LABELS, resolveMarketSearchScope, VALID_REGIONS } from './data-model.js?v=01a1592e';

const REQUEST_TIMEOUT_MS = 8_000;
const ANALYTICS_ID = 'G-K2S9L4CHNP';
const DEFAULT_SORT_TIER = '200GB';
const FIXED_PRICE_TABLE_COLUMN_COUNT = 2;
const MAX_RESPONSE_BYTES = Object.freeze({
  'history.json': 8 * 1024 * 1024,
  'minimum-history.json': 8 * 1024 * 1024
});
const MAX_SEARCH_QUERY_CODE_POINTS = 160;
const URL_STATE_REGIONS = new Set(VALID_REGIONS);
const initialUrlState = new URLSearchParams(location.search);
const initialQuery = boundedSearchQuery(initialUrlState.get('q') ?? '');
const sanitizedInitialUrl = createSanitizedStateUrl();
replaceUrlState(sanitizedInitialUrl);
const initialSortKey = initialUrlState.get('sort') === 'country' ? 'country' : 'tier';
const initialSortDirection = initialUrlState.get('dir') === 'desc' ? 'desc' : 'asc';

const state = {
  data: null,
  history: null,
  historyCompatible: false,
  sortTier: canonicalUrlTier(initialUrlState.get('tier')) ?? DEFAULT_SORT_TIER,
  query: initialQuery,
  region: canonicalUrlRegion(initialUrlState.get('region')) ?? 'all',
  sortKey: initialSortKey,
  sortDirection: initialSortDirection,
  activeCountry: null,
  historyTier: DEFAULT_SORT_TIER,
  minimumPrices: {},
  minimumCountries: {},
  dataFreshness: null,
  minimumCuesEnabled: true,
  eventsBound: false,
  historyStatus: 'idle',
  publishedDatePending: false,
  historyRequestId: 0,
  historyPromise: null,
  historyReturnFocus: null,
  historyReturnCountry: null,
  historyFocusSession: 0,
  publishedDateReturnFocus: null,
  publishedDateFocusSession: 0,
  renderFrame: null,
  scrollFrame: null,
  minimumHighlightTimer: null
};

const elements = {
  historyTierControl: document.querySelector('#historyTierControl'),
  mobileTierControl: document.querySelector('#mobileTierControl'),
  searchInput: document.querySelector('#searchInput'),
  regionSelect: document.querySelector('#regionSelect'),
  resultSummary: document.querySelector('#resultSummary'),
  rankingScopeNote: document.querySelector('#rankingScopeNote'),
  rankHeaderLabel: document.querySelector('#rankHeaderLabel'),
  loadStatus: document.querySelector('#loadStatus'),
  loadStatusText: document.querySelector('#loadStatusText'),
  retryButton: document.querySelector('#retryButton'),
  workspace: document.querySelector('.workspace'),
  workspaceToolbar: document.querySelector('.workspace-toolbar'),
  backToTableButton: document.querySelector('#backToTableButton'),
  minimumSummary: document.querySelector('#minimumSummary'),
  overviewTitle: document.querySelector('#overviewTitle'),
  overviewNote: document.querySelector('.overview-note'),
  fxStatus: document.querySelector('#fxStatus'),
  publishedDateButton: document.querySelector('#publishedDateButton'),
  applePublishedDate: document.querySelector('#applePublishedDate'),
  updatedAt: document.querySelector('#updatedAt'),
  marketCount: document.querySelector('#marketCount'),
  currencyCount: document.querySelector('#currencyCount'),
  tierCount: document.querySelector('#tierCount'),
  dataStatus: document.querySelector('.data-status'),
  priceRows: document.querySelector('#priceRows'),
  historyDialog: document.querySelector('#historyDialog'),
  historyTitle: document.querySelector('#historyTitle'),
  historySubtitle: document.querySelector('#historySubtitle'),
  historyLocalPrice: document.querySelector('#historyLocalPrice'),
  historyCnyPrice: document.querySelector('#historyCnyPrice'),
  historyEventCount: document.querySelector('#historyEventCount'),
  historyRows: document.querySelector('#historyRows'),
  historyMarketNotes: document.querySelectorAll('#historyDialog [data-history-market-note]'),
  publishedDateDialog: document.querySelector('#publishedDateDialog'),
  closePublishedDate: document.querySelector('#closePublishedDate'),
  publishedDateDialogCurrent: document.querySelector('#publishedDateDialogCurrent'),
  publishedDateRows: document.querySelector('#publishedDateRows')
};

const numberFormatter = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 });
const moneyFormatter = new Intl.NumberFormat('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const percentFormatter = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 });
const dateFormatter = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric', month: '2-digit', day: '2-digit', timeZone: 'UTC'
});
const beijingDateTimeFormatter = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit',
  minute: '2-digit', hour12: false, timeZone: 'Asia/Shanghai'
});
const beijingDateFormatter = new Intl.DateTimeFormat('en', {
  year: 'numeric', month: '2-digit', day: '2-digit', timeZone: 'Asia/Shanghai'
});
const collator = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' });
let analyticsScheduled = false;
let staticSnapshotDomDowngraded = false;
let staticTimePresentation = null;
const staticSnapshotMeta = document.querySelector('meta[name="icloud-price-snapshot"]');
const staticSnapshotGeneratedAt = staticSnapshotMeta?.content ?? null;
const hasStaticSnapshot = /^\d{4}-\d{2}-\d{2}T/.test(staticSnapshotGeneratedAt ?? '')
  && /^[a-f0-9]{64}$/.test(staticSnapshotMeta?.dataset.fingerprint ?? '');

async function loadIcons() {
  try {
    ({ createIcons } = await import('./vendor/lucide-subset.js?v=6198768d'));
    refreshIcons();
  } catch (error) {
    console.warn(`图标加载失败：${error.message}`);
  }
}

function refreshIcons() {
  if (!createIcons) return;
  try {
    createIcons({ attrs: { 'stroke-width': 1.8 } });
  } catch (error) {
    console.warn(`图标加载失败：${error.message}`);
  }
}

function analyticsTag() {
  globalThis.dataLayer = globalThis.dataLayer || [];
  globalThis.dataLayer.push(arguments);
}

function boundedSearchQuery(value) {
  return [...String(value).slice(0, MAX_SEARCH_QUERY_CODE_POINTS * 2)]
    .slice(0, MAX_SEARCH_QUERY_CODE_POINTS)
    .join('');
}

function canonicalUrlTier(value) {
  if (typeof value !== 'string' || value.length > 32) return null;
  return canonicalTierDefinition(value)?.id === value ? value : null;
}

function canonicalUrlRegion(value) {
  return URL_STATE_REGIONS.has(value) ? value : null;
}

function serializePriceStateUrl(url, { sortTier, sortKey, sortDirection, region }) {
  const serialized = new URL(url);
  const tier = canonicalUrlTier(sortTier);
  const canonicalRegion = canonicalUrlRegion(region);

  serialized.search = '';
  if (tier !== null) serialized.searchParams.set('tier', tier);
  if (sortKey === 'country') serialized.searchParams.set('sort', 'country');
  if (sortDirection === 'desc') serialized.searchParams.set('dir', 'desc');
  if (canonicalRegion !== null) serialized.searchParams.set('region', canonicalRegion);
  if (serialized.hash && serialized.hash !== '#priceWorkspace') serialized.hash = '';
  return serialized;
}

function createSanitizedStateUrl() {
  const url = new URL(location.href);
  const serialized = serializePriceStateUrl(url, {
    sortTier: canonicalUrlTier(url.searchParams.get('tier')) ?? DEFAULT_SORT_TIER,
    sortKey: url.searchParams.get('sort') === 'country' ? 'country' : 'tier',
    sortDirection: url.searchParams.get('dir') === 'desc' ? 'desc' : 'asc',
    region: canonicalUrlRegion(url.searchParams.get('region')) ?? 'all'
  });
  return serialized;
}

function loadAnalytics() {
  if (document.querySelector('script[data-analytics-loader]')) return;
  const analyticsUrl = createSanitizedStateUrl();
  analyticsTag('js', new Date());
  analyticsTag('config', ANALYTICS_ID, {
    page_location: analyticsUrl.href,
    allow_google_signals: false,
    allow_ad_personalization_signals: false
  });
  const script = document.createElement('script');
  script.async = true;
  script.fetchPriority = 'low';
  script.dataset.analyticsLoader = 'true';
  script.src = `https://www.googletagmanager.com/gtag/js?id=${encodeURIComponent(ANALYTICS_ID)}`;
  document.head.append(script);
}

function scheduleAnalytics() {
  if (analyticsScheduled) return;
  analyticsScheduled = true;
  const scheduleWhenIdle = () => {
    if ('requestIdleCallback' in globalThis) {
      globalThis.requestIdleCallback(loadAnalytics, { timeout: 3_000 });
    } else {
      globalThis.setTimeout(loadAnalytics, 1_500);
    }
  };
  if (document.readyState === 'complete') scheduleWhenIdle();
  else globalThis.addEventListener('load', scheduleWhenIdle, { once: true });
}

function setLoadStatus(message, { error = false, retry = error, hidden = false } = {}) {
  if (!elements.loadStatus || !elements.loadStatusText) return;
  elements.loadStatusText.textContent = message;
  elements.loadStatus.classList.toggle('is-error', error);
  elements.loadStatus.hidden = hidden;
  if (elements.retryButton) elements.retryButton.hidden = !retry;
  const busy = !hidden && !error && !retry;
  const spinner = elements.loadStatus.querySelector('.spinner');
  if (spinner) spinner.style.display = busy ? '' : 'none';
  elements.workspace?.setAttribute('aria-busy', String(busy));
}

function setFiltersDisabled(disabled) {
  elements.searchInput.disabled = disabled;
  elements.regionSelect.disabled = disabled;
  if (elements.backToTableButton) elements.backToTableButton.disabled = disabled;
  document.querySelectorAll('button[data-sort], button[data-sort-tier], #publishedDateButton, #mobileTierControl button, .country-history-button, .minimum-card').forEach((button) => {
    button.disabled = disabled;
  });
}

async function readBoundedJsonResponse(response, fileName) {
  const maximumBytes = MAX_RESPONSE_BYTES[fileName];
  if (!maximumBytes) throw new Error(`不支持的数据文件：${fileName}`);
  const declaredLength = response.headers.get('content-length');
  if (/^\d+$/.test(declaredLength ?? '') && Number(declaredLength) > maximumBytes) {
    await response.body?.cancel().catch(() => {});
    throw new Error(`${fileName} 超过允许大小`);
  }

  const chunks = [];
  let receivedBytes = 0;
  if (response.body?.getReader) {
    const reader = response.body.getReader();
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        receivedBytes += value.byteLength;
        if (receivedBytes > maximumBytes) {
          throw new Error(`${fileName} 超过允许大小`);
        }
        chunks.push(value);
      }
    } catch (error) {
      await reader.cancel().catch(() => {});
      throw error;
    } finally {
      reader.releaseLock();
    }
  } else {
    const value = new Uint8Array(await response.arrayBuffer());
    receivedBytes = value.byteLength;
    if (receivedBytes > maximumBytes) throw new Error(`${fileName} 超过允许大小`);
    chunks.push(value);
  }

  const bytes = new Uint8Array(receivedBytes);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  let text;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new Error(`${fileName} 不是有效的 UTF-8`);
  }
  return JSON.parse(text);
}

function formatDate(value) {
  if (!value) return '--';
  return dateFormatter
    .format(new Date(`${value.slice(0, 10)}T00:00:00Z`));
}

function formatBeijingDateTime(value) {
  if (!value) return '--';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '--';
  return beijingDateTimeFormatter.format(date);
}

function formatBeijingDate(value) {
  if (!value) return '--';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '--';
  const parts = beijingDateFormatter.formatToParts(date);
  const part = (type) => parts.find((entry) => entry.type === type)?.value;
  return `${part('year')}-${part('month')}-${part('day')}`;
}

function formatPublishedDate(value) {
  if (!value) return '--';
  const text = String(value).trim().replace(/^published\s+date\s*:?\s*/i, '');
  const dateOnly = text.match(/^([A-Za-z]+)\s+(\d{1,2}),\s*(\d{4})$/);
  const date = dateOnly
    ? new Date(`${dateOnly[1]} ${dateOnly[2]}, ${dateOnly[3]} 00:00:00 UTC`)
    : new Date(text);
  if (Number.isNaN(date.getTime())) return text;
  return dateFormatter.format(date);
}

async function fetchJson(fileName, { forceRefresh = false } = {}) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const response = await fetch(`./data/${fileName}`, {
      cache: forceRefresh ? 'reload' : 'default',
      redirect: 'error',
      signal: controller.signal
    });
    if (!response.ok) throw new Error(`${response.status} ${response.statusText}`);
    return validatePayload(fileName, await readBoundedJsonResponse(response, fileName));
  } finally {
    controller.abort();
    clearTimeout(timeout);
  }
}

function readEmbeddedSnapshot() {
  const nodes = document.querySelectorAll('#icloud-price-data');
  const node = nodes[0];
  if (nodes.length !== 1 || node.tagName !== 'SCRIPT' || node.type !== 'application/json') {
    throw new Error('页面价格数据缺失');
  }
  const text = node.textContent;
  if (new TextEncoder().encode(text).byteLength > 1024 * 1024) throw new Error('页面价格数据超过允许大小');
  const snapshot = JSON.parse(text);
  if (!snapshot || snapshot.schemaVersion !== 1 || Object.keys(snapshot).sort().join(',') !== 'prices,publishedDate,schemaVersion') {
    throw new Error('页面价格数据格式无效');
  }
  const data = validatePayload('prices.json', snapshot.prices);
  if (!hasStaticSnapshot || data.generatedAt !== staticSnapshotGeneratedAt) throw new Error('页面价格数据版本不一致');
  if (typeof snapshot.publishedDate !== 'string' || snapshot.publishedDate.length > 100
    || !isValidPublishedDate(snapshot.publishedDate)
    || publicationDateKey(snapshot.publishedDate) > formatBeijingDate(data.generatedAt)) {
    throw new Error('页面发布日期无效');
  }
  return { data, publishedDate: snapshot.publishedDate };
}

export function classifyPriceFreshness(data) {
  // Wall time is checked at publication, never against the visitor's device clock.
  if (!Number.isFinite(Date.parse(data?.generatedAt))) return { status: 'unusable', reason: 'invalid-time' };
  return { status: 'fresh', reason: null };
}

function validatePriceFreshness(data) {
  const freshness = classifyPriceFreshness(data);
  if (freshness.status === 'unusable') throw new Error('价格数据生成时间无效');
  return freshness;
}

function staticDomMatchesPayload(data) {
  if (!hasStaticSnapshot || data.generatedAt !== staticSnapshotGeneratedAt) return false;
  // Safety downgrades remove badges/ranks from static DOM; a recovered snapshot must rebuild them.
  if (staticSnapshotDomDowngraded || !state.minimumCuesEnabled) return false;
  const tierIds = [...document.querySelectorAll('.price-table thead th[data-tier]')].map(({ dataset }) => dataset.tier);
  if (tierIds.length !== data.tiers.length || tierIds.some((id, index) => id !== data.tiers[index].id)) return false;
  const rows = [...elements.priceRows.querySelectorAll('tr')];
  if (rows.length !== data.countries.length
    || new Set(rows.map((row) => row.dataset.marketId)).size !== data.countries.length) return false;
  const defaultTier = data.tiers.find(({ id }) => id === DEFAULT_SORT_TIER) ?? data.tiers[0];
  const orderedCountries = [...data.countries].sort((first, second) => (
    first.plans[defaultTier.id].cnyRank - second.plans[defaultTier.id].cnyRank
    || first.marketId.localeCompare(second.marketId, 'en')
  ));
  if (rows.some((row, index) => row.dataset.marketId !== orderedCountries[index].marketId)) return false;
  const countries = new Map(data.countries.map((country) => [country.marketId, country]));
  return rows.every((row) => {
    const country = countries.get(row.dataset.marketId);
    if (!country) return false;
    const displayName = country.nameZh || country.country;
    const secondaryName = country.nameZh && country.nameZh !== country.country
      ? `${country.country} · ${country.currency}`
      : country.currency;
    if (row.querySelector('.country-name')?.textContent !== displayName
      || row.querySelector('.country-name-en')?.textContent !== secondaryName) return false;
    if (row.dataset.cnyRanks !== data.tiers.map(({ id }) => country.plans[id].cnyRank).join(',')) return false;
    const rank = String(country.plans[defaultTier.id].cnyRank);
    if (row.cells.length !== data.tiers.length + FIXED_PRICE_TABLE_COLUMN_COUNT
      || row.cells[0].textContent.trim() !== rank
      || row.cells[0].classList.contains('rank-top') !== (Number(rank) <= 3)
      || row.querySelector('.mobile-rank')?.textContent !== rank
      || row.querySelector('.mobile-rank-sr')?.textContent !== `全球价格排名第 ${rank}`) return false;
    const cells = [...row.querySelectorAll('.price-cell')];
    return cells.length === data.tiers.length && cells.every((cell, index) => {
      const tierId = data.tiers[index].id;
      if (cell.dataset.tier !== tierId) return false;
      const plan = country.plans[tierId];
      const isMinimum = plan.cnyRank === 1;
      return cell.classList.contains('is-minimum') === isMinimum
        && cell.querySelectorAll('.minimum-badge').length === (isMinimum ? 1 : 0)
        && (!isMinimum || cell.querySelector('.minimum-badge').textContent === '最低')
        && cell.querySelector('.price-amount')?.textContent === moneyFormatter.format(plan.cnyPrice)
        && cell.querySelector('.price-local')?.textContent === plan.formattedPrice;
    });
  });
}

function reconcileStaticTierState() {
  if (!hasStaticSnapshot
    || (state.sortTier === DEFAULT_SORT_TIER && state.sortDirection === 'asc')
    || state.sortKey !== 'tier'
    || state.query
    || state.region !== 'all') return false;

  const tier = canonicalTierDefinition(state.sortTier);
  const tierIds = [...document.querySelectorAll('th[data-tier]')].map(({ dataset }) => dataset.tier);
  const tierIndex = tierIds.indexOf(state.sortTier);
  const rankedRows = [...elements.priceRows.querySelectorAll('tr[data-market-id]')].map((row) => {
    const rank = Number(row.dataset.cnyRanks?.split(',')[tierIndex]);
    return Number.isSafeInteger(rank) && rank > 0 ? { rank, row } : null;
  });
  if (!tier || tierIndex < 0 || !rankedRows.length || rankedRows.some((entry) => entry === null)) return false;

  rankedRows.sort((first, second) => {
    const comparison = first.rank - second.rank;
    if (comparison !== 0) return state.sortDirection === 'asc' ? comparison : -comparison;
    return first.row.dataset.marketId.localeCompare(second.row.dataset.marketId, 'en');
  });
  elements.priceRows.append(...rankedRows.map(({ row }) => row));
  for (const { rank, row } of rankedRows) {
    const rankCell = row.cells[0];
    rankCell.textContent = String(rank);
    rankCell.classList.toggle('rank-top', state.minimumCuesEnabled && state.sortDirection === 'asc' && rank <= 3);
    const mobileRank = row.querySelector('.mobile-rank');
    if (mobileRank) mobileRank.textContent = String(rank);
    const mobileRankSr = row.querySelector('.mobile-rank-sr');
    if (mobileRankSr) mobileRankSr.textContent = `全球价格排名第 ${rank}`;
  }
  const direction = state.sortDirection === 'asc' ? '从低到高' : '从高到低';
  elements.resultSummary.textContent = `${rankedRows.length} 个地区 · ${tier.label} ${direction}`;
  renderSortHeaders({ refresh: false });
  updateTierPresentation();
  for (const cell of elements.priceRows.querySelectorAll('.price-cell[data-tier]')) {
    cell.classList.toggle('is-sorted', cell.dataset.tier === state.sortTier);
  }
  return true;
}

function calculateMinimumPrices() {
  state.minimumPrices = {};
  state.minimumCountries = {};
  if (!state.minimumCuesEnabled) return;
  for (const { id } of state.data.tiers) {
    const minimumCountries = state.data.countries
      .filter((country) => country.plans[id].cnyRank === 1)
      .sort((first, second) => first.marketId.localeCompare(second.marketId, 'en'));
    state.minimumCountries[id] = minimumCountries;
    state.minimumPrices[id] = minimumCountries[0]?.plans[id].cnyPrice ?? null;
  }
}

function renderMinimumSummary() {
  if (!elements.minimumSummary) return;
  if (!state.minimumCuesEnabled) {
    const unavailable = document.createElement('p');
    unavailable.className = 'minimum-unavailable cache-stale-notice';
    unavailable.textContent = '数据时间异常，暂不作为当前价格展示。';
    elements.minimumSummary.replaceChildren(unavailable);
    elements.minimumSummary.setAttribute('aria-busy', 'false');
    return;
  }
  const fragment = document.createDocumentFragment();
  for (const tier of state.data.tiers) {
    const winners = state.minimumCountries[tier.id] ?? [];
    const winnerNames = winners.map((winner) => winner.nameZh || winner.country);
    const countryName = winnerNames.length > 3
      ? `${winnerNames.slice(0, 3).join('、')}等 ${winnerNames.length} 个地区`
      : winnerNames.join('、') || '暂无地区';
    const item = document.createElement('button');
    item.type = 'button';
    item.className = 'minimum-card';
    item.dataset.tier = tier.id;
    const marketId = winners[0]?.marketId;
    if (marketId) item.dataset.marketId = marketId;
    item.title = `查看 ${tier.label} 全球最低价地区`;

    const tierLabel = document.createElement('span');
    tierLabel.className = 'minimum-tier-label';
    tierLabel.textContent = tier.label;
    const country = document.createElement('strong');
    country.className = 'minimum-country';
    country.textContent = countryName;
    const price = document.createElement('small');
    price.className = 'minimum-price';
    price.textContent = formatConverted(state.minimumPrices[tier.id], '¥');
    const action = document.createElement('span');
    action.className = 'visually-hidden';
    action.textContent = '，按该容量从低到高排序并在价格表中定位';
    item.append(tierLabel, country, price, action);
    item.addEventListener('click', () => focusMinimumCountry(tier.id, marketId));
    fragment.append(item);
  }
  elements.minimumSummary.replaceChildren(fragment);
  elements.minimumSummary.setAttribute('aria-busy', 'false');
}

function formatConverted(value, symbol) {
  return value == null ? '暂无汇率' : `${symbol}${moneyFormatter.format(value)}`;
}

function createTierButtons(container, selectedTier, handler) {
  const active = document.activeElement;
  const focusedTier = active instanceof HTMLElement && container.contains(active)
    ? active.dataset.tier
    : null;
  container.replaceChildren();
  container.style.setProperty('--tier-count', String(state.data.tiers.length));
  for (const tier of state.data.tiers) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = tier.label;
    button.dataset.tier = tier.id;
    button.setAttribute('aria-pressed', String(tier.id === selectedTier));
    button.addEventListener('click', () => handler(tier.id));
    container.append(button);
  }
  if (focusedTier) {
    const buttons = [...container.querySelectorAll('button[data-tier]')];
    const target = buttons.find((button) => button.dataset.tier === focusedTier)
      ?? buttons.find((button) => button.dataset.tier === selectedTier);
    target?.focus({ preventScroll: true });
  }
}

function populateFilters() {
  elements.regionSelect.querySelectorAll('option:not([value="all"])').forEach((option) => option.remove());
  const regions = [...new Set(state.data.countries.map(({ region }) => region))];
  if (state.region !== 'all' && !regions.includes(state.region)) state.region = 'all';

  for (const region of regions) {
    const option = document.createElement('option');
    option.value = region;
    option.textContent = REGION_LABELS[region] || region;
    elements.regionSelect.append(option);
  }
  elements.regionSelect.value = state.region;
  elements.searchInput.value = state.query;
}

function renderTierHeaders() {
  const row = document.querySelector('.price-table thead tr');
  if (!row) return;
  row.querySelectorAll('[data-tier-placeholder]').forEach((header) => header.remove());
  row.querySelectorAll('th[data-tier-header]').forEach((header) => header.remove());
  for (const tier of state.data.tiers) {
    const header = document.createElement('th');
    header.dataset.tierHeader = 'true';
    header.dataset.tier = tier.id;
    header.classList.toggle('is-active-tier', tier.id === state.sortTier);
    header.scope = 'col';
    header.setAttribute('aria-sort', 'none');
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.sortTier = tier.id;
    button.textContent = `${tier.label} / 月 `;
    const icon = document.createElement('i');
    icon.dataset.lucide = 'arrow-up-down';
    icon.setAttribute('aria-hidden', 'true');
    button.append(icon);
    header.append(button);
    row.append(header);
    button.addEventListener('click', () => setTierSort(tier.id));
  }
}

function renderHistoryHeaders() {
  const header = elements.historyRows.closest('table')?.querySelector('#historyTierHeader');
  if (!header) return;
  header.textContent = state.data.tiers.find(({ id }) => id === state.historyTier)?.label ?? state.historyTier;
}

function normalizedSearchQuery() {
  return normalizeMarketSearchText(state.query);
}

function filteredCountries() {
  const query = normalizedSearchQuery();
  const searchScope = resolveMarketSearchScope(state.data.countries, query);
  return state.data.countries.filter((country) => (
    matchesMarketSearch(country, query, searchScope)
    && (state.region === 'all' || country.region === state.region)
  ));
}

function sortValue(country) {
  if (state.sortKey === 'country') return country.nameZh || country.country;
  return country.plans[state.sortTier].cnyRank ?? Number.POSITIVE_INFINITY;
}

function sortedCountries() {
  const query = normalizedSearchQuery();
  return filteredCountries().sort((a, b) => {
    const aIdentityPriority = marketSearchPriority(a, query);
    const bIdentityPriority = marketSearchPriority(b, query);
    if (aIdentityPriority !== bIdentityPriority) return bIdentityPriority - aIdentityPriority;

    const first = sortValue(a);
    const second = sortValue(b);
    const comparison = typeof first === 'string' ? collator.compare(first, second) : first - second;
    if (comparison !== 0) return state.sortDirection === 'asc' ? comparison : -comparison;
    return a.marketId.localeCompare(b.marketId, 'en');
  });
}

function createCell(text, className) {
  const cell = document.createElement('td');
  cell.textContent = text;
  if (className) cell.className = className;
  return cell;
}

function mobileRankAccessibilityText(displayedRank) {
  if (displayedRank === '—') return '排名暂不可用';
  return state.sortKey === 'country'
    ? `当前列表序号第 ${displayedRank}`
    : `全球价格排名第 ${displayedRank}`;
}

function createPriceCell(country, tierId) {
  const plan = country.plans[tierId];
  const cny = plan.cnyPrice;
  const cell = document.createElement('td');
  cell.className = 'price-cell';
  cell.dataset.tier = tierId;
  cell.classList.toggle('is-active-tier', state.sortTier === tierId);
  if (state.sortKey === 'tier' && state.sortTier === tierId) cell.classList.add('is-sorted');
  const isMinimum = state.minimumCuesEnabled
    && plan.cnyRank === 1;
  if (isMinimum) cell.classList.add('is-minimum');

  const converted = document.createElement('strong');
  converted.className = 'price-cny';
  if (cny == null) {
    converted.textContent = '--';
  } else {
    const symbol = document.createElement('span');
    symbol.className = 'price-symbol';
    symbol.textContent = '¥';
    const amount = document.createElement('span');
    amount.className = 'price-amount';
    amount.textContent = moneyFormatter.format(cny);
    if (isMinimum) {
      const badge = document.createElement('span');
      badge.className = 'minimum-badge';
      badge.textContent = '最低';
      badge.title = '按人民币换算后的全球最低标价';
      converted.append(badge);
    }
    converted.append(symbol, amount);
  }
  const local = document.createElement('span');
  local.className = 'price-local';
  local.textContent = plan.formattedPrice;
  cell.append(converted, local);
  return cell;
}

function alignActiveTierColumn() {
  if (state.sortKey !== 'tier' || matchMedia('(max-width: 1100px)').matches) return;
  requestAnimationFrame(() => {
    const scroller = document.querySelector('.table-scroll');
    if (scroller.scrollWidth <= scroller.clientWidth) return;
    const activeHeader = document.querySelector(`button[data-sort-tier="${state.sortTier}"]`)?.closest('th');
    if (activeHeader) activeHeader.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  });
}

function renderTable({ alignTierColumn = true } = {}) {
  const countries = sortedCountries();
  const fragment = document.createDocumentFragment();
  const tier = state.data.tiers.find(({ id }) => id === state.sortTier);
  const direction = state.sortDirection === 'asc' ? '从低到高' : '从高到低';
  const filtered = Boolean(state.query.trim() || state.region !== 'all');
  const countLabel = state.query.trim() ? `找到 ${countries.length} 个地区` : `${countries.length} 个地区`;
  const regionLabel = state.region === 'all' ? null : REGION_LABELS[state.region] || state.region;
  const sortLabel = state.sortKey === 'country'
    ? `按名称${state.sortDirection === 'asc' ? '排序' : '倒序'}`
    : `${tier.label} ${direction}`;
  elements.resultSummary.textContent = [regionLabel, countLabel, sortLabel].filter(Boolean).join(' · ');
  updateRankingPresentation({ filtered });

  if (!countries.length) {
    const row = document.createElement('tr');
    const cell = createCell('没有符合当前条件的结果', 'empty-cell');
    cell.colSpan = state.data.tiers.length + FIXED_PRICE_TABLE_COLUMN_COUNT;
    row.append(cell);
    fragment.append(row);
  } else {
    countries.forEach((country, index) => {
      const row = document.createElement('tr');
      row.dataset.marketId = country.marketId;

      const displayedRank = state.dataFreshness?.status === 'unusable'
        ? '—'
        : (state.sortKey === 'tier' ? country.plans[state.sortTier].cnyRank : index + 1);
      const rank = createCell(String(displayedRank), state.minimumCuesEnabled && displayedRank <= 3 && state.sortKey === 'tier' && state.sortDirection === 'asc' ? 'rank-top' : '');
      const nameCell = document.createElement('td');
      const historyButton = document.createElement('button');
      historyButton.type = 'button';
      historyButton.className = 'country-history-button';
      historyButton.disabled = state.dataFreshness?.status === 'unusable';
      const displayName = country.nameZh || country.country;
      const secondaryName = country.nameZh && country.nameZh !== country.country
        ? `${country.country} · ${country.currency}`
        : country.currency;
      const name = document.createElement('span');
      name.className = 'country-name';
      name.textContent = displayName;
      historyButton.append(name);
      const mobileRank = document.createElement('span');
      mobileRank.className = 'mobile-rank';
      mobileRank.setAttribute('aria-hidden', 'true');
      mobileRank.textContent = state.sortKey === 'country' && displayedRank !== '—'
        ? `序${displayedRank}`
        : String(displayedRank);
      historyButton.append(mobileRank);
      const mobileRankSr = document.createElement('span');
      mobileRankSr.className = 'mobile-rank-sr visually-hidden';
      mobileRankSr.textContent = mobileRankAccessibilityText(displayedRank);
      historyButton.append(mobileRankSr);
      if (secondaryName) {
        const nameEn = document.createElement('span');
        nameEn.className = 'country-name-en';
        nameEn.textContent = secondaryName;
        historyButton.append(nameEn);
      }
      const affordance = document.createElement('span');
      affordance.className = 'history-affordance';
      affordance.setAttribute('aria-hidden', 'true');
      affordance.textContent = '›';
      const historyAction = document.createElement('span');
      historyAction.className = 'visually-hidden';
      historyAction.textContent = '，查看价格历史';
      historyButton.append(affordance, historyAction);
      nameCell.append(historyButton);

      row.append(rank, nameCell, ...state.data.tiers.map(({ id }) => createPriceCell(country, id)));
      fragment.append(row);
    });
  }

  elements.priceRows.replaceChildren(fragment);
  bindRenderedPriceRows();
  updateTierPresentation();
  if (alignTierColumn) {
    alignActiveTierColumn();
  }
}

function bindRenderedPriceRows() {
  for (const row of elements.priceRows.querySelectorAll('tr[data-market-id]')) {
    if (row.dataset.interactive === 'true') continue;
    const country = state.data?.countries.find(({ marketId }) => marketId === row.dataset.marketId);
    const historyButton = row.querySelector('.country-history-button');
    if (!country || !historyButton || historyButton.disabled) continue;
    row.dataset.interactive = 'true';
    historyButton.addEventListener('click', (event) => {
      event.stopPropagation();
      openHistory(country, historyButton);
    });
    row.addEventListener('click', (event) => {
      if (event.target.closest('button, a, input, select')) return;
      openHistory(country, historyButton);
    });
  }
}

function updateRankingPresentation({ filtered = Boolean(state.query.trim() || state.region !== 'all') } = {}) {
  const unusable = state.dataFreshness?.status === 'unusable';
  const tierRanking = state.sortKey === 'tier';
  const notes = [];
  if (unusable) notes.push('排名暂不可用。');
  if (!unusable && filtered && tierRanking) notes.push('筛选结果中的排名仍对应全部地区。');
  if (elements.rankingScopeNote) {
    elements.rankingScopeNote.textContent = notes.join(' ');
    elements.rankingScopeNote.hidden = notes.length === 0;
  }
  if (!elements.rankHeaderLabel) return;
  if (!tierRanking) {
    elements.rankHeaderLabel.replaceChildren();
    const visible = document.createElement('span');
    visible.setAttribute('aria-hidden', 'true');
    visible.textContent = '序号';
    const accessible = document.createElement('span');
    accessible.className = 'visually-hidden';
    accessible.textContent = '当前列表序号';
    elements.rankHeaderLabel.append(visible, accessible);
    return;
  }
  if (unusable) {
    elements.rankHeaderLabel.textContent = '排名暂不可用';
    return;
  }
  elements.rankHeaderLabel.replaceChildren();
  const visible = document.createElement('span');
  visible.setAttribute('aria-hidden', 'true');
  visible.textContent = '排名';
  const accessible = document.createElement('span');
  accessible.className = 'visually-hidden';
  accessible.textContent = '全球参考排名';
  elements.rankHeaderLabel.append(visible, accessible);
}

function renderSortHeaders({ refresh = true } = {}) {
  document.querySelectorAll('button[data-sort], button[data-sort-tier]').forEach((button) => {
    const header = button.closest('th');
    const active = button.dataset.sort === 'country'
      ? state.sortKey === 'country'
      : state.sortKey === 'tier' && button.dataset.sortTier === state.sortTier;
    header.setAttribute('aria-sort', active ? (state.sortDirection === 'asc' ? 'ascending' : 'descending') : 'none');
    const icon = header.querySelector('i, svg');
    if (icon) {
      const replacement = document.createElement('i');
      replacement.dataset.lucide = active ? (state.sortDirection === 'asc' ? 'arrow-up' : 'arrow-down') : 'arrow-up-down';
      replacement.setAttribute('aria-hidden', 'true');
      icon.replaceWith(replacement);
    }
  });
  if (refresh) refreshIcons();
}

function setCountrySort() {
  if (state.sortKey === 'country') state.sortDirection = state.sortDirection === 'asc' ? 'desc' : 'asc';
  else {
    state.sortKey = 'country';
    state.sortDirection = 'asc';
  }
  updateUrlState();
  renderSortHeaders();
  renderTable();
}

function setTierSort(tier, { forceAscending = false, alignTierColumn = true } = {}) {
  if (!forceAscending && state.sortKey === 'tier' && state.sortTier === tier) {
    state.sortDirection = state.sortDirection === 'asc' ? 'desc' : 'asc';
  } else {
    state.sortKey = 'tier';
    state.sortTier = tier;
    state.sortDirection = 'asc';
  }
  updateUrlState();
  renderMobileTierButtons();
  renderSortHeaders();
  renderTable({ alignTierColumn });
}

function renderHistoryTierButtons() {
  createTierButtons(elements.historyTierControl, state.historyTier, (tier) => {
    state.historyTier = tier;
    renderHistoryTierButtons();
    renderHistoryContent();
  });
}

function compactHistorySeries(events, tier) {
  const result = [];
  for (const event of events) {
    const value = Number.isFinite(event.plans[tier]) ? event.plans[tier] : null;
    if (!result.length && value === null) continue;
    const previous = result.at(-1);
    const previousValue = previous && Number.isFinite(previous.plans[tier]) ? previous.plans[tier] : null;
    if (!previous || event.currency !== previous.currency || value !== previousValue) result.push(event);
  }
  return result;
}

function renderLocalPriceWithTrend(plan, country, changedSeries) {
  elements.historyLocalPrice.replaceChildren(document.createTextNode(`${plan.formattedPrice} / 月`));
  if (changedSeries.length < 2) return;

  const previous = changedSeries.at(-2);
  const trend = document.createElement('span');
  trend.className = 'price-trend';
  if (previous.currency !== country.currency) {
    trend.classList.add('is-neutral');
    trend.textContent = '（币种已变更）';
    trend.title = `上一次记录使用 ${previous.currency}`;
  } else {
    const previousPrice = previous.plans[state.historyTier];
    if (!Number.isFinite(previousPrice)) {
      trend.classList.add('is-neutral');
      trend.textContent = '（恢复提供）';
      trend.title = '上次记录未提供该容量，不能直接计算涨跌幅';
      elements.historyLocalPrice.append(trend);
      return;
    }
    const changePercent = ((plan.price - previousPrice) / previousPrice) * 100;
    const isIncrease = changePercent > 0;
    const absoluteChangePercent = Math.abs(changePercent);
    const percentLabel = absoluteChangePercent < 0.01
      ? '< 0.01'
      : percentFormatter.format(absoluteChangePercent);
    trend.classList.add(isIncrease ? 'is-up' : 'is-down');
    trend.textContent = `（${isIncrease ? '↑' : '↓'} ${percentLabel}%）`;
    trend.title = `与上一次当地月费相比${isIncrease ? '上涨' : '下降'} ${percentLabel}%`;
  }
  elements.historyLocalPrice.append(trend);
}

function renderHistoryRows(record, { currentSnapshot = false } = {}) {
  renderHistoryHeaders();
  elements.historyRows.replaceChildren();
  const changedSeries = compactHistorySeries(record.events, state.historyTier);
  [...changedSeries].reverse().forEach((event) => {
    const row = document.createElement('tr');
    row.append(createCell(`${formatDate(event.observedAt)}${currentSnapshot ? '（当前快照）' : ''}`), createCell(event.currency, 'currency-code'));
    row.append(createCell(Number.isFinite(event.plans[state.historyTier]) ? numberFormatter.format(event.plans[state.historyTier]) : '—'));
    elements.historyRows.append(row);
  });
}

function getHistoryRecord(country) {
  const record = state.history?.markets?.[country.marketId];
  if (record?.events?.length) return record;
  return {
    nameZh: country.nameZh,
    region: country.region,
    events: [{
      observedAt: formatBeijingDate(state.data.generatedAt),
      currency: country.currency,
      plans: Object.fromEntries(state.data.tiers.map(({ id }) => [id, country.plans[id].price]))
    }]
  };
}

function refreshOpenHistoryViews() {
  renderPublishedDateHistory();
  if (state.activeCountry && elements.historyDialog.open) {
    renderHistorySubtitle(state.activeCountry, getHistoryRecord(state.activeCountry));
    renderHistoryContent();
  }
}

function ensureHistoryLoaded() {
  if (state.historyStatus === 'ready') return Promise.resolve(state.history);
  if (state.historyStatus === 'loading' && state.historyPromise) return state.historyPromise;
  const requestId = state.historyRequestId + 1;
  state.historyRequestId = requestId;
  state.historyStatus = 'loading';
  refreshOpenHistoryViews();
  const request = fetchJson('history.json')
    .then(async (historyData) => {
      if (requestId !== state.historyRequestId) return null;
      try {
        // state.data came from readEmbeddedSnapshot; fetchJson validated history.
        assertValidatedPriceHistoryConsistency(state.data, historyData);
      } catch {
        historyData = await fetchJson('history.json', { forceRefresh: true });
        if (requestId !== state.historyRequestId) return null;
        assertValidatedPriceHistoryConsistency(state.data, historyData);
      }
      if (state.history && Date.parse(historyData.updatedAt) < Date.parse(state.history.updatedAt)) {
        throw new Error('历史响应早于已读取记录');
      }
      state.history = historyData;
      state.historyCompatible = true;
      state.historyStatus = 'ready';
      refreshOpenHistoryViews();
      return historyData;
    })
    .catch((error) => {
      if (requestId !== state.historyRequestId) return null;
      state.historyStatus = 'unavailable';
      console.warn(`价格历史刷新失败，保留已读取记录：${error.message}`);
      refreshOpenHistoryViews();
      return null;
    })
    .finally(() => {
      if (requestId === state.historyRequestId) state.historyPromise = null;
    });
  state.historyPromise = request;
  return request;
}

function getPublishedDateHistory() {
  return visiblePublicationEntries(state.history?.sourcePublishedDates);
}

function countryDisplayName(entry) {
  const current = state.data?.countries?.find(({ country }) => country === entry.country);
  return current?.nameZh || entry.nameZh || entry.country;
}

function changedCountryDetails(entry) {
  const details = [];
  if (entry.fromCurrency !== entry.toCurrency) details.push(`币种 ${entry.fromCurrency}→${entry.toCurrency}`);
  if (entry.fromRegion !== entry.toRegion) {
    const fromRegion = REGION_LABELS[entry.fromRegion] || entry.fromRegion;
    const toRegion = REGION_LABELS[entry.toRegion] || entry.toRegion;
    details.push(`所属分区 ${fromRegion}→${toRegion}`);
  }
  for (const tierChange of entry.tiers || []) {
    const tier = state.data.tiers.find(({ id }) => id === tierChange.id);
    const from = Number.isFinite(tierChange.from) ? `${numberFormatter.format(tierChange.from)} ${entry.fromCurrency}` : '无';
    const to = Number.isFinite(tierChange.to) ? `${numberFormatter.format(tierChange.to)} ${entry.toCurrency}` : '无';
    details.push(`${tier?.label || tierChange.id} ${from}→${to}`);
  }
  return details.join('；');
}

function createPublishedDateChangesCell(changes, isInitial = false) {
  const displayChanges = foldPublicationCountryRenames(changes, state.data?.countries ?? []);
  const cell = document.createElement('td');
  cell.className = 'published-change-cell';
  if (isInitial || !changes) {
    cell.textContent = '首次记录';
    return cell;
  }

  const appendGroup = (label, content) => {
    const group = document.createElement('div');
    group.className = 'published-change-group';
    const heading = document.createElement('strong');
    heading.className = 'published-change-heading';
    heading.textContent = `${label}：`;
    group.append(heading, document.createTextNode(content));
    cell.append(group);
  };

  if (displayChanges.addedTiers?.length) {
    appendGroup('新增容量', displayChanges.addedTiers.map(({ label, id }) => label || id).join('、'));
  }
  if (displayChanges.removedTiers?.length) {
    appendGroup('移除容量', displayChanges.removedTiers.map(({ label, id }) => label || id).join('、'));
  }
  if (displayChanges.renamedCountries?.length) {
    appendGroup('地区名称变化', displayChanges.renamedCountries
      .map(({ from, to, nameZh }) => `${nameZh}（${from} → ${to}）`)
      .join('、'));
  }
  if (displayChanges.addedCountries?.length) {
    appendGroup('新增地区', displayChanges.addedCountries.map(countryDisplayName).join('、'));
  }
  if (displayChanges.removedCountries?.length) {
    appendGroup('移除地区', displayChanges.removedCountries.map(countryDisplayName).join('、'));
  }
  if (displayChanges.changedCountries?.length) {
    const groupedChanges = new Map();
    for (const entry of displayChanges.changedCountries) {
      const labels = [];
      if ((entry.tiers || []).length) labels.push('价格');
      if (entry.fromCurrency !== entry.toCurrency) labels.push('币种');
      if (entry.fromRegion !== entry.toRegion) labels.push('所属分区');
      const label = labels.length ? `${labels.join('、')}变化` : '其他变化';
      if (!groupedChanges.has(label)) groupedChanges.set(label, []);
      groupedChanges.get(label).push(entry);
    }
    for (const [label, entries] of groupedChanges) {
      const group = document.createElement('div');
      group.className = 'published-change-group published-change-country-group';
      const heading = document.createElement('strong');
      heading.className = 'published-change-heading';
      heading.textContent = `${label}：`;
      group.append(heading);
      for (const entry of entries) {
        const line = document.createElement('div');
        line.className = 'published-change-country';
        const country = document.createElement('strong');
        country.textContent = countryDisplayName(entry);
        line.append(document.createTextNode('• '), country, document.createTextNode(`（${changedCountryDetails(entry)}）`));
        group.append(line);
      }
      cell.append(group);
    }
  }
  if (!cell.childElementCount) cell.textContent = '无可展示的实质变化';
  return cell;
}

function renderPublishedDateHistory() {
  if (!state.data || !elements.applePublishedDate) return;
  const entries = getPublishedDateHistory();
  if (state.history) {
    const latest = displayedPublishedDate(state.history);
    if (latest) {
      elements.applePublishedDate.textContent = formatPublishedDate(latest);
      state.publishedDatePending = !state.historyCompatible;
    } else if (state.publishedDatePending && !elements.applePublishedDate.textContent.trim()) {
      elements.applePublishedDate.textContent = '暂无可展示日期';
    }
  } else if (state.publishedDatePending && !elements.applePublishedDate.textContent.trim()) {
    elements.applePublishedDate.textContent = '—';
  }
  elements.publishedDateDialogCurrent.textContent = elements.applePublishedDate.textContent || '--';
  elements.publishedDateRows.replaceChildren();

  if (!state.history) {
    const row = document.createElement('tr');
    const message = state.historyStatus === 'loading'
      ? '发布日期记录正在读取'
      : '暂时无法读取发布日期记录';
    const cell = createCell(message, 'empty-cell');
    cell.colSpan = 2;
    row.append(cell);
    elements.publishedDateRows.append(row);
    return;
  }

  if (!entries.length) {
    const row = document.createElement('tr');
    const cell = createCell('暂无页面发布日期记录', 'empty-cell');
    cell.colSpan = 2;
    row.append(cell);
    elements.publishedDateRows.append(row);
    return;
  }

  [...entries].reverse().forEach((entry) => {
    const row = document.createElement('tr');
    row.append(
      createCell(formatPublishedDate(entry.publishedDate)),
      createPublishedDateChangesCell(entry.changes, entry.kind === 'initial')
    );
    elements.publishedDateRows.append(row);
  });
}

function openPublishedDateHistory() {
  state.publishedDateFocusSession += 1;
  state.publishedDateReturnFocus = elements.publishedDateButton;
  void ensureHistoryLoaded();
  renderPublishedDateHistory();
  state.publishedDateReturnFocus?.focus({ preventScroll: true });
  elements.resetPublishedDateBackdrop?.();
  elements.publishedDateDialog.showModal();
}

function renderHistorySubtitle(country, record) {
  const accepted = state.history?.markets?.[country.marketId]?.events?.length;
  const historyState = accepted && !state.historyCompatible
    ? ` · 记录截至 ${formatBeijingDateTime(state.history.updatedAt)}`
    : !accepted && state.historyStatus === 'loading' ? ' · 正在读取…'
      : !accepted && state.historyStatus === 'unavailable' ? ' · 历史暂无法读取' : '';
  const start = accepted ? ` · 记录自 ${formatDate(record.events[0].observedAt)}` : '';
  elements.historySubtitle.textContent = `${country.country} · ${REGION_LABELS[country.region] || country.region}${start}${historyState}`;
}
function renderHistoryContent() {
  const country = state.activeCountry;
  elements.historyMarketNotes.forEach(note => {
    note.hidden = note.dataset.historyMarketNote !== country.marketId;
  });
  const record = getHistoryRecord(country);
  const plan = country.plans[state.historyTier];
  const cny = plan.cnyPrice;
  const changedSeries = compactHistorySeries(record.events, state.historyTier);

  renderLocalPriceWithTrend(plan, country, state.historyCompatible ? changedSeries : []);
  elements.historyCnyPrice.textContent = formatConverted(cny, '¥');
  const hasAcceptedHistory = Boolean(state.history?.markets?.[country.marketId]?.events?.length);
  elements.historyEventCount.textContent = hasAcceptedHistory ? `${Math.max(changedSeries.length - 1, 0)} 次` : '—';
  renderHistoryRows(record, { currentSnapshot: !hasAcceptedHistory });
}

function openHistory(country, returnFocus = null) {
  if (state.dataFreshness?.status === 'unusable') return;
  void ensureHistoryLoaded();
  const record = getHistoryRecord(country);
  state.activeCountry = country;
  state.historyReturnFocus = returnFocus?.isConnected ? returnFocus
    : [...elements.priceRows.querySelectorAll('tr[data-market-id]')]
      .find(row => row.dataset.marketId === country.marketId)?.querySelector('.country-history-button') ?? null;
  state.historyReturnCountry = country.marketId;
  state.historyFocusSession += 1;
  state.historyTier = state.sortTier;
  elements.historyTitle.textContent = country.nameZh || country.country;
  renderHistorySubtitle(country, record);
  renderHistoryTierButtons();
  renderHistoryContent();
  // Row cells and programmatic clicks need not focus the semantic trigger.
  // Prime native dialog restoration without scrolling the price table.
  state.historyReturnFocus?.focus({ preventScroll: true });
  elements.resetHistoryBackdrop?.();
  elements.historyDialog.showModal();
}

function syncActiveHistoryCountry() {
  const activeMarketId = state.activeCountry?.marketId;
  if (!activeMarketId) return;
  const currentCountry = state.data.countries.find(({ marketId }) => marketId === activeMarketId);
  if (!currentCountry) {
    state.activeCountry = null;
    if (elements.historyDialog.open) elements.historyDialog.close();
    return;
  }

  state.activeCountry = currentCountry;
  if (!elements.historyDialog.open) return;
  elements.historyTitle.textContent = currentCountry.nameZh || currentCountry.country;
  const record = getHistoryRecord(currentCountry);
  renderHistorySubtitle(currentCountry, record);
  renderHistoryTierButtons();
  renderHistoryContent();
}


function replaceUrlState(url) {
  if (url.href === location.href) return;
  try {
    history.replaceState(null, '', url);
  } catch (error) {
    console.warn(`地址同步失败：${error.message}`);
  }
}

function updateUrlState() {
  const url = serializePriceStateUrl(location.href, {
    sortTier: state.sortTier,
    sortKey: state.sortKey,
    sortDirection: state.sortDirection,
    region: state.region
  });
  replaceUrlState(url);
}

function renderMobileTierButtons() {
  if (!elements.mobileTierControl || !state.data) return;
  createTierButtons(elements.mobileTierControl, state.sortTier, (tier) => {
    setTierSort(tier, { forceAscending: true });
  });
}

function updateTierPresentation() {
  document.querySelectorAll('.price-table [data-tier]').forEach((element) => {
    element.classList.toggle('is-active-tier', element.dataset.tier === state.sortTier);
  });
}

function scheduleQueryRender(value) {
  const query = boundedSearchQuery(value);
  state.query = query;
  elements.searchInput.value = query;
  updateUrlState();
  if (state.renderFrame) cancelAnimationFrame(state.renderFrame);
  state.renderFrame = requestAnimationFrame(() => {
    state.renderFrame = null;
    renderTable();
  });
}

function clearMinimumHighlight() {
  if (state.minimumHighlightTimer !== null) {
    clearTimeout(state.minimumHighlightTimer);
    state.minimumHighlightTimer = null;
  }

  elements.priceRows
    .querySelectorAll('tr.is-highlighted')
    .forEach((row) => {
      row.classList.remove('is-highlighted');
    });
}

function focusMinimumCountry(tierId, marketId) {
  if (!state.data || !tierId || !marketId) return;

  const tierExists = state.data.tiers.some(
    ({ id }) => id === tierId
  );

  const marketExists = state.data.countries.some(
    (country) => country.marketId === marketId
  );

  if (!tierExists || !marketExists) return;

  if (state.renderFrame) {
    cancelAnimationFrame(state.renderFrame);
    state.renderFrame = null;
  }

  state.query = '';
  state.region = 'all';

  elements.searchInput.value = '';
  elements.regionSelect.value = 'all';

  setTierSort(tierId, {
    forceAscending: true,
    alignTierColumn: false
  });

  revealMinimumTarget(tierId, marketId);
}

function revealMinimumTarget(tierId, marketId) {
  if (!marketId) return false;

  const row = [
    ...elements.priceRows.querySelectorAll(
      'tr[data-market-id]'
    )
  ].find(
    (item) => item.dataset.marketId === marketId
  );

  if (!row) return false;

  const targetCell = row.querySelector(
    `.price-cell[data-tier="${tierId}"]`
  );

  if (!targetCell) return false;

  clearMinimumHighlight();

  row.classList.add('is-highlighted');

  row.scrollIntoView({
    behavior: 'auto',
    block: 'center',
    inline: 'nearest'
  });

  const historyButton =
    row.querySelector('.country-history-button');

  historyButton?.focus({
    preventScroll: true
  });

  state.minimumHighlightTimer = setTimeout(() => {
    row.classList.remove('is-highlighted');

    if (state.minimumHighlightTimer !== null) {
      state.minimumHighlightTimer = null;
    }
  }, 1800);

  return true;
}

function setBackToTableVisible(visible) {
  if (!elements.backToTableButton) return;
  elements.backToTableButton.classList.toggle('is-visible', visible);
  elements.backToTableButton.setAttribute('aria-hidden', String(!visible));
  elements.backToTableButton.tabIndex = visible ? 0 : -1;
}

function updateBackToTableButton() {
  if (!elements.workspaceToolbar || !elements.workspace || !state.data) {
    setBackToTableVisible(false);
    return;
  }
  const toolbarRect = elements.workspaceToolbar.getBoundingClientRect();
  const workspaceRect = elements.workspace.getBoundingClientRect();
  const buttonHasFocus = document.activeElement === elements.backToTableButton;
  setBackToTableVisible(buttonHasFocus || (toolbarRect.bottom < 8 && workspaceRect.bottom > 120));
}

function scheduleBackToTableUpdate() {
  if (state.scrollFrame) return;
  state.scrollFrame = requestAnimationFrame(() => {
    state.scrollFrame = null;
    updateBackToTableButton();
  });
}

// The static table remains readable if its interactive payload is damaged.
// Only invalid timestamp formats remove current-price cues; device time and age are never limits.
function protectStaticSnapshotTime() {
  const freshness = classifyPriceFreshness({ generatedAt: staticSnapshotGeneratedAt });
  state.dataFreshness = freshness;
  if (freshness.status !== 'unusable') {
    if (staticTimePresentation) {
      for (const [key, saved] of Object.entries(staticTimePresentation)) {
        elements[key].replaceChildren(...[...saved.childNodes].map((node) => node.cloneNode(true)));
        elements[key].hidden = saved.hidden;
      }
      staticTimePresentation = null;
      staticSnapshotDomDowngraded = false;
      state.minimumCuesEnabled = true;
    }
    // This restores only readable HTML. A damaged embedded payload still leaves
    // controls disabled and the explicit page-reload error visible.
    return;
  }
  if (!staticTimePresentation) {
    staticTimePresentation = Object.fromEntries(
      ['minimumSummary', 'priceRows', 'updatedAt', 'rankHeaderLabel', 'rankingScopeNote']
        .filter((key) => elements[key]).map((key) => [key, elements[key].cloneNode(true)])
    );
  }
  state.minimumCuesEnabled = false;
  staticSnapshotDomDowngraded = true;
  document.querySelectorAll('.minimum-badge').forEach((badge) => badge.remove());
  document.querySelectorAll('.is-minimum, .rank-top').forEach((element) => element.classList.remove('is-minimum', 'rank-top'));
  renderMinimumSummary();
  updateRankingPresentation({ filtered: false });
  elements.priceRows.querySelectorAll('tr[data-market-id] > td:first-child, .mobile-rank').forEach((element) => { element.textContent = '—'; });
  elements.priceRows.querySelectorAll('.mobile-rank-sr').forEach((element) => { element.textContent = '排名暂不可用'; });
  if (elements.rankHeaderLabel) elements.rankHeaderLabel.textContent = '排名暂不可用';
  elements.updatedAt.textContent = '数据时间异常，暂不作为当前价格展示。';
}

function normalizeCurrentPriceFreshnessUi() {
  const freshness = state.dataFreshness;
  state.minimumCuesEnabled = freshness.status === 'fresh';
  if (elements.overviewTitle) {
    elements.overviewTitle.textContent = '各容量全球最低价';
  }
  if (elements.overviewNote) {
    elements.overviewNote.textContent = '按人民币换算，方便比较不同地区价格。';
  }
  const dataUpdatedAt = formatBeijingDateTime(state.data.generatedAt);
  const fxUpdatedAt = formatBeijingDateTime(state.data.fx.fetchedAt);
  const fxStale = state.data.fx.stale === true;
  elements.updatedAt.textContent = `更新于 ${dataUpdatedAt}${fxStale ? ' · 沿用上次汇率' : ''}`;
  elements.updatedAt.title = '北京时间';
  elements.fxStatus.textContent = `${fxStale ? '汇率沿用：' : '汇率更新：'}${fxUpdatedAt}`;
  elements.dataStatus.classList.remove('is-error', 'is-stale');
  updateRankingPresentation();
}

function renderCurrentPriceFreshness() {
  normalizeCurrentPriceFreshnessUi();
  calculateMinimumPrices();
  renderSortHeaders({ refresh: false });
  renderMinimumSummary();
  renderTable();
  updateUrlState();
  scheduleBackToTableUpdate();
  refreshIcons();
  renderMinimumHistory();
}

function applyPriceData(data) {
  const freshness = classifyPriceFreshness(data);
  if (freshness.status === 'unusable') throw new Error(`价格数据不可用：${freshness.reason}`);
  state.data = data;
  if (!state.data.tiers.some(({ id }) => id === state.sortTier)) {
    state.sortTier = state.data.tiers.find(({ id }) => id === DEFAULT_SORT_TIER)?.id || state.data.tiers[0].id;
  }
  state.historyTier = state.sortTier;
  syncActiveHistoryCountry();
  populateFilters();
  bindEvents();
  setFiltersDisabled(false);
  elements.marketCount.textContent = `${state.data.countries.length} 个地区`;
  elements.currencyCount.textContent = `${new Set(state.data.countries.map(({ currency }) => currency)).size} 种`;
  elements.tierCount.textContent = `${state.data.tiers.length} 档`;
  renderTierHeaders();
  renderMobileTierButtons();
  renderPublishedDateHistory();
  state.dataFreshness = freshness;
  renderCurrentPriceFreshness();
  elements.workspace.classList.add('price-ui-ready');
}

function hydrateStaticPriceData(data) {
  const freshness = classifyPriceFreshness(data);
  if (freshness.status === 'unusable') throw new Error(`价格数据不可用：${freshness.reason}`);
  state.data = data;
  state.dataFreshness = freshness;
  if (!state.data.tiers.some(({ id }) => id === state.sortTier)) {
    state.sortTier = state.data.tiers.find(({ id }) => id === DEFAULT_SORT_TIER)?.id || state.data.tiers[0].id;
  }
  state.historyTier = state.sortTier;
  populateFilters();
  bindEvents();
  renderTierHeaders();
  calculateMinimumPrices();
  // Rebuild this small projection from validated data; do not trust static
  // card prices or navigation attributes while retaining the larger table.
  renderMinimumSummary();
  elements.marketCount.textContent = `${state.data.countries.length} 个地区`;
  elements.currencyCount.textContent = `${new Set(state.data.countries.map(({ currency }) => currency)).size} 种`;
  elements.tierCount.textContent = `${state.data.tiers.length} 档`;
  renderMobileTierButtons();
  renderPublishedDateHistory();
  setFiltersDisabled(false);
  bindRenderedPriceRows();
  const preferredTier = state.data.tiers.find(({ id }) => id === DEFAULT_SORT_TIER)?.id || state.data.tiers[0].id;
  if (freshness.status !== 'fresh' || state.query || state.region !== 'all' || state.sortKey !== 'tier' || state.sortTier !== preferredTier || state.sortDirection !== 'asc') {
    renderCurrentPriceFreshness();
  } else {
    normalizeCurrentPriceFreshnessUi();
    renderSortHeaders({ refresh: false });
    updateTierPresentation();
    refreshIcons();
  }
  updateUrlState();
  elements.workspace.classList.add('price-ui-ready');
}

const DIALOG_FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])'
].join(',');

function trapDialogFocus(dialog, event) {
  if (event.key !== 'Tab' || !dialog.open) return;
  const focusable = [...dialog.querySelectorAll(DIALOG_FOCUSABLE_SELECTOR)].filter((element) => {
    const style = getComputedStyle(element);
    return !element.hidden && style.display !== 'none' && style.visibility !== 'hidden' && element.getClientRects().length > 0;
  });
  if (!focusable.length) {
    event.preventDefault();
    dialog.focus();
    return;
  }

  const first = focusable[0];
  const last = focusable.at(-1);
  const active = document.activeElement;
  if (event.shiftKey && (active === first || !dialog.contains(active))) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && (active === last || !dialog.contains(active))) {
    event.preventDefault();
    first.focus();
  }
}

function usableDialogFocusTarget(element) {
  if (!(element instanceof HTMLElement) || !element.isConnected
    || element.matches(':disabled') || element.closest('[hidden], [inert]')) return false;
  const style = getComputedStyle(element);
  return style.display !== 'none' && style.visibility !== 'hidden' && element.getClientRects().length > 0;
}

function focusDialogTarget(candidates, fallback) {
  for (const target of [...candidates, fallback]) {
    if (!usableDialogFocusTarget(target)) continue;
    target.focus({ preventScroll: true });
    if (document.activeElement === target) return;
  }
}

function dialogReturnFocusWasMoved(dialog) {
  if (document.querySelector('dialog[open]')) return true;
  const active = document.activeElement;
  return active !== document.body && active !== document.documentElement
    && !dialog.contains(active) && usableDialogFocusTarget(active);
}

function bindDialogBackdropDismiss(dialog, close) {
  let pointerGesture = null;
  const reset = () => { pointerGesture = null; };
  const outside = event => {
    if (event.target !== dialog) return false;
    const bounds = dialog.getBoundingClientRect();
    return event.clientX < bounds.left || event.clientX > bounds.right
      || event.clientY < bounds.top || event.clientY > bounds.bottom;
  };
  dialog.addEventListener('pointerdown', event => {
    pointerGesture = event.isPrimary && event.button === 0
      ? { pointerId: event.pointerId, startedOutside: outside(event), endedOutside: false }
      : null;
  });
  dialog.addEventListener('pointerup', event => {
    if (!pointerGesture || pointerGesture.pointerId !== event.pointerId) { reset(); return; }
    // Click can target the down/up common ancestor and floor its coordinates.
    // Use the matched pointerup's actual position and current dialog bounds.
    pointerGesture.endedOutside = event.isPrimary && event.button === 0 && outside(event);
  });
  dialog.addEventListener('pointercancel', reset);
  // Native HTML dragging can suppress pointer cancellation/up in the UA.
  dialog.addEventListener('dragstart', reset);
  dialog.addEventListener('dragend', reset);
  dialog.addEventListener('click', event => {
    const gesture = pointerGesture;
    reset();
    // A touch gesture may produce a compatibility click with a different ID.
    // Identity is established by the paired primary pointerdown/pointerup.
    if (gesture?.startedOutside && gesture.endedOutside
      && event.target === dialog && event.detail > 0) close();
  });
  dialog.addEventListener('close', () => {
    if (!dialog.open) reset();
  });
  // A new opening must not inherit a held pointer gesture from an old session.
  return reset;
}

function handoffMinimumHistoryFocus(control, unavailable, allowFilter = true) {
  const dialog = minimumHistoryUi.dialog;
  if (!unavailable || !dialog?.open || document.activeElement !== control) return;
  const filter = dialog.querySelector('select');
  focusDialogTarget([allowFilter && filter !== control ? filter : null,
    dialog.querySelector('#closeMinimumHistory')], null);
}

function restoreDialogFocusAfterClose(dialog, restore, isCurrent = () => true) {
  requestAnimationFrame(() => {
    // Native close or a subsequent user action may already have moved focus.
    // Never steal it from another control or a newly opened dialog.
    if (!isCurrent() || dialogReturnFocusWasMoved(dialog)) return;
    restore();
  });
}

function bindEvents() {
  if (state.eventsBound) return;
  state.eventsBound = true;
  // Native dialog/script restoration may inherit :focus-visible from the
  // dialog. Track input only to style country triggers; never move/clear focus.
  document.addEventListener('pointerdown', () => {
    document.documentElement.dataset.countryHistoryPointer = 'true';
  }, { capture: true, passive: true });
  // Assistive activation can dispatch a click without any preceding keydown.
  document.addEventListener('click', (event) => {
    if (event.detail === 0) delete document.documentElement.dataset.countryHistoryPointer;
  }, { capture: true });
  document.addEventListener('keydown', (event) => {
    // Escape dismisses the dialog without changing the latest input mode.
    if (['Shift', 'Control', 'Alt', 'Meta', 'Escape'].includes(event.key)) return;
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    delete document.documentElement.dataset.countryHistoryPointer;
  }, { capture: true });
  // Recheck snapshot format before interactions without reading the visitor clock.
  // Do not check inside render functions, which integrity recovery itself calls.
  const currentPriceControls = [
    '#searchInput', '#regionSelect', 'button[data-sort]', 'button[data-sort-tier]',
    '#mobileTierControl button', '.minimum-card', '#priceRows tr[data-market-id]',
    '#publishedDateButton', '#historyTierControl button'
  ].join(',');
  const guardPriceInteraction = (event) => {
    if (!(event.target instanceof Element) || !event.target.closest(currentPriceControls)) return;
    recheckSnapshotClock();
    if (state.dataFreshness?.status !== 'unusable') return;
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  for (const type of ['click', 'input', 'change']) {
    document.addEventListener(type, guardPriceInteraction, { capture: true });
  }
  elements.searchInput.addEventListener('input', (event) => scheduleQueryRender(event.target.value));
  elements.regionSelect.addEventListener('change', (event) => {
    state.region = event.target.value;
    updateUrlState();
    renderTable();
  });
  document.querySelector('button[data-sort="country"]').addEventListener('click', setCountrySort);
  elements.backToTableButton?.addEventListener('click', () => {
    elements.workspaceToolbar.scrollIntoView({
      behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
      block: 'start'
    });
    elements.workspace.focus({ preventScroll: true });
  });
  document.querySelector('#closeHistory').addEventListener('click', () => elements.historyDialog.close());
  elements.resetHistoryBackdrop = bindDialogBackdropDismiss(elements.historyDialog, () => elements.historyDialog.close());
  elements.historyDialog.addEventListener('keydown', (event) => trapDialogFocus(elements.historyDialog, event));
  elements.publishedDateButton.addEventListener('click', openPublishedDateHistory);
  elements.closePublishedDate.addEventListener('click', () => elements.publishedDateDialog.close());
  elements.resetPublishedDateBackdrop = bindDialogBackdropDismiss(elements.publishedDateDialog, () => elements.publishedDateDialog.close());
  elements.publishedDateDialog.addEventListener('keydown', (event) => trapDialogFocus(elements.publishedDateDialog, event));
  elements.historyDialog.addEventListener('close', () => {
    if (elements.historyDialog.open || (!state.historyReturnFocus && !state.historyReturnCountry)) return;
    const session = state.historyFocusSession;
    const returnFocus = state.historyReturnFocus;
    const returnCountry = state.historyReturnCountry;
    state.historyReturnFocus = null;
    state.historyReturnCountry = null;
    restoreDialogFocusAfterClose(elements.historyDialog, () => {
      const currentButton = returnCountry
        ? [...elements.priceRows.querySelectorAll('tr[data-market-id]')].find((row) => row.dataset.marketId === returnCountry)?.querySelector('.country-history-button')
        : null;
      focusDialogTarget([returnFocus, currentButton], elements.workspace);
    }, () => session === state.historyFocusSession);
  });
  elements.publishedDateDialog.addEventListener('close', () => {
    if (elements.publishedDateDialog.open || !state.publishedDateReturnFocus) return;
    const session = state.publishedDateFocusSession;
    const returnFocus = state.publishedDateReturnFocus;
    state.publishedDateReturnFocus = null;
    restoreDialogFocusAfterClose(elements.publishedDateDialog, () => {
      const currentButton = document.querySelector('#publishedDateButton');
      focusDialogTarget([returnFocus, currentButton], elements.workspace);
    }, () => session === state.publishedDateFocusSession);
  });
  addEventListener('scroll', scheduleBackToTableUpdate, { passive: true });
  addEventListener('resize', () => {
    scheduleBackToTableUpdate();
    updateTierPresentation();
  }, { passive: true });
}

function showLoadError(error) {
  if (!state.data) reconcileStaticTierState();
  console.warn(`页面价格交互不可用：${error.message}`);
  elements.dataStatus.classList.add('is-error');
  setLoadStatus('页面价格数据无法读取，请刷新页面重试。', { error: true });
  setFiltersDisabled(true);
  protectStaticSnapshotTime();
}

function showUnusableDataError() {
  const message = '数据时间异常，暂不作为当前价格展示。请稍后重试。';
  elements.dataStatus.classList.add('is-error');
  if (elements.historyDialog.open) elements.historyDialog.close();
  elements.updatedAt.textContent = message;
  setLoadStatus(message, { error: true });
  state.minimumCuesEnabled = false;
  calculateMinimumPrices();
  renderMinimumSummary();
  renderTable();
  setFiltersDisabled(true);
}

function initialize() {
  try {
    const { data, publishedDate } = readEmbeddedSnapshot();
    validatePriceFreshness(data);
    // This date comes from the same history projection as the static page, not
    // the raw Apple date (which can describe a non-substantive source edit).
    elements.applePublishedDate.textContent = formatPublishedDate(publishedDate);
    if (!state.data && staticDomMatchesPayload(data)) hydrateStaticPriceData(data);
    else applyPriceData(data);
    staticSnapshotDomDowngraded = false;
    staticTimePresentation = null;
    setLoadStatus('', { hidden: true });
  } catch (error) {
    showLoadError(error);
  } finally {
    scheduleAnalytics();
  }
}

elements.retryButton?.addEventListener('click', () => location.reload());
if (elements.retryButton) elements.retryButton.textContent = '刷新页面';

// Lifecycle events reuse the same validated snapshot. They never use device
// wall time, fetch prices, discover a new version, or impose an expiry deadline.
function recheckSnapshotClock() {
  // Optional history retains its separately validated chronology.
  if (minimumHistoryUi.dialog?.open && minimumHistoryUi.data
    && minimumHistoryTimeUsable(minimumHistoryUi.data) !== minimumHistoryUi.renderedTimeUsable) renderMinimumHistory();
  const freshness = classifyPriceFreshness({ generatedAt: staticSnapshotGeneratedAt });
  if (freshness.status === state.dataFreshness?.status) return;
  if (freshness.status === 'unusable' && state.data) {
    state.dataFreshness = freshness;
    showUnusableDataError();
  } else {
    initialize();
  }
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') recheckSnapshotClock();
});
window.addEventListener('pageshow', recheckSnapshotClock);

// A dedicated history button leaves the existing minimum-card navigation intact.
const minimumHistoryUi = { data: null, promise: null, status: 'idle', dialog: null, filterTier: 'all', limit: 20, returnFocus: null, focusSession: 0, renderedTimeUsable: null };

function minimumHistoryNode(tag, text = '', className = '') {
  const node = document.createElement(tag);
  node.textContent = text;
  if (className) node.className = className;
  return node;
}

function ensureMinimumHistoryDialog() {
  if (minimumHistoryUi.dialog) return minimumHistoryUi.dialog;
  const dialog = document.createElement('dialog');
  dialog.id = 'minimumHistoryDialog';
  dialog.className = 'history-dialog minimum-history-dialog';
  dialog.setAttribute('aria-labelledby', 'minimumHistoryTitle');

  const header = minimumHistoryNode('div', '', 'dialog-header');
  const title = minimumHistoryNode('h2', '最低价历史'); title.id = 'minimumHistoryTitle';

  const toolbar = minimumHistoryNode('div', '', 'minimum-history-toolbar');
  toolbar.id = 'minimumHistoryToolbar'; toolbar.hidden = true;
  const filter = minimumHistoryNode('label', '', 'minimum-history-filter');
  const filterLabel = minimumHistoryNode('span', '筛选容量', 'visually-hidden');
  filter.append(filterLabel);
  const select = minimumHistoryNode('select');
  select.id = 'minimumHistoryTierFilter';
  select.setAttribute('aria-label', '筛选最低价历史容量');
  select.addEventListener('change', () => {
    minimumHistoryUi.filterTier = select.value;
    minimumHistoryUi.limit = 20;
    renderMinimumHistory();
  });
  filter.append(select); toolbar.append(filter);

  const close = minimumHistoryNode('button', '×', 'icon-button');
  close.type = 'button'; close.id = 'closeMinimumHistory'; close.setAttribute('aria-label', '关闭最低价历史');
  close.addEventListener('click', () => dialog.close());
  header.append(title, toolbar, close);

  const content = minimumHistoryNode('section', '', 'history-list');
  const status = minimumHistoryNode('p', '', 'minimum-history-status');
  status.id = 'minimumHistoryStatus'; status.hidden = true; status.setAttribute('aria-live', 'polite');

  const list = minimumHistoryNode('div'); list.id = 'minimumHistoryEvents';
  const more = minimumHistoryNode('button', '显示更多', 'minimum-history-button');
  more.type = 'button'; more.id = 'minimumHistoryMore'; more.hidden = true;
  more.addEventListener('click', () => { minimumHistoryUi.limit += 20; renderMinimumHistory(); });

  const note = minimumHistoryNode('p', '箭头表示最低价地区的变化。此前并列最低的地区，更新后的金额可能已不同。缺失价格会注明。金额保留两位小数，显示相同不代表实际价格相同。', 'minimum-history-note');
  note.id = 'minimumHistoryNote'; note.hidden = true;

  const retry = minimumHistoryNode('button', '重新读取历史', 'minimum-history-button');
  retry.type = 'button'; retry.id = 'minimumHistoryRetry'; retry.hidden = true;
  retry.addEventListener('click', () => { void loadMinimumHistory(); });

  content.append(status, list, more, note, retry);
  dialog.append(header, content);
  dialog.addEventListener('keydown', (event) => trapDialogFocus(dialog, event));
  minimumHistoryUi.resetBackdrop = bindDialogBackdropDismiss(dialog, () => dialog.close());
  dialog.addEventListener('close', () => {
    if (dialog.open || !minimumHistoryUi.returnFocus) return;
    const returnFocus = minimumHistoryUi.returnFocus;
    const session = minimumHistoryUi.focusSession;
    minimumHistoryUi.returnFocus = null;
    restoreDialogFocusAfterClose(dialog, () => {
      focusDialogTarget([returnFocus, document.querySelector('#minimumHistoryButton')], elements.workspace);
    }, () => session === minimumHistoryUi.focusSession);
  });
  document.body.append(dialog);
  minimumHistoryUi.dialog = dialog;
  return dialog;
}

function minimumWinnerSummary(rows) {
  if (!rows.length) return '暂无';
  return rows.map((row) => `${row.name}（¥${moneyFormatter.format(row.cny)}）`).join('、');
}

function minimumEventSummary(event) {
  const current = new Map((event.comparison?.from ?? []).map((row) => [row.id, row]));
  const previous = event.from.map((row) => current.has(row.id)
    ? minimumWinnerSummary([current.get(row.id)])
    : row.name + '（同期价' + (event.comparison ? '缺失' : '未记录') + '）');
  const winners = event.comparison?.to ?? event.to;
  return (previous.join('、') || '暂无') + (previous.length > 1 ? '此前并列最低' : '')
    + ' → ' + minimumWinnerSummary(winners) + (winners.length > 1 ? '并列最低' : '');
}

function minimumHistoryCauseLabel(event) {
  const cause = event.cause;
  const e = event.evidence;
  if (cause === 'unknown' && e?.pricesChanged === false && e?.scopeChanged === false
    && e?.basisChanged === false && e?.fxChanged === true && e?.gap === true) return '汇率等因素';
  if (cause === 'mixed') return '汇率 + Apple 调价';
  if (cause === 'scope') return '地区范围变化';
  return MINIMUM_CAUSE_LABELS[cause] || '原因未确定';
}

function minimumHistoryTierIds(history) {
  return [...new Set([
    ...history.events.map((event) => event.tier),
    ...(state.data?.tiers ?? []).map((tier) => tier.id)
  ])].sort((first, second) => (
    canonicalTierDefinition(first).capacityGb - canonicalTierDefinition(second).capacityGb
  ));
}

function minimumHistoryTimeUsable(history) {
  // Publication verifies wall time; accepted chronology is independent of device time.
  return !history || history.checkedAt === null
    || Number.isFinite(Date.parse(history.checkedAt));
}

function renderMinimumHistoryStatus() {
  const timeUsable = minimumHistoryTimeUsable(minimumHistoryUi.data);
  const h = timeUsable ? minimumHistoryUi.data : null;
  const status = document.querySelector('#minimumHistoryStatus');
  const parts = [];
  const recordedAt = h?.checkpoint?.at;
  if (recordedAt) parts.push(`记录截至 ${formatBeijingDateTime(recordedAt)}`);
  if (minimumHistoryUi.status === 'loading' && !h) parts.push('正在读取…');
  if (!timeUsable) parts.push('记录时间异常');
  else if (minimumHistoryUi.status === 'error') parts.push(h ? '暂无法刷新' : '暂无法读取');
  status.textContent = parts.join(' · ');
  status.hidden = !parts.length;
  const retry = document.querySelector('#minimumHistoryRetry');
  handoffMinimumHistoryFocus(retry, minimumHistoryUi.status !== 'error', Boolean(h));
  retry.hidden = minimumHistoryUi.status !== 'error';
  retry.disabled = minimumHistoryUi.status === 'loading';
}

function renderMinimumHistory() {
  if (!minimumHistoryUi.dialog?.open) return;
  const timeUsable = minimumHistoryTimeUsable(minimumHistoryUi.data);
  minimumHistoryUi.renderedTimeUsable = timeUsable;
  renderMinimumHistoryStatus();
  const h = timeUsable ? minimumHistoryUi.data : null;
  if (!h) {
    document.querySelector('#minimumHistoryEvents').replaceChildren();
    handoffMinimumHistoryFocus(document.querySelector('#minimumHistoryToolbar select'), true, false);
    handoffMinimumHistoryFocus(document.querySelector('#minimumHistoryMore'), true, false);
    document.querySelector('#minimumHistoryToolbar').hidden = true;
    document.querySelector('#minimumHistoryMore').hidden = true;
    document.querySelector('#minimumHistoryNote').hidden = true;
    return;
  }

  const allTiers = minimumHistoryTierIds(h);
  if (minimumHistoryUi.filterTier !== 'all' && !allTiers.includes(minimumHistoryUi.filterTier)) {
    minimumHistoryUi.filterTier = 'all';
  }

  const select = document.querySelector('#minimumHistoryTierFilter');
  const keepFilterFocus = document.activeElement === select;
  select.replaceChildren();
  const allOption = minimumHistoryNode('option', '全部容量');
  allOption.value = 'all'; select.append(allOption);
  for (const tier of allTiers) {
    const option = minimumHistoryNode('option', canonicalTierDefinition(tier).label);
    option.value = tier; select.append(option);
  }
  select.value = minimumHistoryUi.filterTier;
  document.querySelector('#minimumHistoryToolbar').hidden = false;
  if (keepFilterFocus) select.focus({ preventScroll: true });

  const series = h.events
    .filter((event) => (
      event.kind === 'change'
      && (minimumHistoryUi.filterTier === 'all' || event.tier === minimumHistoryUi.filterTier)
    ))
    .sort((first, second) => (
      Date.parse(second.at) - Date.parse(first.at)
      || canonicalTierDefinition(first.tier).capacityGb - canonicalTierDefinition(second.tier).capacityGb
    ));

  const list = document.querySelector('#minimumHistoryEvents');
  list.replaceChildren();
  if (!series.length) list.append(minimumHistoryNode('p', h.checkpoint ? '暂无最低价变更记录。' : '暂无可核验记录。', 'minimum-history-empty'));
  for (const event of series.slice(0, minimumHistoryUi.limit)) {
    const item = minimumHistoryNode('article', '', 'minimum-history-event');
    item.dataset.cause = event.cause;
    item.dataset.tier = event.tier;

    const meta = minimumHistoryNode('div', '', 'minimum-history-event-meta');
    meta.append(
      minimumHistoryNode('span', formatDate(formatBeijingDate(event.at)), 'minimum-history-date'),
      minimumHistoryNode('span', canonicalTierDefinition(event.tier).label, 'minimum-history-tier')
    );
    const change = minimumHistoryNode(
      'strong',
      minimumEventSummary(event),
      'minimum-history-change'
    );
    const cause = minimumHistoryNode('span', minimumHistoryCauseLabel(event), 'minimum-history-cause');
    if (cause.textContent === '汇率等因素') cause.title = '前后标价未变、汇率有变；期间记录不连续，无法完整归因';
    item.append(meta, change, cause);
    list.append(item);
  }

  const more = document.querySelector('#minimumHistoryMore');
  handoffMinimumHistoryFocus(more, series.length <= minimumHistoryUi.limit);
  more.hidden = series.length <= minimumHistoryUi.limit;
  document.querySelector('#minimumHistoryNote').hidden = false;
}

async function loadMinimumHistory() {
  if (minimumHistoryUi.promise) return minimumHistoryUi.promise;
  minimumHistoryUi.status = 'loading';
  if (minimumHistoryUi.data) renderMinimumHistory();
  renderMinimumHistoryStatus();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  minimumHistoryUi.promise = (async () => {
    try {
      const response = await fetch(new URL('./data/minimum-history.json', import.meta.url), {
        cache: 'no-store', credentials: 'omit', redirect: 'error', signal: controller.signal
      });
      if (!response.ok || !/application\/json/i.test(response.headers.get('content-type') ?? '')) throw new Error('History unavailable');
      const value = validateMinimumHistoryPayload(await readBoundedJsonResponse(response, 'minimum-history.json'));
      const previous = minimumHistoryUi.data?.checkedAt;
      if (previous && (!value.checkedAt || Date.parse(value.checkedAt) < Date.parse(previous))) {
        throw new Error('History response would roll back accepted records');
      }
      const previousCheckpoint = minimumHistoryUi.data?.checkpoint?.at;
      if (previousCheckpoint && (!value.checkpoint?.at || Date.parse(value.checkpoint.at) < Date.parse(previousCheckpoint))) {
        throw new Error('History response would roll back accepted checkpoint');
      }
      minimumHistoryUi.data = value;
      minimumHistoryUi.status = 'ready';
      renderMinimumHistory();
    } catch {
      minimumHistoryUi.status = 'error';
      if (minimumHistoryUi.data) renderMinimumHistory();
    } finally {
      controller.abort();
      clearTimeout(timer);
      minimumHistoryUi.promise = null;
      renderMinimumHistoryStatus();
    }
  })();
  return minimumHistoryUi.promise;
}

function openMinimumHistory() {
  const dialog = ensureMinimumHistoryDialog();
  minimumHistoryUi.filterTier = 'all';
  minimumHistoryUi.limit = 20;
  minimumHistoryUi.focusSession += 1;
  minimumHistoryUi.returnFocus = document.querySelector('#minimumHistoryButton');
  focusDialogTarget([minimumHistoryUi.returnFocus], null);
  minimumHistoryUi.resetBackdrop?.();
  dialog.showModal();
  renderMinimumHistory();
  // A later accepted history is already sufficient for this page snapshot.
  // Only unobserved/older history needs a refresh; visitor time is not evidence.
  if (!minimumHistoryUi.data || (minimumHistoryTimeUsable(minimumHistoryUi.data) && state.data
    && (minimumHistoryUi.data.checkedAt === null
      || Date.parse(minimumHistoryUi.data.checkedAt) < Date.parse(state.data.generatedAt)))) void loadMinimumHistory();
}
const minimumHistoryButton = document.querySelector('#minimumHistoryButton');
if (minimumHistoryButton) {
  minimumHistoryButton.disabled = false;
  minimumHistoryButton.addEventListener('click', openMinimumHistory);
}

initialize();
void loadIcons();
