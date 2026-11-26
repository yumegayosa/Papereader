/* ============================================================
 * Papereader · services/citation-service.js
 * 引用路由与参考文献字典。
 * 分层识别：native_link → GROBID → TextFlow 特征 → TextLayer Range → 自检 → 人工修正。
 * 加载时构建 refMap = { "2": { page, bbox, targetId } }；
 * 正文 author-year / [x] 特征只在 TextFlow 重组后的整页文本上提取，
 * 点击热区只查 refMap / 字典，不重新扫描 PDF。
 * ============================================================ */
(function () {
  'use strict';

  // 正则只做特征提取；合法性由 refMap / authorYearIndex 字典校验。
  // 年份限定 1900–2099，支持 et al./&/and 与跨行空白。
  const AUTHOR_YEAR_RE = /\b(?:(?:(?:van|von|de|del|der|da|di|la|le)\s+){0,2})([A-ZÀ-Ý][A-Za-zÀ-ÿ'’\-]{1,40})(?:\s+(?:et\s+al\.?|&\s*[A-ZÀ-Ý][A-Za-zÀ-ÿ'’\-]{1,40}|and\s+[A-ZÀ-Ý][A-Za-zÀ-ÿ'’\-]{1,40}))?\s*,?\s*\(?\s*((?:19|20)\d{2})([a-z])?\s*\)?/g;
  // [1] [1,2] [1–3] [1 - 3, 5]
  const NUMERIC_CITATION_RE = /\[\s*(\d{1,3}(?:\s*[-–—]\s*\d{1,3})?(?:\s*[,;，；]\s*\d{1,3}(?:\s*[-–—]\s*\d{1,3})?)*)\s*\]/g;
  // 参考文献条目：“12. Author ... 2020”，仅用于构建姓+年份字典。
  const REFERENCE_ENTRY_RE = /(?:^|\n)\s*(\d{1,3})\.\s+([\s\S]{0,900}?)(?=(?:\n\s*\d{1,3}\.\s+[A-ZÀ-Ý])|\n?\s*Page\s+\d+\s+of\s+\d+|$)/g;

  class CitationService {
    constructor(app) {
      this.app = app;
      this.doc = null;
      this.byMarker = new Map();
      this.byRef = new Map();
      this.refMap = {};
      this.authorYearIndex = new Map();
      this.authorMarkers = [];
      this.textFlowMarkers = [];
      this.canonicalByNumber = new Map();
      this.scannedPages = new Map();
      this.referenceStartPage = Infinity;
      this.referenceTextScanned = new Set();
      this.stats = {};
    }

    build(doc) {
      this.doc = doc;
      // TextFlow / author-year 标记是渲染期派生数据，每次重建后由 PAGE_RENDERED 重新生成。
      doc.citationMarkers = (doc.citationMarkers || []).filter((m) => m.source !== 'author_year' && m.source !== 'text_flow');
      this.ensureReferenceCoverage(doc);
      this.byMarker.clear();
      this.byRef.clear();
      this.refMap = {};
      this.authorYearIndex.clear();
      this.authorMarkers = [];
      this.textFlowMarkers = [];
      this.scannedPages.clear();
      this.referenceTextScanned.clear();
      this.referenceStartPage = Infinity;
      this.canonicalByNumber = new Map();

      for (const ref of (doc.references || [])) {
        const number = PR.DocumentModel.cleanRefNum(ref.refNumber != null ? ref.refNumber : ref.id);
        let block = doc.blocks.find((b) => b.type === 'ref' && !b.isDuplicate && PR.DocumentModel.cleanRefNum(b.refNumber) === number);
        if (!block && ref.page) block = doc.blocks.find((b) => b.type === 'ref' && b.page === ref.page && PR.DocumentModel.cleanRefNum(b.refNumber) === number);
        const page = ref.page || (block && block.page) || 1;
        const bbox = ref.bbox || (block && block.bbox) || null;
        const item = { ref, number: isNaN(number) ? null : number, targetId: ref.isDuplicate ? ref.duplicateOf : ref.id, page, bbox, block };
        this.byRef.set(String(ref.id), item);
        if (PR.DEBUG_CITATIONS && (isNaN(number) || String(ref.refNumber) !== String(number))) {
          PR.diag('[build:ref]', {
            id: ref.id,
            rawNumber: ref.refNumberRaw != null ? ref.refNumberRaw : ref.refNumber,
            normalized: isNaN(number) ? 'NaN' : number,
            title: String(ref.title || '').slice(0, 50)
          });
        }
        if (!isNaN(number) && !ref.isDuplicate && !this.canonicalByNumber.has(String(number))) {
          this.canonicalByNumber.set(String(number), item);
          this.refMap[String(number)] = {
            pageIndex: page - 1,
            page,
            left: bbox ? bbox.x : 0,
            top: bbox ? bbox.y : 0,
            bbox,
            targetId: ref.id,
            ref
          };
        }
      }
      // PDF 原生 GoTo 链接的命名目标（如 ...CR12-DES...）携带真实参考文献编号、
      // 目标页与 XYZ 坐标；当后端 references 缺失/稀疏时，用它补出可跳转的 refMap。
      this.collectNativeDestTargets(doc);
      this.computeReferenceStartPage(doc);
      this.refMapKeys = Object.keys(this.refMap);

      for (const marker of (doc.citationMarkers || [])) {
        const numbers = [...new Set((marker.targetRefIds || []).map((n) => PR.DocumentModel.cleanRefNum(n)).filter((n) => !isNaN(n)))];
        const targets = numbers.map((n) => this.canonicalByNumber.get(String(n))).filter(Boolean);
        const resolved = targets.length > 0 || !!marker.url || !!marker.dest;
        this.byMarker.set(marker.id, { marker, targets, resolved });
        const rawTargets = marker.rawTargetRefIds && marker.rawTargetRefIds.length ? marker.rawTargetRefIds : (marker.targetRefIds || []);
        const missing = numbers.filter((n) => !this.canonicalByNumber.has(String(n)));
        if (PR.DEBUG_CITATIONS && (missing.length || rawTargets.some((id) => String(id) !== String(PR.DocumentModel.cleanRefNum(id))))) {
          PR.diag('[build:marker-target-miss]', {
            markerId: marker.id,
            rawText: marker.text,
            rawTargetIds: rawTargets,
            cleanedTargetIds: numbers,
            missingTargets: missing,
            refMapKeys: this.refMapKeys
          });
        }
      }

      // 参考文献元数据池；正文标记在 TextLayer 渲染后用 TextFlow 重组文本生成，
      // 避免 parser 文本与碎片 span 不一致导致 et al. / 跨行引用漏识别。
      this.buildAuthorYearIndex(doc);
      this.scanRenderedPages();

      const sources = {};
      for (const m of (doc.citationMarkers || [])) sources[m.source] = (sources[m.source] || 0) + 1;
      this.stats = {
        markers: (doc.citationMarkers || []).length,
        resolved: [...this.byMarker.values()].filter((x) => x.resolved).length,
        unmatched: [...this.byMarker.values()].filter((x) => !x.resolved).length,
        sources
      };
      PR.diag('[build]', {
        markers: this.stats.markers,
        refMap: this.refMapKeys.length,
        refMapKeys: this.refMapKeys,
        sources,
        unresolved: (doc.citationMarkers || []).filter((m) => {
          const entry = this.byMarker.get(m.id);
          return !entry || !entry.targets || !entry.targets.length;
        }).length
      });
    }

    nativeDestRefNumber(marker) {
      if (Number.isFinite(marker.nativeRefNumber) && marker.nativeRefNumber > 0) return marker.nativeRefNumber;
      const dest = typeof marker.dest === 'string' ? marker.dest : '';
      const match = dest.match(/\bCR(\d{1,3})\b/i);
      return match ? +match[1] : null;
    }

    collectNativeDestTargets(doc) {
      let added = 0;
      for (const marker of (doc.citationMarkers || [])) {
        if (marker.source !== 'native_link') continue;
        const number = this.nativeDestRefNumber(marker);
        if (!number) continue;
        if (!marker.targetRefIds || !marker.targetRefIds.length) marker.targetRefIds = [number];
        if (this.canonicalByNumber.has(String(number))) continue;
        const page = marker.destPage || marker.page || 1;
        const bbox = marker.destBbox ? Object.assign({}, marker.destBbox) : null;
        // 不伪造作者/标题：仅保存“PDF 原生目标”这一事实，供引用路由与跳转使用。
        const ref = {
          id: 'native-ref-' + number,
          refNumber: number,
          refNumberRaw: number,
          rawText: '',
          authors: '',
          title: '',
          year: '',
          journal: '',
          doi: '',
          url: '',
          page,
          bbox,
          isDuplicate: false,
          isSynthetic: true,
          nativeDestination: true
        };
        const item = { ref, number, targetId: ref.id, page, bbox, block: null };
        this.canonicalByNumber.set(String(number), item);
        this.refMap[String(number)] = {
          pageIndex: page - 1,
          page,
          left: bbox ? bbox.x : 0,
          top: bbox ? bbox.y : 0,
          bbox,
          targetId: ref.id,
          ref
        };
        added++;
      }
      if (added) PR.diag('[citation:native-dest-targets]', { added, total: this.refMapKeys ? this.refMapKeys.length : Object.keys(this.refMap).length });
    }

    computeReferenceStartPage(doc) {
      const nativePages = (doc.citationMarkers || [])
        .filter((m) => m.source === 'native_link' && this.nativeDestRefNumber(m) && m.destPage)
        .map((m) => +m.destPage);
      if (nativePages.length) {
        this.referenceStartPage = Math.min(...nativePages);
        return;
      }
      const refPages = (doc.blocks || [])
        .filter((b) => (b.type === 'ref' || b.type === 'reference') && b.bbox)
        .map((b) => b.page);
      this.referenceStartPage = refPages.length ? Math.min(...refPages) : Infinity;
    }

    /**
     * TextLayer 参考文献条目补全（仅在 PDF 原生 CR 目标确认的参考文献页启用）：
     * 读取 “12. Author ... Year” 的编号/首作者/年份，补入 authorYearIndex 与 refMap。
     * 这是字典兜底，不伪造不存在的作者或标题；条目标记 textFlowReference。
     */
    enrichReferencesFromTextFlow(pageEl, flow) {
      if (this.referenceTextScanned.has(pageEl.num) || pageEl.num < this.referenceStartPage) return 0;
      this.referenceTextScanned.add(pageEl.num);
      let added = 0;
      REFERENCE_ENTRY_RE.lastIndex = 0;
      let m;
      while ((m = REFERENCE_ENTRY_RE.exec(flow.text))) {
        const number = +m[1];
        const entryText = m[2].replace(/\s+/g, ' ').trim();
        if (!(number > 0 && number <= 300) || entryText.length < 8) continue;
        const surnameMatch = entryText.match(/^([A-ZÀ-Ý][A-Za-zÀ-ÿ'’\-]{1,40})/);
        const yearMatch = entryText.match(/\b(?:19|20)\d{2}\b/);
        const start = m.index + m[0].indexOf(m[1]);
        const end = Math.min(flow.text.length, m.index + m[0].length);
        const rects = PR.TextFlow.rangeRects(pageEl, flow, start, end);
        let bbox = null;
        if (rects && rects.localRects.length) {
          const first = rects.localRects[0];
          const pdf = PR.Coord.localRectToPdf(first, pageEl.viewport);
          bbox = PR.Coord.pdfRectToBbox(pdf, pageEl.pageHeight);
        }
        let item = this.canonicalByNumber.get(String(number));
        if (!item) {
          const ref = {
            id: 'ref-tf-' + number,
            refNumber: number,
            refNumberRaw: number,
            rawText: entryText.slice(0, 600),
            authors: surnameMatch ? surnameMatch[1] : '',
            title: entryText.slice(0, 180),
            year: yearMatch ? yearMatch[0] : '',
            journal: '',
            doi: (entryText.match(/\b10\.\d{4,9}\/[^\s,;]+/) || [''])[0],
            url: '',
            page: pageEl.num,
            bbox,
            isDuplicate: false,
            isSynthetic: true,
            textFlowReference: true
          };
          item = { ref, number, targetId: ref.id, page: pageEl.num, bbox, block: null };
          this.canonicalByNumber.set(String(number), item);
          this.refMap[String(number)] = {
            pageIndex: pageEl.num - 1,
            page: pageEl.num,
            left: bbox ? bbox.x : 0,
            top: bbox ? bbox.y : 0,
            bbox,
            targetId: ref.id,
            ref
          };
          this.byRef.set(String(ref.id), item);
          if (!(this.doc.references || []).some((r) => String(r.refNumber) === String(number))) {
            this.doc.references = this.doc.references || [];
            this.doc.references.push(ref);
          }
        } else {
          // 原生 CR 目标只给坐标；用 TextFlow 文本补全作者/年份/标题，不覆盖已有坐标。
          if (item.ref) {
            if (!item.ref.rawText) item.ref.rawText = entryText.slice(0, 600);
            if (!item.ref.authors && surnameMatch) item.ref.authors = surnameMatch[1];
            if (!item.ref.title) item.ref.title = entryText.slice(0, 180);
            if (!item.ref.year && yearMatch) item.ref.year = yearMatch[0];
          }
          // Fit 目标没有坐标时，用 TextFlow 条目首行补齐可闪烁/可跳转位置。
          if (!item.bbox && bbox) {
            item.bbox = bbox;
            item.page = pageEl.num;
            if (item.ref) item.ref.bbox = bbox;
            const mapItem = this.refMap[String(number)];
            if (mapItem) {
              mapItem.page = pageEl.num;
              mapItem.pageIndex = pageEl.num - 1;
              mapItem.bbox = bbox;
              mapItem.left = bbox.x;
              mapItem.top = bbox.y;
            }
          }
        }
        if (surnameMatch && yearMatch) {
          this.addAuthorYearTarget({
            surname: surnameMatch[1],
            year: yearMatch[0],
            page: item.page || pageEl.num,
            bbox: item.bbox || bbox,
            ref: item.ref,
            targetId: item.targetId,
            label: surnameMatch[1] + ', ' + yearMatch[0],
            source: 'text-flow-reference'
          });
        }
        added++;
      }
      // 新字典条目补完后，重新扫描已渲染的正文页，让 et al. 引用立即出现热区。
      if (added) {
        this.rescanBodyPages();
        PR.diag('[citation:text-flow-references]', { page: pageEl.num, entries: added, authorYearTargets: this.authorYearIndex.size });
      }
      this.refMapKeys = Object.keys(this.refMap);
      return added;
    }

    clearTextFlowMarkersOnPage(page) {
      const remove = new Set((this.doc.citationMarkers || [])
        .filter((m) => m.page === page && (m.source === 'text_flow' || m.source === 'author_year'))
        .map((m) => m.id));
      if (!remove.size) return;
      this.doc.citationMarkers = this.doc.citationMarkers.filter((m) => !remove.has(m.id));
      for (const id of remove) this.byMarker.delete(id);
      this.textFlowMarkers = this.textFlowMarkers.filter((m) => !remove.has(m.id));
      this.authorMarkers = this.authorMarkers.filter((m) => !remove.has(m.id));
    }

    rescanBodyPages() {
      if (!this.app || !this.app.viewer) return;
      for (const n of Object.keys(this.app.viewer.pageEls)) {
        const pageEl = this.app.viewer.pageEls[n];
        if (!pageEl || !pageEl.rendered || pageEl.num >= this.referenceStartPage) continue;
        this.scannedPages.delete(pageEl.num);
        // refMap 可能在参考文献页渲染后新增编号；先删除旧 TextFlow 标记，
        // 再用新字典重新生成，避免复合引用仍停留在缺失目标的旧结果。
        this.clearTextFlowMarkersOnPage(pageEl.num);
        this.scanPageText(pageEl);
        if (this.app.overlay) this.app.overlay.renderPage(pageEl.num);
      }
    }

    async warmReferencePages(maxPages) {
      if (!this.doc || !this.app || !this.app.viewer) return;
      const docId = this.doc.id;
      const pages = [...new Set((this.doc.citationMarkers || [])
        .filter((m) => m.source === 'native_link' && this.nativeDestRefNumber(m) && m.destPage)
        .map((m) => +m.destPage))]
        .sort((a, b) => a - b)
        .slice(0, maxPages || 6);
      for (const n of pages) {
        const pageEl = await this.app.viewer.ensurePage(n);
        if (!this.doc || this.doc.id !== docId) return;
        if (pageEl) this.scanPageText(pageEl);
      }
    }

    /**
     * 参考文献编号补全：
     * 只从 type=ref 的块里读取 “26. Author” 形式的行内编号，不猜测正文/年份/页码范围。
     * 补出的条目明确标记 isSynthetic，仅用于引用路由与跳转，不伪造作者或标题。
     */
    ensureReferenceCoverage(doc) {
      if (!doc || !Array.isArray(doc.references)) return 0;
      const known = new Set();
      for (const ref of doc.references) {
        const n = PR.DocumentModel.cleanRefNum(ref.refNumber != null ? ref.refNumber : ref.id);
        if (!isNaN(n)) known.add(n);
      }
      let added = 0;
      const entryRe = /(?:^|[\s;])(\d{1,3})\.\s+(?=[A-Z])/g;
      const addSynthetic = (number, block, snippet) => {
        if (!(number > 0) || number > 300 || known.has(number)) return;
        const raw = String(snippet || '').replace(/\s+/g, ' ').trim();
        const yearMatch = raw.match(/\((19|20)\d{2}\)/);
        const ref = {
          id: 'ref-auto-' + number,
          refNumber: number,
          refNumberRaw: number,
          rawText: raw.slice(0, 400),
          authors: '',
          title: raw.replace(/^\d{1,3}\.\s*/, '').slice(0, 180) || ('参考文献 ' + number),
          year: yearMatch ? yearMatch[0].replace(/[()]/g, '') : '',
          journal: '',
          doi: (raw.match(/\b10\.\d{4,9}\/[^\s,;]+/) || [''])[0],
          url: '',
          page: block.page,
          bbox: block.bbox ? Object.assign({}, block.bbox) : null,
          isDuplicate: false,
          isSynthetic: true,
          recoveredFromBlock: block.id
        };
        doc.references.push(ref);
        known.add(number);
        added++;
      };
      for (const block of (doc.blocks || [])) {
        if (block.type !== 'ref' || !block.text) continue;
        const own = PR.DocumentModel.cleanRefNum(block.refNumber != null ? block.refNumber : block.id);
        if (!isNaN(own)) addSynthetic(own, block, block.text);
        entryRe.lastIndex = 0;
        let match;
        while ((match = entryRe.exec(block.text))) {
          const number = +match[1];
          const start = match.index + match[0].indexOf(match[1]);
          addSynthetic(number, block, block.text.slice(start));
        }
      }
      if (added) PR.diag('[citation:coverage]', { added, numbers: [...known].sort((a, b) => a - b) });
      return added;
    }

    /* ---------- Author-year：参考文献字典 + 候选片段校验 ---------- */

    firstSurname(value) {
      const text = String(value || '').replace(/\s+/g, ' ').trim();
      if (!text) return '';
      const m = text.match(/^\s*([A-ZÀ-Ý][A-Za-zÀ-ÿ'’\-]{2,})/) || text.match(/\b([A-ZÀ-Ý][A-Za-zÀ-ÿ'’\-]{2,})\s*,/);
      return m ? m[1] : '';
    }

    refYear(ref) {
      const text = [ref.year, ref.rawText, ref.title, ref.authors].filter(Boolean).join(' ');
      const m = text.match(/\b(19|20)\d{2}\b/);
      return m ? m[0] : '';
    }

    normSurname(value) { return PR.normTitle(String(value || '')); }

    addAuthorYearTarget(target) {
      if (!target || !target.surname || !target.year || !target.page) return;
      const key = this.normSurname(target.surname) + '|' + target.year;
      if (!key || key === '|' || this.authorYearIndex.has(key)) return;
      this.authorYearIndex.set(key, target);
    }

    buildAuthorYearIndex(doc) {
      this.authorYearIndex.clear();
      const refBlocks = (doc.blocks || []).filter((b) => b.type === 'ref' || b.type === 'reference');
      const blockForRef = (ref) => {
        if (ref.page) {
          const b = refBlocks.find((x) => x.page === ref.page && (ref.refNumber == null || PR.DocumentModel.cleanRefNum(x.refNumber) === PR.DocumentModel.cleanRefNum(ref.refNumber)));
          if (b) return b;
        }
        return refBlocks.find((x) => x.text && String(x.text).includes(String(ref.rawText || '').slice(0, 24)));
      };
      // 1) 后端结构化 references 优先。
      for (const ref of (doc.references || [])) {
        const surname = this.firstSurname(ref.firstAuthor || ref.first_author || ref.surname || ref.authors || ref.rawText);
        const year = this.refYear(ref);
        if (!surname || !year) continue;
        const block = blockForRef(ref);
        const page = ref.page || (block && block.page);
        const bbox = ref.bbox || (block && block.bbox);
        this.addAuthorYearTarget({
          surname,
          year,
          page,
          bbox,
          ref,
          targetId: ref.id,
          label: surname + ', ' + year,
          source: 'reference-meta'
        });
      }
      // 2) 后端只给 reference blocks 时，从每条文本行提取“姓氏, 年份”近似值。
      //    这是字典兜底，不做正文全量语义判断。
      const refLineRe = /\b([A-ZÀ-Ý][A-Za-zÀ-ÿ'’\-]{2,})\s*,\s*(?:[A-Z]\.\s*)+(?:[A-Z][A-Za-zÀ-ÿ'’\-]{2,}\s*,\s*(?:[A-Z]\.\s*)+){0,8}[^.;]{0,140}?\b((?:19|20)\d{2})\b/g;
      for (const block of refBlocks) {
        const lines = block.lines && block.lines.length
          ? block.lines
          : [{ text: block.text, top: block.bbox.y, x: block.bbox.x, w: block.bbox.w, h: block.bbox.h }];
        for (const line of lines) {
          const text = String(line.text || '');
          if (!text) continue;
          refLineRe.lastIndex = 0;
          let m;
          while ((m = refLineRe.exec(text))) {
            const surname = m[1];
            const year = m[2];
            if (!surname || !year) continue;
            const bbox = {
              x: line.x != null ? line.x : block.bbox.x,
              y: line.top != null ? line.top : block.bbox.y,
              w: line.w != null ? line.w : block.bbox.w,
              h: line.h != null ? line.h : block.bbox.h
            };
            const synthetic = {
              id: 'ay-ref-' + this.normSurname(surname) + '-' + year,
              refNumber: null,
              firstAuthor: surname,
              authors: surname,
              year,
              rawText: text.slice(Math.max(0, m.index - 20), Math.min(text.length, m.index + m[0].length + 160)),
              title: text.slice(m.index, Math.min(text.length, m.index + 140)),
              page: block.page,
              bbox,
              isSynthetic: true,
              isDuplicate: false
            };
            this.addAuthorYearTarget({
              surname,
              year,
              page: block.page,
              bbox,
              ref: synthetic,
              targetId: synthetic.id,
              label: surname + ', ' + year,
              source: 'reference-block'
            });
          }
        }
      }
      PR.diag && PR.diag('[citation:author-year-index]', {
        entries: this.authorYearIndex.size,
        sample: [...this.authorYearIndex.values()].slice(0, 8).map((t) => t.label)
      });
    }

    extractAuthorYearCandidates(text, allowBare) {
      const source = String(text || '');
      const out = [];
      AUTHOR_YEAR_RE.lastIndex = 0;
      let m;
      while ((m = AUTHOR_YEAR_RE.exec(source))) {
        const name = m[1];
        const year = m[2];
        if (!name || !year) continue;
        const prefix = source.slice(Math.max(0, m.index - 24), m.index);
        const broad = /[\(\[]\s*$/.test(prefix) || /[,;]\s*$/.test(prefix) || /et\s+al|&|\band\b/i.test(m[0]);
        if (!allowBare && !broad) continue;
        out.push({ surname: name, year, text: m[0], index: m.index });
      }
      return out;
    }

    normCitationText(text) {
      return String(text || '').toLowerCase().replace(/[–—−]/g, '-').replace(/\s+/g, '');
    }

    parseCitationNumbers(raw) {
      const out = [];
      const add = (n) => {
        n = +n;
        if (n > 0 && n <= 300 && !out.includes(n)) out.push(n);
      };
      for (const part of String(raw || '').split(/\s*[,;，；]\s*/)) {
        if (!part) continue;
        const range = part.match(/^(\d{1,3})\s*[-–—]\s*(\d{1,3})$/);
        if (range) {
          const a = +range[1];
          const b = +range[2];
          if (Math.abs(b - a) <= 100) for (let n = Math.min(a, b); n <= Math.max(a, b); n++) add(n);
        } else {
          add(part);
        }
      }
      return out;
    }

    markerLocalRects(marker, pageEl) {
      if (marker.pdfRects && marker.pdfRects.length) {
        return marker.pdfRects.map((rect) => PR.Coord.pdfRectToViewport(rect, pageEl.viewport));
      }
      if (marker.bbox) return [PR.Coord.bboxToViewport(marker.bbox, pageEl.viewport, pageEl.pageHeight)];
      return [];
    }

    overlapRatio(a, b) {
      const ix = Math.max(0, Math.min(a.left + a.width, b.left + b.width) - Math.max(a.left, b.left));
      const iy = Math.max(0, Math.min(a.top + a.height, b.top + b.height) - Math.max(a.top, b.top));
      if (!ix || !iy) return 0;
      const inter = ix * iy;
      return inter / Math.max(1, Math.min(a.width * a.height, b.width * b.height));
    }

    isCoveredByMarker(pageEl, page, text, localRects) {
      const key = this.normCitationText(text);
      for (const marker of (this.doc.citationMarkers || [])) {
        if (marker.page !== page || this.normCitationText(marker.text) !== key) continue;
        const rects = this.markerLocalRects(marker, pageEl);
        for (const a of rects) {
          for (const b of localRects) {
            if (this.overlapRatio(a, b) >= 0.25) return true;
          }
        }
      }
      return false;
    }

    addTextFlowMarker(pageEl, flow, start, end, rects, data) {
      const boxes = rects.pdfRects.map((rect) => PR.Coord.pdfRectToBbox(rect, pageEl.pageHeight));
      const x = Math.min(...boxes.map((b) => b.x));
      const y = Math.min(...boxes.map((b) => b.y));
      const x2 = Math.max(...boxes.map((b) => b.x + b.w));
      const y2 = Math.max(...boxes.map((b) => b.y + b.h));
      const text = String(data.text || flow.text.slice(start, end)).replace(/\s+/g, ' ').trim();
      const marker = {
        id: 'tf-' + this.doc.id + '-' + pageEl.num + '-' + start + '-' + end,
        text,
        targetRefIds: data.targetRefIds || [],
        page: pageEl.num,
        bbox: { x, y, w: x2 - x, h: y2 - y },
        pdfRects: rects.pdfRects,
        charStart: start,
        charEnd: end,
        source: data.source,
        generatedBy: 'text_flow',
        textFlow: true,
        confidence: data.confidence,
        calibrated: true,
        snapMethod: 'exact',
        ignored: false
      };
      if (data.authorYear) {
        marker.authorYear = true;
        marker.authorYearKey = data.authorYearKey;
      }
      this.doc.citationMarkers.push(marker);
      this.byMarker.set(marker.id, {
        marker,
        targets: data.targets,
        resolved: true,
        authorYear: !!data.authorYear
      });
      if (data.authorYear) this.authorMarkers.push(marker);
      else this.textFlowMarkers.push(marker);
      return marker;
    }

    scanNumericTextFlow(pageEl, flow) {
      let added = 0;
      NUMERIC_CITATION_RE.lastIndex = 0;
      let match;
      while ((match = NUMERIC_CITATION_RE.exec(flow.text))) {
        const numbers = this.parseCitationNumbers(match[1]).filter((n) => this.refMap[String(n)]);
        if (!numbers.length) continue;
        const start = match.index;
        const end = start + match[0].length;
        const rects = PR.TextFlow.rangeRects(pageEl, flow, start, end);
        if (!rects) continue;
        const text = match[0].replace(/\s+/g, ' ').trim();
        if (this.isCoveredByMarker(pageEl, pageEl.num, text, rects.localRects)) continue;
        const targets = numbers.map((n) => this.canonicalByNumber.get(String(n))).filter(Boolean);
        if (!targets.length) continue;
        this.addTextFlowMarker(pageEl, flow, start, end, rects, {
          text,
          targetRefIds: numbers,
          targets,
          source: 'text_flow',
          confidence: 0.94
        });
        added++;
      }
      return added;
    }

    // 参考文献区域边界：参考文献页上以 “References” 标题为分界，
    // 同页上半部分正文仍可扫描；标题后的条目不再生成正文引用热区。
    referenceCutoffTop(pageEl) {
      if (pageEl.num > this.referenceStartPage) return -Infinity;
      if (pageEl.num === this.referenceStartPage) {
        const flow = PR.TextFlow.build(pageEl);
        const idx = flow.text.search(/(?:^|\n)\s*References\s*(?:\n|$)/i);
        if (idx >= 0) {
          const rects = PR.TextFlow.rangeRects(pageEl, flow, idx, idx + 10);
          if (rects && rects.localRects.length) return PR.Coord.union(rects.localRects).top - 2;
        }
        return 0;
      }
      const refs = (this.doc.blocks || []).filter((b) =>
        b.page === pageEl.num && b.bbox && (b.type === 'ref' || b.type === 'reference'));
      if (!refs.length) return Infinity;
      const y = Math.min(...refs.map((b) => b.bbox.y));
      return PR.Coord.bboxToViewport({ x: 0, y, w: 1, h: 1 }, pageEl.viewport, pageEl.pageHeight).top;
    }

    expandAuthorYearRange(flow, start, end) {
      const open = flow.text[start - 1] || '';
      const close = flow.text[end - 1] || '';
      const core = flow.text.slice(start, end);
      if (/[\(\[]/.test(open) && /[\)\]]/.test(close)) return { start: start - 1, end };
      if (/[\)\]]/.test(close) && !/[\(\[]/.test(core)) return { start, end: end - 1 };
      return { start, end };
    }

    scanAuthorYearTextFlow(pageEl, flow) {
      if (!this.authorYearIndex.size) return 0;
      const cutoff = this.referenceCutoffTop(pageEl);
      let added = 0;
      AUTHOR_YEAR_RE.lastIndex = 0;
      let match;
      while ((match = AUTHOR_YEAR_RE.exec(flow.text))) {
        const surname = match[1];
        const year = match[2];
        if (!surname || !year) continue;
        const target = this.lookupAuthorYear(surname, year);
        if (!target) continue; // 字典校验：不在参考文献池中的候选绝不生成热区
        const range = this.expandAuthorYearRange(flow, match.index, match.index + match[0].length);
        const start = range.start;
        const end = range.end;
        const rects = PR.TextFlow.rangeRects(pageEl, flow, start, end);
        if (!rects) continue;
        const union = PR.Coord.union(rects.localRects);
        if (union.top >= cutoff - 1) continue; // 落在参考文献区域
        const text = flow.text.slice(start, end).replace(/\s+/g, ' ').trim();
        if (this.isCoveredByMarker(pageEl, pageEl.num, text, rects.localRects)) continue;
        this.addTextFlowMarker(pageEl, flow, start, end, rects, {
          text,
          targetRefIds: [],
          targets: [target],
          authorYear: true,
          authorYearKey: this.normSurname(surname) + '|' + year,
          source: 'author_year',
          confidence: 0.9
        });
        added++;
      }
      return added;
    }

    refreshStats() {
      const sources = {};
      for (const m of (this.doc && this.doc.citationMarkers || [])) sources[m.source] = (sources[m.source] || 0) + 1;
      const entries = [...this.byMarker.values()];
      this.stats = {
        markers: (this.doc && this.doc.citationMarkers || []).length,
        resolved: entries.filter((x) => x.resolved).length,
        unmatched: entries.filter((x) => !x.resolved).length,
        sources
      };
    }

    isGraphicsDocument() {
      return !!(this.doc && this.app.metadata && this.app.metadata.isGraphicsDocument
        && this.app.metadata.isGraphicsDocument(this.doc));
    }

    scanPageText(pageEl) {
      if (!this.doc || !pageEl || !pageEl.rendered || !pageEl.textLayer || !PR.TextFlow) return 0;
      // 图表型/补充材料文档不跑正文引用扫描；Figure/Table 图注跳转由 FigureLinkService 负责。
      if (this.isGraphicsDocument()) return 0;
      const flow = PR.TextFlow.build(pageEl);
      if (!flow.text) return 0;
      if (this.scannedPages.get(pageEl.num) === flow.text.length) return 0;
      this.scannedPages.set(pageEl.num, flow.text.length);
      // 参考文献页只做字典补全，不在 references 条目上生成正文引用热区。
      if (pageEl.num >= this.referenceStartPage) {
        const entries = this.enrichReferencesFromTextFlow(pageEl, flow);
        if (entries) {
          PR.diag('[citation:reference-page]', { page: pageEl.num, entries });
          this.refreshStats();
        }
        return 0;
      }
      const numeric = this.scanNumericTextFlow(pageEl, flow);
      const authorYear = this.scanAuthorYearTextFlow(pageEl, flow);
      const added = numeric + authorYear;
      if (added) {
        this.refreshStats();
        PR.diag('[citation:text-flow-scan]', {
          page: pageEl.num,
          numeric,
          authorYear,
          textLength: flow.text.length,
          total: (this.doc.citationMarkers || []).length
        });
      }
      return added;
    }

    scanRenderedPages() {
      if (!this.app || !this.app.viewer) return;
      for (const n of Object.keys(this.app.viewer.pageEls)) {
        const pageEl = this.app.viewer.pageEls[n];
        if (pageEl && pageEl.rendered) this.scanPageText(pageEl);
      }
    }

    lookupAuthorYear(surname, year) {
      return this.authorYearIndex.get(this.normSurname(surname) + '|' + String(year || '')) || null;
    }

    lookupSelectionCitation(selection) {
      if (!selection || !selection.text) {
        PR.toast && PR.toast('请先在正文中选中引用文字', 'warn');
        return;
      }
      const candidates = this.extractAuthorYearCandidates(selection.text, true);
      const target = candidates.map((c) => this.lookupAuthorYear(c.surname, c.year)).find(Boolean);
      if (!target) {
        PR.toast && PR.toast('选中文本未在参考文献字典中匹配（姓 + 年份），不会生成假热区', 'warn', 3500);
        return;
      }
      this.jumpToAuthorTarget(target, null);
    }

    resolve(markerId) { return this.byMarker.get(markerId) || null; }
    lookup(refNum) { return this.refMap[String(PR.DocumentModel.cleanRefNum(refNum))] || null; }

    targetsFor(marker) {
      const entry = this.byMarker.get(marker.id);
      return entry ? entry.targets : [];
    }

    effectiveConfidence(marker) {
      if (marker.manualGeometry) return 1;
      if (marker.calibrationFailed) return Math.min(marker.confidence || 0.3, 0.35);
      return marker.confidence || 0.3;
    }

    // 吸附校准：引擎 bbox 仅用于找最近文本，最终热区来自 TextLayer span 的 DOM 矩形
    calibrateMarker(marker, pageEl) {
      if (!pageEl || marker.page !== pageEl.num) return null;
      if (marker.snapMethod === 'manual') marker.manualGeometry = true;
      if (marker.manualGeometry && marker.pdfRects && marker.pdfRects.length) {
        const localRects = marker.pdfRects.map((rect) => PR.Coord.pdfRectToViewport(rect, pageEl.viewport));
        marker.calibrated = true;
        marker.snapMethod = 'manual';
        marker.calibrationFailed = false;
        return { localRects, pdfRects: marker.pdfRects, matched: true, method: 'manual' };
      }
      // TextFlow 标记的矩形来自当前 TextLayer 的 Range，已持久化为 PDF 坐标；
      // 缩放/旋转后只按当前 viewport 还原，不再二次搜索文本。
      if (marker.textFlow && marker.pdfRects && marker.pdfRects.length) {
        const localRects = marker.pdfRects.map((rect) => PR.Coord.pdfRectToViewport(rect, pageEl.viewport));
        marker.calibrated = true;
        marker.calibrationFailed = false;
        marker.snapMethod = 'exact';
        return { localRects, pdfRects: marker.pdfRects, matched: true, method: 'text-flow' };
      }
      // 严格模式：只接受 TextLayer 精确文本命中，不再用引擎 bbox 兜底画交互热区
      const snap = PR.TextSnap.snap(pageEl, marker.text, marker.bbox, pageEl.pageHeight, { allowBBoxFallback: false });
      marker.pdfRects = snap.pdfRects;
      marker.calibrated = snap.matched;
      marker.snapMethod = snap.method;
      marker.snapNormalized = !!snap.normalized;
      marker.calibrationFailed = !snap.matched;
      if (!snap.matched) {
        PR.diag('[calibrate:skip]', {
          id: marker.id,
          text: marker.text,
          page: marker.page,
          source: marker.source,
          bbox: marker.bbox,
          reason: 'exact-text-miss'
        });
      }
      return snap;
    }

    handleMarkerClick(markerId, anchorEl) {
      const entry = this.byMarker.get(markerId);
      if (!entry) return;
      const marker = entry.marker;
      if (marker.ignored) return;
      // 原生 Link 注释只在调试视图保留，绝不作为引用热区点击
      if (marker.source === 'native_link') return;
      // 绝对禁止“无 refMap 映射”的标记产生交互行为
      if (!entry.targets || !entry.targets.length) {
        PR.diag('[click:blocked-no-target]', { id: marker.id, text: marker.text, page: marker.page });
        return;
      }
      if (entry.authorYear) {
        this.jumpToAuthorTarget(entry.targets[0], marker.id);
        return;
      }
      const low = marker.source === 'fallback_regex' || this.effectiveConfidence(marker) < PR.LOW_CONF;
      // 复合引用必须让用户选择目标；单目标在 refMap 已校验通过时直接跳转，
      // 不再用“低置信确认”阻断（兜底标记也可一键到达，来源信息保留在 tooltip/弹层）。
      if (entry.targets.length > 1) {
        PR.diag('[click:compound]', { text: marker.text, targets: entry.targets.map((t) => t.number), low });
        this.app.ui.citationPopover.show(marker, anchorEl, entry.targets, { confirm: low });
        return;
      }
      this.jumpToRef(entry.targets[0].number, marker.id);
    }

    async jumpToRef(refNum, markerId) {
      const clean = PR.DocumentModel.cleanRefNum(refNum);
      const target = this.refMap[String(clean)];
      if (!target) {
        PR.toast && PR.toast('未找到参考文献 [' + clean + ']；可在「修正引用」中修改目标', 'warn', 4000);
        return;
      }
      this.app.ui.citationPopover.close();
      PR.state.lastJump = { refNum: clean, markerId: markerId || null };
      this.app.ui.returnBar.show(clean);
      await this.app.viewer.goToRegion(target.page, target.bbox, '.ref-anchor[data-ref="' + clean + '"]');
      // 合成补全的参考文献没有独立 ref 块，可能没有 .ref-anchor；用 bbox 闪烁兜底，
      // 保证每条成功映射的引用都有可见的落点反馈。
      if (target.bbox && this.app.overlay) await this.app.overlay.flashRegion(target.page, target.bbox, 'cite');
      PR.bus.emit(PR.EVT.CITATION_JUMPED, { refNum: clean, markerId });
      PR.toast && PR.toast('已定位到参考文献 [' + clean + ']' + (target.ref && target.ref.title ? ' · ' + target.ref.title : ''), 'info', 2400);
    }

    async jumpToAuthorTarget(target, markerId) {
      if (!target || !target.page) return;
      this.app.ui.citationPopover.close();
      PR.state.lastJump = { refNum: null, markerId: markerId || null, authorYearLabel: target.label };
      if (this.app.ui.returnBar) this.app.ui.returnBar.show(null, target.label);
      const selector = target.ref && target.ref.refNumber != null
        ? '.ref-anchor[data-ref="' + target.ref.refNumber + '"]'
        : null;
      await this.app.viewer.goToRegion(target.page, target.bbox, selector);
      if (target.bbox && this.app.overlay) await this.app.overlay.flashRegion(target.page, target.bbox, 'cite');
      PR.bus.emit(PR.EVT.CITATION_JUMPED, { refNum: null, markerId });
      PR.toast && PR.toast('已定位到参考文献 · ' + target.label, 'info', 2400);
    }

    async backToCitation() {
      const last = PR.state.lastJump;
      if (!last) return;
      const marker = (this.doc && this.doc.citationMarkers || []).find((m) => m.id === last.markerId);
      if (!marker) {
        PR.toast && PR.toast('未找到原引用标记', 'warn');
        return;
      }
      let bbox = marker.bbox;
      if (marker.pdfRects && marker.pdfRects.length) {
        const pageEl = this.app.viewer.pageEls[marker.page];
        if (pageEl) {
          const boxes = marker.pdfRects.map((r) => PR.Coord.pdfRectToBbox(r, pageEl.pageHeight));
          const x = Math.min(...boxes.map((b) => b.x));
          const y = Math.min(...boxes.map((b) => b.y));
          const x2 = Math.max(...boxes.map((b) => b.x + b.w));
          const y2 = Math.max(...boxes.map((b) => b.y + b.h));
          bbox = { x, y, w: x2 - x, h: y2 - y };
        }
      }
      await this.app.viewer.goToRegion(marker.page, bbox, '.cite-hot[data-cid="' + marker.id + '"]');
      this.app.ui.returnBar.hide();
      PR.toast && PR.toast('已返回引用 ' + marker.text, 'success', 2000);
    }

    resolveAiReference(label) {
      const match = String(label || '').match(/(?:Block|Line)[\s_-]*(\d+)/i);
      if (!match || !this.doc) return null;
      const index = +match[1] - 1;
      const list = PR.DocumentModel.aiContextBlocks(this.doc);
      if (index >= 0 && index < list.length) return list[index].block;
      return (this.doc.blocks || []).find((b) => b.order === index && b.bbox) || null;
    }

    async jumpToAiReference(label) {
      const block = this.resolveAiReference(label);
      if (!block || !block.bbox) {
        PR.toast && PR.toast('AI 引用的原文块未找到：' + label, 'warn', 3000);
        return false;
      }
      await this.app.viewer.goToRegion(block.page, block.bbox);
      if (this.app.overlay) await this.app.overlay.flashRegion(block.page, block.bbox, 'ai');
      PR.toast && PR.toast('已定位到 AI 引用 ' + label + '（第 ' + block.page + ' 页）', 'success', 2200);
      return true;
    }

    async jumpToMarker(markerId) {
      const entry = this.byMarker.get(markerId);
      if (!entry) return;
      const marker = entry.marker;
      const pageEl = this.app.viewer.pageEls[marker.page];
      let bbox = marker.bbox;
      if (marker.pdfRects && marker.pdfRects.length && pageEl) {
        const boxes = marker.pdfRects.map((r) => PR.Coord.pdfRectToBbox(r, pageEl.pageHeight));
        const x = Math.min(...boxes.map((b) => b.x));
        const y = Math.min(...boxes.map((b) => b.y));
        const x2 = Math.max(...boxes.map((b) => b.x + b.w));
        const y2 = Math.max(...boxes.map((b) => b.y + b.h));
        bbox = { x, y, w: x2 - x, h: y2 - y };
      }
      await this.app.viewer.goToRegion(marker.page, bbox, '.cite-hot[data-cid="' + marker.id + '"]');
    }

    // 人工校准几何：用户在阅读区划选正确的引用标记文字
    applyManualPick(selection, markerId) {
      const marker = (this.doc && this.doc.citationMarkers || []).find((m) => m.id === markerId);
      if (!marker) return;
      const page = selection.startPage;
      const pdfRects = selection.parts[page];
      if (!pdfRects || !pdfRects.length) {
        PR.toast && PR.toast('未取得有效选区，请重新划选', 'warn');
        return;
      }
      const pageEl = this.app.viewer.pageEls[page];
      const boxes = pdfRects.map((r) => PR.Coord.pdfRectToBbox(r, pageEl.pageHeight));
      const x = Math.min(...boxes.map((b) => b.x));
      const y = Math.min(...boxes.map((b) => b.y));
      const x2 = Math.max(...boxes.map((b) => b.x + b.w));
      const y2 = Math.max(...boxes.map((b) => b.y + b.h));
      marker.page = page;
      marker.bbox = { x, y, w: x2 - x, h: y2 - y };
      marker.pdfRects = pdfRects;
      marker.manual = true;
      marker.manualGeometry = true;
      marker.calibrated = true;
      marker.calibrationFailed = false;
      marker.snapMethod = 'manual';
      marker.confidence = Math.max(marker.confidence || 0.4, 0.99);
      PR.state.citationPick = null;
      this.app.ui.pickBar.hide();
      this.app.overlay.renderAll();
      this.app.persistContent();
      this.app.ui.debugView.refreshIfOpen();
      if (this.app.ui.returnBar) this.app.ui.returnBar.hide();
      PR.toast && PR.toast('引用「' + marker.text + '」的位置已修正', 'success');
    }

    setMarkerTargets(markerId, values) {
      const marker = (this.doc && this.doc.citationMarkers || []).find((m) => m.id === markerId);
      if (!marker) return;
      const nums = String(values || '').split(/[,，]/).map((s) => PR.DocumentModel.cleanRefNum(s)).filter((n) => !isNaN(n) && n > 0);
      marker.targetRefIds = nums;
      marker.manual = true;
      marker.ignored = false;
      PR.DocumentModel.mapCitationMarkers(this.doc);
      this.build(this.doc);
      this.app.overlay.renderAll();
      this.app.persistContent();
      this.app.ui.debugView.refreshIfOpen();
      this.app.ui.infoPanel.render();
      PR.toast && PR.toast('已保存引用 [' + marker.text + '] 的目标：' + (nums.join(', ') || '无（未匹配）'), 'success');
    }

    setMarkerTargetsBulk(targetMap) {
      let changed = 0;
      for (const marker of (this.doc && this.doc.citationMarkers || [])) {
        if (!Object.prototype.hasOwnProperty.call(targetMap, marker.id)) continue;
        const raw = targetMap[marker.id];
        const nums = String(raw || '').split(/[,，]/)
          .map((s) => PR.DocumentModel.cleanRefNum(s))
          .filter((n) => !isNaN(n) && n > 0);
        const before = (marker.targetRefIds || []).join(',');
        if (before === nums.join(',')) continue;
        marker.targetRefIds = nums;
        marker.manual = true;
        marker.ignored = false;
        changed++;
      }
      if (!changed) {
        PR.toast && PR.toast('没有检测到修改', 'info');
        return 0;
      }
      PR.DocumentModel.mapCitationMarkers(this.doc);
      this.build(this.doc);
      this.app.overlay.renderAll();
      this.app.persistContent();
      this.app.ui.debugView.refreshIfOpen();
      this.app.ui.infoPanel.render();
      PR.toast && PR.toast('引用配对修正已保存（' + changed + ' 处，写入 IndexedDB）', 'success');
      return changed;
    }

    ignoreMarker(markerId, ignored) {
      const marker = (this.doc && this.doc.citationMarkers || []).find((m) => m.id === markerId);
      if (!marker) return;
      marker.ignored = ignored !== false;
      marker.manual = true;
      this.app.overlay.renderAll();
      this.app.persistContent();
      this.app.ui.debugView.refreshIfOpen();
      PR.toast && PR.toast(marker.ignored ? '已忽略该标记，不再绘制热区' : '已恢复该标记', 'info');
    }

    recompute() {
      if (!this.doc) return;
      PR.DocumentModel.computeLayout(this.doc);
      this.build(this.doc);
    }

    selfCheck() {
      if (!this.doc) return { total: 0, exact: 0, bbox: 0, none: 0, manual: 0, low: 0, unmatched: 0, ignored: 0, native: 0 };
      const markers = this.doc.citationMarkers || [];
      const isMapped = (m) => {
        const entry = this.byMarker.get(m.id);
        return m.source !== 'native_link' && entry && entry.targets && entry.targets.length > 0;
      };
      // 只统计“有可能生成交互热区”的标记；native_link 永远只在调试视图保留
      const interactive = markers.filter(isMapped);
      return {
        total: interactive.length,
        exact: interactive.filter((m) => m.snapMethod === 'exact').length,
        bbox: interactive.filter((m) => m.snapMethod === 'bbox-intersection').length,
        none: interactive.filter((m) => !m.hiddenReason && m.snapMethod === 'none').length,
        manual: interactive.filter((m) => m.snapMethod === 'manual').length,
        low: markers.filter((m) => m.source === 'fallback_regex').length,
        unmatched: markers.filter((m) => m.source !== 'native_link' && (!this.byMarker.get(m.id) || !(this.byMarker.get(m.id).targets || []).length)).length,
        ignored: markers.filter((m) => m.ignored).length,
        native: markers.filter((m) => m.source === 'native_link').length
      };
    }

    diagnose() {
      const markers = (this.doc && this.doc.citationMarkers) || [];
      const refs = (this.doc && this.doc.references) || [];
      const rows = markers.map((marker) => {
        const entry = this.byMarker.get(marker.id);
        const bbox = marker.bbox || {};
        const page = (this.doc.pages || []).find((p) => p.page === marker.page);
        const areaPct = page && bbox.w && bbox.h ? ((bbox.w * bbox.h) / (page.width * page.height) * 100).toFixed(2) + '%' : '—';
        const rawTargets = marker.rawTargetRefIds && marker.rawTargetRefIds.length ? marker.rawTargetRefIds : (marker.targetRefIds || []);
        const cleanedTargets = rawTargets.map((id) => PR.DocumentModel.cleanRefNum(id)).filter((n) => !isNaN(n));
        const missingTargets = cleanedTargets.filter((n) => !this.refMap[String(n)]);
        return {
          id: marker.id,
          text: marker.text,
          page: marker.page,
          source: marker.source,
          rawTargetIds: rawTargets.join(','),
          cleanedTargetIds: cleanedTargets.join(','),
          foundTargets: entry ? entry.targets.map((t) => t.number).join(',') : '',
          missingTargets: missingTargets.join(','),
          refMapMapped: !!(entry && entry.targets && entry.targets.length),
          nativeUrl: marker.url || '',
          destPage: marker.destPage || '',
          bbox: bbox.w ? Math.round(bbox.w) + '×' + Math.round(bbox.h) : '—',
          bboxPagePct: areaPct,
          snap: marker.snapMethod || '',
          hiddenReason: marker.hiddenReason || ''
        };
      });

      const refRows = refs.map((ref) => {
        const raw = ref.refNumberRaw != null ? ref.refNumberRaw : ref.refNumber;
        const key = PR.DocumentModel.refKey(ref.refNumber != null ? ref.refNumber : ref.id);
        return {
          id: ref.id,
          rawNumber: raw,
          refMapKey: key,
          inRefMap: !!(key && this.refMap[key]),
          targetId: this.refMap[key] ? this.refMap[key].targetId : '',
          title: String(ref.title || ref.rawText || '').slice(0, 60),
          duplicate: !!ref.isDuplicate
        };
      });

      const missingRows = rows.filter((r) => r.missingTargets || !r.rawTargetIds);
      console.log('[Papereader:citations] 诊断总览', {
        markers: markers.length,
        references: refs.length,
        refMap: this.refMapKeys.length,
        refMapKeys: this.refMapKeys,
        sources: this.stats.sources,
        unmappedHotspotsBlocked: markers.filter((m) => {
          const e = this.byMarker.get(m.id);
          return m.source === 'native_link' || !e || !e.targets || !e.targets.length;
        }).length,
        markersWithMissingTargets: missingRows.length
      });
      if (missingRows.length) console.log('[Papereader:citations] 匹配失败明细（原始字符串 → 清洗 ID → refMap key）', missingRows);
      console.log('[Papereader:citations] refMap 键值', this.refMap);
      console.table(rows);
      if (refRows.length) console.table(refRows);

      // author-year：只统计“候选片段 + 字典命中”，不再对正文做 [x] 全量正则扫描。
      const unparsed = this.authorMarkers.map((m) => ({
        page: m.page,
        paragraphId: m.paragraphId,
        rawText: m.text,
        authorYearKey: m.authorYearKey,
        bbox: m.bbox
      }));
      return { rows, refRows, unparsed, refMapKeys: this.refMapKeys, authorYearTargets: this.authorYearIndex.size };
    }

    openDebug() { this.app.ui.debugView.openCitation(); }
  }

  PR.CitationService = CitationService;
})();
