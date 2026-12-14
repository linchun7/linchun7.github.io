import {readFileSync} from "node:fs";
import assert from "node:assert/strict";
import {test} from "node:test";
import {validateIndex,validateRows,queryRows} from "./model.mjs";
import {mount} from "../annual_rankings/static-query.mjs";
import {entityKey,priorFor,changeFor,historyFor,companyDisplayName,sourceNote} from "../annual_rankings/comparison.mjs";
const json=file=>JSON.parse(readFileSync(new URL(file,import.meta.url),"utf8"));
const index=json("data/index.json");
const editions=validateIndex(index), latest=editions[0], latestRows=validateRows(json(latest.file),latest);
const expected = new Map([
  [2026,[25589465,400670,171799435,["city"]]], [2025,[24137998,394489,173573594,["city","sector"]]],
  [2024,[28308461,376045,189140955,["city","sector"]]], [2023,[27866414,354652,173499329,["city","sector"]]],
  [2022,[25265247,297810,142006471,["city"]]], [2021,[21807950,208064,115330826,["city","sector"]]]
]);
test("publishes six complete editions; totals, first and last rows, and available columns match verified baselines",()=>{
  assert.deepEqual(editions.map(e=>e.edition),[...expected.keys()]);
  for(const e of editions){
    const rows=validateRows(json(e.file),e), [top,bottom,total,columns]=expected.get(e.edition);
    assert.deepEqual(e.columns,columns);
    assert.equal(rows.find(r=>r.rank===1).revenueWan,top);
    assert.equal(rows.find(r=>r.rank===100).revenueWan,bottom);
    assert.equal(rows.reduce((sum,r)=>sum+r.revenueWan,0),total);
    assert.ok(rows.every((r,i)=>!i||r.revenueWan<=rows[i-1].revenueWan));
  }
});
test("search, raw-number sorting, and unavailable fields",()=>{
  assert.equal(queryRows(latestRows,"通威","rank","asc",latest.columns)[0].rank,1);
  assert.equal(queryRows(latestRows,"","revenueWan","asc",latest.columns)[0].rank,100);
  assert.equal(queryRows(latestRows,"不存在","rank","asc",latest.columns).length,0);
  const e=editions[1], rows=validateRows(json(e.file),e);
  assert.equal(queryRows(rows,"成都市","rank","asc",e.columns)[0].rank,1);
  assert.equal(queryRows(rows,"电气机械","rank","asc",e.columns)[0].rank,1);
  const e23=editions[3];
  assert.equal(queryRows(validateRows(json(e23.file),e23),"四川宏达（集团）","rank","asc",e23.columns)[0].rank,100);
});
test("rejects partial editions, wrong data year, malformed source, and unexpected fields",()=>{
  for(const x of [{...latest,dataYear:2026},{...latest,source:"https://www.sctyzx.gov.cn.evil.example/"},{...latest,file:"data/2025.json"}])
    assert.throws(()=>validateIndex({version:1,editions:[x]}));
  const doc=json(latest.file);
  assert.throws(()=>validateRows({...doc,rows:doc.rows.slice(1)},latest));
  assert.throws(()=>validateRows({...doc,rows:[{...doc.rows[0],sector:"unsupported"},...doc.rows.slice(1)]},latest));
  assert.throws(()=>validateRows({...doc,rows:[{...doc.rows[0],revenueWan:"25589465"},...doc.rows.slice(1)]},latest));
});

test("supports verified city filter with no borrowed values or changed rank",()=>{
  assert.equal(latestRows.length,100);
  assert.equal(latestRows.find(r=>r.rank===20).city,"宜宾市");
  assert.equal(latestRows.find(r=>r.rank===25).city,"绵阳市");
  assert.equal(latestRows.find(r=>r.rank===92).city,"攀枝花市");
  assert.ok(queryRows(latestRows,"宜宾市","rank","asc",latest.columns).some(r=>r.rank===20));
  const html=readFileSync(new URL("index.html",import.meta.url),"utf8");
  const snapshot=JSON.parse(html.match(/<script type="application\/json" id="rankingData">(.*?)<\/script>/s)[1]);
  assert.deepEqual(snapshot.index,index);
  assert.deepEqual(snapshot.documents["2026"],json(latest.file));
  assert.equal([...html.matchAll(/<td data-col="city">/g)].length,100);
});

