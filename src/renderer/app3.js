/* 繁中 PDF 編輯器 v3 介面層：連續捲動、版面、Office/剪貼簿/掃描建立、目錄頁、
   頁面標籤、重疊、回覆串、語音、多媒體、FDF、Tab 順序、表單送出、PDF/A/X、
   預檢、簽章驗證、TSA、巨集、監看資料夾、檢查更新 */
const B = window.AppBridge;
const Core3 = window.Core3;
const PDFLib = window.PDFLib;
const $ = (s) => document.querySelector(s);
const esc = (s) => B.esc(s);
let v3store = { layout: 'standard', hiddenTabs: [], updateUrl: '', tsaUrl: '', macros: [] };
/* 版面/TSA/更新網址單一來源 = prefs（偏好設定）；v3store 同名字段只作鏡像，
   任何一處修改都同步寫入兩邊，舊 v3 值在載入時一次性遷移進 prefs。 */
let v3Loaded = false, lastAppliedLayout = null;
function prefVal(key) {
  const p = (B.store && B.store.prefs) || {};
  return p[key] != null && p[key] !== '' ? p[key] : v3store[key];
}
async function syncPref(key, value) {
  v3store[key] = value;
  B.store.prefs = B.store.prefs || {};
  B.store.prefs[key] = value;
  try { await window.api.storeSet({ prefs: B.store.prefs }); } catch (e) { /* ignore */ }
  await saveV3Store();
}
B.syncV3Prefs = (p) => { // 偏好設定即時套用時呼叫（v8 applyPrefs）
  if (!v3Loaded || !p) return;
  ['layout', 'tsaUrl', 'updateUrl'].forEach(k => { if (p[k] != null) v3store[k] = p[k]; });
  if (p.layout && p.layout !== lastAppliedLayout) {
    lastAppliedLayout = p.layout;
    applyLayout(p.layout, v3store.hiddenTabs);
  }
  saveV3Store();
};

async function loadV3Store() {
  let savedPrefs = {};
  try {
    const s = await window.api.storeGet();
    if (s && s.v3) v3store = Object.assign(v3store, s.v3);
    savedPrefs = (s && s.prefs) || {};
  } catch (e) { /* ignore */ }
  // 遷移：prefs 有非預設值以 prefs 為準；prefs 空/預設而 v3 有值，採用 v3 舊值
  const chosen = {
    layout: (savedPrefs.layout && savedPrefs.layout !== 'standard')
      ? savedPrefs.layout : (v3store.layout || 'standard'),
    tsaUrl: savedPrefs.tsaUrl || v3store.tsaUrl || '',
    updateUrl: savedPrefs.updateUrl || v3store.updateUrl || ''
  };
  Object.assign(v3store, chosen);
  B.store.prefs = B.store.prefs || {};
  Object.assign(B.store.prefs, chosen);
  v3Loaded = true;
  lastAppliedLayout = chosen.layout;
  applyLayout(chosen.layout, v3store.hiddenTabs);
  if (savedPrefs.layout !== chosen.layout || savedPrefs.tsaUrl !== chosen.tsaUrl ||
      savedPrefs.updateUrl !== chosen.updateUrl) {
    try {
      await window.api.storeSet({ prefs: Object.assign({}, savedPrefs, chosen) });
    } catch (e) { /* ignore */ }
    await saveV3Store();
  }
}
async function saveV3Store() {
  try { await window.api.storeSet({ v3: v3store }); } catch (e) { /* ignore */ }
}
function applyLayout(presetKey, hiddenTabs) {
  const preset = Core3.layoutPreset(presetKey || 'standard');
  const hidden = new Set(hiddenTabs || []);
  document.querySelectorAll('.tab:not(.ctx)').forEach(t => {
    const show = preset.ribbonTabs.includes(t.dataset.tab) && !hidden.has(t.dataset.tab);
    t.style.display = show ? '' : 'none';
  });
  $('#sidebar').style.display = preset.sidebar ? '' : 'none';
  const props = $('#props');
  if (!preset.props) props.hidden = true;
}
async function outputBytes() { return B.buildOutput(null); }
async function saveBytes(bytes, suffix) {
  const saved = await window.api.savePdf(bytes, B.defaultSaveName(suffix));
  B.status(saved ? '已儲存：' + saved : '已取消儲存');
  return saved;
}
function pageSizeOf(pg) {
  if (pg.blank || pg.imageDataUrl) return { w: pg.w || 595, h: pg.h || 842 };
  const src = B.sources[pg.src];
  const d = src && src.dims[pg.srcIndex];
  if (!d) return { w: 595, h: 842 };
  const rot = ((d.rot || 0) + (pg.rot || 0)) % 180;
  return rot ? { w: d.h, h: d.w } : { w: d.w, h: d.h };
}
async function imageBytesToPdf(bytes, mime) {
  const doc = await PDFLib.PDFDocument.create();
  const img = mime === 'image/png' ? await doc.embedPng(bytes) : await doc.embedJpg(bytes);
  const w = 595, h = Math.min(1684, Math.round(595 * img.height / img.width));
  const page = doc.addPage([w, h]);
  page.drawImage(img, { x: 0, y: 0, width: w, height: h });
  return doc.save();
}
async function textToPdf(text, title) {
  const doc = await PDFLib.PDFDocument.create();
  doc.registerFontkit(window.fontkit);
  const font = await doc.embedFont(await B.getFontBytes(), { subset: true });
  const lines = [];
  String(text).split('\n').forEach(para => {
    if (!para) { lines.push(''); return; }
    for (let i = 0; i < para.length; i += 42) lines.push(para.slice(i, i + 42));
  });
  for (let i = 0; i < Math.max(1, lines.length); i += 38) {
    const page = doc.addPage([595, 842]);
    lines.slice(i, i + 38).forEach((line, li) => {
      if (line) page.drawText(line, { x: 56, y: 786 - li * 20, size: 14, font });
    });
  }
  doc.setTitle(title || '剪貼簿文件');
  return doc.save();
}

/* ---------- 連續捲動 ---------- */
let scrollMode = false, scrollScale = 1.1, scrollLayout = null, scrollColumns = 1;
const scrollPool = new Map();
let scrollAnnTimer = null, scrollAnnHash = '';
function exitScroll(opts) {
  const keepScale = scrollScale; // 離開連續保留倍率，不跳回符合寬度放大
  scrollMode = false;
  // 直接結束連續（✕ 按鈕/換文件）才回單頁；setViewMode 指定目標時 keepState 不覆寫
  if (!(opts && opts.keepState) && B.leaveScrollModeState) B.leaveScrollModeState('single');
  const wrap0 = $('#viewer-wrap'); wrap0.scrollLeft = 0; wrap0.scrollTop = 0;
  if (scrollAnnTimer) { clearInterval(scrollAnnTimer); scrollAnnTimer = null; }
  delete window.ScrollView;
  const sv = $('#scroll-view');
  if (sv) sv.remove();
  $('#viewer').hidden = !(B.pages && B.pages.length);
  $('#btn-scroll').classList.remove('active');
  if (B.syncViewModeButtons) B.syncViewModeButtons();
  if (B.pages && B.pages.length) {
    if (B.setScaleValue) B.setScaleValue(keepScale);
    B.goPage(B.current);
    const zl = $('#zoom-label');
    if (zl) zl.textContent = Math.round(keepScale * 100) + '%';
  }
  if (B.syncViewModeButtons) B.syncViewModeButtons();
}
async function renderScrollPage(idx, holder) {
  const pg = B.pages[idx];
  if (!pg) return;
  const size = pageSizeOf(pg);
  const scaleUsed = scrollScale;
  const canvas = holder.querySelector('canvas.page');
  const overlay = holder.querySelector('canvas.ann');
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  canvas.width = Math.round(size.w * scrollScale * dpr);
  canvas.height = Math.round(size.h * scrollScale * dpr);
  canvas.style.width = Math.round(size.w * scrollScale) + 'px';
  canvas.style.height = Math.round(size.h * scrollScale) + 'px';
  overlay.width = canvas.width; overlay.height = canvas.height;
  overlay.style.width = canvas.style.width; overlay.style.height = canvas.style.height;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
  try {
    if (pg.imageDataUrl) {
      const img = new Image();
      await new Promise(r => { img.onload = r; img.src = pg.imageDataUrl; });
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    } else if (!pg.blank) {
      const src = B.sources[pg.src];
      const page = await src.doc.getPage(pg.srcIndex + 1);
      const viewport = page.getViewport({ scale: scaleUsed * dpr, rotation: (page.rotate + (pg.rot || 0)) % 360 });
      await page.render({ canvasContext: ctx, viewport }).promise;
      if (scrollScale !== scaleUsed) { holder.dataset.dirty = '1'; updateScrollVisible(); return; }
    }
  } catch (e) { /* 渲染取消或失敗時留白，捲動回來會重畫 */ }
  // 註解完整繪製（與單頁同一套 drawAnn，含填滿/箭頭形式/圖片/表單）
  if (B.drawAnnsToCanvas) B.drawAnnsToCanvas(overlay, idx, scaleUsed);
  holder.querySelector('.scroll-pnum').textContent =
    '第 ' + (idx + 1) + ' / ' + B.pages.length + ' 頁（可直接編輯：點哪頁改哪頁）';
  holder.classList.toggle('active', idx === B.current);
}
function layoutScroll() {
  const sv = $('#scroll-view');
  const sizes = B.pages.map(pageSizeOf);
  // gap 44 = 頁間距 16 + 頁碼列 28，holder 高度含頁碼列，頁面不重疊
  scrollLayout = Core3.computeScrollLayout(sizes, scrollScale, 44, scrollColumns, B.coverAlone);
  const spacer = sv.querySelector('.scroll-spacer');
  spacer.style.height = scrollLayout.totalHeight + 'px';
  spacer.style.width = (scrollLayout.totalWidth || Math.max(...scrollLayout.widths, 0)) + 'px';
  scrollPool.forEach((holder, idx) => {
    holder.style.top = scrollLayout.offsets[idx] + 'px';
    if (scrollLayout.lefts && scrollLayout.lefts[idx] != null) {
      holder.style.left = scrollLayout.lefts[idx] + 'px'; holder.style.transform = 'none';
    } else { holder.style.left = '50%'; holder.style.transform = 'translateX(-50%)'; }
    holder.style.width = scrollLayout.widths[idx] + 'px';
    holder.style.height = (scrollLayout.heights[idx] + 28) + 'px';
    holder.dataset.dirty = '1';
  });
  updateScrollVisible();
}
function updateScrollVisible() {
  const sv = $('#scroll-view');
  if (!sv || !scrollLayout) return;
  const range = Core3.visibleRange(scrollLayout, sv.scrollTop, sv.clientHeight, scrollColumns === 2 ? 3 : 1);
  if (range.current !== B.current) {
    B.setCurrent(range.current);
    $('#page-input').value = range.current + 1;
    scrollPool.forEach((holder, idx) => holder.classList.toggle('active', idx === range.current));
  }
  const spacer = sv.querySelector('.scroll-spacer');
  for (let i = range.start; i <= range.end; i++) {
    let holder = scrollPool.get(i);
    if (!holder) {
      holder = document.createElement('div');
      holder.className = 'scroll-page';
      holder.dataset.idx = String(i);
      holder.innerHTML = '<canvas class="page"></canvas><canvas class="ann"></canvas><div class="scroll-pnum"></div>';
      holder.addEventListener('click', () => {
        B.setCurrent(i); $('#page-input').value = i + 1;
        scrollPool.forEach((h, idx) => h.classList.toggle('active', idx === i));
      });
      bindScrollPageEdit(holder, i);
      holder.addEventListener('dblclick', () => { B.setCurrent(i); $('#page-input').value = i + 1; });
      spacer.appendChild(holder);
      scrollPool.set(i, holder);
      holder.style.top = scrollLayout.offsets[i] + 'px';
      if (scrollLayout.lefts && scrollLayout.lefts[i] != null) {
        holder.style.left = scrollLayout.lefts[i] + 'px'; holder.style.transform = 'none';
      } else { holder.style.left = '50%'; holder.style.transform = 'translateX(-50%)'; }
      holder.style.width = scrollLayout.widths[i] + 'px';
      holder.style.height = (scrollLayout.heights[i] + 28) + 'px';
      holder.dataset.dirty = '1';
    }
    if (holder.dataset.dirty) {
      delete holder.dataset.dirty;
      renderScrollPage(i, holder);
    }
  }
  // 回收遠離可見範圍的頁面（虛擬化，200+ 頁不爆記憶體）
  scrollPool.forEach((holder, idx) => {
    if (idx < range.start - 3 || idx > range.end + 3) {
      holder.remove();
      scrollPool.delete(idx);
    }
  });
}
/* 連續捲動直接編輯：每頁 overlay 以目前工具操作，註解建立在被點的頁面。
   與雙頁右頁/分割區共用 AppBridge.altCreateAnn/altClickAnn。 */
