/* ============================================================
 * Papereader · core/document-model.js
 * 消费段：把 Docling/MinerU/GROBID 或浏览器降级结果统一为
 * Document → Page → Block。这里只做“逻辑模型”后处理，不重排 PDF。
 * ============================================================ */
(function () {
  'use strict';

  const Model = {
    pageDims(doc, pageNum) {
      const page = (doc.pages || []).find((p) => p.page === pageNum) || (doc.pages || [])[0] || { width: 612, height: 792 };
      return { W: page.width || 612, H: page.height || 792 };
    },

    ingest(raw, source, id) {
      const pages = (raw.pages || []).map((p) => ({ page: p.page, width: p.width || 612, height: p.height || 792 }));
      if (!pages.length) pages.push({ page: 1, width: 612, height: 792 });
      const byPage = {};
      for (const p of pages) byPage[p.page] = p;

      const blocks = (raw.blocks || []).map((b, index) => {
        const page = byPage[b.page] || pages[0];
        let bbox = b.bbox || { x: 36, y: 36, w: 240, h: 18 };
        if (raw.coordSystem === 'mineru1000') bbox = PR.Coord.normalizeMineru(bbox, page.width, page.height);
        return {
          id: b.id || ('b-p' + b.page + '-' + String(index).padStart(3, '0')),
          page: b.page || 1,
          type: b.type || 'p',
          bbox,
          column: b.column != null ? b.column : null,
          order: b.order != null ? b.order : index,
          confidence: b.confidence != null ? b.confidence : 0.9,
          bold: !!b.bold,
          color: b.color || null,
          fontName: b.fontName || '',
          level: b.level != null ? b.level : null,
          sectionPath: b.sectionPath || [],
          paragraphId: b.paragraphId || b.id || ('b-p' + b.page + '-' + index),
          captionFor: b.captionFor || null,
          refNumber: b.refNumber != null ? b.refNumber : null,
          isFullWidth: !!b.isFullWidth,
          isSidebar: !!b.isSidebar,
          boxGroup: b.boxGroup || null,
          text: b.text || '',
          fontSize: b.fontSize || PR.PdfText.FS[b.type] || PR.PdfText.FS.p,
          entries: b.entries || null,
          title: b.title || null,
          latex: b.latex || '',
          doi: b.doi || '',
          url: b.url || '',
          isDuplicate: !!b.isDuplicate,
          duplicateOf: b.duplicateOf != null ? b.duplicateOf : null,
          manual: false,
          lines: []
        };
      });

      for (const im of (raw.images || [])) {
        blocks.push({
          id: im.id || PR.uid(), page: im.page, type: 'figure', bbox: im.bbox,
          column: im.isFullWidth ? 'full' : null, order: 999, confidence: im.placeholder ? 0.72 : 0.9,
          sectionPath: [], paragraphId: null, captionFor: null, refNumber: null,
          isFullWidth: !!im.isFullWidth, isSidebar: false, boxGroup: im.figureGroup || null,
          text: im.caption || '', caption: im.caption || '', src: im.src || null,
          placeholder: !!im.placeholder, figureGroup: im.figureGroup || null, manual: false, lines: []
        });
      }

      const doc = {
        id,
        pages,
        blocks,
        images: (raw.images || []).map((im) => Object.assign({}, im)),
        references: (raw.references || []).map((r) => Object.assign({}, r)),
        citationMarkers: (raw.citationMarkers || []).map((m) => Object.assign({}, m)),
        links: raw.links || [],
        source,
        backendMeta: raw.metadata || null,
        layout: {},
        translations: {}
      };
      this.postProcess(doc);
      return doc;
    },

    // 浏览器实验解析曾用符号正则猜公式；这些块不是后端结构化 formula。
    // 打开旧缓存/新导入时统一降级为普通文本，避免误裁公式层。
    sanitizeBrowserHeuristics(doc) {
      if (!doc || doc.source !== 'pdf-browser-experimental') return 0;
      let changed = 0;
      for (const block of (doc.blocks || [])) {
        if (block.type !== 'formula') continue;
        block.type = 'p';
        block.confidence = Math.min(Number(block.confidence) || 0.55, 0.55);
        changed++;
      }
      if (changed) PR.diag && PR.diag('[doc:sanitize-formula-heuristics]', { changed });
      return changed;
    },

    postProcess(doc) {
      this.sanitizeBrowserHeuristics(doc);
      this.markFullWidth(doc);
      this.assignColumns(doc);
      this.mergeGlossary(doc);
      this.orderStructured(doc);
      this.assignSectionPaths(doc);
      this.bindCaptions(doc);
      this.dedupReferences(doc);
      this.mapCitationMarkers(doc);
      this.computeColsPerPage(doc);
      this.computeLayout(doc);
      doc.figures = doc.images;
    },

    markFullWidth(doc) {
      for (const b of doc.blocks) {
        const { W } = this.pageDims(doc, b.page);
        if (b.bbox && b.bbox.w > 0.85 * W) { b.isFullWidth = true; b.column = 'full'; }
      }
    },

    assignColumns(doc) {
      for (const b of doc.blocks) {
        if (b.isFullWidth || b.type === 'figure') continue;
        const { W } = this.pageDims(doc, b.page);
        const cx = b.bbox.x + b.bbox.w / 2;
        const bodyish = !PR.HIDDEN_TYPES.includes(b.type) && !PR.FRONT_TYPES.includes(b.type) && b.type !== 'footnote' && b.type !== 'ref';
        if (bodyish && b.bbox.w < 0.22 * W && cx > 0.62 * W) {
          b.isSidebar = true;
          b.column = 'side';
        } else if (PR.FRONT_TYPES.includes(b.type)) {
          b.column = 'full';
        } else if (PR.HIDDEN_TYPES.includes(b.type) || b.type === 'footnote' || b.type === 'ref') {
          b.column = 'full';
        } else {
          b.column = cx < W / 2 ? 0 : 1;
        }
      }
    },

    orderStructured(doc) {
      const rank = (b) => {
        if (PR.FRONT_TYPES.includes(b.type)) return 0;
        if (b.isSidebar) return 4;
        if (PR.HIDDEN_TYPES.includes(b.type) || b.type === 'footnote') return 5;
        if (b.isFullWidth || b.column === 'full') return 3;
        return b.column === 1 ? 2 : 1;
      };
      doc.blocks.sort((a, b) => (a.page - b.page) || (rank(a) - rank(b)) || (a.bbox.y - b.bbox.y) || (a.bbox.x - b.bbox.x));
      doc.blocks.forEach((b, i) => { b.order = i; });
    },

    mergeGlossary(doc) {
      const groups = {};
      for (const b of doc.blocks) {
        if (b.type === 'glossary' && b.boxGroup) (groups[b.boxGroup] = groups[b.boxGroup] || []).push(b);
      }
      for (const key of Object.keys(groups)) {
        const parts = groups[key].sort((a, b) => a.page - b.page);
        if (parts.length < 2) continue;
        const head = parts[0];
        const allEntries = [];
        const mergedPages = [];
        for (const part of parts) {
          allEntries.push(...(part.entries || []));
          mergedPages.push(part.page);
          if (part !== head) part.mergedInto = head.id;
        }
        head.entries = allEntries;
        head.mergedPages = mergedPages;
        head.mergedText = 'Glossary（跨页合并 p.' + mergedPages.join(' + p.') + '）';
      }
    },

    assignSectionPaths(doc) {
      const stack = [];
      for (const b of doc.blocks) {
        if (['heading', 'h1', 'h2', 'h3'].includes(b.type)) {
          const level = b.level || (b.type === 'h1' || b.type === 'heading' ? 1 : b.type === 'h2' ? 2 : 3);
          while (stack.length && stack[stack.length - 1].level >= level) stack.pop();
          stack.push({ level, text: b.text });
        }
        b.sectionPath = stack.map((s) => s.text);
      }
    },

    bindCaptions(doc) {
      const figures = doc.blocks.filter((b) => b.type === 'figure');
      const captionBlocks = doc.blocks.filter((b) => ['caption', 'tableCaption'].includes(b.type));
      for (const cap of captionBlocks) {
        if (cap.captionFor) continue;
        const m = (cap.text || '').match(/^(?:fig(?:ure)?\.?\s*|table\s*)(\d+)/i);
        if (!m) continue;
        const isTable = /^table/i.test(cap.text);
        let best = null;
        let bestDist = Infinity;
        for (const fig of figures) {
          if (isTable) continue;
          if (fig.figureGroup && cap.figureNumber && fig.figureGroup !== 'fig' + cap.figureNumber) continue;
          const pageDist = fig.page - cap.page;
          if (pageDist < 0 || pageDist > 2) continue; // 图注优先同页/后续 1–2 页
          const ay = fig.bbox.y + fig.bbox.h;
          const dist = Math.abs(ay - cap.bbox.y) + pageDist * 900;
          if (dist < bestDist) { bestDist = dist; best = fig; }
        }
        if (best && bestDist < 1000) {
          cap.captionFor = best.id;
          best.caption = cap.text;
          cap.figureNumber = +m[1];
          if (best.figureGroup) {
            for (const fig of figures) if (fig.figureGroup === best.figureGroup) fig.caption = cap.text;
            for (const im of doc.images) if (im.figureGroup === best.figureGroup) im.caption = cap.text;
          }
        }
      }
      // 引擎已给 captionFor 的，反向填入图片
      for (const cap of captionBlocks) {
        if (!cap.captionFor) continue;
        const fig = doc.blocks.find((b) => b.id === cap.captionFor);
        if (fig) fig.caption = cap.text;
      }
      for (const im of doc.images) {
        if (im.caption) continue;
        const cap = captionBlocks.find((c) => c.captionFor === im.id);
        if (cap) im.caption = cap.text;
        else if (im.figureGroup) {
          const cap2 = captionBlocks.find((c) => (c.text || '').toLowerCase().includes('figure ' + String(im.figureGroup).replace(/\D/g, '') + '.'));
          if (cap2) im.caption = cap2.text;
        }
      }
      // 同一跨页图的多个 part 共享 caption
      for (const im of doc.images) {
        if (!im.caption && im.figureGroup) {
          const sibling = doc.images.find((x) => x.figureGroup === im.figureGroup && x.caption);
          if (sibling) im.caption = sibling.caption;
        }
      }
    },

    referenceKey(ref) {
      const firstAuthor = String(ref.authors || ref.rawText || '')
        .split(/[,;]/)[0]
        .split(/\s+/)
        .slice(-1)[0] || '';
      return PR.normTitle(firstAuthor) + '|' + String(ref.year || '') + '|' + PR.normTitle(ref.title).slice(0, 48);
    },

    dedupReferences(doc) {
      const seen = new Map();
            // 参考文献编号强清洗：正文 [1] 与文末 “1.” / “[1]” / 多空格必须统一成纯数字 key
      for (const ref of (doc.references || [])) {
        const rawNumber = ref.refNumber != null ? ref.refNumber : ref.id;
        ref.refNumberRaw = ref.refNumberRaw != null ? ref.refNumberRaw : rawNumber;
        const normalized = this.cleanRefNum(rawNumber);
        if (!isNaN(normalized)) ref.refNumber = normalized;
        if (PR.DEBUG_CITATIONS && (isNaN(normalized) || String(rawNumber) !== String(normalized))) {
          PR.diag('[ref:normalize]', { id: ref.id, rawNumber, normalized: isNaN(normalized) ? 'NaN' : normalized, title: String(ref.title || '').slice(0, 50) });
        }
      }
      for (const ref of (doc.references || [])) {
        const key = this.referenceKey(ref);
        if (!key.replace(/\|/g, '')) { ref.isDuplicate = false; continue; }
        if (seen.has(key)) {
          const canonical = seen.get(key);
          ref.isDuplicate = true;
          ref.duplicateOf = canonical.id;
          ref.refNumber = canonical.refNumber != null ? canonical.refNumber : canonical.id;
        } else {
          ref.isDuplicate = false;
          ref.duplicateOf = null;
          if (ref.refNumber == null) ref.refNumber = ref.id;
          const numeric = this.cleanRefNum(ref.refNumber);
          if (!isNaN(numeric)) ref.refNumber = numeric;
          seen.set(key, ref);
        }
      }
      // 重复条目的内部 id → 保留条目 id，供引用目标清洗
      const dupMap = {};
      for (const ref of doc.references) if (ref.isDuplicate && ref.duplicateOf != null) dupMap[ref.id] = ref.duplicateOf;

      // 将参考文献块与 references 对齐（跨页逐条定位，不按页截断）
      for (const block of doc.blocks) {
        if (block.type !== 'ref') continue;
        const rawBlockNumber = block.refNumber;
        const num = this.cleanRefNum(rawBlockNumber);
        if (!isNaN(num)) {
          block.refNumberRaw = block.refNumberRaw != null ? block.refNumberRaw : rawBlockNumber;
          block.refNumber = num;
        }
        let ref = doc.references.find((r) => r.page === block.page && this.cleanRefNum(r.refNumber) === num);
        if (!ref) ref = doc.references.find((r) => this.cleanRefNum(r.refNumber) === num);
        if (ref) {
          block.isDuplicate = !!ref.isDuplicate;
          block.duplicateOf = ref.duplicateOf;
          block.rawText = ref.rawText;
          if (!ref.bbox) ref.bbox = block.bbox;
          ref.page = ref.page || block.page;
        } else {
          // 引擎未返回 references 时，从 ref 块补建
          const raw = String(block.text || '').replace(/^\s*\[?\d+\]?[.)]?\s*/, '').trim();
          const syntheticNumber = this.cleanRefNum(block.refNumber != null ? block.refNumber : block.id);
          ref = {
            id: block.refNumber != null ? block.refNumber : block.id,
            refNumberRaw: block.refNumberRaw != null ? block.refNumberRaw : block.refNumber,
            refNumber: isNaN(syntheticNumber) ? null : syntheticNumber,
            rawText: raw,
            authors: '',
            title: raw.split('.')[0] || raw,
            year: (raw.match(/\b(19|20)\d{2}\b/) || [''])[0],
            journal: '',
            doi: block.doi || '',
            url: block.url || '',
            page: block.page,
            bbox: block.bbox,
            isDuplicate: false,
            isSynthetic: true
          };
          doc.references.push(ref);
          block.isDuplicate = false;
        }
      }
      // 二次匹配：对重复块应用 dupMap
      for (const block of doc.blocks) {
        if (block.type === 'ref' && block.duplicateOf != null && dupMap[block.duplicateOf] != null) {
          block.duplicateOf = dupMap[block.duplicateOf];
        }
      }
      doc.dupMap = dupMap;
    },

    cleanRefNum(value) {
      const normalized = String(value == null ? '' : value)
        .replace(/[０-９]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xFEE0))
        .replace(/[\[\]【】()（）]/g, ' ')
        .replace(/[.。、]/g, ' ')
        .trim();
      const m = normalized.match(/\d+/);
      return m ? +m[0] : NaN;
    },

    // 参考文献 key 一律为纯数字字符串："[1]" / " 1. " / "１" → "1"
    refKey(value) {
      const n = this.cleanRefNum(value);
      return isNaN(n) ? '' : String(n);
    },

    splitCompoundRefs(text) {
      const inner = String(text)
        .replace(/[\[\]【】]/g, '')
        .replace(/[，；;]/g, ',')
        .replace(/[–—−]/g, '-')
        .trim();
      const out = [];
      for (const rawPart of inner.split(',')) {
        const part = rawPart.trim();
        const range = part.match(/^(\d+)\s*-\s*(\d+)$/);
        if (range) {
          const a = +range[1];
          const b = +range[2];
          for (let i = Math.min(a, b); i <= Math.max(a, b); i++) out.push(i);
        } else if (/^\d+$/.test(part)) {
          out.push(+part);
        }
      }
      return [...new Set(out)];
    },

    mapCitationMarkers(doc) {
      const canonicalNumbers = new Set(
        (doc.references || [])
          .filter((r) => !r.isDuplicate)
          .map((r) => this.cleanRefNum(r.refNumber != null ? r.refNumber : r.id))
          .filter((n) => !isNaN(n))
      );
      const dupMap = doc.dupMap || {};
      for (const marker of (doc.citationMarkers || [])) {
        if (!marker.rawTargetRefIds) marker.rawTargetRefIds = [...(marker.targetRefIds || [])];
        if ((!marker.targetRefIds || !marker.targetRefIds.length) && marker.text) {
          marker.targetRefIds = this.splitCompoundRefs(marker.text);
        }
        if (!marker.paragraphId) {
          const paragraph = this.findParagraphAt(doc, marker);
          if (paragraph) {
            marker.paragraphId = paragraph.id;
            if (marker.page == null) marker.page = paragraph.page;
            if (!marker.bbox) marker.bbox = paragraph.bbox;
          }
        }
        if (!marker.bbox && marker.paragraphId) {
          const paragraph = doc.blocks.find((b) => b.id === marker.paragraphId);
          if (paragraph) marker.bbox = paragraph.bbox;
        }
        if (marker.page == null && marker.bbox) {
          const paragraph = doc.blocks.find((b) => b.bbox === marker.bbox);
          if (paragraph) marker.page = paragraph.page;
        }
        if (marker.charStart == null && marker.paragraphId) {
          const paragraph = doc.blocks.find((b) => b.id === marker.paragraphId);
          if (paragraph) {
            const idx = String(paragraph.text || '').indexOf(marker.text);
            marker.charStart = idx >= 0 ? idx : 0;
            marker.charEnd = marker.charStart + String(marker.text || '').length;
          }
        }
        const rawIds = [...(marker.targetRefIds || [])];
        const normalizedIds = rawIds
          .map((id) => this.cleanRefNum(id))
          .map((id) => dupMap[id] != null ? this.cleanRefNum(dupMap[id]) : id)
          .filter((id) => !isNaN(id));
        const mappedIds = [...new Set(normalizedIds.filter((id) => canonicalNumbers.has(id)))];
        const droppedIds = [...new Set(normalizedIds.filter((id) => !canonicalNumbers.has(id)))];
        if (PR.DEBUG_CITATIONS && (droppedIds.length || rawIds.some((id) => String(id) !== String(this.cleanRefNum(id))))) {
          PR.diag('[map:marker]', {
            marker: marker.id,
            rawText: marker.text,
            rawTargets: rawIds,
            cleanedTargets: normalizedIds,
            droppedTargets: droppedIds,
            canonicalRefKeys: [...canonicalNumbers]
          });
        }
        marker.targetRefIds = mappedIds;
        marker.droppedTargetIds = droppedIds;
        if (!marker.source) marker.source = 'unknown';
        if (marker.confidence == null) marker.confidence = 0.6;
        marker.unmatched = !marker.url && !marker.dest && marker.targetRefIds.length === 0;
        if (marker.calibrated == null) marker.calibrated = false;
      }
      doc.citationMarkers = (doc.citationMarkers || []).filter((m) => m.text && m.bbox);
    },

    findParagraphAt(doc, marker) {
      if (marker.page == null || !marker.bbox) return null;
      return doc.blocks
        .filter((b) => b.page === marker.page && PR.PARAGRAPH_TYPES.includes(b.type) && b.text)
        .sort((a, b) => {
          const ax = Math.abs(a.bbox.x - marker.bbox.x) + Math.abs(a.bbox.y - marker.bbox.y);
          const bx = Math.abs(b.bbox.x - marker.bbox.x) + Math.abs(b.bbox.y - marker.bbox.y);
          return ax - bx;
        })[0] || null;
    },

    // 字典候选只知道“段落 + 字符偏移”，映射到文本行 bbox 供 TextLayer 吸附使用。
    // 这样 TextSnap 的“最近匹配”不会被整段巨大 bbox 误导向其他 occurrence。
    bboxForTextRange(block, start, length) {
      if (!block || !Array.isArray(block.lines) || !block.lines.length) return null;
      const boxes = [];
      let cursor = 0;
      for (const line of block.lines) {
        const lineText = String(line.text || '');
        const lineStart = cursor;
        const lineEnd = cursor + lineText.length;
        if (lineEnd > start && lineStart < start + length) {
          boxes.push({
            x: line.x != null ? line.x : block.bbox.x,
            y: line.top != null ? line.top : block.bbox.y,
            w: line.w != null ? line.w : block.bbox.w,
            h: line.h != null ? line.h : block.bbox.h
          });
        }
        cursor = lineEnd + 1;
      }
      if (!boxes.length) return null;
      const x = Math.min(...boxes.map((b) => b.x));
      const y = Math.min(...boxes.map((b) => b.y));
      const x2 = Math.max(...boxes.map((b) => b.x + b.w));
      const y2 = Math.max(...boxes.map((b) => b.y + b.h));
      return { x, y, w: x2 - x, h: y2 - y };
    },

    computeColsPerPage(doc) {
      doc.colsPerPage = {};
      for (const page of doc.pages) {
        const cols = new Set(doc.blocks.filter((b) => b.page === page.page && (b.column === 0 || b.column === 1)).map((b) => b.column));
        doc.colsPerPage[page.page] = cols.size || 1;
      }
    },

    computeLayout(doc) {
      const low = doc.blocks.filter((b) => b.confidence < PR.LOW_CONF);
      const avg = doc.blocks.length ? doc.blocks.reduce((sum, b) => sum + b.confidence, 0) / doc.blocks.length : 0;
      const sources = {};
      for (const m of (doc.citationMarkers || [])) sources[m.source] = (sources[m.source] || 0) + 1;
      doc.layout = {
        source: doc.source,
        blockCount: doc.blocks.length,
        lowConf: low.length,
        avgConf: +avg.toFixed(2),
        colsPerPage: doc.colsPerPage || {},
        refDuplicates: (doc.references || []).filter((r) => r.isDuplicate).length,
        corrections: (doc.citationMarkers || []).filter((m) => m.manual).length,
        calibrated: (doc.citationMarkers || []).filter((m) => m.calibrated).length,
        citationSources: sources
      };
      return doc.layout;
    },

    materializeParagraphs(doc) {
      return (doc.blocks || [])
        .filter((b) => PR.PARAGRAPH_TYPES.includes(b.type) && b.text && !b.mergedInto && b.type !== 'ref')
        .map((b) => ({ id: b.id, page: b.page, type: b.type, text: b.text, bbox: b.bbox, order: b.order, sectionPath: b.sectionPath || [] }));
    },

    // AI 全文 Prompt 与 [Block_N] 引用共用的稳定索引；不持久化、不改变 PDF 文本层。
    aiContextBlocks(doc) {
      const excluded = new Set(['header', 'footer', 'pageNumber', 'journalMeta', 'ref', 'figure', 'table', 'formula']);
      return (doc && doc.blocks || [])
        .filter((b) => b.bbox && b.text && !excluded.has(b.type))
        .sort((a, b) => (a.page - b.page) || ((a.order != null ? a.order : 0) - (b.order != null ? b.order : 0)) || (a.bbox.y - b.bbox.y))
        .map((block, index) => ({ index: index + 1, label: 'Block_' + (index + 1), block }));
    },

    // TXT / Markdown → 单栏 PDF 逻辑块（没有原版式，因此生成一份新 PDF 再用三层读）
    textToStructured(title, paragraphs) {
      const W = 612;
      const H = 792;
      const margin = 52;
      const fs = 10.5;
      const colW = W - margin * 2;
      const pages = [{ page: 1, width: W, height: H }];
      const blocks = [];
      let page = 1;
      let y = margin;
      blocks.push({ page, type: 'title', bbox: { x: margin, y, w: colW, h: 28 }, text: title, confidence: 0.95, fontSize: 16 });
      y += 42;
      for (const p of paragraphs) {
        const fontSize = p.head ? 13 : fs;
        const lineHeight = p.head ? 19 : 15;
        const measured = PR.PdfText.measure(p.text, colW, fontSize, p.head, lineHeight);
        const height = measured.height + 5;
        if (y + height > H - margin) {
          page++;
          pages.push({ page, width: W, height: H });
          y = margin;
        }
        blocks.push({
          page,
          type: p.head ? ('h' + (p.level || 1)) : 'p',
          bbox: { x: margin, y, w: colW, h: height },
          text: p.text,
          confidence: 0.9,
          fontSize
        });
        y += height + 9;
      }
      return { pages, blocks, images: [], references: [], citationMarkers: [] };
    }
  };

  PR.DocumentModel = Model;
})();
