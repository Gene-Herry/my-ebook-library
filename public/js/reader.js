/*
 * Reader shell for EPUB and PDF books.
 * The reader keeps the content immersive by hiding its chrome after a short
 * idle period. Taps, swipes, keyboard controls and the bottom progress bar
 * all remain available when the chrome is visible.
 */

const LOADING_TIMEOUT_MS = 30_000;
const AUTO_HIDE_MS = 3_200;
const SETTINGS_KEY = 'ebook-reader-settings-v2';
const FONT_STACK = '-apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif';

const SYSTEM_THEME = typeof window !== 'undefined'
  && window.matchMedia
  && window.matchMedia('(prefers-color-scheme: dark)').matches
  ? 'dark'
  : 'paper';

const DEFAULT_SETTINGS = {
  theme: SYSTEM_THEME,
  fontSize: 100,
  lineHeight: 1.7,
  contentWidth: 88,
};

const THEME_COLORS = {
  light: { background: '#ffffff', text: '#202124', muted: '#70757d', accent: '#356ae6' },
  paper: { background: '#f4f1eb', text: '#242321', muted: '#7a766e', accent: '#b94b34' },
  dark: { background: '#222222', text: '#eeeeeb', muted: '#a7a7a0', accent: '#e28b70' },
};

let book = null;
let rendition = null;
let progress = null;
let currentBookMeta = null;
let readerFormat = 'epub';
let saveDebounce = null;
let loadingTimer = null;
let loadingHideTimer = null;
let chromeTimer = null;
let errorShown = false;
let settingsOpen = false;
let pdfDoc = null;
let pdfPageNum = 1;
let pdfTotal = 0;
let pdfRendering = false;
let pdfPendingPage = null;
let touchStart = null;
let ignoreClickUntil = 0;
let readerSettings = loadReaderSettings();

const $ = (id) => document.getElementById(id);
const dom = {
  shell: null,
  topbar: null,
  bottombar: null,
  back: null,
  title: null,
  subtitle: null,
  settings: null,
  settingsClose: null,
  settingsSheet: null,
  settingsBackdrop: null,
  themeOptions: [],
  fontSizeRange: null,
  lineHeightRange: null,
  contentWidthRange: null,
  fontSizeValue: null,
  lineHeightValue: null,
  contentWidthValue: null,
  pdfSettingsNote: null,
  prev: null,
  next: null,
  prevZone: null,
  centerZone: null,
  nextZone: null,
  area: null,
  viewer: null,
  loading: null,
  loadingMsg: null,
  error: null,
  errorTitle: null,
  errorMsg: null,
  errorRetry: null,
  errorBack: null,
  progressRange: null,
  progressText: null,
  chapterText: null,
  locationsLabel: null,
};

function loadReaderSettings() {
  try {
    const saved = JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}');
    return {
      theme: THEME_COLORS[saved.theme] ? saved.theme : DEFAULT_SETTINGS.theme,
      fontSize: clamp(Number(saved.fontSize) || DEFAULT_SETTINGS.fontSize, 85, 135),
      lineHeight: clamp(Number(saved.lineHeight) || DEFAULT_SETTINGS.lineHeight, 1.4, 2.2),
      contentWidth: clamp(Number(saved.contentWidth) || DEFAULT_SETTINGS.contentWidth, 70, 100),
    };
  } catch (_) {
    return { ...DEFAULT_SETTINGS };
  }
}

function saveReaderSettings() {
  try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(readerSettings)); } catch (_) { /* private mode */ }
}

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function goBack() {
  try { flushProgress(); } catch (_) { /* ignore navigation fallback errors */ }
  window.location.href = './index.html';
}

