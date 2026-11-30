/* ============================================================
 * Papereader · services/ai-service.js
 * AI 基础层：OpenAI 兼容接口、流式输出、翻译 / 上下文问答 / 关键词提取。
 * API Key 只从本地设置读取，绝不硬编码；任何失败都回退到明确标注的 Mock。
 * ============================================================ */
(function () {
  'use strict';

  const MOCK_DICT = {
    academic: '学术的', paper: '论文', reading: '阅读', research: '研究', researcher: '研究者',
    translation: '翻译', annotation: '批注', bookmark: '书签', vocabulary: '词库',
    paragraph: '段落', context: '上下文', document: '文档', figure: '图片', reference: '参考文献',
    citation: '引用', method: '方法', experiment: '实验', result: '结果', contribution: '贡献',
    limitation: '局限', hypothesis: '假设', dataset: '数据集', abstract: '摘要',
    introduction: '引言', conclusion: '结论', layout: '版面', original: '原版', overlay: '叠加层',
    calibration: '校准', column: '栏', caption: '图注', glossary: '术语框', formula: '公式',
    spider: '蜘蛛', evolution: '演化', spidroin: '丝蛋白', genome: '基因组', gene: '基因',
    mitochondrial: '线粒体', phylogeny: '系统发育', divergence: '分化'
  };

  class AIService {
    constructor(app) {
      this.app = app;
      this.active = new Set();
    }

    hostedSite() {
      try {
        return /\.(qoder\.zone|qoder\.site)$/i.test(location.hostname);
      } catch (_) {
        return false;
      }
    }

    config(override) {
      const s = override || {};
      const base = String(s.apiBase != null ? s.apiBase : PR.settings.apiBase || '').trim();
      const key = String(s.apiKey != null ? s.apiKey : PR.settings.apiKey || '').trim();
      const defaultModel = this.hostedSite() ? 'gpt-6.1-sol' : 'gpt-4o-mini';
      const model = String(s.model != null ? s.model : PR.settings.model || defaultModel).trim() || defaultModel;
      const autoApi = !!base && (!!key || /localhost|127\.0\.0\.1|\[::1\]/i.test(base));
      const useHostedDefault = PR.HOSTED_AI_PROXY && this.hostedSite() && !base && !key
        && (PR.settings.aiMode !== 'mock' || s.force === true);
      const enabled = useHostedDefault
        || ((s.force === true || PR.settings.aiMode === 'api' || autoApi) && !!base);
      return {
        base: useHostedDefault ? '/functions/v1/app/chat' : base,
        key,
        model,
        enabled,
        autoApi,
        proxy: useHostedDefault
      };
    }

    endpoint(base) {
      const clean = String(base || '').replace(/\/+$/, '');
      return /\/chat\/completions$/i.test(clean) ? clean : clean + '/chat/completions';
    }

    async streamChat(messages, onDelta, options) {
      const opts = options || {};
      const cfg = this.config(opts.config);
      if (!cfg.enabled) return null;
      const requestUrl = cfg.proxy ? cfg.base : this.endpoint(cfg.base);
      const controller = new AbortController();
      this.active.add(controller);
      const externalSignal = opts.signal;
      const forwardAbort = () => controller.abort();
      if (externalSignal) {
        if (externalSignal.aborted) controller.abort();
        else externalSignal.addEventListener('abort', forwardAbort, { once: true });
      }
      let idleTimer = null;
      let headers = {
        'Content-Type': 'application/json',
        'Accept': 'text/event-stream, application/json'
      };
      if (cfg.key && !cfg.proxy) headers.Authorization = 'Bearer ' + cfg.key;
      const arm = () => {
        clearTimeout(idleTimer);
        idleTimer = setTimeout(() => controller.abort(), 30000);
      };
      arm();
      try {
        const response = await fetch(requestUrl, {
          method: 'POST',
          signal: controller.signal,
          headers,
          body: JSON.stringify({
            model: cfg.model,
            temperature: opts.temperature == null ? 0.2 : opts.temperature,
            max_tokens: opts.maxTokens,
            stream: true,
            messages
          })
        });
        if (!response.ok) throw new Error('HTTP ' + response.status);
        const contentType = String(response.headers.get('content-type') || '').toLowerCase();
        let full = '';
        if (contentType.includes('application/json') || !response.body || !response.body.getReader) {
          const data = await response.json();
          const content = data && data.choices && data.choices[0]
            && (data.choices[0].message && data.choices[0].message.content
              || data.choices[0].text);
          if (!content) throw new Error('接口返回为空');
          full = String(content);
          if (onDelta) onDelta(full, full);
          return { text: full, engine: opts.label || '自定义接口', mock: false };
        }
        const reader = response.body.getReader();
        const decoder = new TextDecoder('utf-8');
        let buffer = '';
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          arm();
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split(/\r?\n/);
          buffer = lines.pop();
          for (const rawLine of lines) {
            const line = rawLine.trim();
            if (!line || !/^data:/i.test(line)) continue;
            const payload = line.replace(/^data:\s*/i, '').trim();
            if (!payload || payload === '[DONE]') continue;
            try {
              const data = JSON.parse(payload);
              const delta = data && data.choices && data.choices[0]
                && (data.choices[0].delta && data.choices[0].delta.content
                  || data.choices[0].message && data.choices[0].message.content
                  || data.choices[0].text);
              if (!delta) continue;
              full += String(delta);
              if (onDelta) onDelta(String(delta), full);
            } catch (_) {}
          }
        }
        if (!full.trim()) throw new Error('接口未返回可读内容');
        return { text: full, engine: opts.label || '自定义接口（流式）', mock: false };
      } catch (err) {
        const message = err && err.name === 'AbortError' ? '接口超时' : (err.message || '网络/CORS 错误');
        this.lastError = { message, at: Date.now(), endpoint: requestUrl };
        PR.diag && PR.diag('[ai:request-fail]', this.lastError);
        if (!opts.quiet) {
          PR.toast && PR.toast(
            cfg.proxy
              ? '站点默认 AI 服务暂时不可用（' + message + '），已回退 Mock'
              : 'AI 接口失败（' + message + '），已回退 Mock；请检查 Base URL / Key / CORS',
            'warn',
            6000
          );
        }
        return null;
      } finally {
        clearTimeout(idleTimer);
        this.active.delete(controller);
        if (externalSignal) externalSignal.removeEventListener('abort', forwardAbort);
      }
    }

    async chat(messages, options) {
      return this.streamChat(messages, null, options);
    }

    async testConnection(override) {
      const result = await this.streamChat(
        [{ role: 'user', content: '只回复 OK。' }],
        null,
        { config: Object.assign({}, override, { force: true }), quiet: true, maxTokens: 8, label: '连接测试' }
      );
      return !!result;
    }

    mockTerms(text) {
      const lower = String(text || '').toLowerCase();
      const terms = [];
      for (const [en, zh] of Object.entries(MOCK_DICT)) {
        if (lower.includes(en)) terms.push(en + ' → ' + zh);
      }
      return [...new Set(terms)].slice(0, 12);
    }

    mockTranslate(text, presetZh) {
      if (presetZh) return { text: presetZh, engine: '示例预置译文（Mock）', mock: true };
      const terms = this.mockTerms(text);
      const source = String(text || '').trim().slice(0, 80);
      return {
        text: '【Mock 占位译文 · 非真实 AI 输出】\n'
          + (terms.length ? '命中内置术语：' + terms.join('；') + '。\n' : '')
          + '原文示范：' + source + (String(text || '').length > 80 ? '…' : '') + '\n'
          + '完整语义翻译请在「设置 → AI 服务」配置接口后重试。此结果仅用于演示交互与排版。',
        engine: 'Mock 术语对照',
        mock: true
      };
    }

    emitMock(result, onDelta) {
      if (onDelta) onDelta(result.text, result.text);
      return result;
    }

    async translateStream(text, context, onDelta, options, presetZh) {
      const opts = options || {};
      const remote = await this.streamChat([
        { role: 'system', content: '你是学术论文翻译助手。把用户给出的文本翻译为简体中文，保留引用编号与术语，只输出译文。' },
        { role: 'user', content: '上下文：' + (context || '（无）') + '\n\n待翻译文本：' + text }
      ], onDelta, {
        quiet: opts.quiet,
        label: '自定义接口（流式）',
        temperature: 0.1
      });
      return remote || this.emitMock(this.mockTranslate(text, presetZh), onDelta);
    }

    async translate(text, context, presetZh, options) {
      const result = await this.translateStream(text, context, null, options, presetZh);
      return result;
    }

    blockMockTranslation(block) {
      const terms = this.mockTerms(block.text);
      return '【Mock 示例译文】'
        + (terms.length ? '术语：' + terms.slice(0, 4).join('；') + '。' : '')
        + '本段为占位内容的演示译文，非真实翻译；配置 AI 接口后将替换为完整译文。';
    }

    // 全文 Prompt：按 Block_N 顺序拼接，控制在约 10k tokens 的字符预算内。
    buildAnswerContext(question, content) {
      const items = PR.DocumentModel.aiContextBlocks(content.doc);
      const MAX_TOKENS = 10000;
      const estimate = (text) => {
        const cjk = (text.match(/[\u4e00-\u9fff]/g) || []).length;
        return cjk + (text.length - cjk) / 4;
      };
      const used = [];
      let tokens = 0;
      for (const item of items) {
        const block = item.block;
        let text = String(block.text || '').replace(/\s+/g, ' ').trim();
        if (!text) continue;
        const line = '[' + item.label + '] p.' + block.page + ' · ' + text;
        const cost = estimate(line) + 4;
        if (tokens + cost > MAX_TOKENS) {
          if (!used.length) used.push({ label: item.label, page: block.page, text: text.slice(0, Math.floor(MAX_TOKENS * 2)) });
          break;
        }
        used.push({ label: item.label, page: block.page, text });
        tokens += cost;
      }
      const systemText = used.map((u) => '[' + u.label + '] p.' + u.page + ' · ' + u.text).join('\n');
      const selection = PR.state.selection;
      const selectedText = selection && selection.text ? String(selection.text).trim() : '';
      const currentPage = this.app.viewer && this.app.viewer.getCurrentPage ? this.app.viewer.getCurrentPage() : 1;
      return {
        excerpt: systemText,
        scope: '全文 ' + used.length + '/' + items.length + ' 个 Block · 约 ' + (tokens >= 1000 ? Math.round(tokens / 1000) + 'k' : Math.round(tokens)) + ' tokens',
        selectedText,
        currentPage
      };
    }

    async answerStream(question, content, onDelta, options) {
      const opts = options || {};
      const context = this.buildAnswerContext(question, content);
      const meta = this.app.library.paper(this.app.state.currentId);
      const system = '你是论文阅读助手。只依据下面提供的论文全文上下文回答，不确定时明确说明。\n'
        + '回答必须使用 Markdown（可用标题、列表、粗体、表格、代码块和 $...$ 公式）。\n'
        + '引用原文时必须使用 [Block_N] 标识，N 为上下文中给出的 Block 编号，例如 [Block_12]。\n'
        + '不要编造不存在于上下文中的 Block。\n\n'
        + '【论文全文上下文（' + context.scope + '）】\n' + context.excerpt;
      const userParts = [];
      userParts.push('论文《' + ((meta && meta.title) || '') + '》');
      userParts.push('当前阅读页：p.' + context.currentPage);
      if (context.selectedText) userParts.push('用户当前划词：' + context.selectedText);
      userParts.push('问题：' + question);
      const remote = await this.streamChat([
        { role: 'system', content: system },
        { role: 'user', content: userParts.join('\n') }
      ], onDelta, {
        quiet: opts.quiet,
        label: '自定义接口（流式）'
      });
      if (remote) return Object.assign(remote, { scope: context.scope });
      const mock = this.mockAnswer(question, content);
      mock.scope = context.scope;
      return this.emitMock(mock, onDelta);
    }

    renderMarkdownInto(container, markdown) {
      if (!container) return '';
      const source = String(markdown || '');
      let html = '';
      try {
        html = window.marked
          ? window.marked.parse(source, { gfm: true, breaks: true })
          : '<pre>' + PR.esc(source) + '</pre>';
      } catch (_) {
        html = '<pre>' + PR.esc(source) + '</pre>';
      }
      if (window.DOMPurify) {
        html = window.DOMPurify.sanitize(html, {
          FORBID_TAGS: ['style', 'iframe', 'form', 'input', 'button', 'svg', 'img', 'video', 'audio', 'object', 'embed', 'link', 'meta'],
          FORBID_ATTR: ['style', 'onerror', 'onclick', 'onload']
        });
      }
      container.innerHTML = html;
      container.querySelectorAll('a').forEach((a) => {
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
      });
      if (window.renderMathInElement) {
        try {
          window.renderMathInElement(container, {
            delimiters: [
              { left: '$$', right: '$$', display: true },
              { left: '$', right: '$', display: false },
              { left: '\\(', right: '\\)', display: false },
              { left: '\\[', right: '\\]', display: true }
            ],
            throwOnError: false,
            ignoredTags: ['script', 'noscript', 'style', 'textarea', 'pre', 'code']
          });
        } catch (_) {}
      }
      return html;
    }

    parsePaperPayload(text) {
      const source = String(text || '').replace(/```(?:json)?/gi, '').trim();
      let data = null;
      try { data = JSON.parse(source); } catch (_) {
        const arrayStart = source.indexOf('[');
        const arrayEnd = source.lastIndexOf(']');
        const objStart = source.indexOf('{');
        const objEnd = source.lastIndexOf('}');
        try {
          if (arrayStart >= 0 && arrayEnd > arrayStart) data = JSON.parse(source.slice(arrayStart, arrayEnd + 1));
          else if (objStart >= 0 && objEnd > objStart) data = JSON.parse(source.slice(objStart, objEnd + 1));
        } catch (_) {}
      }
      const raw = Array.isArray(data) ? data
        : data && Array.isArray(data.papers) ? data.papers
          : data && Array.isArray(data.results) ? data.results
            : data && Array.isArray(data.items) ? data.items : [];
      return raw.map((item) => ({
        title: String(item.title || item.name || '').replace(/<[^>]+>/g, '').trim(),
        authors: Array.isArray(item.authors) ? item.authors.map(String).join(', ') : String(item.authors || item.author || '').trim(),
        year: String(item.year || item.published || '').replace(/\D/g, '').slice(0, 4),
        doi: String(item.doi || item.DOI || '').replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, '').trim(),
        reason: String(item.reason || item.why || '').trim()
      })).filter((item) => item.title).slice(0, 8);
    }

    async recommendPapers(query) {
      const remote = await this.streamChat([
        {
          role: 'system',
          content: '你是学术文献检索助手。根据用户需求推荐真实存在的论文，只输出纯 JSON，不要 Markdown、不要解释。'
            + '格式：{"papers":[{"title":"","authors":"","year":"","doi":"","reason":""}]}。'
            + '最多 6 篇；不确定的字段留空；禁止编造 DOI。'
        },
        { role: 'user', content: String(query || '') }
      ], null, { quiet: true, label: 'AI 文献推荐', temperature: 0.2 });
      if (!remote) return { items: [], engine: 'AI 文献推荐', error: 'AI 接口未配置或不可用' };
      const items = this.parsePaperPayload(remote.text);
      if (!items.length) return { items: [], engine: remote.engine, error: 'AI 返回不是可解析的论文 JSON' };
      return { items, engine: remote.engine, mock: false };
    }

    async lookupDictionaryEntry(word, options) {
      const opts = options || {};
      const remote = await this.streamChat([
        { role: 'system', content: '你是中英词典。只输出纯 JSON：{"word":"","phonetic":"","meanings":[{"pos":"noun","cn":["中文释义"]}]}。不要分析上下文，不要追加解释。' },
        { role: 'user', content: String(word || '') }
      ], null, { quiet: true, temperature: 0, label: '词典 AI 轻量', signal: opts.signal });
      if (!remote) return null;
      const source = remote.text.replace(/```(?:json)?/gi, '').trim();
      const start = source.indexOf('{');
      const end = source.lastIndexOf('}');
      if (start < 0 || end <= start) return null;
      try {
        const data = JSON.parse(source.slice(start, end + 1));
        const means = Array.isArray(data.meanings) ? data.meanings.map((m) => ({
          pos: String(m.pos || '').trim(),
          cn: Array.isArray(m.cn) ? m.cn.map(String).filter(Boolean) : []
        })).filter((m) => m.cn.length) : [];
        if (!means.length) return null;
        return {
          word: String(data.word || word || '').trim(),
          phonetic: String(data.phonetic || '').trim(),
          meanings: means,
          source: '词典',
          engine: 'AI 轻量词条（无上下文）'
        };
      } catch (_) {
        return null;
      }
    }

    // 选区上下文：只从 Block 文本流取选区前后各 50 字符，不跨块。
    rangeContext(selection) {
      if (!selection) return '';
      const block = PR.state.content && PR.state.content.doc.blocks
        .find((b) => b.id === (selection.anchor && selection.anchor.paragraphId));
      const text = String((block && block.text) || selection.text || '');
      if (!text) return '';
      const selected = String(selection.text || '').trim();
      let index = selection.anchor && Number.isFinite(selection.anchor.charStart) ? selection.anchor.charStart : -1;
      if (index < 0 || (selected && text.slice(index, index + selected.length) !== selected)) {
        index = selected ? text.indexOf(selected) : 0;
      }
      if (index < 0) index = 0;
      const start = Math.max(0, index - 50);
      const end = Math.min(text.length, index + selected.length + 50);
      return (start > 0 ? '…' : '') + text.slice(start, end).trim() + (end < text.length ? '…' : '');
    }

    sentenceContext(selection) {
      return this.rangeContext(selection);
    }

    async explainTermInContext(term, context, onDelta, options) {
      const opts = options || {};
      const remote = await this.streamChat([
        { role: 'system', content: '你是学术语境翻译助手。结合上下文，精确解释用户选中词/短语在此处的含义，并给出中文翻译；先解释后译文；使用 Markdown，不要编造上下文之外的信息。' },
        { role: 'user', content: '上下文：' + (context || '（无）') + '\n\n选中的词/短语：' + term }
      ], onDelta, { quiet: opts.quiet, label: 'AI 语境翻译', temperature: 0.1, signal: opts.signal });
      if (remote) return remote;
      const mock = this.mockTranslate(term, null);
      mock.engine = 'Mock 语境翻译';
      return this.emitMock(mock, onDelta);
    }

    async answer(question, content) {
      return this.answerStream(question, content, null);
    }

    mockAnswer(question, content) {
      const paragraphs = PR.DocumentModel.materializeParagraphs(content.doc).filter((p) => ['p', 'abstract', 'box', 'sidebar'].includes(p.type));
      const tokens = String(question || '').match(/[A-Za-z]{3,}|[\u4e00-\u9fa5]{2,}/g) || [];
      const scored = paragraphs.map((p) => {
        const hay = String(p.text || '').toLowerCase();
        let score = 0;
        for (const token of tokens) {
          const t = token.toLowerCase();
          if (hay.includes(t)) score += 2;
          else if (/[\u4e00-\u9fa5]/.test(t)) {
            for (let i = 0; i < t.length - 1; i++) if (hay.includes(t.slice(i, i + 2))) score += 1;
          }
        }
        return { p, score };
      }).sort((a, b) => b.score - a.score);
      const picked = scored.filter((s) => s.score > 0).slice(0, 2).map((s) => s.p);
      const use = picked.length ? picked : paragraphs.slice(0, 2);
      const quotes = use.map((p) =>
        '「' + String(p.text).slice(0, 160) + '…」〔段落 ' + p.id + ' · 第' + p.page + '页〕'
      ).join('\n\n');
      return {
        text: '（Mock 检索式回答，非真实 AI 生成）\n根据当前论文中与问题最相关的段落：\n\n'
          + (quotes || '当前文献暂无可检索段落。')
          + '\n\n请点击段落锚点回跳原文核对。配置 AI 接口后可生成完整回答。',
        engine: 'Mock 检索式回答',
        mock: true
      };
    }

  }

  PR.AIService = AIService;
})();
