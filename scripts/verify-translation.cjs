// Exercise the actual reader with local books. Intercept all translation requests
// inside the browser test. Only synthetic text goes to the in-process Worker test.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { chromium } = require('playwright');
const base = 'http://127.0.0.1:' + (process.env.PORT || 8788);

async function workerTest() {
  const src = fs.readFileSync('public/_worker.js', 'utf8');
  const worker = (await import('data:text/javascript;base64,' + Buffer.from(src).toString('base64'))).default;
  // All identity material is ephemeral. No Access, AI, R2 or D1 network calls.
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(':memory:');
  let minute = 42;
  db.function('unixepoch', () => minute*60);
  db.exec(fs.readFileSync('scripts/translation-limits.sql', 'utf8'));
  const algorithm = { name:'RSASSA-PKCS1-v1_5', hash:'SHA-256', modulusLength:2048,
    publicExponent:new Uint8Array([1,0,1]) };
  const pair = await crypto.subtle.generateKey(algorithm, true, ['sign','verify']);
  const jwk = await crypto.subtle.exportKey('jwk',pair.publicKey);
  const team = 'unit-test.cloudflareaccess.com';
  const now = Math.floor(Date.now()/1000);
  const part = data => Buffer.from(JSON.stringify(data)).toString('base64url');
  async function assertion(changes = {}) {
    const payload = part({alg:'RS256',kid:'test'}) + '.' + part({
      iss:'https://'+team, aud:['reader'], type:'app', sub:'one', exp:now+600, ...changes,
    });
    const sig = await crypto.subtle.sign(algorithm,pair.privateKey,Buffer.from(payload));
    return payload+'.'+Buffer.from(sig).toString('base64url');
  }
  let calls = 0;
  const env = {
    ACCESS_TEAM_DOMAIN:team, ACCESS_AUD:'reader',
    TRANSLATION_LIMITS:{ prepare: sql => ({ bind: key => ({run() {
      const { changes } = db.prepare(sql).run(new Uint8Array(key));
      return { success:true, meta:{changes} };
    }})}) },
    AI:{ run: async (model,args) => {
      calls++;
      assert.equal(model,'@cf/meta/m2m100-1.2b');
      assert.deepEqual(args,{text:'Example',source_lang:'en',target_lang:'zh'});
      return { translated_text:'示例' };
    } },
  };
  const input = JSON.stringify({ text:'Example', from:'en' });
  const valid = await assertion();
  const call = (body=input, bindings=env, jwt=valid, origin=base) => worker.fetch(new Request(base+'/api/translate',{
    method:'POST', body, headers:{ origin, 'content-type':'application/json',
      'content-length':String(Buffer.byteLength(body)), ...(jwt && {'Cf-Access-Jwt-Assertion':jwt}) },
  }),bindings);
  const original = global.fetch;
  global.fetch = async url => {
    assert.equal(url,'https://'+team+'/cdn-cgi/access/certs');
    return Response.json({keys:[{...jwk,kid:'test'}]});
  };
  try {
    assert.equal((await call(input,{})).status,503);
    assert.equal((await call(input,env,valid,'https://example.org')).status,403);
    assert.equal((await call('bad')).status,400);
    assert.equal((await call(JSON.stringify({text:'x'.repeat(501),from:'en'}))).status,400);
    for (const bad of [null,'invalid',valid.slice(0,-8),await assertion({exp:now-1}),
      await assertion({aud:['another']}),await assertion({iss:base}),await assertion({nbf:now+500})]) {
      assert.equal((await call(input,env,bad)).status,403);
    }
    assert.equal((await call(input,{...env,TRANSLATION_LIMITS:{}})).status,503);
    assert.equal(calls,0);
    const reply = await call();
    assert.equal(reply.status,200);
    assert.match(reply.headers.get('cache-control'),/no-store/);
    assert.deepEqual(await reply.json(),{translation:'示例'});
    assert.equal((await call(input,{...env,AI:{run:async()=>{throw {status:429};}}})).status,429);
    const burst = await Promise.all(Array.from({length:10}, () => call()));
    assert.ok(burst.every(res => res.status === 200));
    const limited = await call();
    assert.equal(limited.status,429);
    assert.equal(limited.headers.get('retry-after'),'60');
    assert.equal(calls,11);
    assert.equal((await call(input,env,await assertion({sub:'two'}))).status,200);
    minute++;
    assert.equal((await call()).status,200);
    assert.equal(calls,13);
    for (const path of ['/r2/sample.epub','/lib/test.js','/data/covers/sample.jpg']) {
      const fail = () => { throw new Error('internal detail'); };
      for (const bucket of [null,{head:fail,get:fail}]) {
        for (const headers of [{},{Range:'bytes=0-1'}]) {
          const res = await worker.fetch(new Request(base+path,{headers}),{EBOOKS_BUCKET:bucket});
          assert.equal(res.status,502);
          assert.equal(await res.text(),'Storage unavailable');
        }
      }
    }
    console.log('Access, D1 rate limit, AI parameters, no-store and generic R2 errors OK');
  } finally {
    global.fetch = original;
    db.close();
  }
}

