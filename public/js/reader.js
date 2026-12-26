/* ============================================================
   reader.html — epub.js based reader with progress persistence.
   Critical fixes vs the previous version:
     1. Back button is bound at the TOP of DOMContentLoaded,
        not inside loadBook(). User can ALWAYS return to the
        library, even if the book is stuck loading.
     2. Loading overlay has a timeout (30s) and surfaces a
        "Return to library" escape hatch.
     3. book.locations.generate(800) runs in the background
        AFTER first paint — the reader is usable immediately
        even on big books (13MB Murakami etc.).
   ============================================================ */

const LOADING_TIMEOUT_MS = 30_000;

let book = null;
let rendition = null;
let progress = null;       // ProgressStore
let currentBookMeta = null;
let saveDebounce = null;
let loadingTimer = null;
let errorShown = false;

const $ = (id) => document.getElementById(id);
const dom = {
  back: null,
  title: null,
  prev: null,
  next: null,
  viewer: null,
  loading: null,
  loadingMsg: null,
  error: null,
  errorMsg: null,
  progressRange: null,
  progressText: null,
  locationsLabel: null,
};

function goBack() {
  // Persist one last time before leaving.
  try { flushProgress(); } catch (_) {}
  window.location.href = './index.html';
}

function showError(title, msg) {
  if (errorShown) return;
  errorShown = true;
  clearLoadingTimeout();
  if (dom.loading) dom.loading.style.display = 'none';
  if (dom.error) dom.error.style.display = '';
  if (dom.errorMsg) dom.errorMsg.textContent = msg || '';
  if (dom.title) dom.title.textContent = title || 'Error';
}

function setLoading(text) {
  if (dom.loading) {
    dom.loading.style.display = '';
    if (dom.loadingMsg) dom.loadingMsg.textContent = text || 'Loading…';
  }
}

function clearLoadingTimeout() {
  if (loadingTimer) { clearTimeout(loadingTimer); loadingTimer = null; }
}

function armLoadingTimeout() {
  clearLoadingTimeout();
  loadingTimer = setTimeout(() => {
    // Don't override a real error message; only kick in if still loading.
    if (errorShown) return;
    setLoading('Still loading… this book is taking a while.');
    // Inject an escape hatch if not already there.
    if (dom.loading && !document.getElementById('loading-escape')) {
      const wrap = document.createElement('div');
      wrap.id = 'loading-escape';
      wrap.style.marginTop = '16px';
      wrap.innerHTML =
        '<button id="loading-back" style="padding:8px 16px;border:1px solid currentColor;border-radius:6px;background:transparent;color:inherit;cursor:pointer;">← Return to library</button>';
      dom.loading.appendChild(wrap);
      document.getElementById('loading-back').addEventListener('click', goBack);
    }
  }, LOADING_TIMEOUT_MS);
}

document.addEventListener('DOMContentLoaded', () => {
  // Bind back button FIRST so the user is never stranded, even if
  // anything below throws. This is the fix for "can't return" bug.
  dom.back = $('reader-back');
  dom.title = $('reader-title');
  dom.prev = $('reader-prev');
  dom.next = $('reader-next');
  dom.viewer = $('viewer');
  dom.loading = $('reader-loading');
  dom.loadingMsg = $('reader-loading-msg');
  dom.error = $('reader-error');
  dom.errorMsg = $('reader-error-msg');
  dom.progressRange = $('progress-range');
  dom.progressText = $('progress-text');
  dom.locationsLabel = $('locations-label');

  if (dom.back) dom.back.addEventListener('click', goBack);

  // Now kick off async loading.
  boot().catch((e) => {
    console.error(e);
    showError('Failed to load book.', e && e.message ? e.message : String(e));
  });
});

