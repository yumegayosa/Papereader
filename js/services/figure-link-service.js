/* ============================================================
 * Papereader · services/figure-link-service.js
 * Figure / Box 正文引用 → 图注/版块 bbox 的精确跳转。
 *
 * 全局 map 由标题/图注建立：
 *   figure:2 → Figure 2 的 caption block
 *   box:1    → Box 1 的 box block
 * 正文中的 “Fig. 2”“Figure 2”“Box 1”等文字经严格 TextLayer 文本命中后
 * 生成不可直接点击的 .figlink-hot；点击由 Overlay 的 Page 级事件代理触发。
 * ============================================================ */
(function () {
  'use strict';

  class FigureLinkService {
    constructor(app) {
      this.app = app;
      this.targets = new Map();
      this.markers = [];
    }

    build(doc) {
      this.targets.clear();
      this.markers = [];
      if (!doc) return;
      const blocks = doc.blocks || [];

      // 目标发现不能只看 caption/box 类型：真实 PDF 的浏览器降级解析常把
      // “Box 1. …”“Figure S1. …”“Table S2. …”误分类成 h2/p。
      // 这里只做图注/表格标题的物理文本锚定；正文引用在下方严格查目标后再生热区。
      const supplemental = !!(doc.metadata && doc.metadata.supplemental)
        || !!(doc.documentProfile && doc.documentProfile.supplemental);
      const addTarget = (key, kind, number, block, source, score) => {
        if (!key || !block || !block.bbox) return;
        const existing = this.targets.get(key);
        const next = { kind, number: String(number), block, source: source || block.type, score: score || 0 };
        if (!existing || next.score > (existing.score || 0)) this.targets.set(key, next);
      };
      const capRe = /\b(Figure|Fig\.?|Table)\s*(S?\d{1,3})\b\s*[.:]/gi;
      for (const block of blocks) {
        if (!block.bbox) continue;
        const text = String(block.text || block.title || '').trim();
        if (!text) continue;
        capRe.lastIndex = 0;
        let cap;
        while ((cap = capRe.exec(text))) {
          const kind = /^table/i.test(cap[1]) ? 'table' : 'figure';
          const number = String(cap[2]).replace(/^s/i, 'S');
          const key = kind + ':' + number.toLowerCase();
          const isCaptionType = ['caption', 'tableCaption'].includes(block.type);
          const atStart = cap.index <= 8;
          if (supplemental && !/^S/i.test(number)) continue;
          if (!isCaptionType && !atStart && !(supplemental && /^S/i.test(number))) continue;
          const caption = text.slice(cap.index, Math.min(text.length, cap.index + 280));
          const captionBbox = PR.DocumentModel.bboxForTextRange(block, cap.index, Math.min(caption.length, 240)) || block.bbox;
          addTarget(key, kind, number,
            { id: block.id, page: block.page, bbox: captionBbox, text: caption },
            block.type,
            (isCaptionType ? 5 : 0) + (atStart ? 2 : 0) + (supplemental ? 1 : 0) + Math.min(caption.length, 200) / 1000);
        }
        const box = text.match(/^Box\s*(\d{1,3})\s*[.:]/i);
        const boxTyped = /^Box\s*(\d{1,3})\b/i.exec(text);
        if (box) addTarget('box:' + box[1], 'box', box[1], block, block.type, 5);
        else if (boxTyped && (['box', 'h1', 'h2', 'h3', 'title'].includes(block.type) || text.length < 180)) {
          addTarget('box:' + boxTyped[1], 'box', boxTyped[1], block, block.type, 3);
        }
      }
      // 引擎只给出图片块/图注但没有 caption 块时，用图片本身作为跳转目标。
      for (const image of (doc.images || [])) {
        if (!image || !image.bbox) continue;
        const caption = String(image.caption || '');
        const m = caption.match(/^(?:Figure|Fig\.?|Table)\s*(S?\d{1,3})\b/i);
        const group = String(image.figureGroup || '').match(/(?:fig(?:ure)?)[^\d]*(S?\d{1,3})/i);
        const number = m ? m[1] : group ? group[1] : null;
        if (!number) continue;
        if (supplemental && !/^S/i.test(number)) continue;
        const kind = m && /^table/i.test(m[0]) ? 'table' : 'figure';
        addTarget(kind + ':' + String(number).toLowerCase(), kind, number,
          { id: image.id, page: image.page, bbox: image.bbox, text: caption },
          'image', 4);
      }

      const bodyTypes = ['p', 'abstract', 'sidebar', 'h1', 'h2', 'h3'];
      const seen = new Set();
      for (const block of blocks) {
        if (!bodyTypes.includes(block.type) || !block.text || !block.bbox) continue;
        if (doc.largeVisuals && doc.largeVisuals.some((v) => {
          if (v.page !== block.page) return false;
          const cx = block.bbox.x + block.bbox.w / 2;
          const cy = block.bbox.y + block.bbox.h / 2;
          return cx >= v.bbox.x && cx <= v.bbox.x + v.bbox.w && cy >= v.bbox.y && cy <= v.bbox.y + v.bbox.h;
        })) continue;
        const regex = /\b(Figs?\.?|Figures?|Tables?|Box(?:es)?)\s*(S?\d{1,3})([a-z])?(?![0-9])/gi;
        let match;
        while ((match = regex.exec(block.text))) {
          const kind = /^box/i.test(match[1]) ? 'box' : (/^table/i.test(match[1]) ? 'table' : 'figure');
          const number = String(match[2]).replace(/^s/i, 'S');
          const key = kind + ':' + number.toLowerCase();
          const target = this.targets.get(key);
          if (!target) continue;
          // 标题/图注块本身不是“正文引用”，避免 Figure S1 标题跳到自己。
          if (target.block && target.block.id === block.id) continue;
          const dedupeKey = block.id + '|' + match.index + '|' + match[0];
          if (seen.has(dedupeKey)) continue;
          seen.add(dedupeKey);
          this.markers.push({
            id: 'figlink-' + kind + '-' + markerSafe(number) + '-' + markerSafe(block.id) + '-' + match.index,
            text: match[0],
            kind,
            number,
            targetKey: key,
            page: block.page,
            bbox: block.bbox,
            paragraphId: block.id,
            charStart: match.index,
            charEnd: match.index + match[0].length,
            pdfRects: [],
            calibrated: false
          });
        }
      }
      PR.diag('[figure-links:build]', {
        targets: [...this.targets.keys()],
        refs: this.markers.map((m) => m.text + '@p' + m.page)
      });
    }

    markersForPage(page) {
      return this.markers.filter((m) => m.page === page && !m.hiddenReason);
    }

    renderPage(pageNum, pageEl) {
      if (!pageEl) return;
      // overlay 每次整页重建；这里只需移除上一轮可能残留的本类节点
      pageEl.overlay.querySelectorAll('.figlink-hot').forEach((el) => el.remove());
      for (const marker of this.markers.filter((m) => m.page === pageNum)) {
        marker.hiddenReason = null;
        const target = this.targets.get(marker.targetKey);
        if (!target) { marker.hiddenReason = 'no-target'; continue; }
        const snap = PR.TextSnap.snap(pageEl, marker.text, marker.bbox, pageEl.pageHeight, { allowBBoxFallback: false });
        marker.pdfRects = snap.pdfRects;
        marker.calibrated = snap.matched;
        if (!snap.matched || !snap.localRects.length) {
          marker.hiddenReason = 'exact-text-miss';
          PR.diag('[figure-links:skip]', { text: marker.text, page: marker.page, reason: marker.hiddenReason });
          continue;
        }
        const rects = PR.Coord.mergeRects(snap.localRects, { gapTol: 4, minSize: 2 });
        rects.forEach((rect, index) => {
          const el = document.createElement('div');
          el.className = 'figlink-hot';
          el.dataset.figlink = marker.id;
          el.tabIndex = index === 0 ? 0 : -1;
          el.setAttribute('role', 'button');
          el.setAttribute('aria-label', marker.text + '，跳到' + this.targetLabel(target));
          el.title = marker.text + ' → ' + this.targetLabel(target) + '（第 ' + target.block.page + ' 页）';
          el.style.left = Math.max(0, rect.left) + 'px';
          el.style.top = Math.max(0, rect.top) + 'px';
          el.style.width = Math.max(1, rect.width) + 'px';
          el.style.height = Math.max(1, rect.height) + 'px';
          if (index === 0) {
            el.addEventListener('keydown', (event) => {
              if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault();
                this.jump(marker.id);
              }
            });
          }
          pageEl.overlay.appendChild(el);
        });
      }
    }

    targetLabel(target) {
      const prefix = target.kind === 'box' ? 'Box ' : target.kind === 'table' ? 'Table ' : 'Figure ';
      return prefix + String(target.number).replace(/^s/i, 'S');
    }

    async jump(markerId) {
      const marker = this.markers.find((m) => m.id === markerId);
      if (!marker) return;
      const target = this.targets.get(marker.targetKey);
      if (!target || !target.block) {
        PR.toast && PR.toast('未找到对应的图注/版块', 'warn');
        return;
      }
      await this.app.viewer.goToRegion(target.block.page, target.block.bbox);
      await this.app.overlay.flashBBox(target.block.page, target.block.bbox);
      PR.toast && PR.toast('已定位到 ' + this.targetLabel(target) + '（第 ' + target.block.page + ' 页）', 'success', 2200);
    }
  }

  function markerSafe(value) {
    return String(value || '').replace(/[^a-zA-Z0-9_-]/g, '_');
  }

  PR.FigureLinkService = FigureLinkService;
})();
