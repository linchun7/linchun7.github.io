export function identity(s) {
  return s.normalize("NFKC").replace(/\s+/g,"").toLocaleLowerCase("zh-CN");
}
export function priorFor(current,editions,lookup) {
  const candidates=editions.filter(e=>e.dataYear===current.dataYear-1);
  if(candidates.length!==1)return {edition:null,byName:new Map(),unique:new Set()};
  const edition=candidates[0], lookupNames=new Map(), unique=new Set(), duplicates=new Set();
  for(const row of lookup(current.edition)){const key=identity(row.name);if(unique.has(key))duplicates.add(key);unique.add(key);}
  for(const key of duplicates)unique.delete(key);
  for(const row of lookup(edition.edition)) {
    const key=identity(row.name);
    lookupNames.set(key,lookupNames.has(key)?null:row);
  }
  return {edition,byName:lookupNames,unique};
}
export function changeFor(row,prior) {
  if(!prior.edition)return {label:"—",kind:"missing",delta:null,before:null};
  const key=identity(row.name),before=prior.unique.has(key)?prior.byName.get(key):null;
  if(!before)return {label:"未匹配",kind:"missing",delta:null,before:null};
  const delta=before.rank-row.rank;
  return {label:delta>0?`↑ ${delta}`:delta<0?`↓ ${-delta}`:"持平",kind:delta>0?"up":delta<0?"down":"same",delta,before};
}
export function changeSort(rows,prior,direction){
  return rows.map(row=>[row,changeFor(row,prior).delta]).sort(([x,a],[y,b])=>{
    if(a===null||b===null)return (a===null)-(b===null)||x.rank-y.rank;
    return (direction==="asc"?a-b:b-a)||x.rank-y.rank;
  }).map(([row])=>row);
}

export function historyFor(row,current,editions,lookup) {
  const key=identity(row.name);
  const matches=e=>lookup(e.edition).filter(candidate=>identity(candidate.name)===key);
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
