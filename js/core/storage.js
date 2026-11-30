/* ============================================================
 * Papereader · core/storage.js
 * 小数据 localStorage；PDF、裁剪图、结构化文档 IndexedDB。
 * 原型简化：IndexedDB 仅一个 contents store（keyPath=id），生产应分库 + 版本迁移。
 * ============================================================ */
(function () {
  'use strict';

  const LS = {
    get(key, fallback) {
      try {
        const raw = localStorage.getItem('pr.' + key);
        return raw === null ? fallback : JSON.parse(raw);
      } catch (_) { return fallback; }
    },
    set(key, value) {
      try { localStorage.setItem('pr.' + key, JSON.stringify(value)); return true; }
      catch (_) { PR.toast && PR.toast('本地存储写入失败（隐私模式或空间不足）', 'error'); return false; }
    },
    del(key) { try { localStorage.removeItem('pr.' + key); } catch (_) {} }
  };

  const IDB = {
    db: null,
    open() {
      if (this.db) return Promise.resolve();
      return new Promise((resolve, reject) => {
        const req = indexedDB.open('papereader-modular', 2);
        req.onupgradeneeded = (e) => {
          const db = e.target.result;
          if (!db.objectStoreNames.contains('contents')) db.createObjectStore('contents', { keyPath: 'id' });
          if (!db.objectStoreNames.contains('sync')) db.createObjectStore('sync', { keyPath: 'id' });
        };
        req.onsuccess = (e) => { this.db = e.target.result; resolve(); };
        req.onerror = () => reject(req.error || new Error('IndexedDB 打开失败'));
      });
    },
    store(mode) { return this.db.transaction('contents', mode).objectStore('contents'); },
    syncStore(mode) { return this.db.transaction('sync', mode).objectStore('sync'); },
    get(id) {
      return new Promise((resolve, reject) => {
        const req = this.store('readonly').get(id);
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => reject(req.error);
      });
    },
    put(obj) {
      return new Promise((resolve, reject) => {
        const req = this.store('readwrite').put(obj);
        req.onsuccess = () => resolve();
        req.onerror = () => reject(req.error);
      });
    },
    del(id) {
      return new Promise((resolve, reject) => {
        const req = this.store('readwrite').delete(id);
        req.onsuccess = () => resolve();
        req.onerror = () => reject(req.error);
      });
    },
    syncGet(id) {
      return new Promise((resolve, reject) => {
        const req = this.syncStore('readonly').get(id);
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => reject(req.error);
      });
    },
    syncPut(obj) {
      return new Promise((resolve, reject) => {
        const req = this.syncStore('readwrite').put(obj);
        req.onsuccess = () => resolve();
        req.onerror = () => reject(req.error);
      });
    },
    syncDel(id) {
      return new Promise((resolve, reject) => {
        const req = this.syncStore('readwrite').delete(id);
        req.onsuccess = () => resolve();
        req.onerror = () => reject(req.error);
      });
    },
    clear() {
      return new Promise((resolve, reject) => {
        const tx = this.db.transaction(['contents', 'sync'], 'readwrite');
        tx.objectStore('contents').clear();
        tx.objectStore('sync').clear();
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    }
  };

  const DEFAULT_SETTINGS = {
    theme: 'light',
    showAllBlocks: false,
    aiMode: 'mock',
    apiBase: '',
    apiKey: '',
    model: '',
    parseServiceUrl: '',
    grobidUrl: '',
    parseEngine: 'docling',
    dupRefsVisible: true,
    vocabColor: '#2467c7',
    imageLightboxZ: 10015,
    searchEngine: 'google',
    searchProxyUrl: '',
    semanticScholarApiKey: '',
    corsProxyMode: 'auto',
    corsProxyUrl: '',
    unpaywallEmail: '',
    downloadProxyUrl: '/api/proxy-download'
  };

  // 托管站点默认使用同源 AI 代理；本地运行仍默认 Mock，避免无 Key 时误发请求。
  try {
    if (PR.HOSTED_AI_PROXY && /\.(qoder\.zone|qoder\.site)$/i.test(location.hostname)) {
      DEFAULT_SETTINGS.aiMode = 'api';
      if (!DEFAULT_SETTINGS.model) DEFAULT_SETTINGS.model = 'gpt-6.1-sol';
    }
  } catch (_) {}

  PR.LS = LS;
  PR.IDB = IDB;
  PR.DEFAULT_SETTINGS = DEFAULT_SETTINGS;
  PR.settings = Object.assign({}, DEFAULT_SETTINGS, LS.get('settings', {}));
  // 旧版本图片窗层级 55 会被侧栏遮挡，迁移到“浮于所有栏之上”。
  if (Number(PR.settings.imageLightboxZ) === 55) PR.settings.imageLightboxZ = 10015;

  PR.saveSettings = function () { LS.set('settings', PR.settings); };
  PR.applyTheme = function () {
    document.documentElement.dataset.theme = PR.settings.theme === 'dark' ? 'dark' : 'light';
    const btn = PR.$('#themeBtn');
    if (btn) {
      btn.textContent = PR.settings.theme === 'dark' ? '☀' : '🌙';
      btn.setAttribute('aria-label', PR.settings.theme === 'dark' ? '切换亮色模式' : '切换暗色模式');
    }
  };

  // 领域小数据统一入口：避免各 UI 模块直接拼 localStorage key。
  PR.Store = {
    papers() { return LS.get('papers', []); },
    savePapers(list) { LS.set('papers', list); },
    paper(id) { return this.papers().find((p) => p.id === id) || null; },
    updatePaper(id, patch) {
      const list = this.papers();
      const i = list.findIndex((p) => p.id === id);
      if (i >= 0) { Object.assign(list[i], patch); this.savePapers(list); }
    },
    removePaper(id) {
      const list = this.papers();
      const removed = list.find((p) => p.id === id) || null;
      this.savePapers(list.filter((p) => p.id !== id));
      return removed;
    },
    folders() { return LS.get('folders', []); },
    saveFolders(list) { LS.set('folders', list); },
    annotations(docId) { return (LS.get('annotations', {})[docId]) || []; },
    saveAnnotations(docId, list) {
      const all = LS.get('annotations', {});
      all[docId] = list;
      LS.set('annotations', all);
    },
    bookmarks(docId) { return (LS.get('bookmarks', {})[docId]) || []; },
    saveBookmarks(docId, list) {
      const all = LS.get('bookmarks', {});
      all[docId] = list;
      LS.set('bookmarks', all);
    },
    vocab() { return LS.get('vocab', []); },
    saveVocab(list) { LS.set('vocab', list); },
    qa(docId) { return (LS.get('qa', {})[docId]) || []; },
    saveQa(docId, list) {
      const all = LS.get('qa', {});
      all[docId] = list;
      LS.set('qa', all);
    },
    tenqAnswers(docId) { return (LS.get('tenqAnswers', {})[docId]) || {}; },
    saveTenqAnswers(docId, map) {
      const all = LS.get('tenqAnswers', {});
      all[docId] = map;
      LS.set('tenqAnswers', all);
    },
    tenqTemplate() { return LS.get('tenqTemplate', null); },
    saveTenqTemplate(tpl) { LS.set('tenqTemplate', tpl); },
    citationCorrections() { return LS.get('citationCorrections', {}); },
    saveCitationCorrections(map) { LS.set('citationCorrections', map); }
  };

  PR.storeReady = null;
  PR.initStore = function () {
    if (!PR.storeReady) {
      PR.storeReady = IDB.open().catch((err) => {
        console.error(err);
        PR.toast && PR.toast('IndexedDB 打开失败：' + err.message + '（可继续使用，但刷新后大文件丢失）', 'error', 6000);
      });
    }
    return PR.storeReady;
  };
})();
