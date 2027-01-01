/*
 * Reader shell for EPUB and PDF books.
 * The reader keeps the content immersive by hiding its chrome after a short
 * idle period. Taps, swipes, keyboard controls and the bottom progress bar
 * all remain available when the chrome is visible.
 */

const LOADING_TIMEOUT_MS = 30_000;
const AUTO_HIDE_MS = 3_200;
const TAP_SLOP_PX = 8;
const SCROLL_IDLE_MS = 150;
const SCROLLEND_TIMEOUT_MS = 1000;
const PAGED_MENU_WIDTH_PX = 72;
const PAGE_RATIO = 3 / 4;
const SETTINGS_KEY = 'ebook-reader-settings-v2';
const FONT_STACK = '-apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif';

const SYSTEM_THEME = typeof window !== 'undefined'
  && window.matchMedia
  && window.matchMedia('(prefers-color-scheme: dark)').matches
  ? 'dark'
  : 'paper';

const DEFAULT_SETTINGS = {
  theme: SYSTEM_THEME,
  mode: 'scroll',
  spread: 'auto',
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
let translations;
let renditionHooks = [];
let progress = null;
let currentBookMeta = null;
let readerFormat = 'epub';
let saveDebounce = null;
let modeChanging = false;
let noticeTimer;
let contentsMenu;
let loadingTimer = null;
let loadingHideTimer = null;
let chromeTimer = null;
let errorShown = false;
let settingsOpen = false;
let pdfDoc = null;
let pdfPageNum = 1;
let pagesPerView = 1;
let pdfTotal = 0;
let pdfPages = [];
const pdfRenders = new Map();
let pdfPagesObserver;
let locationsReady = false;
let lastLocation = null;
let scrollingUntil = -Infinity;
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
  modeButtons: [],
  spreadSettings: null,
  spreadButtons: [],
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
      mode: saved.mode === 'paged' ? 'paged' : 'scroll',
      spread: ['single', 'double'].includes(saved.spread) ? saved.spread : 'auto',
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
  dom.modeButtons = [...document.querySelectorAll('[data-mode]')];
  dom.spreadSettings = $('spread-settings');
  dom.spreadButtons = [...dom.spreadSettings.querySelectorAll('[data-spread]')];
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
  if (!keepVisible && !settingsOpen && !contentsMenu?.open && !errorShown) {
    chromeTimer = setTimeout(hideChrome, AUTO_HIDE_MS);
  }
}

