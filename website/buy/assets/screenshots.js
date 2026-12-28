/* CreatorOS 购买页的下载定位与截图预览。购买与兑换事件由 store.js 负责。 */
(() => {
  // 直接打开下载链接时，浏览器可能在商品内容渲染前就已跳转到空的下载区。
  const grid = document.querySelector('#download-grid');
  if (location.hash === '#download' && grid && !grid.childElementCount &&
      performance.getEntriesByType('navigation')[0]?.type !== 'back_forward') {
    const input = new AbortController();
    const ready = new MutationObserver(() => {
      ready.disconnect();
      // 等浏览器完成初次锚点滚动和本帧的布局调整，再导航一次。
      requestAnimationFrame(() => {
        if (!input.signal.aborted && location.hash === '#download') {
          grid.closest('#download')?.scrollIntoView({ block: 'start', behavior: 'instant' });
        }
        input.abort();
      });
    });
    function stop() {
      ready.disconnect();
      input.abort();
    }
    ready.observe(grid, { childList: true });
    for (const event of ['wheel', 'pointerdown', 'keydown', 'touchstart', 'pagehide', 'hashchange']) {
      window.addEventListener(event, stop, { passive: true, signal: input.signal });
    }
  }

  let opener = null;
  for (const image of document.querySelectorAll('.zoomable')) {
    image.tabIndex = 0;
    image.setAttribute('role', 'button');
    image.setAttribute('aria-label', `${image.alt}，点击放大`);
    image.addEventListener('click', () => { opener = image; });
    image.addEventListener('keydown', event => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        image.click();
      }
    });
  }
  document.querySelector('#lightbox-close').addEventListener('click', () => opener?.focus());
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && document.querySelector('#lightbox').classList.contains('open')) opener?.focus();
  });
})();
