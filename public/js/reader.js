/* ============================================================
   reader.html — epub.js based reader with progress persistence
   Uses foliate-js-style events: relocated, display:chapter
   ============================================================ */

let book = null;
let rendition = null;
let progress = null;       // ProgressStore
let currentBookMeta = null;
let saveDebounce = null;

const $ = (id) => document.getElementById(id);
const dom = {
  back: null,
  title: null,
  prev: null,
  next: null,
  viewport: null,
  loading: null,
  error: null,
  errorMsg: null,
  progressRange: null,
  progressText: null,
  locationsLabel: null,
};

document.addEventListener('DOMContentLoaded', async () => {
  dom.back = $('reader-back');
  dom.title = $('reader-title');
  dom.prev = $('reader-prev');
  dom.next = $('reader-next');
  dom.viewport = $('viewer');
  dom.loading = $('reader-loading');
  dom.error = $('reader-error');
  dom.errorMsg = $('reader-error-msg');
  dom.progressRange = $('progress-range');
  dom.progressText = $('progress-text');
  dom.locationsLabel = $('locations-label');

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
  dom.title.textContent = meta.title || 'Reader';
  document.title = `${meta.title || 'Reader'} · my library`;

  // Open progress store first so we can resume immediately.
  progress = await ProgressStore.open();

  // Load epub.
  try {
    await loadBook(meta);
  } catch (e) {
    console.error(e);
    showError('Failed to load book.', e.message || String(e));
  }
});

async function loadBook(meta) {
  if (typeof ePub === 'undefined') {
    throw new Error('epub.js failed to load. Check your network / CDN.');
  }

  // epub.js — create book from URL
  book = ePub(meta.url, { openAs: 'epub' });

  // For progress %: generate locations once.
  // Doing this on every load is heavy on big books; cache later if needed.
  dom.loading.style.display = '';
  await book.ready;
  dom.loading.textContent = 'Generating pagination…';

  try {
    // 800 locations is plenty for a progress bar at 100 books scale.
    await book.locations.generate(800);
  } catch (e) {
    console.warn('locations.generate failed', e);
  }

  rendition = book.renderTo('viewer', {
    width: '100%',
    height: '100%',
    flow: 'paginated',
    manager: 'default',
    snap: true,
  });

  // Restore last CFI if any.
  const saved = await progress.get(meta.id);
  const startCfi = saved && saved.cfi ? saved.cfi : undefined;
  await rendition.display(startCfi);

  dom.loading.style.display = 'none';

  // Wire events
  rendition.on('relocated', onRelocated);
  book.on('online', () => console.log('book online'));
  book.on('offline', () => console.log('book offline'));

  // UI wiring
  dom.prev.addEventListener('click', () => rendition.prev());
  dom.next.addEventListener('click', () => rendition.next());
  dom.back.addEventListener('click', () => {
    // Persist one last time before leaving.
    flushProgress();
    window.location.href = './index.html';
  });
  dom.progressRange.addEventListener('input', (e) => {
    const pct = Number(e.target.value) / 100;
    if (!book.locations.length()) return;
    const cfi = book.locations.cfiFromPercentage(pct);
    if (cfi) rendition.display(cfi);
  });

  // Keyboard navigation
  document.addEventListener('keydown', (e) => {
    if (e.target.tagName === 'INPUT') return;
    if (e.key === 'ArrowLeft') rendition.prev();
    else if (e.key === 'ArrowRight') rendition.next();
  });

  // Update progress bar from current location.
  if (book.locations.length()) {
    const cur = book.locations.percentageFromCfi(rendition.currentLocation().start.cfi);
    updateProgressUI(cur, currentLocationLabel());
  } else {
    dom.progressText.textContent = '—';
  }
}

function onRelocated(location) {
  if (!book || !book.locations.length()) return;
  const pct = book.locations.percentageFromCfi(location.start.cfi);
  updateProgressUI(pct, currentLocationLabel(location));
  scheduleSave(location, pct);
}

function currentLocationLabel(location) {
  const sec = location && location.start && location.start.displayed
    ? (location.start.displayed.page || location.start.displayed.total)
    : null;
  if (!sec) return '—';
  // Try to render "Chapter X / Page Y" if section is available.
  const section = location && location.start && location.start.displayed
    ? (location.start.displayed.chapter || '')
    : '';
  return section ? `${section}` : '—';
}

function updateProgressUI(pct, label) {
  const clamped = Math.max(0, Math.min(1, pct || 0));
  dom.progressRange.value = String(Math.round(clamped * 100));
  const percent = Math.round(clamped * 100);
  dom.progressText.textContent = label ? `${percent}% · ${label}` : `${percent}%`;
  dom.locationsLabel.textContent = book.locations.length()
    ? `${book.locations.length()} loc`
    : '';
}

function scheduleSave(location, pct) {
  clearTimeout(saveDebounce);
  saveDebounce = setTimeout(() => persist(location, pct), 800);
}

async function persist(location, pct) {
  if (!currentBookMeta || !location) return;
  const cfi = location.start && location.start.cfi;
  if (!cfi) return;
  const percentage = Math.max(0, Math.min(1, pct || 0));
  try {
    await progress.set(currentBookMeta.id, { cfi, percentage });
    window.progressSync.syncToBackend(currentBookMeta.id, { cfi, percentage });
  } catch (e) {
    console.warn('persist progress failed', e);
  }
}

function flushProgress() {
  if (!rendation) return;
  try {
    const loc = rendition.currentLocation();
    const pct = book.locations.length()
      ? book.locations.percentageFromCfi(loc.start.cfi)
      : 0;
    persist(loc, pct);
  } catch (e) { /* ignore */ }
}

function showError(title, msg) {
  dom.loading.style.display = 'none';
  dom.error.style.display = '';
  dom.errorMsg.textContent = msg || '';
  dom.title.textContent = title || 'Error';
}

// Save on tab hide as a safety net.
window.addEventListener('pagehide', flushProgress);
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') flushProgress();
});
