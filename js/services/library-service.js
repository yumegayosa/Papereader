/* ============================================================
 * Papereader · services/library-service.js
 * 文献库：文件夹、导入 PDF/TXT/MD、网页检索（Mock + Crossref 占位）、
 * 保存到指定文件夹、删除与数据导出。大文件存 IndexedDB。
 * ============================================================ */
(function () {
  'use strict';

  const SAMPLE_ID = 'sample-complex-v2';
  const SEED_VERSION = 11;

  class LibraryService {
    constructor(app) { this.app = app; }

    get papers() { return PR.Store.papers(); }
    paper(id) { return PR.Store.paper(id); }
    folders() { return PR.Store.folders(); }

    async seed() {
      await PR.initStore();
      const current = PR.LS.get('seedVersion', 0);
      if (current >= SEED_VERSION) return false;

      // 清理旧版内置示例（不影响用户导入的文献）
      const stale = PR.Store.papers().filter((p) => p.id === 'sample-paper' || p.id === 'sample-text');
      for (const p of stale) {
        try { await PR.IDB.del(p.id); } catch (_) {}
      }
      PR.Store.savePapers(PR.Store.papers().filter((p) => !stale.some((s) => s.id === p.id)));

      let folders = PR.Store.folders();
      if (!folders.length) {
        folders = [{ id: 'folder-demo', name: '示例与精读', parentId: null }];
        PR.Store.saveFolders(folders);
      }

      const raw = PR.SampleLayout.buildSampleRaw();
      const doc = PR.DocumentModel.ingest(raw, 'complex-layout-demo', SAMPLE_ID);
      doc.metadata = this.app.metadata.extract(doc);
      doc.translations = {};
      const pdfData = PR.SamplePdf.buildPdf(raw);
      const content = {
        id: SAMPLE_ID,
        doc,
        pdfData,
        source: '内置复杂版面示例（结构化 Mock + 生成 PDF）',
        translations: {}
      };
      await PR.IDB.put(content);

      const title = doc.metadata.title || '复杂版面示例论文（占位）';
      const authors = doc.metadata.authors || '示例作者';
      const folder = folders.find((f) => f.id === 'folder-demo') || folders[0];
      const paper = {
        id: SAMPLE_ID,
        title,
        authors,
        year: doc.metadata.year || '2026',
        source: '内置示例 · 复杂版面（Mock）',
        doi: '10.0000/sample.layout.demo',
        url: 'https://example.org/papereader-complex-sample',
        tags: ['示例', '原版式', '复合引用', '跨页图注', '重复文献'],
        keywords: ['layout preservation', 'text layer', 'citation routing', 'glossary', 'caption binding'],
        status: '未读',
        folderId: folder ? folder.id : null,
        progress: 0,
        type: 'sample',
        metadataSource: doc.metadata.source || 'spatial',
        createdAt: Date.now()
      };
      const papers = PR.Store.papers().filter((p) => p.id !== SAMPLE_ID);
      papers.unshift(paper);
      PR.Store.savePapers(papers);
      PR.LS.set('seedVersion', SEED_VERSION);
      this.lastSeedCreated = true;
      return true;
    }

    async ensureSample() {
      if (this.paper(SAMPLE_ID)) return SAMPLE_ID;
      // 用户删除内置示例后仍可从空状态重新生成（只重建示例，不影响已导入文献）
      PR.LS.set('seedVersion', 0);
      await this.seed();
      return this.paper(SAMPLE_ID) ? SAMPLE_ID : null;
    }

    folderCount(folderId) {
      return this.papers.filter((p) => {
        if (folderId === 'all') return true;
        if (folderId === 'uncat') return !p.folderId;
        return p.folderId === folderId;
      }).length;
    }

    createFolder(name, parentId) {
      const clean = String(name || '').trim();
      if (!clean) return null;
      const folders = this.folders();
      const folder = { id: PR.uid(), name: clean, parentId: parentId || null };
      folders.push(folder);
      PR.Store.saveFolders(folders);
      PR.toast && PR.toast('已创建文件夹「' + clean + '」', 'success');
      return folder;
    }

    async movePaper(paperId, folderId) {
      const paper = this.paper(paperId);
      if (!paper) return false;
      const nextFolderId = folderId || null;
      const oldFolderId = paper.folderId || null;
      if (nextFolderId === oldFolderId) return true;
      const sync = this.app.folderSync;
      const fromLocal = sync && sync.isLocalFolder(oldFolderId);
      const toLocal = sync && sync.isLocalFolder(nextFolderId);
      if (fromLocal && paper.localFileName) {
        const removed = await sync.removeLocalFileForPaper(paper, { interactive: true });
        if (!removed) {
          PR.toast && PR.toast('未能删除本地文件夹中的原文件，已取消移动', 'warn', 4500);
          return false;
        }
        PR.Store.updatePaper(paperId, {
          localFileName: null, localFolderId: null, localKind: null, localExt: null,
          localFileSize: null, localFileLastModified: null
        });
      }
      PR.Store.updatePaper(paperId, { folderId: nextFolderId });
      PR.bus.emit(PR.EVT.DOCUMENT_CHANGED, {});
      PR.toast && PR.toast('已移动文献', 'success');
      if (toLocal && sync) sync.onPaperCreated(paperId).catch(() => {});
      return true;
    }

    movePaperStatus(paperId, status) {
      PR.Store.updatePaper(paperId, { status });
      PR.bus.emit(PR.EVT.DOCUMENT_CHANGED, {});
      if (this.app.ui && this.app.ui.infoPanel) this.app.ui.infoPanel.render();
      PR.toast && PR.toast('阅读状态已更新为「' + status + '」', 'success', 1800);
    }

    async deletePaper(paperId, options) {
      const opts = options || {};
      const paper = this.paper(paperId);
      if (!paper) return false;
      if (opts.syncLocal !== false && paper.localFileName && this.app.folderSync) {
        const removed = await this.app.folderSync.removeLocalFileForPaper(paper, { interactive: true });
        if (!removed) {
          PR.toast && PR.toast('未能删除本地文件夹中的文件，已取消删除', 'warn', 4500);
          return false;
        }
      }
      const removed = PR.Store.removePaper(paperId);
      try { await PR.IDB.del(paperId); } catch (_) {}
      const annotations = PR.LS.get('annotations', {});
      const bookmarks = PR.LS.get('bookmarks', {});
      delete annotations[paperId];
      delete bookmarks[paperId];
      PR.LS.set('annotations', annotations);
      PR.LS.set('bookmarks', bookmarks);
      if (this.app.state.currentId === paperId) this.app.closePaper();
      PR.bus.emit(PR.EVT.DOCUMENT_CHANGED, { deleted: paperId });
      PR.toast && PR.toast('已删除「' + (removed.title || '') + '」及其批注/书签', 'info');
      return true;
    }

    async importFiles(files) {
      for (const file of files) {
        const ext = String(file.name.split('.').pop() || '').toLowerCase();
        try {
          if (ext === 'pdf') await this.importPdf(file);
          else {
            const text = await file.text();
            await this.importText(text, file.name.replace(/\.(txt|md|markdown)$/i, ''), ext);
          }
        } catch (err) {
          console.error(err);
          this.app.hideLoading();
          PR.toast && PR.toast('导入「' + file.name + '」失败：' + err.message, 'error', 6000);
        }
      }
    }

    async importPdf(file, options) {
      const opts = options || {};
      const id = opts.paperId || PR.uid();
      const existing = opts.paperId ? this.paper(opts.paperId) : null;
      const quiet = !!opts.quiet;
      if (!quiet) this.app.showLoading('读取 PDF…');
      const buffer = new Uint8Array(await file.arrayBuffer());
      if (!PR.PdfValidate.isPdf(buffer)) {
        throw new Error('文件不是合法 PDF（' + PR.PdfValidate.describe(buffer) + '），已拒绝导入');
      }
      if (!quiet) this.app.showLoading('解析版面 / 引用（两段式管线）…');
      const doc = await this.app.parser.parsePdfTwoStage(
        buffer,
        file.name,
        id,
        quiet ? null : (text) => this.app.showLoading(text)
      );
      const metadata = doc.metadata || {};
      const content = {
        id,
        doc,
        pdfData: buffer,
        source: doc.source === 'pdf-browser-experimental' ? 'PDF · 浏览器解析' : 'PDF · 本地解析服务',
        translations: {}
      };
      await PR.initStore();
      await PR.IDB.put(content);
      const papers = PR.Store.papers();
      let paper = existing ? papers.find((item) => item.id === existing.id) : null;
      if (paper) {
        if (paper.metadataSource !== 'manual') {
          paper.title = metadata.title || paper.title || file.name.replace(/\.pdf$/i, '');
          paper.authors = metadata.authors || paper.authors || '';
          paper.year = metadata.year || paper.year || '';
        }
        paper.source = content.source;
        paper.doi = paper.doi || metadata.doi || '';
        paper.url = paper.url || metadata.url || '';
        paper.type = 'pdf';
        paper.metadataSource = paper.metadataSource || metadata.source || 'spatial';
        paper.localFileName = opts.localFileName || paper.localFileName || null;
        paper.localFolderId = opts.localFolderId || paper.localFolderId || null;
        paper.localKind = 'pdf';
        paper.localExt = '.pdf';
        if (opts.localFileSize != null) paper.localFileSize = opts.localFileSize;
        if (opts.localFileLastModified != null) paper.localFileLastModified = opts.localFileLastModified;
        PR.Store.savePapers(papers);
      } else {
        paper = {
          id,
          title: metadata.title || file.name.replace(/\.pdf$/i, ''),
          authors: metadata.authors || '',
          year: metadata.year || '',
          source: content.source,
          doi: metadata.doi || '',
          url: metadata.url || '',
          tags: ['PDF'],
          keywords: [],
          status: '未读',
          folderId: opts.folderId !== undefined
            ? opts.folderId
            : ((PR.state.libFolder !== 'all' && PR.state.libFolder !== 'uncat') ? PR.state.libFolder : null),
          progress: 0,
          type: 'pdf',
          metadataSource: metadata.source || 'spatial',
          localFileName: opts.localFileName || null,
          localFolderId: opts.localFolderId || null,
          localKind: opts.localFileName ? 'pdf' : null,
          localExt: opts.localFileName ? '.pdf' : null,
          localFileSize: opts.localFileSize != null ? opts.localFileSize : null,
          localFileLastModified: opts.localFileLastModified != null ? opts.localFileLastModified : null,
          createdAt: Date.now()
        };
        papers.unshift(paper);
        PR.Store.savePapers(papers);
      }
      if (!quiet) this.app.hideLoading();
      PR.bus.emit(PR.EVT.DOCUMENT_CHANGED, {});
      if (!opts.fromLocal && this.app.folderSync) this.app.folderSync.onPaperCreated(id).catch(() => {});
      if (opts.open !== false) {
        await this.app.openPaper(id);
      } else if (!quiet) {
        PR.toast && PR.toast('PDF 已导入', 'success', 2400);
      }
      if (!quiet) {
        PR.toast && PR.toast('PDF 已导入：' + (doc.source === 'pdf-browser-experimental' ? '浏览器解析，复杂版面请核对结果' : '本地解析服务'), doc.source === 'pdf-browser-experimental' ? 'warn' : 'success', 5000);
      }
      return paper;
    }

    splitTxtParagraphs(text) {
      return String(text).split(/\n\s*\n/).map((s) => s.trim()).filter(Boolean).map((s) => ({ text: s.replace(/\n/g, ' '), head: false, level: 1 }));
    }

    parseMarkdown(text) {
      const raw = [];
      for (const line of String(text).split(/\n/)) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        const heading = trimmed.match(/^(#{1,3})\s+(.*)$/);
        if (heading) raw.push({ text: heading[2], head: true, level: heading[1].length });
        else raw.push({ text: trimmed.replace(/[*_`>#]/g, ''), head: false, level: 1 });
      }
      const merged = [];
      for (const paragraph of raw) {
        if (!paragraph.head && merged.length && !merged[merged.length - 1].head) merged[merged.length - 1].text += ' ' + paragraph.text;
        else merged.push(Object.assign({}, paragraph));
      }
      return merged;
    }

    async importText(text, title, ext, options) {
      const opts = options || {};
      const id = opts.paperId || PR.uid();
      const existing = opts.paperId ? this.paper(opts.paperId) : null;
      const quiet = !!opts.quiet;
      if (!quiet) this.app.showLoading('生成文本 PDF…');
      const isMarkdown = ext === 'md' || ext === 'markdown';
      const paragraphs = isMarkdown ? this.parseMarkdown(text) : this.splitTxtParagraphs(text);
      const raw = PR.DocumentModel.textToStructured(title || '粘贴文本', paragraphs.length ? paragraphs : [{ text: '（空文档）', head: false, level: 1 }]);
      const doc = PR.DocumentModel.ingest(raw, 'text-import', id);
      doc.metadata = this.app.metadata.extract(doc);
      const content = {
        id,
        doc,
        pdfData: PR.SamplePdf.buildPdf(raw),
        source: isMarkdown ? 'Markdown 导入（生成 PDF）' : '文本导入（生成 PDF）',
        translations: {},
        originalText: text,
        originalExt: isMarkdown ? 'md' : 'txt'
      };
      await PR.initStore();
      await PR.IDB.put(content);
      const metadata = doc.metadata || {};
      const papers = PR.Store.papers();
      let paper = existing ? papers.find((item) => item.id === existing.id) : null;
      if (paper) {
        if (paper.metadataSource !== 'manual') {
          paper.title = metadata.title || paper.title || title || '粘贴文本';
          paper.authors = metadata.authors || paper.authors || '';
          paper.year = metadata.year || paper.year || '';
        }
        paper.source = content.source;
        paper.type = 'text';
        paper.localFileName = opts.localFileName || paper.localFileName || null;
        paper.localFolderId = opts.localFolderId || paper.localFolderId || null;
        paper.localKind = opts.localFileName ? 'text' : null;
        paper.localExt = opts.localFileName
          ? (opts.localExt || (isMarkdown ? '.md' : '.txt')) : null;
        if (opts.localFileSize != null) paper.localFileSize = opts.localFileSize;
        if (opts.localFileLastModified != null) paper.localFileLastModified = opts.localFileLastModified;
        PR.Store.savePapers(papers);
      } else {
        paper = {
          id,
          title: metadata.title || title || '粘贴文本',
          authors: metadata.authors || '',
          year: metadata.year || '',
          source: content.source,
          doi: '', url: '',
          tags: [isMarkdown ? 'Markdown' : '文本'],
          keywords: [],
          status: '未读',
          folderId: opts.folderId !== undefined
            ? opts.folderId
            : ((PR.state.libFolder !== 'all' && PR.state.libFolder !== 'uncat') ? PR.state.libFolder : null),
          progress: 0,
          type: 'text',
          metadataSource: metadata.source || 'spatial',
          localFileName: opts.localFileName || null,
          localFolderId: opts.localFolderId || null,
          localKind: opts.localFileName ? 'text' : null,
          localExt: opts.localFileName ? (opts.localExt || (isMarkdown ? '.md' : '.txt')) : null,
          localFileSize: opts.localFileSize != null ? opts.localFileSize : null,
          localFileLastModified: opts.localFileLastModified != null ? opts.localFileLastModified : null,
          createdAt: Date.now()
        };
        papers.unshift(paper);
        PR.Store.savePapers(papers);
      }
      if (!quiet) this.app.hideLoading();
      PR.bus.emit(PR.EVT.DOCUMENT_CHANGED, {});
      if (!opts.fromLocal && this.app.folderSync) this.app.folderSync.onPaperCreated(id).catch(() => {});
      if (opts.open !== false) await this.app.openPaper(id);
      return paper;
    }

    async importPaste(text, title) {
      if (!String(text || '').trim()) { PR.toast && PR.toast('请先粘贴正文', 'warn'); return; }
      await this.importText(text, title || '粘贴文本', 'txt');
    }

    mockSearchResults(query, source) {
      const base = [
        {
          title: 'Reading Assistance Interfaces: A Survey (sample)',
          authors: 'Ada Exemplar, Bo Lium', year: '2023', venue: 'Demo Journal of HCI',
          doi: '10.0000/demo.2023.001', url: 'https://example.org/p1',
          abstract: '【Mock 占位摘要，非真实论文】Demonstrates saving metadata and a body snapshot into the library. Real retrieval requires a backend proxy because of CORS.'
        },
        {
          title: 'Context-aware Translation for Academic Readers (sample)',
          authors: 'Chen Nur, Dara Osei', year: '2022', venue: 'Placeholder Conf on NLP',
          doi: '10.0000/demo.2022.014', url: 'https://example.org/p2',
          abstract: '【Mock 占位摘要】Paragraph-aligned translation with an AI badge. Not a real publication; for prototype demonstration only.'
        },
        {
          title: 'Layout Parsing with Local Services (sample)',
          authors: 'Eli Tarn, Fay Orin', year: '2024', venue: 'Sample Tech Report',
          doi: '', url: 'https://example.org/p3',
          abstract: '【Mock 占位摘要】Two-stage pipeline (Docling/MinerU + GROBID) consuming structured blocks. Placeholder content, no real claims.'
        }
      ];
      return base.map((item, index) => Object.assign({}, item, {
        id: 'sr-' + index,
        source,
        title: item.title.replace('(sample)', '(' + (query || 'query') + ' · sample)')
      }));
    }

    async realCrossrefSearch(query) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 12000);
      try {
        const response = await fetch('https://api.crossref.org/works?rows=5&query=' + encodeURIComponent(query), { signal: controller.signal });
        if (!response.ok) throw new Error('HTTP ' + response.status);
        const data = await response.json();
        return (data.message && data.message.items || []).map((item, index) => ({
          id: 'cr-' + index,
          title: (item.title || [''])[0],
          authors: (item.author || []).map((a) => ((a.given || '') + ' ' + (a.family || '')).trim()).join(', '),
          year: String(item.published && item.published['date-parts'] && item.published['date-parts'][0] && item.published['date-parts'][0][0] || ''),
          venue: (item['container-title'] || [''])[0],
          doi: item.DOI || '',
          url: item.URL || '',
          abstract: String(item.abstract || '（无摘要）').replace(/<[^>]+>/g, '').slice(0, 320),
          source: 'crossref'
        }));
      } finally {
        clearTimeout(timer);
      }
    }

    async search(query, source, useRealCrossref) {
      const q = String(query || '').trim();
      if (!q) { PR.toast && PR.toast('请输入检索关键词', 'warn'); return { items: [], real: false }; }
      if (useRealCrossref && source === 'crossref') {
        try {
          const items = await this.realCrossrefSearch(q);
          if (items.length) return { items, real: true };
          PR.toast && PR.toast('Crossref 无结果，已显示 Mock 数据', 'warn');
        } catch (err) {
          PR.toast && PR.toast('Crossref 请求失败（' + err.message + '，通常为 CORS/网络限制），已回退 Mock', 'error', 5000);
        }
      }
      await new Promise((r) => setTimeout(r, 350));
      return { items: this.mockSearchResults(q, source), real: false };
    }

    async saveSearchResult(item, folderId, query) {
      const id = PR.uid();
      let resolved = { pdfData: null, reason: '未找到开放获取 PDF 链接' };
      this.app.showLoading('检查开放获取 PDF…');
      try {
        resolved = await this.app.search.resolvePdf(item);
      } catch (err) {
        console.warn('resolve OA PDF failed', err);
        resolved = { pdfData: null, reason: '开放获取接口失败' };
      }

      let doc = null;
      let pdfData = null;
      let source = '';
      if (resolved.pdfData) {
        pdfData = resolved.pdfData;
        this.app.showLoading('已通过 %PDF- 校验，解析全文…');
        try {
          doc = await this.app.parser.parsePdfTwoStage(
            pdfData,
            (item.title || 'paper').slice(0, 80) + '.pdf',
            id,
            (text) => this.app.showLoading(text)
          );
        } catch (err) {
          console.warn('OA PDF parse failed, keep readable PDF', err);
          doc = PR.DocumentModel.ingest({
            pages: [{ page: 1, width: 612, height: 792 }],
            blocks: [], images: [], references: [], citationMarkers: []
          }, 'pdf-minimal', id);
        }
        const md = doc.metadata || {};
        doc.metadata = Object.assign({}, md, {
          title: item.title || md.title || '未命名文献',
          authors: item.authors || md.authors || '',
          year: item.year || md.year || '',
          venue: item.venue || md.venue || '',
          doi: item.doi || md.doi || '',
          url: item.url || md.url || resolved.url || '',
          source: md.source || 'search-oa',
          confidence: Math.max(Number(md.confidence) || 0, 0.8),
          pdfSource: resolved.source
        });
        source = '检索 · OA PDF 全文（' + (resolved.source || '开放获取') + '）';
      } else {
        doc = PR.DocumentModel.ingest({
          pages: [{ page: 1, width: 612, height: 792 }],
          blocks: [], images: [], references: [], citationMarkers: []
        }, 'metadata-only', id);
        doc.metadata = {
          title: item.title || '未命名文献',
          authors: item.authors || '',
          year: item.year || '',
          venue: item.venue || item.source || '',
          doi: item.doi || '',
          url: item.url || '',
          source: 'search-metadata',
          confidence: 0.8,
          pdfUnavailable: true,
          pdfReason: resolved.reason || '未找到开放获取 PDF',
          evidence: { note: '仅保存检索元数据；没有生成假 PDF' }
        };
        source = '检索 · 元数据（无可用 PDF 全文）';
      }

      const content = {
        id, doc,
        pdfData,
        metadataOnly: !pdfData,
        source,
        translations: {}
      };
      await PR.initStore();
      await PR.IDB.put(content);
      const papers = PR.Store.papers();
      papers.unshift({
        id,
        title: doc.metadata.title || item.title || '未命名文献',
        authors: doc.metadata.authors || item.authors || '',
        year: doc.metadata.year || item.year || '',
        source,
        doi: doc.metadata.doi || item.doi || '',
        url: doc.metadata.url || item.url || '',
        tags: pdfData ? ['网页检索', item.source, 'OA PDF'] : ['网页检索', item.source, '仅元数据'],
        keywords: query ? [query] : [],
        status: '未读',
        folderId: folderId || null,
        progress: 0,
        type: pdfData ? 'pdf' : 'metadata',
        metadataSource: doc.metadata.source || 'search-metadata',
        pdfUnavailable: !pdfData,
        createdAt: Date.now()
      });
      PR.Store.savePapers(papers);
      PR.bus.emit(PR.EVT.DOCUMENT_CHANGED, {});
      if (folderId && this.app.folderSync) this.app.folderSync.onPaperCreated(id).catch(() => {});
      this.app.hideLoading();
      if (pdfData) {
        PR.toast && PR.toast('已校验 %PDF- 并保存开放获取全文（' + resolved.source + '）', 'success', 5000);
      } else {
        const fallbackUrl = resolved.originalUrl || item.pdfUrl || item.url
          || (item.doi ? 'https://doi.org/' + item.doi : '');
        if (!item.isMock && fallbackUrl) {
          PR.copyText && PR.copyText(fallbackUrl);
          this.app.ui.dialogs.showDownloadBlocked(
            fallbackUrl,
            resolved.attempts && resolved.attempts.length
              ? '该文献受版权保护或触发人机验证，无法直接加载。已为您复制原始下载链接，请在浏览器中打开。'
              : '未找到可用的开放获取 PDF 全文。已为您复制原文/DOI 链接，请在浏览器中打开。'
          );
        }
        PR.toast && PR.toast('未找到通过 %PDF- 校验的 OA 全文，已保存元数据；打开时会提示无可用 PDF，不会加载网页源码', 'warn', 6500);
      }
      return id;
    }

    async exportData() {
      const data = {
        exportedAt: new Date().toISOString(),
        settings: PR.settings,
        papers: PR.Store.papers(),
        folders: PR.Store.folders(),
        annotations: PR.LS.get('annotations', {}),
        bookmarks: PR.LS.get('bookmarks', {}),
        vocab: PR.Store.vocab(),
        qa: PR.LS.get('qa', {}),
        tenqAnswers: PR.LS.get('tenqAnswers', {}),
        note: 'PDF 二进制与裁剪图保存在 IndexedDB，未包含在此 JSON 中。'
      };
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'papereader-export.json';
      a.click();
      URL.revokeObjectURL(url);
      PR.toast && PR.toast('已导出小数据（不含 PDF 二进制）', 'success');
    }

    async clearAll() {
      await PR.initStore();
      try { await PR.IDB.clear(); } catch (_) {}
      const keys = [];
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (key && key.indexOf('pr.') === 0) keys.push(key);
      }
      for (const key of keys) localStorage.removeItem(key);
      location.reload();
    }
  }

  PR.LibraryService = LibraryService;
  PR.SAMPLE_ID = SAMPLE_ID;
})();
