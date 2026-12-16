const PAGE_SIZE = 100;
const SORT_FIELD_MAP = Object.freeze({
    '专科声誉': 'specialtyReputation',
    '科研学术': 'researchAcademic',
    '综合得分': 'overallScore'
});
const SVG_NS = 'http://www.w3.org/2000/svg';
const SORT_ICON_PATHS = Object.freeze({
    'arrow-down': ['M12 5v14', 'm19 12-7 7-7-7'],
    'arrow-up': ['m5 12 7-7 7 7', 'M12 19V5'],
    'arrow-up-down': ['m21 16-4 4-4-4', 'M17 20V4', 'm3 8 4-4 4 4', 'M7 4v16']
});
// Publisher spellings found on the institute's original annual lists (not changes to sourceName).
const ORIGINAL_RANK_SEARCH_NAMES = Object.freeze({
    h_03efed2d13: '青岛大学医学院附属医院', // https://www.fdygs.com/news2014-2.aspx
    h_5324359dc1: '海军军医大学长海医院',
    h_a8c9643720: '陆军军医大学西南医院',
    h_92d059fa6a: '海军军医大学长征医院',
    h_3368537b49: '陆军军医大学新桥医院',
    h_9f65d8be8d: '空军军医大学口腔医院',
    h_340c14831e: '中国医学科学院北京协和医学院血液病医院（血液学研究所）'
}); // https://www.fdygs.com/news2017-2.aspx

// The former hospital is a predecessor, not a spelling variant of the merged institution.
// https://jdjyw.jlu.edu.cn/portal/company/details?id=b4f9e5d3a7be44a29193374cdd4c0cbe
const HOSPITAL_HISTORY_TRANSITIONS = Object.freeze({
    h_39ffe58b62: Object.freeze({ year: 2018, predecessor: '沈阳军区总医院' }),
    // Hospital recruitment profile: multi-hospital reorganization, not a simple rename.
    // https://career.csu.edu.cn/company/view/id/524414
    h_3d6078f899: Object.freeze({ year: 2018, predecessor: '南京军区南京总医院' })
});

const HOSPITAL_HISTORY_NOTES = Object.freeze({
    h_9da51a15c9: ["2010 年，中山大学附属第二医院获批更名为中山大学孙逸仙纪念医院。",[["中山大学","https://www.sysu.edu.cn/news/info/2171/567131.htm"]]],
    h_8def121e57: ["1981 年定名广州医学院第一附属医院，2013 年更名为广州医科大学附属第一医院。",[["医院披露","https://gdee.gd.gov.cn/attachment/0/358/358814/2957279.pdf#page=6"]]],
    h_cbbb96ded5: ["2002 年，四川省人民医院与四川省医学科学院合并，组成四川省医学科学院·四川省人民医院。",[["医院官网","https://www.samsph.cn/introduce/"]]],
    h_18ffe4dd12: ["1994 年更名为中国医学科学院阜外心血管病医院，2014 年恢复中国医学科学院阜外医院名称。",[["院方年报","https://www.fuwaihospital.org/Sites/Uploaded/File/2018/4/2017wknb_0420.pdf#page=6"],["院方沿革","https://www.fuwaihospital.org/Sites/Uploaded/File/2017/10/%E6%95%B0%E8%AF%B4%E9%98%9C%E5%A4%96%E7%A0%A5%E7%A0%BA%E5%A5%8B%E7%9A%84%E4%BA%94%E5%B9%B4.pdf#page=1"]]],
    h_54b321e8b0: ["原第三〇二医院现为解放军总医院第五医学中心北院区；旧榜仅列原第三〇二医院。",[["中国军网","https://www.81.cn/jy_208587/16392430.html"],["国防部","https://www.mod.gov.cn/gfbw/gfjy_index/xjdx/4841614.html"]]],
    h_3b0a8e74db: ["原第三〇四医院现为解放军总医院第四医学中心，历史排名不并入解放军总医院。",[["北京市医保局","https://ybj.beijing.gov.cn/2020_zwfw/2020_bmcx/202409/t20240920_3901905.html"]]],
    h_8a3da598ab: ["2025 年，首都儿科研究所附属儿童医院更名为首都医科大学附属首都儿童医学中心；原榜列研究所。",[["北京市人社局","https://rsj.beijing.gov.cn/xxgk/gkzp/202509/t20250910_4198144.html"]]]
});

