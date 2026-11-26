/* ============================================================
 * Papereader · ui/vocab-panel.js
 * 词库：手风琴列表（默认只显示词语/翻译，展开看上下文与出处），
 * 保存文本锚点 + PDF 坐标，支持下划线图层、回跳原文与闪烁定位。
 * ============================================================ */
(function () {
  'use strict';

  PR.UI = PR.UI || {};

  class VocabPanel {
    constructor(app) {
      this.app = app;
      this.expanded = new Set();
      this.activeId = null;
      this.activeTerm = '';
      this.activePaperId = null;
      this.bind();
      this.render();
    }

    bind() {
      PR.$('#vocabSearch').addEventListener('input', PR.debounce(() => this.render(), 120));
      PR.$('#vocabList').addEventListener('click', (event) => {
        const jumpId = event.target.closest('[data-vocab-jump]');
        if (jumpId) { this.jump(jumpId.dataset.vocabJump); return; }
        const copyId = event.target.closest('[data-vocab-copy]');
        if (copyId) {
          const entry = PR.Store.vocab().find((v) => v.id === copyId.dataset.vocabCopy);
          if (entry) {
            PR.copyText(entry.term + '\n' + entry.trans + '\n上下文：' + (entry.context || '') + '\n来源：' + entry.paperTitle + (entry.paperAuthors ? ' · ' + entry.paperAuthors : '') + ' · 第' + entry.page + '页');
          }
          return;
        }
        const delId = event.target.closest('[data-vocab-del]');
        if (delId) { this.remove(delId.dataset.vocabDel); return; }
        const toggle = event.target.closest('[data-vocab-toggle]');
        if (toggle) this.toggle(toggle.dataset.vocabToggle);
      });
      PR.$('#openVocabBtn').addEventListener('click', () => this.app.ui.sidebar.switchLeftTab('vocab'));
      PR.bus.on(PR.EVT.DOCUMENT_CHANGED, () => this.render());
    }

    toggle(id) {
      if (this.expanded.has(id)) this.expanded.delete(id);
      else this.expanded.add(id);
      this.render();
    }

    addEntry(term, translation, context, anchor, coords) {
      const paper = this.app.library.paper(PR.state.currentId);
      const entry = {
        id: PR.uid(),
        term: String(term || '').trim(),
        trans: String(translation || '').trim(),
        context: String(context || '').slice(0, 600),
        paperId: PR.state.currentId,
        paperTitle: paper ? paper.title : '',
        paperAuthors: paper ? paper.authors : '',
        paragraphId: anchor ? anchor.paragraphId : null,
        page: (coords && (coords.startPage || coords.page)) || (anchor && anchor.page) || null,
        startPage: coords ? coords.startPage : null,
        endPage: coords ? coords.endPage : null,
        groupId: coords ? coords.groupId : null,
        parts: coords && coords.parts ? coords.parts : null,
        anchor: anchor || null,
        createdAt: Date.now()
      };
      if (!entry.term) return null;
      const list = PR.Store.vocab();
      list.unshift(entry);
      PR.Store.saveVocab(list);
      this.render();
      PR.bus.emit(PR.EVT.VOCAB_CHANGED, { action: 'add', entry });
      PR.toast('已加入词库（含上下文与原文坐标）', 'success');
      return entry;
    }

    remove(id) {
      const list = PR.Store.vocab();
      const removed = list.find((v) => v.id === id);
      PR.Store.saveVocab(list.filter((v) => v.id !== id));
      this.expanded.delete(id);
      if (this.activeId === id) { this.activeId = null; this.activeTerm = ''; this.activePaperId = null; }
      this.render();
      this.app.ui.notesPanel.renderHighlights();
      PR.bus.emit(PR.EVT.VOCAB_CHANGED, { action: 'remove', entry: removed });
      PR.toastUndo('已删除词条「' + (removed ? removed.term.slice(0, 16) : '') + '」', () => {
        const restored = PR.Store.vocab();
        restored.unshift(removed);
        PR.Store.saveVocab(restored);
        this.render();
        PR.bus.emit(PR.EVT.VOCAB_CHANGED, { action: 'restore', entry: removed });
      });
    }

    render() {
      const query = (PR.$('#vocabSearch').value || '').toLowerCase();
      const all = PR.Store.vocab();
      const list = all.filter((v) => !query || (v.term + v.trans + v.context + (v.paperTitle || '')).toLowerCase().includes(query));
      PR.$('#vocabCount').textContent = list.length + ' 条';
      PR.$('#vocabEmpty').style.display = list.length ? 'none' : 'block';
      PR.$('#vocabList').innerHTML = list.map((v) => {
        const open = this.expanded.has(v.id);
        return '<div class="vocab-item' + (this.activeId === v.id ? ' active' : '') + '" data-vocab-item="' + v.id + '">'
          + '<div class="vocab-summary" data-vocab-toggle="' + v.id + '" role="button" tabindex="0" aria-expanded="' + String(open) + '">'
          + '<span class="vocab-term">' + PR.esc(v.term) + '</span>'
          + '<span class="vocab-trans">' + PR.esc(v.trans || '（无译文）') + '</span>'
          + '<button class="vocab-expand" aria-label="展开或折叠词条">' + (open ? '▾' : '▸') + '</button>'
          + '</div>'
          + '<div class="vocab-detail" data-vocab-detail="' + v.id + '"' + (open ? '' : ' hidden') + '>'
          + '<div class="vocab-ctx">' + this.markText(v.context || '（无上下文）', v.term) + '</div>'
          + '<div class="ann-meta">来源：' + PR.esc(v.paperTitle || '—') + (v.paperAuthors ? ' · ' + PR.esc(v.paperAuthors) : '') + ' · 第 ' + (v.page || '?') + ' 页 · ' + PR.fmtTime(v.createdAt) + '</div>'
          + '<div class="vocab-actions"><button class="btn btn-sm" data-vocab-jump="' + v.id + '">跳转原文</button><button class="btn btn-sm" data-vocab-copy="' + v.id + '">复制</button><button class="btn btn-sm" data-vocab-del="' + v.id + '">删除</button></div>'
          + '</div></div>';
      }).join('');
      PR.$('#vocabShortcutCount') && (PR.$('#vocabShortcutCount').textContent = String(all.length));
    }

    async jump(id) {
      const entry = PR.Store.vocab().find((v) => v.id === id);
      if (!entry) return;
      if (!entry.paperId) { PR.toast('该词条没有文献锚点', 'warn'); return; }
      if (PR.state.currentId !== entry.paperId) await this.app.openPaper(entry.paperId);
      const content = PR.state.content;
      if (!content) return;
      const page = entry.startPage || entry.page || (entry.anchor && entry.anchor.page);
      const rects = entry.parts && page != null ? entry.parts[page] : null;
      if (page != null && rects && rects.length) {
        await this.app.viewer.goToPdfRects(page, rects);
        await this.app.overlay.flashPdfRects(page, rects, 'vocab');
      } else {
        const block = content.doc.blocks.find((b) => b.id === entry.paragraphId)
          || content.doc.blocks.find((b) => b.page === page && PR.PARAGRAPH_TYPES.includes(b.type));
        if (block) {
          await this.app.viewer.goToRegion(block.page, block.bbox);
          await this.app.overlay.flashRegion(block.page, block.bbox, 'vocab');
          entry.parts = entry.parts || {};
          const pe = this.app.viewer.pageEls[block.page];
          if (pe) {
            const local = PR.Coord.bboxToViewport(block.bbox, pe.viewport, pe.pageHeight);
            entry.parts[block.page] = [PR.Coord.localRectToPdf(local, pe.viewport)];
          }
        } else if (page != null) {
          this.app.viewer.scrollToPage(page);
          await this.app.overlay.flashRegion(page, { x: 36, y: 80, w: this.app.viewer.pageEls[page].pageWidth - 72, h: 24 }, 'vocab');
        }
      }
      this.activate(id, { fromJump: true });
      PR.toast('已回跳词条来源并闪烁定位；侧栏原句已同步高亮', 'success', 1800);
    }

    // 词库 ↔ 侧栏原句联动：始终用 <mark> 标出词条本身，激活时整句加重。
    markText(text, term) {
      const safe = PR.esc(text || '');
      if (!term) return safe;
      const escaped = PR.esc(term).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      try {
        return safe.replace(new RegExp('(' + escaped + ')', 'gi'), '<mark class="vocab-side-mark">$1</mark>');
      } catch (_) { return safe; }
    }

    activate(id, options) {
      const entry = PR.Store.vocab().find((v) => v.id === id);
      if (!entry) return;
      const opts = options || {};
      this.activeId = id;
      this.activeTerm = entry.term;
      this.activePaperId = entry.paperId || null;
      this.expanded.add(id);
      if (opts.switchTab !== false) {
        this.app.ui.sidebar.switchLeftTab('vocab');
        if (window.innerWidth <= 860) this.app.ui.sidebar.openLeftDrawer();
      }
      this.render();
      if (this.app.ui.notesPanel) this.app.ui.notesPanel.renderHighlights();
      if (this.app.overlay) this.app.overlay.renderAll();
      const item = PR.$('#vocabList') && PR.$('#vocabList').querySelector('[data-vocab-item="' + id + '"]');
      if (item) item.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      PR.diag && PR.diag('[vocab:activate]', { id, term: entry.term, fromPdf: !opts.fromJump });
    }

    updateCounts() {
      const count = PR.Store.vocab().length;
      const el = PR.$('#vocabShortcutCount');
      if (el) el.textContent = String(count);
    }
  }

  PR.UI.VocabPanel = VocabPanel;
})();
