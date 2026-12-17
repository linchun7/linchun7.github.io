'use strict';

// Only the visible page is materialized. availableCount is the bounded range
// users can browse/export, while expectedCount is the exact decimal count.
let results = [];
let availableCount = 0;
let snapshot = null;
let currentPage = 1;
let worker = null;
let preparedWorker = null;
let preparationAttempted = false;
let exportWorker = null;
let toastTimeout = null;
let isRunning = false;
let expectedCount = null;
let downloadMode = 'complete';
let copyRevision = 0;
let composing = false;
let lastCleanRule = '';
let beforeRuleEdit = null;
let lastRuleSelection = { start: 0, end: 0, direction: 'none' };
let applyingRuleEdit = false;
const ruleUndo = [];
const ruleRedo = [];
const MAX_RULE_HISTORY = 64;

const pageSize = 200;
const MAX_PATTERN_LENGTH = 100;
const DEFAULT_EXAMPLE_RULE = '6218 1357 **aa bbbb';
const MAX_RAW_RULE_LENGTH = 8192;
const MAX_RESULTS = 1_000_000;
const ASSET_VERSION = 'b0bc622af0';
const {
    analyzeCardFeatures, formatIntegerString, formatNumber, getFeatureLabels,
    normalizeRuleInput, luhnValid, calculate, csvRows, CSV_HEADER
} = window.CardNumberCore;

const byId = id => document.getElementById(id);
const ui = {
    input: byId('inputField'),
    count: byId('resultCount'),
    resultContent: byId('result-container'),
    statusBar: byId('status-bar'),
    calcBtn: byId('calcBtn'),
    stopBtn: byId('stopBtn'),
    clearBtn: byId('clearBtn'),
    expectedCount: byId('expectedCount'),
    validCount: byId('validCount'),
    spacingHint: byId('spacingHint'),
    lenWarning: byId('lenWarning'),
    filterWarning: byId('filterWarning'),
    calcLabel: byId('calcLabel'),
    pagination: byId('pagination'),
    pageInput: byId('pageInput'),
    totalPages: byId('totalPages'),
    pageRange: byId('pageRange'),
    bottomPagination: byId('bottomPagination'),
    bottomPage: byId('bottomPage'),
    downloadBtn: byId('downloadBtn'),
    downloadLabel: byId('downloadLabel'),
    copyPageBtn: byId('copyPageBtn'),
    copyLabel: byId('copyLabel'),
    countLead: byId('countLead'),
    countUnit: byId('countUnit'),
    toggleAdvBtn: byId('toggleAdvBtn'),
    advPanel: byId('advPanel'),
    excludeOdd: byId('excludeOdd'),
    excludeEven: byId('excludeEven'),
    numberCheckboxes: byId('numberCheckboxes'),
    filterSummary: byId('filterSummary'),
    resetFilters: byId('resetFilters'),
    toast: byId('toast'),
    resultTitle: byId('result-title'),
    emptyTitle: byId('emptyTitle'),
    totalStat: byId('totalStat'),
    expandCount: byId('expandCount'),
    exactCount: byId('exactCount'),
    staleNotice: byId('staleNotice'),
    previousRule: byId('previousRule'),
    refreshBtn: byId('refreshBtn'),
    shell: byId('calculator'),
    resultPanel: byId('resultPanel'),
    helpBtn: byId('helpBtn'),
    helpPanel: byId('helpPanel'),
    exportStatus: byId('exportStatus'),
    exportProgress: byId('exportProgress'),
    exportLabel: byId('exportLabel'),
    cancelExport: byId('cancelExport'),
};
const filters = Array.from(ui.advPanel.querySelectorAll('input'));
const digits = Array.from({ length: 10 }, (_, i) => i);

function invalidatePendingCopy() {
    copyRevision += 1;
    clearTimeout(toastTimeout);
    ui.toast.classList.remove('show');
    ui.toast.textContent = '';
}

function showToast(message) {
    ui.toast.textContent = message;
    ui.toast.classList.add('show');
    if (toastTimeout) clearTimeout(toastTimeout);
    toastTimeout = setTimeout(() => ui.toast.classList.remove('show'), 2400);
}

function setStatus(message, type = 'success') {
    ui.resultPanel.hidden = false;
    ui.statusBar.className = `status-pill status-${type}`;
    ui.statusBar.textContent = message;
    ui.statusBar.hidden = false;
}