function appendHospitalHistoryNote(body, hospitalId) {
    const entry = HOSPITAL_HISTORY_NOTES[hospitalId];
    if (!entry) return;
    const [note, links] = entry;
    const paragraph = document.createElement('p');
    paragraph.className = 'history-aliases';
    const label = document.createElement('strong');
    label.textContent = '机构沿革：';
    paragraph.append(label, document.createTextNode(note));
    const makeSource = (title, url, caption = title) => {
        const link = document.createElement('a');
        link.href = url;
        link.textContent = caption;
        if (caption !== title) link.setAttribute('aria-label', '来源：' + title);
        return link;
    };
    if (links.length === 1) paragraph.append(' ', makeSource(...links[0], '来源'));
    body.appendChild(paragraph);
    if (links.length > 1) {
        const details = document.createElement('details');
        details.className = 'history-source-details';
        const summary = document.createElement('summary');
        summary.textContent = '来源';
        const list = document.createElement('ul');
        for (const [title, url] of links) {
            const item = document.createElement('li');
            item.appendChild(makeSource(title, url));
            list.appendChild(item);
        }
        details.append(summary, list);
        body.appendChild(details);
    }
}

function normalizeHospitalSearch(value) {
    return String(value).normalize('NFKC').toLowerCase();
}

const RANKINGS_VERSION = document.documentElement.dataset.rankingsVersion || '';

let rankingDataset = null;
let hospitalById = new Map();
let hospitalRecords = [];
let hospitalHistoryMap = new Map();
let hospitalSearchMap = new Map();
let gradeOrder = new Map();
let currentPage = 1;
let hospitalRenderPending = false;
let historyBackdropPress = null;

const sortConfig = {
    column: null,
    direction: 'asc'
};

function isEmptyValue(value) {
    return value === '' || value === null || value === undefined;
}

function isNumericRank(record) {
    return !isEmptyValue(record.rank) && Number.isFinite(Number(record.rank));
}

function isGradeRank(record) {
    return typeof record.grade === 'string' && gradeOrder.has(record.grade);
}

function formatRank(record) {
    if (isNumericRank(record)) return `第${Number(record.rank)}名`;
    if (isGradeRank(record)) return record.grade;
    return '-';
}

function formatNumber(value) {
    if (isEmptyValue(value)) return '-';
    if (typeof value === 'number') return value.toFixed(3).replace(/\.?0+$/, '');
    return String(value);
}

function debounce(func, wait) {
    let timeout;
    return (...args) => {
        clearTimeout(timeout);
        timeout = setTimeout(() => func(...args), wait);
    };
}

function getHospital(recordOrId) {
    const id = typeof recordOrId === 'string' ? recordOrId : recordOrId.hospitalId;
    return hospitalById.get(id);
}

function validateRankingDataset(data) {
    const require = (condition, message) => { if (!condition) throw new Error(`榜单数据无效：${message}`); };
    const text = value => typeof value === 'string' && value.trim().length > 0;
    const grades = ['A++++', 'A+++', 'A++', 'A+', 'A'];
    require(data?.schemaVersion === 1 && Array.isArray(data.hospitals) && data.hospitals.length > 0
        && Array.isArray(data.years) && data.years.length > 0, '结构或记录为空');
    require(JSON.stringify(data.rankingModes?.grade?.grades) === JSON.stringify(grades), '等级顺序错误');
    const hospitals = new Map();
    for (const hospital of data.hospitals) {
        require(hospital && /^h_[0-9a-f]{10}$/.test(hospital.id) && !hospitals.has(hospital.id), '医院 ID 无效或重复');
        require(['name', 'province', 'city'].every(field => text(hospital[field]))
            && Array.isArray(hospital.aliases) && hospital.aliases.every(text), '医院名称、别名或地区无效');
        hospitals.set(hospital.id, hospital);
    }
    const years = new Set();
    const scores = ['specialtyReputation', 'researchAcademic', 'overallScore'];
    for (const block of data.years) {
        require(block && Number.isInteger(block.year) && block.year >= 2009 && block.year <= 9999
            && !years.has(block.year), '年份无效或重复');
        years.add(block.year);
        require(['numeric', 'grade'].includes(block.rankingMode) && Array.isArray(block.records)
            && block.records.length > 0, '年度榜单无效');
        require(block.year > 2023 || block.rankingMode === (block.year === 2023 ? 'grade' : 'numeric'), '历史排名制度不符');
        const ids = new Set();
        const names = new Set();
        let previousRank = 0;
        for (const record of block.records) {
            require(record && hospitals.has(record.hospitalId) && !ids.has(record.hospitalId)
                && text(record.sourceName) && !names.has(record.sourceName), '医院引用或年度记录重复');
            const hospital = hospitals.get(record.hospitalId);
            require(record.sourceName === hospital.name || hospital.aliases.includes(record.sourceName), '来源院名未归入实体');
            ids.add(record.hospitalId);
            names.add(record.sourceName);
            if (block.rankingMode === 'numeric') {
                require(Number.isInteger(record.rank) && record.rank > 0 && record.rank >= previousRank
                    && record.grade === null, '数字排名无效');
                require(scores.every(field => typeof record[field] === 'number'
                    && Number.isFinite(record[field]) && record[field] >= 0), '分数无效');
                previousRank = record.rank;
            } else {
                require(record.rank === null && grades.includes(record.grade)
                    && scores.every(field => record[field] === null), '等级榜含无效名次或分数');
            }
        }
    }
}