test("reading notes match the static page and identify 2026 registration provenance",()=>{
  const note="按上年度营业收入排序。名次变化仅比较相邻两版的同一上榜主体。";
  for(const e of editions){
    assert.equal(sourceNote(e,"sichuan"),note+(e.edition===2026?"注册地据同期分榜及公开资料补录。":""));
  }
  const html=readFileSync(new URL("index.html",import.meta.url),"utf8");
  assert.ok(html.includes('<p id="datasetNotes">说明：'+sourceNote(latest,"sichuan")+'</p>'));
});

test("continues verified names and joint entries, but does not connect distinct New Hope applicants",()=>{
  const get=year=>editions.find(e=>e.edition===year);
  const lookup=year=>json(get(year).file).rows;
  const e23=get(2023), e25=get(2025), e26=get(2026);
  const xgimi=lookup(2023).find(r=>r.name==="极米科技股份有限公司");
  const groupChild=lookup(2025).find(r=>r.name==="新希望六和股份有限公司");
  const joint=lookup(2026).find(r=>r.name.startsWith("成都蛟龙港("));
  assert.equal(changeFor(xgimi,priorFor(e23,editions,lookup,"sichuan")).delta,-8);
  assert.equal(changeFor(groupChild,priorFor(e25,editions,lookup,"sichuan")).delta,null);
  assert.deepEqual(historyFor(groupChild,e25,editions,lookup,"sichuan").map(x=>x.edition.edition),[2026,2025]);
  assert.equal(companyDisplayName(joint.name,"sichuan"),"成都蛟龙港");
  assert.equal(changeFor(joint,priorFor(e26,editions,lookup,"sichuan")).delta,2);
});

test("all six editions with a registration column retain 100 identified registration places",()=>{
  const covered=editions.filter(e=>e.edition>=2021&&e.edition<=2026);
  assert.deepEqual(covered.map(e=>e.edition),[2026,2025,2024,2023,2022,2021]);
  for(const e of covered){
    assert.ok(e.columns.includes("city"),e.edition.toString());
    const rows=validateRows(json(e.file),e);
    assert.equal(rows.filter(row=>Boolean(row.city)).length,100,e.edition.toString());
  }
});

test("stores the overseas registration without replacing the original rank or revenue",()=>{
  const affected=[{edition:2021,rank:14,revenueWan:1669852},{edition:2022,rank:27,revenueWan:1279111}];
  const name="中国金属资源利用有限公司";
  const html=readFileSync(new URL("index.html",import.meta.url),"utf8");
  const snapshot=JSON.parse(html.match(/id="rankingData">(.*?)<\/script>/s)[1]);
  for(const {edition,rank,revenueWan} of affected){
    const e=editions.find(x=>x.edition===edition), doc=json(e.file), rows=validateRows(doc,e);
    assert.deepEqual(snapshot.documents[edition],doc);
    const [row]=queryRows(rows,name,"rank","asc",e.columns);
    assert.deepEqual([row.rank,row.name,row.revenueWan,row.city],[rank,name,revenueWan,"开曼群岛"]);
    assert.ok(!queryRows(rows,"绵阳市","rank","asc",e.columns).includes(row));
    assert.deepEqual(queryRows(rows,"开曼群岛","rank","asc",e.columns),[row]);
    for(const city of ["",null,1])assert.throws(()=>validateRows({...doc,rows:rows.map(r=>r===row?{...r,city}:r)},e));
  }
});

