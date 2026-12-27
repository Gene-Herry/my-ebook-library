// The scripts load after the library markup.
const grid = document.getElementById('book-grid');
const empty = document.getElementById('book-empty');
const search = document.getElementById('search-input');
const filters = document.getElementById('library-filters');
const buttons = filters.querySelectorAll('[data-format]');
const reset = document.getElementById('reset-filters');
const stats = document.getElementById('stats');

let books = [];
let format = 'all';
let progressMap = {};

async function loadLibrary() {
  try {
    const res = await fetch('./data/books.json', { cache: 'no-cache' });
    if (!res.ok) throw new Error(`books.json HTTP ${res.status}`);
    books = await res.json();
    if (!Array.isArray(books)) throw new Error('Invalid book index');
  } catch (err) {
    console.error('Failed to load books.json:', err);
    showEmpty('书目加载失败', '请刷新页面后重试。');
    return;
  }
  if (!books.length) {
    showEmpty('书架上还没有书', '请添加 EPUB 或 PDF 文件后重新生成索引。');
    return;
  }

  filters.hidden = false;
  search.addEventListener('input', applyFilter);
  for (const button of buttons) {
    button.addEventListener('click', () => {
      format = button.dataset.format;
      applyFilter();
    });
  }
  reset.addEventListener('click', () => {
    search.value = '';
    format = 'all';
    applyFilter();
    search.focus();
  });
  applyFilter();

  // Reading progress is optional. Even a blocked IndexedDB open must not delay the shelf.
  try {
    const store = await ProgressStore.open();
    progressMap = await store.getAll();
    for (const card of grid.children) {
      addProgress(card.querySelector('.book-cover'), progressMap[card.dataset.id]);
    }
  } catch (err) {
    console.warn('Reading progress unavailable', err);
  }
}

function showEmpty(title, message, canReset = false) {
  document.getElementById('empty-title').textContent = title;
  document.getElementById('empty-message').textContent = message;
  reset.hidden = !canReset;
  empty.hidden = false;
}

function applyFilter() {
  const query = search.value.trim().toLowerCase();
  for (const button of buttons) {
    button.setAttribute('aria-pressed', String(button.dataset.format === format));
  }
  const matches = books.filter((book) => {
    if (format !== 'all' && (book.format || 'epub') !== format) return false;
    if (!query) return true;
    return [book.title, ...(book.authors || []), ...(book.tags || []), book.series, book.description]
      .join(' ').toLowerCase().includes(query);
  });
  stats.textContent = query || format !== 'all'
    ? `${matches.length} / ${books.length} 本`
    : `共 ${books.length} 本`;
  empty.hidden = true;
  grid.replaceChildren(...matches.map(buildCard));
  if (!matches.length) showEmpty('没有找到匹配的书', '试试其他关键词，或切换书籍格式。', true);
}

function buildCard(book) {
  const card = document.createElement('a');
  card.className = 'book-card';
  card.dataset.id = book.id;
  card.addEventListener('keydown', (event) => {
    if (event.key === ' ') {
      event.preventDefault();
      card.click();
    }
  });

  const cover = document.createElement('div');
  cover.className = 'book-cover';
  if (book.cover) {
    const img = document.createElement('img');
    img.loading = 'lazy';
    img.src = book.cover;
    img.alt = '';
    img.onerror = () => {
      const fb = document.createElement('div');
      fb.className = 'book-cover-fallback';
      fb.textContent = book.title || '(no title)';
      img.replaceWith(fb);
    };
    cover.appendChild(img);
  } else {
    const fb = document.createElement('div');
    fb.className = 'book-cover-fallback';
    fb.textContent = book.title || '(no title)';
    cover.appendChild(fb);
  }

  if (book.format === 'pdf') {
    const badge = document.createElement('div');
    badge.className = 'book-format-badge';
    badge.textContent = 'PDF';
    cover.appendChild(badge);
  }

  addProgress(cover, progressMap[book.id]);

  const info = document.createElement('div');
  info.className = 'book-info';
  const title = document.createElement('h2');
  title.className = 'book-title';
  title.textContent = book.title || '(untitled)';
  const author = document.createElement('p');
  author.className = 'book-author';
  author.textContent = (book.authors || []).join(', ') || '—';
  info.appendChild(title);
  info.appendChild(author);

  card.appendChild(cover);
  card.appendChild(info);
  card.href = readerUrl(book);
  return card;
}

function readerUrl(book) {
  // Pass book metadata via URL hash so the reader can render without a second fetch.
  const minimal = {
    id: book.id,
    title: book.title,
    authors: book.authors,
    url: book.url,
    format: book.format || 'epub',
    pages: book.pages,
  };
  const encoded = encodeURIComponent(JSON.stringify(minimal));
  return `./reader.html#${encoded}`;
}

function addProgress(cover, progress) {
  if (!progress || progress.percentage <= 0) return;
  const bar = document.createElement('div');
  bar.className = 'book-progress-bar';
  bar.style.width = `${Math.min(100, Math.round(progress.percentage * 100))}%`;
  cover.appendChild(bar);
}

loadLibrary();
