/* ============================================================
 * Papereader · boot.js
 * 启动入口：等 DOM 就绪后装配 App。
 * ============================================================ */
(function () {
  'use strict';

  async function boot() {
    if (!window.pdfjsLib) {
      PR.toast('pdf.js 未能加载：请确认 vendor/pdfjs/pdf.min.js 存在，并通过 HTTP 服务器打开页面。', 'error', 10000);
    }
    const app = new PR.App();
    window.__papereader = app;
    try {
      await app.boot();
    } catch (err) {
      console.error(err);
      PR.showFatalError('启动失败：' + (err && err.stack || err));
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot, { once: true });
  } else {
    boot();
  }
})();
