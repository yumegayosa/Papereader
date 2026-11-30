/* ============================================================
 * Papereader · services/dictionary-service.js
 * 中英词典查询：ECDICT 离线学术词库 + 词形回退 + 学术优选释义 + AI 轻量词条 fallback。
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

  // 学术场景里最容易被错误首义覆盖的词，优先展示这些释义。
  const ACADEMIC_OVERRIDES = {
    method: { pos: 'n.', cn: ['方法', '办法'] },
    analysis: { pos: 'n.', cn: ['分析', '解析'] },
    result: { pos: 'n.', cn: ['结果', '研究结果'] },
    results: { pos: 'n.', cn: ['结果', '研究结果'] },
    analyses: { pos: 'n.', cn: ['分析（复数）', '检验'] },
    hypotheses: { pos: 'n.', cn: ['假设（复数）', '假说'] },
    taxa: { pos: 'n.', cn: ['分类单元（复数）'] },
    genera: { pos: 'n.', cn: ['属（复数）'] },
    data: { pos: 'n.', cn: ['数据', '资料'] },
    abstract: { pos: 'n./adj.', cn: ['摘要', '抽象的'] },
    introduction: { pos: 'n.', cn: ['引言', '介绍'] },
    discussion: { pos: 'n.', cn: ['讨论'] },
    conclusion: { pos: 'n.', cn: ['结论'] },
    reference: { pos: 'n.', cn: ['参考文献', '引用', '参考'] },
    citation: { pos: 'n.', cn: ['引用', '引文'] },
    figure: { pos: 'n.', cn: ['图', '图形', '插图', '数字'] },
    table: { pos: 'n.', cn: ['表格', '数据表', '桌子'] },
    caption: { pos: 'n.', cn: ['图注', '说明文字', '标题'] },
    species: { pos: 'n.', cn: ['物种', '种'] },
    evolutionary: { pos: 'adj.', cn: ['进化的', '演化上的'] },
    mitochondrial: { pos: 'adj.', cn: ['线粒体的'] },
    phylogenetic: { pos: 'adj.', cn: ['系统发育的', '种系发生的'] },
    phylogeny: { pos: 'n.', cn: ['系统发育', '种系发生'] },
    calibration: { pos: 'n.', cn: ['校准', '标定'] },
    hypothesis: { pos: 'n.', cn: ['假设', '假说'] },
    significance: { pos: 'n.', cn: ['显著性', '重要性', '意义'] },
    specimen: { pos: 'n.', cn: ['标本', '样本'] },
    clade: { pos: 'n.', cn: ['进化支', '分支'] },
    morphology: { pos: 'n.', cn: ['形态学', '形态'] },
    taxonomy: { pos: 'n.', cn: ['分类学'] },
    sequence: { pos: 'n./v.', cn: ['序列', '顺序', '测序'] },
    alignment: { pos: 'n.', cn: ['比对', '对齐'] },
    annotation: { pos: 'n.', cn: ['注释', '标注'] },
    artifact: { pos: 'n.', cn: ['制品', '人工产物', '伪影'] },
    dataset: { pos: 'n.', cn: ['数据集'] },
    abundance: { pos: 'n.', cn: ['丰度', '丰富度'] },
    divergence: { pos: 'n.', cn: ['分化', '分歧'] },
    dispersal: { pos: 'n.', cn: ['扩散', '散布'] },
    trait: { pos: 'n.', cn: ['性状', '特征'] },
    lineage: { pos: 'n.', cn: ['谱系', '世系'] },
    endemic: { pos: 'adj.', cn: ['特有的', '地方性的'] },
    morphometric: { pos: 'adj.', cn: ['形态测量的'] },
    ontogeny: { pos: 'n.', cn: ['个体发育'] },
    phylogenomics: { pos: 'n.', cn: ['系统发育基因组学'] },
    genome: { pos: 'n.', cn: ['基因组'] },
    genomic: { pos: 'adj.', cn: ['基因组的'] },
    protein: { pos: 'n.', cn: ['蛋白质'] },
    ecology: { pos: 'n.', cn: ['生态学'] },
    adaptation: { pos: 'n.', cn: ['适应'] },
    diversity: { pos: 'n.', cn: ['多样性'] },
    systematics: { pos: 'n.', cn: ['系统学'] },
    taxonomic: { pos: 'adj.', cn: ['分类学的'] },
    taxon: { pos: 'n.', cn: ['分类单元'] },
    holotype: { pos: 'n.', cn: ['正模标本'] },
    paratype: { pos: 'n.', cn: ['副模标本'] },
    voucher: { pos: 'n.', cn: ['凭证标本'] },
    larva: { pos: 'n.', cn: ['幼虫'] },
    larvae: { pos: 'n.', cn: ['幼虫（复数）'] },
    elytra: { pos: 'n.', cn: ['鞘翅'] },
    allele: { pos: 'n.', cn: ['等位基因'] },
    locus: { pos: 'n.', cn: ['位点'] },
    loci: { pos: 'n.', cn: ['位点（复数）'] },
    genotype: { pos: 'n.', cn: ['基因型'] },
    phenotype: { pos: 'n.', cn: ['表型'] },
    monophyletic: { pos: 'adj.', cn: ['单系的'] },
    paraphyletic: { pos: 'adj.', cn: ['并系的'] },
    polyphyletic: { pos: 'adj.', cn: ['多系的'] },
    synapomorphy: { pos: 'n.', cn: ['共有衍征'] },
    apomorphy: { pos: 'n.', cn: ['衍征'] },
    homology: { pos: 'n.', cn: ['同源性', '同源'] },
    homoplasy: { pos: 'n.', cn: ['同塑性'] },
    ortholog: { pos: 'n.', cn: ['直系同源基因'] },
    paralog: { pos: 'n.', cn: ['旁系同源基因'] },
    introgression: { pos: 'n.', cn: ['基因渗入'] },
    speciation: { pos: 'n.', cn: ['物种形成'] },
    extinction: { pos: 'n.', cn: ['灭绝'] },
    migration: { pos: 'n.', cn: ['迁移'] },
    vicariance: { pos: 'n.', cn: ['隔离分化'] },
    allometry: { pos: 'n.', cn: ['异速生长'] },
    dimorphism: { pos: 'n.', cn: ['二态性', '二型现象'] },
    trimorphism: { pos: 'n.', cn: ['三态性', '三型现象'] },
    mandible: { pos: 'n.', cn: ['上颚', '下颌骨'] },
    genitalia: { pos: 'n.', cn: ['外生殖器'] },
    nomenclature: { pos: 'n.', cn: ['命名法'] },
    synonymy: { pos: 'n.', cn: ['异名关系', '同义词关系'] },
    conspecific: { pos: 'adj.', cn: ['同种的'] },
    interspecific: { pos: 'adj.', cn: ['种间的'] },
    intraspecific: { pos: 'adj.', cn: ['种内的'] },
    subspecies: { pos: 'n.', cn: ['亚种'] },
    endemism: { pos: 'n.', cn: ['特有性', '特有分布'] },
    richness: { pos: 'n.', cn: ['丰富度'] },
    composition: { pos: 'n.', cn: ['组成', '成分'] },
    distribution: { pos: 'n.', cn: ['分布'] },
    sampling: { pos: 'n.', cn: ['采样', '取样'] },
    coverage: { pos: 'n.', cn: ['覆盖度', '覆盖率'] },
    variance: { pos: 'n.', cn: ['方差', '变异'] },
    regression: { pos: 'n.', cn: ['回归'] },
    correlation: { pos: 'n.', cn: ['相关性', '相关'] },
    sensitivity: { pos: 'n.', cn: ['敏感性', '灵敏度'] },
    specificity: { pos: 'n.', cn: ['特异性', '专一性'] },
    bootstrap: { pos: 'n./v.', cn: ['自助法', '自举'] },
    inference: { pos: 'n.', cn: ['推断', '推论'] },
    clustering: { pos: 'n.', cn: ['聚类', '聚集'] },
    sequencing: { pos: 'n.', cn: ['测序'] },
    assembly: { pos: 'n.', cn: ['组装', '装配'] },
    spidroin: { pos: 'n.', cn: ['蛛丝蛋白'] },
    dorcus: { pos: 'n.', cn: ['锹甲属（Dorcus）'] },
    coleoptera: { pos: 'n.', cn: ['鞘翅目'] },
    lucanidae: { pos: 'n.', cn: ['锹甲科'] }
  };

  class DictionaryService {
    constructor(app) {
      this.app = app;
      this.cache = new Map();
      this.localMap = null;
      this.lemmaMap = new Map();
      this.localLoading = null;
    }

    normalizeTerm(term) {
      return String(term || '')
        .trim()
        .replace(/^[^A-Za-z]+|[^A-Za-z'’\- ]+$/g, '')
        .replace(/['’]s$/i, '')
        .trim();
    }

    async loadLocal() {
      if (this.localMap) return this.localMap;
      if (this.localLoading) return this.localLoading;
      this.localLoading = (async () => {
        const map = new Map();
        // ECDICT 学术子集：65k 词条，MIT；优先于旧的 FreeDict 词条。
        try {
          const response = await fetch('vendor/dict/ecdict-academic.json', { cache: 'no-store' });
          if (response.ok) {
            const data = await response.json();
            for (const [key, value] of Object.entries(data.entries || {})) {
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
                engine: 'ECDICT 离线学术词库（MIT）'
              });
            }
            this.lemmaMap = new Map(Object.entries(data.forms || {}));
          }
        } catch (_) {}
        // 只有 ECDICT 文件不可用时才回退旧词库，避免旧义覆盖学术释义。
        if (!map.size) {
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
                  engine: 'FreeDict 备用词库'
                });
              }
            }
          } catch (_) {}
        }
        for (const [word, cn] of Object.entries(COMMON)) {
          if (!map.has(word)) {
            map.set(word, {
              word, phonetic: '', translation: cn.join('；'), pos: '',
              engine: '本地学术词表（精简）'
            });
          }
        }
        for (const [word, override] of Object.entries(ACADEMIC_OVERRIDES)) {
          const existing = map.get(word);
          if (existing) {
            const extra = { pos: override.pos || '学术', cn: override.cn.slice(0, 4) };
            const seen = new Set();
            existing.meanings = [extra].concat(existing.meanings || []).map((meaning) => {
              const cn = [];
              for (const term of meaning.cn || []) {
                const normalized = String(term).trim().toLowerCase();
                if (!normalized || seen.has(normalized)) continue;
                seen.add(normalized);
                cn.push(String(term).trim());
              }
              return { pos: meaning.pos || '释义', cn: cn.slice(0, 4) };
            }).filter((meaning) => meaning.cn.length).slice(0, 3);
            existing.engine = 'ECDICT 学术词库 · 学术优先释义';
          } else {
            map.set(word, {
              word,
              phonetic: '',
              meanings: [{ pos: override.pos || '学术', cn: override.cn.slice(0, 6) }],
              engine: 'Papereader 学术词表'
            });
          }
        }
        this.localMap = map;
        return map;
      })();
      return this.localLoading;
    }

    resolveKey(term) {
      const key = String(term || '').toLowerCase();
      if (!this.localMap) return '';
      if (this.localMap.has(key)) return key;
      const lemma = this.lemmaMap.get(key);
      if (lemma && this.localMap.has(lemma)) return lemma;
      const candidates = [];
      if (/ies$/.test(key)) candidates.push(key.slice(0, -3) + 'y');
      if (/es$/.test(key)) candidates.push(key.slice(0, -2), key.slice(0, -1));
      if (/s$/.test(key) && !/ss$/.test(key)) candidates.push(key.slice(0, -1));
      if (/ied$/.test(key)) candidates.push(key.slice(0, -3) + 'y');
      if (/ed$/.test(key)) candidates.push(key.slice(0, -2), key.slice(0, -1));
      if (/ing$/.test(key)) candidates.push(key.slice(0, -3), key.slice(0, -3) + 'e');
      if (/ly$/.test(key)) candidates.push(key.slice(0, -2));
      if (/est$/.test(key)) candidates.push(key.slice(0, -3));
      if (/er$/.test(key)) candidates.push(key.slice(0, -2));
      for (const candidate of candidates) {
        if (candidate.length >= 2 && this.localMap.has(candidate)) return candidate;
      }
      return '';
    }

    localEntry(term) {
      if (!this.localMap) return null;
      const queryKey = term.toLowerCase();
      const key = this.resolveKey(queryKey);
      if (!key) return null;
      const item = this.localMap.get(key);
      if (!item) return null;
      let meanings;
      if (Array.isArray(item.meanings) && item.meanings.length) {
        meanings = item.meanings.slice(0, 3).map((meaning) => ({
          pos: meaning.pos || '释义',
          cn: (meaning.cn || []).slice(0, 4)
        })).filter((meaning) => meaning.cn.length);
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
        meanings = [...groups.entries()].slice(0, 3).map(([pos, cn]) => ({ pos, cn: cn.slice(0, 4) }));
        if (!meanings.length) meanings.push({ pos: item.pos || '释义', cn: [item.translation || '（无释义）'] });
      }
      return {
        word: item.word,
        phonetic: item.phonetic,
        meanings,
        source: '词典',
        engine: item.engine || '本地精简词库',
        matchedBy: key !== queryKey ? key : ''
      };
    }

    formatEntry(entry) {
      const lines = [entry.word + (entry.phonetic ? '  ' + entry.phonetic : '')];
      for (const meaning of entry.meanings) {
        lines.push(meaning.pos + '  ' + meaning.cn.join('；'));
      }
      if (entry.matchedBy) lines.push('（按词形 ' + entry.matchedBy + ' 匹配）');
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
        text: 'ECDICT 离线学术词库未收录「' + word + '」，AI 轻量词条也不可用（3 秒超时或未配置接口）。可改用「AI 语境翻译」。',
        engine: '词典'
      };
    }
  }

  PR.DictionaryService = DictionaryService;
})();
