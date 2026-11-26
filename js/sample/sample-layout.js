/* ============================================================
 * Papereader · sample/sample-layout.js
 * 内置「复杂版面」示例的结构化数据（全部内容为示例/占位，不是真实论文）。
 * 5 页结构：
 *  p1 期刊页眉 + 标题 + 双栏正文 + 右侧浮动 Highlights
 *  p2 双栏 + Box 1 + 跨页 Glossary（上）+ 全宽 Figure 2 上半
 *  p3 全宽 Figure 2 下半 + 图注（后页绑定）+ 双栏 + Box 2 + Glossary（下）+ 公式
 *  p4 References Set 1（18 条，逐条 bbox）
 *  p5 References Set 2（与 Set 1 完全重复，用于去重/折叠演示）
 * 引用包含 [2-8,13-18] 复合标记、低置信兜底标记与未匹配标记。
 * ============================================================ */
(function () {
  'use strict';

  function buildSampleRaw() {
    const W = 612;
    const H = 792;
    const blocks = [];
    const images = [];
    const links = [];

    const boxed = new Set(['sidebar', 'box', 'glossary']);
    function B(page, type, x, y, w, text, extra) {
      const e = extra || {};
      const fontSize = e.fontSize || PR.PdfText.FS[type] || PR.PdfText.FS.p;
      const bold = PR.PdfText.FONT[type] === 'F2';
      const pad = boxed.has(type) ? 6 : 0;
      const lineHeight = fontSize * 1.38;
      const measured = PR.PdfText.measure(text, Math.max(20, w - pad * 2), fontSize, bold, lineHeight);
      const h = e.h || Math.ceil(measured.height + pad * 2 + (boxed.has(type) ? 2 : 0) + 2);
      const props = Object.assign({}, e);
      delete props.h;
      delete props.fontSize;
      delete props.lineHeight;
      delete props.extra;
      const block = Object.assign({
        page,
        type,
        bbox: { x, y, w, h },
        text,
        confidence: 0.93,
        fontSize
      }, props, e.extra || {});
      blocks.push(block);
      return block;
    }

    // ---------- 通用页眉/页脚 ----------
    const headerText = 'JOURNAL OF LAYOUT STUDIES (SAMPLE)  |  VOL. 00  |  NO. 0  |  PP. 001-018  |  2026';
    const footerText = 'Papereader complex-layout sample - not a real publication - all content is placeholder';
    for (let p = 1; p <= 5; p++) {
      B(p, 'journalMeta', 36, 16, 540, headerText, { confidence: 0.98, h: 10, fontSize: 7.2, container: 'header' });
      B(p, 'footer', 36, 770, 470, footerText, { confidence: 0.97, h: 9, fontSize: 6.4 });
      B(p, 'pageNumber', 556, 770, 20, String(p), { confidence: 0.99, h: 9, fontSize: 7.5 });
    }

    // ---------- 第 1 页 ----------
    const titleText = 'Untangling Layout Complexity in Academic PDFs: A Demonstration Review (Sample / Placeholder)';
    B(1, 'title', 36, 58, 540, titleText, { confidence: 0.97, fontSize: 15 });
    B(1, 'authors', 36, 111, 540, 'Ada Exemplar, Bo Lium, Chen Nur, Dara Osei (sample authors)', { confidence: 0.94, fontSize: 9.5 });
    B(1, 'affiliation', 36, 127, 540, 'Placeholder Institute for Reading Systems, Demo University (sample affiliation)', { confidence: 0.9, fontSize: 7.6 });

    const abstractText = 'Abstract - Reading complex papers requires tools that preserve the original page. This sample paper is demonstration copy only: it contains no real findings, images or citations. We show a three-layer reader, layered citation routing and a side-by-side translation view [1]. All structures are placeholders designed to exercise the interface.';
    B(1, 'abstract', 36, 149, 540, abstractText, { confidence: 0.95, fontSize: 8.2, isFullWidth: true });
    B(1, 'keywords', 36, 215, 540, 'Keywords: original layout; text layer; citation routing; cross-page caption; glossary (sample)', { confidence: 0.93, fontSize: 7.7 });

    // 左栏
    let ly = 240;
    let b;
    b = B(1, 'h1', 36, ly, 246, '1. Introduction', { level: 1, confidence: 0.96 }); ly += b.bbox.h + 8;
    const introText = 'Researchers move between a PDF viewer, a translator and a note app. A layout-preserving reader keeps the page intact and overlays interaction instead of reflowing text [1]. Recent prototypes report lower context switching when annotations remain anchored to the page [2-8,13-18]. This sample document demonstrates those interaction layers without claiming real results.';
    b = B(1, 'p', 36, ly, 246, introText, { id: 'p1-intro', paragraphId: 'p1-intro' }); ly += b.bbox.h + 9;
    b = B(1, 'h2', 36, ly, 246, '1.1 Why the original page matters', { level: 2 }); ly += b.bbox.h + 7;
    b = B(1, 'p', 36, ly, 246, 'Two-column papers, floating sidebars and journal headers carry meaning. Reflowing them can move a citation away from its paragraph or detach a caption from its figure. Our sample therefore renders the original PDF and never rebuilds a text stream. The demo prose is intentionally generic.', { id: 'p1-left2', paragraphId: 'p1-left2' }); ly += b.bbox.h + 9;
    b = B(1, 'p', 36, ly, 246, 'A selection is captured in the text layer, merged into coherent rectangles and stored in PDF coordinates. The same coordinates survive zoom and rotation. Notes and translations keep a paragraph anchor so that side panels can jump back to the exact source. The full-width Fig. 2 appears on pages 2-3.', { id: 'p1-left3', paragraphId: 'p1-left3' });

    // 右栏
    let ry = 240;
    b = B(1, 'h1', 296, ry, 206, '2. Reading pipeline', { level: 1 }); ry += b.bbox.h + 8;
    b = B(1, 'p', 296, ry, 206, 'The reader separates parsing, consumption and presentation. A local service proposes blocks and citations; the frontend normalizes them and draws only overlays. Native link annotations are disabled and redrawn by the overlay layer [9-12].', { id: 'p1-right1', paragraphId: 'p1-right1' }); ry += b.bbox.h + 9;
    b = B(1, 'h2', 296, ry, 206, '2.1 Citation routing', { level: 2 }); ry += b.bbox.h + 7;
    b = B(1, 'p', 296, ry, 206, 'Reference numbers are extracted once at load time and stored in a global dictionary. A compound marker is a single hotspot; clicking it lists every target [5, 16]. Source, confidence and calibration state remain visible in the debug view.', { id: 'p1-right2', paragraphId: 'p1-right2' }); ry += b.bbox.h + 9;
    b = B(1, 'p', 296, ry, 206, 'A conservative regex layer adds only residual markers with a known target. It is deliberately weak: low-confidence markers are dashed and can be re-paired by hand. Automated rules never claim to fully understand a complex page.', { id: 'p1-right3', paragraphId: 'p1-right3' });

    // 浮动 Highlights（窄右栏）
    B(1, 'sidebar', 512, 240, 64, 'Highlights\n- Original layout\n- TextLayer snapping\n- Citation dictionary\n- Cross-page caption\n- Glossary merge\n(sample)', {
      boxGroup: 'Highlights', isSidebar: true, title: 'Highlights (sample floating sidebar)', confidence: 0.9
    });

    B(1, 'footnote', 36, 726, 540, 'Sample footnote: this document reports no real data. It exists only to exercise layout and interaction.', { confidence: 0.8 });

    // ---------- 第 2 页 ----------
    let ly2 = 44;
    b = B(2, 'h1', 36, ly2, 246, '3. Method', { level: 1 }); ly2 += b.bbox.h + 8;
    b = B(2, 'p', 36, ly2, 246, 'Each page is rendered by pdf.js into a canvas. The text layer reuses the same viewport, so selection, copying and search stay in place. The interaction layer stores only coordinates and never participates in layout [3].', { id: 'p2-method', paragraphId: 'p2-method' }); ly2 += b.bbox.h + 12;

    b = B(2, 'box', 36, ly2, 246, 'Box 1. Definitions (sample)\nBlock: a typed region with a bounding box.\nAnchor: a stable paragraph identifier.\nCalibration: snapping an engine box to rendered text spans.', {
      boxGroup: 'Box 1', title: 'Box 1. Definitions (sample)', confidence: 0.86
    }); ly2 += b.bbox.h + 12;
    b = B(2, 'p', 36, ly2, 246, 'A processed block carries page, bbox, column, reading order, confidence and section path. A paragraph keeps a stable identifier even when the page is zoomed or rotated. These fields feed notes, vocabulary and translation alignment. Box 1 collects these definitions, while Box 2 lists production caveats.', { id: 'p2-left2', paragraphId: 'p2-left2' }); ly2 += b.bbox.h + 9;
    b = B(2, 'p', 36, ly2, 246, 'Captions are bound by proximity. If a caption sits on a later page, the binder searches up to two pages forward for a block beginning with Figure N. The sample Figure 2 deliberately places its caption on page 3.', { id: 'p2-left3', paragraphId: 'p2-left3' });

    let ry2 = 44;
    b = B(2, 'h1', 296, ry2, 206, '3.1 Glossary-backed reading', { level: 1 }); ry2 += b.bbox.h + 8;
    b = B(2, 'p', 296, ry2, 206, 'Glossary boxes may continue across pages. The consumer merges them into one logical object while the PDF still shows both boxes in their original positions [7]. This demonstrates why a logical model and a visual layer must remain separate.', { id: 'p2-right1', paragraphId: 'p2-right1' }); ry2 += b.bbox.h + 12;
    b = B(2, 'glossary', 296, ry2, 206, '', {
      boxGroup: 'Glossary', title: 'Glossary (sample, part 1)', confidence: 0.88,
      entries: [
        { term: 'Layout block', definition: 'A typed region with a bounding box (sample).' },
        { term: 'Reading order', definition: 'Left column, then right column (sample).' },
        { term: 'Calibration', definition: 'Matching an engine box to text spans (sample).' }
      ],
      extra: {}
    });
    // 用术语条目补全 text，保证 PDF 与 bbox 测量一致
    b.text = 'Glossary (sample, part 1)\n' + b.entries.map((e) => e.term + ': ' + e.definition).join('\n');
    b.bbox.h = Math.ceil(PR.PdfText.measure(b.text, b.bbox.w - 12, PR.PdfText.FS.glossary, false, PR.PdfText.FS.glossary * 1.38).height + 14);
    ry2 += b.bbox.h + 12;
    b = B(2, 'p', 296, ry2, 206, 'A full-width figure can also cross a page boundary. The figure group keeps one identity while each page stores its own crop. Figure 2 begins below and continues on the next page.', { id: 'p2-right2', paragraphId: 'p2-right2' }); ry2 += b.bbox.h + 9;
    b = B(2, 'p', 296, ry2, 206, 'The overlay draws image hotspots from stored page coordinates. Crops come from the already rendered canvas, so the reader never re-renders the same page twice.', { id: 'p2-right3', paragraphId: 'p2-right3' });

    images.push({
      id: 'fig2a', page: 2, bbox: { x: 36, y: 612, w: 540, h: 126 },
      isFullWidth: true, placeholder: true, figureGroup: 'fig2', caption: ''
    });

    // ---------- 第 3 页 ----------
    images.push({
      id: 'fig2b', page: 3, bbox: { x: 36, y: 44, w: 540, h: 126 },
      isFullWidth: true, placeholder: true, figureGroup: 'fig2', caption: ''
    });
    b = B(3, 'caption', 36, 176, 540, 'Figure 2. Placeholder full-width figure continued from page 2; this caption appears on the later page (sample, not real data).', {
      isFullWidth: true, confidence: 0.93, captionFor: 'fig2b'
    });

    let ly3 = 222;
    b = B(3, 'h1', 36, ly3, 246, '4. Evidence and discussion', { level: 1 }); ly3 += b.bbox.h + 8;
    b = B(3, 'p', 36, ly3, 246, 'The demonstration emphasizes observable behavior rather than metrics. Selection stays glued to the text after zooming; a five-page sample is enough to expose column, sidebar and caption edge cases. No performance or user-study claims are made.', { id: 'p3-left1', paragraphId: 'p3-left1' }); ly3 += b.bbox.h + 10;
    b = B(3, 'formula', 36, ly3, 246, 'S = aC + bR + gO    (1)', { id: 'p3-formula', confidence: 0.66, latex: 'S = aC + bR + gO', h: 26 }); ly3 += b.bbox.h + 10;
    b = B(3, 'p', 36, ly3, 246, 'The score combines column consistency C, reading-order consistency R and overlay confidence O. The formula is isolated from normal selection, so it cannot pollute copied text or translation alignment.', { id: 'p3-left2', paragraphId: 'p3-left2' }); ly3 += b.bbox.h + 9;
    b = B(3, 'p', 36, ly3, 246, 'Residual markers such as [14] are shown with low confidence. An unmatched marker [19] illustrates the repair workflow: select the correct text in the debug picker, then re-pair it with a reference. This sentence contains deliberately imperfect demo data.', { id: 'p3-left3', paragraphId: 'p3-left3' }); ly3 += b.bbox.h + 9;
    b = B(3, 'p', 36, ly3, 246, 'Manual corrections are saved with the document, not in the PDF. The original file is never rewritten, which keeps the visual layer honest and auditable.', { id: 'p3-left4', paragraphId: 'p3-left4' });

    let ry3 = 222;
    b = B(3, 'box', 296, ry3, 206, 'Box 2. Production caveats (sample)\nFrontend rules cannot parse every layout.\nDeploy Docling or MinerU locally for blocks.\nRun GROBID locally for citation coordinates.\nDo not upload private PDFs to third parties.', {
      boxGroup: 'Box 2', title: 'Box 2. Production caveats (sample)', confidence: 0.85
    }); ry3 += b.bbox.h + 12;
    b = B(3, 'glossary', 296, ry3, 206, '', {
      boxGroup: 'Glossary', title: 'Glossary (sample, part 2)', confidence: 0.88,
      entries: [
        { term: 'Floating sidebar', definition: 'A narrow right-hand region (sample).' },
        { term: 'Figure group', definition: 'One logical figure across pages (sample).' },
        { term: 'Compound citation', definition: 'One hotspot with many targets (sample).' }
      ]
    });
    b.text = 'Glossary (sample, part 2)\n' + b.entries.map((e) => e.term + ': ' + e.definition).join('\n');
    b.bbox.h = Math.ceil(PR.PdfText.measure(b.text, b.bbox.w - 12, PR.PdfText.FS.glossary, false, PR.PdfText.FS.glossary * 1.38).height + 14);
    ry3 += b.bbox.h + 12;
    b = B(3, 'h1', 296, ry3, 206, '5. Conclusion', { level: 1 }); ry3 += b.bbox.h + 8;
    b = B(3, 'p', 296, ry3, 206, 'Preserving the page is a product constraint, not a rendering detail. When the original layout remains visible, users can verify every overlay against the source. The sample demonstrates the complete interaction loop with placeholder content only [2, 9, 15].', { id: 'p3-right1', paragraphId: 'p3-right1' }); ry3 += b.bbox.h + 9;
    b = B(3, 'p', 296, ry3, 206, 'Future work should connect real local parsers, validate calibration on scanned pages and measure annotation recall. Until then, the interface exposes every uncertainty instead of hiding it.', { id: 'p3-right2', paragraphId: 'p3-right2' }); ry3 += b.bbox.h + 12;
    const suppBlock = B(3, 'p', 296, ry3, 206, 'Supplementary data (sample link)', {
      id: 'p3-supp', paragraphId: 'p3-supp', confidence: 0.9
    });
    links.push({
      page: 3,
      bbox: suppBlock.bbox,
      url: 'https://example.org/papereader/supplement',
      contents: 'Supplementary data (sample link)'
    });

    // ---------- 参考文献数据（18 条，全部虚构） ----------
    const REF_META = [
      ['Ada Exemplar, Bo Lium', 'Original-Layout Reading Interfaces', 2019, 'Journal of Layout Studies', '10.0000/sample.001'],
      ['Cai Miro, Dee Voss', 'Citation Graphs for Careful Readers', 2020, 'Demo Review of HCI', '10.0000/sample.002'],
      ['Eli Tarn, Fay Orin', 'Text Layers and Selection Geometry', 2021, 'Placeholder Graphics Journal', '10.0000/sample.003'],
      ['Gia Pell, Hal Quinn', 'Column-Aware Reading Order', 2018, 'Sample Proceedings of DocUI', '10.0000/sample.004'],
      ['Ivo Rask, Jun Sato', 'Overlay Interfaces for PDFs', 2022, 'Demo Access Review', '10.0000/sample.005'],
      ['Kai Vela, Lin More', 'Cross-Page Caption Binding', 2020, 'Journal of Example Media', '10.0000/sample.006'],
      ['Mira Sol, Nils Berg', 'Glossary Continuation Models', 2023, 'Placeholder Information Science', '10.0000/sample.007'],
      ['Oona Pike, Paz Lior', 'Grounding Notes in Page Coordinates', 2019, 'Demo Journal of Reading', '10.0000/sample.008'],
      ['Quin Hara, Rae Dune', 'Reference Resolution for Compound Citations', 2021, 'Sample HCI Letters', '10.0000/sample.009'],
      ['Sami Voss', 'Human-in-the-Loop Citation Repair', 2022, 'Demo Studies in Access', '10.0000/sample.010'],
      ['Tara Ives, Ugo Mens', 'A Survey of Reading Overlays', 2017, 'Placeholder Review of Interfaces', '10.0000/sample.011'],
      ['Vera Noll', 'Local-First Parsing Pipelines', 2024, 'Journal of Demo Systems', '10.0000/sample.012'],
      ['Wes Orla, Xena Pitt', 'Coordinates That Survive Zoom and Rotation', 2020, 'Sample Graphics Quarterly', '10.0000/sample.013'],
      ['Yara Moss, Zev Lark', 'Text Anchors for Long-Lived Notes', 2021, 'Demo Digital Reading', '10.0000/sample.014'],
      ['Abel Rune, Bea Crisp', 'Figure Groups Across Page Boundaries', 2023, 'Placeholder Vision Letters', '10.0000/sample.015'],
      ['Cleo Marn, Dov Senn', 'Deduplicating Reference Lists', 2018, 'Sample Library Science', '10.0000/sample.016'],
      ['Elen Tosk, Finn Ivor', 'Privacy-Preserving Document Parsing', 2024, 'Demo Privacy Review', '10.0000/sample.017'],
      ['Gwen Arlo, Hugo Pell', 'Evaluating Layout Preservation', 2022, 'Journal of Example Evaluation', '10.0000/sample.018']
    ];

    function refText(meta, n) {
      return '[' + n + '] ' + meta[0] + '. ' + meta[1] + ' (sample). ' + meta[2] + ', ' + meta[3] + '. DOI: ' + meta[4];
    }

    const references = [];
    const refBlockMap = {};
    function addReferencePages(page, isDuplicate) {
      B(page, 'h1', 36, 42, 540, isDuplicate ? 'References (duplicate set - dedup demo)' : 'References', { level: 1, confidence: 0.97 });
      B(page, 'p', 36, 62, 540, isDuplicate
        ? 'Set 2 of 2: a complete duplicate of Set 1 (sample). Deduplication keys on first author + year + normalized title; the PDF layout is not rewritten.'
        : 'Set 1 of 2: eighteen placeholder references. Each entry owns its own bbox so citation targets can be located across pages without truncating the list.',
      { confidence: 0.9, fontSize: 7.2 });

      let leftY = 88;
      let rightY = 88;
      for (let i = 0; i < REF_META.length; i++) {
        const n = i + 1;
        const text = refText(REF_META[i], n);
        const x = i < 9 ? 36 : 300;
        const y = i < 9 ? leftY : rightY;
        const rb = B(page, 'ref', x, y, 246, text, {
          refNumber: n, confidence: 0.94, isDuplicate,
          duplicateOf: isDuplicate ? n : null, fontSize: 7.1, lineHeight: 9.6
        });
        if (i < 9) leftY += rb.bbox.h + 14;
        else rightY += rb.bbox.h + 14;
        refBlockMap[page + ':' + n] = rb;
      }
    }
    addReferencePages(4, false);
    addReferencePages(5, true);

    for (let n = 1; n <= 18; n++) {
      const meta = REF_META[n - 1];
      const b4 = refBlockMap['4:' + n];
      const b5 = refBlockMap['5:' + n];
      const text = refText(meta, n);
      references.push({
        id: n, refNumber: n, rawText: text,
        authors: meta[0], title: meta[1] + ' (sample)', year: String(meta[2]), journal: meta[3],
        doi: meta[4], url: 'https://example.org/papereader/ref-' + n,
        page: 4, bbox: b4 ? Object.assign({}, b4.bbox) : null,
        isDuplicate: false
      });
      references.push({
        id: 100 + n, refNumber: n, rawText: text,
        authors: meta[0], title: meta[1] + ' (sample)', year: String(meta[2]), journal: meta[3],
        doi: meta[4], url: 'https://example.org/papereader/ref-' + n,
        page: 5, bbox: b5 ? Object.assign({}, b5.bbox) : null,
        isDuplicate: true, duplicateOf: n
      });
    }

    // ---------- 引用标记（近似 bbox；真正位置由 TextLayer 吸附校准） ----------
    function marker(id, text, paragraphId, targets, source, confidence) {
      const para = blocks.find((x) => x.id === paragraphId);
      return {
        id, text, targetRefIds: targets || [],
        page: para ? para.page : 1,
        bbox: para ? Object.assign({}, para.bbox) : { x: 36, y: 100, w: 120, h: 20 },
        paragraphId, source, confidence,
        charStart: null, charEnd: null, calibrated: false
      };
    }

    const citationMarkers = [
      marker('cm-1', '[1]', 'p1-intro', [1], 'grobid', 0.96),
      marker('cm-compound', '[2-8,13-18]', 'p1-intro', [2, 3, 4, 5, 6, 7, 8, 13, 14, 15, 16, 17, 18], 'grobid', 0.97),
      marker('cm-9-12', '[9-12]', 'p1-right1', [9, 10, 11, 12], 'grobid', 0.94),
      marker('cm-5-16', '[5, 16]', 'p1-right2', [5, 16], 'grobid', 0.93),
      marker('cm-3', '[3]', 'p2-method', [3], 'grobid', 0.95),
      marker('cm-7', '[7]', 'p2-right1', [7], 'grobid', 0.95),
      marker('cm-14', '[14]', 'p3-left3', [14], 'fallback_regex', 0.42),
      marker('cm-unmatched', '[19]', 'p3-left3', [], 'fallback_regex', 0.28),
      marker('cm-2-9-15', '[2, 9, 15]', 'p3-right1', [2, 9, 15], 'grobid', 0.92)
    ];

    return {
      pages: [1, 2, 3, 4, 5].map((page) => ({ page, width: W, height: H })),
      blocks,
      images,
      references,
      citationMarkers,
      links,
      metadata: null,
      coordSystem: 'pdf-points-top-down'
    };
  }

  PR.SampleLayout = { buildSampleRaw };
})();
