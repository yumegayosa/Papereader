/* ============================================================
 * Papereader · services/snapshot-service.js
 * 页面快照：
 * - captureViewport()：截取当前 PDF 可视区域（不重排，直接消费 Canvas）
 * - startSelection()：在 readerWrap 上覆盖半透明框选层；拖拽时靠近边缘
 *   自动滚动（上下左右 50px），按 readerWrap 的 scrollLeft/Top 映射跨页长截图
 * - captureDocRect()：把文档内容坐标映射回各页 canvas 的 dpr 像素并拼合
 *
 * 注意：snapshot mask 是独立的页面选择层，不属于 Overlay；Overlay 根仍
 * pointer-events:none。截图过程中 intentional 阻止 PDF 划词，结束后恢复。
 * ============================================================ */
(function () {
  'use strict';

  const EDGE = 50;
  const STEP = 14;

  class SnapshotService {
    constructor(app) {
      this.app = app;
      this.session = null;
    }

    async captureViewport() {
      const wrap = PR.$('#readerWrap');
      if (!this.app.state.pdfDoc || !wrap) { PR.toast('请先打开 PDF', 'warn'); return; }
      const rect = this.visiblePageUnion();
      if (!rect || rect.width < 8 || rect.height < 8) { PR.toast('当前视口没有可截取的 PDF 内容', 'warn'); return; }
      PR.toast('正在合成当前视口快照…', 'info', 1200);
      const snap = await this.captureDocRect(rect, { kind: 'viewport' });
      if (snap) this.app.imageService.openSnapshot(snap);
    }

    visiblePageUnion() {
      const wrap = PR.$('#readerWrap');
      if (!wrap) return null;
      const wr = wrap.getBoundingClientRect();
      const view = { x: wrap.scrollLeft, y: wrap.scrollTop, w: wrap.clientWidth, h: wrap.clientHeight };
      let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
      for (const n of Object.keys(this.app.viewer.pageEls)) {
        const pageEl = this.app.viewer.pageEls[n];
        const r = pageEl.container.getBoundingClientRect();
        const pageRect = {
          x: r.left - wr.left + wrap.scrollLeft,
          y: r.top - wr.top + wrap.scrollTop,
          w: r.width,
          h: r.height
        };
        const x1 = Math.max(view.x, pageRect.x);
        const y1 = Math.max(view.y, pageRect.y);
        const x2 = Math.min(view.x + view.w, pageRect.x + pageRect.w);
        const y2 = Math.min(view.y + view.h, pageRect.y + pageRect.h);
        if (x2 - x1 > 1 && y2 - y1 > 1) {
          left = Math.min(left, x1);
          top = Math.min(top, y1);
          right = Math.max(right, x2);
          bottom = Math.max(bottom, y2);
        }
      }
      if (!isFinite(left)) return null;
      return { x: left, y: top, width: right - left, height: bottom - top };
    }

    docPointFromClient(clientX, clientY) {
      const wrap = PR.$('#readerWrap');
      const wr = wrap.getBoundingClientRect();
      return {
        x: wrap.scrollLeft + PR.clamp(clientX, wr.left, wr.right) - wr.left,
        y: wrap.scrollTop + PR.clamp(clientY, wr.top, wr.bottom) - wr.top
      };
    }

    startSelection() {
      if (!this.app.state.pdfDoc) { PR.toast('请先打开 PDF', 'warn'); return; }
      if (this.session) return;
      if (this.app.ui.imageLightbox) this.app.ui.imageLightbox.close();
      const wrap = PR.$('#readerWrap');
      const wr = wrap.getBoundingClientRect();
      if (wr.width < 20 || wr.height < 20) { PR.toast('阅读区不可见，无法框选', 'warn'); return; }
      if (this.app.ui.selectionPopover) this.app.ui.selectionPopover.hide();
      if (this.app.ui.citationPopover) this.app.ui.citationPopover.close();

      const mask = document.createElement('div');
      mask.className = 'snap-mask';
      mask.style.left = wr.left + 'px';
      mask.style.top = wr.top + 'px';
      mask.style.width = wr.width + 'px';
      mask.style.height = wr.height + 'px';
      mask.innerHTML = '<div class="snap-hint">拖拽框选截图；靠近上下左右边缘自动滚动；<button type="button" data-snap-cancel>取消</button></div>'
        + '<div class="snap-box" hidden></div>';
      document.body.appendChild(mask);
      document.body.classList.add('snapshot-selecting');

      const session = {
        mask,
        box: mask.querySelector('.snap-box'),
        wrap,
        originalScrollBehavior: wrap.style.scrollBehavior,
        start: null,
        current: null,
        lastClient: null,
        active: false,
        timer: null,
        onMove: null,
        onUp: null,
        onCancel: null,
        onResize: null
      };
      this.session = session;
      // 逐帧自动滚动必须即时生效，不能被 #readerWrap 的 smooth 滚动延迟。
      wrap.style.scrollBehavior = 'auto';

      session.onMove = (event) => this.onSelectionMove(event);
      session.onUp = (event) => this.finishSelection(event);
      session.onCancel = (event) => { if (event.key === 'Escape') this.cancelSelection(); };
      session.onResize = () => this.updateMaskRect();
      document.addEventListener('pointermove', session.onMove);
      document.addEventListener('pointerup', session.onUp);
      document.addEventListener('pointercancel', session.onUp);
      document.addEventListener('keydown', session.onCancel);
      window.addEventListener('resize', session.onResize);
      mask.addEventListener('pointerdown', (event) => {
        if (event.target.closest('[data-snap-cancel]')) return;
        if (event.button !== 0 && event.pointerType === 'mouse') return;
        event.preventDefault();
        const p = this.docPointFromClient(event.clientX, event.clientY);
        session.start = p;
        session.current = { ...p };
        session.lastClient = { x: event.clientX, y: event.clientY };
        session.active = true;
        session.box.hidden = false;
        this.renderSelectionBox();
        try { mask.setPointerCapture(event.pointerId); } catch (_) {}
        session.timer = setInterval(() => this.autoScroll(), 16);
      });
      mask.querySelector('[data-snap-cancel]').addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        this.cancelSelection();
      });
    }

    updateMaskRect() {
      const s = this.session;
      if (!s) return;
      const wr = s.wrap.getBoundingClientRect();
      s.mask.style.left = wr.left + 'px';
      s.mask.style.top = wr.top + 'px';
      s.mask.style.width = wr.width + 'px';
      s.mask.style.height = wr.height + 'px';
    }

    onSelectionMove(event) {
      const s = this.session;
      if (!s || !s.active) return;
      s.lastClient = { x: event.clientX, y: event.clientY };
      s.current = this.docPointFromClient(event.clientX, event.clientY);
      this.renderSelectionBox();
    }

    autoScroll() {
      const s = this.session;
      if (!s || !s.active || !s.lastClient) return;
      const wr = s.wrap.getBoundingClientRect();
      const p = s.lastClient;
      let dx = 0;
      let dy = 0;
      if (p.x - wr.left < EDGE) dx = -STEP;
      else if (wr.right - p.x < EDGE) dx = STEP;
      if (p.y - wr.top < EDGE) dy = -STEP;
      else if (wr.bottom - p.y < EDGE) dy = STEP;
      if (!dx && !dy) return;
      const beforeX = s.wrap.scrollLeft;
      const beforeY = s.wrap.scrollTop;
      s.wrap.scrollLeft += dx;
      s.wrap.scrollTop += dy;
      if (s.wrap.scrollLeft !== beforeX || s.wrap.scrollTop !== beforeY) {
        s.current = this.docPointFromClient(p.x, p.y);
        this.renderSelectionBox();
      }
    }

    selectionRect() {
      const s = this.session;
      if (!s || !s.start || !s.current) return null;
      const x = Math.min(s.start.x, s.current.x);
      const y = Math.min(s.start.y, s.current.y);
      const width = Math.abs(s.current.x - s.start.x);
      const height = Math.abs(s.current.y - s.start.y);
      return { x, y, width, height };
    }

    renderSelectionBox() {
      const s = this.session;
      const rect = this.selectionRect();
      if (!s || !rect) return;
      const wr = s.wrap.getBoundingClientRect();
      const maskRect = s.mask.getBoundingClientRect();
      const left = rect.x - s.wrap.scrollLeft + wr.left - maskRect.left;
      const top = rect.y - s.wrap.scrollTop + wr.top - maskRect.top;
      const right = left + rect.width;
      const bottom = top + rect.height;
      const l = PR.clamp(left, 0, maskRect.width);
      const t = PR.clamp(top, 0, maskRect.height);
      const r = PR.clamp(right, 0, maskRect.width);
      const b = PR.clamp(bottom, 0, maskRect.height);
      s.box.style.left = l + 'px';
      s.box.style.top = t + 'px';
      s.box.style.width = Math.max(0, r - l) + 'px';
      s.box.style.height = Math.max(0, b - t) + 'px';
      s.box.hidden = r - l < 2 || b - t < 2;
    }

    async finishSelection(event) {
      const s = this.session;
      if (!s || !s.active) return;
      if (event && event.type === 'pointerup' && Number.isFinite(event.clientX)) {
        s.current = this.docPointFromClient(event.clientX, event.clientY);
      }
      const rect = this.selectionRect();
      s.active = false;
      this.cleanupSelection();
      if (!rect || rect.width < 10 || rect.height < 10) { PR.toast('框选区域过小，已取消', 'info'); return; }
      PR.toast('正在合成框选截图…', 'info', 1200);
      const snap = await this.captureDocRect(rect, { kind: 'selection' });
      if (snap) this.app.imageService.openSnapshot(snap);
    }

    cancelSelection() {
      if (!this.session) return;
      this.cleanupSelection();
      PR.toast('已取消框选截图', 'info');
    }

    cleanupSelection() {
      const s = this.session;
      if (!s) return;
      clearInterval(s.timer);
      document.removeEventListener('pointermove', s.onMove);
      document.removeEventListener('pointerup', s.onUp);
      document.removeEventListener('pointercancel', s.onUp);
      document.removeEventListener('keydown', s.onCancel);
      window.removeEventListener('resize', s.onResize);
      s.mask.remove();
      s.wrap.style.scrollBehavior = s.originalScrollBehavior || '';
      document.body.classList.remove('snapshot-selecting');
      this.session = null;
    }

    async captureDocRect(rect, meta) {
      const wrap = PR.$('#readerWrap');
      if (!wrap || !rect || rect.width < 2 || rect.height < 2) return null;
      const wr = wrap.getBoundingClientRect();
      const parts = [];
      for (const n of Object.keys(this.app.viewer.pageEls)) {
        const pageEl = this.app.viewer.pageEls[n];
        const r = pageEl.container.getBoundingClientRect();
        const pageRect = {
          x: r.left - wr.left + wrap.scrollLeft,
          y: r.top - wr.top + wrap.scrollTop,
          w: r.width,
          h: r.height
        };
        const x1 = Math.max(rect.x, pageRect.x);
        const y1 = Math.max(rect.y, pageRect.y);
        const x2 = Math.min(rect.x + rect.width, pageRect.x + pageRect.w);
        const y2 = Math.min(rect.y + rect.height, pageRect.y + pageRect.h);
        if (x2 - x1 < 1 || y2 - y1 < 1) continue;
        parts.push({ pageEl, pageRect, x1, y1, x2, y2 });
      }
      if (!parts.length) return null;
      for (const part of parts) await this.app.viewer.ensurePage(part.pageEl.num);
      await new Promise((r) => setTimeout(r, 30));

      let scale = 2;
      const maxDim = 12000;
      if (rect.width * scale > maxDim) scale = maxDim / rect.width;
      if (rect.height * scale > maxDim) scale = Math.min(scale, maxDim / rect.height);
      scale = Math.max(0.5, scale);
      const out = document.createElement('canvas');
      out.width = Math.max(1, Math.round(rect.width * scale));
      out.height = Math.max(1, Math.round(rect.height * scale));
      const ctx = out.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, out.width, out.height);
      for (const part of parts) {
        const pe = part.pageEl;
        if (!pe.canvas.width || !pe.canvas.height) continue;
        const dpr = pe.canvas.width / pe.viewport.width;
        const sx = (part.x1 - part.pageRect.x) * dpr;
        const sy = (part.y1 - part.pageRect.y) * dpr;
        const sw = (part.x2 - part.x1) * dpr;
        const sh = (part.y2 - part.y1) * dpr;
        const dx = (part.x1 - rect.x) * scale;
        const dy = (part.y1 - rect.y) * scale;
        const dw = (part.x2 - part.x1) * scale;
        const dh = (part.y2 - part.y1) * scale;
        ctx.drawImage(pe.canvas, sx, sy, sw, sh, dx, dy, dw, dh);
      }
      const pages = [...new Set(parts.map((p) => p.pageEl.num))].sort((a, b) => a - b);
      const first = pages[0];
      const last = pages[pages.length - 1];
      const label = first === last ? '第 ' + first + ' 页' : '第 ' + first + '–' + last + ' 页';
      const kindLabel = meta && meta.kind === 'selection' ? '框选截图' : '视口快照';
      return {
        id: 'snapshot-' + PR.uid(),
        src: out.toDataURL('image/png'),
        page: first,
        endPage: last,
        bbox: null,
        width: out.width,
        height: out.height,
        caption: kindLabel + ' · ' + label + '（Canvas 原像素，未重排）',
        kind: (meta && meta.kind) || 'viewport',
        isSnapshot: true,
        placeholder: false,
        isCropped: true,
        createdAt: Date.now()
      };
    }
  }

  PR.SnapshotService = SnapshotService;
})();
