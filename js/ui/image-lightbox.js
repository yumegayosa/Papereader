/* ============================================================
 * Papereader · ui/image-lightbox.js
 * 可拖拽的图片悬浮窗（不是全屏不可动 Modal）：
 * - 标题栏原生 pointer 事件拖动整窗，更新 CSS transform translate3d
 * - 图片不单独拖动；在窗口内滚轮缩放图片
 * - z-index 默认 55：高于 Canvas/Overlay，低于侧边栏（可用
 *   PR.settings.imageLightboxZ 覆盖，便于“浮在侧栏之上”模式）
 * - 保留 ✕ / 遮罩点击 / Esc 关闭；document 级 move/up 防拖出窗口卡死
 * ============================================================ */
(function () {
  'use strict';

  PR.UI = PR.UI || {};

  class ImageLightbox {
    constructor(app) {
      this.app = app;
      this.el = PR.$('#imageLightbox');
      this.panel = PR.$('#ilbPanel');
      this.stage = PR.$('#ilbStage');
      this.canvas = PR.$('#ilbCanvas');
      this.handle = this.el ? this.el.querySelector('[data-drag-handle]') : null;
      this.closeBtn = PR.$('#ilbCloseBtn');
      this.captionEl = PR.$('#ilbCaption');
      this.zoomVal = PR.$('#ilbZoomVal');
      this.rotateVal = PR.$('#ilbRotateVal');
      this.snapshotActions = PR.$('#ilbSnapshotActions');
      this.downloadBtn = PR.$('#ilbDownloadBtn');
      this.saveBtn = PR.$('#ilbSaveBtn');
      this.x = 0;
      this.y = 0;
      this.scale = 1;
      this.rotation = 0;
      this.drag = null;
      this.parts = [];
      this.baseSizes = [];
      this.snapshot = null;
      this.bind();
    }

    bind() {
      if (!this.el) return;
      this.closeBtn.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        this.close();
      });
      this.panel.addEventListener('click', (event) => event.stopPropagation());
      document.addEventListener('keydown', (event) => {
        if (event.key === 'Escape' && !this.el.hidden) this.close();
      });
      PR.$('#ilbZoomIn').addEventListener('click', () => this.setScale(this.scale + 0.15));
      PR.$('#ilbZoomOut').addEventListener('click', () => this.setScale(this.scale - 0.15));
      PR.$('#ilbRotateLeft').addEventListener('click', () => this.rotate(-90));
      PR.$('#ilbRotateRight').addEventListener('click', () => this.rotate(90));
      PR.$('#ilbReset').addEventListener('click', () => this.reset());
      this.downloadBtn.addEventListener('click', () => {
        if (this.snapshot) this.app.imageService.downloadSnapshot(this.snapshot);
      });
      this.saveBtn.addEventListener('click', async () => {
        if (!this.snapshot || this.snapshot.saved) return;
        const saved = await this.app.imageService.saveSnapshotToSidebar(this.snapshot);
        if (saved) {
          this.snapshot.saved = true;
          this.saveBtn.textContent = '已保存到侧边栏';
          this.saveBtn.disabled = true;
        }
      });
      // 只拖标题栏；图片区域保留滚轮缩放。窗口可移出视口，不再按屏幕 clamp。
      if (this.handle) {
        this.handle.addEventListener('pointerdown', (event) => this.startDialogDrag(event));
        this.handle.addEventListener('dblclick', (event) => {
          if (event.target.closest('button, a, input, textarea, select')) return;
          this.centerDialog();
        });
      }
      document.addEventListener('pointermove', (event) => this.onDialogDrag(event));
      document.addEventListener('pointerup', (event) => this.endDialogDrag(event));
      document.addEventListener('pointercancel', (event) => this.endDialogDrag(event));
      this.stage.addEventListener('wheel', (event) => {
        if (this.el.hidden) return;
        event.preventDefault();
        this.setScale(this.scale + (event.deltaY < 0 ? 0.12 : -0.12));
      }, { passive: false });
    }

    open(parts, caption, options) {
      const opts = options || {};
      this.parts = parts || [];
      this.snapshot = opts.snapshot || null;
      this.snapshotActions.hidden = !this.snapshot;
      this.saveBtn.disabled = false;
      this.saveBtn.textContent = '保存到侧边栏';
      this.canvas.innerHTML = this.parts.map((part, index) =>
        '<figure class="ilb-figure"><div class="ilb-rotor"><img draggable="false" src="' + PR.esc(part.src || '') + '" alt="' + PR.esc(part.label || ('图片 ' + (index + 1))) + '"></div>'
        + (this.parts.length > 1 ? '<figcaption>' + PR.esc(part.label || ('第 ' + part.page + ' 页')) + '</figcaption>' : '')
        + '</figure>'
      ).join('');
      this.captionEl.textContent = caption || '（未识别到图注）';
      PR.$('#ilbTitle').textContent = opts.title || '图片放大查看';
      const configuredZ = Number(PR.settings && PR.settings.imageLightboxZ);
      this.el.style.zIndex = String(configuredZ >= 9000 ? configuredZ : 10015);
      this.el.hidden = false;
      this.el.setAttribute('aria-hidden', 'false');
      this.scale = 1;
      this.rotation = 0;
      this.baseSizes = [];
      this.prepareImages();
      this.centerDialog();
      this.updateZoomLabel();
      this.updateRotationLabel();
      setTimeout(() => { try { this.closeBtn.focus({ preventScroll: true }); } catch (_) { this.closeBtn.focus(); } }, 0);
    }

    close() {
      if (this.drag) this.endDialogDrag();
      this.el.hidden = true;
      this.el.setAttribute('aria-hidden', 'true');
      this.canvas.innerHTML = '';
      this.parts = [];
      this.snapshot = null;
      this.snapshotActions.hidden = true;
    }

    reset() {
      this.scale = 1;
      this.rotation = 0;
      this.applyImageScale();
      this.centerDialog();
    }

    setScale(value) {
      this.scale = PR.clamp(value, 0.3, 4);
      this.applyImageScale();
    }

    rotate(delta) {
      this.rotation = ((this.rotation + delta) % 360 + 360) % 360;
      this.applyImageScale();
    }

    updateZoomLabel() {
      if (this.zoomVal) this.zoomVal.textContent = Math.round(this.scale * 100) + '%';
    }

    updateRotationLabel() {
      if (this.rotateVal) this.rotateVal.textContent = this.rotation + '°';
    }

    prepareImages() {
      const imgs = [...this.canvas.querySelectorAll('img')];
      if (!imgs.length) return;
      let pending = 0;
      const done = () => {
        if (--pending > 0) return;
        this.captureBaseSizes();
        this.applyImageScale();
      };
      for (const img of imgs) {
        if (img.complete) continue;
        pending++;
        const handler = () => {
          img.removeEventListener('load', handler);
          img.removeEventListener('error', handler);
          done();
        };
        img.addEventListener('load', handler);
        img.addEventListener('error', handler);
      }
      if (!pending) setTimeout(() => { this.captureBaseSizes(); this.applyImageScale(); }, 0);
    }

    captureBaseSizes() {
      this.baseSizes = [...this.canvas.querySelectorAll('img')].map((img) => {
        const rect = img.getBoundingClientRect();
        return {
          width: rect.width || img.naturalWidth || 320,
          height: rect.height || img.naturalHeight || 200
        };
      });
    }

    applyImageScale() {
      if (!this.baseSizes.length) this.captureBaseSizes();
      const imgs = [...this.canvas.querySelectorAll('img')];
      imgs.forEach((img, index) => {
        const base = this.baseSizes[index];
        if (!base) return;
        const width = Math.max(1, Math.round(base.width * this.scale));
        const height = Math.max(1, Math.round(base.height * this.scale));
        img.style.maxWidth = 'none';
        img.style.maxHeight = 'none';
        img.style.width = width + 'px';
        img.style.height = height + 'px';
        img.style.transform = this.rotation ? 'rotate(' + this.rotation + 'deg)' : '';
        const rotor = img.closest('.ilb-rotor');
        if (rotor) {
          const sideways = this.rotation % 180 !== 0;
          rotor.style.width = (sideways ? height : width) + 'px';
          rotor.style.height = (sideways ? width : height) + 'px';
        }
      });
      this.updateZoomLabel();
      this.updateRotationLabel();
    }

    applyDialogPosition() {
      this.panel.style.transform = 'translate3d(' + Math.round(this.x) + 'px,' + Math.round(this.y) + 'px,0)';
    }

    viewportW() {
      return window.innerWidth || (document.documentElement && document.documentElement.clientWidth) || 1200;
    }

    viewportH() {
      return window.innerHeight || (document.documentElement && document.documentElement.clientHeight) || 800;
    }

    panelSize() {
      const measuredW = this.panel.offsetWidth;
      const measuredH = this.panel.offsetHeight;
      return {
        width: measuredW >= 120 ? measuredW : Math.min(760, Math.max(320, this.viewportW() * 0.72)),
        height: measuredH >= 120 ? measuredH : Math.min(720, Math.max(320, this.viewportH() * 0.74))
      };
    }

    centerDialog() {
      const { width, height } = this.panelSize();
      const wrap = PR.$('#readerWrap');
      const rect = wrap ? wrap.getBoundingClientRect() : null;
      const topbar = PR.$('#topbar');
      const toolbar = PR.$('#readerToolbar');
      const fallbackTop = toolbar ? toolbar.getBoundingClientRect().bottom
        : topbar ? topbar.getBoundingClientRect().bottom : 56;
      const area = rect && rect.width > 100 && rect.height > 60
        ? { left: rect.left, top: rect.top, width: rect.width, height: rect.height }
        : { left: 0, top: fallbackTop, width: this.viewportW(), height: Math.max(120, this.viewportH() - fallbackTop) };
      this.x = area.left + (area.width - width) / 2;
      this.y = area.top + Math.max(12, (area.height - height) / 2);
      this.applyDialogPosition();
    }

    startDialogDrag(event) {
      if (event.pointerType === 'mouse' && event.button !== 0) return;
      if (event.target.closest('button, a, input, textarea, select')) return;
      this.drag = {
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        baseX: this.x,
        baseY: this.y
      };
      this.panel.classList.add('dragging');
      document.body.classList.add('lightbox-dragging');
      try { this.handle.setPointerCapture(event.pointerId); } catch (_) {}
      event.preventDefault();
    }

    onDialogDrag(event) {
      if (!this.drag || event.pointerId !== this.drag.pointerId) return;
      this.x = this.drag.baseX + (event.clientX - this.drag.startX);
      this.y = this.drag.baseY + (event.clientY - this.drag.startY);
      this.applyDialogPosition();
    }

    endDialogDrag() {
      if (!this.drag) return;
      const pointerId = this.drag.pointerId;
      this.drag = null;
      this.panel.classList.remove('dragging');
      document.body.classList.remove('lightbox-dragging');
      try { this.handle && this.handle.releasePointerCapture(pointerId); } catch (_) {}
    }
  }

  PR.UI.ImageLightbox = ImageLightbox;
})();
