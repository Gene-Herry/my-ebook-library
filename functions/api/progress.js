/* ============================================================
   functions/api/progress.js
   Cloudflare Pages Function — progress sync API stub.
   While we're on IndexedDB-only mode, this returns 501 for all
   methods so the frontend can feature-detect. When D1/KV is wired
   up, the body should be the only thing that changes.

   Contract (intended):
     GET  /api/progress?ids=a,b,c   -> { a: {cfi,percentage,updatedAt}, ... }
     POST /api/progress             -> body: { id, cfi, percentage }
                                       -> { ok: true, updatedAt }
   ============================================================ */

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'content-type',
  'Content-Type': 'application/json; charset=utf-8',
};

function notImplemented(message) {
  return new Response(JSON.stringify({
    error: 'not_implemented',
    message: message || 'Cross-device progress sync is not enabled yet. Falling back to local storage.',
  }), { status: 501, headers: CORS });
}

export async function onRequestGet(context) {
  // TODO: read from KV/D1 bound on env
  // const { PROGRESS_KV } = context.env;
  // const url = new URL(context.request.url);
  // const ids = (url.searchParams.get('ids') || '').split(',').filter(Boolean);
  // ...
  return notImplemented();
}

export async function onRequestPost(context) {
  // TODO: write to KV/D1
  // let body;
  // try { body = await context.request.json(); } catch { return badRequest(); }
  // ...
  return notImplemented();
}

export async function onRequestOptions() {
  return new Response(null, { status: 204, headers: CORS });
}
