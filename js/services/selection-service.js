/* ============================================================
 * Papereader · services/selection-service.js
 * 选区 → 合并矩形 → PDF 坐标 → 批注/书签/高亮。
 * 跨页选区按页拆分子 Range，共享 groupId；高亮层是 textLayer 的兄弟节点，
 * pointer-events:none，不干扰底层划词；缩放/旋转后用 PDF 坐标重算。
 * ============================================================ */
(function () {
  'use strict';

  class SelectionService {
    constructor(app) {
      this.app = app;
      this.guardUntil = 0;
      this.lastEventTarget = null;
      this.pointerDown = null;
      this.auditedPages = new Set();
      this.bind();
      PR.bus.on(PR.EVT.PAGE_RENDERED, ({ page }) => this.renderPageHighlights(page));
    }

    bind() {
      const uiSelector = '#selPopover, #modalOverlay, #returnBar, #pickBar, #topbar, #readerToolbar, #leftSidebar, #rightSidebar, .cite-pop, #floatingLayer, .cite-hot, .img-hot';
      document.addEventListener('pointerdown', (event) => {
        if (event.target.closest && event.target.closest(uiSelector)) { this.pointerDown = null; return; }
        const textLayer = event.target.closest && event.target.closest('.textLayer');
        this.pointerDown = textLayer ? { x: event.clientX, y: event.clientY, target: event.target } : null;
      });
      document.addEventListener('pointerup', (event) => {
        this.lastEventTarget = event.target;
        const down = this.pointerDown;
        this.pointerDown = null;
        // 点击 UI 控件时不要清空/重置选区
        if (event.target.closest && event.target.closest(uiSelector)) return;
        // 鼠标轻移/单击（<3px）不读取选区；避免“轻微移动就误选一整片”
        if (down) {
          const distance = Math.hypot(event.clientX - down.x, event.clientY - down.y);
          if (distance < 3) {
            if (PR.state.selection) this.clearSelection();
            return;
          }
        }
        this.capture();
      });
      document.addEventListener('keyup', (event) => {
        if (!event.shiftKey && !(event.ctrlKey && event.key === 'a')) return;
        setTimeout(() => this.capture(), 0);
      });
    }

    clearSelection() {
      PR.state.selection = null;
      PR.bus.emit(PR.EVT.SELECTION, null);
    }

    capture() {
      const sel = window.getSelection();
      if (!sel || !sel.rangeCount || sel.isCollapsed || !String(sel.toString()).trim()) {
        if (PR.state.selection) this.clearSelection();
        return;
      }
      const range = sel.getRangeAt(0);
      const startEl = range.startContainer.nodeType === 1 ? range.startContainer : range.startContainer.parentElement;
      const endEl = range.endContainer.nodeType === 1 ? range.endContainer : range.endContainer.parentElement;
      if (!startEl || !endEl) return;
      if (!(startEl.closest('.textLayer') && endEl.closest('.textLayer'))) return;
      const startPageEl = startEl.closest('.page');
      const endPageEl = endEl.closest('.page');
      if (!startPageEl || !endPageEl) return;
      const startPage = +startPageEl.dataset.pageNumber;
      const endPage = +endPageEl.dataset.pageNumber;

      const pages = [];
      for (let n = startPage; n <= endPage; n++) {
        const pe = this.app.viewer.pageEls[n];
        if (!pe || !pe.textLayer.textContent) continue; // 未渲染页没有 TextLayer
        pages.push(pe);
      }
      if (!pages.length) return;

      const parts = {};
      const pageTexts = [];
      for (const pe of pages) {
        const subrange = this.pageSubRange(range, pe, startPage, endPage);
        if (!subrange) continue;
        const pageRect = pe.container.getBoundingClientRect();
        const fontSize = this.fontSizeForSubrange(subrange, pe);
        // 只使用 Range.getClientRects()，结合 start/end offset 精确到字符；
        // 绝不对 TextLayer 的整个 span 使用 boundingRect，避免巨型 span 导致大片误选。
        let rects = [...subrange.getClientRects()].filter((r) => r.width > 1 && r.height > 1);
        const local = [];
        for (const r of rects) {
          const cx = r.left + r.width / 2;
          const cy = r.top + r.height / 2;
          if (cx < pageRect.left || cx > pageRect.right || cy < pageRect.top || cy > pageRect.bottom) continue;
          local.push(PR.Coord.clientRectToLocal(r, pageRect));
        }
        const merged = PR.Coord.mergeRects(local, { fontSize });
        const sanitized = this.sanitizeRects(merged, pageRect.width, fontSize, pe.num);
        if (!sanitized.length) continue;
        this.auditGiantSpans(pe, fontSize);
        parts[pe.num] = sanitized.map((r) => PR.Coord.localRectToPdf(r, pe.viewport));
        // 跨页时 sel.toString() 会把页标签/Overlay 文本也带进来；逐页子 Range 取文字更干净
        const pageText = String(subrange.toString()).replace(/\s+/g, ' ').trim();
        if (pageText) pageTexts.push(pageText);
      }
      const pageNums = Object.keys(parts).map(Number).sort((a, b) => a - b);
      if (!pageNums.length) return;

      const text = (pageTexts.join(' ') || String(sel.toString())).replace(/\s+/g, ' ').trim();
      const firstPage = this.app.viewer.pageEls[pageNums[0]];
      const firstPdf = parts[pageNums[0]];
      const bboxes = firstPdf.map((r) => PR.Coord.pdfRectToBbox(r, firstPage.pageHeight));
      const x = Math.min(...bboxes.map((b) => b.x));
      const y = Math.min(...bboxes.map((b) => b.y));
      const x2 = Math.max(...bboxes.map((b) => b.x + b.w));
      const y2 = Math.max(...bboxes.map((b) => b.y + b.h));
      const anchorBlock = PR.Coord.nearestBlock(this.app.state.content ? this.app.state.content.doc.blocks : [], pageNums[0], { x, y, w: x2 - x, h: y2 - y }, PR.PARAGRAPH_TYPES);

      let anchorText = '';
      let prefix = '';
      let suffix = '';
      let charStart = null;
      if (anchorBlock) {
        anchorText = String(anchorBlock.text || '');
        const probe = text.slice(0, Math.min(40, text.length));
        const idx = anchorText.indexOf(probe);
        if (idx >= 0) {
          charStart = idx;
          prefix = anchorText.slice(Math.max(0, idx - 24), idx);
          suffix = anchorText.slice(idx + text.length, idx + text.length + 24);
        }
      }
      const lastRects = [...range.getClientRects()].filter((r) => r.width > 0 && r.height > 0);
      const selection = {
        groupId: PR.uid(),
        text,
        parts,
        startPage: pageNums[0],
        endPage: pageNums[pageNums.length - 1],
        anchor: {
          paragraphId: anchorBlock ? anchorBlock.id : null,
          page: pageNums[0],
          quote: text,
          prefix,
          suffix,
          charStart,
          contextHash: PR.hashText(prefix + '|' + text + '|' + suffix)
        },
        lastRect: lastRects[lastRects.length - 1] || null
      };

      // 引用校准拾取模式：把这次选区作为某个 marker 的几何锚点
      if (PR.state.citationPick) {
        this.app.citations.applyManualPick(selection, PR.state.citationPick);
        PR.state.selection = null;
        PR.bus.emit(PR.EVT.SELECTION, null);
        return;
      }

      PR.state.selection = selection;
      this.guardUntil = Date.now() + 380;
      PR.bus.emit(PR.EVT.SELECTION, selection);
    }

    fontSizeForSubrange(subrange, pageEl) {
      let el = subrange.startContainer;
      if (el && el.nodeType === 3) el = el.parentElement;
      const span = el && el.closest ? el.closest('.textLayer span') : null;
      const size = span ? parseFloat(getComputedStyle(span).fontSize) : 0;
      return PR.clamp(size || 10, 5, 48);
    }

    // 超半页宽的矩形：先裁到页面边界，再按中线拆成两个块；同时记录诊断。
    // 不丢弃文字，只消除单块巨型矩形造成的“大片误选”观感。
    sanitizeRects(rects, pageWidth, fontSize, pageNum) {
      const out = [];
      for (const rect of rects) {
        const left = Math.max(0, rect.left);
        const right = Math.min(pageWidth, rect.left + rect.width);
        const width = right - left;
        if (width < 2 || rect.height < 2) continue;
        if (width <= pageWidth * 0.5) {
          out.push({ left, top: rect.top, width, height: rect.height });
          continue;
        }
        PR.diag('[selection:giant-rect]', {
          page: pageNum,
          width: Math.round(width),
          pageWidth: Math.round(pageWidth),
          fontSize,
          height: Math.round(rect.height)
        });
        const mid = pageWidth / 2;
        if (left < mid) out.push({ left, top: rect.top, width: Math.max(0, mid - left), height: rect.height });
        if (right > mid) out.push({ left: mid, top: rect.top, width: Math.max(0, right - mid), height: rect.height });
      }
      return out.filter((r) => r.width >= 2 && r.height >= 2);
    }

    auditGiantSpans(pageEl, fontSize) {
      if (this.auditedPages.has(pageEl.num)) return;
      this.auditedPages.add(pageEl.num);
      const pageWidth = pageEl.container.getBoundingClientRect().width;
      const giants = [...pageEl.textLayer.querySelectorAll('span')].filter((span) => {
        const r = span.getBoundingClientRect();
        return r.width > pageWidth * 0.7 || r.height > Math.max(40, fontSize * 3.2);
      });
      if (giants.length && PR.DEBUG_CITATIONS) {
        PR.diag('[selection:giant-span]', {
          page: pageEl.num,
          count: giants.length,
          examples: giants.slice(0, 3).map((s) => ({ text: s.textContent.slice(0, 30), w: Math.round(s.getBoundingClientRect().width), h: Math.round(s.getBoundingClientRect().height) }))
        });
      }
    }

    // 跨页拆分：为每一页构造子 Range（起页保留原起点，止页保留原终点，中间页整页文字层）
    pageSubRange(fullRange, pageEl, startPage, endPage) {
      if (startPage === endPage) return fullRange.cloneRange();
      const sub = document.createRange();
      if (pageEl.num === startPage) {
        const last = this.lastTextNode(pageEl.textLayer);
        if (!last) return null;
        try {
          sub.setStart(fullRange.startContainer, fullRange.startOffset);
          sub.setEnd(last.node, last.length);
        } catch (_) { return null; }
      } else if (pageEl.num === endPage) {
        const first = this.firstTextNode(pageEl.textLayer);
        if (!first) return null;
        try {
          sub.setStart(first.node, 0);
          sub.setEnd(fullRange.endContainer, fullRange.endOffset);
        } catch (_) { return null; }
      } else {
        const first = this.firstTextNode(pageEl.textLayer);
        const last = this.lastTextNode(pageEl.textLayer);
        if (!first || !last) return null;
        sub.setStart(first.node, 0);
        sub.setEnd(last.node, last.length);
      }
      return sub;
    }

    firstTextNode(root) {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      let node;
      while ((node = walker.nextNode())) if (node.nodeValue && node.nodeValue.trim()) return { node, length: node.nodeValue.length };
      return null;
    }

    lastTextNode(root) {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      let node;
      let found = null;
      while ((node = walker.nextNode())) if (node.nodeValue && node.nodeValue.trim()) found = { node, length: node.nodeValue.length };
      return found;
    }

    saveAnnotation(note, tags, color) {
      const selection = PR.state.selection;
      if (!selection || !this.app.state.currentId) return null;
      const annotation = {
        id: PR.uid(),
        kind: 'annotation',
        groupId: selection.groupId,
        paperId: this.app.state.currentId,
        text: selection.text,
        note: String(note || '').trim(),
        tags: String(tags || '').split(/[,，]/).map((t) => t.trim()).filter(Boolean),
        color: color || PR.state.highlightColor,
        parts: selection.parts,
        anchor: selection.anchor,
        startPage: selection.startPage,
        endPage: selection.endPage,
        createdAt: Date.now()
      };
      const list = PR.Store.annotations(this.app.state.currentId);
      list.unshift(annotation);
      PR.Store.saveAnnotations(this.app.state.currentId, list);
      this.afterCreate(annotation);
      return annotation;
    }

    saveBookmark(tag, color) {
      const selection = PR.state.selection;
      if (!selection || !this.app.state.currentId) return null;
      const bookmark = {
        id: PR.uid(),
        kind: 'bookmark',
        groupId: selection.groupId,
        paperId: this.app.state.currentId,
        text: selection.text,
        tag: String(tag || '书签').trim() || '书签',
        note: '',
        tags: [],
        color: color || PR.state.highlightColor,
        parts: selection.parts,
        anchor: selection.anchor,
        startPage: selection.startPage,
        endPage: selection.endPage,
        createdAt: Date.now()
      };
      const list = PR.Store.bookmarks(this.app.state.currentId);
      list.unshift(bookmark);
      PR.Store.saveBookmarks(this.app.state.currentId, list);
      this.afterCreate(bookmark);
      return bookmark;
    }

    afterCreate(mark) {
      window.getSelection && window.getSelection().removeAllRanges();
      PR.state.selection = null;
      PR.bus.emit(PR.EVT.SELECTION, null);
      this.renderAllHighlights();
      PR.bus.emit(PR.EVT.ANNOTATIONS, { mark });
    }

    renderPageHighlights(pageNum) {
      pageNum = +pageNum;
      const pe = this.app.viewer.pageEls[pageNum];
      if (!pe) return;
      pe.hlLayer.innerHTML = '';
      if (!this.app.state.currentId) return;
      const marks = [
        ...PR.Store.annotations(this.app.state.currentId),
        ...PR.Store.bookmarks(this.app.state.currentId)
      ];
      for (const mark of marks) {
        const pdfRects = mark.parts && mark.parts[pageNum];
        if (!pdfRects || !pdfRects.length) continue;
        const local = pdfRects.map((rect) => PR.Coord.pdfRectToViewport(rect, pe.viewport));
        const merged = PR.Coord.mergeRects(local);
        for (const rect of merged) {
          const el = document.createElement('div');
          el.className = 'hl-rect';
          el.dataset.mark = mark.id;
          el.dataset.kind = mark.kind;
          el.style.left = rect.left + 'px';
          el.style.top = rect.top + 'px';
          el.style.width = rect.width + 'px';
          el.style.height = rect.height + 'px';
          el.style.background = 'var(--' + (mark.color || 'hl-1') + ')';
          el.title = mark.kind === 'bookmark'
            ? '书签：' + mark.tag + (mark.note ? ' · ' + mark.note : '')
            : (mark.note || '批注') + (mark.tags && mark.tags.length ? ' · #' + mark.tags.join(' #') : '');
          pe.hlLayer.appendChild(el);
        }
      }
    }

    renderAllHighlights() {
      for (const n of Object.keys(this.app.viewer.pageEls)) {
        if (this.app.viewer.pageEls[n].rendered) this.renderPageHighlights(+n);
      }
    }

    flashMark(id) {
      const els = document.querySelectorAll('.hl-rect[data-mark="' + CSS.escape(id) + '"]');
      if (!els.length) return;
      els.forEach((el) => {
        el.classList.add('flash');
        setTimeout(() => el.classList.remove('flash'), 1400);
      });
    }

    async jumpToMark(mark) {
      if (!mark || !this.app.state.currentId) return;
      window.getSelection && window.getSelection().removeAllRanges();
      PR.state.selection = null;
      PR.bus.emit(PR.EVT.SELECTION, null);
      const page = mark.startPage || 1;
      const pdfRects = mark.parts && mark.parts[page];
      if (pdfRects && pdfRects.length) {
        await this.app.viewer.goToPdfRects(page, pdfRects);
      } else {
        const block = this.app.state.content && this.app.state.content.doc.blocks.find((b) => b.id === (mark.anchor && mark.anchor.paragraphId));
        await this.app.viewer.goToRegion(block ? block.page : page, block ? block.bbox : null);
      }
      setTimeout(() => this.flashMark(mark.id), 450);
      this.app.ui.closeDrawers && this.app.ui.closeDrawers();
    }
  }

  PR.SelectionService = SelectionService;
})();