function summarizeRemovedChars(chars) {
    const shown = chars.slice(0, 6).map((char) => `“${char}”`).join('、');
    return chars.length > 6 ? `${shown} 等` : shown;
}

function readCurrentRule(announce = true) {
    const normalized = normalizeRuleInput(ui.input.value, MAX_PATTERN_LENGTH);

    if (announce && normalized.removedChars.length) {
        showToast(`已忽略不支持的字符${summarizeRemovedChars(normalized.removedChars)}。`);
    }
    return normalized;
}

function updateLengthWarning(normalized = readCurrentRule(false)) {
    const length = normalized.symbolCount;
    ui.validCount.textContent = length;
    const hasSpace = ui.input.value.includes(' ');
    ui.spacingHint.classList.toggle('has-space', hasSpace);

    if (normalized.truncated) {
        ui.lenWarning.textContent = `超过 ${MAX_PATTERN_LENGTH} 位，请至少删除 ${length - MAX_PATTERN_LENGTH} 位。`;
        ui.lenWarning.hidden = false;
    } else {
        ui.lenWarning.textContent = '';
        ui.lenWarning.hidden = true;
    }
}

function readRule(normalized = readCurrentRule(false)) {
    const isExample = ui.input.value === '' && !normalized.truncated;
    const input = (isExample ? DEFAULT_EXAMPLE_RULE : normalized.value).replace(/\s/g, '').toLowerCase();
    const excluded = new Set(Array.from(ui.numberCheckboxes.querySelectorAll(':checked'), box => Number(box.value)));
    const validDigits = digits.filter(digit => !excluded.has(digit)
        && !(ui.excludeOdd.checked && digit % 2 === 1)
        && !(ui.excludeEven.checked && digit % 2 === 0));
    const excludedDigits = digits.filter(digit => !validDigits.includes(digit));
    const summary = excludedDigits.length ? '排除 ' + excludedDigits.join('、') : '不限';
    // Renaming a letter consistently does not change the visible results.
    const names = new Map();
    const key = input.replace(/[a-z]/g, ch => {
        if (!names.has(ch)) names.set(ch, String.fromCharCode(97 + names.size));
        return names.get(ch);
    });
    const hasVariables = /[a-z*]/.test(input);
    return { input, validDigits, summary, hasVariables, isExample, overlength: normalized.truncated,
        signature: key + '/' + (hasVariables ? validDigits.join('') : '') };
}

function updateDraft(rule = readRule()) {
    if (!rule.hasVariables || rule.validDigits.length) {
        ui.filterWarning.hidden = true;
        ui.filterWarning.textContent = '';
    }
    ui.filterSummary.textContent = rule.summary;
    ui.filterSummary.classList.toggle('active', rule.validDigits.length !== 10);
    const changed = snapshot !== null && (rule.overlength || snapshot.isExample !== rule.isExample || snapshot.signature !== rule.signature) && !isRunning;
    ui.staleNotice.hidden = !changed;
    ui.previousRule.textContent = changed
        ? '上次规则 ' + snapshot.input.replace(/.{4}(?=.)/g, group => group + ' ') + (snapshot.hasVariables && snapshot.validDigits.length < 10 ? ' · ' + snapshot.summary : '') : '';
    ui.calcLabel.textContent = changed ? '重新生成' : '生成结果';
    ui.statusBar.hidden = (changed && downloadMode === 'complete') || !ui.statusBar.textContent;
    updateActions();
}

function updateActions() {
    const hasPage = results.length > 0 && !isRunning;
    const stale = !ui.staleNotice.hidden;
    ui.copyPageBtn.hidden = !hasPage;
    ui.copyLabel.textContent = stale ? '复制上次结果' : '复制本页';
    ui.copyPageBtn.title = stale ? '复制上次结果的当前页，保留分组和标签' : '复制本页，保留分组和标签';
    ui.downloadBtn.hidden = !hasPage || Boolean(exportWorker);
    ui.exportStatus.hidden = !exportWorker;
    const label = downloadMode === 'partial' ? '导出部分结果'
        : downloadMode === 'retained' ? '导出前 100 万条' : '导出 CSV';
    ui.downloadLabel.textContent = !ui.staleNotice.hidden && downloadMode === 'complete' ? '导出上次结果' : label;
    ui.downloadBtn.title = '导出 CSV（' + formatIntegerString(availableCount) + ' 条），保留分组和标签';
}

