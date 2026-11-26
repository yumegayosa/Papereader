/* ============================================================
 * Papereader · services/reference-link-service.js
 * 参考文献 DOI / URL 外链热区。
 *
 * 输入只消费结构化 JSON 中 type=ref/reference 的 Block，
 * 正则提取 DOI/URL，再用 TextSnap（DOM Range.getClientRects）吸附到
 * TextLayer 的真实文字位置；绝不用 Block bbox 直接当热区。
 *
 * 注意：Overlay 根仍是 pointer-events:none；本类渲染的 .ref-link-hot
 * 是唯一显式 pointer-events:auto 的“外链”热区（与点击代理型引用热区区分）。
 * ============================================================ */
(function () {
  'use strict';

  const DOI_URL_RE = /\bhttps?:\/\/doi\.org\/10\.\d{4,9}\/\s*[-._;()/:A-Z0-9]+/gi;
  const URL_RE = /\bhttps?:\/\/[^\s<>"'，。；、）)\]]+/gi;
  const DOI_RE = /\b10\.\d{4,9}\/[-._;()/:A-Z0-9]+/gi;

  class ReferenceLinkService {
    constructor(app) {
      this.app = app;
      this.links = [];
      this.byPage = new Map();
    }

    build(doc) {
      this.links = [];
      this.byPage.clear();
      if (!doc) return this;
      const refTypes = new Set(['ref', 'reference', 'bibliography']);
      for (const block of (doc.blocks || [])) {
        if (!refTypes.has(block.type) || !block.text || !block.bbox) continue;
        for (const item of this.extractLinks(block.text)) {
          const link = {
            id: 'reflink-' + block.id + '-' + this.links.length,
            blockId: block.id,
            page: block.page,
            bbox: Object.assign({}, block.bbox),
            text: item.text,
            href: item.href,
            kind: item.kind,
            pdfRects: [],
            calibrated: false,
            hiddenReason: null
          };
          this.links.push(link);
          if (!this.byPage.has(link.page)) this.byPage.set(link.page, []);
          this.byPage.get(link.page).push(link);
        }
      }
      PR.diag && PR.diag('[reference-links:build]', {
        links: this.links.length,
        pages: [...this.byPage.keys()],
        sample: this.links.slice(0, 5).map((l) => l.kind + ':' + l.text)
      });
      return this;
    }

    extractLinks(text) {
      const source = String(text || '');
      const out = [];
      const urlRanges = [];
      let match;
      // 先处理 doi.org URL：允许 “10.1007/ s10914-…” 这类跨行/空格断裂，
      // 但若后缀后面紧跟 “– 123” 页码范围，则视为抽取残片不生成错误链接。
      DOI_URL_RE.lastIndex = 0;
      while ((match = DOI_URL_RE.exec(source))) {
        const after = source.slice(match.index + match[0].length);
        if (/^\s*[–—−-]\s*[A-Za-z]?\d/.test(after)) continue;
        const value = this.trimLink(match[0].replace(/\s+/g, ''));
        if (!value || /\/$/.test(value)) continue;
        urlRanges.push([match.index, match.index + match[0].length]);
        out.push({ text: value, href: value, kind: 'doi' });
      }
      URL_RE.lastIndex = 0;
      while ((match = URL_RE.exec(source))) {
        const start = match.index;
        if (urlRanges.some(([a, b]) => start >= a && start < b)) continue;
        const value = this.trimLink(match[0]);
        if (!value) continue;
        // doi.org 前缀但未能组成完整 DOI 的残片不生成外链。
        if (/^https?:\/\/doi\.org\//i.test(value)) continue;
        urlRanges.push([start, start + value.length]);
        out.push({ text: value, href: value, kind: 'url' });
      }
      DOI_RE.lastIndex = 0;
      while ((match = DOI_RE.exec(source))) {
        const start = match.index;
        if (urlRanges.some(([a, b]) => start >= a && start < b)) continue;
        const value = this.trimLink(match[0]);
        if (!value) continue;
        out.push({ text: value, href: 'https://doi.org/' + value, kind: 'doi' });
      }
      // 同一 Block 内去重（URL 与 DOI 可能指向同一目标，但文本不同时仍保留 URL）
      const seen = new Set();
      return out.filter((item) => {
        const key = item.href;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
    }

    trimLink(raw) {
      let value = String(raw || '').replace(/[.,;:!?]+$/g, '');
      while (/[)\]}]$/.test(value)) {
        const open = (value.match(/[([{]/g) || []).length;
        const close = (value.match(/[)\]}]/g) || []).length;
        if (close <= open) break;
        value = value.slice(0, -1);
      }
      return value;
    }

    renderPage(pageNum, pageEl) {
      const links = this.byPage.get(+pageNum);
      if (!links || !links.length) return;
      for (const link of links) {
        link.hiddenReason = null;
        // TextSnap 内部使用 Range.getClientRects()，跨 span/跨行返回并集矩形。
        const snap = PR.TextSnap.snap(pageEl, link.text, link.bbox, pageEl.pageHeight, { allowBBoxFallback: false });
        link.pdfRects = snap.pdfRects;
        link.calibrated = snap.matched;
        if (!snap.matched || !snap.localRects.length) {
          link.hiddenReason = 'exact-text-miss';
          PR.diag && PR.diag('[reference-links:skip]', { text: link.text, page: link.page, kind: link.kind });
          continue;
        }
        const rects = PR.Coord.mergeRects(snap.localRects, { gapTol: 2, minSize: 1 });
        rects.forEach((rect, index) => {
          const el = document.createElement('a');
          el.className = 'ref-link-hot';
          el.href = link.href;
          el.target = '_blank';
          el.rel = 'noopener noreferrer';
          el.tabIndex = index === 0 ? 0 : -1;
          el.setAttribute('role', 'link');
          el.setAttribute('aria-label', (link.kind === 'doi' ? '打开 DOI ' : '打开链接 ') + link.text);
          el.title = (link.kind === 'doi' ? 'DOI: ' : 'URL: ') + link.text + ' · 新标签页打开';
          this.app.overlay.place(el, rect);
          el.addEventListener('click', (event) => {
            event.preventDefault();
            event.stopPropagation();
            window.open(link.href, '_blank', 'noopener,noreferrer');
          });
          el.addEventListener('keydown', (event) => {
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault();
              window.open(link.href, '_blank', 'noopener,noreferrer');
            }
          });
          pageEl.overlay.appendChild(el);
        });
      }
    }

    selfCheck() {
      return {
        total: this.links.length,
        calibrated: this.links.filter((l) => l.calibrated).length,
        missed: this.links.filter((l) => l.hiddenReason).length,
        byKind: this.links.reduce((acc, l) => { acc[l.kind] = (acc[l.kind] || 0) + 1; return acc; }, {})
      };
    }
  }

  PR.ReferenceLinkService = ReferenceLinkService;
})();
