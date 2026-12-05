import {priorFor,changeFor,companyDisplayName,registrationView,registrationNote} from "./comparison.mjs";
import {readFileSync,writeFileSync} from "node:fs";
function esc(x){return String(x).replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;").replaceAll('"',"&quot;")}
function buildStatic(html,slug,bundle){
  const {index,documents}=bundle,e=index.editions.slice().sort((a,b)=>b.dataYear-a.dataYear||b.edition-a.edition)[0],rows=documents[e.edition].rows;
  const sc=slug==="sichuan_private_rank",market=slug==="supermarket_rank";
  const registration=sc?registrationView(e,index.editions,y=>documents[y].rows):null;
  const C=sc?["rank","name",...registration.columns,"revenueWan"]:market?["rank","name","brand","salesWan","stores"]:["rank","name","salesWan","stores"];
  const integer=new Intl.NumberFormat("zh-CN"),amount=new Intl.NumberFormat("zh-CN",{minimumFractionDigits:2,maximumFractionDigits:sc?2:4});
  const val=(r,c)=>r[c]==null?"—":c==="salesWan"||c==="revenueWan"?amount.format(r[c]/10000):c==="stores"?integer.format(r[c]):r[c];
  const prior=priorFor(e,index.editions,y=>documents[y].rows);
  const tableRows=(registration?.rows??rows).map(r=>{
    const change=changeFor(r,prior);
    return "<tr>"+C.map(c=>`<td${sc?` data-col="${c}"`:""}>${c==="rank"?`<span class="rank-value">${esc(val(r,c))}</span>`:esc(c==="name"?companyDisplayName(r.name,sc?"sichuan":"other"):val(r,c))}</td>`).join("")+`<td class="rank-delta"><span class="change ${change.kind==="missing"?"new":change.kind}">${esc(change.label)}</span></td></tr>`;
  }).join("\n");
  const entries=index.editions.slice().sort((a,b)=>b.dataYear-a.dataYear||b.edition-a.edition).map(d=>`<option value="${d.edition}"${d.edition===e.edition?" selected":""}>${d.publishedYear} 年版</option>`).join("");
  const packed=JSON.stringify(bundle).replaceAll("<","\\u003c").replaceAll(">","\\u003e").replaceAll("&","\\u0026");
  const payload=`<script type="application/json" id="rankingData">${packed}</script>`;
  let out=html.replace(/(<p id="resultStatus"[^>]*>)[\s\S]*?<\/p>/,`$1${e.publishedYear} 年版 · 统计 ${e.dataYear} 年 · ${rows.length} / ${rows.length} 家</p>`)
    .replace(/(<h1 id="workspaceTitle">)\d{4}\s*(?:年)?版/,(_,tag)=>`${tag}${e.publishedYear} 年版`)
    .replace(/(<select id="editions" disabled>)[\s\S]*?<\/select>/,`$1${entries}</select>`)
    .replace(/<noscript>[\s\S]*?<\/noscript>/,'<noscript><p class="noscript-notice">下方可直接阅读最新榜单。启用 JavaScript 后可搜索、切换年份和排序。</p></noscript>')
    .replace(/(<div id="resultTable"[^>]*?) hidden(?=>)/,'$1')
    .replace(/(<caption id="tableCaption">)[\s\S]*?<\/caption>/,`$1${e.publishedYear} 年版 · ${e.dataYear} 年统计</caption>`)
    .replace(/(<tbody id="resultRows">)[\s\S]*?<\/tbody>/,`$1\n${tableRows}\n</tbody>`)
    .replace(/(<p class="source-summary" id="datasetSource">)[\s\S]*?<\/p>/,(_,tag)=>`${tag}数据来源：<a href="${esc(e.source)}">${sc?"四川省工商业联合会":"中国连锁经营协会（CCFA）"}</a> · ${e.publishedYear} 年发布</p>`)
    .replace(/(<p id="datasetNotes">)[\s\S]*?<\/p>/,(_,tag)=>`${tag}说明：${!sc?"2026 年起改按发布年命名；此前按统计年命名。":""}${esc((e.notes||"数据按原榜口径展示。")+registrationNote(registration?.historicalYear))}</p>`)
    .replaceAll(/<th scope="col"(?:( aria-sort="ascending")|)( data-col="rank")?>(?=<button (?:type="button" )?data-sort="rank")/g,(_,a,b)=>`<th scope="col" aria-sort="ascending"${b??""}>`)
    .replace(/query\.mjs\?v=\d+/,sc?"query.mjs?v=9":"query.mjs?v=7")
    .replace(/<script type="application\/json" id="rankingData">[\s\S]*?<\/script>\n?/,"")
    .replace("</body>",payload+"\n</body>");
  if(sc){
    out=out.replace(/<th scope="col" data-col="(city|sector)"(?: hidden)?>/g,(_,c)=>`<th scope="col" data-col="${c}"${C.includes(c)?"":" hidden"}>`)
      .replace(/(<dd id="threshold">)[\s\S]*?<\/dd>/,`$1${amount.format(Math.min(...rows.map(r=>r.revenueWan))/10000)} 亿元</dd>`)
      .replace(/(<dd id="totalRevenue">)[\s\S]*?<\/dd>/,`$1${amount.format(rows.reduce((n,r)=>n+r.revenueWan,0)/10000)} 亿元</dd>`);
  }
  if(!out.includes(payload)||!out.includes(tableRows)||!/id="datasetSource"[^>]*>数据来源：<a href=/.test(out)||!/id="datasetNotes">说明：/.test(out))throw new Error("missing static slots for "+slug);
  return out.trimEnd()+"\n";
}
const check=process.argv.includes("--check");
for(const slug of ["chain_rank","supermarket_rank","sichuan_private_rank"]){
  const at=f=>new URL(`../${slug}/${f}`,import.meta.url);
  const read=f=>JSON.parse(readFileSync(at(f),"utf8"));
  const index=read("data/index.json"),documents=Object.fromEntries(index.editions.map(e=>[e.edition,read(e.file)]));
  const html=readFileSync(at("index.html"),"utf8"),out=buildStatic(html,slug,{index,documents});
  const rows=(out.match(/<tbody id="resultRows">([\s\S]*?)<\/tbody>/)[1].match(/<tr>/g)||[]).length;
  if(rows!==100||/<div id="resultTable"[^>]*\shidden(?:\s|>)/.test(out)) throw new Error(slug+" missing complete visible first paint");
  if(check&&html!==out)throw new Error(slug+" static page is stale; run generator and commit HTML");
  if(!check)writeFileSync(at("index.html"),out);
  console.log(slug+": "+rows+" static rows, "+index.editions.length+" embedded editions, "+Buffer.byteLength(out)+" bytes");
}
