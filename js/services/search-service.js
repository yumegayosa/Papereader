/* ============================================================
 * Papereader · services/search-service.js
 * 双轨检索适配器：
 *  - 学术轨：arXiv（默认）、Crossref DOI / works、Semantic Scholar（节流）
 *  - 直连失败自动降级到自定义 / AllOrigins / corsproxy.io CORS 代理；密钥不随代理发送
 *  - 通用轨：必须经可配置后端代理（Google CSE / SerpAPI），避免 CORS 与 Key 暴露
 *  - 统一输出 Paper：{ title, authors, year, doi, url, source, venue, abstract, pdfUrl }
 *  - DOI / 论文 URL 自动路由；关键词双轨合并去重；相同 query 缓存 5 分钟
 * ============================================================ */
(function () {
  'use strict';

  const CACHE_TTL = 5 * 60 * 1000;
  const S2_INTERVAL = 1100;
  const TIMEOUT = 10000;
  const PROXY_TIMEOUT = 9000;
  // 公共 CORS 代理只作为直连失败后的降级通道；不携带任何 API Key。
  const BUILTIN_CORS_PROXIES = [
    { name: 'AllOrigins', build: (url) => 'https://api.allorigins.win/raw?url=' + encodeURIComponent(url) },
    { name: 'corsproxy.io', build: (url) => 'https://corsproxy.io/?url=' + encodeURIComponent(url) }
  ];

  class SearchError extends Error {
    constructor(message, code) {
      super(message);
      this.name = 'SearchError';
      this.code = code || 'network';
    }
  }

  class SearchService {
    constructor(app) {
      this.app = app;
      this.cache = new Map();
      this.pending = new Map();
      this.lastS2At = 0;
      this.s2QuotaUntil = 0;
      this.generalQuotaUntil = 0;
      this.oaCache = new Map();
      this.aiVerifyCache = new Map();
    }

    detect(raw) {
      const query = String(raw || '').trim();
      if (!query) return { type: 'empty', value: '' };
      const doiCandidate = query
        .replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, '')
        .replace(/^doi:\s*/i, '')
        .replace(/[.,;]+$/, '')
        .trim();
      if (/^10\.\d{4,9}\/[-._;()/:A-Z0-9]+$/i.test(doiCandidate)) {
        return { type: 'doi', value: doiCandidate };
      }
      if (/^https?:\/\//i.test(query)) return { type: 'url', value: query };
      return { type: 'query', value: query };
    }

    async search(rawQuery, options) {
      const opts = options || {};
      const query = String(rawQuery || '').trim();
      if (!query) return { items: [], warnings: ['请输入 DOI、关键词或论文 URL'], tracks: [], route: 'empty' };
      const route = this.detect(query);
      if (route.type === 'url') {
        return { items: [this.directCard(query, '链接直达')], warnings: [], tracks: [{ name: 'URL', ok: true, count: 1 }], route: 'url', cached: false };
      }
      const source = opts.source || 'auto';
      const fileType = opts.fileType === 'pdf' ? 'pdf' : '';
      const key = [route.type, route.value, source, fileType].join('|');
      const hit = this.cache.get(key);
      if (hit && Date.now() - hit.at < CACHE_TTL) {
        return Object.assign({}, hit.result, { cached: true });
      }
      if (this.pending.has(key)) return this.pending.get(key);
      const promise = this.run(route, query, source, fileType)
        .then((result) => {
          this.cache.set(key, { at: Date.now(), result });
          return result;
        })
        .finally(() => this.pending.delete(key));
      this.pending.set(key, promise);
      return promise;
    }

    async run(route, query, source, fileType) {
      if (route.type === 'doi') return this.searchDoi(route.value, source);
      return this.searchKeywords(query, source, fileType);
    }

    directCard(url, label) {
      let host = url;
      try { host = new URL(url).hostname.replace(/^www\./, '') + new URL(url).pathname; } catch (_) {}
      return {
        id: 'url-' + PR.uid(),
        title: host || url,
        authors: '',
        year: '',
        doi: '',
        url,
        source: label || '链接',
        sourceKey: 'link',
        venue: label || '外部链接',
        abstract: '直接打开外部论文页面：' + url,
        pdfUrl: /\.pdf(?:$|[?#])/i.test(url) ? url : '',
        type: 'link',
        isDirectLink: true
      };
    }

    async searchDoi(doi, source) {
      const warnings = [];
      const tracks = [];
      const items = [];
      try {
        const item = await this.crossrefDoi(doi);
        if (item) items.push(item);
        tracks.push({ name: 'Crossref DOI', ok: true, count: item ? 1 : 0 });
      } catch (err) {
        warnings.push(this.friendlyTrackError('Crossref', err));
        tracks.push({ name: 'Crossref DOI', ok: false, count: 0 });
      }
      if (!items.length) {
        try {
          const item = await this.semanticDoi(doi);
          if (item) items.push(item);
          tracks.push({ name: 'Semantic Scholar DOI', ok: true, count: item ? 1 : 0 });
        } catch (err) {
          if (err && err.code === 'quota') this.s2QuotaUntil = Date.now() + 10 * 60 * 1000;
          warnings.push(this.friendlyTrackError('Semantic Scholar', err));
          tracks.push({ name: 'Semantic Scholar DOI', ok: false, count: 0 });
        }
      }
      if (!items.length) {
        items.push(this.directCard('https://doi.org/' + doi, 'DOI 直达'));
        warnings.push('元数据接口不可用，已提供 DOI 官网直达链接。');
      }
      return { items: this.dedupe(items), warnings, tracks, route: 'doi', cached: false };
    }

    async searchKeywords(query, source, fileType) {
      const warnings = [];
      const tracks = [];
      const academic = [];
      const general = [];
      const proxy = this.proxyUrl();
      const generalRequested = source === 'auto' || source === 'general';
      const academicRequested = source !== 'general';

      if (generalRequested && !proxy) {
        warnings.push('通用搜索轨未配置后端代理（设置 → 网络与 API），本次只使用学术轨。');
      }

      const jobs = [];
      const effectiveSource = source === 'general' && !proxy ? 'academic' : source;
      if (academicRequested || (source === 'general' && !proxy)) {
        jobs.push(...this.academicTasks(query, effectiveSource));
      }
      if (generalRequested && proxy && this.generalQuotaUntil < Date.now()) {
        jobs.push({ name: '通用搜索', fn: () => this.generalSearch(query, fileType) });
      } else if (generalRequested && proxy && this.generalQuotaUntil >= Date.now()) {
        warnings.push('通用轨配额冷却中，已自动跳过并保留学术轨结果。');
      }

      const settled = await Promise.allSettled(jobs.map((job) => job.fn()));
      settled.forEach((result, index) => {
        const name = jobs[index].name;
        if (result.status === 'fulfilled') {
          const list = Array.isArray(result.value) ? result.value : [];
          tracks.push({ name, ok: true, count: list.length });
          if (name === '通用搜索') general.push(...list);
          else academic.push(...list);
        } else {
          tracks.push({ name, ok: false, count: 0 });
          const err = result.reason;
          warnings.push(this.friendlyTrackError(name, err));
          if (err && err.code === 'quota') {
            if (name === 'Semantic Scholar') this.s2QuotaUntil = Date.now() + 10 * 60 * 1000;
            if (name === '通用搜索') this.generalQuotaUntil = Date.now() + 5 * 60 * 1000;
          }
        }
      });

      // 仅通用轨模式失败（配额/代理故障）时自动降级到纯学术轨。
      if (source === 'general' && proxy && general.length === 0) {
        warnings.push('通用搜索轨不可用，已自动降级为纯学术轨检索。');
        const fallback = await Promise.allSettled(this.academicTasks(query, 'academic').map((job) => job.fn()));
        fallback.forEach((result, index) => {
          if (result.status === 'fulfilled') {
            academic.push(...(result.value || []));
            tracks.push({ name: '学术轨降级', ok: true, count: (result.value || []).length });
          }
        });
      }

      let items = this.dedupe(academic.concat(general));
      // 通用轨配额/网络失败时自动保留学术结果；完全没有结果时给出明确的 Mock 演示兜底。
      if (!items.length && warnings.length) {
        const mock = this.mockFallback(query, source);
        if (mock.length) {
          items = mock;
          warnings.push('真实接口均不可用，当前显示 Mock 示例（非真实检索结果）。');
          tracks.push({ name: 'Mock 兜底', ok: true, count: mock.length });
        }
      }
      if (!items.length && !warnings.length) warnings.push('没有找到结果；可尝试更短的关键词或指定 arXiv/Crossref。');
      return { items, warnings, tracks, route: 'query', cached: false, mock: items.some((i) => i.isMock) };
    }

    academicTasks(query, source) {
      const list = [];
      if (source === 'auto' || source === 'academic') {
        list.push({ name: 'arXiv', fn: () => this.arxivSearch(query) });
        list.push({ name: 'Crossref', fn: () => this.crossrefSearch(query) });
        list.push({ name: 'Semantic Scholar', fn: () => this.semanticSearch(query) });
      } else if (source === 'arxiv') list.push({ name: 'arXiv', fn: () => this.arxivSearch(query) });
      else if (source === 'crossref') list.push({ name: 'Crossref', fn: () => this.crossrefSearch(query) });
      else if (source === 'semantic') list.push({ name: 'Semantic Scholar', fn: () => this.semanticSearch(query) });
      return list;
    }

    proxyUrl() {
      return String(PR.settings && PR.settings.searchProxyUrl || '').trim();
    }

    semanticHeaders() {
      const key = String(PR.settings && PR.settings.semanticScholarApiKey || '').trim();
      return key ? { 'x-api-key': key } : {};
    }

    corsMode() {
      const mode = String(PR.settings && PR.settings.corsProxyMode || 'auto').toLowerCase();
      return ['auto', 'custom', 'off'].includes(mode) ? mode : 'auto';
    }

    customCorsProxy() {
      return String(PR.settings && PR.settings.corsProxyUrl || '').trim();
    }

    buildCorsProxyUrl(proxy, target) {
      const encoded = encodeURIComponent(target);
      if (proxy.includes('{url}')) return proxy.replace(/\{url\}/g, encoded);
      if (proxy.includes('{rawUrl}')) return proxy.replace(/\{rawUrl\}/g, target);
      if (/[?&]url=$/.test(proxy)) return proxy + encoded;
      if (/[?&]url=[^&]*$/.test(proxy)) return proxy;
      try {
        const url = new URL(proxy);
        if (url.searchParams.has('url') && url.searchParams.get('url')) return url.href;
        url.searchParams.set('url', target);
        return url.href;
      } catch (_) {
        return proxy + (proxy.includes('?') ? '&' : '?') + 'url=' + encoded;
      }
    }

    corsProxies() {
      const mode = this.corsMode();
      if (mode === 'off') return [];
      const custom = this.customCorsProxy();
      const customProxy = custom
        ? [{ name: '自定义代理', build: (url) => this.buildCorsProxyUrl(custom, url) }]
        : [];
      if (mode === 'custom') return customProxy;
      return customProxy.concat(BUILTIN_CORS_PROXIES);
    }

    // 代理请求绝不携带 API Key / Authorization / Cookie：
    // 公共 CORS 代理会看到完整请求头，用户密钥不得离开直连通道。
    safeProxyHeaders(headers) {
      const out = {};
      for (const [key, value] of Object.entries(headers || {})) {
        if (/^(authorization|x-api-key|cookie)$/i.test(key)) continue;
        out[key] = value;
      }
      return out;
    }

    shouldRetryViaProxy(err) {
      if (!err) return false;
      if (['network', 'timeout', 'cors', 'format', 'pdf'].includes(err.code)) return true;
      // 401/403/5xx 可尝试换出口；404 不重试，避免无意义代理请求。
      return err.code === 'http' && err.status !== 404;
    }

    async fetchOnce(url, headers, options, viaProxy) {
      const opts = options || {};
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), viaProxy ? PROXY_TIMEOUT : TIMEOUT);
      try {
        const response = await fetch(url, {
          signal: controller.signal,
          headers: Object.assign({ Accept: opts.responseType === 'text' ? 'text/plain,*/*' : 'application/json' }, headers || {})
        });
        if (!response.ok) {
          const code = response.status === 429 || response.status === 403 ? 'quota' : 'http';
          const failure = new SearchError('HTTP ' + response.status, code);
          failure.status = response.status;
          throw failure;
        }
        if (opts.responseType === 'text') return await response.text();
        if (opts.responseType === 'binary') {
          const bytes = new Uint8Array(await response.arrayBuffer());
          if (bytes.length > 120 * 1024 * 1024) throw new SearchError('PDF 文件超过 120MB 限制', 'pdf');
          if (opts.validatePdf && PR.PdfValidate && !PR.PdfValidate.isPdf(bytes)) {
            throw new SearchError('返回内容不是合法 PDF（' + PR.PdfValidate.describe(bytes) + '）', 'pdf');
          }
          return bytes;
        }
        const body = await response.text();
        try {
          return JSON.parse(body);
        } catch (_) {
          throw new SearchError(viaProxy ? 'CORS 代理返回的不是 JSON' : '接口返回的不是 JSON', 'format');
        }
      } catch (err) {
        if (err.name === 'AbortError') throw new SearchError(viaProxy ? 'CORS 代理超时' : '请求超时（CORS/网络）', 'timeout');
        if (err instanceof SearchError) throw err;
        throw new SearchError(err && err.message ? err.message : '网络错误', 'network');
      } finally {
        clearTimeout(timer);
      }
    }

    async fetchWithFallback(url, options) {
      const opts = options || {};
      const meta = opts.meta || {};
      let directError;
      try {
        const data = await this.fetchOnce(url, opts.headers, opts, false);
        meta.viaProxy = false;
        return data;
      } catch (err) {
        directError = err;
        if (!this.shouldRetryViaProxy(err)) throw err;
      }
      const proxies = this.corsProxies();
      if (!proxies.length) throw directError;
      let lastError = directError;
      for (const proxy of proxies) {
        try {
          const data = await this.fetchOnce(proxy.build(url), this.safeProxyHeaders(opts.headers), opts, true);
          meta.viaProxy = true;
          meta.proxyName = proxy.name;
          PR.diag && PR.diag('[search:cors-proxy]', { proxy: proxy.name, target: url.slice(0, 120) });
          return data;
        } catch (err) {
          lastError = err;
          PR.diag && PR.diag('[search:cors-proxy-fail]', { proxy: proxy.name, code: err.code, message: err.message });
        }
      }
      lastError = lastError || directError;
      throw lastError;
    }

    async fetchJson(url, headers, meta) {
      return this.fetchWithFallback(url, { headers: headers || {}, responseType: 'json', meta: meta || {} });
    }

    async fetchText(url, headers, meta) {
      return this.fetchWithFallback(url, {
        headers: Object.assign({ Accept: 'application/atom+xml,text/xml' }, headers || {}),
        responseType: 'text',
        meta: meta || {}
      });
    }

    downloadProxyBase() {
      const configured = String(PR.settings && PR.settings.downloadProxyUrl || '/api/proxy-download').trim();
      if (/^https?:\/\//i.test(configured)) return configured;
      if (location.protocol === 'file:') return 'http://127.0.0.1:4173' + (configured.startsWith('/') ? configured : '/' + configured);
      return configured;
    }

    isLocalHost() {
      if (location.protocol === 'file:') return true;
      return /^(localhost|127\.0\.0\.1|\[::1\]|0\.0\.0\.0)$/i.test(location.hostname);
    }

    usesDefaultDownloadProxy() {
      const configured = String(PR.settings && PR.settings.downloadProxyUrl || '/api/proxy-download').trim();
      return !/^https?:\/\//i.test(configured) && /^\/?api\/proxy-download\/?$/i.test(configured);
    }

    // 外部 PDF 一律经同源后端代理，避免前端直连出版社的 CORS / Cloudflare 验证问题。
    // 代理负责浏览器 UA、302 跟随与 %PDF- 校验；前端再做一次文件头复核。
    async fetchPdf(url, meta) {
      if (this.usesDefaultDownloadProxy() && !this.isLocalHost()) {
        throw new SearchError('当前托管站点未配置 PDF 下载代理；请在「设置 → 网络与 API → PDF 下载代理」填写可用代理 URL', 'proxy');
      }
      const base = this.downloadProxyBase();
      const endpoint = base.includes('{url}')
        ? base.replace(/\{url\}/g, encodeURIComponent(url))
        : base + (base.includes('?') ? '&' : '?') + 'url=' + encodeURIComponent(url);
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 40000);
      let response;
      try {
        response = await fetch(endpoint, {
          signal: controller.signal,
          headers: { Accept: 'application/pdf' }
        });
      } catch (err) {
        throw new SearchError(err && err.name === 'AbortError' ? '下载代理超时' : '下载代理不可达（请确认 node server.js 正在运行）', 'proxy');
      } finally {
        clearTimeout(timer);
      }
      if (!response.ok) {
        let detail = 'HTTP ' + response.status;
        try {
          const payload = await response.json();
          if (payload && payload.message) detail = payload.message;
        } catch (_) {}
        throw new SearchError(detail, 'proxy_blocked');
      }
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (!PR.PdfValidate.isPdf(bytes)) {
        throw new SearchError('下载代理返回的不是合法 PDF（' + PR.PdfValidate.describe(bytes) + '）', 'proxy_blocked');
      }
      if (meta) meta.viaProxy = true;
      return bytes;
    }

    // 结构化 OA 来源优先：Unpaywall（需联系邮箱）、OpenAlex、Crossref link。
    // 不抓取普通网页、不从 HTML 里猜 PDF 地址；所有候选都要通过 %PDF- 校验。
    async resolveOaPdfCandidates(doi) {
      const clean = String(doi || '').trim();
      if (!clean) return [];
      const cached = this.oaCache.get(clean);
      if (cached && Date.now() - cached.at < 10 * 60 * 1000) return cached.urls.slice();
      const jobs = [];
      jobs.push(this.fetchJson('https://api.openalex.org/works/doi:' + encodeURIComponent(clean))
        .then((data) => {
          const locations = [data && data.best_oa_location, data && data.primary_location, ...((data && data.locations) || [])];
          return locations.filter(Boolean).map((loc) => loc.pdf_url || '').filter(Boolean);
        })
        .catch(() => []));
      const email = String(PR.settings && PR.settings.unpaywallEmail || '').trim();
      if (email) {
        jobs.push(this.fetchJson('https://api.unpaywall.org/v2/' + encodeURIComponent(clean) + '?email=' + encodeURIComponent(email))
          .then((data) => {
            const locations = [data && data.best_oa_location, ...((data && data.oa_locations) || [])];
            return locations.filter(Boolean).map((loc) => loc.url_for_pdf || '').filter(Boolean);
          })
          .catch(() => []));
      }
      jobs.push(this.fetchJson('https://api.crossref.org/works/' + encodeURIComponent(clean))
        .then((data) => {
          const links = data && data.message && data.message.link || [];
          return links
            .filter((link) => /application\/pdf/i.test(link['content-type'] || '') || /\.pdf(?:$|[?#])/i.test(link.URL || ''))
            .map((link) => link.URL || '')
            .filter(Boolean);
        })
        .catch(() => []));
      const settled = await Promise.allSettled(jobs);
      const urls = [];
      const seen = new Set();
      for (const result of settled) {
        if (result.status !== 'fulfilled') continue;
        for (const raw of (result.value || [])) {
          const url = this.safeUrl(raw);
          if (!url || seen.has(url)) continue;
          seen.add(url);
          urls.push(url);
        }
      }
      this.oaCache.set(clean, { at: Date.now(), urls });
      PR.diag && PR.diag('[search:oa-candidates]', { doi: clean, count: urls.length });
      return urls.slice();
    }

    async resolvePdf(item) {
      if (!item || item.isMock || item.sourceKey === 'mock') {
        return { pdfData: null, attempts: [], reason: 'Mock 示例没有真实 PDF 全文' };
      }
      const candidates = [];
      const seen = new Set();
      const add = (url, source) => {
        const safe = this.safeUrl(url);
        if (!safe || seen.has(safe)) return;
        seen.add(safe);
        candidates.push({ url: safe, source });
      };
      if (item && item.pdfUrl) add(item.pdfUrl, '检索结果 PDF');
      if (item && item.url && /\.pdf(?:$|[?#])/i.test(item.url)) add(item.url, '原文 PDF 链接');
      if (item && item.doi) {
        const oaUrls = await this.resolveOaPdfCandidates(item.doi);
        for (const url of oaUrls) add(url, 'OA 全文');
      }
      const attempts = [];
      for (const candidate of candidates) {
        try {
          const pdfData = await this.fetchPdf(candidate.url);
          return { pdfData, url: candidate.url, source: candidate.source, attempts };
        } catch (err) {
          attempts.push({ url: candidate.url, reason: err && err.message ? err.message : '网络/CORS 错误' });
          PR.diag && PR.diag('[search:pdf-reject]', { url: candidate.url, reason: err && err.message, code: err && err.code });
        }
      }
      return {
        pdfData: null,
        attempts,
        originalUrl: (candidates[0] && candidates[0].url)
          || (item && item.url)
          || (item && item.doi ? 'https://doi.org/' + item.doi : ''),
        reason: candidates.length
          ? '该文献受版权保护或触发人机验证，无法直接加载'
          : '未找到开放获取 PDF 链接'
      };
    }

    friendlyTrackError(name, err) {
      const detail = err && err.message ? err.message : '网络/CORS 错误';
      if (name === 'arXiv') {
        return 'arXiv 接口请求受限，请检查网络或在设置中配置代理（' + detail + '）。';
      }
      if (name === 'Semantic Scholar') {
        return 'Semantic Scholar 接口请求受限，请检查网络或在设置 → 网络与 API 中配置 API Key / 代理（' + detail + '）。';
      }
      if (name === 'Crossref') {
        return 'Crossref 请求失败：' + detail + '。可在设置 → 网络与 API 中启用 CORS 代理后重试。';
      }
      return name + ' 失败：' + detail + '。';
    }

    async arxivSearch(query) {
      const url = 'https://export.arxiv.org/api/query?search_query=all:' + encodeURIComponent(query) + '&start=0&max_results=10';
      const xml = await this.fetchText(url);
      const doc = new DOMParser().parseFromString(xml, 'application/xml');
      const entries = [...doc.getElementsByTagName('entry')];
      return entries.map((entry, index) => {
        const text = (tag) => {
          const el = entry.getElementsByTagName(tag)[0];
          return el ? el.textContent.trim() : '';
        };
        const authors = [...entry.getElementsByTagName('author')]
          .map((a) => (a.getElementsByTagName('name')[0] || {}).textContent || '')
          .filter(Boolean)
          .join(', ');
        const links = [...entry.getElementsByTagName('link')];
        const pdf = links.find((l) => l.getAttribute('title') === 'pdf');
        const abs = text('id');
        const doiNode = entry.getElementsByTagName('arxiv:doi')[0];
        return this.makePaper({
          id: 'arxiv-' + index,
          title: text('title').replace(/\s+/g, ' '),
          authors,
          year: (text('published').match(/\b(19|20)\d{2}\b/) || [''])[0],
          doi: doiNode ? doiNode.textContent.trim() : '',
          url: abs,
          pdfUrl: pdf ? pdf.getAttribute('href') : '',
          venue: 'arXiv',
          abstract: text('summary').replace(/\s+/g, ' ').slice(0, 320),
          source: 'arXiv',
          sourceKey: 'arxiv'
        });
      }).filter((item) => item.title);
    }

    async crossrefDoi(doi) {
      const data = await this.fetchJson('https://api.crossref.org/works/' + encodeURIComponent(doi));
      return data && data.message ? this.normalizeCrossref(data.message, 'Crossref DOI') : null;
    }

    async crossrefSearch(query) {
      const url = 'https://api.crossref.org/works?rows=10&filter=type:journal-article&query.bibliographic=' + encodeURIComponent(query)
        + '&select=DOI,title,author,issued,container-title,URL,link';
      const data = await this.fetchJson(url);
      const items = data && data.message && data.message.items || [];
      return items.map((item) => this.normalizeCrossref(item, 'Crossref')).filter((item) => item.title);
    }

    normalizeCrossref(item, sourceLabel) {
      const authors = (item.author || []).map((a) => ((a.given || '') + ' ' + (a.family || '')).trim()).filter(Boolean).join(', ');
      const year = String(item.issued && item.issued['date-parts'] && item.issued['date-parts'][0] && item.issued['date-parts'][0][0]
        || item.published && item.published['date-parts'] && item.published['date-parts'][0] && item.published['date-parts'][0][0] || '');
      const doi = item.DOI || '';
      const pdfLink = (item.link || []).find((link) =>
        /application\/pdf/i.test(link['content-type'] || '')
        || /\.pdf(?:$|[?#])/i.test(link.URL || ''));
      return this.makePaper({
        id: 'cr-' + (doi || PR.uid()),
        title: (item.title || [''])[0],
        authors,
        year,
        doi,
        url: item.URL || (doi ? 'https://doi.org/' + doi : ''),
        pdfUrl: pdfLink ? pdfLink.URL : '',
        venue: '',
        abstract: '',
        source: sourceLabel || 'Crossref',
        sourceKey: 'crossref'
      });
    }

    titleSimilarity(a, b) {
      const x = PR.normTitle(a);
      const y = PR.normTitle(b);
      if (!x || !y) return 0;
      if (x === y) return 1;
      if (x.includes(y) || y.includes(x)) return 0.94;
      const grams = (s) => {
        const set = new Set();
        for (let i = 0; i < s.length - 1; i++) set.add(s.slice(i, i + 2));
        return set;
      };
      const gx = grams(x);
      const gy = grams(y);
      if (!gx.size || !gy.size) return 0;
      let inter = 0;
      for (const g of gx) if (gy.has(g)) inter++;
      return (2 * inter) / (gx.size + gy.size);
    }

    async verifyAiPaper(paper) {
      const claimed = {
        title: String(paper.title || '').trim(),
        authors: String(paper.authors || '').trim(),
        year: String(paper.year || '').trim(),
        doi: String(paper.doi || '').replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, '').trim(),
        reason: String(paper.reason || '').trim()
      };
      const cacheKey = (claimed.doi || '') + '|' + PR.normTitle(claimed.title);
      const cached = this.aiVerifyCache.get(cacheKey);
      if (cached && Date.now() - cached.at < 10 * 60 * 1000) return Object.assign({}, cached.value);
      let candidates = [];
      let verificationSource = '';
      if (claimed.doi) {
        try {
          const item = await this.crossrefDoi(claimed.doi);
          if (item) { candidates.push(item); verificationSource = 'Crossref DOI'; }
        } catch (_) {}
        if (!candidates.length) {
          try {
            const item = await this.semanticDoi(claimed.doi);
            if (item) { candidates.push(item); verificationSource = 'Semantic Scholar DOI'; }
          } catch (_) {}
        }
      }
      if (!candidates.length && claimed.title) {
        try {
          candidates = await this.crossrefSearch(claimed.title);
          if (candidates.length) verificationSource = 'Crossref 标题检索';
        } catch (_) {}
      }
      if (!candidates.length && claimed.title) {
        try {
          candidates = await this.semanticSearch(claimed.title);
          if (candidates.length) verificationSource = 'Semantic Scholar 标题检索';
        } catch (_) {}
      }
      let best = null;
      let bestScore = 0;
      for (const candidate of candidates) {
        let score = this.titleSimilarity(claimed.title, candidate.title || '');
        if (claimed.doi && candidate.doi && claimed.doi.toLowerCase() === candidate.doi.toLowerCase()) score = 1;
        if (claimed.year && candidate.year && Math.abs(+claimed.year - +candidate.year) <= 1) score += 0.04;
        if (score > bestScore) { bestScore = score; best = candidate; }
      }
      let value;
      if (best && bestScore >= 0.78) {
        value = this.makePaper({
          id: 'ai-verified-' + (best.doi || PR.hashText(best.title)),
          title: best.title,
          authors: best.authors,
          year: best.year,
          doi: best.doi,
          url: best.url || (best.doi ? 'https://doi.org/' + best.doi : ''),
          pdfUrl: best.pdfUrl,
          venue: best.venue,
          abstract: '',
          source: 'AI 推荐 · 已验证',
          sourceKey: 'ai'
        });
        value.verified = true;
        value.isAiRecommendation = true;
        value.verificationSource = verificationSource;
        value.aiReason = claimed.reason;
        value.sources = ['AI 推荐', verificationSource];
      } else {
        value = {
          id: 'ai-unverified-' + PR.hashText((claimed.title || '') + claimed.year),
          title: claimed.title || '(AI 未提供标题)',
          authors: claimed.authors,
          year: claimed.year,
          doi: '',
          claimedDoi: claimed.doi,
          url: '',
          pdfUrl: '',
          venue: '',
          abstract: '',
          source: 'AI 提供，未校验',
          sourceKey: 'ai',
          verified: false,
          isAiRecommendation: true,
          aiReason: claimed.reason,
          sources: ['AI 提供']
        };
      }
      this.aiVerifyCache.set(cacheKey, { at: Date.now(), value: Object.assign({}, value) });
      return value;
    }

    async verifyAiPapers(papers) {
      const out = [];
      for (const paper of (papers || [])) out.push(await this.verifyAiPaper(paper));
      return out;
    }

    async semanticSearch(query) {
      await this.waitS2();
      if (this.s2QuotaUntil > Date.now()) throw new SearchError('Semantic Scholar 暂时限流', 'quota');
      const fields = 'title,authors,year,externalIds,url,abstract,venue,openAccessPdf';
      const url = 'https://api.semanticscholar.org/graph/v1/paper/search?query=' + encodeURIComponent(query)
        + '&limit=10&fields=' + encodeURIComponent(fields);
      const data = await this.fetchJson(url, this.semanticHeaders());
      return (data.data || []).map((item, index) => this.makePaper({
        id: 's2-' + (item.paperId || index),
        title: item.title || '',
        authors: (item.authors || []).map((a) => a.name).join(', '),
        year: String(item.year || ''),
        doi: item.externalIds && item.externalIds.DOI || '',
        url: item.url || (item.externalIds && item.externalIds.DOI ? 'https://doi.org/' + item.externalIds.DOI : ''),
        pdfUrl: item.openAccessPdf && item.openAccessPdf.url || '',
        venue: item.venue || 'Semantic Scholar',
        abstract: String(item.abstract || '').slice(0, 320),
        source: 'Semantic Scholar',
        sourceKey: 'semantic'
      })).filter((item) => item.title);
    }

    async semanticDoi(doi) {
      await this.waitS2();
      if (this.s2QuotaUntil > Date.now()) throw new SearchError('Semantic Scholar 暂时限流', 'quota');
      const fields = 'title,authors,year,externalIds,url,abstract,venue,openAccessPdf';
      const data = await this.fetchJson('https://api.semanticscholar.org/graph/v1/paper/DOI:' + encodeURIComponent(doi) + '?fields=' + encodeURIComponent(fields), this.semanticHeaders());
      if (!data) return null;
      return this.makePaper({
        id: 's2-doi-' + (data.paperId || doi),
        title: data.title || '',
        authors: (data.authors || []).map((a) => a.name).join(', '),
        year: String(data.year || ''),
        doi: data.externalIds && data.externalIds.DOI || doi,
        url: data.url || 'https://doi.org/' + doi,
        pdfUrl: data.openAccessPdf && data.openAccessPdf.url || '',
        venue: data.venue || 'Semantic Scholar',
        abstract: String(data.abstract || '').slice(0, 320),
        source: 'Semantic Scholar',
        sourceKey: 'semantic'
      });
    }

    async generalSearch(query, fileType) {
      const proxy = this.proxyUrl();
      if (!proxy) throw new SearchError('未配置通用搜索代理', 'no_proxy');
      let target;
      try { target = new URL(proxy, location.href); } catch (_) { throw new SearchError('搜索代理 URL 无效', 'config'); }
      target.searchParams.set('q', query);
      target.searchParams.set('engine', (PR.settings.searchEngine || 'google'));
      target.searchParams.set('num', '10');
      if (fileType) target.searchParams.set('fileType', 'pdf');
      const data = await this.fetchJson(target.href);
      const raw = data.items || data.organic_results || data.results || data.data && data.data.items || [];
      const engine = String(PR.settings.searchEngine || 'google').toLowerCase() === 'serpapi' ? 'SerpAPI' : 'Google';
      return raw.map((item, index) => {
        const url = this.safeUrl(item.link || item.url || item.href || '');
        if (!url) return null;
        if (fileType && !/(?:\.pdf(?:$|[?#])|application\/pdf|\bpdf\b)/i.test(url + ' ' + (item.mime || '') + ' ' + (item.fileFormat || ''))) return null;
        return this.makePaper({
          id: 'general-' + index + '-' + PR.hashText(url),
          title: item.title || item.name || url,
          authors: item.authors || item.author || '',
          year: String(item.year || (item.snippet || '').match(/\b(19|20)\d{2}\b/) || ''),
          doi: item.doi || '',
          url,
          pdfUrl: /\.pdf(?:$|[?#])/i.test(url) ? url : '',
          venue: item.displayLink || item.source || engine,
          abstract: String(item.snippet || item.description || '').slice(0, 320),
          source: engine,
          sourceKey: 'general'
        });
      }).filter(Boolean);
    }

    async waitS2() {
      const wait = Math.max(0, S2_INTERVAL - (Date.now() - this.lastS2At));
      if (wait) await new Promise((resolve) => setTimeout(resolve, wait));
      this.lastS2At = Date.now();
    }

    safeUrl(value) {
      const url = String(value || '').trim();
      return /^https?:\/\//i.test(url) ? url : '';
    }

    cleanTitle(value) {
      return String(value || '')
        .replace(/<[^>]*>/g, '')
        .replace(/&amp;/g, '&')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&#39;|&apos;/g, "'")
        .replace(/\s+/g, ' ')
        .trim();
    }

    makePaper(data) {
      const doi = String(data.doi || '').replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, '').trim();
      return {
        id: data.id || ('paper-' + PR.uid()),
        title: this.cleanTitle(data.title),
        authors: String(data.authors || '').replace(/\s+/g, ' ').trim(),
        year: String(data.year || '').trim(),
        doi,
        url: this.safeUrl(data.url) || (doi ? 'https://doi.org/' + doi : ''),
        pdfUrl: this.safeUrl(data.pdfUrl),
        venue: data.venue || data.source || '',
        abstract: data.abstract || '',
        source: data.source || '检索',
        sourceKey: data.sourceKey || 'other',
        type: 'paper',
        isMock: !!data.isMock
      };
    }

    dedupe(items) {
      const out = [];
      const map = new Map();
      for (const item of items || []) {
        if (!item || !item.title) continue;
        const key = item.doi
          ? 'doi:' + item.doi.toLowerCase()
          : 'title:' + PR.normTitle(item.title).slice(0, 100) + '|' + item.year;
        const existing = map.get(key);
        if (existing) {
          existing.sources = [...new Set([...(existing.sources || [existing.source]), item.source])];
          existing.pdfUrl = existing.pdfUrl || item.pdfUrl;
          existing.abstract = existing.abstract || item.abstract;
          existing.url = existing.url || item.url;
          continue;
        }
        item.sources = [item.source];
        map.set(key, item);
        out.push(item);
      }
      return out;
    }

    mockFallback(query, source) {
      if (!this.app.library || typeof this.app.library.mockSearchResults !== 'function') return [];
      return this.app.library.mockSearchResults(query, source).map((item, index) => this.makePaper({
        id: 'mock-search-' + index,
        title: item.title,
        authors: item.authors,
        year: item.year,
        doi: item.doi,
        url: item.url,
        venue: item.venue,
        abstract: item.abstract,
        source: 'Mock',
        sourceKey: 'mock',
        isMock: true
      }));
    }

    clearCache() {
      this.cache.clear();
      this.oaCache.clear();
      this.aiVerifyCache.clear();
    }
  }

  PR.SearchService = SearchService;
})();
