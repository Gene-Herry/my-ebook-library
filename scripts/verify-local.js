// Run against "npm run dev" with a fresh temporary browser profile.
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { previewHost } = require('./serve-local');

const base = 'http://' + previewHost() + ':' + (process.env.PORT || 8788);

async function verifyBooks() {
  const response = await fetch(base + '/data/books.json');
  assert.equal(response.status, 200);
  const books = await response.json();
  assert.ok(books.length, 'Empty library');
  for (const book of books) {
    assert.equal(book.url, './books/' + encodeURIComponent(book.filename));
    const url = new URL(book.url, base);
    const head = await fetch(url, { method: 'HEAD' });
    assert.equal(head.status, 200);
    assert.equal(Number(head.headers.get('Content-Length')), book.size);
    const part = await fetch(url, { headers: { Range: 'bytes=0-3' } });
    assert.equal(part.status, 206);
    assert.equal(part.headers.get('Content-Range'), 'bytes 0-3/' + book.size);
    assert.equal(await part.text(), book.format === 'pdf' ? '%PDF' : 'PK\x03\x04');
    if (book.cover) {
      const cover = await fetch(new URL(book.cover, base), { method: 'HEAD' });
      assert.equal(cover.status, 200);
    }
  }
  const sample = books.find(b => b.format === 'pdf') || books[0];
  const url = new URL(sample.url, base);
  const suffix = await fetch(url, { headers: { Range: 'bytes=-8' } });
  assert.equal(suffix.status, 206);
  assert.equal((await suffix.arrayBuffer()).byteLength, 8);
  const bad = await fetch(url, { headers: { Range: 'bytes=' + sample.size + '-' } });
  assert.equal(bad.status, 416);
  console.log('Local URLs, covers, sizes and byte ranges OK:', books.length);
  return books;
}

async function verifyShelf(page, books) {
  await page.goto(base);
  const cards = page.locator('.book-card');
  await cards.first().waitFor();
  assert.equal(await cards.count(), books.length);
  for (const width of [1440, 320, 375]) {
    await page.setViewportSize({ width, height: 812 });
    assert.equal(await page.evaluate(() => document.body.scrollWidth), width);
  }
  const search = page.locator('#search-input');
  const width = await search.evaluate(input => input.clientWidth);
  assert.ok(width > 320);
  for (const format of ['pdf', 'epub']) {
    await page.click('[data-format="' + format + '"]');
    const matches = books.filter(b => b.format === format);
    assert.equal(await cards.count(), matches.length);
    if (matches.length) {
      await search.fill(matches[0].title);
      assert.ok(await cards.count());
      await search.clear();
    }
  }
  await search.fill('no-such-book-0a74fe');
  assert.equal(await cards.count(), 0);
  await page.click('#reset-filters');
  assert.equal(await cards.count(), books.length);
  assert.equal(await search.inputValue(), '');
  console.log('Mobile search width:', width, 'px. Filters, search and reset OK');
}

