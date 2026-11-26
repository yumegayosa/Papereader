/* ============================================================
 * Papereader · 零依赖静态服务器
 * 用法：node server.js   （默认 http://127.0.0.1:4173/）
 * 说明：pdf.js 的独立 Worker 需要 HTTP(S) 同源；推荐用它而不是 file://。
 * ============================================================ */
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const net = require('net');
const { version: VERSION } = require('./package.json');

const ROOT = __dirname;
const PORT = Number(process.env.PORT || 4173);
const HOST = process.env.HOST || '127.0.0.1';
const MAX_PDF_BYTES = 80 * 1024 * 1024;
const BROWSER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.pdf': 'application/pdf',
  '.map': 'application/json',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2'
};

function isPrivateIp(value) {
  const ip = String(value || '').replace(/^\[|\]$/g, '').toLowerCase();
  if (!net.isIP(ip)) return false;
  if (ip === '::1' || ip === '::' || ip.startsWith('fe80:') || ip.startsWith('fc') || ip.startsWith('fd')) return true;
  if (ip.startsWith('::ffff:')) return isPrivateIp(ip.slice(7));
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4) return false;
  return parts[0] === 0 || parts[0] === 10 || parts[0] === 127
    || (parts[0] === 169 && parts[1] === 254)
    || (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31)
    || (parts[0] === 192 && parts[1] === 168)
    || (parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127)
    || (parts[0] === 198 && (parts[1] === 18 || parts[1] === 19));
}

function isPrivateHost(hostname) {
  const host = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return true;
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) return true;
  return isPrivateIp(host);
}

function proxyError(res, status, code, message) {
  const body = JSON.stringify({ error: code, message });
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*',
    'X-Papereader-Proxy-Error': code
  });
  res.end(body);
}

async function handleProxyDownload(req, res) {
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type'
    });
    res.end();
    return;
  }
  if (req.method !== 'GET') return proxyError(res, 405, 'method', '仅支持 GET');
  let target;
  try {
    target = new URL(req.url, 'http://' + (req.headers.host || '127.0.0.1')).searchParams.get('url');
  } catch (_) {}
  if (!target || target.length > 4096) return proxyError(res, 400, 'url', '缺少或非法的 url 参数');
  let targetUrl;
  try { targetUrl = new URL(target); } catch (_) {
    return proxyError(res, 400, 'url', '目标 URL 格式错误');
  }
  if (!/^https?:$/.test(targetUrl.protocol) || targetUrl.username || targetUrl.password || isPrivateHost(targetUrl.hostname)) {
    return proxyError(res, 403, 'ssrf', '代理拒绝访问该地址（仅允许公网 HTTP/HTTPS）');
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30000);
  let upstream;
  try {
    upstream = await fetch(targetUrl.href, {
      redirect: 'follow',
      signal: controller.signal,
      headers: {
        'User-Agent': BROWSER_UA,
        'Accept': 'application/pdf,application/octet-stream,*/*;q=0.5',
        'Accept-Language': 'en-US,en;q=0.9,zh-CN;q=0.8'
      }
    });
  } catch (err) {
    clearTimeout(timer);
    const message = err && err.name === 'AbortError' ? '出版社响应超时' : '出版社网络不可达';
    return proxyError(res, 502, 'network', message);
  }
  try {
    const declared = Number(upstream.headers.get('content-length') || 0);
    if (declared > MAX_PDF_BYTES) return proxyError(res, 413, 'too_large', 'PDF 文件超过 80MB 限制');
    const buffer = Buffer.from(await upstream.arrayBuffer());
    const isPdf = buffer.length >= 5 && buffer.subarray(0, 5).toString('latin1') === '%PDF-';
    if (!upstream.ok || !isPdf) {
      const ct = String(upstream.headers.get('content-type') || '').toLowerCase();
      const reason = ct.includes('text/html') || !isPdf
        ? '出版社返回了 HTML/验证页，不是 PDF（可能触发版权保护或人机验证）'
        : '出版社返回 HTTP ' + upstream.status;
      return proxyError(res, 403, 'not_pdf', reason);
    }
    if (buffer.length > MAX_PDF_BYTES) return proxyError(res, 413, 'too_large', 'PDF 文件超过 80MB 限制');
    res.writeHead(200, {
      'Content-Type': 'application/pdf',
      'Content-Length': buffer.length,
      'Cache-Control': 'no-store',
      'Access-Control-Allow-Origin': '*',
      'X-Papereader-Proxy': '1'
    });
    res.end(buffer);
  } catch (err) {
    return proxyError(res, 502, 'proxy_io', '读取出版社响应失败');
  } finally {
    clearTimeout(timer);
  }
}

const server = http.createServer((req, res) => {
  let urlPath;
  try {
    urlPath = decodeURIComponent(new URL(req.url, 'http://' + req.headers.host).pathname);
  } catch (_) {
    res.writeHead(400); res.end('Bad request'); return;
  }
  if (urlPath === '/api/proxy-download') {
    handleProxyDownload(req, res).catch(() => {
      try { proxyError(res, 500, 'proxy_internal', '代理内部错误'); } catch (_) {}
    });
    return;
  }
  if (urlPath === '/') urlPath = '/index.html';
  const filePath = path.resolve(ROOT, '.' + urlPath);
  if (!filePath.startsWith(ROOT + path.sep) && filePath !== path.join(ROOT, 'index.html')) {
    res.writeHead(403); res.end('Forbidden'); return;
  }
  fs.stat(filePath, (err, stat) => {
    if (err || !stat.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('404 Not Found');
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
      'Content-Length': stat.size
    });
    fs.createReadStream(filePath).pipe(res);
  });
});

server.listen(PORT, HOST, () => {
  console.log('Papereader v' + VERSION + ' running at http://' + HOST + ':' + PORT + '/');
  console.log('Press Ctrl+C to stop.');
});