function hideChrome() {
  if (!dom.shell || settingsOpen || contentsMenu?.open || errorShown) return;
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

// CSS pixels reflect desktop browser zoom and split-screen windows. A short
// landscape phone stays single-page even if its long edge exceeds 768px.
function sizePages() {
  const { clientWidth: width, clientHeight: height } = dom.area;
  const phone = /iPhone|iPod|Android.*Mobile|Windows Phone/i.test(navigator.userAgent)
    || width < 600 || (height < 500 && width < 960);
  dom.spreadSettings.hidden = phone;
  const autoSpread = width >= 768 && height >= 500;
  const spread = readerSettings.spread === 'auto' ? autoSpread : readerSettings.spread === 'double';
  pagesPerView = !phone && readerSettings.mode === 'paged' && spread ? 2 : 1;
  dom.spreadButtons.forEach(button => {
    const selected = button.dataset.spread === readerSettings.spread;
    button.classList.toggle('is-active', selected);
    button.setAttribute('aria-pressed', String(selected));
  });
  dom.viewer.dataset.pages = String(pagesPerView);
  const usable = readerFormat === 'pdf' ? width - 36 : width * readerSettings.contentWidth / 100;
  // Integer page widths keep CSS columns and epub.js turn distances in sync.
  const leaf = Math.floor(Math.min(usable / 2, (height - 24) * PAGE_RATIO));
  dom.viewer.style.setProperty('--leaf-width', leaf + 'px');
  dom.viewer.style.setProperty('--leaf-height', Math.round(leaf / PAGE_RATIO) + 'px');
  dom.viewer.style.setProperty('--page-width', Math.floor(usable) + 'px');
}

function resizeReader() {
  const previous = pagesPerView;
  sizePages();
  if (readerSettings.mode !== 'paged') return;
  if (rendition?.manager?.isRendered()) {
    if (previous !== pagesPerView) rendition.spread(pagesPerView === 2 ? 'auto' : 'none', 1);
    rendition.resize();
  } else if (pdfPages.length && previous !== pagesPerView) {
    pdfGoTo(pdfPageNum);
    refreshPdfPages();
  }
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

  dom.modeButtons.forEach(button => {
    button.setAttribute('aria-pressed', String(button.dataset.mode === readerSettings.mode));
  });
  sizePages();
  if (rendition) rendition.getContents().forEach(applyEpubTheme);
}

function applyEpubTheme(contents) {
  // Leave the geometry of fixed-layout books to epub.js.
  if (rendition.manager.layout.name === 'pre-paginated') return;
  const colors = THEME_COLORS[readerSettings.theme];
  const paged = readerSettings.mode === 'paged';
  // In paged mode epub.js owns body width, column gap and padding. Changing
  // any of them independently makes the next column drift into this page.
  const scrollingLayout = paged ? '' : `
    width: ${readerSettings.contentWidth}% !important;
    max-width: 900px !important;
    margin: 0 auto !important;
    padding: 16px 0.7em 0 !important;
  `;
  contents.addStylesheetCss(`
    html, body {
      background-color: ${colors.background} !important;
      color: ${colors.text} !important;
    }
    body {
      ${scrollingLayout}
      min-width: 0 !important;
      box-sizing: border-box !important;
      font: ${readerSettings.fontSize}%/${readerSettings.lineHeight} ${FONT_STACK} !important;
      overflow-wrap: anywhere;
    }
    p, li, blockquote { line-height: ${readerSettings.lineHeight} !important; }
    a { color: ${colors.accent} !important; }
    /* A full-width illustration plus a paragraph indent spills into the next column. */
    body :is(p, div, figure):has(> :is(img, svg):first-child, > a:first-child > img:first-child) {
      text-indent: 0 !important;
    }
    body img, body svg, body video {
      max-width: 100% !important;
      height: auto !important;
      max-height: ${paged ? 'calc(100vh - 72px)' : 'none'} !important;
      break-inside: avoid;
      object-fit: contain;
    }
    body figure, body table, body pre, body div {
      box-sizing: border-box;
      max-width: 100% !important;
    }
    body pre { white-space: pre-wrap; overflow-wrap: anywhere; }
    body table { overflow-wrap: anywhere; }
  `, 'reader-preferences');
}

function disableContinuousViewTrimming(manager) {
  if (!manager || manager.name !== 'continuous' || typeof manager.trim !== 'function') return;
  // epub.js removes views above the viewport in trim() and compensates by
  // subtracting their height from scrollTop. That preserves its virtualized
  // page model, but it is a visible reverse jump during a long fling. The
  // regular update() path still unloads off-screen iframes, so retaining the
  // lightweight view shells keeps the scroll coordinate continuous.
  manager.trim = () => Promise.resolve();
  manager.__smoothScrollTrimDisabled = true;
}

function openSettings() {
  translations?.dismiss();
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

function showNotice(text) {
  const notice = $('reader-notice');
  notice.textContent = text;
  notice.hidden = false;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => { notice.hidden = true; }, 3500);
}

function enableModeButtons(enabled) {
  dom.modeButtons.forEach(button => { button.disabled = !enabled; });
  $('reader-toc').disabled = !enabled;
}

async function renderMode(mode, position) {
  readerSettings.mode = mode;
  sizePages();
  if (pdfDoc) {
    pdfPagesObserver.disconnect();
    for (const slot of pdfRenders.keys()) releasePdfPage(slot);
    dom.viewer.classList.toggle('pdf-paged', mode === 'paged');
    pdfGoTo(position.page, position.offset);
    const visible = mode === 'paged'
      ? pdfPages.slice(pdfSpreadStart() - 1, pdfSpreadStart() - 1 + pagesPerView)
      : [pdfPages[position.page - 1]];
    await Promise.all(visible.map(slot => renderPdfPage(slot, true)));
    pdfPages.forEach(slot => pdfPagesObserver.observe(slot));
  } else {
    await displayEpub(position.cfi, position.scrollOffset);
  }
  applyReaderSettings();
}

async function switchMode(mode) {
  if (modeChanging || mode === readerSettings.mode || errorShown) return;
  const previous = readerSettings.mode;
  let position;
  try {
    if (pdfDoc) position = pdfPosition();
    else {
      const start = rendition.currentLocation()?.start;
      if (!start?.cfi) throw new Error();
      position = { cfi: start.cfi };
      // CFI tracks text across layouts. A rollback to the same layout can
      // also restore the original pixel offset inside the chapter.
      if (previous === 'scroll') {
        const { views, container } = rendition.manager;
        const frame = views.find(book.spine.get(start.index));
        if (frame) position.scrollOffset = container.scrollTop - frame.element.offsetTop;
      }
    }
  } catch {
    showNotice('正在定位当前位置，请稍后再试。');
    return;
  }
  flushProgress();
  modeChanging = true;
  enableModeButtons(false);
  dom.settings.disabled = true;
  dom.progressRange.disabled = true;
  showChrome({ keepVisible: true });
  try {
    await renderMode(mode, position);
    saveReaderSettings();
  } catch {
    try {
      await renderMode(previous, position);
      showNotice('切换失败，已恢复原阅读方式。');
    } catch {
      showError('切换阅读方式失败', '已保留原阅读进度，请重新加载。');
    }
  } finally {
    modeChanging = false;
    enableModeButtons(!errorShown);
    dom.settings.disabled = false;
    dom.progressRange.disabled = !pdfDoc && !locationsReady;
    if (!errorShown) scheduleSave();
    showChrome();
  }
}

function wireSettings() {
  dom.spreadButtons.forEach(button => {
    button.addEventListener('click', () => {
      readerSettings.spread = button.dataset.spread;
      resizeReader();
      saveReaderSettings();
    });
  });
  dom.modeButtons.forEach(button => {
    button.addEventListener('click', () => switchMode(button.dataset.mode));
  });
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
    if (readerSettings.mode === 'paged') rendition?.resize();
  });
}

