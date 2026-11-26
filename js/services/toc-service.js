/* ============================================================
 * Papereader · services/toc-service.js
 * 目录聚合：兼容双栏论文、科普杂志与通栏图片版式。
 * - 区域/期刊词/纯数字/图片标签过滤
 * - 自适应字号阈值 + 中英文标题形状判断
 * - Heading 级别混乱时回退到“每页字号 Top3 + 非通栏”
 * - 手动目录节点（doc.tocManual）优先于自动结果
 * ============================================================ */
(function () {
  'use strict';

  class TocService {
    constructor(app) {
      this.app = app;
      this.tree = [];
      this.flat = [];
      this.byId = new Map();
      this.medianBodyFont = 9;
      this.minFont = 9;
      this.fallbackUsed = false;
      this.outlineUsed = false;
      this.graphicsUsed = false;
      this.manualCount = 0;
      this.outline = [];
      this.docId = null;
    }

    build(doc) {
      this.tree = [];
      this.flat = [];
      this.byId.clear();
      this.fallbackUsed = false;
      this.outlineUsed = false;
      this.graphicsUsed = false;
      this.manualCount = 0;
      if (!doc) return this;
      if (this.docId !== doc.id) { this.outline = []; this.docId = doc.id; }
      const metadata = this.app && this.app.metadata;
      const allBlocks = (doc.blocks || []).filter((b) => b.text && b.bbox &&
        !['header', 'footer', 'pageNumber', 'journalMeta', 'ref', 'caption', 'tableCaption',
          'figure', 'table', 'formula', 'title', 'author', 'authors', 'affiliation', 'keywords', 'abstract'].includes(b.type));

      this.medianBodyFont = metadata
        ? metadata.bodyFont(doc)
        : this.median(allBlocks.filter((b) => b.type === 'p').map((b) => this.fontOf(b)));
      // 物理阈值：正文字号众数 × 1.2；bold/非正文字体是强调辅助信号。
      this.minFont = this.medianBodyFont * 1.2;
      const figureCaptions = this.figureCaptionYs(doc);

      // 图表型/补充材料文档：放弃字号聚类，直接用 Figure/Table 图注作为目录。
      if (metadata && metadata.isGraphicsDocument && metadata.isGraphicsDocument(doc)) {
        const graphicsNodes = this.buildGraphicsToc(doc, metadata);
        if (graphicsNodes.length) {
          this.tree = graphicsNodes;
          this.rebuildFlat(this.tree, null);
          this.graphicsUsed = true;
          this.appendManualRoots(doc);
          PR.diag && PR.diag('[toc:graphics]', { nodes: this.flat.length, supplemental: !!(doc.metadata && doc.metadata.supplemental) });
          return this;
        }
      }

      // 1) PDF 自带 Outline 优先；2) 后端 heading/物理启发式。
      if (this.outline && this.outline.length) {
        this.tree = this.outline;
        this.rebuildFlat(this.tree, null);
        this.outlineUsed = true;
        this.appendManualRoots(doc);
        this.finalizeOutlineTree();
        PR.diag && PR.diag('[toc:outline]', { roots: this.tree.length, flat: this.flat.length });
        return this;
      }

      let candidates = this.collectCandidates(doc, allBlocks, metadata, figureCaptions);
      candidates = this.stripRunningHeaders(candidates);

      // 结构化 Heading 类型缺失时，回退到字号聚类（仍只读物理属性）。
      if (candidates.length === 0 || (candidates.length < 2 && (doc.pages || []).length > 1)) {
        const fallback = this.fontClusterFallback(doc, allBlocks, metadata);
        if (fallback.length) {
          candidates = this.dedupeCandidates(fallback.concat(candidates));
          this.fallbackUsed = true;
        }
      }

      let merged = this.mergeFragments(candidates);
      const manual = this.collectManualNodes(doc);
      this.manualCount = manual.length;
      if (manual.length) {
        const manualKeys = new Set(manual.map((node) => node.page + '|' + node.text.toLowerCase()));
        merged = merged.filter((node) => !manualKeys.has(node.page + '|' + node.text.toLowerCase()));
        merged = manual.concat(merged);
      }
      merged = this.dedupeCandidates(merged);
      merged.sort((a, b) => (a.page - b.page) || (a.order - b.order) || (a.bbox.y - b.bbox.y));

      const stack = [];
      for (const node of merged) {
        let level = PR.clamp(node.level || 1, 1, 3);
        while (stack.length && stack[stack.length - 1].level >= level) stack.pop();
        if (stack.length && level > stack[stack.length - 1].level + 1) level = stack[stack.length - 1].level + 1;
        node.level = level;
        const parent = stack[stack.length - 1] || null;
        node.parentId = parent ? parent.id : null;
        if (parent) parent.children.push(node);
        else this.tree.push(node);
        stack.push(node);
        this.flat.push(node);
        this.byId.set(node.id, node);
      }
      if (this.flat.length && this.flat.every((node) => node.level === this.flat[0].level)) {
        this.flat.forEach((node) => { node.level = 1; });
      }
      PR.diag && PR.diag('[toc:build]', {
        candidates: candidates.length,
        merged: merged.length,
        roots: this.tree.length,
        flat: this.flat.length,
        medianBodyFont: this.medianBodyFont,
        minFont: this.minFont,
        fallbackUsed: this.fallbackUsed,
        manualCount: this.manualCount
      });
      return this;
    }

    buildGraphicsToc(doc, metadata) {
      const supplemental = !!(doc.metadata && doc.metadata.supplemental)
        || !!(doc.documentProfile && doc.documentProfile.supplemental);
      const candidates = [];
      const re = /\b(Figure|Fig\.?|Table)\s*(S?\d{1,3})\b\s*[.:]/gi;
      for (const block of (doc.blocks || [])) {
        if (!block.bbox || !block.text) continue;
        if (['header', 'footer', 'pageNumber', 'ref', 'formula'].includes(block.type)) continue;
        if (metadata && metadata.isInsideLargeVisual && metadata.isInsideLargeVisual(block, doc)) continue;
        re.lastIndex = 0;
        let match;
        while ((match = re.exec(block.text))) {
          const kind = /^table/i.test(match[1]) ? 'table' : 'figure';
          const number = String(match[2]).replace(/^s/i, 'S');
          const key = kind + ':' + number.toLowerCase();
          const caption = String(block.text).slice(match.index, Math.min(block.text.length, match.index + 320)).replace(/\s+/g, ' ').trim();
          if (!caption) continue;
          const isCaptionType = ['caption', 'tableCaption'].includes(block.type);
          const atStart = match.index <= 8;
          // 普通文档只接受图注类型或位于块首的标题；补充材料允许图内文字被并入同一段落。
          if (!isCaptionType && !supplemental && !atStart) continue;
          const bbox = PR.DocumentModel.bboxForTextRange(block, match.index, Math.min(caption.length, 240)) || block.bbox;
          candidates.push({
            key, kind, number, caption, block, bbox,
            page: block.page,
            order: block.order != null ? block.order : 0,
            index: match.index,
            score: (isCaptionType ? 4 : 0) + (atStart ? 2 : 0) + (supplemental ? 1 : 0) + Math.min(caption.length, 240) / 1000
          });
        }
      }
      let list = candidates;
      if (supplemental) {
        // 补充材料优先只取 S 系列，避免把正文里的 “Related to Figure 1” 当目录。
        const sOnly = list.filter((item) => /^S/i.test(item.number));
        if (sOnly.length) list = sOnly;
      }
      const byKey = new Map();
      for (const item of list) {
        const existing = byKey.get(item.key);
        if (!existing || item.score > existing.score) byKey.set(item.key, item);
      }
      let selected = [...byKey.values()].sort((a, b) =>
        (a.page - b.page) || (a.order - b.order) || (a.index - b.index));
      if (!selected.length) selected = this.graphicsPageFallback(doc);
      return selected.map((item, index) => {
        const fullCaption = item.caption || (item.kind + ' ' + item.number);
        const targetText = fullCaption.length > 120
          ? fullCaption.slice(0, 120).replace(/\s+\S*$/, '')
          : fullCaption;
        const display = fullCaption.length > 150 ? fullCaption.slice(0, 150) + '…' : fullCaption;
        return {
          id: 'toc-graphics-' + (item.key || index),
          blockId: item.block ? item.block.id : null,
          text: display,
          targetText,
          numbered: false,
          manual: false,
          graphics: true,
          captionKind: item.kind,
          figureNumber: item.number,
          page: item.page,
          bbox: Object.assign({}, item.bbox),
          fontSize: this.medianBodyFont * 1.2,
          order: item.order != null ? item.order : index,
          level: 1,
          headingType: false,
          emphasized: true,
          children: [],
          parentId: null
        };
      });
    }

    // 没有可读图注时，用整页大图作为目录兜底；仍不做字号猜测。
    graphicsPageFallback(doc) {
      const byPage = new Map();
      for (const visual of (doc.largeVisuals || [])) {
        if (!byPage.has(visual.page)) byPage.set(visual.page, []);
        byPage.get(visual.page).push(visual.bbox);
      }
      for (const im of (doc.images || [])) {
        if (!byPage.has(im.page)) byPage.set(im.page, []);
        byPage.get(im.page).push(im.bbox);
      }
      const out = [];
      for (const [page, rects] of [...byPage.entries()].sort((a, b) => a[0] - b[0])) {
        const union = PR.Coord.union(rects.map((r) => ({ left: r.x, top: r.y, width: r.w, height: r.h })));
        out.push({
          key: 'page:' + page,
          kind: 'plate',
          number: String(page),
          caption: '图版 · 第 ' + page + ' 页',
          page,
          bbox: { x: union.left, y: union.top, w: union.width, h: union.height },
          order: 0,
          index: 0
        });
      }
      return out;
    }

    collectCandidates(doc, blocks, metadata, figureCaptions) {
      const candidates = [];
      const bodyName = metadata ? metadata.bodyFontName(doc) : '';
      for (const block of blocks) {
        const text = String(block.text || '').replace(/\s+/g, ' ').trim();
        if (!text || text.length > 100 || text.length < 3) continue; // 物理长度过滤
        if (this.isShreddedLetters(text)) continue;
        if (metadata && metadata.isPageMarginalText(block, doc)) continue;
        if (metadata && metadata.isFigureText(block, doc)) continue;
        if (metadata && metadata.isInsideLargeVisual && metadata.isInsideLargeVisual(block, doc)) continue;

        const font = this.fontOf(block);
        const headingType = ['heading', 'h1', 'h2', 'h3'].includes(block.type);
        const emphasized = metadata
          ? metadata.isEmphasized(block, doc) || (block.fontName && bodyName && block.fontName !== bodyName)
          : !!block.bold;
        // 前置区只过滤“非结构标题、非强调”的正文；标题块可位于页面上部。
        if (block.page === 1 && block.bbox.y < PR.DocumentModel.pageDims(doc, block.page).H * 0.34 && !headingType && !emphasized) continue;
        // 主阈值 >1.2× 正文字号；结构 Heading 或 bold/非正文字体作为辅助标题信号。
        if (!(font >= this.minFont || headingType || (emphasized && font >= this.medianBodyFont * 0.98))) continue;
        const dims = PR.DocumentModel.pageDims(doc, block.page);
        // 通栏正文行不参与；图注上方短标签用 caption block 的 y 物理剔除。
        if (!headingType && block.bbox.w >= dims.W * 0.92) continue;
        if (headingType && (figureCaptions.get(block.page) || []).some((cy) => block.bbox.y < cy && cy - block.bbox.y < dims.H * 0.72)) continue;
        if (!headingType && (figureCaptions.get(block.page) || []).some((cy) => block.bbox.y < cy && cy - block.bbox.y < dims.H * 0.5)) continue;

        const level = block.type === 'h1' || block.type === 'heading' ? 1
          : block.type === 'h2' ? 2
            : block.type === 'h3' ? 3
              : block.level != null ? block.level
                : (emphasized && font <= this.medianBodyFont * 1.3 ? 1 : 2);
        candidates.push({
          id: 'toc-' + block.id,
          blockId: block.id,
          text,
          manual: false,
          page: block.page,
          bbox: Object.assign({}, block.bbox),
          fontSize: font,
          order: block.order != null ? block.order : 0,
          level: PR.clamp(level, 1, 6),
          headingType,
          emphasized,
          children: [],
          parentId: null
        });
      }
      return candidates;
    }

    /** 连续单字符片段（如 “a r t i c l e i n f o”）是版面噪声，不是标题。 */
    isShreddedLetters(text) {
      const words = String(text || '').split(/\s+/).filter(Boolean);
      if (words.length < 4) return false;
      return words.filter((w) => w.length <= 1).length / words.length > 0.5;
    }

    /** 兼容旧调用：物理过滤已不再依赖文本正则。 */
    acceptUnnumberedShape(block, text, dims, headingType, figureCaptions, options) {
      return String(text || '').length <= 100 && !this.isShreddedLetters(text);
    }

    fontClusterFallback(doc, blocks, metadata) {
      const excludedTypes = new Set(['header', 'footer', 'pageNumber', 'journalMeta', 'ref', 'caption',
        'tableCaption', 'figure', 'table', 'formula', 'title', 'author', 'authors', 'affiliation', 'keywords', 'abstract']);
      const eligible = blocks.filter((b) => {
        if (!b.text || !b.bbox || b.text.length > 100 || b.text.length < 3) return false;
        if (this.isShreddedLetters(b.text)) return false;
        if (excludedTypes.has(b.type)) return false;
        if (metadata && metadata.isPageMarginalText(b, doc)) return false;
        if (metadata && metadata.isFigureText(b, doc)) return false;
        if (metadata && metadata.isInsideLargeVisual && metadata.isInsideLargeVisual(b, doc)) return false;
        return true;
      });
      const byPage = new Map();
      for (const block of eligible) {
        if (!byPage.has(block.page)) byPage.set(block.page, []);
        byPage.get(block.page).push(block);
      }
      const captionYs = this.figureCaptionYs(doc);
      const nodes = [];
      for (const [page, pageBlocks] of byPage) {
        const dims = PR.DocumentModel.pageDims(doc, page);
        const fontSizes = [...new Set(pageBlocks
          .filter((b) => this.fontOf(b) > this.medianBodyFont && b.bbox.w < dims.W * 0.92)
          .map((b) => +this.fontOf(b).toFixed(2)))]
          .sort((a, b) => b - a)
          .slice(0, 3);
        if (!fontSizes.length) continue;
        for (const block of pageBlocks) {
          const font = +this.fontOf(block).toFixed(2);
          const rank = fontSizes.indexOf(font);
          if (rank < 0 || block.bbox.w >= dims.W * 0.92) continue;
          const text = String(block.text || '').replace(/\s+/g, ' ').trim();
          if (captionYs.get(page) && captionYs.get(page).some((cy) => block.bbox.y < cy && cy - block.bbox.y < dims.H * 0.7)) continue;
          nodes.push({
            id: 'toc-fb-' + block.id,
            blockId: block.id,
            text,
            manual: false,
            page,
            bbox: Object.assign({}, block.bbox),
            fontSize: font,
            order: block.order != null ? block.order : 0,
            level: Math.min(6, rank + 1),
            headingType: ['heading', 'h1', 'h2', 'h3'].includes(block.type),
            children: [],
            parentId: null
          });
        }
      }
      return nodes;
    }

    collectManualNodes(doc) {
      const entries = Array.isArray(doc.tocManual) ? doc.tocManual : [];
      const nodes = [];
      for (const entry of entries) {
        if (!entry || !entry.text || !entry.bbox) continue;
        const block = (doc.blocks || []).find((b) => b.id === entry.blockId);
        nodes.push({
          id: 'toc-manual-' + entry.id,
          blockId: entry.blockId || null,
          text: String(entry.text).slice(0, 160),
          numbered: false,
          manual: true,
          page: Number(entry.page) || 1,
          bbox: Object.assign({}, entry.bbox),
          fontSize: this.medianBodyFont * 1.2,
          order: block && block.order != null ? block.order : 1e6,
          level: PR.clamp(Number(entry.level) || 1, 1, 3),
          headingType: false,
          children: [],
          parentId: null
        });
      }
      return nodes;
    }

    figureCaptionYs(doc) {
      const map = new Map();
      for (const block of (doc.blocks || [])) {
        if (!['caption', 'tableCaption'].includes(block.type) || !block.bbox) continue;
        if (!map.has(block.page)) map.set(block.page, []);
        map.get(block.page).push(block.bbox.y);
      }
      return map;
    }

    // PDF 自带 Outline 优先。dest 可能是命名目标，需要 getDestination/getPageIndex 解析。
    async loadOutline(pdf) {
      this.outline = [];
      if (!pdf || typeof pdf.getOutline !== 'function') return [];
      let raw = null;
      try { raw = await pdf.getOutline(); } catch (_) { return []; }
      if (!raw || !raw.length) return [];
      let seq = 0;
      const walk = async (items, level) => {
        const nodes = [];
        for (const item of items || []) {
          let page = null;
          let bbox = null;
          try {
            let dest = item.dest;
            if (typeof dest === 'string') dest = await pdf.getDestination(dest);
            if (Array.isArray(dest)) {
              const ref = dest[0];
              const pageIndex = ref && typeof ref === 'object' ? await pdf.getPageIndex(ref)
                : (typeof ref === 'number' ? ref - 1 : null);
              if (pageIndex != null) {
                page = pageIndex + 1;
                const pageEl = this.app.viewer.pageEls[page];
                const H = pageEl ? pageEl.pageHeight : 792;
                const left = Number.isFinite(dest[2]) ? dest[2] : 0;
                const top = Number.isFinite(dest[3]) ? H - dest[3] : 0;
                bbox = { x: left, y: Math.max(0, top), w: pageEl ? Math.max(80, pageEl.pageWidth - left) : 500, h: 24 };
              }
            }
          } catch (_) {}
          const children = await walk(item.items || [], level + 1);
          if (page && item.title) {
            nodes.push({
              id: 'toc-outline-' + (++seq),
              text: String(item.title).replace(/\s+/g, ' ').trim(),
              page,
              bbox,
              level,
              outline: true,
              manual: false,
              headingType: true,
              emphasized: true,
              fontSize: this.medianBodyFont * 1.2,
              order: 0,
              children,
              parentId: null
            });
          } else if (children.length) {
            nodes.push(...children);
          }
        }
        return nodes;
      };
      this.outline = await walk(raw, 1);
      return this.outline;
    }

    rebuildFlat(nodes, parentId) {
      for (const node of nodes) {
        node.parentId = parentId || null;
        node.children = node.children || [];
        this.flat.push(node);
        this.byId.set(node.id, node);
        this.rebuildFlat(node.children, node.id);
      }
    }

    appendManualRoots(doc) {
      const manual = this.collectManualNodes(doc);
      this.manualCount = manual.length;
      if (!manual.length) return;
      const keys = new Set(this.flat.map((n) => n.page + '|' + n.text.toLowerCase()));
      for (const node of manual) {
        if (keys.has(node.page + '|' + node.text.toLowerCase())) continue;
        node.parentId = null;
        this.tree.push(node);
        this.flat.push(node);
        this.byId.set(node.id, node);
        this.flat.sort((a, b) => (a.page - b.page) || (a.order - b.order));
      }
    }

    finalizeOutlineTree() {
      // Outline 已给出层级；仅保留有 page 的节点，避免点击落在无效目标。
      const prune = (nodes) => nodes.filter((n) => n.page).map((n) => {
        n.children = prune(n.children || []);
        return n;
      });
      this.tree = prune(this.tree);
      this.flat = [];
      this.byId.clear();
      this.rebuildFlat(this.tree, null);
      this.manualCount = this.flat.filter((n) => n.manual).length;
    }

    stripRunningHeaders(candidates) {
      const pageSets = new Map();
      for (const candidate of candidates) {
        const key = candidate.text.toLowerCase();
        if (!pageSets.has(key)) pageSets.set(key, new Set());
        pageSets.get(key).add(candidate.page);
      }
      const running = new Set([...pageSets].filter(([, pages]) => pages.size >= 3).map(([key]) => key));
      return candidates.filter((candidate) => !running.has(candidate.text.toLowerCase()));
    }

    mergeFragments(candidates) {
      const merged = [];
      for (const candidate of candidates) {
        const prev = merged[merged.length - 1];
        const prevBottom = prev ? prev.bbox.y + prev.bbox.h : 0;
        const sameColumnOrOverlap = prev && (
          Math.min(prev.bbox.x + prev.bbox.w, candidate.bbox.x + candidate.bbox.w) - Math.max(prev.bbox.x, candidate.bbox.x) > 2
          || Math.abs(prev.bbox.x - candidate.bbox.x) < 12
        );
        const likelyFragment = prev
          && prev.page === candidate.page
          && sameColumnOrOverlap
          && !prev.manual
          && !candidate.manual
          && prev.emphasized === candidate.emphasized
          && Math.abs(prev.fontSize - candidate.fontSize) < 1.2
          && candidate.bbox.y - prevBottom < candidate.fontSize * 1.5
          && prev.text.length < 100
          && candidate.text.length <= 100;
        if (likelyFragment) {
          prev.text = (prev.text + ' ' + candidate.text).replace(/\s+/g, ' ').trim();
          const x = Math.min(prev.bbox.x, candidate.bbox.x);
          const y = Math.min(prev.bbox.y, candidate.bbox.y);
          const x2 = Math.max(prev.bbox.x + prev.bbox.w, candidate.bbox.x + candidate.bbox.w);
          const y2 = Math.max(prev.bbox.y + prev.bbox.h, candidate.bbox.y + candidate.bbox.h);
          prev.bbox = { x, y, w: x2 - x, h: y2 - y };
          prev.blockIds = (prev.blockIds || [prev.blockId]).concat(candidate.blockId);
          continue;
        }
        merged.push(candidate);
      }
      return merged;
    }

    dedupeCandidates(nodes) {
      const seen = new Set();
      return (nodes || []).filter((node) => {
        const key = node.page + '|' + String(node.text || '').toLowerCase();
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
    }

    median(values) {
      const list = (values || []).filter((n) => n > 0).sort((a, b) => a - b);
      return list.length ? list[Math.floor(list.length / 2)] : 9;
    }

    fontOf(block) {
      const line = block && block.lines && block.lines[0];
      return Number(block.fontSize || (line && (line.fontSize || line.h)) || PR.PdfText.FS[block.type] || 9) || 9;
    }

    node(id) { return this.byId.get(id) || null; }

    ancestors(node) {
      const out = [];
      let current = node;
      while (current && current.parentId) {
        current = this.byId.get(current.parentId);
        if (current) out.unshift(current);
      }
      return out;
    }
  }

  PR.TocService = TocService;
})();