test("mounts the real query with an overseas registration separate from Sichuan cities",()=>{
  function node() {
    const events={};
    return {
      children:[],dataset:{},textContent:"",value:"",firstChild:{},
      append(...items){this.children.push(...items);},
      replaceChildren(...items){this.children=items;},
      addEventListener(name,callback){events[name]=callback;},
      fire(name){events[name]();},
      querySelector(){return node();},
      setAttribute(){},
      closest(){return node();},
      createCaption(){return node();},
      createTHead(){return node();},
      createTBody(){return node();},
      insertRow(){const row=node();this.append(row);return row;},
      insertCell(){const cell=node();this.append(cell);return cell;},
      showModal(){this.open=true;},
      get rows(){return this.children;},
      get cells(){return this.children;},
      get options(){return this.children;}
    };
  }
  const payload=readFileSync(new URL("index.html",import.meta.url),"utf8").match(/id="rankingData">(.*?)<\/script>/s)[1];
  const fields=new Map();
  const get=id=>{if(!fields.has(id))fields.set(id,node());return fields.get(id);};
  get("rankingData").textContent=payload;
  get("resultTable").querySelectorAll=()=>[];
  get("resultRows").append(...Array.from({length:100},()=>{const tr=node();tr.insertCell();tr.insertCell();return tr;}));
  const docSave=globalThis.document, optSave=globalThis.Option;
  globalThis.document={getElementById:get,body:{dataset:{rankingName:"四川民营企业100强"}},createElement:node,createTextNode:text=>({textContent:text})};
  globalThis.Option=function(text,value){this.textContent=text;this.value=value;};
  try {
    mount({validateIndex,validateRows,queryRows,kind:"sichuan"});
    const sel=get("editions"), search=get("companySearch"), filter=get("cityFilter"), results=get("resultRows");
    assert.equal(sel.value,"2026");
    for(const edition of ["2021","2022"]){
      sel.value=edition;sel.fire("change");
      assert.equal(results.rows.length,100);
      filter.value="绵阳市";filter.fire("change");
      assert.ok(results.rows.length>1);
      assert.ok(results.rows.every(r=>r.cells[1].children[0].children[0].textContent!=="中国金属资源利用有限公司"));
      assert.ok(filter.options.some(option=>option.value==="开曼群岛"));
      filter.value="开曼群岛";filter.fire("change");
      assert.equal(results.rows.length,1);
      assert.equal(results.rows[0].cells[1].children[0].children[0].textContent,"中国金属资源利用有限公司");
      filter.value="";filter.fire("change");
      search.value="中国金属资源利用有限公司";search.fire("input");
      assert.equal(results.rows.length,1);
      const cells=results.rows[0].cells;
      assert.equal(cells.find(x=>x.dataset.col==="city").textContent,"开曼群岛");
      cells[1].children[0].fire("click");
      assert.equal(get("companyDetail").open,true);
      const facts=get("companyDetailBody").children[0].children;
      assert.equal(facts[facts.findIndex(x=>x.textContent==="注册地")+1].textContent,"开曼群岛");
      search.value="";search.fire("input");
    }
  } finally {
    if(docSave===undefined)delete globalThis.document;else globalThis.document=docSave;
    if(optSave===undefined)delete globalThis.Option;else globalThis.Option=optSave;
  }
});

test("recognizes Longbai mining legal rename without connecting a sibling or Tequ affiliates",()=>{
  const get=year=>editions.find(e=>e.edition===year), lookup=year=>json(get(year).file).rows;
  const compare=(year,rank)=>changeFor(lookup(year).find(r=>r.rank===rank),priorFor(get(year),editions,lookup,"sichuan"));
  assert.equal(compare(2022,80).before.name,"四川龙蟒矿冶有限责任公司");
  assert.equal(compare(2022,80).delta,-1);
  assert.equal(compare(2023,70).delta,10);
  assert.equal(compare(2022,76).before.name,"龙佰四川钛业有限公司");
  assert.equal(compare(2022,14).delta,null);
  assert.equal(compare(2023,18).delta,null);
});

