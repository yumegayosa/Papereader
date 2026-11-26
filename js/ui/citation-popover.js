/* ============================================================
 * Papereader · ui/citation-popover.js
 * 复合引用目标列表 / 低置信确认 / 未匹配修正入口。
 * 热区由 OverlayManager 绘制，本模块只负责弹出与路由调用。
 * ============================================================ */
(function () {
  'use strict';

  PR.UI = PR.UI || {};

  class CitationPopover {
    constructor(app) {
      this.app = app;
      this.marker = null;
      this.el = PR.$('#citePopover');
      this.bind();
    }

    bind() {
      this.el.addEventListener('click', (event) => {
        const jump = event.target.closest('[data-jump-ref]');
        if (jump) {
          this.app.citations.jumpToRef(+jump.dataset.jumpRef, this.marker ? this.marker.id : null);
          this.close();
          return;
        }
        const target = event.target.closest('[data-action]');
        if (!target) return;
        const action = target.dataset.action;
        if (action === 'debug') { this.close(); this.app.citations.openDebug(); }
        if (action === 'ignore' && this.marker) {
          this.app.citations.ignoreMarker(this.marker.id, true);
          this.close();
        }
        if (action === 'locate') {
          this.app.citations.jumpToMarker(this.marker.id);
          this.close();
        }
      });
      document.addEventListener('pointerdown', (event) => {
        if (this.el.style.display !== 'block') return;
        if (this.el.contains(event.target) || (event.target.closest && event.target.closest('.cite-hot'))) return;
        this.close();
      });
      document.addEventListener('keydown', (event) => {
        if (event.key === 'Escape') this.close();
      });
    }

    show(marker, anchorEl, targets, options) {
      const opts = options || {};
      this.marker = marker;
      const entry = this.app.citations.resolve(marker.id);
      const compound = targets.length > 1;
      const source = marker.source || 'unknown';
      const conf = this.app.citations.effectiveConfidence(marker);
      const debugBadges = PR.debugUI
        ? '<span class="cp-badge ' + PR.esc(source) + '">' + PR.esc(source) + '</span>'
          + '<span class="cp-badge">conf ' + conf.toFixed(2) + '</span>'
        : '';
      const head = '<div class="cp-head"><span class="cp-text">' + PR.esc(marker.text) + '</span>'
        + debugBadges
        + (compound ? '<span class="cp-badge">复合 ' + targets.length + ' 条</span>' : '')
        + '</div>';
      const noteParts = [];
      if (opts.confirm) noteParts.push('请核对目标后再跳转，也可以忽略该标记。');
      if (compound) noteParts.push('复合引用：共 ' + targets.length + ' 条。点击任一短名，跳转到对应参考文献，不会只取第一个。');
      const note = noteParts.length ? '<div class="cp-note">' + noteParts.join('<br>') + '</div>' : '';
      const rows = targets.map((target) => {
        const firstAuthor = String(target.ref.authors || '').split(/[,;，；]/)[0].trim();
        const shortName = (firstAuthor || target.ref.title || '未知作者') + ' · ' + (target.ref.year || '—');
        return '<button data-jump-ref="' + target.number + '"><span style="display:flex;gap:7px;align-items:baseline">'
          + '<b style="flex:none">[' + target.number + ']</b>'
          + '<span style="min-width:0"><span class="cp-short">' + PR.esc(shortName) + '</span>'
          + '<span class="cp-ref-title">' + PR.esc(target.ref.title || target.ref.rawText || ('参考文献 ' + target.number)) + '</span>'
          + '<span class="cp-ref-title">第 ' + target.page + ' 页</span></span></span></button>';
      }).join('');
      const actions = '<div class="cp-actions">'
        + '<button class="btn btn-sm" data-action="locate">定位热区</button>'
        + '<button class="btn btn-sm" data-action="debug">' + (PR.debugUI ? '引用调试' : '修正引用') + '</button>'
        + (opts.confirm || !entry || !entry.resolved ? '<button class="btn btn-sm" data-action="ignore">忽略此标记</button>' : '')
        + '</div>';
      this.el.innerHTML = head + note + '<div class="cp-scroll">' + rows + '</div>' + actions;
      this.el.style.display = 'block';
      const rect = anchorEl.getBoundingClientRect();
      const width = this.el.offsetWidth || 280;
      const height = this.el.offsetHeight || 200;
      this.el.style.left = PR.clamp(rect.left + rect.width / 2 - width / 2, 8, window.innerWidth - width - 8) + 'px';
      let top = rect.bottom + 7;
      if (top + height > window.innerHeight - 8) top = rect.top - height - 7;
      this.el.style.top = Math.max(8, top) + 'px';
      const first = this.el.querySelector('[data-jump-ref]');
      if (first) first.focus();
    }

    showUnmatched(marker, anchorEl) {
      this.marker = marker;
      const debugBadges = PR.debugUI
        ? '<span class="cp-badge fallback_regex">未匹配</span>'
          + '<span class="cp-badge">conf ' + this.app.citations.effectiveConfidence(marker).toFixed(2) + '</span>'
        : '';
      this.el.innerHTML = '<div class="cp-head"><span class="cp-text">' + PR.esc(marker.text) + '</span>'
        + debugBadges + '</div>'
        + '<div class="cp-note">该标记没有可解析的参考文献编号。可以修改目标编号，或忽略此标记。</div>'
        + '<div class="cp-actions"><button class="btn btn-sm" data-action="debug">' + (PR.debugUI ? '打开引用调试' : '修正引用') + '</button><button class="btn btn-sm" data-action="ignore">忽略此标记</button></div>';
      this.el.style.display = 'block';
      const rect = anchorEl.getBoundingClientRect();
      const width = this.el.offsetWidth || 280;
      const height = this.el.offsetHeight || 150;
      this.el.style.left = PR.clamp(rect.left, 8, window.innerWidth - width - 8) + 'px';
      let top = rect.bottom + 7;
      if (top + height > window.innerHeight - 8) top = rect.top - height - 7;
      this.el.style.top = Math.max(8, top) + 'px';
    }

    close() {
      this.el.style.display = 'none';
      this.marker = null;
    }
  }

  PR.UI.CitationPopover = CitationPopover;
})();
