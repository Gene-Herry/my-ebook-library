/* ============================================================
   functions/r2/[...path].js
   Stream epub files from R2 to the browser.

   Why this exists: serving epubs from R2's public custom domain
   is unreliable for browsers behind GFW / corporate proxies —
   large HTTPS CONNECT tunnels to books.<your-domain> get reset
   with ERR_TUNNEL_CONNECTION_FAILED. By proxying through this
   Pages Function, the browser only fetches from library.<your-domain>
   (the Pages custom domain), which is a same-origin request and
   works through the same CDN path as the rest of the static site.

   Route: /r2/<filename>.epub → R2 object "books/<filename>.epub"
   ============================================================ */

const CACHE_MAX_AGE = 60 * 60 * 24 * 365; // 1 year; books are content-addressed by filename

export async function onRequestGet(context) {
  const { request, env, params } = context;

  // params.path is a string array (catch-all [...path]).
  const segments = params.path || [];
  if (!segments.length) return notFound();

  // Reject obvious path traversal early.
  for (const seg of segments) {
    if (seg.includes('..') || seg.startsWith('/')) return notFound();
  }
  const objectKey = `books/${segments.join('/')}`;

  if (!env.EBOOKS_BUCKET) {
    return new Response(
      'R2 binding "EBOOKS_BUCKET" is not configured. See wrangler.toml.',
      { status: 500 }
    );
  }

  let obj;
  try {
    obj = await env.EBOOKS_BUCKET.get(objectKey, {
      // honour range requests for resumable streaming
      range: request.headers.get('range') || undefined,
    });
  } catch (e) {
    return new Response(`R2 read failed: ${e && e.message ? e.message : e}`, {
      status: 502,
    });
  }

  if (!obj) return notFound();

  const headers = new Headers();
  // Mirror R2's stored httpMetadata (Content-Type etc.) onto the response.
  if (obj.httpMetadata) {
    for (const [k, v] of obj.httpMetadata.entries()) headers.set(k, v);
  }
  if (!headers.has('Content-Type')) headers.set('Content-Type', 'application/epub+zip');
  if (!headers.has('Content-Length') && obj.size != null) {
    headers.set('Content-Length', String(obj.size));
  }
  headers.set('Cache-Control', `public, max-age=${CACHE_MAX_AGE}, immutable`);
  headers.set('Access-Control-Allow-Origin', '*'); // same-origin in practice; safe anyway

  // Pass through range response bits.
  if (obj.range) {
    headers.set('Content-Range', obj.range);
    return new Response(obj.body, { status: 206, headers });
  }
  return new Response(obj.body, { status: 200, headers });
}

function notFound() {
  return new Response('Not found', { status: 404 });
}