async function loadRankingData() {
    const dataUrl = RANKINGS_VERSION ? `./data/rankings.json?v=${encodeURIComponent(RANKINGS_VERSION)}` : './data/rankings.json';
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 15_000);
    let data;
    try {
        const response = await fetch(dataUrl, { signal: controller.signal, redirect: 'error' });
        if (!response.ok) throw new Error(`数据加载失败：HTTP ${response.status}`);
        data = await response.json();
    } finally {
        clearTimeout(timeout);
    }
    // Validate the entire payload before replacing any static fallback or indexes.
    validateRankingDataset(data);

    rankingDataset = data;
    hospitalById = new Map(data.hospitals.map(hospital => [hospital.id, hospital]));
    if (hospitalById.size !== data.hospitals.length) throw new Error('医院实体 ID 存在重复');

    const grades = data.rankingModes?.grade?.grades || [];
    gradeOrder = new Map(grades.map((grade, index) => [grade, index]));

    hospitalRecords = data.years.flatMap(yearBlock => {
        if (!Array.isArray(yearBlock.records)) throw new Error(`${yearBlock.year} 年记录无效`);
        return yearBlock.records.map((record, sourceOrder) => {
            if (!hospitalById.has(record.hospitalId)) {
                throw new Error(`${yearBlock.year} 年存在未知医院实体：${record.hospitalId}`);
            }
            return {
                year: Number(yearBlock.year),
                rankingMode: yearBlock.rankingMode,
                hospitalId: record.hospitalId,
                sourceName: record.sourceName || hospitalById.get(record.hospitalId).name,
                rank: record.rank,
                grade: record.grade,
                specialtyReputation: record.specialtyReputation,
                researchAcademic: record.researchAcademic,
                overallScore: record.overallScore,
                sourceOrder
            };
        });
    });
}

function buildIndexes() {
    hospitalHistoryMap = new Map();
    hospitalSearchMap = new Map();

    hospitalRecords.forEach(record => {
        if (!hospitalHistoryMap.has(record.hospitalId)) hospitalHistoryMap.set(record.hospitalId, []);
        hospitalHistoryMap.get(record.hospitalId).push(record);
    });

    hospitalHistoryMap.forEach((history, hospitalId) => {
        history.sort((a, b) => b.year - a.year);
        const hospital = getHospital(hospitalId);
        const values = new Set([
            hospital?.name,
            ...(hospital?.aliases || []),
            ORIGINAL_RANK_SEARCH_NAMES[hospitalId],
            HOSPITAL_HISTORY_TRANSITIONS[hospitalId]?.predecessor,
            ...history.map(record => record.sourceName)
        ].filter(Boolean).map(normalizeHospitalSearch));
        hospitalSearchMap.set(hospitalId, [...values]);
    });
}

function getNearestPreviousNumericRecord(hospitalId, beforeYear) {
    const history = hospitalHistoryMap.get(hospitalId) || [];
    return history.find(item => item.year < Number(beforeYear) && isNumericRank(item)) || null;
}

function compareNullableNumeric(a, b, isAsc) {
    const aEmpty = isEmptyValue(a);
    const bEmpty = isEmptyValue(b);
    if (aEmpty && bEmpty) return 0;
    if (aEmpty) return 1;
    if (bEmpty) return -1;
    const diff = Number(a) - Number(b);
    return isAsc ? diff : -diff;
}

function compareRankWithinYear(a, b, isAsc = true) {
    if (isNumericRank(a) && isNumericRank(b)) {
        const diff = Number(a.rank) - Number(b.rank);
        return isAsc ? diff : -diff;
    }

    if (isGradeRank(a) && isGradeRank(b)) {
        const gradeDiff = gradeOrder.get(a.grade) - gradeOrder.get(b.grade);
        if (gradeDiff !== 0) return isAsc ? gradeDiff : -gradeDiff;

        const aPrevious = getNearestPreviousNumericRecord(a.hospitalId, a.year);
        const bPrevious = getNearestPreviousNumericRecord(b.hospitalId, b.year);
        if (aPrevious && bPrevious && Number(aPrevious.rank) !== Number(bPrevious.rank)) {
            const diff = Number(aPrevious.rank) - Number(bPrevious.rank);
            return isAsc ? diff : -diff;
        }
        if (aPrevious && !bPrevious) return -1;
        if (!aPrevious && bPrevious) return 1;
        return a.sourceOrder - b.sourceOrder;
    }

    if (isNumericRank(a) !== isNumericRank(b)) return isNumericRank(a) ? -1 : 1;
    if (isGradeRank(a) !== isGradeRank(b)) return isGradeRank(a) ? -1 : 1;
    return a.sourceOrder - b.sourceOrder;
}

