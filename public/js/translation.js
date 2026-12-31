// One in-memory collection for this reader tab. Only a CFI is passed to epub.js.
function createTranslation(viewer) {
  const actions = document.getElementById('translate-actions');
  const translate = document.getElementById('translate-selection');
  const direction = document.getElementById('translate-direction');
  const dialog = document.getElementById('translation');
  const source = document.getElementById('translation-source');
  const result = document.getElementById('translation-result');
  const retry = document.getElementById('translation-retry');
  const label = document.getElementById('translation-label');
  const marks = new Map();
  let current, selected, pending, controller;

  function dismiss() {
    actions.hidden = true;
    selected = null;
  }

  function close() {
    controller?.abort();
    controller = pending = null;
    source.textContent = result.textContent = '';
    dialog.close();
  }

  function show(entry) {
    dismiss();
    source.textContent = entry.text;
    label.textContent = entry.from === 'en' ? '英语 → 中文' : '中文 → 英语';
    result.textContent = entry.translation || '正在翻译…';
    retry.hidden = true;
    if (!dialog.open) dialog.showModal();
  }

  function underline(cfi) {
    current.annotations.underline(cfi, {}, event => {
      // The library also proxies touchstart. Wait for the click after a tap.
      if (event.type === 'click' && marks.has(cfi) && !selected) show(marks.get(cfi));
    }, 'translation-mark');
  }

  async function request(entry) {
    show(entry);
    if (entry.text.length > 500) {
      result.textContent = '每次最多翻译 500 个字符，请缩短选区。';
      return;
    }
    pending = entry;
    const task = controller = new AbortController();
    const timer = setTimeout(() => task.abort(), 16000);
    try {
      const response = await fetch('/api/translate', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: entry.text, from: entry.from }),
        cache: 'no-store', referrerPolicy: 'origin', signal: task.signal,
      });
      if (controller !== task) return;
      if (!response.ok) {
        result.textContent = ({
          403: '当前没有翻译权限，请确认已通过站点登录。',
          405: '本地预览没有连接翻译服务。',
          429: '翻译请求过快或额度已用尽，请稍后再试。',
          503: '翻译服务暂时不可用，请稍后再试。',
        })[response.status] || '翻译服务暂时不可用。';
        retry.hidden = false;
        return;
      }
      const { translation } = await response.json();
      if (controller !== task) return;
      if (typeof translation !== 'string' || !translation.trim()) throw new Error();
      entry.translation = translation;
      const exists = marks.has(entry.cfi);
      marks.set(entry.cfi, entry);
      if (!exists) underline(entry.cfi);
      show(entry);
    } catch {
      if (controller === task) {
        result.textContent = task.signal.aborted ? '翻译超时，请重试。' : '翻译失败，请检查网络后重试。';
        retry.hidden = false;
      }
    } finally {
      clearTimeout(timer);
      if (controller === task) controller = null;
    }
  }

  translate.addEventListener('click', () => {
    if (!selected) return;
    const { cfi, text, doc } = selected;
    const from = direction.value;
    doc.getSelection()?.removeAllRanges();
    dismiss();
    const cached = marks.get(cfi);
    if (cached?.from === from) show(cached);
    else request({ cfi, text, from });
  });
  retry.addEventListener('click', () => { if (pending) request(pending); });
  document.getElementById('translation-close').addEventListener('click', close);
  dialog.addEventListener('cancel', close);
  dialog.addEventListener('click', e => { if (e.target === dialog) close(); });
  viewer.addEventListener('scroll', dismiss, true);
  window.addEventListener('pagehide', () => {
    dismiss();
    close();
    for (const cfi of marks.keys()) current.annotations.remove(cfi, 'underline');
    marks.clear();
  });

  function bind(rendition) {
    dismiss();
    current = rendition;
    rendition.on('selected', (cfi, contents) => {
      const doc = contents.document;
      if (current !== rendition || !doc || dialog.open) return;
      const text = doc.getSelection()?.toString().trim();
      if (!text) return;
      selected = { cfi, text, doc };
      direction.value = (text.match(/[\u3400-\u9fff]/g)?.length || 0) * 2 >
        (text.match(/[a-z]/gi)?.length || 0) ? 'zh' : 'en';
      actions.hidden = false;
    });
    rendition.hooks.content.register(contents => {
      const doc = contents.document;
      doc.addEventListener('selectionchange', () => {
        if (selected?.doc === doc && doc.getSelection()?.isCollapsed) dismiss();
      });
      // Consume the original click before reader.js turns the page. The
      // annotation callback receives a cloned event afterwards.
      doc.addEventListener('click', event => {
        if (doc.getSelection()?.toString()) return;
        dismiss();
        for (const cfi of marks.keys()) {
          const range = rendition.getRange(cfi);
          if (range?.startContainer.ownerDocument !== doc) continue;
          if (Array.from(range.getClientRects()).some(r => event.clientX >= r.left &&
            event.clientX <= r.right && event.clientY >= r.top && event.clientY <= r.bottom)) {
            event.preventDefault();
            return;
          }
        }
      }, true);
    });
    return () => { for (const cfi of marks.keys()) underline(cfi); };
  }

  return { bind, dismiss, get open() { return dialog.open; } };
}
