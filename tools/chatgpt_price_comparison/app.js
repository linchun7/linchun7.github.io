'use strict';

(() => {
  const ORDER = ['ChatGPT Go', 'ChatGPT Plus', 'ChatGPT Pro 5x', 'ChatGPT Pro 20x'];
  const PLAN_ALIASES = new Map([
    ['ChatGPT Go', 'ChatGPT Go'],
    ['ChatGPT Plus', 'ChatGPT Plus'],
    ['ChatGPT Pro 5x', 'ChatGPT Pro 5x'],
    ['ChatGPT Pro 5X', 'ChatGPT Pro 5x'],
    ['ChatGPT Pro $100', 'ChatGPT Pro 5x'],
    ['ChatGPT Pro 20x', 'ChatGPT Pro 20x'],
    ['ChatGPT Pro 20X', 'ChatGPT Pro 20x'],
    ['ChatGPT Pro $200', 'ChatGPT Pro 20x'],
    // Official current labels verified 2026-09-30; price-series continuity does not assert unchanged usage allowance.
    ['ChatGPT Pro 100', 'ChatGPT Pro 5x'],
    ['ChatGPT Pro 200', 'ChatGPT Pro 20x'],
  ]);
  const STATUS = { verified: '已核验', retained: '沿用旧价', pending: '待复核', unavailable: '暂无标价' };
  const $ = (id) => document.getElementById(id);
  const el = {
    updatedAt: $('updatedAt'), freshnessWarning: $('freshnessWarning'), comparisonStatus: $('comparisonStatus'),
    minimumSummary: $('minimumSummary'), minimumHistoryButton: $('minimumHistoryButton'), marketCount: $('marketCount'),
    currencyCount: $('currencyCount'), planCount: $('planCount'),
    resultSummary: $('resultSummary'), rankHeaderLabel: $('rankHeaderLabel'), searchInput: $('searchInput'),
    mobilePlanControl: $('mobilePlanControl'), priceRows: $('priceRows'),
    emptyState: $('emptyState'), fxStatus: $('fxStatus'),
    historyDialog: $('historyDialog'), historyTitle: $('historyTitle'),
    historySubtitle: $('historySubtitle'), historyLocalPrice: $('historyLocalPrice'),
    historyCnyPrice: $('historyCnyPrice'), historyEventCount: $('historyEventCount'),
    historyPlanControl: $('historyPlanControl'), historyPlanHeader: $('historyPlanHeader'),
    historyRows: $('historyRows'), closeHistory: $('closeHistory'),
    backToTableButton: $('backToTableButton'), priceWorkspace: $('priceWorkspace'),
  };
  const state = {
    data: null, plans: [], query: '', sortKey: 'plan', sortPlan: null,
    sortDirection: 'asc', activePlan: null, minimums: new Map(),
    ranks: new Map(), activeMarket: null, historyPlan: null,
    historyReturnFocus: null, highlightTimer: null, scrollFrame: null, searchFrame: null, composing: false,
  };

  const canonical = (value) => Array.isArray(value)
    ? `[${value.map(canonical).join(',')}]`
    : value && typeof value === 'object'
      ? `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`
      : JSON.stringify(value);
  const usable = (value) => {
    const timestamp = Date.parse(value);
    // This is a package-internal relationship, never a visitor-clock check.
    const generatedAt = Date.parse(state.data?.generated_at);
    return Number.isFinite(timestamp) && Number.isFinite(generatedAt) && timestamp <= generatedAt + 300_000;
  };
  const comparable = (market) => market.offers.length > 0 && usable(market.last_verified_at);
  const shortPlan = (label) => label.replace(/^ChatGPT\s+/, '');
  const planIdentity = (label) => PLAN_ALIASES.get(label) || label;
  const comparePlans = (a, b) => {
    const ai = ORDER.indexOf(planIdentity(a)), bi = ORDER.indexOf(planIdentity(b));
    return (ai < 0 ? ORDER.length : ai) - (bi < 0 ? ORDER.length : bi)
      || planIdentity(a).localeCompare(planIdentity(b))
      || a.localeCompare(b);
  };
  const dateTime = (value) => new Date(value).toLocaleString('zh-CN', {
    timeZone: 'Asia/Shanghai', hour12: false, year: 'numeric', month: '2-digit',
    day: '2-digit', hour: '2-digit', minute: '2-digit',
  });

  let createIcons = null;
  let freshnessSignature = null;

  async function loadIcons() {
    try {
      const preload = document.querySelector('link[rel="modulepreload"][href*="lucide-subset.js?v="]');
      const version = preload ? new URL(preload.href, location.href).searchParams.get('v') : '';
      if (!/^[a-f0-9]{12}$/.test(version || '')) throw new Error('图标版本无效');
      const module = await import(`./vendor/lucide-subset.js?v=${version}`);
      createIcons = module.createIcons;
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
      console.warn(`图标渲染失败：${error.message}`);
    }
  }

  function mobileRankAccessibilityText(displayedRank) {
    if (displayedRank === '—' || displayedRank == null) return '排名暂不可用';
    return state.sortKey === 'country'
      ? `当前列表序号第 ${displayedRank}`
      : `全球价格排名第 ${displayedRank}`;
  }

  function updateRankingPresentation() {
    if (!el.rankHeaderLabel) return;
    el.rankHeaderLabel.replaceChildren();
    const visible = document.createElement('span');
    visible.setAttribute('aria-hidden', 'true');
    const accessible = document.createElement('span');
    accessible.className = 'visually-hidden';
    if (state.sortKey === 'country') {
      visible.textContent = '序号';
      accessible.textContent = '当前列表序号';
    } else {
      visible.textContent = '排名';
      accessible.textContent = '全球参考排名';
    }
    el.rankHeaderLabel.append(visible, accessible);
  }

  function replaceSortIcon(button, active) {
    const existing = button?.querySelector('i, svg');
    if (!existing) return;
    const icon = document.createElement('i');
    icon.dataset.lucide = active
      ? (state.sortDirection === 'asc' ? 'arrow-up' : 'arrow-down')
      : 'arrow-up-down';
    icon.setAttribute('aria-hidden', 'true');
    existing.replaceWith(icon);
  }

  function validateHistorySnapshot(snapshot) {
    if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)
      || Object.keys(snapshot).sort().join(',') !== 'currency,offers'
      || !/^[A-Z]{3}$/.test(snapshot.currency || '')
      || !Array.isArray(snapshot.offers) || snapshot.offers.length < 1 || snapshot.offers.length > 40) {
      throw Error('历史快照格式错误');
    }
    const labels = new Set();
    for (const offer of snapshot.offers) {
      if (!offer || typeof offer !== 'object' || Array.isArray(offer)
        || Object.keys(offer).sort().join(',') !== 'amounts,label'
        || typeof offer.label !== 'string'
        || !/^ChatGPT [^\x00-\x1f\x7f<>]{1,70}$/.test(offer.label)
        || labels.has(offer.label)
        || !Array.isArray(offer.amounts) || offer.amounts.length < 1 || offer.amounts.length > 20) {
        throw Error('历史套餐格式错误');
      }
      labels.add(offer.label);
      let previous = -Infinity;
      for (const amount of offer.amounts) {
        if (typeof amount !== 'string' || !/^\d+(\.\d{1,3})?$/.test(amount)) throw Error('历史金额格式错误');
        const numeric = Number(amount);
        if (!Number.isFinite(numeric) || numeric <= previous) throw Error('历史金额顺序错误');
        previous = numeric;
      }
    }
  }

  function validate(value) {
    if (value?.schema !== 1 || value.channel !== 'ios-app-store'
      || value.billing_period !== 'not_disclosed' || value.purchase_eligibility !== 'not_verified'
      || !/^[a-f0-9]{64}$/.test(value.revision || '') || !Number.isFinite(Date.parse(value.generated_at))
      || !Array.isArray(value.markets) || !value.markets.length || value.markets.length > 250) throw Error('数据格式不匹配');

    const generatedAt = Date.parse(value.generated_at);
    const codes = new Set();
    for (const market of value.markets) {
      const checkedAt = Date.parse(market.last_checked_at);
      if (!/^[a-z]{2}$/.test(market.code) || codes.has(market.code)
        || market.source_url !== `https://apps.apple.com/${market.code}/app/chatgpt/id6448311069`
        || typeof market.name !== 'string' || !market.name || !Object.hasOwn(STATUS, market.status)
        || !Array.isArray(market.offers) || !Number.isFinite(checkedAt) || checkedAt > generatedAt) {
        throw Error('地区数据不合法');
      }
      codes.add(market.code);

      if (market.pending && Object.hasOwn(market.pending, 'comparison_fingerprint')
        && (typeof market.pending.comparison_fingerprint !== 'string'
          || !/^[a-f0-9]{64}$/.test(market.pending.comparison_fingerprint))) {
        throw Error('待复核比较指纹不合法');
      }

      if (!market.offers.length) {
        if (market.status !== 'unavailable') throw Error('空地区状态错误');
        continue;
      }
      const verifiedAt = Date.parse(market.last_verified_at);
      if (!/^[A-Z]{3}$/.test(market.currency || '') || !Number.isFinite(verifiedAt) || verifiedAt > checkedAt
        || !/^[a-f0-9]{64}$/.test(market.fingerprint || '') || !/^[a-f0-9]{64}$/.test(market.source_sha256 || '')) {
        throw Error('地区核验数据不合法');
      }

      const labels = new Set();
      for (const offer of market.offers) {
        if (typeof offer.label !== 'string'
          || !/^ChatGPT [^\x00-\x1f\x7f<>]{1,70}$/.test(offer.label)
          || labels.has(offer.label)
          || !Array.isArray(offer.amounts) || !offer.amounts.length || offer.amounts.length > 20) {
          throw Error('套餐数据不合法');
        }
        labels.add(offer.label);
        let previousAmount = -Infinity;
        for (const amount of offer.amounts) {
          const numeric = Number(amount.amount);
          if (typeof amount.amount !== 'string' || !/^\d+(\.\d{1,3})?$/.test(amount.amount)
            || !Number.isFinite(numeric) || numeric <= previousAmount
            || typeof amount.display !== 'string'
            || (amount.cny != null && (typeof amount.cny !== 'string' || !/^\d+\.\d{2}$/.test(amount.cny)))) {
            throw Error('金额格式错误');
          }
          previousAmount = numeric;
        }
      }
    }

    if (value.fx !== null) {
      const fx = value.fx;
      const updatedAt = Date.parse(fx?.updated_at);
      if (!fx || typeof fx !== 'object' || Array.isArray(fx)
        || fx.source_url !== 'https://open.er-api.com/v6/latest/USD'
        || typeof fx.fallback !== 'boolean'
        || !Number.isFinite(updatedAt) || updatedAt > generatedAt + 300_000
        || !fx.rates || typeof fx.rates !== 'object' || Array.isArray(fx.rates)
        || Number(fx.rates.USD) !== 1 || !(Number(fx.rates.CNY) > 1 && Number(fx.rates.CNY) < 30)) {
        throw Error('汇率数据不合法');
      }
      for (const [code, rate] of Object.entries(fx.rates)) {
        const numeric = Number(rate);
        if (!/^[A-Z]{3}$/.test(code) || !Number.isFinite(numeric) || numeric <= 0 || numeric >= 1e10) {
          throw Error('汇率数据不合法');
        }
      }
    }

    if (!Array.isArray(value.changes)) throw Error('历史格式错误');
    let previousChangeAt = -Infinity;
    for (const change of value.changes) {
      if (!change || typeof change !== 'object' || Array.isArray(change)
        || Object.keys(change).sort().join(',') !== 'after,at,before,code'
        || !/^[a-z]{2}$/.test(change.code || '') || !codes.has(change.code)) throw Error('历史记录格式错误');
      const changedAt = Date.parse(change.at);
      if (!Number.isFinite(changedAt) || changedAt > generatedAt || changedAt < previousChangeAt) throw Error('历史时间错误');
      previousChangeAt = changedAt;
      validateHistorySnapshot(change.before);
      validateHistorySnapshot(change.after);
      if (canonical(change.before) === canonical(change.after)) throw Error('历史记录无变化');
    }
    for (const market of value.markets) {
      if (!Object.hasOwn(market, 'history_baseline')) continue;
      const baseline = market.history_baseline;
      if (!baseline || typeof baseline !== 'object' || Array.isArray(baseline)
        || Object.keys(baseline).sort().join(',') !== 'at,snapshot') throw Error('历史基线格式错误');
      let at = baseline.at === null ? -Infinity : Date.parse(baseline.at);
      if (baseline.at !== null && (typeof baseline.at !== 'string' || !Number.isFinite(at) || at > generatedAt || (market.last_verified_at && at > Date.parse(market.last_verified_at)))) throw Error('历史基线时间错误');
      validateHistorySnapshot(baseline.snapshot);
      let snapshot = baseline.snapshot;
      for (const change of value.changes.filter(entry => entry.code === market.code)) {
        if (Date.parse(change.at) < at || historySnapshotIdentity(snapshot) !== historySnapshotIdentity(change.before)) throw Error('历史基线不连续');
        at = Date.parse(change.at); snapshot = change.after;
      }
      if (!market.offers.length || historySnapshotIdentity(snapshot) !== historySnapshotIdentity(semantic(market))) throw Error('历史基线与现价不一致');
    }
    return value;
  }

  async function verifyRevision(value) {
    if (!crypto?.subtle) return;
    const { revision, ...payload } = value;
    const hash = [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonical(payload))))]
      .map((item) => item.toString(16).padStart(2, '0')).join('');
    if (hash !== revision) throw Error('数据完整性校验失败');
  }

  function orderedPlans() {
    const allGroups = new Map();
    const verifiedGroups = new Map();
    const add = (groups, identity, label) => {
      if (!groups.has(identity)) groups.set(identity, new Map());
      const labels = groups.get(identity);
      labels.set(label, (labels.get(label) || 0) + 1);
    };
    for (const market of state.data.markets) {
      for (const offer of market.offers) {
        const identity = planIdentity(offer.label);
        add(allGroups, identity, offer.label);
        if (market.status === 'verified') add(verifiedGroups, identity, offer.label);
      }
    }
    const representatives = [];
    for (const [identity, fallbackLabels] of allGroups) {
      const labels = verifiedGroups.get(identity) || fallbackLabels;
      const candidates = [...labels].sort((a, b) =>
        b[1] - a[1]
        || (a[0] === identity ? -1 : b[0] === identity ? 1 : 0)
        || a[0].localeCompare(b[0])
      );
      representatives.push(candidates[0][0]);
    }
    return representatives.sort(comparePlans);
  }
  function offerFor(market, plan) {
    const identity = planIdentity(plan);
    const matches = market.offers.filter((offer) => planIdentity(offer.label) === identity);
    return matches.length === 1 ? matches[0] : null;
  }
  function displayAmounts(offer) {
    if (!offer?.amounts?.length) return [];
    // The comparison table is plan-local: show the lowest public amount for
    // this label. Keep every same-label amount in source data and history.
    return [offer.amounts[0]];
  }
  function minCny(market, plan) {
    const offer = offerFor(market, plan);
    if (!offer || !state.data?.fx || !comparable(market) || !usable(state.data.fx.updated_at)) return null;
    const values = offer.amounts
      .filter((amount) => amount.cny != null)
      .map((amount) => Number(amount.cny))
      .filter(Number.isFinite);
    return values.length ? Math.min(...values) : null;
  }
  function cnyText(market, amount) {
    if (!state.data.fx || !usable(state.data.fx.updated_at) || !usable(market.last_verified_at) || amount.cny == null) return '—';
    const value = Number(amount.cny);
    return Number.isFinite(value) ? `¥${value.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : '—';
  }
  function formatCny(value) {
    return Number.isFinite(value) ? `¥${value.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : '暂无汇率';
  }

  function calculateMinimums() {
    state.minimums = new Map();
    const fxFresh = state.data.fx && usable(state.data.fx.updated_at);
    for (const plan of state.plans) {
      let value = Infinity;
      const markets = [];
      if (fxFresh) for (const market of state.data.markets) {
        if (!comparable(market)) continue;
        const candidate = minCny(market, plan);
        if (!Number.isFinite(candidate)) continue;
        if (candidate < value - .005) { value = candidate; markets.length = 0; markets.push(market); }
        else if (Math.abs(candidate - value) <= .005) markets.push(market);
      }
      markets.sort((a, b) => a.code.localeCompare(b.code));
      state.minimums.set(plan, { value: Number.isFinite(value) ? value : null, markets });
    }
  }

  function renderMinimums() {
    el.minimumSummary.style.setProperty('--plan-count', String(state.plans.length));
    const frag = document.createDocumentFragment();
    for (const plan of state.plans) {
      const info = state.minimums.get(plan) || { value: null, markets: [] };
      const card = document.createElement('button');
      card.type = 'button'; card.className = 'minimum-card';
      const label = Object.assign(document.createElement('span'), { className: 'minimum-plan-label', textContent: shortPlan(plan) });
      const country = document.createElement('strong'); country.className = 'minimum-country';
      const price = document.createElement('small'); price.className = 'minimum-price';
      if (!info.markets.length || !Number.isFinite(info.value)) {
        card.disabled = true; country.textContent = '暂无可比较价格'; price.textContent = '—';
      } else {
        const names = info.markets.map((m) => m.name);
        country.textContent = names.length > 3 ? `${names.length} 个地区并列最低` : names.join('、');
        price.textContent = formatCny(info.value);
        card.dataset.plan = plan; card.dataset.marketId = info.markets[0].code;
        card.title = `查看 ${shortPlan(plan)} 全球最低价`;
        card.addEventListener('click', () => focusMinimum(plan, info.markets[0].code));
      }
      card.append(label, country, price); frag.append(card);
    }
    el.minimumSummary.replaceChildren(frag);
  }

  function renderStats() {
    const priced = state.data.markets.filter((m) => m.offers.length);
    el.marketCount.textContent = `${priced.length} 个地区`;
    el.currencyCount.textContent = `${new Set(priced.map((m) => m.currency).filter(Boolean)).size} 种`;
    el.planCount.textContent = `${state.plans.length} 档`;
  }

  function priceDateLabel() {
    if (!state.data.markets.some(market => market.offers.length)) return '暂无价格记录';
    return '更新于 ' + dateTime(state.data.generated_at);
  }

  function comparisonStatus(data) {
    const parts = ['pending', 'unavailable'].map(status => {
      const count = data.markets.filter(market => market.status === status).length;
      return count ? count + ' 个地区' + STATUS[status] : '';
    }).filter(Boolean);
    if (!data.fx) parts.push('汇率暂不可用');
    else if (data.fx.fallback) parts.push('沿用旧汇率');
    const ambiguous = data.markets.filter(market =>
      new Set(market.offers.map(offer => planIdentity(offer.label))).size < market.offers.length).length;
    if (ambiguous) parts.push(ambiguous + ' 个地区的同档套餐有歧义，相关报价不参与排名');
    return parts.length ? '按最近已核验报价比较：' + parts.join('；') + '。' : '';
  }

  function renderFreshness() {
    const status = comparisonStatus(state.data);
    el.comparisonStatus.textContent = status;
    el.comparisonStatus.hidden = !status;
    el.updatedAt.textContent = priceDateLabel();
    el.updatedAt.title = '北京时间；各地区实际核验时间见价格历史';
    el.freshnessWarning.hidden = true;
    el.freshnessWarning.textContent = '';
    el.fxStatus.textContent = state.data.fx ? `汇率更新：${dateTime(state.data.fx.updated_at)}` : '汇率暂不可用';
  }

  function timeDependentSignature() {
    const fx = state.data?.fx;
    return JSON.stringify([
      usable(state.data.generated_at),
      !!fx && usable(fx.updated_at),
      state.data.markets.map(market => usable(market.last_verified_at)),
    ]);
  }
  function refreshTimeDependentUi() {
    if (!state.data) return;
    const next = timeDependentSignature();
    if (next === freshnessSignature) return;
    freshnessSignature = next;
    const focused = document.activeElement;
    const focusedMarket = focused?.closest('tr[data-market-id]')?.dataset.marketId;
    const focusedPlan = focused?.closest('button[data-sort-plan]')?.dataset.sortPlan;
    const focusedCountrySort = focused?.matches('button[data-sort="country"]');
    const focusedMinimum = focused?.closest('.minimum-card')?.dataset.plan;
    calculateMinimums(); renderMinimums(); renderFreshness(); renderTable();
    if (state.activeMarket) {
      renderHistory();
      const row = [...el.priceRows.querySelectorAll('tr[data-market-id]')].find(node => node.dataset.marketId === state.activeMarket.code);
      state.historyReturnFocus = row?.querySelector('.country-history-button') || null;
    }
    if (document.querySelector('dialog[open]')) return;
    let replacement = null;
    if (focusedMarket) {
      replacement = [...el.priceRows.querySelectorAll('tr[data-market-id]')].find(node => node.dataset.marketId === focusedMarket)?.querySelector('.country-history-button');
    } else if (focusedPlan) {
      replacement = [...document.querySelectorAll('button[data-sort-plan]')].find(node => node.dataset.sortPlan === focusedPlan);
    } else if (focusedCountrySort) {
      replacement = document.querySelector('button[data-sort="country"]');
    } else if (focusedMinimum) {
      replacement = [...el.minimumSummary.querySelectorAll('.minimum-card')].find(node => node.dataset.plan === focusedMinimum && !node.disabled) || el.minimumHistoryButton;
    }
    replacement?.focus({ preventScroll: true });
  }
  function calculateRanks() {
    state.ranks = new Map();
    const values = [...new Set(state.data.markets.map((m) => minCny(m, state.sortPlan)).filter(Number.isFinite).map((v) => v.toFixed(2)))]
      .map(Number).sort((a, b) => a - b);
    values.forEach((v, i) => state.ranks.set(v.toFixed(2), i + 1));
  }
  function rankFor(market) {
    const value = minCny(market, state.sortPlan);
    return Number.isFinite(value) ? state.ranks.get(value.toFixed(2)) ?? null : null;
  }

  function renderHeaders() {
    const focusedPlan = document.activeElement?.closest('button[data-sort-plan]')?.dataset.sortPlan;
    let focusTarget = null;
    const row = document.querySelector('.price-table thead tr');
    row.querySelectorAll('[data-plan-header]').forEach((n) => n.remove());

    for (const plan of state.plans) {
      const th = document.createElement('th');
      th.scope = 'col';
      th.dataset.planHeader = 'true';
      th.dataset.plan = plan;
      th.classList.toggle('is-active-plan', plan === state.activePlan);
      const active = state.sortKey === 'plan' && state.sortPlan === plan;
      th.setAttribute('aria-sort', active ? (state.sortDirection === 'asc' ? 'ascending' : 'descending') : 'none');

      const button = document.createElement('button');
      button.type = 'button';
      button.dataset.sortPlan = plan;
      if (plan === focusedPlan) focusTarget = button;
      button.append(document.createTextNode(shortPlan(plan) + ' '));
      const icon = document.createElement('i');
      icon.dataset.lucide = active ? (state.sortDirection === 'asc' ? 'arrow-up' : 'arrow-down') : 'arrow-up-down';
      icon.setAttribute('aria-hidden', 'true');
      button.append(icon);
      button.addEventListener('click', () => setPlanSort(plan));
      th.append(button);
      row.append(th);
    }

    const country = row.querySelector('button[data-sort="country"]');
    const countryHeader = country?.closest('th');
    if (country && countryHeader) {
      country.disabled = false;
      const active = state.sortKey === 'country';
      countryHeader.setAttribute('aria-sort', active ? (state.sortDirection === 'asc' ? 'ascending' : 'descending') : 'none');
      country.onclick = setCountrySort;
      replaceSortIcon(country, active);
    }

    updateRankingPresentation();
    refreshIcons();
    focusTarget?.focus({ preventScroll: true });
  }

  function isMinimum(plan, market, amount) {
    const info = state.minimums.get(plan);
    return !!info && amount.cny != null && Number.isFinite(info.value) && info.markets.some((m) => m.code === market.code)
      && Number.isFinite(Number(amount.cny)) && Math.abs(Number(amount.cny) - info.value) <= .005;
  }

  function priceCell(market, plan) {
    const td = document.createElement('td'); td.className = 'price-cell'; td.dataset.plan = plan;
    td.classList.toggle('is-active-plan', plan === state.activePlan);
    td.classList.toggle('is-sorted', state.sortKey === 'plan' && state.sortPlan === plan);
    const offer = offerFor(market, plan);
    if (!offer) { td.classList.add('missing-price'); td.textContent = '—'; return td; }
    for (const amount of displayAmounts(offer)) {
      const option = document.createElement('div'); option.className = 'price-option';
      const cny = document.createElement('strong'); cny.className = 'price-cny';
      if (isMinimum(plan, market, amount)) {
        td.classList.add('is-minimum');
        const badge = document.createElement('span'); badge.className = 'minimum-badge'; badge.textContent = '最低'; cny.append(badge);
      }
      const rendered = cnyText(market, amount);
      if (rendered === '—') cny.append('—');
      else {
        const symbol = document.createElement('span'); symbol.className = 'price-symbol'; symbol.textContent = '¥';
        const number = document.createElement('span'); number.className = 'price-amount'; number.textContent = rendered.slice(1);
        cny.append(symbol, number);
      }
      const local = document.createElement('span'); local.className = 'price-local'; local.textContent = amount.display;
      option.append(cny, local); td.append(option);
    }
    return td;
  }

  // Exact English aliases avoid substring hits in other market codes or currencies.
  const marketSearchAliases = new Map([
    ['uk', 'gb'], ['united kingdom', 'gb'], ['great britain', 'gb'],
    ['south korea', 'kr'], ['republic of korea', 'kr']
  ]);

  function sortedMarkets() {
    const query = state.query.normalize('NFKC').trim().toLowerCase().replace(/\s+/g, ' ');
    const alias = marketSearchAliases.get(query);
    const markets = state.data.markets.filter((m) => !query || (alias
      ? m.code === alias
      : `${m.name} ${m.code} ${m.currency || ''}`.normalize('NFKC').toLowerCase().includes(query)));
    // Resolve each market once, rather than scanning offers and parsing dates
    // twice for every comparison performed by Array.sort.
    const values = state.sortKey === 'plan'
      ? new Map(markets.map(market => [market, minCny(market, state.sortPlan)]))
      : null;
    markets.sort((a, b) => {
      if (state.sortKey === 'country') {
        const cmp = a.name.localeCompare(b.name, 'zh-CN'); return state.sortDirection === 'asc' ? cmp : -cmp;
      }
      const av = values.get(a), bv = values.get(b);
      if (!Number.isFinite(av) && !Number.isFinite(bv)) return a.code.localeCompare(b.code, 'en');
      if (!Number.isFinite(av)) return 1;
      if (!Number.isFinite(bv)) return -1;
      if (av === bv) return a.code.localeCompare(b.code, 'en');
      return state.sortDirection === 'asc' ? av - bv : bv - av;
    });
    return markets;
  }

  function countryCell(market, displayedRank) {
    const td = document.createElement('td');
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'country-history-button';

    const name = Object.assign(document.createElement('span'), {
      className: 'country-name',
      textContent: market.name,
    });
    const mobileRank = Object.assign(document.createElement('span'), {
      className: 'mobile-rank',
      textContent: state.sortKey === 'country' && displayedRank !== '—' && displayedRank != null
        ? `序${displayedRank}`
        : String(displayedRank ?? '—'),
    });
    mobileRank.setAttribute('aria-hidden', 'true');
    const mobileRankSr = Object.assign(document.createElement('span'), {
      className: 'mobile-rank-sr visually-hidden',
      textContent: mobileRankAccessibilityText(displayedRank),
    });
    const secondary = document.createElement('span');
    secondary.className = 'country-name-en';
    const status = market.status === 'retained' ? '' : STATUS[market.status];
    secondary.textContent = `${market.code.toUpperCase()} · ${market.currency || '—'}${status && market.status !== 'verified' ? ` · ${status}` : ''}`;
    const arrow = Object.assign(document.createElement('span'), {
      className: 'history-affordance',
      textContent: '›',
    });
    arrow.setAttribute('aria-hidden', 'true');
    const sr = Object.assign(document.createElement('span'), {
      className: 'visually-hidden',
      textContent: '，查看价格历史',
    });

    const hasHistory = market.offers.length > 0;
    button.disabled = !hasHistory;
    sr.textContent = hasHistory ? '，查看价格历史' : '，暂无价格历史';
    button.append(name, mobileRank, mobileRankSr, secondary, arrow, sr);
    if (hasHistory) button.addEventListener('click', () => openHistory(market, button));
    td.append(button);
    return td;
  }

  function renderTable({ updateHeaders = true } = {}) {
    // Reconcile validated snapshot relationships before rendering interactions.
    const nextSignature = timeDependentSignature();
    if (nextSignature !== freshnessSignature) {
      freshnessSignature = nextSignature;
      calculateMinimums(); renderMinimums(); renderFreshness();
      if (state.activeMarket) renderHistory();
    }
    calculateRanks();
    if (updateHeaders) renderHeaders();
    const markets = sortedMarkets();
    const frag = document.createDocumentFragment();

    markets.forEach((market, index) => {
      const globalRank = rankFor(market);
      const displayedRank = state.sortKey === 'country' ? index + 1 : globalRank;
      const tr = document.createElement('tr');
      tr.dataset.marketId = market.code;

      const rankTd = document.createElement('td');
      rankTd.textContent = displayedRank ?? '—';
      if (state.sortKey === 'plan' && state.sortDirection === 'asc' && globalRank && globalRank <= 3) {
        rankTd.classList.add('rank-top');
      }

      tr.append(rankTd, countryCell(market, displayedRank));
      for (const plan of state.plans) tr.append(priceCell(market, plan));
      frag.append(tr);
    });

    el.priceRows.replaceChildren(frag);
    el.emptyState.hidden = markets.length !== 0;
    const suffix = state.sortKey === 'country'
      ? `按名称${state.sortDirection === 'asc' ? '排序' : '倒序'}`
      : `${shortPlan(state.sortPlan)} ${state.sortDirection === 'asc' ? '从低到高' : '从高到低'}`;
    el.resultSummary.textContent = `${state.query ? markets.length + ' / ' + state.data.markets.length : markets.length} 个地区 · ${suffix}`;
  }

  function revealSelectedPlan(container) {
    if (!container || container.clientWidth === 0) return;
    const selected = container.querySelector('[aria-pressed="true"]');
    if (!selected) return;
    const box = container.getBoundingClientRect(), item = selected.getBoundingClientRect();
    // Scroll only this segmented control, never the page or an enclosing dialog.
    if (item.left < box.left + 4) container.scrollLeft += item.left - box.left - 4;
    else if (item.right > box.right - 4) container.scrollLeft += item.right - box.right + 4;
  }

  function planButtons(container, selected, handler, plans = state.plans) {
    const focusedPlan = container.contains(document.activeElement) ? document.activeElement?.dataset.plan : null;
    let focusTarget = null;
    container.replaceChildren();
    container.style.setProperty('--plan-count', String(plans.length));
    for (const plan of plans) {
      const button = document.createElement('button');
      button.type = 'button'; button.textContent = shortPlan(plan);
      button.dataset.plan = plan;
      if (plan === focusedPlan) focusTarget = button;
      button.setAttribute('aria-pressed', String(plan === selected));
      button.addEventListener('click', () => handler(plan));
      container.append(button);
    }
    focusTarget?.focus({ preventScroll: true });
    revealSelectedPlan(container);
  }

  // Only comparison controls are shared. Search text stays in this page.
  function readComparisonUrl() {
    const params = new URL(location.href).searchParams;
    const requested = params.get('plan');
    const defaultPlan = state.plans.includes('ChatGPT Plus') ? 'ChatGPT Plus' : state.plans[0];
    const plan = state.plans.find(p => p === requested)
      || state.plans.find(p => requested && planIdentity(p) === planIdentity(requested)) || defaultPlan;
    state.activePlan = plan;
    state.sortPlan = plan;
    state.sortKey = params.get('sort') === 'country' ? 'country' : 'plan';
    state.sortDirection = params.get('direction') === 'desc' ? 'desc' : 'asc';
  }
  function writeComparisonUrl() {
    try {
      const url = new URL(location.href);
      url.searchParams.set('plan', state.activePlan);
      url.searchParams.set('sort', state.sortKey);
      url.searchParams.set('direction', state.sortDirection);
      if (url.href !== location.href) history.pushState(null, '', url);
    } catch {
      // History may be unavailable in embedded/sandboxed pages; comparison works.
    }
  }
  function cancelSearchRender() {
    if (state.searchFrame !== null) cancelAnimationFrame(state.searchFrame);
    state.searchFrame = null;
  }
  function scheduleSearchRender() {
    cancelSearchRender();
    state.searchFrame = requestAnimationFrame(() => {
      state.searchFrame = null;
      if (state.composing) return;
      state.query = el.searchInput.value.normalize('NFKC').slice(0, 80);
      renderTable({ updateHeaders: false });
    });
  }

  function renderMobilePlans() {
    planButtons(el.mobilePlanControl, state.activePlan, (plan) => { state.activePlan = plan; state.sortKey = 'plan'; state.sortPlan = plan; state.sortDirection = 'asc'; renderMobilePlans(); renderTable(); writeComparisonUrl(); });
  }
  function setCountrySort() { if (state.sortKey === 'country') state.sortDirection = state.sortDirection === 'asc' ? 'desc' : 'asc'; else { state.sortKey = 'country'; state.sortDirection = 'asc'; } renderTable(); writeComparisonUrl(); }
  function setPlanSort(plan, force = false) {
    state.activePlan = plan;
    if (!force && state.sortKey === 'plan' && state.sortPlan === plan) state.sortDirection = state.sortDirection === 'asc' ? 'desc' : 'asc';
    else { state.sortKey = 'plan'; state.sortPlan = plan; state.sortDirection = 'asc'; }
    renderMobilePlans(); renderTable(); writeComparisonUrl();
  }
  function focusMinimum(plan, marketId) {
    cancelSearchRender(); state.composing = false;
    state.query = ''; el.searchInput.value = ''; setPlanSort(plan, true);
    const currentMinimum = state.minimums.get(plan);
    if (!currentMinimum?.markets.length) return;
    marketId = currentMinimum.markets[0].code;
    const row = [...el.priceRows.querySelectorAll('tr[data-market-id]')].find((r) => r.dataset.marketId === marketId);
    if (!row) return;
    if (state.highlightTimer) clearTimeout(state.highlightTimer);
    row.classList.add('is-highlighted'); row.scrollIntoView({ block: 'center', inline: 'nearest' });
    row.querySelector('.country-history-button')?.focus({ preventScroll: true });
    state.highlightTimer = setTimeout(() => row.classList.remove('is-highlighted'), 1800);
  }

  function semantic(market) { return { currency: market.currency, offers: market.offers.map((o) => ({ label: o.label, amounts: o.amounts.map((a) => a.amount) })) }; }
  function snapshotOffer(snapshot, plan) {
    const identity = planIdentity(plan);
    const matches = snapshot.offers.filter((offer) => planIdentity(offer.label) === identity);
    return matches.length === 1 ? matches[0] : null;
  }
  function historySnapshotIdentity(snapshot) {
    const identities = snapshot.offers.map(offer => planIdentity(offer.label));
    if (new Set(identities).size !== identities.length) return canonical(snapshot);
    return canonical({currency: snapshot.currency, offers: snapshot.offers.map((offer,index) => ({
      label: identities[index], amounts: offer.amounts
    })).sort((a,b) => a.label.localeCompare(b.label, 'en'))});
  }
  function historyEvents(market) {
    const changes = state.data.changes.filter((c) => c.code === market.code).sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
    const events = [];
    if (market.history_baseline) events.push(market.history_baseline);
    else if (changes.length) events.push({at: null, snapshot: changes[0].before});
    for (const change of changes) events.push({at: change.at, snapshot: change.after});
    const current = semantic(market);
    if (!events.length) events.push({at: null, snapshot: current});
    else if (historySnapshotIdentity(events.at(-1).snapshot) !== historySnapshotIdentity(current)) events.push({at: market.last_verified_at || null, snapshot: current});
    return events;
  }
  function compactHistory(events, plan) {
    const out = []; let key = null;
    for (const event of events) {
      const offer = snapshotOffer(event.snapshot, plan), next = `${event.snapshot.currency}|${offer ? offer.amounts.join('/') : '--'}`;
      if (!out.length && !offer) continue; // A new plan starts at its first observed offer.
      if (next === key) continue; out.push(event); key = next;
    }
    return out;
  }
  function countryHistoryPlans(market) {
    const labels = new Map(state.plans.map(plan => [planIdentity(plan), plan]));
    for (const event of historyEvents(market)) for (const offer of event.snapshot.offers) {
      const identity = planIdentity(offer.label);
      if (!labels.has(identity)) labels.set(identity, offer.label);
    }
    return [...labels.values()].sort(comparePlans);
  }
  function renderHistoryPlans() {
    const plans = countryHistoryPlans(state.activeMarket);
    planButtons(el.historyPlanControl, state.historyPlan, plan => {
      state.historyPlan = plan; renderHistoryPlans(); renderHistory();
    }, plans);
  }
  function renderHistory() {
    const market = state.activeMarket; if (!market) return;
    const offer = offerFor(market, state.historyPlan);
    el.historyLocalPrice.textContent = offer ? offer.amounts.map((a) => a.display).join(' / ') : '—';
    el.historyCnyPrice.textContent = offer ? offer.amounts.map((a) => cnyText(market, a)).join(' / ') : '—';
    const variantNote = document.querySelector('#historyVariantNote');
    variantNote.hidden = !offer || offer.amounts.length < 2;
    el.historyPlanHeader.textContent = shortPlan(state.historyPlan);
    const events = compactHistory(historyEvents(market), state.historyPlan); el.historyEventCount.textContent = `${Math.max(events.length - 1, 0)} 次`;
    el.historyRows.replaceChildren();
    for (const event of [...events].reverse()) {
      const tr = document.createElement('tr'), when = document.createElement('td'), currency = document.createElement('td'), price = document.createElement('td');
      when.textContent = event.at ? dateTime(event.at) : '时间未记录'; currency.textContent = event.snapshot.currency;
      const oldOffer = snapshotOffer(event.snapshot, state.historyPlan); price.textContent = oldOffer?.amounts?.length ? `${oldOffer.amounts.join(' / ')} ${event.snapshot.currency}` : '—';
      tr.append(when, currency, price); el.historyRows.append(tr);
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

  function openHistory(market, returnFocus) {
    refreshTimeDependentUi();
    returnFocus = [...el.priceRows.querySelectorAll('tr[data-market-id]')].find(row => row.dataset.marketId === market.code)?.querySelector('.country-history-button') || returnFocus;
    state.activeMarket = market; state.historyReturnFocus = returnFocus; state.historyPlan = state.activePlan;
    el.historyTitle.textContent = market.name; el.historySubtitle.textContent = `${market.code.toUpperCase()} · ${market.currency || '—'} · 价格更新于 ${dateTime(market.last_verified_at)}`;
    renderHistoryPlans(); renderHistory();
    focusDialogTarget([returnFocus], null);
    el.resetHistoryBackdrop?.();
    el.historyDialog.showModal();
  }
  function restoreHistoryFocus() {
    const marketId = state.activeMarket?.code;
    const original = state.historyReturnFocus;
    const current = [...el.priceRows.querySelectorAll('tr[data-market-id]')]
      .find(row => row.dataset.marketId === marketId)?.querySelector('.country-history-button');
    state.activeMarket = null;
    state.historyReturnFocus = null;
    if (!dialogReturnFocusWasMoved(el.historyDialog)) focusDialogTarget([original, current], el.priceWorkspace);
  }
  function closeHistory() {
    if (!el.historyDialog.open) return;
    el.historyDialog.close();
    // The native close event is queued. Restore synchronously so a replacement
    // table row owns focus as soon as the dialog has been dismissed.
    restoreHistoryFocus();
  }



  const minimumHistoryUi = { data: null, promise: null, status: 'idle', dialog: null, filterPlan: 'all', limit: 20, renderedTimeUsable: null };
  const MINIMUM_CAUSE_LABELS = {
    fx: '汇率变化',
    storefront: 'App Store 标价变化',
    mixed: '标价 + 汇率变化',
    scope: '比较范围变化',
    unknown: '原因未能确定',
  };

  function minimumHistoryCause(evidence) {
    if (evidence.gap) return 'unknown';
    if (evidence.scope_changed) return 'scope';
    if (!evidence.prices_changed) return evidence.fx_changed === true ? 'fx' : 'unknown';
    if (evidence.fx_changed === false) return 'storefront';
    return evidence.fx_changed === true ? 'mixed' : 'unknown';
  }

  function minimumHistoryCauseLabel(event) {
    const e = event.evidence;
    if (event.kind === 'initial' && !event.comparison) return '同期证据未记录';
    if (event.cause === 'unknown' && e?.prices_changed === false && e?.scope_changed === false
      && e?.fx_changed === true && e?.gap === true) return '汇率等因素';
    if (event.cause === 'unknown' && e?.gap === true) return '记录缺口';
    return MINIMUM_CAUSE_LABELS[event.cause] || '原因未确定';
  }

  function minimumHistoryNode(tag, text = '', className = '') {
    const node = document.createElement(tag);
    node.textContent = text;
    if (className) node.className = className;
    return node;
  }

  function validMinimumWinner(row) {
    return row && typeof row === 'object' && !Array.isArray(row)
      && Object.keys(row).sort().join(',') === 'cny,code,currency,local,name'
      && /^[a-z]{2}$/.test(row.code || '')
      && typeof row.name === 'string' && row.name.length > 0 && row.name.length <= 80
      && /^[A-Z]{3}$/.test(row.currency || '')
      && /^\d+(?:\.\d{1,3})?$/.test(row.local || '')
      && /^\d+\.\d{2}$/.test(row.cny || '');
  }

  function validateMinimumHistoryTimes(value) {
    const timestamp = value => {
      if (typeof value !== 'string' || !Number.isFinite(Date.parse(value))) throw Error('最低价历史时间错误');
      return Date.parse(value);
    };
    const checked = value.checked_at === null ? null : timestamp(value.checked_at);
    const first = value.first_observed_at === null ? null : timestamp(value.first_observed_at);
    const checkpoint = value.checkpoint === null ? null : timestamp(value.checkpoint.at);
    if (first !== null && (checked === null || first > checked)) throw Error('历史起点晚于检查时间');
    if (checkpoint !== null && (checked === null || checkpoint > checked || first === null || first > checkpoint)) throw Error('历史检查点时间错误');
    if (checkpoint === null && (value.events.length || value.gaps.length || first !== null)) throw Error('历史缺少检查点');
    if ((value.observations === 0) !== (checkpoint === null)) throw Error('历史观察次数错误');
    if (checkpoint !== null && timestamp(value.checkpoint.fx.updated_at) > checkpoint + 300000) throw Error('历史汇率时间异常');
    let last = -Infinity;
    for (const gap of value.gaps) {
      if (!gap || Object.keys(gap).sort().join(',') !== 'from,to') throw Error('历史缺口格式错误');
      const start = timestamp(gap.from), end = timestamp(gap.to);
      if (start >= end || start < last || checked === null || end > checked || checkpoint === null || end > checkpoint) throw Error('历史缺口时间错误');
      last = end;
    }
    last = -Infinity;
    const plans = new Map(), keys = new Set();
    for (const event of value.events) {
      const at = timestamp(event.at), key = event.plan + '|' + event.at;
      if (checked === null || checkpoint === null || at > checked || at > checkpoint || at < last || keys.has(key)) throw Error('历史事件时间错误');
      const previous = event.previous_at === null ? null : timestamp(event.previous_at);
      if (previous !== null && (previous >= at || (plans.has(event.plan) && previous < plans.get(event.plan)))) throw Error('历史前序时间错误');
      plans.set(event.plan, at); keys.add(key); last = at;
    }
    if (value.events.length && value.events[0].at !== value.first_observed_at) throw Error('历史起点不一致');
    if (checkpoint !== null && !value.pending_gap && value.checked_at !== value.checkpoint.at) throw Error('历史检查点未同步');
  }


  function validateMinimumComparison(event) {
    if (!Object.hasOwn(event, 'comparison')) return;
    const c = event.comparison;
    if (!c || Object.keys(c).sort().join(',') !== 'at,from,fx,missing,source_commit,source_revision,to'
      || c.at !== event.at || c.source_revision !== event.source_revision
      || (c.source_commit !== null && !/^[a-f0-9]{40}$/.test(c.source_commit || ''))
      || !Array.isArray(c.from) || c.from.length > 250 || !c.from.every(validMinimumWinner)
      || !Array.isArray(c.to) || canonical(c.to) !== canonical(event.to)
      || !Array.isArray(c.missing) || c.missing.length > 250) throw Error('同期比较证据错误');
    if (c.to.some(row => row.cny !== c.to[0].cny)) throw Error('同期最低价不一致');
    const old = new Map(event.from.map(row => [row.code, row.name]));
    const codes = c.from.map(row => row.code);
    for (const row of c.missing) {
      if (!row || Object.keys(row).sort().join(',') !== 'code,name' || old.get(row.code) !== row.name) throw Error('同期缺价证据错误');
      codes.push(row.code);
    }
    if (new Set(codes).size !== codes.length
      || canonical([...codes].sort()) !== canonical([...old.keys()].sort())) throw Error('同期比较地区错误');
    const fx = c.fx;
    if (!fx || Object.keys(fx).sort().join(',') !== 'rates,updated_at'
      || !Number.isFinite(Date.parse(fx.updated_at))
      || Date.parse(event.at) - Date.parse(fx.updated_at) < -300000
      || Date.parse(event.at) - Date.parse(fx.updated_at) > 36 * 3600000
      || !fx.rates || typeof fx.rates !== 'object') throw Error('同期汇率证据错误');
    const rows = [...c.from, ...c.to];
    const currencies = [...new Set(['USD', 'CNY', ...rows.map(row => row.currency)])].sort();
    if (canonical(Object.keys(fx.rates).sort()) !== canonical(currencies)
      || currencies.some(code => typeof fx.rates[code] !== 'string' || fx.rates[code].length > 40
        || !/^[0-9]+(?:\.[0-9]{1,12})?$/.test(fx.rates[code]) || Number(fx.rates[code]) <= 0)
      || Number(fx.rates.USD) !== 1) throw Error('同期汇率币种错误');
    const fraction = value => {
      const [whole, decimals = ''] = value.split('.');
      return [BigInt(whole + decimals), 10n ** BigInt(decimals.length)];
    };
    const [cnyN, cnyD] = fraction(fx.rates.CNY);
    for (const row of rows) {
      const [localN, localD] = fraction(row.local), [rateN, rateD] = fraction(fx.rates[row.currency]);
      const n = localN * rateD * cnyN, d = localD * rateN * cnyD;
      const cents = (2n * n * 100n + d) / (2n * d);
      if (cents !== BigInt(row.cny.replace('.', ''))) throw Error('同期价格与汇率不一致');
    }
  }

  // Winner identity follows minimum_history.py: sorted storefront codes, not prices.
  // Prices/FX may change between winner-change events and the latest checkpoint.
  function minimumWinnerIds(rows) {
    if (!Array.isArray(rows) || rows.length > 250
      || !rows.every((row, index) => validMinimumWinner(row)
        && (index === 0 || rows[index - 1].code < row.code))) throw Error('最低价历史赢家列表错误');
    return rows.map(row => row.code).join(',');
  }

  function validateMinimumHistoryChain(value) {
    const latest = new Map();
    for (const event of value.events) {
      const from = minimumWinnerIds(event.from), to = minimumWinnerIds(event.to);
      const previous = latest.get(event.plan);
      if (event.kind === 'initial') {
        if (previous || from || !to || event.previous_at !== null || event.cause !== 'initial') {
          throw Error('最低价历史初始事件错误');
        }
      } else if (!previous || event.previous_at === null
        || minimumWinnerIds(previous.to) !== from || from === to) {
        throw Error('最低价历史事件链断裂');
      }
      latest.set(event.plan, event);
    }
    if (value.checkpoint !== null) {
      const ids = new Set();
      for (const plan of value.checkpoint.plans) {
        if (!plan || typeof plan !== 'object' || Array.isArray(plan)
          || Object.keys(plan).sort().join(',') !== 'id,prices,scope,winners'
          || typeof plan.id !== 'string' || !/^ChatGPT [^\x00-\x1f\x7f<>]{1,70}$/.test(plan.id)
          || ids.has(plan.id) || !Array.isArray(plan.scope) || !Array.isArray(plan.prices)) {
          throw Error('最低价历史检查点套餐错误');
        }
        ids.add(plan.id);
        const winners = minimumWinnerIds(plan.winners);
        if (!winners || winners !== minimumWinnerIds(latest.get(plan.id)?.to || [])) {
          throw Error('最低价历史检查点与事件链不一致');
        }
      }
    }
  }

  function validateMinimumHistory(value) {
    const keys = 'checked_at,checkpoint,events,excluded_versions,first_observed_at,gaps,observations,pending_gap,project_since,schema';
    if (!value || typeof value !== 'object' || Array.isArray(value)
      || Object.keys(value).sort().join(',') !== keys
      || value.schema !== 1 || value.project_since !== '2026-09-24'
      || !Number.isInteger(value.observations) || value.observations < 0
      || !Number.isInteger(value.excluded_versions) || value.excluded_versions < 0
      || typeof value.pending_gap !== 'boolean'
      || !Array.isArray(value.gaps) || value.gaps.length > 20000
      || !Array.isArray(value.events) || value.events.length > 20000
      || (value.first_observed_at != null && !Number.isFinite(Date.parse(value.first_observed_at)))
      || (value.checked_at != null && !Number.isFinite(Date.parse(value.checked_at)))) {
      throw Error('最低价历史格式错误');
    }
    for (const event of value.events) {
      if (!event || typeof event !== 'object' || Array.isArray(event)
        || Object.keys(event).filter(key => key !== 'comparison').sort().join(',') !== 'at,cause,evidence,from,kind,plan,previous_at,source_revision,to'
        || typeof event.plan !== 'string' || !/^ChatGPT [^\x00-\x1f\x7f<>]{1,70}$/.test(event.plan)
        || !Number.isFinite(Date.parse(event.at))
        || (event.previous_at != null && !Number.isFinite(Date.parse(event.previous_at)))
        || !['initial', 'change'].includes(event.kind)
        || !['initial', 'fx', 'storefront', 'mixed', 'scope', 'unknown'].includes(event.cause)
        || !/^[a-f0-9]{64}$/.test(event.source_revision || '')
        || !Array.isArray(event.from) || !event.from.every(validMinimumWinner)
        || !Array.isArray(event.to) || !event.to.every(validMinimumWinner)
        || !event.evidence || typeof event.evidence !== 'object') {
        throw Error('最低价历史事件错误');
      }
      validateMinimumComparison(event);
      const evidence = event.evidence;
      if (Object.keys(evidence).sort().join(',') !== 'fx_changed,gap,prices_changed,scope_changed'
        || !['gap', 'prices_changed', 'scope_changed'].every(key => typeof evidence[key] === 'boolean')
        || ![true, false, null].includes(evidence.fx_changed)
        || event.cause !== (event.kind === 'initial' ? 'initial' : minimumHistoryCause(evidence))) {
        throw Error('最低价历史原因与证据不一致');
      }
    }
    if (value.checkpoint != null) {
      const checkpoint = value.checkpoint;
      if (!checkpoint || typeof checkpoint !== 'object'
        || Object.keys(checkpoint).sort().join(',') !== 'at,fx,plans,revision'
        || !Number.isFinite(Date.parse(checkpoint.at))
        || !/^[a-f0-9]{64}$/.test(checkpoint.revision || '')
        || !checkpoint.fx || typeof checkpoint.fx !== 'object'
        || !Array.isArray(checkpoint.plans) || checkpoint.plans.length < 1 || checkpoint.plans.length > 40) {
        throw Error('最低价历史检查点错误');
      }
    }
    validateMinimumHistoryTimes(value);
    validateMinimumHistoryChain(value);
    return value;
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
    filter.append(minimumHistoryNode('span', '筛选套餐', 'visually-hidden'));
    const select = document.createElement('select');
    select.id = 'minimumHistoryPlanFilter';
    select.setAttribute('aria-label', '筛选最低价历史套餐');
    select.addEventListener('change', () => {
      minimumHistoryUi.filterPlan = select.value;
      minimumHistoryUi.limit = 20;
      renderMinimumHistory();
    });
    filter.append(select); toolbar.append(filter);

    const close = minimumHistoryNode('button', '×', 'icon-button');
    close.type = 'button'; close.id = 'closeMinimumHistory'; close.setAttribute('aria-label', '关闭最低价历史');
    function restoreFocus() {
      if (dialog.open || !minimumHistoryUi.returnFocusPending) return;
      minimumHistoryUi.returnFocusPending = false;
      if (!dialogReturnFocusWasMoved(dialog)) focusDialogTarget(
        [el.minimumHistoryButton, document.querySelector('#minimumHistoryButton')], el.priceWorkspace);
    }
    function closeDialog() {
      if (!dialog.open) return;
      dialog.close();
      restoreFocus();
    }
    close.addEventListener('click', closeDialog);
    header.append(title, toolbar, close);

    const content = minimumHistoryNode('section', '', 'history-list');
    const status = minimumHistoryNode('p', '', 'minimum-history-status');
    status.id = 'minimumHistoryStatus'; status.hidden = true; status.setAttribute('aria-live', 'polite');
    const list = minimumHistoryNode('div'); list.id = 'minimumHistoryEvents';
    const more = minimumHistoryNode('button', '显示更多', 'minimum-history-button');
    more.type = 'button'; more.id = 'minimumHistoryMore'; more.hidden = true;
    more.addEventListener('click', () => { minimumHistoryUi.limit += 20; renderMinimumHistory(); });
    const note = minimumHistoryNode('p', '箭头表示最低价地区的变化。此前并列最低的地区，更新后的金额可能已不同。缺失价格会注明。', 'minimum-history-note');
    note.id = 'minimumHistoryNote'; note.hidden = true;
    const retry = minimumHistoryNode('button', '重新读取历史', 'minimum-history-button');
    retry.type = 'button'; retry.id = 'minimumHistoryRetry'; retry.hidden = true;
    retry.addEventListener('click', () => { void loadMinimumHistory(); });

    content.append(status, list, more, note, retry);
    dialog.append(header, content);
    minimumHistoryUi.resetBackdrop = bindDialogBackdropDismiss(dialog, closeDialog);
    dialog.addEventListener('cancel', event => { event.preventDefault(); closeDialog(); });
    dialog.addEventListener('close', restoreFocus);
    document.body.append(dialog);
    minimumHistoryUi.dialog = dialog;
    return dialog;
  }

  function minimumWinnerSummary(rows) {
    if (!rows.length) return '暂无';
    const values = rows.map((row) => `${row.name}（¥${Number(row.cny).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}）`);
    return values.join('、');
  }

  function minimumEventSummary(event) {
    const current = new Map((event.comparison?.from || []).map(row => [row.code, row]));
    const previous = event.from.map(row => current.has(row.code)
      ? minimumWinnerSummary([current.get(row.code)])
      : row.name + '（同期价' + (event.comparison ? '缺失' : '未记录') + '）');
    const from = previous.join('、');
    const beforeStatus = previous.length > 1 ? '此前并列最低' : '';
    const winners = event.comparison?.to || event.to;
    const afterStatus = winners.length > 1 ? '并列最低' : '';
    return (from || '暂无') + beforeStatus + ' → ' + minimumWinnerSummary(winners) + afterStatus;
  }

  function minimumHistoryTimeUsable(history) {
    // Publication verifies wall time; the frontend retains format/chronology checks only.
    return !history || history.checked_at === null
      || Number.isFinite(Date.parse(history.checked_at));
  }

  function renderMinimumHistoryStatus() {
    const timeUsable = minimumHistoryTimeUsable(minimumHistoryUi.data);
    const h = timeUsable ? minimumHistoryUi.data : null;
    const status = document.querySelector('#minimumHistoryStatus');
    const parts = [];
    const recordedAt = h?.checkpoint?.at;
    if (recordedAt) parts.push(`记录截至 ${dateTime(recordedAt)}`);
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
    const history = timeUsable ? minimumHistoryUi.data : null;
    if (!history) {
      document.querySelector('#minimumHistoryEvents').replaceChildren();
      handoffMinimumHistoryFocus(document.querySelector('#minimumHistoryToolbar select'), true, false);
      handoffMinimumHistoryFocus(document.querySelector('#minimumHistoryMore'), true, false);
      document.querySelector('#minimumHistoryToolbar').hidden = true;
      document.querySelector('#minimumHistoryMore').hidden = true;
      document.querySelector('#minimumHistoryNote').hidden = true;
      return;
    }
    const currentDisplay = new Map(state.plans.map((plan) => [planIdentity(plan), plan]));
    const plans = [...new Set([
      ...state.plans.map(planIdentity),
      ...history.events.map((event) => planIdentity(event.plan)),
    ])].sort(comparePlans);
    const displayPlan = (identity) => currentDisplay.get(identity) || identity;
    if (minimumHistoryUi.filterPlan !== 'all' && !plans.includes(minimumHistoryUi.filterPlan)) minimumHistoryUi.filterPlan = 'all';

    const select = document.querySelector('#minimumHistoryPlanFilter');
    const keepFocus = document.activeElement === select;
    select.replaceChildren();
    const all = minimumHistoryNode('option', '全部套餐'); all.value = 'all'; select.append(all);
    for (const plan of plans) {
      const option = minimumHistoryNode('option', shortPlan(displayPlan(plan))); option.value = plan; select.append(option);
    }
    select.value = minimumHistoryUi.filterPlan;
    document.querySelector('#minimumHistoryToolbar').hidden = false;
    if (keepFocus) select.focus({ preventScroll: true });

    const series = history.events
      .filter((event) => event.kind === 'change'
        && (minimumHistoryUi.filterPlan === 'all' || planIdentity(event.plan) === minimumHistoryUi.filterPlan))
      .sort((a, b) => Date.parse(b.at) - Date.parse(a.at) || comparePlans(a.plan, b.plan));

    const list = document.querySelector('#minimumHistoryEvents');
    list.replaceChildren();
    if (!series.length) list.append(minimumHistoryNode('p', history.checkpoint ? '暂无最低价变更记录。' : '暂无可核验记录。', 'minimum-history-empty'));
    for (const event of series.slice(0, minimumHistoryUi.limit)) {
      const item = minimumHistoryNode('article', '', 'minimum-history-event');
      const meta = minimumHistoryNode('div', '', 'minimum-history-event-meta');
      meta.append(
        minimumHistoryNode('span', dateTime(event.at), 'minimum-history-date'),
        minimumHistoryNode('span', shortPlan(displayPlan(planIdentity(event.plan))), 'minimum-history-plan')
      );
      const change = minimumHistoryNode('strong', minimumEventSummary(event), 'minimum-history-change');
      const cause = minimumHistoryNode('span', minimumHistoryCauseLabel(event), 'minimum-history-cause');
      if (event.evidence.gap) cause.title = '期间记录不连续，无法完整归因；箭头金额使用换榜时的同期证据';
      item.append(meta, change, cause); list.append(item);
    }
    const more = document.querySelector('#minimumHistoryMore');
    handoffMinimumHistoryFocus(more, series.length <= minimumHistoryUi.limit);
    more.hidden = series.length <= minimumHistoryUi.limit;
    document.querySelector('#minimumHistoryNote').hidden = false;
  }

  async function readMinimumHistoryResponse(response) {
    const maximumBytes = 2_000_000;
    const declared = response.headers.get('content-length');
    if (/^\d+$/.test(declared ?? '') && Number(declared) > maximumBytes) {
      await response.body?.cancel().catch(() => {});
      throw Error('最低价历史过大');
    }
    if (!response.body?.getReader) throw Error('最低价历史响应不可读取');
    const reader = response.body.getReader();
    const decoder = new TextDecoder('utf-8', { fatal: true });
    let receivedBytes = 0;
    const text = [];
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        receivedBytes += value.byteLength;
        if (receivedBytes > maximumBytes) throw Error('最低价历史过大');
        text.push(decoder.decode(value, { stream: true }));
      }
      text.push(decoder.decode());
      return JSON.parse(text.join(''));
    } catch (error) {
      await reader.cancel().catch(() => {});
      throw error;
    } finally {
      reader.releaseLock();
    }
  }

  async function loadMinimumHistory() {
    if (minimumHistoryUi.promise) return minimumHistoryUi.promise;
    minimumHistoryUi.status = 'loading';
    if (minimumHistoryUi.data) renderMinimumHistory();
    renderMinimumHistoryStatus();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    minimumHistoryUi.promise = (async () => {
      try {
        const url = new URL('./data/minimum-history.json', location.href);
        url.searchParams.set('revision', state.data?.revision || 'current');
        const response = await fetch(url, { cache: 'no-store', credentials: 'omit', redirect: 'error', signal: controller.signal });
        if (!response.ok || !/application\/json/i.test(response.headers.get('content-type') || '')) throw Error('最低价历史不可用');
        const value = validateMinimumHistory(await readMinimumHistoryResponse(response));
        const previous = minimumHistoryUi.data?.checked_at;
        if (previous && (!value.checked_at || Date.parse(value.checked_at) < Date.parse(previous))) {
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
        clearTimeout(timer);
        minimumHistoryUi.promise = null;
        renderMinimumHistoryStatus();
      }
    })();
    return minimumHistoryUi.promise;
  }

  function openMinimumHistory() {
    const dialog = ensureMinimumHistoryDialog();
    minimumHistoryUi.filterPlan = 'all';
    minimumHistoryUi.limit = 20;
    minimumHistoryUi.returnFocusPending = true;
    focusDialogTarget([el.minimumHistoryButton], null);
    minimumHistoryUi.resetBackdrop?.();
    dialog.showModal();
    renderMinimumHistory();
    // A later accepted history is already sufficient for this page snapshot.
    // Only unobserved/older history needs a refresh; visitor time is not evidence.
    if (!minimumHistoryUi.data || (minimumHistoryTimeUsable(minimumHistoryUi.data) && state.data
      && (minimumHistoryUi.data.checked_at === null
        || Date.parse(minimumHistoryUi.data.checked_at) < Date.parse(state.data.generated_at)))) void loadMinimumHistory();
  }

  function updateTableScrollMode() {
    const scroller = el.priceWorkspace.querySelector('.table-scroll');
    if (!scroller) return;
    // Measure the fixed-width table in its original horizontal-scroll layout.
    // Removal, measurement and restoration are synchronous, before the next paint.
    scroller.classList.remove('table-fits');
    if (!el.priceWorkspace.classList.contains('price-ui-ready')
      || matchMedia('(max-width: 1100px)').matches) return;
    if (scroller.scrollWidth <= scroller.clientWidth + 1) scroller.classList.add('table-fits');
  }

  function backButton() {
    const rect = el.priceWorkspace.getBoundingClientRect();
    const visible = (rect.top < -120 && rect.bottom > 120) || document.activeElement === el.backToTableButton;
    el.backToTableButton.classList.toggle('is-visible', visible); el.backToTableButton.setAttribute('aria-hidden', String(!visible)); el.backToTableButton.tabIndex = visible ? 0 : -1;
  }
  function bind() {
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
    el.searchInput.addEventListener('compositionstart', () => { state.composing = true; cancelSearchRender(); });
    el.searchInput.addEventListener('compositionend', () => { state.composing = false; scheduleSearchRender(); });
    el.searchInput.addEventListener('input', event => {
      if (!state.composing && !event.isComposing) scheduleSearchRender();
    });
    addEventListener('popstate', () => {
      readComparisonUrl(); renderMobilePlans(); renderTable();
    });
    el.minimumHistoryButton?.addEventListener('click', openMinimumHistory);
    el.closeHistory.addEventListener('click', closeHistory);
    el.historyDialog.addEventListener('close', () => {
      if (!el.historyDialog.open && (state.activeMarket || state.historyReturnFocus)) restoreHistoryFocus();
    });
    el.historyDialog.addEventListener('cancel', event => { event.preventDefault(); closeHistory(); });
    el.resetHistoryBackdrop = bindDialogBackdropDismiss(el.historyDialog, closeHistory);
    el.backToTableButton.addEventListener('click', () => { el.priceWorkspace.scrollIntoView({ behavior: 'smooth', block: 'start' }); el.priceWorkspace.focus({ preventScroll: true }); });
    addEventListener('scroll', () => { if (!state.scrollFrame) state.scrollFrame = requestAnimationFrame(() => { state.scrollFrame = null; backButton(); }); }, { passive: true });
    el.backToTableButton.addEventListener('blur', backButton);
    addEventListener('resize', () => { updateTableScrollMode(); backButton(); revealSelectedPlan(el.mobilePlanControl); revealSelectedPlan(el.historyPlanControl); }, { passive: true });
  }

  async function start() {
    const raw = JSON.parse($('price-data').textContent);
    validate(raw);
    await verifyRevision(raw);
    state.data = raw;
    state.plans = orderedPlans();
    const defaultPlan = state.plans.includes('ChatGPT Plus') ? 'ChatGPT Plus' : state.plans[0];
    state.activePlan = defaultPlan;
    state.sortPlan = defaultPlan;
    readComparisonUrl();
    el.searchInput.value = '';
    state.historyPlan = state.activePlan;
    freshnessSignature = timeDependentSignature();
    calculateMinimums();
    renderMinimums();
    renderStats();
    renderFreshness();
    renderMobilePlans();
    bind();
    renderTable();
    backButton();
    el.searchInput.disabled = false;
    if (el.minimumHistoryButton) el.minimumHistoryButton.disabled = false;
    el.priceWorkspace.classList.add('price-ui-ready');
    updateTableScrollMode();
    void loadIcons();
    // No background polling: tab return reuses the accepted snapshot and history.
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) return;
      // Optional history retains its own validated chronology and accepted records.
      if (minimumHistoryUi.dialog?.open && minimumHistoryUi.data
        && minimumHistoryTimeUsable(minimumHistoryUi.data) !== minimumHistoryUi.renderedTimeUsable) renderMinimumHistory();
      refreshTimeDependentUi();
    });
  }
  start().catch((error) => { console.error(error); el.freshnessWarning.hidden = false; el.freshnessWarning.textContent = '交互功能未能启动，当前仍显示静态价格'; });
})();