async function verifyReader(page, book) {
  const pdf = book.format === 'pdf';
  await page.goto(base);
  await page.locator('.book-card[data-id="' + book.id + '"]').click();
  await page.waitForSelector(pdf ? '.pdf-page canvas' : '#viewer iframe');
  const scroller = page.locator(pdf ? '#viewer' : '.epub-container');
  const scrollTop = () => scroller.evaluate(node => node.scrollTop);
  await page.waitForFunction(isPdf => {
    const node = document.querySelector(isPdf ? '#viewer' : '.epub-container');
    return node.scrollHeight > node.clientHeight + 140;
  }, pdf);
  if (!pdf) {
    assert.equal(await page.evaluate(() => rendition.manager.settings.axis), 'vertical');
    assert.equal(await page.evaluate(() => rendition.manager.layout.divisor), 1);
  }
  await page.mouse.move(180, 350);
  const start = await scrollTop();
  await page.mouse.wheel(0, 120);
  await page.waitForTimeout(350);
  const distance = (await scrollTop()) - start;
  assert.ok(Math.abs(distance - 120) <= 2, 'Expected a partial 120px scroll, got ' + distance);
  await page.mouse.wheel(0, -120);
  await page.waitForTimeout(300);
  assert.ok(Math.abs((await scrollTop()) - start) <= 2);

  if (!pdf) {
    // A long continuous scroll must never move backwards when epub.js loads
    // another spine item. Older continuous-manager trimming removed the view
    // above the viewport and subtracted its height from scrollTop.
    await scroller.evaluate(node => { node.scrollTop = 0; });
    await page.waitForTimeout(250);
    await page.evaluate(() => {
      const node = document.querySelector('.epub-container');
      window.__readerScrollSamples = [];
      node.addEventListener('scroll', () => window.__readerScrollSamples.push(node.scrollTop));
    });
    for (let index = 0; index < 14; index += 1) {
      await page.mouse.wheel(0, 600);
      await page.waitForTimeout(80);
    }
    await page.waitForTimeout(900);
    const samples = await page.evaluate(() => window.__readerScrollSamples || []);
    assert.ok(samples.length >= 5, 'Long scroll produced too few samples');
    const reverseJump = samples.find((value, index) => index > 0 && value < samples[index - 1] - 8);
    assert.equal(reverseJump, undefined, 'Continuous scroll moved backwards during a long fling');
  }

  const touch = await page.context().newCDPSession(page);
  async function swipe(from, to) {
    for (const [type, y] of [['touchStart', from], ['touchMove', to], ['touchEnd', null]]) {
      if (type === 'touchEnd') await page.waitForTimeout(200);
      await touch.send('Input.dispatchTouchEvent', {
        type, touchPoints: y === null ? [] : [{ x: 175, y }],
      });
    }
  }
  await swipe(520, 300);
  await page.waitForTimeout(500);
  assert.ok(await scrollTop() > start + 10, 'Touch scroll did not move');
  await touch.detach();
  await scroller.evaluate(node => { node.scrollTop = 0; });
  await page.waitForTimeout(300);
  // Zoom, horizontal scroll and scrolling the settings sheet must leave the page alone.
  await page.dispatchEvent('#reader-area', 'wheel', { deltaY: 120, ctrlKey: true });
  await page.mouse.wheel(120, 0);
  await page.evaluate(() => showChrome({ keepVisible: true }));
  await page.click('#reader-settings');
  await page.locator('#reader-settings-sheet').hover();
  await page.mouse.wheel(0, 120);
  await page.waitForTimeout(300);
  await page.click('#reader-settings-close');
  assert.equal(await scrollTop(), 0);
  await page.click('[data-mode="paged"]');
  await page.waitForSelector('[data-mode="paged"][aria-pressed="true"]:enabled');
  if (pdf) {
    await page.waitForSelector('.pdf-paged .current canvas');
    await page.keyboard.press('ArrowRight');
    await page.waitForSelector('.current[data-page="2"] canvas');
    await page.keyboard.press('ArrowLeft');
    await page.waitForSelector('.current[data-page="1"] canvas');
  } else {
    assert.equal(await page.evaluate(() => rendition.manager.layout.divisor), 1);
    assert.equal(await page.evaluate(() => rendition.manager.settings.axis), 'horizontal');
  }
  await page.evaluate(() => showChrome({ keepVisible: true }));
  await page.click('#reader-settings');
  assert.equal(await page.locator('#spread-settings').isVisible(), false);
  const expectPages = async count => {
    await page.waitForFunction(([isPdf, n]) => isPdf
      ? document.querySelectorAll('.pdf-page.current canvas').length === n
      : rendition.manager.layout.divisor === n && rendition.getContents().length > 0, [pdf, count]);
  };
  await page.setViewportSize({ width: 1024, height: 768 });
  await expectPages(2);
  await page.click('[data-spread="single"]');
  await expectPages(1);
  await page.click('[data-spread="double"]');
  await expectPages(2);
  await page.setViewportSize({ width: 375, height: 812 });
  await expectPages(1);
  assert.equal(await page.locator('#spread-settings').isVisible(), false);
  await page.setViewportSize({ width: 768, height: 1024 });
  await expectPages(2);
  await page.click('[data-spread="auto"]');
  await page.click('#reader-settings-close');
  await page.setViewportSize({ width: 375, height: 812 });
  await expectPages(1);
  await page.click('[data-mode="scroll"]');
  await page.waitForSelector('[data-mode="scroll"][aria-pressed="true"]:enabled');
  if (pdf) {
    await page.evaluate(() => pdfGoTo(Math.min(50, pdfTotal)));
    await page.waitForFunction(() => pdfPages[pdfPageNum - 1].querySelector('canvas'));
    assert.ok(await page.locator('.pdf-page canvas').count() < 15);
    await page.waitForTimeout(750);
    const marker = () => page.evaluate(() => {
      const slot = pdfPages[pdfPageNum - 1];
      return [pdfPageNum, dom.viewer.scrollTop - slot.offsetTop];
    });
    const before = await marker();
    await page.reload();
    await page.waitForSelector('.pdf-page canvas');
    await page.waitForTimeout(450);
    const after = await marker();
    // Placeholder sizes can change when a PDF has varying page dimensions.
    // Compare the offset within the page, not the scroll height of earlier pages.
    assert.equal(after[0], before[0]);
    assert.ok(Math.abs(after[1] - before[1]) < 3, 'PDF position lost after reload');
  }
  assert.equal(await page.locator('#reader-error').isVisible(), false);
  console.log(book.format.toUpperCase(), 'continuous scroll OK, wheel moved', distance, 'px');
}

async function main() {
  const books = await verifyBooks();
  const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN });
  try {
    const page = await browser.newPage({ hasTouch: true });
    page.setDefaultTimeout(15000);
    const errors = [];
    page.on('pageerror', err => errors.push(err.message));
    page.on('request', req => {
      const url = new URL(req.url());
      if (/^https?:$/.test(url.protocol) && url.origin !== base) errors.push('Non-local request: ' + url.origin);
    });
    await verifyShelf(page, books);
    const pdfs = books.filter(b => b.format === 'pdf' && b.pages !== 1);
    const epub = books.filter(b => b.format === 'epub').sort((a, b) => a.size - b.size)[0];
    for (const book of [...pdfs, epub].filter(Boolean)) await verifyReader(page, book);
    await page.addInitScript(() => {
      Object.defineProperty(window, 'indexedDB', { get() { throw new Error('Storage disabled'); } });
    });
    await page.goto(base);
    await page.waitForSelector('.book-card');
    assert.equal(await page.locator('.book-card').count(), books.length);
    assert.deepEqual(errors, []);
    console.log('Storage failure fallback OK. No external requests or page errors.');
  } finally {
    await browser.close();
  }
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
