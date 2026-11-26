/* ============================================================
 * Papereader · services/folder-sync-service.js
 * 本地文件夹 ⇄ 文献库双向同步：
 * - 目录句柄保存在 IndexedDB，权限由浏览器管理
 * - 本地新增/修改 → 导入或更新文献；本地删除 → 移除文献
 * - 网页新增/移入 → 写入本地；网页删除/移出 → 删除本地文件
 * - 定时扫描 + 网页操作触发；定时器在页面隐藏时暂停
 * ============================================================ */
(function () {
  'use strict';

  const SUPPORTED_EXTS = new Set(['pdf', 'txt', 'md', 'markdown']);
  const MAX_FILE_BYTES = 80 * 1024 * 1024;
  const SYNC_INTERVAL = 8000;
  const RENAME_WINDOW_MS = 3000;

  function fileExt(name) {
    const parts = String(name || '').split('.');
    return parts.length > 1 ? parts.pop().toLowerCase() : '';
  }

  function fileBase(name) {
    return String(name || '').replace(/\.[^.]+$/, '').trim() || '未命名文献';
  }

  function fileKey(name) {
    return String(name || '').toLowerCase();
  }

  class FolderSyncService {
    constructor(app) {
      this.app = app;
      this.active = new Set();
      this.failedFiles = new Set();
      this.timer = null;
      this.started = false;
    }

    supported() {
      return typeof window.showDirectoryPicker === 'function';
    }

    localFolders() {
      return this.app.library.folders().filter((folder) => folder.local);
    }

    folder(folderId) {
      return this.app.library.folders().find((folder) => folder.id === folderId) || null;
    }

    isLocalFolder(folderId) {
      if (!folderId) return false;
      const folder = this.folder(folderId);
      return !!(folder && folder.local);
    }

    async handleFor(folderId) {
      const record = await PR.IDB.syncGet(folderId).catch(() => null);
      return record && record.handle ? record.handle : null;
    }

    emit(folderId, status) {
      PR.bus.emit(PR.EVT.FOLDER_SYNC, { folderId, status });
    }

    updateFolder(folderId, patch, emit) {
      const folders = this.app.library.folders();
      const folder = folders.find((item) => item.id === folderId);
      if (!folder || !folder.local) return null;
      folder.local = Object.assign({}, folder.local, patch);
      PR.Store.saveFolders(folders);
      if (emit !== false) this.emit(folderId, folder.local.status);
      return folder;
    }

    uniqueFolderName(name) {
      const folders = this.app.library.folders();
      const base = String(name || '本地文件夹').trim() || '本地文件夹';
      if (!folders.some((folder) => folder.name === base)) return base;
      let index = 2;
      while (folders.some((folder) => folder.name === base + ' (' + index + ')')) index++;
      return base + ' (' + index + ')';
    }

    async findConnectedFolder(handle) {
      for (const folder of this.localFolders()) {
        const existing = await this.handleFor(folder.id);
        if (!existing || typeof existing.isSameEntry !== 'function') continue;
        try {
          if (await existing.isSameEntry(handle)) return folder;
        } catch (_) {}
      }
      return null;
    }

    async importLocalFolder() {
      if (!this.supported()) {
        PR.toast && PR.toast('当前浏览器不支持本地文件夹同步，请使用 Chrome 或 Edge', 'warn', 5000);
        return;
      }
      let handle;
      try {
        handle = await window.showDirectoryPicker({ id: 'papereader-library-folder', mode: 'readwrite' });
      } catch (err) {
        if (err && err.name !== 'AbortError') {
          PR.toast && PR.toast('无法打开本地文件夹：' + (err.message || '请重试'), 'warn', 4500);
        }
        return;
      }
      const connected = await this.findConnectedFolder(handle);
      if (connected) {
        PR.state.libFolder = connected.id;
        this.app.ui.libraryPanel.render();
        await this.syncFolder(connected.id, { interactive: true, manual: true });
        return;
      }
      const name = this.uniqueFolderName(handle.name);
      this.app.ui.dialogs.confirm(
        '将「' + name + '」连接到文献库并双向同步？\n\n'
          + '同步该文件夹第一层的 PDF / TXT / Markdown 文件。\n'
          + '本地新增或修改的文件会导入/更新文献；本地删除会从文献库移除对应文献。\n'
          + '网页新增、移入、删除或移出文献时，也会写入或删除本地文件。\n'
          + '批注、书签和翻译只保存在网页。',
        () => this.connectHandle(handle, name)
      );
    }

    async connectHandle(handle, name) {
      const folder = {
        id: PR.uid(),
        name,
        parentId: null,
        local: {
          rootName: handle.name || name,
          linkedAt: Date.now(),
          lastSyncAt: 0,
          status: 'syncing',
          error: ''
        }
      };
      const folders = this.app.library.folders();
      folders.push(folder);
      PR.Store.saveFolders(folders);
      try {
        await PR.initStore();
        await PR.IDB.syncPut({ id: folder.id, handle });
      } catch (err) {
        const remaining = this.app.library.folders().filter((item) => item.id !== folder.id);
        PR.Store.saveFolders(remaining);
        PR.toast && PR.toast('无法保存文件夹连接，请确认浏览器允许访问该文件夹', 'error', 5000);
        return;
      }
      PR.state.libFolder = folder.id;
      this.app.ui.libraryPanel.render();
      await this.syncFolder(folder.id, { interactive: true, manual: true, initial: true });
    }

    async ensurePermission(handle, interactive) {
      if (!handle) return false;
      let state = 'granted';
      if (typeof handle.queryPermission === 'function') {
        try { state = await handle.queryPermission({ mode: 'readwrite' }); } catch (_) { state = 'denied'; }
      }
      if (state === 'granted') return true;
      if (state === 'prompt' && interactive && typeof handle.requestPermission === 'function') {
        try { state = await handle.requestPermission({ mode: 'readwrite' }); } catch (_) { state = 'denied'; }
      }
      return state === 'granted';
    }

    async listFiles(handle) {
      const files = [];
      for await (const entry of handle.values()) {
        if (entry.kind !== 'file') continue;
        const name = entry.name;
        if (!name || name.startsWith('.') || name.startsWith('~$')) continue;
        const ext = fileExt(name);
        if (!SUPPORTED_EXTS.has(ext)) continue;
        let file;
        try { file = await entry.getFile(); } catch (_) { continue; }
        if (!file || file.size > MAX_FILE_BYTES) continue;
        files.push({
          name,
          key: fileKey(name),
          ext,
          size: file.size,
          lastModified: file.lastModified,
          file,
          entry
        });
      }
      files.sort((a, b) => a.name.localeCompare(b.name));
      return files;
    }

    async syncFolder(folderId, options) {
      const opts = options || {};
      const folder = this.folder(folderId);
      if (!folder || !folder.local) return { skipped: true };
      if (this.active.has(folderId)) return { busy: true };
      this.active.add(folderId);
      const previousStatus = folder.local.status;
      if (opts.manual || opts.initial) this.updateFolder(folderId, { status: 'syncing', error: '' });
      if (opts.manual) {
        for (const signature of [...this.failedFiles]) {
          if (signature.startsWith(folderId + '|')) this.failedFiles.delete(signature);
        }
      }
      const stats = { imported: 0, updated: 0, removed: 0, written: 0, failed: 0 };
      try {
        const handle = await this.handleFor(folderId);
        if (!handle) {
          this.updateFolder(folderId, { status: 'error', error: '本地文件夹连接已失效' });
          if (opts.manual) PR.toast && PR.toast('本地文件夹连接已失效，请重新导入', 'warn', 4500);
          return { error: 'handle' };
        }
        const granted = await this.ensurePermission(handle, !!opts.interactive);
        if (!granted) {
          this.updateFolder(folderId, { status: 'permission', error: '' });
          if (opts.manual && !opts.interactive) {
            PR.toast && PR.toast('请点击「同步文件夹」完成本地文件夹授权', 'warn', 4200);
          }
          return { permission: true };
        }

        const files = await this.listFiles(handle);
        const localMap = new Map(files.map((item) => [item.key, item]));
        const papers = this.app.library.papers.filter((paper) => paper.folderId === folderId);
        const byLocal = new Map();
        for (const paper of papers) {
          if (paper.localFileName) byLocal.set(fileKey(paper.localFileName), paper);
        }
        const missing = papers.filter((paper) => paper.localFileName && !localMap.has(fileKey(paper.localFileName)));

        for (const file of files) {
          const signature = folderId + '|' + file.key + '|' + file.size + '|' + file.lastModified;
          if (!opts.manual && this.failedFiles.has(signature)) continue;
          const existing = byLocal.get(file.key);
          if (existing) {
            if (Number(existing.localFileSize) === file.size
              && Number(existing.localFileLastModified) === file.lastModified) {
              continue;
            }
            const updated = await this.reimportPaper(existing, file);
            if (updated) {
              stats.updated++;
              this.failedFiles.delete(signature);
            } else {
              stats.failed++;
              this.failedFiles.add(signature);
            }
            continue;
          }
          // 文件名变化但大小/时间一致：保留同一条文献记录及其批注。
          const renamed = missing.find((paper) =>
            Number(paper.localFileSize) === file.size
            && Math.abs(Number(paper.localFileLastModified || 0) - file.lastModified) <= RENAME_WINDOW_MS
            && (paper.localKind || (paper.type === 'text' ? 'text' : 'pdf')) === (file.ext === 'pdf' ? 'pdf' : 'text')
            && !localMap.has(fileKey(paper.localFileName))
          );
          if (renamed) {
            const index = missing.indexOf(renamed);
            if (index >= 0) missing.splice(index, 1);
            const oldName = renamed.localFileName;
            PR.Store.updatePaper(renamed.id, {
              localFileName: file.name,
              localFolderId: folderId,
              localFileSize: file.size,
              localFileLastModified: file.lastModified,
              localKind: file.ext === 'pdf' ? 'pdf' : 'text',
              localExt: '.' + file.ext
            });
            if (renamed.metadataSource !== 'manual' && (!renamed.title || renamed.title === fileBase(oldName))) {
              PR.Store.updatePaper(renamed.id, { title: fileBase(file.name) });
            }
            stats.updated++;
            this.failedFiles.delete(signature);
            continue;
          }
          const imported = await this.importLocalFile(folder, file);
          if (imported) {
            stats.imported++;
            this.failedFiles.delete(signature);
          } else {
            stats.failed++;
            this.failedFiles.add(signature);
          }
        }

        for (const paper of missing) {
          if (!paper.localFileName) continue;
          const current = this.app.library.paper(paper.id);
          if (!current) continue;
          const removed = await this.app.library.deletePaper(paper.id, { syncLocal: false });
          if (removed) stats.removed++;
          else stats.failed++;
        }

        const names = new Set(files.map((item) => item.key));
        const remainingPapers = this.app.library.papers.filter((paper) => paper.folderId === folderId);
        for (const paper of remainingPapers) {
          if (paper.localFileName && names.has(fileKey(paper.localFileName))) continue;
          if (paper.type === 'metadata') continue;
          const written = await this.writePaperFile(folder, handle, paper, names);
          if (written) {
            stats.written++;
            names.add(fileKey(written));
          } else if (written === null) {
            stats.failed++;
          }
        }

        const changed = stats.imported + stats.updated + stats.removed + stats.written > 0;
        this.updateFolder(folderId, {
          status: stats.failed ? 'error' : 'ok',
          lastSyncAt: Date.now(),
          error: stats.failed ? '部分文件同步失败' : ''
        }, !!(opts.manual || opts.initial || changed || previousStatus !== 'ok'));
        if (opts.manual || opts.initial) {
          const summary = '本地文件夹已同步：新增 ' + stats.imported + ' · 更新 ' + stats.updated
            + ' · 移除 ' + stats.removed + ' · 写入本地 ' + stats.written
            + (stats.failed ? ' · 失败 ' + stats.failed : '');
          PR.toast && PR.toast(summary, stats.failed ? 'warn' : 'success', 5000);
        }
        this.app.ui.libraryPanel.render();
        return stats;
      } catch (err) {
        console.warn('folder sync failed', err);
        this.updateFolder(folderId, { status: 'error', error: err.message || '同步失败' });
        if (opts.manual) PR.toast && PR.toast('本地文件夹同步失败：' + (err.message || '请重试'), 'warn', 5000);
        return { error: err.message || 'sync' };
      } finally {
        this.active.delete(folderId);
      }
    }

    async importLocalFile(folder, file) {
      try {
        if (file.ext === 'pdf') {
          await this.app.library.importPdf(file.file, {
            folderId: folder.id,
            open: false,
            fromLocal: true,
            quiet: true,
            localFileName: file.name,
            localFolderId: folder.id,
            localFileSize: file.size,
            localFileLastModified: file.lastModified
          });
        } else {
          const text = await file.file.text();
          await this.app.library.importText(text, fileBase(file.name), file.ext, {
            folderId: folder.id,
            open: false,
            fromLocal: true,
            quiet: true,
            localFileName: file.name,
            localFolderId: folder.id,
            localExt: '.' + file.ext,
            localFileSize: file.size,
            localFileLastModified: file.lastModified
          });
        }
        return true;
      } catch (err) {
        console.warn('local file import failed', file.name, err);
        return false;
      }
    }

    async reimportPaper(paper, file) {
      try {
        if (file.ext === 'pdf') {
          await this.app.library.importPdf(file.file, {
            paperId: paper.id,
            folderId: paper.folderId,
            open: false,
            fromLocal: true,
            quiet: true,
            localFileName: paper.localFileName,
            localFolderId: paper.localFolderId || paper.folderId,
            localFileSize: file.size,
            localFileLastModified: file.lastModified
          });
        } else {
          const text = await file.file.text();
          await this.app.library.importText(text, fileBase(paper.localFileName || file.name), file.ext, {
            paperId: paper.id,
            folderId: paper.folderId,
            open: false,
            fromLocal: true,
            quiet: true,
            localFileName: paper.localFileName,
            localFolderId: paper.localFolderId || paper.folderId,
            localExt: '.' + file.ext,
            localFileSize: file.size,
            localFileLastModified: file.lastModified
          });
        }
        return true;
      } catch (err) {
        console.warn('local file update failed', file.name, err);
        return false;
      }
    }

    makeFileName(paper, ext) {
      const base = String(paper.title || '未命名文献')
        .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_')
        .replace(/\s+/g, ' ')
        .trim()
        .replace(/\.(pdf|txt|md|markdown)$/i, '')
        .slice(0, 120) || '未命名文献';
      return base + ext;
    }

    async uniqueName(handle, desired, names) {
      if (!names.has(fileKey(desired))) return desired;
      const dot = desired.lastIndexOf('.');
      const base = dot > 0 ? desired.slice(0, dot) : desired;
      const ext = dot > 0 ? desired.slice(dot) : '';
      let index = 2;
      let candidate = base + ' (' + index + ')' + ext;
      while (names.has(fileKey(candidate))) {
        index++;
        candidate = base + ' (' + index + ')' + ext;
      }
      return candidate;
    }

    async writePaperFile(folder, handle, paper, names) {
      const content = await PR.IDB.get(paper.id).catch(() => null);
      if (!content) return undefined;
      let payload = null;
      let ext = '';
      if (content.originalText != null) {
        payload = content.originalText;
        ext = paper.localExt || (content.originalExt === 'md' ? '.md' : '.txt');
      } else if (content.pdfData) {
        payload = content.pdfData;
        ext = '.pdf';
      }
      if (!payload) return undefined;
      const desired = paper.localFileName || this.makeFileName(paper, ext);
      const name = paper.localFileName
        ? desired
        : await this.uniqueName(handle, desired, names);
      try {
        const fileHandle = await handle.getFileHandle(name, { create: true });
        const writable = await fileHandle.createWritable();
        await writable.write(payload);
        await writable.close();
        const file = await fileHandle.getFile();
        PR.Store.updatePaper(paper.id, {
          localFileName: name,
          localFolderId: folder.id,
          localKind: ext === '.pdf' ? 'pdf' : 'text',
          localExt: ext,
          localFileSize: file.size,
          localFileLastModified: file.lastModified
        });
        return name;
      } catch (err) {
        console.warn('write local file failed', name, err);
        return null;
      }
    }

    async onPaperCreated(paperId) {
      const paper = this.app.library.paper(paperId);
      if (!paper || !paper.folderId || paper.localFileName) return;
      const folder = this.folder(paper.folderId);
      if (!folder || !folder.local) return;
      const handle = await this.handleFor(folder.id);
      if (!handle) return;
      const granted = await this.ensurePermission(handle, false);
      if (!granted) {
        this.updateFolder(folder.id, { status: 'permission', error: '' });
        return;
      }
      const files = await this.listFiles(handle).catch(() => []);
      const names = new Set(files.map((item) => item.key));
      const written = await this.writePaperFile(folder, handle, paper, names);
      if (written) {
        this.updateFolder(folder.id, { lastSyncAt: Date.now(), status: 'ok', error: '' });
        this.app.ui.libraryPanel.render();
      }
    }

    async removeLocalFileForPaper(paper, options) {
      const opts = options || {};
      if (!paper || !paper.localFileName) return true;
      const folder = this.folder(paper.localFolderId || paper.folderId);
      if (!folder || !folder.local) return true;
      const handle = await this.handleFor(folder.id);
      if (!handle) return true;
      const granted = await this.ensurePermission(handle, !!opts.interactive);
      if (!granted) {
        this.updateFolder(folder.id, { status: 'permission', error: '' });
        if (!opts.quiet) PR.toast && PR.toast('需要本地文件夹授权后才能删除文件', 'warn', 4200);
        return false;
      }
      try {
        await handle.removeEntry(paper.localFileName);
      } catch (err) {
        if (!err || err.name !== 'NotFoundError') {
          if (!opts.quiet) PR.toast && PR.toast('删除本地文件失败：' + (err.message || '请重试'), 'warn', 4200);
          return false;
        }
      }
      return true;
    }

    async syncAll(options) {
      for (const folder of this.localFolders()) {
        await this.syncFolder(folder.id, options || {});
      }
    }

    start() {
      if (this.started) return;
      this.started = true;
      const tick = () => {
        if (document.hidden) return;
        this.syncAll({ interactive: false, manual: false }).catch(() => {});
      };
      this.timer = setInterval(tick, SYNC_INTERVAL);
      document.addEventListener('visibilitychange', () => {
        if (!document.hidden) tick();
      });
      window.addEventListener('focus', tick);
      setTimeout(tick, 2500);
    }

    stop() {
      if (this.timer) clearInterval(this.timer);
      this.timer = null;
      this.started = false;
    }
  }

  PR.FolderSyncService = FolderSyncService;
})();