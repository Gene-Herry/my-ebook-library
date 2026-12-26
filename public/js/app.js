/* ============================================================
   List page — load books.json, render grid, search & filter
   ============================================================ */

const state = {
  books: [],
  filtered: [],
  query: '',
  activeAuthor: null,
  activeTag: null,
  // ---- progress store (IndexedDB). Drop-in replaceable. ----
  progress: null, // will be `progress` module
};

const dom = {
  grid: null,
  empty: null,
  search: null,
  filterAuthors: null,
  filterTags: null,
  stats: null,
};

document.addEventListener('DOMContentLoaded', async () => {
  dom.grid = document.getElementById('book-grid');
  dom.empty = document.getElementById('book-empty');
  dom.search = document.getElementById('search-input');
  dom.filterAuthors = document.getElementById('filter-authors');
  dom.filterTags = document.getElementById('filter-tags');
  dom.stats = document.getElementById('stats');

  state.progress = await ProgressStore.open();

  try {
    const res = await fetch('./data/books.json', { cache: 'no-cache' });
    if (!res.ok) throw new Error(`books.json HTTP ${res.status}`);
    state.books = await res.json();
  } catch (err) {
    console.error('Failed to load books.json:', err);
    showEmpty(`Could not load <code>books.json</code>.<br>Run <code>npm run build</code> first.`);
    return;
  }

  if (!state.books.length) {
    showEmpty(`No books yet.<br>Drop EPUB files into <code>books/</code>, then run <code>npm run build</code>.`);
    return;
  }

  buildFilters();
  applyFilter();
  wireSearch();
});

function showEmpty(msg) {
  dom.empty.innerHTML = `<h2>📚 Empty library</h2><p>${msg}</p>`;
  dom.empty.style.display = 'block';
  dom.grid.style.display = 'none';
}

function wireSearch() {
  let timer = null;
  dom.search.addEventListener('input', (e) => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      state.query = e.target.value.trim().toLowerCase();
      applyFilter();
    }, 120);
  });
}

function buildFilters() {
  // The filter bars were removed from index.html; skip when the containers are absent.
  if (!dom.filterAuthors && !dom.filterTags) return;
  const authors = new Set();
  const tags = new Set();
  for (const b of state.books) {
    (b.authors || []).forEach((a) => authors.add(a));
    (b.tags || []).forEach((t) => tags.add(t));
  }
  if (dom.filterAuthors) renderChips(dom.filterAuthors, [...authors].sort(), 'author');
  if (dom.filterTags) renderChips(dom.filterTags, [...tags].sort(), 'tag');
}

function renderChips(container, items, kind) {
  if (!container) return;
  container.innerHTML = '';
  for (const item of items) {
    const chip = document.createElement('button');
    chip.className = 'filter-chip';
    chip.textContent = item;
    chip.addEventListener('click', () => {
      const current = kind === 'author' ? state.activeAuthor : state.activeTag;
      if (current === item) {
        if (kind === 'author') state.activeAuthor = null;
        else state.activeTag = null;
        chip.classList.remove('active');
      } else {
        // reset siblings
        container.querySelectorAll('.filter-chip').forEach((c) => c.classList.remove('active'));
        chip.classList.add('active');
        if (kind === 'author') state.activeAuthor = item;
        else state.activeTag = item;
      }
      applyFilter();
    });
    container.appendChild(chip);
  }
}

function applyFilter() {
  state.filtered = state.books.filter((b) => {
    if (state.activeAuthor && !(b.authors || []).includes(state.activeAuthor)) return false;
    if (state.activeTag && !(b.tags || []).includes(state.activeTag)) return false;
    if (state.query) {
      const hay = [
        b.title || '',
        (b.authors || []).join(' '),
        (b.tags || []).join(' '),
        b.series || '',
        b.description || '',
      ].join(' ').toLowerCase();
      if (!hay.includes(state.query)) return false;
    }
    return true;
  });

  renderGrid();
  dom.stats.textContent = `${state.filtered.length} / ${state.books.length} books`;
}

async function renderGrid() {
  dom.empty.style.display = 'none';
  dom.grid.style.display = '';
  dom.grid.innerHTML = '';

  // load progress map in one shot
  const progressMap = await state.progress.getAll();

  const frag = document.createDocumentFragment();
  for (const book of state.filtered) {
    frag.appendChild(buildCard(book, progressMap[book.id]));
  }
  dom.grid.appendChild(frag);
}

function buildCard(book, progress) {
  const card = document.createElement('div');
  card.className = 'book-card';
  card.tabIndex = 0;
  card.addEventListener('click', () => openBook(book));
  card.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openBook(book); }
  });

  const cover = document.createElement('div');
  cover.className = 'book-cover';
  if (book.cover) {
    const img = document.createElement('img');
    img.loading = 'lazy';
    img.src = book.cover;
    img.alt = book.title || '';
    img.onerror = () => {
      cover.innerHTML = '';
      const fb = document.createElement('div');
      fb.className = 'book-cover-fallback';
      fb.textContent = book.title || '(no title)';
      cover.appendChild(fb);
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

  if (progress && progress.percentage > 0) {
    const bar = document.createElement('div');
    bar.className = 'book-progress-bar';
    bar.style.width = `${Math.min(100, Math.round(progress.percentage * 100))}%`;
    cover.appendChild(bar);
  }

  const info = document.createElement('div');
  info.className = 'book-info';
  const title = document.createElement('h3');
  title.className = 'book-title';
  title.textContent = book.title || '(untitled)';
  const author = document.createElement('p');
  author.className = 'book-author';
  author.textContent = (book.authors || []).join(', ') || '—';
  info.appendChild(title);
  info.appendChild(author);

  card.appendChild(cover);
  card.appendChild(info);
  return card;
}

function openBook(book) {
  // Pass book metadata via URL hash so the reader can render without a second fetch.
  const minimal = {
    id: book.id,
    title: book.title,
    authors: book.authors,
    url: book.url,  // R2 url (epub or pdf)
    format: book.format || 'epub',
    pages: book.pages,
  };
  const encoded = encodeURIComponent(JSON.stringify(minimal));
  window.location.href = `./reader.html#${encoded}`;
}
