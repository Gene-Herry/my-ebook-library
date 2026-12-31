/* ============================================================
   _worker.js  (Cloudflare Pages Advanced Mode)
   - /r2/<name>             → R2 object books/<name>   (epub stream, range OK)
   - /lib/*, /data/covers/* → R2 object site/<path>    (big static assets)
   - everything else        → Pages static assets (env.ASSETS)
   ============================================================ */

const CACHE_MAX_AGE = 60 * 60 * 24 * 365; // 1 year

const MIME = {
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
};

function mimeFor(path) {
  const m = path.match(/\.[a-z0-9]+$/i);
  return (m && MIME[m[0].toLowerCase()]) || 'application/octet-stream';
}

function notFound() {
  return new Response('Not found', { status: 404 });
}

function storageError() {
  return new Response('Storage unavailable', { status: 502, headers: { 'Cache-Control': 'no-store' } });
}

// "bytes=0-99" / "bytes=0-" / "bytes=-500" → R2Range {offset,length} | {suffix}
function r2RangeFromHeader(h, total) {
  if (!h) return null;
  const m = /^bytes=(\d*)-(\d*)$/.exec(String(h).trim());
  if (!m || (m[1] === '' && m[2] === '')) return null;
  if (m[1] === '') {
    const suffix = parseInt(m[2], 10);
    if (!Number.isFinite(suffix) || suffix <= 0) return null;
    return { suffix };
  }
  const offset = parseInt(m[1], 10);
  if (offset >= total) return null;
  if (m[2] === '') return { offset, length: total - offset };
  const end = Math.min(parseInt(m[2], 10), total - 1);
  if (end < offset) return null;
  return { offset, length: end - offset + 1 };
}

async function handleR2(ctx, key, request) {
  const env = ctx.env;
  if (!env.EBOOKS_BUCKET) return storageError();

  const rangeHeader = request.headers.get('range');
  let obj;
  let contentRange = null;

  try {
    if (rangeHeader) {
      const head = await env.EBOOKS_BUCKET.head(key);
      if (!head) return notFound();
      const total = head.size;
      let rr = r2RangeFromHeader(rangeHeader, total);
      if (!rr) return new Response('Range Not Satisfiable', { status: 416, headers: { 'Content-Range': `bytes */${total}` } });

      let off, len;
      if (rr.suffix != null) {
        len = Math.min(rr.suffix, total);
        off = total - len;
        rr = { offset: off, length: len };
      } else {
        off = rr.offset;
        len = rr.length;
      }
      obj = await env.EBOOKS_BUCKET.get(key, { range: { offset: off, length: len } });
      if (!obj) return notFound();
      contentRange = `bytes ${off}-${off + len - 1}/${total}`;
    } else {
      obj = await env.EBOOKS_BUCKET.get(key);
      if (!obj) return notFound();
    }
  } catch {
    return storageError();
  }

  const headers = new Headers();
  // NOTE: R2 httpMetadata is a plain object (NOT a Map) — use Object.entries.
  const md = obj.httpMetadata || {};
  for (const [k, v] of Object.entries(md)) {
    if (v == null) continue;
    // R2 httpMetadata uses camelCase keys ("contentType"); map it to the real header
    // so PDFs are served as application/pdf (epubs fall back to epub+zip below).
    if (k.toLowerCase() === 'contenttype') headers.set('Content-Type', v);
    else headers.set(k, v);
  }
  if (!headers.has('Content-Type')) headers.set('Content-Type', 'application/epub+zip');
  headers.set('Accept-Ranges', 'bytes');

  if (contentRange) {
    headers.set('Content-Range', contentRange);
    const m = /bytes (\d+)-(\d+)\/(\d+)/.exec(contentRange);
    if (m) headers.set('Content-Length', String(parseInt(m[2], 10) - parseInt(m[1], 10) + 1));
    headers.set('Cache-Control', `public, max-age=${CACHE_MAX_AGE}, immutable`);
    headers.set('Access-Control-Allow-Origin', '*');
    return new Response(obj.body, { status: 206, headers });
  }

  if (obj.size != null) headers.set('Content-Length', String(obj.size));
  headers.set('Cache-Control', `public, max-age=${CACHE_MAX_AGE}, immutable`);
  headers.set('Access-Control-Allow-Origin', '*');
  return new Response(obj.body, { status: 200, headers });
}

// Pages aliases can bypass a custom domain's Access rule. Validate the Access
// assertion here as well. Only use keys from the configured team, never a JWT URL.
let accessKeys;
const encoder = new TextEncoder();