const SCROLL_DRAG_TOOLS = ['rect', 'ellipse', 'cloud', 'cover', 'redact', 'link', 'callout',
  'highlight', 'underline', 'strikethrough', 'line', 'arrow', 'freehand',
  'fieldText', 'fieldCheck', 'fieldDropdown', 'fieldRadio', 'fieldButton',
  'fieldList', 'fieldSignature', 'crop'];
function refreshScrollAnns(idx, draft) {
  const holder = scrollPool.get(idx);
  if (!holder || !B.drawAnnsToCanvas) return;
  B.drawAnnsToCanvas(holder.querySelector('canvas.ann'), idx, scrollScale, draft);
}
/* 跨頁選字：依視窗座標找指標所在的頁（頁間空隙取最近頁，
   雙頁連續以欄位距離分辨左右頁），換算成該頁 PDF 座標。 */
function scrollPageAtClient(clientX, clientY) {
  let best = null;
  scrollPool.forEach((holder, idx) => {
    const ov = holder.querySelector('canvas.ann');
    if (!ov) return;
    const r = ov.getBoundingClientRect();
    if (!r.width || !r.height) return;
    const dx = clientX < r.left ? r.left - clientX
      : (clientX > r.right ? clientX - r.right : 0);
    const dy = clientY < r.top ? r.top - clientY
      : (clientY > r.bottom ? clientY - r.bottom : 0);
    const score = dx * dx + dy * dy;
    if (!best || score < best.score) best = { idx, score, rect: r };
  });
  if (!best || !B.pages[best.idx]) return null;
  const [px, py] = B.viewToPdfAlt(clientX - best.rect.left,
    clientY - best.rect.top, B.pages[best.idx], scrollScale);
  return { idx: best.idx, px, py };
}
function bindScrollPageEdit(holder, idx) {
  const ov = holder.querySelector('canvas.ann');
  if (!ov || ov.dataset.bound) return;
  ov.dataset.bound = '1';
  let drag = null;
  const pos = (e) => {
    const r = ov.getBoundingClientRect();
    const vx = e.clientX - r.left, vy = e.clientY - r.top;
    const [px, py] = B.viewToPdfAlt(vx, vy, B.pages[idx], scrollScale);
    return { px, py };
  };
  const rectFrom = (p0, p1) => ({
    x: Math.min(p0[0], p1[0]), y: Math.min(p0[1], p1[1]),
    w: Math.abs(p1[0] - p0[0]), h: Math.abs(p1[1] - p0[1]) });
  /* 跨頁選字拖曳：move/up 掛 document，不靠 pointer capture
     （指標移到另一頁 canvas 後，起始 canvas 收不到事件，舊版選取就停在起始頁）。
     指標靠捲動區上下緣時自動捲動，下一頁還沒露出也能拖過去。 */
  let textSelDoc = null;
  const stopTextSelDoc = () => {
    if (!textSelDoc) return;
    document.removeEventListener('pointermove', textSelDoc.move);
    document.removeEventListener('pointerup', textSelDoc.up);
    document.removeEventListener('pointercancel', textSelDoc.up);
    if (textSelDoc.timer) clearInterval(textSelDoc.timer);
    textSelDoc = null;
  };
  const updateTextSel = async (d, clientX, clientY) => {
    d.lastClient = [clientX, clientY];
    if (!d.ready || !d.anchor) return;
    const seq = ++d.seq; // 非同步跨頁組裝只認最新位置，舊結果不覆寫
    const target = scrollPageAtClient(clientX, clientY) ||
      { idx, px: d.last[0], py: d.last[1] };
    if (target.idx === idx) {
      d.last = [target.px, target.py];
      const caret = B.caretFromPoint(d.lines, target.px, target.py);
      if (caret) B.setTextSelection(
        B.selectionFromCarets(d.lines, d.anchor, caret, idx), true);
      return;
    }
    const endLines = await B.getTextLines(B.pages[target.idx]).catch(() => []);
    if (seq !== d.seq) return;
    const endCaret = B.caretFromPoint(endLines, target.px, target.py);
    if (!endCaret) return;
    const sel = await B.selectionAcrossPages(idx, d.anchor, target.idx, endCaret);
    if (seq !== d.seq) return;
    B.setTextSelection(sel, true);
  };
  const textSelStatus = () => {
    const sel = B.selection;
    B.status(sel && sel.text
      ? '已選取 ' + sel.text.length + ' 字' +
        (sel.pages && sel.pages.length > 1 ? '（跨 ' + sel.pages.length + ' 頁）' : '') +
        '，Ctrl+C 複製'
      : '選取文字：拖曳經過文字即可選取');
  };
  const startTextSelDoc = (d) => {
    stopTextSelDoc();
    const doc = { timer: null, dir: 0 };
    doc.move = (ev) => {
      if (drag !== d) return;
      updateTextSel(d, ev.clientX, ev.clientY);
      const sv = $('#scroll-view');
      if (!sv) return;
      const r = sv.getBoundingClientRect();
      doc.dir = ev.clientY < r.top + 48 ? -1 : (ev.clientY > r.bottom - 48 ? 1 : 0);
      if (!doc.dir) {
        if (doc.timer) { clearInterval(doc.timer); doc.timer = null; }
        return;
      }
      if (doc.timer) return;
      doc.timer = setInterval(() => {
        if (drag !== d || !doc.dir) return;
        sv.scrollTop += doc.dir * 16;
        updateScrollVisible();
        if (d.lastClient) updateTextSel(d, d.lastClient[0], d.lastClient[1]);
      }, 40);
    };
    doc.up = async (ev) => {
      if (drag !== d) return;
      drag = null;
      stopTextSelDoc();
      d.finished = true;
      await updateTextSel(d, ev.clientX, ev.clientY);
      if (d.ready) textSelStatus();
    };
    textSelDoc = doc;
    document.addEventListener('pointermove', doc.move);
    document.addEventListener('pointerup', doc.up);
    document.addEventListener('pointercancel', doc.up);
  };
  ov.addEventListener('pointerdown', async (e) => {
    if (e.button !== 0 || !scrollMode) return;
    const tool = B.tool;
    if (tool === 'hand') {
      // 手形：拖曳平移連續捲動區（舊版直接 return，拖了沒反應=空包）
      const sv = $('#scroll-view');
      drag = { kind: 'pan', startX: e.clientX, startY: e.clientY,
        scrollLeft: sv ? sv.scrollLeft : 0, scrollTop: sv ? sv.scrollTop : 0 };
      try { ov.setPointerCapture(e.pointerId); } catch (err) { /* 合成事件無 active pointer */ }
      return;
    }
    e.preventDefault(); e.stopPropagation();
    try { ov.setPointerCapture(e.pointerId); } catch (err) { /* 合成事件無 active pointer */ }
    B.setCurrent(idx);
    $('#page-input').value = idx + 1;
    scrollPool.forEach((h, i) => h.classList.toggle('active', i === idx));
    const { px, py } = pos(e);
    if (tool === 'zoomtool') {
      scrollScale = Math.max(0.3, Math.min(3, scrollScale * (e.altKey ? 1 / 1.4 : 1.4)));
      layoutScroll();
      return;
    }
    if (tool === 'editobjects' || tool === 'editimage') {
      let down = true;
      const onUp = () => { down = false; document.removeEventListener('pointerup', onUp); };
      document.addEventListener('pointerup', onUp);
      const res = window.UxLayer && window.UxLayer.editObjectAtPage
        ? await window.UxLayer.editObjectAtPage(idx, px, py,
            { openEditor: tool === 'editimage', onCommit: () => refreshScrollAnns(idx) })
        : null;
      refreshScrollAnns(idx);
      B.updateProps();
      if (res && res.ann && tool === 'editobjects' && down) {
        if (!res.created) B.pushHistory();
        drag = { kind: 'move', ann: res.ann, last: [px, py], moved: false,
          ownsHistory: !res.created };
      }
      return;
    }
    if (B.pendingPlace ||
        ['text', 'typewriter', 'note', 'stamp', 'placeholder', 'edittext'].includes(tool)) {
      await B.altClickAnn(idx, px, py, { holder, scaleVal: scrollScale,
        clientX: e.clientX, clientY: e.clientY,
        onCommit: () => refreshScrollAnns(idx) }); // #71 原地編輯
      refreshScrollAnns(idx);
      return;
    }
    if (tool === 'textsel' || tool === 'select') {
      // 與主頁一致：選擇工具點到註解=選註解，沒點到=拖曳選文字。
      // 舊版連續（單/雙）select 只選註解，wang 實機選不到字。
      if (tool === 'select') {
        const hit = B.hitTestPage(idx, px, py);
        B.selectedId = hit ? hit.id : null;
        if (B.multiSel) B.multiSel.clear();
        if (hit) {
          B.pushHistory();
          drag = { kind: 'move', ann: hit, last: [px, py], moved: false, ownsHistory: true };
          refreshScrollAnns(idx);
          B.updateProps();
          B.status('已選取第 ' + (idx + 1) + ' 頁註解，可拖曳移動、右側改屬性');
          return;
        }
        refreshScrollAnns(idx);
        B.updateProps();
      }
      // 先同步建立 drag，文字載入期間的 move/up 不遺失（快速拖曳競態）
      drag = { kind: 'textsel', lines: null, anchor: null,
        start: [px, py], last: [px, py], lastClient: [e.clientX, e.clientY],
        seq: 0, ready: false, finished: false };
      const d = drag;
      startTextSelDoc(d); // 跨頁拖曳在 document 追蹤，見上方說明
      B.status('選取文字：拖曳選取第 ' + (idx + 1) + ' 頁文字，可跨頁，放開後 Ctrl+C 複製');
      const lines = await B.getTextLines(B.pages[idx]).catch(() => []);
      d.lines = lines;
      d.anchor = B.caretFromPoint(lines, d.start[0], d.start[1]);
      d.ready = true;
      if (d.anchor && d.lastClient)
        await updateTextSel(d, d.lastClient[0], d.lastClient[1]);
      if (d.finished) textSelStatus();
      return;
    }
    if (tool === 'editannot') {
      const hit = B.hitTestPage(idx, px, py);
      B.selectedId = hit ? hit.id : null;
      if (B.multiSel) B.multiSel.clear();
      if (hit) { B.pushHistory(); drag = { kind: 'move', ann: hit, last: [px, py], moved: false, ownsHistory: true }; }
      refreshScrollAnns(idx);
      B.updateProps();
      B.status(hit ? '已選取第 ' + (idx + 1) + ' 頁註解，可拖曳移動、右側改屬性'
        : '選擇物件：此處沒有註解/物件，點註解可選取拖曳');
      return;
    }
    if (tool === 'callout') {
      const hit = B.hitCalloutBox && B.hitCalloutBox(idx, px, py);
      if (hit) { // #91 點既有標註原地編輯，不新增
        B.selectedId = hit.id;
        if (B.multiSel) B.multiSel.clear();
        refreshScrollAnns(idx); B.updateProps();
        B.inlineEditAnn(idx, hit, { holder, scaleVal: scrollScale,
          clientX: e.clientX, clientY: e.clientY,
          onCommit: () => refreshScrollAnns(idx) });
        return;
      }
      B.status('標註（' + (B.calloutStyleName || '紅色') + '）：先點了目標位置，現在拖曳畫出文字框');
    }
    if (SCROLL_DRAG_TOOLS.includes(tool)) {
      drag = { kind: 'draw', tool, start: [px, py], points: [[px, py]] };
    }
  });
  ov.addEventListener('pointermove', (e) => {
    if (!drag) return;
    if (drag.kind === 'pan') {
      const sv = $('#scroll-view');
      if (sv) {
        sv.scrollLeft = drag.scrollLeft - (e.clientX - drag.startX);
        sv.scrollTop = drag.scrollTop - (e.clientY - drag.startY);
      }
      return;
    }
    if (drag.kind === 'textsel') return; // document 層級處理（跨頁）
    const { px, py } = pos(e);
    if (drag.kind === 'move') {
      const dx = px - drag.last[0], dy = py - drag.last[1];
      if (dx || dy) {
        B.translateAnn(drag.ann, dx, dy);
        drag.last = [px, py]; drag.moved = true;
        refreshScrollAnns(idx);
      }
      return;
    }
    drag.points.push([px, py]);
    const o = B.opts();
    const r = rectFrom(drag.start, [px, py]);
    let draft;
    if (drag.tool === 'line' || drag.tool === 'arrow')
      draft = { type: drag.tool, points: [drag.start, [px, py]], color: o.color,
        lineWidth: o.lineWidth, opacity: o.opacity, arrowStyle: o.arrowStyle,
        fill: o.fill, fillOpacity: o.fillOpacity };
    else if (drag.tool === 'freehand')
      draft = { type: 'freehand', points: drag.points, color: o.color,
        lineWidth: o.lineWidth, opacity: o.opacity };
    else if (drag.tool === 'callout') {
      const cst = window.CalloutCore
        ? window.CalloutCore.styleByName(B.calloutStyleName || '紅色') : { color: o.color };
      draft = { type: 'callout', points: [drag.start], ...r, text: '標註文字',
        color: cst.color, fill: cst.fill, cloud: cst.cloud, dashed: cst.dashed, shape: cst.shape, borderStyle: cst.borderStyle, lineWidthMul: cst.lineWidthMul, textColor: cst.textColor,
        styleName: cst.name, lineWidth: o.lineWidth, size: 12,
        arrowStyle: o.arrowStyle, arrowSize: o.arrowSize,
        leaderStyle: o.leaderStyle, leaderShape: o.leaderShape };
    }
    else if (drag.tool.startsWith('field'))
      draft = { type: 'formfield', fieldType: 'text', name: '欄位', ...r };
    else
      draft = { type: drag.tool, ...r, rects: [r],
        color: drag.tool === 'highlight' ? '#ffee58' : o.color,
        lineWidth: o.lineWidth, opacity: o.opacity, fill: o.fill, fillOpacity: o.fillOpacity };
    refreshScrollAnns(idx, draft);
  });
  ov.addEventListener('pointerup', async (e) => {
    if (!drag || drag.kind === 'textsel') return; // textsel 由 document 處理（跨頁）
    const d = drag; drag = null;
    const { px, py } = pos(e);
    if (d.kind === 'move') {
      if (!d.moved && d.ownsHistory && B.undoStack) B.undoStack.pop();
      refreshScrollAnns(idx);
      B.updateProps();
      return;
    }
    if (d.kind === 'pan') return;
    const r = rectFrom(d.start, [px, py]);
    if (d.tool === 'crop') {
      B.pushHistory();
      B.pages[idx].crop = { x: r.x, y: r.y, w: r.w, h: r.h };
      B.status('已設定第 ' + (idx + 1) + ' 頁裁切框，另存時生效');
    } else if (d.tool === 'line' || d.tool === 'arrow') {
      await B.altCreateAnn(idx, d.tool, { points: [d.start, [px, py]] });
    } else if (d.tool === 'freehand') {
      await B.altCreateAnn(idx, 'freehand', { points: d.points });
    } else if (d.tool === 'callout') {
      if (r.w < 30 || r.h < 20) B.status('註解框太小，請拖大一點');
      else await B.altCreateAnn(idx, 'callout', { target: d.start, rect: r,
        ctx: { holder, scaleVal: scrollScale, onCommit: () => refreshScrollAnns(idx) } });
    } else if (r.w >= 4 && r.h >= 4) {
      await B.altCreateAnn(idx, d.tool, { rect: r, ctx: { holder, scaleVal: scrollScale, onCommit: () => refreshScrollAnns(idx) } });
    }
    refreshScrollAnns(idx);
  });
}
function enterScroll(columns) {
  scrollColumns = columns === 2 ? 2 : 1;
  if (!B.needDoc()) return;
  if (document.querySelector('#scroll-view')) {
    scrollMode = true;
    if (B.enterScrollModeState) B.enterScrollModeState(scrollColumns);
    layoutScroll();
    const sv0 = $('#scroll-view');
    if (sv0 && scrollLayout) sv0.scrollTop = Math.max(0, scrollLayout.offsets[B.current] - 50);
    if (B.syncViewModeButtons) B.syncViewModeButtons();
    return; // 已在連續：停在連續，不 toggle
  }
  const prevScale = B.scale; // 雙頁/分割切連續保留倍率，不放大到符合寬度（206%）
  // #82 真因修正：連續狀態記為 scroll（舊版記 single，任何以 viewMode 為準的
  // 非同步路徑/按鈕同步都會以為在單頁）。先寫狀態，再掛 DOM。
  if (B.enterScrollModeState) B.enterScrollModeState(scrollColumns);
  else if (B.setViewMode) B.setViewMode(scrollColumns === 2 ? 'two-scroll' : 'scroll');
  scrollMode = true;
  scrollPool.clear();
  const wrap = $('#viewer-wrap');
  wrap.scrollLeft = 0; wrap.scrollTop = 0; // 殘留捲動會讓 absolute scroll-view 偏移露出底層
  $('#viewer').hidden = true;
  $('#btn-scroll').classList.add('active');
  if (B.syncViewModeButtons) B.syncViewModeButtons();
  const sv = document.createElement('div');
  sv.id = 'scroll-view';
  sv.innerHTML = '<div class="scroll-bar"><button id="scroll-exit">✕ 結束連續捲動</button>' +
    '<button id="scroll-zoom-out">－</button><span id="scroll-zoom-label"></span>' +
    '<button id="scroll-zoom-in">＋</button><span class="hint">捲動閱讀，可直接用目前工具編輯任一頁（文字/註解/形狀/圖片/表單）</span></div>' +
    '<div class="scroll-spacer"></div>';
  $('#viewer-wrap').appendChild(sv);
  // 與單頁同一 scale 來源：以實際工作區寬度符合寬度，所有頁同縮放
  const curSize = pageSizeOf(B.pages[B.current]);
  const fitScale = Math.max(0.3, Math.min(3, (sv.clientWidth - 44 - (scrollColumns - 1) * 18) / (curSize.w * scrollColumns)));
  scrollScale = Math.max(0.3, Math.min(3, Math.min(prevScale || fitScale, fitScale)));
  if (B.setFitMode) B.setFitMode(
    Math.abs(scrollScale - fitScale) / fitScale < 0.02 ? 'width' : null);
  const zl0 = $('#zoom-label');
  if (zl0) zl0.textContent = Math.round(scrollScale * 100) + '%';
  const setLabel = () => { $('#scroll-zoom-label').textContent = Math.round(scrollScale * 100) + '%'; };
  setLabel();
  $('#scroll-exit').addEventListener('click', exitScroll);
  // 連續捲動縮放以滑鼠/畫面中心為錨點，內容不跳走（v3.1）
  const scrollZoom = (factor, clientY) => {
    if (B.setFitMode) B.setFitMode(null); // 手動縮放離開符合模式
    const rect = sv.getBoundingClientRect();
    const mouseOff = clientY != null ? clientY - rect.top : sv.clientHeight / 2;
    const contentY = sv.scrollTop + mouseOff;
    const old = scrollScale;
    scrollScale = Math.max(0.3, Math.min(3, scrollScale * factor));
    setLabel();
    const zl = $('#zoom-label');
    if (zl) zl.textContent = Math.round(scrollScale * 100) + '%';
    layoutScroll();
    sv.scrollTop = contentY * (scrollScale / old) - mouseOff;
    updateScrollVisible();
  };
  window.ScrollView = {
    exit: exitScroll,
    getScale: () => scrollScale,
    setScale: (v) => {
      const old = scrollScale;
      const top = sv.scrollTop, left = sv.scrollLeft;
      scrollScale = Math.max(0.3, Math.min(3, v));
      setLabel();
      layoutScroll();
      // #74 refit 改倍率時保留閱讀位置（依倍率比例換算），頁面不亂跳
      if (old && scrollScale !== old) {
        sv.scrollTop = top * (scrollScale / old);
        sv.scrollLeft = left * (scrollScale / old);
      }
      updateScrollVisible();
    },
    zoomBy: (f) => scrollZoom(f),
    goPage: (i) => { // 連續模式跳頁：捲到該頁 offset（縮圖/書籤/頁碼共用）
      if (!scrollLayout) return;
      const idx = Math.max(0, Math.min(B.pages.length - 1, i));
      sv.scrollTop = Math.max(0, scrollLayout.offsets[idx] - 50);
      sv.scrollLeft = 0;
      B.setCurrent(idx);
      $('#page-input').value = idx + 1;
      updateScrollVisible();
    },
    refreshAnns: () => { scrollPool.forEach((holder, idx) => refreshScrollAnns(idx)); },
    getColumns: () => scrollColumns,
    setColumns: (c) => enterScroll(c)
  };
  $('#scroll-zoom-in').addEventListener('click', () => scrollZoom(1.2));
  $('#scroll-zoom-out').addEventListener('click', () => scrollZoom(1 / 1.2));
  sv.addEventListener('wheel', e => {
    if (!(e.ctrlKey || e.metaKey)) return;
    e.preventDefault();
    const dy = e.deltaMode === 1 ? e.deltaY * 33 : e.deltaY;
    scrollZoom(Math.max(0.5, Math.min(2, Math.exp(-dy * 0.0011))), e.clientY);
  }, { passive: false });
  let ticking = false;
  sv.addEventListener('scroll', () => {
    if (ticking) return;
    ticking = true;
    requestAnimationFrame(() => { ticking = false; updateScrollVisible(); });
  });
  layoutScroll();
  sv.scrollLeft = 0;
  sv.scrollTop = Math.max(0, scrollLayout.offsets[B.current] - 50);
  updateScrollVisible();
  /* 屬性面板/刪除等外部修改後，同步重繪可見頁註解 */
  scrollAnnHash = '';
  scrollAnnTimer = setInterval(() => {
    if (!scrollMode) return;
    const hash = B.pages.map(pg => (pg.anns || []).length + ':' +
      (pg.anns || []).map(a => a.id + ',' + (a.x || 0) + ',' + (a.y || 0) + ',' +
        (a.color || '') + ',' + (a.fill || '') + ',' + (a.arrowStyle || '') + ',' + (a.arrowSize || '') + ',' + (a.leaderStyle || '') + ',' + (a.lineWidth || '') + ',' + (a.text || '')).join(';')).join('|');
    if (hash !== scrollAnnHash) {
      scrollAnnHash = hash;
      scrollPool.forEach((holder, idx) => refreshScrollAnns(idx));
    }
  }, 600);
  if (B.syncViewModeButtons) B.syncViewModeButtons();
  B.status('連續捲動模式：共 ' + B.pages.length + ' 頁，可直接編輯任一頁');
}

