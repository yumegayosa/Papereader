/* ============================================================
 * Papereader · ui/accordion.js
 * 侧栏通用手风琴：任何 [data-acc-block] 都可以作为功能区块。
 * - 头部 [data-acc-head] 点击展开/折叠，body [data-acc-body] 用 max-height 过渡
 * - 状态存 localStorage，刷新/切换文献后保持
 * - 只改侧栏自身 scrollHeight，不改变三栏网格宽度，不触发 PDFViewer resize
 * ============================================================ */
(function () {
  'use strict';

  PR.UI = PR.UI || {};

  class Accordion {
    constructor(app, root) {
      this.app = app;
      this.root = root || document;
      this.state = PR.LS.get('accordionState', {}) || {};
      this.bind();
      this.init();
    }

    key(block) { return block.dataset.accBlock || ''; }

    bind() {
      this.root.addEventListener('click', (event) => {
        const head = event.target.closest('[data-acc-head]');
        if (!head || !this.root.contains(head)) return;
        const block = head.closest('[data-acc-block]');
        if (!block) return;
        event.preventDefault();
        this.toggle(block);
      });
    }

    init() {
      this.root.querySelectorAll('[data-acc-block]').forEach((block) => {
        const key = this.key(block);
        if (!key) return;
        const stored = this.state[key];
        const open = stored == null ? block.dataset.accDefault !== 'closed' : !!stored;
        this.apply(block, open, false);
      });
    }

    toggle(block) {
      const key = this.key(block);
      const open = !block.classList.contains('open');
      this.state[key] = open;
      PR.LS.set('accordionState', this.state);
      this.apply(block, open, true);
    }

    apply(block, open, animate) {
      const body = block.querySelector('[data-acc-body]');
      const head = block.querySelector('[data-acc-head]');
      if (!body) return;
      clearTimeout(body._accTimer);
      block.classList.toggle('open', open);
      if (head) head.setAttribute('aria-expanded', String(open));
      if (!animate) {
        body.style.maxHeight = open ? 'none' : '0px';
        return;
      }
      if (open) {
        body.style.maxHeight = body.scrollHeight + 'px';
        body._accTimer = setTimeout(() => {
          if (block.classList.contains('open')) body.style.maxHeight = 'none';
        }, 240);
      } else {
        if (!body.style.maxHeight || body.style.maxHeight === 'none') body.style.maxHeight = body.scrollHeight + 'px';
        void body.offsetHeight;
        body.style.maxHeight = '0px';
      }
    }

    refreshAll() {
      this.root.querySelectorAll('[data-acc-block]').forEach((block) => {
        const body = block.querySelector('[data-acc-body]');
        if (!body) return;
        clearTimeout(body._accTimer);
        body.style.maxHeight = block.classList.contains('open') ? 'none' : '0px';
      });
    }
  }

  PR.UI.Accordion = Accordion;
})();