function getSortText(record, column) {
    const hospital = getHospital(record);
    if (column === '医院名称') return hospital?.name || '';
    if (column === '省份') return hospital?.province || '';
    if (column === '城市') return hospital?.city || '';
    return '';
}

function sortFilteredData(records) {
    if (!sortConfig.column) {
        records.sort((a, b) => {
            const yearDiff = b.year - a.year;
            return yearDiff || compareRankWithinYear(a, b, true);
        });
        return;
    }

    const { column, direction } = sortConfig;
    const isAsc = direction === 'asc';

    records.sort((a, b) => {
        if (column === '排名') {
            const yearDiff = b.year - a.year;
            return yearDiff || compareRankWithinYear(a, b, isAsc);
        }

        if (column === '年份') {
            const yearDiff = a.year - b.year;
            if (yearDiff) return isAsc ? yearDiff : -yearDiff;
            return compareRankWithinYear(a, b, true);
        }

        const numericField = SORT_FIELD_MAP[column];
        if (numericField) {
            const diff = compareNullableNumeric(a[numericField], b[numericField], isAsc);
            if (diff) return diff;
        } else {
            const diff = getSortText(a, column).localeCompare(getSortText(b, column), 'zh-CN');
            if (diff) return isAsc ? diff : -diff;
        }

        const yearDiff = b.year - a.year;
        return yearDiff || compareRankWithinYear(a, b, true);
    });
}

function initYearSelect() {
    const yearSelect = document.getElementById('yearSelect');
    const years = rankingDataset.years.map(block => Number(block.year)).sort((a, b) => b - a);
    yearSelect.replaceChildren();
    years.forEach(year => yearSelect.add(new Option(`${year} 年`, String(year))));
    yearSelect.add(new Option('全部年份', ''));

    const latestYear = years[0];
    const oldestYear = years[years.length - 1];
    yearSelect.value = hospitalYearFromUrl(yearSelect, String(latestYear));
    document.getElementById('brandSubtitle').textContent = `中国医院综合排行榜 · ${oldestYear}–${latestYear}`;
    document.getElementById('dataStatus').textContent = `最新数据 ${latestYear} 年`;
}

function currentYearRecords() {
    const year = document.getElementById('yearSelect').value;
    return year ? hospitalRecords.filter(record => String(record.year) === year) : hospitalRecords;
}

function initProvinceSelect() {
    const provinceSelect = document.getElementById('provinceSelect');
    const previousValue = provinceSelect.value;
    const provinces = [...new Set(
        currentYearRecords().map(record => getHospital(record)?.province).filter(Boolean)
    )].sort((a, b) => a.localeCompare(b, 'zh-CN'));

    provinceSelect.replaceChildren(new Option('全部省份', ''));
    provinces.forEach(province => provinceSelect.add(new Option(province, province)));
    provinceSelect.value = provinces.includes(previousValue) ? previousValue : '';
}

function updateCitySelect(province, preserveValue = true) {
    const citySelect = document.getElementById('citySelect');
    const previousValue = preserveValue ? citySelect.value : '';
    citySelect.replaceChildren(new Option('全部城市', ''));
    if (!province) return;

    const cities = [...new Set(
        currentYearRecords()
            .filter(record => getHospital(record)?.province === province)
            .map(record => getHospital(record)?.city)
            .filter(Boolean)
    )].sort((a, b) => a.localeCompare(b, 'zh-CN'));

    cities.forEach(city => citySelect.add(new Option(city, city)));
    citySelect.value = cities.includes(previousValue) ? previousValue : '';
}

function matchesSearch(hospitalId, keywords) {
    const values = hospitalSearchMap.get(hospitalId) || [];
    return keywords.every(keyword => values.some(value => value.includes(keyword)));
}

function getFilteredData() {
    const year = document.getElementById('yearSelect').value;
    const province = document.getElementById('provinceSelect').value;
    const city = document.getElementById('citySelect').value;
    const searchKeyword = normalizeHospitalSearch(document.getElementById('hospitalSearch').value).trim();
    let records = [...hospitalRecords];

    if (searchKeyword) {
        const keywords = searchKeyword.split(/\s+/).filter(Boolean);
        records = records.filter(record => matchesSearch(record.hospitalId, keywords));
    }
    if (year) records = records.filter(record => String(record.year) === year);
    if (province) records = records.filter(record => getHospital(record)?.province === province);
    if (city) records = records.filter(record => getHospital(record)?.city === city);

    sortFilteredData(records);
    return records;
}

function createTextCell(value, className = '') {
    const cell = document.createElement('td');
    if (className) cell.className = className;
    const text = isEmptyValue(value) ? '-' : String(value);
    cell.textContent = text;
    if (text === '-') cell.classList.add('empty-value');
    return cell;
}

