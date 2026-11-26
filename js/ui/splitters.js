/* ============================================================
 * Papereader · ui/splitters.js
 * 三栏自由拖拽宽度：
 * - 拖动 #splitLeft / #splitRight，更新 #layout 的 --left-w / --right-w
 * - 键盘 ←/→ 调整；双击重置
 * - 宽度保存到 localStorage；桌面端生效，移动端自动隐藏
 * - 中心阅读区尺寸变化由 PDFViewer 的 ResizeObserver 触发 viewport 重算
 * ============================================================ */
(function () {
  'use strict';

  PR.UI = PR.UI || {};

  const MIN_LEFT = 190;
  const MIN_RIGHT = 240;
  const MIN_CENTER = 320;
  const DEFAULT_LEFT = 280;
  const DEFAULT_RIGHT = 340;
  const SPLITTER_TOTAL = 14;

  class Splitters {
    constructor(app) {
      this.app = app;
      this.layout = PR.$('#layout');
      this.left = PR.$('#splitLeft');
      this.right = PR.$('#splitRight');
      this.state = null;
      this.load();
      this.bind();
    }

    load() {
      const saved = PR.LS.get('layoutWidths', {});
      this.widths = {
        left: Number(saved.left) || DEFAULT_LEFT,
        right: Number(saved.right) || DEFAULT_RIGHT
      };
      this.apply(false);
    }

    save() {
      PR.LS.set('layoutWidths', this.widths);
    }

    apply(notify) {
      this.widths.left = PR.clamp(this.widths.left, MIN_LEFT, 480);
      this.widths.right = PR.clamp(this.widths.right, MIN_RIGHT, 520);
      if (this.layout) {
        this.layout.style.setProperty('--left-w', Math.round(this.widths.left) + 'px');
        this.layout.style.setProperty('--right-w', Math.round(this.widths.right) + 'px');
      }
      this.updateAria();
      if (notify && this.app && this.app.viewer) {
        // 触发 PDFViewer 的容器 resize 处理；由 ResizeObserver/虚宽模式决定是否重算 viewport
        this.app.viewer.notifyContainerResize();
      }
    }

    updateAria() {
      if (this.left) this.left.setAttribute('aria-valuenow', String(Math.round(this.widths.left)));
      if (this.right) this.right.setAttribute('aria-valuenow', String(Math.round(this.widths.right)));
    }

    bind() {
      if (this.left) this.bindOne(this.left, 'left');
      if (this.right) this.bindOne(this.right, 'right');
      window.addEventListener('resize', PR.debounce(() => this.apply(true), 180));
    }

    bindOne(el, side) {
      el.addEventListener('pointerdown', (event) => this.start(event, side, el));
      el.addEventListener('pointermove', (event) => this.move(event));
      el.addEventListener('pointerup', (event) => this.end(event));
      el.addEventListener('pointercancel', (event) => this.end(event));
      el.addEventListener('dblclick', () => this.reset());
      el.addEventListener('keydown', (event) => {
        if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
        event.preventDefault();
        const delta = event.key === 'ArrowLeft' ? -16 : 16;
        if (side === 'left') this.widths.left += delta;
        else this.widths.right -= delta;
        this.limitWidths();
        this.apply(true);
        this.save();
      });
    }

    start(event, side, el) {
      if (event.button !== 0) return;
      const layoutRect = this.layout.getBoundingClientRect();
      const leftRect = PR.$('#leftSidebar').getBoundingClientRect();
      const rightRect = PR.$('#rightSidebar').getBoundingClientRect();
      this.state = {
        side,
        pointerId: event.pointerId,
        startX: event.clientX,
        left: this.widths.left,
        right: this.widths.right,
        layoutWidth: layoutRect.width,
        leftActual: leftRect.width,
        rightActual: rightRect.width,
        el
      };
      el.classList.add('dragging');
      document.body.classList.add('splitter-dragging');
      try { el.setPointerCapture(event.pointerId); } catch (_) {}
      event.preventDefault();
    }

    move(event) {
      const state = this.state;
      if (!state || event.pointerId !== state.pointerId) return;
      const dx = event.clientX - state.startX;
      if (state.side === 'left') this.widths.left = state.left + dx;
      else this.widths.right = state.right - dx;
      this.limitWidths(state);
      this.apply(false);
    }

    end(event) {
      const state = this.state;
      if (!state) return;
      this.state = null;
      state.el.classList.remove('dragging');
      document.body.classList.remove('splitter-dragging');
      try { state.el.releasePointerCapture(event.pointerId); } catch (_) {}
      this.apply(true);
      this.save();
    }

    limitWidths(state) {
      const s = state || this.state;
      const total = (s && s.layoutWidth) || this.layout.clientWidth || window.innerWidth;
      const maxLeft = Math.max(MIN_LEFT, total - this.widths.right - MIN_CENTER - SPLITTER_TOTAL);
      const maxRight = Math.max(MIN_RIGHT, total - this.widths.left - MIN_CENTER - SPLITTER_TOTAL);
      this.widths.left = PR.clamp(this.widths.left, MIN_LEFT, Math.min(480, maxLeft));
      this.widths.right = PR.clamp(this.widths.right, MIN_RIGHT, Math.min(520, maxRight));
    }

    reset() {
      this.widths = { left: DEFAULT_LEFT, right: DEFAULT_RIGHT };
      this.apply(true);
      this.save();
      PR.toast && PR.toast('已恢复默认栏宽', 'info', 1600);
    }
  }

  PR.UI.Splitters = Splitters;
})();
