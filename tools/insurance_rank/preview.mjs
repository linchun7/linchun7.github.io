import { METRICS, fixtures, view } from './model.mjs';
const get = id => document.getElementById(id);
const metric = get('metric'), direction = get('direction'), search = get('search');
const create = (tag, label) => Object.assign(document.createElement(tag), {textContent:label});
const headers = new Map();
for (const [key,label] of Object.entries(METRICS)) {
  metric.add(new Option(label,key));
  const th = create('th',label); th.scope='col';
  get('columns').append(th); headers.set(key,th);
}
const number = new Intl.NumberFormat('zh-CN',{minimumFractionDigits:2,maximumFractionDigits:2});
function render() {
  const result = view(fixtures,metric.value,direction.value,search.value);
  get('status').textContent = `按${METRICS[metric.value]}排名 · ${result.eligible} 家参与排名`;
  for (const [key,th] of headers) {
    th.classList.toggle('active', key===metric.value);
    if(key===metric.value) th.setAttribute('aria-sort', direction.value==='asc'?'ascending':'descending');
    else th.removeAttribute('aria-sort');
  }
  const lines = result.rows.map(row=>{
    const tr=document.createElement('tr');
    tr.append(create('td',row.rank ?? '—'));
    const name=create('th',row.name); name.scope='row'; tr.append(name);
    for(const key of Object.keys(METRICS)) {
      const amount=row.metrics[key];
      const td=create('td',amount===null?'—':number.format(amount/1e10));
      if(key===metric.value) td.classList.add('active');
      tr.append(td);
    } return tr;
  });
  if(lines.length===0) {
    const line=document.createElement('tr'), cell=create('td','未找到匹配公司');
    cell.colSpan=6; line.append(cell); lines.push(line);
  }
  get('rows').replaceChildren(...lines);
}
metric.addEventListener('change',render); direction.addEventListener('change',render); search.addEventListener('input',render); render();