function createRankCell(record) {
    const cell = document.createElement('td');
    if (isGradeRank(record)) {
        const badge = document.createElement('span');
        badge.className = 'grade-badge';
        badge.textContent = record.grade;
        badge.title = '同等级内按最近一次可用的排名作参考排序。';
        cell.appendChild(badge);
    } else {
        const value = document.createElement('span');
        value.className = 'rank-value';
        value.textContent = isNumericRank(record) ? String(Number(record.rank)) : '-';
        cell.appendChild(value);
    }
    return cell;
}

function createHospitalCell(record) {
    const hospital = getHospital(record);
    const cell = document.createElement('td');
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'hospital-history-button';
    button.dataset.hospitalId = record.hospitalId;
    button.setAttribute('aria-haspopup', 'dialog');

    const name = document.createElement('span');
    name.className = 'hospital-name';
    name.textContent = hospital?.name || record.sourceName;

    const aliases = hospital?.aliases || [];
    button.title = aliases.length ? `查看历年榜单与历史名称：${aliases.join('、')}` : '查看历年榜单';
    button.append(name);
    cell.appendChild(button);
    return cell;
}

function getRankChange(current, previous) {
    if (!previous) return { text: '本库首次记录', className: 'is-neutral' };
    const transition = HOSPITAL_HISTORY_TRANSITIONS[current.hospitalId];
    if (transition && previous.year < transition.year && current.year >= transition.year) {
        return { text: '合并组建，不直接比较', className: 'is-system' };
    }
    const change = compareRankChange(current, previous);
    if (current.year - previous.year > 1) change.text += `（较 ${previous.year} 年，非同比）`;
    return change;
}

function compareRankChange(current, previous) {

    if (isNumericRank(current) && isNumericRank(previous)) {
        const improvement = Number(previous.rank) - Number(current.rank);
        if (improvement > 0) return { text: `↑ 上升 ${improvement} 位`, className: 'is-up' };
        if (improvement < 0) return { text: `↓ 下降 ${Math.abs(improvement)} 位`, className: 'is-down' };
        return { text: '— 持平', className: 'is-neutral' };
    }
    if (isGradeRank(current) && isGradeRank(previous)) {
        const diff = gradeOrder.get(current.grade) - gradeOrder.get(previous.grade);
        if (diff < 0) return { text: '↑ 等级提升', className: 'is-up' };
        if (diff > 0) return { text: '↓ 等级下降', className: 'is-down' };
        return { text: '— 等级持平', className: 'is-neutral' };
    }
    if (isGradeRank(current) && isNumericRank(previous)) return { text: '改为等级制', className: 'is-system' };
    if (isNumericRank(current) && isGradeRank(previous)) return { text: '恢复数字排名', className: 'is-system' };
    return { text: '制度变化', className: 'is-system' };
}

function getKnownSourceNote(hospital, record) {
    if (hospital?.name === '复旦大学附属儿科医院' && record.year === 2014) {
        return '来源页面显示专科声誉 8.984、科研学术 5.795、综合得分 14.799，三项存在 0.020 的算术差异；本站保留来源展示值。';
    }
    return '';
}

function openHistoryDialog(hospitalId, trigger) {
    const dialog = document.getElementById('historyDialog');
    const body = document.getElementById('historyDialogBody');
    const hospital = getHospital(hospitalId);
    const history = hospitalHistoryMap.get(hospitalId) || [];
    if (!hospital || !history.length) return;

    document.getElementById('historyDialogTitle').textContent = `${hospital.name} · 历年榜单`;
    document.getElementById('historyDialogMeta').textContent = [hospital.province, hospital.city].filter(Boolean).join(' · ');
    body.replaceChildren();

    if (hospital.aliases?.length) {
        const aliases = document.createElement('p');
        aliases.className = 'history-aliases';
        const label = document.createElement('strong');
        label.textContent = '历史名称/别名：';
        aliases.append(label, document.createTextNode(hospital.aliases.join('、')));
        body.appendChild(aliases);
    }

    appendHospitalHistoryNote(body, hospitalId);

    const list = document.createElement('ol');
    list.className = 'dialog-history-list';
    history.forEach((record, index) => {
        const item = document.createElement('li');
        item.className = 'dialog-history-item';

        const year = document.createElement('span');
        year.className = 'dialog-history-year';
        year.textContent = `${record.year} 年`;

        const rank = document.createElement('span');
        rank.className = 'dialog-history-rank';
        rank.textContent = formatRank(record);

        const change = getRankChange(record, history[index + 1]);
        const changeText = document.createElement('span');
        changeText.className = `dialog-history-change history-change ${change.className}`;
        changeText.textContent = change.text;

        item.append(year, rank, changeText);

        const transition = HOSPITAL_HISTORY_TRANSITIONS[hospitalId];
        const predecessor = transition && record.year < transition.year ? transition.predecessor : null;
        if (predecessor || (record.sourceName && record.sourceName !== hospital.name)) {
            const sourceName = document.createElement('span');
            sourceName.className = 'dialog-history-source';
            sourceName.textContent = predecessor
                ? `原榜机构：${predecessor}`
                : `原榜名称：${record.sourceName}`;
            item.appendChild(sourceName);
        }

        const sourceNote = getKnownSourceNote(hospital, record);
        if (sourceNote) {
            const note = document.createElement('span');
            note.className = 'dialog-history-note';
            note.textContent = `来源数据备注：${sourceNote}`;
            item.appendChild(note);
        }

        list.appendChild(item);
    });
    body.appendChild(list);

    historyBackdropPress = null;
    if (typeof dialog.showModal === 'function') dialog.showModal();
    else dialog.setAttribute('open', '');
    body.scrollTop = 0;
}

