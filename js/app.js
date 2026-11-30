/* ============================================================
 * Papereader · app.js
 * 应用编排：装配服务与 UI，管理文献打开/关闭、PDF 加载、
 * 原生链接接管、面板刷新、验收自检。
 * 服务之间通过构造函数拿到 app 引用；跨模块通知走 EventBus。
 * ============================================================ */
(function () {
  'use strict';

  class App {
    constructor() {
      this.ui = {};
      this.loading = false;

      // 服务层
      this.metadata = new PR.MetadataService(this);
      this.toc = new PR.TocService(this);
      this.ai = new PR.AIService(this);
      this.translation = new PR.TranslationService(this);
      this.library = new PR.LibraryService(this);
      this.folderSync = new PR.FolderSyncService(this);
      this.search = new PR.SearchService(this);
      this.dictionary = new PR.DictionaryService(this);
      this.parser = new PR.ParseService(this);
      this.viewer = new PR.PDFViewer(this);
      this.citations = new PR.CitationService(this);
      this.imageService = new PR.ImageService(this);
      this.snapshotService = new PR.SnapshotService(this);
      this.figureLinks = new PR.FigureLinkService(this);
      this.referenceLinks = new PR.ReferenceLinkService(this);
      this.selection = new PR.SelectionService(this);
      this.overlay = new PR.OverlayManager(this);
      this.formulaLayer = new PR.FormulaLayer(this);

      this.buildUI();
      window.PR.app = this;
    }

    get state() { return PR.state; }

    buildUI() {
      const U = PR.UI;
      this.ui.libraryPanel = new U.LibraryPanel(this);
      this.ui.searchPanel = new U.SearchPanel(this);
      this.ui.vocabPanel = new U.VocabPanel(this);
      this.ui.infoPanel = new U.InfoPanel(this);
      this.ui.notesPanel = new U.NotesPanel(this);
      this.ui.qaPanel = new U.QaPanel(this);
      this.ui.questionsPanel = new U.QuestionsPanel(this);
      this.ui.dialogs = new U.Dialogs(this);
      this.ui.selectionPopover = new U.SelectionPopover(this);
      this.ui.aiTranslation = new U.AiTranslationWidget(this);
      this.ui.citationPopover = new U.CitationPopover(this);
      this.ui.translationView = new U.TranslationView(this);
      this.ui.imageLightbox = new U.ImageLightbox(this);
      this.ui.debugView = new U.DebugView(this);
      this.ui.toolbar = new U.Toolbar(this);
      this.ui.returnBar = new U.ReturnBar(this);
      this.ui.pickBar = new U.PickBar(this);
      this.ui.sidebar = new U.Sidebar(this);
      this.ui.splitters = new U.Splitters(this);
      this.ui.accordion = new U.Accordion(this);
      this.ui.tocPanel = new U.TocPanel(this);
      // UI facade：服务层不直接依赖 Sidebar 具体实现
      this.ui.switchRightTab = (name) => this.ui.sidebar.switchRightTab(name);
      this.ui.openRightDrawer = () => this.ui.sidebar.openRightDrawer();
      this.ui.openLeftDrawer = () => this.ui.sidebar.openLeftDrawer();
      this.ui.closeDrawers = () => this.ui.sidebar.closeDrawers();
    }

    async boot() {
      try {
        await this.library.seed();
      } catch (err) {
        console.error(err);
        PR.toast('示例初始化失败：' + err.message + '（仍可上传本地文献）', 'error', 6000);
      }
      PR.applyTheme();
      this.ui.libraryPanel.render();
      this.ui.vocabPanel.render();
      this.ui.infoPanel.render();
      this.ui.notesPanel.render();
      this.ui.qaPanel.render();
      this.ui.questionsPanel.render();
      this.ui.toolbar.resetForDocument();

      const lastId = PR.LS.get('lastOpened', null);
      const last = lastId && this.library.paper(lastId);
      const sample = this.library.paper(PR.SAMPLE_ID);
      const autoOpened = PR.LS.get('autoOpenedSample', false);
      if (last) {
        await this.openPaper(last.id);
      } else if (sample && !autoOpened) {
        PR.LS.set('autoOpenedSample', true);
        await this.openPaper(sample.id);
      } else {
        this.closePaper();
      }
      this.folderSync.start();
    }

    showLoading(text) {
      this.loading = true;
      const overlay = PR.$('#loadingOverlay');
      PR.$('#loadingText').textContent = text || '加载中…';
      overlay.style.display = 'flex';
    }

    hideLoading() {
      this.loading = false;
      const overlay = PR.$('#loadingOverlay');
      if (overlay) overlay.style.display = 'none';
    }

    async openPaper(id) {
      const paper = this.library.paper(id);
      if (!paper) { PR.toast('文献不存在', 'error'); return; }
      if (this.snapshotService && this.snapshotService.session) this.snapshotService.cancelSelection();
      this.showLoading('加载文献…');
      this.closeFloatingUi();
      try {
        const content = await PR.IDB.get(id);
        if (!content) throw new Error('文献内容缺失（IndexedDB 可能被清理），请重新导入');
        if (!content.doc) throw new Error('文献缺少结构化数据');
        content.doc.translations = content.doc.translations || {};
        // 旧版浏览器实验解析可能残留“符号正则猜公式”的块，打开时降级为普通文本。
        PR.DocumentModel.sanitizeBrowserHeuristics(content.doc);
        // 空间推断的元数据允许在打开时重新校正（用户手动编辑过的 metadataSource=manual 不覆盖）
        const freshMeta = this.metadata.extract(content.doc);
        if (!content.doc.metadata || (paper.metadataSource !== 'manual' && content.doc.metadata.source === 'spatial')) {
          content.doc.metadata = freshMeta;
        }

        PR.state.currentId = id;
        PR.state.content = content;
        PR.state.pdfDoc = null;
        PR.state.selection = null;
        PR.state.citationPick = null;
        PR.state.focusMode = false;
        PR.state.showDupRefs = true;
        this.viewer.pdf = null;
        this.viewer.pages = [];
        this.viewer.pageEls = {};
        PR.LS.set('lastOpened', id);

        const md = content.doc.metadata || {};
        const patch = {};
        const canRefresh = (!paper.metadataSource || paper.metadataSource === 'spatial') && md.source === 'spatial';
        if (!paper.title || (canRefresh && md.title && md.title !== paper.title)) patch.title = md.title || paper.title;
        if (!paper.authors || (canRefresh && md.authors && md.authors !== paper.authors)) patch.authors = md.authors || paper.authors;
        if (!paper.year || (canRefresh && md.year && md.year !== paper.year)) patch.year = md.year || paper.year;
        if (!paper.metadataSource) patch.metadataSource = md.source || 'spatial';
        if (paper.status === '未读') patch.status = '在读';
        if (Object.keys(patch).length) { PR.Store.updatePaper(id, patch); Object.assign(paper, patch); }

        PR.$('#paperTitle').textContent = paper.title || md.title || '未命名文献';
        PR.$('#emptyState').style.display = 'none';
        PR.$('#pdfViewer').innerHTML = '';
        PR.$('#pdfPageCount').textContent = '/ 0';
        PR.$('#pdfPageNum').value = '1';
        this.ui.translationView.resetForDocument();
        this.ui.returnBar.hide();
        this.ui.pickBar.hide();

        // 只接受真正的 PDF 文件流；HTML 网页/JSON/乱码直接拒绝，不进入解析与渲染。
        let pdfBytes = null;
        if (content.pdfData) {
          pdfBytes = PR.PdfValidate.bytes(content.pdfData);
          if (!PR.PdfValidate.isPdf(pdfBytes)) {
            const md = content.doc.metadata || {};
            throw new Error('该文献没有可用 PDF 全文：' + PR.PdfValidate.describe(pdfBytes)
              + '。已保存的只是检索元数据' + (md.doi ? '（DOI: ' + md.doi + '）' : '') + '，不会把网页源码当作 PDF 加载。');
          }
        } else {
          const md = content.doc.metadata || {};
          throw new Error('该文献没有可用 PDF 全文（仅元数据）' + (md.doi ? '（DOI: ' + md.doi + '）' : '')
            + '。请通过 DOI / 原文链接访问；不会用网页源码生成假 PDF。');
        }

        // 先建立引用字典、图表映射与目录树，确保首屏 UI 能直接解析链接
        this.citations.build(content.doc);
        this.figureLinks.build(content.doc);
        this.referenceLinks.build(content.doc);
        this.toc.build(content.doc);

        if (pdfBytes && window.pdfjsLib) {
          this.showLoading('渲染原版式（视觉层 + 文字层 + 交互层）…');
          this.viewer.rotation = 0;
          this.viewer.setupWorker();
          const bytes = pdfBytes.slice(0);
          const pdf = await pdfjsLib.getDocument({ data: bytes }).promise;
          PR.state.pdfDoc = pdf;
          await this.viewer.load(pdf);
          // PDF 自带 Outline 优先；解析后重建目录，避免前端文本启发式覆盖权威结构。
          try { await this.toc.loadOutline(pdf); this.toc.build(content.doc); } catch (err) { console.warn('outline parse failed', err); }

          try {
            // 原生链接每次从 PDF 注释重新提取，避免沿用旧版本缓存文本
            content.doc.citationMarkers = (content.doc.citationMarkers || []).filter((m) => m.source !== 'native_link');
            const nativeLinks = this.parser.filterNativeLinks(content.doc, await this.parser.extractNativeLinks(pdf));
            const added = this.parser.mergeMarkers(content.doc, nativeLinks);
            if (added) {
              this.citations.build(content.doc);
              this.referenceLinks.build(content.doc);
              await this.persistContent();
            }
          } catch (err) {
            console.warn('native link extraction failed', err);
          }
          this.overlay.renderAll();
          this.selection.renderAllHighlights();
          // 参考文献页在后台按需渲染一次，用 TextFlow 补全姓+年份字典；
          // 不阻塞首屏，补全后自动重扫正文并刷新热区。
          this.citations.warmReferencePages().catch((err) => console.warn('reference warmup failed', err));
          this.ui.libraryPanel.renderToc();
        } else if (!window.pdfjsLib) {
          throw new Error('pdf.js 未加载（网络/路径问题）。本原型不做文本流重排降级。');
        }

        this.ui.libraryPanel.render();
        this.ui.vocabPanel.render();
        this.ui.infoPanel.render();
        this.ui.notesPanel.render();
        this.ui.qaPanel.render();
        this.ui.questionsPanel.render();
        this.ui.libraryPanel.renderToc();
        this.ui.sidebar.switchRightTab('info');
        this.ui.toolbar.resetForDocument();
        this.ui.translationView.setMode('off');
        PR.bus.emit(PR.EVT.DOCUMENT_CHANGED, { opened: id });
        PR.toast('原版式已加载：' + PR.state.pdfDoc.numPages + ' 页 · 三层架构 · 未重排正文', 'success', 3000);
      } catch (err) {
        console.error(err);
        PR.state.pdfDoc = null;
        this.renderViewerError(err.message || String(err));
        this.ui.libraryPanel.render();
        this.ui.infoPanel.render();
        PR.toast('打开失败：' + err.message, 'error', 6000);
      } finally {
        this.hideLoading();
      }
    }

    closePaper() {
      if (this.snapshotService && this.snapshotService.session) this.snapshotService.cancelSelection();
      PR.state.currentId = null;
      PR.state.content = null;
      PR.state.pdfDoc = null;
      PR.state.selection = null;
      PR.state.citationPick = null;
      this.viewer.token++;
      if (this.viewer.io) { this.viewer.io.disconnect(); this.viewer.io = null; }
      this.viewer.pdf = null;
      this.viewer.pages = [];
      this.viewer.pageEls = {};
      if (PR.$('#pdfViewer')) PR.$('#pdfViewer').innerHTML = '';
      if (PR.$('#emptyState')) PR.$('#emptyState').style.display = 'flex';
      PR.$('#paperTitle').textContent = '未打开文献';
      PR.$('#pdfPageCount').textContent = '/ 0';
      PR.$('#pdfPageNum').value = '1';
      PR.$('#layoutBadge').textContent = '';
      PR.$('#progressBar').style.width = '0%';
      PR.$('#progressText').textContent = '0%';
      PR.$('#infoProgressText').textContent = '0%';
      PR.$('#infoProgressFill').style.width = '0%';
      this.closeFloatingUi();
      this.ui.translationView.resetForDocument();
      this.ui.libraryPanel.render();
      this.ui.infoPanel.render();
      this.ui.notesPanel.render();
      this.ui.qaPanel.render();
      this.ui.questionsPanel.render();
      this.ui.libraryPanel.renderToc();
      this.ui.toolbar.resetForDocument();
    }

    closeFloatingUi() {
      if (this.ui.selectionPopover) this.ui.selectionPopover.hide();
      if (this.ui.aiTranslation) this.ui.aiTranslation.close();
      if (this.ui.citationPopover) this.ui.citationPopover.close();
      if (this.ui.returnBar) this.ui.returnBar.hide();
      if (this.ui.pickBar) this.ui.pickBar.hide();
      if (this.ui.dialogs) this.ui.dialogs.close();
      if (this.ui.sidebar) this.ui.sidebar.closeDrawers();
    }

    renderViewerError(message) {
      PR.$('#emptyState').style.display = 'none';
      const viewer = PR.$('#pdfViewer');
      viewer.innerHTML = '';
      const box = document.createElement('div');
      box.className = 'empty';
      box.style.cssText = 'max-width:560px;margin:36px auto;line-height:1.9';
      const noPdf = /PDF 全文|合法 PDF|%PDF-|元数据/i.test(message);
      box.innerHTML = '⚠ 无法以原版式渲染<br><span class="muted">' + PR.esc(message) + '</span><br><span class="muted">'
        + (noPdf
          ? '该条目仅保存了元数据；请通过 DOI / 原文链接访问出版社或开放获取页面。'
          : '请检查 vendor/pdfjs 是否存在、是否通过 HTTP 打开，或重新导入文件。原版式架构不提供重排降级。')
        + '</span>';
      viewer.appendChild(box);
      PR.$('#pdfPageCount').textContent = '/ 0';
      PR.$('#layoutBadge').textContent = '渲染失败';
    }

    async persistContent() {
      if (!PR.state.content) return;
      try {
        delete PR.state.content.doc.figures;
        PR.DocumentModel.computeLayout(PR.state.content.doc);
        await PR.IDB.put(PR.state.content);
      } catch (err) {
        console.error('persist failed', err);
        PR.toast('保存解析/修正结果失败：' + err.message, 'warn', 4000);
      }
    }

    async runSelfTest() {
      const results = [];
      const push = (ok, label, detail) => results.push({ ok: !!ok, label, detail: detail || '' });
      const content = PR.state.content;
      const doc = content && content.doc;
      const pageEl = this.viewer.pageEls[1];

      if (!doc) {
        push(false, '已打开文献', '请先打开内置复杂版面示例再运行');
        return results;
      }

      // 确保所有页面渲染，便于校准全部引用
      this.showLoading('自检：渲染全部页面并校准引用…');
      try {
        for (let n = 1; n <= (PR.state.pdfDoc ? PR.state.pdfDoc.numPages : doc.pages.length); n++) {
          await this.viewer.ensurePage(n);
        }
      } catch (err) {
        push(false, '全部页面渲染', err.message);
      } finally {
        this.hideLoading();
      }
      this.citations.build(doc);
      this.overlay.renderAll();
      this.selection.renderAllHighlights();

      push(!!window.pdfjsLib, 'pdf.js 已加载', window.pdfjsLib ? 'vendor/pdfjs' : '未加载');
      push(!!PR.state.pdfDoc, 'PDF 原版式已加载', PR.state.pdfDoc ? PR.state.pdfDoc.numPages + ' 页' : '无 PDF');
      push(!!pageEl && pageEl.rendered, '视觉层 canvas 已渲染', pageEl ? pageEl.canvas.width + '×' + pageEl.canvas.height + 'px' : '');
      const spans = pageEl ? pageEl.textLayer.querySelectorAll('span').length : 0;
      push(spans > 10, '文字层 TextLayer 可用', spans + ' 个透明 span');
      push(!!pageEl && getComputedStyle(pageEl.overlay).pointerEvents === 'none', 'Overlay 根容器 pointer-events:none', pageEl ? getComputedStyle(pageEl.overlay).pointerEvents : '');
      const hot = pageEl && pageEl.overlay.querySelector('.cite-hot');
      push(!!hot && getComputedStyle(hot).pointerEvents === 'none' && typeof this.overlay.handlePageTap === 'function',
        '热区由 Page 级事件代理点击，不拦截划词',
        hot ? 'pointer-events:none + pointerdown/up 距离判定' : '无热区');
      push(!!pageEl && !pageEl.container.querySelector('.annotationLayer'), 'pdf.js 原生 Link 注释已禁用', 'annotationMode:0，Overlay 接管');

      const merged = PR.Coord.mergeRects([
        { left: 10, top: 10, width: 20, height: 10 },
        { left: 31, top: 10, width: 24, height: 10 }
      ]);
      push(merged.length === 1, 'mergeRects 合并同行碎片', merged.length + ' 个矩形（期望 1）');
      const fragments = PR.Coord.mergeRects([
        { left: 10, top: 10, width: 1, height: 1 },
        { left: 40, top: 40, width: 30, height: 10 }
      ]);
      push(fragments.length === 1 && fragments[0].width >= 2, 'mergeRects 过滤 <2px 碎片', fragments.length + ' 个矩形');
      let roundTrip = false;
      if (pageEl) {
        const local = { left: 80, top: 90, width: 40, height: 12 };
        const pdf = PR.Coord.localRectToPdf(local, pageEl.viewport);
        const back = PR.Coord.pdfRectToViewport(pdf, pageEl.viewport);
        roundTrip = Math.abs(back.left - local.left) < 0.8 && Math.abs(back.top - local.top) < 0.8 && Math.abs(back.width - local.width) < 0.8;
      }
      push(roundTrip, 'PDF 坐标 ↔ viewport 往返', '缩放/旋转统一换算');

      const flow = pageEl ? PR.TextFlow.build(pageEl) : null;
      const flowOk = !!flow && flow.text.length > 0 && flow.chars.length === flow.text.length
        && flow.chars.some((c) => !c.separator && c.node);
      push(flowOk, 'TextFlow 文本流与字符偏移映射', flow ? flow.text.length + ' 字符 / ' + flow.chars.filter((c) => c.node).length + ' 个可定位字符' : '未构建');
      const corsProbe = this.search.buildCorsProxyUrl('https://my-proxy.com/?url=', 'https://api.test/x');
      const safeHeaders = this.search.safeProxyHeaders({ 'x-api-key': 'secret', Accept: '*/*' });
      push(corsProbe === 'https://my-proxy.com/?url=https%3A%2F%2Fapi.test%2Fx' && !safeHeaders['x-api-key'] && safeHeaders.Accept === '*/*',
        'CORS 代理降级与密钥隔离', '直连失败自动代理；API Key 不随公共代理发送');
      push(typeof this.viewer.waitForPageReady === 'function' && typeof this.viewer.waitForScrollIdle === 'function',
        '跳转渲染时序闸门', 'waitForPageReady + scroll idle 后再取 Range/闪烁');
      const htmlProbe = new TextEncoder().encode('<!doctype html><html></html>');
      push(PR.PdfValidate.isPdf(content.pdfData) && !PR.PdfValidate.isPdf(htmlProbe) && PR.PdfValidate.kind(htmlProbe) === 'html',
        'PDF 文件头校验', '只接受 %PDF-；HTML/JSON 会被拒绝');
      const graphicsProbe = {
        pages: [{ page: 1, width: 612, height: 792 }],
        blocks: [{ page: 1, type: 'title', text: 'Supplemental Information', bbox: { x: 40, y: 40, w: 300, h: 20 } }],
        images: []
      };
      const graphicsProfile = this.metadata.classifyDocument(graphicsProbe);
      push(graphicsProfile.kind === 'graphics' && graphicsProfile.supplemental,
        '补充材料/图表型文档识别', 'Supplemental Information → graphics TOC');
      const experimental = { source: 'pdf-browser-experimental', blocks: [{ type: 'formula', confidence: 0.55 }] };
      const sanitized = PR.DocumentModel.sanitizeBrowserHeuristics(experimental);
      push(sanitized === 1 && experimental.blocks[0].type === 'p',
        '移除前端公式正则猜测', '浏览器实验块降级为正文；公式只信后端 type=formula');
      const authorProbe = this.metadata.extract({
        pages: [{ page: 1, width: 600, height: 800 }],
        images: [],
        blocks: [
          { id: 'ap-title', page: 1, type: 'title', text: 'Probe Title', bbox: { x: 40, y: 80, w: 400, h: 30 }, fontSize: 24 },
          { id: 'ap-author', page: 1, type: 'p', text: 'By Alice Smith and Bob Lee', bbox: { x: 40, y: 130, w: 400, h: 14 }, fontSize: 10 }
        ]
      });
      push(/Alice Smith/.test(authorProbe.authors), '作者识别级联容错', authorProbe.authors + ' · ' + (authorProbe.evidence && authorProbe.evidence.authorRule));
      const aiUiOk = !!document.querySelector('#spAiTranslateBtn') && !!document.querySelector('#ssAiFindBtn')
        && !!document.querySelector('#testAiBtn');
      const aiApiOk = typeof this.ai.translateStream === 'function'
        && typeof this.ai.answerStream === 'function'
        && typeof this.ai.recommendPapers === 'function'
        && typeof this.ai.renderMarkdownInto === 'function';
      push(aiUiOk && aiApiOk, 'AI 翻译 / 问答 / 检索入口', '流式接口 + 可拖拽翻译窗 + AI 文献推荐');
      push(typeof this.search.fetchPdf === 'function' && !!this.search.downloadProxyBase(),
        '外部 PDF 后端代理', this.search.downloadProxyBase() + ' · %PDF- 校验');
      const mdBox = document.createElement('div');
      this.ai.renderMarkdownInto(mdBox, '**粗体**\n\n|A|B|\n|-|-|\n|1|2|\n\n公式 $E=mc^2$\n\n<script>window.__bad=1</script>');
      const refBox = document.createElement('div');
      refBox.textContent = '引用 [Block_2]';
      this.ui.qaPanel.decorateReferences(refBox);
      push(!!mdBox.querySelector('strong') && !!mdBox.querySelector('table') && !!mdBox.querySelector('.katex')
        && !mdBox.querySelector('script') && !!refBox.querySelector('.ai-cite-ref'),
        'AI Markdown / KaTeX / Block 引用', 'marked + DOMPurify + KaTeX + [Block_N] 可点击');
      const fullCtx = this.ai.buildAnswerContext('核心结论', content);
      push(fullCtx.excerpt.includes('[Block_1]') && fullCtx.excerpt.length > 500 && fullCtx.scope.includes('Block'),
        'AI 全文 Prompt 构建', fullCtx.scope);
      const transProbe = this.translation.buildDocumentSource({
        blocks: [
          { id: 'ta', page: 1, type: 'p', text: 'This is a body paragraph about evolution.', bbox: { x: 40, y: 100, w: 400, h: 12 }, order: 1 },
          { id: 'tf', page: 1, type: 'figure', text: 'Figure 1. Placeholder image.', bbox: { x: 40, y: 140, w: 400, h: 80 }, order: 2 },
          { id: 'tc', page: 1, type: 'caption', text: 'Figure 1. This caption must be skipped.', bbox: { x: 40, y: 225, w: 400, h: 20 }, order: 3 },
          { id: 'tb', page: 2, type: 'p', text: 'A second body paragraph on another page.', bbox: { x: 40, y: 100, w: 400, h: 12 }, order: 4 }
        ]
      });
      push(transProbe.items.some((item) => item.kind === 'visual' && /此处有插图/.test(item.label))
        && !/caption must be skipped|Placeholder image/i.test(transProbe.text)
        && transProbe.items.filter((item) => item.kind === 'paragraph').length === 2,
        '全文翻译跳过图注/标注插图', '图注不进入 Prompt；图片位置写“此处有插图”');
      const anchorProbe = this.translation.stripAnchors('[Block_ta] 第一段译文\n\n[Block_tb] 第二段译文');
      push(anchorProbe === '第一段译文\n\n第二段译文'
        && typeof this.translation.lookupDocumentTranslation === 'function'
        && transProbe.promptText.includes('[Block_ta]'),
        '整篇译文锚点与划词缓存', '锚点不进入渲染；长选区可读取段落缓存');
      const modeButtons = [...document.querySelectorAll('[data-vmode]')].map((b) => b.dataset.vmode).sort().join(',');
      push(!document.querySelector('#fullTranslateBtn') && modeButtons === 'off,side-by-side,translation-only'
        && !!document.querySelector('#translationOnlyView') && !!document.querySelector('#translationSplitView')
        && !!document.querySelector('#translationOriginalBody') && !!document.querySelector('#translationTranslatedBody')
        && !document.querySelector('#translationPane')
        && typeof this.translation.startDocument === 'function' && typeof this.translation.abort === 'function'
        && typeof this.translation.start === 'undefined' && typeof this.translation.buildGroups === 'undefined',
        '整篇单缓存 / 双视图共用', '并排与仅译文共用 __document__，无逐段翻译入口');
      push(Number(PR.settings.imageLightboxZ) >= 9000 && typeof this.ui.imageLightbox.open === 'function',
        '图片快照浮于所有栏', 'z=' + PR.settings.imageLightboxZ + '；可跨栏拖动');
      push(typeof this.dictionary.lookup === 'function', '中英词典查询入口', 'ECDICT 学术词库 + 词形回退 + AI 轻量词条 · 不分析上下文');

      const compound = (doc.citationMarkers || []).find((m) => (m.targetRefIds || []).length >= 10);
      push(!!compound, '复合引用整体热区', compound ? compound.text + ' → ' + compound.targetRefIds.length + ' 个目标' : '未找到');
      push(Object.keys(this.citations.refMap).length >= 18, 'refMap 全局引用字典', Object.keys(this.citations.refMap).length + ' 条');
      const pureNumericKeys = Object.keys(this.citations.refMap).every((k) => /^\d+$/.test(k));
      push(pureNumericKeys && PR.DocumentModel.refKey('[ 3 ]') === '3' && PR.DocumentModel.refKey('3.') === '3',
        'refMap 键为纯数字', '去除中括号/点号/空格，兼容 1. 与 [1]');
      const splitA = PR.DocumentModel.splitCompoundRefs('[1, 3, 5]').join(',');
      const splitB = PR.DocumentModel.splitCompoundRefs('[1 – 3]').join(',');
      push(splitA === '1,3,5' && splitB === '1,2,3', '复合引用空格/范围拆分', splitA + ' / ' + splitB);
      const dupRefs = (doc.references || []).filter((r) => r.isDuplicate).length;
      push(dupRefs >= 18, '参考文献两组重复去重', dupRefs + ' 条被标记为重复');
      const check = this.citations.selfCheck();
      push(check.exact + check.manual > 0, '引用热区经 TextLayer 吸附', 'exact ' + check.exact + ' / manual ' + check.manual + ' / bbox ' + check.bbox + ' / none ' + check.none);
      push(typeof this.citations.applyManualPick === 'function', '引用位置修正入口可用', '修正引用 → 划选位置');

      const sampleContent = await PR.IDB.get(PR.SAMPLE_ID).catch(() => null);
      const sampleDoc = sampleContent && sampleContent.doc;
      if (sampleDoc) {
        const meta = sampleDoc.metadata || {};
        const firstPara = (sampleDoc.blocks || []).find((b) => b.type === 'p');
        push(!!meta.title && meta.title !== (firstPara && firstPara.text) && !/^abstract/i.test(meta.title), '元数据未取“第一段正文”', (meta.title || '').slice(0, 60));
        const titleBlock = sampleDoc.blocks.find((b) => b.type === 'title');
        const authorsBlock = sampleDoc.blocks.find((b) => b.type === 'authors');
        push(!!titleBlock && !!authorsBlock, '示例标题/作者块存在', titleBlock ? 'title + authors' : '');
        const cols = Object.values(sampleDoc.colsPerPage || {});
        push(cols.some((c) => c >= 2), '双栏阅读顺序模型', '最大栏数 ' + (cols.length ? Math.max(...cols) : 0));
        push(!!sampleDoc.blocks.find((b) => b.isSidebar && /Highlights/i.test(b.title || b.text)), '浮动 Highlights 栏', '窄栏 isSidebar');
        const glossary = sampleDoc.blocks.find((b) => b.type === 'glossary' && b.mergedPages && b.mergedPages.length > 1);
        push(!!glossary, '跨页 Glossary 合并', glossary ? 'p.' + glossary.mergedPages.join('+p.') : '');
        push(!!sampleDoc.blocks.find((b) => b.boxGroup === 'Box 1') && !!sampleDoc.blocks.find((b) => b.boxGroup === 'Box 2'), 'Box 1 / Box 2 版块', 'boxGroup');
        const figGroup = (sampleDoc.images || []).filter((im) => im.figureGroup === 'fig2');
        push(figGroup.length >= 2, '跨页全宽 Figure 2', figGroup.length + ' 个 part · p.' + figGroup.map((f) => f.page).join('/'));
        const caption = sampleDoc.blocks.find((b) => /^figure 2\./i.test(b.text || '') && b.captionFor);
        push(!!caption, '图注在后续页绑定', caption ? 'p.' + caption.page + ' → ' + caption.captionFor : '');
        push(!!sampleDoc.blocks.find((b) => b.type === 'formula'), '公式隔离块', 'type=formula');
        push(!!sampleDoc.blocks.find((b) => b.type === 'journalMeta'), '期刊页眉块', 'journalMeta');
        const nativeCount = (sampleDoc.citationMarkers || []).filter((m) => m.source === 'native_link').length;
        const linkedDemo = nativeCount > 0 || (sampleDoc.links || []).length > 0;
        push(linkedDemo, '原生 Link 不渲染，仅保留调试坐标', nativeCount + ' 个 native_link' + ((sampleDoc.links || []).length ? ' + PDF 注释演示' : '') + '；不生成交互热区');
        const sampleToc = new PR.TocService(this).build(sampleDoc);
        const tocFontOk = sampleToc.flat.filter((n) => !n.manual).every((n) =>
          n.outline || n.headingType || n.emphasized || n.fontSize + 0.02 >= sampleToc.minFont);
        push(sampleToc.tree.length > 0 && tocFontOk,
          '目录物理字号/结构过滤（主阈值 1.2×正文）',
          sampleToc.tree.length + ' 个根节点 / ' + sampleToc.flat.length + ' 项 · 正文众数 ' + sampleToc.medianBodyFont.toFixed(2) + 'pt');
        if ((sampleDoc.blocks || []).some((b) => b.type === 'formula')) {
          const formulaLayerEl = document.querySelector('#pdfViewer .formula-layer .formula-block');
          push(!!formulaLayerEl, '独立公式层隔离渲染', formulaLayerEl ? 'formula-layer · 文本不在普通选区' : '未找到公式层');
        }
      } else {
        push(false, '内置复杂版面示例可用', '未在 IndexedDB 找到示例');
      }

      push(this.search.detect('10.1234/example').type === 'doi' && this.search.detect('https://arxiv.org/abs/2301.00001').type === 'url',
        '检索双轨输入路由', 'DOI / 论文 URL / 关键词自动识别');
      push(typeof this.snapshotService.captureViewport === 'function' && typeof this.snapshotService.startSelection === 'function',
        '视口 / 框选快照入口', 'Canvas 合成 · 边界自动滚动 · 下载/保存');
      push(!document.querySelector('.ilb-backdrop'), '图片窗非模态', '无全屏遮罩，底层 PDF 可继续操作');
      push(typeof this.toc.loadOutline === 'function' && typeof this.citations.lookupSelectionCitation === 'function',
        'Outline / author-year 结构入口', 'PDF Outline 优先；选区可反查字典');

      const mock = this.ai.mockTranslate('layout and citation').text;
      push(/Mock/i.test(mock), 'AI 输出明确标注 Mock', '翻译/问答均带核对提示');
      push(typeof this.selection.saveAnnotation === 'function' && typeof this.selection.saveBookmark === 'function', '批注 / 书签服务可用', 'PDF 坐标 + groupId');
      push(typeof this.ui.toolbar.toggleFocus === 'function' && typeof this.overlay.renderPage === 'function', '聚焦 / 开发者调试入口', '默认隐藏，?debug=1 开启');
      if (sampleDoc) {
        const sampleFigureLinks = new PR.FigureLinkService(this);
        sampleFigureLinks.build(sampleDoc);
        const figTargets = [...sampleFigureLinks.targets.keys()];
        push(figTargets.length > 0 && sampleFigureLinks.markers.length > 0,
          'Figure / Box 引用跳转映射',
          figTargets.join(', ') + ' · ' + sampleFigureLinks.markers.length + ' 个正文引用');
        const sampleRefLinks = new PR.ReferenceLinkService(this);
        sampleRefLinks.build(sampleDoc);
        const refHot = [...document.querySelectorAll('#pdfViewer .ref-link-hot')];
        push(sampleRefLinks.links.length > 0 && refHot.length > 0 && refHot.every((el) => getComputedStyle(el).pointerEvents === 'auto'),
          '参考文献 DOI / URL 外链热区',
          sampleRefLinks.links.length + ' 个链接 · ' + refHot.length + ' 个 Range 吸附热区');
      }
      // 交互热区必须全部映射到 refMap；native / 未映射标记不得生成热区
      const renderedCites = [...document.querySelectorAll('#pdfViewer .cite-hot')];
      const badHotspots = renderedCites.filter((el) => {
        const m = (doc.citationMarkers || []).find((x) => x.id === el.dataset.cid);
        if (!m || m.source === 'native_link') return true;
        const e = this.citations.resolve(m.id);
        return !e || !e.targets || !e.targets.length;
      });
      push(badHotspots.length === 0, '无 refMap 映射的标记不生成热区', renderedCites.length + ' 个热区，可疑 ' + badHotspots.length + ' 个');
      const pointerPassThrough = renderedCites.length > 0
        && [...renderedCites, ...document.querySelectorAll('.figlink-hot, .img-hot')].every((el) => getComputedStyle(el).pointerEvents === 'none');
      push(pointerPassThrough, '热区不拦截文字选择', '点击/划词由 Page 级 pointerdown/pointerup 代理');
      return results;
    }
  }

  PR.App = App;
})();
