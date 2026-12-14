import {matchesVerifiedAlias} from "../annual_rankings/comparison.mjs?v=13";
export function validateIndex(index) {
  if (!index || index.version !== 1 || !Array.isArray(index.editions) || !index.editions.length) throw new Error("missing index");
  const seen = new Set();
  for (const e of index.editions) {
    if (!e || !Number.isSafeInteger(e.edition) || !Number.isSafeInteger(e.dataYear) || !Number.isSafeInteger(e.publishedYear) ||
        e.dataYear > e.publishedYear || e.publishedYear < e.edition || e.publishedYear - e.dataYear > 2 ||
        !/^https:\/\/www\.ccfa\.org\.cn\/portal\/cn\/xiangxi\.jsp\?id=\d+(?:&[\w]+=[\w-]+)*$/.test(e.source) ||
        typeof e.notes !== "string" || !/^data\/\d{4}\.json$/.test(e.file) || e.file !== `data/${e.edition}.json` || seen.has(e.edition) || (e.tiedRanks!==undefined&&(e.edition!==2016 || JSON.stringify(e.tiedRanks)!=="[74]"))) throw new Error("invalid edition");
    seen.add(e.edition);
  }
  return index.editions.slice().sort((a,b)=>b.dataYear-a.dataYear || b.edition-a.edition);
}

export function validateRows(doc, e) {
  if (!doc || doc.edition !== e.edition || !Array.isArray(doc.rows) || doc.rows.length !== 100) throw new Error("incomplete edition");
  const ranks = new Set();
  for (const [i,r] of doc.rows.entries()) {
    const prev=doc.rows[i-1];
    const documentedTie=e.tiedRanks?.includes(r?.rank)&&prev?.rank===r?.rank&&prev?.salesWan===r?.salesWan&&doc.rows[i-2]?.rank!==r?.rank;
    if (!r || !Number.isSafeInteger(r.rank) || r.rank < 1 || r.rank > 100 || (ranks.has(r.rank)&&!documentedTie) ||
        typeof r.name !== "string" || !r.name.trim() ||
        (r.salesWan !== null && (!Number.isSafeInteger(r.salesWan) || r.salesWan < 0)) ||
        (r.stores !== null && (!Number.isSafeInteger(r.stores) || r.stores < 0))) throw new Error("invalid row");
    ranks.add(r.rank);
  }
  return doc.rows;
}
const collator = new Intl.Collator("zh-CN");
const normalize = s => s.normalize("NFKC").replace(/\s+/g,"").toLocaleLowerCase("zh-CN");
export function queryRows(rows, search, sort, direction) {
  const k = {rank:"rank",name:"name",sales:"salesWan",stores:"stores"}[sort];
  const needle = normalize(search);
  return rows.filter(r=>normalize(r.name).includes(needle)||matchesVerifiedAlias(r.name,needle,"chain")).sort((a,b)=>{
    if (!k) return a.rank-b.rank;
    if (a[k] === null || b[k] === null) return (a[k] === null)-(b[k] === null) || a.rank-b.rank;
    const n = k === "name" ? collator.compare(a[k],b[k]) : a[k]-b[k];
    return (direction === "desc" ? -n : n) || a.rank-b.rank;
  });
}
