/* ============================================================
 * Papereader · Sites Edge Function
 * 同源 AI 代理：Key 只从 Sites Secret 读取，不进入前端。
 * 固定上游、固定模型、请求体限制与轻量速率限制。
 * ============================================================ */

const UPSTREAM = 'https://xhyapi.com/v1/chat/completions';
const MODEL = 'gpt-6.1-sol';
const MAX_BODY_CHARS = 220000;
const RATE_WINDOW_MS = 60000;
const RATE_LIMIT = 20;
const buckets = new Map();

function json(status, payload) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff'
    }
  });
}

function clientIp(request) {
  const forwarded = request.headers.get('x-forwarded-for');
  if (forwarded) return forwarded.split(',')[0].trim();
  return request.headers.get('x-real-ip') || 'anonymous';
}

function rateLimited(request) {
  const ip = clientIp(request);
  const now = Date.now();
  const bucket = buckets.get(ip) || { count: 0, resetAt: now + RATE_WINDOW_MS };
  if (now > bucket.resetAt) {
    bucket.count = 0;
    bucket.resetAt = now + RATE_WINDOW_MS;
  }
  bucket.count++;
  buckets.set(ip, bucket);
  if (buckets.size > 5000) {
    for (const [key, item] of buckets) {
      if (now > item.resetAt) buckets.delete(key);
    }
  }
  return bucket.count > RATE_LIMIT;
}

function validMessages(messages) {
  if (!Array.isArray(messages) || !messages.length || messages.length > 80) return false;
  let chars = 0;
  for (const message of messages) {
    if (!message || typeof message.role !== 'string' || typeof message.content !== 'string') return false;
    if (!['system', 'user', 'assistant'].includes(message.role)) return false;
    chars += message.content.length;
  }
  return chars <= MAX_BODY_CHARS;
}

Deno.serve(async (request) => {
  const url = new URL(request.url);
  if (request.method === 'OPTIONS') {
    return new Response(null, {
      status: 204,
      headers: {
        'Access-Control-Allow-Methods': 'POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type'
      }
    });
  }
  if (request.method !== 'POST') return json(405, { error: 'method_not_allowed' });
  if (!url.pathname.endsWith('/chat')) return json(404, { error: 'not_found' });

  const apiKey = Deno.env.get('XHY_API_KEY');
  if (!apiKey) {
    return json(503, {
      error: 'ai_not_configured',
      message: '默认 AI Key 尚未配置，请在站点设置中录入 XHY_API_KEY。'
    });
  }
  if (rateLimited(request)) {
    return json(429, { error: 'rate_limited', message: '请求过于频繁，请稍后再试。' });
  }

  const contentLength = Number(request.headers.get('content-length') || 0);
  if (contentLength > MAX_BODY_CHARS * 2) return json(413, { error: 'body_too_large' });

  let body;
  try {
    body = await request.json();
  } catch (_) {
    return json(400, { error: 'invalid_json' });
  }
  if (!validMessages(body && body.messages)) return json(400, { error: 'invalid_messages' });

  const temperature = Math.max(0, Math.min(1, Number(body.temperature) || 0.2));
  const maxTokens = Math.max(256, Math.min(4096, Number(body.max_tokens) || 4096));

  let upstream;
  try {
    upstream = await fetch(UPSTREAM, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'text/event-stream',
        Authorization: 'Bearer ' + apiKey
      },
      body: JSON.stringify({
        model: MODEL,
        messages: body.messages,
        temperature,
        max_tokens: maxTokens,
        stream: true
      })
    });
  } catch (_) {
    return json(502, { error: 'upstream_unreachable', message: 'AI 服务暂时不可达。' });
  }

  if (!upstream.ok || !upstream.body) {
    try { await upstream.body?.cancel(); } catch (_) {}
    return json(502, { error: 'upstream_error', message: 'AI 服务返回异常。' });
  }

  const contentType = upstream.headers.get('content-type') || 'text/event-stream; charset=utf-8';
  return new Response(upstream.body, {
    status: 200,
    headers: {
      'Content-Type': contentType,
      'Cache-Control': 'no-store',
      'X-Accel-Buffering': 'no',
      'X-Content-Type-Options': 'nosniff'
    }
  });
});