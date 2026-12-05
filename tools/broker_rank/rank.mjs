export const metrics = Object.freeze({
  revenue: '营业收入', profit: '净利润', assets: '总资产', equity: '净资产',
});
export const years = [2025, 2024, 2023, 2022];
const compare = (a, b) => a === b ? 0 : a > b ? 1 : -1;
export function standings(rows, metric) {
  if (!Object.hasOwn(metrics, metric)) throw new TypeError('Unknown ranking metric');
  const sorted = rows.toSorted((a, b) => compare(BigInt(b[metric]), BigInt(a[metric])) ||
    compare(a.id, b.id));
  let rank = 0;
  return sorted.map((item, i) => {
    if (!i || item[metric] !== sorted[i-1][metric]) rank = i+1;
    return {...item, rank};
  });
}
export function getYear(rows, year, metric) {
  const now = standings(rows.filter(row => row.year === year), metric);
  const previous = new Map(standings(rows.filter(row => row.year === year-1), metric)
    .map(row => [row.id, row]));
  return now.map(row => {
    const old = previous.get(row.id);
    return {...row, delta: !old || row.changedFromPrevious ? null : old.rank - row.rank};
  });
}
export function money(value) {
  const fen = BigInt(value);
  const neg = fen < 0n;
  const centsOf100m = ((neg ? -fen : fen) + 50000000n) / 100000000n;
  return (neg && centsOf100m ? '−' : '') + (centsOf100m / 100n).toLocaleString('zh-CN')
    + '.' + String(centsOf100m % 100n).padStart(2,'0');
}
