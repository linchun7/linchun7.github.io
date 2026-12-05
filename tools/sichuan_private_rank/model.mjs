const sourceHosts = new Set(["www.sctyzx.gov.cn","sichuan.scol.com.cn","cbgc.scol.com.cn","www.acfic.org.cn"]);
const colSets = ["","city","city,sector"];
function validSource(url) {try { const u=new URL(url); return u.protocol==="https:" && !u.username && !u.password && !u.port && (sourceHosts.has(u.hostname)||(u.hostname==="www.maigoo.com"&&u.pathname==="/news/525810.html"&&!u.search&&!u.hash)); } catch { return false; }}
export function validateIndex(index) {
  if (!index || index.version!==1 || !Array.isArray(index.editions) || index.editions.length===0) throw new Error("missing index");
  const seen=new Set();
  for (const e of index.editions) {
    if(!e || !Number.isSafeInteger(e.edition) || e.edition<2018 || e.edition>2099 ||
       e.dataYear!==e.edition-1 || e.publishedYear!==e.edition || seen.has(e.edition) ||
       e.file!==`data/${e.edition}.json` || !validSource(e.source) ||
       !Array.isArray(e.columns) || !colSets.includes(e.columns.join(",")) || typeof e.notes!=="string" || (e.rankOnly!==undefined&&e.rankOnly!==true) || (e.sourceLabel!==undefined&&(!e.rankOnly||typeof e.sourceLabel!=="string"||!e.sourceLabel.trim()))) throw new Error("invalid edition");
    seen.add(e.edition);
  }
  return index.editions.slice().sort((a,b)=>b.edition-a.edition);
}
export function validateRows(doc,e) {
  if(!doc || doc.edition!==e.edition || !Array.isArray(doc.rows) || doc.rows.length!==100) throw new Error("incomplete edition");
  const ranks=new Set(), names=new Set();
  for(const r of doc.rows){
    if(!r || !Number.isSafeInteger(r.rank) || r.rank<1 || r.rank>100 || ranks.has(r.rank) ||
       typeof r.name!=="string" || !r.name.trim() || names.has(normalize(r.name)) ||
       (e.rankOnly?r.revenueWan!==null:!Number.isSafeInteger(r.revenueWan)||r.revenueWan<=0) ||
       !["city","sector"].every(k=>e.columns.includes(k) ? typeof r[k]==="string" && !!r[k].trim() : r[k]===undefined)) throw new Error("invalid company row");
    ranks.add(r.rank);names.add(normalize(r.name));
  }
  return doc.rows;
}
const keys=new Set(["rank","name","city","sector","revenueWan"]);
const collator=new Intl.Collator("zh-CN");
const normalize=s=>s.normalize("NFKC").replace(/\s+/g,"").toLocaleLowerCase("zh-CN");
export function queryRows(rows, search, sort, direction, columns) {
  const filter=normalize(search), fields=["name",...columns];
  const key=keys.has(sort)?sort:"rank";
  return rows.filter(r=>fields.some(f=>r[f] && normalize(r[f]).includes(filter))).sort((a,b)=>{
    const x=a[key], y=b[key];
    if(x==null || y==null) return (x==null)-(y==null) || a.rank-b.rank;
    const c=typeof x==="number"?x-y:collator.compare(x,y);
    return (direction==="desc"?-c:c)||a.rank-b.rank;
  });
}
