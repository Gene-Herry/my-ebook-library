/* ============================================================
   scripts/sync-vendor.js
   Copy vendored browser-side assets from node_modules into
   public/lib/ so they're served by Cloudflare Pages instead of
   being fetched from a CDN at runtime.

   Runs automatically via `postinstall`. Safe to re-run.
   ============================================================ */

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const TARGET_DIR = path.join(ROOT, 'public', 'lib');

// Files to vendor, expressed as { from, to }.
const VENDORED = [
  {
    from: path.join(ROOT, 'node_modules', 'epubjs', 'dist', 'epub.min.js'),
    to: path.join(TARGET_DIR, 'epub.min.js'),
    required: true,
  },
  // epub.min.js (UMD build) expects window.JSZip at runtime — MUST be vendored
  // alongside it, and reader.html loads it BEFORE epub.min.js.
  {
    from: path.join(ROOT, 'node_modules', 'jszip', 'dist', 'jszip.min.js'),
    to: path.join(TARGET_DIR, 'jszip.min.js'),
    required: true,
  },
];

function ensureDir(p) { fs.mkdirSync(p, { recursive: true }); }

function syncOne({ from, to, required }) {
  if (!fs.existsSync(from)) {
    if (required) {
      console.error(`[sync-vendor] MISSING required asset: ${from}`);
      console.error('Did you forget to run `npm install`?');
      process.exit(1);
    }
    return;
  }
  ensureDir(path.dirname(to));
  fs.copyFileSync(from, to);
  const sizeKb = (fs.statSync(to).size / 1024).toFixed(1);
  console.log(`[sync-vendor] ${path.relative(ROOT, to)} (${sizeKb} KB)`);
}

function main() {
  for (const item of VENDORED) syncOne(item);
}

main();
