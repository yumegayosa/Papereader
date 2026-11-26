/* ============================================================
 * Papereader · ui/sidebar.js
 * 左右侧栏、标签页切换、移动端抽屉。
 * ============================================================ */
(function () {
  'use strict';

  PR.UI = PR.UI || {};

  class Sidebar {
    constructor(app) {
      this.app = app;
      this.rightTab = 'info';
      this.leftTab = 'library';
      this.bind();
    }

    bind() {
      PR.$$('#leftSidebar [data-ltab]').forEach((tab) => {
        tab.addEventListener('click', () => this.switchLeftTab(tab.dataset.ltab));
      });
      PR.$$('#rightSidebar [data-rtab]').forEach((tab) => {
        tab.addEventListener('click', () => this.switchRightTab(tab.dataset.rtab));
      });
      PR.$('#drawerLeftBtn').addEventListener('click', () => this.openLeftDrawer());
      PR.$('#drawerRightBtn').addEventListener('click', () => this.openRightDrawer());
      PR.$('#scrim').addEventListener('click', () => this.closeDrawers());
      window.addEventListener('resize', () => {
        if (window.innerWidth > 1100) this.closeDrawers();
      });
    }

    switchRightTab(name) {
      this.rightTab = name;
      PR.$$('#rightSidebar [data-rtab]').forEach((tab) => tab.setAttribute('aria-selected', String(tab.dataset.rtab === name)));
      ['info', 'notes', 'qa', 'tenq'].forEach((key) => {
        const panel = PR.$('#rtp-' + key);
        if (panel) panel.hidden = key !== name;
      });
      if (name === 'info') this.app.ui.infoPanel.render();
      if (name === 'notes') this.app.ui.notesPanel.render();
      if (name === 'qa') this.app.ui.qaPanel.render();
      if (name === 'tenq') this.app.ui.questionsPanel.render();
    }

    switchLeftTab(name) {
      this.leftTab = name;
      PR.$$('#leftSidebar [data-ltab]').forEach((tab) => tab.setAttribute('aria-selected', String(tab.dataset.ltab === name)));
      ['library', 'search', 'toc', 'vocab'].forEach((key) => {
        const panel = PR.$('#ltp-' + key);
        if (panel) panel.hidden = key !== name;
      });
      if (name === 'library') this.app.ui.libraryPanel.render();
      if (name === 'search' && this.app.ui.searchPanel) this.app.ui.searchPanel.focus();
      if (name === 'toc') this.app.ui.libraryPanel.renderToc();
      if (name === 'vocab') this.app.ui.vocabPanel.render();
    }

    openLeftDrawer() {
      if (window.innerWidth <= 860) {
        PR.$('#leftSidebar').classList.add('open');
        PR.$('#scrim').style.display = 'block';
      } else {
        PR.$('#leftSidebar').scrollIntoView({ block: 'nearest' });
      }
    }

    openRightDrawer() {
      if (window.innerWidth <= 1100) {
        PR.$('#rightSidebar').classList.add('open');
        PR.$('#scrim').style.display = 'block';
      }
    }

    closeDrawers() {
      PR.$('#leftSidebar').classList.remove('open');
      PR.$('#rightSidebar').classList.remove('open');
      PR.$('#scrim').style.display = 'none';
    }
  }

  PR.UI.Sidebar = Sidebar;
})();
