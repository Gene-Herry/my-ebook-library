// Build the menu once per open book, entirely in this tab. Never insert book
// markup into the reader or navigate the browser to a book-supplied URL.
function createContentsMenu({ book, pdfDoc, current, getRange, jump, onOpen, onClose, save }) {
  const dialog = document.getElementById('toc-dialog');
  const list = document.getElementById('toc-list');
  const status = document.getElementById('toc-status');
  let entries, loading, jumping = false;

  // A book keeps just one resume point. Derive the chapter from that same
  // position, including older IndexedDB records that predate the menu.
  function chapter(start) {
    if (!start || !entries?.length) return;
    let at;
    if (pdfDoc) {
      at = start.page - 1 + start.offset;
    } else {
      try {
        const range = getRange(start.cfi);
        if (!range) return;
        at = start.index + textFraction(range.startContainer, range.startOffset);
      } catch { return; }
    }
    let index = -1, begin = -Infinity;
    let end = pdfDoc ? pdfDoc.numPages : book.spine.length;
    for (let i = 0; i < entries.length; i++) {
      const target = entries[i].target;
      if (!target) continue;
      const boundary = pdfDoc ? target.page - 1 + target.offset : target.index + (target.fraction || 0);
      if (boundary <= at + 0.00001) {
        if (boundary >= begin) { begin = boundary; index = i; }
      } else if (boundary < end) end = boundary;
    }
    if (index < 0 || end <= begin) return;
    const percent = Math.max(0, Math.min(100, Math.round(100 * (at - begin) / (end - begin))));
    return { index, percent };
  }

  function highlight() {
    list.querySelector('[aria-current]')?.removeAttribute('aria-current');
    list.querySelector('.toc-progress')?.remove();
    const last = chapter(current());
    if (!last) { list.scrollTop = 0; return; }
    const row = list.children[last.index];
    const note = document.createElement('span');
    note.className = 'toc-progress';
    note.textContent = '上次读到本章 ' + last.percent + '%';
    row.appendChild(note);
    row.setAttribute('aria-current', 'location');
    row.scrollIntoView({ block: 'center' });
    save();
  }

  async function open() {
    if (dialog.open || jumping) return;
    onOpen();
    dialog.showModal();
    if (!entries) {
      status.textContent = '正在读取目录…';
      try {
        loading ??= pdfDoc ? pdfContents(pdfDoc) : epubContents(book);
        entries = await loading;
        const rows = entries.map(({ label, level, target }, index) => {
          const row = document.createElement(target ? 'button' : 'div');
          if (target) {
            row.type = 'button';
            row.dataset.index = index;
          }
          row.style.setProperty('--level', Math.min(level, 5));
          row.textContent = label;
          return row;
        });
        list.replaceChildren(...rows);
      } catch {
        loading = null;
        status.textContent = '目录读取失败，请关闭后重试。';
        return;
      }
    }
    status.textContent = entries.length ? '' : '本书暂无可跳转的目录。可以使用底部进度条定位。';
    if (dialog.open) highlight();
  }

  list.addEventListener('click', async event => {
    const row = event.target.closest('button');
    if (!row || jumping) return;
    jumping = true;
    status.textContent = '正在跳转…';
    try {
      await jump(entries[row.dataset.index].target);
      dialog.close();
    } catch {
      status.textContent = '无法跳转到该章节，请尝试其他条目。';
    } finally {
      jumping = false;
    }
  });
  document.getElementById('reader-toc').addEventListener('click', open);
  document.getElementById('toc-close').addEventListener('click', () => dialog.close());
  dialog.addEventListener('click', event => { if (event.target === dialog) dialog.close(); });
  dialog.addEventListener('close', () => onClose());
  return { chapter, get open() { return dialog.open; } };
}

// Use the same text coordinate system for detached XHTML anchors and live
// EPUB CFIs. Unlike page counts this does not depend on fonts or screen width.
function textFraction(node, offset) {
  const doc = node.ownerDocument;
  const body = doc.querySelector('body');
  if (!body?.contains(node)) return 0;
  const prefix = doc.createRange();
  prefix.selectNodeContents(body);
  prefix.setEnd(node, offset);
  return prefix.toString().length / Math.max(1, body.textContent.length);
}

function tocLabel(value) {
  return String(value || '').replace(/\s+/g, ' ').trim();
}

