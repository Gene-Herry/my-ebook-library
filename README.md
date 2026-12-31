# my-ebook-library

A personal EPUB and PDF library. Cloudflare Pages serves the frontend and
`public/_worker.js` streams production books from R2. The local preview runs
on the loopback interface and uses files from `books/`.

## 1 — Install

Use Node 18+ and run `npm ci`. For PDF metadata and covers,
install PyMuPDF in a Python environment. The build uses `python3` or the
interpreter selected by the `PYTHON` environment variable.

## 2 — Preview locally

Place EPUBs and PDFs in `books/`, then run the following command.

```sh
npm run dev
```

Open http://127.0.0.1:8788/ or set `PORT` before starting. Restart after
adding or removing books. Refresh the browser to pick up frontend edits.

- The preview generates `dist/local/data/books.json` and covers from the local
  files. It ignores `PAGES_BASE` and `R2_PUBLIC_BASE`.
- The preview serves the local index at `/data/books.json`, streams indexed
  books from `/books/` with byte ranges and uses the vendored browser libraries.
  The production index and covers in `public/data/` stay untouched.
- The library supports full-text metadata search and EPUB/PDF filters. Reading
  progress is saved after scrolling stops. The reader uses IndexedDB with a
  localStorage checkpoint on exit and a fallback for unavailable IndexedDB.
  Each published filename keeps its existing ID. New IDs use a digest of the
  exact filename including the extension. Renaming a book changes its identity.

## 3 — Reading modes

Use **滚动** in the toolbar for native vertical scrolling across chapters or
PDF pages. **翻页** switches to paged navigation.
Phones stay single-page. On larger screens use **阅读设置 → 翻页布局** to
choose **自动**, **单页** or **双页**. Automatic mode fits two 3∶4 pages when
the viewport is at least 768 by 500 CSS pixels. Browser zoom and resizing
recalculate the layout. Tap the center of the
screen or press M to reveal the toolbar. The reader remembers the mode in
local storage. Tap either side, swipe horizontally or use the left/right
arrow keys to navigate. The EPUB width control adjusts the reading column.
PDFs retain their aspect ratios and only nearby pages allocate canvases.

Open **目录** in the toolbar or press T from any chapter. The menu reads
EPUB navigation and linked contents pages, or PDF bookmarks and internal
links, on first use. It keeps the results in the current tab. A gray
**上次读到本章 xx%** label marks only the last chapter. The percentage is
an estimate between adjacent destinations. Reopening the book restores the
original EPUB CFI or PDF page and offset. See
[BOOK_TOC_SPEC.md](BOOK_TOC_SPEC.md) for adding missing book navigation.

## 4 — Verify locally

With the preview running, install Playwright Chromium once if necessary
and run the checks in a second terminal.

```sh
npx playwright install chromium
npm run verify:local
npm run verify:reader
npm run verify:translation
```

Set `CHROME_BIN` to use an existing Chromium executable. The checks validate
local URLs, file sizes, covers, byte ranges, search, filters, reading modes
and the storage fallback. Use the same `PORT` for both commands.
The reader tests use in-memory EPUB and PDF fixtures. The translation tests
use Node 22.13+ with built-in SQLite, locally generated test identities,
and simulated Cloudflare responses. They do not call the online model.

Running `npm run build` without a remote base also builds in `dist/local/`.
For the deployed site, use `PAGES_BASE=https://read.zhaoer.asia npm run build`
to generate the tracked index with `/r2/` URLs. The CLI deployment scripts
require either `PAGES_BASE` or `R2_PUBLIC_BASE`. Pages Git integration serves
the committed `public/` directory without running the local build.

## Translation access

The Pages Worker requires all of the following before it calls Workers AI.
Missing bindings or failed checks leave translation unavailable. The library
and progress storage remain usable.

1. Protect the reader and `/api/translate` with the same Cloudflare Access
   self-hosted application and an explicit allow policy. Cover or disable
   alternative preview and pages.dev hosts. Configure `ACCESS_TEAM_DOMAIN`
   as the team hostname only (for example `team.cloudflareaccess.com`) and
   `ACCESS_AUD` as that application's audience in each Pages environment.
   The Worker validates the Access JWT signature, issuer, audience and expiry.
2. Bind a D1 database as `TRANSLATION_LIMITS` and apply
   [scripts/translation-limits.sql](scripts/translation-limits.sql) once.
   Use the Pages configuration source for the environment. The commented
   block in `wrangler.toml` shows the binding for Wrangler-managed projects.
   Keep the existing `AI` and `EBOOKS_BUCKET` bindings.
3. Each verified user gets 12 requests per fixed UTC minute across instances.
   A single SQL statement updates one row per user with a hashed subject,
   minute and count. No selected text, translations or JWTs go to D1.
   Upstream errors also consume a request. HTTP 403 means access denied,
   429 indicates throttling or an upstream limit, and 503 indicates missing
   configuration or an unavailable protection service. Add edge rate limiting
   for unauthenticated traffic where supported. Check provider quotas before
   enabling online inference.

## 5 — Production deploy

### 5.1 Create the R2 bucket and upload books

```bash
# one-time setup
wrangler r2 bucket create my-ebook-library

# upload all epubs (one-shot, or re-run on changes)
wrangler r2 object put my-ebook-library/books/<filename>.epub --file=books/<filename>.epub

# or batch:
for f in books/*.epub; do
  name=$(basename "$f")
  wrangler r2 object put "my-ebook-library/books/$name" --file="$f"
done
```

Then either:
- enable **public access** on the bucket and use the auto-generated `*.r2.dev` URL, **or**
- attach a **custom domain** (e.g. `books.example.com`) and use that

### 5.2 Build the index pointing at R2

```bash
R2_PUBLIC_BASE=https://books.example.com npm run build
```

The generated `books.json` will point each book's `url` at your R2 public URL.

### 5.3 Push to Cloudflare Pages

Either via Git (recommended):

1. Push this repo to GitHub/GitLab
2. In Cloudflare dashboard → **Workers & Pages** → **Create** → **Pages** → **Connect to Git**
3. Leave **Build command** empty and commit the generated production index and covers
4. Set **Build output directory** to `public`
5. (Optional) Add a custom domain

Or via CLI:

```bash
R2_PUBLIC_BASE=https://books.example.com npm run deploy:prod
```

## 6 — Adding books later

Re-run:

```bash
# 1) Upload the new epub to R2
wrangler r2 object put my-ebook-library/books/<name>.epub --file=books/<name>.epub

# 2) Rebuild index
R2_PUBLIC_BASE=https://books.example.com npm run build

# 3) Redeploy
R2_PUBLIC_BASE=https://books.example.com npm run deploy:prod
```

Or just `git push` if you used the Git integration — Pages rebuilds on every commit.

## License

MIT. Uses:
- [epub.js](https://github.com/futurepress/epub.js) (BSD-3)
- [node-epub](https://github.com/julien-c/epub) (MIT)
- [sharp](https://github.com/lovell/sharp) (Apache-2.0)
