/* ============================================================
 * Papereader · services/metadata-service.js
 * 元数据/作者识别：结构字段优先，物理版面特征兜底。
 * - 标题：首页上半区、偏下（避开期刊运行头）、大字号、足够宽度、相邻行合并
 * - 作者：标题正下方最近窗口，字号位于正文与标题之间；合并同字号连续行
 * - 正文字号取“众数”，不再用中位数/分位数猜测
 * - bold/color/fontName 是物理样式信号；正则只用于 Abstract/DOI 等极小辅助
 * ============================================================ */
(function () {
  'use strict';

  class MetadataService {
    constructor(app) { this.app = app; }

    extract(doc) {
      if (!doc) return { title: '', authors: '', year: '', source: 'none', confidence: 0 };
      const profile = this.classifyDocument(doc);
      const kindFields = {
        documentKind: profile.kind,
        supplemental: profile.supplemental,
        visualAreaRatio: profile.visualAreaRatio,
        largeVisualCount: profile.largeVisuals.length
      };
      const backend = doc.backendMeta || null;
      if (backend && (backend.title || backend.authors || backend.author || backend.authorsList)) {
        const backendAuthors = backend.authors
          || backend.author
          || (Array.isArray(backend.authorsList) ? backend.authorsList.join(', ') : '');
        return Object.assign({
          title: String(backend.title || '').trim(),
          authors: String(Array.isArray(backendAuthors) ? backendAuthors.join(', ') : backendAuthors || '').trim(),
          year: String(backend.year || '').trim(),
          venue: String(backend.journal || backend.venue || '').trim(),
          doi: String(backend.doi || '').trim(),
          url: String(backend.url || '').trim(),
          source: 'backend',
          confidence: 0.99,
          evidence: { note: '后端解析服务返回值' }
        }, kindFields);
      }

      const page1 = (doc.pages || [])[0] || { page: 1, width: 612, height: 792 };
      const H = page1.height || 792;
      const W = page1.width || 612;
      const bodySize = this.bodyFont(doc);
      const bodyName = this.bodyFontName(doc);
      const blocks = (doc.blocks || []).filter((b) =>
        b.page === page1.page && b.bbox && String(b.text || '').trim() &&
        !PR.HIDDEN_TYPES.includes(b.type) &&
        !['abstract', 'keywords', 'footnote', 'ref', 'caption', 'tableCaption', 'figure', 'formula'].includes(b.type)
      );

      // 1) 标题：物理位置（避开页眉/期刊运行头）+ 字号 + 宽度 + 强调；相邻同号行合并。
      let titleBlocks = this.findTitleBlocks(blocks, H, W, bodySize);
      if (!titleBlocks.length) {
        const fallback = blocks
          .filter((b) => b.type === 'title' || b.type === 'heading')
          .sort((a, b) => (this.fontSize(b) - this.fontSize(a)) || (a.bbox.y - b.bbox.y));
        if (fallback.length) titleBlocks = [fallback[0]];
      }
      const title = titleBlocks.map((b) => this.clean(b.text)).join(' ').replace(/\s+/g, ' ').trim();
      const titleBottom = titleBlocks.length ? Math.max(...titleBlocks.map((b) => b.bbox.y + b.bbox.h)) : 0;
      const titleFont = titleBlocks.length ? Math.max(...titleBlocks.map((b) => this.fontSize(b))) : bodySize;

      // 2) 作者级联：后端字段（已在上面返回）→ author 类型块 → 首页角色前缀
      //    → 标题下方字号窗口 → 通用文本兜底。
      let authorBlocks = blocks.filter((b) => b.type === 'authors' || b.type === 'author');
      let authorRule = authorBlocks.length ? 'structured-author-block' : '';
      if (!authorBlocks.length) {
        authorBlocks = this.findAuthorPrefixBlocks(blocks, titleBlocks, H);
        if (authorBlocks.length) authorRule = 'first-page-role-prefix';
      }
      if (!authorBlocks.length && title) {
        authorBlocks = this.findAuthorBlocks(blocks, titleBlocks, H, bodySize, titleFont);
        if (authorBlocks.length) authorRule = 'below-title-font-window';
      }
      if (!authorBlocks.length && title) {
        authorBlocks = this.findAuthorFallbackBlocks(blocks, titleBlocks, H);
        if (authorBlocks.length) authorRule = 'below-title-text-fallback';
      }
      const authors = authorBlocks.map((b) => this.clean(b.text)).join(' ').replace(/\s+/g, ' ').replace(/\s+([,;])/g, '$1').trim();

      // 3) 年/DOI/venue：仍以结构字段/页面文本为辅助，不参与作者/标题结构判断。
      let year = '';
      let doi = '';
      let venue = '';
      const headerBlocks = (doc.blocks || []).filter((b) => b.page === 1 && ['journalMeta', 'header', 'title', 'authors', 'author', 'affiliation'].includes(b.type));
      const page1Text = blocks.map((b) => b.text || '').join(' ');
      const frontText = headerBlocks.map((b) => b.text || '').join(' ') + ' ' + page1Text;
      const yearMatch = (frontText.match(/\b(19|20)\d{2}\b/) || ((doc.references || []).map((r) => r.year).filter(Boolean).join(' ').match(/\b(19|20)\d{2}\b/)) || [''])[0];
      year = yearMatch || '';
      const doiMatch = frontText.match(/\b10\.\d{4,9}\/[-._;()/:A-Z0-9]+\b/i);
      if (doiMatch) doi = doiMatch[0];
      const journalBlock = blocks.find((b) => b.type === 'journalMeta') ||
        blocks.find((b) => b.bbox.y < titleBlocks[0]?.bbox.y && this.fontSize(b) <= titleFont * 0.95 && this.clean(b.text).length <= 100);
      if (journalBlock) venue = this.clean(journalBlock.text).slice(0, 120);

      return Object.assign({
        title,
        authors,
        year,
        doi,
        venue,
        url: '',
        source: 'spatial',
        confidence: title ? (authors ? 0.88 : 0.72) : 0.2,
        evidence: {
          titleBlockIds: titleBlocks.map((b) => b.id),
          authorBlockIds: authorBlocks.map((b) => b.id),
          authorRule,
          bodyFont: bodySize,
          bodyFontName: bodyName,
          rule: '标题=首页偏下大字号宽文本块；作者=后端字段/角色前缀/标题下方字号窗口/文本兜底级联'
        }
      }, kindFields);
    }

    // 图表型 / 补充材料文档：不靠字号启发式，目录走 Figure/Table 图注。
    classifyDocument(doc) {
      if (!doc) return { kind: 'article', supplemental: false, visualAreaRatio: 0, largeVisuals: [] };
      const page1Text = (doc.blocks || [])
        .filter((b) => b.page === 1 && b.text)
        .map((b) => String(b.text))
        .join(' ')
        .replace(/\s+/g, ' ');
      const supplemental = /(?:supplemental|supplementary|supporting)\s+(?:information|materials?|data)\b|\bdata\s+s\d+\b/i.test(page1Text);
      const visualAreaRatio = this.visualAreaRatio(doc);
      const largeVisuals = this.findLargeVisuals(doc);
      const kind = (supplemental || visualAreaRatio >= 0.9) ? 'graphics' : 'article';
      const profile = { kind, supplemental, visualAreaRatio, largeVisuals };
      doc.documentProfile = profile;
      doc.largeVisuals = largeVisuals;
      return profile;
    }

    isGraphicsDocument(doc) {
      if (!doc) return false;
      if (doc.documentProfile) return doc.documentProfile.kind === 'graphics';
      if (doc.metadata && doc.metadata.documentKind) return doc.metadata.documentKind === 'graphics';
      return this.classifyDocument(doc).kind === 'graphics';
    }

    findLargeVisuals(doc) {
      const list = [];
      const seen = new Set();
      const add = (page, bbox, id) => {
        if (!bbox) return;
        const dims = PR.DocumentModel.pageDims(doc, page);
        if (bbox.h <= dims.H * 0.5) return;
        const key = page + '|' + Math.round(bbox.x) + '|' + Math.round(bbox.y) + '|' + Math.round(bbox.w) + '|' + Math.round(bbox.h);
        if (seen.has(key)) return;
        seen.add(key);
        list.push({ page, bbox: Object.assign({}, bbox), id: id || null });
      };
      for (const im of (doc.images || [])) add(im.page, im.bbox, im.id);
      for (const b of (doc.blocks || [])) {
        if (['figure', 'table'].includes(b.type)) add(b.page, b.bbox, b.id);
      }
      return list;
    }

    visualAreaRatio(doc) {
      if (!doc || !doc.pages || !doc.pages.length) return 0;
      const images = doc.images || [];
      const figureBlocks = (doc.blocks || []).filter((b) => b.type === 'figure' && b.bbox);
      const useImages = images.length > 0;
      let covered = 0;
      let total = 0;
      const GX = 40;
      const GY = 52;
      for (const page of doc.pages) {
        const W = page.width || 612;
        const H = page.height || 792;
        total += W * H;
        const rects = (useImages
          ? images.filter((im) => im.page === page.page && im.bbox)
            .map((im) => im.bbox)
          : figureBlocks.filter((b) => b.page === page.page)
            .map((b) => b.bbox));
        if (!rects.length) continue;
        let hits = 0;
        for (let gx = 0; gx < GX; gx++) {
          const x = (gx + 0.5) / GX * W;
          for (let gy = 0; gy < GY; gy++) {
            const y = (gy + 0.5) / GY * H;
            for (const r of rects) {
              if (x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h) { hits++; break; }
            }
          }
        }
        covered += (hits / (GX * GY)) * W * H;
      }
      return total > 0 ? covered / total : 0;
    }

    isInsideLargeVisual(block, doc) {
      if (!block || !block.bbox || ['caption', 'tableCaption', 'ref'].includes(block.type)) return false;
      for (const visual of (doc && doc.largeVisuals || [])) {
        if (visual.page !== block.page) continue;
        const cx = block.bbox.x + block.bbox.w / 2;
        const cy = block.bbox.y + block.bbox.h / 2;
        if (cx >= visual.bbox.x && cx <= visual.bbox.x + visual.bbox.w
          && cy >= visual.bbox.y && cy <= visual.bbox.y + visual.bbox.h) return true;
      }
      return false;
    }

    findTitleBlocks(blocks, H, W, bodySize) {
      const top = blocks.filter((b) =>
        b.bbox.y >= H * 0.08 && b.bbox.y < H * 0.58 &&
        this.clean(b.text).length >= 4 && this.clean(b.text).length <= 320 &&
        b.bbox.w >= W * 0.2 &&
        !/^(abstract|摘要|keywords?|doi|received|accepted|available)\b/i.test(this.clean(b.text)) &&
        !/^(supplemental|supplementary|supporting)\s+(information|materials?|data)\b/i.test(this.clean(b.text))
      );
      if (!top.length) {
        // 杂志标题可能在页面更靠上；退回 title/大字号块，不套用期刊运行头。
        return blocks
          .filter((b) => (b.type === 'title' || b.type === 'heading') && this.fontSize(b) >= bodySize * 1.4)
          .sort((a, b) => this.fontSize(b) - this.fontSize(a))
          .slice(0, 2)
          .sort((a, b) => a.bbox.y - b.bbox.y);
      }
      const maxFont = Math.max(...top.map((b) => this.fontSize(b)));
      const pool = top
        .filter((b) => this.fontSize(b) >= Math.max(bodySize * 1.35, maxFont * 0.82))
        .sort((a, b) => a.bbox.y - b.bbox.y);
      if (!pool.length) return [];
      const maxWidth = Math.max(...pool.map((b) => b.bbox.w));
      // 期刊运行头通常比正文标题短；用相对最大宽度剔除，而不是匹配期刊名文本。
      const chosen = pool.filter((b) => b.bbox.w >= Math.max(W * 0.22, maxWidth * 0.58));
      if (!chosen.length) return [pool[0]];
      // 只合并相邻同字号标题行，避免把下方摘要首行吸进来。
      const first = chosen[0];
      const out = [first];
      let bottom = first.bbox.y + first.bbox.h;
      for (const b of chosen.slice(1)) {
        if (b === first) continue;
        const fontDelta = Math.abs(this.fontSize(b) - this.fontSize(first));
        const gap = b.bbox.y - bottom;
        if (fontDelta <= 1.8 && gap <= Math.max(20, this.fontSize(first) * 2.4)) {
          out.push(b);
          bottom = Math.max(bottom, b.bbox.y + b.bbox.h);
        } else if (b.bbox.y > first.bbox.y && gap > 4) {
          break;
        }
      }
      return out;
    }

    findAuthorBlocks(blocks, titleBlocks, H, bodySize, titleFont) {
      if (!titleBlocks.length) return [];
      const titleBottom = Math.max(...titleBlocks.map((b) => b.bbox.y + b.bbox.h));
      const titleLeft = Math.min(...titleBlocks.map((b) => b.bbox.x));
      const titleRight = Math.max(...titleBlocks.map((b) => b.bbox.x + b.bbox.w));
      const windowBottom = Math.min(H * 0.58, titleBottom + Math.max(60, H * 0.16));
      let pool = blocks.filter((b) => {
        if (titleBlocks.includes(b)) return false;
        if (b.bbox.y < titleBottom - 2 || b.bbox.y > windowBottom) return false;
        const font = this.fontSize(b);
        if (font < bodySize * 1.03 || font > titleFont * 0.94) return false;
        const cx = b.bbox.x + b.bbox.w / 2;
        if (cx < titleLeft - 12 || cx > titleRight + 12) return false;
        if (b.type === 'affiliation') return false;
        return true;
      });
      if (!pool.length) return [];
      // 若摘要/DOI 锚点存在，只取锚点上方最近的一簇；否则取窗口内最大字号簇。
      const anchor = blocks.find((b) =>
        b.type === 'abstract' || /^(abstract|摘要)\b/i.test(this.clean(b.text)) || /\b10\.\d{4,9}\//.test(this.clean(b.text))
      );
      if (anchor && anchor.bbox.y > titleBottom) pool = pool.filter((b) => b.bbox.y < anchor.bbox.y - 2);
      if (!pool.length) return [];
      const maxFont = Math.max(...pool.map((b) => this.fontSize(b)));
      const main = pool.filter((b) => Math.abs(this.fontSize(b) - maxFont) <= 0.6).sort((a, b) => (a.bbox.y - b.bbox.y) || (a.bbox.x - b.bbox.x));
      const out = [];
      for (const b of main) {
        const prev = out[out.length - 1];
        if (prev && Math.abs((b.bbox.y) - (prev.bbox.y + prev.bbox.h)) > Math.max(12, maxFont * 2.2) && b.bbox.y - prev.bbox.y > maxFont * 1.5) break;
        out.push(b);
      }
      return out;
    }

    // 科普杂志/多角色署名：撰文、翻译、审校、By、Author(s): 等前缀。
    findAuthorPrefixBlocks(blocks, titleBlocks, H) {
      const re = /^\s*(?:撰文|作者\s*[：:]|By\s+[A-ZÀ-Ý\u4e00-\u9fff]|Author(?:\(s\)|s)?\s*[:：]|翻译\s*[：:]?|Translated\s+by|Written\s+by|Text\s+by)/i;
      const titleIds = new Set((titleBlocks || []).map((b) => b.id));
      const titleBottom = titleBlocks && titleBlocks.length
        ? Math.max(...titleBlocks.map((b) => b.bbox.y + b.bbox.h))
        : 0;
      const matches = blocks.filter((b) => {
        if (!b.bbox || titleIds.has(b.id)) return false;
        const text = this.clean(b.text);
        if (text.length < 5 || text.length > 260) return false;
        if (b.bbox.y < titleBottom - 2 || b.bbox.y > H * 0.62) return false;
        return re.test(text);
      }).sort((a, b) => a.bbox.y - b.bbox.y);
      if (!matches.length) return [];
      const out = [matches[0]];
      for (const block of matches.slice(1)) {
        const prev = out[out.length - 1];
        if (block.bbox.y - (prev.bbox.y + prev.bbox.h) > Math.max(28, this.fontSize(prev) * 3.2)) break;
        out.push(block);
      }
      return out.slice(0, 3);
    }

    // 最后的文本兜底：标题下方、短文本、含空格/逗号、无摘要/DOI/邮箱/机构/数字噪声。
    findAuthorFallbackBlocks(blocks, titleBlocks, H) {
      if (!titleBlocks || !titleBlocks.length) return [];
      const titleIds = new Set(titleBlocks.map((b) => b.id));
      const titleBottom = Math.max(...titleBlocks.map((b) => b.bbox.y + b.bbox.h));
      const excludedTypes = new Set(['title', 'h1', 'h2', 'h3', 'heading', 'abstract', 'ref', 'caption',
        'tableCaption', 'figure', 'formula', 'header', 'footer', 'pageNumber', 'journalMeta']);
      const pool = blocks.filter((b) => {
        if (!b.bbox || titleIds.has(b.id) || excludedTypes.has(b.type)) return false;
        if (b.bbox.y < titleBottom - 2 || b.bbox.y > H * 0.62) return false;
        const text = this.clean(b.text);
        if (text.length < 5 || text.length > 150) return false;
        if (!/[\s,，、;；]/.test(text)) return false;
        if (/(abstract|摘要|doi|https?:|www\.|received|accepted|keywords?)/i.test(text)) return false;
        if (/@/.test(text)) return false;
        if (/(university|institute|department|academy|laborator|school of|大学|学院|研究所|实验室)/i.test(text)) return false;
        const noisy = (text.match(/[\d@#$%^&*_+=<>|/\\[\]{}()]/g) || []).length;
        if (noisy / text.length > 0.32) return false;
        return true;
      }).sort((a, b) => a.bbox.y - b.bbox.y);
      if (!pool.length) return [];
      const out = [pool[0]];
      let bottom = pool[0].bbox.y + pool[0].bbox.h;
      for (const block of pool.slice(1)) {
        if (block.bbox.y - bottom > Math.max(20, this.fontSize(block) * 2.6)) break;
        out.push(block);
        bottom = block.bbox.y + block.bbox.h;
      }
      return out.slice(0, 3);
    }

    clean(value) {
      return String(value || '').replace(/\s+/g, ' ').trim();
    }

    fontSize(block) {
      if (!block) return 8;
      const line = block.lines && block.lines[0];
      return Number(block.fontSize || (line && (line.fontSize || line.h)) || PR.PdfText.FS[block.type] || 8) || 8;
    }

    fontNameOf(block) {
      return String(block && (block.fontName || (block.lines && block.lines[0] && block.lines[0].fontName)) || '');
    }

    isEmphasized(block, doc) {
      if (!block) return false;
      if (block.bold) return true;
      const color = String(block.color || '').trim().toLowerCase();
      if (color && color !== 'black' && !/^#(?:0{3}|0{6})$/.test(color)) return true;
      const name = this.fontNameOf(block);
      if (!name) return false;
      if (/bold|black|semibold|demi|heavy/i.test(name)) return true;
      const bodyName = doc ? this.bodyFontName(doc) : '';
      return !!(bodyName && name !== bodyName);
    }

    /** 正文字号众数：取出现次数最多的字号（保留一位小数，抵抗字体细小差异）。 */
    bodyFont(doc) {
      if (this._bodyDoc === doc) return this._bodySize;
      const counts = new Map();
      for (const b of (doc && doc.blocks || [])) {
        if (!['p', 'abstract'].includes(b.type) || b.isSidebar) continue;
        const size = Math.round(this.fontSize(b) * 10) / 10;
        if (size < 4 || size > 30) continue;
        counts.set(size, (counts.get(size) || 0) + 1);
      }
      let best = Number(PR.PdfText.FS.p) || 9;
      let bestCount = -1;
      for (const [size, count] of counts.entries()) {
        if (count > bestCount || (count === bestCount && size < best)) { best = size; bestCount = count; }
      }
      this._bodyDoc = doc;
      this._bodySize = best;
      return best;
    }

    /** 正文字体名众数：用于把非正文字体（粗体/标题字体）作为强调信号。 */
    bodyFontName(doc) {
      if (this._bodyNameDoc === doc) return this._bodyName;
      const counts = new Map();
      for (const b of (doc && doc.blocks || [])) {
        if (!['p', 'abstract'].includes(b.type) || b.isSidebar) continue;
        const name = this.fontNameOf(b);
        if (!name) continue;
        counts.set(name, (counts.get(name) || 0) + 1);
      }
      let best = '';
      let bestCount = -1;
      for (const [name, count] of counts.entries()) {
        if (count > bestCount) { best = name; bestCount = count; }
      }
      this._bodyNameDoc = doc;
      this._bodyName = best;
      return best;
    }

    pageHeight(doc, page) {
      const p = (doc && doc.pages || []).find((x) => x.page === page) || (doc && doc.pages || [])[0];
      return (p && p.height) || 792;
    }

    // 仅使用物理坐标与类型判断页眉页脚，不再做文本语义正则。
    isPageMarginalText(block, doc) {
      if (!block || !block.bbox) return true;
      const H = this.pageHeight(doc, block.page);
      if (block.bbox.y < H * 0.10) return true;
      if (block.bbox.y + block.bbox.h > H * 0.90) return true;
      return ['journalMeta', 'header', 'footer', 'pageNumber'].includes(block.type);
    }

    // 图片内文字：只用图片 bbox 与块类型判断（图注区域由 TocService 物理排除）。
    isFigureText(block, doc) {
      if (!block || !block.bbox) return false;
      if (['figure', 'table', 'caption', 'tableCaption'].includes(block.type)) return true;
      for (const image of (doc && doc.images || [])) {
        if (!image.bbox || image.page !== block.page) continue;
        const ix = Math.max(0, Math.min(block.bbox.x + block.bbox.w, image.bbox.x + image.bbox.w) - Math.max(block.bbox.x, image.bbox.x));
        const iy = Math.max(0, Math.min(block.bbox.y + block.bbox.h, image.bbox.y + image.bbox.h) - Math.max(block.bbox.y, image.bbox.y));
        if (!ix || !iy) continue;
        const area = Math.max(1, block.bbox.w * block.bbox.h);
        if ((ix * iy) / area >= 0.7) return true;
      }
      return false;
    }
  }

  PR.MetadataService = MetadataService;
})();