function wireReaderGestures() {
  // Include the side margins when the EPUB column is narrower than the screen.
  wireContentGestures(dom.area);
  const guarded = (handler) => (event) => {
    if (Date.now() < ignoreClickUntil) return;
    handler(event);
  };
  dom.back.addEventListener('click', goBack);
  dom.prev.addEventListener('click', guarded(() => turnPage('prev')));
  dom.next.addEventListener('click', guarded(() => turnPage('next')));
  dom.errorRetry.addEventListener('click', () => window.location.reload());
  dom.errorBack.addEventListener('click', goBack);

  document.addEventListener('keydown', handleReaderKey);
}

function handleReaderKey(event) {
  if (translations?.open || contentsMenu?.open || modeChanging) return;
  if (event.target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(event.target.tagName)) {
    if (event.key === 'Escape' && settingsOpen) closeSettings();
    return;
  }
  if (event.key === 'Escape' && settingsOpen) {
    closeSettings();
    return;
  }
  if (settingsOpen || (event.key === ' ' && event.target.tagName === 'BUTTON')) return;
  if (event.key === 'ArrowLeft') {
    event.preventDefault();
    turnPage('prev');
  } else if (event.key === 'ArrowRight' || event.key === ' ') {
    event.preventDefault();
    turnPage('next');
  } else if (event.key.toLowerCase() === 't' && !event.ctrlKey && !event.metaKey && !event.altKey) {
    event.preventDefault();
    $('reader-toc').click();
  } else if (event.key.toLowerCase() === 'm') {
    event.preventDefault();
    toggleChrome();
  }
}