async function check(browser, book, width, mode) {
  const page = await browser.newPage({ hasTouch:true, viewport:{width,height:812} });
  page.setDefaultTimeout(7500);
  const errors = [];
  let calls = 0;
  page.on('pageerror', error => errors.push(error.name));
  await page.route('**/*', route => {
    const req = route.request();
    const url = new URL(req.url());
    if (/^https?:$/.test(url.protocol) && url.origin !== base) return route.abort();
    if (url.pathname !== '/api/translate') return route.continue();
    const data = req.postDataJSON();
    if (!data.text || Object.keys(data).sort().join() !== 'from,text' || req.method() !== 'POST') errors.push('payload');
    calls++;
    return route.fulfill({json:{translation:'模拟译文'}});
  });
  try {
    await page.goto(base);
    await page.evaluate(mode=>localStorage.setItem('ebook-reader-settings-v2',JSON.stringify({mode})),mode);
    await page.locator('.book-card[data-id="'+book.id+'"]').click();
    await page.waitForSelector('[data-mode="'+mode+'"]:enabled');
    await page.waitForTimeout(350);
    await page.evaluate(async () => {
      await rendition.display(book.spine.get(7).href);
      clearTimeout(chromeTimer);
      hideChrome();
      window.turns = 0;
      turnPage = toggleChrome = () => { window.turns++; };
    });
    await page.waitForTimeout(500);
    const point = await page.evaluate(() => {
      for (const f of document.querySelectorAll('#viewer iframe')) {
        const doc = f.contentDocument, frame = f.getBoundingClientRect();
        if (!doc?.body || frame.top >= innerHeight || frame.bottom <= 0) continue;
        const walker = doc.createTreeWalker(doc.body,NodeFilter.SHOW_TEXT);
        while (walker.nextNode()) {
          const t = walker.currentNode;
          if (!t.textContent.trim() || t.parentElement.closest('a,svg,button')) continue;
          const r = doc.createRange();
          r.selectNodeContents(t);
          for (const b of r.getClientRects()) {
            const x = frame.left + b.left, y = frame.top + b.top + b.height/2;
            if (y >= 150 && y <= innerHeight-150 && b.width >= 104 && x >= 1 && x+100 <= innerWidth) return {x:x+2,y};
          }
        }
      }
    });
    assert.ok(point, 'No selectable line in sample chapter');
    const session = await page.context().newCDPSession(page);
    const dispatch = (type,delta,buttons) => session.send('Input.dispatchMouseEvent',{
      type, x:point.x+delta, y:point.y, button:buttons||type==='mouseReleased'?'left':'none',
      buttons, clickCount:type==='mouseMoved'?0:1,
    });
    await dispatch('mouseMoved',0,0);
    await dispatch('mousePressed',0,1);
    for(let i=1;i<=6;i++) await dispatch('mouseMoved',i*15,1);
    await dispatch('mouseReleased',90,0);
    await session.detach();
    await page.waitForSelector('#translate-selection');
    assert.equal(calls,0);
    await page.click('#translate-selection');
    await page.getByText('模拟译文').waitFor();
    await page.click('#translation-close');
    const mark = page.locator('.translation-mark line').first();
    const pos = await mark.evaluate(el => {const r=el.getBoundingClientRect();return {x:r.left+r.width/2,y:r.top-3};});
    if (width === 375) await page.touchscreen.tap(pos.x,pos.y);
    else await page.mouse.click(pos.x,pos.y);
    await page.getByText('模拟译文').waitFor();
    assert.equal(calls,1);
    assert.equal(await page.evaluate(()=>window.turns),0);
    await page.keyboard.press('Escape');
    await page.evaluate(async()=>{await switchMode(readerSettings.mode==='paged'?'scroll':'paged');});
    await mark.waitFor({state:'attached'});
    assert.equal(await page.evaluate(async()=>JSON.stringify([await progress.get(currentBookMeta.id),
      localStorage,sessionStorage,location.href]).includes('模拟译文')),false);
    await page.reload();
    await page.waitForSelector('[data-mode]:enabled');
    assert.equal(await page.locator('.translation-mark').count(),0);
    assert.deepEqual(errors,[]);
    console.log('EPUB selection, reopen, mode switch and reload OK',width,mode);
  } finally { await page.close(); }
}

(async () => {
  await workerTest();
  const books = await (await fetch(base + '/data/books.json')).json();
  const book = books.filter(b=>b.language==='en' && b.format==='epub').sort((a,b)=>a.size-b.size)[0];
  assert.ok(book, 'Need a local English EPUB with chapter 7');
  const browser = await chromium.launch({executablePath:process.env.CHROME_BIN});
  try {
    for (const mode of ['scroll','paged']) for (const width of [375,1280]) await check(browser, book, width, mode);
  } finally { await browser.close(); }
})().catch(err=>{ console.error(err.name, err.message.slice(0,200)); process.exitCode=1; });