function setRunning(running) {
    isRunning = running;
    ui.calcBtn.hidden = running;
    ui.stopBtn.hidden = !running;
    for (const control of [ui.input, ui.clearBtn, ui.toggleAdvBtn, ui.resetFilters, ...filters]) {
        control.disabled = running;
    }
    ui.resultContent.setAttribute('aria-busy', String(running));
    updateActions();
}

function clearFilters() {
    for (const input of filters) input.checked = false;
}
ui.advPanel.addEventListener('change', ({ target }) => {
    if (target === ui.excludeOdd && target.checked) ui.excludeEven.checked = false;
    if (target === ui.excludeEven && target.checked) ui.excludeOdd.checked = false;
    updateDraft();
});
ui.resetFilters.addEventListener('click', () => {
    clearFilters();
    updateDraft();
});
function setDisclosure(button, panel, open) {
    panel.hidden = !open;
    button.setAttribute('aria-expanded', String(open));
}
for (const [button, panel] of [[ui.toggleAdvBtn, ui.advPanel], [ui.helpBtn, ui.helpPanel]]) {
    button.addEventListener('click', () => setDisclosure(button, panel, panel.hidden));
}

function showTotal(value) {
    const large = value !== null && value.length > 12;
    ui.totalStat.hidden = value === null;
    ui.emptyTitle.hidden = !ui.totalStat.hidden;
    ui.expandCount.hidden = !large;
    ui.expandCount.setAttribute('aria-expanded', 'false');
    ui.expandCount.textContent = '查看精确总数';
    ui.exactCount.hidden = true;
    ui.exactCount.textContent = large ? formatIntegerString(value) : '';
    ui.countLead.textContent = snapshot?.isExample ? '示例 ·' : large ? '总数为' : '共';
    ui.expectedCount.textContent = large ? value.length : formatIntegerString(value);
    ui.countUnit.textContent = large ? ' 位数' : ' 条';
}

ui.expandCount.addEventListener('click', () => {
    ui.exactCount.hidden = !ui.exactCount.hidden;
    ui.expandCount.setAttribute('aria-expanded', String(!ui.exactCount.hidden));
    ui.expandCount.textContent = ui.exactCount.hidden ? '查看精确总数' : '收起';
});

// A text run for fixed digits and one span per colored run within a group.
function highlightRuns(input) {
    const runs = [];
    for (let start = 0; start < input.length;) {
        const symbol = input[start];
        const kind = symbol === '*' ? 'star' : /[a-z]/.test(symbol) ? 'letter' : '';
        let end = start + 1;
        while (end < input.length && end % 4 && (kind ? input[end] === symbol : /\d/.test(input[end]))) end++;
        runs.push({ start, end, kind });
        start = end;
    }
    return runs;
}

function renderRow(number, index, runs) {
    let body = '';
    for (const { start, end, kind } of runs) {
        if (start && start % 4 === 0) body += ' ';
        const part = number.slice(start, end);
        body += kind ? '<span class="hl-' + kind + '">' + part + '</span>' : part;
    }
    const features = analyzeCardFeatures(number);
    const tags = features.map(feature => '<span class="tag tag-' + feature.type
        + '" title="' + feature.title + '">' + feature.label + '</span>').join('');
    const label = '复制卡号 ' + formatNumber(number) + (tags ? '，' + getFeatureLabels(features).join('，') : '');
    return '<button type="button" class="result-row" data-clipboard="' + number
        + '" title="只复制数字" aria-label="' + label + '"><span class="row-index" aria-hidden="true">'
        + index + '</span><span class="row-body"><span class="number-part">' + body + '</span>'
        + (tags ? '<span class="tag-part">' + tags + '</span>' : '') + '</span>'
        + '<svg aria-hidden="true"><use href="#icon-copy"/></svg></button>';
}

function renderPage() {
    const runs = highlightRuns(snapshot.input);
    const start = (currentPage - 1) * pageSize;
    ui.resultContent.innerHTML = results.map((number, i) => renderRow(number, start + i + 1, runs)).join('');
}

