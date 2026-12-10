const fields = ['rank', 'name', 'city', 'revenue', 'delta'];
const zh = new Intl.Collator('zh-CN', { numeric: true });
export const key = value => value.normalize('NFKC').replace(/\s+/gu, '');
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
    if (r.rank !== i + 1 || typeof r.name !== 'string' || !key(r.name) || seen.has(key(r.name))
      || !Number.isSafeInteger(r.revenueHundredYuan) || r.revenueHundredYuan <= 0
      || (i && r.revenueHundredYuan > rows[i - 1].revenueHundredYuan)
      || (meta.hasCity ? typeof r.city !== 'string' || !r.city.trim() : r.city !== undefined))
      throw new Error('Invalid ranking row ' + (i + 1));
    seen.add(key(r.name));
  });
  return rows;
}
export function compareEdition(rows, previous) {
  const before = new Map((previous || []).map(r => [key(r.name), r.rank]));
  return rows.map(r => ({ ...r, delta: before.has(key(r.name)) ? before.get(key(r.name)) - r.rank : null }));
}
export function query(rows, { search = '', city = '', field = 'rank', direction = 'asc' } = {}) {
  const needle = key(search).toLowerCase();
  const value = r => field === 'revenue' ? r.revenueHundredYuan : r[field];
  const sign = direction === 'desc' ? -1 : 1;
  return rows.filter(r => (!city || r.city === city) && (!needle || key(r.name).toLowerCase().includes(needle))).sort((a, b) => {
    const av = value(a), bv = value(b);
    if (av == null || bv == null) return av == null && bv == null ? a.rank - b.rank : av == null ? 1 : -1;
    const diff = typeof av === 'number' ? av - bv : zh.compare(av, bv);
    return sign * diff || a.rank - b.rank;
  });
}
