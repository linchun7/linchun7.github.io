export const METRICS = Object.freeze({premium:'原保险保费',profit:'净利润',assets:'总资产',equity:'净资产'});
export const YEAR = 2025;

// Synthetic public projection only: exact integer amounts in RMB fen, or null.
export function validate(rows) {
  const ids = new Set();
  for (const row of rows) {
    if (Object.keys(row).sort().join(',') !== 'id,metrics,name,year'
      || row.year !== YEAR || !/^demo-[0-9]+$/.test(row.id) || ids.has(row.id)
      || typeof row.name !== 'string' || !row.name.startsWith('虚构示例')
      || !row.metrics || Object.keys(row.metrics).sort().join(',') !== 'assets,equity,premium,profit') throw Error('Invalid synthetic row');
    ids.add(row.id);
    for (const [key,value] of Object.entries(row.metrics)) {
      if (value !== null && (!Number.isSafeInteger(value) || (['assets','premium'].includes(key) && value < 0))) throw Error('Invalid metric');
    }
  }
  return rows;
}
export function view(rows, metric, direction = 'desc', search = '') {
  if (!Object.hasOwn(METRICS, metric) || !['asc','desc'].includes(direction)) throw Error('Invalid sort');
  const byId = (a,b) => a.id.localeCompare(b.id,'en');
  const ranked = rows.filter(r => r.metrics[metric] !== null).sort((a,b) => b.metrics[metric]-a.metrics[metric] || byId(a,b));
  const ranks = new Map();
  ranked.forEach((r,i) => ranks.set(r.id, i > 0 && ranked[i-1].metrics[metric] === r.metrics[metric] ? ranks.get(ranked[i-1].id) : i+1));
  const ordered = direction === 'asc' ? [...ranked].sort((a,b)=>a.metrics[metric]-b.metrics[metric] || byId(a,b)) : ranked;
  const needle = search.trim().normalize('NFKC').toLowerCase();
  return {eligible:ranked.length, rows:[...ordered,...rows.filter(r=>!ranks.has(r.id)).sort(byId)]
    .filter(r=>r.name.normalize('NFKC').toLowerCase().includes(needle))
    .map(r=>({...r,rank:ranks.get(r.id) ?? null}))};
}
export const fixtures = validate([
  { id:'demo-1', year:2025, name:'虚构示例甲', metrics:{premium:201000000000,profit:9500000000,assets:542000000000,equity:45300000000} },
  { id:'demo-2', year:2025, name:'虚构示例乙', metrics:{premium:201000000000,profit:-4200000000,assets:310000000000,equity:null} },
  { id:'demo-3', year:2025, name:'虚构示例丙', metrics:{premium:null,profit:0,assets:610000000000,equity:31000000000} },
  { id:'demo-4', year:2025, name:'虚构示例丁', metrics:{premium:125000000000,profit:null,assets:null,equity:15000000000} },
]);
