/* ============================================================
 * Papereader · ui/toc-panel.js
 * 左侧目录树：可折叠、层级缩进、点击平滑定位 + 黄色区域闪烁、
 * 滚动时 ScrollSpy 同步当前章节。
 * ============================================================ */
(function () {
  'use strict';

  PR.UI = PR.UI || {};

  class TocPanel {
    constructor(app) {
      this.app = app;
      this.collapsed = new Set();
      this.activeId = null;
      this.scrollBound = false;
      this.bind();
    }

    bind() {
      PR.$('#tocAddBtn').addEventListener('click', () => this.addFromSelection());
      PR.bus.on(PR.EVT.SELECTION, () => this.updateAddState());
      PR.$('#tocList').addEventListener('click', (event) => {
        const edit = event.target.closest('[data-toc-edit]');
        if (edit) { this.editManual(edit.dataset.tocEdit); return; }
        const remove = event.target.closest('[data-toc-del]');
        if (remove) { this.removeManual(remove.dataset.tocDel); return; }
        const toggle = event.target.closest('[data-toc-toggle]');
        if (toggle) {
          const id = toggle.dataset.tocToggle;
          if (this.collapsed.has(id)) this.collapsed.delete(id);
          else this.collapsed.add(id);
          this.render();
          return;
        }
        const link = event.target.closest('[data-toc-id]');
        if (link) this.jump(link.dataset.tocId);
      });
      PR.$('#tocList').addEventListener('keydown', (event) => {
        const link = event.target.closest('[data-toc-id]');
        if (!link) return;
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          this.jump(link.dataset.tocId);
        }
      });
      if (!this.scrollBound) {
        this.scrollBound = true;
        const wrap = PR.$('#readerWrap');
        wrap.addEventListener('scroll', PR.debounce(() => this.updateActiveFromViewport(), 110));
        window.addEventListener('resize', PR.debounce(() => this.updateActiveFromViewport(), 200));
      }
      PR.bus.on(PR.EVT.PAGE_RENDERED, () => this.updateActiveFromViewport());
      PR.bus.on(PR.EVT.DOCUMENT_CHANGED, () => this.render());
    }

    render() {
      const content = PR.state.content;
      const list = PR.$('#tocList');
      const empty = PR.$('#tocEmpty');
      const addBtn = PR.$('#tocAddBtn');
      const manualCount = content && content.doc && Array.isArray(content.doc.tocManual) ? content.doc.tocManual.length : 0;
      if (addBtn) addBtn.disabled = !content;
      PR.$('#tocManualCount').textContent = manualCount ? '手动 ' + manualCount + ' 项' : '';
      this.updateAddState();
      if (!content || !this.app.toc || !this.app.toc.tree.length) {
        list.innerHTML = '';
        if (empty) {
          empty.style.display = 'block';
          empty.textContent = content
            ? '自动识别未找到目录。请先在 PDF 中选中标题文字，再点「＋ 添加选中」；手动目录可编辑、删除。'
            : '打开文献后，这里显示自动目录；也可选中正文后手动添加目录节点。';
        }
        return;
      }
      if (empty) empty.style.display = 'none';
      list.innerHTML = this.renderTree(this.app.toc.tree, 0);
      this.applyActive();
    }

    updateAddState() {
      const btn = PR.$('#tocAddBtn');
      if (!btn) return;
      const hasSelection = !!(PR.state.selection && PR.state.selection.text);
      btn.classList.toggle('btn-primary', hasSelection);
      btn.title = hasSelection ? '将当前 PDF 选区设为手动目录节点' : '先在 PDF 中选中标题文字，再点击此按钮';
    }

    renderTree(nodes, depth) {
      return '<ul class="toc-tree">' + nodes.map((node) => {
        const hasChildren = node.children && node.children.length;
        const collapsed = this.collapsed.has(node.id);
        const toggle = hasChildren
          ? '<button class="toc-toggle" data-toc-toggle="' + node.id + '" aria-label="展开或折叠 ' + PR.esc(node.text) + '" aria-expanded="' + String(!collapsed) + '">' + (collapsed ? '▸' : '▾') + '</button>'
          : '<span class="toc-dot" aria-hidden="true"></span>';
        const manualActions = node.manual
          ? '<span class="toc-manual-actions"><button type="button" data-toc-edit="' + node.id + '" title="编辑手动目录项" aria-label="编辑手动目录项">✎</button><button type="button" data-toc-del="' + node.id + '" title="删除手动目录项" aria-label="删除手动目录项">✕</button></span>'
          : '';
        return '<li class="toc-node toc-level-' + node.level + (node.manual ? ' toc-manual' : '') + '">'
          + '<div class="toc-row">' + toggle
          + '<button class="toc-link" data-toc-id="' + node.id + '" style="padding-left:' + (depth * 4) + 'px" title="' + PR.esc(node.text) + '">'
          + '<span class="toc-text">' + PR.esc(node.text) + '</span><span class="toc-page">p.' + node.page + '</span></button>'
          + manualActions
          + '</div>'
          + (hasChildren && !collapsed ? '<div class="toc-children">' + this.renderTree(node.children, depth + 1) + '</div>' : '')
          + '</li>';
      }).join('') + '</ul>';
    }

    selectionBBox(sel) {
      if (!sel) return null;
      const page = sel.startPage || (sel.anchor && sel.anchor.page) || 1;
      const pe = this.app.viewer.pageEls[page];
      const rects = sel.parts && sel.parts[page];
      if (pe && rects && rects.length) {
        const boxes = rects.map((r) => PR.Coord.pdfRectToBbox(r, pe.pageHeight));
        const x = Math.min(...boxes.map((b) => b.x));
        const y = Math.min(...boxes.map((b) => b.y));
        const x2 = Math.max(...boxes.map((b) => b.x + b.w));
        const y2 = Math.max(...boxes.map((b) => b.y + b.h));
        return { page, bbox: { x, y, w: x2 - x, h: y2 - y } };
      }
      const block = PR.state.content && PR.state.content.doc.blocks.find((b) => b.id === (sel.anchor && sel.anchor.paragraphId));
      if (block) return { page: block.page, bbox: Object.assign({}, block.bbox) };
      return null;
    }

    async addFromSelection() {
      const content = PR.state.content;
      if (!content || !content.doc) { PR.toast('请先打开文献', 'warn'); return; }
      const sel = PR.state.selection;
      if (!sel || !sel.text) { PR.toast('请先在 PDF 正文中选中标题文字，再点「添加选中」', 'warn'); return; }
      const pos = this.selectionBBox(sel);
      if (!pos || !pos.bbox) { PR.toast('选区缺少坐标，请重新划选标题', 'warn'); return; }
      const text = String(sel.text).replace(/\s+/g, ' ').trim().slice(0, 120);
      if (!text) { PR.toast('选区文本为空', 'warn'); return; }
      const doc = content.doc;
      doc.tocManual = Array.isArray(doc.tocManual) ? doc.tocManual : [];
      const dup = doc.tocManual.some((n) => n.page === pos.page && String(n.text).toLowerCase() === text.toLowerCase())
        || this.app.toc.flat.some((n) => n.page === pos.page && n.text.toLowerCase() === text.toLowerCase());
      if (dup) { PR.toast('该位置已有相同目录项', 'info'); return; }
      doc.tocManual.push({
        id: PR.uid(),
        text,
        page: pos.page,
        bbox: pos.bbox,
        blockId: (sel.anchor && sel.anchor.paragraphId) || null,
        level: 1,
        createdAt: Date.now()
      });
      await this.app.persistContent();
      this.app.toc.build(doc);
      this.render();
      PR.toast('已添加手动目录项：' + text, 'success');
    }

    async editManual(nodeId) {
      const node = this.app.toc && this.app.toc.node(nodeId);
      const content = PR.state.content;
      if (!node || !node.manual || !content || !content.doc) return;
      const entryId = nodeId.replace(/^toc-manual-/, '');
      const entry = (content.doc.tocManual || []).find((n) => n.id === entryId);
      if (!entry) return;
      const next = window.prompt('编辑手动目录标题', entry.text);
      if (next == null) return;
      const text = String(next).replace(/\s+/g, ' ').trim().slice(0, 120);
      if (!text) { PR.toast('目录标题不能为空', 'warn'); return; }
      entry.text = text;
      await this.app.persistContent();
      this.app.toc.build(content.doc);
      this.render();
      PR.toast('已更新手动目录项', 'success');
    }

    async removeManual(nodeId) {
      const content = PR.state.content;
      if (!content || !content.doc) return;
      const entryId = nodeId.replace(/^toc-manual-/, '');
      const list = Array.isArray(content.doc.tocManual) ? content.doc.tocManual : [];
      const index = list.findIndex((n) => n.id === entryId);
      if (index < 0) return;
      const [removed] = list.splice(index, 1);
      await this.app.persistContent();
      this.app.toc.build(content.doc);
      this.render();
      PR.toastUndo('已删除手动目录项', () => {
        const doc = PR.state.content && PR.state.content.doc;
        if (!doc) return;
        doc.tocManual = Array.isArray(doc.tocManual) ? doc.tocManual : [];
        doc.tocManual.splice(index, 0, removed);
        this.app.persistContent();
        this.app.toc.build(doc);
        this.render();
      });
    }

    async jump(id) {
      const node = this.app.toc && this.app.toc.node(id);
      if (!node) return;
      // Outline 的 Fit/XYZ 目标常指向页顶（页眉）；先用 TextLayer 文本流
      // 在目标页找到标题真实位置，再滚动与闪烁，避免高亮落在页眉。
      const resolved = await this.app.viewer.goToRegion(node.page, node.bbox, null, {
        text: node.targetText || node.text,
        // 图表型目录的 bbox 已来自图注/图表区域，直接按 bbox 跳转；
        // 普通 Outline 才用 TextLayer 文本修正页顶目标。
        preferText: !node.graphics
      });
      const bbox = resolved && resolved.bbox ? resolved.bbox : node.bbox;
      if (resolved && resolved.pdfRects && resolved.pdfRects.length) {
        await this.app.overlay.flashPdfRects(node.page, resolved.pdfRects, 'toc');
      } else if (bbox) {
        await this.app.overlay.flashRegion(node.page, bbox, 'toc');
      }
      if (bbox) node.targetBbox = bbox;
      this.activeId = node.id;
      this.applyActive();
      this.app.ui.closeDrawers();
      PR.toast('已定位到：' + node.text, 'info', 1800);
    }

    updateActiveFromViewport() {
      const content = PR.state.content;
      if (!content || !this.app.toc || !this.app.toc.flat.length) return;
      const wrap = PR.$('#readerWrap');
      const wrapRect = wrap.getBoundingClientRect();
      const centerY = wrapRect.top + Math.max(60, wrap.clientHeight) * 0.38;
      let candidate = this.app.toc.flat[0];
      for (const node of this.app.toc.flat) {
        const pe = this.app.viewer.pageEls[node.page];
        if (!pe) continue;
        const local = PR.Coord.bboxToViewport(node.targetBbox || node.bbox, pe.viewport, pe.pageHeight);
        const screenTop = pe.container.getBoundingClientRect().top + local.top;
        if (screenTop <= centerY + 36) candidate = node;
        else if (screenTop > centerY + 36 && candidate.page === node.page) break;
      }
      if (candidate && candidate.id !== this.activeId) {
        let expanded = false;
        for (const parent of this.app.toc.ancestors(candidate)) {
          if (this.collapsed.delete(parent.id)) expanded = true;
        }
        this.activeId = candidate.id;
        if (expanded) this.render();
        else this.applyActive();
      }
    }

    applyActive() {
      const list = PR.$('#tocList');
      if (!list) return;
      list.querySelectorAll('.toc-link.active').forEach((el) => el.classList.remove('active'));
      if (!this.activeId) return;
      const active = list.querySelector('.toc-link[data-toc-id="' + CSS.escape(this.activeId) + '"]');
      if (active) {
        active.classList.add('active');
        const panel = PR.$('#ltp-toc');
        if (panel && !panel.hidden) active.scrollIntoView({ block: 'nearest' });
      }
    }
  }

  PR.UI.TocPanel = TocPanel;
})();
