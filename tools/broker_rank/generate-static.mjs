import {createHash} from 'node:crypto';
import {readFile, writeFile, mkdir} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';

const root=fileURLToPath(new URL('.',import.meta.url));
const check=process.argv.includes('--check');
const write=async (file,content)=>{
  if(check){
    const actual=await readFile(file,'utf8');
    if(actual.replaceAll('\r\n','\n')!==content.replaceAll('\r\n','\n'))throw new Error('out of date: '+file);
  }else await writeFile(file,content,'utf8');
};
const hash=doc=>createHash('sha256').update(doc).digest('hex').slice(0,16);
const json=doc=>JSON.stringify(doc).replaceAll('<','\\u003c');
const model=JSON.parse(await readFile(join(root,'_source','rank-data.json'),'utf8'));
const metrics=['revenue','profit','assets','equity'];
const normalized=s=>s.normalize('NFKC').toLowerCase().replace(/\s/g,'');
const rank=(rows,k)=>{
  const sorted=[...rows].sort((a,b)=>BigInt(a[k])>BigInt(b[k])?-1:BigInt(a[k])<BigInt(b[k])?1:a.id.localeCompare(b.id));
  let r=0;
  return sorted.map((x,i)=>{if(!i||x[k]!==sorted[i-1][k])r=i+1;return [x.id,r];});
};
const years=Object.keys(model.years).map(Number).sort((a,b)=>b-a);
const year=years[0], rowMap=new Map(), refs=new Map(), identities=new Map(), aliasMap=new Map(), detailGroups=new Map();
const append=(map,key,row)=>{const xs=map.get(key)??[]; xs.push(row); map.set(key,xs);};
for(const row of model.rows)append(rowMap,row.year,row);
for(const row of model.references)append(refs,row.year,row);
for(const row of [...model.rows,...model.references]){
  append(identities,row.id,row);
  const aliases=aliasMap.get(row.id)??new Set();
  aliases.add(normalized(row.name)); aliasMap.set(row.id,aliases);
}
for(const group of model.detailHistoryGroups??[]){
  const groupAliases=new Set(group.flatMap(id=>[...(aliasMap.get(id)??[])]));
  for(const id of group){detailGroups.set(id,group);aliasMap.set(id,groupAliases);}
}
// Published mother-company statements verify these exact cent amounts. Keep the
// year, issuer and metric bounded: e.g. the 2023 Guotai Junan report restates
// 2022 profit/assets/equity under Interpretation No. 16; 2022 Haitong assets
// are a later comparative in this dataset, not the value in its 2022 report.
const reviewedComparablePairs={
  2022:{
    // 2022 Guotai Junan mother-company statements, PDF pp. 162–163, 166.
    // https://www.nafmii.org.cn/xxpl/crmxxpl/pzlcpxcqpl/202304/P020230426584520050841.pdf#page=166
    'issuer-7f5b6f5cd0e9af760175daf1':{
      revenue:['2626606047100','2134082136400'],profit:['1191906616200','915814862400'],
      assets:['60490240288000','64050142003200'],equity:['13131818643300','13905327085700']
    },
    // 2022 Haitong mother-company columns, PDF pp. 139–141.
    // https://static.sse.com.cn/disclosure/bond/announcement/company/c/new/2023-03-31/122282_20230331_H2BL.pdf#page=141
    'issuer-74f85b559faece8e199f61d5':{
      revenue:['2061363456850','1528656748496'],profit:['1030433572844','962495548362'],
      equity:['14450922983085','14904578289820']
    }
  },
  2023:{
    // 2023 Guotai Junan mother-company income statement, PDF p. 175.
    // https://static.cninfo.com.cn/finalpage/2024-03-29/1219461243.pdf#page=175
    'issuer-7f5b6f5cd0e9af760175daf1':{
      revenue:['2134082136400','1908488233400']
    },
    // 2023 Haitong mother-company columns, PDF pp. 141–143.
    // https://static.sse.com.cn/disclosure/bond/announcement/company/c/new/2024-04-26/143301_20240426_LJI9.pdf#page=143
    'issuer-74f85b559faece8e199f61d5':{
      revenue:['1528656748496','1460071339015'],profit:['962495548362','732107351946'],
      assets:['47200569092486','49751046295519'],equity:['14904578289820','15327116614886']
    }
  }
};
// Oriental Securities absorbed the brokerage subsidiary's business, contracts and
// debt on 2024-09-02. Parent-only figures in the year of transfer cannot be
// compared to 2023; only the year-end balance-sheet perimeter is alike in
// 2024 and 2025. Neither annual report restates an entire 2024 year of the business.
// https://static.cninfo.com.cn/finalpage/2024-09-02/1221106761.PDF#page=1
// https://static.sse.com.cn/bond/bridge2/disclosure/announcement/c/202512/e09996_20251224_5I3D.pdf#page=115
// https://static.cninfo.com.cn/finalpage/2026-03-28/1225042384.PDF#page=111
const oriental='issuer-ca1323c5c90c24a85280c9f9';
const orientalDeltaNotes={
  2024:'吸收合并改变单体财务范围，四项名次不与上年比较。',
  2025:'上年仅自 9 月承接东方投行业务，营业收入和净利润名次不与上年比较。'
};
// Goldman’s official disclosures date completion to 2023-02-18. The
// transfer year is not a full-year flow benchmark; both year ends follow it.
// https://www.goldmansachs.cn/GSGH-renaming-announcement
const gaoHuaTransfer=new Set(['issuer-1613de7779845ee5a83fc6ed','issuer-f861498fe069d4ad6100a4a8']);
// Securities asset management move: issuer notice 2024-07-22; Huá'ān
// FY2025 audited parent income statement (PDF p15) retains a partial FY2024 comparator.
// https://www.hunan-bank.com/96599/attachDir/2024/07/2024072217210598940.pdf#page=1
// https://static.cninfo.com.cn/finalpage/2026-03-27/1225036278.PDF#page=15
// Shanxi: September 2023 collective-plan migration and February 2025 public-fund
// transfer. The standalone statements confirm changes on both sides, not just
// a branch closure. Exclude flows for the adjacent transition-period pairs only.
// https://static.cninfo.com.cn/finalpage/2024-12-02/1221906669.PDF#page=70
// https://static.cninfo.com.cn/finalpage/2024-04-30/1219915224.PDF#page=153
// https://static.cninfo.com.cn/finalpage/2026-04-28/1225215363.PDF#page=15
const assetManagerFlowNotes={
  'issuer-d02377c837d78cb9fb99b6ab':{
    2024:'7 月起资管业务迁至华安资管，营业收入和净利润名次不与上年比较。',
    2025:'上年年中迁出资管业务，营业收入和净利润名次不与上年比较。'
  },
  'issuer-41a53029ff897e3d60f82441':{
    2025:'上年年中承接华安证券资管业务，营业收入和净利润名次不与上年比较。'
  },
  'issuer-a3b6c4de1a5285649382ef57':{
    2023:'部分资管业务迁至山证资管，营业收入和净利润名次不与上年比较。',
    2024:'上年年中迁出部分资管业务，营业收入和净利润名次不与上年比较。',
    2025:'部分公募基金转由山证资管管理，营业收入和净利润名次不与上年比较。'
  },
  'issuer-81a9e06b5811c6b7508ccbdc':{
    2024:'上年年中承接部分资管业务，营业收入和净利润名次不与上年比较。',
    2025:'当年承接部分公募基金，营业收入和净利润名次不与上年比较。'
  }
};
const flowMetric=metric=>metric==='revenue'||metric==='profit';
const deltas=(y,all)=>{
  const prior=y<=2021?[]:rowMap.get(y-1)??[];
  const oldManager='issuer-0428b57ace6fd9086e72f9e3',newManager='issuer-758318b2e203c263f028bae7';
  // FY2024: Anxin Asset Management changed only its legal name to SDIC Asset Management.
  const oldSdic='issuer-824c63f3c2ae61b1c187e1fe',newSdic='issuer-4b7f26a45b1af07480f929cb';
  const countId=(rows,id)=>rows.filter(row=>row.id===id).length;
  const sdicRename=y===2024&&countId(prior,oldSdic)===1&&countId(all,newSdic)===1&&
    !countId(prior,newSdic)&&!countId(all,oldSdic);
  const key=id=>y===2025&&id===oldManager?newManager:sdicRename&&id===oldSdic?newSdic:id;
  const oldMap=new Map(prior.map(x=>[key(x.id),x])),nowMap=new Map(all.map(x=>[key(x.id),x]));
  const exceptions=/(国泰|海通证券|国联|民生证券|国盛证券|万和证券|恒泰证券|金融街证券)/;
  const verified=(id,metric)=>{
    if(y===2024&&id==='issuer-7f5b6f5cd0e9af760175daf1')return true;
    if(y===2025&&id===newManager&&oldMap.get(id)?.id===oldManager&&nowMap.get(id)?.id===newManager)return true;
    const reviewed=reviewedComparablePairs[y]?.[id]?.[metric];
    return reviewed!==undefined&&oldMap.get(id)?.[metric]===reviewed[0]&&nowMap.get(id)?.[metric]===reviewed[1];
  };
  return Object.fromEntries(metrics.map(metric=>{
    const match=x=>{
      const id=key(x.id);
      if(id===oriental&&(y===2024||(y===2025&&flowMetric(metric))))return false;
      if(flowMetric(metric)&&(assetManagerFlowNotes[id]?.[y]||(y===2024&&gaoHuaTransfer.has(id))))return false;
      if(y===2023&&(id==='issuer-1613de7779845ee5a83fc6ed'||(metric==='profit'&&id==='issuer-30db92b3409bb29b4930104b')))return false;
      return oldMap.has(id)&&nowMap.has(id)&&
        (verified(id,metric)||(!exceptions.test(x.name)&&!exceptions.test(oldMap.get(id).name)));
    };
    const oldRanks=new Map(rank(prior.filter(match),metric).map(([id,r])=>[key(id),r]));
    return [metric,Object.fromEntries(rank(all.filter(match),metric).map(([id,r])=>[id,oldRanks.get(key(id))-r]))];
  }));
};
const makeYear=y=>{
  const rows=rowMap.get(y)??[],references=refs.get(y)??[];
  const ids=new Set([...rows,...references].map(x=>x.id));
  const aliases=Object.fromEntries([...ids].map(id=>[id,[...(aliasMap.get(id)??[]),...(model.profilesById[id]?.searchAliases??[]).map(normalized)]]));
  const detailKeys=Object.fromEntries([...ids].filter(id=>detailGroups.get(id)?.[0]&&detailGroups.get(id)[0]!==id).map(id=>[id,detailGroups.get(id)[0]]));
  return {year:y,rows,references,regions:y===model.regionYear?model.regionById:model.historicalRegions[y]??null,aliases,detailKeys,deltas:deltas(y,rows)};
};
const shardFor=id=>createHash('sha256').update(id).digest('hex')[0];
const buckets=new Map();
for(const id of identities.keys()){
  const ids=detailGroups.get(id)??[id];
  const key=ids[0], bucket=shardFor(key);
  const data=buckets.get(bucket)??{};
  if(Object.hasOwn(data,key))continue;
  data[key]={
    ids,
    history:ids.flatMap(i=>identities.get(i)??[]).map(row=>{
      const note=assetManagerFlowNotes[row.id]?.[row.year]??(row.id===oriental?orientalDeltaNotes[row.year]:row.year===2024&&gaoHuaTransfer.has(row.id)?'上年发生业务迁移，营业收入和净利润名次不与上年比较。':null);
      return note?{...row,sourceNote:row.sourceNote?row.sourceNote+' '+note:note}:row;
    }).sort((a,b)=>b.year-a.year),
    profiles:Object.fromEntries(ids.filter(i=>Object.hasOwn(model.profilesById,i)).map(i=>[i,model.profilesById[i]])),
    events:Object.fromEntries(ids.filter(i=>Object.hasOwn(model.eventsById,i)).map(i=>[i,model.eventsById[i]]))
  };
  buckets.set(bucket,data);
}
if(!check)await mkdir(join(root,'data'),{recursive:true});
async function asset(prefix,data){
  const body=json(data);
  const file=prefix+'-'+hash(body)+'.json';
  await write(join(root,'data',file),body+'\n');
  return file;
}
const yearFiles={},detailFiles={},detailBuckets={};
for(const y of years.slice(1))yearFiles[y]=await asset('year-'+y,makeYear(y));
for(const [key,data] of [...buckets].sort(([a],[b])=>a.localeCompare(b))){
  detailFiles[key]=await asset('details-'+key,data);
  for(const id of Object.keys(data))detailBuckets[id]=key;
}
const initial=makeYear(year);
const body=json({year,initial,years:model.years,regionYear:model.regionYear,yearFiles,detailFiles,detailBuckets});
const file=join(root,'index.html'), html=await readFile(file,'utf8');
const pattern=/(<script type="application\/json" id="rankData">)[\s\S]*?(<\/script>)/;
if(!pattern.test(html))throw new Error('Missing bootstrap');
await write(file,html.replace(pattern,(_,a,b)=>a+body+b));
console.log('Inline data: '+Buffer.byteLength(body)+' bytes; '+Object.keys(yearFiles).length+' historical years; '+Object.keys(detailFiles).length+' detail shards.');
