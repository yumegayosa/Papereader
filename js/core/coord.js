/* ============================================================
 * Papereader · core/coord.js
 * 坐标唯一换算入口。三层（canvas / TextLayer / Overlay）共用同一 viewport。
 *
 * 两套坐标，禁止混用：
 *  A. 文档 bbox：页内点坐标、top-down（解析引擎 / GROBID / MinerU 的通用格式）。
 *  B. PDF 矩形：[x1,y1,x2,y2]，bottom-up，用于持久化高亮/选区，可用
 *     viewport.convertToViewportRectangle() 还原（自动处理旋转）。
 * 渲染 bbox 必须先 top-down → PDF → viewport，不能只乘 scale（旋转会错位）。
 * ============================================================ */
(function () {
  'use strict';

  const Coord = {
    union(rects) {
      if (!rects || !rects.length) return { left: 0, top: 0, width: 0, height: 0 };
      const left = Math.min(...rects.map((r) => r.left));
      const top = Math.min(...rects.map((r) => r.top));
      const right = Math.max(...rects.map((r) => r.left + r.width));
      const bottom = Math.max(...rects.map((r) => r.top + r.height));
      return { left, top, width: right - left, height: bottom - top };
    },

    // top-down 文档 bbox → PDF 矩形（bottom-up）
    bboxToPdfRect(bbox, pageH) {
      return [bbox.x, pageH - bbox.y - bbox.h, bbox.x + bbox.w, pageH - bbox.y];
    },

    // PDF 矩形 → top-down bbox
    pdfRectToBbox(rect, pageH) {
      const x1 = Math.min(rect[0], rect[2]);
      const x2 = Math.max(rect[0], rect[2]);
      const y1 = Math.min(rect[1], rect[3]);
      const y2 = Math.max(rect[1], rect[3]);
      return { x: x1, y: pageH - y2, w: x2 - x1, h: y2 - y1 };
    },

    // 文档 bbox → 当前 viewport 的屏幕矩形（页内局部坐标）
    bboxToViewport(bbox, viewport, pageH) {
      const rect = this.bboxToPdfRect(bbox, pageH);
      return this.pdfRectToViewport(rect, viewport);
    },

    pdfRectToViewport(rect, viewport) {
      const v = viewport.convertToViewportRectangle(rect);
      return {
        left: Math.min(v[0], v[2]),
        top: Math.min(v[1], v[3]),
        width: Math.abs(v[2] - v[0]),
        height: Math.abs(v[3] - v[1])
      };
    },

    // 页内局部屏幕矩形 → PDF 矩形
    localRectToPdf(rect, viewport) {
      const p1 = viewport.convertToPdfPoint(rect.left, rect.top);
      const p2 = viewport.convertToPdfPoint(rect.left + rect.width, rect.top + rect.height);
      return [Math.min(p1[0], p2[0]), Math.min(p1[1], p2[1]), Math.max(p1[0], p2[0]), Math.max(p1[1], p2[1])];
    },

    clientRectToLocal(rect, pageOrigin) {
      return { left: rect.left - pageOrigin.left, top: rect.top - pageOrigin.top, width: rect.width, height: rect.height };
    },

    // 选区 client rects 按页拆分（按中心点归属；跨页选区共享 groupId）
    splitRectsByPage(clientRects, pages) {
      const parts = {};
      for (const r of clientRects) {
        if (r.width <= 1 || r.height <= 1) continue;
        const cx = r.left + r.width / 2;
        const cy = r.top + r.height / 2;
        const page = pages.find((p) => cx >= p.origin.left && cx <= p.origin.right && cy >= p.origin.top && cy <= p.origin.bottom);
        if (!page) continue;
        (parts[page.num] = parts[page.num] || []).push(this.clientRectToLocal(r, page.origin));
      }
      return parts;
    },

    /**
     * 矩形合并（核心防碎片化算法）：
     * 1) 按行分组（Y 中心接近或垂直区间重叠）；
     * 2) 行内按 X 排序，合并重叠/间隙 ≤ gapTol 的矩形；
     * 3) 极小碎片（宽/高 < minSize）并入相邻矩形，孤立碎片丢弃；
     * 4) 输出矩形彼此不重叠，配合 mix-blend-mode:multiply 不会颜色加深。
     * 严禁直接把 range.getClientRects() 逐条渲染为高亮。
     */
    mergeRects(rects, opts) {
      const o = opts || {};
      const list = (rects || []).filter((r) => r && r.width > 0 && r.height > 0);
      if (!list.length) return [];
      // 动态阈值：X 间隙 ≈ 0.6×字号；Y 判定看中心点偏差，不比较绝对高度。
      const heights = list.map((r) => r.height).sort((a, b) => a - b);
      const medianHeight = heights[Math.floor(heights.length / 2)] || 10;
      const inferredFont = PR.clamp(medianHeight * 0.82, 5, 48);
      const fontSize = PR.clamp(Number(o.fontSize) || inferredFont, 5, 48);
      const minSize = o.minSize != null ? o.minSize : 2;
      const lineTol = o.lineTol != null ? o.lineTol : Math.max(1.5, fontSize * 0.65);
      const gapTol = o.gapTol != null ? o.gapTol : Math.max(1.5, fontSize * 0.6);
      const sorted = [...list].sort((a, b) => (a.top - b.top) || (a.left - b.left));
      const lines = [];
      for (const r of sorted) {
        const cy = r.top + r.height / 2;
        let line = lines.find((l) => Math.abs(l.cy - cy) <= lineTol);
        // 上下标：X 紧贴且垂直中心偏差不大时强制归入同一行
        if (!line) {
          line = lines.find((l) => Math.abs(l.cy - cy) <= fontSize * 0.9
            && l.rects.some((x) => {
              const gapLeft = Math.abs(r.left - (x.left + x.width));
              const gapRight = Math.abs(x.left - (r.left + r.width));
              return Math.min(gapLeft, gapRight) <= fontSize * 0.8;
            }));
        }
        if (!line) {
          line = { cy, top: r.top, bottom: r.top + r.height, rects: [] };
          lines.push(line);
        }
        line.rects.push(r);
        const n = line.rects.length;
        line.cy = (line.cy * (n - 1) + cy) / n;
        line.top = Math.min(line.top, r.top);
        line.bottom = Math.max(line.bottom, r.top + r.height);
      }
      const out = [];
      for (const line of lines) {
        const row = line.rects.sort((a, b) => a.left - b.left);
        let cur = { left: row[0].left, top: row[0].top, width: row[0].width, height: row[0].height };
        for (let i = 1; i < row.length; i++) {
          const r = row[i];
          const gap = r.left - (cur.left + cur.width);
          const tiny = r.width < minSize || r.height < minSize || cur.width < minSize;
          const centerDelta = Math.abs((r.top + r.height / 2) - (cur.top + cur.height / 2));
          const superscriptAdjacent = gap <= fontSize * 0.8 && centerDelta <= fontSize * 0.75;
          if (gap <= gapTol || tiny || superscriptAdjacent) {
            const right = Math.max(cur.left + cur.width, r.left + r.width);
            const top = Math.min(cur.top, r.top);
            const bottom = Math.max(cur.top + cur.height, r.top + r.height);
            cur = { left: cur.left, top, width: right - cur.left, height: bottom - top };
          } else {
            out.push(cur);
            cur = { left: r.left, top: r.top, width: r.width, height: r.height };
          }
        }
        out.push(cur);
      }
      return out
        .filter((r) => r.width >= minSize && r.height >= minSize)
        .map((r) => ({
          left: Math.round(r.left * 10) / 10,
          top: Math.round(r.top * 10) / 10,
          width: Math.round(r.width * 10) / 10,
          height: Math.round(r.height * 10) / 10
        }));
    },

    normalizeMineru(bbox, pageW, pageH) {
      return { x: bbox.x / 1000 * pageW, y: bbox.y / 1000 * pageH, w: bbox.w / 1000 * pageW, h: bbox.h / 1000 * pageH };
    },

    nearestBlock(blocks, page, bbox, types) {
      const cx = bbox.x + bbox.w / 2;
      const cy = bbox.y + bbox.h / 2;
      let best = null;
      let bestDist = Infinity;
      for (const b of blocks || []) {
        if (b.page !== page || !b.bbox || (types && !types.includes(b.type))) continue;
        const bb = b.bbox;
        const dx = Math.max(bb.x - cx, 0, cx - (bb.x + bb.w));
        const dy = Math.max(bb.y - cy, 0, cy - (bb.y + bb.h));
        const dist = dx * dx + dy * dy;
        if (dist < bestDist) { bestDist = dist; best = b; }
      }
      return best;
    }
  };

  PR.Coord = Coord;
})();
