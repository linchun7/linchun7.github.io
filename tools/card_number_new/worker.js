'use strict';

importScripts('core.js?v=af7c0e821f');

const { calculate, csvRows, CSV_HEADER } = self.CardNumberCore;

function exportCsv({ input, validDigits, limit }) {
    // Keep only encoded chunks for the requested file. Never send the full list
    // of strings back to the UI. Terminating this worker also cancels the export.
    const parts = [CSV_HEADER];
    let progress = 0;
    const result = calculate({
        input, validDigits, limit, chunkSize: 2000,
        onChunk(data, count) {
            parts.push(new Blob([csvRows(data)]));
            const percent = Math.floor(count / limit * 100);
            if (percent > progress && percent < 100) {
                progress = percent;
                postMessage({ type: 'progress', percent });
            }
        }
    });
    if (result.count !== limit) throw new Error('导出数量与当前结果不符');
    const file = new Blob(parts, { type: 'text/csv;charset=utf-8' });
    postMessage({ type: 'file', file, count: result.count });
}

self.onmessage = function ({ data }) {
    try {
        if (!data || (data.type !== 'start' && data.type !== 'export')) return;
        const maximum = data.type === 'start' ? 200 : 1000000;
        if (typeof data.input !== 'string' || data.input.length < 1 || data.input.length > 100
            || !/^[0-9a-z*]+$/.test(data.input)
            || !Array.isArray(data.validDigits) || data.validDigits.length > 10
            || !data.validDigits.every(digit => Number.isInteger(digit) && digit >= 0 && digit <= 9)
            || new Set(data.validDigits).size !== data.validDigits.length
            || !Number.isInteger(data.limit) || data.limit < 1 || data.limit > maximum) {
            throw new Error('输入规则或结果上限无效');
        }
        if (data.type === 'export') {
            exportCsv(data);
            return;
        }
        const { input, validDigits, limit } = data;
        const result = calculate({
            input, validDigits, limit, chunkSize: limit,
            onMeta(expectedCount) {
                postMessage({ type: 'meta', expectedCount });
            },
            onChunk(numbers, count) {
                postMessage({ type: 'chunk', data: numbers, count });
            }
        });
        postMessage({ type: 'done', count: result.count });
    } catch (error) {
        postMessage({ type: 'error', message: error && error.message ? error.message : String(error) });
    }
};