function selectedYearBlock() {
    const year = document.getElementById('yearSelect').value;
    if (!year) return null;
    return rankingDataset.years.find(block => String(block.year) === year) || null;
}

function getRankHeaderButton() {
    return document.querySelector('#hospitalTable thead button[data-sort="排名"]');
}

function createSortIcon(iconName) {
    const paths = SORT_ICON_PATHS[iconName];
    if (!paths) throw new Error(`未知排序图标：${iconName}`);

    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('class', `lucide lucide-${iconName}`);
    svg.dataset.sortIcon = '';
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('xmlns', SVG_NS);
    svg.setAttribute('width', '24');
    svg.setAttribute('height', '24');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '1.8');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    paths.forEach(d => {
        const path = document.createElementNS(SVG_NS, 'path');
        path.setAttribute('d', d);
        svg.appendChild(path);
    });
    return svg;
}

function ensureSortHeaderMarkup() {
    document.querySelectorAll('#hospitalTable thead button[data-sort]').forEach(button => {
        if (!button.querySelector('[data-sort-icon]')) button.appendChild(createSortIcon('arrow-up-down'));
    });

    const rankButton = getRankHeaderButton();
    if (!rankButton || document.getElementById('rankColumnLabel')) return;
    const icon = rankButton.querySelector('[data-sort-icon]');
    [...rankButton.childNodes].forEach(node => {
        if (node !== icon) node.remove();
    });
    const label = document.createElement('span');
    label.id = 'rankColumnLabel';
    label.textContent = '等级';
    rankButton.prepend(label);
}

function replaceSortIcon(button, iconName) {
    if (!button) return;
    const current = button.querySelector('[data-sort-icon]');
    if (current?.classList.contains(`lucide-${iconName}`)) return;
    const replacement = createSortIcon(iconName);
    if (current) current.replaceWith(replacement);
    else button.appendChild(replacement);
}

function updateContext(records) {
    const year = document.getElementById('yearSelect').value;
    const title = document.getElementById('workspaceTitle');
    const table = document.getElementById('hospitalTable');
    const block = selectedYearBlock();
    const gradeMode = block?.rankingMode === 'grade';

    table.classList.toggle('single-year', Boolean(year));
    table.classList.toggle('grade-mode', gradeMode);

    if (year) {
        title.textContent = `${year} 年医院榜单 · 共 ${records.length} 家医院`;
    } else {
        const uniqueHospitals = new Set(records.map(record => record.hospitalId)).size;
        title.textContent = `历年医院榜单 · 共 ${records.length} 条记录 · ${uniqueHospitals} 家医院`;
    }

    const rankColumnLabel = document.getElementById('rankColumnLabel');
    if (rankColumnLabel) rankColumnLabel.textContent = gradeMode ? '等级' : (year ? '排名' : '排名 / 等级');
    const rankButton = getRankHeaderButton();
    if (rankButton) rankButton.title = gradeMode ? '同等级内按最近一次可用的排名作参考排序。' : '';
}

function renderPagination(totalRecords) {
    const pagination = document.getElementById('pagination');
    const allYears = document.getElementById('yearSelect').value === '';
    const totalPages = allYears ? Math.max(1, Math.ceil(totalRecords / PAGE_SIZE)) : 1;
    currentPage = Math.min(currentPage, totalPages);

    const shouldShow = allYears && totalRecords > PAGE_SIZE;
    pagination.hidden = !shouldShow;
    if (!shouldShow) return { start: 0, end: totalRecords };

    document.getElementById('paginationStatus').textContent = `第 ${currentPage} / ${totalPages} 页`;
    document.getElementById('prevPage').disabled = currentPage <= 1;
    document.getElementById('nextPage').disabled = currentPage >= totalPages;
    return {
        start: (currentPage - 1) * PAGE_SIZE,
        end: currentPage * PAGE_SIZE
    };
}

