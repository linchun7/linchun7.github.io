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
  }
  // All current renderers replace complete rows; do not observe appended badges.
  if (body && region.dataset.rankMobile !== 'hospital') new MutationObserver(addMovement).observe(body, { childList: true });
  control.addEventListener('change', syncMode);
  compact.addEventListener('change', syncMode);
  syncMode();
})();
