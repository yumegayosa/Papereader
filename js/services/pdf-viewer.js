/* ============================================================
 * Papereader · services/pdf-viewer.js
 * 视觉层 PDFViewer：pdf.js canvas 原版式渲染 + 官方 TextLayer。
 * 职责边界：只负责页面/缩放/旋转/文字层与滚动定位，不绘制交互层。
 * 交互层/选区层通过 EVT.PAGE_RENDERED 事件按 viewport 重算坐标。
 *
 * 实测坑位（务必保留）：
 * ① 隐藏浏览器表面暂停 rAF → core/runtime.js 用 setTimeout 代理；
 * ② 独立 worker（本地 HTTP 用 vendor；file:// 回退 CDN）；
 * ③ 同一 page proxy 并发 render 会冲突 → serializeRender 串行锁；
 * ④ TextLayer 容器必须设 --scale-factor=viewport.scale；
 * ⑤ annotationMode:0 彻底禁用 pdf.js 原生 Link 注释绘制。
 * ============================================================ */
(function () {
  'use strict';

  class PDFViewer {
    constructor(app) {
      this.app = app;
      this.pdf = null;
      this.pageEls = {};
      this.pages = [];
      this.token = 0;
      this.io = null;
      this.renderChain = Promise.resolve();
      this.currentScale = 1.15;
      this.rotation = 0;
      this.fitMode = 'width'; // width = 自动适宽；custom = 用户手动缩放，保留横向滚动
      this.scrollBound = false;
      this.workerReady = false;
      this._lastWrapWidth = 0;
      this._resizeFitTimer = null;
      this.setupResizeObserver();
    }

    setupResizeObserver() {
      if (!this.wrap) return;
      window.addEventListener('resize', PR.debounce(() => this.notifyContainerResize(), 220));
      if (typeof ResizeObserver === 'undefined') return;
      this._resizeObserver = new ResizeObserver(PR.debounce(() => {
        const width = this.wrap.clientWidth;
        if (!this.pdf || width < 120) return;
        if (Math.abs(width - this._lastWrapWidth) < 2) return;
        this._lastWrapWidth = width;
        // 只有“适宽模式”才重算 viewport；用户手动放大后保持比例，允许横向滚动
        this.notifyContainerResize();
      }, 120));
      this._resizeObserver.observe(this.wrap);
    }

    notifyContainerResize() {
      if (!this.pdf || this.fitMode !== 'width') return;
      clearTimeout(this._resizeFitTimer);
      this._resizeFitTimer = setTimeout(() => {
        if (this.pdf && this.fitMode === 'width') this.fitWidth().catch(() => {});
      }, 150);
    }

    get container() { return PR.$('#pdfViewer'); }
    get wrap() { return PR.$('#readerWrap'); }

    setupWorker() {
      if (this.workerReady || !window.pdfjsLib) return;
      const base = document.baseURI || location.href;
      // 本地 worker 仅在 http(s) 下可用；file:// 的 Worker 受同源限制，回退 CDN worker。
      const workerSrc = location.protocol === 'file:'
        ? 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js'
        : new URL('vendor/pdfjs/pdf.worker.min.js', base).href;
      pdfjsLib.GlobalWorkerOptions.workerSrc = workerSrc;
      this.workerReady = true;
    }

    serialize(task) {
      const result = this.renderChain.then(() => task());
      this.renderChain = result.then(() => {}, () => {});
      return result;
    }

    async load(pdf) {
      this.pdf = pdf;
      this.fitMode = 'width';
      this.setupWorker();
      const page = await pdf.getPage(1);
      this.currentScale = this.computeFitScale(page);
      await this.rebuild();
      this._lastWrapWidth = this.wrap.clientWidth;
      PR.bus.emit(PR.EVT.READY, { numPages: pdf.numPages });
      PR.bus.emit(PR.EVT.PAGE_CHANGE, { page: 1 });
    }

    computeFitScale(proxy) {
      const vp = proxy.getViewport({ scale: 1, rotation: this.rotation });
      // 译文对照现在是可拖拽悬浮窗，不再占据阅读区列宽
      const available = Math.max(240, this.wrap.clientWidth - 44);
      return PR.clamp(available / vp.width, 0.32, 3);
    }

    async rebuild(options) {
      const opts = options || {};
      if (!this.pdf) return;
      const oldPage = opts.keepScroll === false ? 1 : this.getCurrentPage();
      const token = ++this.token;
      if (this.io) { this.io.disconnect(); this.io = null; }
      this.container.innerHTML = '';
      this.pageEls = {};

      const proxies = [];
      for (let n = 1; n <= this.pdf.numPages; n++) {
        proxies.push(await this.pdf.getPage(n));
        if (token !== this.token) return;
      }
      this.pages = proxies;

      for (const proxy of proxies) {
        const n = proxy.pageNumber;
        const base = proxy.getViewport({ scale: 1, rotation: 0 });
        const viewport = proxy.getViewport({ scale: this.currentScale, rotation: this.rotation });
        const container = document.createElement('div');
        container.className = 'page';
        container.dataset.pageNumber = String(n);
        container.style.width = viewport.width + 'px';
        container.style.height = viewport.height + 'px';

        const canvas = document.createElement('canvas');
        canvas.className = 'page-canvas';
        const formulaLayer = document.createElement('div');
        formulaLayer.className = 'formula-layer';
        const hlLayer = document.createElement('div');
        hlLayer.className = 'hl-layer';
        const textLayer = document.createElement('div');
        textLayer.className = 'textLayer';
        textLayer.style.width = viewport.width + 'px';
        textLayer.style.height = viewport.height + 'px';
        const overlay = document.createElement('div');
        overlay.className = 'overlay';
        const label = document.createElement('div');
        label.className = 'page-label';
        label.textContent = '第 ' + n + ' 页';
        container.append(canvas, hlLayer, formulaLayer, textLayer, overlay, label);
        this.container.appendChild(container);

        this.pageEls[n] = {
          num: n,
          proxy,
          container,
          canvas,
          formulaLayer,
          hlLayer,
          textLayer,
          overlay,
          viewport,
          pageWidth: base.width,
          pageHeight: base.height,
          rendered: false,
          rendering: null,
          textContent: null
        };
      }

      this.io = new IntersectionObserver((entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) this.renderPage(+entry.target.dataset.pageNumber).catch(() => {});
        }
      }, { root: this.wrap, rootMargin: '480px 0px' });
      for (const n of Object.keys(this.pageEls)) this.io.observe(this.pageEls[n].container);

      await this.renderPage(1);
      // 预渲染下一页，减少首次引用跳转等待；其余页面交给 IntersectionObserver。
      if (this.pageEls[2]) this.renderPage(2).catch(() => {});
      this.bindScroll();
      if (oldPage > 1) this.scrollToPage(oldPage, false);
    }

    bindScroll() {
      if (this.scrollBound) return;
      this.scrollBound = true;
      const handler = PR.debounce(() => {
        const wrap = this.wrap;
        const max = wrap.scrollHeight - wrap.clientHeight;
        PR.bus.emit(PR.EVT.PROGRESS, { pct: max > 0 ? wrap.scrollTop / max * 100 : 0 });
        const page = this.getCurrentPage();
        PR.bus.emit(PR.EVT.PAGE_CHANGE, { page });
      }, 120);
      this.wrap.addEventListener('scroll', handler);
    }

    async renderPage(n, force) {
      n = +n;
      const pageEl = this.pageEls[n];
      if (!pageEl) return;
      if (pageEl.rendered && !force) return;
      if (pageEl.rendering) return pageEl.rendering;
      const token = this.token;
      pageEl.rendering = (async () => {
        const dpr = Math.min(2, window.devicePixelRatio || 1);
        const renderViewport = pageEl.proxy.getViewport({ scale: this.currentScale * dpr, rotation: this.rotation });
        pageEl.canvas.width = Math.max(1, Math.floor(renderViewport.width));
        pageEl.canvas.height = Math.max(1, Math.floor(renderViewport.height));
        pageEl.canvas.style.width = pageEl.viewport.width + 'px';
        pageEl.canvas.style.height = pageEl.viewport.height + 'px';
        await this.serialize(() => pageEl.proxy.render({
          canvasContext: pageEl.canvas.getContext('2d'),
          viewport: renderViewport,
          annotationMode: 0 // 关键：不渲染 pdf.js 原生 Link 注释（消除错乱红框），改由 Overlay 接管
        }).promise);
        if (token !== this.token) return;
        await this.renderTextLayer(pageEl);
        if (token !== this.token) return;
        pageEl.rendered = true;
        pageEl.rendering = null;
        PR.bus.emit(PR.EVT.PAGE_RENDERED, { page: n, pageEl });
      })().catch((err) => {
        pageEl.rendering = null;
        console.error('render page failed', n, err);
        const tip = document.createElement('div');
        tip.className = 'page-error';
        tip.textContent = '第 ' + n + ' 页渲染失败：' + (err && err.message ? err.message : err);
        pageEl.container.appendChild(tip);
        if (PR.toast) PR.toast(tip.textContent, 'error', 5000);
      });
      return pageEl.rendering;
    }

    async renderTextLayer(pageEl) {
      pageEl.textLayer.innerHTML = '';
      pageEl.textLayer.style.width = pageEl.viewport.width + 'px';
      pageEl.textLayer.style.height = pageEl.viewport.height + 'px';
      pageEl.textLayer.style.setProperty('--scale-factor', pageEl.viewport.scale);
      const textContent = await pageEl.proxy.getTextContent();
      pageEl.textContent = textContent;
      if (!window.pdfjsLib) throw new Error('pdf.js 未加载');
      if (typeof pdfjsLib.renderTextLayer === 'function') {
        await pdfjsLib.renderTextLayer({
          textContentSource: textContent,
          container: pageEl.textLayer,
          viewport: pageEl.viewport,
          textDivs: []
        }).promise;
      } else if (pdfjsLib.TextLayer) {
        const layer = new pdfjsLib.TextLayer({
          textContentSource: textContent,
          container: pageEl.textLayer,
          viewport: pageEl.viewport
        });
        await layer.render();
      } else {
        throw new Error('当前 pdf.js 版本缺少 TextLayer 支持');
      }
    }

    async ensurePage(n) {
      n = +n;
      const pageEl = this.pageEls[n];
      if (!pageEl) return null;
      if (!pageEl.rendered) await this.renderPage(n);
      return pageEl;
    }

    // 仅译文模式释放 canvas：记录位置并清空页面 DOM；resume 时从 PDF proxy 重建。
    suspendCanvas() {
      if (!this.pdf) return null;
      const state = {
        page: this.getCurrentPage(),
        scrollTop: this.wrap ? this.wrap.scrollTop : 0,
        scrollLeft: this.wrap ? this.wrap.scrollLeft : 0
      };
      this.suspended = state;
      this.token++;
      if (this.io) { this.io.disconnect(); this.io = null; }
      this.container.innerHTML = '';
      this.pageEls = {};
      this.container.hidden = true;
      return state;
    }

    async resumeCanvas(state) {
      if (!this.pdf) return null;
      const restore = state || this.suspended;
      this.container.hidden = false;
      await this.rebuild({ keepScroll: false });
      if (restore) {
        this.scrollToPage(restore.page || 1, false);
        if (this.wrap) {
          this.wrap.scrollTop = restore.scrollTop || this.wrap.scrollTop;
          this.wrap.scrollLeft = restore.scrollLeft || 0;
        }
      }
      this.suspended = null;
      return restore;
    }

    // 跳转/高亮的统一时序闸门：canvas 渲染完成、TextLayer 已挂载后才允许
    // 读取 Range/DOM 矩形，避免页面尚未渲染时拿到 (0,0) 或页眉附近的假坐标。
    async waitForPageReady(n) {
      const pageEl = await this.ensurePage(n);
      if (!pageEl) return null;
      const started = Date.now();
      while ((!pageEl.rendered || !pageEl.textLayer.querySelector('span')) && Date.now() - started < 3200) {
        await new Promise((resolve) => setTimeout(resolve, 32));
      }
      await new Promise((resolve) => setTimeout(resolve, 20));
      return pageEl;
    }

    async waitForScrollIdle(idleMs, timeoutMs) {
      const wrap = this.wrap;
      if (!wrap) return;
      const idle = idleMs == null ? 150 : idleMs;
      const deadlineMs = timeoutMs == null ? 1400 : timeoutMs;
      await new Promise((resolve) => {
        let last = Date.now();
        let done = false;
        const finish = () => {
          if (done) return;
          done = true;
          wrap.removeEventListener('scroll', onScroll);
          clearInterval(poll);
          clearTimeout(deadline);
          resolve();
        };
        const onScroll = () => { last = Date.now(); };
        const poll = setInterval(() => {
          if (Date.now() - last >= idle) finish();
        }, 40);
        const deadline = setTimeout(finish, deadlineMs);
        wrap.addEventListener('scroll', onScroll, { passive: true });
      });
    }

    getCurrentPage() {
      const wrapRect = this.wrap.getBoundingClientRect();
      let current = 1;
      for (const n of Object.keys(this.pageEls)) {
        const rect = this.pageEls[n].container.getBoundingClientRect();
        if (rect.top - wrapRect.top < 140) current = +n;
      }
      return current;
    }

    scrollToPage(n, smooth) {
      const pageEl = this.pageEls[n];
      if (!pageEl) return;
      const wrap = this.wrap;
      const wr = wrap.getBoundingClientRect();
      const cr = pageEl.container.getBoundingClientRect();
      wrap.scrollTo({ top: wrap.scrollTop + (cr.top - wr.top) - 24, behavior: smooth === false ? 'auto' : 'smooth' });
    }

    /**
     * 跳转到页内区域。所有坐标都先回到 PDF 点坐标，再用“当前渲染 viewport”
     * （缩放/旋转后重建）换算；滚动偏移只在这里读取一次，不把全局偏移混入 bbox。
     * opts.text + opts.preferText：目标 bbox 只作近似，最终落点用 TextLayer Range 修正，
     * 解决 Outline Fit 目标指向页顶、闪烁落在页眉的问题。
     */
    async goToRegion(pageNum, bbox, flashSelector, options) {
      pageNum = +pageNum;
      const opts = options || {};
      const exists = this.pageEls[pageNum];
      if (!exists) { if (PR.toast) PR.toast('页码超出范围', 'warn'); return null; }
      // 第一段：粗滚到目标页，触发懒渲染
      this.scrollToPage(pageNum, false);
      const pageEl = await this.waitForPageReady(pageNum);
      if (!pageEl) return null;

      let targetBbox = bbox;
      let targetPdfRects = null;
      let snap = null;
      if (opts.text && opts.preferText && PR.TextSnap) {
        snap = PR.TextSnap.snap(pageEl, opts.text, bbox, pageEl.pageHeight, {
          allowBBoxFallback: false,
          preferContent: opts.preferContent !== false
        });
        if (snap.matched && snap.pdfRects.length) {
          targetPdfRects = snap.pdfRects;
          const boxes = targetPdfRects.map((rect) => PR.Coord.pdfRectToBbox(rect, pageEl.pageHeight));
          const x = Math.min(...boxes.map((b) => b.x));
          const y = Math.min(...boxes.map((b) => b.y));
          const x2 = Math.max(...boxes.map((b) => b.x + b.w));
          const y2 = Math.max(...boxes.map((b) => b.y + b.h));
          targetBbox = { x, y, w: x2 - x, h: y2 - y };
        }
      }

      const wrap = this.wrap;
      const wr = wrap.getBoundingClientRect();
      const cr = pageEl.container.getBoundingClientRect();
      let topOffset = 0;
      let leftOffset = 0;
      if (targetBbox) {
        const local = PR.Coord.bboxToViewport(targetBbox, pageEl.viewport, pageEl.pageHeight);
        topOffset = local.top;
        leftOffset = local.left;
      }
      // 放大后页面宽于视口：横向也要滚到目标，否则右栏引用/图注会“跳了但看不见”。
      const targetTop = Math.max(0, wrap.scrollTop + (cr.top - wr.top) + topOffset - 80);
      const targetLeft = Math.max(0, wrap.scrollLeft + (cr.left - wr.left) + leftOffset - 24);
      wrap.scrollTo({ top: targetTop, left: targetLeft, behavior: 'smooth' });
      PR.bus.emit(PR.EVT.PAGE_CHANGE, { page: pageNum });
      if (opts.awaitScroll !== false) await this.waitForScrollIdle(150, 1400);
      if (flashSelector) {
        const el = pageEl.overlay.querySelector(flashSelector) || pageEl.container.querySelector(flashSelector);
        if (el) {
          el.classList.add('flash');
          setTimeout(() => el.classList.remove('flash'), 1500);
        }
      }
      return { pageEl, bbox: targetBbox, pdfRects: targetPdfRects, snap };
    }

    async goToPdfRects(pageNum, pdfRects) {
      const pageEl = this.pageEls[pageNum];
      if (!pageEl || !pdfRects || !pdfRects.length) return this.goToRegion(pageNum, null);
      const bboxes = pdfRects.map((r) => PR.Coord.pdfRectToBbox(r, pageEl.pageHeight));
      const x = Math.min(...bboxes.map((b) => b.x));
      const y = Math.min(...bboxes.map((b) => b.y));
      const x2 = Math.max(...bboxes.map((b) => b.x + b.w));
      const y2 = Math.max(...bboxes.map((b) => b.y + b.h));
      await this.goToRegion(pageNum, { x, y, w: x2 - x, h: y2 - y });
    }

    async setScale(scale) {
      this.fitMode = 'custom';
      this.currentScale = PR.clamp(scale, 0.32, 4);
      await this.rebuild({ keepScroll: true });
    }

    async fitWidth() {
      const page = this.pages[0] || await this.pdf.getPage(1);
      this.fitMode = 'width';
      this.currentScale = this.computeFitScale(page);
      await this.rebuild({ keepScroll: true });
      this._lastWrapWidth = this.wrap.clientWidth;
    }

    async rotate() {
      this.rotation = (this.rotation + 90) % 360;
      await this.rebuild({ keepScroll: true });
    }

    getPage(n) { return this.pageEls[+n] || null; }
  }

  PR.PDFViewer = PDFViewer;
})();