function displayHospitals() {
    // Keep the native dialog return-focus target connected while it is modal.
    if (document.getElementById('historyDialog').open) {
        hospitalRenderPending = true;
        return;
    }
    hospitalRenderPending = false;
    const hospitalList = document.getElementById('hospitalList');
    // Preserve only focus removed by this synchronous render, including a debounce
    // that finishes after the dialog has already returned focus to its trigger.
    const focusedHospitalId = hospitalList.contains(document.activeElement) &&
        document.activeElement.matches('.hospital-history-button')
        ? document.activeElement.dataset.hospitalId : null;
    const restoreRemovedFocus = () => {
        if (focusedHospitalId === null) return;
        const replacement = [...hospitalList.querySelectorAll('.hospital-history-button')]
            .find(button => button.dataset.hospitalId === focusedHospitalId);
        (replacement || document.getElementById('hospitalSearch')).focus({ preventScroll: true });
    };
    const records = getFilteredData();
    updateContext(records);
    const pageRange = renderPagination(records.length);
    const visibleRecords = records.slice(pageRange.start, pageRange.end);

    hospitalList.replaceChildren();
    if (!visibleRecords.length) {
        const row = document.createElement('tr');
        const cell = document.createElement('td');
        cell.colSpan = visibleColumnCount();
        cell.className = 'empty-message';
        cell.textContent = '没有找到符合条件的医院数据';
        row.appendChild(cell);
        hospitalList.appendChild(row);
        restoreRemovedFocus();
        return;
    }

    const fragment = document.createDocumentFragment();
    visibleRecords.forEach(record => {
        const hospital = getHospital(record);
        const row = document.createElement('tr');
        row.className = 'data-row';
        row.dataset.hospitalId = record.hospitalId;
        row.dataset.year = String(record.year);
        row.append(
            createTextCell(record.year),
            createRankCell(record),
            createHospitalCell(record),
            createTextCell(formatNumber(record.specialtyReputation)),
            createTextCell(formatNumber(record.researchAcademic)),
            createTextCell(formatNumber(record.overallScore)),
            createTextCell(hospital?.province),
            createTextCell(hospital?.city)
        );
        fragment.appendChild(row);
    });
    hospitalList.appendChild(fragment);
    restoreRemovedFocus();
}

function updateSortIndicators() {
    ensureSortHeaderMarkup();
    document.querySelectorAll('#hospitalTable thead th').forEach(th => {
        th.setAttribute('aria-sort', 'none');
        replaceSortIcon(th.querySelector('button[data-sort]'), 'arrow-up-down');
    });

    if (sortConfig.column) {
        const button = document.querySelector(`#hospitalTable thead button[data-sort="${sortConfig.column}"]`);
        if (button) {
            button.closest('th').setAttribute('aria-sort', sortConfig.direction === 'asc' ? 'ascending' : 'descending');
            replaceSortIcon(button, sortConfig.direction === 'asc' ? 'arrow-up' : 'arrow-down');
        }
    }
}

function handleSort(event) {
    const button = event.target.closest('button[data-sort]');
    if (!button) return;
    const column = button.dataset.sort;
    if (sortConfig.column === column) sortConfig.direction = sortConfig.direction === 'asc' ? 'desc' : 'asc';
    else {
        sortConfig.column = column;
        sortConfig.direction = 'asc';
    }
    currentPage = 1;
    updateSortIndicators();
    displayHospitals();
}

function hospitalYearFromUrl(select, fallback = select.options[0].value) {
    const year = new URLSearchParams(location.search).get('year');
    if (year === 'all') return '';
    return year && [...select.options].some(option => option.value === year) ? year : fallback;
}

function applyHospitalYear() {
    currentPage = 1;
    initProvinceSelect();
    updateCitySelect(document.getElementById('provinceSelect').value, false);
    displayHospitals();
}