function resetOutput() {
    invalidatePendingCopy();
    cancelExport();
    if (worker) worker.terminate();
    worker = null;
    snapshot = null;
    results = [];
    availableCount = 0;
    currentPage = 1;
    expectedCount = null;
    downloadMode = 'complete';
    showTotal(null);
    ui.resultTitle.removeAttribute('aria-label');
    ui.count.textContent = '0';
    ui.resultContent.replaceChildren();
    ui.statusBar.hidden = true;
    ui.statusBar.textContent = '';
    ui.resultPanel.hidden = true;
    ui.shell.dataset.view = 'start';
    ui.staleNotice.hidden = true;
    ui.previousRule.textContent = '';
    ui.calcLabel.textContent = '生成结果';
    setRunning(false);
    updatePaginationUI();
}

function finishCalculation(reason) {
    if (worker) worker.terminate();
    worker = null;
    if (reason === 'done') {
        const total = BigInt(expectedCount);
        availableCount = total > BigInt(MAX_RESULTS) ? MAX_RESULTS : Number(total);
        downloadMode = total > BigInt(MAX_RESULTS) ? 'retained' : 'complete';
        if (!availableCount) {
            const hint = snapshot.validDigits.length < 10 ? '无匹配结果，请调整筛选条件。'
                : '无匹配结果，请调整卡号规则。';
            setStatus(hint, 'warning');
        } else if (downloadMode === 'retained') {
            setStatus('仅支持查看和导出前 100 万条。', 'warning');
        } else {
            setStatus('计算完成');
        }
    } else {
        availableCount = results.length;
        downloadMode = availableCount ? 'partial' : 'complete';
        if (!availableCount) snapshot = null;
        const kept = availableCount ? '已保留前 ' + availableCount + ' 条。' : '';
        if (reason === 'stop') setStatus('已停止生成。' + kept, 'warning');
        else setStatus('计算失败，请重试。' + kept, 'error');
    }
    ui.shell.dataset.view = results.length ? 'results' : 'start';
    ui.count.textContent = formatIntegerString(availableCount);
    if (results.length) renderPage();
    setRunning(false);
    updatePaginationUI();
    updateDraft();
}

let cancelIdleWarmup = null;

function scheduleCalculatorWarmup() {
    if (cancelIdleWarmup || document.visibilityState !== 'visible'
        || preparationAttempted || worker || isRunning) return;
    let frame = 0;
    let idle = null;
    const useIdle = typeof window.requestIdleCallback === 'function'
        && typeof window.cancelIdleCallback === 'function';
    cancelIdleWarmup = () => {
        cancelAnimationFrame(frame);
        if (idle !== null) {
            if (useIdle) window.cancelIdleCallback(idle);
            else clearTimeout(idle);
        }
        cancelIdleWarmup = null;
    };
    const warm = () => {
        cancelIdleWarmup = null;
        if (document.visibilityState === 'visible') prepareCalculatorWorker();
    };
    frame = requestAnimationFrame(() => {
        frame = requestAnimationFrame(() => {
            idle = useIdle ? window.requestIdleCallback(warm) : setTimeout(warm, 100);
        });
    });
}

function prepareCalculatorWorker() {
    if (preparationAttempted || worker || isRunning) return;
    preparationAttempted = true;
    try {
        const instance = new Worker('worker.js?v=' + ASSET_VERSION);
        preparedWorker = instance;
        instance.onerror = event => {
            event.preventDefault();
            if (preparedWorker !== instance) return;
            instance.terminate();
            preparedWorker = null;
        };
    } catch {
        // The normal generate action can retry, even if preloading fails.
    }
}

