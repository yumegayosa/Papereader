/* ============================================================
 * Papereader · core/pdf-text.js
 * Helvetica 度量 / 换行 / PDF 字符串转义。示例 PDF 生成与文本导入共用。
 * ============================================================ */
(function () {
  'use strict';

  const HW = { ' ': 278, '!': 278, '"': 355, '#': 556, $: 556, '%': 889, '&': 667, "'": 191, '(': 333, ')': 333, '*': 389, '+': 584, ',': 278, '-': 333, '.': 278, '/': 278, ':': 278, ';': 278, '<': 584, '=': 584, '>': 584, '?': 556, '@': 1015, '[': 278, '\\': 278, ']': 278, '^': 469, _: 556, '`': 333, '{': 334, '|': 260, '}': 334, '~': 584 };
  '0123456789'.split('').forEach((c) => { HW[c] = 556; });
  Object.assign(HW, {
    A: 667, B: 667, C: 722, D: 722, E: 667, F: 611, G: 778, H: 722, I: 278, J: 500, K: 667, L: 556, M: 833, N: 722, O: 778, P: 667, Q: 778, R: 722, S: 667, T: 611, U: 722, V: 667, W: 944, X: 667, Y: 667, Z: 611,
    a: 556, b: 556, c: 500, d: 556, e: 556, f: 278, g: 556, h: 556, i: 222, j: 222, k: 500, l: 222, m: 833, n: 556, o: 556, p: 556, q: 556, r: 333, s: 500, t: 278, u: 556, v: 500, w: 722, x: 500, y: 500, z: 500
  });

  const FS = {
    journalMeta: 7.5, header: 7.5, footer: 6.5, pageNumber: 8,
    title: 15, authors: 9.5, affiliation: 7.5, abstract: 8.2, keywords: 7.8,
    h1: 10.5, h2: 9, h3: 8.3, p: 8.2, sidebar: 7.3, caption: 7.6,
    tableCaption: 7.6, table: 7.5, footnote: 7, formula: 9.2,
    ref: 6.9, glossary: 7.3, box: 7.5
  };
  const FONT = { title: 'F2', h1: 'F2', h2: 'F2', h3: 'F2', authors: 'F2', keywords: 'F3', caption: 'F3', tableCaption: 'F3', formula: 'F3' };

  function charWidth(ch, fontSize, bold) {
    return fontSize * (HW[ch] != null ? HW[ch] : 556) / 1000 * (bold ? 1.04 : 1);
  }
  function textWidth(text, fontSize, bold) {
    let w = 0;
    for (const ch of String(text)) w += charWidth(ch, fontSize, bold);
    return w;
  }
  function escapePdf(text) {
    return String(text).replace(/[^\x20-\x7E]/g, '?').replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
  }
  function wrap(text, width, fontSize, bold) {
    const out = [];
    for (const paragraph of String(text).split('\n')) {
      const words = paragraph.split(/\s+/).filter(Boolean);
      if (!words.length) { out.push(''); continue; }
      let line = '';
      for (const word of words) {
        const trial = line ? line + ' ' + word : word;
        if (textWidth(trial, fontSize, bold) > width && line) { out.push(line); line = word; }
        else line = trial;
      }
      if (line) out.push(line);
    }
    return out;
  }
  function measure(text, width, fontSize, bold, lineHeight) {
    const lines = wrap(text, width, fontSize, bold);
    return { lines, height: lines.length * (lineHeight || fontSize * 1.36) };
  }

  PR.PdfText = { HW, FS, FONT, charWidth, textWidth, escapePdf, wrap, measure };
})();
