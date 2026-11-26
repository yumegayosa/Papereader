/* ============================================================
 * Papereader · services/overlay-manager.js
 * 交互层 OverlayManager。
 *
 * 关键规则：
 * - overlay 根容器 pointer-events:none；引用/图片/图表/词库热区也 none。
 * - 唯一例外：参考文献 .ref-link-hot 是显式 pointer-events:auto 的外链热区。
 * - 引用点击由 Page 容器上的 pointerdown/pointerup 事件代理完成：
 *   按下/抬起距离 >5px → 视为划词拖拽，绝不出触发链接；
 *   距离 <=5px 且当前没有非空选区 → 在该点做几何命中测试。
 * - 只为「成功映射到 refMap 且有精确 TextLayer 文本命中」的引用生成热区；
 *   native_link / 未匹配 / 精确吸附失败 一律不生成交互热区，只在调试视图保留。
 * - 复合引用每个文本矩形各自一个热区（不取大 Union），贴合文字，不加 padding。
 * ============================================================ */
(function () {
  'use strict';

  class OverlayManager {
    constructor(app) {
      this.app = app;
      this.pointerStart = null;
      this.bindPointerDelegation();
      PR.bus.on(PR.EVT.PAGE_RENDERED, ({ page }) => {
        // TextLayer 就绪后先做整页文本流重组与引用特征提取，再绘制 Overlay。
        // 这样 et al.、跨行/碎片 span 的引用也能拿到精确 Range 矩形。
        this.app.citations.scanPageText(this.app.viewer.pageEls[page]);
        this.renderPage(page);
        this.app.imageService.cropFiguresOnPage(page);
      });
      PR.bus.on(PR.EVT.ANNOTATIONS, () => this.renderAll());
      PR.bus.on(PR.EVT.VOCAB_CHANGED, () => this.renderAll());
    }

    /* ---------- Page 级点击/划词事件代理 ---------- */
    bindPointerDelegation() {
      const host = this.app.viewer.container;
      if (!host) return;
      host.addEventListener('pointerdown', (event) => {
        if (event.pointerType === 'mouse' && event.button !== 0) return;
        const pageEl = event.target.closest && event.target.closest('.page');
        if (!pageEl) return;
        this.pointerStart = {
          x: event.clientX,
          y: event.clientY,
          page: +pageEl.dataset.pageNumber,
          at: Date.now()
        };
      });
      host.addEventListener('pointerup', (event) => {
        const start = this.pointerStart;
        this.pointerStart = null;
        if (!start) return;
        const dist = Math.hypot(event.clientX - start.x, event.clientY - start.y);
        if (PR.state.citationPick) {
          PR.diag('[pointer] pick-mode: click disabled');
          return;
        }
        if (dist > 5) {
          // 拖拽划词/文本选择：交给 Selection API，绝不触发链接
          PR.diag('[pointer] drag-selection', { dist: +dist.toFixed(1), page: start.page });
          return;
        }
        const x = event.clientX;
        const y = event.clientY;
        const page = start.page;
        // 等 SelectionService/浏览器完成 click 的落点，再确认不是双选/选区
        setTimeout(() => {
          if (PR.state.citationPick) return;
          const sel = window.getSelection();
          if (sel && !sel.isCollapsed && String(sel.toString()).trim()) {
            PR.diag('[pointer] skip-link-because-selection');
            return;
          }
          this.handlePageTap(page, x, y);
        }, 0);
      });
      host.addEventListener('pointercancel', () => { this.pointerStart = null; });
    }

    handlePageTap(pageNum, clientX, clientY) {
      const pageEl = this.app.viewer.pageEls[pageNum];
      if (!pageEl) return;
      const pr = pageEl.container.getBoundingClientRect();
      if (clientX < pr.left || clientX > pr.right || clientY < pr.top || clientY > pr.bottom) return;
      const candidates = [...pageEl.overlay.querySelectorAll('.cite-hot, .img-hot, .figlink-hot, .vocab-mark')]
        .filter((el) => {
          const r = el.getBoundingClientRect();
          return r.width > 1 && r.height > 1
            && clientX >= r.left && clientX <= r.right
            && clientY >= r.top && clientY <= r.bottom;
        })
        .sort((a, b) => {
          const ra = a.getBoundingClientRect();
          const rb = b.getBoundingClientRect();
          return (ra.width * ra.height) - (rb.width * rb.height);
        });
      const el = candidates[0];
      if (!el) return;
      PR.diag('[pointer] hit', {
        page: pageNum,
        cls: el.className,
        cid: el.dataset.cid,
        figlink: el.dataset.figlink,
        fig: el.dataset.fig,
        clientX: Math.round(clientX),
        clientY: Math.round(clientY)
      });
      if (el.classList.contains('cite-hot')) {
        this.app.citations.handleMarkerClick(el.dataset.cid, el);
      } else if (el.classList.contains('figlink-hot')) {
        this.app.figureLinks.jump(el.dataset.figlink);
      } else if (el.classList.contains('img-hot')) {
        this.app.imageService.showFigure(el.dataset.fig);
      } else if (el.classList.contains('vocab-mark')) {
        // 正文词库下划线 → 左侧词库条目与原句高亮（双向联动）
        this.app.ui.vocabPanel.activate(el.dataset.vocab, { fromJump: true });
      }
    }

    place(el, rect) {
      el.style.left = Math.max(0, rect.left) + 'px';
      el.style.top = Math.max(0, rect.top) + 'px';
      el.style.width = Math.max(1, rect.width) + 'px';
      el.style.height = Math.max(1, rect.height) + 'px';
    }

    /* ---------- 页面渲染 ---------- */
    renderPage(pageNum) {
      pageNum = +pageNum;
      const pe = this.app.viewer.pageEls[pageNum];
      if (!pe) return;
      pe.overlay.innerHTML = '';
      const content = this.app.state.content;
      if (!content) return;
      const doc = content.doc;
      const markers = doc.citationMarkers || [];

      // 0) 词库标注层：独立虚线/波浪下划线，不参与点击与选区
      this.renderVocabMarks(pe, pageNum);

      // 1) 聚焦遮罩
      if (PR.state.focusMode) {
        for (const b of doc.blocks.filter((x) => x.page === pageNum && x.bbox && ['header', 'footer', 'pageNumber', 'journalMeta', 'sidebar', 'footnote'].includes(x.type))) {
          const rect = PR.Coord.bboxToViewport(b.bbox, pe.viewport, pe.pageHeight);
          const el = document.createElement('div');
          el.className = 'focus-mask';
          this.place(el, rect);
          pe.overlay.appendChild(el);
        }
      }

      // 2) 原始块轮廓
      if (PR.settings.showAllBlocks && PR.debugUI) {
        for (const b of doc.blocks.filter((x) => x.page === pageNum && x.bbox)) {
          const rect = PR.Coord.bboxToViewport(b.bbox, pe.viewport, pe.pageHeight);
          const el = document.createElement('div');
          el.className = 'raw-block' + (b.confidence < PR.LOW_CONF ? ' low' : '');
          this.place(el, rect);
          const tag = document.createElement('span');
          tag.className = 'rb-tag';
          tag.textContent = '#' + b.order + ' ' + (PR.TYPE_META[b.type] ? PR.TYPE_META[b.type].label : b.type) + ' ' + Number(b.confidence).toFixed(2);
          el.appendChild(tag);
          pe.overlay.appendChild(el);
        }
      }

      // 3) 重复参考文献折叠遮罩
      if (PR.state.showDupRefs) {
        for (const b of doc.blocks.filter((x) => x.page === pageNum && x.type === 'ref' && x.isDuplicate)) {
          const rect = PR.Coord.bboxToViewport(b.bbox, pe.viewport, pe.pageHeight);
          const el = document.createElement('div');
          el.className = 'ref-dup-mask';
          this.place(el, rect);
          const badge = document.createElement('span');
          badge.className = 'ref-dup-badge';
          badge.textContent = '重复 · 折叠 [' + b.refNumber + ']';
          el.title = '与参考文献 [' + (b.duplicateOf != null ? b.duplicateOf : b.refNumber) + '] 重复：第一作者 + 年份 + 标题归一化去重，保留一组。';
          el.appendChild(badge);
          pe.overlay.appendChild(el);
        }
      }

      // 4) 参考文献锚点（不可点击，只用于闪烁）
      for (const b of doc.blocks.filter((x) => x.page === pageNum && x.type === 'ref' && !x.isDuplicate)) {
        const snap = PR.TextSnap.snapBlock(pe, b);
        b.pdfRects = snap.pdfRects;
        b.refCalibrated = snap.matched;
        const anchorRect = PR.Coord.union(snap.localRects);
        const el = document.createElement('div');
        el.className = 'ref-anchor';
        el.dataset.ref = String(b.refNumber);
        this.place(el, anchorRect);
        pe.overlay.appendChild(el);
      }

      // 4.5) 参考文献 DOI/URL 外链热区（唯一显式 pointer-events:auto 的文字热区）
      if (this.app.referenceLinks) this.app.referenceLinks.renderPage(pageNum, pe);

      // 5) 图片热区（不可直接点击，Page 级代理负责）
      for (const im of (doc.images || []).filter((x) => x.page === pageNum && x.bbox)) {
        const rect = PR.Coord.bboxToViewport(im.bbox, pe.viewport, pe.pageHeight);
        const el = document.createElement('div');
        el.className = 'img-hot';
        el.dataset.fig = im.id;
        el.tabIndex = 0;
        el.setAttribute('role', 'button');
        el.setAttribute('aria-label', '查看图片并侧显：' + (im.caption || im.id));
        this.place(el, rect);
        const tag = document.createElement('span');
        tag.className = 'img-tag';
        const groupParts = im.figureGroup
          ? (doc.images || []).filter((x) => x.figureGroup === im.figureGroup)
          : [];
        const dims = PR.DocumentModel.pageDims(doc, im.page);
        const labels = [];
        if (groupParts.length > 1) labels.push('跨页 ' + groupParts.length + ' 部分');
        if (im.bbox.h > dims.H * 0.5) labels.push('大图');
        tag.textContent = (im.figureGroup === 'fig2' ? 'Figure 2' : '图片')
          + (labels.length ? ' · ' + labels.join(' · ') : '') + ' · 点击侧显';
        el.appendChild(tag);
        el.title = (im.caption || '图片') + ' · 按 bbox 从原版渲染裁剪（示例占位图）';
        el.addEventListener('keydown', (event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            this.app.imageService.showFigure(im.id);
          }
        });
        pe.overlay.appendChild(el);
      }

      // 6) 引用热区：只给映射到 refMap 且精确吸附的标记渲染
      const pageMarkers = markers.filter((m) => m.page === pageNum && !m.ignored);
      let renderedCount = 0;
      let blockedCount = 0;
      for (const marker of pageMarkers) {
        marker.hiddenReason = null;
        marker.renderedHotspotCount = 0;
        if (marker.source === 'native_link') {
          marker.hiddenReason = 'native-link';
          blockedCount++;
          continue;
        }
        const entry = this.app.citations.resolve(marker.id);
        const targets = entry ? entry.targets : [];
        if (!targets.length) {
          marker.hiddenReason = 'no-refmap';
          blockedCount++;
          continue;
        }
        const snap = this.app.citations.calibrateMarker(marker, pe);
        if (!snap || !snap.matched || !snap.localRects.length) {
          marker.hiddenReason = 'exact-text-miss';
          blockedCount++;
          continue;
        }
        const conf = this.app.citations.effectiveConfidence(marker);
        const rects = PR.Coord.mergeRects(snap.localRects, { gapTol: 4, minSize: 2 });
        if (!rects.length) {
          marker.hiddenReason = 'empty-rects';
          blockedCount++;
          continue;
        }
        const targetText = targets.map((t) => t.label || ('[' + t.number + ']')).join(' ');
        marker.hiddenReason = null;
        marker.renderedHotspotCount = rects.length;
        rects.forEach((rect, index) => {
          const el = document.createElement('div');
          el.className = 'cite-hot'
            + (marker.source === 'fallback_regex' || conf < PR.LOW_CONF ? ' low' : '')
            + (marker.calibrated ? ' calibrated' : '')
            + (marker.manualGeometry ? ' manual' : '');
          el.dataset.cid = marker.id;
          el.tabIndex = index === 0 ? 0 : -1;
          el.setAttribute('role', 'button');
          el.setAttribute('aria-label', '引用 ' + marker.text + '，目标 ' + targetText);
          el.title = marker.text + ' → ' + targetText
            + (PR.debugUI ? ' · ' + marker.source + ' · conf ' + conf.toFixed(2) + ' · ' + (marker.snapMethod || '未校准') : '');
          this.place(el, rect);
          if (index === 0 && targets.length > 1) {
            const count = document.createElement('span');
            count.className = 'cite-count';
            count.textContent = String(targets.length);
            el.appendChild(count);
          }
          if (index === 0) {
            el.addEventListener('keydown', (event) => {
              if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault();
                this.app.citations.handleMarkerClick(marker.id, el);
              }
            });
          }
          pe.overlay.appendChild(el);
          renderedCount++;
        });
      }
      if (PR.DEBUG_CITATIONS) {
        PR.diag('[overlay:page]', {
          page: pageNum,
          markers: pageMarkers.length,
          hotspots: renderedCount,
          blocked: blockedCount,
          blockedReasons: pageMarkers.filter((m) => m.hiddenReason).map((m) => ({ text: m.text, source: m.source, reason: m.hiddenReason }))
        });
      }

      // 7) Figure / Box 正文引用热区
      if (this.app.figureLinks) this.app.figureLinks.renderPage(pageNum, pe);
    }

    renderAll() {
      for (const n of Object.keys(this.app.viewer.pageEls)) {
        if (this.app.viewer.pageEls[n].rendered) this.renderPage(+n);
      }
    }

    recalibrateAll() {
      this.renderAll();
      PR.DocumentModel.computeLayout(this.app.state.content.doc);
      return this.app.citations.selfCheck();
    }

    async flashBBox(pageNum, bbox) {
      const pe = await this.app.viewer.ensurePage(+pageNum);
      if (!pe || !bbox) return;
      const rect = PR.Coord.bboxToViewport(bbox, pe.viewport, pe.pageHeight);
      const el = document.createElement('div');
      el.className = 'figure-flash';
      this.place(el, rect);
      pe.overlay.appendChild(el);
      setTimeout(() => el.remove(), 1700);
    }

    async flashRegion(pageNum, bbox, kind) {
      const pe = await this.app.viewer.ensurePage(+pageNum);
      if (!pe || !bbox) return;
      const rect = PR.Coord.bboxToViewport(bbox, pe.viewport, pe.pageHeight);
      const el = document.createElement('div');
      el.className = 'loc-flash ' + (kind || 'toc');
      this.place(el, rect);
      pe.overlay.appendChild(el);
      setTimeout(() => el.remove(), 1250);
    }

    async flashPdfRects(pageNum, pdfRects, kind) {
      const pe = await this.app.viewer.ensurePage(+pageNum);
      if (!pe || !pdfRects || !pdfRects.length) return;
      const boxes = pdfRects.map((r) => PR.Coord.pdfRectToBbox(r, pe.pageHeight));
      const x = Math.min(...boxes.map((b) => b.x));
      const y = Math.min(...boxes.map((b) => b.y));
      const x2 = Math.max(...boxes.map((b) => b.x + b.w));
      const y2 = Math.max(...boxes.map((b) => b.y + b.h));
      await this.flashRegion(pageNum, { x, y, w: x2 - x, h: y2 - y }, kind || 'vocab');
    }

    
    renderVocabMarks(pageEl, pageNum) {
      if (!PR.state.currentId) return;
      const layer = document.createElement('div');
      layer.className = 'vocab-layer';
      pageEl.overlay.appendChild(layer);
      const vocab = PR.Store.vocab().filter((v) => v.paperId === PR.state.currentId);
      for (const entry of vocab) {
        let rects = entry.parts && entry.parts[pageNum];
        // 兼容旧词条：有锚点但没有 PDF 坐标时，用精确 TextLayer 文本重新吸附一次。
        if ((!rects || !rects.length) && entry.anchor && entry.anchor.quote && entry.page === pageNum) {
          const block = this.app.state.content.doc.blocks.find((b) => b.id === entry.anchor.paragraphId);
          if (block) {
            const snap = PR.TextSnap.snap(pageEl, entry.anchor.quote, block.bbox, pageEl.pageHeight, { allowBBoxFallback: false });
            if (snap.matched && snap.pdfRects.length) {
              rects = snap.pdfRects;
              entry.parts = entry.parts || {};
              entry.parts[pageNum] = rects;
              PR.Store.saveVocab(PR.Store.vocab().map((v) => v.id === entry.id ? entry : v));
            }
          }
        }
        if (!rects || !rects.length) continue;
        for (const pdfRect of rects) {
          const rect = PR.Coord.pdfRectToViewport(pdfRect, pageEl.viewport);
          const el = document.createElement('div');
          const active = this.app.ui.vocabPanel && this.app.ui.vocabPanel.activeId === entry.id;
          el.className = 'vocab-mark' + (active ? ' active' : '');
          el.dataset.vocab = entry.id;
          el.style.borderBottomColor = PR.settings.vocabColor || '#2467c7';
          el.title = '词库：' + entry.term + (entry.trans ? ' — ' + entry.trans : '') + ' · 点击联动侧栏原句';
          this.place(el, rect);
          layer.appendChild(el);
        }
      }
    }
  }

  PR.OverlayManager = OverlayManager;
})();
