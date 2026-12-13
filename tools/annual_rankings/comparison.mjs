export function identity(s) {
  return s.normalize("NFKC").replace(/\s+/g,"").toLocaleLowerCase("zh-CN");
}
// Only corroborated, ranking-specific identities; never match by a shared brand or group alone.
const tianhongNames=["天虹商场股份有限公司","天虹数科商业股份有限公司"]; // https://static.cninfo.com.cn/finalpage/2020-08-07/1208134718.PDF#page=69
const aliasGroups={
  chain: [
    tianhongNames,
    ["武汉武商集团股份有限公司","武商集团股份有限公司"], // https://disc.static.szse.cn/download/disc/disk03/finalpage/2023-03-30/fb0ca823-0c1d-4f73-88cc-32ac7db0a075.PDF#page=6
    ["深圳百果园实业发展有限公司","深圳百果园实业(集团)股份有限公司"], // https://www1.hkexnews.hk/listedco/listconews/sehk/2023/0113/2023011300044_c.pdf#page=4
    ["福建万辰生物科技集团股份有限公司","福建万辰食品集团股份有限公司"], // https://disc.static.szse.cn/disc/disk03/finalpage/2026-01-15/fc8b9e96-3c96-4b16-8564-e1e4921f42c5.PDF
    ["重庆百货大楼股份有限公司","重庆重百科技集团股份有限公司"], // https://static.cninfo.com.cn/finalpage/2026-05-07/1225279549.PDF
    ["四川省老邻居商贸连锁有限责任公司","四川省老邻居连锁股份有限公司"], // https://www.scllj.com/portal/article/index/id/425.html
    ["世纪华联超市连锁(江苏)有限公司","集百控股商业连锁(江苏)有限公司(原世纪华联)","集百控股商业连锁(江苏)有限公司"], // https://www.cnpp.cn/focus/521835.html
    ["居然之家新零售集团股份有限公司","居然智家新零售集团股份有限公司"], // https://paper.cnstock.com/html/2024-12/10/content_2004006.htm
    ["湖南鸣鸣很忙商业连锁有限公司(零食很忙、赵一鸣)","湖南鸣鸣很忙商业连锁股份有限公司"], // https://static.cninfo.com.cn/finalpage/2025-05-12/1223526648.PDF
  ],
  sichuan: [
    ["益海(广汉)粮油饲料有限公司","益海嘉里(广汉)粮油食品工业有限公司"], // https://static.cninfo.com.cn/finalpage/2026-08-13/1225470255.PDF#page=68
    ["中建凯德电子工程设计有限公司","楷德电子工程设计有限公司"], // https://scb.nea.gov.cn/uploads/files/20231109/e582526b46118a08b795e1193ed18f40.pdf#page=4
    ["四川邦泰投资有限责任公司","四川邦泰投资集团有限责任公司"], // Same controlling shareholder of 邦泰置业 (92.59%): https://static.cninfo.com.cn/finalpage/2020-11-09/1208709834.PDF#page=178 and https://www.hkexnews.hk/listedco/listconews/sehk/2025/1219/2025121902467.pdf#page=6
    ["四川四环锌锗科技有限公司","四川盛屯锌锗科技有限公司"], // https://dataclouds.cninfo.com.cn/shgonggao/2024/2024-08-13/77a158be58a611efa5bffa163e26e5de.pdf#page=4
    ["四川龙蟒矿冶有限责任公司","龙佰四川矿冶有限公司"], // https://static.cninfo.com.cn/finalpage/2023-04-28/1216658824.PDF#page=5

    ["成都蛟龙港","成都蛟龙港(成都蛟龙投资有限责任公司，成都蛟龙经济开发有限公司)","成都蛟龙港(成都蛟龙投资有限责任公司、成都蛟龙经济开发有限公司)","成都蛟龙投资有限责任公司（成都蛟龙经济开发有限公司）"], // https://cbgc.scol.com.cn/news/8051914
    ["成都极米科技股份有限公司","极米科技股份有限公司"], // https://www.sse.com.cn/disclosure/listedinfo/announcement/c/new/2024-08-30/688696_20240830_022N.pdf
    ["成都冶金实验厂有限公司","成都治金实验厂有限公司"], // https://www.scrzhc.com/page91?article_id=13045&pagenum=all
  ],
  supermarket: [
    tianhongNames,
    ["上海芯果科技有限公司","上海芯果科技有限公司(Hotmaxx)","上海芯果科技有限公司(好特卖)"], // https://www.hotmaxx.cn/joins.html
  ],
};
const aliasMaps=Object.fromEntries(Object.entries(aliasGroups).map(([k,groups])=>[k,new Map(groups.flatMap(group=>group.map(name=>[identity(name),identity(group[0])])))]));
export function entityKey(name,kind){const key=identity(name);return aliasMaps[kind]?.get(key)??key;}
export function matchesVerifiedAlias(name,needle,kind){
  const map=aliasMaps[kind];
  const key=map?.get(identity(name));
  if(!key||!needle)return false;
  return [...map].some(([alias,canonical])=>canonical===key&&alias.includes(needle));
}
export function companyDetailNote(row,edition,kind){
  // CCFA lists both formats; Alibaba's annual report counts the supermarket format separately.
  // https://www.sec.gov/Archives/edgar/data/1577552/000119312526274928/d133513dex991.pdf#page=18
  return (kind==="chain"||kind==="supermarket")&&edition.edition===2026&&identity(row.name)===identity("盒马(中国)有限公司")
    ? "970 家含盒马鲜生和超盒算 NB；盒马鲜生超过 490 家。" : null;
}
export function sourceNote(e,kind){
  return (kind==="sichuan"?"":"本站按发布年选版；协会 2026 年前的原榜标题按统计年命名。")+(e.notes||"数据按原榜口径展示。");
}
export function priorFor(current,editions,lookup,kind) {
  const candidates=editions.filter(e=>e.dataYear===current.dataYear-1);
  if(candidates.length!==1)return {edition:null,kind,byName:new Map(),unique:new Set()};
  const edition=candidates[0], lookupNames=new Map(), unique=new Set(), duplicates=new Set();
  for(const row of lookup(current.edition)){const key=entityKey(row.name,kind);if(unique.has(key))duplicates.add(key);unique.add(key);}
  for(const key of duplicates)unique.delete(key);
  for(const row of lookup(edition.edition)) {
    const key=entityKey(row.name,kind);
    lookupNames.set(key,lookupNames.has(key)?null:row);
  }
  return {edition,kind,byName:lookupNames,unique};
}
export function changeFor(row,prior) {
  if(!prior.edition)return {label:"-",kind:"missing",delta:null,before:null};
  const key=entityKey(row.name,prior.kind),before=prior.unique.has(key)?prior.byName.get(key):null;
  if(!before)return {label:"-",kind:"missing",delta:null,before:null};
  const delta=before.rank-row.rank;
  return {label:delta>0?`↑ ${delta}`:delta<0?`↓ ${-delta}`:"持平",kind:delta>0?"up":delta<0?"down":"same",delta,before};
}
export function changeSort(rows,prior,direction){
  return rows.map(row=>[row,changeFor(row,prior).delta]).sort(([x,a],[y,b])=>{
    if(a===null||b===null)return (a===null)-(b===null)||x.rank-y.rank;
    return (direction==="asc"?a-b:b-a)||x.rank-y.rank;
  }).map(([row])=>row);
}