function startCalculation() {
    if (isRunning || composing) return;
    const normalized = readCurrentRule();
    const rule = readRule(normalized);
    updateLengthWarning(normalized);
    const error = normalized.truncated ? ui.lenWarning.textContent
        : !rule.input ? '请至少输入一位数字、星号或字母。'
        : !rule.hasVariables && !luhnValid(rule.input) ? '号码未通过校验，请核对数字。' : '';
    ui.input.setAttribute('aria-invalid', String(Boolean(error)));
    if (error) {
        updateDraft(rule);
        ui.lenWarning.textContent = error;
        ui.lenWarning.hidden = false;
        ui.input.focus();
        return;
    }
    if (rule.hasVariables && !rule.validDigits.length) {
        updateDraft(rule);
        ui.filterWarning.textContent = '请至少保留一个可用数字，或重置筛选。';
        ui.filterWarning.hidden = false;
        setDisclosure(ui.toggleAdvBtn, ui.advPanel, true);
        ui.toggleAdvBtn.focus();
        return;
    }

    cancelIdleWarmup?.();
    resetOutput();
    snapshot = rule;
    setRunning(true);
    setStatus('正在生成…', 'running');
    try {
        const instance = preparedWorker ?? new Worker('worker.js?v=' + ASSET_VERSION);
        preparedWorker = null;
        preparationAttempted = true;
        worker = instance;
        instance.onmessage = ({ data }) => {
            if (worker !== instance) return;
            if (data.type === 'meta') {
                expectedCount = data.expectedCount;
                showTotal(expectedCount);
            } else if (data.type === 'chunk') {
                results.push(...data.data);
                ui.count.textContent = formatIntegerString(results.length);
            } else if (data.type === 'done') {
                finishCalculation('done');
            } else if (data.type === 'error') {
                finishCalculation('error');
            }
        };
        instance.onerror = event => {
            if (worker !== instance) return;
            event.preventDefault();
            finishCalculation('error');
        };
        instance.onmessageerror = () => {
            if (worker === instance) finishCalculation('error');
        };
        instance.postMessage({ type: 'start', input: rule.input, validDigits: rule.validDigits, limit: pageSize });
        setDisclosure(ui.helpBtn, ui.helpPanel, false);
    } catch {
        finishCalculation('error');
    }
}

ui.stopBtn.addEventListener('click', () => {
    if (worker) finishCalculation('stop');
});
ui.clearBtn.addEventListener('click', () => {
    composing = false;
    resetOutput();
    ui.input.value = '';
    lastCleanRule = '';
    beforeRuleEdit = null;
    lastRuleSelection = { start: 0, end: 0, direction: 'none' };
    ruleUndo.length = ruleRedo.length = 0;
    ui.input.setAttribute('aria-invalid', 'false');
    clearFilters();
    setDisclosure(ui.toggleAdvBtn, ui.advPanel, false);
    setDisclosure(ui.helpBtn, ui.helpPanel, false);
    updateLengthWarning();
    updateDraft();
    ui.input.focus();
});

function fallbackCopy(text) {
    const previousFocus = document.activeElement;
    const textArea = document.createElement('textarea');
    textArea.value = text;
    textArea.setAttribute('readonly', '');
    textArea.style.position = 'fixed';
    textArea.style.opacity = '0';
    document.body.appendChild(textArea);
    try {
        textArea.focus({ preventScroll: true });
        textArea.select();
        return document.execCommand('copy');
    } catch {
        return false;
    } finally {
        textArea.remove();
        if (previousFocus?.isConnected) previousFocus.focus({ preventScroll: true });
    }
}

async function copyText(text, isCurrent) {
    if (navigator.clipboard && window.isSecureContext) {
        try {
            await navigator.clipboard.writeText(text);
            return true;
        } catch (error) {
            // Fall through only while this user request is still current.
        }
    }
    return isCurrent() ? fallbackCopy(text) : false;
}

async function copyResultRow(row) {
    invalidatePendingCopy();
    const id = copyRevision;
    const isCurrent = () => id === copyRevision;
    const text = row.getAttribute('data-clipboard');
    const copied = await copyText(text, isCurrent);
    if (isCurrent()) showToast(copied ? '已复制号码，不含空格' : '复制失败，请重试');
}

ui.resultContent.addEventListener('click', (event) => {
    const row = event.target.closest('.result-row');
    if (row) copyResultRow(row);
});

ui.copyPageBtn.addEventListener('click', async () => {
    invalidatePendingCopy();
    const id = copyRevision;
    const isCurrent = () => id === copyRevision;
    if (results.length === 0) return;
    const currentData = results;
    const stale = !ui.staleNotice.hidden;
    const content = currentData.map((result) => {
        const formatted = formatNumber(result);
        const tags = getFeatureLabels(analyzeCardFeatures(result));
        return tags.length > 0 ? `${formatted}  [${tags.join(', ')}]` : formatted;
    }).join('\n');
    const copied = await copyText(content, isCurrent);
    if (isCurrent()) showToast(copied ? (stale ? `已复制上次结果 ${currentData.length} 条（本页）` : `已复制本页 ${currentData.length} 条`) : '复制失败，请重试');
});

function foldRuleWidth(value) {
    return value.replace(/[\uFF01-\uFF5E]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0xFEE0));
}

function cleanVisibleRule(value) {
    return foldRuleWidth(value).replace(/[^a-zA-Z0-9*\s]/gu, '').replace(/\s+/gu, ' ');
}