/* ---------- v3 動作 ---------- */
const v3actions = {
  v3Scroll: async () => { enterScroll(); }, // 明確進入連續，不 toggle（舊入口與 scrollPage 統一）

  v3Layout: async () => {
    const presetOpts = Object.keys(Core3.LAYOUT_PRESETS).map(k =>
      '<option value="' + k + '"' + (prefVal('layout') === k ? ' selected' : '') + '>' +
      Core3.LAYOUT_PRESETS[k].name + '</option>').join('');
    const tabChecks = Array.from(document.querySelectorAll('.tab:not(.ctx)')).map(t =>
      '<label><input type="checkbox" class="layout-tab" value="' + t.dataset.tab + '"' +
      ((v3store.hiddenTabs || []).includes(t.dataset.tab) ? '' : ' checked') + '> ' + t.textContent + '</label>').join(' ');
    const ok = await B.showModal('版面配置 / 自訂工具列',
      '<div class="row"><label>版面預設</label><select id="layout-preset">' + presetOpts + '</select></div>' +
      '<p class="hint">顯示的分頁（取消勾選即隱藏）：</p><div class="row wrap">' + tabChecks + '</div>');
    if (!ok) return;
    v3store.hiddenTabs = Array.from(document.querySelectorAll('.layout-tab'))
      .filter(c => !c.checked).map(c => c.value);
    lastAppliedLayout = $('#layout-preset').value;
    applyLayout(lastAppliedLayout, v3store.hiddenTabs);
    await syncPref('layout', lastAppliedLayout); // 同步 prefs.layout，偏好設定看得到
    B.status('版面已套用並保存');
  },

  v3PanZoom: async () => {
    if (!B.needDoc()) return;
    let panel = $('#panzoom');
    if (panel) { if (panel._pzCleanup) panel._pzCleanup(); panel.remove(); return; }
    panel = document.createElement('div');
    panel.id = 'panzoom';
    panel.innerHTML = '<div class="pz-head"><span id="pz-title">平移縮放</span> ' +
      '<button id="pz-close">✕</button></div>' +
      '<canvas id="pz-canvas" width="220" height="300"></canvas>' +
      '<div class="row"><button id="pz-out">－</button><button id="pz-in">＋</button>' +
      '<span class="hint">點縮圖跳到該位置並放大</span></div>';
    document.body.appendChild(panel);
    const canvas = $('#pz-canvas');
    /* #144：舊版只在開啟時渲染一次，換頁/翻譯取代後預覽停在舊頁。
       改為 pdf-nav 立即重繪＋定時比對內容簽章（註解/翻譯/切文件），
       預覽合成註解，與主畫面看到的一致；token 防快速換頁競態。 */
    let renderToken = 0, lastSig = '';
    const signature = () => {
      const pg = B.pages[B.current];
      if (!pg) return 'none';
      return [B.activeDocId, B.current, B.pages.length, pg.src, pg.srcIndex,
        pg.rot || 0, pg.blank ? 1 : 0, pg.imageDataUrl ? pg.imageDataUrl.length : 0,
        (pg.anns || []).map(a => [a.id, a.type, a.x, a.y, a.yTop, a.w, a.h,
          a.color, a.bg, a.text].join(',')).join(';')].join('|');
    };
    const renderPreview = async () => {
      const token = ++renderToken;
      const pg = B.pages[B.current];
      const title = $('#pz-title');
      if (!pg) {
        if (title) title.textContent = '平移縮放（無文件）';
        const ctx0 = canvas.getContext('2d');
        ctx0.fillStyle = '#fff'; ctx0.fillRect(0, 0, canvas.width, canvas.height);
        return;
      }
      if (title) title.textContent = '平移縮放（第 ' + (B.current + 1) + ' 頁）';
      const size = pageSizeOf(pg);
      const renderScale = 220 / size.w;
      canvas.width = 220;
      canvas.height = Math.max(1, Math.round(220 * size.h / size.w));
      try {
        const { canvas: pageCanvas } = await B.renderPageToCanvas(pg, renderScale);
        if (token !== renderToken || !document.body.contains(panel)) return;
        const annCanvas = document.createElement('canvas');
        annCanvas.width = pageCanvas.width; annCanvas.height = pageCanvas.height;
        /* style 尺寸＝像素尺寸使 drawAnnsToCanvas 的 dpr=1，
           座標已含 renderScale，不可再除一次（會雙重縮小） */
        annCanvas.style.width = pageCanvas.width + 'px';
        annCanvas.style.height = pageCanvas.height + 'px';
        const keepSel = B.selectedId; B.selectedId = null; /* 預覽不畫選取框 */
        try { B.drawAnnsToCanvas(annCanvas, B.current, renderScale); }
        finally { B.selectedId = keepSel; }
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(pageCanvas, 0, 0, canvas.width, canvas.height);
        ctx.drawImage(annCanvas, 0, 0, canvas.width, canvas.height);
      } catch (e) { /* 渲染失敗保留舊預覽，下次換頁再試 */ }
    };
    const onNav = () => { lastSig = signature(); renderPreview(); };
    const timer = setInterval(() => {
      if (!document.body.contains(panel)) { clearInterval(timer); return; }
      const sig = signature();
      if (sig !== lastSig) { lastSig = sig; renderPreview(); }
    }, 600);
    panel._pzCleanup = () => {
      renderToken++;
      clearInterval(timer);
      window.removeEventListener('pdf-nav', onNav);
    };
    window.addEventListener('pdf-nav', onNav);
    $('#pz-close').addEventListener('click', () => {
      if (panel._pzCleanup) panel._pzCleanup();
      panel.remove();
    });
    $('#pz-in').addEventListener('click', () => B.setScale(B.scale * 1.3));
    $('#pz-out').addEventListener('click', () => B.setScale(B.scale / 1.3));
    lastSig = signature();
    await renderPreview();
    canvas.addEventListener('click', (e) => {
      const r = canvas.getBoundingClientRect();
      const fx = (e.clientX - r.left) / r.width, fy = (e.clientY - r.top) / r.height;
      B.setScale(Math.max(B.scale, 2));
      const wrap = $('#viewer-wrap');
      setTimeout(() => {
        wrap.scrollLeft = fx * wrap.scrollWidth - wrap.clientWidth / 2;
        wrap.scrollTop = fy * wrap.scrollHeight - wrap.clientHeight / 2;
      }, 350);
      B.status('已跳到頁面 ' + Math.round(fx * 100) + '%, ' + Math.round(fy * 100) + '% 位置');
    });
  },

  v3Present: async () => {
    if (!B.needDoc()) return;
    const wrap = $('#viewer-wrap');
    try { await wrap.requestFullscreen(); } catch (e) { /* ignore */ }
    const laser = document.createElement('div');
    laser.id = 'laser-dot';
    const timer = document.createElement('div');
    timer.id = 'present-timer';
    document.body.appendChild(laser);
    document.body.appendChild(timer);
    const start = Date.now();
    const tick = setInterval(() => {
      const s = Math.floor((Date.now() - start) / 1000);
      timer.textContent = '簡報時間 ' + String(Math.floor(s / 60)).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0') +
        '　第 ' + (B.current + 1) + ' / ' + B.pages.length + ' 頁（Esc 結束，←→ 翻頁）';
    }, 500);
    const move = (e) => { laser.style.left = e.clientX + 'px'; laser.style.top = e.clientY + 'px'; };
    const keys = (e) => {
      if (e.key === 'ArrowRight' || e.key === ' ') B.goPage(B.current + 1);
      if (e.key === 'ArrowLeft') B.goPage(B.current - 1);
    };
    const cleanup = () => {
      clearInterval(tick);
      laser.remove(); timer.remove();
      document.removeEventListener('mousemove', move);
      document.removeEventListener('keydown', keys);
      document.removeEventListener('fullscreenchange', onFs);
    };
    const onFs = () => { if (!document.fullscreenElement) cleanup(); };
    document.addEventListener('mousemove', move);
    document.addEventListener('keydown', keys);
    document.addEventListener('fullscreenchange', onFs);
    B.status('簡報模式：紅點為雷射筆，Esc 結束');
  },

  v3Office: async () => {
    const files = await window.api.openFiles({ title: '選擇 Office 文件', multi: false,
      filters: [{ name: 'Office 文件', extensions: ['docx', 'xlsx', 'csv', 'pptx', 'md', 'txt'] }] });
    if (!files.length) return;
    B.status('轉換中：' + files[0].name);
    const r = await window.api.officeToPdf(files[0].name, files[0].bytes);
    await B.openDocument(r.title + '.pdf', r.bytes, null, true);
    B.status('已從 ' + files[0].name + ' 建立 PDF');
  },

  v3Clipboard: async () => {
    const clip = await window.api.clipboardRead();
    const kind = Core3.classifyClipboard(clip);
    if (kind.kind === 'empty') {
      await B.showModal('從剪貼簿建立', '<p>剪貼簿目前是空的（或讀不到內容）。</p>' +
        '<p class="hint">請先在其他程式複製圖片或文字（Ctrl+C），再回來按「從剪貼簿建立」，會自動建立新 PDF。</p>');
      B.status('剪貼簿是空的，請先複製圖片或文字');
      return;
    }
    if (kind.kind === 'image') {
      const b64 = clip.imageDataUrl.split(',')[1];
      const bytes = Uint8Array.from(atob(b64), c => c.charCodeAt(0));
      const pdf = await imageBytesToPdf(bytes, 'image/png');
      await B.openDocument('剪貼簿圖片.pdf', pdf, null, true);
    } else {
      const pdf = await textToPdf(clip.text, '剪貼簿文字');
      await B.openDocument('剪貼簿文字.pdf', pdf, null, true);
    }
    B.status('已從' + kind.label + '建立 PDF');
  },

  v3Markdown: async () => {
    const ok = await B.showModal('Markdown 轉 PDF',
      '<textarea id="md-text" rows="12" placeholder="# 標題&#10;&#10;**粗體**、清單、表格都支援"></textarea>');
    if (!ok) return;
    const text = $('#md-text').value;
    if (!text.trim()) { B.status('沒有輸入內容'); return; }
    const r = await window.api.officeToPdf('文件.md', new TextEncoder().encode(text));
    await B.openDocument(r.title + '.pdf', r.bytes, null, true);
    B.status('Markdown 已轉成 PDF');
  },

  v3Scanner: async () => {
    let scanners = [];
    try { scanners = await window.api.scannerList(); }
    catch (err) { await B.showModal('掃描器', '<p>' + esc(err.message) + '</p>'); return; }
    if (!scanners.length) {
      await B.showModal('掃描器', '<p>找不到掃描器。請確認掃描器已開機並連接（Windows WIA 驅動）。</p>');
      return;
    }
    const opts = scanners.map(s => '<option value="' + esc(s.id) + '">' + esc(s.name) + '</option>').join('');
    const ok = await B.showModal('從掃描器建立',
      '<div class="row"><label>掃描器</label><select id="scan-device">' + opts + '</select></div>' +
      '<div class="row"><label>解析度</label><select id="scan-dpi"><option>150</option>' +
      '<option selected>300</option><option>600</option></select> dpi</div>', '開始掃描');
    if (!ok) return;
    B.status('掃描中…');
    try {
      const r = await window.api.scannerScan({ deviceId: $('#scan-device').value,
        dpi: parseInt($('#scan-dpi').value, 10) });
      const pdf = await imageBytesToPdf(r.bytes, /\.png$/i.test(r.name) ? 'image/png' : 'image/jpeg');
      await B.openDocument('掃描文件.pdf', pdf, null, true);
      B.status('掃描完成，可用「轉換 → OCR」辨識文字');
    } catch (err) { await B.showModal('掃描失敗', '<p>' + esc(err.message) + '</p>'); }
  },

  v3Update: async () => {
    const ok = await B.showModal('檢查更新',
      '<p class="hint">本程式不自動連網。輸入更新資訊 JSON 網址（格式 {"version":"3.1.0","downloadUrl":"..."}），按確定才會連線檢查。</p>' +
      '<div class="row"><label>更新網址</label><input id="update-url" type="text" value="' +
      esc(prefVal('updateUrl') || '') + '" placeholder="https://example.com/update.json"></div>', '檢查');
    if (!ok) return;
    const url = $('#update-url').value.trim();
    if (!url) { B.status('請輸入更新網址'); return; }
    await syncPref('updateUrl', url); // 同步 prefs.updateUrl，自動檢查用同一網址
    try {
      const info = await window.api.checkUpdate(url);
      const result = Core3.evaluateUpdate('3.0.0', info);
      const go = await B.showModal('檢查更新結果',
        '<p>' + esc(result.message) + '</p>' +
        (result.notes ? '<p class="hint">' + esc(result.notes) + '</p>' : ''),
        result.hasUpdate && result.downloadUrl ? '前往下載' : '確定');
      if (go && result.hasUpdate && result.downloadUrl) window.api.openExternal(result.downloadUrl);
    } catch (err) {
      await B.showModal('檢查更新失敗', '<p>' + esc(err.message) + '</p>');
    }
  },

  v3Toc: async () => {
    if (!B.needDoc()) return;
    const bookmarks = B.extras.bookmarks || [];
    if (!bookmarks.length) { B.status('這份文件沒有書籤，請先在「組織」新增書籤'); return; }
    const bytes = await outputBytes();
    const r = await Core3.addTocPages({ PDFLib, fontkit: window.fontkit,
      fontBytes: await B.getFontBytes(), bytes, bookmarks, title: '目錄' });
    await saveBytes(r.bytes, '-含目錄');
    B.status('目錄頁已建立（' + r.tocPages + ' 頁、' + r.entries + ' 個章節，點章節可跳頁）');
  },

  v3Labels: async () => {
    if (!B.needDoc()) return;
    const ok = await B.showModal('頁面標籤',
      '<p class="hint">例如前 4 頁用羅馬數字 i、ii…，之後用 A-1、A-2…</p>' +
      '<div class="row"><label>第一段</label>從第 <input id="lb1-from" type="number" value="1" style="width:56px"> 頁起' +
      ' <select id="lb1-style"><option value="r">羅馬小寫 i</option><option value="R">羅馬大寫 I</option>' +
      '<option value="D">數字 1</option><option value="a">字母 a</option><option value="A">字母 A</option></select>' +
      ' 前綴 <input id="lb1-prefix" type="text" style="width:70px"></div>' +
      '<div class="row"><label>第二段</label>從第 <input id="lb2-from" type="number" value="5" style="width:56px"> 頁起' +
      ' <select id="lb2-style"><option value="D">數字 1</option><option value="r">羅馬小寫 i</option>' +
      '<option value="A">字母 A</option></select>' +
      ' 前綴 <input id="lb2-prefix" type="text" style="width:70px"></div>' +
      '<div class="row"><label>跳到標籤</label><input id="lb-goto" type="text" placeholder="輸入標籤如 A-3 直接跳頁（不套用設定）"></div>');
    if (!ok) return;
    const rules = [
      { startPage: Math.max(0, parseInt($('#lb1-from').value, 10) - 1), style: $('#lb1-style').value, prefix: $('#lb1-prefix').value, startAt: 1 },
      { startPage: Math.max(0, parseInt($('#lb2-from').value, 10) - 1), style: $('#lb2-style').value, prefix: $('#lb2-prefix').value, startAt: 1 }
    ];
    const goto = $('#lb-goto').value.trim();
    if (goto) {
      const idx = Core3.findPageByLabel(rules, B.pages.length, goto);
      if (idx >= 0) { B.goPage(idx); B.status('已跳到標籤 ' + goto + '（第 ' + (idx + 1) + ' 頁）'); }
      else B.status('找不到標籤：' + goto);
      return;
    }
    const bytes = await Core3.setPageLabels({ PDFLib, bytes: await outputBytes(), rules });
    await saveBytes(bytes, '-頁面標籤');
    B.status('頁面標籤已寫入：' + Core3.labelsForRules(rules, Math.min(6, B.pages.length)).join('、') + '…');
  },

  v3Overlay: async () => {
    if (!B.needDoc()) return;
    const files = await window.api.openPdf(false);
    if (!files.length) return;
    const ok = await B.showModal('重疊頁面',
      '<p class="hint">把「' + esc(files[0].name) + '」的頁面疊到本文件上（逐頁對應）。</p>' +
      '<div class="row"><label>套用範圍</label><input id="ov-range" type="text" value="1-' + B.pages.length + '"></div>' +
      '<div class="row"><label>不透明度</label><input id="ov-opacity" type="range" min="5" max="100" value="40"></div>' +
      '<div class="row"><label><input id="ov-fit" type="checkbox" checked> 符合頁面大小</label></div>');
    if (!ok) return;
    const m = $('#ov-range').value.match(/(\d+)\s*[-~]\s*(\d+)/);
    const range = m ? [parseInt(m[1], 10), parseInt(m[2], 10)] : [1, B.pages.length];
    const r = await Core3.overlayPdf({ PDFLib, bytes: await outputBytes(),
      overlayBytes: files[0].bytes, range,
      opacity: parseInt($('#ov-opacity').value, 10) / 100, fit: $('#ov-fit').checked });
    await saveBytes(r.bytes, '-重疊');
    B.status('重疊完成，套用 ' + r.applied + ' 頁');
  }
};

