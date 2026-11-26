/* ============================================================
 * Papereader · ui/notes-panel.js
 * 笔记：浮动 Highlights 折叠、跨页 Glossary、图片侧显、批注、tag 书签。
 * 批注筛选支持论文、颜色、标签；定位会先打开对应论文再回跳原文。
 * ============================================================ */
(function () {
  'use strict';

  PR.UI = PR.UI || {};

  class NotesPanel {
    constructor(app) {
      this.app = app;
      this.figZoom = 1;
      this.currentFigure = null;
      this.openAnn = new Set();
      this.openBm = new Set();
      this.bind();
    }

    bind() {
      PR.$('#hlPanel').addEventListener('click', (event) => {
        const head = event.target.closest('[data-hl-toggle]');
        if (head) { head.parentElement.classList.toggle('collapsed'); return; }
        const block = event.target.closest('[data-hl-block]');
        if (block) this.locateBlock(block.dataset.hlBlock);
      });
      PR.$('#glossaryPanel').addEventListener('click', (event) => {
        const item = event.target.closest('[data-glossary-block]');
        if (item) this.locateBlock(item.dataset.glossaryBlock);
      });
      PR.$('#figThumbs').addEventListener('click', (event) => {
        const thumb = event.target.closest('[data-fig]');
        if (thumb) this.app.imageService.showFigure(thumb.dataset.fig);
      });
      PR.$('#figZoomIn').addEventListener('click', () => this.zoomFigure(0.2));
      PR.$('#figZoomOut').addEventListener('click', () => this.zoomFigure(-0.2));
      PR.$('#figZoomReset').addEventListener('click', () => this.setFigureZoom(1));
      PR.$('#figEnlargeBtn').addEventListener('click', () => this.openFigureLarge());
      PR.$('#figImg').addEventListener('dblclick', () => this.openFigureLarge());
      PR.$('#figCopyCapBtn').addEventListener('click', () => PR.copyText(this.app.imageService.currentCaption || ''));
      PR.$('#closeFigBtn').addEventListener('click', () => { PR.$('#figureViewer').hidden = true; });

      PR.$('#annPaperFilter').addEventListener('change', () => this.renderAnnotations());
      PR.$('#annColorFilter').addEventListener('change', () => this.renderAnnotations());
      PR.$('#annTagFilter').addEventListener('change', () => this.renderAnnotations());
      PR.$('#annList').addEventListener('click', (event) => {
        const toggle = event.target.closest('[data-acc-toggle="ann"]');
        if (toggle) { this.toggleAccordion(toggle); return; }
        const locate = event.target.closest('[data-loc-ann]');
        if (locate) { this.locateMark('annotation', locate.dataset.locAnn); return; }
        const recolor = event.target.closest('[data-recolor]');
        if (recolor) { this.recolor(recolor.dataset.recolor); return; }
        const remove = event.target.closest('[data-del-ann]');
        if (remove) this.deleteMark('annotation', remove.dataset.delAnn);
      });
      PR.$('#bmList').addEventListener('click', (event) => {
        const toggle = event.target.closest('[data-acc-toggle="bm"]');
        if (toggle) { this.toggleAccordion(toggle); return; }
        const locate = event.target.closest('[data-loc-bm]');
        if (locate) { this.locateMark('bookmark', locate.dataset.locBm); return; }
        const remove = event.target.closest('[data-del-bm]');
        if (remove) this.deleteMark('bookmark', remove.dataset.delBm);
      });
      PR.bus.on(PR.EVT.ANNOTATIONS, () => {
        this.renderAnnotations();
        this.renderBookmarks();
      });
      PR.bus.on(PR.EVT.DOCUMENT_CHANGED, () => this.render());
      PR.bus.on(PR.EVT.PAGE_RENDERED, () => this.renderFigures());
    }

    render() {
      this.renderHighlights();
      this.renderGlossary();
      this.renderFigures();
      this.renderAnnotations();
      this.renderBookmarks();
      this.updateCounts();
      if (this.app.ui.accordion) this.app.ui.accordion.refreshAll();
    }

    updateCounts() {
      const counts = PR.Store.annotations(PR.state.currentId).length;
      const bmCounts = PR.Store.bookmarks(PR.state.currentId).length;
      PR.$('#annCount').textContent = counts + ' 条';
      PR.$('#bmCount').textContent = bmCounts + ' 条';
      const vocabCount = PR.Store.vocab().length;
      PR.$('#vocabShortcutCount').textContent = String(vocabCount);
    }

    renderHighlights() {
      const content = PR.state.content;
      const panel = PR.$('#hlPanel');
      if (!content) { panel.innerHTML = '<div class="muted">打开文献后显示。</div>'; return; }
      const groups = {};
      for (const block of content.doc.blocks) {
        if (block.isSidebar && block.boxGroup) (groups[block.boxGroup] = groups[block.boxGroup] || []).push(block);
      }
      const keys = Object.keys(groups);
      if (!keys.length) { panel.innerHTML = '<div class="muted">本文献未识别到浮动栏。</div>'; return; }
      const vocabPanel = this.app.ui.vocabPanel;
      const activeTerm = vocabPanel && vocabPanel.activePaperId === PR.state.currentId ? vocabPanel.activeTerm : '';
      const mark = (text) => vocabPanel ? vocabPanel.markText(text, activeTerm) : PR.esc(text);
      panel.innerHTML = keys.map((key) => {
        const blocks = groups[key];
        const head = blocks.find((b) => b.title) || blocks[0];
        return '<div class="hl-panel-group"><div class="hl-panel-head" data-hl-toggle="1">' + PR.esc(head.title || key) + '<span>▾</span></div>'
          + '<div class="hl-panel-body">' + blocks.map((b) => '<div data-hl-block="' + b.id + '" style="cursor:pointer">' + mark(b.text).replace(/\n/g, '<br>') + '</div>').join('')
          + '<div class="muted" style="margin-top:5px">第 ' + [...new Set(blocks.map((b) => b.page))].join(',') + ' 页 · 折叠自原版浮动栏</div></div></div>';
      }).join('');
    }

    renderGlossary() {
      const content = PR.state.content;
      const panel = PR.$('#glossaryPanel');
      if (!content) { panel.innerHTML = '<div class="muted">打开文献后显示。</div>'; return; }
      const groups = {};
      for (const block of content.doc.blocks) {
        if (block.type === 'glossary' && block.boxGroup) (groups[block.boxGroup] = groups[block.boxGroup] || []).push(block);
      }
      const parts = [];
      for (const [key, blocks] of Object.entries(groups)) {
        const head = blocks[0];
        const merged = head.mergedPages || blocks.map((b) => b.page);
        const entries = head.entries || blocks.flatMap((b) => b.entries || []);
        const title = head.title || key;
        parts.push('<div class="hl-panel-group"><div class="hl-panel-head">' + PR.esc(title) + '<span>p.' + merged.join(' + p.') + '</span></div>'
          + '<div class="hl-panel-body">' + entries.map((e) => '<div style="margin-bottom:4px"><span class="glossary-term">' + PR.esc(e.term) + '</span>：<span class="glossary-def">' + PR.esc(e.definition) + '</span></div>').join('')
          + (merged.length > 1 ? '<div class="muted">跨页逻辑合并；PDF 原页仍保留两个术语框。</div>' : '') + '</div></div>');
      }
      panel.innerHTML = parts.join('') || '<div class="muted">本文献未识别到术语框。</div>';
    }

    renderFigures() {
      const content = PR.state.content;
      const thumbs = PR.$('#figThumbs');
      const empty = PR.$('#figEmpty');
      if (!content) { thumbs.innerHTML = ''; empty.style.display = 'block'; return; }
      const images = content.doc.images || [];
      const groups = new Map();
      for (const image of images) {
        const key = image.figureGroup || image.id;
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(image);
      }
      const list = [...groups.values()];
      empty.style.display = images.length ? 'none' : 'block';
      thumbs.innerHTML = list.map((group) => {
        const first = group[0];
        const src = first.src || this.app.imageService.placeholderSVG('图片占位 · 第 ' + first.page + ' 页');
        const label = group.length > 1 ? '跨页图 · ' + group.length + ' 部分' : '第 ' + first.page + ' 页';
        return '<img class="fig-thumb' + (this.currentFigure === first.id ? ' active' : '') + '" data-fig="' + first.id + '" src="' + src + '" alt="' + PR.esc(first.caption || '图片') + '" title="' + PR.esc((first.caption || '') + ' · ' + label) + '">';
      }).join('');
    }

    showFigure(parts, caption, isGroup) {
      this.currentFigure = parts[0] ? parts[0].id : null;
      PR.$('#figureViewer').hidden = false;
      PR.$('#figParts').innerHTML = isGroup ? parts.map((part) =>
        '<div class="fig-part"><div class="fig-part-label"><span>' + PR.esc(part.label) + '</span><span>p.' + part.page + '</span></div><img src="' + part.src + '" alt="' + PR.esc(part.label) + '"></div>'
      ).join('') : '';
      const single = !isGroup;
      PR.$('#figImgWrap').style.display = single ? 'block' : 'none';
      if (single && parts[0]) PR.$('#figImg').src = parts[0].src;
      PR.$('#figCaption').textContent = caption || '（未识别到图注）';
      const pages = [...new Set(parts.map((p) => p.page))];
      const bbox = parts[0] && parts[0].bbox;
      PR.$('#figMeta').textContent = '第 ' + pages.join(' / ') + ' 页'
        + (PR.debugUI && bbox ? ' · bbox ' + Math.round(bbox.w) + '×' + Math.round(bbox.h) + 'pt' : '')
        + (isGroup ? ' · 跨页图（按 figureGroup 合并）' : '')
        + ' · 裁剪自原版渲染（示例占位图）';
      this.setFigureZoom(1);
    }

    setFigureZoom(scale) {
      this.figZoom = PR.clamp(scale, 0.5, 3);
      const img = PR.$('#figImg');
      if (img) img.style.transform = 'scale(' + this.figZoom + ')';
    }

    zoomFigure(delta) { this.setFigureZoom(this.figZoom + delta); }

    openFigureLarge() {
      const parts = this.app.imageService.currentParts || [];
      const caption = this.app.imageService.currentCaption || '';
      if (!parts.length) { PR.toast('请先点击图片热区', 'warn'); return; }
      const lightbox = this.app.ui.imageLightbox;
      if (!lightbox) { PR.toast('大图查看组件未加载', 'error'); return; }
      lightbox.open(parts, caption, {
        title: parts.length > 1 ? '图片放大查看 · 跨页图' : '图片放大查看 · 第 ' + parts[0].page + ' 页'
      });
    }

    toggleAccordion(head) {
      const kind = head.dataset.accToggle;
      const id = head.dataset.accId;
      const set = kind === 'ann' ? this.openAnn : this.openBm;
      const item = head.closest('.note-acc-item');
      const body = item && item.querySelector('.note-acc-body');
      if (!item || !body) return;
      const willOpen = !set.has(id);
      if (willOpen) set.add(id);
      else set.delete(id);
      this.setAccordionState(item, head, body, willOpen);
    }

    setAccordionState(item, head, body, open) {
      clearTimeout(body._accTimer);
      head.setAttribute('aria-expanded', String(open));
      item.classList.toggle('open', open);
      if (open) {
        body.style.maxHeight = body.scrollHeight + 'px';
        body._accTimer = setTimeout(() => {
          if (item.classList.contains('open')) body.style.maxHeight = 'none';
        }, 240);
      } else {
        if (!body.style.maxHeight || body.style.maxHeight === 'none') body.style.maxHeight = body.scrollHeight + 'px';
        // 强制回流后再归零，确保 max-height 过渡从当前高度开始。
        void body.offsetHeight;
        body.style.maxHeight = '0px';
      }
    }

    renderAnnotations() {
      const filter = PR.$('#annPaperFilter');
      const allPapers = this.app.library.papers;
      const paperIds = new Set(allPapers.map((p) => p.id));
      const withNotes = new Set();
      for (const paper of allPapers) {
        if (PR.Store.annotations(paper.id).length || PR.Store.bookmarks(paper.id).length) withNotes.add(paper.id);
      }
      if (PR.state.currentId) withNotes.add(PR.state.currentId);
      const selected = filter.value;
      const keep = selected && (selected === 'current' || withNotes.has(selected) || paperIds.has(selected)) ? selected : 'current';
      filter.innerHTML = '<option value="current">当前论文' + (PR.state.currentId ? '' : '（未打开）') + '</option>'
        + allPapers.filter((p) => withNotes.has(p.id)).map((p) => '<option value="' + p.id + '"' + (p.id === keep ? ' selected' : '') + '>' + PR.esc((p.title || '无标题').slice(0, 26)) + '</option>').join('');
      if (!filter.value) filter.value = keep;
      const paperId = filter.value === 'current' ? PR.state.currentId : filter.value;
      const annotations = PR.Store.annotations(paperId);
      const color = PR.$('#annColorFilter').value;
      const tags = [...new Set(annotations.flatMap((a) => a.tags || []))];
      const tagSelect = PR.$('#annTagFilter');
      const prevTag = tagSelect.value;
      tagSelect.innerHTML = '<option value="">全部标签</option>' + tags.map((t) => '<option value="' + PR.esc(t) + '"' + (t === prevTag ? ' selected' : '') + '>' + PR.esc(t) + '</option>').join('');
      const tag = tagSelect.value;
      const list = annotations.filter((a) => (!color || a.color === color) && (!tag || (a.tags || []).includes(tag)));
      PR.$('#annEmpty').style.display = list.length ? 'none' : 'block';
      const paperTitle = paperId !== PR.state.currentId && this.app.library.paper(paperId) ? this.app.library.paper(paperId).title : '';
      PR.$('#annList').innerHTML = list.map((a) => {
        const open = this.openAnn.has(a.id);
        return '<div class="ann-item note-acc-item' + (open ? ' open' : '') + '" data-ann="' + a.id + '" style="border-left-color:var(--' + (a.color || 'hl-1') + ')">'
          + '<button type="button" class="note-acc-head" data-acc-toggle="ann" data-acc-id="' + a.id + '" aria-expanded="' + String(open) + '">'
          + '<span class="note-acc-main"><span class="note-acc-quote">“' + PR.esc(a.text.slice(0, 96)) + (a.text.length > 96 ? '…' : '') + '”</span>'
          + '<span class="note-acc-sub">第 ' + a.startPage + (a.endPage !== a.startPage ? '–' + a.endPage : '') + ' 页 · ' + PR.fmtTime(a.createdAt) + (a.tags && a.tags.length ? ' · ' + a.tags.length + ' 标签' : '') + '</span></span>'
          + '<span class="note-acc-chevron" aria-hidden="true">▾</span></button>'
          + '<div class="note-acc-body" data-acc-body="' + a.id + '" style="max-height:' + (open ? 'none' : '0') + '">'
          + (paperTitle ? '<div class="muted" style="margin-bottom:3px">' + PR.esc(paperTitle) + '</div>' : '')
          + (a.note ? '<div class="ann-note">📝 ' + PR.esc(a.note) + '</div>' : '<div class="muted" style="margin-bottom:4px">未填写笔记</div>')
          + '<div class="ann-meta">' + (a.tags || []).map((t) => '<span class="tag-chip">' + PR.esc(t) + '</span>').join('') + '</div>'
          + '<div class="ann-actions"><button class="btn btn-sm" data-loc-ann="' + a.id + '">定位</button><button class="btn btn-sm" data-recolor="' + a.id + '">换色</button><button class="btn btn-sm" data-del-ann="' + a.id + '">删除</button></div>'
          + '</div></div>';
      }).join('');
      PR.$('#annCount').textContent = annotations.length + ' 条';
      this._activeAnnotationPaper = paperId;
      this.updateCounts();
    }

    renderBookmarks() {
      const filter = PR.$('#annPaperFilter');
      const paperId = filter && filter.value && filter.value !== 'current' ? filter.value : PR.state.currentId;
      const bookmarks = PR.Store.bookmarks(paperId);
      const paperTitle = paperId !== PR.state.currentId && this.app.library.paper(paperId) ? this.app.library.paper(paperId).title : '';
      PR.$('#bmEmpty').style.display = bookmarks.length ? 'none' : 'block';
      PR.$('#bmList').innerHTML = bookmarks.map((b) => {
        const open = this.openBm.has(b.id);
        return '<div class="bm-item note-acc-item' + (open ? ' open' : '') + '" data-bm="' + b.id + '" style="border-left-color:var(--' + (b.color || 'hl-1') + ')">'
          + '<button type="button" class="note-acc-head" data-acc-toggle="bm" data-acc-id="' + b.id + '" aria-expanded="' + String(open) + '">'
          + '<span class="note-acc-main"><span class="note-acc-quote">🔖 <b>' + PR.esc(b.tag) + '</b> · “' + PR.esc(b.text.slice(0, 70)) + (b.text.length > 70 ? '…' : '') + '”</span>'
          + '<span class="note-acc-sub">第 ' + b.startPage + ' 页 · ' + PR.fmtTime(b.createdAt) + '</span></span>'
          + '<span class="note-acc-chevron" aria-hidden="true">▾</span></button>'
          + '<div class="note-acc-body" data-acc-body="' + b.id + '" style="max-height:' + (open ? 'none' : '0') + '">'
          + (paperTitle ? '<div class="muted" style="margin-bottom:3px">' + PR.esc(paperTitle) + '</div>' : '')
          + '<div class="ann-meta">tag 书签 · 第 ' + b.startPage + ' 页 · ' + PR.fmtTime(b.createdAt) + '</div>'
          + '<div class="ann-actions"><button class="btn btn-sm" data-loc-bm="' + b.id + '">定位</button><button class="btn btn-sm" data-del-bm="' + b.id + '">删除</button></div>'
          + '</div></div>';
      }).join('');
      PR.$('#bmCount').textContent = bookmarks.length + ' 条';
      this.updateCounts();
    }

    async locateBlock(blockId) {
      const block = PR.state.content && PR.state.content.doc.blocks.find((b) => b.id === blockId);
      if (!block) return;
      await this.app.viewer.goToRegion(block.page, block.bbox);
      this.app.ui.closeDrawers();
    }

    async locateMark(kind, id) {
      const paperId = kind === 'annotation' ? this._activeAnnotationPaper : (PR.$('#annPaperFilter').value !== 'current' ? PR.$('#annPaperFilter').value : PR.state.currentId);
      let mark;
      if (paperId === PR.state.currentId) {
        mark = (kind === 'annotation' ? PR.Store.annotations(paperId) : PR.Store.bookmarks(paperId)).find((m) => m.id === id);
      } else {
        mark = (kind === 'annotation' ? PR.Store.annotations(paperId) : PR.Store.bookmarks(paperId)).find((m) => m.id === id);
        if (mark) await this.app.openPaper(paperId);
      }
      if (!mark) { PR.toast('未找到该条目（可能已删除）', 'warn'); return; }
      // 定位前切换回该论文的笔记
      this.app.ui.sidebar.switchRightTab('notes');
      await this.app.selection.jumpToMark(mark);
      this.app.ui.closeDrawers();
    }

    recolor(id) {
      const list = PR.Store.annotations(this._activeAnnotationPaper || PR.state.currentId);
      const mark = list.find((a) => a.id === id);
      if (!mark) return;
      const colors = PR.HL_COLORS;
      mark.color = colors[(colors.indexOf(mark.color) + 1) % colors.length];
      PR.Store.saveAnnotations(mark.paperId, list);
      this.app.selection.renderAllHighlights();
      this.renderAnnotations();
    }

    deleteMark(kind, id) {
      const paperId = kind === 'annotation' ? (this._activeAnnotationPaper || PR.state.currentId) : (PR.$('#annPaperFilter').value !== 'current' ? PR.$('#annPaperFilter').value : PR.state.currentId);
      const store = kind === 'annotation' ? PR.Store.annotations(paperId) : PR.Store.bookmarks(paperId);
      const removed = store.find((m) => m.id === id);
      const next = store.filter((m) => m.id !== id);
      if (kind === 'annotation') { PR.Store.saveAnnotations(paperId, next); this.openAnn.delete(id); }
      else { PR.Store.saveBookmarks(paperId, next); this.openBm.delete(id); }
      this.app.selection.renderAllHighlights();
      this.renderAnnotations();
      this.renderBookmarks();
      PR.toastUndo(kind === 'annotation' ? '已删除批注' : '已删除书签', () => {
        const restored = kind === 'annotation' ? PR.Store.annotations(paperId) : PR.Store.bookmarks(paperId);
        restored.unshift(removed);
        if (kind === 'annotation') PR.Store.saveAnnotations(paperId, restored);
        else PR.Store.saveBookmarks(paperId, restored);
        this.app.selection.renderAllHighlights();
        this.renderAnnotations();
        this.renderBookmarks();
      });
    }
  }

  PR.UI.NotesPanel = NotesPanel;
})();