async function boot() {
  // Parse book meta from URL hash (set by index.html).
  let meta = null;
  try {
    const raw = window.location.hash.replace(/^#/, '');
    if (!raw) throw new Error('No book metadata in URL.');
    meta = JSON.parse(decodeURIComponent(raw));
  } catch (e) {
    showError('Invalid book link.', e.message);
    return;
  }
  currentBookMeta = meta;
  if (dom.title) dom.title.textContent = meta.title || 'Reader';
  document.title = `${meta.title || 'Reader'} · my library`;

  // Open progress store (non-blocking on the user — wrapped in try).
  try {
    progress = await ProgressStore.open();
  } catch (e) {
    console.warn('ProgressStore unavailable, continuing without it', e);
    progress = null;
  }

  if (meta.format === 'pdf') {
    await loadPdf(meta);
    return;
  }
  await loadBook(meta);
}

/* ============================================================
   PDF viewer (pdf.js) — used when meta.format === 'pdf'
   ============================================================ */
let pdfDoc = null;
let pdfPageNum = 1;
let pdfTotal = 0;
let pdfRendering = false;
let pdfPendingPage = null;

async function loadPdf(meta) {
  if (typeof pdfjsLib === 'undefined') {
    throw new Error('pdf.js failed to load. The vendored file at ./lib/pdf.min.js may be missing.');
  }
  pdfjsLib.GlobalWorkerOptions.workerSrc = './lib/pdf.worker.min.js';

  armLoadingTimeout();
  setLoading('Downloading PDF…');

  pdfDoc = await pdfjsLib.getDocument({ url: meta.url }).promise;
  pdfTotal = pdfDoc.numPages;

  let startPage = 1;
  if (progress) {
    try {
      const saved = await progress.get(meta.id);
      if (saved && typeof saved.cfi === 'string' && saved.cfi.startsWith('page:')) {
        startPage = parseInt(saved.cfi.slice(5), 10) || 1;
      }
    } catch (e) { /* ignore */ }
  }
  startPage = Math.max(1, Math.min(pdfTotal, startPage));

  dom.viewer.classList.add('pdf-mode');
  dom.viewer.innerHTML = '<canvas id="pdf-canvas"></canvas>';

  dom.prev.addEventListener('click', () => pdfGoTo(pdfPageNum - 1));
  dom.next.addEventListener('click', () => pdfGoTo(pdfPageNum + 1));
  dom.progressRange.addEventListener('input', (e) => {
    const pct = Number(e.target.value) / 100;
    pdfGoTo(Math.round(pct * (pdfTotal - 1)) + 1);
  });
  document.addEventListener('keydown', (e) => {
    if (e.target && e.target.tagName === 'INPUT') return;
    if (e.key === 'ArrowLeft') pdfGoTo(pdfPageNum - 1);
    else if (e.key === 'ArrowRight') pdfGoTo(pdfPageNum + 1);
  });
  let resizeTimer = null;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => renderPdfPage(pdfPageNum), 200);
  });

  await renderPdfPage(startPage);
  clearLoadingTimeout();
  if (dom.loading) dom.loading.style.display = 'none';
}

function pdfGoTo(n) {
  const target = Math.max(1, Math.min(pdfTotal, n));
  if (!pdfDoc || target === pdfPageNum) return;
  renderPdfPage(target);
}

async function renderPdfPage(n) {
  if (!pdfDoc) return;
  if (pdfRendering) { pdfPendingPage = n; return; }
  pdfRendering = true;
  try {
    setLoading(`Rendering page ${n} / ${pdfTotal}…`);
    const page = await pdfDoc.getPage(n);
    const base = page.getViewport({ scale: 1 });
    const availW = Math.max(200, dom.viewer.clientWidth - 24);
    const availH = Math.max(200, dom.viewer.clientHeight - 16);
    const scale = Math.min(availW / base.width, availH / base.height);
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const viewport = page.getViewport({ scale: scale * dpr });
    const canvas = document.getElementById('pdf-canvas');
    if (!canvas) return;
    canvas.width = Math.floor(viewport.width);
    canvas.height = Math.floor(viewport.height);
    canvas.style.width = Math.floor(viewport.width / dpr) + 'px';
    canvas.style.height = Math.floor(viewport.height / dpr) + 'px';
    const ctx = canvas.getContext('2d');
    await page.render({ canvasContext: ctx, viewport }).promise;
    pdfPageNum = n;
    if (dom.loading) dom.loading.style.display = 'none';
    updatePdfProgressUI();
    savePdfProgress();
  } catch (e) {
    console.error('pdf render failed', e);
    showError('PDF render failed.', e && e.message ? e.message : String(e));
  } finally {
    pdfRendering = false;
    if (pdfPendingPage != null) { const p = pdfPendingPage; pdfPendingPage = null; renderPdfPage(p); }
  }
}

function updatePdfProgressUI() {
  const pct = pdfTotal ? pdfPageNum / pdfTotal : 0;
  dom.progressRange.value = String(Math.round(pct * 100));
  dom.progressText.textContent = `${Math.round(pct * 100)}% · 第 ${pdfPageNum} / ${pdfTotal} 页`;
  dom.locationsLabel.textContent = `${pdfTotal} 页`;
}

function savePdfProgress() {
  if (!progress || !currentBookMeta) return;
  const percentage = pdfTotal ? pdfPageNum / pdfTotal : 0;
  progress.set(currentBookMeta.id, { cfi: `page:${pdfPageNum}`, percentage })
    .catch((e) => console.warn('persist pdf progress failed', e));
}

