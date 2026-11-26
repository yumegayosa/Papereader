/* ============================================================
 * Papereader · ui/info-panel.js
 * 基本信息：元数据（标注来源）、标签、文件夹、进度、解析质量摘要。
 * 元数据提取规则在 MetadataService，不在此处重算。
 * ============================================================ */
(function () {
  'use strict';

  PR.UI = PR.UI || {};

  class InfoPanel {
    constructor(app) {
      this.app = app;
      this.bind();
    }

    bind() {
      PR.$('#infoForm').addEventListener('submit', (event) => {
        event.preventDefault();
        this.save();
      });
      PR.$('#lowConfList').addEventListener('click', (event) => {
        const item = event.target.closest('[data-lowblock]');
        if (!item) return;
        const block = PR.state.content && PR.state.content.doc.blocks.find((b) => b.id === item.dataset.lowblock);
        if (block) this.app.viewer.goToRegion(block.page, block.bbox);
        this.app.ui.closeDrawers();
      });
      PR.bus.on(PR.EVT.DOCUMENT_CHANGED, () => this.render());
      PR.bus.on(PR.EVT.PAGE_RENDERED, () => {
        if (PR.state.currentId) this.renderLayoutSummary();
      });
    }

    render() {
      const paper = this.app.library.paper(PR.state.currentId);
      const content = PR.state.content;
      if (!paper || !content) {
        PR.$('#infoEmpty').style.display = 'block';
        PR.$('#infoBody').hidden = true;
        return;
      }
      PR.$('#infoEmpty').style.display = 'none';
      PR.$('#infoBody').hidden = false;
      PR.$('#fTitle').value = paper.title || '';
      PR.$('#fAuthors').value = paper.authors || '';
      PR.$('#fYear').value = paper.year || '';
      PR.$('#fStatus').value = paper.status || '未读';
      PR.$('#fSource').value = paper.source || '';
      PR.$('#fDoi').value = paper.doi || '';
      PR.$('#fUrl').value = paper.url || '';
      PR.$('#fTags').value = (paper.tags || []).join(', ');
      PR.$('#fFolder').innerHTML = this.app.ui.libraryPanel.folderOptions(paper.folderId);
      PR.$('#infoKeywords').innerHTML = (paper.keywords || []).map((k) => '<span class="kw-chip">' + PR.esc(k) + '</span>').join('') || '<span class="muted">无关键词</span>';
      const typeNames = { sample: '内置复杂版面示例（占位）', pdf: 'PDF 原版式', text: '文本导入（生成 PDF）', web: '网页检索快照（Mock）' };
      PR.$('#infoType').textContent = typeNames[paper.type] || paper.type || '—';
      this.renderMetadataSource(paper, content);
      this.renderLayoutSummary();
      this.updateProgress(paper.progress || 0);
    }

    renderMetadataSource(paper, content) {
      const meta = (content.doc && content.doc.metadata) || {};
      const source = paper.metadataSource || meta.source || 'spatial';
      if (!PR.debugUI) {
        const label = source === 'manual' ? '手动编辑'
          : source === 'backend' ? '解析服务'
            : source === 'web-mock' ? '网页检索示例' : '自动识别';
        const note = source === 'manual'
          ? '你在基本信息中修改并保存。'
          : '如标题或作者不正确，可在下方手动修正。';
        PR.$('#metaSource').innerHTML = '元数据来源：<b>' + PR.esc(label) + '</b><br><span class="muted">' + PR.esc(note) + '</span>';
        return;
      }
      let label = '版面空间推断';
      let detail = '标题取首页上半区最大字号块；作者取标题下方较小字号块；未使用第一段正文。';
      let cls = 'badge-warn';
      if (source === 'backend') {
        label = '后端解析服务';
        detail = '由 Docling/MinerU 等解析服务返回的 metadata。';
        cls = 'badge-mock';
      } else if (source === 'web-mock') {
        label = '网页检索 Mock 元信息';
        detail = '来自 Mock 检索结果，仅用于演示；不是真实原文。';
        cls = 'badge-warn';
      } else if (source === 'manual') {
        label = '用户手动编辑';
        detail = '用户在基本信息面板中修改并保存。';
        cls = 'badge';
      }
      const conf = meta.confidence != null ? Number(meta.confidence).toFixed(2) : (source === 'backend' ? '0.99' : '0.76');
      const evidence = meta.evidence && meta.evidence.rule ? ' · 规则：' + meta.evidence.rule : '';
      PR.$('#metaSource').innerHTML = '元数据来源：<b>' + PR.esc(label) + '</b> <span class="badge ' + cls + '">conf ' + conf + '</span><br>'
        + PR.esc(detail) + PR.esc(evidence) + '<br><span class="muted">若标题/作者不正确，可在下方表单手动修正。</span>';
    }

    renderLayoutSummary() {
      const content = PR.state.content;
      if (!content || !PR.debugUI) return;
      const layout = content.doc.layout || {};
      const check = this.app.citations.selfCheck();
      const cols = Object.values(layout.colsPerPage || {});
      PR.$('#infoLayoutSrc').textContent = content.source || '';
      PR.$('#layoutStats').innerHTML =
        '<div class="stat-card"><div class="sv">' + (layout.blockCount || 0) + '</div><div class="sl">识别块</div></div>'
        + '<div class="stat-card"><div class="sv">' + (layout.avgConf || 0) + '</div><div class="sl">平均置信度</div></div>'
        + '<div class="stat-card"><div class="sv">' + (cols.length ? Math.max(...cols) : 1) + '</div><div class="sl">最大栏数</div></div>'
        + '<div class="stat-card"><div class="sv">' + (check.exact + check.manual) + '/' + check.total + '</div><div class="sl">引用已吸附</div></div>'
        + '<div class="stat-card"><div class="sv">' + (layout.refDuplicates || 0) + '</div><div class="sl">重复参考文献</div></div>'
        + '<div class="stat-card"><div class="sv">' + (layout.lowConf || 0) + '</div><div class="sl">低置信块</div></div>';
      PR.$('#layoutSummaryLine').textContent = '解析段（Docling/MinerU + GROBID）→ 消费段（统一 Block）→ 三层叠加渲染。引用来源：'
        + Object.entries(layout.citationSources || {}).map(([k, v]) => k + ' ' + v).join(' / ')
        + '。人工修正 ' + (layout.corrections || 0) + ' 处。';
      const low = content.doc.blocks.filter((b) => b.confidence < PR.LOW_CONF).slice(0, 6);
      PR.$('#lowConfList').innerHTML = low.map((b) =>
        '<div class="lowconf-item" data-lowblock="' + b.id + '">⚠ ' + PR.esc((PR.TYPE_META[b.type] || {}).label || b.type)
        + ' · conf ' + Number(b.confidence).toFixed(2) + ' · p.' + b.page + ' · ' + PR.esc(String(b.text || '').slice(0, 26)) + '…</div>'
      ).join('') || '<span class="muted">无低置信度块。</span>';
    }

    updateProgress(pct) {
      const value = PR.clamp(Math.round(pct || 0), 0, 100);
      PR.$('#infoProgressText').textContent = value + '%';
      PR.$('#infoProgressFill').style.width = value + '%';
    }

    save() {
      if (!PR.state.currentId) return;
      const patch = {
        title: PR.$('#fTitle').value.trim(),
        authors: PR.$('#fAuthors').value.trim(),
        year: PR.$('#fYear').value.trim(),
        status: PR.$('#fStatus').value,
        source: PR.$('#fSource').value.trim(),
        doi: PR.$('#fDoi').value.trim(),
        url: PR.$('#fUrl').value.trim(),
        tags: PR.$('#fTags').value.split(/[,，]/).map((t) => t.trim()).filter(Boolean),
        folderId: PR.$('#fFolder').value || null,
        metadataSource: 'manual'
      };
      PR.Store.updatePaper(PR.state.currentId, patch);
      PR.$('#paperTitle').textContent = patch.title || '未打开文献';
      this.app.ui.libraryPanel.render();
      this.render();
      PR.toast('元信息已保存（标记为手动编辑）', 'success');
    }
  }

  PR.UI.InfoPanel = InfoPanel;
})();