test("matches two corroborated renames but not separately registered group companies",()=>{
  const get=year=>editions.find(e=>e.edition===year), lookup=year=>json(get(year).file).rows;
  const cases=[
    ["四川邦泰投资有限责任公司","四川邦泰投资集团有限责任公司",2023,41,17,-24,[13,26,20,41,17,21],
      ["四川邦泰置业有限公司"]],
    ["四川四环锌锗科技有限公司","四川盛屯锌锗科技有限公司",2024,62,56,-6,[46,47,62,56,53,43],
      ["汉源四环锌锗科技有限公司","汉源盛屯锌锗科技有限公司","四环国际贸易有限公司","盛屯锌锗国际贸易(四川)有限公司"]]
  ];
  for(const [oldName,newName,year,rank,priorRank,delta,historyRanks,otherNames] of cases){
    const e=get(year), row=lookup(year).find(r=>r.rank===rank);
    assert.equal(row.name,newName);
    assert.equal(entityKey(oldName,"sichuan"),entityKey(newName,"sichuan"));
    assert.notEqual(entityKey(oldName,"chain"),entityKey(newName,"chain"));
    const previous=changeFor(row,priorFor(e,editions,lookup,"sichuan"));
    assert.deepEqual([previous.before.name,previous.before.rank,previous.delta],[oldName,priorRank,delta]);
    const history=historyFor(row,e,editions,lookup,"sichuan");
    assert.deepEqual(history.map(entry=>[entry.edition.edition,entry.row.rank]),
      historyRanks.map((r,i)=>[2026-i,r]));
    for(const other of otherNames)assert.notEqual(entityKey(other,"sichuan"),entityKey(newName,"sichuan"));
  }
});

test("keeps the verified Yihai and Kaide histories scoped to the Sichuan private ranking",()=>{
  const lookup=year=>{const e=editions.find(item=>item.edition===year);return validateRows(json(e.file),e);};
  const cases=[
    ["益海(广汉)粮油饲料有限公司","益海嘉里(广汉)粮油食品工业有限公司",[[2026,83],[2025,81],[2024,70],[2023,53],[2022,56]],["↓ 2","↓ 11","↓ 17","↑ 3","-"]],
    ["中建凯德电子工程设计有限公司","楷德电子工程设计有限公司",[[2026,94],[2025,71],[2023,91]],["↓ 23","-","-"]],
  ];
  for(const [oldName,newName,expectedHistory,labels] of cases){
    assert.equal(entityKey(oldName,"sichuan"),entityKey(newName,"sichuan"));
    for(const kind of ["chain","supermarket","sichuan-enterprise"]){
      assert.notEqual(entityKey(oldName,kind),entityKey(newName,kind));
    }
    for(const [i,[year,rank]] of expectedHistory.entries()){
      const e=editions.find(item=>item.edition===year);
      const row=lookup(year).find(item=>item.rank===rank);
      assert.equal(changeFor(row,priorFor(e,editions,lookup,"sichuan")).label,labels[i]);
      const history=historyFor(row,e,editions,lookup,"sichuan");
      assert.deepEqual(history.map(item=>[item.edition.edition,item.row.rank]),expectedHistory);
      assert.equal(history[0].row.name,newName);
      assert.equal(history.at(-1).row.name,oldName);
    }
  }
  const html=readFileSync(new URL("index.html",import.meta.url),"utf8");
  assert.match(html,/益海嘉里\(广汉\)粮油食品工业有限公司<\/td>[^\n]+>↓ 2<\/span>/);
  assert.match(html,/楷德电子工程设计有限公司<\/td>[^\n]+>↓ 23<\/span>/);
});

