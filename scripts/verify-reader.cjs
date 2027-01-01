// In-memory fixtures. No changes to books/, the production catalog or the preview.
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { chromium } = require('playwright');
const JSZip = require('jszip');
const { bookIds } = require('./book-ids');
const base = 'http://127.0.0.1:' + (process.env.PORT || 8788);

function verifyIds() {
  const prefix = 'x'.repeat(80);
  const names = ['Same.pdf', 'Same.epub', 'same.epub', 'A+B.epub', 'A B.epub',
    '📘.epub', '📙.epub', prefix + '1.epub', prefix + '2.epub'];
  const existing = [{ filename:names[0], id:'same' }];
  const ids = bookIds(names, existing);
  assert.equal(ids.get('Same.pdf'), 'same');
  assert.equal(new Set(ids.values()).size, names.length);
  assert.deepEqual(ids, bookIds([...names].reverse(), existing));
  assert.equal(ids.get('Same.epub'), bookIds(['Same.epub']).get('Same.epub'));
  assert.throws(() => bookIds(['Same.epub','Same.epub']), /collision/);
  console.log('Stable IDs, same title, punctuation, case, Unicode and long names OK');
}

async function makeEpub(kind) {
  const zip = new JSZip();
  zip.file('mimetype', 'application/epub+zip');
  zip.file('META-INF/container.xml', '<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container" version="1.0"><rootfiles><rootfile full-path="OPS/book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>');
  const nav = kind === 'native';
  zip.file('OPS/book.opf', `<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid">
    <metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>Fixture</dc:title><dc:identifier id="uid">test</dc:identifier><dc:language>en</dc:language></metadata>
    <manifest><item id="first" href="front/menu.xhtml" media-type="application/xhtml+xml" ${nav ? 'properties="nav"' : ''}/>
    <item id="last" href="text/chapter.xhtml" media-type="application/xhtml+xml"/></manifest>
    <spine><itemref idref="first"/><itemref idref="last"/></spine></package>`);
  const html = body => `<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>Test</title></head><body>${body}</body></html>`;
  const links = `<ol><li><a href="../text/chapter.xhtml#start">First</a>
    <ol><li><a href="../text/chapter.xhtml#%E7%AB%A0">Second</a></li></ol></li>
    <li><a href="https://example.org/">External</a></li>
    <li><a href="../text/chapter.xhtml#absent">Missing</a></li>
    <li><a href="../text/chapter.xhtml#start">Duplicate</a></li></ol>`;
  const words = '<p>One paragraph for checking reader positioning in both modes.</p>'.repeat(55);
  zip.file('OPS/front/menu.xhtml', html('<h1>目 录</h1>' + (nav ? '<nav epub:type="toc">'+links+'</nav>'
    : kind === 'body' ? links : '<p>First</p><p>Second</p>') + words));
  zip.file('OPS/text/chapter.xhtml', html('<h1 id="start">First</h1>'+words+'<h2 id="章">Second</h2>'+words));
  return zip.generateAsync({type:'nodebuffer'});
}

function makePdf() {
  return execFileSync(process.env.PYTHON || 'python3',['-c',`
import sys
try:
    import pymupdf as pdf
except ImportError:
    import fitz as pdf
doc = pdf.open()
for i in range(5):
    page = doc.new_page()
    page.insert_text((50, 60), "Contents" if i == 0 else "Page %d" % (i+1))
page = doc[0]
for y, title, dest in [(100, "First", 1), (140, "Second", 3)]:
    page.insert_text((50, y), title)
    page.insert_link(dict(kind=pdf.LINK_GOTO, **{"from": pdf.Rect(48, y-14, 130, y+4)}, page=dest, to=pdf.Point(0, 0)))
sys.stdout.buffer.write(doc.tobytes())
`]);
}

async function openFixture(browser, format, width, data, mobile = false) {
  const page = await browser.newPage({ viewport:{width,height:760}, isMobile:mobile, hasTouch:mobile });
  page.setDefaultTimeout(9000);
  const errors = [];
  page.on('pageerror', e => errors.push(e.name));
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (/^https?:$/.test(url.protocol) && url.origin !== base) { errors.push('external request'); return route.abort(); }
    if (url.pathname === '/fixture.'+format) return route.fulfill({
      body:data, contentType:format === 'pdf' ? 'application/pdf' : 'application/epub+zip',
    });
    return route.continue();
  });
  const meta = {id:'fixture',title:'Reader fixture',url:'./fixture.'+format,format};
  await page.goto(base+'/reader.html#'+encodeURIComponent(JSON.stringify(meta)));
  await page.waitForSelector('#reader-toc:enabled');
  return {page, errors};
}

