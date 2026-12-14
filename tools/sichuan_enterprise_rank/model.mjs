const fields = ['rank', 'name', 'city', 'revenue', 'delta'];
const zh = new Intl.Collator('zh-CN', { numeric: true });
export const key = value => value.normalize('NFKC').replace(/\s+/gu, '');
// Only documented alternate listings are normalized; unrelated group and subsidiary records stay separate.
const aliases = new Map([
  ['2024:'+key('成都世纪贸易有限公司'), key('成都京东世纪贸易有限公司')],
  [2021+':'+key('四川省交通建设集团股份有限公司'), key('四川省交通建设集团有限责任公司')],
  [2022+':'+key('四川省交通建设集团股份有限公司'), key('四川省交通建设集团有限责任公司')],
  [2021+':'+key('四川新派餐饮管理有限公司'), key('四川新派餐饮管理集团有限公司')],
  [2023+':'+key('四川新派餐饮管理有限公司'), key('四川新派餐饮管理集团有限公司')],
  [2024+':'+key('四川新派餐饮管理有限公司'), key('四川新派餐饮管理集团有限公司')],
  [2021+':'+key('成都城建投资管理集团有限公司'), key('成都城建投资管理集团有限责任公司')],
  [2021+':'+key('国机重型装备集团有限公司'), key('国机重型装备集团股份有限公司')],
  [2021+':'+key('四川邦泰投资有限责任公司'), key('四川邦泰投资集团有限责任公司')],
]);
const identityEvidence = new Map([
  [key('成都京东世纪贸易有限公司'), ['2024 年原榜写法不同，已用同统计期披露核对。', 'https://www.sctyzx.gov.cn/tzzx/202410/54310159.html']],
  [key('四川省交通建设集团有限责任公司'), ['2022 年 11 月更名为四川省交通建设集团有限责任公司。', 'https://static.cninfo.com.cn/finalpage/2025-06-28/1224015954.PDF#page=1']],
  [key('四川新派餐饮管理集团有限公司'), ['海底捞历年年报确认新旧名称属于同一家子公司。', 'https://www.hkexnews.hk/listedco/listconews/sehk/2026/0424/2026042401135_c.pdf#page=10']],
  [key('成都城建投资管理集团有限责任公司'), ['同一企业在榜单和公开披露中使用了不同写法。', 'https://static.sse.com.cn/disclosure/bond/announcement/company/c/new/2026-04-30/244026_20260430_ZISZ.pdf#page=11']],
  [key('国机重型装备集团股份有限公司'), ['早期榜单使用简写，发行人当期披露采用全称。', 'https://www.sinomach-he.cn/xwzx/zzxw/202412/t20241214_489414.html']],
  [key('四川邦泰投资集团有限责任公司'), ['同一统计期的综合榜和民企榜写法不同，公布的营业收入一致。', 'https://www.scecea.org.cn/uploadfile/2022/1216/20221216020221558.pdf#page=4']],
]);
export const historyEvidenceFor = id => identityEvidence.get(id);
export const identityKey = (name, edition) => aliases.get(edition+':'+key(name)) ?? key(name);
export const isArchiveEdition = year => year === 2012 || year === 2019 || year === 2020;
export function editionSummary(meta, count) {
  const period = meta.releaseDate ? '发布于 ' + meta.releaseDate : '统计 ' + meta.fiscalYear + ' 年';
  const inferred = Number.isInteger(meta.estimatedFiscalYear) ? ' · 统计期据同期资料推定为 ' + meta.estimatedFiscalYear + ' 年' : '';
  return meta.edition + ' 年版 · ' + period + inferred + ' · ' + count + ' / ' + meta.count + ' 家';
}
export function mobileEditionSummary(meta, count, filtered = false) {
  const period = meta.releaseDate ? '发布于 ' + meta.releaseDate : '统计 ' + meta.fiscalYear + ' 年';
  const inferred = Number.isInteger(meta.estimatedFiscalYear) ? ' · 推定统计 ' + meta.estimatedFiscalYear + ' 年' : '';
  return period + inferred + (filtered ? ' · 找到 ' + count + ' 家' : '');
}
// Permit only this regulator-documented link across restored archive editions.
const daduheRename = Object.freeze({
  former: '国电大渡河流域水电开发有限公司',
  current: '国能大渡河流域水电开发有限公司',
  source: 'https://scb.nea.gov.cn/xxgk/xzxk/202310/t20231009_134856.html',
});
export function publishedRenameFor(name, edition) {
  const publishedName = edition === 2019 || edition === 2020 ? daduheRename.former
    : edition === 2021 ? daduheRename.current : null;
  return publishedName && key(name) === publishedName ? daduheRename : null;
}
export function historicalNameMatches(name, search, edition) {
  const needle = key(search).toLowerCase(), id = identityKey(name, edition);
  const rename = publishedRenameFor(name, edition);
  if (rename && [rename.former,rename.current].some(alias=>key(alias).toLowerCase().includes(needle))) return true;
  if (isArchiveEdition(edition)) return key(name).toLowerCase().includes(needle);
  return key(name).toLowerCase().includes(needle) || id.toLowerCase().includes(needle)
    || [...aliases].some(([old, current])=>current===id && old.slice(old.indexOf(':')+1).toLowerCase().includes(needle));
}
export const sortFields = Object.freeze(fields);
export const formatRevenue = value => {
  const whole = Math.trunc(value / 100);
  const cents = value % 100;
  return whole.toLocaleString('zh-CN') + '.' + String(cents).padStart(2, '0');
};
export function validateEdition(rows, meta) {
  if (!Array.isArray(rows) || rows.length !== meta.count) throw new Error('Invalid row count');
  const seen = new Set();
  rows.forEach((r, i) => {
    if (r.rank !== i + 1 || typeof r.name !== 'string' || !key(r.name) || seen.has(identityKey(r.name, meta.edition))
      || !Number.isSafeInteger(r.revenueHundredYuan) || r.revenueHundredYuan <= 0
      || (i && r.revenueHundredYuan > rows[i - 1].revenueHundredYuan)
      || (meta.hasCity ? !(typeof r.city === 'string' && r.city.trim() || meta.cityKind === 'registeredSupplement' && r.city === null) : r.city !== undefined))
      throw new Error('Invalid ranking row ' + (i + 1));
    seen.add(identityKey(r.name, meta.edition));
  });
  return rows;
}
// Each restored archive edition is an independent scope, even next to another archive year.
export const sameHistoryScope = (year, candidate) => year === candidate
  || (!isArchiveEdition(year) && !isArchiveEdition(candidate));