Object.assign(v3actions, {
  v3Threads: async () => {
    if (!B.needDoc()) return;
    const bytes = await outputBytes();
    const threads = await Core3.parseCommentThreads({ PDFLib, bytes });
    const list = threads.length ? threads.map(t =>
      '<div class="thread"><b>' + esc(t.author || '（未具名）') + '</b>（第 ' + (t.page + 1) + ' 頁，' + esc(t.status) + '）：' +
      esc(t.text) + t.replies.map(r =>
        '<div class="thread-reply">↳ <b>' + esc(r.author) + '</b>（' + esc(r.status) + '）：' + esc(r.text) + '</div>').join('') +
      '</div>').join('') : '<p class="hint">目前沒有回覆串註解。</p>';
    const ok = await B.showModal('註解回覆串 / 狀態',
      list + '<hr><p class="hint">新增一則註解串（加在本頁）：</p>' +
      '<div class="row"><label>作者</label><input id="th-author" type="text" value="' + esc(B.store.prefs.author || '') + '"></div>' +
      '<div class="row"><label>內容</label><input id="th-text" type="text" placeholder="註解內容"></div>' +
      '<div class="row"><label>回覆</label><input id="th-reply" type="text" placeholder="回覆內容（可留空）"></div>' +
      '<div class="row"><label>狀態</label><select id="th-status"><option value="none">未處理</option>' +
      '<option value="accepted">已接受</option><option value="rejected">已拒絕</option>' +
      '<option value="completed">已完成</option><option value="cancelled">已取消</option></select></div>', '加入並另存');
    if (!ok) return;
    const text = $('#th-text').value.trim();
    if (!text) { B.status('請輸入註解內容'); return; }
    const reply = $('#th-reply').value.trim();
    const r = await Core3.addCommentThreads({ PDFLib, bytes, threads: [{
      page: B.current, x: 72, y: 700, author: $('#th-author').value.trim(), text,
      status: $('#th-status').value,
      replies: reply ? [{ author: $('#th-author').value.trim(), text: reply, status: $('#th-status').value }] : []
    }] });
    await saveBytes(r.bytes, '-註解串');
    B.status('回覆串已寫入（真 PDF 註解，含回覆關聯與狀態）');
  },

  v3Voice: async () => {
    if (!B.needDoc()) return;
    if (!navigator.mediaDevices || !window.MediaRecorder) {
      await B.showModal('語音註解', '<p>此環境不支援錄音（找不到麥克風介面）。</p>');
      return;
    }
    const okPromise = B.showModal('語音註解',
      '<p class="hint">按「開始錄音」說話，按「停止」後可試聽，再按確定嵌入本頁。</p>' +
      '<div class="row"><button id="voice-start" type="button">● 開始錄音</button>' +
      '<button id="voice-stop" type="button" disabled>■ 停止</button><span id="voice-state"></span></div>' +
      '<audio id="voice-play" controls style="width:100%"></audio>', '嵌入並另存');
    let recorder = null, chunks = [], blob = null;
    $('#voice-start').addEventListener('click', async () => {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        recorder = new MediaRecorder(stream);
        chunks = [];
        recorder.ondataavailable = e => chunks.push(e.data);
        recorder.onstop = () => {
          blob = new Blob(chunks, { type: recorder.mimeType || 'audio/webm' });
          $('#voice-play').src = URL.createObjectURL(blob);
          stream.getTracks().forEach(t => t.stop());
          $('#voice-state').textContent = '錄好了，可試聽';
        };
        recorder.start();
        $('#voice-start').disabled = true;
        $('#voice-stop').disabled = false;
        $('#voice-state').textContent = '錄音中…';
      } catch (err) { $('#voice-state').textContent = '無法使用麥克風：' + err.message; }
    });
    $('#voice-stop').addEventListener('click', () => {
      if (recorder && recorder.state !== 'inactive') recorder.stop();
      $('#voice-stop').disabled = true;
    });
    const ok = await okPromise;
    if (!ok || !blob) { B.status('未嵌入語音'); return; }
    const data = new Uint8Array(await blob.arrayBuffer());
    const ext = (blob.type || '').includes('mp4') ? 'm4a' : 'webm';
    const bytes = await Core3.embedMediaFile({ PDFLib, bytes: await outputBytes(),
      name: '語音註解.' + ext, data, mime: blob.type || 'audio/webm',
      description: '語音註解（第 ' + (B.current + 1) + ' 頁）',
      pageIndex: B.current, author: B.store.prefs.author || '' });
    await saveBytes(bytes, '-語音註解');
    B.status('語音註解已嵌入 PDF（附件面板可取出播放）');
  },

  v3Media: async () => {
    if (!B.needDoc()) return;
    const bytes = (B.sources && B.sources[0]) ? B.sources[0].bytes : await outputBytes();
    const embedded = await Core3.listEmbeddedFiles({ PDFLib, bytes });
    const list = embedded.length ? embedded.map((f, i) =>
      '<div class="row"><span>📎 ' + esc(f.name) + '（' + Math.round(f.size / 1024) + ' KB）</span>' +
      '<button type="button" class="media-extract" data-name="' + esc(f.name) + '">取出</button>' +
      (/^(audio|video)\//.test(f.mime) ? '<button type="button" class="media-play" data-name="' + esc(f.name) + '" data-mime="' + esc(f.mime) + '">播放</button>' : '') +
      '</div>').join('') : '<p class="hint">目前沒有嵌入的多媒體/附件。</p>';
    const okPromise = B.showModal('多媒體附件',
      list + '<hr><p class="hint">加入音訊/影片/3D 模型檔（.mp3/.mp4/.wav/.stl/.obj 等）嵌入本頁，' +
      '其他閱讀器可在附件面板開啟；本程式可直接播放音訊/影片。</p>', '選擇檔案嵌入');
    document.querySelectorAll('.media-extract').forEach(btn => {
      btn.addEventListener('click', async () => {
        const data = await Core3.extractEmbeddedFile({ PDFLib, bytes, name: btn.dataset.name });
        const saved = await window.api.saveFile(data, btn.dataset.name);
        B.status(saved ? '已取出：' + saved : '已取消');
      });
    });
    document.querySelectorAll('.media-play').forEach(btn => {
      btn.addEventListener('click', async () => {
        const data = await Core3.extractEmbeddedFile({ PDFLib, bytes, name: btn.dataset.name });
        const url = URL.createObjectURL(new Blob([data], { type: btn.dataset.mime }));
        const tag = btn.dataset.mime.startsWith('video') ? 'video' : 'audio';
        await B.showModal('播放 ' + btn.dataset.name,
          '<' + tag + ' controls autoplay style="width:100%" src="' + url + '"></' + tag + '>');
      });
    });
    const ok = await okPromise;
    if (!ok) return;
    const files = await window.api.openFiles({ title: '選擇多媒體檔案', multi: false });
    if (!files.length) return;
    const ext = files[0].name.split('.').pop().toLowerCase();
    const mimeMap = { mp3: 'audio/mpeg', wav: 'audio/wav', m4a: 'audio/mp4', webm: 'audio/webm',
      mp4: 'video/mp4', mov: 'video/quicktime', stl: 'model/stl', obj: 'model/obj', u3d: 'model/u3d' };
    const out = await Core3.embedMediaFile({ PDFLib, bytes, name: files[0].name,
      data: files[0].bytes, mime: mimeMap[ext] || 'application/octet-stream',
      description: '多媒體附件', pageIndex: B.current, author: B.store.prefs.author || '' });
    await saveBytes(out, '-多媒體');
    B.status('已嵌入 ' + files[0].name);
  },

  v3XfdfImport: async () => {
    if (!B.needDoc()) return;
    const files = await window.api.openFiles({ title: '選擇 XFDF 註解檔',
      filters: [{ name: 'XFDF', extensions: ['xfdf', 'xml'] }] });
    if (!files.length) return;
    const anns = Core3.parseAnnotXfdf(new TextDecoder().decode(files[0].bytes));
    if (!anns.length) { B.status('XFDF 裡沒有可匯入的註解'); return; }
    B.pushHistory();
    let added = 0;
    anns.forEach(a => {
      const pg = B.pages[a.page];
      if (!pg) return;
      const size = pageSizeOf(pg);
      if (a.type === 'highlight' || a.type === 'square') {
        pg.anns.push({ id: B.newId(), type: a.type === 'square' ? 'rect' : 'highlight',
          x: a.x, y: a.y, w: a.w, h: a.h, color: a.color || '#ffeb3b', opacity: 0.5 });
      } else {
        pg.anns.push({ id: B.newId(), type: 'note', text: (a.author ? a.author + '：' : '') + a.text,
          x: a.x, y: Math.max(0, size.h - (size.h - a.y) - 100), w: 175, h: 100, size: 12, color: '#d9b310' });
      }
      added++;
    });
    B.buildAnnotList();
    B.renderPage();
    B.status('已匯入 ' + added + ' 筆 XFDF 註解');
  },

  v3FdfExport: async () => {
    if (!B.needDoc()) return;
    const values = {};
    Object.values(B.formValues || {}).forEach(v => Object.assign(values, v));
    Object.assign(values, B.extras.newFieldValues || {});
    const fdf = Core3.formDataToFdf(values, B.docs[B.activeDoc].name);
    const saved = await window.api.saveFile(new TextEncoder().encode(fdf), '表單資料.fdf');
    B.status(saved ? 'FDF 已匯出：' + saved : '已取消');
  },

  v3FdfImport: async () => {
    if (!B.needDoc()) return;
    const files = await window.api.openFiles({ title: '選擇 FDF 檔',
      filters: [{ name: 'FDF', extensions: ['fdf'] }] });
    if (!files.length) return;
    const values = Core3.parseFdf(new TextDecoder().decode(files[0].bytes));
    B.pushHistory();
    Object.assign(B.extras.newFieldValues, values);
    if (B.formValues[0]) Object.assign(B.formValues[0], values);
    B.buildFormPanel();
    B.status('已匯入 FDF 表單資料 ' + Object.keys(values).length + ' 個欄位，另存時寫入');
  },

  v3TabOrder: async () => {
    if (!B.needDoc()) return;
    const bytes = await outputBytes();
    let order = await Core3.getTabOrder({ PDFLib, bytes });
    if (!order.length) { B.status('這份文件沒有表單欄位'); return; }
    const renderList = () => order.map((name, i) =>
      '<div class="row"><span>' + (i + 1) + '. ' + esc(name) + '</span>' +
      '<button type="button" class="tab-up" data-i="' + i + '">↑</button>' +
      '<button type="button" class="tab-down" data-i="' + i + '">↓</button></div>').join('');
    const okPromise = B.showModal('欄位 Tab 順序',
      '<p class="hint">用 ↑↓ 調整按 Tab 時欄位的跳轉順序。</p><div id="tab-list">' + renderList() + '</div>', '套用並另存');
    const bind = () => {
      document.querySelectorAll('.tab-up, .tab-down').forEach(btn => {
        btn.addEventListener('click', () => {
          const i = parseInt(btn.dataset.i, 10);
          const j = btn.classList.contains('tab-up') ? i - 1 : i + 1;
          if (j < 0 || j >= order.length) return;
          [order[i], order[j]] = [order[j], order[i]];
          $('#tab-list').innerHTML = renderList();
          bind();
        });
      });
    };
    bind();
    const ok = await okPromise;
    if (!ok) return;
    const out = await Core3.setTabOrder({ PDFLib, bytes, order });
    await saveBytes(out, '-Tab順序');
    B.status('Tab 順序已寫入：' + order.join(' → '));
  },

  v3Submit: async () => {
    if (!B.needDoc()) return;
    const prefEmail = ((B.store && B.store.prefs && B.store.prefs.email) || '').trim();
    const defaultSubmit = prefEmail
      ? (/^mailto:/i.test(prefEmail) ? prefEmail : 'mailto:' + prefEmail) : '';
    const ok = await B.showModal('表單送出',
      '<p class="hint">在目前頁面加入「送出表單」按鈕，讀者按下後把欄位資料送到指定網址；' +
      '或直接匯出送出資料檔。</p>' +
      '<div class="row"><label>送出網址</label><input id="submit-url" type="text" value="' +
      esc(defaultSubmit) + '" placeholder="https://example.com/submit 或 mailto:a@b.com"></div>' +
      '<div class="row"><label>資料格式</label><select id="submit-format"><option value="xfdf">XFDF</option>' +
      '<option value="fdf">FDF</option><option value="html">HTML 表單編碼</option></select></div>' +
      '<div class="row"><label>按鈕文字</label><input id="submit-label" type="text" value="送出表單"></div>', '加入按鈕並另存');
    if (!ok) return;
    const url = $('#submit-url').value.trim();
    if (!url) { B.status('請輸入送出網址'); return; }
    const out = await Core3.addSubmitButton({ PDFLib, fontkit: window.fontkit,
      fontBytes: await B.getFontBytes(), bytes: await outputBytes(),
      url, format: $('#submit-format').value, label: $('#submit-label').value || '送出表單',
      pageIndex: B.current, x: 56, y: 56 });
    await saveBytes(out, '-送出按鈕');
    // 同時提供送出資料匯出
    const values = {};
    Object.values(B.formValues || {}).forEach(v => Object.assign(values, v));
    const data = Core3.buildSubmitData(values, $('#submit-format').value);
    const ext = $('#submit-format').value === 'html' ? 'txt' : $('#submit-format').value;
    await window.api.saveFile(new TextEncoder().encode(data), '表單送出資料.' + ext);
    B.status('送出按鈕已加入，送出資料檔也已匯出');
  }
});

