const sourceHosts = new Set(["www.sctyzx.gov.cn","sichuan.scol.com.cn","cbgc.scol.com.cn","www.acfic.org.cn"]);
const colSets = ["","city","city,sector"];
function validSource(url) {try { const u=new URL(url); return u.protocol==="https:" && !u.username && !u.password && !u.port && sourceHosts.has(u.hostname); } catch { return false; }}
export function validateIndex(index) {
  if (!index || index.version!==1 || !Array.isArray(index.editions) || index.editions.length===0) throw new Error("missing index");
  const seen=new Set();
  for (const e of index.editions) {
    if(!e || !Number.isSafeInteger(e.edition) || e.edition<2018 || e.edition>2099 ||
       e.dataYear!==e.edition-1 || e.publishedYear!==e.edition || seen.has(e.edition) ||
       e.file!==`data/${e.edition}.json` || !validSource(e.source) ||
       !Array.isArray(e.columns) || !colSets.includes(e.columns.join(",")) || typeof e.notes!=="string") throw new Error("invalid edition");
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
       !Number.isSafeInteger(r.revenueWan) || r.revenueWan<=0 ||
       !["city","sector"].every(k=>e.columns.includes(k) ? (k==="city" && r[k]===undefined) || (typeof r[k]==="string" && !!r[k].trim()) : r[k]===undefined)) throw new Error("invalid company row");
    ranks.add(r.rank);names.add(normalize(r.name));
  }
  return doc.rows;
}
const keys=new Set(["rank","name","city","sector","revenueWan"]);
const collator=new Intl.Collator("zh-CN");
const normalize=s=>s.normalize("NFKC").replace(/\s+/g,"").toLocaleLowerCase("zh-CN");
// Search aliases do not change the original rows or the shared year-to-year comparison.
const searchAliasGroups=[
  // Same identity already drives the verified year-to-year comparison.
  ["四川邦泰投资有限责任公司","四川邦泰投资集团有限责任公司"],
  ["益海(广汉)粮油饲料有限公司","益海嘉里(广汉)粮油食品工业有限公司"],
  ["中建凯德电子工程设计有限公司","楷德电子工程设计有限公司"],
  ["四川四环锌锗科技有限公司","四川盛屯锌锗科技有限公司"],
  ["四川龙蟒矿冶有限责任公司","龙佰四川矿冶有限公司"],
  ["成都极米科技股份有限公司","极米科技股份有限公司"],
  ["帝欧家居集团股份有限公司","帝欧水华集团股份有限公司"],
  ["四川领吉汽车制造有限公司","四川领克汽车制造有限公司"],
  ["四川德胜集团钒钛有限公司","四川省方大钒钛集团有限责任公司"],
  ["广东心里程投资集团有限公司","四川渠心科技集团有限公司"],
  ["四川德康控股集团有限公司","四川德盛荣和实业集团有限公司","四川德盛荣和实业有限公司"],
  ["盛新锂能集团股份有限公司","广东威华股份有限公司","深圳盛新锂能集团股份有限公司"],
  ["四川豫恒实业有限公司","四川中孚科技发展有限公司"],
  ["四川新希望农业股份有限公司","新希望六和股份有限公司"],
  ["四川天齐锂业股份有限公司","天齐锂业股份有限公司"],
  ["宜宾锂宝新材料有限公司","宜宾锂宝新材料股份有限公司"],
  ["成都市新都化工股份有限公司","成都云图控股股份有限公司"],
  ["四川雅化实业集团有限公司","四川雅化实业集团股份有限公司"],
  ["成都红旗连锁有限公司","成都红旗连锁股份有限公司"],
  ["四川壹玖壹玖酒类供应链管理股份有限公司","壹玖壹玖酒类平台科技股份有限公司"],
  ["四川金象化工股份有限公司","四川金象化工产业集团股份有限公司"],
  ["四川金圣赛瑞化工有限责任公司","四川金象赛瑞化工股份有限公司"],
  ["四川天味食品股份有限公司","四川天味实业有限公司","四川天味食品集团股份有限公司"],
  ["四川科伦大药厂有限责任公司","四川科伦药业股份有限公司"],
  ["四川金路集团股份有限公司","四川新金路集团股份有限公司"],
  ["成都玖壹叁零网络科技有限公司","成都星邦互娱网络科技有限公司"],
  ["成都倍特制药有限公司","成都倍特药业有限公司","成都倍特药业股份有限公司"],
  ["四川沱牌集团有限公司","四川沱牌舍得集团有限公司"],
  ["四川东材企业集团公司","四川东材企业集团有限公司","四川东材科技集团股份有限公司"],
  ["新希望乳业控股有限公司","新希望乳业股份有限公司"],
  ["安徽英发睿能科技股份有限公司","四川英发睿能科技股份有限公司"],
  ["成都伊尔康制药有限公司","成都大西南制药有限公司","成都大西南制药股份有限公司","成都康弘药业集团股份有限公司"],
  ["成都西南人瑞人力资源服务有限公司","人瑞人才科技集团有限公司"]
];
const searchAliases=new Map(searchAliasGroups.flatMap(group=>{
  const names=group.map(normalize);
  return names.map(name=>[name,names.filter(alias=>alias!==name)]);
}));
// This historical entry is the joint submission, not either legal entity alone.
// Preserve the full name as published; only add the short brand as a search term.
// https://m.thepaper.cn/newsDetail_forward_14868702
const jointSearchAliases=new Map([[normalize("成都蛟龙投资有限责任公司（成都蛟龙经济开发有限公司）"),normalize("成都蛟龙港")]]);
export function queryRows(rows, search, sort, direction, columns) {
  const filter=normalize(search), fields=["name",...columns];
  const key=keys.has(sort)?sort:"rank";
  return rows.filter(r=>fields.some(f=>r[f] && normalize(r[f]).includes(filter)) || searchAliases.get(normalize(r.name))?.some(alias=>alias.includes(filter)) || jointSearchAliases.get(normalize(r.name))?.includes(filter)).sort((a,b)=>{
    const x=a[key], y=b[key];
    if(x==null || y==null) return (x==null)-(y==null) || a.rank-b.rank;
    const c=typeof x==="number"?x-y:collator.compare(x,y);
    return (direction==="desc"?-c:c)||a.rank-b.rank;
  });
}
