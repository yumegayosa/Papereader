/* ============================================================
 * Papereader · core/runtime.js
 * 命名空间、事件总线、全局状态、通用工具。
 * 说明：采用 classic script + window.PR 命名空间，双击 file:// 也能加载，
 * 同时每个服务都是独立文件/独立类，避免把逻辑堆在单一 init() 中。
 * ============================================================ */
(function () {
  'use strict';

  // 本环境实测：隐藏/被遮挡的浏览器表面会暂停 rAF，导致 pdf.js 渲染任务停滞。
  // setTimeout 仍会运行，因此用 setTimeout 代理 rAF（pdf.js 渲染依赖它）。
  window.requestAnimationFrame = function (cb) { return setTimeout(function () { cb(performance.now()); }, 16); };
  window.cancelAnimationFrame = function (id) { clearTimeout(id); };

  window.PR = window.PR || {};
  PR.VERSION = '1.0.1';
  // 默认 AI 代理尚未上线时保持关闭；配置并发布函数后再开启。
  PR.HOSTED_AI_PROXY = false;

  class EventBus {
    constructor() { this.map = new Map(); }
    on(evt, fn) {
      if (!this.map.has(evt)) this.map.set(evt, new Set());
      this.map.get(evt).add(fn);
      return () => this.off(evt, fn);
    }
    off(evt, fn) { const set = this.map.get(evt); if (set) set.delete(fn); }
    emit(evt, payload) {
      const set = this.map.get(evt);
      if (!set) return;
      for (const fn of [...set]) {
        try { fn(payload); } catch (err) { console.error('[EventBus]', evt, err); }
      }
    }
  }

  PR.EventBus = EventBus;
  PR.bus = new EventBus();

  // 引用诊断日志开关：?debugCitations=1 或 localStorage.setItem('pr.debugCitations','1')
  PR.DEBUG_CITATIONS = (() => {
    try {
      return new URLSearchParams(location.search).get('debugCitations') === '1'
        || localStorage.getItem('pr.debugCitations') === '1';
    } catch (_) { return false; }
  })();
  PR.diag = (...args) => { if (PR.DEBUG_CITATIONS) console.log('[Papereader:citations]', ...args); };

  // 开发者界面：默认隐藏调试入口；?debug=1 或 localStorage.setItem('pr.debugUI','1') 开启。
  PR.debugUI = (() => {
    try {
      return new URLSearchParams(location.search).get('debug') === '1'
        || localStorage.getItem('pr.debugUI') === '1';
    } catch (_) { return false; }
  })();
  try { document.documentElement.classList.toggle('debug-ui', PR.debugUI); } catch (_) {}

  PR.EVT = {
    READY: 'viewer:ready',
    PAGE_RENDERED: 'viewer:page-rendered',
    PROGRESS: 'viewer:progress',
    PAGE_CHANGE: 'viewer:page-change',
    SELECTION: 'viewer:selection',
    ANNOTATIONS: 'data:annotations-changed',
    VOCAB_CHANGED: 'data:vocab-changed',
    DOCUMENT_CHANGED: 'data:document-changed',
    FOLDER_SYNC: 'library:folder-sync',
    CITATION_JUMPED: 'citation:jumped',
    SETTINGS_CHANGED: 'settings:changed',
    TRANSLATION_MODE: 'translation:mode',
    TRANSLATION_DOCUMENT_UPDATE: 'translation:document-update'
  };

  PR.$ = (sel, root) => (root || document).querySelector(sel);
  PR.$$ = (sel, root) => [...(root || document).querySelectorAll(sel)];
  PR.uid = () => 'id-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 7);
  PR.esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  PR.fmtTime = (t) => new Date(t).toLocaleString('zh-CN', { hour12: false });
  PR.clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  PR.debounce = (fn, ms) => { let t; return (...args) => { clearTimeout(t); t = setTimeout(() => fn(...args), ms); }; };
  PR.hashText = (s) => { let h = 0; const str = String(s || ''); for (let i = 0; i < str.length; i++) h = (h * 31 + str.charCodeAt(i)) | 0; return 'h' + (h >>> 0).toString(36); };
  PR.AI_BADGE = 'AI 生成，请核对原文';

  PR.copyText = async function (text) {
    try {
      await navigator.clipboard.writeText(text);
      PR.toast && PR.toast('已复制到剪贴板', 'success');
      return true;
    } catch (e) {
      const ta = document.createElement('textarea');
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      let ok = false;
      try { ok = document.execCommand('copy'); } catch (_) {}
      ta.remove();
      if (PR.toast) PR.toast(ok ? '已复制到剪贴板' : '复制失败，请手动复制', ok ? 'success' : 'error');
      return ok;
    }
  };

  PR.state = {
    currentId: null,
    content: null,
    pdfDoc: null,
    scale: 1.15,
    rotation: 0,
    highlightColor: 'hl-1',
    focusMode: false,
    viewMode: 'off',
    selection: null,
    citationPick: null,
    lastJump: null,
    libFolder: 'all',
    showDupRefs: true,
    editingTenq: false,
    loadingDepth: 0
  };

  PR.showFatalError = function (message) {
    try {
      let bar = document.getElementById('fatalErrorBar');
      if (!bar) {
        bar = document.createElement('div');
        bar.id = 'fatalErrorBar';
        bar.style.cssText = 'position:fixed;left:8px;right:8px;top:8px;z-index:99999;background:#bf4636;color:#fff;padding:8px 12px;border-radius:8px;font:12px/1.5 system-ui,sans-serif;box-shadow:0 6px 18px rgba(0,0,0,.3);white-space:pre-wrap;cursor:pointer';
        bar.title = '点击关闭';
        bar.addEventListener('click', () => bar.remove());
        (document.body || document.documentElement).appendChild(bar);
      }
      bar.textContent = '运行时错误（已记录，页面可能部分功能不可用，点击关闭）：' + message;
    } catch (_) {}
  };

  window.addEventListener('error', (e) => {
    if (e && (e.message || e.error)) PR.showFatalError((e.error && e.error.message) || e.message);
  });
  window.addEventListener('unhandledrejection', (e) => {
    const r = e && e.reason;
    PR.showFatalError((r && (r.stack || r.message)) || String(r));
  });
})();
