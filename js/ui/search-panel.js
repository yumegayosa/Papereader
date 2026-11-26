/* ============================================================
 * Papereader · ui/search-panel.js
 * 左栏双轨检索 UI：输入路由、来源切换、结果卡片、缓存/降级信息。
 * 所有网络与归一化在 SearchService；本模块只负责交互与渲染。
 * ============================================================ */
(function () {
  'use strict';

  PR.UI = PR.UI || {};

  const SOURCE_META = {
    arxiv: { icon: 'a', label: 'arXiv', cls: 'arxiv' },
    crossref: { icon: 'C', label: 'Crossref', cls: 'crossref' },
    semantic: { icon: 'S2', label: 'Semantic Scholar', cls: 'semantic' },
    general: { icon: 'G', label: '通用网页', cls: 'general' },
    link: { icon: '↗', label: '链接', cls: 'link' },
    ai: { icon: 'AI', label: 'AI 推荐', cls: 'ai' },
    mock: { icon: 'M', label: 'Mock', cls: 'mock' },
    other: { icon: '·', label: '来源', cls: 'other' }
  };

  class SearchPanel {
    constructor(app) {
      this.app = app;
      this.items = [];
      this.seq = 0;
      this.timer = null;
      this.aiLookupSummary = null;
      this.bind();
      this.populateFolders();
      this.updateRoute();
      this.renderStatus({ items: [], warnings: ['输入 DOI、关键词或论文 URL 开始检索。'], tracks: [], route: 'empty' });
    }

    bind() {
      const input = PR.$('#ssQuery');
      input.addEventListener('input', () => {
        this.aiLookupSummary = null;
        this.onInput();
      });
      input.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') {
          event.preventDefault();
          this.doSearch();
        }
      });
      PR.$('#ssSearchBtn').addEventListener('click', () => this.doSearch());
      PR.$('#ssAiFindBtn').addEventListener('click', () => this.aiLookup());
      PR.$('#ssSource').addEventListener('change', () => this.updateRoute());
      PR.$('#ssPdfOnly').addEventListener('change', () => {
        if (this.query()) this.doSearch();
      });
      PR.$('#ssResults').addEventListener('click', (event) => {
        if (event.target.closest('a[data-ext]')) return; // DOI/外链使用原生 target=_blank
        const save = event.target.closest('[data-ss-save]');
        if (save) { event.stopPropagation(); this.saveItem(+save.dataset.ssSave); return; }
        const card = event.target.closest('[data-ss-index]');
        if (card) this.openItem(+card.dataset.ssIndex);
      });
      PR.$('#ssStatus').addEventListener('click', (event) => {
        if (event.target.closest('[data-ss-settings]')) this.app.ui.dialogs.openSettings();
      });
      PR.$('#ssResults').addEventListener('keydown', (event) => {
        if (event.target.closest('button, a')) return;
        const card = event.target.closest('[data-ss-index]');
        if (card && (event.key === 'Enter' || event.key === ' ')) {
          event.preventDefault();
          this.openItem(+card.dataset.ssIndex);
        }
      });
      PR.bus.on(PR.EVT.DOCUMENT_CHANGED, () => this.populateFolders());
    }

    query() { return String(PR.$('#ssQuery').value || '').trim(); }

    focus() {
      this.populateFolders();
      setTimeout(() => PR.$('#ssQuery').focus(), 40);
    }

    populateFolders() {
      const select = PR.$('#ssFolder');
      if (!select) return;
      const current = select.value;
      select.innerHTML = this.app.ui.libraryPanel.folderOptions(current);
      if (!current) select.value = this.app.ui.libraryPanel.currentFolder() || '';
    }

    onInput() {
      this.updateRoute();
      clearTimeout(this.timer);
      const q = this.query();
      if (!q) return;
      const detected = this.app.search.detect(q);
      // DOI / URL 自动查；关键词在 750ms 防抖后查；Enter/按钮可立即查。
      this.timer = setTimeout(() => {
        if (this.query() === q && (detected.type !== 'query' || q.length >= 3)) this.doSearch();
      }, 750);
    }

    updateRoute() {
      const route = this.app.search.detect(this.query());
      const el = PR.$('#ssRoute');
      if (!el) return;
      if (!this.query()) { el.textContent = '自动识别：DOI / 论文链接 / 关键词'; el.className = 'ss-route'; return; }
      if (route.type === 'doi') { el.textContent = '识别为 DOI → Crossref / Semantic Scholar 查询'; el.className = 'ss-route doi'; }
      else if (route.type === 'url') { el.textContent = '识别为论文链接 → 直接生成外部链接卡片'; el.className = 'ss-route url'; }
      else { el.textContent = '关键词 → 学术轨 + 通用轨合并去重'; el.className = 'ss-route query'; }
    }

    async aiLookup() {
      const q = this.query();
      if (!q) { PR.toast('请先输入自然语言检索需求', 'warn'); return; }
      clearTimeout(this.timer);
      const seq = ++this.seq;
      const btn = PR.$('#ssAiFindBtn');
      const box = PR.$('#ssStatus');
      btn.disabled = true;
      box.className = 'ss-status loading';
      box.innerHTML = '<span class="spin"></span> AI 推荐文献，并调用 Crossref / Semantic Scholar 逐条校验…';
      try {
        const rec = await this.app.ai.recommendPapers(q);
        if (seq !== this.seq) return;
        if (!rec.items.length) {
          this.items = [];
          this.aiLookupSummary = null;
          this.renderResults();
          this.renderStatus({ items: [], warnings: [rec.error || 'AI 未返回可解析的论文 JSON'], tracks: [], route: 'query', aiLookup: true });
          const status = PR.$('#ssStatus');
          if (status) {
            status.innerHTML += '<div class="ss-guide">请先在「设置 → AI 服务」配置 Base URL / Key / 模型。'
              + '<button class="btn btn-sm" type="button" data-ss-settings>打开 AI 设置</button></div>';
          }
          return;
        }
        const verified = await this.app.search.verifyAiPapers(rec.items);
        if (seq !== this.seq) return;
        this.items = verified;
        const verifiedCount = verified.filter((item) => item.verified !== false).length;
        this.aiLookupSummary = {
          recommended: verified.length,
          verified: verifiedCount,
          unverified: verified.length - verifiedCount
        };
        this.renderResults();
        this.renderStatus({
          items: verified,
          warnings: this.aiLookupSummary.unverified
            ? [this.aiLookupSummary.unverified + ' 条 AI 推荐未通过真实 API 校验，已标记为「AI 提供，未校验」，不可点击、不可保存。']
            : [],
          tracks: [
            { name: 'AI 推荐', ok: true, count: verified.length },
            { name: '真实 API 复核', ok: true, count: verifiedCount }
          ],
          route: 'query',
          aiLookup: true
        });
        PR.toast('AI 推荐 ' + verified.length + ' 篇，真实校验通过 ' + verifiedCount + ' 篇', verifiedCount ? 'success' : 'warn', 4500);
      } catch (err) {
        if (seq !== this.seq) return;
        this.items = [];
        this.renderResults();
        this.renderStatus({ items: [], warnings: ['AI 文献查找失败：' + (err.message || '网络或接口错误')], tracks: [], route: 'query', aiLookup: true });
      } finally {
        if (seq === this.seq) btn.disabled = false;
      }
    }

    async doSearch() {
      const q = this.query();
      if (!q) { PR.toast('请输入 DOI、关键词或论文 URL', 'warn'); return; }
      clearTimeout(this.timer);
      const seq = ++this.seq;
      const source = PR.$('#ssSource').value;
      const fileType = PR.$('#ssPdfOnly').checked ? 'pdf' : '';
      PR.$('#ssSearchBtn').disabled = true;
      this.renderStatus({ loading: true, route: this.app.search.detect(q).type });
      try {
        const result = await this.app.search.search(q, { source, fileType });
        if (seq !== this.seq) return;
        this.items = result.items || [];
        this.renderResults();
        this.renderStatus(result);
        if (result.items && result.items.length) {
          PR.$('#ssStatus').dataset.count = String(result.items.length);
        }
      } catch (err) {
        if (seq !== this.seq) return;
        this.items = [];
        this.renderResults();
        this.renderStatus({ items: [], warnings: ['检索失败：' + (err && err.message ? err.message : '网络错误')], tracks: [] });
      } finally {
        if (seq === this.seq) PR.$('#ssSearchBtn').disabled = false;
      }
    }

    renderStatus(result) {
      const box = PR.$('#ssStatus');
      if (!box) return;
      if (result.loading) {
        box.innerHTML = '<span class="spin"></span> 检索中… arXiv / Crossref / Semantic Scholar' + (this.proxyConfigured() ? ' / 通用代理' : '') + '（请稍候）';
        box.className = 'ss-status loading';
        return;
      }
      const parts = [];
      if (result.cached) parts.push('<span class="ss-chip">缓存命中</span>');
      if (result.route === 'doi') parts.push('<span class="ss-chip">DOI 路由</span>');
      if (result.route === 'url') parts.push('<span class="ss-chip">URL 直达</span>');
      if (result.mock) parts.push('<span class="ss-chip warn">Mock 示例</span>');
      if (result.aiLookup && this.aiLookupSummary) {
        parts.push('<span class="ss-chip">AI 推荐 ' + this.aiLookupSummary.recommended + '</span>');
        parts.push('<span class="ss-chip ok">真实校验 ' + this.aiLookupSummary.verified + '</span>');
        if (this.aiLookupSummary.unverified) {
          parts.push('<span class="ss-chip warn">未校验 ' + this.aiLookupSummary.unverified + '</span>');
        }
      }
      if (result.items && result.items.length) parts.push('<span class="ss-chip ok">' + result.items.length + ' 条结果</span>');
      if (parts.length) box.innerHTML = parts.join(' ');
      else box.innerHTML = '';
      box.className = 'ss-status';
      if (result.warnings && result.warnings.length) {
        box.innerHTML += '<div class="ss-warnings">' + result.warnings.map((w) => '<div>⚠ ' + PR.esc(w) + '</div>').join('') + '</div>';
        if (/网络|CORS|HTTP|超时|失败|限流|代理|配额/i.test(result.warnings.join(' '))) {
          box.innerHTML += '<div class="ss-guide">arXiv / Semantic Scholar 直连失败时会自动尝试内置 CORS 代理；仍失败时，请在「设置 → 网络与 API」配置自定义代理或 Semantic Scholar API Key。'
            + '<button class="btn btn-sm" type="button" data-ss-settings>打开网络设置</button>'
            + '<a class="btn btn-sm" href="https://www.semanticscholar.org/product/api#api-key-form" target="_blank" rel="noopener noreferrer">申请 S2 Key ↗</a></div>';
        }
      }
      if (result.tracks && result.tracks.length) {
        box.innerHTML += '<div class="ss-tracks">' + result.tracks.map((t) => '<span class="' + (t.ok ? 'ok' : 'bad') + '">' + PR.esc(t.name) + (t.ok ? ' · ' + t.count : ' · 失败') + '</span>').join('') + '</div>';
      }
    }

    renderResults() {
      const box = PR.$('#ssResults');
      if (!box) return;
      if (!this.items.length) {
        box.innerHTML = '<div class="empty">暂无结果。可更换关键词、切换来源，或在设置中配置通用搜索代理。</div>';
        return;
      }
      box.innerHTML = this.items.map((item, index) => {
        const meta = SOURCE_META[item.sourceKey] || SOURCE_META.other;
        const sources = (item.sources || [item.source]).filter(Boolean);
        const sourceChips = [...new Set(sources)].map((s) => '<span class="ss-source">' + PR.esc(s) + '</span>').join('');
        const unverifiedAi = item.isAiRecommendation && item.verified === false;
        const link = unverifiedAi ? '' : (item.url || (item.doi ? 'https://doi.org/' + item.doi : ''));
        const doiLabel = item.doi ? 'DOI: ' + PR.esc(item.doi) : '打开链接';
        const aiBadge = item.isAiRecommendation
          ? '<span class="ss-ai-badge ' + (unverifiedAi ? 'bad' : 'ok') + '">' + (unverifiedAi ? 'AI 提供 · 未校验' : 'AI 推荐 · 真实 API 已验证') + '</span>'
          : '';
        const claimedDoi = unverifiedAi && item.claimedDoi
          ? '<span class="muted">AI 声称 DOI：' + PR.esc(item.claimedDoi) + '（未校验，不可点击）</span>' : '';
        const actions = unverifiedAi
          ? '<span class="muted">未通过 Crossref / Semantic Scholar 校验，已禁用跳转与保存</span>'
          : '<button class="btn btn-sm" data-ss-save="' + index + '" type="button">保存到文献库</button><span class="muted">保存时校验 %PDF- 与 OA 全文；无全文则只存元数据</span>';
        return '<article class="ss-card' + (item.isMock ? ' mock' : '') + (unverifiedAi ? ' ai-unverified' : '') + '" data-ss-index="' + index + '" tabindex="0" role="link" aria-label="' + PR.esc(item.title) + '">'
          + '<div class="ss-card-head"><span class="ss-source-icon ' + meta.cls + '">' + meta.icon + '</span>'
          + '<div class="ss-card-title">' + PR.esc(item.title || '(无标题)') + (!unverifiedAi ? '<span class="ss-open">打开 ↗</span>' : '') + '</div></div>'
          + '<div class="ss-card-meta">' + PR.esc(item.authors || '未知作者') + ' · ' + PR.esc(item.year || '—') + ' ' + aiBadge + '</div>'
          + '<div class="ss-card-meta">' + sourceChips + (link ? '<a class="ss-doi-link" href="' + PR.esc(link) + '" target="_blank" rel="noopener noreferrer" data-ext="1">' + doiLabel + ' ↗</a>' : '') + claimedDoi + '</div>'
          + '<div class="ss-card-actions">' + actions + '</div>'
          + '</article>';
      }).join('');
    }

    openItem(index) {
      const item = this.items[index];
      if (!item) return;
      if (item.isAiRecommendation && item.verified === false) {
        PR.toast('该条目未通过真实 API 校验，没有可点击链接', 'warn', 3500);
        return;
      }
      if (!item.url || !/^https?:\/\//i.test(item.url)) { PR.toast('该结果没有可打开链接', 'warn'); return; }
      window.open(item.url, '_blank', 'noopener,noreferrer');
    }

    async saveItem(index) {
      const item = this.items[index];
      if (!item) return;
      if (item.isAiRecommendation && item.verified === false) {
        PR.toast('未校验的 AI 条目已禁用保存，避免生成伪造文献记录', 'warn', 3500);
        return;
      }
      const folderId = PR.$('#ssFolder').value || null;
      try {
        await this.app.library.saveSearchResult(item, folderId, this.query());
        this.app.ui.libraryPanel.render();
      } catch (err) {
        PR.toast('保存失败：' + (err.message || err), 'error');
      }
    }

    proxyConfigured() {
      return !!(PR.settings && String(PR.settings.searchProxyUrl || '').trim());
    }
  }

  PR.UI.SearchPanel = SearchPanel;
})();
