/* ============================================================
 * Papereader · ui/toast.js
 * 轻量全局提示。全局错误由 core/runtime.js 的横幅兜底。
 * ============================================================ */
(function () {
  'use strict';

  PR.UI = PR.UI || {};

  PR.toast = function (message, type, ms) {
    const host = PR.$('#toasts');
    if (!host) return;
    const el = document.createElement('div');
    el.className = 'toast ' + (type || 'info');
    el.setAttribute('role', type === 'error' ? 'alert' : 'status');
    el.textContent = message;
    host.appendChild(el);
    const life = ms || 3400;
    setTimeout(() => {
      el.style.transition = 'opacity .28s';
      el.style.opacity = '0';
      setTimeout(() => el.remove(), 300);
    }, life);
  };

  PR.toastUndo = function (message, restore) {
    const host = PR.$('#toasts');
    if (!host) return;
    const el = document.createElement('div');
    el.className = 'toast warn';
    const span = document.createElement('span');
    span.textContent = message;
    const btn = document.createElement('button');
    btn.className = 'btn btn-sm';
    btn.textContent = '撤销';
    btn.addEventListener('click', () => {
      el.remove();
      try { restore(); PR.toast('已撤销', 'success'); } catch (err) { PR.toast('撤销失败：' + err.message, 'error'); }
    });
    el.append(span, btn);
    host.appendChild(el);
    setTimeout(() => el.remove(), 6000);
  };
})();