async function mobileGestures(browser, format, data) {
  const {page, errors} = await openFixture(browser, format, 390, data, true);
  try {
    const session = await page.context().newCDPSession(page);
    const touch = (type, x, y) => session.send('Input.dispatchTouchEvent', {
      type, touchPoints:type === 'touchEnd' ? [] : [{x, y}],
    });
    async function drag(x, y, dx, dy) {
      await touch('touchStart', x, y);
      for (let i=1; i<=8; i++) {
        await page.waitForTimeout(12);
        await touch('touchMove', x+dx*i/8, y+dy*i/8);
      }
      // Stop the finger before lifting so the expected distance excludes inertia.
      await page.waitForTimeout(110);
      await touch('touchEnd');
    }
    const tap = (x, y=380) => page.touchscreen.tap(x,y);
    const hidden = () => page.evaluate(()=>dom.shell.classList.contains('chrome-hidden'));
    const scroller = page.locator(format === 'epub' ? '.epub-container' : '#viewer');
    const top = () => scroller.evaluate(node=>node.scrollTop);
    await page.evaluate(()=>hideChrome());
    await scroller.evaluate(node=>{node.scrollTop=650;});
    await page.waitForTimeout(300);
    // In an EPUB the iframe moves with the finger. A 400px vertical drag can
    // look almost horizontal if measured in the iframe's local coordinates.
    for (const sign of [1,-1]) {
      const before = await top();
      await drag(195, 380+sign*200, sign*60, -sign*400);
      await page.waitForTimeout(550);
      const distance = (await top())-before;
      assert.ok(Math.abs(distance-sign*400)<50, format+' diagonal scroll moved '+distance+'px');
      assert.ok(await hidden(), 'Vertical drag revealed the toolbar');
    }
    const before = await top();
    await drag(310,380,-230,0);
    await page.waitForTimeout(550);
    assert.equal(await top(), before, 'Horizontal swipe turned a page in scroll mode');
    assert.ok(await hidden());

    // Tap the left edge while text is moving. It must not request a previous page.
    await scroller.evaluate(node=>node.scrollBy({top:550,behavior:'smooth'}));
    await page.waitForFunction(start=>(pdfDoc ? dom.viewer : rendition.manager.container).scrollTop>start+10,before);
    await tap(65);
    await page.waitForTimeout(600);
    assert.ok(await top()>=before, 'Touch during motion reversed scrolling');
    assert.ok(await hidden(), 'Touch during motion revealed the toolbar');
    const stopped = await top();
    await tap(125); // Still in the wider center zone in scroll mode.
    assert.equal(await hidden(), false);
    assert.equal(await top(), stopped);
    await tap(195);
    assert.ok(await hidden());
    await tap(65);
    await page.waitForTimeout(600);
    assert.ok(await top()<stopped, 'A deliberate edge tap should still navigate');

    // At the bottom of a PDF, Chromium may still be flinging for hundreds of
    // milliseconds after the last pixel moved. Replay that gap deterministically.
    if (format === 'pdf') {
      await page.evaluate(()=>hideChrome());
      await scroller.evaluate(node=>{node.scrollTop=node.scrollHeight;});
      await page.waitForTimeout(300);
      const bottom = await top();
      await scroller.dispatchEvent('scroll');
      await page.waitForTimeout(170);
      await tap(65);
      await scroller.dispatchEvent('scrollend');
      assert.equal(await top(), bottom, 'Edge touch before scrollend jumped to another PDF page');
      assert.ok(await hidden());
    }

    await scroller.evaluate(node=>{node.scrollTop=0;});
    await page.evaluate(()=>switchMode('paged'));
    await page.waitForSelector('[data-mode="paged"][aria-pressed="true"]:enabled');
    await page.evaluate(()=>hideChrome());
    const atPage = number => page.waitForFunction(n=>{
      const pos = pdfDoc ? pdfPageNum : rendition.currentLocation()?.start?.displayed?.page;
      return pos === n;
    }, number);
    await atPage(1);
    // The menu is a 72 CSS pixel strip centered on the screen, even when
    // the EPUB column is narrower or the iframe is offset on a later page.
    await tap(195+39);
    assert.ok(await hidden(), 'Right tap near the center should turn without showing the toolbar');
    await atPage(2);
    await tap(195-33);
    assert.equal(await hidden(), false, 'Center tap did not reveal the toolbar');
    await tap(195+33);
    assert.ok(await hidden());
    await atPage(2);
    await tap(195-39);
    await atPage(1);
    assert.ok(await hidden());
    await tap(384); // Outside the default EPUB reading column.
    await atPage(2);
    await tap(6);
    await atPage(1);
    await drag(310,380,-230,0);
    await atPage(2);
    assert.ok(await hidden(), 'Paged swipe revealed the toolbar');
    await drag(80,380,230,0);
    await atPage(1);
    await tap(195,45);
    assert.equal(await hidden(), false, 'Touch near the top toggled the toolbar twice');
    await session.detach();
    assert.deepEqual(errors, []);
    console.log(format, 'mobile scroll, stop, center menu, side taps and paged swipes OK');
  } finally { await page.close(); }
}