function setDomReferences() {
  dom.shell = document.querySelector('.reader-shell');
  dom.topbar = $('reader-topbar');
  dom.bottombar = $('reader-bottombar');
  dom.back = $('reader-back');
  dom.title = $('reader-title');
  dom.subtitle = $('reader-subtitle');
  dom.settings = $('reader-settings');
  dom.settingsClose = $('reader-settings-close');
  dom.settingsSheet = $('reader-settings-sheet');
  dom.settingsBackdrop = $('reader-settings-backdrop');
  dom.themeOptions = [...document.querySelectorAll('[data-theme-choice]')];
  dom.fontSizeRange = $('font-size-range');
  dom.lineHeightRange = $('line-height-range');
  dom.contentWidthRange = $('content-width-range');
  dom.fontSizeValue = $('font-size-value');
  dom.lineHeightValue = $('line-height-value');
  dom.contentWidthValue = $('content-width-value');
  dom.pdfSettingsNote = $('pdf-settings-note');
  dom.prev = $('reader-prev');
  dom.next = $('reader-next');
  dom.prevZone = $('reader-prev-zone');
  dom.centerZone = $('reader-center-zone');
  dom.nextZone = $('reader-next-zone');
  dom.area = $('reader-area');
  dom.viewer = $('viewer');
  dom.loading = $('reader-loading');
  dom.loadingMsg = $('reader-loading-msg');
  dom.error = $('reader-error');
  dom.errorTitle = $('reader-error-title');
  dom.errorMsg = $('reader-error-msg');
  dom.errorRetry = $('reader-error-retry');
  dom.errorBack = $('reader-error-back');
  dom.progressRange = $('progress-range');
  dom.progressText = $('progress-text');
  dom.chapterText = $('chapter-text');
  dom.locationsLabel = $('locations-label');
}

function showChrome({ keepVisible = false } = {}) {
  if (!dom.shell) return;
  dom.shell.classList.remove('chrome-hidden');
  clearTimeout(chromeTimer);
  if (!keepVisible && !settingsOpen && !errorShown) {
    chromeTimer = setTimeout(hideChrome, AUTO_HIDE_MS);
  }
}

function hideChrome() {
  if (!dom.shell || settingsOpen || errorShown) return;
  dom.shell.classList.add('chrome-hidden');
}

function toggleChrome() {
  if (dom.shell.classList.contains('chrome-hidden')) showChrome();
  else hideChrome();
}

function setLoading(text) {
  if (!dom.loading) return;
  clearTimeout(loadingHideTimer);
  dom.loadingMsg.textContent = text || '正在加载…';
  dom.loading.setAttribute('aria-hidden', 'false');
  dom.loading.classList.add('is-visible');
}

function hideLoading() {
  if (!dom.loading) return;
  clearTimeout(loadingHideTimer);
  dom.loading.classList.remove('is-visible');
  dom.loading.setAttribute('aria-hidden', 'true');
}

function armLoadingTimeout() {
  clearTimeout(loadingTimer);
  loadingTimer = setTimeout(() => {
    if (errorShown) return;
    setLoading('加载时间较长，请稍候…');
    showChrome({ keepVisible: true });
  }, LOADING_TIMEOUT_MS);
}

function clearLoadingTimeout() {
  clearTimeout(loadingTimer);
  loadingTimer = null;
}

function showError(title, message) {
  if (errorShown) return;
  errorShown = true;
  clearLoadingTimeout();
  hideLoading();
  if (dom.errorTitle) dom.errorTitle.textContent = title || '无法打开书籍';
  if (dom.errorMsg) dom.errorMsg.textContent = message || '请检查网络连接或文件格式后重试。';
  if (dom.error) dom.error.hidden = false;
  showChrome({ keepVisible: true });
}

function setBookHeading(meta) {
  const title = meta.title || 'Reader';
  const authors = Array.isArray(meta.authors) ? meta.authors.filter(Boolean).join('、') : '';
  const formatLabel = meta.format === 'pdf' ? 'PDF' : 'EPUB';
  dom.title.textContent = title;
  dom.subtitle.textContent = authors ? `${authors} · ${formatLabel}` : formatLabel;
  document.title = `${title} · my library`;
}