test("search aliases use the same legal entity without changing any original rows",()=>{
  const pairs=[
    ["益海(广汉)粮油饲料有限公司","益海嘉里(广汉)粮油食品工业有限公司",[0,56,53,70,81,83]],
    ["中建凯德电子工程设计有限公司","楷德电子工程设计有限公司",[0,0,91,0,71,94]],
    ["四川四环锌锗科技有限公司","四川盛屯锌锗科技有限公司",[43,53,56,62,47,46]],
    ["四川龙蟒矿冶有限责任公司","龙佰四川矿冶有限公司",[79,80,70,67,73,92]],
    ["成都极米科技股份有限公司","极米科技股份有限公司",[84,73,81,0,0,0]],
    ["帝欧家居集团股份有限公司","帝欧水华集团股份有限公司",[0,48,83,100,0,0]],
    ["四川领吉汽车制造有限公司","四川领克汽车制造有限公司",[0,0,47,34,41,18]],
    ["四川德胜集团钒钛有限公司","四川省方大钒钛集团有限责任公司",[5,5,6,8,8,0]]
  ];
  const negatives=["方大钢铁","方大特钢","云南方大钒钛新材料有限公司","四川省方大钒钛集团攀枝花煤化工有限公司","致欧家居科技股份有限公司","四川帝欧水华企业管理有限公司","成都蛟龙投资有限责任公司","龙佰四川钛业有限公司","吉利四川商用车有限公司"];
  for(const e of editions){
    const rows=validateRows(json(e.file),e);
    const ask=q=>queryRows(rows,q,"rank","asc",e.columns);
    assert.deepEqual(ask(""),rows);
    for(const [oldName,newName,ranks] of pairs){
      const rank=ranks[e.edition-2021];
      for(const q of [oldName,newName]){
        const hits=ask(q);
        assert.equal(hits.length,rank?1:0,q);
        if(rank)assert.strictEqual(hits[0],rows.find(r=>r.rank===rank));
      }
    }
    for(const q of negatives){
      const term=q.normalize("NFKC");
      assert.deepEqual(ask(q),rows.filter(r=>["name",...e.columns].some(f=>r[f]?.normalize("NFKC").includes(term))));
    }
  }
});

