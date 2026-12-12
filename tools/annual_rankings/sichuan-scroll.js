(() => {
  if (!document.body.hasAttribute('data-sichuan-scroll')) return;
  const title = document.querySelector('#workspaceTitle');
  const toolbar = document.querySelector('.workspace-toolbar');
  const header = document.querySelector('.app-header');
  const footer = document.querySelector('.workspace-footer');
  const button = document.querySelector('#rankTop');
  const full = document.querySelector('#rank-full-table');
  if (!title || !toolbar || !header || !footer || !button || !full) return;

  title.tabIndex = -1;
  const desktop = matchMedia('(min-width: 920px)');
  const compact = matchMedia('(max-width: 680px)');
  const root = document.documentElement;
  function syncInset() {
    const height = (desktop.matches ? toolbar : header).getBoundingClientRect().height;
    const stickyColumns = desktop.matches || (compact.matches && !full.checked && CSS.supports('selector(label:has(:checked))'));
    root.style.setProperty('--sichuan-sticky-height', height + 'px');
    root.style.scrollPaddingTop = (height + (stickyColumns ? 44 : 0)) + 'px';
  }
  function syncButton() {
    let hidden = window.scrollY < window.innerHeight;
    if (!hidden) {
      const clearance = Math.max(0, Math.ceil(window.innerHeight - footer.getBoundingClientRect().top + 8));
      const next = clearance + 'px';
      if (button.style.getPropertyValue('--rank-top-footer-clearance') !== next) {
        button.style.setProperty('--rank-top-footer-clearance', next);
      }
      const focused = document.activeElement;
      if (focused && focused !== button && focused !== document.body) {
        const a = focused.getBoundingClientRect(), b = button.getBoundingClientRect();
        hidden = a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
      }
    }
    if (button.getAttribute('aria-hidden') !== String(hidden)) button.setAttribute('aria-hidden', String(hidden));
  }
  let frame = 0;
  function queueButton() {
    if (!frame) frame = requestAnimationFrame(() => { frame = 0; syncButton(); });
  }
  if ('ResizeObserver' in window) {
    const observer = new ResizeObserver(() => { syncInset(); queueButton(); });
    for (const el of [toolbar, header, footer]) observer.observe(el);
  }
  window.addEventListener('resize', () => { syncInset(); queueButton(); });
  window.addEventListener('scroll', queueButton, { passive: true });
  document.addEventListener('focusin', queueButton);
  full.addEventListener('change', syncInset);
  button.addEventListener('click', () => {
    window.scrollTo(0, 0);
    title.focus({ preventScroll: true });
    syncButton();
  });
  syncInset();
  syncButton();
})();
