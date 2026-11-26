/* ============================================================
 * Papereader · ui/dialogs.js
 * 通用弹窗、确认框、设置、帮助/自检。搜索与粘贴的业务动作分别由
 * LibraryPanel / App 处理，避免弹窗模块承担业务逻辑。
 * ============================================================ */
(function () {
  'use strict';

  PR.UI = PR.UI || {};

  class Dialogs {
    constructor(app) {
      this.app = app;
      this.confirmCallback = null;
      this.blockedUrl = '';
      this.bind();
    }

    bind() {
      PR.$('#modalOverlay').addEventListener('click', (event) => {
        if (event.target.id === 'modalOverlay') this.close();
      });
      PR.$$('#modalOverlay [data-close]').forEach((btn) => btn.addEventListener('click', () => this.close()));
      document.addEventListener('keydown', (event) => {
        if (event.key === 'Escape') {
          if (PR.$('#modalOverlay').classList.contains('open')) this.close();
        }
      });
      PR.$('#settingsBtn').addEventListener('click', () => this.openSettings());
      PR.$('#planBtn').addEventListener('click', () => this.openHelp());
      PR.$('#saveSettingsBtn').addEventListener('click', () => this.saveSettings());
      PR.$('#testAiBtn').addEventListener('click', () => this.testAi());
      PR.$('#exportBtn').addEventListener('click', () => this.app.library.exportData());
      PR.$('#clearDataBtn').addEventListener('click', () => {
        this.confirm('清空全部本地数据？将删除 IndexedDB 中的 PDF/图片、localStorage 中的文献/批注/设置，并刷新页面。此操作不可撤销。', () => this.app.library.clearAll());
      });
      PR.$('#confirmOkBtn').addEventListener('click', () => {
        const cb = this.confirmCallback;
        this.confirmCallback = null;
        this.close();
        if (cb) cb();
      });
      PR.$('#selfTestBtn').addEventListener('click', () => this.runSelfTest());
      PR.$('#copyBlockedUrlBtn').addEventListener('click', () => {
        if (this.blockedUrl) PR.copyText(this.blockedUrl);
      });
      PR.$('#pasteBtn').addEventListener('click', () => this.open('modalPaste'));
      PR.$('#heroPasteBtn') && PR.$('#heroPasteBtn').addEventListener('click', () => this.open('modalPaste'));
      PR.$('#pasteImportBtn').addEventListener('click', () => {
        const text = PR.$('#pasteTextInput').value;
        const title = PR.$('#pasteTitleInput').value.trim();
        this.close();
        this.app.library.importPaste(text, title).then(() => {
          PR.$('#pasteTextInput').value = '';
          PR.$('#pasteTitleInput').value = '';
        });
      });
    }

    open(id) {
      const overlay = PR.$('#modalOverlay');
      overlay.classList.add('open');
      PR.$$('.modal').forEach((m) => { m.style.display = 'none'; });
      const modal = PR.$('#' + id);
      if (modal) modal.style.display = 'block';
      this.current = id;
      const focusable = modal && modal.querySelector('input, select, textarea, button');
      if (focusable) setTimeout(() => focusable.focus(), 40);
    }

    close() {
      PR.$('#modalOverlay').classList.remove('open');
      this.current = null;
    }

    confirm(message, callback) {
      PR.$('#confirmText').textContent = message;
      this.confirmCallback = callback;
      this.open('modalConfirm');
    }

    showDownloadBlocked(url, message) {
      this.blockedUrl = url || '';
      PR.$('#downloadBlockedText').textContent = message
        || '该文献受版权保护或触发人机验证，无法直接加载。已为您复制原始下载链接，请在浏览器中打开。';
      PR.$('#downloadBlockedUrl').textContent = this.blockedUrl || '（没有可用的原始下载链接）';
      const open = PR.$('#openBlockedUrlBtn');
      if (this.blockedUrl) {
        open.href = this.blockedUrl;
        open.removeAttribute('aria-disabled');
      } else {
        open.removeAttribute('href');
        open.setAttribute('aria-disabled', 'true');
      }
      this.open('modalDownloadBlocked');
    }

    openSettings() {
      const s = PR.settings;
      PR.$('#setAiMode').value = s.aiMode || 'mock';
      PR.$('#setModel').value = s.model || '';
      PR.$('#setApiBase').value = s.apiBase || '';
      PR.$('#setApiKey').value = s.apiKey || '';
      PR.$('#setParseEngine').value = s.parseEngine || 'docling';
      PR.$('#setParseUrl').value = s.parseServiceUrl || '';
      PR.$('#setGrobidUrl').value = s.grobidUrl || '';
      PR.$('#setShowAll').checked = !!s.showAllBlocks;
      PR.$('#setVocabColor').value = s.vocabColor || '#2467c7';
      PR.$('#setImageLightboxZ').value = s.imageLightboxZ || 10015;
      PR.$('#setCorsMode').value = s.corsProxyMode || 'auto';
      PR.$('#setCorsProxyUrl').value = s.corsProxyUrl || '';
      PR.$('#setSearchEngine').value = s.searchEngine || 'google';
      PR.$('#setSearchProxyUrl').value = s.searchProxyUrl || '';
      PR.$('#setSemanticKey').value = s.semanticScholarApiKey || '';
      PR.$('#setUnpaywallEmail').value = s.unpaywallEmail || '';
      PR.$('#setDownloadProxy').value = s.downloadProxyUrl || '/api/proxy-download';
      PR.$('#aiTestState').textContent = '';
      this.open('modalSettings');
    }

    async testAi() {
      const state = PR.$('#aiTestState');
      const base = PR.$('#setApiBase').value.trim();
      const key = PR.$('#setApiKey').value.trim();
      const model = PR.$('#setModel').value.trim();
      if (!base) {
        if (state) state.textContent = '请先填写 Base URL';
        PR.toast && PR.toast('请先填写 AI 接口 Base URL', 'warn');
        return;
      }
      if (state) state.textContent = '连接测试中…';
      const ok = await this.app.ai.testConnection({ apiBase: base, apiKey: key, model });
      if (state) state.textContent = ok ? '连接成功（流式接口可用）' : '连接失败：请检查 Base URL / Key / CORS';
      PR.toast && PR.toast(ok ? 'AI 接口连接成功' : 'AI 接口连接失败，请检查 Base URL / Key / CORS', ok ? 'success' : 'warn', 4000);
    }

    saveSettings() {
      PR.settings.aiMode = PR.$('#setAiMode').value;
      PR.settings.model = PR.$('#setModel').value.trim();
      PR.settings.apiBase = PR.$('#setApiBase').value.trim();
      PR.settings.apiKey = PR.$('#setApiKey').value.trim();
      PR.settings.parseEngine = PR.$('#setParseEngine').value;
      PR.settings.parseServiceUrl = PR.$('#setParseUrl').value.trim();
      PR.settings.grobidUrl = PR.$('#setGrobidUrl').value.trim();
      PR.settings.showAllBlocks = PR.debugUI && PR.$('#setShowAll').checked;
      PR.settings.vocabColor = PR.$('#setVocabColor').value || '#2467c7';
      PR.settings.imageLightboxZ = PR.clamp(Number(PR.$('#setImageLightboxZ').value) || 10015, 1, 20000);
      PR.settings.corsProxyMode = PR.$('#setCorsMode').value || 'auto';
      PR.settings.corsProxyUrl = PR.$('#setCorsProxyUrl').value.trim();
      PR.settings.searchEngine = PR.$('#setSearchEngine').value || 'google';
      PR.settings.searchProxyUrl = PR.$('#setSearchProxyUrl').value.trim();
      PR.settings.semanticScholarApiKey = PR.$('#setSemanticKey').value.trim();
      PR.settings.unpaywallEmail = PR.$('#setUnpaywallEmail').value.trim();
      PR.settings.downloadProxyUrl = PR.$('#setDownloadProxy').value.trim() || '/api/proxy-download';
      // 已填写可用的远程/本地 API 时自动启用 API 模式，避免用户误留在 Mock。
      if (PR.settings.aiMode === 'mock' && PR.settings.apiBase
        && (PR.settings.apiKey || /localhost|127\.0\.0\.1|\[::1\]/i.test(PR.settings.apiBase))) {
        PR.settings.aiMode = 'api';
        PR.$('#setAiMode').value = 'api';
      }
      PR.saveSettings();
      if (this.app.search) this.app.search.clearCache();
      if (this.app.ui.imageLightbox && this.app.ui.imageLightbox.el && !this.app.ui.imageLightbox.el.hidden) {
        this.app.ui.imageLightbox.el.style.zIndex = String(PR.settings.imageLightboxZ);
      }
      PR.bus.emit(PR.EVT.SETTINGS_CHANGED, PR.settings);
      if (this.app.state.content) {
        this.app.overlay.renderAll();
        this.app.ui.infoPanel.render();
      }
      PR.toast('设置已保存到本机', 'success');
      this.close();
    }

    openHelp() {
      this.open('modalPlan');
      PR.$('#selfTestList').innerHTML = '';
    }

    async runSelfTest() {
      const list = PR.$('#selfTestList');
      list.innerHTML = '<li>正在运行自检…</li>';
      const results = await this.app.runSelfTest();
      list.innerHTML = results.map((r) => '<li class="' + (r.ok ? 'ok' : 'bad') + '">' + (r.ok ? '✓ ' : '✗ ') + PR.esc(r.label) + (r.detail ? ' — ' + PR.esc(r.detail) : '') + '</li>').join('');
      const failed = results.filter((r) => !r.ok).length;
      PR.toast(failed ? ('自检完成：' + failed + ' 项未通过') : '自检完成：全部通过', failed ? 'warn' : 'success', 4000);
    }
  }

  PR.UI.Dialogs = Dialogs;
})();