export function historyFor(row,current,editions,lookup,kind) {
  const key=entityKey(row.name,kind);
  const matches=e=>lookup(e.edition).filter(candidate=>entityKey(candidate.name,kind)===key);
  const currentUnique=matches(current).length===1;
  return editions.slice().sort((a,b)=>b.dataYear-a.dataYear||b.publishedYear-a.publishedYear).flatMap(edition=>{
    if(edition.edition===current.edition)return [{edition,row,current:true}];
    if(!currentUnique)return [];
    const found=matches(edition);
    return found.length===1?[{edition,row:found[0],current:false}]:[];
  });
}

export function companyDisplayName(name,kind) {
  // In this published name the parenthetical text lists the entities behind the short name.
  if(kind==="sichuan"&&/^成都蛟龙港\(成都蛟龙投资有限责任公司[，、]成都蛟龙经济开发有限公司\)$/.test(name.normalize("NFKC").replace(",", "，")))return "成都蛟龙港";
  return name;
}

export function registrationView(edition,editions,lookup) {
  const rows=lookup(edition.edition);
  if(edition.columns.includes("city"))return {columns:["city"],rows,historicalYear:null};
  const prior=priorFor(edition,editions,lookup,"sichuan");
  if(!prior.edition?.columns.includes("city"))return {columns:[],rows,historicalYear:null};
  return {
    columns:["city"],historicalYear:prior.edition.publishedYear,
    rows:rows.map(row=>{
      const matched=changeFor(row,prior).before;
      return {...row,city:matched?.city??null};
    })
  };
}
export function registrationNote(year){
  return year?`注册地仅供参考：同名企业沿用 ${year} 年版披露；无法匹配的显示「—」。`:"";
}