// Bind to the actual content instead of covering it with transparent buttons.
// The browser handles vertical wheel/touch scrolling and text selection.
function wireContentGestures(target) {
  let touchStart = null;
  target.addEventListener('click', (event) => {
    if (Date.now() < ignoreClickUntil || settingsOpen || errorShown || event.defaultPrevented) return;
    if (event.target.closest('a, button, input, select, textarea') || event.view?.getSelection()?.toString()) return;
    const left = event.view?.frameElement?.getBoundingClientRect().left || 0;
    const offset = event.clientX + left - window.innerWidth / 2;
    const menuWidth = readerSettings.mode === 'paged' ? PAGED_MENU_WIDTH_PX : window.innerWidth * 0.46;
    if (Math.abs(offset) <= menuWidth / 2) toggleChrome();
    else turnPage(offset < 0 ? 'prev' : 'next');
  });

  target.addEventListener('pointermove', (event) => {
    if (event.pointerType !== 'mouse') return;
    const y = event.clientY + (event.view?.frameElement?.getBoundingClientRect().top || 0);
    if (y <= 92 || y >= window.innerHeight - 120) showChrome();
  });

  target.addEventListener('touchstart', (event) => {
    if (!event.touches) return; // epub.js forwards synthetic touchstart without a touch list.
    const touch = event.touches.length === 1 && event.touches[0];
    // The EPUB iframe moves during a scroll. Screen coordinates stay fixed.
    touchStart = touch ? { x: touch.screenX, y: touch.screenY, time: performance.now() } : null;
    ignoreClickUntil = 0; // A new tap can immediately follow a swipe.
  }, { passive: true, capture: true });

  target.addEventListener('touchcancel', () => { touchStart = null; });

  target.addEventListener('touchend', (event) => {
    const touch = event.changedTouches?.[0];
    if (!touchStart || !touch) return;
    const start = touchStart;
    touchStart = null;
    const dx = touch.screenX - start.x;
    const dy = touch.screenY - start.y;
    if (readerSettings.mode === 'scroll') {
      // A touch that stops momentum can still generate a click after scrollend.
      // Leave every drag to the browser, including diagonal and sideways ones.
      if (start.time < scrollingUntil || Math.hypot(dx, dy) > TAP_SLOP_PX) {
        ignoreClickUntil = Date.now() + 500;
      }
      return;
    }
    if (event.target.ownerDocument?.getSelection()?.toString()) return;
    const elapsed = performance.now() - start.time;
    const horizontal = Math.abs(dx) > Math.abs(dy) * 1.2;
    if (!errorShown && !settingsOpen && horizontal && elapsed < 700 && Math.abs(dx) > 42) {
      ignoreClickUntil = Date.now() + 500;
      if (event.cancelable) event.preventDefault();
      turnPage(dx < 0 ? 'next' : 'prev');
    }
  }, { passive: false, capture: true });
}

function wireProgress() {
  // The EPUB scroller is replaced on each mode change. Capture on its parent.
  const onScroll = event => {
    if (event.target === dom.viewer || event.target.classList?.contains('epub-container')) {
      if (readerSettings.mode === 'scroll') {
        // Momentum can continue at a page boundary with no more scroll events.
        // Bound the wait in case the scroller is replaced before scrollend.
        const timeout = 'onscrollend' in event.target ? SCROLLEND_TIMEOUT_MS : SCROLL_IDLE_MS;
        scrollingUntil = performance.now() + (event.type === 'scrollend' ? 0 : timeout);
      }
      scheduleSave();
    }
  };
  dom.viewer.addEventListener('scroll', onScroll, { capture: true, passive: true });
  dom.viewer.addEventListener('scrollend', onScroll, true);
  dom.progressRange.addEventListener('input', (event) => {
    showChrome({ keepVisible: true });
    const pct = Number(event.target.value) / 100;
    if (readerFormat === 'pdf') {
      pdfGoTo(Math.round(pct * Math.max(0, pdfTotal - 1)) + 1);
      return;
    }
    if (!locationsReady) return;
    const cfi = book.locations.cfiFromPercentage(pct);
    if (cfi && rendition) rendition.display(cfi);
  });
}

function turnPage(direction) {
  if (modeChanging || contentsMenu?.open) return;
  if (readerSettings.mode === 'scroll' || !dom.shell.classList.contains('chrome-hidden')) showChrome();
  if (readerFormat === 'pdf') {
    const first = pdfSpreadStart();
    const target = first + (direction === 'next' ? pagesPerView : -pagesPerView);
    if (target >= 1 && target <= pdfTotal) pdfGoTo(target);
    return;
  }
  if (readerSettings.mode === 'paged') {
    if (rendition) {
      const action = direction === 'next' ? rendition.next() : rendition.prev();
      Promise.resolve(action).catch(err => console.warn('Could not turn page', err));
    }
    return;
  }
  const scroller = dom.viewer.querySelector('.epub-container');
  if (!scroller) return;
  scroller.scrollBy({
    top: scroller.clientHeight * (direction === 'next' ? 0.88 : -0.88),
    behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
  });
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
  contentsMenu = createContentsMenu({
    book, pdfDoc,
    current: () => pdfDoc ? pdfPosition() : rendition.currentLocation()?.start,
    getRange: cfi => rendition.getRange(cfi),
    save: () => flushProgress(false),
    jump: async target => {
      if (pdfDoc) pdfGoTo(target.page, target.offset);
      else await displayTarget(rendition, target.href);
      scheduleSave();
    },
    onOpen() {
      translations?.dismiss();
      showChrome({ keepVisible: true });
    },
    onClose: showChrome,
  });
  enableModeButtons(true);
}

