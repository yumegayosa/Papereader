/* ============================================================
 * Papereader · ui/library-panel.js
 * 左栏文献库：文件夹树、文献列表、拖拽/菜单、目录、网页检索。
 * 只做 UI 与筛选；数据读写委托给 LibraryService。
 * ============================================================ */
(function () {
  'use strict';

  PR.UI = PR.UI || {};

  class LibraryPanel {
    constructor(app) {
      this.app = app;
      this.dropdown = null;
      this.searchCache = [];
      this.bind();
      this.render();
    }

    folderOptions(selectedId, includeRoot) {
      const folders = this.app.library.folders();
      let html = includeRoot === false ? '' : '<option value="">未分类</option>';
      const walk = (parentId, depth) => {
        for (const folder of folders.filter((f) => f.parentId === parentId)) {
          html += '<option value="' + folder.id + '"' + (folder.id === selectedId ? ' selected' : '') + '>'
            + '&nbsp;'.repeat(depth * 3) + PR.esc(folder.name) + '</option>';
          walk(folder.id, depth + 1);
        }
      };
      walk(null, 0);
      return html;
    }

    render() {
      this.renderFolders();
      this.renderPapers();
      this.renderLocalFolderActions();
      const folderSelect = PR.$('#searchSaveFolder');
      if (folderSelect) folderSelect.innerHTML = this.folderOptions(this.currentFolder());
    }

    renderLocalFolderActions() {
      const folder = this.app.library.folders().find((item) => item.id === PR.state.libFolder);
      const syncBtn = PR.$('#syncLocalFolderBtn');
      const status = PR.$('#localFolderStatus');
      const importBtn = PR.$('#importLocalFolderBtn');
      if (importBtn) {
        importBtn.disabled = !this.app.folderSync.supported();
        importBtn.title = this.app.folderSync.supported()
          ? '选择本地文件夹，同步第一层 PDF / TXT / Markdown'
          : '当前浏览器不支持本地文件夹同步';
      }
      if (!syncBtn || !status) return;
      const linked = folder && folder.local;
      syncBtn.hidden = !linked;
      status.hidden = !linked;
      if (!linked) {
        status.textContent = '';
        return;
      }
      const local = folder.local;
      const name = local.rootName || folder.name;
      if (local.status === 'syncing') {
        status.textContent = '正在同步「' + name + '」…';
        return;
      }
      if (local.status === 'permission') {
        status.textContent = '需要重新授权本地文件夹；点击「同步文件夹」继续。';
        return;
      }
      if (local.status === 'error') {
        status.textContent = '同步失败：' + (local.error || '点击「同步文件夹」重试');
        return;
      }
      const time = local.lastSyncAt
        ? new Date(local.lastSyncAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })
        : '';
      status.textContent = '本地文件夹「' + name + '」' + (time ? ' · 上次同步 ' + time : ' · 等待同步');
    }

    renderFolders() {
      const papers = this.app.library.papers;
      const count = (id) => {
        if (id === 'all') return papers.length;
        if (id === 'uncat') return papers.filter((p) => !p.folderId).length;
        return papers.filter((p) => p.folderId === id).length;
      };
      const node = (id, name, icon, extra) => '<li><div class="folder-node' + (PR.state.libFolder === id ? ' active' : '') + '" data-folder="' + id + '" role="button" tabindex="0" aria-pressed="' + String(PR.state.libFolder === id) + '">'
        + icon + ' ' + PR.esc(name) + '<span class="f-count">' + count(id) + '</span></div>' + (extra || '') + '</li>';
      let html = node('all', '全部文献', '📚') + node('uncat', '未分类', '📄');
      const walk = (parentId) => {
        let out = '';
        for (const folder of this.app.library.folders().filter((f) => f.parentId === parentId)) {
          const children = walk(folder.id);
          const localBadge = folder.local
            ? '<span class="folder-local-badge" title="与本地文件夹双向同步">'
              + (folder.local.status === 'permission' ? '需授权'
                : folder.local.status === 'syncing' ? '同步中'
                  : folder.local.status === 'error' ? '同步失败' : '本地')
              + '</span>'
            : '';
          out += '<li><div class="folder-node' + (PR.state.libFolder === folder.id ? ' active' : '') + '" data-folder="' + folder.id + '" role="button" tabindex="0" aria-pressed="' + String(PR.state.libFolder === folder.id) + '">📁 ' + PR.esc(folder.name) + localBadge + '<span class="f-count">' + count(folder.id) + '</span></div>'
            + (children ? '<ul class="folder-children">' + children + '</ul>' : '') + '</li>';
        }
        return out;
      };
      html += walk(null);
      PR.$('#folderTree').innerHTML = html;
    }

    filteredPapers() {
      const query = (PR.$('#libSearch').value || '').toLowerCase();
      const status = PR.$('#libStatusFilter').value;
      const sort = PR.$('#libSort').value;
      const folder = PR.state.libFolder;
      const list = this.app.library.papers.filter((paper) => {
        if (folder === 'uncat' && paper.folderId) return false;
        if (folder !== 'all' && folder !== 'uncat' && paper.folderId !== folder) return false;
        if (status && paper.status !== status) return false;
        if (query) {
          const hay = ((paper.title || '') + ' ' + (paper.authors || '') + ' ' + (paper.tags || []).join(' ')).toLowerCase();
          if (!hay.includes(query)) return false;
        }
        return true;
      });
      list.sort((a, b) => {
        if (sort === 'title') return String(a.title || '').localeCompare(String(b.title || ''));
        if (sort === 'year') return String(b.year || '').localeCompare(String(a.year || ''));
        if (sort === 'status') return String(a.status || '').localeCompare(String(b.status || ''));
        return (b.createdAt || 0) - (a.createdAt || 0);
      });
      return list;
    }

    renderPapers() {
      const list = this.filteredPapers();
      PR.$('#paperCount').textContent = list.length + ' 篇';
      PR.$('#paperList').innerHTML = list.map((paper) => {
        const metaSource = PR.debugUI && paper.metadataSource === 'spatial'
          ? '<span class="conf-chip low" title="前端版面空间推断，请核对">元数据:空间</span>'
          : PR.debugUI && paper.metadataSource === 'backend'
            ? '<span class="conf-chip" title="后端解析返回">元数据:后端</span>' : '';
        return '<div class="paper-item' + (paper.id === PR.state.currentId ? ' active' : '') + '" data-paper="' + paper.id + '" draggable="true" role="button" tabindex="0" aria-label="打开文献 ' + PR.esc(paper.title) + '">'
          + '<button class="icon-btn paper-menu-btn" data-menu="' + paper.id + '" aria-label="文献菜单">⋯</button>'
          + '<div class="paper-title">' + PR.esc(paper.title || '无标题') + '</div>'
          + '<div class="paper-meta"><span class="status-dot status-' + PR.esc(paper.status || '未读') + '"></span>' + PR.esc(paper.authors || '未知作者') + ' · ' + PR.esc(paper.year || '—') + (paper.type === 'sample' ? ' · 示例' : '') + '</div>'
          + '<div class="paper-tags">' + (paper.tags || []).slice(0, 4).map((tag) => '<span class="tag-chip">' + PR.esc(tag) + '</span>').join('') + metaSource + '</div>'
          + '</div>';
      }).join('') || '<div class="empty">没有符合条件的文献。点击「上传 / 粘贴 / 检索」导入。</div>';
    }

    currentFolder() {
      return (PR.state.libFolder !== 'all' && PR.state.libFolder !== 'uncat') ? PR.state.libFolder : '';
    }

    bind() {
      PR.$('#folderTree').addEventListener('click', (event) => {
        const node = event.target.closest('[data-folder]');
        if (!node) return;
        PR.state.libFolder = node.dataset.folder;
        this.render();
      });
      PR.$('#folderTree').addEventListener('keydown', (event) => {
        const node = event.target.closest('[data-folder]');
        if (!node || (event.key !== 'Enter' && event.key !== ' ')) return;
        event.preventDefault();
        PR.state.libFolder = node.dataset.folder;
        this.render();
      });
      // 文件夹拖放
      PR.$('#folderTree').addEventListener('dragover', (event) => {
        const node = event.target.closest('[data-folder]');
        if (!node) return;
        event.preventDefault();
        node.classList.add('drop-over');
      });
      PR.$('#folderTree').addEventListener('dragleave', (event) => {
        const node = event.target.closest('[data-folder]');
        if (node) node.classList.remove('drop-over');
      });
      PR.$('#folderTree').addEventListener('drop', async (event) => {
        const node = event.target.closest('[data-folder]');
        if (!node) return;
        event.preventDefault();
        node.classList.remove('drop-over');
        const paperId = event.dataTransfer.getData('text/plain');
        if (!paperId) return;
        const folder = node.dataset.folder;
        const folderId = (folder === 'all' || folder === 'uncat') ? null : folder;
        const paper = this.app.library.paper(paperId);
        const fromLocal = !!(paper && paper.localFileName && this.app.folderSync.isLocalFolder(paper.folderId));
        const toLocal = !!(folderId && this.app.folderSync.isLocalFolder(folderId));
        const runMove = async () => {
          const moved = await this.app.library.movePaper(paperId, folderId);
          if (!moved) return;
          this.render();
          if (paperId === PR.state.currentId) this.app.ui.infoPanel.render();
        };
        if (fromLocal && !toLocal) {
          this.app.ui.dialogs.confirm('移出本地同步文件夹会同时删除本地文件，是否继续？', runMove);
          return;
        }
        await runMove();
      });

      PR.$('#paperList').addEventListener('click', (event) => {
        const menuBtn = event.target.closest('[data-menu]');
        if (menuBtn) { event.stopPropagation(); this.showPaperMenu(menuBtn.dataset.menu, menuBtn); return; }
        const item = event.target.closest('[data-paper]');
        if (item) this.app.openPaper(item.dataset.paper);
      });
      PR.$('#paperList').addEventListener('keydown', (event) => {
        const item = event.target.closest('[data-paper]');
        if (!item) return;
        if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); this.app.openPaper(item.dataset.paper); }
      });
      PR.$('#paperList').addEventListener('dragstart', (event) => {
        const item = event.target.closest('[data-paper]');
        if (!item) return;
        event.dataTransfer.setData('text/plain', item.dataset.paper);
        event.dataTransfer.effectAllowed = 'move';
        item.classList.add('dragging');
      });
      PR.$('#paperList').addEventListener('dragend', (event) => {
        const item = event.target.closest('[data-paper]');
        if (item) item.classList.remove('dragging');
      });

      PR.$('#newFolderBtn').addEventListener('click', () => this.createFolder());
      PR.$('#newFolderName').addEventListener('keydown', (event) => {
        if (event.key === 'Enter') this.createFolder();
      });
      PR.$('#importLocalFolderBtn').addEventListener('click', () => this.app.folderSync.importLocalFolder());
      PR.$('#syncLocalFolderBtn').addEventListener('click', () => {
        const folderId = this.currentFolder();
        if (folderId) this.app.folderSync.syncFolder(folderId, { interactive: true, manual: true });
      });
      PR.$('#libSearch').addEventListener('input', PR.debounce(() => this.renderPapers(), 120));
      PR.$('#libStatusFilter').addEventListener('change', () => this.renderPapers());
      PR.$('#libSort').addEventListener('change', () => this.renderPapers());

      const pickFiles = () => PR.$('#fileInput').click();
      PR.$('#uploadBtn').addEventListener('click', pickFiles);
      PR.$('#heroUploadBtn').addEventListener('click', pickFiles);
      PR.$('#fileInput').addEventListener('change', async (event) => {
        const files = [...event.target.files];
        event.target.value = '';
        if (files.length) await this.app.library.importFiles(files);
      });

      PR.$('#searchBtn').addEventListener('click', () => this.openSearch());
      PR.$('#heroSearchBtn').addEventListener('click', () => this.openSearch());
      PR.$('#heroSampleBtn').addEventListener('click', () => this.openSample());
      PR.$('#doSearchBtn').addEventListener('click', () => this.doSearch());
      PR.$('#searchQuery').addEventListener('keydown', (event) => { if (event.key === 'Enter') this.doSearch(); });
      PR.$('#searchResults').addEventListener('click', (event) => {
        const saveBtn = event.target.closest('[data-save-search]');
        if (saveBtn) {
          this.saveSearchResult(+saveBtn.dataset.saveSearch);
          return;
        }
        const openLink = event.target.closest('a[data-ext]');
        if (openLink) return; // 浏览器原生 target=_blank
      });

      PR.$('#moveConfirmBtn').addEventListener('click', () => {
        const id = PR.state.movePaperId;
        if (!id) return;
        const folderId = PR.$('#moveFolderSelect').value || null;
        const paper = this.app.library.paper(id);
        const fromLocal = !!(paper && paper.localFileName && this.app.folderSync.isLocalFolder(paper.folderId));
        const toLocal = !!(folderId && this.app.folderSync.isLocalFolder(folderId));
        const runMove = async () => {
          const moved = await this.app.library.movePaper(id, folderId);
          if (!moved) return;
          PR.state.movePaperId = null;
          this.app.ui.dialogs.close();
          this.render();
          if (id === PR.state.currentId) this.app.ui.infoPanel.render();
        };
        if (fromLocal && !toLocal) {
          this.app.ui.dialogs.confirm('移出本地同步文件夹会同时删除本地文件，是否继续？', runMove);
          return;
        }
        runMove();
      });

      PR.bus.on(PR.EVT.DOCUMENT_CHANGED, () => this.render());
      PR.bus.on(PR.EVT.FOLDER_SYNC, () => {
        this.renderFolders();
        this.renderLocalFolderActions();
      });
    }

    createFolder() {
      const name = PR.$('#newFolderName').value.trim();
      if (!name) { PR.toast('请输入文件夹名称', 'warn'); return; }
      const parentId = ['all', 'uncat'].includes(PR.state.libFolder) ? null : PR.state.libFolder;
      this.app.library.createFolder(name, parentId);
      PR.$('#newFolderName').value = '';
      this.render();
    }

    async openSample() {
      let paper = this.app.library.paper(PR.SAMPLE_ID);
      if (!paper) {
        await this.app.library.ensureSample();
        paper = this.app.library.paper(PR.SAMPLE_ID);
        this.render();
      }
      if (paper) this.app.openPaper(paper.id);
      else PR.toast('示例初始化失败，请刷新页面后重试', 'error');
    }

    showPaperMenu(paperId, anchor) {
      this.hideMenu();
      const paper = this.app.library.paper(paperId);
      if (!paper) return;
      const dropdown = document.createElement('div');
      dropdown.className = 'dropdown';
      dropdown.innerHTML = '<div class="dd-label">' + PR.esc((paper.title || '').slice(0, 22)) + '</div>'
        + '<button data-act="open">打开阅读</button>'
        + '<button data-act="move">移动到文件夹…</button>'
        + '<button data-act="status">' + (paper.status === '已读' ? '标记为未读' : '标记为已读') + '</button>'
        + '<button data-act="delete" class="danger">删除文献</button>';
      document.body.appendChild(dropdown);
      this.dropdown = dropdown;
      const rect = anchor.getBoundingClientRect();
      dropdown.style.left = PR.clamp(rect.left, 8, window.innerWidth - dropdown.offsetWidth - 8) + 'px';
      dropdown.style.top = PR.clamp(rect.bottom + 4, 8, window.innerHeight - dropdown.offsetHeight - 8) + 'px';
      dropdown.addEventListener('click', (event) => {
        const action = event.target.dataset.act;
        if (!action) return;
        this.hideMenu();
        if (action === 'open') this.app.openPaper(paperId);
        if (action === 'move') this.openMove(paperId, paper);
        if (action === 'status') {
          this.app.library.movePaperStatus(paperId, paper.status === '已读' ? '未读' : '已读');
          this.render();
        }
        if (action === 'delete') {
          const linkedLocal = !!(paper.localFileName
            || (paper.folderId && this.app.folderSync.isLocalFolder(paper.folderId)));
          const localNote = linkedLocal ? ' 本地文件夹中的对应文件也会被删除。' : '';
          this.app.ui.dialogs.confirm('删除文献「' + (paper.title || '') + '」？其批注/书签将一并移除，且不可恢复。' + localNote, () => this.app.library.deletePaper(paperId));
        }
      });
      setTimeout(() => {
        const off = (event) => {
          if (!dropdown.contains(event.target)) { this.hideMenu(); document.removeEventListener('pointerdown', off); }
        };
        document.addEventListener('pointerdown', off);
      }, 0);
    }

    hideMenu() {
      if (this.dropdown) { this.dropdown.remove(); this.dropdown = null; }
    }

    openMove(paperId, paper) {
      PR.state.movePaperId = paperId;
      PR.$('#movePaperName').textContent = paper.title || '';
      PR.$('#moveFolderSelect').innerHTML = this.folderOptions(paper.folderId);
      this.app.ui.dialogs.open('modalMove');
    }

    openSearch() {
      this.app.ui.sidebar.switchLeftTab('search');
      if (this.app.ui.searchPanel) this.app.ui.searchPanel.focus();
    }

    async doSearch() {
      const query = PR.$('#searchQuery').value.trim();
      const source = PR.$('#searchSource').value;
      const real = PR.$('#searchRealChk').checked;
      if (!query) { PR.toast('请输入关键词', 'warn'); return; }
      PR.$('#searchResults').innerHTML = '<div class="empty"><span class="spin"></span> 检索中…</div>';
      const result = await this.app.library.search(query, source, real);
      this.searchCache = result.items;
      this.renderSearchResults(result.items, result.real);
    }

    renderSearchResults(items, real) {
      const folderHtml = this.folderOptions(PR.$('#searchSaveFolder').value || this.currentFolder());
      PR.$('#searchSaveFolder').innerHTML = folderHtml;
      if (!items.length) {
        PR.$('#searchResults').innerHTML = '<div class="empty">无结果。</div>';
        return;
      }
      PR.$('#searchResults').innerHTML = '<div class="muted" style="margin:6px 0 8px">' + (real ? '真实 Crossref 返回（仍受浏览器 CORS/限额影响）' : 'Mock 结果（占位，非真实论文）') + '</div>'
        + items.map((item, index) => '<div class="search-result"><h4>' + PR.esc(item.title || '(无标题)') + '</h4>'
          + '<div class="sr-meta">' + PR.esc(item.authors || '未知作者') + ' · ' + PR.esc(item.year || '—') + ' · ' + PR.esc(item.venue || item.source || '') + (item.doi ? ' · DOI: ' + PR.esc(item.doi) : '') + '</div>'
          + '<div class="sr-abs">' + PR.esc(item.abstract || '').slice(0, 420) + '</div>'
          + '<div class="search-save-row"><button class="btn btn-sm btn-primary" data-save-search="' + index + '">保存到文献库（指定文件夹）</button>'
          + (item.url ? '<a class="btn btn-sm" href="' + PR.esc(item.url) + '" target="_blank" rel="noopener noreferrer" data-ext="1">原文 ↗</a>' : '')
          + '<span class="muted">保存时校验 %PDF- 与 OA 全文；无合法 PDF 时只存元数据，不生成假 PDF</span></div>'
          + '</div>').join('');
    }

    async saveSearchResult(index) {
      const item = this.searchCache[index];
      if (!item) return;
      const folderId = PR.$('#searchSaveFolder').value || null;
      await this.app.library.saveSearchResult(item, folderId, PR.$('#searchQuery').value.trim());
      this.render();
    }

    renderToc() {
      this.app.ui.tocPanel.render();
    }
  }

  PR.UI.LibraryPanel = LibraryPanel;
})();
