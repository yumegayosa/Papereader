/* ============================================================
 * Papereader · ui/draggable-widget.js
 * 统一的可拖拽悬浮窗组件。
 * - absolute 定位 + left/top 动态计算
 * - 标题栏拖拽；点击窗口自动置顶；关闭按钮
 * - 位置按 widget id 持久化到 localStorage
 * - 可用于已有 DOM（译文对照）或动态创建（图片 Lightbox）
 * ============================================================ */
(function () {
  'use strict';

  PR.UI = PR.UI || {};
  let zCounter = 10;

  class DraggableWidget {
    constructor(options) {
      const opts = options || {};
      this.options = opts;
      this.id = opts.id || ('widget-' + PR.uid());
      this.layer = PR.$('#floatingLayer');
      if (!this.layer) throw new Error('floatingLayer 不存在');
      this.el = opts.element
        ? (typeof opts.element === 'string' ? PR.$(opts.element) : opts.element)
        : this.createElement(opts);
      if (!this.el) throw new Error('DraggableWidget 目标元素不存在');
      this.el.classList.add('dwidget');
      if (opts.className) this.el.classList.add(opts.className);
      this.el.setAttribute('role', 'dialog');
      this.el.setAttribute('aria-modal', 'false');
      this.el.setAttribute('aria-label', opts.title || '悬浮窗口');
      if (this.el.parentElement !== this.layer) this.layer.appendChild(this.el);
      this.handle = this.el.querySelector(opts.handleSelector || '[data-drag-handle], .dwidget-head');
      this.closeBtn = this.el.querySelector(opts.closeSelector || '[data-widget-close], .dwidget-close');
      this.body = this.el.querySelector(opts.bodySelector || '.dwidget-body');
      this.drag = null;
      this._initialViewport = { w: window.innerWidth || 0, h: window.innerHeight || 0 };
      this.bind();
      this.applyDefaultSize();
      this.restorePosition();
      const initiallyHidden = opts.initiallyHidden !== false;
      if (initiallyHidden) this.el.hidden = true;
    }

    createElement(opts) {
      const section = document.createElement('section');
      section.id = this.id;
      section.className = 'dwidget';
      section.hidden = true;
      const header = document.createElement('header');
      header.className = 'dwidget-head';
      header.setAttribute('data-drag-handle', '1');
      header.innerHTML = '<span class="dwidget-title"></span>'
        + '<span class="dwidget-badge"></span>'
        + '<span class="dwidget-drag-hint">按住标题栏拖动</span>'
        + '<button class="icon-btn dwidget-close" data-widget-close aria-label="关闭窗口">✕</button>';
      const body = document.createElement('div');
      body.className = 'dwidget-body';
      section.append(header, body);
      header.querySelector('.dwidget-title').textContent = opts.title || '悬浮窗口';
      const badge = header.querySelector('.dwidget-badge');
      if (opts.badge) {
        badge.className = 'badge ' + (opts.badgeClass || 'badge-mock');
        badge.textContent = opts.badge;
      } else {
        badge.remove();
      }
      return section;
    }

    applyDefaultSize(force) {
      const opts = this.options;
      const vw = Math.max(320, window.innerWidth || 0);
      const vh = Math.max(420, window.innerHeight || 0);
      const width = Math.min(opts.width || 420, Math.max(260, vw - 20));
      const height = Math.min(opts.height || Math.round(vh * 0.62), Math.max(220, vh - 100));
      if (force || !this.el.style.width) this.el.style.width = width + 'px';
      if (force || (!this.el.style.height && this.options.fixedHeight !== false)) this.el.style.height = height + 'px';
      this.el.style.maxHeight = 'calc(100vh - 76px)';
    }

    bind() {
      this.el.addEventListener('pointerdown', () => this.bringToFront(), true);
      if (this.handle) this.handle.addEventListener('pointerdown', (event) => this.startDrag(event));
      document.addEventListener('pointermove', (event) => this.onDrag(event));
      document.addEventListener('pointerup', (event) => this.endDrag(event));
      document.addEventListener('pointercancel', (event) => this.endDrag(event));
      if (this.closeBtn) {
        this.closeBtn.addEventListener('click', (event) => {
          event.preventDefault();
          event.stopPropagation();
          this.hide();
          if (this.options.onClose) this.options.onClose();
        });
      }
      window.addEventListener('resize', PR.debounce(() => this.clampPosition(), 120));
    }

    startDrag(event) {
      if (event.pointerType === 'mouse' && event.button !== 0) return;
      if (event.target.closest('button, a, input, textarea, select')) return;
      const rect = this.el.getBoundingClientRect();
      this.drag = {
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        left: rect.left,
        top: rect.top
      };
      this.el.classList.add('dragging');
      document.body.classList.add('widget-dragging');
      this.bringToFront();
      try { this.handle.setPointerCapture(event.pointerId); } catch (_) {}
      event.preventDefault();
    }

    onDrag(event) {
      if (!this.drag || event.pointerId !== this.drag.pointerId) return;
      const dx = event.clientX - this.drag.startX;
      const dy = event.clientY - this.drag.startY;
      const width = this.el.offsetWidth;
      const height = this.el.offsetHeight;
      const topbar = PR.$('#topbar');
      const topbarBottom = topbar ? topbar.getBoundingClientRect().bottom : 56;
      const minX = 8;
      const minY = Math.max(8, topbarBottom + 6);
      const maxX = Math.max(minX, window.innerWidth - width - 8);
      const maxY = Math.max(minY, window.innerHeight - 44);
      const left = PR.clamp(this.drag.left + dx, minX, maxX);
      const top = PR.clamp(this.drag.top + dy, minY, maxY);
      this.el.style.left = Math.round(left) + 'px';
      this.el.style.top = Math.round(top) + 'px';
      this.el.style.right = 'auto';
      this.el.style.bottom = 'auto';
    }

    endDrag(event) {
      if (!this.drag) return;
      this.drag = null;
      this.el.classList.remove('dragging');
      document.body.classList.remove('widget-dragging');
      this.savePosition();
    }

    bringToFront() {
      this.el.style.zIndex = String(++zCounter);
    }

    open(options) {
      const opts = options || {};
      this.el.hidden = false;
      // 如果窗口曾在 0 视口/隐藏表面中被创建，首次可见时重新按当前视口计算尺寸与位置
      if ((this._initialViewport.w === 0 || this._initialViewport.h === 0) && window.innerWidth > 0) {
        this.applyDefaultSize(true);
        if (!this.options.savedPositionApplied) this.placeDefault();
        this._initialViewport = { w: window.innerWidth, h: window.innerHeight };
      }
      if (opts.title) this.setTitle(opts.title);
      if (this.el.offsetWidth === 0 || !this.el.style.left) this.placeDefault();
      this.clampPosition();
      this.bringToFront();
    }

    hide() {
      // 只有用户真正拖动过才需要持久化位置；避免启动时隐藏默认位置被误保存
      this.el.hidden = true;
    }

    setTitle(title) {
      const titleEl = this.el.querySelector('.dwidget-title');
      if (titleEl) titleEl.textContent = title || '';
    }

    setBadge(text, className) {
      let badge = this.el.querySelector('.dwidget-badge');
      if (!text) { if (badge) badge.remove(); return; }
      if (!badge) {
        badge = document.createElement('span');
        badge.className = 'dwidget-badge';
        const titleEl = this.el.querySelector('.dwidget-title');
        titleEl.insertAdjacentElement('afterend', badge);
      }
      badge.className = 'dwidget-badge badge ' + (className || 'badge-mock');
      badge.textContent = text;
    }

    setBody(content) {
      const body = this.body || this.el.querySelector('.dwidget-body');
      if (!body) return;
      if (typeof content === 'string') body.innerHTML = content;
      else {
        body.innerHTML = '';
        body.appendChild(content);
      }
    }

    placeDefault() {
      const vw = window.innerWidth || 720;
      const vh = window.innerHeight || 720;
      const width = this.el.offsetWidth || this.options.width || 420;
      const topbarBottom = (PR.$('#topbar') ? PR.$('#topbar').getBoundingClientRect().bottom : 56);
      let left;
      let top;
      if (this.options.position === 'right') {
        left = vw - width - 24;
        top = Math.max(topbarBottom + 20, 96);
      } else {
        left = (vw - width) / 2;
        top = Math.max(topbarBottom + 16, 72);
      }
      this.el.style.left = Math.max(8, Math.round(left)) + 'px';
      this.el.style.top = Math.max(8, Math.round(top)) + 'px';
      this.el.style.right = 'auto';
      this.el.style.bottom = 'auto';
    }

    restorePosition() {
      const all = PR.LS.get('widgetPositions', {});
      const pos = all[this.id];
      if (pos && Number.isFinite(pos.left) && Number.isFinite(pos.top)) {
        this.el.style.left = Math.max(8, pos.left) + 'px';
        this.el.style.top = Math.max(8, pos.top) + 'px';
        this.options.savedPositionApplied = true;
      } else {
        this.placeDefault();
      }
    }

    savePosition() {
      const rect = this.el.getBoundingClientRect();
      if (!rect.width) return;
      const all = PR.LS.get('widgetPositions', {});
      all[this.id] = { left: Math.round(rect.left), top: Math.round(rect.top) };
      PR.LS.set('widgetPositions', all);
    }

    clampPosition() {
      if (this.el.hidden) return;
      const rect = this.el.getBoundingClientRect();
      if (!rect.width || !window.innerWidth) return;
      const topbar = PR.$('#topbar');
      const minY = Math.max(8, (topbar ? topbar.getBoundingClientRect().bottom : 56) + 6);
      const left = PR.clamp(rect.left, 8, Math.max(8, window.innerWidth - rect.width - 8));
      const top = PR.clamp(rect.top, minY, Math.max(minY, window.innerHeight - 44));
      this.el.style.left = Math.round(left) + 'px';
      this.el.style.top = Math.round(top) + 'px';
    }
  }

  PR.UI.DraggableWidget = DraggableWidget;
})();
