/* ============================================================
   scripts/build-index.js
   Scan `books/` for .epub files, extract metadata + cover,
   output public/data/books.json and public/data/covers/<id>.<ext>

   Three modes, picked by env vars (priority order):
     1. PAGES_BASE set       → books are served via Pages Function proxy
                                at <PAGES_BASE>/r2/<filename>. R2 bucket
                                should be private. Recommended for prod
                                behind GFW.
     2. R2_PUBLIC_BASE set   → books are served directly from a public R2
                                custom domain. Requires CORS configured
                                on the R2 bucket.
     3. neither set          → copy epubs into public/books/ for local dev
                                with `wrangler pages dev`.

   Usage:
     node scripts/build-index.js
     PAGES_BASE=https://library.example.com node scripts/build-index.js
     R2_PUBLIC_BASE=https://book.example.com node scripts/build-index.js
   ============================================================ */

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const fg = require('fast-glob');
const { EPub } = require('epub2');
const sharp = require('sharp');

const ROOT = path.resolve(__dirname, '..');
const BOOKS_DIR = path.join(ROOT, 'books');
const PUBLIC_DIR = path.join(ROOT, 'public');
const DATA_DIR = path.join(PUBLIC_DIR, 'data');
const COVERS_DIR = path.join(DATA_DIR, 'covers');
const BOOKS_JSON = path.join(DATA_DIR, 'books.json');
const PDFINFO = path.join(__dirname, 'pdfinfo.py');
const PYTHON = process.env.PYTHON || 'python3';

// Where the actual epub files will be served from at runtime.
const PAGES_BASE = process.env.PAGES_BASE || '';
const R2_BASE = !PAGES_BASE ? (process.env.R2_PUBLIC_BASE || '') : '';
const COPY_LOCAL = !PAGES_BASE && !R2_BASE;
const LOCAL_BOOKS_DIR = path.join(PUBLIC_DIR, 'books');

const slugify = (s) =>
  String(s)
    .toLowerCase()
    .replace(/\.(epub|pdf)$/i, '')
    .replace(/[^a-z0-9\u4e00-\u9fff\-_.]+/gi, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80) || 'book';

function ensureDir(p) {
  fs.mkdirSync(p, { recursive: true });
}

function readEpub(file) {
  return new Promise((resolve, reject) => {
    const epub = new EPub(file);
    epub.on('error', reject);
    epub.on('end', () => resolve(epub));
    epub.parse();
  });
}

function getCoverBuffer(epub) {
  return new Promise((resolve, reject) => {
    // 1) explicit cover in manifest
    if (epub.metadata.cover) {
      epub.getImage(epub.metadata.cover, (err, data, mime) => {
        if (err) return resolve(null);
        resolve({ data, mime: mime || 'image/jpeg' });
      });
      return;
    }
    // 2) cover in metadata (some epubs)
    if (epub.metadata.coverid) {
      epub.getImage(epub.metadata.coverid, (err, data, mime) => {
        if (err) return resolve(null);
        resolve({ data, mime: mime || 'image/jpeg' });
      });
      return;
    }
    // 3) fallback: first image in manifest
    const firstImage = Object.values(epub.manifest).find((m) => m.mediaType && m.mediaType.startsWith('image/'));
    if (firstImage) {
      epub.getImage(firstImage.id, (err, data, mime) => {
        if (err) return resolve(null);
        resolve({ data, mime: firstImage.mediaType });
      });
      return;
    }
    resolve(null);
  });
}

async function buildCover(id, cover) {
  if (!cover) return null;
  // sharp always re-encodes to JPEG below, so always use the .jpg extension
  // (the returned cover path is ./data/covers/<id>.jpg).
  const outFile = path.join(COVERS_DIR, `${id}.jpg`);
  // resize to a reasonable size; cover is 2:3 (160x240 in grid).
  await sharp(Buffer.from(cover.data))
    .resize(320, 480, { fit: 'inside', withoutEnlargement: true })
    .jpeg({ quality: 82 })
    .toFile(outFile);
  return `./data/covers/${id}.jpg`;
}

function epubUrl(filename) {
  if (PAGES_BASE) {
    return `${PAGES_BASE.replace(/\/+$/, '')}/r2/${encodeURIComponent(filename)}`;
  }
  if (R2_BASE) {
    return `${R2_BASE.replace(/\/+$/, '')}/books/${encodeURIComponent(filename)}`;
  }
  return `./books/${encodeURIComponent(filename)}`;
}

