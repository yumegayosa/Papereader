/* ============================================================
 * Papereader · ui/toolbar.js
 * 阅读工具栏、页面进度、主题、聚焦/原始块/重复文献、快捷键。
 * 另含返回引用条 / 人工校准拾取条两个浮动 UI。
 * ============================================================ */
(function () {
  'use strict';

  PR.UI = PR.UI || {};

  class Toolbar {
    constructor(app) {
      this.app = app;
      this.progressSaveTimer = null;
      this.bind();
      this.bindBus();
      this.applyTheme();
      this.updateZoom();
    }

    bind() {
      PR.$('#zoomOutBtn').addEventListener('click', () => this.zoom(-0.15));
      PR.$('#zoomInBtn').addEventListener('click', () => this.zoom(0.15));
      PR.$('#zoomFitBtn').addEventListener('click', () => this.fit());
      PR.$('#rotateBtn').addEventListener('click', () => this.rotate());
      PR.$('#themeBtn').addEventListener('click', () => this.toggleTheme());
      PR.$('#focusBtn').addEventListener('click', () => this.toggleFocus());
      PR.$('#rawBlocksBtn').addEventListener('click', () => this.toggleRawBlocks());
      PR.$('#dupRefBtn').addEventListener('click', () => this.toggleDupRefs());
      PR.$('#snapshotBtn').addEventListener('click', () => {
        this.app.snapshotService.captureViewport();
      });
      PR.$('#snapshotSelectBtn').addEventListener('click', () => {
        this.app.snapshotService.startSelection();
      });
      PR.$('#pdfPageNum').addEventListener('change', () => {
        const n = +PR.$('#pdfPageNum').value;
        if (n >= 1) this.app.viewer.goToRegion(n, null);
      });
      PR.$('#pdfPageNum').addEventListener('keydown', (event) => {
        if (event.key === 'Enter') {
          event.preventDefault();
          const n = +PR.$('#pdfPageNum').value;
          if (n >= 1) this.app.viewer.goToRegion(n, null);
        }
      });
      document.addEventListener('keydown', (event) => {
        const tag = (event.target.tagName || '').toLowerCase();
        if (['input', 'textarea', 'select'].includes(tag) || event.ctrlKey || event.metaKey || event.altKey) return;
        if (event.key === '+' || event.key === '=') { event.preventDefault(); this.zoom(0.15); }
        else if (event.key === '-') { event.preventDefault(); this.zoom(-0.15); }
        else if (event.key === '0') { event.preventDefault(); this.fit(); }
        else if (event.key === 'f' || event.key === 'F') { event.preventDefault(); this.toggleFocus(); }
        else if ((event.key === 'd' || event.key === 'D') && PR.debugUI) { event.preventDefault(); this.app.ui.debugView.openLayout(); }
        else if (event.key === 'Escape') {
          this.app.ui.selectionPopover.hide();
          this.app.ui.citationPopover.close();
        }
      });
    }

    bindBus() {
      PR.bus.on(PR.EVT.READY, ({ numPages }) => {
        PR.$('#pdfPageCount').textContent = '/ ' + numPages;
        PR.$('#pdfPageNum').max = numPages;
        this.updateZoom();
        this.updateLayoutBadge();
      });
      PR.bus.on(PR.EVT.PAGE_CHANGE, ({ page }) => {
        const input = PR.$('#pdfPageNum');
        if (document.activeElement !== input) input.value = page;
      });
      PR.bus.on(PR.EVT.PROGRESS, ({ pct }) => this.updateProgress(pct));
      PR.bus.on(PR.EVT.PAGE_RENDERED, () => this.updateLayoutBadge());
      PR.bus.on(PR.EVT.DOCUMENT_CHANGED, () => this.updateLayoutBadge());
    }

    applyTheme() {
      PR.applyTheme();
    }

    toggleTheme() {
      PR.settings.theme = PR.settings.theme === 'dark' ? 'light' : 'dark';
      PR.saveSettings();
      PR.applyTheme();
      PR.toast(PR.settings.theme === 'dark' ? '已切换到暗色模式' : '已切换到亮色模式', 'info', 1400);
    }

    async zoom(delta) {
      if (!PR.state.pdfDoc) { PR.toast('请先打开文献', 'warn'); return; }
      await this.app.viewer.setScale(this.app.viewer.currentScale + delta);
      this.updateZoom();
    }

    async fit() {
      if (!PR.state.pdfDoc) { PR.toast('请先打开文献', 'warn'); return; }
      await this.app.viewer.fitWidth();
      this.updateZoom();
    }

    async rotate() {
      if (!PR.state.pdfDoc) { PR.toast('请先打开文献', 'warn'); return; }
      await this.app.viewer.rotate();
      this.updateZoom();
      PR.toast('页面已旋转', 'info', 1600);
    }

    updateZoom() {
      const scale = this.app.viewer.currentScale || PR.state.scale || 1;
      PR.$('#zoomVal').textContent = Math.round(scale * 100) + '%';
    }

    updateProgress(pct) {
      const value = PR.clamp(Math.round(pct), 0, 100);
      PR.$('#progressBar').style.width = value + '%';
      PR.$('#progressText').textContent = value + '%';
      this.app.ui.infoPanel.updateProgress(value);
      if (!PR.state.currentId) return;
      PR.Store.updatePaper(PR.state.currentId, { progress: value });
    }

    updateLayoutBadge() {
      const content = PR.state.content;
      const badge = PR.$('#layoutBadge');
      if (!badge) return;
      if (!content) {
        badge.textContent = '';
        const dupBtn = PR.$('#dupRefBtn');
        if (dupBtn) dupBtn.hidden = true;
        return;
      }
      const layout = content.doc.layout || {};
      const source = String(content.source || '');
      if (PR.debugUI) {
        badge.textContent = (layout.blockCount || 0) + ' 块 · conf ' + (layout.avgConf || 0) + ' · ' + (source || '');
      } else if (/示例|sample/i.test(source)) {
        badge.textContent = '内置示例';
      } else if (/browser|浏览器/i.test(source)) {
        badge.textContent = '浏览器解析';
      } else if (/^parsed:|本地解析/i.test(source)) {
        badge.textContent = '本地解析';
      } else if (/文本|text/i.test(source)) {
        badge.textContent = '文本导入';
      } else {
        badge.textContent = '';
      }
      const dupBtn = PR.$('#dupRefBtn');
      if (dupBtn) dupBtn.hidden = !(PR.debugUI || (layout.refDuplicates || 0) > 0);
    }

    toggleFocus() {
      if (!PR.state.content) { PR.toast('请先打开文献', 'warn'); return; }
      PR.state.focusMode = !PR.state.focusMode;
      PR.$('#focusBtn').setAttribute('aria-pressed', String(PR.state.focusMode));
      this.app.overlay.renderAll();
      PR.toast(PR.state.focusMode ? '聚焦模式：页眉/页脚/浮动栏已淡化，原版式未重排' : '已退出聚焦模式', 'info', 2000);
    }

    toggleRawBlocks() {
      PR.settings.showAllBlocks = !PR.settings.showAllBlocks;
      PR.saveSettings();
      PR.$('#rawBlocksBtn').setAttribute('aria-pressed', String(PR.settings.showAllBlocks));
      if (PR.state.content) this.app.overlay.renderAll();
      PR.toast(PR.settings.showAllBlocks ? '显示全部原始识别块轮廓' : '隐藏原始块轮廓', 'info', 1600);
    }

    toggleDupRefs() {
      PR.state.showDupRefs = !PR.state.showDupRefs;
      PR.$('#dupRefBtn').setAttribute('aria-pressed', String(PR.state.showDupRefs));
      if (PR.state.content) this.app.overlay.renderAll();
      PR.toast(PR.state.showDupRefs ? '显示重复参考文献折叠遮罩' : '隐藏重复文献遮罩（PDF 原文仍保留）', 'info', 2000);
    }

    resetForDocument() {
      PR.$('#progressBar').style.width = '0%';
      PR.$('#progressText').textContent = '0%';
      this.updateZoom();
      this.updateLayoutBadge();
      PR.$('#focusBtn').setAttribute('aria-pressed', 'false');
      PR.$('#rawBlocksBtn').setAttribute('aria-pressed', String(!!PR.settings.showAllBlocks));
      PR.$('#dupRefBtn').setAttribute('aria-pressed', String(!!PR.state.showDupRefs));
    }
  }

  class ReturnBar {
    constructor(app) {
      this.app = app;
      this.el = PR.$('#returnBar');
      PR.$('#returnToCitationBtn').addEventListener('click', () => this.app.citations.backToCitation());
      PR.$('#returnCloseBtn').addEventListener('click', () => this.hide());
    }
    show(refNum, label) {
      PR.$('#returnBarText').textContent = label
        ? '已跳转到参考文献 · ' + label
        : '已跳转到参考文献 [' + refNum + ']';
      this.el.style.display = 'flex';
    }
    hide() { this.el.style.display = 'none'; }
  }

  class PickBar {
    constructor(app) {
      this.app = app;
      this.el = PR.$('#pickBar');
      PR.$('#pickCancelBtn').addEventListener('click', () => this.cancel());
      document.addEventListener('keydown', (event) => {
        if (event.key === 'Escape' && PR.state.citationPick) this.cancel();
      });
    }
    show(marker) {
      PR.$('#pickBarText').textContent = '在原文中划选「' + marker.text + '」的正确位置';
      this.el.style.display = 'flex';
    }
    hide() { this.el.style.display = 'none'; }
    cancel() {
      PR.state.citationPick = null;
      this.hide();
      if (PR.state.content) this.app.overlay.renderAll();
      PR.toast('已取消校准拾取', 'info');
    }
  }

  PR.UI.Toolbar = Toolbar;
  PR.UI.ReturnBar = ReturnBar;
  PR.UI.PickBar = PickBar;
})();