async function fixture(browser, format, kind, width, data) {
  const {page, errors} = await openFixture(browser, format, width, data);
  try {
    assert.equal(await page.evaluate(() => $('reader-topbar').scrollWidth > innerWidth), false);
    await page.evaluate(() => hideChrome());
    await page.keyboard.press('t');
    if (kind === 'empty') {
      await page.getByText(/暂无可跳转/).waitFor();
      assert.equal(await page.locator('#toc-list button').count(), 0);
      await page.keyboard.press('Escape');
      await page.waitForSelector('#toc-dialog',{state:'hidden'});
      console.log('Unlinked contents empty state OK');
      return;
    }
    const rows = page.locator('#toc-list button');
    await rows.first().waitFor();
    assert.deepEqual(await rows.allTextContents(), ['First','Second']);
    if (format === 'epub') assert.equal(await rows.nth(1).evaluate(r=>r.style.getPropertyValue('--level')), '1');
    await rows.nth(1).click();
    await page.waitForSelector('#toc-dialog',{state:'hidden'});
    await page.waitForFunction(()=>pdfDoc ? pdfPageNum === 4 : rendition.currentLocation()?.start?.index === 1);
    if (format === 'epub') {
      const top = await page.evaluate(()=>{
        const f = rendition.getContents().find(c=>c.sectionIndex===1).document;
        return f.defaultView.frameElement.getBoundingClientRect().top + f.getElementById('章').getBoundingClientRect().top;
      });
      assert.ok(Math.abs(top) < 4, 'EPUB anchor offset '+top);
    }
    // Verify the idle save before pagehide, then force a real failure in the new mode.
    await page.evaluate(()=>{
      const scroller = pdfDoc ? dom.viewer : rendition.manager.container;
      scroller.scrollTop += 90;
    });
    await page.waitForTimeout(600);
    assert.ok(await page.evaluate(async()=>{
      const record = await progress.get('fixture');
      return pdfDoc ? record?.cfi==='page:4' && record.pageOffset>0.05 : record?.cfi && record.cfi===rendition.currentLocation()?.start?.cfi;
    }), 'Missing idle save');
    await page.keyboard.press('t');
    const badge = page.locator('#toc-list .toc-progress');
    await badge.waitFor();
    assert.equal(await badge.count(), 1);
    assert.equal(await rows.nth(1).locator('.toc-progress').count(), 1);
    const savedChapter = await page.evaluate(async()=>(await progress.get('fixture')).chapter);
    assert.equal(savedChapter.index, 1);
    assert.ok(savedChapter.percent > 0 && savedChapter.percent < 50);
    assert.equal(await badge.textContent(), '上次读到本章 ' + savedChapter.percent + '%');
    assert.equal(await badge.evaluate(el=>getComputedStyle(el).color),'rgb(102, 102, 102)');
    await page.keyboard.press('Escape');
    await page.waitForSelector('#toc-dialog',{state:'hidden'});
    const rollback = await page.evaluate(async()=>{
      const before = await progress.get('fixture');
      const failed = pdfDoc ? 'getPage' : 'renderTo';
      const source = pdfDoc || book;
      const method = source[failed];
      source[failed] = function(...args) {
        source[failed] = method;
        throw new Error('Test failure');
      };
      await switchMode('paged');
      const after = await progress.get('fixture');
      return { mode:readerSettings.mode, enabled:!$('reader-toc').disabled, error:errorShown,
        visible:!$('reader-notice').hidden, stable:before.cfi === after.cfi,
        location:pdfDoc ? pdfPageNum===4 && Math.abs(pdfPosition().offset-before.pageOffset)<0.01
          : rendition.currentLocation()?.start?.cfi===before.cfi };
    });
    assert.deepEqual(rollback, {mode:'scroll',enabled:true,error:false,visible:true,stable:true,location:true});
    await page.evaluate(()=>switchMode('paged'));
    await page.waitForSelector('[data-mode="paged"][aria-pressed="true"]:enabled');
    await page.click('#reader-toc');
    await rows.first().click();
    await page.waitForSelector('#toc-dialog',{state:'hidden'});
    await page.waitForFunction(()=>pdfDoc ? pdfPageNum===2 : rendition.currentLocation()?.start?.displayed?.page===1);
    await page.click('#reader-toc');
    await rows.first().locator('.toc-progress').waitFor();
    assert.equal(await badge.count(), 1);
    if (format==='epub') {
      await rows.nth(1).click();
      await page.waitForSelector('#toc-dialog',{state:'hidden'});
      const position = await page.evaluate(()=>{
        const doc = rendition.getContents().find(c=>c.sectionIndex===1).document;
        const heading = doc.getElementById('章').getBoundingClientRect();
        const frame = doc.defaultView.frameElement.getBoundingClientRect();
        return frame.left + heading.left;
      });
      assert.ok(position >= 0 && position < width, 'Paged heading outside viewport '+position);
    }
    else await page.keyboard.press('Escape');
    assert.equal(await page.evaluate(()=>errorShown),false);
    assert.deepEqual(errors,[]);
    console.log(format,kind,width,'jump, idle save, rollback, retry and paged navigation OK');
    const backup = await page.evaluate(async()=>{
      const fallback = new ProgressStore(null);
      await fallback.set('backup',{cfi:'page:2',percentage:0.4},true);
      const restored = await progress.get('backup');
      const all = await progress.getAll();
      await progress.set('backup',{cfi:'page:3',percentage:0.6});
      return [restored.cfi, all.backup.cfi, localStorage.getItem(BACKUP_PREFIX+'backup'), (await progress.get('backup')).cfi];
    });
    assert.deepEqual(backup,['page:2','page:2',null,'page:3']);
    // Leave an older committed IDB record in place and simulate an IDB write
    // that cannot finish during pagehide. Reload must prefer the exit checkpoint.
    await page.evaluate(async()=>{
      clearTimeout(saveDebounce);
      await progress.set('fixture',{cfi:pdfDoc ? 'page:1' : book.spine.get(0).cfiFromElement(
        (await book.load(book.spine.get(0).href)).querySelector('h1')),percentage:0});
      progress.db.transaction = () => ({objectStore:()=>({put(){}})});
    });
    await page.reload();
    await page.waitForSelector('#reader-toc:enabled');
    assert.ok(await page.evaluate(()=>pdfDoc ? pdfPageNum===2 : rendition.currentLocation()?.start?.index===1),
      'Lost checkpoint during pagehide');
    assert.deepEqual(errors,[]);
    await page.click('#reader-toc');
    await badge.waitFor();
    assert.equal(await badge.count(),1);
    assert.match(await badge.textContent(), /^上次读到本章 \d{1,3}%$/);
    console.log(format,'one chapter label, transfer, reload and exit checkpoint OK');
  } finally { await page.close(); }
}

(async()=>{
  verifyIds();
  const browser = await chromium.launch({ executablePath:process.env.CHROME_BIN });
  try {
    await mobileGestures(browser,'epub',await makeEpub('native'));
    await mobileGestures(browser,'pdf',makePdf());
    for (const kind of ['body','native','empty']) await fixture(browser,'epub',kind,kind==='body'?320:1024,await makeEpub(kind));
    await fixture(browser,'pdf','links',375,makePdf());
  } finally { await browser.close(); }
})().catch(e=>{ console.error(e.stack.slice(0,1000)); process.exitCode=1; });
