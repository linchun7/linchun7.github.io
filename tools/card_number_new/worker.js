'use strict';

importScripts('core.js?v=91a0cab3a1');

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
        if (data.type === 'export') {
            exportCsv(data);
            return;
        }
        if (data.type !== 'start') return;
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
