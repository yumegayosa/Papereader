/* ============================================================
 * Papereader · services/parse-service.js
 * 解析管线（两段式）：
 *  解析段：Docling / MinerU → 块类型 + bbox + 阅读顺序
 *          GROBID → citationMarkers + references（teiCoordinates）
 *  消费段：DocumentModel.ingest → 统一 Block
 * 未配置服务时：浏览器实验性降级（低置信度，明确提示），视觉层仍是原 PDF。
 * 另外负责：原生 Link 注释提取（交给 Overlay，不交给 pdf.js 绘制）、兜底正则。
 * ============================================================ */
(function () {
  'use strict';

  const CORS_NOTE = '真实接入需本地部署服务；浏览器直接跨域请求会受 CORS 限制。生产环境建议本地 Docling/MinerU + GROBID，PDF 不上传第三方。';

  class ParseService {
    constructor(app) { this.app = app; }

    setupWorker() {
      if (!window.pdfjsLib) return;
      const base = document.baseURI || location.href;
      const workerSrc = location.protocol === 'file:'
        ? 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js'
        : new URL('vendor/pdfjs/pdf.worker.min.js', base).href;
      pdfjsLib.GlobalWorkerOptions.workerSrc = workerSrc;
    }

    async loadPdf(data) {
      if (!window.pdfjsLib) throw new Error('pdf.js 未加载：请确认 vendor/pdfjs 存在，或通过 HTTP 服务器打开');
      this.setupWorker();
      // pdf.js 可能 transfer/detach 传入的 ArrayBuffer；必须复制，保证原始数据还能写入 IndexedDB
      const bytes = data instanceof Uint8Array ? data.slice(0) : new Uint8Array(data).slice(0);
      return pdfjsLib.getDocument({ data: bytes }).promise;
    }

    /* ---------------- 原生链接层 ---------------- */
    async extractNativeLinks(pdf) {
      const markers = [];
      for (let n = 1; n <= pdf.numPages; n++) {
        const page = await pdf.getPage(n);
        const vp = page.getViewport({ scale: 1 });
        let annotations = [];
        try { annotations = await page.getAnnotations(); } catch (_) {}
        for (const a of annotations) {
          if (a.subtype !== 'Link' || !a.rect) continue;
          const [x1, y1, x2, y2] = a.rect;
          const bbox = { x: Math.min(x1, x2), y: vp.height - Math.max(y1, y2), w: Math.abs(x2 - x1), h: Math.abs(y2 - y1) };
          if (bbox.w < 2 || bbox.h < 2) continue;
          let url = a.unsafeUrl || a.url || '';
          if (url && !/^https?:/i.test(url) && !/^mailto:/i.test(url)) url = '';
          // 无 URL 的内部链接尝试解析目标页/坐标，交给 Overlay 做“跳页”而不是交给 pdf.js 画
          let destPage = null;
          let destBbox = null;
          if (!url && a.dest) {
            try {
              let destination = null;
              if (Array.isArray(a.dest)) destination = a.dest;
              else if (typeof a.dest === 'string') destination = await pdf.getDestination(a.dest);
              if (destination && destination[0]) {
                destPage = (await pdf.getPageIndex(destination[0])) + 1;
                if (Number.isFinite(destination[3])) {
                  const left = Number.isFinite(destination[2]) ? destination[2] : 0;
                  const top = vp.height - destination[3];
                  destBbox = {
                    x: Math.max(0, left),
                    y: Math.max(0, top),
                    w: Math.max(40, vp.width - Math.max(0, left)),
                    h: 18
                  };
                }
              }
            } catch (_) {}
          }
          if (!url && !destPage) {
            PR.diag('[native:skip-no-target]', { page: n, rect: a.rect, text: String(a.contents || (a.contentsObj && a.contentsObj.str) || '') });
            continue;
          }
          PR.diag('[native]', {
            page: n,
            rect: a.rect,
            bbox: { w: Math.round(bbox.w), h: Math.round(bbox.h) },
            areaPct: ((bbox.w * bbox.h) / (vp.width * vp.height) * 100).toFixed(2) + '%',
            text: String(a.contents || (a.contentsObj && a.contentsObj.str) || a.title || '[链接]').slice(0, 60),
            url: url || '',
            destPage
          });
          const destName = typeof a.dest === 'string' ? a.dest : '';
          const refMatch = destName.match(/\bCR(\d{1,3})\b/i);
          markers.push({
            id: 'nl-' + n + '-' + markers.length,
            text: String(a.contents || (a.contentsObj && a.contentsObj.str) || a.title || '[链接]').replace(/\s+/g, ' ').trim() || '[链接]',
            targetRefIds: [],
            page: n,
            bbox,
            paragraphId: null,
            charStart: null,
            charEnd: null,
            source: 'native_link',
            confidence: 1,
            url,
            dest: a.dest || null,
            destPage,
            destBbox,
            nativeRefNumber: refMatch ? +refMatch[1] : null,
            calibrated: false
          });
        }
      }
      return markers;
    }

    filterNativeLinks(doc, links) {
      // 参考文献页通常有大量 DOI/PubMed 链接；全部画成热区会覆盖整页文字并妨碍选择。
      // 这些条目的引用路由由 refMap 负责，原生链接只在正文区接管。
      const refPages = (doc.blocks || []).filter((b) => b.type === 'ref').map((b) => b.page);
      if (!refPages.length) return links;
      const firstRefPage = Math.min(...refPages);
      return links.filter((link) => link.page < firstRefPage);
    }

    mergeMarkers(doc, incoming) {
      let added = 0;
      for (const marker of incoming || []) {
        if (!marker.bbox) continue;
        const dup = (doc.citationMarkers || []).some((m) => {
          if (m.page !== marker.page || !m.bbox) return false;
          const overlapX = Math.max(0, Math.min(m.bbox.x + m.bbox.w, marker.bbox.x + marker.bbox.w) - Math.max(m.bbox.x, marker.bbox.x));
          const overlapY = Math.max(0, Math.min(m.bbox.y + m.bbox.h, marker.bbox.y + marker.bbox.h) - Math.max(m.bbox.y, marker.bbox.y));
          return (overlapX * overlapY) > Math.min(m.bbox.w * m.bbox.h, marker.bbox.w * marker.bbox.h) * 0.4;
        });
        if (!dup) {
          doc.citationMarkers.push(marker);
          added++;
        }
      }
      if (added) {
        PR.DocumentModel.mapCitationMarkers(doc);
        PR.DocumentModel.computeLayout(doc);
      }
      return added;
    }

    /* ---------------- 两段式入口 ---------------- */
    async parsePdfTwoStage(buffer, fileName, id, onProgress) {
      const buf = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
      let doc = null;
      let usedService = false;

      if (PR.settings.parseServiceUrl) {
        try {
          onProgress && onProgress('调用本地版面解析服务（' + PR.settings.parseEngine + '）…');
          const raw = await this.fetchLayoutService(buf);
          doc = PR.DocumentModel.ingest(this.normalizeEngineOutput(raw), 'service-' + PR.settings.parseEngine, id);
          usedService = true;
        } catch (err) {
          PR.toast && PR.toast('版面解析服务失败：' + err.message + '，改用浏览器解析', 'error', 6000);
        }
      }

      if (!doc) {
        if (!usedService && !PR.LS.get('parseNoticeShown', false)) {
          PR.toast && PR.toast('未配置本地解析服务，使用浏览器解析；复杂版面请核对识别结果。' + CORS_NOTE, 'warn', 9000);
          PR.LS.set('parseNoticeShown', true);
        }
        doc = await this.experimentalBrowserParse(buf, fileName, id, onProgress);
      }

      if (PR.settings.grobidUrl) {
        try {
          onProgress && onProgress('GROBID 解析引用标记与参考文献坐标…');
          const grobid = await this.fetchGrobid(buf);
          if (grobid.references && grobid.references.length) {
            doc.references = grobid.references;
            doc.citationMarkers = (doc.citationMarkers || []).filter((m) => m.source !== 'grobid');
            doc.citationMarkers = doc.citationMarkers.concat(grobid.citationMarkers || []);
            this.ensureReferenceBlocks(doc);
            PR.DocumentModel.dedupReferences(doc);
          }
          PR.DocumentModel.mapCitationMarkers(doc);
        } catch (err) {
          PR.toast && PR.toast('GROBID 调用失败：' + err.message + '（引用走原生链接 + 保守正则）。' + CORS_NOTE, 'warn', 7000);
        }
      }

      // 原生 Link 注释：提取坐标后由 Overlay 接管；原生渲染已在 PDFViewer 中禁用
      try {
        const pdf = await this.loadPdf(buf.slice(0));
        const native = this.filterNativeLinks(doc, await this.extractNativeLinks(pdf));
        this.mergeMarkers(doc, native);
      } catch (err) {
        console.warn('native links extraction failed', err);
      }

      // 引用由后端 markers / author-year 字典映射处理；不再做全文方括号正则扫描。
      PR.DocumentModel.mapCitationMarkers(doc);
      PR.DocumentModel.computeLayout(doc);
      doc.metadata = this.app.metadata.extract(doc);
      doc.source = usedService ? ('parsed:' + PR.settings.parseEngine) : 'pdf-browser-experimental';
      return doc;
    }

    async fetchLayoutService(buf) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 90000);
      try {
        const form = new FormData();
        form.append('file', new Blob([buf], { type: 'application/pdf' }), 'paper.pdf');
        form.append('coordSystem', 'pdf-points-top-down');
        const response = await fetch(PR.settings.parseServiceUrl, { method: 'POST', body: form, signal: controller.signal });
        if (!response.ok) throw new Error('HTTP ' + response.status);
        return await response.json();
      } finally {
        clearTimeout(timer);
      }
    }

    async fetchGrobid(buf) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 90000);
      try {
        const base = PR.settings.grobidUrl.replace(/\/+$/, '');
        const endpoint = /\/processFulltextDocument$/.test(base) ? base : base + '/processFulltextDocument';
        const form = new FormData();
        form.append('input', new Blob([buf], { type: 'application/pdf' }), 'paper.pdf');
        form.append('teiCoordinates', 'ref,biblStruct');
        form.append('consolidateCitations', '1');
        const response = await fetch(endpoint, { method: 'POST', body: form, signal: controller.signal });
        if (!response.ok) throw new Error('HTTP ' + response.status);
        return this.parseGrobidTei(await response.text());
      } finally {
        clearTimeout(timer);
      }
    }

    parseGrobidTei(tei) {
      const xml = new DOMParser().parseFromString(tei, 'application/xml');
      const coordsOf = (el) => {
        const coords = el.getAttribute('coords');
        if (!coords) return { page: 1, bbox: null };
        const parts = coords.split(';').map((s) => s.trim());
        const last = parts[parts.length - 1];
        const box = last.split(',').map(Number);
        const pageAttr = el.getAttribute('page') || (parts.length > 1 ? parts[0] : '');
        return {
          page: +String(pageAttr).replace(/\D/g, '') || 1,
          bbox: box.length === 4 ? { x: box[0], y: box[1], w: box[2], h: box[3] } : null
        };
      };
      const references = [];
      const xmlIdToNumber = new Map();
      xml.querySelectorAll('biblStruct').forEach((node, index) => {
        const text = node.textContent.replace(/\s+/g, ' ').trim();
        const numMatch = text.match(/^\s*\[?(\d{1,3})\]?[.)]?\s+/);
        const number = numMatch ? +numMatch[1] : index + 1;
        const xmlId = node.getAttribute('xml:id') || ('b' + index);
        xmlIdToNumber.set(xmlId, number);
        const getText = (selector) => {
          const el = node.querySelector(selector);
          return el ? el.textContent.replace(/\s+/g, ' ').trim() : '';
        };
        const authors = [...node.querySelectorAll('author persName')].map((a) => a.textContent.trim()).join(', ');
        const coords = coordsOf(node);
        references.push({
          id: number,
          refNumber: number,
          xmlId,
          rawText: text,
          authors,
          title: getText('title[level="a"]') || getText('title'),
          year: (getText('date[when]') || getText('date')).match(/\d{4}/) ? (getText('date[when]') || getText('date')).match(/\d{4}/)[0] : '',
          journal: getText('title[level="j"]'),
          doi: getText('idno[type="DOI"]'),
          url: getText('ptr[target]'),
          page: coords.page,
          bbox: coords.bbox,
          isDuplicate: false
        });
      });

      const citationMarkers = [];
      xml.querySelectorAll('ref[type="bibr"]').forEach((node, index) => {
        const targetAttr = node.getAttribute('target') || '';
        const ids = [...targetAttr.matchAll(/#([A-Za-z0-9_.-]+)/g)].map((m) => xmlIdToNumber.get(m[1])).filter(Boolean);
        const numeric = (targetAttr.match(/\d+/g) || []).map(Number);
        const targets = ids.length ? ids : numeric;
        const coords = coordsOf(node);
        citationMarkers.push({
          id: 'gb-' + index,
          text: node.textContent.replace(/\s+/g, ' ').trim() || ('[' + targets.join(',') + ']'),
          targetRefIds: targets,
          page: coords.page,
          bbox: coords.bbox,
          paragraphId: null,
          charStart: null,
          charEnd: null,
          source: 'grobid',
          confidence: 0.95,
          calibrated: false
        });
      });
      return { references, citationMarkers };
    }

    ensureReferenceBlocks(doc) {
      for (const ref of (doc.references || [])) {
        if (!ref.bbox) continue;
        const exists = doc.blocks.some((b) => b.type === 'ref' && b.page === ref.page && b.bbox &&
          Math.abs(b.bbox.y - ref.bbox.y) < 6 && Math.abs(b.bbox.x - ref.bbox.x) < 8);
        if (!exists) {
          doc.blocks.push({
            id: 'refblock-' + ref.id,
            page: ref.page,
            type: 'ref',
            bbox: Object.assign({}, ref.bbox),
            column: 'full',
            order: 9999,
            confidence: 0.9,
            sectionPath: ['References'],
            paragraphId: 'refblock-' + ref.id,
            captionFor: null,
            refNumber: ref.refNumber != null ? ref.refNumber : ref.id,
            isFullWidth: false,
            isSidebar: false,
            boxGroup: null,
            text: ref.rawText || '',
            fontSize: 7,
            isDuplicate: false,
            duplicateOf: null,
            manual: false,
            lines: []
          });
        }
      }
      PR.DocumentModel.orderStructured(doc);
    }

    normalizeEngineOutput(raw) {
      if (!raw) throw new Error('解析服务返回为空');
      if (Array.isArray(raw.blocks) || Array.isArray(raw.pages)) {
        if (raw.coordSystem === 'mineru1000') return raw;
        return raw;
      }
      const pages = Object.values(raw.pages || {}).map((p, i) => ({
        page: p.page_number || p.page_no || p.page || i + 1,
        width: p.width || (p.page_info && p.page_info.width) || 612,
        height: p.height || (p.page_info && p.page_info.height) || 792
      }));
      const typeMap = {
        text: 'p', paragraph: 'p', title: 'title', section_header: 'h1', heading: 'heading', header: 'header',
        page_header: 'header', page_footer: 'footer', footer: 'footer', caption: 'caption',
        picture: 'figure', image: 'figure', formula: 'formula', table: 'table',
        reference: 'ref', references: 'ref', list_item: 'p', footnote: 'footnote',
        author: 'authors', authors: 'authors'
      };
      const blocks = [];
      const add = (item, fallbackType) => {
        const label = item.label || item.type || fallbackType;
        const prov = (item.prov && item.prov[0]) || {};
        const bbox = item.bbox || prov.bbox || null;
        const page = item.page_number || item.page || (prov.page_no != null ? prov.page_no : 1);
        let box = null;
        if (Array.isArray(bbox) && bbox.length === 4) box = { x: bbox[0], y: bbox[1], w: bbox[2] - bbox[0], h: bbox[3] - bbox[1] };
        else if (bbox && bbox.x != null) box = { x: bbox.x, y: bbox.y, w: bbox.w != null ? bbox.w : (bbox.r || 0) - bbox.x, h: bbox.h != null ? bbox.h : (bbox.b || 0) - bbox.y };
        if (!box) box = { x: 48, y: 48, w: 500, h: 20 };
        blocks.push({
          page,
          type: typeMap[label] || 'p',
          bbox: box,
          text: item.text || item.content || item.caption || '',
          confidence: item.confidence != null ? item.confidence : 0.86,
          fontSize: item.font_size || item.fontSize || 8.5,
          level: item.level || null
        });
      };
      (raw.texts || raw.body || raw.blocks_text || []).forEach((item) => add(item, 'p'));
      const images = [];
      (raw.pictures || raw.images || []).forEach((item, i) => {
        const bbox = item.bbox || (item.prov && item.prov[0] && item.prov[0].bbox);
        if (!bbox) return;
        let box = bbox;
        if (Array.isArray(bbox)) box = { x: bbox[0], y: bbox[1], w: bbox[2] - bbox[0], h: bbox[3] - bbox[1] };
        images.push({
          id: item.id || ('img-' + i),
          page: item.page_number || item.page || 1,
          bbox: box,
          src: item.image || item.src || null,
          caption: (item.captions && item.captions[0]) || item.caption || '',
          placeholder: !(item.image || item.src),
          isFullWidth: !!item.isFullWidth
        });
      });
      return {
        pages: pages.length ? pages : [{ page: 1, width: 612, height: 792 }],
        blocks,
        images,
        references: raw.references || [],
        citationMarkers: raw.citationMarkers || [],
        metadata: raw.metadata || null,
        coordSystem: raw.coordSystem || 'pdf-points-top-down'
      };
    }

    /* ---------------- 浏览器实验性降级 ---------------- */
    async experimentalBrowserParse(buf, fileName, id, onProgress) {
      const pdf = await this.loadPdf(buf);
      const pages = [];
      const allLines = [];
      let lineCounter = 0;

      for (let n = 1; n <= pdf.numPages; n++) {
        onProgress && onProgress('浏览器解析第 ' + n + '/' + pdf.numPages + ' 页…');
        const page = await pdf.getPage(n);
        const vp = page.getViewport({ scale: 1 });
        pages.push({ page: n, width: vp.width, height: vp.height });
        const textContent = await page.getTextContent();
        const items = textContent.items
          .filter((item) => item.str && item.str.trim())
          .map((item) => {
            const tr = item.transform;
            const fontSize = Math.abs(tr[3]) || item.height || 8;
            return {
              str: item.str,
              x: tr[4],
              baseline: tr[5],
              width: item.width || 0,
              fontSize,
              fontName: item.fontName || '',
              item
            };
          });
        if (!items.length) continue;

        const rows = [];
        for (const item of items.sort((a, b) => (b.baseline - a.baseline) || (a.x - b.x))) {
          let row = rows.find((r) => Math.abs(r.baseline - item.baseline) <= Math.max(2, Math.min(r.fontSize, item.fontSize) * 0.35));
          if (!row) {
            row = { baseline: item.baseline, fontSize: item.fontSize, items: [] };
            rows.push(row);
          }
          row.items.push(item);
          row.fontSize = Math.max(row.fontSize, item.fontSize);
        }

        rows.sort((a, b) => b.baseline - a.baseline);
        for (const row of rows) {
          const sorted = row.items.sort((a, b) => a.x - b.x);
          const segments = [];
          let segment = null;
          const mid = vp.width / 2;
          const gutterZone = vp.width * 0.15;
          for (const item of sorted) {
            if (!segment) {
              segment = { items: [item], start: item.x, end: item.x + item.width };
            } else {
              const gap = item.x - segment.end;
              const nearGutter = segment.end <= mid + gutterZone && item.x >= mid - gutterZone;
              const gapLimit = nearGutter
                ? Math.max(6, row.fontSize * 0.85)
                : Math.max(18, row.fontSize * 1.9);
              if (gap > gapLimit) {
                segments.push(segment);
                segment = { items: [item], start: item.x, end: item.x + item.width };
              } else {
                segment.items.push(item);
                segment.end = Math.max(segment.end, item.x + item.width);
              }
            }
          }
          if (segment) segments.push(segment);

          for (const seg of segments) {
            const text = seg.items.map((i) => i.str).join(' ').replace(/\s+/g, ' ').trim();
            if (!text) continue;
            const fs = Math.max(...seg.items.map((i) => i.fontSize));
            const top = vp.height - row.baseline - fs;
            const width = Math.max(12, seg.end - seg.start);
            const centerX = seg.start + width / 2;
            let type = 'p';
            if (top < 45) type = 'header';
            else if (top > vp.height - 45) type = /^\d+$|^page\s+\d+\s+of\s+\d+$|^第?\s*\d+\s*页$/i.test(text) ? 'pageNumber' : 'footer';
            else if (fs > 10.5 && text.length < 180) type = fs > 13 ? 'h1' : 'h2';
            if (n === 1 && top < vp.height * 0.35 && fs >= 13) type = 'title';
            let lineType = type;
            // 公式只消费后端 JSON 的 type=formula；浏览器降级绝不用符号/等号正则猜公式。
            if (lineType === 'p' && /^(?:figure|fig\.?|table)\s*S?\d+/i.test(text) && text.length < 420) lineType = 'caption';
            const column = width > vp.width * 0.65 ? 'full' : (centerX < vp.width / 2 ? 0 : 1);
            const fontName = (seg.items.find((i) => i.fontName) || {}).fontName || '';
            allLines.push({
              page: n,
              pageWidth: vp.width,
              pageHeight: vp.height,
              x: seg.start,
              top,
              w: width,
              h: Math.max(6, fs * 1.25),
              text,
              fontSize: fs,
              fontName,
              bold: /bold|black|semibold|demi/i.test(fontName),
              type: lineType,
              column,
              confidence: 0.55,
              id: 'line-' + (++lineCounter)
            });
          }
        }
      }

      // 参考文献块：从 References 标题之后按编号聚合（跨页、跨栏，逐条 bbox）
      const { refBlocks, referenceItems, consumedIds } = this.detectReferences(allLines);

      // 正文行合并为段落（按页/栏/字号/邻接），标题与页眉页脚保持独立
      const contentLines = allLines.filter((l) => !consumedIds.has(l.id) && !refBlocks.includes(l));
      const paragraphs = this.mergeLinesToBlocks(contentLines);

      const blocks = [...paragraphs, ...refBlocks];
      const doc = {
        id,
        pages,
        blocks,
        images: [],
        references: referenceItems,
        citationMarkers: [],
        source: 'pdf-browser-experimental',
        backendMeta: null
      };
      PR.DocumentModel.postProcess(doc);
      doc.parseStats = this.lastParagraphStats || null;
      doc.metadata = this.app.metadata.extract(doc);
      return doc;
    }

    detectReferences(lines) {
      const refBlocks = [];
      const referenceItems = [];
      const consumedIds = new Set();
      const headings = lines.filter((l) => /^(references|bibliography|参考文献)\s*:?\s*$/i.test(l.text));
      if (!headings.length) return { refBlocks, referenceItems, consumedIds };
      // 表格表头里也可能出现孤立的 “References”；取最后一个有编号条目的标题，
      // 避免被正文前的表格列头抢先命中。
      const scored = headings.filter((candidate) => {
        let score = 0;
        for (const line of lines) {
          if (line.page < candidate.page) continue;
          if (line.page === candidate.page && line.top <= candidate.top + candidate.h) continue;
          if (['header', 'footer', 'pageNumber'].includes(line.type)) continue;
          if (line.text.length > 40 && /^\[?(\d{1,3})\]?[.)]?\s+/.test(line.text)) score++;
        }
        return score >= 2;
      });
      const heading = scored.length ? scored[scored.length - 1] : headings[headings.length - 1];

      const candidates = lines.filter((l) => {
        if (l.page < heading.page) return false;
        if (l.page === heading.page && l.top <= heading.top + heading.h) return false;
        if (['header', 'footer', 'pageNumber'].includes(l.type)) return false;
        if (l.text.length > 400) return false;
        return true;
      }).sort((a, b) => (a.page - b.page) || (a.column === b.column ? a.top - b.top : a.column - b.column));

      let current = null;
      for (const line of candidates) {
        if (/^(appendix|supplementary|acknowledg)/i.test(line.text) && line.fontSize > 9.5) break;
        const numbered = line.text.match(/^\[?(\d{1,3})\]?[.)]?\s+/);
        if (numbered) {
          if (current) this.pushReference(current, refBlocks, referenceItems);
          current = { number: +numbered[1], lines: [line], page: line.page };
          consumedIds.add(line.id);
        } else if (current) {
          // 编号后的续行（含缩进/无编号）继续归入当前条目
          current.lines.push(line);
          consumedIds.add(line.id);
        }
      }
      if (current) this.pushReference(current, refBlocks, referenceItems);
      return { refBlocks, referenceItems, consumedIds };
    }

    pushReference(entry, refBlocks, referenceItems) {
      const first = entry.lines[0];
      const last = entry.lines[entry.lines.length - 1];
      const text = entry.lines.map((l) => l.text).join(' ').replace(/\s+/g, ' ').trim();
      if (!text) return;
      const x = Math.min(...entry.lines.map((l) => l.x));
      const y = first.top;
      const right = Math.max(...entry.lines.map((l) => l.x + l.w));
      const bottom = Math.max(...entry.lines.map((l) => l.top + l.h));
      const block = {
        id: 'ref-' + entry.number + '-' + entry.page,
        page: entry.page,
        type: 'ref',
        bbox: { x, y, w: right - x, h: bottom - y },
        column: first.column,
        order: 0,
        confidence: 0.55,
        sectionPath: ['References'],
        paragraphId: 'ref-' + entry.number + '-' + entry.page,
        captionFor: null,
        refNumber: entry.number,
        isFullWidth: false,
        isSidebar: false,
        boxGroup: null,
        text,
        fontSize: Math.min(...entry.lines.map((l) => l.fontSize)),
        isDuplicate: false,
        duplicateOf: null,
        manual: false,
        lines: entry.lines
      };
      refBlocks.push(block);
      referenceItems.push({
        id: entry.number,
        refNumber: entry.number,
        rawText: text,
        authors: '',
        title: text.replace(/^\[?\d+\]?[.)]?\s*/, '').split('.')[0] || text,
        year: (text.match(/\b(19|20)\d{2}\b/) || [''])[0],
        journal: '',
        doi: (text.match(/\b10\.\d{4,9}\/[^\s,;]+/) || [''])[0],
        url: '',
        page: entry.page,
        bbox: block.bbox,
        isDuplicate: false
      });
    }

    mergeLinesToBlocks(lines) {
      const rows = lines.slice().sort((a, b) => (a.page - b.page) || (String(a.column).localeCompare(String(b.column))) || (a.top - b.top));

      // 每个“页 + 栏”的常规行间距中位数，作为该栏段落边界的自适应基准
      const gapSamples = {};
      const groupKey = (line) => line.page + ':' + String(line.column);
      const byGroup = {};
      for (const line of rows) {
        (byGroup[groupKey(line)] = byGroup[groupKey(line)] || []).push(line);
      }
      for (const [key, group] of Object.entries(byGroup)) {
        const pLines = group.filter((l) => l.type === 'p').sort((a, b) => a.top - b.top);
        for (let i = 1; i < pLines.length; i++) {
          const gap = pLines[i].top - (pLines[i - 1].top + pLines[i - 1].h);
          if (gap > -2 && gap < Math.max(20, pLines[i].fontSize * 3)) (gapSamples[key] = gapSamples[key] || []).push(gap);
        }
      }
      const median = (values) => {
        if (!values || !values.length) return 0;
        const sorted = values.slice().sort((a, b) => a - b);
        return sorted[Math.floor(sorted.length / 2)];
      };
      const medianGapByKey = {};
      for (const [key, values] of Object.entries(gapSamples)) medianGapByKey[key] = median(values) || 0;

      const merged = [];
      const splitReasons = { gap: 0, sentence: 0, indent: 0, maxHeight: 0, font: 0, overlap: 0 };
      for (const line of rows) {
        if (['header', 'footer', 'pageNumber', 'h1', 'h2', 'title', 'caption', 'formula'].includes(line.type)) {
          merged.push(this.lineToBlock(line));
          continue;
        }
        const prev = merged[merged.length - 1];
        if (prev && prev.page === line.page && prev.column === line.column && prev.type === 'p') {
          const prevLine = prev.lines && prev.lines.length ? prev.lines[prev.lines.length - 1] : null;
          const key = groupKey(line);
          const medianGap = medianGapByKey[key] || 0;
          const gap = prevLine ? line.top - (prevLine.top + prevLine.h) : 999;
          const fontDelta = Math.abs((prev.fontSize || 8) - line.fontSize);
          const prevText = String(prev.text || '').trim();
          const nextText = String(line.text || '').trim();
          const hyphenContinuation = /[a-z]-$/.test(prevText) && /^[a-z]/.test(nextText);
          const endsSentence = /[.!?]["')\]]?\s*$/.test(prevText);
          const startsUpper = /^[A-Z0-9"'“(\[]/.test(nextText);
          const indent = prevLine ? line.x - prevLine.x : 0;
          const indented = indent > Math.max(line.fontSize * 1.1, 5);
          const gapTooLarge = gap > Math.max(line.fontSize * 1.55, medianGap * 1.35);
          const shortPrevious = prevLine && prevLine.w < (line.column === 'full' ? line.pageWidth * 0.55 : line.pageWidth * 0.28);
          const sentenceBreak = endsSentence && startsUpper
            && gap > Math.max(1, medianGap * 1.05)
            && (shortPrevious || indented || gap > medianGap * 1.45);
          const nextBlockTooTall = (line.top + line.h) - prev.bbox.y > line.pageHeight * 0.34;
          const tooManyLines = prev.lines.length >= 18;

          let split = false;
          let reason = '';
          if (fontDelta > 0.9) { split = true; reason = 'font'; }
          else if (hyphenContinuation) { split = false; }
          else if (nextBlockTooTall || tooManyLines) { split = true; reason = 'maxHeight'; }
          else if (gapTooLarge) { split = true; reason = 'gap'; }
          else if (sentenceBreak) { split = true; reason = 'sentence'; }
          else if (indented && (endsSentence || shortPrevious) && gap > medianGap * 0.65) { split = true; reason = 'indent'; }

          if (!split && gap > -2) {
            let add = line.text;
            if (/[a-z]-$/.test(prev.text) && /^[a-z]/.test(add)) {
              prev.text = prev.text.replace(/-$/, '') + add;
            } else {
              prev.text += ' ' + add;
            }
            prev.lines.push(line);
            prev.bbox.w = Math.max(prev.bbox.x + prev.bbox.w, line.x + line.w) - prev.bbox.x;
            prev.bbox.h = (line.top + line.h) - prev.bbox.y;
            continue;
          }
          if (reason) splitReasons[reason]++;
          else if (gap < -2) splitReasons.overlap++;
        }
        const block = this.lineToBlock(line);
        block.type = 'p';
        merged.push(block);
      }
      this.lastParagraphStats = {
        lines: lines.length,
        paragraphs: merged.length,
        merged: lines.length - merged.length,
        splitReasons
      };
      PR.diag('[parse:paragraphs]', this.lastParagraphStats);
      return merged;
    }

    lineToBlock(line) {
      return {
        id: line.id,
        page: line.page,
        type: line.type === 'header' || line.type === 'footer' || line.type === 'pageNumber' ? line.type : (line.type === 'p' ? 'p' : line.type),
        bbox: { x: line.x, y: line.top, w: line.w, h: line.h },
        column: line.column,
        order: 0,
        confidence: line.confidence,
        sectionPath: [],
        paragraphId: line.id,
        captionFor: null,
        refNumber: null,
        isFullWidth: line.column === 'full',
        isSidebar: false,
        boxGroup: null,
        text: line.text,
        fontSize: line.fontSize,
        fontName: line.fontName || '',
        bold: !!line.bold,
        color: line.color || null,
        isDuplicate: false,
        duplicateOf: null,
        manual: false,
        lines: [line]
      };
    }
  }

  PR.ParseService = ParseService;
})();