// Search aliases must resolve to the original rows, without changing ranking data.
{
const index=validateIndex(JSON.parse(readFileSync(new URL("./data/index.json",import.meta.url),"utf8")));
const groups=[
  ["益海(广汉)粮油饲料有限公司","益海嘉里(广汉)粮油食品工业有限公司",[0,56,53,70,81,83]],
  ["中建凯德电子工程设计有限公司","楷德电子工程设计有限公司",[0,0,91,0,71,94]],
  ["四川四环锌锗科技有限公司","四川盛屯锌锗科技有限公司",[43,53,56,62,47,46]],
  ["四川龙蟒矿冶有限责任公司","龙佰四川矿冶有限公司",[79,80,70,67,73,92]],
  ["成都极米科技股份有限公司","极米科技股份有限公司",[84,73,81,0,0,0]],
  ["帝欧家居集团股份有限公司","帝欧水华集团股份有限公司",[0,48,83,100,0,0]],
  ["四川领吉汽车制造有限公司","四川领克汽车制造有限公司",[0,0,47,34,41,18]],
  ["四川德胜集团钒钛有限公司","四川省方大钒钛集团有限责任公司",[5,5,6,8,8,0]],
  ["广东心里程投资集团有限公司","四川渠心科技集团有限公司",[0,9,11,10,11,9]],
  ["四川德康控股集团有限公司","四川德盛荣和实业集团有限公司","四川德盛荣和实业有限公司",[0,0,0,0,9,8]],
  ["盛新锂能集团股份有限公司","广东威华股份有限公司","深圳盛新锂能集团股份有限公司",[0,0,30,48,88,79]],
  ["四川豫恒实业有限公司","四川中孚科技发展有限公司",[0,0,0,0,0,44]],
  ["四川新希望农业股份有限公司","新希望六和股份有限公司",[0,0,0,0,3,3]],
  ["四川天齐锂业股份有限公司","天齐锂业股份有限公司",[66,38,10,9,27,38]],
  ["宜宾锂宝新材料有限公司","宜宾锂宝新材料股份有限公司",[0,0,66,76,0,0]],
  ["成都市新都化工股份有限公司","成都云图控股股份有限公司",[0,0,0,15,19,16]],
  ["四川雅化实业集团有限公司","四川雅化实业集团股份有限公司",[65,62,27,33,49,45]],
  ["成都红旗连锁有限公司","成都红旗连锁股份有限公司",[15,19,19,23,0,0]],
  ["四川壹玖壹玖酒类供应链管理股份有限公司","壹玖壹玖酒类平台科技股份有限公司",[50,66,74,75,93,0]],
  ["四川金象化工股份有限公司","四川金象化工产业集团股份有限公司",[0,39,45,41,38,39]],
  ["四川金圣赛瑞化工有限责任公司","四川金象赛瑞化工股份有限公司",[33,0,0,0,0,0]],
  ["四川天味食品股份有限公司","四川天味实业有限公司","四川天味食品集团股份有限公司",[91,0,0,0,0,0]],
  ["四川科伦大药厂有限责任公司","四川科伦药业股份有限公司",[0,0,0,17,16,0]],
  ["四川金路集团股份有限公司","四川新金路集团股份有限公司",[94,100,0,0,0,0]],
  ["成都玖壹叁零网络科技有限公司","成都星邦互娱网络科技有限公司",[0,0,0,73,0,0]],
  ["成都倍特制药有限公司","成都倍特药业有限公司","成都倍特药业股份有限公司",[0,67,72,78,66,96]],
  ["四川沱牌集团有限公司","四川沱牌舍得集团有限公司",[77,63,58,57,67,89]],
  ["四川东材企业集团公司","四川东材企业集团有限公司","四川东材科技集团股份有限公司",[0,87,97,0,90,77]],
  ["新希望乳业控股有限公司","新希望乳业股份有限公司",[31,32,42,38,36,32]],
  ["安徽英发睿能科技股份有限公司","四川英发睿能科技股份有限公司",[0,0,0,0,0,20]],
  ["成都伊尔康制药有限公司","成都大西南制药有限公司","成都大西南制药股份有限公司","成都康弘药业集团股份有限公司",[63,84,0,98,91,87]],
  ["成都西南人瑞人力资源服务有限公司","人瑞人才科技集团有限公司",[0,0,0,0,69,90]]
];
const controls=[
  ["心里程控股集团有限公司",[]],
  ["广东心里程产业投资集团有限公司",[]],
  ["深圳心里程投资有限公司",[]],
  ["成都德盛荣和企业管理咨询有限公司",[]],
  ["四川德康农牧食品集团股份有限公司",[0,0,24,26,0,0]],
  ["致远锂业",[0,0,32,0,0,0]],
  ["云南方大钒钛新材料有限公司",[]],
  ["四川省方大钒钛集团攀枝花煤化工有限公司",[]],
  ["方大钢铁",[]],
  ["致欧家居科技股份有限公司",[]],
  ["四川帝欧水华企业管理有限公司",[]],
  ["成都蛟龙经济开发有限公司",[9,0,12,0,12,10]],
  ["成都蛟龙港",[9,10,12,12,12,10]],
  ["龙佰四川钛业有限公司",[73,76,87,0,0,0]],
  ["广元中孚高精铝材有限公司",[0,0,0,94,92,0]],
  ["广元中孚科技有限公司",[]],
  ["河南中孚实业股份有限公司",[]],
  ["新希望控股集团有限公司",[1,1,1,1,0,0]],
  ["新希望乳业股份有限公司",[31,32,42,38,36,32]],
  ["新希望化工投资有限公司",[0,0,0,0,31,54]],
  ["四川新希望贸易有限公司",[0,0,0,0,0,55]],
  ["成都天齐实业（集团）有限公司",[]],
  ["张家港天齐锂业有限公司",[]],
  ["广州锂宝新材料有限公司",[]],
  ["宜宾光原锂电材料有限公司",[]],
  ["成都云图生活电子商务有限公司",[]],
  ["四川云图控股集团有限公司",[]],
  ["四川雅化实业集团运输有限公司",[]],
  ["雅化锂业（雅安）有限公司",[]],
  ["成都红旗商厦有限责任公司",[]],
  ["成都红旗资产管理（集团）有限公司",[]],
  ["壹玖壹玖集团有限公司",[]],
  ["成都壹玖壹玖酒类供应链管理有限公司",[]],
  ["新疆金象赛瑞煤化工科技有限公司",[]],
  ["四川科伦实业集团有限公司",[6,8,7,0,0,0]],
  ["四川省金路树脂有限公司",[]],
  ["四川金路物流有限责任公司",[]],
  ["四川天味家园食品有限公司",[]],
  ["成都捷联网络科技有限公司",[]],
  ["成都哆可梦网络科技有限公司",[]],
  ["海南倍特药业有限公司",[]],
  ["成都高新发展股份有限公司",[]],
  ["舍得酒业股份有限公司",[]],
  ["四川沱牌曲酒股份有限公司",[]],
  ["四川东方绝缘材料股份有限公司",[]],
  ["四川东方绝缘材料厂",[]],
  ["新希望投资集团有限公司",[]],
  ["宜宾英发德耀科技有限公司",[0,0,0,69,78,0]],
  ["成都康弘制药有限公司",[]],
  ["成都康弘科技实业(集团)有限公司",[]],
  ["成都伊尔康科技实业有限公司",[]],
  ["成都济民制药厂",[]],
  ["人瑞人才科技控股有限公司",[]],
  ["上海瑞应人才科技集团有限公司",[]]
];

for(const e of index){
  test(`四川民企搜索别名 / ${e.edition}`,()=>{
    const rows=validateRows(JSON.parse(readFileSync(new URL(e.file,import.meta.url),"utf8")),e);
    const search=q=>queryRows(rows,q,"rank","asc",["city",...e.columns.filter(c=>c!=="city")]);
    const idx=e.edition-2021;
    for(const group of groups){
      const rank=group.at(-1)[idx];
      for(const term of group.slice(0,-1)){
        const hits=search(term);
        assert.deepEqual(hits.map(row=>row.rank),rank?[rank]:[],term);
        if(rank)assert.equal(hits[0],rows.find(row=>row.rank===rank),term);
      }
    }
    for(const [term,ranks] of controls){
      const rank=ranks[idx];
      assert.deepEqual(search(term).map(row=>row.rank),rank?[rank]:[],term);
    }
    const all=search("");
    assert.equal(all.length,100);
    all.forEach((row,i)=>assert.equal(row,rows.find(original=>original.rank===i+1)));
  });
}
}