async function loadBook(meta) {
  if (typeof ePub === 'undefined') {
    throw new Error('epub.js failed to load. The vendored file at ./lib/epub.min.js may be missing.');
  }

  armLoadingTimeout();
  setLoading('Downloading book…');

  book = ePub(meta.url, { openAs: 'epub' });

  // Forward a few common events to console for debugging.
  book.on('openFailed', (e) => showError('Book open failed.', e && e.message));
  book.on('error', (e) => console.warn('epub error', e));

  await book.ready;
  setLoading('Opening first page…');

  rendition = book.renderTo('viewer', {
    width: '100%',
    height: '100%',
    flow: 'paginated',
    manager: 'default',
    snap: true,
  });

  // Restore last CFI if any.
  let startCfi = undefined;
  if (progress) {
    try {
      const saved = await progress.get(meta.id);
      if (saved && saved.cfi) startCfi = saved.cfi;
    } catch (e) { /* ignore */ }
  }

  await rendition.display(startCfi);

  // We are now interactive. Clear the loading state and the timeout.
  clearLoadingTimeout();
  if (dom.loading) dom.loading.style.display = 'none';

  // Wire events
  rendition.on('relocated', onRelocated);
  book.on('online', () => console.log('book online'));
  book.on('offline', () => console.log('book offline'));

  // UI wiring (back button is already bound at top-level).
  dom.prev.addEventListener('click', () => rendition.prev());
  dom.next.addEventListener('click', () => rendition.next());
  dom.progressRange.addEventListener('input', (e) => {
    const pct = Number(e.target.value) / 100;
    if (!book.locations.length()) return;
    const cfi = book.locations.cfiFromPercentage(pct);
    if (cfi) rendition.display(cfi);
  });

  // Keyboard navigation
  document.addEventListener('keydown', (e) => {
    if (e.target && e.target.tagName === 'INPUT') return;
    if (e.key === 'ArrowLeft') rendition.prev();
    else if (e.key === 'ArrowRight') rendition.next();
  });

  // Update progress UI without blocking the first paint.
  if (book.locations.length()) {
    const cur = book.locations.percentageFromCfi(rendition.currentLocation().start.cfi);
    updateProgressUI(cur, currentLocationLabel());
  } else {
    dom.progressText.textContent = '—';
  }

  // Kick off locations generation in the background. The book is fully
  // usable without it; we only need it for the progress slider to work
  // precisely. Don't await — this can take 30s+ on a 13MB book.
  generateLocationsInBackground();
}

function generateLocationsInBackground() {
  if (!book) return;
  // Fire and forget. Keep UI responsive. Errors are non-fatal.
  (async () => {
    try {
      // Yield to the event loop so the UI paints first.
      await new Promise((r) => setTimeout(r, 0));
      setLoading('Indexing pages (background, safe to skip)…');
      await book.locations.generate(800);
      if (dom.loading) dom.loading.style.display = 'none';
      // Refresh the slider with the now-accurate percentage.
      if (rendition && book.locations.length()) {
        const pct = book.locations.percentageFromCfi(rendition.currentLocation().start.cfi);
        updateProgressUI(pct, currentLocationLabel());
      }
    } catch (e) {
      console.warn('locations.generate failed; progress slider will be inaccurate', e);
      if (dom.loading) dom.loading.style.display = 'none';
    }
  })();
}

function onRelocated(location) {
  if (!book || !book.locations.length()) {
    // No locations yet — show a coarse estimate from spine index instead.
    updateProgressUI(0, currentLocationLabel(location));
    return;
  }
  const pct = book.locations.percentageFromCfi(location.start.cfi);
  updateProgressUI(pct, currentLocationLabel(location));
  scheduleSave(location, pct);
}

function currentLocationLabel(location) {
  if (!location || !location.start) return '—';
  const disp = location.start.displayed || {};
  const chapter = disp.chapter || '';
  return chapter || '—';
}

function updateProgressUI(pct, label) {
  const clamped = Math.max(0, Math.min(1, pct || 0));
  dom.progressRange.value = String(Math.round(clamped * 100));
  const percent = Math.round(clamped * 100);
  dom.progressText.textContent = label ? `${percent}% · ${label}` : `${percent}%`;
  dom.locationsLabel.textContent = book && book.locations && book.locations.length()
    ? `${book.locations.length()} loc`
    : '';
}

function scheduleSave(location, pct) {
  clearTimeout(saveDebounce);
  saveDebounce = setTimeout(() => persist(location, pct), 800);
}

async function persist(location, pct) {
  if (!progress || !currentBookMeta || !location) return;
  const cfi = location.start && location.start.cfi;
  if (!cfi) return;
  const percentage = Math.max(0, Math.min(1, pct || 0));
  try {
    await progress.set(currentBookMeta.id, { cfi, percentage });
  } catch (e) {
    console.warn('persist progress failed', e);
  }
}

function flushProgress() {
  if (pdfDoc) { savePdfProgress(); return; }
  if (!rendition) return;
  try {
    const loc = rendition.currentLocation();
    const pct = (book && book.locations && book.locations.length())
      ? book.locations.percentageFromCfi(loc.start.cfi)
      : 0;
    persist(loc, pct);
  } catch (e) { /* ignore */ }
}

// Save on tab hide as a safety net.
window.addEventListener('pagehide', flushProgress);
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') flushProgress();
});