function decodePart(part) {
  return Uint8Array.from(atob(part.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
}

async function accessSubject(request, env) {
  const assertion = request.headers.get('Cf-Access-Jwt-Assertion');
  if (!assertion || assertion.length > 16384) return null;
  const parts = assertion.split('.');
  if (parts.length !== 3) return null;
  const issuer = 'https://' + env.ACCESS_TEAM_DOMAIN;
  let header, claims, signature;
  try {
    const decode = part => JSON.parse(new TextDecoder().decode(decodePart(part)));
    header = decode(parts[0]);
    claims = decode(parts[1]);
    signature = decodePart(parts[2]);
  } catch { return null; }
  const now = Date.now() / 1000;
  if (header?.alg !== 'RS256' || typeof header.kid !== 'string' ||
      claims?.iss !== issuer || claims.type !== 'app' ||
      ![claims.aud].flat().includes(env.ACCESS_AUD) ||
      !Number.isFinite(claims.exp) || claims.exp <= now ||
      (claims.nbf != null && (!Number.isFinite(claims.nbf) || claims.nbf > now)) ||
      typeof claims.sub !== 'string' || !claims.sub) return null;

  if (accessKeys?.issuer !== issuer || accessKeys.until <= now) {
    const res = await fetch(issuer + '/cdn-cgi/access/certs', { redirect: 'error' });
    if (!res.ok) throw new Error('Access unavailable');
    const { keys } = await res.json();
    if (!Array.isArray(keys) || !keys.length) throw new Error('Access unavailable');
    accessKeys = { issuer, keys, until: now + 300 };
  }
  const jwk = accessKeys.keys.find(k => k.kid === header.kid && k.kty === 'RSA');
  if (!jwk) return null;
  const algorithm = { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' };
  const key = await crypto.subtle.importKey('jwk', jwk, algorithm, false, ['verify']);
  const valid = await crypto.subtle.verify(algorithm, key, signature, encoder.encode(parts[0] + '.' + parts[1]));
  return valid ? claims.sub : null;
}

async function allowTranslation(db, subject) {
  // One row per authorized reader. One conditional statement across all PoPs.
  const hash = await crypto.subtle.digest('SHA-256', encoder.encode(subject));
  const result = await db.prepare(`
    INSERT INTO translation_limits (reader, minute, requests) VALUES (?, unixepoch() / 60, 1)
    ON CONFLICT(reader) DO UPDATE SET minute = excluded.minute,
      requests = CASE WHEN minute = excluded.minute THEN requests + 1 ELSE 1 END
    WHERE minute < excluded.minute OR (minute = excluded.minute AND requests < 12)
  `).bind(hash).run();
  if (!result.success || !Number.isInteger(result.meta?.changes)) throw new Error('Limit unavailable');
  return result.meta.changes === 1;
}

// Synchronous translation only. Do not log input, output or upstream exceptions.
async function translateSelection(request, env) {
  const reply = (status, body = {}) => Response.json(body, {
    status, headers: { 'Cache-Control': 'private, no-store', ...(status === 429 && { 'Retry-After': '60' }) },
  });
  if (request.method !== 'POST') return reply(405);
  if (request.headers.get('origin') !== new URL(request.url).origin) return reply(403);
  if (request.headers.get('content-type')?.split(';')[0].trim() !== 'application/json') return reply(415);
  if (!env.AI || !env.TRANSLATION_LIMITS || !env.ACCESS_AUD ||
      !/^[a-z0-9-]+\.cloudflareaccess\.com$/.test(env.ACCESS_TEAM_DOMAIN)) return reply(503);
  const size = Number(request.headers.get('content-length'));
  if (!Number.isInteger(size) || size <= 0 || size > 4096) return reply(413);
  const data = await request.json().catch(() => null);
  const text = typeof data?.text === 'string' && data.text.trim();
  if (!text || text.length > 500 || !['en', 'zh'].includes(data.from)) return reply(400);
  try {
    const subject = await accessSubject(request, env);
    if (!subject) return reply(403);
    if (!await allowTranslation(env.TRANSLATION_LIMITS, subject)) return reply(429);
  } catch {
    return reply(503);
  }
  try {
    const output = await env.AI.run('@cf/meta/m2m100-1.2b', {
      text, source_lang: data.from, target_lang: data.from === 'en' ? 'zh' : 'en',
    });
    const translation = output?.translated_text;
    if (typeof translation !== 'string' || !translation.trim()) return reply(502);
    return reply(200, { translation });
  } catch (error) {
    return reply(error?.status === 429 || error?.httpStatusCode === 429 ? 429 : 502);
  }
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    let p;
    try { p = decodeURIComponent(url.pathname); } catch { p = url.pathname; }

    if (p === '/api/translate') return translateSelection(request, env);

    // 1) epub proxy: /r2/<filename> → books/<filename>
    if (p.startsWith('/r2/')) {
      const rest = p.slice(4);
      if (!rest || rest.includes('..')) return notFound();
      return handleR2({ env, ctx }, 'books/' + rest, request);
    }

    // 2) big static assets stored in R2 under site/<path>
    if (p.startsWith('/lib/') || p.startsWith('/data/covers/')) {
      if (p.includes('..')) return notFound();
      if (!env.EBOOKS_BUCKET) return storageError();
      let obj;
      try {
        obj = await env.EBOOKS_BUCKET.get('site' + p);
      } catch {
        return storageError();
      }
      if (!obj) return notFound();
      const headers = new Headers();
      headers.set('Content-Type', mimeFor(p));
      if (obj.size != null) headers.set('Content-Length', String(obj.size));
      headers.set('Cache-Control', 'public, max-age=86400');
      return new Response(obj.body, { status: 200, headers });
    }

    // 3) static site
    // HTML/JS/CSS must always revalidate: a browser cached old app.js can be
    // paired with a newer index.html and break the page (2026-12-26 incident).
    const res = await env.ASSETS.fetch(request);
    if (p.startsWith('/js/') || p.startsWith('/css/') || p === '/' || p.endsWith('.html')) {
      const h = new Headers(res.headers);
      h.set('Cache-Control', 'public, max-age=0, must-revalidate');
      return new Response(res.body, { status: res.status, statusText: res.statusText, headers: h });
    }
    return res;
  },
};