test("uses the 2021 joint applicant, not the stand-alone shareholder, as the 2022 comparison",()=>{
  const get=y=>editions.find(e=>e.edition===y);
  const lookup=y=>json(get(y).file).rows;
  const row21=lookup(2021).find(r=>r.rank===9), row22=lookup(2022).find(r=>r.rank===10);
  assert.equal(row21.name,"成都蛟龙投资有限责任公司（成都蛟龙经济开发有限公司）");
  assert.equal(row21.revenueWan,2545036);
  const independent=[{...row21,name:"成都蛟龙投资有限责任公司",rank:98},{...row21,name:"成都蛟龙经济开发有限公司",rank:99}];
  assert.deepEqual(queryRows([row21,...independent],"成都蛟龙港","rank","asc",get(2021).columns),[row21]);
  assert.deepEqual(queryRows(independent,"成都蛟龙港","rank","asc",get(2021).columns),[]);
  assert.equal(row22.revenueWan,2697738);
  assert.equal(changeFor(row22,priorFor(get(2022),editions,lookup,"sichuan")).delta,-1);
  assert.notEqual(entityKey("成都蛟龙投资有限责任公司","sichuan"),entityKey(row21.name,"sichuan"));
  assert.notEqual(entityKey("成都蛟龙经济开发有限公司","sichuan"),entityKey(row21.name,"sichuan"));
});

test("Bangtai is searchable by either full published name without rewriting rows",()=>{
  const before=editions.find(e=>e.edition===2022), after=editions.find(e=>e.edition===2023);
  const oldName="四川邦泰投资有限责任公司",newName="四川邦泰投资集团有限责任公司";
  for(const [edition, search, name, rank] of [[before,newName,oldName,17],[after,oldName,newName,41]]) {
    const rows=validateRows(json(edition.file),edition);
    assert.deepEqual(queryRows(rows,search,"rank","asc",edition.columns).map(r=>[r.rank,r.name]),[[rank,name]]);
  }
  assert.equal(entityKey(oldName,"sichuan"),entityKey(newName,"sichuan"));
});
