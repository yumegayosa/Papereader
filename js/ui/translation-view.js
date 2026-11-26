/* ============================================================
 * Papereader · ui/translation-view.js
 * 翻译三态：
 * - off：PDF 原版
 * - side-by-side：过滤后的原文栏 + 整篇译文栏，左右独立滚动
 * - translation-only：同一个整篇译文 Markdown 贴到主区域
 * 两种译文视图共用 doc.translations.__document__，切换模式不重复请求。
 * 翻译视图不参与 Overlay；Overlay 根始终 pointer-events:none。
 * ============================================================ */
(function () {
  'use strict';

  PR.UI = PR.UI || {};

  class TranslationView {
    constructor(app) {
      this.app = app;
      this.service = app.translation;
      this.mode = 'off';
      this.documentEntry = null;
      this.documentProgress = { done: 0, total: 0 };
      this.pdfSuspended = false;
      this.pdfScrollState = null;
      this.split = PR.$('#translationSplitView');
      this.originalBody = PR.$('#translationOriginalBody');
      this.translatedBody = PR.$('#translationTranslatedBody');
      this.only = PR.$('#translationOnlyView');
      this.onlyBody = PR.$('#translationOnlyBody');
      this.aiSignature = this.service.aiSignature();
      this.mockNoticeShown = false;
      this.bind();
      this.applyModeUI();
      PR.bus.on(PR.EVT.TRANSLATION_DOCUMENT_UPDATE, (payload) => this.onDocumentUpdate(payload));
      PR.bus.on(PR.EVT.SETTINGS_CHANGED, () => this.onSettingsChanged());
    }

    bind() {
      PR.$$('[data-vmode]').forEach((btn) => {
        btn.addEventListener('click', (event) => {
          event.preventDefault();
          this.setMode(btn.dataset.vmode);
        });
      });
      const back = PR.$('#translationOnlyBackBtn');
      if (back) back.addEventListener('click', () => this.setMode('off'));
      if (this.translatedBody) {
        this.translatedBody.addEventListener('click', (event) => {
          if (event.target.closest('[data-document-retry]')) this.retryDocument();
        });
      }
      if (this.onlyBody) {
        this.onlyBody.addEventListener('click', (event) => {
          if (event.target.closest('[data-document-retry]')) this.retryDocument();
        });
      }
    }

    async setMode(mode) {
      const allowed = ['off', 'side-by-side', 'translation-only'];
      const next = allowed.includes(mode) ? mode : 'off';
      if (next === this.mode && next !== 'off') {
        this.applyModeUI();
        return;
      }
      this.mode = next;
      this.service.setMode(next);
      this.applyModeUI();
      if (!this.app.state.content) return;

      if (next === 'off') {
        if (this.service.documentRunning) {
          PR.toast && PR.toast('翻译继续在后台完成；重新打开「并排对照」或「仅译文」即可查看结果。', 'info', 3500);
        }
        this.clearViews();
        await this.resumePdf();
        return;
      }

      this.suspendPdf();
      const wrap = PR.$('#readerWrap');
      if (wrap) wrap.scrollTop = 0;
      this.prepareAndStartDocument();
    }

    applyModeUI() {
      PR.$$('[data-vmode]').forEach((btn) => btn.setAttribute('aria-pressed', String(btn.dataset.vmode === this.mode)));
      const splitHost = PR.$('#readerSplit');
      if (splitHost) splitHost.className = 'mode-' + this.mode;
      if (this.split) this.split.hidden = this.mode !== 'side-by-side';
      if (this.only) this.only.hidden = this.mode !== 'translation-only';
      const progress = PR.$('#translationProgress');
      if (progress) progress.hidden = this.mode === 'off';
      this.updateProgress();
    }

    suspendPdf() {
      if (this.pdfSuspended || !this.app.state.pdfDoc) return;
      this.pdfScrollState = this.app.viewer.suspendCanvas();
      this.pdfSuspended = !!this.pdfScrollState;
    }

    async resumePdf() {
      if (!this.pdfSuspended) return;
      this.pdfSuspended = false;
      const state = this.pdfScrollState;
      this.pdfScrollState = null;
      await this.app.viewer.resumeCanvas(state);
    }

    onSettingsChanged() {
      const next = this.service.aiSignature();
      if (next === this.aiSignature) return;
      this.aiSignature = next;
      if (this.service.aiConfigured()) this.mockNoticeShown = false;
      if (this.mode === 'off' || !this.app.state.content) return;
      this.service.abort();
      this.prepareAndStartDocument();
    }

    clearViews() {
      if (this.originalBody) this.originalBody.innerHTML = '';
      if (this.translatedBody) this.translatedBody.innerHTML = '';
      if (this.onlyBody) this.onlyBody.innerHTML = '';
      if (PR.$('#translationProgress')) PR.$('#translationProgress').textContent = '';
      if (PR.$('#translationOnlyProgress')) PR.$('#translationOnlyProgress').textContent = '';
    }

    resetForDocument() {
      this.service.reset();
      this.mode = 'off';
      this.documentEntry = null;
      this.documentProgress = { done: 0, total: 0 };
      this.pdfSuspended = false;
      this.pdfScrollState = null;
      this.applyModeUI();
      this.clearViews();
      const container = PR.$('#pdfViewer');
      if (container) container.hidden = false;
    }

    maybeMockNotice() {
      if (this.service.aiConfigured() || this.mockNoticeShown) return;
      this.mockNoticeShown = true;
      PR.toast && PR.toast('当前未检测到可用 AI 接口，翻译为 Mock 演示。请在「设置 → AI 服务」填写 Base URL / Key 后保存。', 'info', 6000);
    }

    prepareAndStartDocument() {
      const content = this.app.state.content;
      if (!content) return;
      this.maybeMockNotice();
      this.documentEntry = this.service.prepareDocument(content);
      this.documentProgress = this.service.documentProgress;
      if (this.mode === 'side-by-side') this.renderSplit();
      if (this.mode === 'translation-only') this.renderTranslationOnly();
      this.updateProgress();
      this.service.startDocument(content).catch((err) => {
        console.warn('document translation start failed', err);
        PR.toast && PR.toast('整篇翻译启动失败：' + (err.message || err), 'error', 4000);
      });
    }

    onDocumentUpdate(payload) {
      if (!payload) return;
      this.documentEntry = payload.entry || this.documentEntry;
      this.documentProgress = payload.progress || this.documentProgress;
      if (this.mode === 'side-by-side') this.renderTranslatedColumn();
      else if (this.mode === 'translation-only') this.renderTranslationOnly();
      this.updateProgress();
    }

    originalItemHtml(item) {
      if (item.kind === 'heading') {
        const tag = 'h' + Math.max(1, Math.min(4, item.level));
        return '<' + tag + ' class="trans-side-block trans-original-heading">' + PR.esc(item.text) + '</' + tag + '>';
      }
      if (item.kind === 'visual') {
        return '<div class="trans-visual-placeholder">' + PR.esc(item.label) + '</div>';
      }
      const label = item.label ? '<span class="trans-side-label">' + PR.esc(item.label) + '</span>' : '';
      return '<p class="trans-side-block">' + label + PR.esc(item.text) + '</p>';
    }

    renderOriginalColumn() {
      if (!this.originalBody) return;
      const items = this.service.documentItems || [];
      if (!items.length) {
        this.originalBody.innerHTML = '<div class="empty">没有可对照的正文块。</div>';
        return;
      }
      this.originalBody.innerHTML = items.map((item) => this.originalItemHtml(item)).join('');
    }

    renderTranslatedColumn() {
      if (!this.translatedBody) return;
      const scrollTop = this.translatedBody.scrollTop;
      this.fillTranslated(this.translatedBody);
      this.translatedBody.scrollTop = scrollTop;
    }

    fillTranslated(body) {
      if (!body) return;
      body.innerHTML = '';
      const entry = this.documentEntry;
      if (!entry) {
        body.innerHTML = '<div class="empty">准备整篇翻译…</div>';
        return;
      }
      if (entry.status === 'done') {
        const source = document.createElement('div');
        source.className = 'ai-doc-source';
        source.textContent = entry.mock ? 'Mock 整篇译文（非真实 AI 输出）' : '整篇 AI 翻译';
        body.appendChild(source);
        const content = document.createElement('div');
        content.className = 'qa-md ai-document';
        body.appendChild(content);
        this.app.ai.renderMarkdownInto(content, entry.translated || '');
        return;
      }
      if (entry.status === 'error') {
        body.innerHTML = '<div class="trans-document-error">整篇翻译失败：'
          + PR.esc(entry.error || 'AI 接口未返回内容')
          + '<div style="margin-top:8px"><button class="btn btn-sm" type="button" data-document-retry>重试整篇翻译</button></div></div>';
        return;
      }
      body.innerHTML = '<div class="trans-document-pending"><span class="spin"></span> '
        + '整篇 AI 翻译中… ' + (this.documentProgress.total ? this.documentProgress.done + '/' + this.documentProgress.total + ' 段' : '')
        + '</div>';
    }

    renderSplit() {
      if (!this.originalBody || !this.translatedBody) return;
      const wrap = PR.$('#readerWrap');
      const top = wrap ? wrap.scrollTop : 0;
      const originalTop = this.originalBody.scrollTop;
      const translatedTop = this.translatedBody.scrollTop;
      this.renderOriginalColumn();
      this.fillTranslated(this.translatedBody);
      this.originalBody.scrollTop = originalTop;
      this.translatedBody.scrollTop = translatedTop;
      if (wrap) wrap.scrollTop = top;
    }

    renderTranslationOnly() {
      if (!this.onlyBody) return;
      const wrap = PR.$('#readerWrap');
      const top = wrap ? wrap.scrollTop : 0;
      this.fillTranslated(this.onlyBody);
      if (wrap) wrap.scrollTop = top;
    }

    progressText() {
      const entry = this.documentEntry;
      if (!entry) return '等待翻译…';
      if (entry.status === 'done') return '整篇译文已完成' + (entry.mock ? ' · Mock' : '');
      if (entry.status === 'error') return '整篇翻译失败';
      if (this.documentProgress.total) return '整篇翻译 ' + this.documentProgress.done + '/' + this.documentProgress.total + ' 段';
      return '整篇翻译中…';
    }

    updateProgress() {
      const text = this.progressText();
      const bar = PR.$('#translationProgress');
      if (bar) { bar.textContent = text; bar.hidden = this.mode === 'off'; }
      const only = PR.$('#translationOnlyProgress');
      if (only) only.textContent = text;
    }

    async retryDocument() {
      try {
        await this.service.retryDocument(this.app.state.content);
      } catch (err) {
        PR.toast && PR.toast('整篇重试失败：' + (err.message || err), 'warn', 3500);
      }
    }
  }

  PR.UI.TranslationView = TranslationView;
})();