function ruleSelection() {
    const { selectionStart, selectionEnd, selectionDirection } = ui.input;
    return { start: selectionStart, end: selectionEnd, direction: selectionDirection };
}

function captureRuleEdit() {
    if (ui.input.value === lastCleanRule) beforeRuleEdit = { value: lastCleanRule, ...ruleSelection() };
}

function pushRuleState(history, state) {
    history.push(state);
    if (history.length > MAX_RULE_HISTORY) history.shift();
}

// Sanitized edits are not undoable through the native stack in every engine.
function stepRuleHistory(redo) {
    const source = redo ? ruleRedo : ruleUndo;
    const destination = redo ? ruleUndo : ruleRedo;
    const previous = source.pop();
    beforeRuleEdit = null;
    // A noncancelable native history event might already have changed the field.
    if (!previous) {
        if (ui.input.value !== lastCleanRule) {
            ui.input.value = lastCleanRule;
            ui.input.setSelectionRange(lastRuleSelection.start, lastRuleSelection.end, lastRuleSelection.direction);
        }
        return;
    }
    const currentSelection = ui.input.value === lastCleanRule ? ruleSelection() : lastRuleSelection;
    pushRuleState(destination, { value: lastCleanRule, ...currentSelection });
    ui.input.value = previous.value;
    ui.input.setSelectionRange(previous.start, previous.end, previous.direction);
    handleRuleInput(false);
}

function handleRuleInput(recordHistory = true) {
    const { value, selectionStart, selectionEnd, selectionDirection } = ui.input;
    if (value.length > MAX_RAW_RULE_LENGTH) {
        ui.input.value = lastCleanRule;
        ui.input.setSelectionRange(lastCleanRule.length, lastCleanRule.length);
        beforeRuleEdit = null;
        lastRuleSelection = ruleSelection();
        showToast('输入内容过长，未替换当前规则。');
        return;
    }
    const removed = [...new Set(foldRuleWidth(value).match(/[^a-zA-Z0-9*\s]/gu) ?? [])];
    const cleaned = cleanVisibleRule(value);
    if (cleaned !== value) {
        ui.input.value = cleaned;
        if (selectionStart !== null && selectionEnd !== null) {
            ui.input.setSelectionRange(cleanVisibleRule(value.slice(0, selectionStart)).length,
                cleanVisibleRule(value.slice(0, selectionEnd)).length, selectionDirection);
        }
    }
    if (recordHistory && cleaned !== lastCleanRule) {
        pushRuleState(ruleUndo, beforeRuleEdit ?? { value: lastCleanRule, ...lastRuleSelection });
        ruleRedo.length = 0;
    }
    beforeRuleEdit = null;
    lastCleanRule = cleaned;
    lastRuleSelection = ruleSelection();
    if (removed.length) showToast(`已忽略不支持的字符${summarizeRemovedChars(removed)}。`);
    const normalized = readCurrentRule(false);
    updateLengthWarning(normalized);
    ui.input.setAttribute('aria-invalid', String(normalized.truncated));
    if (!snapshot && !isRunning && !ui.statusBar.hidden) {
        resetOutput();
    }
    updateDraft(readRule(normalized));
}

// Normalize at the edit boundary, before the browser records the edit.
function filterRuleInsertion(event, inserted, isPaste = false) {
    if (!event.cancelable || composing || event.isComposing
        || document.activeElement !== ui.input || typeof inserted !== 'string' || !inserted) return;
    const { value, selectionStart: start, selectionEnd: end } = ui.input;
    if (start === null || end === null) return;
    if (value.length - (end - start) + inserted.length > MAX_RAW_RULE_LENGTH) {
        event.preventDefault();
        showToast(isPaste ? '粘贴内容过长，未替换当前规则。' : '输入内容过长，未替换当前规则。');
        return;
    }
    captureRuleEdit();
    const left = value.slice(0, start);
    const right = value.slice(end);
    const raw = left + inserted + right;
    const cleaned = cleanVisibleRule(raw);
    if (raw === cleaned) return;

    event.preventDefault();
    const removed = [...new Set(foldRuleWidth(inserted).match(/[^a-zA-Z0-9*\s]/gu) ?? [])];
    // An entirely rejected insertion must not erase the selected text.
    if (cleanVisibleRule(inserted) && cleaned !== value) {
        const caret = cleanVisibleRule(left + inserted).length;
        // Replace the original selection as one native editing transaction.
        // The span may grow by one separator if the edit joins two spaces.
        let from = start;
        let to = end;
        while (from > 0 && !cleaned.startsWith(value.slice(0, from))) from--;
        while (to < value.length && (!cleaned.endsWith(value.slice(to))
            || from + value.length - to > cleaned.length)) to++;
        const replacement = cleaned.slice(from, cleaned.length - (value.length - to));
        ui.input.setSelectionRange(from, to);
        applyingRuleEdit = true;
        try {
            document.execCommand(replacement ? 'insertText' : 'delete', false, replacement);
        } catch {
            // Non-supporting engines still get a normalized edit.
        } finally {
            applyingRuleEdit = false;
        }
        if (ui.input.value !== cleaned) ui.input.value = cleaned;
        ui.input.setSelectionRange(caret, caret);
        handleRuleInput();
    } else {
        beforeRuleEdit = null;
    }
    if (removed.length) showToast(`已忽略不支持的字符${summarizeRemovedChars(removed)}。`);
}