// Keep non-clickable group headings only when they have navigable children.
function tocRows(rows) {
  const seen = new Set();
  const output = [];
  const headings = [];
  for (const row of rows) {
    while (headings.length && headings.at(-1).level >= row.level) headings.pop();
    if (!row.label) continue;
    if (!row.target) {
      headings.push(row);
      continue;
    }
    const key = row.target.href ?? [row.label, row.target.page, row.target.offset].join('\n');
    if (seen.has(key)) continue;
    seen.add(key);
    output.push(...headings, row);
    headings.length = 0;
  }
  return output;
}

const tocHeading = /^(?:目[录錄次]|总目录|總目錄|章節目錄|章节目录|(?:table\s+of\s+)?contents?|目录页|目次表)$/i;
const tocMarker = /(?:^|[-_.\/\s])(?:toc\d*|contents?|table[-_]?of[-_]?contents|mulu|目录|目錄)(?:$|[-_.\/\s])/i;

async function epubContents(book) {
  const root = new URL('https://epub.invalid/');
  const sections = new Map();
  const native = [], body = [];
  for (const section of book.spine.spineItems) {
    try {
      const url = new URL(section.url, root);
      const path = decodeURIComponent(url.pathname);
      if (url.origin === root.origin && book.archive.zip.file(path.slice(1))) sections.set(path, section);
    } catch { /* Invalid archive path. */ }
  }

  function resolve(href, source) {
    href = href?.trim();
    if (!href || /^(?:[a-z][a-z\d+.-]*:|\/\/)|[\\\u0000-\u001f]/i.test(href)) return null;
    try {
      const url = new URL(href, new URL(source, root));
      const section = sections.get(decodeURIComponent(url.pathname));
      if (!section || url.origin !== root.origin) return null;
      const fragment = decodeURIComponent(url.hash.slice(1));
      return { index: section.index, fragment, href: section.href + (fragment ? '#' + fragment : '') };
    } catch { return null; }
  }

  const navPath = book.packaging.navPath || book.packaging.ncxPath;
  const navUrl = navPath ? book.resolve(navPath) : book.path.path;
  function visit(items, level) {
    for (const item of items || []) {
      const target = resolve(item.href, navUrl);
      native.push({ level, label: tocLabel(item.label), target });
      visit(item.subitems, level + 1);
    }
  }
  visit(book.navigation?.toc, 0);

  // Read from the already downloaded archive, separate from the live views and
  // from epub.js's shared Section.load/unload cycle during location generation.
  const parser = new DOMParser();
  function parse(text) {
    return parser.parseFromString(text, 'application/xhtml+xml');
  }
  for (const section of sections.values()) {
    try {
      const text = await book.archive.getText(section.url);
      if (!text || !/<a\s[^>]*href\s*=/i.test(text)) continue;
      const doc = parse(text);
      const toc = doc.querySelector('[epub\\:type~="toc"], [role="doc-toc"], #toc, #contents, nav.toc');
      const container = toc?.querySelector('a[href]') ? toc : doc.querySelector('body');
      if (!container) continue;
      const marked = !!toc
        || tocMarker.test(section.href) || tocMarker.test(section.idref)
        || [...doc.querySelectorAll('title,h1,h2,h3,p,strong')].slice(0, 8)
          .some(el => tocHeading.test(tocLabel(el.textContent).replace(/([目总總])\s+/g, '$1')))
        || native.some(row => row.target?.index === section.index && tocHeading.test(row.label));
      const links = [];
      for (const a of container.querySelectorAll('a[href]')) {
        if (a.closest('[role="doc-noteref"],[epub\\:type~="noteref"],[epub\\:type~="page-list"],[epub\\:type~="landmarks"]')) continue;
        const label = tocLabel(a.textContent || a.getAttribute('title') || a.querySelector('img')?.getAttribute('alt'));
        const target = resolve(a.getAttribute('href'), section.url);
        if (!target || !label || /^[\s\d.\[\]()*†]+$/.test(label)) continue;
        let level = 0;
        for (let el = a.parentElement; el && el !== container; el = el.parentElement) {
          if (el.localName === 'li') level++;
        }
        links.push({ label, target, level: Math.max(0, level - 1) });
      }
      // Some books split an unmarked contents list over multiple XHTML files.
      const density = links.reduce((sum, row) => sum + row.label.length, 0) /
        Math.max(1, tocLabel(container.textContent).length);
      if (marked || (links.length >= 2 && density >= 0.55 && new Set(links.map(r => r.target.href)).size >= 2)) {
        body.push(...links);
      }
    } catch { /* A malformed document must not discard the rest of the menu. */ }
  }

  // epub.js silently falls back to the start of a chapter for a missing ID.
  // Validate fragments first and compute CFIs for tracking nested headings.
  const bySection = new Map();
  for (const row of [...native, ...body]) {
    if (!row.target?.fragment) continue;
    const index = row.target.index;
    if (!bySection.has(index)) bySection.set(index, []);
    bySection.get(index).push(row);
  }
  for (const [index, rows] of bySection) {
    const section = book.spine.get(index);
    try {
      const doc = parse(await book.archive.getText(section.url));
      const names = new Map([...doc.querySelectorAll('a[name]')].map(a => [a.getAttribute('name'), a]));
      for (const row of rows) {
        const { fragment } = row.target;
        const el = doc.getElementById(fragment) || names.get(fragment);
        if (!el) { row.target = null; continue; }
        row.target.fraction = textFraction(el, 0);
        if (el.id !== fragment) row.target.href = section.cfiFromElement(el);
      }
    } catch { for (const row of rows) row.target = null; }
  }
  const outline = tocRows(native);
  const linked = tocRows(body);
  const count = rows => rows.filter(r => r.target).length;
  return count(linked) > count(outline) ? linked : outline;
}

