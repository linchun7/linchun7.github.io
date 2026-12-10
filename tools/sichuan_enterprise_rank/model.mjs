const fields = ['rank', 'name', 'city', 'revenue', 'delta'];
const zh = new Intl.Collator('zh-CN', { numeric: true });
export const key = value => value.normalize('NFKC').replace(/\s+/gu, '');
// Only documented alternate listings are normalized; unrelated group and subsidiary records stay separate.
const aliases = new Map([
  ['2024:'+key('成都世纪贸易有限公司'), key('成都京东世纪贸易有限公司')],
]);
export const identityKey = (name, edition) => aliases.get(edition+':'+key(name)) ?? key(name);
export function historicalNameMatches(name, search, edition) {
  const needle = key(search).toLowerCase(), id = identityKey(name, edition);
  return key(name).toLowerCase().includes(needle) || id.toLowerCase().includes(needle)
    || [...aliases].some(([old, current])=>current===id && old.slice(old.indexOf(':')+1).toLowerCase().includes(needle));
}
export const sortFields = Object.freeze(fields);
export const formatRevenue = value => {
  const whole = Math.trunc(value / 100);
  const cents = value % 100;
  return whole.toLocaleString('zh-CN') + (cents ? '.' + String(cents).padStart(2, '0') : '');
};
export function validateEdition(rows, meta) {
  if (!Array.isArray(rows) || rows.length !== meta.count) throw new Error('Invalid row count');
  const seen = new Set();
  rows.forEach((r, i) => {
    if (r.rank !== i + 1 || typeof r.name !== 'string' || !key(r.name) || seen.has(identityKey(r.name, meta.edition))
      || !Number.isSafeInteger(r.revenueHundredYuan) || r.revenueHundredYuan <= 0
      || (i && r.revenueHundredYuan > rows[i - 1].revenueHundredYuan)
      || (meta.hasCity ? typeof r.city !== 'string' || !r.city.trim() : r.city !== undefined))
      throw new Error('Invalid ranking row ' + (i + 1));
    seen.add(identityKey(r.name, meta.edition));
  });
  return rows;
}
export function compareEdition(rows, previous) {
  const before = new Map((previous || []).map(r => [identityKey(r.name, r.edition), r.rank]));
  return rows.map(r => ({ ...r, delta: before.has(identityKey(r.name, r.edition)) ? before.get(identityKey(r.name, r.edition)) - r.rank : null }));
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
export const mainSource = meta => meta.edition === 2025 ? meta.sources.at(-1) : meta.sources[0];
