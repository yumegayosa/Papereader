/* ============================================================
 * Papereader · services/image-service.js
 * 图片侧显：优先使用解析服务的 src；否则从已渲染 canvas 按 bbox 裁剪。
 * 跨页图按 figureGroup 合并展示；图注按 captionFor / 向后 1–2 页 Figure N. 绑定。
 * 无法提取时不伪造：使用明确标注的占位图。
 * ============================================================ */
(function () {
  'use strict';

  class ImageService {
    constructor(app) {
      this.app = app;
      this.currentParts = [];
      this.currentCaption = '';
      this.currentKey = null;
    }

    placeholderSVG(label) {
      const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="520" height="320" viewBox="0 0 520 320">'
        + '<rect width="520" height="320" fill="#fdfbf4"/>'
        + '<rect x="8" y="8" width="504" height="304" rx="12" fill="none" stroke="#c6bda6" stroke-dasharray="7 5"/>'
        + '<text x="260" y="142" text-anchor="middle" font-size="16" font-family="Georgia,serif" fill="#26303a">' + PR.esc(label || '占位图') + '</text>'
        + '<text x="260" y="170" text-anchor="middle" font-size="11" font-family="sans-serif" fill="#8f9aa3">明确标注的占位内容 · 非真实图片</text>'
        + '</svg>';
      return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
    }

    cropRegionFromCanvas(pageEl, bbox) {
      try {
        if (!pageEl || !pageEl.canvas || !bbox) return null;
        const local = PR.Coord.bboxToViewport(bbox, pageEl.viewport, pageEl.pageHeight);
        const dpr = pageEl.canvas.width / pageEl.viewport.width;
        const sx = Math.max(0, local.left * dpr);
        const sy = Math.max(0, local.top * dpr);
        const sw = Math.min(pageEl.canvas.width - sx, local.width * dpr);
        const sh = Math.min(pageEl.canvas.height - sy, local.height * dpr);
        if (sw < 2 || sh < 2) return null;
        const out = document.createElement('canvas');
        const targetW = Math.min(1800, Math.max(160, Math.round(bbox.w * 2.4)));
        const targetH = Math.max(60, Math.round(targetW * (sh / sw)));
        out.width = targetW;
        out.height = Math.min(1600, targetH);
        out.getContext('2d').drawImage(pageEl.canvas, sx, sy, sw, sh, 0, 0, out.width, out.height);
        return out.toDataURL('image/png');
      } catch (err) {
        console.warn('crop failed', err);
        return null;
      }
    }

    cropFiguresOnPage(pageNum) {
      const content = this.app.state.content;
      if (!content) return 0;
      const pageEl = this.app.viewer.pageEls[+pageNum];
      if (!pageEl || !pageEl.rendered) return 0;
      let count = 0;
      for (const image of (content.doc.images || [])) {
        if (image.page !== +pageNum || !image.bbox) continue;
        // 解析服务提供的真实图片 src 不覆盖；示例/bbox-only 图片从 canvas 裁剪
        if (image.src && !image.placeholder && !image.isCropped) continue;
        const src = this.cropRegionFromCanvas(pageEl, image.bbox);
        if (src) {
          image.src = src;
          image.isCropped = true;
          count++;
        } else if (!image.src) {
          image.src = this.placeholderSVG('图片裁剪失败 · ' + (image.caption || image.id));
          image.isCropped = true;
        }
      }
      if (count && this.app.ui && this.app.ui.notesPanel) this.app.ui.notesPanel.renderFigures();
      return count;
    }

    figureGroup(image) {
      const all = this.app.state.content ? this.app.state.content.doc.images || [] : [];
      if (image.figureGroup) {
        const group = all.filter((im) => im.figureGroup === image.figureGroup);
        if (group.length) return group.sort((a, b) => a.page - b.page);
      }
      return [image];
    }

    resolveCaption(image) {
      if (image.caption) return image.caption;
      const doc = this.app.state.content ? this.app.state.content.doc : null;
      if (!doc) return '';
      const groupNum = String(image.figureGroup || '').replace(/\D/g, '');
      const captions = doc.blocks.filter((b) => ['caption', 'tableCaption'].includes(b.type) && b.text);
      let caption = captions.find((b) => b.captionFor === image.id);
      if (!caption && groupNum) {
        const re = new RegExp('^\\s*fig(?:ure)?\\.?\\s*' + groupNum + '\\b', 'i');
        caption = captions.find((b) => re.test(b.text));
      }
      if (!caption) {
        caption = captions.find((b) => b.page >= image.page && b.page <= image.page + 2 && /^fig(?:ure)?\.?\s*\d+/i.test(b.text));
      }
      return caption ? caption.text : '';
    }

    async ensureFigureReady(image) {
      const pageEl = await this.app.viewer.ensurePage(image.page);
      if (!pageEl) return image;
      if (!image.src || image.isCropped || image.placeholder) {
        const src = this.cropRegionFromCanvas(pageEl, image.bbox);
        if (src) { image.src = src; image.isCropped = true; }
        else if (!image.src) { image.src = this.placeholderSVG('图片占位 · 第 ' + image.page + ' 页'); image.placeholder = true; }
      }
      return image;
    }

    async showFigure(id) {
      const content = this.app.state.content;
      if (!content) return;
      const image = (content.doc.images || []).find((im) => im.id === id);
      if (!image) return;
      const group = this.figureGroup(image);
      const parts = [];
      for (const part of group) {
        await this.ensureFigureReady(part);
        parts.push({
          id: part.id,
          page: part.page,
          src: part.src || this.placeholderSVG('图片占位'),
          label: group.length > 1 ? '第 ' + part.page + ' 页 · ' + (parts.length === 0 ? '上半' : '续图/下半') : '第 ' + part.page + ' 页',
          bbox: part.bbox,
          placeholder: !!part.placeholder
        });
      }
      this.currentParts = parts;
      this.currentKey = id;
      this.currentCaption = this.resolveCaption(group.find((p) => p.caption) || image);
      PR.state.currentFigure = id;
      this.app.ui.notesPanel.showFigure(parts, this.currentCaption, group.length > 1);
      this.app.ui.switchRightTab('notes');
      this.app.ui.openRightDrawer();
      // 图注绑定结果写入逻辑模型（不修改 PDF）
      for (const part of group) if (!part.caption) part.caption = this.currentCaption;
    }

    openSnapshot(snapshot) {
      if (!snapshot || !snapshot.src) { PR.toast('快照生成失败', 'error'); return; }
      const part = {
        id: snapshot.id,
        page: snapshot.page,
        endPage: snapshot.endPage,
        src: snapshot.src,
        label: snapshot.kind === 'selection' ? '框选截图' : '视口快照',
        bbox: null,
        isSnapshot: true
      };
      this.currentParts = [part];
      this.currentCaption = snapshot.caption || '';
      const lightbox = this.app.ui.imageLightbox;
      if (!lightbox) return;
      lightbox.open([part], snapshot.caption || '页面快照', {
        title: '页面快照 · 第 ' + snapshot.page + (snapshot.endPage && snapshot.endPage !== snapshot.page ? '–' + snapshot.endPage : '') + ' 页',
        snapshot
      });
    }

    downloadSnapshot(snapshot) {
      if (!snapshot || !snapshot.src) return;
      const a = document.createElement('a');
      a.href = snapshot.src;
      a.download = 'papereader-' + (snapshot.kind || 'snapshot') + '-p' + snapshot.page + '-' + Date.now() + '.png';
      document.body.appendChild(a);
      a.click();
      a.remove();
      PR.toast('快照已下载为 PNG', 'success');
    }

    async saveSnapshotToSidebar(snapshot) {
      const content = this.app.state.content;
      if (!content || !content.doc || !snapshot || !snapshot.src) { PR.toast('没有可保存的快照', 'warn'); return false; }
      const id = snapshot.id || ('snapshot-' + PR.uid());
      if (!(content.doc.images || []).some((im) => im.id === id)) {
        content.doc.images = content.doc.images || [];
        content.doc.images.push({
          id,
          page: snapshot.page,
          endPage: snapshot.endPage,
          bbox: null,
          src: snapshot.src,
          caption: snapshot.caption || '页面快照',
          placeholder: false,
          isCropped: true,
          isSnapshot: true,
          createdAt: Date.now()
        });
      }
      await this.app.persistContent();
      this.app.ui.notesPanel.renderFigures();
      this.app.ui.switchRightTab('notes');
      this.app.ui.openRightDrawer();
      PR.toast('快照已保存到右侧图片侧显', 'success');
      return true;
    }

    async snapshotPage(pageNum) {
      if (!this.app.state.pdfDoc) { PR.toast && PR.toast('当前没有 PDF', 'warn'); return; }
      const n = PR.clamp(+pageNum || 1, 1, this.app.state.pdfDoc.numPages);
      const pageEl = await this.app.viewer.ensurePage(n);
      if (!pageEl) return;
      await new Promise((r) => setTimeout(r, 40));
      const src = pageEl.canvas.toDataURL('image/png');
      const image = {
        id: 'snapshot-' + PR.uid(),
        page: n,
        bbox: { x: 0, y: 0, w: pageEl.pageWidth, h: pageEl.pageHeight },
        src,
        caption: '页面快照 · 第 ' + n + ' 页（整页裁剪，原型演示）',
        placeholder: false,
        isCropped: true
      };
      this.app.state.content.doc.images.push(image);
      this.app.state.content.figures = this.app.state.content.doc.images;
      await this.app.persistContent();
      this.app.overlay.renderPage(n);
      this.app.ui.notesPanel.renderFigures();
      this.app.imageService.showFigure(image.id);
      PR.toast && PR.toast('已生成第 ' + n + ' 页快照并侧显', 'success');
    }
  }

  PR.ImageService = ImageService;
})();
