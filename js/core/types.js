/* ============================================================
 * Papereader · core/types.js
 * 统一文档模型常量。Block 字段契约：
 * { id, page, type, bbox{x,y,w,h}(页内点坐标·top-down), column, order,
 *   confidence, sectionPath, paragraphId, captionFor, refNumber,
 *   isFullWidth, isSidebar, boxGroup, text, fontSize }
 * ============================================================ */
(function () {
  'use strict';

  PR.LOW_CONF = 0.65;

  PR.TYPE_META = {
    journalMeta: { label: '期刊页眉', color: '#8f9aa3' },
    title: { label: '标题', color: '#0e6f6a' },
    authors: { label: '作者', color: '#2f7d4f' },
    affiliation: { label: '单位', color: '#6cc08e' },
    abstract: { label: '摘要', color: '#2467c7' },
    keywords: { label: '关键词', color: '#7fa9e8' },
    heading: { label: '标题块', color: '#bf4636' },
    h1: { label: 'H1', color: '#bf4636' },
    h2: { label: 'H2', color: '#e08072' },
    h3: { label: 'H3', color: '#ef9fb4' },
    author: { label: '作者', color: '#2f7d4f' },
    p: { label: '正文', color: '#0e6f6a' },
    sidebar: { label: '浮动栏', color: '#c07f0e' },
    figure: { label: '图片', color: '#7b4fc7' },
    caption: { label: '图注', color: '#c2a4ef' },
    tableCaption: { label: '表注', color: '#d98a3d' },
    table: { label: '表格', color: '#b5651d' },
    footnote: { label: '脚注', color: '#8f9aa3' },
    formula: { label: '公式', color: '#d94f8a' },
    ref: { label: '参考文献', color: '#5c6a76' },
    header: { label: '页眉', color: '#a9b3ba' },
    footer: { label: '页脚', color: '#a9b3ba' },
    pageNumber: { label: '页码', color: '#a9b3ba' },
    glossary: { label: '术语框', color: '#2f9e8f' },
    box: { label: 'Box', color: '#d94f8a' },
    notice: { label: '提示', color: '#c07f0e' },
    page: { label: '页边界', color: '#a9b3ba' }
  };

  PR.FRONT_TYPES = ['journalMeta', 'title', 'author', 'authors', 'affiliation', 'abstract', 'keywords', 'header'];
  PR.HIDDEN_TYPES = ['header', 'footer', 'pageNumber'];
  // formula 被明确排除：公式由 Overlay 隔离渲染，不进普通段落 / 翻译 / 选区锚点
  PR.PARAGRAPH_TYPES = ['p', 'abstract', 'sidebar', 'footnote', 'caption', 'tableCaption', 'box', 'glossary', 'ref'];

  PR.RE = {
    caption: /^(fig(?:ure)?\.?\s*\d+|图\s*\d+)/i,
    refHead: /^(references|bibliography|参考文献)\s*$/i,
    cjk: /[\u4e00-\u9fff]/
  };

  PR.normTitle = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff]/g, '');
  PR.HL_COLORS = ['hl-1', 'hl-2', 'hl-3', 'hl-4', 'hl-5'];
})();