ui.input.addEventListener('focus', prepareCalculatorWorker);
ui.input.addEventListener('paste', event => {
    filterRuleInsertion(event, event.clipboardData?.getData('text/plain'), true);
});
ui.input.addEventListener('beforeinput', event => {
    if (applyingRuleEdit || composing || event.isComposing) return;
    if (event.inputType === 'historyUndo' || event.inputType === 'historyRedo') {
        if (event.cancelable) {
            event.preventDefault();
            stepRuleHistory(event.inputType === 'historyRedo');
        }
        return;
    }
    captureRuleEdit();
    if (event.inputType === 'insertText' || event.inputType === 'insertReplacementText'
        || event.inputType === 'insertFromDrop') {
        filterRuleInsertion(event, event.data ?? event.dataTransfer?.getData('text/plain'));
    }
});
ui.input.addEventListener('select', () => {
    if (ui.input.value === lastCleanRule && !composing && !applyingRuleEdit) lastRuleSelection = ruleSelection();
});

ui.input.addEventListener('compositionstart', () => {
    captureRuleEdit();
    composing = true;
});
ui.input.addEventListener('compositionend', () => {
    composing = false;
    handleRuleInput();
});
ui.input.addEventListener('input', (event) => {
    if (applyingRuleEdit || composing || event.isComposing) return;
    if (event.inputType === 'historyUndo' || event.inputType === 'historyRedo') {
        stepRuleHistory(event.inputType === 'historyRedo');
    } else {
        handleRuleInput();
    }
});

ui.input.addEventListener('keydown', (event) => {
    if (composing || event.isComposing || event.keyCode === 229) return;
    const key = event.key.toLowerCase();
    if (!event.altKey && (event.metaKey || event.ctrlKey) && (key === 'z' || (event.ctrlKey && key === 'y'))) {
        event.preventDefault();
        stepRuleHistory(key === 'y' || event.shiftKey);
        return;
    }
    if (event.key === 'Enter') startCalculation();
});
ui.calcBtn.addEventListener('click', startCalculation);

ui.refreshBtn.addEventListener('click', startCalculation);

const paging = [
    [byId('firstPageBtn'), byId('bottomFirst'), () => 1],
    [byId('prevBtn'), byId('bottomPrev'), () => currentPage - 1],
    [byId('nextBtn'), byId('bottomNext'), () => currentPage + 1],
    [byId('lastPageBtn'), byId('bottomLast'), () => pageCount()]
];

function pageCount() {
    return Math.max(1, Math.ceil(availableCount / pageSize));
}

function updatePaginationUI() {
    const total = pageCount();
    ui.pagination.hidden = ui.bottomPagination.hidden = total === 1;
    ui.totalPages.textContent = formatIntegerString(total);
    ui.pageInput.value = currentPage;
    ui.bottomPage.textContent = currentPage + ' / ' + total;
    const start = (currentPage - 1) * pageSize;
    ui.pageRange.textContent = results.length ? '第 ' + formatIntegerString(start + 1) + '–' + formatIntegerString(start + results.length) + ' 条' : '';
    for (const [top, bottom, target] of paging) {
        const next = target();
        top.disabled = bottom.disabled = next === currentPage || next < 1 || next > total;
    }
}