async function loadPdf(meta) {
  if (typeof pdfjsLib === 'undefined') throw new Error('pdf.js 加载失败，找不到本地 pdf.min.js。');
  pdfjsLib.GlobalWorkerOptions.workerSrc = './lib/pdf.worker.min.js';
  armLoadingTimeout();
  setLoading('正在下载 PDF…');

  pdfDoc = await pdfjsLib.getDocument({ url: meta.url }).promise;
  pdfTotal = pdfDoc.numPages;
  let startPage = 1;
  let offset = 0;
  if (progress) {
    try {
      const saved = await progress.get(meta.id);
      if (saved?.cfi?.startsWith('page:')) {
        startPage = clamp(parseInt(saved.cfi.slice(5), 10) || 1, 1, pdfTotal);
        offset = saved.pageOffset || 0;
      }
    } catch (e) { /* start at the first page if local storage fails */ }
  }

  // Reserve space for every page but only allocate canvases near the viewport.
  const first = await pdfDoc.getPage(1);
  const { width, height } = first.getViewport({ scale: 1 });
  dom.viewer.classList.add('pdf-mode');
  dom.viewer.classList.toggle('pdf-paged', readerSettings.mode === 'paged');
  pdfPages = Array.from({ length: pdfTotal }, (_, index) => {
    const slot = document.createElement('div');
    slot.className = 'pdf-page';
    slot.dataset.page = String(index + 1);
    slot.style.aspectRatio = `${width} / ${height}`;
    slot.style.setProperty('--page-ratio', width / height);
    return slot;
  });
  dom.viewer.replaceChildren(...pdfPages);
  pdfGoTo(startPage, offset);
  pdfPagesObserver = new IntersectionObserver(entries => {
    for (const { target, isIntersecting } of entries) {
      if (isIntersecting) renderPdfPage(target);
      else releasePdfPage(target);
    }
  }, { root: dom.viewer, rootMargin: '100% 0px' });
  pdfPages.forEach(slot => pdfPagesObserver.observe(slot));
  await renderPdfPage(pdfPages[startPage - 1]);
  clearLoadingTimeout();
  hideLoading();
  showChrome();

  let frame;
  dom.viewer.addEventListener('scroll', () => {
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = null;
      updateScrolledPdfPage();
    });
  }, { passive: true });
  let resizeTimer;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(refreshPdfPages, 160);
  });
}

function refreshPdfPages() {
  for (const slot of [...pdfRenders.keys()]) {
    releasePdfPage(slot);
    if (slot.clientWidth) renderPdfPage(slot);
  }
}

function pdfSpreadStart() {
  return pdfPageNum - (pdfPageNum - 1) % pagesPerView;
}

function pdfGoTo(page, offset = 0) {
  if (!pdfPages.length) return;
  dom.viewer.querySelectorAll('.current').forEach(slot => slot.classList.remove('current'));
  pdfPageNum = clamp(page, 1, pdfTotal);
  const slot = pdfPages[pdfPageNum - 1];
  if (readerSettings.mode === 'paged') {
    const first = pdfSpreadStart() - 1;
    for (const pageSlot of pdfPages.slice(first, first + pagesPerView)) pageSlot.classList.add('current');
    savePdfProgress();
  } else {
    dom.viewer.scrollTop = slot.offsetTop - 12 + offset * slot.offsetHeight;
  }
  updatePdfProgressUI();
}

function updateScrolledPdfPage() {
  if (readerSettings.mode === 'paged' || !pdfPages.length) return;
  // Locate the page near the top third, including differently sized PDF pages.
  const y = dom.viewer.scrollTop + dom.viewer.clientHeight / 3;
  let low = 0;
  let high = pdfPages.length - 1;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (pdfPages[mid].offsetTop <= y) low = mid;
    else high = mid - 1;
  }
  const atEnd = dom.viewer.scrollTop + dom.viewer.clientHeight >= dom.viewer.scrollHeight - 1;
  pdfPageNum = atEnd ? pdfTotal : low + 1;
  updatePdfProgressUI();
}

function releasePdfPage(slot) {
  const render = pdfRenders.get(slot);
  if (!render) return;
  render.task?.cancel();
  pdfRenders.delete(slot);
  slot.replaceChildren();
}