function setFormatUi() {
  const isPdf = readerFormat === 'pdf';
  [dom.fontSizeRange, dom.lineHeightRange, dom.contentWidthRange].forEach((input) => {
    if (input) input.disabled = isPdf;
  });
  if (dom.pdfSettingsNote) dom.pdfSettingsNote.hidden = !isPdf;
}

function applyReaderSettings() {
  if (!dom.shell) return;
  dom.shell.dataset.theme = readerSettings.theme;
  if (dom.fontSizeRange) dom.fontSizeRange.value = String(readerSettings.fontSize);
  if (dom.lineHeightRange) dom.lineHeightRange.value = String(readerSettings.lineHeight);
  if (dom.contentWidthRange) dom.contentWidthRange.value = String(readerSettings.contentWidth);
  if (dom.fontSizeValue) dom.fontSizeValue.textContent = `${readerSettings.fontSize}%`;
  if (dom.lineHeightValue) dom.lineHeightValue.textContent = Number(readerSettings.lineHeight).toFixed(1);
  if (dom.contentWidthValue) dom.contentWidthValue.textContent = `${readerSettings.contentWidth}%`;
  dom.themeOptions.forEach((option) => {
    option.classList.toggle('is-active', option.dataset.themeChoice === readerSettings.theme);
    option.setAttribute('aria-pressed', option.dataset.themeChoice === readerSettings.theme ? 'true' : 'false');
  });

  if (rendition && readerFormat !== 'pdf') applyEpubTheme();
}

function applyEpubTheme() {
  if (!rendition || !rendition.themes) return;
  const colors = THEME_COLORS[readerSettings.theme] || THEME_COLORS.paper;
  const rules = {
    'html, body': {
      'background-color': `${colors.background} !important`,
      color: `${colors.text} !important`,
    },
    body: {
      color: `${colors.text} !important`,
      'font-family': `${FONT_STACK} !important`,
      'font-size': `${readerSettings.fontSize}% !important`,
      'line-height': `${readerSettings.lineHeight} !important`,
      width: `${readerSettings.contentWidth}% !important`,
      'max-width': `${readerSettings.contentWidth}% !important`,
      'margin-left': 'auto !important',
      'margin-right': 'auto !important',
      'padding-left': '0.7em !important',
      'padding-right': '0.7em !important',
    },
    'p, li, blockquote': {
      'line-height': `${readerSettings.lineHeight} !important`,
    },
    a: { color: `${colors.accent} !important` },
    img: { 'max-width': '100% !important', height: 'auto !important' },
  };
  try {
    rendition.themes.register('reader-user-preferences', rules);
    rendition.themes.select('reader-user-preferences');
    rendition.themes.fontSize(`${readerSettings.fontSize}%`);
  } catch (e) {
    console.warn('Could not apply EPUB reader settings', e);
  }
}

function openSettings() {
  if (!dom.settingsSheet) return;
  settingsOpen = true;
  clearTimeout(chromeTimer);
  showChrome({ keepVisible: true });
  dom.settingsSheet.hidden = false;
  dom.settingsSheet.setAttribute('aria-hidden', 'false');
  dom.settingsBackdrop.hidden = false;
  dom.settings.setAttribute('aria-expanded', 'true');
  applyReaderSettings();
}

function closeSettings() {
  if (!dom.settingsSheet) return;
  settingsOpen = false;
  dom.settingsSheet.hidden = true;
  dom.settingsSheet.setAttribute('aria-hidden', 'true');
  dom.settingsBackdrop.hidden = true;
  dom.settings.setAttribute('aria-expanded', 'false');
  showChrome();
}

function wireSettings() {
  dom.settings.addEventListener('click', openSettings);
  dom.settingsClose.addEventListener('click', closeSettings);
  dom.settingsBackdrop.addEventListener('click', closeSettings);
  dom.themeOptions.forEach((option) => {
    option.addEventListener('click', () => {
      readerSettings.theme = option.dataset.themeChoice;
      saveReaderSettings();
      applyReaderSettings();
      showChrome({ keepVisible: true });
    });
  });
  dom.fontSizeRange.addEventListener('input', (event) => {
    readerSettings.fontSize = Number(event.target.value);
    saveReaderSettings();
    applyReaderSettings();
  });
  dom.lineHeightRange.addEventListener('input', (event) => {
    readerSettings.lineHeight = Number(event.target.value);
    saveReaderSettings();
    applyReaderSettings();
  });
  dom.contentWidthRange.addEventListener('input', (event) => {
    readerSettings.contentWidth = Number(event.target.value);
    saveReaderSettings();
    applyReaderSettings();
  });
}

