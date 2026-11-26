/* ============================================================
 * Papereader · services/dictionary-service.js
 * 中英词典查询：本地精简词库 + AI 轻量词条 fallback。
 * 不分析上下文；AI 语境翻译由 AIService.explainTermInContext 单独负责。
 * 统一返回 DictEntry：
 * { word, phonetic?, meanings:[{pos,cn[]}], source, engine }
 * ============================================================ */
(function () {
  'use strict';

  const COMMON = {
    evolution: ['演化', '进化'], spider: ['蜘蛛'], spidroin: ['丝蛋白'], genome: ['基因组'],
    gene: ['基因'], protein: ['蛋白质'], structure: ['结构'], function: ['功能'],
    research: ['研究', '调查'], researcher: ['研究者'], paper: ['论文'], literature: ['文献'],
    method: ['方法'], result: ['结果'], discussion: ['讨论'], conclusion: ['结论'],
    introduction: ['引言', '介绍'], abstract: ['摘要'], reference: ['参考文献', '引用'],
    citation: ['引用'], figure: ['图', '图形'], table: ['表格'], caption: ['图注', '标题'],
    annotation: ['批注', '注释'], bookmark: ['书签'], vocabulary: ['词汇', '词库'],
    context: ['上下文', '语境'], document: ['文档', '文献'], translation: ['翻译'],
    hypothesis: ['假设'], experiment: ['实验'], dataset: ['数据集'], analysis: ['分析'],
    diversity: ['多样性'], divergence: ['分化', '分歧'], phylogeny: ['系统发育'],
    mitochondrial: ['线粒体的'], adaptation: ['适应'], ecology: ['生态学'],
    dispersal: ['扩散', '散布'], comparative: ['比较的'], recent: ['最近的', '近期的']
  };

  class DictionaryService {
    constructor(app) {
      this.app = app;
      this.cache = new Map();
      this.localMap = null;
      this.localLoading = null;
    }

    normalizeTerm(term) {
      return String(term || '').trim().replace(/^[^A-Za-z]+|[^A-Za-z'’\- ]+$/g, '');
    }

    parseCsv(text) {
      const rows = [];
      let row = [];
      let field = '';
      let quoted = false;
      for (let i = 0; i < text.length; i++) {
        const ch = text[i];
        if (quoted) {
          if (ch === '"' && text[i + 1] === '"') { field += '"'; i++; }
          else if (ch === '"') quoted = false;
          else field += ch;
        } else if (ch === '"') quoted = true;
        else if (ch === ',') { row.push(field); field = ''; }
        else if (ch === '\n') { row.push(field); rows.push(row); row = []; field = ''; }
        else if (ch !== '\r') field += ch;
      }
      if (field || row.length) { row.push(field); rows.push(row); }
      return rows;
    }

    async loadLocal() {
      if (this.localMap) return this.localMap;
      if (this.localLoading) return this.localLoading;
      this.localLoading = (async () => {
        const map = new Map();
        // FreeDict + WikDict English–Chinese：24,772 个离线词头（CC-BY-SA 3.0）。
        try {
          const response = await fetch('vendor/dict/freedict-eng-zho.json', { cache: 'no-store' });
          if (response.ok) {
            const data = await response.json();
            for (const [key, value] of Object.entries(data || {})) {
              if (!Array.isArray(value)) continue;
              const meanings = (value[2] || []).map((m) => ({
                pos: String((m && m[0]) || '释义'),
                cn: Array.isArray(m && m[1]) ? m[1].map(String) : []
              })).filter((m) => m.cn.length);
              if (!meanings.length) continue;
              map.set(key, {
                word: String(value[0] || key),
                phonetic: String(value[1] || ''),
                meanings,
                engine: 'FreeDict + WikDict 离线词库'
              });
            }
          }
        } catch (_) {}
        for (const [word, cn] of Object.entries(COMMON)) {
          if (!map.has(word)) {
            map.set(word, {
              word, phonetic: '', translation: cn.join('；'), pos: '',
              engine: '本地学术词表（精简）'
            });
          }
        }
        try {
          const response = await fetch('vendor/dict/ecdict.mini.csv', { cache: 'no-store' });
          if (response.ok) {
            const rows = this.parseCsv(await response.text());
            const header = rows.shift() || [];
            const idx = {};
            header.forEach((name, i) => { idx[name.trim()] = i; });
            for (const row of rows) {
              const word = String(row[idx.word] || '').trim();
              if (!word) continue;
              const key = word.toLowerCase();
              if (map.has(key)) continue;
              map.set(key, {
                word,
                phonetic: String(row[idx.phonetic] || '').trim(),
                translation: String(row[idx.translation] || '').replace(/\\n/g, '\n').trim(),
                pos: String(row[idx.pos] || '').trim(),
                engine: 'ECDICT 离线精简'
              });
            }
          }
        } catch (_) {}
        this.localMap = map;
        return map;
      })();
      return this.localLoading;
    }

    localEntry(term) {
      if (!this.localMap) return null;
      const item = this.localMap.get(term.toLowerCase());
      if (!item) return null;
      let meanings;
      if (Array.isArray(item.meanings) && item.meanings.length) {
        meanings = item.meanings.slice(0, 8);
      } else {
        const lines = String(item.translation || '').split(/\n+/).map((s) => s.trim()).filter(Boolean);
        const groups = new Map();
        for (const line of lines) {
          const match = line.match(/^([a-z]+\.?)\s+(.+)$/i);
          const pos = match ? match[1].replace(/\.$/, '') : (item.pos || '释义');
          const cn = match ? match[2] : line;
          if (!groups.has(pos)) groups.set(pos, []);
          groups.get(pos).push(cn.replace(/^\[网络\]\s*/, '').trim());
        }
        meanings = [...groups.entries()].slice(0, 6).map(([pos, cn]) => ({ pos, cn: cn.slice(0, 4) }));
        if (!meanings.length) meanings.push({ pos: item.pos || '释义', cn: [item.translation || '（无释义）'] });
      }
      return {
        word: item.word,
        phonetic: item.phonetic,
        meanings,
        source: '词典',
        engine: item.engine || '本地精简词库'
      };
    }

    formatEntry(entry) {
      const lines = [entry.word + (entry.phonetic ? '  ' + entry.phonetic : '')];
      for (const meaning of entry.meanings) {
        lines.push(meaning.pos + '  ' + meaning.cn.join('；'));
      }
      lines.push('');
      lines.push('来源：' + entry.source + ' · ' + entry.engine);
      lines.push('静态词条，不分析上下文。');
      return lines.join('\n');
    }

    async lookup(term) {
      const word = this.normalizeTerm(term);
      if (!word) {
        return {
          found: false,
          word: String(term || ''),
          text: '词典查询只支持英文单词或词组；中文词汇请使用「AI 语境翻译」。',
          engine: '词典'
        };
      }
      const key = word.toLowerCase();
      const cached = this.cache.get(key);
      if (cached && Date.now() - cached.at < 30 * 60 * 1000) return Object.assign({}, cached.value);
      await this.loadLocal();
      const local = this.localEntry(word);
      if (local) {
        const value = { found: true, word: local.word, entry: local, text: this.formatEntry(local), engine: local.engine };
        this.cache.set(key, { at: Date.now(), value });
        return Object.assign({}, value);
      }
      if (PR.settings.aiMode === 'api' && PR.settings.apiBase) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 2600);
        try {
          const aiEntry = await this.app.ai.lookupDictionaryEntry(word, { signal: controller.signal });
          if (aiEntry) {
            aiEntry.source = '词典';
            aiEntry.engine = aiEntry.engine || 'AI 轻量词条（无上下文）';
            const value = { found: true, word: aiEntry.word, entry: aiEntry, text: this.formatEntry(aiEntry), engine: aiEntry.engine };
            this.cache.set(key, { at: Date.now(), value });
            return Object.assign({}, value);
          }
        } catch (_) {
        } finally {
          clearTimeout(timer);
        }
      }
      return {
        found: false,
        word,
        text: '本地精简词库未收录「' + word + '」，AI 轻量词条也不可用（3 秒超时或未配置接口）。可改用「AI 语境翻译」。',
        engine: '词典'
      };
    }
  }

  PR.DictionaryService = DictionaryService;
})();
