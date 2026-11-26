/* ============================================================
 * Papereader · services/formula-layer.js
 * 独立公式层：位于 Canvas 之上、TextLayer 之上/交互 Overlay 之下（z-index 3）。
 * - 只消费后端结构化 JSON 的 type=formula Block（前端不猜公式）
 * - 优先从已渲染 canvas 按 bbox 裁剪公式像素（百分百原版）
 * - 裁剪失败时才用 KaTeX，并按 bbox 宽高等比缩放
 * - 公式对应的 TextLayer span 被移除/隐藏，禁止选中、复制与普通高亮
 * - 每个公式提供独立“复制公式”按钮
 * ============================================================ */
(function () {
  'use strict';

  class FormulaLayer {
    constructor(app) {
      this.app = app;
      PR.bus.on(PR.EVT.PAGE_RENDERED, ({ pageEl }) => this.renderPage(pageEl));
    }

    renderPage(pageEl) {
      if (!pageEl || !pageEl.formulaLayer) return;
      const layer = pageEl.formulaLayer;
      layer.innerHTML = '';
      const content = this.app.state.content;
      if (!content) return;
      const formulas = (content.doc.blocks || []).filter((b) => b.page === pageEl.num && b.type === 'formula' && b.bbox);
      for (const block of formulas) {
        const rect = PR.Coord.bboxToViewport(block.bbox, pageEl.viewport, pageEl.pageHeight);
        const el = document.createElement('div');
        el.className = 'formula-block';
        el.dataset.formula = block.id;
        el.setAttribute('role', 'img');
        el.setAttribute('aria-label', '数学公式（隔离显示）：' + (block.text || ''));
        el.title = '公式已与普通文本隔离；不参与划词/高亮';
        el.style.left = Math.max(0, rect.left) + 'px';
        el.style.top = Math.max(0, rect.top) + 'px';
        el.style.width = Math.max(1, rect.width) + 'px';
        el.style.height = Math.max(1, rect.height) + 'px';

        // 优先按 bbox 从原版 canvas 裁剪：像素比例天然等于 PDF 公式区域，
        // 不再让 flex/KaTeX 在窄容器里横向挤压。KaTeX 只在裁剪失败时兜底。
        let imageSrc = this.app.imageService.cropRegionFromCanvas(pageEl, block.bbox);
        let mathWrap = null;
        if (imageSrc) {
          const img = document.createElement('img');
          img.className = 'formula-img';
          img.src = imageSrc;
          img.alt = '公式裁剪图';
          img.draggable = false;
          el.appendChild(img);
        } else if (block.latex && window.katex) {
          mathWrap = document.createElement('span');
          mathWrap.className = 'formula-fit';
          const math = document.createElement('span');
          math.className = 'formula-math';
          try {
            window.katex.render(block.latex, math, { throwOnError: false, displayMode: false });
            mathWrap.appendChild(math);
            el.appendChild(mathWrap);
          } catch (_) {
            mathWrap = null;
          }
        }
        if (!el.firstChild) {
          const placeholder = document.createElement('span');
          placeholder.className = 'formula-placeholder';
          placeholder.textContent = '公式区域（后端 type=formula，像素裁剪失败）';
          el.appendChild(placeholder);
        }

        const badge = document.createElement('span');
        badge.className = 'formula-badge';
        badge.textContent = '公式';
        el.appendChild(badge);

        const copy = document.createElement('button');
        copy.type = 'button';
        copy.className = 'formula-copy';
        copy.textContent = '复制公式';
        copy.setAttribute('aria-label', '复制公式');
        copy.addEventListener('click', (event) => {
          event.stopPropagation();
          this.copyFormula(block, imageSrc);
        });
        el.appendChild(copy);

        layer.appendChild(el);
        if (mathWrap) this.fitMath(mathWrap, rect);
        this.isolateSpans(pageEl, block.bbox);
      }
    }

    // 只在没有像素裁剪时使用：按 bbox 宽高比等比缩放，不用固定 width 拉伸。
    fitMath(wrap, rect) {
      const naturalW = wrap.scrollWidth || wrap.getBoundingClientRect().width || 0;
      const naturalH = wrap.scrollHeight || wrap.getBoundingClientRect().height || 0;
      if (!naturalW || !naturalH || !rect.width || !rect.height) return;
      const scale = Math.min(rect.width / naturalW, rect.height / naturalH, 1);
      wrap.style.transform = 'translate(-50%, -50%) scale(' + Math.max(0.1, scale) + ')';
    }

    isolateSpans(pageEl, bbox) {
      const approx = PR.Coord.bboxToViewport(bbox, pageEl.viewport, pageEl.pageHeight);
      const origin = pageEl.container.getBoundingClientRect();
      let removed = 0;
      const spans = [...pageEl.textLayer.querySelectorAll('span')];
      for (const span of spans) {
        const sr = span.getBoundingClientRect();
        if (!sr.width || !sr.height) continue;
        const local = {
          left: sr.left - origin.left,
          top: sr.top - origin.top,
          width: sr.width,
          height: sr.height
        };
        const ix = Math.max(0, Math.min(local.left + local.width, approx.left + approx.width) - Math.max(local.left, approx.left));
        const iy = Math.max(0, Math.min(local.top + local.height, approx.top + approx.height) - Math.max(local.top, approx.top));
        const coverage = (ix * iy) / (local.width * local.height);
        if (coverage >= 0.9) {
          span.remove();
          removed++;
        } else if (coverage >= 0.5) {
          span.style.visibility = 'hidden';
          span.style.userSelect = 'none';
          span.style.pointerEvents = 'none';
          span.dataset.formulaHidden = '1';
        }
      }
      if (removed) PR.diag('[formula:isolate]', { page: pageEl.num, removed, bbox });
    }

    async copyFormula(block, imageSrc) {
      if (block.latex) {
        PR.copyText(block.latex);
        return;
      }
      if (imageSrc && navigator.clipboard && window.ClipboardItem) {
        try {
          const blob = await (await fetch(imageSrc)).blob();
          await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
          PR.toast('已复制公式图片到剪贴板', 'success');
          return;
        } catch (_) {}
      }
      if (block.text) {
        PR.copyText(block.text);
        PR.toast('已复制公式文本（无图片剪贴板权限）', 'info');
        return;
      }
      PR.toast('无法复制该公式', 'warn');
    }
  }

  PR.FormulaLayer = FormulaLayer;
})();
