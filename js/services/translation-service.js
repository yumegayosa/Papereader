/* ============================================================
 * Papereader · services/translation-service.js
 * 翻译唯一数据层：
 * - mode: off | side-by-side | translation-only
 * - 唯一缓存：doc.translations.__document__
 * - 并排对照与仅译文读取同一个整篇译文，翻译完成同时生效
 * - 源文来自后端 Block；图注/表注等细碎内容跳过，图片只标注位置
 * ============================================================ */
(function () {
  'use strict';

  const EXCLUDED_TYPES = new Set([
    'reference_entry', 'ref', 'reference', 'header', 'footer',
    'pageNumber', 'journalMeta'
  ]);
  const CAPTION_TYPES = new Set(['caption', 'tableCaption']);
  const VISUAL_TYPES = new Set(['figure', 'image', 'table', 'formula']);
  const SIDE_LABEL_TYPES = new Set(['sidebar', 'box', 'glossary']);
  const DOCUMENT_CONCURRENCY = 2;
  // 翻译输入规则变化时递增；旧 __document__ 缓存会自动失效重译。
  const DOCUMENT_SOURCE_REVISION = 2;
  const BOILERPLATE_PATTERNS = [
    /^©\s*the author/i,
    /^open access/i,
    /creative commons/i,
    /^[*•\s]*correspondence\b/i,
    /^accession number$/i,
    /^full list of author information/i,
    /^the images or other third party material/i,
    /^unless otherwise stated in a credit line/i,
    /^in this article,\s*unless otherwise stated/i,
    /^this article is licensed/i,
    /^page\s+\d+\s+of\s+\d+$/i
  ];
  const BACK_MATTER_RE = /^(supplementary (?:information|material)|acknowledg(?:e)?ments?|author contributions|funding|data availability|declarations|ethics approval|consent for publication|competing interests|author details)\b/i;

  function isBoilerplate(text) {
    return BOILERPLATE_PATTERNS.some((re) => re.test(text));
  }

  function startsBackMatter(text, block, pageCount) {
    if (/^references\b/i.test(text)) {
      if (text.length > 30) return true;
      return /^references\s*$/i.test(text) && block.page >= pageCount * 0.5;
    }
    return BACK_MATTER_RE.test(text);
  }

  function headingLevel(type, level) {
    if (type === 'title') return 1;
    if (type === 'h1') return 2;
    if (type === 'h2') return 3;
    if (type === 'h3') return 4;
    if (type === 'heading') return level === 1 ? 2 : level === 2 ? 3 : 4;
    return 0;
  }

  function visualLabel(type, page) {
    const name = type === 'table' ? '表格' : type === 'formula' ? '公式' : '插图';
    return '[此处有' + name + ' · 第 ' + page + ' 页]';
  }

  function anchorFor(id) {
    return 'Block_' + String(id || '').replace(/[\s\[\]\n]+/g, '_');
  }

  function plainText(text) {
    return String(text || '').replace(/\s+/g, ' ').trim();
  }

  class TranslationService {
    constructor(app) {
      this.app = app;
      this.mode = 'off';
      this.controllers = new Set();
      this.documentToken = 0;
      this.documentRunning = false;
      this.documentEntry = null;
      this.documentSource = '';
      this.documentPromptSource = '';
      this.documentItems = [];
      this.anchorToId = new Map();
      this.documentChunks = [];
      this.documentContentId = null;
      this.documentProgress = { done: 0, total: 0 };
    }

    aiConfigured() {
      return !!(this.app.ai && this.app.ai.config && this.app.ai.config().enabled);
    }

    aiSignature() {
      return [
        PR.settings.aiMode,
        PR.settings.apiBase,
        PR.settings.model,
        PR.settings.apiKey ? 'key' : ''
      ].join('|');
    }

    setMode(mode) {
      const allowed = ['off', 'side-by-side', 'translation-only'];
      this.mode = allowed.includes(mode) ? mode : 'off';
      PR.state.viewMode = this.mode;
      PR.bus.emit(PR.EVT.TRANSLATION_MODE, { mode: this.mode });
      return this.mode;
    }

    reset() {
      this.abort();
      this.mode = 'off';
      this.documentEntry = null;
      this.documentSource = '';
      this.documentPromptSource = '';
      this.documentItems = [];
      this.anchorToId = new Map();
      this.documentChunks = [];
      this.documentContentId = null;
      this.documentRunning = false;
      this.documentProgress = { done: 0, total: 0 };
    }

    ensureCache(content) {
      const doc = content && content.doc;
      if (!doc) return {};
      doc.translations = doc.translations && typeof doc.translations === 'object' ? doc.translations : {};
      for (const [id, value] of Object.entries(doc.translations)) {
        if (typeof value !== 'string') continue;
        doc.translations[id] = {
          original: '',
          translated: value,
          status: value ? 'done' : 'pending',
          memberIds: [id],
          mock: false
        };
      }
      return doc.translations;
    }

    buildDocumentSource(doc) {
      const items = [];
      const seenVisual = new Set();
      const pageCount = (doc && doc.pages && doc.pages.length) || 1;
      const blocks = ((doc && doc.blocks) || []).slice().sort((a, b) =>
        (a.page - b.page) || ((a.order != null ? a.order : 0) - (b.order != null ? b.order : 0))
        || ((a.bbox ? a.bbox.y : 0) - (b.bbox ? b.bbox.y : 0)));
      let tableState = null;
      let skipRest = false;
      for (const block of blocks) {
        if (skipRest) break;
        if (!block || !block.bbox) continue;
        if (EXCLUDED_TYPES.has(block.type)) continue;

        const text = plainText(block.text);
        const level = headingLevel(block.type, block.level);
        if (tableState) {
          const newSection = block.page > tableState.page + 2
            || level
            || VISUAL_TYPES.has(block.type)
            || CAPTION_TYPES.has(block.type);
          if (newSection) {
            tableState = null;
          } else {
            const bodyLike = text.length >= 120 && /[.!?。！？]/.test(text);
            if (block.column === tableState.column && bodyLike) tableState = null;
            else if (!bodyLike && (block.column === tableState.column || block.column === 'side')) continue;
          }
        }

        if (CAPTION_TYPES.has(block.type)) {
          if (/^table\s*S?\d+/i.test(text)) {
            items.push({
              kind: 'visual',
              type: 'table',
              page: block.page,
              label: visualLabel('table', block.page)
            });
            tableState = { page: block.page, column: block.column };
          }
          continue;
        }

        if (VISUAL_TYPES.has(block.type)) {
          const key = block.type + ':' + block.page + ':' + (block.figureGroup || Math.round((block.bbox.y || 0) / 8));
          if (seenVisual.has(key)) continue;
          seenVisual.add(key);
          items.push({
            kind: 'visual',
            type: block.type,
            page: block.page,
            label: visualLabel(block.type, block.page)
          });
          continue;
        }

        if (!text) continue;
        if (isBoilerplate(text)) continue;
        if (startsBackMatter(text, block, pageCount)) {
          skipRest = true;
          continue;
        }
        if (!level && (text.length < 8 || /^[\d\s.,;:()\-–—*]+$/.test(text))) continue;
        if (level) {
          items.push({ kind: 'heading', id: block.id, anchor: anchorFor(block.id), level, text, bbox: block.bbox });
          continue;
        }
        items.push({
          kind: 'paragraph',
          id: block.id,
          anchor: anchorFor(block.id),
          type: block.type,
          page: block.page,
          label: SIDE_LABEL_TYPES.has(block.type) ? '【侧边栏】'
            : block.type === 'footnote' ? '【脚注】' : '',
          text,
          bbox: block.bbox
        });
      }
      // 长段落 bbox 内被拆出的短碎片（常见于摘要/双栏边界）不再重复送翻译。
      const covered = new Set();
      for (const item of items) {
        if (item.kind !== 'paragraph' || item.text.length >= 100 || !item.bbox) continue;
        const cover = items.find((other) => other !== item
          && other.kind === 'paragraph'
          && other.page === item.page
          && other.text.length >= 300
          && other.bbox
          && item.bbox.y >= other.bbox.y - 4
          && item.bbox.y + item.bbox.h <= other.bbox.y + other.bbox.h + 4
          && (Math.min(item.bbox.x + item.bbox.w, other.bbox.x + other.bbox.w) - Math.max(item.bbox.x, other.bbox.x)) > Math.min(24, item.bbox.w * 0.5));
        if (cover) covered.add(item);
      }
      const kept = items.filter((item) => !covered.has(item));
      items.length = 0;
      items.push(...kept);
      const displayLine = (item) => {
        if (item.kind === 'heading') return '#'.repeat(item.level) + ' ' + item.text;
        if (item.kind === 'visual') return item.label;
        return (item.label || '') + item.text;
      };
      const text = items.map(displayLine).join('\n\n');
      const promptText = items.map((item) => item.anchor
        ? '[' + item.anchor + ']\n' + displayLine(item)
        : displayLine(item)).join('\n\n');
      return { items, text, promptText };
    }

    prepareDocument(content) {
      if (!content || !content.doc) return null;
      const doc = content.doc;
      if (this.documentContentId !== doc.id) {
        this.documentContentId = doc.id;
        this.documentSource = '';
        this.documentPromptSource = '';
        this.documentItems = [];
        this.anchorToId = new Map();
        this.documentChunks = [];
        this.documentProgress = { done: 0, total: 0 };
      }
      const cache = this.ensureCache(content);
      let entry = cache.__document__;
      if (!entry || typeof entry !== 'object') {
        entry = {
          status: 'pending', translated: '', original: '', memberIds: [],
          type: 'document', mock: false, error: '', segments: {}
        };
        cache.__document__ = entry;
      }
      if (!entry.segments || typeof entry.segments !== 'object') entry.segments = {};
      if (!this.documentSource) {
        const built = this.buildDocumentSource(doc);
        this.documentSource = built.text;
        this.documentPromptSource = built.promptText;
        this.documentItems = built.items;
        this.anchorToId = new Map(built.items.filter((item) => item.anchor).map((item) => [item.anchor, item.id]));
      }
      if (entry.sourceRevision !== DOCUMENT_SOURCE_REVISION) {
        entry.sourceRevision = DOCUMENT_SOURCE_REVISION;
        if (entry.status === 'done' || entry.translated || entry.error) {
          entry.status = 'pending';
          entry.translated = '';
          entry.error = '';
          entry.mock = false;
          entry.segments = {};
          this.documentProgress = { done: 0, total: 0 };
        }
      }
      if (this.aiConfigured() && entry.status === 'done' && entry.mock) {
        entry.status = 'pending';
        entry.translated = '';
        entry.mock = false;
        entry.error = '';
        entry.segments = {};
      }
      this.documentEntry = entry;
      return entry;
    }

    estimateTokens(text) {
      const source = String(text || '');
      const cjk = (source.match(/[\u4e00-\u9fff]/g) || []).length;
      return cjk + (source.length - cjk) / 4;
    }

    buildDocumentChunks(text, maxTokens) {
      const limit = maxTokens || 6000;
      const paras = String(text || '').split(/\n{2,}/).filter((s) => s.trim());
      const chunks = [];
      let current = '';
      let tokens = 0;
      const push = () => { if (current.trim()) chunks.push(current.trim()); current = ''; tokens = 0; };
      for (const para of paras) {
        const cost = this.estimateTokens(para) + 8;
        if (current && tokens + cost > limit) push();
        if (cost > limit) {
          const step = Math.max(1000, Math.floor(limit * 2.2));
          for (let i = 0; i < para.length; i += step) {
            const part = para.slice(i, i + step);
            if (part.trim()) chunks.push(part.trim());
          }
          continue;
        }
        current += (current ? '\n\n' : '') + para;
        tokens += cost;
      }
      push();
      return chunks;
    }

    emitDocumentUpdate() {
      PR.bus.emit(PR.EVT.TRANSLATION_DOCUMENT_UPDATE, {
        entry: this.documentEntry,
        progress: Object.assign({}, this.documentProgress),
        mode: this.mode
      });
    }

    stripAnchors(text) {
      return String(text || '')
        .replace(/\[Block_[^\]\n]+\]\s*/g, '')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
    }

    parseDocumentSegments(text) {
      const source = String(text || '');
      const segments = {};
      const re = /\[(Block_[^\]\n]+)\]\s*([\s\S]*?)(?=\s*\[Block_[^\]\n]+\]|\s*\[此处有(?:插图|表格|公式)[^\]]*\]|$)/g;
      let match;
      while ((match = re.exec(source))) {
        const id = this.anchorToId.get(match[1].trim());
        const segment = this.stripAnchors(match[2]).trim();
        if (id && segment) segments[id] = segment;
      }
      return { segments, display: this.stripAnchors(source) };
    }

    lookupDocumentTranslation(selection) {
      if (!selection || !selection.text) return null;
      const content = this.app.state.content;
      const doc = content && content.doc;
      if (!doc) return null;
      const cache = doc.translations || {};
      const entry = cache.__document__;
      if (!entry || entry.status !== 'done' || entry.mock) return null;
      const segments = entry.segments;
      if (!segments || typeof segments !== 'object' || !Object.keys(segments).length) return null;
      const anchorId = selection.anchor && selection.anchor.paragraphId;
      if (!anchorId || !segments[anchorId]) return null;
      const block = (doc.blocks || []).find((b) => b.id === anchorId);
      if (!block || !block.text) return null;

      const selected = plainText(selection.text);
      const blockText = plainText(block.text);
      const probe = selected.slice(0, Math.min(48, selected.length));
      if (!probe) return null;
      let start = selection.anchor && Number.isFinite(selection.anchor.charStart)
        ? selection.anchor.charStart : -1;
      if (start < 0 || blockText.slice(start, start + probe.length) !== probe) start = blockText.indexOf(probe);
      if (start < 0) return null;

      const cjk = (selected.match(/[\u4e00-\u9fff]/g) || []).length;
      const words = (selected.match(/[A-Za-z]+(?:['’\-][A-Za-z]+)*/g) || []).length;
      const longEnough = cjk >= 30 || words >= 14 || selected.length >= 80;
      if (!longEnough) return null;
      const strongLong = cjk >= 60 || words >= 28 || selected.length >= 180;
      const inBlock = Math.max(0, Math.min(selected.length, blockText.length - start));
      const coverage = inBlock / Math.max(1, blockText.length);
      if (coverage < 0.35 && !strongLong) return null;

      const order = new Map(this.documentItems.map((item, index) => [item.id, index]));
      const anchorOrder = order.get(anchorId) != null ? order.get(anchorId) : -1;
      const ids = [anchorId];
      for (const item of this.documentItems) {
        if (!item.id || item.id === anchorId || !segments[item.id]) continue;
        if (item.kind !== 'paragraph') continue;
        if (order.get(item.id) <= anchorOrder) continue;
        const itemText = plainText(item.text);
        if (itemText.length < 24) continue;
        const itemProbe = itemText.slice(0, Math.min(48, itemText.length));
        if (selected.includes(itemText) || (itemProbe.length >= 24 && selected.includes(itemProbe))) {
          ids.push(item.id);
        }
      }
      const uniqueIds = [...new Set(ids)]
        .filter((id) => segments[id])
        .sort((a, b) => (order.get(a) != null ? order.get(a) : 0) - (order.get(b) != null ? order.get(b) : 0));
      const text = uniqueIds.map((id) => segments[id]).filter(Boolean).join('\n\n');
      if (!text) return null;
      return {
        text,
        engine: '整篇译文缓存',
        mock: false,
        fromDocument: true,
        blockIds: uniqueIds,
        wholeBlock: coverage >= 0.85,
        scope: uniqueIds.length > 1 ? uniqueIds.length + ' 个段落' : '段落 ' + anchorId
      };
    }

    mockDocumentMarkdown() {
      const lines = [
        '# Mock 整篇译文',
        '',
        '> 非真实 AI 翻译；配置 AI 服务后将由整篇原文直接生成。',
        '> 图注、表注等细碎内容已跳过，图片位置仅保留版面占位。',
        ''
      ];
      for (const item of this.documentItems) {
        if (item.kind === 'heading') {
          const text = this.app.ai.blockMockTranslation({ text: item.text });
          lines.push('#'.repeat(item.level) + ' ' + text, '');
        } else if (item.kind === 'visual') {
          lines.push(item.label, '');
        } else {
          lines.push((item.label || '') + this.app.ai.blockMockTranslation({ text: item.text }), '');
        }
      }
      return lines.join('\n');
    }

    async startDocument(content) {
      if (!content || !content.doc) return;
      const entry = this.prepareDocument(content);
      if (!entry || entry.status === 'done' || this.documentRunning) return;
      this.documentRunning = true;
      const token = ++this.documentToken;
      entry.status = 'pending';
      entry.error = '';
      entry.translated = '';
      entry.segments = {};
      const aiConfigured = this.aiConfigured();
      if (!aiConfigured) {
        entry.translated = this.mockDocumentMarkdown();
        entry.status = 'done';
        entry.mock = true;
        entry.segments = {};
        this.documentProgress = { done: 1, total: 1 };
        this.documentRunning = false;
        this.emitDocumentUpdate();
        this.app.persistContent().catch(() => {});
        return;
      }

      const promptSource = this.documentPromptSource || this.buildDocumentSource(content.doc).promptText;
      const chunks = this.buildDocumentChunks(promptSource, 6000);
      this.documentChunks = chunks;
      this.documentProgress = { done: 0, total: chunks.length };
      if (!chunks.length) {
        entry.status = 'error';
        entry.error = '没有可翻译的正文';
        this.documentRunning = false;
        this.emitDocumentUpdate();
        return;
      }
      const controller = new AbortController();
      this.controllers.add(controller);
      this.emitDocumentUpdate();
      const results = new Array(chunks.length);
      let cursor = 0;
      let failure = '';
      try {
        const workers = Array.from({ length: Math.min(DOCUMENT_CONCURRENCY, chunks.length) }, async () => {
          while (true) {
            const index = cursor++;
            if (index >= chunks.length || controller.signal.aborted || token !== this.documentToken || failure) return;
            const remote = await this.app.ai.streamChat([
              {
                role: 'system',
                content: '你是学术论文翻译引擎。输入由多个段落组成，每个段落前有 [Block_<id>] 内部锚点。'
                  + '输出对应段落时必须先输出同一个锚点，再输出译文；锚点必须原样保留，顺序不变，不得翻译、合并、遗漏或调整。'
                  + '只翻译正文、标题、摘要、侧边栏等实质内容；不要翻译图注、表注、页眉页脚、参考文献等细碎内容。'
                  + '输入中的 [此处有插图 · 第 N 页]、[此处有表格 · 第 N 页]、[此处有公式 · 第 N 页] 是版面占位，必须原样保留，不要补充描述。'
                  + '保留【侧边栏】【脚注】等版块标签。保留 Markdown 标题与段落结构；不总结、不删减正文、不添加解释。只输出译文。'
              },
              { role: 'user', content: chunks[index] }
            ], null, { quiet: true, temperature: 0.1, signal: controller.signal, label: '整篇 AI 翻译' });
            if (controller.signal.aborted || token !== this.documentToken) return;
            if (!remote) {
              if (!failure) {
                failure = (this.app.ai.lastError && this.app.ai.lastError.message) || 'AI 接口未调用成功';
                controller.abort();
              }
              return;
            }
            results[index] = remote.text.trim();
            entry.translated = this.stripAnchors(results.filter(Boolean).join('\n\n'));
            this.documentProgress.done = results.filter(Boolean).length;
            this.emitDocumentUpdate();
          }
        });
        await Promise.all(workers);
        if (token !== this.documentToken) return;
        if (failure) {
          entry.status = 'error';
          entry.error = '整篇翻译失败：' + failure + '，可点击重试';
          entry.segments = {};
          this.emitDocumentUpdate();
          PR.toast && PR.toast('整篇 AI 翻译接口调用失败：' + failure, 'warn', 6000);
          return;
        }
        const joined = results.join('\n\n');
        const parsed = this.parseDocumentSegments(joined);
        entry.status = 'done';
        entry.mock = false;
        entry.segments = parsed.segments;
        entry.translated = parsed.display || this.stripAnchors(joined);
        this.emitDocumentUpdate();
      } finally {
        this.controllers.delete(controller);
        if (token === this.documentToken) this.documentRunning = false;
        this.emitDocumentUpdate();
        this.app.persistContent().catch(() => {});
      }
    }

    async retryDocument(content) {
      if (!content || !content.doc) return;
      this.documentSource = '';
      this.documentPromptSource = '';
      this.documentItems = [];
      this.anchorToId = new Map();
      const entry = this.prepareDocument(content);
      if (!entry) return;
      entry.status = 'pending';
      entry.translated = '';
      entry.error = '';
      entry.mock = false;
      entry.segments = {};
      this.documentRunning = false;
      this.documentProgress = { done: 0, total: 0 };
      this.emitDocumentUpdate();
      await this.startDocument(content);
    }

    abort() {
      this.documentToken++;
      for (const controller of this.controllers) {
        try { controller.abort(); } catch (_) {}
      }
      this.controllers.clear();
      this.documentRunning = false;
      if (this.documentEntry && this.documentEntry.status !== 'done') {
        this.documentEntry.status = 'pending';
        this.documentEntry.translated = '';
        this.documentEntry.error = '';
        this.documentEntry.segments = {};
        this.documentProgress = { done: 0, total: 0 };
      }
    }
  }

  PR.TranslationService = TranslationService;
})();