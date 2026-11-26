/* ============================================================
 * Papereader · ui/questions-panel.js
 * 论文十问：可勾选、填写、编辑模板、增删、本地保存、导出 Markdown。
 * ============================================================ */
(function () {
  'use strict';

  PR.UI = PR.UI || {};

  const DEFAULT_TENQ = [
    { q: '研究问题：论文试图解决什么问题？', key: 'q1' },
    { q: '背景动机：为什么这个问题重要？现有缺口是什么？', key: 'q2' },
    { q: '科学假设：作者的核心假设/主张是什么？', key: 'q3' },
    { q: '相关工作差异：与已有方法相比有何不同？', key: 'q4' },
    { q: '方法创新：方法/模型的关键创新点是什么？', key: 'q5' },
    { q: '实验设计：实验如何验证假设？设置是否合理？', key: 'q6' },
    { q: '数据集与开源：用了哪些数据/代码？是否可复现？', key: 'q7' },
    { q: '结果是否支持假设：结果是否真正支撑主张？', key: 'q8' },
    { q: '主要贡献：论文最重要的贡献是什么？', key: 'q9' },
    { q: '局限与下一步：有哪些局限？未来可做什么？', key: 'q10' }
  ];

  class QuestionsPanel {
    constructor(app) {
      this.app = app;
      this.editing = false;
      this.saveTimer = null;
      this.bind();
      this.render();
    }

    template() {
      const saved = PR.Store.tenqTemplate();
      return saved && saved.length ? saved : DEFAULT_TENQ.map((q) => Object.assign({}, q));
    }

    answers() {
      return PR.state.currentId ? PR.Store.tenqAnswers(PR.state.currentId) : {};
    }

    bind() {
      PR.$('#tenqList').addEventListener('click', (event) => {
        // 复选框与文本域使用 change/input，这里只用于编辑态问题文本
      });
      PR.$('#tenqList').addEventListener('input', (event) => {
        if (event.target.matches('[data-tenq-text], [data-tenq-done], [data-tenq-edit]')) {
          clearTimeout(this.saveTimer);
          this.saveTimer = setTimeout(() => this.save(false), 500);
        }
      });
      PR.$('#tenqSaveBtn').addEventListener('click', () => this.save(true));
      PR.$('#tenqEditBtn').addEventListener('click', () => {
        if (this.editing) this.finishEditing();
        else { this.editing = true; this.render(); }
      });
      PR.$('#tenqAddBtn').addEventListener('click', () => {
        const tpl = this.template();
        this.editing = true;
        tpl.push({ q: '新问题：', key: 'custom-' + Date.now().toString(36) });
        PR.Store.saveTenqTemplate(tpl);
        this.render();
      });
      PR.$('#tenqResetBtn').addEventListener('click', () => {
        this.app.ui.dialogs.confirm('重置论文十问模板为默认 10 个问题？已填写的回答会保留在本地，但问题 key 不匹配的可能不再显示。', () => {
          PR.Store.saveTenqTemplate(DEFAULT_TENQ.map((q) => Object.assign({}, q)));
          this.editing = false;
          this.render();
          PR.toast('模板已重置', 'success');
        });
      });
      PR.$('#tenqExportBtn').addEventListener('click', () => this.exportMarkdown());
      PR.bus.on(PR.EVT.DOCUMENT_CHANGED, () => this.render());
    }

    finishEditing() {
      const tpl = this.template();
      for (const item of tpl) {
        const input = PR.$('[data-tenq-edit="' + item.key + '"]');
        if (input) item.q = input.value.trim() || item.q;
      }
      PR.Store.saveTenqTemplate(tpl);
      this.editing = false;
      this.save(false);
      this.render();
      PR.toast('问题模板已保存', 'success');
    }

    collect() {
      const tpl = this.template();
      const map = {};
      for (const item of tpl) {
        const doneEl = PR.$('[data-tenq-done="' + item.key + '"]');
        const textEl = PR.$('[data-tenq-text="' + item.key + '"]');
        map[item.key] = {
          done: doneEl ? doneEl.checked : false,
          text: textEl ? textEl.value : ''
        };
      }
      return map;
    }

    save(showToast) {
      if (!PR.state.currentId) {
        if (showToast) PR.toast('请先打开文献；回答按论文分别保存', 'warn');
        return;
      }
      const tpl = this.template();
      if (this.editing) {
        for (const item of tpl) {
          const input = PR.$('[data-tenq-edit="' + item.key + '"]');
          if (input) item.q = input.value.trim() || item.q;
        }
        PR.Store.saveTenqTemplate(tpl);
      }
      PR.Store.saveTenqAnswers(PR.state.currentId, this.collect());
      const el = PR.$('#tenqSavedAt');
      if (el) el.textContent = '已保存 · ' + new Date().toLocaleTimeString('zh-CN', { hour12: false });
      if (showToast) PR.toast('论文十问已保存到本机', 'success');
    }

    render() {
      const tpl = this.template();
      const answers = this.answers();
      const hasDoc = !!PR.state.currentId;
      PR.$('#tenqList').innerHTML = tpl.map((item, index) => {
        const answer = answers[item.key] || { done: false, text: '' };
        return '<div class="tenq-item"><div class="tenq-q"><input type="checkbox" data-tenq-done="' + item.key + '"' + (answer.done ? ' checked' : '') + ' aria-label="完成思考：' + PR.esc(item.q) + '">'
          + '<span>' + (this.editing
            ? '<input type="text" data-tenq-edit="' + item.key + '" value="' + PR.esc(item.q) + '" aria-label="编辑问题 ' + (index + 1) + '">'
            : PR.esc(item.q)) + '</span></div>'
          + '<textarea data-tenq-text="' + item.key + '" rows="2" placeholder="写下你的回答…"' + (hasDoc ? '' : ' disabled') + '>' + PR.esc(answer.text) + '</textarea></div>';
      }).join('');
      PR.$('#tenqEditBtn').textContent = this.editing ? '完成编辑' : '编辑模板';
      PR.$('#tenqSavedAt').textContent = hasDoc ? '回答自动保存到本机' : '打开文献后可填写并保存';
    }

    exportMarkdown() {
      const paper = this.app.library.paper(PR.state.currentId);
      if (!paper) { PR.toast('请先打开文献', 'warn'); return; }
      const tpl = this.template();
      const answers = this.answers();
      let md = '# 论文十问 · ' + paper.title + '\n\n';
      md += '> 导出时间：' + new Date().toLocaleString('zh-CN') + ' · 工具：Papereader 原型\n\n';
      tpl.forEach((item, index) => {
        const answer = answers[item.key] || {};
        md += '## ' + (index + 1) + '. ' + item.q + '\n\n';
        md += (answer.done ? '- [x] 已完成思考\n\n' : '- [ ] 未完成思考\n\n');
        md += (answer.text ? answer.text + '\n\n' : '（未填写）\n\n');
      });
      const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = '论文十问-' + String(paper.title || 'export').slice(0, 24) + '.md';
      a.click();
      URL.revokeObjectURL(url);
      PR.toast('已导出论文十问（Markdown）', 'success');
    }
  }

  PR.UI.QuestionsPanel = QuestionsPanel;
})();
