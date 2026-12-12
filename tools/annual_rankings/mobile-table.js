(() => {
  const region = document.querySelector('[data-rank-mobile]');
  const control = document.getElementById('rank-full-table');
  if (!region || !control || !CSS.supports('selector(label:has(:checked))')) return;

  const compact = matchMedia('(max-width: 680px)');
  const fullLabel = region.getAttribute('aria-label');
  const body = region.querySelector('tbody');
  function addMovement() {
    if (!compact.matches || control.checked || region.dataset.rankMobile === 'hospital' || !body) return;
    for (const row of body.rows) {
      const change = row.cells[row.cells.length - 1]?.querySelector('.change.up, .change.down')
        || row.cells[row.cells.length - 1];
      if (!change?.matches('.change.up, .change.down') || row.querySelector('.mobile-rank-delta')) continue;
      const badge = document.createElement('span');
      badge.className = 'mobile-rank-delta ' + change.className;
      badge.textContent = change.textContent.trim().replace(/\s*位$/, '');
      row.cells[0].append(badge);
    }
  }
  // The two Sichuan tools restore sorting from shared links. Keep the same
  // order in either view, but name the active sort when its header is hidden.
  const showHiddenSort = region.dataset.rankMobile === 'sichuan' &&
    ['四川企业 100 强', '四川民营企业 100 强'].includes(document.body.dataset.rankingName);
  let sortHint;
  if (showHiddenSort) {
    sortHint = document.createElement('span');
    sortHint.className = 'rank-mobile-sort-hint';
    sortHint.setAttribute('aria-live', 'polite');
    sortHint.setAttribute('aria-atomic', 'true');
    control.setAttribute('aria-label', '完整表格');
    control.closest('label').prepend(sortHint);
    const head = region.querySelector('thead');
    if (head) new MutationObserver(syncHiddenSort).observe(head, {
      attributes: true, attributeFilter: ['aria-sort'], subtree: true,
    });
  }
  function syncHiddenSort() {
    if (!sortHint) return;
    let hint = '';
    if (compact.matches && !control.checked) {
      const head = region.querySelector('th[aria-sort="ascending"], th[aria-sort="descending"]');
      const column = head?.querySelector('button[data-sort]');
      if (column && getComputedStyle(head).display === 'none') {
        const label = column.textContent.trim();
        if (label) hint = `按${label}${head.getAttribute('aria-sort') === 'descending' ? '倒序' : '正序'}`;
      }
    }
    if (sortHint.textContent !== hint) sortHint.textContent = hint;
  }
  function syncMode() {
    const isCompact = compact.matches && !control.checked;
    if (fullLabel) region.setAttribute('aria-label', isCompact ? fullLabel.replace(/，可左右滚动$/, '') : fullLabel);
    if (region.dataset.rankMobile === 'hospital') {
      if (compact.matches && !isCompact) {
        region.tabIndex = 0;
        region.setAttribute('role', 'region');
        region.setAttribute('aria-label', '医院榜单，可左右滚动');
      } else {
        for (const attr of ['tabindex', 'role', 'aria-label']) region.removeAttribute(attr);
      }
    }
    if (isCompact) region.scrollLeft = 0;
    addMovement();
    syncHiddenSort();
  }
  // All current renderers replace complete rows; do not observe appended badges.
  if (body && region.dataset.rankMobile !== 'hospital') new MutationObserver(addMovement).observe(body, { childList: true });
  control.addEventListener('change', syncMode);
  compact.addEventListener('change', syncMode);
  syncMode();
})();