function wireReaderGestures() {
  const guarded = (handler) => (event) => {
    if (Date.now() < ignoreClickUntil) return;
    handler(event);
  };
  dom.back.addEventListener('click', goBack);
  dom.prev.addEventListener('click', guarded(() => turnPage('prev')));
  dom.next.addEventListener('click', guarded(() => turnPage('next')));
  dom.prevZone.addEventListener('click', guarded(() => turnPage('prev')));
  dom.nextZone.addEventListener('click', guarded(() => turnPage('next')));
  dom.centerZone.addEventListener('click', guarded(toggleChrome));
  dom.errorRetry.addEventListener('click', () => window.location.reload());
  dom.errorBack.addEventListener('click', goBack);

  dom.area.addEventListener('mousemove', (event) => {
    const edge = 92;
    if (event.clientY <= edge || event.clientY >= window.innerHeight - 120) showChrome();
  });

  dom.area.addEventListener('touchstart', (event) => {
    const touch = event.touches[0];
    if (!touch) return;
    touchStart = { x: touch.clientX, y: touch.clientY, time: Date.now() };
  }, { passive: true, capture: true });

  dom.area.addEventListener('touchend', (event) => {
    if (!touchStart) return;
    const touch = event.changedTouches[0];
    if (!touch) return;
    const dx = touch.clientX - touchStart.x;
    const dy = touch.clientY - touchStart.y;
    const elapsed = Date.now() - touchStart.time;
    touchStart = null;
    if (elapsed < 700 && Math.abs(dx) > 42 && Math.abs(dx) > Math.abs(dy) * 1.2) {
      ignoreClickUntil = Date.now() + 500;
      event.preventDefault();
      turnPage(dx < 0 ? 'next' : 'prev');
    }
  }, { passive: false, capture: true });

  document.addEventListener('keydown', (event) => {
    if (event.target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(event.target.tagName)) {
      if (event.key === 'Escape' && settingsOpen) closeSettings();
      return;
    }
    if (event.key === 'Escape' && settingsOpen) {
      closeSettings();
      return;
    }
    if (event.key === 'ArrowLeft') {
      event.preventDefault();
      turnPage('prev');
    } else if (event.key === 'ArrowRight' || event.key === ' ') {
      event.preventDefault();
      turnPage('next');
    } else if (event.key.toLowerCase() === 'm') {
      event.preventDefault();
      toggleChrome();
    }
  });
}

function wireProgress() {
  dom.progressRange.addEventListener('input', (event) => {
    showChrome({ keepVisible: true });
    const pct = Number(event.target.value) / 100;
    if (readerFormat === 'pdf') {
      pdfGoTo(Math.round(pct * Math.max(0, pdfTotal - 1)) + 1);
      return;
    }
    if (!book || !book.locations || !book.locations.length()) return;
    const cfi = book.locations.cfiFromPercentage(pct);
    if (cfi && rendition) rendition.display(cfi);
  });
}

function turnPage(direction) {
  showChrome();
  if (readerFormat === 'pdf') {
    pdfGoTo(pdfPageNum + (direction === 'next' ? 1 : -1));
    return;
  }
  if (!rendition) return;
  const action = direction === 'next' ? rendition.next.bind(rendition) : rendition.prev.bind(rendition);
  Promise.resolve(action()).catch((e) => console.warn(`Could not turn ${direction} page`, e));
}