export const isJointRankingEntry = row => row.name === '成都蛟龙港' && row.edition >= 2021 && row.edition <= 2025;
export const displayCity = row => row.city || '—';
// Explicit comparisons only drive displayed deltas, never history or aliases.
function compileExplicitComparisons(pairs, previous, current, targetEdition) {
  if (!Array.isArray(pairs) || !previous?.length || !current?.length
      || previous.some(r => r.edition !== targetEdition - 1)
      || current.some(r => r.edition !== targetEdition))
    throw new Error('Invalid ' + targetEdition + ' comparison inputs');
  const before = new Map(previous.map(row => [row.rank,row]));
  const after = new Map(current.map(row => [row.rank,row]));
  const usedBefore = new Set(), changes = new Map();
  for (const tuple of pairs) {
    if (!Array.isArray(tuple) || tuple.length !== 4) throw new Error('Invalid ' + targetEdition + ' comparison tuple');
    const [fromRank, fromName, toRank, toName] = tuple;
    const a = before.get(fromRank), b = after.get(toRank);
    const isJiaolong = fromName === '成都蛟龙港' || toName === '成都蛟龙港';
    const approvedJoint = targetEdition === 2020 && fromRank === 36 && toRank === 34
      && fromName === '成都蛟龙港' && toName === '成都蛟龙港';
    if (!a || !b || a.name !== fromName || b.name !== toName
        || ((isJiaolong || isJointRankingEntry(a) || isJointRankingEntry(b)) && !approvedJoint)
        || usedBefore.has(fromRank) || changes.has(toRank))
      throw new Error('Invalid or duplicate ' + targetEdition + ' comparison: ' + fromRank + ' → ' + toRank);
    usedBefore.add(fromRank);
    changes.set(toRank,fromRank - toRank);
  }
  return changes;
}
export const compile2020Comparisons = (pairs, previous, current) =>
  compileExplicitComparisons(pairs, previous, current, 2020);
export const compile2021Comparisons = (pairs, previous, current) =>
  compileExplicitComparisons(pairs, previous, current, 2021);
export function compareEdition(rows, previous, approved2021, approved2020) {
  const target = rows[0]?.edition, prior = previous?.[0]?.edition;
  const explicit = target === 2020 && prior === 2019 ? approved2020
    : target === 2021 && prior === 2020 ? approved2021 : undefined;
  if (explicit) return rows.map(r => ({ ...r, delta: explicit.get(r.rank) ?? null }));
  const before = new Map((previous || []).filter(r => !isJointRankingEntry(r) && sameHistoryScope(rows[0]?.edition, r.edition)).map(r => [identityKey(r.name, r.edition), r.rank]));
  return rows.map(r => ({ ...r, delta: !isJointRankingEntry(r) && before.has(identityKey(r.name, r.edition)) ? before.get(identityKey(r.name, r.edition)) - r.rank : null }));
}
export function query(rows, { search = '', city = '', field = 'rank', direction = 'asc' } = {}) {
  const value = r => field === 'revenue' ? r.revenueHundredYuan : r[field];
  const sign = direction === 'desc' ? -1 : 1;
  return rows.filter(r => (!city || r.city === city) && historicalNameMatches(r.name, search, r.edition)).sort((a, b) => {
    const av = value(a), bv = value(b);
    if (av == null || bv == null) return av == null && bv == null ? a.rank - b.rank : av == null ? 1 : -1;
    const diff = typeof av === 'number' ? av - bv : zh.compare(av, bv);
    return sign * diff || a.rank - b.rank;
  });
}

export function unpackEditions(entries, manifest) {
  return new Map(manifest.editions.map(meta=>{
    const raw=entries[meta.edition];
    if (!Array.isArray(raw) || raw.some(r=>!Array.isArray(r) || r.length !== (meta.hasCity ? 3 : 2))) throw new Error('Invalid embedded edition');
    return [meta.edition,validateEdition(raw.map(([name,revenueHundredYuan,city],i)=>({rank:i+1,edition:meta.edition,name,revenueHundredYuan,...(meta.hasCity?{city}:{})})),meta)];
  }));
}
export const cityLabel = meta => meta.cityKind === 'registeredSupplement' ? '注册地' : '所在地';
export const cityAllLabel = meta => meta.cityKind === 'registeredSupplement' ? '全部注册地' : '全部地区';
export const mainSource = meta => meta.edition === 2025 ? meta.sources.at(-1) : meta.sources[0];