async function renderPdfPage(slot, switching = false) {
  if (pdfRenders.has(slot)) return;
  const render = {};
  pdfRenders.set(slot, render);
  try {
    const page = await pdfDoc.getPage(Number(slot.dataset.page));
    if (pdfRenders.get(slot) !== render || !slot.clientWidth) {
      if (pdfRenders.get(slot) === render) releasePdfPage(slot);
      return;
    }

    const base = page.getViewport({ scale: 1 });
    slot.style.setProperty('--page-ratio', base.width / base.height);
    slot.style.aspectRatio = `${base.width} / ${base.height}`;
    const scale = slot.clientWidth / base.width * Math.min(window.devicePixelRatio || 1, 2);
    const viewport = page.getViewport({ scale });
    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);
    canvas.setAttribute('aria-label', `第 ${slot.dataset.page} 页`);
    render.task = page.render({ canvasContext: canvas.getContext('2d'), viewport });
    await render.task.promise;
    if (pdfRenders.get(slot) === render) slot.replaceChildren(canvas);
  } catch (e) {
    if (pdfRenders.get(slot) !== render) return;
    releasePdfPage(slot);
    if (switching) throw e;
    showError('PDF 渲染失败', e.message);
  }
}

function updatePdfProgressUI() {
  const pct = pdfTotal ? pdfPageNum / pdfTotal : 0;
  dom.progressRange.value = String(Math.round(pct * 100));
  dom.progressText.textContent = `${Math.round(pct * 100)}%`;
  const first = pdfSpreadStart();
  const last = Math.min(pdfTotal, first + pagesPerView - 1);
  const label = first === last ? first : `${first}–${last}`;
  dom.chapterText.textContent = `第 ${label} / ${pdfTotal} 页`;
  dom.locationsLabel.textContent = `${pdfTotal} 页`;
}

function pdfPosition() {
  updateScrolledPdfPage();
  const slot = pdfPages[pdfPageNum - 1];
  const offset = readerSettings.mode === 'paged' || !slot?.offsetHeight
    ? 0 : (dom.viewer.scrollTop - slot.offsetTop + 12) / slot.offsetHeight;
  return { page: pdfPageNum, offset };
}

function savePdfProgress(departing = false) {
  if (!progress || modeChanging || !pdfPages.length) return;
  const { page, offset } = pdfPosition();
  const chapter = contentsMenu?.chapter({ page, offset });
  progress.set(currentBookMeta.id, { cfi: `page:${page}`, percentage: page / pdfTotal, pageOffset: offset, chapter }, departing)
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
  let startCfi;
  if (progress) {
    try {
      const saved = await progress.get(meta.id);
      if (saved && saved.cfi) startCfi = saved.cfi;
    } catch (e) { /* ignore a local progress read failure */ }
  }

  translations = createTranslation(dom.viewer);
  await displayEpub(startCfi);
  clearLoadingTimeout();
  hideLoading();
  showChrome();

  generateLocationsInBackground();
}

// epub.js may emit displayerror without settling display()'s promise.
async function displayTarget(view, target, scrollOffset) {
  let timer, fail;
  const error = new Promise((_, reject) => {
    fail = reject;
    view.on('displayerror', fail);
    timer = setTimeout(() => reject(new Error('章节加载超时')), LOADING_TIMEOUT_MS);
  });
  try {
    await Promise.race([view.display(target), error]);
    const manager = view.manager;
    if (target && manager.name === 'continuous' && manager.settings.axis === 'vertical') {
      // The initial display can measure the previous chapter before theme CSS
      // and the iframe ResizeObserver settle. Re-align to the final geometry.
      const layoutSettled = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      await layoutSettled();
      const section = book.spine.get(target);
      const frame = manager.views.all().find(item => item.section === section);
      if (!frame) throw new Error('章节未加载');
      const container = manager.container;
      for (let attempt = 0; attempt < 3; attempt++) {
        if (!frame.displayed) {
          container.scrollTop = frame.element.offsetTop;
          await Promise.race([manager.update(), error]);
        }
        const top = scrollOffset ?? frame.locationOf(target).top;
        const desired = frame.element.offsetTop + top;
        container.scrollTop = desired;
        // A short chapter can be the last loaded iframe. The browser clamps
        // scrollTop until the continuous manager appends enough following text.
        if (container.scrollTop < desired - 1 && manager.views.last().section.next()) {
          await Promise.race([manager.q.enqueue(() => {
            manager.scrollTop = container.scrollTop;
            return manager.check();
          }), error]);
        }
        await layoutSettled();
        if (Math.abs(container.scrollTop - frame.element.offsetTop - top) <= 1) break;
      }
      view.reportLocation();
    }
  } finally {
    clearTimeout(timer);
    view.off('displayerror', fail);
  }
}

