/* ============================================================
 * Papereader · ui/ai-translation-widget.js
 * 选中文本 AI 翻译：独立可拖拽悬浮窗，流式追加译文。
 * 不进入 PDF 文本层，不修改原文；结果明确标注 AI 生成。
 * ============================================================ */
(function () {
  'use strict';

  PR.UI = PR.UI || {};

  class AiTranslationWidget {
    constructor(app) {
      this.app = app;
      this.widget = null;
      this.selection = null;
      this.last = null;
      this.token = 0;
      this.controller = null;
    }

    ensure() {
      if (this.widget) return this.widget;
      this.widget = new PR.UI.DraggableWidget({
        id: 'ai-translation-widget',
        title: 'AI 语境翻译',
        badge: PR.AI_BADGE,
        badgeClass: 'badge-ai',
        width: 520,
        height: 460,
        position: 'right',
        initiallyHidden: true,
        onClose: () => { this.cancel(); }
      });
      this.widget.setBody(
        '<div class="ai-tr-wrap">'
        + '<div class="ai-tr-meta" id="aiTrMeta"></div>'
        + '<section class="ai-tr-section"><h3>原文</h3><div class="ai-tr-original" id="aiTrOriginal"></div></section>'
        + '<section class="ai-tr-section"><h3>语境解释与翻译</h3><div class="qa-md ai-tr-result" id="aiTrResult"></div>'
        + '<div class="ai-tr-status" id="aiTrStatus"></div></section>'
        + '<div class="ai-tr-actions"><button class="btn btn-sm" type="button" id="aiTrCopy">复制译文</button>'
        + '<button class="btn btn-sm" type="button" id="aiTrVocab">加入词库</button></div>'
        + '</div>'
      );
      const body = this.widget.body;
      body.querySelector('#aiTrCopy').addEventListener('click', () => {
        if (this.last && this.last.text) PR.copyText(this.last.text);
      });
      body.querySelector('#aiTrVocab').addEventListener('click', () => this.addVocabulary());
      return this.widget;
    }

    contextOf(selection) {
      return this.app.ai.rangeContext(selection);
    }

    async open(selection) {
      if (!selection || !selection.text) {
        PR.toast && PR.toast('请先选中要翻译的文本', 'warn');
        return;
      }
      const widget = this.ensure();
      const body = widget.body;
      if (this.controller) {
        this.controller.abort();
        this.controller = null;
      }
      const token = ++this.token;
      this.selection = selection;
      this.last = null;
      body.querySelector('#aiTrOriginal').textContent = selection.text;
      const meta = body.querySelector('#aiTrMeta');
      meta.textContent = '第 ' + selection.startPage
        + (selection.endPage !== selection.startPage ? '–' + selection.endPage : '') + ' 页'
        + (selection.anchor && selection.anchor.paragraphId ? ' · 段落 ' + selection.anchor.paragraphId : '');
      widget.open();

      const cached = this.app.translation.lookupDocumentTranslation(selection);
      widget.setTitle(cached ? '整篇译文片段' : 'AI 语境翻译');
      if (cached) {
        this.last = cached;
        meta.textContent += ' · 命中整篇译文';
        body.querySelector('#aiTrResult').textContent = '';
        this.app.ai.renderMarkdownInto(body.querySelector('#aiTrResult'), cached.text);
        body.querySelector('#aiTrStatus').textContent = cached.engine
          + '（' + cached.scope + '）· 未新增 AI 请求 · 请核对原文';
        return;
      }

      meta.textContent += ' · 上下文：选区前后各 50 字符';
      body.querySelector('#aiTrResult').textContent = '结合上下文解释中…';
      body.querySelector('#aiTrStatus').textContent = '正在连接 AI 服务；未配置接口时使用 Mock 演示。';
      const controller = new AbortController();
      this.controller = controller;
      let lastRender = 0;
      let result;
      try {
        result = await this.app.ai.explainTermInContext(
          selection.text,
          this.contextOf(selection),
          (delta, full) => {
            if (token !== this.token) return;
            // 流式阶段只显示接收进度，避免未闭合的 ** / 表格 / $ 公式标记裸露。
            const now = Date.now();
            if (now - lastRender < 90) return;
            lastRender = now;
            body.querySelector('#aiTrStatus').textContent = '流式接收中… 已接收 ' + String(full || '').length + ' 字符';
          },
          { quiet: false, signal: controller.signal }
        );
      } finally {
        if (this.controller === controller) this.controller = null;
      }
      if (token !== this.token) return;
      this.last = result;
      this.app.ai.renderMarkdownInto(body.querySelector('#aiTrResult'), result.text);
      body.querySelector('#aiTrStatus').textContent = result.engine + (result.mock ? ' · 非真实 AI 输出' : ' · 请核对原文');
    }

    addVocabulary() {
      if (!this.selection || !this.last) {
        PR.toast && PR.toast('译文中尚未完成', 'warn');
        return;
      }
      this.app.ui.vocabPanel.addEntry(
        this.selection.text,
        this.last.text,
        this.contextOf(this.selection),
        this.selection.anchor,
        {
          parts: this.selection.parts,
          startPage: this.selection.startPage,
          endPage: this.selection.endPage,
          groupId: this.selection.groupId
        }
      );
      PR.toast && PR.toast('已加入词库', 'success');
    }

    cancel() {
      this.token++;
      if (this.controller) {
        this.controller.abort();
        this.controller = null;
      }
    }

    close() {
      this.cancel();
      if (this.widget) this.widget.hide();
    }
  }

  PR.UI.AiTranslationWidget = AiTranslationWidget;
})();