async function processOne(file) {
  const filename = path.basename(file);
  const id = slugify(filename);
  const epub = await readEpub(file);

  // Authors
  const authorField = epub.metadata.creator || epub.metadata.creatorFileAs || '';
  const authors = String(authorField).split(/[,;&]|\s+and\s+/i).map((s) => s.trim()).filter(Boolean);

  // Tags (subject)
  const tags = String(epub.metadata.subject || '')
    .split(/[,;|]/)
    .map((s) => s.trim())
    .filter(Boolean);

  // Series — many epubs use calibre:series or similar. Be permissive.
  const series = epub.metadata.series || epub.metadata['calibre:series'] || '';

  // Cover
  const cover = await getCoverBuffer(epub);
  const coverPath = await buildCover(id, cover);

  // Description — strip HTML if present
  const rawDesc = epub.metadata.description || '';
  const description = String(rawDesc).replace(/<[^>]+>/g, '').trim();

  return {
    id,
    title: epub.metadata.title || id,
    authors,
    tags,
    format: 'epub',
    series: series || undefined,
    language: epub.metadata.language || undefined,
    publisher: epub.metadata.publisher || undefined,
    identifier: epub.metadata.identifier || undefined,
    description: description || undefined,
    cover: coverPath,
    url: epubUrl(filename),
    filename,
    size: fs.statSync(file).size,
  };
}

// PDF books: metadata + cover come from scripts/pdfinfo.py (PyMuPDF).
function processPdf(file) {
  const filename = path.basename(file);
  const id = slugify(filename);
  const coverFile = path.join(COVERS_DIR, `${id}.jpg`);
  const raw = execFileSync(PYTHON, [PDFINFO, file, coverFile], {
    encoding: 'utf8',
    maxBuffer: 1024 * 1024,
  });
  const info = JSON.parse(raw);
  return {
    id,
    title: info.title || id,
    authors: info.authors || [],
    tags: [],
    format: 'pdf',
    pages: info.pages || undefined,
    cover: info.cover ? `./data/covers/${id}.jpg` : null,
    url: epubUrl(filename),
    filename,
    size: fs.statSync(file).size,
  };
}

function processFile(file) {
  return /\.pdf$/i.test(file) ? processPdf(file) : processOne(file);
}

async function copyEpubForLocalDev(files) {
  ensureDir(LOCAL_BOOKS_DIR);
  for (const file of files) {
    const dest = path.join(LOCAL_BOOKS_DIR, path.basename(file));
    if (fs.existsSync(dest) && fs.statSync(dest).size === fs.statSync(file).size) continue;
    fs.copyFileSync(file, dest);
    console.log(`  · copied ${path.basename(file)} -> public/books/`);
  }
}

async function main() {
  if (!fs.existsSync(BOOKS_DIR) || fs.readdirSync(BOOKS_DIR).filter((n) => !n.startsWith('.')).length === 0) {
    console.error(`No books found in ${BOOKS_DIR}`);
    console.error('Drop .epub files in there and re-run.');
    process.exit(1);
  }

  ensureDir(DATA_DIR);
  ensureDir(COVERS_DIR);
  // Clean covers dir to avoid orphans.
  fs.rmSync(COVERS_DIR, { recursive: true, force: true });
  ensureDir(COVERS_DIR);

  const files = await fg(['*.epub', '*.ePub', '*.pdf'], { cwd: BOOKS_DIR, caseSensitiveMatch: false, absolute: true });
  if (!files.length) {
    console.error('No .epub/.pdf files in books/.');
    process.exit(1);
  }

  console.log(`Found ${files.length} file(s). Building index…`);
  const books = [];
  for (const file of files) {
    try {
      const b = await processFile(file);
      books.push(b);
      console.log(`  ✓ ${b.title}${b.authors.length ? ' — ' + b.authors.join(', ') : ''}${b.format === 'pdf' ? ' [PDF]' : ''}`);
    } catch (e) {
      console.error(`  ✗ ${path.basename(file)}: ${e.message}`);
    }
  }

  books.sort((a, b) => (a.title || '').localeCompare(b.title || ''));

  fs.writeFileSync(BOOKS_JSON, JSON.stringify(books, null, 2));
  console.log(`Wrote ${BOOKS_JSON}`);

  if (PAGES_BASE) {
    console.log(`Mode: Pages Function proxy (PAGES_BASE=${PAGES_BASE})`);
    console.log('  → epubs are NOT in public/; they are served via /r2/<filename> in production.');
  } else if (R2_BASE) {
    console.log(`Mode: R2 public domain (R2_PUBLIC_BASE=${R2_BASE})`);
  } else {
    console.log('Mode: local dev — copying epubs to public/books/.');
    await copyEpubForLocalDev(files);
  }

  console.log(`\nDone. ${books.length} book(s) indexed.`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