Object.assign(v3actions, {
  v3PdfA: async () => {
    if (!B.needDoc()) return;
    const iccBytes = await window.api.readIcc();
    const r = await Core3.convertPdfA({ PDFLib, bytes: await outputBytes(), iccBytes,
      title: B.metadata.title || B.docs[B.activeDoc].name.replace(/\.pdf$/i, '') });
    const checks = r.report.checks.map(c =>
      '<div>' + (c.ok ? '✅' : '❌') + ' ' + esc(c.item) + (c.detail ? '（' + esc(c.detail) + '）' : '') + '</div>').join('');
    const ok = await B.showModal('轉 PDF/A-2b（自檢）',
      checks + '<p class="hint">自檢 ' + r.report.passed + '/' + r.report.total +
      ' 通過。此為本程式的檢查清單，非官方認證；未通過項目請看上方說明。</p>', '另存 PDF/A');
    if (!ok) return;
    await saveBytes(r.bytes, '-PDFA');
  },

  v3PdfX: async () => {
    if (!B.needDoc()) return;
    const iccBytes = await window.api.readIcc();
    const r = await Core3.convertPdfX({ PDFLib, bytes: await outputBytes(), iccBytes,
      title: B.metadata.title || B.docs[B.activeDoc].name.replace(/\.pdf$/i, '') });
    const checks = r.report.checks.map(c =>
      '<div>' + (c.ok ? '✅' : '❌') + ' ' + esc(c.item) + (c.detail ? '（' + esc(c.detail) + '）' : '') + '</div>').join('');
    const ok = await B.showModal('轉 PDF/X-4（自檢）',
      checks + '<p class="hint">已設定 TrimBox/BleedBox（出血 3mm）與 sRGB 輸出意圖。' +
      '自檢 ' + r.report.passed + '/' + r.report.total + '，非印刷廠認證。</p>', '另存 PDF/X');
    if (!ok) return;
    await saveBytes(r.bytes, '-PDFX');
  },

  v3Preflight: async () => {
    if (!B.needDoc()) return;
    const report = await Core3.preflightReport({ PDFLib, bytes: await outputBytes() });
    const html = '<p>頁數：' + report.pages + '　頁面尺寸：' + esc(report.pageSizes.join('、')) + '</p>' +
      '<p>字型：' + report.fonts.map(f => esc(f.name) + (f.embedded ? '（已嵌入）' : '（未嵌入！）')).join('、') + '</p>' +
      '<p>色彩：RGB 運算子 ' + report.colorOperators.rgb + '、CMYK ' + report.colorOperators.cmyk +
      '、灰階 ' + report.colorOperators.gray +
      (report.colorspaces.length ? '；色彩空間 ' + esc(report.colorspaces.join('、')) : '') + '</p>' +
      '<p>圖片：' + report.images.length + ' 張' +
      (report.images.length ? '（' + report.images.slice(0, 5).map(im => im.width + 'x' + im.height + ' 約' + im.approxDpi + 'dpi').join('；') + '）' : '') +
      '　透明度：' + (report.transparency ? '有' : '無') + '</p>' +
      (report.issues.length
        ? '<p><b>問題：</b></p>' + report.issues.map(i => '<div>⚠ ' + esc(i) + '</div>').join('')
        : '<p>✅ 未發現明顯印刷問題</p>');
    await B.showModal('印刷預檢報告', html);
  },

  v3Grayscale: async () => {
    if (!B.needDoc()) return;
    const r = await Core3.grayscaleConvert({ PDFLib, bytes: await outputBytes() });
    await saveBytes(r.bytes, '-灰階');
    B.status('灰階轉換完成（修改 ' + r.changedStreams + ' 個內容串流的色彩運算子）');
  },

  v3VerifySig: async () => {
    if (!B.needDoc()) return;
    const srcBytes = (B.sources && B.sources[0]) ? Array.from(B.sources[0].bytes) : await outputBytes();
    const sigRes = await window.api.verifySignatures(srcBytes);
    if (sigRes && sigRes.error) { await B.showModal('簽章驗證面板', '<p>' + esc(sigRes.error) + '</p>'); return; }
    const sigs = Array.isArray(sigRes) ? sigRes : ((sigRes && sigRes.signatures) || []);
    if (!sigs.length) {
      await B.showModal('簽章驗證面板', '<p>這份文件沒有數位簽章。</p>' +
        '<p class="hint">可用「保護 → 數位簽章另存」簽署後再回來驗證。</p>');
      return;
    }
    const html = sigs.map(s => {
      const icon = s.verdict === 'valid' ? '✅' : (s.verdict === 'tampered' ? '❌' : '❓');
      return '<div class="thread">' + icon + ' <b>' + esc(s.signerName || '（未知簽署者）') + '</b>' +
        '<div>欄位：' + esc(s.fieldName || '-') + '　時間：' + esc(s.signingTime || '-') + '</div>' +
        '<div>原因：' + esc(s.reason || '-') + '　地點：' + esc(s.location || '-') + '</div>' +
        (s.cert ? '<div>憑證：' + esc(s.cert.subject) + '<br>核發者：' + esc(s.cert.issuer) +
          '<br>有效期：' + esc(String(s.cert.validFrom).slice(0, 10)) + ' ~ ' + esc(String(s.cert.validTo).slice(0, 10)) + '</div>' : '') +
        '<div>摘要比對：' + (s.digestMatches ? '相符（內容未竄改）' : '不符（可能被竄改！）') + '</div>' +
        '<div class="hint">' + esc(s.detail || '') + '</div></div>';
    }).join('') + '<p class="hint">驗證範圍：內容摘要與簽章一致性；不驗證憑證鏈信任與撤銷狀態。</p>';
    await B.showModal('簽章驗證面板', html);
  },

  v3Tsa: async () => {
    if (!B.needDoc()) return;
    const ok = await B.showModal('時間戳記（TSA）',
      '<p class="hint">向時間戳記伺服器（RFC 3161）申請可信時間證明，證明文件在此刻已存在。' +
      '按確定才會連網；token 會嵌入 PDF 附件保存。注意：重新存檔會使既有數位簽章失效，建議簽署前申請。</p>' +
      '<div class="row"><label>TSA 網址</label><input id="tsa-url" type="text" value="' +
      esc(prefVal('tsaUrl') || '') + '" placeholder="https://freetsa.org/tsr"></div>', '申請時間戳記');
    if (!ok) return;
    const url = $('#tsa-url').value.trim();
    if (!url) { B.status('請輸入 TSA 網址'); return; }
    await syncPref('tsaUrl', url); // 同步 prefs.tsaUrl
    const bytes = await outputBytes();
    const hashBuf = await crypto.subtle.digest('SHA-256', bytes);
    const hashHex = Array.from(new Uint8Array(hashBuf)).map(b => b.toString(16).padStart(2, '0')).join('');
    B.status('向 TSA 申請中…');
    try {
      const r = await window.api.tsaRequest(url, hashHex);
      if (!r.granted || !r.tokenBytes) {
        await B.showModal('時間戳記', '<p>伺服器未核發（狀態 ' + r.status + '）。</p>');
        return;
      }
      const out = await Core3.embedMediaFile({ PDFLib, bytes, name: 'timestamp-token.tsr',
        data: r.tokenBytes, mime: 'application/timestamp-reply',
        description: 'RFC3161 時間戳記 ' + (r.genTime || '') + ' hash=' + hashHex.slice(0, 16) + '…' });
      await saveBytes(out, '-時間戳記');
      B.status('時間戳記已嵌入' + (r.genTime ? '（' + r.genTime + '）' : ''));
    } catch (err) {
      await B.showModal('時間戳記失敗', '<p>' + esc(err.message) + '</p>');
    }
  },

  v3A11y: async () => {
    if (!B.needDoc()) return;
    const bytes = await outputBytes();
    const report = await Core3.accessibilityCheck({ PDFLib, bytes });
    const html = '<p>無障礙分數：<b>' + report.score + ' / 100</b>　語言：' + esc(report.lang || '未設定') +
      '　標題：' + esc(report.title || '未設定') + '　結構標籤：' + (report.tagged ? '有' : '無') + '</p>' +
      (report.issues.length
        ? report.issues.map(i => '<div>' + (i.level === 'error' ? '❌' : '⚠') + ' ' + esc(i.item) +
            ' <span class="hint">' + esc(i.fix) + '</span></div>').join('')
        : '<p>✅ 基本項目皆通過</p>') +
      '<p class="hint">自動修正會設定文件語言 zh-Hant、Marked 標記、以標題顯示。' +
      '完整結構標籤樹（PDF/UA）本工具不產生。</p>';
    const ok = await B.showModal('無障礙檢查', html, '自動修正並另存');
    if (!ok) return;
    const prefs3 = (B.store && B.store.prefs) || {};
    const fixed = await Core3.fixAccessibility({ PDFLib, bytes,
      lang: prefs3.a11yLang || 'zh-Hant',
      title: B.metadata.title ||
        (prefs3.a11yTitleFromFile === false ? '' : B.docs[B.activeDoc].name.replace(/\.pdf$/i, '')) });
    await saveBytes(fixed, '-無障礙修正');
    B.status('無障礙基本修正完成');
  },

  v3Macro: async () => {
    const macros = v3store.macros || [];
    const list = macros.length ? macros.map((m, i) =>
      '<div class="row"><span>▶ ' + esc(m.name) + '（' + m.actions.length + ' 個動作）</span>' +
      '<button type="button" class="macro-run" data-i="' + i + '">套用到多個檔案</button>' +
      '<button type="button" class="macro-del" data-i="' + i + '">刪除</button></div>').join('')
      : '<p class="hint">尚無巨集。先錄製一個：勾選要做的動作，存成巨集後可批次套用到多份 PDF。</p>';
    const okPromise = B.showModal('巨集（批次動作錄製/重播）',
      list + '<hr><p class="hint">錄製新巨集：</p>' +
      '<div class="row"><label>巨集名稱</label><input id="macro-name" type="text" placeholder="如：機密浮水印+頁碼"></div>' +
      '<div class="row wrap"><label><input type="checkbox" id="macro-wm"> 浮水印</label>' +
      '<input id="macro-wm-text" type="text" value="機密" style="width:90px">' +
      '<label><input type="checkbox" id="macro-pn"> 頁碼</label>' +
      '<label><input type="checkbox" id="macro-rot"> 旋轉 90°</label>' +
      '<label><input type="checkbox" id="macro-opt"> 最佳化</label></div>', '儲存巨集');
    document.querySelectorAll('.macro-del').forEach(btn => {
      btn.addEventListener('click', async () => {
        v3store.macros.splice(parseInt(btn.dataset.i, 10), 1);
        await saveV3Store();
        B.status('巨集已刪除，重新開啟巨集視窗查看');
      });
    });
    document.querySelectorAll('.macro-run').forEach(btn => {
      btn.addEventListener('click', async () => {
        const macro = macros[parseInt(btn.dataset.i, 10)];
        const files = await window.api.openPdf(true);
        if (!files.length) return;
        const folder = await window.api.chooseFolder('選擇輸出資料夾');
        if (!folder) return;
        const fontBytes = await B.getFontBytes();
        const outFiles = [];
        for (const f of files) {
          let bytes = f.bytes;
          for (const action of macro.actions) {
            const opts = { PDFLib, fontkit: window.fontkit, fontBytes, bytes };
            if (action.type === 'watermark') opts.watermark = { text: action.text, size: 54, opacity: 0.18, rotation: 45 };
            if (action.type === 'pagenumbers') opts.headerFooter = { footerCenter: '第 {page} 頁 / 共 {total} 頁' };
            if (action.type === 'rotate') opts.rotate = action.angle || 90;
            if (action.type === 'optimize') opts.optimize = true;
            bytes = await window.ExportCore.batchTransform(opts);
          }
          outFiles.push({ name: f.name.replace(/\.pdf$/i, '') + '-巨集.pdf', bytes });
        }
        await window.api.saveToFolder(folder, outFiles);
        B.status('巨集「' + macro.name + '」已套用到 ' + files.length + ' 個檔案');
      });
    });
    const ok = await okPromise;
    if (!ok) return;
    const name = $('#macro-name').value.trim();
    if (!name) { B.status('請輸入巨集名稱'); return; }
    const actions = [];
    if ($('#macro-wm').checked) actions.push({ type: 'watermark', text: $('#macro-wm-text').value || '機密' });
    if ($('#macro-pn').checked) actions.push({ type: 'pagenumbers' });
    if ($('#macro-rot').checked) actions.push({ type: 'rotate', angle: 90 });
    if ($('#macro-opt').checked) actions.push({ type: 'optimize' });
    if (!actions.length) { B.status('請至少勾選一個動作'); return; }
    v3store.macros = macros.concat([{ name, actions }]);
    await saveV3Store();
    B.status('巨集「' + name + '」已儲存（' + actions.length + ' 個動作）');
  },

  v3Watch: async () => {
    const ok = await B.showModal('監看資料夾（自動轉 PDF）',
      '<p class="hint">選擇一個資料夾，之後放入的圖片/文字/Office 檔案會自動轉成 PDF，' +
      '放到該資料夾的「已轉換」子資料夾。這是虛擬印表機的替代方案之一。</p>', '選擇資料夾開始監看');
    if (!ok) return;
    const folder = await window.api.chooseFolder('選擇要監看的資料夾');
    if (!folder) return;
    await window.api.watchFolderStart(folder);
  watchingFolder = folder;
    B.status('監看中：' + folder + '（放入檔案自動轉 PDF）');
  },

  v3SendTo: async () => {
    await B.showModal('傳送到 / 檔案關聯（虛擬印表機替代）',
      '<p>真正的虛擬印表機驅動無法放在免安裝 ZIP 裡，請用這三種替代方式：</p>' +
      '<p>1. <b>傳送到</b>：執行程式資料夾裡 <code>scripts\\install-sendto.ps1</code>（右鍵→用 PowerShell 執行），' +
      '之後在任何 PDF 上按右鍵「傳送到 → 繁中 PDF 編輯器」即可開啟；' +
      '<code>uninstall-sendto.ps1</code> 可移除。</p>' +
      '<p>2. <b>檔案關聯</b>：同一支腳本會註冊 .pdf 關聯（目前使用者，不需管理員）。</p>' +
      '<p>3. <b>列印成 PDF</b>：在其他程式列印時選 Windows 內建的「Microsoft Print to PDF」，' +
      '存出的 PDF 再拖進本程式編輯；或用「工具 → 監看資料夾」自動轉檔。</p>', '開啟程式資料夾');
    await window.api.openAppFolder();
  },

  v3CliHelp: async () => {
    await B.showModal('命令列選項',
      '<pre style="white-space:pre-wrap;font-size:13px">' +
      'PDF-Editor-TW.exe --open 檔案.pdf --page 5     開啟並跳到第 5 頁\n' +
      'PDF-Editor-TW.exe --merge a.pdf b.pdf -o 合併.pdf\n' +
      'PDF-Editor-TW.exe --watermark "機密" in.pdf -o out.pdf\n' +
      'PDF-Editor-TW.exe --pagenumbers in.pdf -o out.pdf\n' +
      'PDF-Editor-TW.exe --rotate 90 in.pdf -o out.pdf\n' +
      'PDF-Editor-TW.exe --macro 巨集.json a.pdf b.pdf -o 輸出資料夾\n' +
      'PDF-Editor-TW.exe --convert 文件.docx -o 文件.pdf\n' +
      'PDF-Editor-TW.exe --help</pre>' +
      '<p class="hint">批次命令執行完自動結束，成功回傳碼 0、用法錯誤 2、執行錯誤 1，方便寫批次檔。</p>');
  }
});

/* ---------- 綁定 ---------- */
document.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-act]');
  if (!btn) return;
  const fn = v3actions[btn.dataset.act];
  if (fn) Promise.resolve(fn()).catch(err => { console.error(err); B.status('發生錯誤：' + err.message); });
});
if (window.api.onWatchConverted) {
  window.api.onWatchConverted((p) => {
    B.status(p.error ? '自動轉換失敗：' + p.error : '已自動轉換：' + p.output);
  });
}
window.__scrollModeCtl = { enter: enterScroll, exit: exitScroll,
  isActive: () => !!document.querySelector('#scroll-view') };
loadV3Store();
