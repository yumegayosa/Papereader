/* ============================================================
 * Papereader · ui/qa-panel.js
 * 基于当前论文的问答（默认 Mock）。回答必须带「AI 生成」标识，
 * 段落/页码锚点可点击回跳原文。
 * ============================================================ */
(function () {
  'use strict';

  PR.UI = PR.UI || {};

  class QaPanel {
    constructor(app) {
      this.app = app;
      this.bind();
    }

    bind() {
      PR.$('#qaSendBtn').addEventListener('click', () => this.send());
      PR.$('#qaInput').addEventListener('keydown', (event) => {
        if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); this.send(); }
      });
      PR.$('#qaChips').addEventListener('click', (event) => {
        const btn = event.target.closest('[data-q]');
        if (btn) { PR.$('#qaInput').value = btn.dataset.q; this.send(); }
      });
      PR.$('#qaClearBtn').addEventListener('click', () => {
        if (!PR.state.currentId) return;
        PR.Store.saveQa(PR.state.currentId, []);
        this.render();
        PR.toast('已清空当前论文的问答', 'info');
      });
      PR.$('#qaList').addEventListener('click', (event) => {
        const aiRef = event.target.closest('[data-ai-ref]');
        if (aiRef) {
          this.app.citations.jumpToAiReference(aiRef.dataset.aiRef);
          this.app.ui.closeDrawers();
          return;
        }
        const anchor = event.target.closest('.qa-anchor');
        if (!anchor) return;
        const block = PR.state.content && PR.state.content.doc.blocks.find((b) => b.id === anchor.dataset.qaPid);
        if (block) this.app.viewer.goToRegion(block.page, block.bbox);
        else if (anchor.dataset.qaPage) this.app.viewer.scrollToPage(+anchor.dataset.qaPage);
        this.app.ui.closeDrawers();
      });
      PR.bus.on(PR.EVT.DOCUMENT_CHANGED, () => this.render());
    }

    render() {
      if (!PR.state.currentId) {
        PR.$('#qaList').innerHTML = '';
        PR.$('#qaEmpty').style.display = 'block';
        return;
      }
      const list = PR.Store.qa(PR.state.currentId);
      PR.$('#qaEmpty').style.display = list.length ? 'none' : 'block';
      const listEl = PR.$('#qaList');
      listEl.innerHTML = list.map((message, index) => {
        if (message.role === 'q') {
          return '<div class="qa-msg"><div class="qa-q">' + PR.esc(message.text) + '</div></div>';
        }
        if (message.pending) {
          return '<div class="qa-msg"><div class="qa-a pending"><span class="spin"></span> '
            + PR.esc(message.text).replace(/\n/g, '<br>') + '</div></div>';
        }
        return '<div class="qa-msg"><div class="qa-a"><span class="badge badge-ai">' + PR.AI_BADGE + '</span>'
          + (message.engine ? '<span class="muted" style="margin-left:6px">' + PR.esc(message.engine) + '</span>' : '')
          + '<div class="qa-md" data-qa-render="' + index + '"></div></div></div>';
      }).join('');
      list.forEach((message, index) => {
        if (message.role !== 'a') return;
        const target = listEl.querySelector('[data-qa-render="' + index + '"]');
        if (!target) return;
        this.app.ai.renderMarkdownInto(target, message.text);
        this.decorateReferences(target);
      });
      listEl.scrollTop = listEl.scrollHeight;
    }

    decorateReferences(root) {
      if (!root) return;
      const re = /(\[(?:Block|Line)[\s_-]?\d+\])|(〔段落\s+[\w.-]+\s*·\s*第\s*\d+\s*页〕)/g;
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      const nodes = [];
      let node;
      while ((node = walker.nextNode())) {
        if (node.parentElement && node.parentElement.closest('pre, code, a, button, .katex')) continue;
        if (re.test(node.nodeValue || '')) nodes.push(node);
        re.lastIndex = 0;
      }
      for (const textNode of nodes) {
        const text = textNode.nodeValue;
        const frag = document.createDocumentFragment();
        let cursor = 0;
        let match;
        re.lastIndex = 0;
        while ((match = re.exec(text))) {
          if (match.index > cursor) frag.appendChild(document.createTextNode(text.slice(cursor, match.index)));
          if (match[1]) {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'ai-cite-ref';
            btn.dataset.aiRef = match[1].replace(/^\[|\]$/g, '');
            btn.textContent = match[1];
            btn.title = '定位到 AI 引用的原文 Block';
            frag.appendChild(btn);
          } else {
            const pm = match[0].match(/〔段落\s+([\w.-]+)\s*·\s*第\s*(\d+)\s*页〕/);
            const span = document.createElement('span');
            span.className = 'qa-anchor';
            span.dataset.qaPid = pm ? pm[1] : '';
            span.dataset.qaPage = pm ? pm[2] : '';
            span.textContent = match[0];
            frag.appendChild(span);
          }
          cursor = match.index + match[0].length;
        }
        if (cursor < text.length) frag.appendChild(document.createTextNode(text.slice(cursor)));
        textNode.parentNode.replaceChild(frag, textNode);
      }
    }

    async send() {
      const input = PR.$('#qaInput');
      const question = input.value.trim();
      if (!question) return;
      if (!PR.state.currentId || !PR.state.content) { PR.toast('请先打开文献', 'warn'); return; }
      const list = PR.Store.qa(PR.state.currentId);
      list.push({ role: 'q', text: question, at: Date.now() });
      const pending = { role: 'a', text: '读取选区 / 当前页上下文并生成回答…', at: Date.now(), pending: true };
      list.push(pending);
      PR.Store.saveQa(PR.state.currentId, list);
      this.render();
      input.value = '';
      let lastRender = 0;
      const result = await this.app.ai.answerStream(question, PR.state.content, (delta, full) => {
        // 流式阶段不展示未闭合的 Markdown/表格/公式标记，完成后再整体渲染。
        pending.text = '正在生成回答…（已接收 ' + String(full || '').length + ' 字符）';
        const now = Date.now();
        if (now - lastRender > 80) {
          lastRender = now;
          this.render();
        }
      });
      pending.pending = false;
      pending.text = result.text;
      pending.engine = result.engine + (result.mock ? '（Mock）' : '') + (result.scope ? ' · ' + result.scope : '');
      pending.at = Date.now();
      PR.Store.saveQa(PR.state.currentId, list);
      this.render();
    }
  }

  PR.UI.QaPanel = QaPanel;
})();
