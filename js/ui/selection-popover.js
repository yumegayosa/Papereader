/* ============================================================
 * Papereader · ui/selection-popover.js
 * 统一操作框：翻译 / 词库 / 批注颜色 / tag 书签。
 * 只消费 SelectionService 的选区事件，不自行计算坐标。
 * ============================================================ */
(function () {
  'use strict';

  PR.UI = PR.UI || {};

  class SelectionPopover {
    constructor(app) {
      this.app = app;
      this.translationSelection = null;
      this.lastTranslation = null;
      this.bind();
      PR.bus.on(PR.EVT.SELECTION, (selection) => {
        if (selection) this.show(selection);
        else this.hide();
      });
    }

    bind() {
      const pop = PR.$('#selPopover');
      PR.$$('.sp-color').forEach((btn) => {
        btn.addEventListener('click', () => {
          PR.state.highlightColor = btn.dataset.color;
          PR.$$('.sp-color').forEach((b) => b.setAttribute('aria-pressed', String(b === btn)));
        });
      });
      PR.$('#spTranslateBtn').addEventListener('click', () => this.lookupDictionary());
      PR.$('#spAiTranslateBtn').addEventListener('click', () => {
        const selection = PR.state.selection;
        if (!selection) { PR.toast('请先选中文本', 'warn'); return; }
        this.hide();
        this.app.ui.aiTranslation.open(selection);
      });
      PR.$('#spVocabBtn').addEventListener('click', () => this.addVocabulary());
      PR.$('#spCiteBtn').addEventListener('click', () => {
        this.app.citations.lookupSelectionCitation(PR.state.selection);
        this.hide();
      });
      PR.$('#spAnnotateBtn').addEventListener('click', () => {
        PR.$('#spNoteArea').classList.toggle('open');
        PR.$('#spBmArea').classList.remove('open');
      });
      PR.$('#spBookmarkBtn').addEventListener('click', () => {
        PR.$('#spBmArea').classList.toggle('open');
        PR.$('#spNoteArea').classList.remove('open');
      });
      PR.$('#spSaveNoteBtn').addEventListener('click', () => this.saveNote());
      PR.$('#spSaveBmBtn').addEventListener('click', () => this.saveBookmark());
      PR.$('#trCopyBtn').addEventListener('click', () => {
        if (this.lastTranslation) PR.copyText(this.lastTranslation.text);
      });
      PR.$('#trVocabBtn').addEventListener('click', () => {
        if (!this.translationSelection || !this.lastTranslation) return;
        const selection = this.translationSelection;
        this.app.ui.vocabPanel.addEntry(
          selection.text,
          this.lastTranslation.text,
          this.contextOf(selection),
          selection.anchor,
          { parts: selection.parts, startPage: selection.startPage, endPage: selection.endPage, groupId: selection.groupId }
        );
        this.app.ui.dialogs.close();
        this.hide();
      });
      document.addEventListener('pointerdown', (event) => {
        if (pop.style.display !== 'block') return;
        if (event.target.closest('#selPopover')) return;
        if (event.target.closest('.textLayer')) return;
        this.hide();
      });
      document.addEventListener('keydown', (event) => {
        if (event.key === 'Escape') this.hide();
      });
    }

    show(selection) {
      const pop = PR.$('#selPopover');
      pop.style.display = 'block';
      PR.$('#spNoteArea').classList.remove('open');
      PR.$('#spBmArea').classList.remove('open');
      PR.$('#spNoteText').value = '';
      PR.$('#spNoteTags').value = '';
      PR.$('#spBmTag').value = '';
      const rect = selection.lastRect || { left: window.innerWidth / 2, top: window.innerHeight / 2, width: 0, height: 0, bottom: window.innerHeight / 2 };
      const width = 250;
      const height = Math.max(78, pop.offsetHeight || 96);
      const left = PR.clamp(rect.left + rect.width / 2 - width / 2, 8, window.innerWidth - width - 8);
      let top = rect.top + rect.height + 8;
      if (top + height > window.innerHeight - 8) top = rect.top - height - 8;
      pop.style.left = left + 'px';
      pop.style.top = Math.max(8, top) + 'px';
    }

    hide() {
      const pop = PR.$('#selPopover');
      if (pop) pop.style.display = 'none';
    }

    contextOf(selection) {
      if (!selection) return '';
      const block = PR.state.content && PR.state.content.doc.blocks.find((b) => b.id === (selection.anchor && selection.anchor.paragraphId));
      return block ? block.text : selection.text;
    }

    async lookupDictionary() {
      const selection = PR.state.selection;
      if (!selection) { PR.toast('请先选中文本', 'warn'); return; }
      this.translationSelection = selection;
      this.lastTranslation = null;
      PR.$('#trTitleText').textContent = '词典查询';
      PR.$('#trOriginal').textContent = selection.text;
      PR.$('#trContext').textContent = '静态公共词典 · 不分析上下文';
      PR.$('#trResult').innerHTML = '<span class="spin"></span> 查询静态词典…';
      this.hide();
      this.app.ui.dialogs.open('modalTranslation');
      const result = await this.app.dictionary.lookup(selection.text);
      this.lastTranslation = { text: result.text, engine: result.engine, mock: false };
      PR.$('#trResult').textContent = result.text;
      PR.$('#trContext').textContent = (result.entry && result.entry.source ? result.entry.source : '词典')
        + ' · ' + result.engine + (result.word ? ' · ' + result.word : '');
    }

    async addVocabulary() {
      const selection = PR.state.selection;
      if (!selection) { PR.toast('请先选中文本', 'warn'); return; }
      PR.toast('正在生成词条译文（Mock）…', 'info', 1600);
      const result = await this.app.ai.translate(selection.text, this.contextOf(selection), null);
      this.app.ui.vocabPanel.addEntry(selection.text, result.text, this.contextOf(selection), selection.anchor, {
        parts: selection.parts,
        startPage: selection.startPage,
        endPage: selection.endPage,
        groupId: selection.groupId
      });
      this.hide();
    }

    saveNote() {
      const selection = PR.state.selection;
      if (!selection) { PR.toast('选区已失效，请重新选择', 'warn'); return; }
      const note = PR.$('#spNoteText').value.trim();
      const tags = PR.$('#spNoteTags').value.trim();
      const annotation = this.app.selection.saveAnnotation(note, tags, PR.state.highlightColor);
      if (annotation) {
        this.hide();
        PR.toast('批注已保存并高亮（跨页共享 groupId，PDF 坐标锚定）', 'success');
      }
    }

    saveBookmark() {
      const selection = PR.state.selection;
      if (!selection) { PR.toast('选区已失效，请重新选择', 'warn'); return; }
      const tag = PR.$('#spBmTag').value.trim() || '书签';
      const bookmark = this.app.selection.saveBookmark(tag, PR.state.highlightColor);
      if (bookmark) {
        this.hide();
        PR.$('#spBmTag').value = '';
        PR.toast('tag 书签「' + tag + '」已保存', 'success');
      }
    }
  }

  PR.UI.SelectionPopover = SelectionPopover;
})();
