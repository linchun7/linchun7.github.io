import {matchesVerifiedAlias} from "../annual_rankings/comparison.mjs?v=13";
export function validateIndex(index) {
  if (!index || index.version !== 1 || !Array.isArray(index.editions) || !index.editions.length) throw new Error("missing index");
  const seen = new Set();
  for (const e of index.editions) {
    if (!e || !Number.isSafeInteger(e.edition) || !Number.isSafeInteger(e.dataYear) || !Number.isSafeInteger(e.publishedYear) ||
        e.dataYear > e.publishedYear || e.publishedYear < e.edition || e.publishedYear - e.dataYear > 2 ||
        !/^https:\/\/www\.ccfa\.org\.cn\/portal\/cn\/xiangxi\.jsp\?id=\d+(?:&[\w]+=[\w-]+)*$/.test(e.source) ||
        typeof e.notes !== "string" || !/^data\/\d{4}\.json$/.test(e.file) || e.file !== `data/${e.edition}.json` || seen.has(e.edition)) throw new Error("invalid edition");
    seen.add(e.edition);
  }
  return index.editions.slice().sort((a,b)=>b.dataYear-a.dataYear || b.edition-a.edition);
}

export function validateRows(doc, e) {
  if (!doc || doc.edition !== e.edition || !Array.isArray(doc.rows) || doc.rows.length !== 100) throw new Error("incomplete edition");
  const names = new Set();
  let previous = null;
  for (const [i,r] of doc.rows.entries()) {
    // A shared rank may only follow the preceding rank with identical sales.
    if (!r || (r.rank !== i+1 && (!previous || r.rank !== previous.rank || r.salesWan === null || r.salesWan !== previous.salesWan))) throw new Error("invalid ranking order");
    previous = r;
  }
  for (const r of doc.rows) {
    if (!r || !Number.isSafeInteger(r.rank) || r.rank < 1 || r.rank > 100  ||
        typeof r.name !== "string" || !r.name.trim() || names.has(r.name) || typeof r.brand !== "string" || !r.brand.trim() ||
        (r.salesWan !== null && (!Number.isSafeInteger(r.salesWan) || r.salesWan < 0)) ||
        (r.stores !== null && (!Number.isSafeInteger(r.stores) || r.stores < 0))) throw new Error("invalid row");
    names.add(r.name);
  }
  return doc.rows;
}
const collator = new Intl.Collator("zh-CN");
const normalize = s => s.normalize("NFKC").replace(/\s+/g,"").toLocaleLowerCase("zh-CN");
export function queryRows(rows, search, sort, direction) {
  const k = {rank:"rank",name:"name",brand:"brand",sales:"salesWan",stores:"stores"}[sort];
  const needle = normalize(search);
  const terms=search.split(/[\s、，,]+/).filter(Boolean).map(normalize);
  return rows.filter(r=>{
    const name=normalize(r.name),brand=normalize(r.brand);
    if(name.includes(needle)||brand.includes(needle)||matchesVerifiedAlias(r.name,needle,"supermarket"))return true;
    const verifiedSynonyms=/hotmaxx|好特卖/.test(brand)?["hotmaxx","好特卖"]:[];
    return terms.every(term=>name.includes(term)||brand.includes(term)||verifiedSynonyms.includes(term));
  }).sort((a,b)=>{
    if (!k) return a.rank-b.rank;
    if (a[k] === null || b[k] === null) return (a[k] === null)-(b[k] === null) || a.rank-b.rank;
    const n = (k === "name" || k === "brand") ? collator.compare(a[k],b[k]) : a[k]-b[k];
    return (direction === "desc" ? -n : n) || a.rank-b.rank;
  });
}