async function displayEpub(cfi, scrollOffset) {
  // Each manager registers bound callbacks on the shared spine. Remove only
  // the previous rendition's callbacks before replacing it.
  const hooks = book.spine.hooks.content;
  if (rendition) {
    rendition.off('relocated', onRelocated);
    renditionHooks.forEach(hook => hooks.deregister(hook));
    const old = rendition;
    rendition = null;
    old.destroy();
  }
  const previous = new Set(hooks.list());
  const paged = readerSettings.mode === 'paged';
  dom.viewer.classList.toggle('epub-paged', paged);
  rendition = book.renderTo('viewer', {
    width: '100%',
    height: '100%',
    flow: paged ? 'paginated' : 'scrolled-continuous',
    manager: paged ? 'default' : 'continuous',
    spread: pagesPerView === 2 ? 'auto' : 'none',
    minSpreadWidth: 1,
    snap: false,
  });
  renditionHooks = hooks.list().filter(hook => !previous.has(hook));
  rendition.hooks.content.register((contents) => {
    applyEpubTheme(contents);
    wireContentGestures(contents.document);
    contents.document.addEventListener('keydown', handleReaderKey);
  });

  const restoreTranslations = translations.bind(rendition);
  await displayTarget(rendition, cfi, scrollOffset);
  if (!paged) disableContinuousViewTrimming(rendition.manager);
  restoreTranslations();
  rendition.on('relocated', onRelocated);
  onRelocated(rendition.currentLocation());
}

async function generateLocationsInBackground() {
  // epub.js exposes a partial list while generating. Only use it once complete.
  dom.progressRange.disabled = true;
  dom.locationsLabel.textContent = '正在计算进度…';
  try {
    await book.locations.generate(800);
    locationsReady = book.locations.length() > 1;
    dom.progressRange.disabled = modeChanging || !locationsReady;
    dom.locationsLabel.textContent = '';
    onRelocated(rendition.currentLocation());
  } catch (e) {
    dom.locationsLabel.textContent = '已按阅读位置记录进度';
    console.warn('locations.generate failed', e);
  }
}

function onRelocated(location) {
  if (!location?.start?.cfi) return;
  if (!modeChanging) lastLocation = location;
  const label = currentLocationLabel(location);
  const pct = locationsReady ? book.locations.percentageFromCfi(location.start.cfi) : 0;
  if (locationsReady) updateProgressUI(pct, label);
  else {
    dom.chapterText.textContent = label;
    dom.progressText.textContent = '—';
  }
  scheduleSave();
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

function scheduleSave() {
  if (modeChanging || errorShown) return;
  clearTimeout(saveDebounce);
  // Re-read the viewport after scrolling settles, even if relocated was late.
  saveDebounce = setTimeout(() => flushProgress(false), 200);
}

async function persist(location, pct, departing) {
  if (!progress || !currentBookMeta || !location) return;
  const cfi = location.start && location.start.cfi;
  if (!cfi) return;
  try {
    const chapter = contentsMenu?.chapter(location.start);
    await progress.set(currentBookMeta.id, { cfi, percentage: clamp(Number(pct) || 0, 0, 1), chapter }, departing);
  } catch (e) {
    console.warn('persist progress failed', e);
  }
}

function flushProgress(departing = true) {
  clearTimeout(saveDebounce);
  if (modeChanging || errorShown) return;
  if (pdfDoc) {
    savePdfProgress(departing);
    return;
  }
  if (!rendition) return;
  let location;
  try { location = rendition.currentLocation(); } catch { /* A view may be unloading. */ }
  if (!location?.start?.cfi) location = lastLocation;
  if (!location?.start?.cfi) return;
  lastLocation = location;
  let pct = 0;
  try {
    if (locationsReady) pct = book.locations.percentageFromCfi(location.start.cfi);
  } catch { /* The CFI is sufficient for restoring the book. */ }
  persist(location, pct, departing);
}

document.addEventListener('DOMContentLoaded', () => {
  setDomReferences();
  window.addEventListener('resize', resizeReader);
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

window.addEventListener('pagehide', () => flushProgress());
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') flushProgress();
});