function bindEvents() {
    document.getElementById('hospitalTable').querySelector('thead').addEventListener('click', handleSort);

    const yearSelect = document.getElementById('yearSelect');
    yearSelect.addEventListener('change', () => {
        applyHospitalYear();
        const url = new URL(location.href);
        if (yearSelect.value === yearSelect.options[0].value) url.searchParams.delete('year');
        else url.searchParams.set('year', yearSelect.value || 'all');
        if (url.href !== location.href) history.pushState(null, '', url);
    });
    window.addEventListener('popstate', () => {
        const year = hospitalYearFromUrl(yearSelect);
        if (year === yearSelect.value) return;
        yearSelect.value = year;
        applyHospitalYear();
    });

    document.getElementById('provinceSelect').addEventListener('change', event => {
        currentPage = 1;
        updateCitySelect(event.target.value, false);
        displayHospitals();
    });

    document.getElementById('citySelect').addEventListener('change', () => {
        currentPage = 1;
        displayHospitals();
    });

    document.getElementById('hospitalSearch').addEventListener('input', debounce(() => {
        currentPage = 1;
        displayHospitals();
    }, 180));

    document.getElementById('hospitalList').addEventListener('click', event => {
        const historyButton = event.target.closest('.hospital-history-button');
        if (!historyButton) return;
        openHistoryDialog(historyButton.dataset.hospitalId, historyButton);
    });

    document.getElementById('prevPage').addEventListener('click', () => {
        if (currentPage <= 1) return;
        currentPage -= 1;
        displayHospitals();
        document.getElementById('hospitalTable').scrollIntoView({ block: 'start', behavior: 'smooth' });
    });

    document.getElementById('nextPage').addEventListener('click', () => {
        currentPage += 1;
        displayHospitals();
        document.getElementById('hospitalTable').scrollIntoView({ block: 'start', behavior: 'smooth' });
    });

    const dialog = document.getElementById('historyDialog');
    document.getElementById('historyDialogClose').addEventListener('click', () => dialog.close());
    const isBackdrop = event => {
        const rect = dialog.getBoundingClientRect();
        return event.target === dialog && (event.clientX < rect.left || event.clientX > rect.right
            || event.clientY < rect.top || event.clientY > rect.bottom);
    };
    dialog.addEventListener('pointerdown', event => {
        historyBackdropPress = event.isPrimary && event.button === 0 && isBackdrop(event)
            ? { id: event.pointerId, x: event.clientX, y: event.clientY, moved: false, released: false }
            : null;
    });
    for (const type of ['pointermove', 'pointerup']) {
        dialog.addEventListener(type, event => {
            if (!historyBackdropPress || event.pointerId !== historyBackdropPress.id) return;
            if (Math.hypot(event.clientX - historyBackdropPress.x, event.clientY - historyBackdropPress.y) > 8) {
                historyBackdropPress.moved = true;
            }
            if (type === 'pointerup') historyBackdropPress.released = event.button === 0 && isBackdrop(event);
        });
    }
    dialog.addEventListener('pointercancel', () => { historyBackdropPress = null; });
    dialog.addEventListener('cancel', () => { historyBackdropPress = null; });
    dialog.addEventListener('click', event => {
        const press = historyBackdropPress;
        historyBackdropPress = null;
        // Dialog whitespace and cross-boundary drags also retarget clicks to the dialog.
        if (press?.released && !press.moved && event.detail > 0 && isBackdrop(event)) dialog.close();
    });
    dialog.addEventListener('close', () => {
        // A queued close from an older session must not touch a reopened dialog.
        if (dialog.open) return;
        historyBackdropPress = null;
        if (hospitalRenderPending) displayHospitals();
    });
}

function setInteractiveEnabled(enabled) {
    document.querySelectorAll('#yearSelect, #provinceSelect, #citySelect, #hospitalSearch, #hospitalTable thead button[data-sort]')
        .forEach(control => { control.disabled = !enabled; });
}

function visibleColumnCount() {
    const table = document.getElementById('hospitalTable');
    return 8 - Number(table.classList.contains('single-year')) - (table.classList.contains('grade-mode') ? 3 : 0);
}

function primeStaticChrome() {
    setInteractiveEnabled(false);
    document.getElementById('workspaceTitle')?.setAttribute('aria-live', 'polite');
    ensureSortHeaderMarkup();
}

function showInitError(error) {
    setInteractiveEnabled(false);
    console.error('初始化失败:', error);
    const dataStatus = document.getElementById('dataStatus');
    dataStatus.setAttribute('data-load-error', '');
    const hospitalList = document.getElementById('hospitalList');
    const staticRows = hospitalList.querySelectorAll('tr[data-static-prerendered="true"]');

    if (staticRows.length) {
        dataStatus.textContent = '交互加载失败 · 已显示静态最新榜单';
        const title = document.getElementById('workspaceTitle');
        if (title && !title.textContent.includes('静态模式')) title.textContent += ' · 静态模式';

        ['yearSelect', 'provinceSelect', 'citySelect', 'hospitalSearch'].forEach(id => {
            document.getElementById(id).disabled = true;
        });
        return;
    }

    hospitalList.replaceChildren();
    const row = document.createElement('tr');
    const cell = document.createElement('td');
    cell.colSpan = visibleColumnCount();
    cell.className = 'error-message';
    cell.textContent = '榜单数据加载失败，请刷新页面重试';
    row.appendChild(cell);
    hospitalList.appendChild(row);
    document.getElementById('workspaceTitle').textContent = '榜单数据加载失败';
    dataStatus.textContent = '数据加载失败';
}

async function init() {
    document.getElementById('copyrightYear').textContent = String(new Date().getFullYear());
    primeStaticChrome();
    try {
        await loadRankingData();
        buildIndexes();
        initYearSelect();
        initProvinceSelect();
        updateCitySelect('', false);
        bindEvents();
        updateSortIndicators();
        displayHospitals();
        setInteractiveEnabled(true);
    } catch (error) {
        showInitError(error);
    }
}

document.addEventListener('DOMContentLoaded', init, { once: true });
