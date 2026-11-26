/* ============================================================
 * Papereader · services/text-flow.js
 * TextLayer 文本流重组 + 字符偏移映射。
 *
 * PDF.js 的 TextLayer 会把一句话拆成多个 span/textNode，直接在
 * DOM 节点或 innerText 上跑正则会漏掉 “et al.”、跨行作者年引用与
 * [1–3] 等复合引用。本模块把整页文本按 DOM 阅读顺序拼成 fullText，
 * 同时记录每个字符对应的 { node, offset }；正则只做特征提取，
 * 命中后再用 Range.getClientRects() 还原成精确的页内矩形。
 *
 * 红线：只在 Overlay 中绘制 div 热区，绝不向 TextLayer 内插入标签，
 * 不改变原有划词/选区节点结构。
 * ============================================================ */
(function () {
  'use strict';

  const SKIP_SELECTOR = '.endOfContent, [data-formula-hidden="1"], [aria-hidden="true"]';

  const TextFlow = {
    build(pageEl) {
      if (!pageEl || !pageEl.textLayer) return { text: '', chars: [], page: 0 };
      if (pageEl._textFlow) return pageEl._textFlow;
      const flow = { text: '', chars: [], page: pageEl.num, lastRect: null };
      const walker = document.createTreeWalker(pageEl.textLayer, NodeFilter.SHOW_TEXT);
      let node;
      while ((node = walker.nextNode())) {
        const value = node.nodeValue || '';
        if (!value || !value.trim()) continue; // 纯空白由几何间距补，不产生重复映射
        const host = node.parentElement;
        if (!host || host.closest(SKIP_SELECTOR)) continue;
        const style = window.getComputedStyle(host);
        if (style.visibility === 'hidden' || style.display === 'none' || Number(style.opacity) === 0) continue;
        const rect = host.getBoundingClientRect();
        if (rect.width < 0.5 || rect.height < 0.5) continue;
        this.append(flow, value, node, rect);
      }
      pageEl._textFlow = flow;
      return flow;
    },

    invalidate(pageEl) {
      if (pageEl) pageEl._textFlow = null;
    },

    append(flow, value, node, rect) {
      if (!value) return;
      if (flow.text && !/\s$/.test(flow.text) && !/^\s/.test(value)) {
        const separator = this.separator(flow.lastRect, rect);
        if (separator) {
          for (let i = 0; i < separator.length; i++) {
            flow.chars.push({ node: null, offset: -1, separator: true });
            flow.text += separator[i];
          }
        }
      }
      for (let i = 0; i < value.length; i++) {
        flow.chars.push({ node, offset: i, separator: false });
        flow.text += value[i];
      }
      flow.lastRect = rect;
    },

    // 只依据 span 间距补空白；小间隙视为单词/字符自然连接，大间隙或换行补 \n。
    separator(prev, cur) {
      if (!prev) return '';
      const lineHeight = Math.max(1, prev.height, cur.height);
      const sameLine = Math.abs((prev.top + prev.height / 2) - (cur.top + cur.height / 2)) <= lineHeight * 0.5;
      if (!sameLine) return '\n';
      const gap = cur.left - (prev.left + prev.width);
      if (cur.left < prev.left - lineHeight * 2) return '\n'; // 双栏跳列
      if (gap > lineHeight * 2.5) return '\n';
      if (gap > Math.max(1.2, lineHeight * 0.12)) return ' ';
      return '';
    },

    // 正则命中区间 → Range。跳过插入的分隔符，边界落在真实 textNode 上。
    rangeFor(flow, start, end) {
      if (!flow || !flow.chars) return null;
      let first = null;
      for (let i = Math.max(0, start); i < flow.chars.length && i < end; i++) {
        if (!flow.chars[i].separator && flow.chars[i].node) { first = flow.chars[i]; break; }
      }
      let last = null;
      for (let i = Math.min(end, flow.chars.length) - 1; i >= start; i--) {
        if (!flow.chars[i].separator && flow.chars[i].node) { last = flow.chars[i]; break; }
      }
      if (!first || !last) return null;
      try {
        const range = document.createRange();
        range.setStart(first.node, first.offset);
        range.setEnd(last.node, last.offset + 1);
        if (range.collapsed) return null;
        return range;
      } catch (_) {
        return null;
      }
    },

    rectsForRange(pageEl, range) {
      if (!pageEl || !range) return { localRects: [], pdfRects: [] };
      const origin = pageEl.container.getBoundingClientRect();
      const pageW = pageEl.viewport.width;
      const pageH = pageEl.viewport.height;
      const local = [];
      for (const r of range.getClientRects()) {
        if (r.width <= 0.8 || r.height <= 0.8) continue;
        const left = PR.clamp(r.left - origin.left, 0, pageW);
        const top = PR.clamp(r.top - origin.top, 0, pageH);
        const right = PR.clamp(r.right - origin.left, 0, pageW);
        const bottom = PR.clamp(r.bottom - origin.top, 0, pageH);
        if (right - left < 1 || bottom - top < 1) continue;
        local.push({ left, top, width: right - left, height: bottom - top });
      }
      const merged = PR.Coord.mergeRects(local, { gapTol: 2, minSize: 1 });
      return {
        localRects: merged,
        pdfRects: merged.map((rect) => PR.Coord.localRectToPdf(rect, pageEl.viewport))
      };
    },

    rangeRects(pageEl, flow, start, end) {
      const range = this.rangeFor(flow, start, end);
      if (!range) return null;
      const rects = this.rectsForRange(pageEl, range);
      return rects.localRects.length ? rects : null;
    },

    normalizeChar(ch) {
      let out = ch;
      if (/[０-９]/.test(out)) out = String.fromCharCode(out.charCodeAt(0) - 0xFEE0);
      if (/[，；]/.test(out)) out = ',';
      if (/[–—−]/.test(out)) out = '-';
      if (/[［【]/.test(out)) out = '[';
      if (/[］】]/.test(out)) out = ']';
      if (/[（]/.test(out)) out = '(';
      if (/[）]/.test(out)) out = ')';
      return out;
    },

    // 去空白 + 常见全角/连字符归一化。map[k] 是归一化字符在 fullText 的原始下标，
    // 因此匹配仍能准确映射回 DOM Range，而不是生成“看起来差不多”的假热区。
    normalized(flow) {
      if (flow._normalized) return flow._normalized;
      let norm = '';
      const map = [];
      for (let i = 0; i < flow.text.length; i++) {
        const ch = flow.text[i];
        if (/\s/.test(ch)) continue;
        norm += this.normalizeChar(ch);
        map.push(i);
      }
      flow._normalized = { norm, map };
      return flow._normalized;
    },

    findBestMatch(pageEl, needle, approxLocal, options) {
      const opts = options || {};
      const targetRaw = String(needle == null ? '' : needle).trim();
      if (!targetRaw) return null;
      const target = this.normalized({ text: targetRaw, chars: [] });
      const targetNorm = target.norm;
      if (!targetNorm) return null;
      const flow = this.build(pageEl);
      if (!flow.text) return null;
      const { norm, map } = this.normalized(flow);
      if (!norm) return null;
      const targetCx = approxLocal ? approxLocal.left + approxLocal.width / 2 : 0;
      const targetCy = approxLocal ? approxLocal.top + approxLocal.height / 2 : 0;
      const pageH = pageEl.viewport ? pageEl.viewport.height : 0;
      let best = null;
      let bestDist = Infinity;
      let bestContent = null;
      let bestContentDist = Infinity;
      let from = 0;
      while (from <= norm.length) {
        const idx = norm.indexOf(targetNorm, from);
        if (idx < 0) break;
        from = idx + Math.max(1, targetNorm.length);
        const rawStart = map[idx];
        const rawEnd = map[idx + targetNorm.length - 1] + 1;
        const rects = this.rangeRects(pageEl, flow, rawStart, rawEnd);
        if (!rects) continue;
        const union = PR.Coord.union(rects.localRects);
        const cx = union.left + union.width / 2;
        const cy = union.top + union.height / 2;
        const dist = (cx - targetCx) * (cx - targetCx) + (cy - targetCy) * (cy - targetCy);
        const hit = {
          localRects: rects.localRects,
          pdfRects: rects.pdfRects,
          start: rawStart,
          end: rawEnd,
          text: flow.text.slice(rawStart, rawEnd),
          method: 'exact'
        };
        if (dist < bestDist) {
          bestDist = dist;
          best = hit;
        }
        // 页眉/页脚可能重复章节标题；TOC 跳转优先选正文区命中，避免高亮跑到页眉。
        const inMargin = pageH > 0 && (cy < pageH * 0.07 || cy > pageH * 0.93);
        if (!inMargin && dist < bestContentDist) {
          bestContentDist = dist;
          bestContent = hit;
        }
      }
      return opts.preferContent && bestContent ? bestContent : best;
    }
  };

  PR.TextFlow = TextFlow;
})();