async function pdfContents(pdf) {
  const outline = [];
  async function destination(dest) {
    try {
      if (typeof dest === 'string') dest = await pdf.getDestination(dest);
      if (!Array.isArray(dest) || dest.length < 2) return null;
      const index = Number.isInteger(dest[0]) ? dest[0] : await pdf.getPageIndex(dest[0]);
      if (!Number.isInteger(index) || index < 0 || index >= pdf.numPages) return null;
      const page = index + 1;
      const type = dest[1]?.name;
      const y = type === 'XYZ' ? dest[3] : ['FitH', 'FitBH'].includes(type) ? dest[2] : null;
      let offset = 0;
      if (Number.isFinite(y)) {
        const view = await pdf.getPage(page);
        const [, bottom, , top] = view.view;
        if (!view.rotate) offset = Math.min(1, Math.max(0, (top - y) / (top - bottom)));
      }
      return { page, offset };
    } catch { return null; }
  }

  async function visit(items, level) {
    for (const item of items || []) {
      const target = item.dest ? await destination(item.dest) : null;
      outline.push({ label: tocLabel(item.title), level, target });
      await visit(item.items, level + 1);
    }
  }
  await visit(await pdf.getOutline().catch(() => null), 0);
  const native = tocRows(outline);
  if (native.filter(row => row.target).length >= 2) return native;

  // With no usable bookmarks, look for internal GoTo annotations on contents
  // pages. Only read text on pages with links. No canvas rendering or OCR.
  const linked = [];
  for (let i = 1; i <= pdf.numPages; i++) {
    try {
      const page = await pdf.getPage(i);
      const links = (await page.getAnnotations()).filter(a => a.subtype === 'Link' && a.dest && !a.url);
      if (!links.length) {
        if (linked.length) break;
        continue;
      }
      const { items } = await page.getTextContent();
      const marked = items.some(item => tocHeading.test(tocLabel(item.str)));
      if (!marked && links.length < 2) continue;
      const rows = [];
      for (const link of links.sort((a, b) => b.rect[3] - a.rect[3] || a.rect[0] - b.rect[0])) {
        const [left, bottom, right, top] = link.rect;
        const line = items.filter(({ str, transform: t, height }) => str &&
          t[5] + height * 0.35 >= bottom - 1 && t[5] + height * 0.35 <= top + 1);
        const text = parts => tocLabel(parts.map(item => item.str).join(' '));
        let label = text(line.filter(({ transform: t, width }) => t[4] <= right && t[4] + width >= left));
        if (!label || /^[.·\s\d]+$/.test(label)) label = text(line);
        label = label || tocLabel(link.contentsObj?.str);
        const target = await destination(link.dest);
        if (target && label && !/^[.·\s\d]+$/.test(label)) rows.push({ target, label, level: 0 });
      }
      if (marked || new Set(rows.map(r => r.target.page)).size >= 2) linked.push(...rows);
    } catch { /* Skip broken annotations or pages. */ }
  }
  return linked.length > native.length ? tocRows(linked) : native;
}
