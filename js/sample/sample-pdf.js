/* ============================================================
 * Papereader · sample/sample-pdf.js
 * 用最小 PDF 写入器生成示例论文（保留双栏/浮动栏/页眉/图片坐标）。
 * 生成的是真实 PDF：pdf.js 渲染成原版图，文本可被 TextLayer 选中。
 * 写入原生 /Link 注释仅用于演示「禁用原生渲染 → Overlay 接管」。
 * ============================================================ */
(function () {
  'use strict';

  function buildPdf(raw) {
    const pages = raw.pages || [{ page: 1, width: 612, height: 792 }];
    const N = pages.length;
    const W0 = pages[0].width || 612;
    const H0 = pages[0].height || 792;
    const CATALOG = 1;
    const PAGES = 2;
    const F1 = 3;
    const F2 = 4;
    const F3 = 5;
    const pageObjNum = (i) => 6 + i * 2;
    const contentObjNum = (i) => 7 + i * 2;
    let nextObj = 6 + N * 2;
    const INK = '0.12 0.15 0.18';
    const GRAY = '0.42 0.45 0.47';
    const TEAL = '0.05 0.40 0.38';
    const PURPLE = '0.42 0.30 0.68';
    const blocksByPage = {};
    const imagesByPage = {};
    const linksByPage = {};
    for (const b of (raw.blocks || [])) (blocksByPage[b.page] = blocksByPage[b.page] || []).push(b);
    for (const im of (raw.images || [])) (imagesByPage[im.page] = imagesByPage[im.page] || []).push(im);
    for (const link of (raw.links || [])) (linksByPage[link.page] = linksByPage[link.page] || []).push(link);

    const objects = {};
    const annotRefsPerPage = [];

    for (let i = 0; i < N; i++) {
      const page = pages[i];
      const W = page.width || W0;
      const H = page.height || H0;
      const ops = [];
      const push = (s) => ops.push(s);

      function drawText(x, yTop, width, text, fontSize, font, color, lineHeight) {
        const f = font || 'F1';
        const c = color || INK;
        const lh = lineHeight || fontSize * 1.38;
        const lines = PR.PdfText.wrap(text, width, fontSize, f === 'F2');
        let baseline = H - yTop - fontSize * 0.8;
        for (const line of lines) {
          if (line) push('BT /' + f + ' ' + fontSize.toFixed(2) + ' Tf ' + c + ' rg 1 0 0 1 ' + x.toFixed(2) + ' ' + baseline.toFixed(2) + ' Tm (' + PR.PdfText.escapePdf(line) + ') Tj ET');
          baseline -= lh;
        }
      }
      function rect(x, yTop, w, h, fill, stroke, lineWidth) {
        const y = H - yTop - h;
        if (fill) push('q ' + fill + ' rg ' + x.toFixed(2) + ' ' + y.toFixed(2) + ' ' + w.toFixed(2) + ' ' + h.toFixed(2) + ' re f Q');
        if (stroke) push('q ' + stroke + ' RG ' + (lineWidth || 0.6) + ' w ' + x.toFixed(2) + ' ' + y.toFixed(2) + ' ' + w.toFixed(2) + ' ' + h.toFixed(2) + ' re S Q');
      }
      function line(x1, y1, x2, y2, color, lineWidth) {
        push('q ' + (color || INK) + ' RG ' + (lineWidth || 0.6) + ' w ' + x1.toFixed(2) + ' ' + (H - y1).toFixed(2) + ' m ' + x2.toFixed(2) + ' ' + (H - y2).toFixed(2) + ' l S Q');
      }
      function label(x, yTop, text, fontSize, color, font, align) {
        const f = font || 'F1';
        const c = color || INK;
        const textW = PR.PdfText.textWidth(text, fontSize, f === 'F2');
        let xx = x;
        if (align === 'center') xx = x - textW / 2;
        else if (align === 'right') xx = x - textW;
        push('BT /' + f + ' ' + fontSize.toFixed(2) + ' Tf ' + c + ' rg 1 0 0 1 ' + xx.toFixed(2) + ' ' + (H - yTop - fontSize * 0.8).toFixed(2) + ' Tm (' + PR.PdfText.escapePdf(text) + ') Tj ET');
      }

      // 期刊页眉分隔线
      push('q 0.05 0.40 0.38 RG 0.8 w 36 ' + (H - 30).toFixed(2) + ' m 576 ' + (H - 30).toFixed(2) + ' l S Q');
      // 页脚分隔线
      push('q 0.75 0.73 0.68 RG 0.5 w 36 ' + (H - 762).toFixed(2) + ' m 576 ' + (H - 762).toFixed(2) + ' l S Q');

      const blocks = (blocksByPage[page.page] || []).slice().sort((a, b) => (a.bbox ? a.bbox.y : 0) - (b.bbox ? b.bbox.y : 0));
      for (const b of blocks) {
        if (!b.bbox || b.type === 'notice' || b.type === 'page') continue;
        const { x, y, w, h } = b.bbox;
        const fontSize = b.fontSize || PR.PdfText.FS[b.type] || 8.2;
        const font = PR.PdfText.FONT[b.type] || 'F1';
        const isBoxed = ['sidebar', 'box', 'glossary'].includes(b.type);
        if (isBoxed) {
          const fill = b.type === 'sidebar' ? '0.97 0.93 0.82' : b.type === 'glossary' ? '0.90 0.95 0.93' : '0.95 0.93 0.97';
          rect(x, y, w, h, fill, '0.72 0.68 0.60', 0.6);
        }
        let color = INK;
        if (['header', 'journalMeta', 'footer', 'pageNumber', 'footnote', 'ref'].includes(b.type)) color = GRAY;
        if (['h1', 'h2', 'h3', 'title'].includes(b.type)) color = TEAL;
        if (b.isDuplicate) color = '0.58 0.60 0.62';
        const pad = isBoxed ? 6 : 0;
        drawText(x + pad, y + pad, Math.max(20, w - pad * 2), b.text || '', fontSize, font, color, fontSize * 1.38);
      }

      for (const im of (imagesByPage[page.page] || [])) {
        const { x, y, w, h } = im.bbox;
        rect(x, y, w, h, '0.99 0.98 0.95', '0.78 0.74 0.66', 0.7);
        if (im.id === 'fig2a') {
          const baseY = y + h - 34;
          const chartH = h - 58;
          const chartX = x + 54;
          const chartW = w - 108;
          line(chartX, baseY, chartX + chartW, baseY, GRAY, 0.8);
          line(chartX, y + 20, chartX, baseY, GRAY, 0.8);
          const vals = [0.55, 0.8, 0.45, 0.95, 0.65, 0.72, 0.5, 0.86];
          const cols = ['0.05 0.44 0.42', '0.14 0.40 0.78', '0.75 0.50 0.05', '0.75 0.27 0.21', '0.18 0.49 0.31', '0.48 0.31 0.78', '0.14 0.40 0.78', '0.05 0.44 0.42'];
          const bw = chartW / vals.length * 0.55;
          vals.forEach((v, k) => {
            const bx = chartX + (k + 0.5) * (chartW / vals.length) - bw / 2;
            const bh = chartH * v;
            rect(bx, baseY - bh, bw, bh, cols[k], null);
            label(bx + bw / 2, baseY + 4, 'G' + (k + 1), 6.5, GRAY, 'F1', 'center');
          });
          label(x + w / 2, y + 7, 'Figure 2 - part 1/2 (full-width placeholder chart, sample; continues on p.3)', 7.4, INK, 'F2', 'center');
          label(x + w - 80, y + h - 14, 'to be continued', 6.5, GRAY, 'F3', 'right');
        } else if (im.id === 'fig2b') {
          const baseY = y + h - 28;
          const chartH = h - 50;
          const chartX = x + 54;
          const chartW = w - 108;
          line(chartX, baseY, chartX + chartW, baseY, GRAY, 0.8);
          line(chartX, y + 20, chartX, baseY, GRAY, 0.8);
          const vals = [0.7, 0.58, 0.9, 0.4, 0.76, 0.62];
          const cols = ['0.48 0.31 0.78', '0.75 0.27 0.21', '0.05 0.44 0.42', '0.14 0.40 0.78', '0.18 0.49 0.31', '0.75 0.50 0.05'];
          const bw = chartW / vals.length * 0.55;
          vals.forEach((v, k) => {
            const bx = chartX + (k + 0.5) * (chartW / vals.length) - bw / 2;
            const bh = chartH * v;
            rect(bx, baseY - bh, bw, bh, cols[k], null);
            label(bx + bw / 2, baseY + 4, 'G' + (k + 9), 6.5, GRAY, 'F1', 'center');
          });
          label(x + w / 2, y + 7, 'Figure 2 - part 2/2 (continuation, sample). Caption is on this page.', 7.4, INK, 'F2', 'center');
          label(x + w / 2, y + h - 10, 'placeholder chart only - not real data', 6.2, GRAY, 'F3', 'center');
        } else {
          label(x + w / 2, y + h / 2 - 5, 'Placeholder image (sample)', 8, PURPLE, 'F2', 'center');
        }
      }

      const stream = ops.join('\n');
      objects[contentObjNum(i)] = '<< /Length ' + stream.length + ' >>\nstream\n' + stream + '\nendstream';

      // 原生链接：写到页面 /Annots，但 pdf.js 渲染时用 annotationMode:0 彻底禁用绘制。
      const annots = [];
      for (const link of (linksByPage[page.page] || [])) {
        const r = link.bbox;
        const rect = [r.x, H - r.y - r.h, r.x + r.w, H - r.y].map((v) => v.toFixed(2)).join(' ');
        const num = nextObj++;
        const contents = PR.PdfText.escapePdf(link.contents || 'link');
        objects[num] = '<< /Type /Annot /Subtype /Link /Rect [' + rect + '] /Border [0 0 0] /Contents (' + contents + ') /A << /S /URI /URI (' + PR.PdfText.escapePdf(link.url || 'https://example.org') + ') >> >>';
        annots.push(num + ' 0 R');
      }
      annotRefsPerPage.push(annots);
    }

    objects[CATALOG] = '<< /Type /Catalog /Pages ' + PAGES + ' 0 R >>';
    objects[PAGES] = '<< /Type /Pages /Kids [' + pages.map((_, i) => pageObjNum(i) + ' 0 R').join(' ') + '] /Count ' + N + ' >>';
    objects[F1] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>';
    objects[F2] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>';
    objects[F3] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Oblique /Encoding /WinAnsiEncoding >>';

    for (let i = 0; i < N; i++) {
      const page = pages[i];
      const annots = annotRefsPerPage[i];
      const annotsStr = annots.length ? ' /Annots [' + annots.join(' ') + ']' : '';
      objects[pageObjNum(i)] = '<< /Type /Page /Parent ' + PAGES + ' 0 R /MediaBox [0 0 ' + (page.width || W0) + ' ' + (page.height || H0) + '] /Resources << /ProcSet [/PDF /Text] /Font << /F1 ' + F1 + ' 0 R /F2 ' + F2 + ' 0 R /F3 ' + F3 + ' 0 R >> >>' + annotsStr + ' /Contents ' + contentObjNum(i) + ' 0 R >>';
    }

    let out = '%PDF-1.4\n%\xE2\xE3\xCF\xD3\n';
    const offsets = {};
    const numbers = Object.keys(objects).map(Number).sort((a, b) => a - b);
    for (const num of numbers) {
      offsets[num] = out.length;
      out += num + ' 0 obj\n' + objects[num] + '\nendobj\n';
    }
    const xrefStart = out.length;
    const maxNum = numbers[numbers.length - 1];
    out += 'xref\n0 ' + (maxNum + 1) + '\n0000000000 65535 f \n';
    for (let n = 1; n <= maxNum; n++) out += String(offsets[n] || 0).padStart(10, '0') + ' 00000 n \n';
    out += 'trailer\n<< /Size ' + (maxNum + 1) + ' /Root ' + CATALOG + ' 0 R >>\nstartxref\n' + xrefStart + '\n%%EOF';

    const bytes = new Uint8Array(out.length);
    for (let i = 0; i < out.length; i++) bytes[i] = out.charCodeAt(i) & 0xFF;
    return bytes;
  }

  PR.SamplePdf = { buildPdf };
})();