async function boot() {
  let meta;
  try {
    const raw = window.location.hash.replace(/^#/, '');
    if (!raw) throw new Error('No book metadata in URL.');
    meta = JSON.parse(decodeURIComponent(raw));
  } catch (e) {
    showError('无效的书籍链接', e.message);
    return;
  }

  currentBookMeta = meta;
  readerFormat = meta.format === 'pdf' ? 'pdf' : 'epub';
  setBookHeading(meta);
  setFormatUi();
  applyReaderSettings();

  try {
    progress = await ProgressStore.open();
  } catch (e) {
    console.warn('ProgressStore unavailable, continuing without it', e);
    progress = null;
  }

  if (readerFormat === 'pdf') await loadPdf(meta);
  else await loadBook(meta);
}

async function loadPdf(meta) {
  if (typeof pdfjsLib === 'undefined') throw new Error('pdf.js 加载失败，找不到本地 pdf.min.js。');
  pdfjsLib.GlobalWorkerOptions.workerSrc = './lib/pdf.worker.min.js';
  armLoadingTimeout();
  setLoading('正在下载 PDF…');

  pdfDoc = await pdfjsLib.getDocument({ url: meta.url }).promise;
  pdfTotal = pdfDoc.numPages;
  let startPage = 1;
  if (progress) {
    try {
      const saved = await progress.get(meta.id);
      if (saved && typeof saved.cfi === 'string' && saved.cfi.startsWith('page:')) {
        startPage = parseInt(saved.cfi.slice(5), 10) || 1;
      }
    } catch (e) { /* ignore a local progress read failure */ }
  }
  startPage = clamp(startPage, 1, pdfTotal);
  dom.viewer.classList.add('pdf-mode');
  dom.viewer.innerHTML = '<canvas id="pdf-canvas"></canvas>';
  await renderPdfPage(startPage);
  clearLoadingTimeout();
  hideLoading();
  showChrome();
}

function pdfGoTo(page) {
  if (!pdfDoc) return;
  const target = clamp(page, 1, pdfTotal);
  if (target === pdfPageNum && document.getElementById('pdf-canvas')) return;
  renderPdfPage(target);
}

async function renderPdfPage(pageNumber) {
  if (!pdfDoc) return;
  if (pdfRendering) {
    pdfPendingPage = pageNumber;
    return;
  }
  pdfRendering = true;
  setLoading(`正在渲染第 ${pageNumber} / ${pdfTotal} 页…`);
  try {
    const page = await pdfDoc.getPage(pageNumber);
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
    canvas.style.width = `${Math.floor(viewport.width / dpr)}px`;
    canvas.style.height = `${Math.floor(viewport.height / dpr)}px`;
    const context = canvas.getContext('2d');
    await page.render({ canvasContext: context, viewport }).promise;
    pdfPageNum = pageNumber;
    updatePdfProgressUI();
    savePdfProgress();
  } catch (e) {
    console.error('pdf render failed', e);
    showError('PDF 渲染失败', e && e.message ? e.message : String(e));
  } finally {
    pdfRendering = false;
    hideLoading();
    if (pdfPendingPage != null) {
      const pending = pdfPendingPage;
      pdfPendingPage = null;
      renderPdfPage(pending);
    }
  }
}

function updatePdfProgressUI() {
  const pct = pdfTotal ? pdfPageNum / pdfTotal : 0;
  dom.progressRange.value = String(Math.round(pct * 100));
  dom.progressText.textContent = `${Math.round(pct * 100)}%`;
  dom.chapterText.textContent = `第 ${pdfPageNum} / ${pdfTotal} 页`;
  dom.locationsLabel.textContent = `${pdfTotal} 页`;
}

function savePdfProgress() {
  if (!progress || !currentBookMeta) return;
  const percentage = pdfTotal ? pdfPageNum / pdfTotal : 0;
  progress.set(currentBookMeta.id, { cfi: `page:${pdfPageNum}`, percentage })
    .catch((e) => console.warn('persist pdf progress failed', e));
}

async function loadBook(meta) {
  if (typeof ePub === 'undefined') throw new Error('epub.js 加载失败，找不到本地 epub.min.js。');
  armLoadingTimeout();
  setLoading('正在下载 EPUB…');
  book = ePub(meta.url, { openAs: 'epub' });
  book.on('openFailed', (e) => showError('书籍打开失败', e && e.message));
  book.on('error', (e) => console.warn('epub error', e));

  await book.ready;
  setLoading('正在打开第一页…');
  rendition = book.renderTo('viewer', {
    width: '100%',
    height: '100%',
    flow: 'paginated',
    manager: 'default',
    snap: true,
  });

  let startCfi;
  if (progress) {
    try {
      const saved = await progress.get(meta.id);
      if (saved && saved.cfi) startCfi = saved.cfi;
    } catch (e) { /* ignore a local progress read failure */ }
  }

  await rendition.display(startCfi);
  clearLoadingTimeout();
  hideLoading();
  applyEpubTheme();
  showChrome();

  rendition.on('relocated', onRelocated);
  book.on('online', () => console.log('book online'));
  book.on('offline', () => console.log('book offline'));

  const current = rendition.currentLocation();
  if (book.locations.length()) {
    updateProgressUI(book.locations.percentageFromCfi(current.start.cfi), currentLocationLabel(current));
  } else {
    dom.progressText.textContent = '—';
    dom.chapterText.textContent = currentLocationLabel(current);
  }
  generateLocationsInBackground();
}

function generateLocationsInBackground() {
  if (!book) return;
  (async () => {
    try {
      await new Promise((resolve) => setTimeout(resolve, 0));
      setLoading('正在准备精确进度…');
      await book.locations.generate(800);
      hideLoading();
      const current = rendition && rendition.currentLocation();
      if (current && book.locations.length()) {
        updateProgressUI(book.locations.percentageFromCfi(current.start.cfi), currentLocationLabel(current));
      }
    } catch (e) {
      console.warn('locations.generate failed; progress slider will be inaccurate', e);
      hideLoading();
    }
  })();
}

function onRelocated(location) {
  const label = currentLocationLabel(location);
  if (!book || !book.locations.length()) {
    dom.chapterText.textContent = label;
    updateProgressUI(0, label);
    return;
  }
  const pct = book.locations.percentageFromCfi(location.start.cfi);
  updateProgressUI(pct, label);
  scheduleSave(location, pct);
}

function currentLocationLabel(location) {
  if (!location || !location.start) return '阅读进度';
  const displayed = location.start.displayed || {};
  if (displayed.chapter) return `第 ${displayed.chapter} 章`;
  if (displayed.page) return `第 ${displayed.page} 页`;
  return '阅读进度';
}

function updateProgressUI(pct, label) {
  const clamped = clamp(Number(pct) || 0, 0, 1);
  dom.progressRange.value = String(Math.round(clamped * 100));
  dom.progressText.textContent = `${Math.round(clamped * 100)}%`;
  dom.chapterText.textContent = label || '阅读进度';
  dom.locationsLabel.textContent = book && book.locations && book.locations.length()
    ? `${book.locations.length()} 个位置`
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
  try {
    await progress.set(currentBookMeta.id, { cfi, percentage: clamp(Number(pct) || 0, 0, 1) });
  } catch (e) {
    console.warn('persist progress failed', e);
  }
}

function flushProgress() {
  if (pdfDoc) {
    savePdfProgress();
    return;
  }
  if (!rendition) return;
  try {
    const location = rendition.currentLocation();
    const pct = book && book.locations && book.locations.length()
      ? book.locations.percentageFromCfi(location.start.cfi)
      : 0;
    persist(location, pct);
  } catch (e) { /* ignore pagehide errors */ }
}

document.addEventListener('DOMContentLoaded', () => {
  setDomReferences();
  applyReaderSettings();
  wireSettings();
  wireReaderGestures();
  wireProgress();
  showChrome({ keepVisible: true });
  boot().catch((e) => {
    console.error(e);
    showError('加载书籍失败', e && e.message ? e.message : String(e));
  });
});

window.addEventListener('pagehide', flushProgress);
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') flushProgress();
});
