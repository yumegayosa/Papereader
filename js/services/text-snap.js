/* ============================================================
 * Papereader · services/text-snap.js
 * TextLayer 吸附校准：解析引擎 bbox 只作为“大致位置”，
 * 最终热区必须使用 TextLayer span 的 getBoundingClientRect() 修正。
 * 绝不把 GROBID/Docling bbox 直接乘缩放画到页面上。
 * ============================================================ */
(function () {
  'use strict';

  const TextSnap = {
    cleanText(text) {
      return String(text == null ? '' : text)
        .replace(/^\s+|\s+$/g, '')
        .replace(/^[.,;:，。；：]+|[.,;:，。；：]+$/g, '');
    },

    visibleSpans(pageEl) {
      return [...pageEl.textLayer.querySelectorAll('span')]
        .filter((span) => span.textContent && span.textContent.trim() && span.style.visibility !== 'hidden');
    },

    pageOrigin(pageEl) {
      return pageEl.container.getBoundingClientRect();
    },

    localRect(rect, origin) {
      return { left: rect.left - origin.left, top: rect.top - origin.top, width: rect.width, height: rect.height };
    },

    // 在 TextFlow 重组的整页文本中定位目标（可跨碎片 span / 换行 / 连字符），
    // 取距近似 bbox 最近的一处；最终矩形仍来自 Range.getClientRects()。
    locateText(pageEl, needle, approxLocal, options) {
      const target = this.cleanText(needle);
      if (!target) return null;
      if (!PR.TextFlow) return null;
      const hit = PR.TextFlow.findBestMatch(pageEl, target, approxLocal, options);
      if (!hit) return null;
      return { localRects: hit.localRects, method: 'exact', normalized: hit.text.replace(/\s+/g, '') !== target.replace(/\s+/g, '') };
    },

    // 兼容旧调用：TextFlow 已内置空白/全角/连字符归一化，第二次调用直接复用。
    locateNormalizedText(pageEl, needle, approxLocal, options) {
      const target = this.cleanText(needle);
      if (!target) return null;
      if (!PR.TextFlow) return null;
      const hit = PR.TextFlow.findBestMatch(pageEl, target, approxLocal, options);
      if (!hit) return null;
      PR.diag('[snap:normalized]', { text: target, page: pageEl.num });
      return { localRects: hit.localRects, method: 'exact', normalized: true };
    },

    // 文本未找到时的兜底：只吸收“完全在近似框内或覆盖率 >=80%”的 span，
    // 避免仅边缘相交就把旁边正文吸进热区。
    intersectSpans(pageEl, approxLocal, minCoverage) {
      const threshold = minCoverage == null ? 0.8 : minCoverage;
      const origin = this.pageOrigin(pageEl);
      const rects = [];
      for (const span of this.visibleSpans(pageEl)) {
        const local = this.localRect(span.getBoundingClientRect(), origin);
        if (!local.width || !local.height) continue;
        const ix = Math.max(0, Math.min(local.left + local.width, approxLocal.left + approxLocal.width) - Math.max(local.left, approxLocal.left));
        const iy = Math.max(0, Math.min(local.top + local.height, approxLocal.top + approxLocal.height) - Math.max(local.top, approxLocal.top));
        if (ix <= 0 || iy <= 0) continue;
        const interArea = ix * iy;
        const spanArea = local.width * local.height;
        const coverage = spanArea > 0 ? interArea / spanArea : 0;
        const contained = local.left >= approxLocal.left - 0.6
          && local.top >= approxLocal.top - 0.6
          && local.left + local.width <= approxLocal.left + approxLocal.width + 0.6
          && local.top + local.height <= approxLocal.top + approxLocal.height + 0.6;
        if ((contained && interArea > 4) || coverage >= threshold) rects.push(local);
      }
      return PR.Coord.mergeRects(rects);
    },

    /**
     * 将引用文本吸附到 TextLayer。
     * 默认只接受 exact 文本匹配；交互热区绝不再用引擎 bbox 直接兜底，
     * 防止把整段正文/旁边文字画成热区。allowBBoxFallback 仅给调试或非交互锚点使用。
     * 返回 pdfRects（可持久化、缩放旋转后重算）和当前视口的 localRects。
     */
    snap(pageEl, text, approxBbox, pageHeight, options) {
      const opts = options || {};
      const approxLocal = PR.Coord.bboxToViewport(approxBbox || { x: 0, y: 0, w: 20, h: 12 }, pageEl.viewport, pageHeight);
      const exact = this.locateText(pageEl, text, approxLocal, opts);
      if (exact) {
        return {
          localRects: exact.localRects,
          pdfRects: exact.localRects.map((r) => PR.Coord.localRectToPdf(r, pageEl.viewport)),
          matched: true,
          method: 'exact',
          normalized: !!exact.normalized
        };
      }
      const normalized = this.locateNormalizedText(pageEl, text, approxLocal, opts);
      if (normalized) {
        return {
          localRects: normalized.localRects,
          pdfRects: normalized.localRects.map((r) => PR.Coord.localRectToPdf(r, pageEl.viewport)),
          matched: true,
          method: 'exact',
          normalized: true
        };
      }
      PR.diag('[snap] exact miss', {
        text: String(text || '').slice(0, 40),
        page: pageEl.num,
        approx: { x: Math.round(approxLocal.left), y: Math.round(approxLocal.top), w: Math.round(approxLocal.width), h: Math.round(approxLocal.height) }
      });
      if (opts.allowBBoxFallback === true) {
        const hits = this.intersectSpans(pageEl, approxLocal);
        if (hits.length) {
          return {
            localRects: hits,
            pdfRects: hits.map((r) => PR.Coord.localRectToPdf(r, pageEl.viewport)),
            matched: false,
            method: 'bbox-intersection'
          };
        }
      }
      return { localRects: [], pdfRects: [], matched: false, method: 'none' };
    },

    // 参考文献条目：按 bbox 与 span 的相交并集吸附（跨多行），不直接使用引擎 bbox
    snapBlock(pageEl, block) {
      const approxLocal = PR.Coord.bboxToViewport(block.bbox, pageEl.viewport, pageEl.pageHeight);
      let hits = this.intersectSpans(pageEl, approxLocal);
      if (!hits.length) hits = [approxLocal];
      return {
        localRects: hits,
        pdfRects: hits.map((r) => PR.Coord.localRectToPdf(r, pageEl.viewport)),
        matched: true,
        method: hits.length && hits[0] !== approxLocal ? 'span-intersection' : 'fallback'
      };
    },

    hideTextInBbox(pageEl, bbox, pageHeight) {
      const approx = PR.Coord.bboxToViewport(bbox, pageEl.viewport, pageHeight);
      const origin = this.pageOrigin(pageEl);
      for (const span of this.visibleSpans(pageEl)) {
        const local = this.localRect(span.getBoundingClientRect(), origin);
        const ix = Math.max(0, Math.min(local.left + local.width, approx.left + approx.width) - Math.max(local.left, approx.left));
        const iy = Math.max(0, Math.min(local.top + local.height, approx.top + approx.height) - Math.max(local.top, approx.top));
        if (ix > 0 && iy > local.height * 0.5) {
          span.style.visibility = 'hidden';
          span.dataset.formulaHidden = '1';
        }
      }
    }
  };

  PR.TextSnap = TextSnap;
})();
