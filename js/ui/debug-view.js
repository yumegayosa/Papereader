/* ============================================================
 * Papereader · ui/debug-view.js
 * 识别调试（Block 类型/bbox/order）与引用关系调试
 * （source / confidence / TextLayer 校准 / 人工修正 / 自检）。
 * ============================================================ */
(function () {
  'use strict';

  PR.UI = PR.UI || {};

  class DebugView {
    constructor(app) {
      this.app = app;
      this.bind();
    }

    bind() {
      PR.$('#debugBtn').addEventListener('click', () => this.openLayout());
      PR.$('#citeDebugBtn').addEventListener('click', () => this.openCitation());
      PR.$('#dbgPages').addEventListener('click', (event) => {
        const block = event.target.closest('[data-dbgblock]');
        if (block) this.showBlockDetail(block.dataset.dbgblock);
      });
      PR.$('#dbgDetail').addEventListener('click', (event) => {
        const locate = event.target.closest('[data-locate-block]');
        if (locate) {
          const content = PR.state.content;
          const block = content && content.doc.blocks.find((b) => b.id === locate.dataset.locateBlock);
          if (block) {
            this.app.ui.dialogs.close();
            this.app.viewer.goToRegion(block.page, block.bbox);
          }
        }
      });
      PR.$('#cdBody').addEventListener('click', (event) => {
        const locate = event.target.closest('[data-cd-locate]');
        if (locate) { this.app.ui.dialogs.close(); this.app.citations.jumpToMarker(locate.dataset.cdLocate); return; }
        const pick = event.target.closest('[data-cd-pick]');
        if (pick) { this.armPicker(pick.dataset.cdPick); return; }
        const ignore = event.target.closest('[data-cd-ignore]');
        if (ignore) {
          const marker = this.marker(ignore.dataset.cdIgnore);
          if (marker) {
            this.app.citations.ignoreMarker(marker.id, !marker.ignored);
            this.renderCitation();
          }
        }
      });
      PR.$('#cdSaveBtn').addEventListener('click', () => this.saveTargets());
      PR.$('#cdSelfCheckBtn').addEventListener('click', () => this.selfCheck());
      PR.$('#cdRecalBtn').addEventListener('click', () => this.recalibrate());
      PR.$('#cdFallbackBtn').addEventListener('click', () => this.runFallback());
      PR.$('#cdDiagBtn').addEventListener('click', () => {
        this.app.citations.diagnose();
        PR.toast('诊断已输出到浏览器 Console（需开启 debugCitations 也会输出逐标记日志）', 'info', 4000);
      });
    }

    marker(id) {
      return (PR.state.content && PR.state.content.doc.citationMarkers || []).find((m) => m.id === id);
    }

    openLayout() {
      if (!PR.state.content) { PR.toast('请先打开文献', 'warn'); return; }
      this.renderLayout();
      this.app.ui.dialogs.open('modalDebug');
    }

    renderLayout() {
      const content = PR.state.content;
      if (!content) return;
      const layout = content.doc.layout || {};
      const check = this.app.citations.selfCheck();
      PR.$('#dbgStats').innerHTML =
        '<span class="badge badge-mock">来源 ' + PR.esc(content.source) + '</span>'
        + '<span class="badge">' + (layout.blockCount || 0) + ' 块</span>'
        + '<span class="badge">conf ' + (layout.avgConf || 0) + '</span>'
        + '<span class="badge badge-warn">' + (layout.lowConf || 0) + ' 低置信</span>'
        + '<span class="badge">' + (layout.refDuplicates || 0) + ' 重复文献</span>'
        + '<span class="badge">引用吸附 ' + (check.exact + check.manual) + '/' + check.total + '</span>'
        + '<span class="badge">' + (layout.corrections || 0) + ' 手动修正</span>';
      const types = [...new Set(content.doc.blocks.map((b) => b.type))];
      PR.$('#dbgLegend').innerHTML = types.map((t) => '<span><i style="background:' + ((PR.TYPE_META[t] || {}).color || '#999') + '"></i>' + PR.esc((PR.TYPE_META[t] || {}).label || t) + '</span>').join('');
      const scale = 0.42;
      PR.$('#dbgPages').innerHTML = content.doc.pages.map((page) => {
        const blocks = content.doc.blocks.filter((b) => b.page === page.page && b.bbox);
        const colBound = layout.colsPerPage && layout.colsPerPage[page.page] > 1
          ? '<div style="position:absolute;left:' + (page.width * scale / 2) + 'px;top:0;bottom:0;border-left:1px dashed #bbb"></div>' : '';
        return '<div class="dbg-page" style="width:' + (page.width * scale) + 'px;height:' + (page.height * scale) + 'px">' + colBound
          + blocks.map((b) => {
            const meta = PR.TYPE_META[b.type] || { color: '#999', label: b.type };
            return '<div class="dbg-block' + (b.confidence < PR.LOW_CONF ? ' low' : '') + '" data-dbgblock="' + b.id + '" style="left:' + (b.bbox.x * scale) + 'px;top:' + (b.bbox.y * scale) + 'px;width:' + (b.bbox.w * scale) + 'px;height:' + (b.bbox.h * scale) + 'px;background:' + meta.color + ';border-color:' + meta.color + '" title="#' + b.order + ' ' + meta.label + ' conf ' + Number(b.confidence).toFixed(2) + '">#' + b.order + '</div>';
          }).join('') + '</div>';
      }).join('');
      PR.$('#dbgDetail').hidden = true;
    }

    showBlockDetail(id) {
      const block = PR.state.content && PR.state.content.doc.blocks.find((b) => b.id === id);
      if (!block) return;
      const detail = PR.$('#dbgDetail');
      detail.hidden = false;
      detail.innerHTML = '<b>' + PR.esc(block.id) + '</b> · ' + PR.esc((PR.TYPE_META[block.type] || {}).label || block.type)
        + '<br>page=' + block.page + ' · order=' + block.order + ' · column=' + PR.esc(String(block.column)) + ' · confidence=' + Number(block.confidence).toFixed(2)
        + '<br>bbox={x:' + Math.round(block.bbox.x) + ', y:' + Math.round(block.bbox.y) + ', w:' + Math.round(block.bbox.w) + ', h:' + Math.round(block.bbox.h) + '}'
        + '<br>isFullWidth=' + block.isFullWidth + ' · isSidebar=' + block.isSidebar + ' · boxGroup=' + PR.esc(block.boxGroup || '—')
        + ' · captionFor=' + PR.esc(block.captionFor || '—') + ' · refNumber=' + (block.refNumber != null ? block.refNumber : '—')
        + '<br>sectionPath=' + PR.esc((block.sectionPath || []).join(' / ') || '—') + ' · manual=' + block.manual
        + '<br>text=' + PR.esc(String(block.text || '').slice(0, 160))
        + '<div style="margin-top:8px;display:flex;gap:6px"><button class="btn btn-sm" data-locate-block="' + block.id + '">在阅读区定位</button></div>';
    }

    async openCitation() {
      if (!PR.state.content) { PR.toast('请先打开文献', 'warn'); return; }
      if (PR.state.pdfDoc) {
        this.app.showLoading(PR.debugUI ? '渲染全部页面以完成 TextLayer 校准…' : '准备引用修正…');
        try {
          for (let n = 1; n <= PR.state.pdfDoc.numPages; n++) await this.app.viewer.ensurePage(n);
        } finally {
          this.app.hideLoading();
        }
        this.app.overlay.renderAll();
      }
      this.renderCitation();
      this.app.ui.dialogs.open('modalCiteDebug');
    }

    renderCitation() {
      const content = PR.state.content;
      if (!content) return;
      const markers = content.doc.citationMarkers || [];
      const citations = this.app.citations;
      citations.recompute();
      const check = citations.selfCheck();
      const sourceCounts = {};
      for (const m of markers) sourceCounts[m.source] = (sourceCounts[m.source] || 0) + 1;
      const canonicalRefs = content.doc.blocks.filter((b) => b.type === 'ref' && !b.isDuplicate);
      const refsCalibrated = canonicalRefs.filter((b) => b.refCalibrated).length;
      const renderedHotspots = markers.reduce((sum, m) => sum + (m.renderedHotspotCount || 0), 0);
      const blocked = markers.filter((m) => m.hiddenReason).length;
      PR.$('#cdStats').innerHTML =
        '<span class="badge">' + markers.length + ' 标记</span>'
        + Object.entries(sourceCounts).map(([source, count]) => '<span class="badge cd-src ' + PR.esc(source) + '">' + PR.esc(source) + ' ' + count + '</span>').join('')
        + '<span class="badge">吸附 ' + (check.exact + check.manual) + '/' + check.total + '</span>'
        + '<span class="badge badge-warn">' + check.low + ' 低置信</span>'
        + '<span class="badge badge-warn">' + check.unmatched + ' 未匹配</span>'
        + '<span class="badge">热区 ' + renderedHotspots + ' 个</span>'
        + '<span class="badge badge-warn">不生成热区 ' + blocked + '</span>'
        + '<span class="badge">参考文献锚点 ' + refsCalibrated + '/' + canonicalRefs.length + '</span>';
      PR.$('#cdBody').innerHTML = markers.map((marker) => {
        const conf = citations.effectiveConfidence(marker);
        const method = marker.snapMethod || '未校准';
        const methodLabel = marker.snapNormalized
          ? '✓ exact（空白/符号归一化）'
          : ({ exact: '✓ exact 文本匹配', manual: '✓ manual 手动', 'bbox-intersection': '△ bbox 相交', none: '✗ 未吸附' }[method] || method);
        const hiddenLabel = {
          'native-link': '原生链接（不生成热区）',
          'no-refmap': '无 refMap 映射（不生成热区）',
          'exact-text-miss': 'TextLayer 精确命中失败（不生成热区）',
          'empty-rects': '无有效矩形（不生成热区）',
          'no-target': '无目标（不生成热区）'
        }[marker.hiddenReason] || '';
        const simpleHidden = {
          'native-link': '外部链接',
          'no-refmap': '未找到目标',
          'exact-text-miss': '未生成热区',
          'empty-rects': '未生成热区',
          'no-target': '未找到目标'
        }[marker.hiddenReason] || '未生成热区';
        const status = marker.ignored ? '已忽略'
          : marker.hiddenReason ? (PR.debugUI ? hiddenLabel : simpleHidden)
            : marker.unmatched ? '未匹配'
              : marker.url ? '原生链接'
                : marker.manualGeometry ? (PR.debugUI ? '几何已校准' : '已修正位置')
                  : marker.manual ? '目标已修正'
                    : '已配对';
        const statusClass = marker.unmatched || marker.hiddenReason ? 'unmatched' : 'ok';
        return '<tr' + (marker.ignored ? ' style="opacity:.5"' : '') + '><td><b>' + PR.esc(marker.text) + '</b>' + (marker.url ? '<br><span class="muted">↗ ' + PR.esc(marker.url.slice(0, 40)) + '</span>' : '') + '</td>'
          + '<td><input class="cd-target-input" data-cd-id="' + marker.id + '" value="' + PR.esc((marker.targetRefIds || []).join(',')) + '" aria-label="引用目标编号（逗号分隔）" placeholder="如 2,3,5"></td>'
          + '<td data-debug-only><span class="cd-src ' + PR.esc(marker.source) + '">' + PR.esc(marker.source) + '</span></td>'
          + '<td data-debug-only>' + conf.toFixed(2) + '</td>'
          + '<td data-debug-only>' + methodLabel + '<br><span class="muted">' + (marker.calibrated ? 'calibrated' : 'not calibrated') + '</span></td>'
          + '<td>p.' + marker.page + (PR.debugUI ? '<br><span class="muted">' + PR.esc(marker.paragraphId || '—') + '</span>' : '') + '</td>'
          + '<td class="cd-status ' + statusClass + '">' + status
          + '<div style="margin-top:4px;display:flex;gap:4px;flex-wrap:wrap"><button class="btn btn-mini" data-cd-locate="' + marker.id + '">定位</button>'
          + '<button class="btn btn-mini" data-cd-pick="' + marker.id + '">' + (PR.debugUI ? '拾取' : '划选位置') + '</button>'
          + '<button class="btn btn-mini cd-ignore" data-cd-ignore="' + marker.id + '">' + (marker.ignored ? '恢复' : '忽略') + '</button></div></td></tr>';
      }).join('');
    }

    saveTargets() {
      const map = {};
      PR.$$('#cdBody input[data-cd-id]').forEach((input) => { map[input.dataset.cdId] = input.value; });
      this.app.citations.setMarkerTargetsBulk(map);
      this.renderCitation();
    }

    selfCheck() {
      this.app.overlay.recalibrateAll();
      const check = this.app.citations.selfCheck();
      this.renderCitation();
      PR.toast('自检：' + check.total + ' 个标记；exact ' + check.exact + ' / manual ' + check.manual + ' / bbox ' + check.bbox + ' / none ' + check.none + '；低置信 ' + check.low + '，未匹配 ' + check.unmatched, check.none ? 'warn' : 'success', 6000);
    }

    recalibrate() {
      const check = this.app.overlay.recalibrateAll();
      this.renderCitation();
      PR.toast('已按当前 TextLayer 重新吸附：' + (check.exact + check.manual) + '/' + check.total + ' 个标记命中', 'success', 3200);
    }

    runFallback() {
      if (!PR.state.content) return;
      const before = (PR.state.content.doc.citationMarkers || []).filter((m) => m.source !== 'author_year').length;
      this.app.citations.build(PR.state.content.doc);
      this.app.overlay.renderAll();
      this.app.persistContent();
      this.renderCitation();
      this.app.ui.infoPanel.render();
      const after = this.app.citations.authorMarkers.length;
      PR.toast('已按参考文献字典重建 author-year 引用：' + after + ' 个校验通过标记；原有非字典标记 ' + before + ' 个。', 'success', 4200);
    }

    armPicker(markerId) {
      const marker = this.marker(markerId);
      if (!marker) return;
      PR.state.citationPick = markerId;
      this.app.ui.dialogs.close();
      this.app.ui.pickBar.show(marker);
      this.app.overlay.renderAll();
      PR.toast('请在原文中划选引用标记「' + marker.text + '」的正确文字位置', 'info', 5000);
    }

    refreshIfOpen() {
      const overlay = PR.$('#modalOverlay');
      if (!overlay.classList.contains('open')) return;
      if (PR.$('#modalCiteDebug').style.display !== 'none') this.renderCitation();
      if (PR.$('#modalDebug').style.display !== 'none') this.renderLayout();
    }
  }

  PR.UI.DebugView = DebugView;
})();