function goToPage(page) {
    const next = Math.min(Math.max(1, page), pageCount());
    ui.pageInput.value = next;
    if (!snapshot || isRunning || next === currentPage) return;
    // Each jump materializes at most 200 rows, even for the last page.
    const offset = (next - 1) * pageSize;
    const rows = [];
    calculate({
        input: snapshot.input, validDigits: snapshot.validDigits, offset,
        limit: Math.min(pageSize, availableCount - offset),
        onChunk(chunk) { rows.push(...chunk); }
    });
    invalidatePendingCopy();
    results = rows;
    currentPage = next;
    renderPage();
    updatePaginationUI();
    ui.resultTitle.setAttribute('aria-label', (snapshot?.isExample ? '示例结果' : '生成结果') + '，第 ' + currentPage + ' 页，共 ' + pageCount() + ' 页');
    ui.resultTitle.focus({ preventScroll: true });
    ui.resultTitle.scrollIntoView({ block: 'start', behavior: 'auto' });
}

for (const [top, bottom, target] of paging) {
    for (const button of [top, bottom]) {
        button.addEventListener('click', () => goToPage(target()));
    }
}

ui.pageInput.addEventListener('input', function () {
    this.value = this.value.replace(/\D/g, '');
});
ui.pageInput.addEventListener('keydown', function (event) {
    if (event.key === 'Enter') this.blur();
    if (event.key === 'Escape') {
        this.value = currentPage;
        this.blur();
    }
});
ui.pageInput.addEventListener('change', function () {
    goToPage(Number.parseInt(this.value, 10) || 1);
});

function saveCsv(file, count, mode) {
    const url = URL.createObjectURL(file);
    const link = document.createElement('a');
    const suffix = mode === 'partial' ? '_部分结果' : mode === 'retained' ? '_前100万条' : '';
    link.href = url;
    link.download = '卡号生成结果_' + count + '条' + suffix + '.csv';
    document.body.appendChild(link);
    try {
        link.click();
    } finally {
        link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 30000);
    }
}

function cancelExport() {
    if (!exportWorker) return;
    exportWorker.terminate();
    exportWorker = null;
    updateActions();
}

ui.cancelExport.addEventListener('click', () => {
    cancelExport();
    ui.downloadBtn.focus({ preventScroll: true });
    showToast('已取消导出');
});

function exportFailed() {
    cancelExport();
    showToast('导出失败，请重试或缩小筛选范围。');
}

ui.downloadBtn.addEventListener('click', () => {
    if (!availableCount || isRunning || exportWorker) return;
    const count = availableCount;
    const mode = downloadMode;
    try {
        if (mode === 'partial') {
            // A stopped/failed worker can leave at most one partial page.
            // Preserve those exact rows even if a new worker cannot start.
            saveCsv(new Blob([CSV_HEADER, csvRows(results)], { type: 'text/csv;charset=utf-8' }), count, mode);
            return;
        }
        const instance = new Worker('worker.js?v=' + ASSET_VERSION);
        exportWorker = instance;
        ui.exportLabel.textContent = '正在导出 0%';
        ui.exportProgress.value = 0;
        updateActions();
        instance.onmessage = ({ data }) => {
            if (exportWorker !== instance) return;
            if (data.type === 'progress') {
                ui.exportLabel.textContent = '正在导出 ' + data.percent + '%';
                ui.exportProgress.value = data.percent;
            } else if (data.type === 'file' && data.file instanceof Blob && data.count === count) {
                cancelExport();
                try {
                    saveCsv(data.file, count, mode);
                } catch {
                    exportFailed();
                }
            } else {
                exportFailed();
            }
        };
        instance.onerror = event => {
            if (exportWorker !== instance) return;
            event.preventDefault();
            exportFailed();
        };
        instance.onmessageerror = () => {
            if (exportWorker === instance) exportFailed();
        };
        instance.postMessage({ type: 'export', input: snapshot.input, validDigits: snapshot.validDigits, limit: count });
    } catch {
        exportFailed();
    }
});

document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') scheduleCalculatorWarmup();
    else cancelIdleWarmup?.();
});
window.addEventListener('pageshow', scheduleCalculatorWarmup);

window.addEventListener('pagehide', () => {
    cancelIdleWarmup?.();
    if (preparedWorker) {
        preparedWorker.terminate();
        preparedWorker = null;
        preparationAttempted = false;
    }
    cancelExport();
    if (worker) finishCalculation('stop');
});

updateLengthWarning();
updatePaginationUI();
updateDraft();
