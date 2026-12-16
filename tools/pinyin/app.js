(() => {
    'use strict';

    const input = document.getElementById('inputInfo');
    const clearButton = document.getElementById('clearBtn');
    const unknownNotice = document.getElementById('unknownHanNotice');
    const toast = document.getElementById('toast');
    const outputIds = ['result1', 'result2', 'result3', 'result4', 'result5'];
    const outputs = Object.fromEntries(outputIds.map((id) => [id, document.getElementById(id)]));
    const copyButtons = [...document.querySelectorAll('.copy-button')];

    let composing = false;
    let toastTimer = null;
    let copyRevision = 0;

    function invalidatePendingCopy() {
        copyRevision += 1;
        clearTimeout(toastTimer);
        toast.classList.remove('show');
        toast.textContent = '';
    }

    function showToast(message) {
        clearTimeout(toastTimer);
        toast.textContent = message;
        toast.classList.add('show');
        toastTimer = setTimeout(() => toast.classList.remove('show'), 2200);
    }

    function setResult(id, value, emptyMessage = '等待输入') {
        const element = outputs[id];
        const button = document.querySelector(`.copy-button[data-result="${id}"]`);
        element.replaceChildren();

        if (value) {
            element.textContent = value;
            button.disabled = false;
            return;
        }

        const placeholder = document.createElement('span');
        placeholder.className = 'empty-text';
        placeholder.textContent = emptyMessage;
        element.appendChild(placeholder);
        button.disabled = true;
    }

    function isSingleHanCharacter(text) {
        const characters = Array.from(text.trim());
        return characters.length === 1 && /^\p{Script=Han}$/u.test(characters[0]);
    }

    function render() {
        if (!window.pinyinPro?.pinyin) {
            showToast('拼音组件加载失败，请刷新后重试');
            return;
        }

        const text = input.value;
        unknownNotice.textContent = '';
        if (!text) {
            setResult('result1', '');
            setResult('result2', '');
            setResult('result3', '');
            setResult('result4', '');
            setResult('result5', '', '仅单个汉字时显示');
            return;
        }

        const { pinyin } = window.pinyinPro;
        const baseOptions = { nonZh: 'removed' };
        const segments = [];
        const known = new Map();
        const unknown = new Set();
        let pending = '';
        for (const character of text) {
            if (/^\p{Script=Han}$/u.test(character)) {
                if (!known.has(character)) known.set(character, Boolean(pinyin(character, baseOptions)));
                if (!known.get(character)) {
                    if (pending) segments.push({ text: pending });
                    segments.push({ text: character, unknown: true });
                    unknown.add(character);
                    pending = '';
                    continue;
                }
            }
            pending += character;
        }
        if (pending) segments.push({ text: pending });

        const convert = (options, separator = ' ') => segments
            .map((segment) => segment.unknown ? segment.text : pinyin(segment.text, { ...baseOptions, ...options }))
            .filter(Boolean).join(separator);
        const examples = [...unknown].slice(0, 8).join('、');
        if (unknown.size) unknownNotice.textContent = `未识别读音，已保留原字：${examples}${unknown.size > 8 ? '等' : ''}。`;

        setResult('result1', convert({ toneType: 'none' }), '未识别到汉字');
        setResult('result2', convert({ toneType: 'symbol' }), '未识别到汉字');
        setResult('result3', convert({ toneType: 'num' }), '未识别到汉字');
        setResult('result4', convert({ pattern: 'first', toneType: 'none', separator: '' }, ''), '未识别到汉字');

        const trimmed = text.trim();
        if (isSingleHanCharacter(trimmed)) {
            setResult('result5', unknown.has(trimmed) ? '' : pinyin(trimmed, { multiple: true }), '未识别到读音');
        } else {
            setResult('result5', '', '仅单个汉字时显示');
        }
    }

    function fallbackCopy(text) {
        const previousFocus = document.activeElement;
        const textArea = document.createElement('textarea');
        textArea.value = text;
        textArea.setAttribute('readonly', '');
        textArea.style.position = 'fixed';
        textArea.style.opacity = '0';
        document.body.appendChild(textArea);

        let copied = false;
        try {
            textArea.focus({ preventScroll: true });
            textArea.select();
            textArea.setSelectionRange(0, text.length);
            copied = document.execCommand('copy');
        } catch {
            copied = false;
        } finally {
            textArea.remove();
            if (previousFocus?.isConnected) previousFocus.focus({ preventScroll: true });
        }
        return copied;
    }

    async function copyText(text, isCurrent) {
        if (window.isSecureContext && navigator.clipboard?.writeText) {
            try {
                await navigator.clipboard.writeText(text);
                return true;
            } catch {
                // Fall back for browsers or permission states where Clipboard API is unavailable.
            }
        }
        // A rejected native request must not revive an obsolete copy.
        return isCurrent() ? fallbackCopy(text) : false;
    }

    input.addEventListener('compositionstart', () => {
        composing = true;
        invalidatePendingCopy();
    });

    input.addEventListener('compositionend', () => {
        composing = false;
        invalidatePendingCopy();
        render();
    });

    input.addEventListener('input', () => {
        invalidatePendingCopy();
        if (!composing) render();
    });

    clearButton.addEventListener('click', () => {
        invalidatePendingCopy();
        input.value = '';
        render();
        input.focus();
    });

    copyButtons.forEach((button) => {
        button.addEventListener('click', async () => {
            invalidatePendingCopy();
            const id = copyRevision;
            const isCurrent = () => id === copyRevision;
            const result = outputs[button.dataset.result];
            if (!result || button.disabled) {
                showToast('无内容');
                return;
            }

            const value = result.textContent.trim();
            const copied = await copyText(value, isCurrent);
            if (isCurrent()) showToast(copied ? '已复制' : '复制失败，请手动复制');
        });
    });

    window.addEventListener('load', render, { once: true });
})();
