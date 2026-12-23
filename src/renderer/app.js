import * as pdfjsLib from '../../node_modules/pdfjs-dist/build/pdf.min.mjs';

pdfjsLib.GlobalWorkerOptions.workerSrc =
  new URL('../../node_modules/pdfjs-dist/build/pdf.worker.min.mjs', import.meta.url).href;
const CMAPS = new URL('../../node_modules/pdfjs-dist/cmaps/', import.meta.url).href;
const STD_FONTS = new URL('../../node_modules/pdfjs-dist/standard_fonts/', import.meta.url).href;
const PDFLib = window.PDFLib;
const Core2 = window.Core2;
const $ = (s) => document.querySelector(s);
const $$ = (s) => Array.from(document.querySelectorAll(s));

/* ---------- 文件狀態（多分頁） ---------- */
let docs = [];        // 每個分頁一份狀態
let activeDoc = -1;
let sources = [], pages = [], current = 0, formValues = {}, metadata = { title: '', author: '' };
let extras = freshExtras();
let undoStack = [], redoStack = [];
let scale = 1.2, tool = 'select', selectedId = null, multiSel = new Set();
let fontBytes = null, pendingPlace = null, curViewport = null, curDims = null, renderToken = 0, uid = 1;
let store = { stamps: [], recent: [], prefs: { author: '', dark: false }, dict: [] };
let viewMode = 'single'; // single | two | split
let splitPage = 1, loupeOn = false, rulersOn = false;
let splitOrient = 'row', splitRatio = 0.5, coverAlone = false; // v12 分割方向/比例、雙頁封面單獨
let guides = { v: [], h: [] }; // v7 可拖曳參考線（PDF 座標）
let guideDrag = null;
let pageRenderTask = null;
let selection = null;    // {text, rects:[{x,y,w,h}], page}
let compareResults = [], compareName = '';
let styleClipboard = null, measureScale = null; // {unitPerPt, unit}
let selectedBookmark = -1;
let lastHighlight = null; // {rects, cls, page} 縮放後重繪高亮用
let lastRenderedKey = null;
let zoomPreview = null;   // Ctrl+滾輪預覽狀態（錨點/目標倍率）
let zoomPadL = 0, zoomPadT = 0; // 錨點縮放時補的左/上留白
let fitMode = null; // 'width' | 'page' | null：符合模式下窗格開關/視窗 resize 自動重算（v10.1）
const imgCache = new Map();

function freshExtras() {
  return { watermark: null, headerFooter: null, bookmarks: null, attachments: [],
    newFieldValues: {}, ocrText: {} };
}
function status(msg) { $('#status-msg').textContent = msg || ''; }
function curPage() { return pages[current]; }
function opts() {
  const fillOn = $('#opt-fill-on') && $('#opt-fill-on').checked;
  return {
    color: $('#opt-color').value,
    size: parseInt($('#opt-size').value, 10) || 16,
    lineWidth: Math.max(0.5, Math.min(60, parseFloat($('#opt-linewidth').value) || 2)),
    opacity: Math.max(0, Math.min(100, parseInt($('#opt-opacity').value, 10) || 0)) / 100,
    fill: fillOn ? ($('#opt-fill-color') ? $('#opt-fill-color').value : '#ffee58') : null,
    fillOpacity: Math.max(0, Math.min(100,
      parseInt(($('#opt-fill-opacity-num') || {}).value, 10) || 0)) / 100,
    arrowStyle: $('#opt-arrow-style') ? $('#opt-arrow-style').value : 'solid'
  };
}
function esc(s) { return Core2.esc(s); }
function escapeAttr(s) { return String(s || '').replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;'); }

/* ---------- 歷史 ---------- */
function snapshot() {
  const ex = JSON.parse(JSON.stringify(extras, (k, v) => (v && v.type === 'Buffer') ? v : v));
  ex.attachments = (extras.attachments || []).map(a => ({
    name: a.name, mime: a.mime,
    bytesB64: a.bytes ? btoa(String.fromCharCode.apply(null, Array.from(new Uint8Array(a.bytes).subarray(0, 0)))) : null
  }));
  // 大附件分段轉 base64，避免 apply 參數過多
  ex.attachments.forEach((a, i) => {
    const src = extras.attachments[i].bytes;
    if (!src) return;
    const u8 = new Uint8Array(src); let bin = '';
    for (let j = 0; j < u8.length; j += 32768) bin += String.fromCharCode.apply(null, u8.subarray(j, j + 32768));
    a.bytesB64 = btoa(bin);
  });
  markDirty();
  return JSON.stringify({ pages, formValues, metadata, current, extras: ex });
}
let docDirty = false;
function markDirty() { docDirty = true; const el = $('#docname'); if (el && el.textContent && !el.textContent.endsWith(' *')) el.textContent += ' *'; }
function pushHistory() {
  undoStack.push(snapshot());
  if (undoStack.length > 60) undoStack.shift();
  redoStack = [];
}
function restore(json) {
  const s = JSON.parse(json);
  pages = s.pages; formValues = s.formValues; metadata = s.metadata; extras = s.extras || freshExtras();
  (extras.attachments || []).forEach(a => {
    if (a.bytesB64) { a.bytes = Uint8Array.from(atob(a.bytesB64), c => c.charCodeAt(0)); delete a.bytesB64; }
  });
  current = pages.length ? Math.max(0, Math.min(s.current, pages.length - 1)) : 0;
  selectedId = null; multiSel.clear();
  refreshAll(); buildFormPanel(); buildAnnotList(); renderOutline(); updateProps();
}
function undo() { if (activeDoc < 0 || !undoStack.length) return; redoStack.push(snapshot()); restore(undoStack.pop()); status('已復原'); }
function redo() { if (activeDoc < 0 || !redoStack.length) return; undoStack.push(snapshot()); restore(redoStack.pop()); status('已重做'); }

/* ---------- 分頁文件 ---------- */
function saveDocState() {
  if (activeDoc < 0 || !docs[activeDoc]) return;
  Object.assign(docs[activeDoc], { sources, pages, current, formValues, metadata, extras, undoStack, redoStack, scale });
}
async function switchDoc(i) {
  if (i === activeDoc) return;
  saveDocState();
  activeDoc = i;
  const d = docs[i];
  sources = d.sources; pages = d.pages; current = d.current; formValues = d.formValues;
  metadata = d.metadata; extras = d.extras; undoStack = d.undoStack; redoStack = d.redoStack;
  scale = d.scale || 1.2;
  selectedId = null; multiSel.clear(); selection = null; selectedBookmark = -1;
  $('#docname').textContent = d.name + '（' + pages.length + ' 頁）';
  $('#welcome').hidden = true; $('#viewer').hidden = false;
  renderDocTabs(); buildFormPanel(); buildAnnotList(); renderOutline(); buildAttachPanel();
  refreshAll(); updateProps();
  if (fitMode) refitIfFitMode(); // 換文件後維持符合寬度/頁面，避免舊倍率裁切
  status('已切換到 ' + d.name);
}
function renderDocTabs() {
  const box = $('#doctabs');
  box.innerHTML = '';
  docs.forEach((d, i) => {
    const div = document.createElement('div');
    div.className = 'doctab' + (i === activeDoc ? ' active' : '');
    const span = document.createElement('span');
    span.textContent = d.name;
    span.title = d.name;
    const x = document.createElement('button');
    x.className = 'x'; x.textContent = '✕'; x.title = '關閉分頁';
    x.addEventListener('click', async (e) => {
      e.stopPropagation();
      const ok = await showModal('關閉分頁', '<p>確定關閉「' + esc(d.name) + '」？未另存的修改會遺失。</p>');
      if (!ok) return;
      docs.splice(i, 1);
      if (!docs.length) {
        activeDoc = -1; sources = []; pages = []; current = 0;
        undoStack = []; redoStack = []; extras = freshExtras(); formValues = {}; metadata = {};
        selectedId = null; multiSel.clear(); docDirty = false;
        $('#welcome').hidden = false; $('#viewer').hidden = true; $('#docname').textContent = '';
        renderDocTabs(); buildThumbs(); buildFormPanel(); buildAnnotList(); renderOutline(); updateProps();
        $('#attach-list').innerHTML = '<p class="hint">尚無附件</p>';
        $('#layer-list').innerHTML = '<p class="hint">此文件沒有圖層</p>';
        return;
      }
      activeDoc = -1;
      switchDoc(Math.min(i, docs.length - 1));
    });
    div.appendChild(span); div.appendChild(x);
    div.addEventListener('click', () => switchDoc(i));
    box.appendChild(div);
  });
}

/* ---------- 開啟文件 ---------- */
async function loadSource(name, bytes, path) {
  let doc;
  let usedPassword = null;
  try {
    doc = await pdfjsLib.getDocument({ data: bytes.slice(), cMapUrl: CMAPS, cMapPacked: true, standardFontDataUrl: STD_FONTS }).promise;
  } catch (err) {
    if (err && err.name === 'PasswordException') {
      const ok = await showModal('需要密碼', '<div class="row"><label>開啟密碼</label><input id="open-pw" type="password"></div>');
      if (!ok) throw new Error('已取消開啟');
      usedPassword = $('#open-pw').value;
      doc = await pdfjsLib.getDocument({ data: bytes.slice(), password: usedPassword, cMapUrl: CMAPS, cMapPacked: true, standardFontDataUrl: STD_FONTS }).promise;
    } else if (err && /Invalid PDF|No PDF header/i.test(err.message || '')) {
      throw new Error('檔案損壞或不是 PDF，無法開啟。');
    } else throw err;
  }
  // 加密文件（含僅權限密碼）：先解密再編輯，避免存檔時內容靜默變空白（QA B-1）
  try {
    const probe = await PDFLib.PDFDocument.load(bytes.slice(), { ignoreEncryption: true });
    if (probe.isEncrypted) {
      const dec = await window.api.decryptPdf(Array.from(bytes), usedPassword || '');
      bytes = new Uint8Array(dec);
      doc = await pdfjsLib.getDocument({ data: bytes.slice(), cMapUrl: CMAPS, cMapPacked: true, standardFontDataUrl: STD_FONTS }).promise;
      status('此文件已加密，已解密開啟；另存時可再加密');
    }
  } catch (e) {
    if (usedPassword !== null) throw new Error('密碼不正確或文件損壞，無法開啟。');
  }
  const dims = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const p = await doc.getPage(i);
    const vp = p.getViewport({ scale: 1, rotation: 0 });
    dims.push({ w: vp.width, h: vp.height, rot: p.rotate || 0 });
  }
  let fields = [];
  try { fields = await window.ExportCore.getFormFields(PDFLib, bytes); } catch (e) { /* 無表單 */ }
  return { name, bytes, path: path || null, doc, pageCount: doc.numPages, fields, dims, textCache: new Map() };
}


/* 編輯文字進行中若縮放/換頁/開新檔，先以目前倍率完成編輯，
   否則編輯框的像素座標會被新倍率誤讀，區塊位置/大小跑掉 */
function commitTextEditor() {
  if (window.TextEdit && window.TextEdit.commitEditor) window.TextEdit.commitEditor(true);
}
async function openDocument(name, bytes, path, newTab) {
  commitTextEditor();
  status('開啟中…');
  try {
    const src = await loadSource(name, bytes, path);
    const d = {
      name, sources: [src],
      pages: Array.from({ length: src.pageCount }, (_, i) => ({ id: uid++, src: 0, srcIndex: i, blank: false, rot: 0, anns: [] })),
      current: 0, formValues: { 0: {} }, metadata: { title: '', author: '' },
      extras: freshExtras(), undoStack: [], redoStack: [], scale: 1.2
    };
    src.fields.forEach(f => { d.formValues[0][f.name] = f.value; });
    try {
      const md = await src.doc.getMetadata();
      d.metadata.title = (md.info && md.info.Title) || '';
      d.metadata.author = (md.info && md.info.Author) || '';
      d.metadata.subject = (md.info && md.info.Subject) || '';
      d.metadata.keywords = (md.info && md.info.Keywords) || '';
    } catch (e) { /* ignore */ }
    // 書籤初始化（可編輯）
    d.extras.bookmarks = await outlineToBookmarks(src);
    if (newTab || !docs.length) {
      saveDocState();
      docs.push(d);
      activeDoc = -1;
      await switchDoc(docs.length - 1);
    } else {
      docs[activeDoc] = d;
      activeDoc = -1;
      await switchDoc(docs.length - 1 >= 0 ? docs.indexOf(d) : 0);
    }
    if (path) addRecent(name, path);
    // #9 偏好接線：預設檢視模式 + 預設縮放（0=符合寬度）
    const prefs = store.prefs || {};
    if (prefs.defaultView === 'two' && pages.length > 1 && viewMode !== 'two') {
      viewMode = 'two'; syncViewButtons();
    } else if (prefs.defaultView === 'single' && viewMode !== 'single') {
      viewMode = 'single'; syncViewButtons();
    }
    if (prefs.defaultZoom > 0) setScale(Math.max(0.1, prefs.defaultZoom / 100));
    else {
      fitWidth();
      // v12.1：開檔時窗格/捲軸/WebView2 視窗尺寸可能尚未定案，
      // 版面穩定後再 fit 一次並歸零捲動，避免一打開就裁切。
      requestAnimationFrame(() => requestAnimationFrame(() => { if (fitMode === 'width') fitWidth(); }));
      setTimeout(() => { if (fitMode === 'width') fitWidth(); }, 160);
    }
    if (prefs.defaultView === 'scroll' && window.ScrollMode && !window.ScrollMode.active)
      window.ScrollMode.enter();
    if (prefs.showRulers && !rulersOn) actions.rulers();
    status('已開啟 ' + name + '（' + src.pageCount + ' 頁）');
  } catch (err) {
    console.error(err);
    status('開啟失敗：' + err.message);
  }
}
async function outlineToBookmarks(src) {
  let outline = null;
  try { outline = await src.doc.getOutline(); } catch (e) { return []; }
  if (!outline) return [];
  const out = [];
  const walk = async (items, depth) => {
    for (const item of items) {
      let page = 0;
      try {
        let dest = item.dest;
        if (typeof dest === 'string') dest = await src.doc.getDestination(dest);
        if (dest) page = await src.doc.getPageIndex(dest[0]);
      } catch (e) { /* ignore */ }
      out.push({ title: item.title, page, depth });
      if (item.items && item.items.length) await walk(item.items, depth + 1);
    }
  };
  await walk(outline, 0);
  return out;
}
async function mergeDocuments(files, insertAt) {
  if (!pages.length) { if (files.length) await openDocument(files[0].name, files[0].bytes, files[0].path, false); return; }
  pushHistory();
  let at = insertAt == null ? pages.length : insertAt;
  for (const f of files) {
    const src = await loadSource(f.name, f.bytes, f.path);
    const srcIdx = sources.length;
    sources.push(src);
    formValues[srcIdx] = {};
    src.fields.forEach(fl => { formValues[srcIdx][fl.name] = fl.value; });
    const newPages = Array.from({ length: src.pageCount }, (_, i) =>
      ({ id: uid++, src: srcIdx, srcIndex: i, blank: false, rot: 0, anns: [] }));
    pages.splice(at, 0, ...newPages);
    at += newPages.length;
  }
  buildFormPanel();
  refreshAll();
  status('已加入頁面，目前共 ' + pages.length + ' 頁');
}
function addRecent(name, path) {
  store.recent = [{ name, path }].concat((store.recent || []).filter(r => r.path !== path)).slice(0, 12);
  window.api.storeSet({ recent: store.recent });
  renderRecent();
}
function renderRecent() {
  const sel = $('#recent-select');
  sel.innerHTML = '<option value="">（選擇最近檔案）</option>';
  (store.recent || []).forEach((r, i) => {
    const op = document.createElement('option');
    op.value = i; op.textContent = r.name;
    sel.appendChild(op);
  });
  const box = $('#welcome-recent');
  box.innerHTML = (store.recent || []).length ? '<h3>最近開啟</h3>' : '';
  (store.recent || []).slice(0, 6).forEach(r => {
    const div = document.createElement('div');
    div.className = 'recent-item';
    div.textContent = r.name;
    div.addEventListener('click', async () => {
      const f = await window.api.readFilePath(r.path);
      if (f) openDocument(f.name, f.bytes, f.path, true);
      else status('找不到檔案：' + r.path);
    });
    box.appendChild(div);
  });
}

/* ---------- 座標轉換 ---------- */
function pdfToView(x, y) {
  if (curViewport) return curViewport.convertToViewportPoint(x, y);
  const { w, h, rot } = curDims, s = scale;
  if (rot === 90) return [y * s, x * s];
  if (rot === 180) return [(w - x) * s, y * s];
  if (rot === 270) return [(h - y) * s, (w - x) * s];
  return [x * s, (h - y) * s];
}
function viewToPdf(vx, vy) {
  if (curViewport) return curViewport.convertToPdfPoint(vx, vy);
  const { w, h, rot } = curDims, s = scale;
  if (rot === 90) return [vy / s, vx / s];
  if (rot === 180) return [w - vx / s, vy / s];
  if (rot === 270) return [w - vy / s, h - vx / s];
  return [vx / s, h - vy / s];
}
function pageViewSize(pg) {
  const d = pg.blank || pg.imageDataUrl ? { w: pg.w, h: pg.h, rot: 0 } : sources[pg.src].dims[pg.srcIndex];
  const rot = (((d.rot + (pg.rot || 0)) % 360) + 360) % 360;
  const swap = rot === 90 || rot === 270;
  return { w: swap ? d.h : d.w, h: swap ? d.w : d.h, rot, baseW: d.w, baseH: d.h };
}

/* ---------- 頁面渲染 ---------- */
async function renderPage() {
  if (!pages.length) return;
  const token = ++renderToken;
  const pg = curPage();
  const vs = pageViewSize(pg);
  curDims = { w: vs.baseW, h: vs.baseH, rot: vs.rot };
  const dpr = window.devicePixelRatio || 1;
  const canvas = $('#page-canvas'), overlay = $('#overlay');
  const cssW = Math.round(vs.w * scale), cssH = Math.round(vs.h * scale);
  // 同一頁縮放時先保留舊畫面縮放顯示，避免白閃（v3.1）
  const renderKey = current + ':' + (pg.src != null ? pg.src + '/' + pg.srcIndex : 'blank');
  let snapshot = null;
  if (lastRenderedKey === renderKey && canvas.width > 0) {
    snapshot = document.createElement('canvas');
    snapshot.width = canvas.width; snapshot.height = canvas.height;
    snapshot.getContext('2d').drawImage(canvas, 0, 0);
  }
  lastRenderedKey = renderKey;
  for (const c of [canvas, overlay]) {
    c.width = cssW * dpr; c.height = cssH * dpr;
    c.style.width = cssW + 'px'; c.style.height = cssH + 'px';
  }
  $('#search-layer').style.width = cssW + 'px';
  $('#search-layer').style.height = cssH + 'px';
  const fl = $('#form-layer');
  if (fl) { fl.style.width = cssW + 'px'; fl.style.height = cssH + 'px'; }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, cssW, cssH);
  if (snapshot) ctx.drawImage(snapshot, 0, 0, cssW, cssH);
  if (pg.blank) {
    curViewport = null;
  } else if (pg.imageDataUrl) {
    curViewport = null;
    const img = await loadImage(pg.imageDataUrl);
    if (token !== renderToken) return;
    ctx.drawImage(img, 0, 0, cssW, cssH);
  } else {
    const page = await sources[pg.src].doc.getPage(pg.srcIndex + 1);
    if (token !== renderToken) return;
    curViewport = page.getViewport({ scale, rotation: vs.rot });
    if (pageRenderTask) { try { pageRenderTask.cancel(); } catch (e) { /* ignore */ } }
    pageRenderTask = page.render({ canvasContext: ctx, viewport: curViewport, transform: [dpr, 0, 0, dpr, 0, 0] });
    try { await pageRenderTask.promise; }
    catch (e) {
      if (token !== renderToken || /cancel/i.test(e.message || '')) return;
      status('頁面渲染失敗：' + e.message); return;
    }
    if (token !== renderToken) return;
  }
  $('#page-input').value = current + 1;
  $('#page-total').textContent = pages.length;
  $('#zoom-label').textContent = Math.round(scale * 100) + '%';
  if (selection && selection.page === current) highlightRects(selection.rects, 'sel-box');
  else if (lastHighlight && lastHighlight.page === current) highlightRects(lastHighlight.rects, lastHighlight.cls);
  drawOverlay();
  renderFormLayer();
  if (window.UxLayer) window.UxLayer.drawHandles();
  $$('.thumb').forEach((t, i) => t.classList.toggle('current', i === current));
  if (viewMode !== 'single') renderSecondPage();
  else $('#page-holder2').hidden = true;
}
function pagesAcross() {
  if (viewMode === 'two') return (coverAlone && current === 0) ? 1 : 2;
  return 1; // single 與 split（每區一頁）
}
function secondPageIndex() {
  if (viewMode === 'split') return splitPage;
  if (viewMode === 'two') {
    if (coverAlone && current === 0) return -1; // 封面單獨
    return current + 1;
  }
  return -1;
}
let secondRenderTask = null, secondRenderSeq = 0;
async function renderSecondPage() {
  const myToken = renderToken;
  const mySeq = ++secondRenderSeq;
  const scaleUsed = scale; // v12.1：與主頁同一 scale 來源，途中變倍率就重畫
  const idx = secondPageIndex();
  const holder = $('#page-holder2');
  if (idx < 0 || idx >= pages.length || idx === current && viewMode === 'two') { holder.hidden = true; return; }
  holder.hidden = false;
  const pg = pages[idx];
  const vs = pageViewSize(pg);
  const canvas = $('#page-canvas2');
  const dpr = window.devicePixelRatio || 1;
  const cssW = Math.round(vs.w * scale), cssH = Math.round(vs.h * scale);
  canvas.width = cssW * dpr; canvas.height = cssH * dpr;
  canvas.style.width = cssW + 'px'; canvas.style.height = cssH + 'px';
  const ov2 = $('#overlay2');
  if (ov2) {
    ov2.width = cssW * dpr; ov2.height = cssH * dpr;
    ov2.style.width = cssW + 'px'; ov2.style.height = cssH + 'px';
  }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, cssW, cssH);
  if (pg.imageDataUrl) {
    const img = await loadImage(pg.imageDataUrl);
    ctx.drawImage(img, 0, 0, cssW, cssH);
  } else if (!pg.blank) {
    const page = await sources[pg.src].doc.getPage(pg.srcIndex + 1);
    if (mySeq !== secondRenderSeq) return;
    if (scale !== scaleUsed) { renderSecondPage(); return; }
    const vp = page.getViewport({ scale: scaleUsed, rotation: vs.rot });
    if (secondRenderTask) { try { secondRenderTask.cancel(); } catch (e) { /* ignore */ } }
    secondRenderTask = page.render({ canvasContext: ctx, viewport: vp });
    try { await secondRenderTask.promise; } catch (e) { return; }
    if (myToken !== renderToken) return;
  }
  $('#pnum2').textContent = viewMode === 'split'
    ? '分割區：第 ' + (idx + 1) + ' 頁（可直接編輯）'
    : '第 ' + (idx + 1) + ' 頁';
  const spInput = $('#split-page-input');
  if (spInput && viewMode === 'split') spInput.value = idx + 1;
  drawAltOverlay();
  holder.onclick = null; // v12：右頁/分割區直接編輯，不再點一下跳頁/交換（交換用分割工具列按鈕）
}
/* ---------- v12 跨頁編輯（雙頁右頁/分割區/連續捲動） ----------
   點哪頁改哪頁：第二頁與連續捲動頁面都有自己的 overlay，
   註解直接建立在被點的那一頁，不必回單頁。 */
let altDraft = null;
function drawAnnsToCanvas(canvasEl, pageIdx, scaleVal, draft) {
  const pg = pages[pageIdx];
  if (!pg || !canvasEl) return;
  const vs = pageViewSize(pg);
  const dpr = canvasEl.width / Math.max(1, parseFloat(canvasEl.style.width) || canvasEl.width);
  const ctx = canvasEl.getContext('2d');
  const saved = { scale, curDims, curViewport };
  scale = scaleVal;
  curDims = { w: vs.baseW, h: vs.baseH, rot: vs.rot };
  curViewport = null;
  try {
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, canvasEl.width, canvasEl.height);
    (pg.anns || []).concat(draft ? [draft] : []).forEach(a => drawAnn(ctx, a));
    if (selectedId != null) {
      const sel = (pg.anns || []).find(a => a.id === selectedId);
      if (sel) {
        const b = annBBox(sel);
        const c1 = pdfToView(b.x, b.y + b.h), c2 = pdfToView(b.x + b.w, b.y);
        ctx.save();
        ctx.strokeStyle = '#2f6fed'; ctx.setLineDash([6, 4]); ctx.lineWidth = 1.5;
        ctx.strokeRect(Math.min(c1[0], c2[0]), Math.min(c1[1], c2[1]),
          Math.abs(c2[0] - c1[0]), Math.abs(c2[1] - c1[1]));
        ctx.restore();
      }
    }
  } finally {
    scale = saved.scale; curDims = saved.curDims; curViewport = saved.curViewport;
  }
}
function drawAltOverlay() {
  const idx = secondPageIndex();
  const ov2 = $('#overlay2');
  if (idx < 0 || !ov2) return;
  drawAnnsToCanvas(ov2, idx, scale, altDraft);
}
function viewToPdfAlt(vx, vy, pg, scaleVal) {
  const vs = pageViewSize(pg);
  const x = vx / scaleVal, y = vy / scaleVal;
  if (vs.rot === 90) return [y, x];
  if (vs.rot === 180) return [vs.baseW - x, y];
  if (vs.rot === 270) return [vs.baseW - y, vs.baseH - x];
  return [x, vs.baseH - y];
}
function hitTestPage(pageIdx, px, py) {
  const anns = pages[pageIdx].anns || [];
  for (let i = anns.length - 1; i >= 0; i--) {
    const b = annBBox(anns[i]);
    if (px >= b.x - 3 && px <= b.x + b.w + 3 && py >= b.y - 3 && py <= b.y + b.h + 3)
      return anns[i];
  }
  return null;
}
/* 在指定頁面以目前工具建立註解（拖曳型工具由呼叫端給 rect/points） */
async function altCreateAnn(pageIdx, kind, data) {
  const o = opts();
  if (kind === 'rect' || kind === 'ellipse' || kind === 'cloud') {
    return addAnn({ type: kind, ...data.rect, color: o.color, lineWidth: o.lineWidth,
      opacity: o.opacity, fill: o.fill, fillOpacity: o.fillOpacity,
      points: kind === 'cloud' ? [[data.rect.x, data.rect.y]] : undefined }, pageIdx);
  }
  if (kind === 'highlight' || kind === 'underline' || kind === 'strikethrough') {
    return addAnn({ type: kind, ...data.rect, rects: [data.rect],
      color: kind === 'highlight' ? '#ffee58' : o.color,
      lineWidth: o.lineWidth, opacity: o.opacity }, pageIdx);
  }
  if (kind === 'line' || kind === 'arrow') {
    return addAnn({ type: kind, points: data.points, color: o.color,
      lineWidth: o.lineWidth, opacity: o.opacity, arrowStyle: o.arrowStyle,
      fill: o.fill, fillOpacity: o.fillOpacity }, pageIdx);
  }
  if (kind === 'freehand') {
    return addAnn({ type: 'freehand', points: data.points, color: o.color,
      lineWidth: o.lineWidth, opacity: o.opacity }, pageIdx);
  }
  if (kind === 'cover' || kind === 'redact' || kind === 'link') {
    if (kind === 'cover') {
      const text = await textModal('覆蓋改字', '輸入要改成的新文字');
      if (!text) return null;
      return addAnn({ type: 'cover', ...data.rect, text, size: o.size, color: o.color }, pageIdx);
    }
    if (kind === 'link') {
      const url = await textModal('建立連結', '輸入網址 URL');
      if (!url) return null;
      return addAnn({ type: 'link', ...data.rect,
        url: /^https?:\/\//i.test(url) ? url : 'https://' + url }, pageIdx);
    }
    return addAnn({ type: 'redact', ...data.rect }, pageIdx);
  }
  if (kind.startsWith('field')) {
    await createFieldFlow(kind, data.rect, pageIdx);
    return null;
  }
  return null;
}
async function altClickAnn(pageIdx, px, py) {
  const o = opts();
  if (pendingPlace) {
    const ann = addAnn({ type: pendingPlace.type, dataUrl: pendingPlace.dataUrl,
      x: px - pendingPlace.w / 2, y: py - pendingPlace.h / 2,
      w: pendingPlace.w, h: pendingPlace.h }, pageIdx);
    pendingPlace = null;
    status('已放上第 ' + (pageIdx + 1) + ' 頁，可拖曳移動');
    return ann;
  }
  if (tool === 'text' || tool === 'typewriter') {
    const text = await textModal(tool === 'text' ? '加入文字框' : '打字機', '輸入文字（可打中文，可換行）');
    if (text) return addAnn({ type: tool, text, x: px, yTop: py, w: 320,
      size: o.size, color: o.color, opacity: o.opacity }, pageIdx);
  } else if (tool === 'note') {
    const text = await textModal('加入便利貼', '輸入備註內容');
    if (text) return addAnn({ type: 'note', text, x: px, y: py - 100, w: 175, h: 100,
      size: 12, color: '#d9b310' }, pageIdx);
  } else if (tool === 'stamp') {
    const st = stampText();
    return addAnn({ type: 'stamp', text: st.text || '', dataUrl: st.dataUrl,
      x: px - 75, y: py - 28, w: 150, h: 56, size: st.size || 18,
      color: o.color, opacity: o.opacity }, pageIdx);
  } else if (tool === 'placeholder') {
    return addAnn({ type: 'placeholder', text: '請在此簽名',
      x: px - 90, y: py - 25, w: 180, h: 50, size: 12, color: '#2f6fed' }, pageIdx);
  } else if (tool === 'edittext') {
    await editTextAt(px, py, pageIdx);
  }
  return null;
}
const ALT_DRAG_TOOLS = ['rect', 'ellipse', 'cloud', 'cover', 'redact', 'link',
  'highlight', 'underline', 'strikethrough', 'line', 'arrow', 'freehand',
  'fieldText', 'fieldCheck', 'fieldDropdown', 'fieldRadio', 'fieldButton',
  'fieldList', 'fieldSignature', 'snapshot', 'crop'];
function bindAltOverlay() {
  const ov2 = $('#overlay2');
  if (!ov2 || ov2.dataset.bound) return;
  ov2.dataset.bound = '1';
  let drag = null;
  const pos = (e) => {
    const idx = secondPageIndex();
    const r = ov2.getBoundingClientRect();
    const vx = e.clientX - r.left, vy = e.clientY - r.top;
    const [px, py] = viewToPdfAlt(vx, vy, pages[idx], scale);
    return { idx, vx, vy, px, py };
  };
  ov2.addEventListener('pointerdown', async (e) => {
    if (e.button !== 0 || !pages.length) return;
    const idx = secondPageIndex();
    if (idx < 0) return;
    e.preventDefault(); e.stopPropagation();
    ov2.setPointerCapture(e.pointerId);
    const { px, py } = pos(e);
    if (tool === 'hand') {
      const scroller = viewMode === 'split' ? $('#split-scroll') : $('#viewer-wrap');
      drag = { kind: 'pan', x: e.clientX, y: e.clientY,
        sl: scroller.scrollLeft, st: scroller.scrollTop, scroller };
      return;
    }
    if (tool === 'zoomtool') { setScale(scale * (e.altKey ? 1 / 1.4 : 1.4)); return; }
    if (pendingPlace || ['text', 'typewriter', 'note', 'stamp', 'placeholder', 'edittext'].includes(tool)) {
      await altClickAnn(idx, px, py);
      drawAltOverlay();
      return;
    }
    if (tool === 'select' || tool === 'editannot' || tool === 'textsel') {
      const hit = hitTestPage(idx, px, py);
      selectedId = hit ? hit.id : null;
      multiSel.clear();
      if (hit) { pushHistory(); drag = { kind: 'move', ann: hit, last: [px, py], moved: false, idx }; }
      drawAltOverlay(); updateProps();
      if (hit) status('已選取第 ' + (idx + 1) + ' 頁註解，可拖曳移動、右側改屬性');
      return;
    }
    if (ALT_DRAG_TOOLS.includes(tool)) {
      drag = { kind: 'draw', tool, idx, start: [px, py], points: [[px, py]] };
    }
  });
  ov2.addEventListener('pointermove', (e) => {
    if (!drag) return;
    if (drag.kind === 'pan') {
      drag.scroller.scrollLeft = drag.sl - (e.clientX - drag.x);
      drag.scroller.scrollTop = drag.st - (e.clientY - drag.y);
      return;
    }
    const { px, py } = pos(e);
    const o = opts();
    if (drag.kind === 'move') {
      const dx = px - drag.last[0], dy = py - drag.last[1];
      if (dx || dy) {
        translateAnn(drag.ann, dx, dy);
        drag.last = [px, py]; drag.moved = true;
        drawAltOverlay();
      }
      return;
    }
    if (drag.kind === 'draw') {
      drag.points.push([px, py]);
      const r = rectFromDrag(drag.start, [px, py]);
      if (drag.tool === 'line' || drag.tool === 'arrow')
        altDraft = { type: drag.tool, points: [drag.start, [px, py]], color: o.color,
          lineWidth: o.lineWidth, opacity: o.opacity, arrowStyle: o.arrowStyle,
          fill: o.fill, fillOpacity: o.fillOpacity };
      else if (drag.tool === 'freehand')
        altDraft = { type: 'freehand', points: drag.points, color: o.color,
          lineWidth: o.lineWidth, opacity: o.opacity };
      else if (drag.tool.startsWith('field'))
        altDraft = { type: 'formfield', fieldType: 'text', name: '欄位', ...r };
      else
        altDraft = { type: drag.tool === 'highlight' || drag.tool === 'underline' ||
            drag.tool === 'strikethrough' ? drag.tool : drag.tool,
          ...r, rects: [r], color: drag.tool === 'highlight' ? '#ffee58' : o.color,
          lineWidth: o.lineWidth, opacity: o.opacity, fill: o.fill, fillOpacity: o.fillOpacity };
      drawAltOverlay();
    }
  });
  ov2.addEventListener('pointerup', async (e) => {
    if (!drag) return;
    const d = drag; drag = null;
    const { px, py } = pos(e);
    if (d.kind === 'move') {
      if (!d.moved) undoStack.pop();
      drawAltOverlay(); updateProps();
      return;
    }
    if (d.kind !== 'draw') return;
    altDraft = null;
    const r = rectFromDrag(d.start, [px, py]);
    if (d.tool === 'crop') {
      pushHistory();
      pages[d.idx].crop = { x: r.x, y: r.y, w: r.w, h: r.h };
      status('已設定第 ' + (d.idx + 1) + ' 頁裁切框，另存時生效');
      drawAltOverlay();
      return;
    }
    if (d.tool === 'snapshot') { status('快照請在主區頁面框選'); drawAltOverlay(); return; }
    if ((d.tool === 'line' || d.tool === 'arrow'))
      await altCreateAnn(d.idx, d.tool, { points: [d.start, [px, py]] });
    else if (d.tool === 'freehand')
      await altCreateAnn(d.idx, 'freehand', { points: d.points });
    else if (r.w >= 4 && r.h >= 4)
      await altCreateAnn(d.idx, d.tool, { rect: r });
    drawAltOverlay();
  });
}
/* 右頁註解預覽（#13 部分）：雙頁/分割右頁也要看得到註解，不再是空白頁。
   座標以未旋轉頁面為準；旋轉頁用近似換算。 */
function drawSecondPageAnns(pg, vs, cssW, cssH, dpr) {
  const c = $('#overlay2');
  if (!c) return;
  c.width = cssW * dpr; c.height = cssH * dpr;
  c.style.width = cssW + 'px'; c.style.height = cssH + 'px';
  const ctx = c.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, cssW, cssH);
  const k = scale, H = vs.baseH;
  const X = x => x * k, Y = y => (H - y) * k;
  (pg.anns || []).forEach(a => {
    ctx.save();
    ctx.globalAlpha = a.opacity == null ? 0.9 : a.opacity;
    ctx.strokeStyle = a.color || '#d32f2f';
    ctx.fillStyle = a.color || '#ffeb3b';
    ctx.lineWidth = Math.max(1, (a.lineWidth || 2) * k);
    if (a.type === 'highlight' && a.rects) {
      a.rects.forEach(r => ctx.fillRect(X(r.x), Y(r.y + r.h), r.w * k, r.h * k));
    } else if (['rect', 'ellipse', 'cloud'].includes(a.type) && a.w) {
      if (a.type === 'ellipse') { ctx.beginPath(); ctx.ellipse(X(a.x + a.w / 2), Y(a.y + a.h / 2), a.w * k / 2, a.h * k / 2, 0, 0, 7); ctx.stroke(); }
      else ctx.strokeRect(X(a.x), Y(a.y + a.h), a.w * k, a.h * k);
    } else if (['line', 'arrow', 'freehand', 'polyline', 'polygon'].includes(a.type) && a.points && a.points.length > 1) {
      ctx.beginPath();
      a.points.forEach((pt, i) => i ? ctx.lineTo(X(pt[0]), Y(pt[1])) : ctx.moveTo(X(pt[0]), Y(pt[1])));
      if (a.type === 'polygon') ctx.closePath();
      ctx.stroke();
    } else if (['text', 'typewriter', 'textblock', 'cover'].includes(a.type) && a.text) {
      ctx.fillStyle = a.color || '#000';
      ctx.font = ((a.size || 14) * k) + 'px "Noto Sans TC", sans-serif';
      String(a.text).split('\n').forEach((line, li) =>
        ctx.fillText(line, X(a.x), Y((a.yTop != null ? a.yTop : a.y + (a.h || 0)) - (a.size || 14) - li * (a.size || 14) * 1.3)));
    } else if (a.type === 'note') {
      ctx.fillStyle = '#f9a825';
      ctx.fillRect(X(a.x), Y(a.y + 24), 24 * k, 24 * k);
    } else if (a.w && a.h && a.x != null && a.y != null) {
      ctx.setLineDash([4, 3]);
      ctx.strokeRect(X(a.x), Y(a.y + a.h), a.w * k, a.h * k);
    }
    ctx.restore();
  });
}
function loadImage(dataUrl) {
  return new Promise((resolve, reject) => {
    let img = imgCache.get(dataUrl);
    if (img && img.complete && img.naturalWidth) return resolve(img);
    img = new Image();
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = dataUrl;
    imgCache.set(dataUrl, img);
  });
}
async function renderPageToCanvas(pg, renderScale) {
  const vs = pageViewSize(pg);
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(vs.w * renderScale);
  canvas.height = Math.round(vs.h * renderScale);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
  if (pg.imageDataUrl) {
    const img = await loadImage(pg.imageDataUrl);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  } else if (!pg.blank) {
    const page = await sources[pg.src].doc.getPage(pg.srcIndex + 1);
    const vp = page.getViewport({ scale: renderScale, rotation: vs.rot });
    await page.render({ canvasContext: ctx, viewport: vp }).promise;
  }
  return { canvas, vs };
}

function annBBox(a) {
  if (a.rects && a.rects.length) {
    const xs = a.rects.flatMap(r => [r.x, r.x + r.w]), ys = a.rects.flatMap(r => [r.y, r.y + r.h]);
    return { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
  }
  if (a.points && a.points.length) {
    const xs = a.points.map(p => p[0]), ys = a.points.map(p => p[1]);
    let b = { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
    if (a.type === 'callout') b = { x: Math.min(b.x, a.x), y: Math.min(b.y, a.y), w: Math.max(b.x + b.w, a.x + a.w) - Math.min(b.x, a.x), h: Math.max(b.y + b.h, a.y + a.h) - Math.min(b.y, a.y) };
    return b;
  }
  if (a.type === 'text' || a.type === 'typewriter') {
    const lines = String(a.text || '').split('\n');
    const h = lines.length * (a.size || 16) * (a.lineSpacing || 1.35);
    return { x: a.x, y: a.yTop - h, w: a.w || 300, h };
  }
  if (a.type === 'attachment') return { x: a.x, y: a.y, w: 22, h: 22 };
  return { x: a.x, y: a.y, w: a.w || 50, h: a.h || 30 };
}
function translateAnn(a, dx, dy) {
  if (a.rects) a.rects = a.rects.map(r => ({ ...r, x: r.x + dx, y: r.y + dy }));
  if (a.points) a.points = a.points.map(p => [p[0] + dx, p[1] + dy]);
  if (a.x != null && !(a.points && a.type !== 'callout')) a.x += dx;
  if (a.type === 'text' || a.type === 'typewriter') a.yTop += dy;
  else if (a.y != null && !(a.points && a.type !== 'callout')) a.y += dy;
}

let draftAnn = null;
function drawOverlay() {
  const overlay = $('#overlay');
  if (!pages.length || !curDims) return;
  const dpr = window.devicePixelRatio || 1;
  const ctx = overlay.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, overlay.width, overlay.height);
  if (rulersOn) drawRulers(ctx);
  drawGuides(ctx);
  drawWatermarkPreview(ctx);
  const anns = curPage().anns.concat(draftAnn ? [draftAnn] : []);
  for (const a of anns) drawAnn(ctx, a);
  const selIds = new Set(multiSel);
  if (selectedId != null) selIds.add(selectedId);
  selIds.forEach(id => {
    const sel = curPage().anns.find(a => a.id === id);
    if (!sel) return;
    const b = annBBox(sel);
    const corners = [[b.x, b.y], [b.x + b.w, b.y], [b.x + b.w, b.y + b.h], [b.x, b.y + b.h]]
      .map(p => pdfToView(p[0], p[1]));
    ctx.save();
    ctx.strokeStyle = '#2f6fed'; ctx.setLineDash([6, 4]); ctx.lineWidth = 1.5;
    ctx.beginPath();
    corners.forEach((c, i) => i ? ctx.lineTo(c[0], c[1]) : ctx.moveTo(c[0], c[1]));
    ctx.closePath(); ctx.stroke();
    ctx.restore();
  });
  if (curPage().crop) {
    const c = curPage().crop;
    const p1 = pdfToView(c.x, c.y + c.h), p2 = pdfToView(c.x + c.w, c.y);
    ctx.save();
    ctx.strokeStyle = '#e65100'; ctx.setLineDash([8, 5]); ctx.lineWidth = 2;
    ctx.strokeRect(Math.min(p1[0], p2[0]), Math.min(p1[1], p2[1]), Math.abs(p2[0] - p1[0]), Math.abs(p2[1] - p1[1]));
    ctx.restore();
  }
}
function drawGuides(ctx) {
  if (!guides.v.length && !guides.h.length) return;
  const w = $('#overlay').clientWidth, h = $('#overlay').clientHeight;
  ctx.save(); ctx.strokeStyle = 'rgba(0,150,200,.85)'; ctx.lineWidth = 1; ctx.setLineDash([6, 4]);
  guides.v.forEach(x => { const vx = pdfToView(x, 0)[0]; ctx.beginPath(); ctx.moveTo(vx, 0); ctx.lineTo(vx, h); ctx.stroke(); });
  guides.h.forEach(y => { const vy = pdfToView(0, y)[1]; ctx.beginPath(); ctx.moveTo(0, vy); ctx.lineTo(w, vy); ctx.stroke(); });
  ctx.restore();
}
function snapToGuides(a) {
  if (!guides.v.length && !guides.h.length) return;
  const b = annBBox(a), tol = 6 / Math.max(scale, 0.2);
  guides.v.forEach(x => { [b.x, b.x + b.w / 2, b.x + b.w].forEach(edge => {
    if (Math.abs(edge - x) < tol) translateAnn(a, x - edge, 0); }); });
  guides.h.forEach(y => { [b.y, b.y + b.h / 2, b.y + b.h].forEach(edge => {
    if (Math.abs(edge - y) < tol) translateAnn(a, 0, y - edge); }); });
}
function drawRulers(ctx) {
  const w = $('#overlay').clientWidth, h = $('#overlay').clientHeight;
  ctx.save();
  ctx.strokeStyle = 'rgba(47,111,237,.18)'; ctx.lineWidth = 1;
  const step = 50 * scale / 1.2;
  for (let x = 0; x < w; x += step) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, h); ctx.stroke(); }
  for (let y = 0; y < h; y += step) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(w, y); ctx.stroke(); }
  ctx.fillStyle = 'rgba(47,111,237,.85)'; ctx.font = '10px sans-serif';
  for (let x = 0, i = 0; x < w; x += step, i++) ctx.fillText(String(i * 50), x + 2, 11);
  for (let y = 0, i = 0; y < h; y += step, i++) ctx.fillText(String(i * 50), 2, y + 11);
  ctx.restore();
}
function drawWatermarkPreview(ctx) {
  const wm = extras.watermark;
  if (!wm || !wm.text) return;
  const w = $('#overlay').clientWidth, h = $('#overlay').clientHeight;
  ctx.save();
  ctx.globalAlpha = wm.opacity == null ? 0.18 : wm.opacity;
  ctx.fillStyle = wm.color || '#888';
  ctx.font = 'bold ' + (wm.size || 48) * scale + 'px "Microsoft JhengHei",sans-serif';
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  const draw = (cx, cy) => {
    ctx.save(); ctx.translate(cx, cy); ctx.rotate(-(wm.rotation == null ? 45 : wm.rotation) * Math.PI / 180);
    ctx.fillText(wm.text, 0, 0); ctx.restore();
  };
  if (wm.tile) { for (let y = 100; y < h; y += 220 * scale) for (let x = 140; x < w; x += 320 * scale) draw(x, y); }
  else draw(w / 2, h / 2);
  ctx.restore();
  const hf = extras.headerFooter;
  if (hf) {
    ctx.save();
    ctx.fillStyle = hf.color || '#555';
    ctx.font = (hf.size || 11) * scale + 'px "Microsoft JhengHei",sans-serif';
    const put = (tpl, y, align) => {
      if (!tpl) return;
      const text = window.ExportCore.formatPageText(tpl, current + 1, pages.length, hf);
      ctx.textAlign = align;
      ctx.fillText(text, align === 'left' ? 36 * scale : align === 'right' ? w - 36 * scale : w / 2, y);
    };
    put(hf.headerLeft, 30 * scale, 'left'); put(hf.headerCenter, 30 * scale, 'center'); put(hf.headerRight, 30 * scale, 'right');
    put(hf.footerLeft, h - 24 * scale, 'left'); put(hf.footerCenter, h - 24 * scale, 'center'); put(hf.footerRight, h - 24 * scale, 'right');
    ctx.restore();
  }
}

function drawAnn(ctx, a) {
  const rotRad = (curDims.rot || 0) * Math.PI / 180;
  ctx.save();
  if (a.blendMode && a.blendMode !== 'Normal')
    ctx.globalCompositeOperation = a.blendMode.charAt(0).toLowerCase() + a.blendMode.slice(1);
  ctx.globalAlpha = a.opacity == null ? 1 : a.opacity;
  ctx.strokeStyle = a.color || '#d32f2f';
  ctx.fillStyle = a.color || '#d32f2f';
  ctx.lineWidth = (a.lineWidth || 2) * Math.max(scale, 0.6);
  const poly = (pts, fill, alpha) => {
    ctx.beginPath();
    pts.forEach((p, i) => { const v = pdfToView(p[0], p[1]); i ? ctx.lineTo(v[0], v[1]) : ctx.moveTo(v[0], v[1]); });
    ctx.closePath();
    if (fill) { const old = ctx.globalAlpha; ctx.globalAlpha = alpha * old; ctx.fill(); ctx.globalAlpha = old; }
    else ctx.stroke();
  };
  const rectPts = (r) => { r = r || a; return [[r.x, r.y], [r.x + r.w, r.y], [r.x + r.w, r.y + r.h], [r.x, r.y + r.h]]; };
  const textAt = (text, x, yTop, size, color, maxW, rich) => {
    rich = rich || {};
    const v = pdfToView(x, yTop);
    ctx.save();
    ctx.translate(v[0], v[1]); ctx.rotate(rotRad);
    ctx.fillStyle = color; ctx.textBaseline = 'top';
    ctx.font = (rich.bold ? 'bold ' : '') + (size * scale) + 'px "Microsoft JhengHei","Noto Sans TC",sans-serif';
    const lines = maxW ? wrapCanvas(ctx, text, maxW * scale) : String(text || '').split('\n');
    if (rich.bg && maxW) { ctx.fillStyle = rich.bg; ctx.fillRect(-3, -3, maxW * scale + 6, lines.length * size * (rich.lineSpacing || 1.35) * scale + 6); ctx.fillStyle = color; }
    lines.forEach((ln, i) => {
      let lx = 0;
      if (maxW && rich.align === 'center') lx = Math.max(0, (maxW * scale - ctx.measureText(ln).width) / 2);
      if (maxW && rich.align === 'right') lx = Math.max(0, maxW * scale - ctx.measureText(ln).width);
      ctx.fillText(ln, lx, i * size * (rich.lineSpacing || 1.35) * scale);
    });
    ctx.restore();
  };
  const lineSeg = (p, q) => {
    const v0 = pdfToView(p[0], p[1]), v1 = pdfToView(q[0], q[1]);
    ctx.beginPath(); ctx.moveTo(v0[0], v0[1]); ctx.lineTo(v1[0], v1[1]); ctx.stroke();
  };
  const fillAlpha = a.fillOpacity == null ? 0.5 : a.fillOpacity;
  const arrowHead = (tip, ang, style) => {
    const head = (12 + (a.lineWidth || 2) * 3) * scale;
    const p1 = [tip[0] - head * Math.cos(ang - Math.PI / 6),
                tip[1] - head * Math.sin(ang - Math.PI / 6)];
    const p2 = [tip[0] - head * Math.cos(ang + Math.PI / 6),
                tip[1] - head * Math.sin(ang + Math.PI / 6)];
    ctx.beginPath();
    ctx.moveTo(tip[0], tip[1]); ctx.lineTo(p1[0], p1[1]); ctx.lineTo(p2[0], p2[1]);
    ctx.closePath();
    if (style === 'hollow') {
      if (a.fill) {
        const old = ctx.globalAlpha, oldFill = ctx.fillStyle;
        ctx.fillStyle = a.fill; ctx.globalAlpha = old * fillAlpha;
        ctx.fill(); ctx.globalAlpha = old; ctx.fillStyle = oldFill;
      }
      ctx.stroke();
    } else if (style === 'open') {
      ctx.beginPath();
      ctx.moveTo(p1[0], p1[1]); ctx.lineTo(tip[0], tip[1]); ctx.lineTo(p2[0], p2[1]);
      ctx.stroke();
    } else ctx.fill();
  };
  switch (a.type) {
    case 'text': case 'typewriter':
      textAt(a.text, a.x, a.yTop, a.size || 16, a.color || '#000', a.type === 'typewriter' ? 0 : a.w,
        { bold: a.bold, align: a.align, lineSpacing: a.lineSpacing, bg: a.bg });
      break;
    case 'textblock': {
      if (a.cover !== false) {
        const [cx, cy] = pdfToView(a.x - 2, a.y + a.h + 3);
        ctx.fillStyle = a.bg || '#ffffff';
        ctx.fillRect(cx, cy, (a.w + 4) * scale, (a.h + 6) * scale);
      }
      textAt(a.text, a.x, a.y + a.h - (a.size || 14) * 0.25, a.size || 14, a.color || '#000', a.w,
        { bold: a.bold, align: a.align, lineSpacing: a.lineHeight });
      break;
    }
    case 'cover':
      ctx.fillStyle = a.bg || '#fff'; poly(rectPts(), true, 1);
      textAt(a.text, a.x + 2, a.y + a.h - 2, a.size || 14, a.color || '#000', a.w - 4, { bold: a.bold });
      break;
    case 'highlight':
      (a.rects || [a]).forEach(r => poly(rectPts(r), true, 0.35));
      break;
    case 'underline': case 'strikethrough':
      (a.rects || [a]).forEach(r => {
        const yy = a.type === 'underline' ? r.y + 1 : r.y + r.h * 0.45;
        lineSeg([r.x, yy], [r.x + r.w, yy]);
      });
      break;
    case 'rect':
      if (a.fill) { ctx.fillStyle = a.fill; poly(rectPts(), true, fillAlpha); ctx.fillStyle = a.color || '#d32f2f'; }
      poly(rectPts(), false);
      break;
    case 'ellipse': {
      const c = pdfToView(a.x + a.w / 2, a.y + a.h / 2);
      ctx.beginPath();
      ctx.ellipse(c[0], c[1], Math.abs(a.w * scale / 2), Math.abs(a.h * scale / 2), rotRad, 0, Math.PI * 2);
      if (a.fill) { ctx.fillStyle = a.fill; ctx.globalAlpha *= fillAlpha; ctx.fill(); ctx.globalAlpha = a.opacity == null ? 1 : a.opacity; ctx.fillStyle = a.color || '#d32f2f'; }
      ctx.stroke();
      break;
    }
    case 'polygon': case 'polyline': {
      if (a.type === 'polygon' && a.fill && a.points.length > 2) {
        ctx.fillStyle = a.fill; poly(a.points, true, fillAlpha);
        ctx.fillStyle = a.color || '#d32f2f';
      }
      const seq = a.type === 'polygon' && a.points.length > 2 ? a.points.concat([a.points[0]]) : a.points;
      for (let i = 1; i < seq.length; i++) lineSeg(seq[i - 1], seq[i]);
      break;
    }
    case 'cloud': {
      if (a.fill) { ctx.fillStyle = a.fill; poly(rectPts(), true, fillAlpha); ctx.fillStyle = a.color || '#d32f2f'; }
      const corners = rectPts().concat([rectPts()[0]]);
      for (let s = 0; s < 4; s++) {
        const p0 = corners[s], p1 = corners[s + 1];
        const len = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]);
        const n = Math.max(2, Math.round(len / 14));
        const nx = -(p1[1] - p0[1]) / (len || 1), ny = (p1[0] - p0[0]) / (len || 1);
        let prev = p0;
        for (let k = 1; k <= n; k++) {
          const t = k / n, bump = k % 2 ? 4 : 0;
          const cur = [p0[0] + (p1[0] - p0[0]) * t + nx * bump, p0[1] + (p1[1] - p0[1]) * t + ny * bump];
          lineSeg(prev, cur); prev = cur;
        }
      }
      break;
    }
    case 'line': case 'arrow': {
      const v0 = pdfToView(a.points[0][0], a.points[0][1]);
      const v1 = pdfToView(a.points[1][0], a.points[1][1]);
      const style = a.type === 'arrow' ? (a.arrowStyle || 'open') : 'line';
      const ang = Math.atan2(v1[1] - v0[1], v1[0] - v0[0]);
      const len = Math.hypot(v1[0] - v0[0], v1[1] - v0[1]) || 1;
      if (style === 'thick') {
        // 粗箭頭：箭身+箭頭一體多邊形
        const head = Math.min(len * 0.45, (16 + (a.lineWidth || 2) * 5) * scale);
        const hw = Math.max(6 * scale, (a.lineWidth || 2) * 2.2 * scale);
        const sw = hw * 0.42;
        const ux = Math.cos(ang), uy = Math.sin(ang), nx = -uy, ny = ux;
        const base = [v1[0] - ux * head, v1[1] - uy * head];
        const pts = [
          [v0[0] + nx * sw, v0[1] + ny * sw],
          [base[0] + nx * sw, base[1] + ny * sw],
          [base[0] + nx * hw, base[1] + ny * hw],
          v1,
          [base[0] - nx * hw, base[1] - ny * hw],
          [base[0] - nx * sw, base[1] - ny * sw],
          [v0[0] - nx * sw, v0[1] - ny * sw]
        ];
        ctx.beginPath();
        pts.forEach((q, i) => i ? ctx.lineTo(q[0], q[1]) : ctx.moveTo(q[0], q[1]));
        ctx.closePath();
        if (a.fill) {
          const old = ctx.globalAlpha;
          ctx.fillStyle = a.fill; ctx.globalAlpha = old * Math.max(fillAlpha, 0.85);
          ctx.fill(); ctx.globalAlpha = old; ctx.fillStyle = a.color || '#d32f2f';
        } else ctx.fill();
        ctx.stroke();
      } else if (style === 'curved') {
        const mx = (v0[0] + v1[0]) / 2, my = (v0[1] + v1[1]) / 2;
        const bend = len * 0.28;
        const cxp = mx - Math.sin(ang) * bend, cyp = my + Math.cos(ang) * bend;
        ctx.beginPath(); ctx.moveTo(v0[0], v0[1]);
        ctx.quadraticCurveTo(cxp, cyp, v1[0], v1[1]); ctx.stroke();
        arrowHead(v1, Math.atan2(v1[1] - cyp, v1[0] - cxp), 'solid');
      } else {
        lineSeg(a.points[0], a.points[1]);
        if (a.type === 'arrow') {
          arrowHead(v1, ang, style);
          if (style === 'double') arrowHead(v0, ang + Math.PI, 'solid');
        }
      }
      break;
    }
    case 'freehand':
      ctx.beginPath();
      a.points.forEach((p, i) => { const v = pdfToView(p[0], p[1]); i ? ctx.lineTo(v[0], v[1]) : ctx.moveTo(v[0], v[1]); });
      ctx.lineJoin = 'round'; ctx.lineCap = 'round'; ctx.stroke();
      break;
    case 'freehighlight': {
      ctx.beginPath();
      a.points.forEach((p, i) => { const v = pdfToView(p[0], p[1]); i ? ctx.lineTo(v[0], v[1]) : ctx.moveTo(v[0], v[1]); });
      ctx.lineJoin = 'round'; ctx.lineCap = 'round';
      ctx.lineWidth = (a.lineWidth || 14) * scale;
      ctx.globalAlpha = 0.35 * (a.opacity == null ? 1 : a.opacity);
      ctx.stroke();
      break;
    }
    case 'proof': {
      const mark = window.V9Core ? window.V9Core.proofMarkText(a) : (a.text || '');
      if (a.proofType === 'insert') {
        lineSeg([a.x - 5, a.y], [a.x, a.y + 10]); lineSeg([a.x, a.y + 10], [a.x + 5, a.y]);
      } else {
        poly(rectPts(), false);
        lineSeg([a.x, a.y + (a.h || 12) / 2], [a.x + (a.w || 40), a.y + (a.h || 12) / 2]);
      }
      if (mark) textAt(mark, a.x + 6, a.y + (a.h || 12) + (a.size || 12) + 2, a.size || 12, a.color || '#c62828', 260, { bg: '#ffffff' });
      break;
    }
    case 'note':
      ctx.fillStyle = a.bg || '#fff59d'; poly(rectPts(), true, 1);
      ctx.strokeStyle = '#d9b310'; ctx.lineWidth = 1; poly(rectPts(), false);
      textAt(a.text, a.x + 6, a.y + a.h - 4, a.size || 12, '#333', a.w - 12);
      break;
    case 'callout':
      if (a.points && a.points[0]) lineSeg(a.points[0], [a.x, a.y + a.h / 2]);
      ctx.fillStyle = '#fff'; poly(rectPts(), true, 1);
      ctx.strokeStyle = a.color || '#d32f2f'; poly(rectPts(), false);
      textAt(a.text, a.x + 6, a.y + a.h - 4, a.size || 12, a.color || '#000', a.w - 12);
      break;
    case 'stamp': {
      if (a.dataUrl) { drawImageAnn(ctx, a, rotRad); break; }
      ctx.lineWidth = 2.5 * scale; poly(rectPts(), false);
      const lines = String(a.text || '').split('\n');
      const size = a.size || 18;
      const v = pdfToView(a.x + a.w / 2, a.y + a.h / 2);
      ctx.save(); ctx.translate(v[0], v[1]); ctx.rotate(rotRad);
      ctx.fillStyle = a.color || '#d32f2f'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.font = 'bold ' + (size * scale) + 'px "Microsoft JhengHei","Noto Sans TC",sans-serif';
      lines.forEach((ln, i) => ctx.fillText(ln, 0, (i - (lines.length - 1) / 2) * size * 1.25 * scale));
      ctx.restore();
      break;
    }
    case 'placeholder':
      ctx.setLineDash([6, 4]); ctx.strokeStyle = a.color || '#2f6fed'; poly(rectPts(), false); ctx.setLineDash([]);
      textAt(a.text || '請在此簽名', a.x + 6, a.y + a.h - 4, a.size || 12, a.color || '#2f6fed', a.w - 12);
      break;
    case 'measure': {
      for (let i = 1; i < a.points.length; i++) lineSeg(a.points[i - 1], a.points[i]);
      if (a.closed && a.points.length > 2) lineSeg(a.points[a.points.length - 1], a.points[0]);
      a.points.forEach(p => { const v = pdfToView(p[0], p[1]); ctx.beginPath(); ctx.arc(v[0], v[1], 3, 0, 7); ctx.fill(); });
      if (a.text) {
        const lx = a.points.reduce((s, q) => s + q[0], 0) / a.points.length;
        const ly = a.points.reduce((s, q) => s + q[1], 0) / a.points.length;
        textAt(a.text, lx, ly + 14, 11, a.color || '#c62828', 0, { bg: '#ffffff' });
      }
      break;
    }
    case 'redact':
      ctx.fillStyle = 'rgba(0,0,0,.85)'; poly(rectPts(), true, 1);
      ctx.strokeStyle = '#c62828'; ctx.setLineDash([5, 4]); poly(rectPts(), false); ctx.setLineDash([]);
      break;
    case 'link':
      ctx.fillStyle = 'rgba(47,111,237,.15)'; poly(rectPts(), true, 1);
      ctx.strokeStyle = '#2f6fed'; poly(rectPts(), false);
      textAt(a.url ? '🔗 ' + a.url : '🔗 第 ' + ((a.targetPage || 0) + 1) + ' 頁', a.x + 2, a.y + a.h, 10, '#2f6fed', a.w);
      break;
    case 'formfield': {
      ctx.fillStyle = 'rgba(255,213,79,.35)'; poly(rectPts(), true, 1);
      ctx.strokeStyle = '#ef6c00'; ctx.lineWidth = 1.5; poly(rectPts(), false);
      const label = a.fieldType === 'checkbox' ? '☑ ' + a.name
        : a.fieldType === 'dropdown' ? '▾ ' + a.name
        : a.fieldType === 'radiogroup' ? '◉ ' + a.name + ':' + (a.option || '')
        : a.fieldType === 'listbox' ? '☰ ' + a.name
        : a.fieldType === 'signature' ? '✍ 簽名欄位：' + a.name
        : a.fieldType === 'button' ? '🔘 ' + (a.defaultValue || a.name)
        : '✎ ' + a.name;
      textAt(label, a.x + 3, a.y + a.h - 2, Math.min(12, a.h - 2), '#e65100', a.w - 6);
      break;
    }
    case 'attachment':
      ctx.fillStyle = '#ffd54f'; poly([[a.x, a.y], [a.x + 22, a.y], [a.x + 22, a.y + 22], [a.x, a.y + 22]], true, 1);
      textAt('附', a.x + 4, a.y + 20, 12, '#333', 0);
      break;
    case 'image': case 'signature':
      drawImageAnn(ctx, a, rotRad);
      break;
    case 'imageedit':
      if (a.orig) { ctx.fillStyle = '#fff'; const v0 = pdfToView(a.orig.x, a.orig.y + a.orig.h); ctx.fillRect(v0[0], v0[1], a.orig.w * scale, a.orig.h * scale); }
      if (a.dataUrl) drawImageAnn(ctx, a, rotRad);
      break;
    case 'barcode': {
      try {
        const enc = (a.modules && a.modules.length) ? { kind: 'linear', modules: a.modules } : window.BarcodeCore.encode(a.format || 'qr', a.text || '');
        const tl = pdfToView(a.x, a.y + a.h);
        ctx.fillStyle = '#fff'; ctx.fillRect(tl[0], tl[1], a.w * scale, a.h * scale);
        ctx.fillStyle = '#000';
        if (enc.kind === 'qr') {
          const n = enc.rows.length, cell = Math.min(a.w, a.h) / (n + 4) * scale;
          const ox = tl[0] + (a.w * scale - cell * n) / 2, oy = tl[1] + (a.h * scale - cell * n) / 2;
          enc.rows.forEach((row, r) => row.forEach((v, c) => {
            if (v) ctx.fillRect(ox + c * cell, oy + r * cell, cell + 0.5, cell + 0.5);
          }));
        } else {
          const mw = a.w * scale / (enc.modules.length + 20);
          const textH = a.showText === false ? 0 : Math.min(16, a.h * 0.22) * scale;
          enc.modules.forEach((v, i) => {
            if (v) ctx.fillRect(tl[0] + (10 + i) * mw, tl[1], mw + 0.5, a.h * scale - textH);
          });
          if (textH) {
            ctx.font = Math.min(12 * scale, textH) + 'px sans-serif';
            ctx.textAlign = 'center';
            ctx.fillText(enc.text, tl[0] + a.w * scale / 2, tl[1] + a.h * scale - 2);
            ctx.textAlign = 'left';
          }
        }
      } catch (e) { /* 內容不合法時不畫 */ }
      break;
    }
  }
  ctx.restore();
}
function drawImageAnn(ctx, a, rotRad) {
  let img = imgCache.get(a.dataUrl);
  if (!img) {
    img = new Image();
    img.onload = () => drawOverlay();
    img.src = a.dataUrl;
    imgCache.set(a.dataUrl, img);
  }
  if (img.complete && img.naturalWidth) {
    const v = pdfToView(a.x, a.y + a.h);
    ctx.save(); ctx.translate(v[0], v[1]); ctx.rotate(rotRad + (a.rotation || 0) * Math.PI / 180);
    ctx.drawImage(img, 0, 0, a.w * scale, a.h * scale);
    ctx.restore();
  }
}
function wrapCanvas(ctx, text, maxW) {
  const out = [];
  String(text || '').split('\n').forEach(para => {
    if (!para) { out.push(''); return; }
    let line = '';
    for (const ch of para) {
      if (ctx.measureText(line + ch).width > maxW && line) { out.push(line); line = ch; }
      else line += ch;
    }
    out.push(line);
  });
  return out;
}

/* ---------- 縮圖 ---------- */
let thumbObserver = null;
function buildThumbs() {
  const box = $('#side-thumbs');
  box.innerHTML = '';
  if (thumbObserver) thumbObserver.disconnect();
  thumbObserver = new IntersectionObserver(entries => {
    entries.forEach(en => {
      if (en.isIntersecting) { renderThumb(en.target); thumbObserver.unobserve(en.target); }
    });
  }, { root: box, rootMargin: '300px' });
  pages.forEach((pg, i) => {
    const div = document.createElement('div');
    div.className = 'thumb' + (i === current ? ' current' : '');
    div.draggable = true;
    div.dataset.index = i;
    div.innerHTML = '<canvas width="140" height="180"></canvas><div class="pnum">第 ' + (i + 1) + ' 頁</div>';
    div.addEventListener('click', () => goPage(i));
    div.addEventListener('dragstart', e => e.dataTransfer.setData('text/plain', String(i)));
    div.addEventListener('dragover', e => { e.preventDefault(); div.classList.add('dragover'); });
    div.addEventListener('dragleave', () => div.classList.remove('dragover'));
    div.addEventListener('drop', e => {
      e.preventDefault(); div.classList.remove('dragover');
      const from = parseInt(e.dataTransfer.getData('text/plain'), 10);
      if (isNaN(from) || from === i) return;
      pushHistory();
      const moved = pages.splice(from, 1)[0];
      pages.splice(i, 0, moved);
      current = i;
      refreshAll();
      status('頁面已移動到第 ' + (i + 1) + ' 頁');
    });
    box.appendChild(div);
    thumbObserver.observe(div);
  });
}
async function renderThumb(div) {
  const i = parseInt(div.dataset.index, 10);
  const pg = pages[i];
  if (!pg) return;
  const canvas = div.querySelector('canvas');
  const vs = pageViewSize(pg);
  const s = 140 / vs.w;
  canvas.width = 140; canvas.height = Math.max(30, Math.round(vs.h * s));
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
  try {
    if (pg.imageDataUrl) {
      const img = await loadImage(pg.imageDataUrl);
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    } else if (!pg.blank) {
      const page = await sources[pg.src].doc.getPage(pg.srcIndex + 1);
      const vp = page.getViewport({ scale: s, rotation: vs.rot });
      await page.render({ canvasContext: ctx, viewport: vp }).promise;
    }
  } catch (e) { /* ignore */ }
}

/* ---------- 書籤（可編輯） ---------- */
function renderOutline() {
  const box = $('#side-outline');
  box.innerHTML = '';
  const bms = extras.bookmarks || [];
  if (!bms.length) {
    box.innerHTML = '<p class="hint pad">這份文件沒有書籤。可用「組織 → 新增書籤」在目前頁新增。</p>';
    return;
  }
  let hideDepth = null;
  bms.forEach((bm, i) => {
    const depth = bm.depth || 0;
    if (hideDepth != null && depth > hideDepth) return;
    hideDepth = bm.collapsed ? depth : null;
    const hasKids = i + 1 < bms.length && (bms[i + 1].depth || 0) > depth;
    const div = document.createElement('div');
    div.className = 'outline-item' + (i === selectedBookmark ? ' selected' : '');
    div.dataset.bmIndex = i;
    div.style.paddingLeft = (10 + depth * 16) + 'px';
    const toggle = document.createElement('span');
    toggle.className = 'bm-toggle';
    toggle.textContent = hasKids ? (bm.collapsed ? '▶ ' : '▼ ') : '　';
    toggle.title = hasKids ? '展開/收合子書籤' : '';
    toggle.addEventListener('click', (e) => {
      e.stopPropagation();
      bm.collapsed = !bm.collapsed;
      renderOutline();
    });
    div.appendChild(toggle);
    div.appendChild(document.createTextNode(bm.title + '　（第 ' + (bm.page + 1) + ' 頁）' + (bm.actionUrl ? ' 🔗' : '')));
    div.addEventListener('click', () => { selectedBookmark = i; renderOutline(); goPage(bm.page); });
    box.appendChild(div);
  });
}

/* ---------- 文字擷取 / 搜尋 / 取代 ---------- */
async function pageText(pg) {
  if (pg.blank || pg.imageDataUrl) return { text: '', items: [] };
  const src = sources[pg.src];
  if (src.textCache.has(pg.srcIndex)) return src.textCache.get(pg.srcIndex);
  const page = await src.doc.getPage(pg.srcIndex + 1);
  const tc = await page.getTextContent();
  let text = '';
  const items = tc.items.map(it => {
    const start = text.length;
    text += it.str + ' ';
    return { str: it.str, start, end: start + it.str.length, transform: it.transform, width: it.width, height: it.height };
  });
  const data = { text, items };
  src.textCache.set(pg.srcIndex, data);
  return data;
}
async function pageLines(pg) {
  const { items } = await pageText(pg);
  const rows = Core2.itemsToRows(items.map(it => ({ str: it.str, transform: it.transform, width: it.width })));
  return rows.map(r => r.join(' ')).join('\n');
}
function searchOpts() {
  return { caseSensitive: $('#search-case').checked, wholeWord: $('#search-word').checked, regex: $('#search-regex').checked };
}
let lastSearch = []; // {pageIdx, match, items}
async function doSearch() {
  const q = $('#search-input').value;
  const box = $('#search-results');
  box.innerHTML = '';
  lastSearch = [];
  if (!q.trim() || !pages.length) return;
  let hits = 0;
  for (let i = 0; i < pages.length && hits < 300; i++) {
    const pg = pages[i];
    if (pg.blank || pg.imageDataUrl) continue;
    if (i % 25 === 0) $('#search-status').textContent = '搜尋中…第 ' + (i + 1) + ' / ' + pages.length + ' 頁';
    const { text, items } = await pageText(pg);
    const matches = Core2.findMatches(text, q, searchOpts());
    if (matches.error) { $('#search-status').textContent = matches.error; return; }
    for (const m of matches) {
      if (hits >= 300) break;
      hits++;
      const matchItems = items.filter(it => it.end > m.index && it.start < m.index + m.length);
      lastSearch.push({ pageIdx: i, match: m, items: matchItems, text });
      const snippet = text.slice(Math.max(0, m.index - 25), m.index + m.length + 25).replace(/\s+/g, ' ');
      const div = document.createElement('div');
      div.className = 'search-hit';
      div.innerHTML = '<b>第 ' + (i + 1) + ' 頁</b>　';
      div.appendChild(document.createTextNode('…' + snippet + '…'));
      const hit = lastSearch[lastSearch.length - 1];
      div.addEventListener('click', async () => { await goPage(hit.pageIdx); highlightItems(hit.items); });
      box.appendChild(div);
    }
  }
  $('#search-status').textContent = hits ? ('找到 ' + hits + ' 處' + (hits >= 300 ? '（只顯示前 300 處）' : '')) : '找不到「' + q + '」';
}
function itemRect(it) {
  const h = it.height || Math.abs(it.transform[3]) || 10;
  return { x: it.transform[4], y: it.transform[5] - h * 0.2, w: it.width, h: h * 1.2 };
}
function highlightRects(rects, cls) {
  const layer = $('#search-layer');
  layer.innerHTML = '';
  lastHighlight = rects && rects.length ? { rects, cls, page: current } : null;
  (rects || []).forEach(r => {
    const c1 = pdfToView(r.x, r.y + r.h), c2 = pdfToView(r.x + r.w, r.y);
    const div = document.createElement('div');
    div.className = cls;
    div.style.left = Math.min(c1[0], c2[0]) + 'px';
    div.style.top = Math.min(c1[1], c2[1]) + 'px';
    div.style.width = Math.abs(c2[0] - c1[0]) + 'px';
    div.style.height = Math.max(4, Math.abs(c2[1] - c1[1])) + 'px';
    layer.appendChild(div);
  });
}
function highlightItems(items) {
  highlightRects(items.map(itemRect), 'search-box');
}
async function replaceMatches(all) {
  const q = $('#search-input').value;
  const replacement = $('#replace-input').value;
  if (!q.trim()) { status('請先輸入搜尋文字'); return; }
  if (!lastSearch.length) await doSearch();
  if (!lastSearch.length) { status('沒有可取代的結果'); return; }
  const targets = all ? lastSearch.slice() : [lastSearch[0]];
  pushHistory();
  let count = 0;
  for (const hit of targets) {
    const pg = pages[hit.pageIdx];
    if (!pg || !hit.items.length) continue;
    // 只蓋命中詞範圍（依字元比例估算），不蓋整句（QA S1-3）
    const it = hit.items[0];
    const r = itemRect(it);
    // 真取代：整行舊文字自內容串流移除，寫回取代後的整行（v5）
    const lineText = it.str || '';
    const relIdx = Math.max(0, hit.match.index - it.start);
    const newLine = lineText.slice(0, relIdx) + replacement + lineText.slice(relIdx + hit.match.length);
    pg.anns.push({ id: uid++, type: 'cover', x: r.x - 1, y: r.y - 1,
      w: Math.max(r.w + 2, newLine.length * r.h * 0.55), h: r.h + 2,
      text: newLine, size: Math.max(8, r.h * 0.75), color: '#000000',
      eraseRect: { x: r.x - 1, y: r.y - 1, w: r.w + 2, h: r.h + 2 } });
    count++;
  }
  if (all) {
    lastSearch = [];
    $('#search-results').innerHTML = '<p class="hint">已全部取代，請重新搜尋</p>';
    $('#search-status').textContent = '';
  } else {
    lastSearch.shift();
    const next = lastSearch[0];
    if (next) { await goPage(next.pageIdx); highlightItems(next.items); }
  }
  drawOverlay(); buildAnnotList();
  status('已取代 ' + count + ' 處（真取代：另存時舊字自檔案底層移除）' +
    (all ? '' : '，剩 ' + lastSearch.length + ' 處'));
}

/* ---------- 表單面板 ---------- */
function allFieldDefs() {
  const defs = [];
  pages.forEach((pg, pi) => pg.anns.forEach(a => {
    if (a.type === 'formfield') defs.push({ ...a, page: pi, isNew: true });
  }));
  return defs;
}
/* #8 表單原地填寫：既有 AcroForm 欄位在頁面上產生對齊 widget 的輸入控件，
   與側欄表單面板共用 formValues，存檔走既有匯出路徑。僅選取工具時可互動，
   其他工具讓 overlay 接收拖曳。 */
function renderFormLayer() {
  const layer = $('#form-layer');
  if (!layer) return;
  layer.innerHTML = '';
  layer.style.pointerEvents = 'none'; // 控件個別開啟，避免空層擋住註解拖曳
  if (!pages.length) return;
  const pg = curPage();
  const src = sources[pg.src];
  if (!src || !src.fields) return;
  src.fields.forEach(f => {
    (f.widgets || []).forEach((w, wi) => {
      if (w.pageIndex !== pg.srcIndex) return;
      if (f.type === 'signature' || f.type === 'button') return;
      const [x1, y1] = pdfToView(w.x, w.y + w.h);
      const [x2, y2] = pdfToView(w.x + w.w, w.y);
      const left = Math.min(x1, x2), top = Math.min(y1, y2);
      const width = Math.max(14, Math.abs(x2 - x1)), height = Math.max(14, Math.abs(y2 - y1));
      let input;
      const curVal = formValues[pg.src] && f.name in formValues[pg.src]
        ? formValues[pg.src][f.name] : f.value;
      if (f.type === 'checkbox') {
        input = document.createElement('input');
        input.type = 'checkbox'; input.checked = !!curVal;
      } else if (f.type === 'radiogroup') {
        input = document.createElement('input');
        input.type = 'radio'; input.name = 'form-radio-' + pg.src + '-' + f.name;
        input.checked = curVal === (f.options || [])[wi];
      } else if ((f.type === 'dropdown' || f.type === 'optionlist') && f.options && f.options.length) {
        input = document.createElement('select');
        f.options.forEach(o => {
          const op = document.createElement('option');
          op.value = o; op.textContent = o; input.appendChild(op);
        });
        input.value = curVal || '';
      } else {
        input = document.createElement(f.multiline ? 'textarea' : 'input');
        if (!f.multiline) input.type = 'text';
        input.value = curVal || '';
        if (f.maxLength) input.maxLength = f.maxLength;
      }
      input.className = 'form-widget';
      input.style.pointerEvents = tool === 'select' ? 'auto' : 'none';
      input.dataset.field = f.name;
      input.title = f.name + (f.required ? '（必填）' : '');
      input.disabled = !!f.readOnly;
      input.style.left = left + 'px'; input.style.top = top + 'px';
      input.style.width = width + 'px'; input.style.height = height + 'px';
      input.style.fontSize = Math.max(10, Math.min(16, height * 0.62)) + 'px';
      ['pointerdown', 'mousedown', 'click', 'dblclick'].forEach(ev =>
        input.addEventListener(ev, e => e.stopPropagation()));
      input.addEventListener('change', () => {
        pushHistory();
        formValues[pg.src] = formValues[pg.src] || {};
        if (f.type === 'checkbox') formValues[pg.src][f.name] = input.checked;
        else if (f.type === 'radiogroup') formValues[pg.src][f.name] = (f.options || [])[wi];
        else formValues[pg.src][f.name] = input.value;
        buildFormPanel();
        status('表單欄位「' + f.name + '」已填寫，存檔時寫入');
      });
      layer.appendChild(input);
    });
  });
}
function buildFormPanel() {
  const box = $('#side-form');
  box.innerHTML = '';
  let total = 0;
  const addRow = (name, type, options, getVal, setVal, suffix) => {
    total++;
    const row = document.createElement('div');
    row.className = 'form-row';
    const label = document.createElement('label');
    label.textContent = name + (suffix || '');
    row.appendChild(label);
    let input;
    if (type === 'checkbox') {
      input = document.createElement('input');
      input.type = 'checkbox'; input.checked = !!getVal();
      input.addEventListener('change', () => { pushHistory(); setVal(input.checked); status('表單已修改，另存新檔時寫入'); });
    } else if (type === 'signature') {
      input = document.createElement('span'); input.className = 'hint';
      input.textContent = '簽名欄位（另存後以簽章功能簽署）';
    } else if ((type === 'dropdown' || type === 'optionlist' || type === 'listbox' || type === 'radiogroup') && options && options.length) {
      input = document.createElement('select');
      options.forEach(o => {
        const op = document.createElement('option');
        op.value = o; op.textContent = o;
        input.appendChild(op);
      });
      input.value = getVal() || '';
      input.addEventListener('change', () => { pushHistory(); setVal(input.value); status('表單已修改，另存新檔時寫入'); });
    } else {
      input = document.createElement('input');
      input.type = 'text'; input.value = getVal() || ''; input.placeholder = '在這裡填寫';
      input.addEventListener('change', () => { pushHistory(); setVal(input.value); status('表單已修改，另存新檔時寫入'); });
    }
    row.appendChild(input);
    box.appendChild(row);
  };
  sources.forEach((src, srcIdx) => {
    src.fields.forEach(f => {
      addRow(f.name, f.type, f.options,
        () => formValues[srcIdx] && formValues[srcIdx][f.name],
        v => { formValues[srcIdx] = formValues[srcIdx] || {}; formValues[srcIdx][f.name] = v; },
        sources.length > 1 ? '（' + src.name + '）' : '');
    });
  });
  const seen = new Set();
  allFieldDefs().forEach(d => {
    if (seen.has(d.name)) return;
    seen.add(d.name);
    addRow(d.name, d.fieldType === 'text' ? 'textfield' : d.fieldType, d.options,
      () => extras.newFieldValues[d.name] != null ? extras.newFieldValues[d.name] : d.defaultValue,
      v => {
        if (d.format && window.V7Core) v = window.V7Core.applyFormat(d.format, v);
        extras.newFieldValues[d.name] = v;
        /* v7 即時計算：重算所有有公式的新建欄位 */
        if (window.V7Core) {
          const vals = {};
          allFieldDefs().forEach(x => { vals[x.name] = extras.newFieldValues[x.name] != null ? extras.newFieldValues[x.name] : x.defaultValue; });
          let changed = false;
          allFieldDefs().forEach(x => {
            if (x.calcExpr) {
              const r = window.V7Core.evalCalc(x.calcExpr, vals);
              if (r != null && String(extras.newFieldValues[x.name]) !== String(r)) {
                extras.newFieldValues[x.name] = r; changed = true;
              }
            }
          });
          if (changed) buildFormPanel();
        }
      },
      '（新建欄位・第 ' + (d.page + 1) + ' 頁）');
  });
  if (!total) box.innerHTML = '<p class="hint pad">這份文件沒有表單欄位。可用「表單」分頁建立欄位，或「自動辨識表單」。</p>';
}

/* ---------- 註解清單 ---------- */
const ANN_LABEL = { text: '文字框', typewriter: '打字機', cover: '覆蓋改字', highlight: '螢光筆（拖曳選字標記）', underline: '底線（拖曳選字標記）', strikethrough: '刪除線（拖曳選字標記）',
  underline: '底線', strikethrough: '刪除線', note: '便利貼', callout: '引出線', stamp: '圖章',
  rect: '矩形', ellipse: '橢圓', line: '直線', arrow: '箭頭', polygon: '多邊形', polyline: '折線',
  cloud: '雲朵', freehand: '手繪', image: '圖片', signature: '簽名', link: '連結', formfield: '表單欄位',
  placeholder: '簽名提示框', measure: '測量', redact: '遮蔽標記', attachment: '附件註解', barcode: '條碼/QR', proof: '校對標記', freehighlight: '自由螢光' };
function buildAnnotList() {
  const box = $('#annot-list');
  if (!box) return;
  box.innerHTML = '';
  let total = 0;
  pages.forEach((pg, pi) => {
    pg.anns.forEach(a => {
      total++;
      const div = document.createElement('div');
      div.className = 'annot-item';
      div.innerHTML = '<b>第 ' + (pi + 1) + ' 頁・' + (ANN_LABEL[a.type] || a.type) + '</b> ';
      div.appendChild(document.createTextNode((a.text || a.name || a.url || '').slice(0, 40)));
      const del = document.createElement('button');
      del.textContent = '刪除'; del.style.float = 'right';
      del.addEventListener('click', e => {
        e.stopPropagation(); pushHistory();
        pg.anns = pg.anns.filter(x => x.id !== a.id);
        buildAnnotList(); drawOverlay();
      });
      div.appendChild(del);
      div.addEventListener('click', async () => { await goPage(pi); selectedId = a.id; drawOverlay(); updateProps(); });
      box.appendChild(div);
    });
  });
  if (!total) box.innerHTML = '<p class="hint pad">尚無註解。</p>';
}

/* ---------- 屬性面板 ---------- */
function selectedAnn() {
  if (!pages.length || selectedId == null) return null;
  for (const pg of pages) {
    const found = (pg.anns || []).find(a => a.id === selectedId);
    if (found) return found;
  }
  return null;
}
function updateProps() {
  const panel = $('#props');
  const a = selectedAnn();
  if (!a) { panel.hidden = true; return; }
  panel.hidden = false;
  const body = $('#props-body');
  const isField = a.type === 'formfield';
  body.innerHTML =
    '<div class="row"><label>類型</label><span>' + (ANN_LABEL[a.type] || a.type) + '</span></div>' +
    (a.text != null || ['text', 'typewriter', 'note', 'callout', 'cover', 'stamp', 'placeholder'].includes(a.type)
      ? '<div class="row"><label>文字</label><textarea id="prop-text" rows="3">' + esc(a.text || '') + '</textarea></div>' : '') +
    (isField
      ? '<div class="row"><label>欄位名稱</label><input id="prop-fname" type="text" value="' + escapeAttr(a.name) + '"></div>' +
        '<div class="row"><label>預設值</label><input id="prop-fdef" type="text" value="' + escapeAttr(a.defaultValue || '') + '"></div>' +
        (a.fieldType === 'dropdown' ? '<div class="row"><label>選項（逗號分隔）</label><input id="prop-fopts" type="text" value="' + escapeAttr((a.options || []).join(',')) + '"></div>' : '') +
        (a.fieldType === 'radiogroup' ? '<div class="row"><label>選項值</label><input id="prop-foption" type="text" value="' + escapeAttr(a.option || '') + '"></div>' : '') +
        '<div class="row"><label>必填</label><input id="prop-freq" type="checkbox" ' + (a.required ? 'checked' : '') + '></div>' +
        '<div class="row"><label>唯讀</label><input id="prop-fro" type="checkbox" ' + (a.readOnly ? 'checked' : '') + '></div>' +
        '<div class="row"><label>計算公式</label><input id="prop-fcalc" type="text" placeholder="如 SUM(金額,稅額)" value="' + escapeAttr(a.calcExpr || '') + '"></div>' +
        '<div class="row"><label>驗證範圍</label><input id="prop-fval" type="text" placeholder="如 0-100 或 regex:^09\\d{8}$" value="' + escapeAttr(a.validateExpr || '') + '"></div>' +
        '<div class="row"><label>格式</label><select id="prop-fformat">' +
          [['none','無'],['number','數字（千分位）'],['currency','金額 NT$'],['percent','百分比'],['date','日期'],['phone','手機']].map(([v,t]) => '<option value="' + v + '"' + ((a.format || 'none') === v ? ' selected' : '') + '>' + t + '</option>').join('') + '</select></div>' +
        '<div class="row"><label>提示文字</label><input id="prop-ftooltip" type="text" value="' + escapeAttr(a.tooltip || '') + '"></div>' +
        '<div class="row"><label>邊框色</label><input id="prop-fborder" type="color" value="' + (a.borderColor || '#666666') + '"></div>' +
        '<div class="row"><label>底色</label><input id="prop-fbg" type="color" value="' + (a.bgColor || '#ffffff') + '"></div>' +
        (a.fieldType === 'text' ? '<div class="row"><label>密碼欄位</label><input id="prop-fpassword" type="checkbox" ' + (a.password ? 'checked' : '') + '></div>' +
        '<div class="row"><label>梳狀欄位</label><input id="prop-fcomb" type="checkbox" ' + (a.comb ? 'checked' : '') + '></div>' +
        '<div class="row"><label>最大字數</label><input id="prop-fmaxlen" type="number" min="0" value="' + (a.maxLength || 0) + '"></div>' : '')
      : '') +
    '<div class="row"><label>顏色</label><input id="prop-color" type="color" value="' + (a.color || '#d32f2f') + '"></div>' +
    '<div class="row"><label>不透明度</label><input id="prop-opacity" type="range" min="10" max="100" value="' + Math.round((a.opacity == null ? 1 : a.opacity) * 100) + '"></div>' +
    '<div class="row"><label>混色模式</label><select id="prop-blend">' +
      (window.V9Core ? window.V9Core.BLEND_MODES : [['Normal','正常']]).map(([v,t]) => '<option value="' + v + '"' + ((a.blendMode || 'Normal') === v ? ' selected' : '') + '>' + t + '（' + v + '）</option>').join('') + '</select></div>' +
    '<div class="row"><label>線寬</label><input id="prop-lw-range" type="range" min="0.5" max="40" step="0.5" value="' + (a.lineWidth || 2) + '">' +
    '<input id="prop-lw" type="number" min="0.5" max="60" step="0.5" value="' + (a.lineWidth || 2) + '" title="線寬數值（可自訂）"></div>' +
    (['rect', 'ellipse', 'polygon', 'cloud', 'arrow'].includes(a.type)
      ? '<div class="row"><label>填滿</label><input id="prop-fill-on" type="checkbox" ' + (a.fill ? 'checked' : '') + '>' +
        '<input id="prop-fill-color" type="color" value="' + (a.fill || '#ffee58') + '" title="填滿色"></div>' +
        '<div class="row"><label>填滿透明</label><input id="prop-fill-opacity" type="range" min="0" max="100" value="' +
        Math.round((a.fillOpacity == null ? 0.5 : a.fillOpacity) * 100) + '">' +
        '<input id="prop-fill-opacity-num" type="number" min="0" max="100" value="' +
        Math.round((a.fillOpacity == null ? 0.5 : a.fillOpacity) * 100) + '" title="填滿不透明度 %（可自訂）"></div>'
      : '') +
    (a.type === 'arrow'
      ? '<div class="row"><label>箭頭形式</label><select id="prop-arrow-style">' +
        [['solid', '實心箭頭'], ['hollow', '空心箭頭'], ['double', '雙向箭頭'],
         ['curved', '彎曲箭頭'], ['thick', '粗箭頭'], ['open', '線條箭頭']]
          .map(([v, t]) => '<option value="' + v + '"' +
            ((a.arrowStyle || 'open') === v ? ' selected' : '') + '>' + t + '</option>').join('') +
        '</select></div>'
      : '') +
    '<div class="row"><label>字級</label><input id="prop-size" type="number" min="6" max="96" value="' + (a.size || a.fontSize || 14) + '"></div>' +
    '<div class="row"><label>粗體</label><input id="prop-bold" type="checkbox" ' + (a.bold ? 'checked' : '') + '></div>' +
    '<div class="row"><label>對齊</label><select id="prop-align">' +
      ['left', 'center', 'right'].map(v => '<option value="' + v + '"' + (a.align === v ? ' selected' : '') + '>' + ({ left: '靠左', center: '置中', right: '靠右' })[v] + '</option>').join('') +
    '</select></div>' +
    '<div class="row"><label>行距</label><input id="prop-ls" type="number" step="0.1" min="1" max="3" value="' + (a.lineSpacing || 1.35) + '"></div>' +
    '<div class="row"><label>背景色</label><input id="prop-bg" type="color" value="' + (a.bg || '#fff59d') + '"><button id="prop-bg-clear">無背景</button></div>' +
    '<div class="row"><button id="prop-apply" class="primary">套用屬性</button><button id="prop-delete">刪除</button></div>';
  $('#prop-apply').addEventListener('click', () => {
    pushHistory();
    if ($('#prop-text')) a.text = $('#prop-text').value;
    a.color = $('#prop-color').value;
    a.opacity = parseInt($('#prop-opacity').value, 10) / 100;
    a.lineWidth = Math.max(0.5, Math.min(60, parseFloat($('#prop-lw').value) || 2));
    if ($('#prop-fill-on')) {
      a.fill = $('#prop-fill-on').checked ? $('#prop-fill-color').value : null;
      a.fillOpacity = Math.max(0, Math.min(100,
        parseInt($('#prop-fill-opacity-num').value, 10) || 0)) / 100;
    }
    if ($('#prop-arrow-style')) a.arrowStyle = $('#prop-arrow-style').value;
    if ($('#prop-blend')) a.blendMode = $('#prop-blend').value;
    a.size = parseInt($('#prop-size').value, 10) || 14;
    if (isField) a.fontSize = a.size;
    a.bold = $('#prop-bold').checked;
    a.align = $('#prop-align').value;
    a.lineSpacing = parseFloat($('#prop-ls').value) || 1.35;
    if (a._bgTouched) a.bg = $('#prop-bg').value;
    if (isField) {
      a.name = $('#prop-fname').value.trim() || a.name;
      a.defaultValue = $('#prop-fdef').value;
      if ($('#prop-fopts')) a.options = $('#prop-fopts').value.split(/[,，]/).map(s => s.trim()).filter(Boolean);
      if ($('#prop-foption')) a.option = $('#prop-foption').value;
      a.required = $('#prop-freq').checked;
      a.readOnly = $('#prop-fro').checked;
      a.calcExpr = $('#prop-fcalc').value.trim();
      a.calc = window.V7Core ? window.V7Core.calcScript(a.calcExpr) : calcToJs(a.calcExpr);
      a.validateExpr = $('#prop-fval').value.trim();
      a.validate = window.V7Core ? window.V7Core.validateScript(a.validateExpr) : validateToJs(a.validateExpr);
      a.format = $('#prop-fformat').value;
      a.tooltip = $('#prop-ftooltip').value;
      a.borderColor = $('#prop-fborder').value;
      a.bgColor = $('#prop-fbg').value;
      if ($('#prop-fpassword')) a.password = $('#prop-fpassword').checked;
      if ($('#prop-fcomb')) a.comb = $('#prop-fcomb').checked;
      if ($('#prop-fmaxlen')) a.maxLength = parseInt($('#prop-fmaxlen').value, 10) || 0;
      buildFormPanel();
    }
    drawOverlay(); buildAnnotList();
    if (viewMode !== 'single') renderSecondPage();
    status('屬性已套用');
  });
  const syncPair = (rangeId, numId) => {
    const r = $(rangeId), n = $(numId);
    if (!r || !n) return;
    r.addEventListener('input', () => { n.value = r.value; });
    n.addEventListener('input', () => { r.value = n.value; });
  };
  syncPair('#prop-lw-range', '#prop-lw');
  syncPair('#prop-fill-opacity', '#prop-fill-opacity-num');
  // 箭頭形式即時套用：選了就更新既有箭頭外觀，並同步工具預設供新畫箭頭使用
  //（原本只在按「套用屬性」才寫入，使用者選完看不到變化，誤認下拉無作用）
  const propArrow = $('#prop-arrow-style');
  if (propArrow) propArrow.addEventListener('change', () => {
    if (a.arrowStyle === propArrow.value) return;
    pushHistory();
    a.arrowStyle = propArrow.value;
    ['#opt-arrow-style', '#fmt-arrow-style'].forEach(id => {
      const el = $(id); if (el) el.value = propArrow.value;
    });
    drawOverlay(); buildAnnotList();
    if (viewMode !== 'single') renderSecondPage();
    status('箭頭形式已套用');
  });
  $('#prop-bg').addEventListener('input', () => { a._bgTouched = true; });
  $('#prop-bg-clear').addEventListener('click', () => { pushHistory(); delete a.bg; a._bgTouched = false; drawOverlay(); });
  $('#prop-delete').addEventListener('click', deleteSelected);
}
function calcToJs(expr) {
  if (!expr) return '';
  const sum = expr.match(/^SUM\((.+)\)$/i);
  if (sum) {
    const fields = sum[1].split(/[,，]/).map(s => s.trim()).filter(Boolean);
    return 'event.value = ' + fields.map(f => '(Number(this.getField("' + f + '").value)||0)').join(' + ') + ';';
  }
  // 簡單四則運算：欄位名以 [名稱] 表示
  const js = expr.replace(/\[([^\]]+)\]/g, '(Number(this.getField("$1").value)||0)');
  if (/^[0-9+\-*/().\s]+$/.test(js.replace(/\(Number\(this\.getField\("[^"]*"\)\.value\)\|\|0\)/g, '0'))) {
    return 'event.value = ' + js + ';';
  }
  return '';
}
function validateToJs(expr) {
  const m = String(expr || '').match(/^(-?[\d.]+)\s*-\s*(-?[\d.]+)$/);
  if (!m) return '';
  return 'if(event.value!==""&&(Number(event.value)<' + m[1] + '||Number(event.value)>' + m[2] + ')){app.alert("數值必須在 ' + m[1] + ' 到 ' + m[2] + ' 之間");event.rc=false;}';
}

/* ---------- 對話框 / 進度 ---------- */
let modalQueue = Promise.resolve();
let modalOpen = false;
function showModal(title, bodyHTML, okText) {
  if (!modalOpen) {
    modalOpen = true;
    const p = showModalNow(title, bodyHTML, okText);
    modalQueue = p.then(() => { modalOpen = false; }, () => { modalOpen = false; });
    return p;
  }
  const run = () => { modalOpen = true; return showModalNow(title, bodyHTML, okText); };
  const p = modalQueue.then(run, run);
  modalQueue = p.then(() => { modalOpen = false; }, () => { modalOpen = false; });
  return p;
}
function showModalNow(title, bodyHTML, okText) {
  return new Promise(resolve => {
    $('#modal-title').textContent = title;
    $('#modal-body').innerHTML = bodyHTML;
    $('#modal-ok').textContent = okText || '確定';
    $('#modal-back').hidden = false;
    const first = $('#modal-body textarea, #modal-body input');
    if (first) setTimeout(() => first.focus(), 30);
    const done = val => {
      $('#modal-back').hidden = true;
      $('#modal-ok').onclick = null;
      $('#modal-cancel').onclick = null;
      resolve(val);
    };
    $('#modal-ok').onclick = () => done(true);
    $('#modal-cancel').onclick = () => done(false);
    const escH = e => {
      if (e.key === 'Escape' && !$('#modal-back').hidden) {
        e.stopPropagation(); document.removeEventListener('keydown', escH, true); done(false);
      }
    };
    document.addEventListener('keydown', escH, true);
    const origDone = done;
    $('#modal-ok').onclick = () => { document.removeEventListener('keydown', escH, true); origDone(true); };
    $('#modal-cancel').onclick = () => { document.removeEventListener('keydown', escH, true); origDone(false); };
  });
}
async function textModal(title, placeholder, preset) {
  const ok = await showModal(title, '<textarea id="modal-text" placeholder="' + escapeAttr(placeholder) + '">' + esc(preset || '') + '</textarea>');
  if (!ok) return null;
  const v = $('#modal-text').value;
  return v.trim() ? v : null;
}
async function rangeModal(title, hint) {
  const ok = await showModal(title,
    '<div class="row"><label>頁面範圍</label><input id="range-input" type="text" value="1-' + pages.length + '"></div>' +
    '<p class="hint">格式：1-3,5,8-（共 ' + pages.length + ' 頁）' + (hint ? '<br>' + hint : '') + '</p>');
  if (!ok) return null;
  const idx = Core2.parsePageRange($('#range-input').value, pages.length);
  return idx.length ? idx : null;
}
let progressCancelled = false;
function showProgress(title) {
  progressCancelled = false;
  $('#progress-title').textContent = title;
  $('#progress-fill').style.width = '0%';
  $('#progress-msg').textContent = '';
  $('#progress-back').hidden = false;
}
function setProgress(pct, msg) {
  $('#progress-fill').style.width = Math.round(pct * 100) + '%';
  if (msg) $('#progress-msg').textContent = msg;
}
function hideProgress() { $('#progress-back').hidden = true; }

/* ---------- 滑鼠工具 ---------- */
let drag = null;
let polyPoints = null; // polygon/polyline/measure 累積點
function overlayPos(e) {
  const r = $('#overlay').getBoundingClientRect();
  return [e.clientX - r.left, e.clientY - r.top];
}
function addAnn(ann, pageIdx) {
  pushHistory();
  ann.id = uid++;
  if (ann.author == null && store.prefs.author) ann.author = store.prefs.author;
  const pg = pageIdx == null ? curPage() : pages[pageIdx];
  pg.anns.push(ann);
  selectedId = ann.id;
  drawOverlay(); buildAnnotList(); updateProps();
  if (ann.type === 'formfield') buildFormPanel();
  if (pageIdx != null && pageIdx !== current) renderSecondPage();
  return ann;
}
function annPageIndex(id) {
  return pages.findIndex(pg => (pg.anns || []).some(a => a.id === id));
}
function hitTest(px, py) {
  const anns = curPage().anns;
  for (let i = anns.length - 1; i >= 0; i--) {
    const b = annBBox(anns[i]);
    if (px >= b.x - 3 && px <= b.x + b.w + 3 && py >= b.y - 3 && py <= b.y + b.h + 3) return anns[i];
  }
  return null;
}
function rectFromDrag(p0, p1) {
  return { x: Math.min(p0[0], p1[0]), y: Math.min(p0[1], p1[1]),
    w: Math.abs(p1[0] - p0[0]), h: Math.abs(p1[1] - p0[1]) };
}
function stampText() {
  const sel = $('#opt-stamp').value;
  const d = new Date();
  const dateStr = d.getFullYear() + '/' + String(d.getMonth() + 1).padStart(2, '0') + '/' + String(d.getDate()).padStart(2, '0');
  if (sel === '__date__') return { text: '日期\n' + dateStr, size: 15 };
  if (sel === '__dyn__') return { text: (store.prefs.author || '已審閱') + '\n' + dateStr, size: 15 };
  if (sel.startsWith('custom:')) {
    const cs = (store.stamps || [])[parseInt(sel.slice(7), 10)];
    if (cs) {
      if (cs.dataUrl) return { dataUrl: cs.dataUrl };
      return { text: fillPlaceholders(cs.text), size: cs.size || 16 };
    }
  }
  return { text: sel, size: 20 };
}
function fillPlaceholders(text) {
  const d = new Date();
  return String(text || '')
    .replace(/\{日期\}/g, d.getFullYear() + '/' + String(d.getMonth() + 1).padStart(2, '0') + '/' + String(d.getDate()).padStart(2, '0'))
    .replace(/\{時間\}/g, String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'))
    .replace(/\{姓名\}/g, store.prefs.author || '');
}


/* ---------- 流動選取文字（v3.1 重做，比照參考編輯器） ----------
   把 pdfjs text items 組成閱讀順序的「行」，每行有逐字座標；
   拖曳時以起訖「字元位置」流動選取，跨行正確、高亮貼合文字。 */
const textLinesCache = new WeakMap();
const charMeasureCtx = document.createElement('canvas').getContext('2d');
function itemChars(it) {
  const chars = Array.from(it.str);
  if (!chars.length) return [];
  charMeasureCtx.font = '100px "Microsoft JhengHei","Noto Sans TC",sans-serif';
  const raw = chars.map(ch => Math.max(1, charMeasureCtx.measureText(ch).width));
  const total = raw.reduce((a, b) => a + b, 0) || 1;
  const x0 = it.transform[4];
  let acc = 0;
  return chars.map((ch, i) => {
    const w = it.width * raw[i] / total;
    const c = { ch, x0: x0 + acc, x1: x0 + acc + w };
    acc += w;
    return c;
  });
}
function orderLinesXYCut(lines) {
  if (lines.length <= 1) return lines;
  // 找垂直空白溝（雙欄）：沒有任何行跨過的 x 區間
  const minX = Math.min(...lines.map(l => l.x0));
  const maxX = Math.max(...lines.map(l => l.x1));
  const intervals = lines.map(l => [l.x0, l.x1]).sort((a, b) => a[0] - b[0]);
  let best = null, covered = intervals[0][1];
  for (let i = 1; i < intervals.length; i++) {
    const [a, b] = intervals[i];
    if (a > covered && a - covered >= 16) {
      const split = (covered + a) / 2;
      const left = lines.filter(l => l.x1 <= split);
      const right = lines.filter(l => l.x0 >= split);
      if (left.length >= 2 && right.length >= 2 && left.length + right.length === lines.length) {
        const score = (a - covered) - Math.abs(split - (minX + maxX) / 2) * 0.2;
        if (!best || score > best.score) best = { split, left, right, score };
      }
    }
    covered = Math.max(covered, b);
  }
  if (best) return orderLinesXYCut(best.left).concat(orderLinesXYCut(best.right));
  return lines.slice().sort((a, b) => (b.baseline - a.baseline) || (a.x0 - b.x0));
}
function buildTextLines(items) {
  const usable = items.filter(it => it.str && it.width > 0);
  const sorted = usable.slice().sort((a, b) =>
    (b.transform[5] - a.transform[5]) || (a.transform[4] - b.transform[4]));
  const lines = [];
  for (const it of sorted) {
    const baseline = it.transform[5];
    const h = it.height || Math.abs(it.transform[3]) || 10;
    const x0 = it.transform[4], x1 = x0 + it.width;
    let line = lines.find(l =>
      Math.abs(l.baseline - baseline) <= Math.max(2, 0.45 * Math.min(l.h, h)) &&
      // 同基線但水平距離太遠（表格欄/雙欄）分開成段，避免整列黏住
      !(x0 - l.x1 > 90 || l.x0 - x1 > 90));
    if (!line) {
      line = { baseline, h, x0, x1, items: [] };
      lines.push(line);
    }
    line.items.push(it);
    line.h = Math.max(line.h, h);
    line.x0 = Math.min(line.x0, x0);
    line.x1 = Math.max(line.x1, x1);
  }
  for (const line of lines) {
    line.items.sort((a, b) => a.transform[4] - b.transform[4]);
    line.chars = [];
    let prevEnd = null, prevCh = '';
    for (const it of line.items) {
      const cs = itemChars(it);
      if (prevEnd != null && cs.length) {
        const gap = cs[0].x0 - prevEnd;
        const cjk = /[\u2e80-\u9fff\uff00-\uffef]/;
        // 間距夠大才補空格；中文與中文之間不亂加
        if (gap > line.h * 0.3 && prevCh !== ' ' && cs[0].ch !== ' ' &&
            !(cjk.test(prevCh) && cjk.test(cs[0].ch))) {
          line.chars.push({ ch: ' ', x0: prevEnd, x1: cs[0].x0 });
        }
      }
      line.chars.push(...cs);
      if (cs.length) { prevEnd = cs[cs.length - 1].x1; prevCh = cs[cs.length - 1].ch; }
    }
    line.text = line.chars.map(c => c.ch).join('');
    delete line.items;
  }
  const ordered = orderLinesXYCut(lines.filter(l => l.chars.length));
  ordered.forEach((l, i) => { l.index = i; });
  return ordered;
}
async function getTextLines(pg) {
  if (textLinesCache.has(pg)) return textLinesCache.get(pg);
  const { items } = await pageText(pg);
  const lines = buildTextLines(items);
  textLinesCache.set(pg, lines);
  return lines;
}
function caretFromPoint(lines, px, py) {
  if (!lines.length) return null;
  let best = null, bestScore = Infinity;
  for (const line of lines) {
    const top = line.baseline + line.h * 0.85;
    const bottom = line.baseline - line.h * 0.35;
    const dy = py > top ? py - top : (py < bottom ? bottom - py : 0);
    const dx = px < line.x0 ? line.x0 - px : (px > line.x1 ? px - line.x1 : 0);
    const score = dy * 4 + dx * 0.15;
    if (score < bestScore) { bestScore = score; best = line; }
  }
  let idx = best.chars.length;
  for (let i = 0; i < best.chars.length; i++) {
    if (px < (best.chars[i].x0 + best.chars[i].x1) / 2) { idx = i; break; }
  }
  return { line: best.index, char: idx };
}
function selectionFromCarets(lines, a, b, pageIdx) {
  if (!a || !b) return null;
  let [s, e] = (a.line < b.line || (a.line === b.line && a.char <= b.char)) ? [a, b] : [b, a];
  if (s.line === e.line && s.char === e.char) return null;
  const parts = [], rects = [];
  for (let li = s.line; li <= e.line; li++) {
    const line = lines[li];
    if (!line) continue;
    const from = li === s.line ? s.char : 0;
    const to = li === e.line ? e.char : line.chars.length;
    if (to <= from) { if (li > s.line && li < e.line) parts.push(''); continue; }
    parts.push(line.chars.slice(from, to).map(c => c.ch).join('').replace(/\s+$/, ''));
    rects.push({
      x: line.chars[from].x0,
      y: line.baseline - line.h * 0.28,
      w: line.chars[to - 1].x1 - line.chars[from].x0,
      h: line.h * 1.3
    });
  }
  const text = parts.join('\n');
  if (!text.trim()) return null;
  return { text, rects, page: pageIdx, start: s, end: e };
}
function setTextSelection(sel, silent) {
  selection = sel;
  if (sel) {
    highlightRects(sel.rects, 'sel-box');
    if (!silent) status('已選取 ' + sel.text.length + ' 字，Ctrl+C 複製，右鍵可標記');
  } else {
    lastHighlight = null;
    $('#search-layer').innerHTML = '';
  }
}
function clearTextSelection() { setTextSelection(null, true); }
function wordSelectionAt(lines, caret) {
  const line = lines[caret.line];
  if (!line || !line.chars.length) return null;
  const idx = Math.min(caret.char, line.chars.length - 1);
  let from = idx, to = idx + 1;
  try {
    if (window.Intl && Intl.Segmenter) {
      const seg = new Intl.Segmenter('zh-Hant', { granularity: 'word' });
      // Segmenter 用 UTF-16 索引，換算成 code point 索引
      const cpIndex = [];
      let u = 0;
      for (const c of line.chars) { cpIndex.push(u); u += c.ch.length; }
      const targetU = cpIndex[idx];
      for (const part of seg.segment(line.text)) {
        if (targetU >= part.index && targetU < part.index + part.segment.length) {
          from = cpIndex.findIndex(v => v >= part.index);
          const endU = part.index + part.segment.length;
          to = cpIndex.findIndex(v => v >= endU);
          if (to < 0) to = line.chars.length;
          break;
        }
      }
    } else throw new Error('no segmenter');
  } catch (err) {
    const cls = ch => /[A-Za-z0-9]/.test(ch) ? 'w' : (/[\u2e80-\u9fff]/.test(ch) ? 'c' : 'p');
    const k = cls(line.chars[idx].ch);
    while (from > 0 && cls(line.chars[from - 1].ch) === k) from--;
    while (to < line.chars.length && cls(line.chars[to].ch) === k) to++;
  }
  return selectionFromCarets(lines, { line: caret.line, char: from }, { line: caret.line, char: to }, current);
}
let textDrag = null; // {mode, lines, anchor, lastPoint, moved, ready}
let lastTextClick = { t: 0, x: 0, y: 0, count: 0 };
async function startTextDrag(px, py, mode, detail) {
  const pg = curPage();
  if (!pg || pg.blank || pg.imageDataUrl) { status('此頁沒有可選取的文字'); return; }
  textDrag = { mode, lines: null, anchor: null, lastPoint: [px, py], moved: false, ready: false, detail };
  const lines = await getTextLines(pg);
  if (!textDrag || textDrag.mode !== mode) return;
  textDrag.lines = lines;
  textDrag.anchor = caretFromPoint(lines, px, py);
  textDrag.ready = true;
  if (detail === 2 || detail >= 3) {
    if (detail === 2) setTextSelection(wordSelectionAt(lines, textDrag.anchor));
    else {
      const line = lines[textDrag.anchor.line];
      setTextSelection(selectionFromCarets(lines,
        { line: line.index, char: 0 }, { line: line.index, char: line.chars.length }, current));
    }
    const m = mode;
    textDrag = null;
    if (['highlight', 'underline', 'strikethrough'].includes(m) && selection) {
      markSelection(m);
      clearTextSelection();
    }
    return;
  }
  updateTextDrag(textDrag.lastPoint[0], textDrag.lastPoint[1]);
  if (textDrag && textDrag.finished) finishTextDrag();
}
function updateTextDrag(px, py) {
  if (!textDrag || !textDrag.ready) { if (textDrag) textDrag.lastPoint = [px, py]; return; }
  const caret = caretFromPoint(textDrag.lines, px, py);
  const sel = selectionFromCarets(textDrag.lines, textDrag.anchor, caret, current);
  if (sel) textDrag.moved = true;
  setTextSelection(sel, true);
}
function finishTextDrag() {
  if (!textDrag) return;
  if (!textDrag.ready) { textDrag.finished = true; return; }
  const mode = textDrag.mode;
  const hadSel = !!selection;
  textDrag = null;
  if (mode === 'highlight' || mode === 'underline' || mode === 'strikethrough') {
    if (hadSel) {
      markSelection(mode);
      clearTextSelection();
    } else status('拖曳經過文字即可標記');
  } else if (hadSel) {
    status('已選取 ' + selection.text.length + ' 字，Ctrl+C 複製，右鍵可標記');
  }
}
async function selectAllText() {
  const pg = curPage();
  if (!pg || pg.blank || pg.imageDataUrl) { status('此頁沒有可選取的文字'); return; }
  const lines = await getTextLines(pg);
  if (!lines.length) { status('此頁沒有可選取的文字'); return; }
  const last = lines[lines.length - 1];
  setTextSelection(selectionFromCarets(lines,
    { line: 0, char: 0 }, { line: last.index, char: last.chars.length }, current));
}

async function editTextAt(px, py, pageIdx) {
  const pg = pageIdx == null ? curPage() : pages[pageIdx];
  if (pg.blank || pg.imageDataUrl) { status('此頁沒有原文文字'); return; }
  const { items } = await pageText(pg);
  let best = null, bestDist = 1e9;
  items.forEach(it => {
    const r = itemRect(it);
    if (px >= r.x - 4 && px <= r.x + r.w + 4) {
      const d = Math.abs((r.y + r.h / 2) - py);
      if (d < bestDist) { bestDist = d; best = it; }
    }
  });
  if (!best || bestDist > 30) { status('點的位置附近找不到文字行'); return; }
  const lineY = best.transform[5];
  const lineItems = items.filter(it => Math.abs(it.transform[5] - lineY) < 3)
    .sort((a, b) => a.transform[4] - b.transform[4]);
  const lineText = lineItems.map(it => it.str).join(' ');
  const rects = lineItems.map(itemRect);
  const x = Math.min(...rects.map(r => r.x)), y = Math.min(...rects.map(r => r.y));
  const w = Math.max(...rects.map(r => r.x + r.w)) - x;
  const h = Math.max(...rects.map(r => r.y + r.h)) - y;
  const fontSize = Math.max(8, Math.round((best.height || Math.abs(best.transform[3]) || 12)));
  const ok = await showModal('編輯原文（整行）',
    '<p class="hint">這是整行覆蓋改寫（非段落重排）。字級已依原文估計，可再調整。</p>' +
    '<textarea id="edit-line-text">' + esc(lineText) + '</textarea>' +
    '<div class="row"><label>字級</label><input id="edit-line-size" type="number" value="' + fontSize + '" min="6" max="96"></div>' +
    '<div class="row"><label>顏色</label><input id="edit-line-color" type="color" value="#000000"></div>');
  if (!ok) return;
  addAnn({ type: 'cover', x: x - 1, y: y - 1, w: w + 4, h: h + 2,
    text: $('#edit-line-text').value, size: parseInt($('#edit-line-size').value, 10) || fontSize,
    color: $('#edit-line-color').value }, pageIdx);
  status('原文已改寫');
}

function measureLabel(kind, points) {
  const scaleFactor = measureScale ? measureScale.unitPerPt : 1;
  const unit = measureScale ? measureScale.unit : 'pt';
  if (kind === 'measureArea') {
    return '面積 ' + Core2.measureArea(points, scaleFactor).toFixed(2) + ' ' + unit + '²';
  }
  const d = Core2.measureDistance(points, scaleFactor);
  return (kind === 'measurePerim' ? '周長 ' : '距離 ') + d.toFixed(2) + ' ' + unit;
}
async function finishPoly() {
  if (!polyPoints || polyPoints.points.length < 2) { polyPoints = null; draftAnn = null; drawOverlay(); return; }
  const { kind, points } = polyPoints;
  polyPoints = null; draftAnn = null;
  const o = opts();
  if (kind === 'polygon' || kind === 'polyline') {
    if (points.length >= (kind === 'polygon' ? 3 : 2)) {
      addAnn({ type: kind, points, color: o.color, lineWidth: o.lineWidth, opacity: o.opacity,
        fill: kind === 'polygon' ? o.fill : null, fillOpacity: o.fillOpacity });
    }
  } else if (kind.startsWith('measure')) {
    const label = measureLabel(kind, points);
    const ok = await showModal('測量結果', '<p style="font-size:18px">' + esc(label) + '</p>' +
      '<p class="hint">按確定把測量標記留在頁面上（另存時一併寫入），取消則不留。</p>');
    if (ok) addAnn({ type: 'measure', points, closed: kind !== 'measureDist', text: label, color: o.color, lineWidth: o.lineWidth });
    else drawOverlay();
  }
}

function bindOverlay() {
  const ov = $('#overlay');
  ov.addEventListener('pointerdown', async e => {
    /* v7 參考線：尺規開啟時，從上/左邊緣拖出參考線；拖曳既有參考線移動，拖出頁面刪除 */
    if (rulersOn && pages.length) {
      const [gvx, gvy] = overlayPos(e);
      const [gpx, gpy] = viewToPdf(gvx, gvy);
      const nearV = guides.v.findIndex(x => Math.abs(pdfToView(x, 0)[0] - gvx) < 5);
      const nearH = guides.h.findIndex(y => Math.abs(pdfToView(0, y)[1] - gvy) < 5);
      if (nearV >= 0 || nearH >= 0) {
        guideDrag = nearV >= 0 ? { axis: 'v', idx: nearV } : { axis: 'h', idx: nearH };
        ov.setPointerCapture(e.pointerId); return;
      }
      if (gvy < 16) { guides.v.push(gpx); guideDrag = { axis: 'v', idx: guides.v.length - 1 }; drawOverlay(); status('已加垂直參考線，拖曳移動、拖出頁面刪除'); ov.setPointerCapture(e.pointerId); return; }
      if (gvx < 16) { guides.h.push(gpy); guideDrag = { axis: 'h', idx: guides.h.length - 1 }; drawOverlay(); status('已加水平參考線，拖曳移動、拖出頁面刪除'); ov.setPointerCapture(e.pointerId); return; }
    }
    if (e.button !== 0) return; // 右鍵交給右鍵選單，不清選取
    if (!pages.length) return;
    ov.setPointerCapture(e.pointerId);
    const [vx, vy] = overlayPos(e);
    const [px, py] = viewToPdf(vx, vy);
    const o = opts();
    let clickCount = e.detail || 1;
    const nowMs = Date.now();
    if (nowMs - lastTextClick.t < 550 &&
        Math.hypot(vx - lastTextClick.x, vy - lastTextClick.y) < 8) {
      clickCount = Math.max(clickCount, lastTextClick.count + 1);
    }
    lastTextClick = { t: nowMs, x: vx, y: vy, count: clickCount };
    if (pendingPlace) {
      addAnn({ type: pendingPlace.type, dataUrl: pendingPlace.dataUrl,
        x: px - pendingPlace.w / 2, y: py - pendingPlace.h / 2, w: pendingPlace.w, h: pendingPlace.h });
      status(pendingPlace.type === 'signature' ? '簽名已放上，可拖曳移動' : '圖片已放上，可拖曳移動');
      pendingPlace = null;
      setTool('select');
      return;
    }
    if (['polygon', 'polyline', 'measureDist', 'measurePerim', 'measureArea'].includes(tool)) {
      if (!polyPoints) polyPoints = { kind: tool, points: [] };
      polyPoints.points.push([px, py]);
      draftAnn = { type: tool.startsWith('measure') ? 'measure' : tool, points: polyPoints.points,
        closed: tool === 'measureArea' || tool === 'measurePerim' || tool === 'polygon',
        color: o.color, lineWidth: o.lineWidth };
      drawOverlay();
      status('已加 ' + polyPoints.points.length + ' 點，雙擊或按 Enter 完成');
      return;
    }
    switch (tool) {
      case 'select': case 'editannot': {
        const hit = hitTest(px, py);
        if (e.shiftKey && hit) {
          if (multiSel.has(hit.id)) multiSel.delete(hit.id); else multiSel.add(hit.id);
          selectedId = hit.id;
          drawOverlay(); updateProps();
          break;
        }
        multiSel.clear();
        selectedId = hit ? hit.id : null;
        if (hit) { pushHistory(); drag = { kind: 'move', ann: hit, last: [px, py], moved: false }; }
        else if (tool === 'select') startTextDrag(px, py, 'select', clickCount);
        drawOverlay(); updateProps();
        break;
      }
      case 'textsel':
        startTextDrag(px, py, 'textsel', clickCount);
        break;
      case 'highlight': case 'underline': case 'strikethrough':
        startTextDrag(px, py, tool, clickCount);
        break;
      case 'snapshot': case 'crop':
        drag = { kind: 'rect', start: [px, py], viewStart: [vx, vy] };
        break;
      case 'edittext':
        await editTextAt(px, py);
        break;
      case 'text': case 'typewriter': {
        const text = await textModal(tool === 'text' ? '加入文字框' : '打字機（直接打字）', '輸入文字（可打中文，可換行）');
        if (text) addAnn({ type: tool, text, x: px, yTop: py, w: 320, size: o.size, color: o.color, opacity: o.opacity });
        break;
      }
      case 'note': {
        const okNote = await showModal('加入便利貼（富文字）',
          '<textarea id="note-text" placeholder="輸入備註內容"></textarea>' +
          '<div class="row"><label>粗體</label><input id="note-bold" type="checkbox"></div>' +
          '<div class="row"><label>斜體</label><input id="note-italic" type="checkbox"></div>' +
          '<div class="row"><label>文字顏色</label><input id="note-color" type="color" value="#333333"></div>' +
          '<div class="row"><label>字級</label><input id="note-size" type="number" value="12" min="6" max="72"></div>');
        if (okNote && $('#note-text').value.trim()) {
          const rtSize = Math.max(6, Math.min(72, parseInt($('#note-size').value, 10) || 12));
          addAnn({ type: 'note', text: $('#note-text').value, x: px, y: py - 100, w: 175, h: 100,
            size: rtSize, color: '#d9b310',
            richText: { bold: $('#note-bold').checked, italic: $('#note-italic').checked,
              color: $('#note-color').value, size: rtSize } });
        }
        break;
      }
      case 'callout':
        drag = { kind: 'callout-target', target: [px, py] };
        status('引出線：先點了目標位置，現在拖曳畫出註解框');
        break;
      case 'stamp': {
        const st = stampText();
        addAnn({ type: 'stamp', text: st.text || '', dataUrl: st.dataUrl, x: px - 75, y: py - 28, w: 150, h: 56,
          size: st.size || 18, color: o.color, opacity: o.opacity });
        break;
      }
      case 'placeholder': {
        const ok = await showModal('簽名位置提示框',
          '<div class="row"><label>提示文字</label><input id="ph-text" type="text" value="請在此簽名"></div>');
        if (ok) addAnn({ type: 'placeholder', text: $('#ph-text').value, x: px - 90, y: py - 25, w: 180, h: 50, size: 12, color: '#2f6fed' });
        break;
      }
      case 'attachann': {
        const files = await window.api.openFiles({ title: '選擇附件檔案' });
        if (files.length) {
          const f = files[0];
          let bin = '';
          const bytes = f.bytes;
          for (let i = 0; i < bytes.length; i += 8192) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 8192));
          addAnn({ type: 'attachment', x: px, y: py, fileName: f.name,
            fileDataUrl: 'data:application/octet-stream;base64,' + btoa(bin), text: f.name });
          status('附件註解已加入，另存時檔案會嵌入 PDF');
        }
        break;
      }
      case 'rect': case 'ellipse': case 'cloud': case 'cover': case 'redact': case 'link':
      case 'fieldText': case 'fieldCheck': case 'fieldDropdown': case 'fieldRadio': case 'fieldButton': case 'fieldList': case 'fieldSignature':
        drag = { kind: 'rect', start: [px, py] };
        break;
      case 'line': case 'arrow':
        drag = { kind: 'line', start: [px, py] };
        break;
      case 'freehand':
        drag = { kind: 'free', points: [[px, py]] };
        break;
    }
  });
  ov.addEventListener('dblclick', async e => {
    if (polyPoints) { finishPoly(); return; }
    if (!['select', 'textsel'].includes(tool) || !pages.length) return;
    const [vx, vy] = overlayPos(e);
    const [px, py] = viewToPdf(vx, vy);
    const lines = await getTextLines(curPage());
    const caret = caretFromPoint(lines, px, py);
    if (caret) setTextSelection(wordSelectionAt(lines, caret));
  });
  ov.addEventListener('pointermove', e => {
    const [vx, vy] = overlayPos(e);
    if (loupeOn) updateLoupe(vx, vy);
    if (!pages.length) return;
    const [px, py] = viewToPdf(vx, vy);
    if (guideDrag) {
      if (guideDrag.axis === 'v') guides.v[guideDrag.idx] = px; else guides.h[guideDrag.idx] = py;
      drawOverlay(); return;
    }
    $('#tool-label').textContent = '工具：' + (TOOL_LABEL[tool] || tool) + '｜座標 ' + Math.round(px) + ', ' + Math.round(py) + ' pt';
    if (polyPoints && polyPoints.points.length) {
      draftAnn = { ...draftAnn, points: polyPoints.points.concat([[px, py]]) };
      drawOverlay();
      return;
    }
    if (textDrag) { updateTextDrag(px, py); return; }
    if (!drag) return;
    const o = opts();
    if (drag.kind === 'move') {
      const dx = px - drag.last[0], dy = py - drag.last[1];
      if (dx || dy) {
        const targets = multiSel.size && multiSel.has(drag.ann.id)
          ? curPage().anns.filter(a => multiSel.has(a.id)) : [drag.ann];
        targets.forEach(a => translateAnn(a, dx, dy));
        drag.last = [px, py]; drag.moved = true; drawOverlay();
      }
    } else if (drag.kind === 'rect') {
      const r = rectFromDrag(drag.start, [px, py]);
      if (tool === 'snapshot' || tool === 'crop') {
        draftAnn = { type: 'rect', ...r, color: '#2f6fed', lineWidth: 1.5 };
      } else if (tool.startsWith('field')) {
        draftAnn = { type: 'formfield', fieldType: 'text', name: '欄位', ...r };
      } else if (tool === 'highlight') draftAnn = { type: 'highlight', ...r, color: o.color, opacity: o.opacity };
      else if (tool === 'cover') draftAnn = { type: 'cover', ...r, text: '', size: o.size, color: o.color };
      else if (tool === 'ellipse') draftAnn = { type: 'ellipse', ...r, color: o.color, lineWidth: o.lineWidth, opacity: o.opacity, fill: o.fill, fillOpacity: o.fillOpacity };
      else if (tool === 'cloud') draftAnn = { type: 'cloud', points: [[r.x, r.y]], ...r, color: o.color, lineWidth: o.lineWidth, opacity: o.opacity, fill: o.fill, fillOpacity: o.fillOpacity };
      else if (tool === 'redact') draftAnn = { type: 'redact', ...r };
      else if (tool === 'link') draftAnn = { type: 'link', ...r, url: '' };
      else draftAnn = { type: 'rect', ...r, color: o.color, lineWidth: o.lineWidth, opacity: o.opacity, fill: o.fill, fillOpacity: o.fillOpacity };
      drawOverlay();
    } else if (drag.kind === 'callout-target') {
      const r = rectFromDrag(drag.target, [px, py]);
      draftAnn = { type: 'callout', points: [drag.target], ...r, text: '', color: o.color, lineWidth: o.lineWidth };
      drawOverlay();
    } else if (drag.kind === 'line') {
      draftAnn = { type: tool, points: [drag.start, [px, py]], color: o.color, lineWidth: o.lineWidth, opacity: o.opacity, arrowStyle: o.arrowStyle, fill: o.fill, fillOpacity: o.fillOpacity };
      drawOverlay();
    } else if (drag.kind === 'free') {
      drag.points.push([px, py]);
      draftAnn = { type: 'freehand', points: drag.points, color: o.color, lineWidth: o.lineWidth, opacity: o.opacity };
      drawOverlay();
    }
  });
  ov.addEventListener('pointerleave', () => { $('#loupe').hidden = true; });
  ov.addEventListener('pointerup', async e => {
    if (guideDrag) {
      const [gvx, gvy] = overlayPos(e);
      const ow = $('#overlay').clientWidth, oh = $('#overlay').clientHeight;
      if (gvx < -4 || gvy < -4 || gvx > ow + 4 || gvy > oh + 4) {
        guides[guideDrag.axis].splice(guideDrag.idx, 1); status('參考線已刪除');
      }
      guideDrag = null; drawOverlay(); return;
    }
    if (textDrag) {
      const [vx2, vy2] = overlayPos(e);
      const [px2, py2] = viewToPdf(vx2, vy2);
      updateTextDrag(px2, py2);
      finishTextDrag();
      return;
    }
    if (!drag) return;
    const d = drag; drag = null;
    const o = opts();
    if (d.kind === 'move') {
      if (!d.moved) undoStack.pop();
      else snapToGuides(d.ann);
      drawOverlay();
      return;
    }
    const ann = draftAnn; draftAnn = null;
    if (!ann) { drawOverlay(); return; }
    if (d.kind === 'callout-target') {
      if (ann.w < 30 || ann.h < 20) { drawOverlay(); status('註解框太小，請拖大一點'); return; }
      const text = await textModal('引出線註解', '輸入註解文字');
      if (!text) { drawOverlay(); return; }
      ann.text = text; ann.size = 12;
      addAnn(ann);
      return;
    }
    if (d.kind === 'rect' && (ann.w < 4 || ann.h < 4)) { drawOverlay(); return; }
    if (tool === 'snapshot') { drawOverlay(); await snapshotRect(ann); return; }
    if (tool === 'crop') {
      pushHistory();
      curPage().crop = { x: ann.x, y: ann.y, w: ann.w, h: ann.h };
      drawOverlay();
      status('已設定本頁裁切框，另存時生效（可用「裁切套用範圍」套到多頁）');
      return;
    }
    if (tool.startsWith('field')) {
      await createFieldFlow(tool, ann);
      drawOverlay();
      return;
    }
    if (ann.type === 'cover') {
      const text = await textModal('覆蓋改字', '輸入要改成的新文字（舊字會被白底蓋掉）');
      if (!text) { drawOverlay(); return; }
      ann.text = text; ann.size = o.size; ann.color = o.color;
    }
    if (ann.type === 'link') {
      const ok = await showModal('建立連結',
        '<div class="row"><label>連結類型</label><select id="link-kind"><option value="url">網址 URL</option><option value="page">本文件頁面</option></select></div>' +
        '<div class="row"><label>網址</label><input id="link-url" type="text" placeholder="https://example.com"></div>' +
        '<div class="row"><label>目標頁碼</label><input id="link-page" type="number" value="1" min="1"></div>');
      if (!ok) { drawOverlay(); return; }
      if ($('#link-kind').value === 'url') {
        let url = $('#link-url').value.trim();
        if (!url) { drawOverlay(); return; }
        if (!/^https?:\/\//i.test(url)) url = 'https://' + url;
        ann.url = url;
      } else {
        ann.targetPage = Math.max(0, Math.min(pages.length - 1, parseInt($('#link-page').value, 10) - 1 || 0));
      }
    }
    addAnn(ann);
    if (ann.type === 'redact') status('已標記遮蔽區。用「保護 → 套用遮蔽」永久移除內容');
  });
}
async function snapshotRect(rect) {
  const { canvas, vs } = await renderPageToCanvas(curPage(), scale * 2);
  const c1 = pdfToView(rect.x, rect.y + rect.h), c2 = pdfToView(rect.x + rect.w, rect.y);
  const sx = Math.min(c1[0], c2[0]) * 2, sy = Math.min(c1[1], c2[1]) * 2;
  const sw = Math.abs(c2[0] - c1[0]) * 2, sh = Math.abs(c2[1] - c1[1]) * 2;
  const out = document.createElement('canvas');
  out.width = Math.max(1, Math.round(sw)); out.height = Math.max(1, Math.round(sh));
  out.getContext('2d').drawImage(canvas, sx, sy, sw, sh, 0, 0, out.width, out.height);
  const dataUrl = out.toDataURL('image/png');
  await window.api.clipboardImage(dataUrl);
  const ok = await showModal('快照完成', '<p>框選區域已複製到剪貼簿，可貼到其他程式。</p><p class="hint">按確定另外存成 PNG 檔，取消則只複製。</p>');
  if (ok) {
    const bytes = dataUrlToBytes(dataUrl);
    const saved = await window.api.saveFile(bytes, '快照-第' + (current + 1) + '頁.png');
    status(saved ? '快照已儲存：' + saved : '已取消儲存（剪貼簿仍有圖片）');
  } else status('快照已複製到剪貼簿');
  void vs;
}
function dataUrlToBytes(dataUrl) {
  const bin = atob(dataUrl.split(',')[1]);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
function updateLoupe(vx, vy) {
  const loupe = $('#loupe');
  loupe.hidden = false;
  loupe.style.left = (vx + 24) + 'px';
  loupe.style.top = (vy - 130) + 'px';
  const src = $('#page-canvas');
  const dpr = window.devicePixelRatio || 1;
  const ctx = $('#loupe-canvas').getContext('2d');
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, 260, 260);
  const zoom = 2.5, half = 130 / zoom;
  ctx.drawImage(src, (vx - half) * dpr, (vy - half) * dpr, half * 2 * dpr, half * 2 * dpr, 0, 0, 260, 260);
  ctx.strokeStyle = 'rgba(198,40,40,.7)';
  ctx.beginPath(); ctx.moveTo(130, 110); ctx.lineTo(130, 150); ctx.moveTo(110, 130); ctx.lineTo(150, 130); ctx.stroke();
}
async function createFieldFlow(toolName, rect, pageIdx) {
  const typeMap = { fieldText: 'text', fieldCheck: 'checkbox', fieldDropdown: 'dropdown', fieldRadio: 'radiogroup', fieldButton: 'button', fieldList: 'listbox', fieldSignature: 'signature' };
  const fieldType = typeMap[toolName];
  const existing = allFieldDefs().length + sources.reduce((s, x) => s + x.fields.length, 0);
  const ok = await showModal('建立表單欄位',
    '<div class="row"><label>欄位名稱</label><input id="ff-name" type="text" value="欄位' + (existing + 1) + '"></div>' +
    '<div class="row"><label>預設值/按鈕文字</label><input id="ff-def" type="text"></div>' +
    ((fieldType === 'dropdown' || fieldType === 'listbox') ? '<div class="row"><label>選項（逗號分隔）</label><input id="ff-opts" type="text" value="選項1,選項2,選項3"></div>' : '') +
    (fieldType === 'radiogroup' ? '<div class="row"><label>此單選鈕的值</label><input id="ff-option" type="text" value="選項A"></div><p class="hint">同名稱的單選鈕會成一組。</p>' : '') +
    '<div class="row"><label>字級</label><input id="ff-size" type="number" value="12" min="6" max="48"></div>' +
    '<div class="row"><label>必填</label><input id="ff-req" type="checkbox"></div>' +
    '<div class="row"><label>唯讀</label><input id="ff-ro" type="checkbox"></div>' +
    (fieldType === 'text' ? '<div class="row"><label>多行</label><input id="ff-multi" type="checkbox"></div>' +
      '<div class="row"><label>密碼欄位</label><input id="ff-password" type="checkbox"></div>' +
      '<div class="row"><label>梳狀欄位</label><input id="ff-comb" type="checkbox"></div>' +
      '<div class="row"><label>最大字數</label><input id="ff-maxlen" type="number" min="0" value="0"></div>' +
      '<div class="row"><label>格式</label><select id="ff-format"><option value="none">無</option><option value="number">數字</option><option value="currency">金額 NT$</option><option value="percent">百分比</option><option value="date">日期</option><option value="phone">手機</option></select></div>' +
      '<div class="row"><label>計算公式</label><input id="ff-calc" type="text" placeholder="如 SUM(金額,稅額)、AVG(分數1,分數2) 或 [數量]*[單價]"></div>' +
      '<div class="row"><label>驗證</label><input id="ff-val" type="text" placeholder="如 0-100、regex:^09\\d{8}$、len:2-10"></div>' : '') +
    '<div class="row"><label>提示文字</label><input id="ff-tooltip" type="text"></div>' +
    '<div class="row"><label>邊框色</label><input id="ff-border" type="color" value="#666666"></div>' +
    '<div class="row"><label>底色</label><input id="ff-bg" type="color" value="#ffffff"></div>');
  if (!ok) return;
  const ann = { type: 'formfield', fieldType, x: rect.x, y: rect.y, w: rect.w, h: rect.h,
    name: $('#ff-name').value.trim() || '欄位', defaultValue: $('#ff-def').value,
    fontSize: parseInt($('#ff-size').value, 10) || 12,
    required: $('#ff-req').checked, readOnly: $('#ff-ro').checked };
  if ($('#ff-opts')) ann.options = $('#ff-opts').value.split(/[,，]/).map(s => s.trim()).filter(Boolean);
  if ($('#ff-option')) ann.option = $('#ff-option').value;
  if ($('#ff-multi')) ann.multiline = $('#ff-multi').checked;
  if ($('#ff-password')) ann.password = $('#ff-password').checked;
  if ($('#ff-comb')) ann.comb = $('#ff-comb').checked;
  if ($('#ff-maxlen')) ann.maxLength = parseInt($('#ff-maxlen').value, 10) || 0;
  if ($('#ff-format')) ann.format = $('#ff-format').value;
  if ($('#ff-calc')) { ann.calcExpr = $('#ff-calc').value.trim(); ann.calc = window.V7Core ? window.V7Core.calcScript(ann.calcExpr) : calcToJs(ann.calcExpr); }
  if ($('#ff-val')) { ann.validateExpr = $('#ff-val').value.trim(); ann.validate = window.V7Core ? window.V7Core.validateScript(ann.validateExpr) : validateToJs(ann.validateExpr); }
  ann.tooltip = $('#ff-tooltip').value;
  ann.borderColor = $('#ff-border').value;
  ann.bgColor = $('#ff-bg').value;
  addAnn(ann, pageIdx);
  status('表單欄位已建立，另存後在其他閱讀器也可填寫');
}

/* ---------- 導覽與縮放 ---------- */
async function goPage(i) {
  if (!pages.length || !Number.isFinite(i)) return;
  commitTextEditor();
  current = Math.max(0, Math.min(pages.length - 1, i));
  selectedId = null; multiSel.clear();
  selection = null; lastHighlight = null;
  $('#search-layer').innerHTML = '';
  resetZoomPadding();
  $('#viewer-wrap').scrollTop = 0; $('#viewer-wrap').scrollLeft = 0;
  if (viewMode === 'split') { $('#viewer').scrollTop = 0; $('#viewer').scrollLeft = 0; }
  await renderPage();
  if (fitMode) refitIfFitMode(); // 換頁尺寸不同時維持符合寬度/頁面
  window.dispatchEvent(new CustomEvent('pdf-nav', { detail: { page: current, doc: activeDoc } }));
  const thumb = $$('.thumb')[current];
  if (thumb) { // 只捲縮圖窗格本身，scrollIntoView 會連帶捲動工作區造成頁頂被切
    const box = $('#side-thumbs');
    if (box) box.scrollTop = Math.max(0, thumb.offsetTop - box.clientHeight / 2);
  }
  updateProps();
}
/* ---------- 縮放（v3.1 重做：錨點不跳、滾輪預覽防閃爍/競態） ----------
   Ctrl+滾輪：先以 CSS transform 以滑鼠位置為原點即時預覽，停手 120ms 後
   才真正重渲染，並補捲軸/留白讓滑鼠下的內容停在原位置（比照參考編輯器）。 */
function clampScale(s) { return Math.max(0.05, Math.min(6, s)); }
function resetZoomPadding() {
  zoomPadL = 0; zoomPadT = 0;
  const v = $('#viewer');
  v.style.paddingLeft = ''; v.style.paddingTop = '';
}
function applyScale(s, anchorClient, anchorViewOld, oldScale) {
  const wrap = $('#viewer-wrap');
  scale = clampScale(s);
  const done = renderPage(); // 同步段會先改 canvas 尺寸，版面立即更新
  if (anchorClient && anchorViewOld && oldScale) {
    const ratio = scale / oldScale;
    const rect = $('#overlay').getBoundingClientRect();
    const wrapRect = wrap.getBoundingClientRect();
    let wantLeft = rect.left + anchorViewOld[0] * ratio - anchorClient[0] + wrap.scrollLeft;
    let wantTop = rect.top + anchorViewOld[1] * ratio - anchorClient[1] + wrap.scrollTop;
    // v9 修 wang 回報「放大再縮小頁面被切掉」：留白補償必須可回收且有上限，
    // 否則縮回後殘留留白把頁面推出可視區被 overflow 裁掉。
    // 頁面放得進可視區時不做錨點補償：清留白、捲軸歸零、靠版面置中完整顯示。
    const holderW = $('#page-holder').offsetWidth +
      ($('#page-holder2').offsetParent ? $('#page-holder2').offsetWidth + 18 : 0);
    const holderH = Math.max($('#page-holder').offsetHeight,
      $('#page-holder2').offsetParent ? $('#page-holder2').offsetHeight : 0);
    const fitsW = ratio <= 1 && holderW + 44 <= wrap.clientWidth; // 僅縮小時置中，放大維持錨點
    const fitsH = ratio <= 1 && holderH + 44 <= wrap.clientHeight;
    const setPad = () => {
      $('#viewer').style.paddingLeft = zoomPadL ? (22 + zoomPadL) + 'px' : '';
      $('#viewer').style.paddingTop = zoomPadT ? (22 + zoomPadT) + 'px' : '';
    };
    if (fitsW) { zoomPadL = 0; wantLeft = 0; }
    else if (wantLeft >= 0 && zoomPadL > 0) {
      // 回收舊留白：內容左移多少、捲軸同步少多少，錨點螢幕位置不變
      const reclaim = Math.min(zoomPadL, wantLeft);
      zoomPadL -= reclaim; wantLeft -= reclaim;
    } else if (wantLeft < 0) {
      // 捲軸不能為負：不足改補左留白（上限 120，錨點盡量停在滑鼠下）
      const pad = Math.min(-wantLeft, Math.max(0, 120 - zoomPadL));
      zoomPadL += pad; wantLeft = Math.max(0, wantLeft + pad);
    }
    if (fitsH) { zoomPadT = 0; wantTop = 0; }
    else if (wantTop >= 0 && zoomPadT > 0) {
      const reclaim = Math.min(zoomPadT, wantTop);
      zoomPadT -= reclaim; wantTop -= reclaim;
    } else if (wantTop < 0) {
      const pad = Math.min(-wantTop, Math.max(0, 120 - zoomPadT));
      zoomPadT += pad; wantTop = Math.max(0, wantTop + pad);
    }
    setPad();
    wrap.scrollLeft = wantLeft;
    wrap.scrollTop = wantTop;
    void wrapRect;
    // 渲染完成後版面可能再微移（捲軸出現等）：校正殘差，錨點精確停在滑鼠下
    const setLeft = wrap.scrollLeft, setTop = wrap.scrollTop;
    Promise.resolve(done).then(() => requestAnimationFrame(() => {
      if (wrap.scrollLeft !== setLeft || wrap.scrollTop !== setTop) return; // 使用者已捲動，不搶
      const r2 = $('#overlay').getBoundingClientRect();
      const dx = r2.left + anchorViewOld[0] * ratio - anchorClient[0];
      const dy = r2.top + anchorViewOld[1] * ratio - anchorClient[1];
      if (!fitsW && Math.abs(dx) > 0.5) {
        if (wrap.scrollLeft + dx >= 0) wrap.scrollLeft += dx;
        else { // 補留白同樣受 120 上限，不得無限累積
          zoomPadL = Math.min(120, Math.max(0, zoomPadL - dx));
          $('#viewer').style.paddingLeft = zoomPadL ? (22 + zoomPadL) + 'px' : '';
        }
      }
      if (!fitsH && Math.abs(dy) > 0.5) {
        if (wrap.scrollTop + dy >= 0) wrap.scrollTop += dy;
        else {
          zoomPadT = Math.min(120, Math.max(0, zoomPadT - dy));
          $('#viewer').style.paddingTop = zoomPadT ? (22 + zoomPadT) + 'px' : '';
        }
      }
    }));
  }
  $('#zoom-label').textContent = Math.round(scale * 100) + '%';
  return done;
}
function commitZoomPreview() {
  if (!zoomPreview) return;
  const zp = zoomPreview;
  zoomPreview = null;
  for (const id of ['#page-holder', '#page-holder2']) {
    const h = $(id);
    h.style.transform = ''; h.style.transformOrigin = '';
  }
  applyScale(zp.target, zp.anchorClient, zp.anchorView, zp.startScale);
}
function setScale(s, opts) {
  if (!pages.length) { status('請先開啟 PDF'); return; }
  if (document.querySelector('#scroll-view') && window.ScrollView) {
    window.ScrollView.setScale(s);
    $('#zoom-label').textContent = Math.round(window.ScrollView.getScale() * 100) + '%';
    return;
  }
  fitMode = null; // 手動縮放離開符合模式
  commitTextEditor();
  opts = opts || {};
  if (opts.wheelFactor) {
    // Ctrl+滾輪：累積目標倍率 + transform 預覽，不逐 tick 重渲染
    if (!zoomPreview) {
      const rect = $('#overlay').getBoundingClientRect();
      const anchorView = [opts.clientX - rect.left, opts.clientY - rect.top];
      zoomPreview = { startScale: scale, target: scale,
        anchorClient: [opts.clientX, opts.clientY], anchorView, timer: null };
      const holder = $('#page-holder');
      holder.style.transformOrigin = anchorView[0] + 'px ' + anchorView[1] + 'px';
      const holder2 = $('#page-holder2');
      holder2.style.transformOrigin = '0px ' + anchorView[1] + 'px';
    }
    zoomPreview.target = clampScale(zoomPreview.target * opts.wheelFactor);
    const ratio = zoomPreview.target / zoomPreview.startScale;
    $('#page-holder').style.transform = 'scale(' + ratio + ')';
    $('#page-holder2').style.transform = 'scale(' + ratio + ')';
    $('#zoom-label').textContent = Math.round(zoomPreview.target * 100) + '%';
    clearTimeout(zoomPreview.timer);
    zoomPreview.timer = setTimeout(commitZoomPreview, 120);
    return;
  }
  if (zoomPreview) { clearTimeout(zoomPreview.timer); commitZoomPreview(); }
  // 按鈕/鍵盤/縮放工具：以指定點（預設視窗中心）為錨點
  const wrap = $('#viewer-wrap');
  const wrapRect = wrap.getBoundingClientRect();
  const anchorClient = opts.anchorClient ||
    [wrapRect.left + wrap.clientWidth / 2, wrapRect.top + wrap.clientHeight / 2];
  const rect = $('#overlay').getBoundingClientRect();
  const anchorView = [anchorClient[0] - rect.left, anchorClient[1] - rect.top];
  applyScale(s, anchorClient, anchorView, scale);
}
function paneAvail() {
  const el = viewMode === 'split' ? $('#viewer') : $('#viewer-wrap');
  return { w: el.clientWidth, h: el.clientHeight, el };
}
function fitWidth() {
  if (!pages.length) return;
  if (document.querySelector('#scroll-view') && window.ScrollView) {
    const wrap = $('#viewer-wrap');
    const vs = pageViewSize(curPage());
    window.ScrollView.setScale((wrap.clientWidth - 44) / vs.w);
    $('#zoom-label').textContent = Math.round(window.ScrollView.getScale() * 100) + '%';
    status('連續捲動符合寬度：' +
      Math.round(window.ScrollView.getScale() * 100) + '%');
    return;
  }
  fitMode = 'width';
  commitTextEditor();
  if (zoomPreview) { clearTimeout(zoomPreview.timer); zoomPreview = null;
    $('#page-holder').style.transform = ''; $('#page-holder2').style.transform = ''; }
  resetZoomPadding();
  const wrap = $('#viewer-wrap');
  const vs = pageViewSize(curPage());
  const across = pagesAcross();
  const avail = paneAvail();
  scale = clampScale((avail.w - 44 - (across - 1) * 18) / (vs.w * across));
  renderPage();
  wrap.scrollLeft = 0; wrap.scrollTop = 0;
  if (viewMode === 'split') { $('#viewer').scrollLeft = 0; $('#viewer').scrollTop = 0; }
  requestAnimationFrame(() => { // 捲軸出現造成版面微移後再歸零
    if (fitMode === 'width') { wrap.scrollLeft = 0; wrap.scrollTop = 0; }
  });
}
function secondViewSize() {
  if (viewMode === 'single') return null;
  const idx = viewMode === 'two' ? current + 1 : splitPage;
  return idx >= 0 && idx < pages.length ? pageViewSize(pages[idx]) : null;
}
function fitPage() {
  if (!pages.length) return;
  if (document.querySelector('#scroll-view') && window.ScrollView) {
    const wrap = $('#viewer-wrap');
    const vs = pageViewSize(curPage());
    window.ScrollView.setScale(Math.min((wrap.clientWidth - 44) / vs.w, (wrap.clientHeight - 44) / vs.h));
    $('#zoom-label').textContent = Math.round(window.ScrollView.getScale() * 100) + '%';
    status('連續捲動符合頁面：' +
      Math.round(window.ScrollView.getScale() * 100) + '%');
    return;
  }
  fitMode = 'page';
  commitTextEditor();
  if (zoomPreview) { clearTimeout(zoomPreview.timer); zoomPreview = null;
    $('#page-holder').style.transform = ''; $('#page-holder2').style.transform = ''; }
  resetZoomPadding();
  const wrap = $('#viewer-wrap');
  const vs = pageViewSize(curPage());
  const across = pagesAcross();
  const avail = paneAvail();
  scale = clampScale(Math.min(
    (avail.w - 44 - (across - 1) * 18) / (vs.w * across),
    (avail.h - 44) / vs.h));
  renderPage();
  wrap.scrollLeft = 0; wrap.scrollTop = 0;
  if (viewMode === 'split') { $('#viewer').scrollLeft = 0; $('#viewer').scrollTop = 0; }
}
/* v10.1：符合寬度/頁面模式下，可視畫布尺寸改變（左窗格開關/拖寬、
   右屬性窗格、視窗 resize/最大化）時自動重算倍率，避免頁面被切邊。
   以實際 #viewer-wrap clientWidth/Height（含捲軸）計算。 */
let refitTimer = null, lastWrapW = 0, lastWrapH = 0;
function refitIfFitMode() {
  if (!fitMode || !pages.length) return;
  clearTimeout(refitTimer);
  refitTimer = setTimeout(() => {
    if (!fitMode || !pages.length) return;
    if (fitMode === 'width') fitWidth(); else fitPage();
  }, 60);
}
if (window.ResizeObserver) {
  new ResizeObserver((entries) => {
    const r = entries[0].contentRect;
    if (Math.abs(r.width - lastWrapW) > 2 || Math.abs(r.height - lastWrapH) > 2) {
      lastWrapW = r.width; lastWrapH = r.height;
      refitIfFitMode();
    }
  }).observe(document.querySelector('#viewer-wrap'));
}
window.addEventListener('resize', refitIfFitMode);
/* ---------- v12 檢視模式（單頁/雙頁/分割） ----------
   舊 bug：切雙頁/分割後不重算倍率，第二頁落在視窗外，看起來沒作用。
   setViewMode 統一處理：離開連續捲動、分割 DOM 掛載/還原、
   按鈕高亮、需要時符合寬度（兩頁並排或分割半寬都完整可見）。 */
function ensureSplitDom() {
  const wrap = $('#viewer-wrap');
  let pane = $('#split-pane');
  if (!pane) {
    const divider = document.createElement('div');
    divider.id = 'split-divider';
    divider.title = '拖曳調整分割比例';
    pane = document.createElement('div');
    pane.id = 'split-pane';
    pane.innerHTML =
      '<div id="split-bar"><strong>分割區</strong>' +
      '<button id="split-prev" title="分割區上一頁">‹</button>' +
      '<input id="split-page-input" type="number" min="1" title="分割區頁碼">' +
      '<button id="split-next" title="分割區下一頁">›</button>' +
      '<button id="split-swap" title="與主區交換頁面">交換</button>' +
      '<button id="split-orient-btn" title="切換左右/上下分割">上下分割</button>' +
      '<button id="split-close" title="結束分割檢視">✕ 結束分割</button></div>' +
      '<div id="split-scroll"></div>';
    wrap.appendChild(divider);
    wrap.appendChild(pane);
    const setSplitPage = (i) => {
      if (!pages.length) return;
      splitPage = Math.max(0, Math.min(pages.length - 1, i));
      renderSecondPage();
      status('分割區：第 ' + (splitPage + 1) + ' 頁');
    };
    pane.querySelector('#split-prev').addEventListener('click', () => setSplitPage(splitPage - 1));
    pane.querySelector('#split-next').addEventListener('click', () => setSplitPage(splitPage + 1));
    pane.querySelector('#split-page-input').addEventListener('change', (e) =>
      setSplitPage((parseInt(e.target.value, 10) || 1) - 1));
    pane.querySelector('#split-swap').addEventListener('click', () => {
      const old = current; const target = splitPage; splitPage = old;
      goPage(target);
      status('已交換：主區第 ' + (target + 1) + ' 頁，分割區第 ' + (old + 1) + ' 頁');
    });
    pane.querySelector('#split-orient-btn').addEventListener('click', () => actions.splitOrient());
    pane.querySelector('#split-close').addEventListener('click', () => setViewMode('single'));
    /* 分割區滾輪：先捲動本區，到底/頂再滾翻分割區頁（不影響主區） */
    let sAcc = 0, sDir = 0, sAt = 0, sTurnAt = 0;
    pane.querySelector('#split-scroll').addEventListener('wheel', (e) => {
      if (e.ctrlKey || e.metaKey) return;
      const sc = e.currentTarget;
      const dy = e.deltaMode === 1 ? e.deltaY * 33 : e.deltaY;
      if (Math.abs(dy) < 1 || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
      const dir = dy > 0 ? 1 : -1;
      const maxTop = Math.max(0, sc.scrollHeight - sc.clientHeight);
      const atEdge = dir > 0 ? sc.scrollTop >= maxTop - 2 : sc.scrollTop <= 2;
      if (!atEdge) { sAcc = 0; return; }
      const now = Date.now();
      if (now - sTurnAt < 350) { e.preventDefault(); return; }
      if (sDir !== dir || now - sAt > 450) { sAcc = 0; sDir = dir; }
      sAt = now; sAcc += Math.abs(dy);
      e.preventDefault();
      if (sAcc < 50) return;
      sAcc = 0; sTurnAt = now;
      setSplitPage(splitPage + dir);
      sc.scrollTop = dir > 0 ? 0 : Math.max(0, sc.scrollHeight - sc.clientHeight);
    }, { passive: false });
    /* 分割線拖曳（真實滑鼠拖曳，比例 20%–80%） */
    divider.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      divider.classList.add('dragging');
      try { divider.setPointerCapture(e.pointerId); } catch (err) { /* 合成事件 capture 失敗時靠 document 監聽 */ }
      const move = (ev) => {
        const r = wrap.getBoundingClientRect();
        splitRatio = splitOrient === 'row'
          ? Math.max(0.2, Math.min(0.8, (ev.clientX - r.left) / r.width))
          : Math.max(0.2, Math.min(0.8, (ev.clientY - r.top) / r.height));
        applySplitLayout();
      };
      const up = () => {
        divider.classList.remove('dragging');
        document.removeEventListener('pointermove', move);
        document.removeEventListener('pointerup', up);
        if (fitMode) refitIfFitMode();
      };
      document.addEventListener('pointermove', move);
      document.addEventListener('pointerup', up);
    });
  }
  return pane;
}
function applySplitLayout() {
  const wrap = $('#viewer-wrap');
  const viewer = $('#viewer');
  wrap.classList.toggle('split-row', viewMode === 'split' && splitOrient === 'row');
  wrap.classList.toggle('split-col', viewMode === 'split' && splitOrient === 'col');
  if (viewMode === 'split') {
    viewer.style.flex = '0 0 ' + (splitRatio * 100) + '%';
    const btn = $('#split-orient-btn');
    if (btn) btn.textContent = splitOrient === 'row' ? '上下分割' : '左右分割';
  } else {
    viewer.style.flex = '';
  }
}
function setViewMode(mode) {
  if (!pages.length && mode !== 'single') { status('請先開啟 PDF'); return; }
  if (document.querySelector('#scroll-view') && mode !== 'single') {
    const b = $('#btn-scroll'); if (b) b.click(); // 先離開連續捲動
  }
  const prev = viewMode;
  viewMode = mode;
  const wrap = $('#viewer-wrap');
  if (mode === 'split') {
    if (prev !== 'split') {
      splitPage = Math.min(pages.length - 1, current + 1);
      if (splitPage === current && pages.length > 1) splitPage = current - 1;
    }
    const pane = ensureSplitDom();
    $('#split-scroll').appendChild($('#page-holder2'));
    pane.hidden = false;
    $('#split-divider').hidden = false;
  } else {
    const pane = $('#split-pane');
    if (pane) { pane.hidden = true; $('#split-divider').hidden = true; }
    $('#viewer').appendChild($('#page-holder2'));
  }
  applySplitLayout();
  $('#btn-twopage').classList.toggle('active', mode === 'two');
  $('#btn-split').classList.toggle('active', mode === 'split');
  const coverBtn = $('#btn-cover-alone');
  if (coverBtn) coverBtn.classList.toggle('active', coverAlone);
  /* 倍率：符合模式直接重算；手動倍率下若並排/半寬放不下也符合寬度，
     確保第二頁/分割區真的看得到（舊版落在視窗外＝看似沒作用）。 */
  // v12.1：模式切換強制全頁重排重繪 + 符合寬度 + 捲動歸零。
  // 舊行為保留手動倍率與殘留捲動，實機出現雙頁左右縮放不一致/裁切。
  resetZoomPadding();
  wrap.scrollLeft = 0; wrap.scrollTop = 0;
  const viewerEl = $('#viewer'); viewerEl.scrollLeft = 0; viewerEl.scrollTop = 0;
  const ss = $('#split-scroll'); if (ss) { ss.scrollLeft = 0; ss.scrollTop = 0; }
  if (pages.length) fitWidth(); else renderPage();
  requestAnimationFrame(() => { if (fitMode === 'width') fitWidth(); });
  status(mode === 'two'
    ? '雙頁檢視：第 ' + (current + 1) + (secondPageIndex() >= 0
        ? '、' + (secondPageIndex() + 1) + ' 頁並排' : ' 頁（封面單獨）')
    : mode === 'split'
      ? '分割檢視（' + (splitOrient === 'row' ? '左右' : '上下') +
        '）：主區第 ' + (current + 1) + ' 頁，分割區第 ' + (splitPage + 1) +
        ' 頁，兩區可獨立捲動，拖分割線調整比例'
      : '單頁檢視：第 ' + (current + 1) + ' 頁');
}

function refreshAll() { buildThumbs(); renderPage(); }
/* v12.1 工作階段還原：舊版直接套用儲存倍率（103%）且不歸零捲動，
   實機一打開頁頂/右側被切。還原只保留頁碼，倍率一律重新符合寬度。 */
function restoreView(page, storedScale) {
  if (!pages.length) return;
  current = Math.max(0, Math.min(pages.length - 1, page || 0));
  resetZoomPadding();
  const wrap = $('#viewer-wrap');
  wrap.scrollLeft = 0; wrap.scrollTop = 0;
  fitWidth();
  requestAnimationFrame(() => requestAnimationFrame(() => {
    if (fitMode === 'width') fitWidth();
    wrap.scrollLeft = 0; wrap.scrollTop = 0;
  }));
  void storedScale;
}
const TOOL_LABEL = { select: '選取工具', editannot: '編輯註解工具（點選註解編輯）', hand: '手形（拖曳平移）', zoomtool: '縮放（框選放大，Alt 縮小）', editobjects: '編輯物件（點既有圖片）', textsel: '選取文字（拖曳流動選取，雙擊選詞）', edittext: '編輯文字（點文字區塊原地編輯）',
  typewriter: '打字機', text: '文字框', cover: '覆蓋改字（拖曳框選）', highlight: '螢光筆（拖曳選字標記）', underline: '底線（拖曳選字標記）', strikethrough: '刪除線（拖曳選字標記）', freehand: '手繪',
  rect: '矩形', ellipse: '橢圓', line: '直線', arrow: '箭頭', polygon: '多邊形（逐點點擊，雙擊完成）',
  polyline: '折線（逐點點擊，雙擊完成）', cloud: '雲朵（拖曳框選）', note: '便利貼', callout: '引出線（先點目標再拖框）',
  stamp: '蓋章', placeholder: '簽名提示框', attachann: '附件註解', link: '連結（拖曳框選）', redact: '標記遮蔽（拖曳框選）',
  snapshot: '快照（拖曳框選）', crop: '裁切（拖曳框選）', measureDist: '測量距離（點兩點，雙擊完成）',
  measurePerim: '測量周長（逐點點擊）', measureArea: '測量面積（逐點點擊）',
  fieldText: '建立文字欄位（拖曳）', fieldCheck: '建立勾選框（拖曳）', fieldDropdown: '建立下拉選單（拖曳）',
  fieldRadio: '建立單選鈕（拖曳）', fieldButton: '建立按鈕（拖曳）', fieldList: '建立清單方塊（拖曳）', fieldSignature: '建立簽名欄位（拖曳）',
  proofInsert: '校對：插入文字（點插入位置）', proofReplace: '校對：取代文字（拖曳框選原文）', proofDelete: '校對：刪除文字（拖曳框選）', proofCorrect: '校對：修正文字（拖曳框選）', freehighlight: '自由螢光（自由拖曳塗抹）' };
function syncToolHighlight(t) {
  // 同一 tool 在同一面板有多顆按鈕（如選取工具/編輯註解工具/選擇）時，
  // 每個面板只亮第一顆，避免同時高亮（#15）；split-item 不參與高亮。
  const litPanels = new Set();
  $$('.tool').forEach(b => {
    let on = b.dataset.tool === t && !b.classList.contains('split-item');
    if (on) {
      const panel = b.closest('.panel') || b.parentElement;
      if (litPanels.has(panel)) on = false; else litPanels.add(panel);
    }
    b.classList.toggle('active', on);
  });
}
function setTool(t) {
  tool = t;
  polyPoints = null; draftAnn = null;
  /* 工具狀態唯一：同一工具在多個面板/分割選單有入口時，每個面板
     只高亮第一個入口（分割選單項目不高亮），可見面板永遠只有一個高亮。
     舊 bug：選取工具與編輯註解工具同為 data-tool=select，兩顆同時亮。 */
  const seenPanels = new Set();
  $$('.tool').forEach(b => {
    let on = false;
    if (b.dataset.tool === t && !b.classList.contains('split-item')) {
      const panel = b.closest('.panel');
      const key = panel ? panel.dataset.panel : '';
      if (!seenPanels.has(key)) { seenPanels.add(key); on = true; }
    }
    b.classList.toggle('active', on);
    if (b.classList.contains('rb-lg') || b.classList.contains('rb-sm'))
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
  });
  if (t === 'highlight' && $('#opt-color').value === '#d32f2f') $('#opt-color').value = '#ffee58';
  $('#overlay').style.cursor = ({select:'default',editannot:'default',hand:'grab',zoomtool:'zoom-in',textsel:'text',highlight:'text',underline:'text',strikethrough:'text',edittext:'text',text:'text',typewriter:'text',editobjects:'default'})[t] || 'crosshair';
  const label = TOOL_LABEL[t] || t;
  status('工具：' + label);
  const tl = $('#tool-label');
  if (tl) { tl.textContent = '工具：' + label; tl.dataset.tool = t; }
  if (typeof renderFormLayer === 'function') renderFormLayer();
  if (t === 'highlight' && $('#opt-color').value === '#d32f2f')
    $('#opt-color').value = (store.prefs && store.prefs.highlightColor) || '#ffee58';
  drawOverlay();
}
async function deleteSelected() {
  if (!pages.length || (selectedId == null && !multiSel.size)) { status('請先用「選取」點選一個註解'); return; }
  if (store.prefs && store.prefs.confirmDelete) {
    const okDel = await showModal('刪除註解', '<p>確定刪除選取的註解？</p>');
    if (!okDel) return;
  }
  pushHistory();
  const ids = multiSel.size ? multiSel : new Set([selectedId]);
  pages.forEach(pg => { pg.anns = pg.anns.filter(a => !ids.has(a.id)); });
  selectedId = null; multiSel.clear();
  drawOverlay(); buildAnnotList(); buildFormPanel(); updateProps();
  status('已刪除');
}

/* ---------- 匯出 / 儲存 ---------- */
async function buildOutput(onlyIndices, extraOpts) {
  if (!fontBytes) fontBytes = await window.api.readFont();
  return window.ExportCore.buildPdf(Object.assign({
    PDFLib, fontkit: window.fontkit, fontBytes,
    sources: sources.map(s => s.bytes),
    sourceFields: sources.map(s => s.fields),
    pages, formValues, metadata,
    newFieldValues: extras.newFieldValues,
    watermark: extras.watermark, headerFooter: extras.headerFooter,
    bookmarks: extras.bookmarks, attachments: extras.attachments,
    flattenForms: $('#opt-flatten').checked,
    icc: extras.icc || null, tags: extras.tags || null,
    onlyIndices: onlyIndices || null
  }, extraOpts || {}));
}
function defaultSaveName(suffix) {
  const base = metadata.title || (sources[0] ? sources[0].name.replace(/\.pdf$/i, '') : '文件');
  return base + (suffix || '-編輯後') + '.pdf';
}
let coverWarned = false;
async function saveAs(onlyIndices, defaultName, extraOpts, transform) {
  if (!pages.length) { status('請先開啟 PDF'); return null; }
  if (!coverWarned && pages.some(pg => (pg.anns || []).some(a => a.type === 'cover' || a.type === 'textblock'))) {
    coverWarned = true;
    const okWarn = await showModal('編輯文字將真改寫',
      '<p>這份文件有「編輯文字/覆蓋改字」修改。存檔時程式會把編輯區塊的舊文字' +
      '自 PDF 內容串流真正移除，再寫入新字，舊內容搜尋不到。</p>' +
      '<p>少數複雜頁面（文字藏在表單物件內）可能移除不到，屆時會保留遮蓋並跳出警告；' +
      '機密內容仍建議用「標記遮蔽 → 套用遮蔽」。</p>',
      '了解，繼續存檔');
    if (!okWarn) { status('已取消存檔'); return null; }
  }
  status('產生 PDF 中…');
  try {
    let bytes = await buildOutput(onlyIndices, extraOpts);
    if (transform) bytes = await transform(bytes);
    const saved = await window.api.savePdf(bytes, defaultName || defaultSaveName());
    if (saved && !onlyIndices && sources[0] && /[\\/]/.test(String(saved))) {
      // 另存後更新原路徑，後續 Ctrl+S 存到新位置（#7）
      sources[0].path = String(saved);
      sources[0].name = String(saved).split(/[\\/]/).pop();
    }
    status(saved ? '已儲存：' + saved : '已取消儲存');
    return saved;
  } catch (err) {
    console.error(err);
    status('儲存失敗：' + err.message);
    return null;
  }
}
function parsePageRange(text, total) {
  const out = [];
  String(text || '').split(/[,，]/).forEach((part) => {
    const m = part.trim().match(/^(\d+)\s*-\s*(\d+)$/);
    if (m) {
      const a = Math.max(1, +m[1]), b = Math.min(total, +m[2]);
      for (let i = a; i <= b; i++) out.push(i - 1);
    } else if (/^\d+$/.test(part.trim())) {
      const v = +part.trim();
      if (v >= 1 && v <= total) out.push(v - 1);
    }
  });
  return out;
}
/* 一站式列印對話框（依手冊第 12 章欄位）：印表機/份數/逐份、頁面範圍/子集/反向、
   放置與縮放（符合/實際/自訂%/多頁合一/小冊子）、紙張/方向/灰階。
   產生列印用 PDF 後交系統列印對話框選印表機。 */
async function printDoc() {
  if (!pages.length) { status('請先開啟 PDF'); return; }
  const ok = await showModal('列印',
    '<h4>印表機</h4>' +
    '<div class="row"><label>份數</label><input id="pr-copies" type="number" value="1" min="1" max="99">' +
    '<label><input id="pr-collate" type="checkbox" checked> 逐份列印</label></div>' +
    '<h4>頁面範圍</h4>' +
    '<div class="row"><label><input type="radio" name="pr-range" value="all" checked> 全部（' + pages.length + ' 頁）</label>' +
    '<label><input type="radio" name="pr-range" value="current"> 目前頁（第 ' + (current + 1) + ' 頁）</label>' +
    '<label><input type="radio" name="pr-range" value="custom"> 自訂</label>' +
    '<input id="pr-custom" type="text" placeholder="如 1-3,5,8-10"></div>' +
    '<div class="row"><label>子集</label><select id="pr-subset"><option value="all">全部</option>' +
    '<option value="odd">奇數頁</option><option value="even">偶數頁</option></select>' +
    '<label><input id="pr-reverse" type="checkbox"> 反向列印</label></div>' +
    '<h4>頁面放置與縮放</h4>' +
    '<div class="row"><label>類型</label><select id="pr-type">' +
    '<option value="fit">符合紙張</option><option value="actual">實際大小</option>' +
    '<option value="custom">自訂縮放</option><option value="nup2">多頁合一 2 合 1</option>' +
    '<option value="nup4">多頁合一 4 合 1</option><option value="booklet">小冊子</option></select>' +
    '<label>縮放 %</label><input id="pr-zoom" type="number" value="100" min="10" max="400"></div>' +
    '<h4>紙張與進階</h4>' +
    '<div class="row"><label>紙張</label><select id="pr-paper"><option value="a4">A4</option>' +
    '<option value="a3">A3</option><option value="letter">Letter</option><option value="legal">Legal</option></select>' +
    '<label>方向</label><select id="pr-orient"><option value="portrait">直向</option>' +
    '<option value="landscape">橫向</option></select>' +
    '<label><input id="pr-gray" type="checkbox"> 灰階列印</label></div>' +
    '<p class="hint">按「列印」後會產生列印用 PDF 並開啟系統列印視窗，在那裡選印表機與雙面設定。</p>',
    '列印');
  if (!ok) return;
  const rangeKind = document.querySelector('input[name="pr-range"]:checked').value;
  let indices = rangeKind === 'current' ? [current]
    : rangeKind === 'custom' ? parsePageRange($('#pr-custom').value, pages.length)
    : pages.map((_, i) => i);
  const subset = $('#pr-subset').value;
  if (subset === 'odd') indices = indices.filter((i) => i % 2 === 0);
  if (subset === 'even') indices = indices.filter((i) => i % 2 === 1);
  if ($('#pr-reverse').checked) indices.reverse();
  if (!indices.length) { status('列印範圍沒有頁面，請檢查自訂範圍'); return; }
  const copies = Math.max(1, Math.min(99, parseInt($('#pr-copies').value, 10) || 1));
  const collate = $('#pr-collate').checked;
  let order = [];
  if (collate) { for (let c = 0; c < copies; c++) order.push(...indices); }
  else indices.forEach((i) => { for (let c = 0; c < copies; c++) order.push(i); });
  const type = $('#pr-type').value;
  const paperSizes = { a4: [595, 842], a3: [842, 1191], letter: [612, 792], legal: [612, 1008] };
  let [sheetW, sheetH] = paperSizes[$('#pr-paper').value] || paperSizes.a4;
  if ($('#pr-orient').value === 'landscape') [sheetW, sheetH] = [sheetH, sheetW];
  status('準備列印…');
  try {
    let bytes = await buildOutput(order);
    if (type === 'nup2' || type === 'nup4' || type === 'booklet') {
      const cols = 2, rows = type === 'nup4' ? 2 : 1;
      bytes = await window.ExportCore.imposePdf({ PDFLib, bytes, cols, rows,
        sheetW: Math.max(sheetW, sheetH), sheetH: Math.min(sheetW, sheetH),
        order: type === 'booklet' ? window.ExportCore.bookletOrder(order.length) : undefined });
    } else if (type === 'fit' || type === 'custom') {
      const zoom = type === 'fit' ? null : (parseFloat($('#pr-zoom').value) || 100) / 100;
      bytes = await window.ExportCore.imposePdf({ PDFLib, bytes, cols: 1, rows: 1,
        sheetW, sheetH, zoom });
    }
    if ($('#pr-gray').checked && window.Core3 && window.Core3.grayscaleConvert) {
      const gr = await window.Core3.grayscaleConvert({ PDFLib, bytes }); bytes = gr.bytes || gr;
    }
    await window.api.printPdf(bytes);
    status('已產生列印用 PDF（' + order.length + ' 頁次），請在系統列印視窗選印表機');
  } catch (err) { status('列印準備失敗：' + err.message); }
}
async function extractAllText(indices) {
  const out = [];
  for (const i of indices) out.push(await pageLines(pages[i]));
  return out;
}
async function extractAllBlocks(indices) {
  const out = [];
  for (const i of indices) {
    const { items } = await pageText(pages[i]);
    out.push(window.V7Core ? window.V7Core.itemsToBlocks(items) : []);
  }
  return out;
}

/* ---------- 簽名與圖片 ---------- */
async function signatureFlow() {
  if (!pages.length) { status('請先開啟 PDF'); return; }
  const okPromise = showModal('手寫簽名',
    '<canvas id="sign-pad" width="800" height="360"></canvas>' +
    '<div class="row"><button id="sign-clear" type="button">清除重寫</button>' +
    '<span class="hint">用滑鼠簽名，按確定後點頁面要放的位置。</span></div>');
  const pad = $('#sign-pad');
  const ctx = pad.getContext('2d');
  ctx.lineWidth = 4; ctx.lineCap = 'round'; ctx.strokeStyle = '#1a237e';
  let drawing = false, last = null, hasInk = false;
  const pos = e => {
    const r = pad.getBoundingClientRect();
    return [(e.clientX - r.left) * pad.width / r.width, (e.clientY - r.top) * pad.height / r.height];
  };
  pad.addEventListener('pointerdown', e => { drawing = true; last = pos(e); pad.setPointerCapture(e.pointerId); });
  pad.addEventListener('pointermove', e => {
    if (!drawing) return;
    const p = pos(e);
    ctx.beginPath(); ctx.moveTo(last[0], last[1]); ctx.lineTo(p[0], p[1]); ctx.stroke();
    last = p; hasInk = true;
  });
  pad.addEventListener('pointerup', () => { drawing = false; });
  $('#sign-clear').addEventListener('click', () => { ctx.clearRect(0, 0, pad.width, pad.height); hasInk = false; });
  const ok = await okPromise;
  if (!ok || !hasInk) { if (ok) status('還沒簽名，已取消'); return; }
  pendingPlace = { type: 'signature', dataUrl: pad.toDataURL('image/png'), w: 200, h: 90 };
  status('請點一下頁面上要放簽名的位置');
}
async function imageFlow() {
  if (!pages.length) { status('請先開啟 PDF'); return; }
  const img = await window.api.openImage();
  if (!img) return;
  const el = new Image();
  el.onload = () => {
    const w = Math.min(320, el.naturalWidth);
    pendingPlace = { type: 'image', dataUrl: img.dataUrl, w, h: w * el.naturalHeight / el.naturalWidth };
    status('請點一下頁面上要放圖片的位置');
  };
  el.src = img.dataUrl;
}

/* ---------- 頁面操作 ---------- */
function pageOp(fn, msg) {
  if (!pages.length) { status('請先開啟 PDF'); return; }
  pushHistory();
  fn();
  current = Math.max(0, Math.min(pages.length - 1, current));
  selectedId = null; multiSel.clear();
  refreshAll(); buildAnnotList(); updateProps();
  if (msg) status(msg);
}
function needDoc() {
  if (!pages.length) { status('請先開啟 PDF'); return false; }
  return true;
}

/* ---------- 附件 / 圖層面板 ---------- */
async function buildAttachPanel() {
  const list = $('#attach-list');
  const layerList = $('#layer-list');
  if (!sources.length) return;
  list.innerHTML = '';
  let found = 0;
  try {
    const atts = await sources[0].doc.getAttachments();
    if (atts) {
      Object.values(atts).forEach(at => {
        found++;
        const div = document.createElement('div');
        div.className = 'attach-item';
        div.innerHTML = '<span>📎 ' + esc(at.filename) + '</span>';
        const btn = document.createElement('button');
        btn.textContent = '儲存';
        btn.addEventListener('click', async () => {
          const saved = await window.api.saveFile(at.content, at.filename);
          status(saved ? '附件已儲存：' + saved : '已取消');
        });
        div.appendChild(btn);
        list.appendChild(div);
      });
    }
  } catch (e) { /* ignore */ }
  (extras.attachments || []).forEach((at, i) => {
    found++;
    const div = document.createElement('div');
    div.className = 'attach-item';
    div.innerHTML = '<span>📎 ' + esc(at.name) + '（待嵌入）</span>';
    const btn = document.createElement('button');
    btn.textContent = '移除';
    btn.addEventListener('click', () => { pushHistory(); extras.attachments.splice(i, 1); buildAttachPanel(); });
    div.appendChild(btn);
    list.appendChild(div);
  });
  if (!found) list.innerHTML = '<p class="hint">無附件</p>';
  // 圖層
  layerList.innerHTML = '';
  try {
    const doc = await PDFLib.PDFDocument.load(sources[0].bytes, { ignoreEncryption: true });
    const groups = doc.getOptionalContentGroups ? doc.getOptionalContentGroups() : [];
    if (!groups || !groups.length) {
      layerList.innerHTML = '<p class="hint">這份文件沒有圖層（OCG）。</p>';
    } else {
      groups.forEach(g => {
        const name = g.name || String(g);
        const div = document.createElement('div');
        div.className = 'layer-item';
        const cb = document.createElement('input');
        cb.type = 'checkbox'; cb.checked = g.visible !== false;
        cb.addEventListener('change', async () => {
          try {
            const d2 = await PDFLib.PDFDocument.load(sources[0].bytes, { ignoreEncryption: true });
            d2.setOptionalContentGroupVisibility(name, cb.checked);
            const newBytes = await d2.save();
            const src = await loadSource(sources[0].name, newBytes, sources[0].path);
            src.textCache = sources[0].textCache;
            sources[0] = src;
            renderPage(); buildThumbs();
            status('圖層「' + name + '」已' + (cb.checked ? '顯示' : '隱藏') + '，另存時生效');
          } catch (err) { status('圖層切換失敗：' + err.message); }
        });
        div.appendChild(cb);
        div.appendChild(document.createTextNode(name));
        layerList.appendChild(div);
      });
    }
  } catch (e) {
    layerList.innerHTML = '<p class="hint">無法讀取圖層資訊。</p>';
  }
}

/* ---------- 功能動作 ---------- */
async function openFlow(newTab) {
  const files = await window.api.openPdf(false);
  if (files.length) openDocument(files[0].name, files[0].bytes, files[0].path, newTab);
}
async function imagesToPages(files) {
  const newPages = [];
  for (const f of files) {
    const ext = f.name.split('.').pop().toLowerCase();
    const mime = ext === 'jpg' ? 'image/jpeg' : 'image/' + ext;
    let bin = '';
    for (let i = 0; i < f.bytes.length; i += 8192) bin += String.fromCharCode.apply(null, f.bytes.subarray(i, i + 8192));
    const dataUrl = 'data:' + mime + ';base64,' + btoa(bin);
    const img = await loadImage(dataUrl);
    const w = 595, h = Math.round(595 * img.naturalHeight / img.naturalWidth);
    newPages.push({ id: uid++, src: -1, srcIndex: -1, blank: false, imageDataUrl: dataUrl, w, h: Math.min(h, 1684), rot: 0, anns: [] });
  }
  return newPages;
}
async function createFromImages() {
  const files = await window.api.openFiles({ title: '選擇圖片（可多選）', multi: true,
    filters: [{ name: '圖片', extensions: ['png', 'jpg', 'jpeg'] }] });
  if (!files.length) return;
  const newPages = await imagesToPages(files);
  saveDocState();
  docs.push({ name: '圖片文件.pdf', sources: [], pages: newPages, current: 0,
    formValues: {}, metadata: { title: '圖片文件', author: '' }, extras: freshExtras(),
    undoStack: [], redoStack: [], scale: 1.2 });
  activeDoc = -1;
  await switchDoc(docs.length - 1);
  fitWidth();
  status('已從 ' + files.length + ' 張圖片建立 PDF，可用 OCR 辨識文字');
}
async function createFromText() {
  const ok = await showModal('從文字建立 PDF',
    '<p class="hint">貼上文字，或按取消後用「合併多檔建立」選 .txt 檔。</p>' +
    '<textarea id="ct-text" rows="10" placeholder="輸入或貼上文字"></textarea>' +
    '<div class="row"><label>標題</label><input id="ct-title" type="text" value="文字文件"></div>');
  if (!ok) return;
  const text = $('#ct-text').value;
  if (!text.trim()) { status('沒有輸入文字'); return; }
  const linesPerPage = 38;
  const allLines = [];
  text.split('\n').forEach(para => {
    if (!para) { allLines.push(''); return; }
    for (let i = 0; i < para.length; i += 42) allLines.push(para.slice(i, i + 42));
  });
  const newPages = [];
  for (let i = 0; i < allLines.length; i += linesPerPage) {
    newPages.push({ id: uid++, src: -1, srcIndex: -1, blank: true, w: 595, h: 842, rot: 0,
      anns: [{ id: uid++, type: 'text', text: allLines.slice(i, i + linesPerPage).join('\n'),
        x: 56, yTop: 786, w: 483, size: 14, color: '#000000' }] });
  }
  saveDocState();
  docs.push({ name: ($('#ct-title').value || '文字文件') + '.pdf', sources: [], pages: newPages, current: 0,
    formValues: {}, metadata: { title: $('#ct-title').value, author: '' }, extras: freshExtras(),
    undoStack: [], redoStack: [], scale: 1.2 });
  activeDoc = -1;
  await switchDoc(docs.length - 1);
  fitWidth();
  status('已建立文字 PDF，共 ' + newPages.length + ' 頁');
}

const actions = {
  open: () => openFlow(false),
  openTab: () => openFlow(true),
  // #7：Ctrl+S 原地儲存（無原路徑時另存），Ctrl+Shift+S 另存新檔
  save: () => {
    if (sources[0] && sources[0].path && actions.v8SaveOverwrite) return actions.v8SaveOverwrite();
    return saveAs(null);
  },
  saveAs: () => saveAs(null),
  saveOptimized: async () => {
    if (!needDoc()) return;
    const normal = await buildOutput(null);
    const optimized = await buildOutput(null, { optimize: true });
    const kb = b => (b.length / 1024).toFixed(0) + ' KB';
    const ok = await showModal('最佳化另存',
      '<p>一般另存：' + kb(normal) + '<br>最佳化後：' + kb(optimized) + '</p>' +
      '<p class="hint">最佳化使用物件串流壓縮並移除冗餘。按確定儲存最佳化版。</p>');
    if (!ok) return;
    const saved = await window.api.savePdf(optimized, defaultSaveName('-最佳化'));
    status(saved ? '已儲存：' + saved : '已取消');
  },
  optimizeInfo: () => actions.saveOptimized(),
  print: printDoc,
  props: async () => {
    if (!needDoc()) return;
    const vs = pageViewSize(curPage());
    const mm = v => (v * 25.4 / 72).toFixed(1);
    const ok = await showModal('文件屬性',
      '<div class="row"><label>頁數</label><span>' + pages.length + ' 頁</span></div>' +
      '<div class="row"><label>本頁大小</label><span>' + mm(vs.baseW) + ' × ' + mm(vs.baseH) + ' mm</span></div>' +
      '<div class="row"><label>標題</label><input id="prop-title" type="text" value="' + escapeAttr(metadata.title) + '"></div>' +
      '<div class="row"><label>作者</label><input id="prop-author" type="text" value="' + escapeAttr(metadata.author) + '"></div>' +
      '<div class="row"><label>主題</label><input id="prop-subject" type="text" value="' + escapeAttr(metadata.subject || '') + '"></div>' +
      '<div class="row"><label>關鍵字</label><input id="prop-kw" type="text" value="' + escapeAttr(metadata.keywords || '') + '" placeholder="逗號分隔"></div>');
    if (!ok) return;
    pushHistory();
    metadata.title = $('#prop-title').value;
    metadata.author = $('#prop-author').value;
    metadata.subject = $('#prop-subject').value;
    metadata.keywords = $('#prop-kw').value;
    status('文件屬性已更新，另存新檔時生效');
  },
  createImages: createFromImages,
  imagesToPdf: createFromImages,
  createText: createFromText,
  createWeb: async () => {
    const ok = await showModal('從網頁建立 PDF',
      '<div class="row"><label>網址</label><input id="web-url" type="text" placeholder="https://example.com"></div>' +
      '<p class="hint">需要網路連線；會把網頁列印成 A4 PDF 開在新分頁。</p>');
    if (!ok) return;
    let url = $('#web-url').value.trim();
    if (!url) return;
    if (!/^https?:\/\//i.test(url)) url = 'https://' + url;
    status('抓取網頁中…');
    try {
      const bytes = await window.api.urlToPdf(url);
      await openDocument(url.replace(/^https?:\/\//, '').slice(0, 40) + '.pdf', bytes, null, true);
    } catch (err) { status('網頁轉 PDF 失敗：' + err.message); }
  },
  combine: async () => {
    const files = await window.api.openFiles({ title: '選擇要合併的檔案（PDF/圖片/文字）', multi: true,
      filters: [{ name: '支援檔案', extensions: ['pdf', 'png', 'jpg', 'jpeg', 'txt', 'md'] }] });
    if (!files.length) return;
    const pdfs = files.filter(f => /\.pdf$/i.test(f.name));
    const imgs = files.filter(f => /\.(png|jpe?g)$/i.test(f.name));
    const txts = files.filter(f => /\.(txt|md)$/i.test(f.name));
    if (pdfs.length) await openDocument(pdfs[0].name, pdfs[0].bytes, pdfs[0].path, true);
    else if (imgs.length) { await createFromImagesFrom(imgs); }
    else {
      saveDocState();
      docs.push({ name: '合併文件.pdf', sources: [], pages: [{ id: uid++, src: -1, srcIndex: -1, blank: true, w: 595, h: 842, rot: 0, anns: [] }],
        current: 0, formValues: {}, metadata: { title: '合併文件', author: '' }, extras: freshExtras(), undoStack: [], redoStack: [], scale: 1.2 });
      activeDoc = -1; await switchDoc(docs.length - 1);
    }
    if (pdfs.length > 1) await mergeDocuments(pdfs.slice(1));
    if (imgs.length && pdfs.length) {
      pushHistory();
      pages.push(...await imagesToPages(imgs));
      refreshAll();
    }
    for (const t of txts) {
      pushHistory();
      const text = new TextDecoder().decode(t.bytes);
      pages.push({ id: uid++, src: -1, srcIndex: -1, blank: true, w: 595, h: 842, rot: 0,
        anns: [{ id: uid++, type: 'text', text: text.slice(0, 3000), x: 56, yTop: 786, w: 483, size: 13, color: '#000' }] });
    }
    refreshAll();
    status('合併完成，共 ' + pages.length + ' 頁');
  },
  portfolio: async () => {
    const files = await window.api.openFiles({ title: '選擇要放進作品集的檔案', multi: true });
    if (!files.length) return;
    const ok = await showModal('建立 PDF 作品集',
      '<div class="row"><label>作品集標題</label><input id="pf-title" type="text" value="文件作品集"></div>' +
      '<p class="hint">會產生一份封面頁列出檔案清單，所有檔案以附件形式嵌入 PDF，在閱讀器的附件面板開啟。</p>');
    if (!ok) return;
    const title = $('#pf-title').value || '文件作品集';
    const listing = files.map((f, i) => (i + 1) + '. ' + f.name + '（' + (f.bytes.length / 1024).toFixed(0) + ' KB）').join('\n');
    saveDocState();
    docs.push({ name: title + '.pdf', sources: [],
      pages: [{ id: uid++, src: -1, srcIndex: -1, blank: true, w: 595, h: 842, rot: 0, anns: [
        { id: uid++, type: 'text', text: title, x: 56, yTop: 760, w: 483, size: 28, color: '#2f6fed', bold: true },
        { id: uid++, type: 'text', text: '附件檔案清單：\n\n' + listing + '\n\n請在 PDF 閱讀器的「附件」面板開啟各檔案。',
          x: 56, yTop: 700, w: 483, size: 14, color: '#000' }
      ] }],
      current: 0, formValues: {}, metadata: { title, author: '' },
      extras: Object.assign(freshExtras(), { attachments: files.map(f => ({ name: f.name, bytes: f.bytes })) }),
      undoStack: [], redoStack: [], scale: 1.2 });
    activeDoc = -1;
    await switchDoc(docs.length - 1);
    status('作品集已建立，按「另存新檔」儲存');
  },
  portfolioPrint: async () => {
    if (!needDoc()) return;
    const atts = (extras.attachments || []).filter(a => /\.pdf$/i.test(a.name));
    if (!atts.length) { status('目前文件沒有 PDF 附件可列印（作品集列印需 PDF 附件）'); return; }
    const ok = await showModal('作品集列印',
      '<p class="hint">將封面頁與 ' + atts.length + ' 份 PDF 附件合併成一份列印用 PDF 另存；非 PDF 附件不會納入。</p>');
    if (!ok) return;
    await saveAs(null, defaultSaveName('-作品集列印'), null, async bytes => {
      const out = await PDFLib.PDFDocument.load(bytes, { ignoreEncryption: true });
      for (const a of atts) {
        const src = await PDFLib.PDFDocument.load(a.bytes, { ignoreEncryption: true });
        const copied = await out.copyPages(src, src.getPageIndices());
        copied.forEach(pg => out.addPage(pg));
      }
      return out.save();
    });
  },
  initialView: async () => {
    if (!needDoc()) return;
    const ok = await showModal('文件初始檢視（ViewerPreferences）',
      '<div class="row"><label>開啟頁面</label><input id="iv-page" type="number" value="1" min="1" max="' + pages.length + '"></div>' +
      '<div class="row"><label>開啟縮放</label><select id="iv-zoom"><option value="">預設</option><option value="fit">符合頁面</option><option value="fitWidth">符合寬度</option><option value="100">100%</option><option value="125">125%</option><option value="150">150%</option></select></div>' +
      '<div class="row"><label>頁面模式</label><select id="iv-pagemode"><option value="UseNone">僅頁面</option><option value="UseOutlines">書籤窗格</option><option value="UseThumbs">縮圖窗格</option><option value="UseAttachments">附件窗格</option><option value="FullScreen">全螢幕</option></select></div>' +
      '<div class="row"><label>頁面配置</label><select id="iv-layout"><option value="SinglePage">單頁</option><option value="OneColumn">連續捲動</option><option value="TwoPageLeft">雙頁（左起）</option><option value="TwoPageRight">雙頁（右起）</option></select></div>' +
      '<div class="row"><label>隱藏工具列</label><input id="iv-ht" type="checkbox"></div>' +
      '<div class="row"><label>隱藏選單列</label><input id="iv-hm" type="checkbox"></div>' +
      '<div class="row"><label>視窗置中</label><input id="iv-center" type="checkbox"></div>' +
      '<div class="row"><label>以文件標題顯示</label><input id="iv-title" type="checkbox" checked></div>' +
      '<p class="hint">另存新檔時寫入 PDF catalog（ViewerPreferences/PageMode/PageLayout/OpenAction）。</p>');
    if (!ok) return;
    const zoomRaw = $('#iv-zoom').value;
    const prefs = { openPage: parseInt($('#iv-page').value, 10) || 1,
      zoom: zoomRaw === '' ? undefined : (isNaN(Number(zoomRaw)) ? zoomRaw : Number(zoomRaw)),
      PageMode: $('#iv-pagemode').value, PageLayout: $('#iv-layout').value,
      HideToolbar: $('#iv-ht').checked, HideMenubar: $('#iv-hm').checked,
      CenterWindow: $('#iv-center').checked, DisplayDocTitle: $('#iv-title').checked };
    await saveAs(null, defaultSaveName('-初始檢視'), null,
      bytes => window.Core3.setViewerPreferences({ PDFLib, bytes, prefs }));
  },
  articleThreads: async () => {
    if (!needDoc()) return;
    let existing = [];
    try { existing = await window.Core3.parseArticleThreads({ PDFLib, bytes: await buildOutput(null) }); } catch (e) { /* ignore */ }
    const list = existing.length
      ? existing.map((t, i) => (i + 1) + '. ' + esc(t.title || '（無標題）') + '（' + t.beads.length + ' 個段落）').join('<br>')
      : '（目前文件沒有文章串）';
    const ok = await showModal('文章串（Threads）',
      '<p class="hint">' + list + '</p>' +
      '<div class="row"><label>新文章串標題</label><input id="at-title" type="text" placeholder="留空只查看"></div>' +
      '<p class="hint">建立時依頁序把每一頁串成一個閱讀段落（bead），另存新檔寫入 /Threads。</p>', '建立並另存');
    if (!ok || !$('#at-title').value.trim()) return;
    const title = $('#at-title').value.trim();
    await saveAs(null, defaultSaveName('-文章串'), null, async bytes => {
      const r = await window.Core3.addArticleThreads({ PDFLib, bytes,
        threads: [{ title, author: store.prefs.author || '' }] });
      return r.bytes;
    });
  },

  /* 首頁 */
  undo, redo, delann: deleteSelected,
  duplicate: () => {
    const a = selectedAnn();
    if (!a) { status('請先選取一個註解'); return; }
    const copy = JSON.parse(JSON.stringify(a));
    copy.id = uid++;
    translateAnn(copy, 14, -14);
    pushHistory();
    curPage().anns.push(copy);
    selectedId = copy.id;
    drawOverlay(); buildAnnotList(); updateProps();
    status('註解已複製');
  },
  copySel: async () => {
    if (!selection) { status('請先拖曳選取原文文字'); return; }
    await window.api.clipboardText(selection.text);
    status('已複製 ' + selection.text.length + ' 字到剪貼簿');
  },
  hlSel: () => markSelection('highlight'),
  ulSel: () => markSelection('underline'),
  stSel: () => markSelection('strikethrough'),
  noteSel: async () => {
    if (!selection) { status('請先拖曳選取原文文字'); return; }
    const text = await textModal('對選取文字加註解', '輸入註解內容', '');
    if (!text) return;
    const r = selection.rects[0];
    addAnn({ type: 'note', text: '「' + selection.text.slice(0, 60) + '」\n' + text,
      x: Math.min(r.x + r.w + 10, 400), y: r.y - 60, w: 190, h: 90, size: 12, color: '#d9b310' });
  },

  /* 檢視 */
  prev: () => goPage(current - 1),
  next: () => goPage(current + 1),
  zoomIn: () => setScale(scale * 1.2),
  zoomOut: () => setScale(scale / 1.2),
  fitW: fitWidth,
  fitP: fitPage,
  actualSize: () => setScale(1),
  fullscreen: () => {
    if (document.fullscreenElement) document.exitFullscreen();
    else document.documentElement.requestFullscreen().catch(() => status('此環境無法全螢幕'));
  },
  twoPage: () => setViewMode(viewMode === 'two' ? 'single' : 'two'),
  twoPageCover: () => {
    coverAlone = !coverAlone;
    const b = $('#btn-cover-alone');
    if (b) b.classList.toggle('active', coverAlone);
    if (viewMode === 'two') {
      if (fitMode) fitWidth(); else renderPage();
    }
    status('雙頁封面單獨顯示：' + (coverAlone ? '開（第 1 頁單獨，之後兩頁一組）' : '關'));
  },
  splitView: () => setViewMode(viewMode === 'split' ? 'single' : 'split'),
  splitOrient: () => {
    splitOrient = splitOrient === 'row' ? 'col' : 'row';
    if (viewMode !== 'split') { setViewMode('split'); return; }
    applySplitLayout();
    if (fitMode) fitWidth(); else renderPage();
    status('分割檢視：' + (splitOrient === 'row' ? '左右分割' : '上下分割'));
  },
  loupe: () => {
    loupeOn = !loupeOn;
    $('#btn-loupe').classList.toggle('active', loupeOn);
    if (!loupeOn) $('#loupe').hidden = true;
    status(loupeOn ? '放大鏡已開啟，滑鼠移到頁面上' : '放大鏡已關閉');
  },
  rulers: () => {
    rulersOn = !rulersOn;
    $('#btn-rulers').classList.toggle('active', rulersOn);
    drawOverlay();
  },
  readAloud: async () => {
    if (!needDoc()) return;
    const text = (await pageLines(curPage())) || extras.ocrText[current] || '';
    if (!text.trim()) { status('本頁沒有可朗讀的文字（可先 OCR）'); return; }
    speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    u.lang = 'zh-TW';
    u.rate = 0.95;
    speechSynthesis.speak(u);
    status('朗讀中…');
  },
  readStop: () => { speechSynthesis.cancel(); status('已停止朗讀'); },
  dark: () => {
    document.body.classList.toggle('dark');
    store.prefs.dark = document.body.classList.contains('dark');
    window.api.storeSet({ prefs: store.prefs });
  },

  /* 編輯 */
  searchReplace: () => { showSide('search'); $('#search-input').focus(); },
  spell: async () => {
    if (!needDoc()) return;
    status('拼字檢查中…');
    const texts = await extractAllText(pages.map((_, i) => i).slice(0, 60));
    const bad = Core2.spellCheck(texts.join('\n'), store.dict);
    const ok = await showModal('拼字檢查（英文常用字表）',
      bad.length
        ? '<p>以下英文單字不在常用字表中（可能是專有名詞或拼錯）：</p><p>' +
          bad.slice(0, 60).map(b => esc(b.word) + '×' + b.count).join('、') + '</p>' +
          '<p class="hint">按確定把這些字加入個人字典，之後不再提醒。</p>'
        : '<p>沒有發現疑似拼錯的英文單字。</p>');
    if (ok && bad.length) {
      store.dict = Array.from(new Set((store.dict || []).concat(bad.map(b => b.word.toLowerCase()))));
      window.api.storeSet({ dict: store.dict });
      status('已加入個人字典');
    }
  },
  fonts: async () => {
    if (!needDoc()) return;
    const names = new Set();
    sources.forEach(src => {
      const text = new TextDecoder('latin1').decode(src.bytes);
      const re = /\/BaseFont\s*\/([A-Za-z0-9+\-_,]+)/g;
      let m;
      while ((m = re.exec(text)) !== null) names.add(m[1].replace(/^[A-Z]{6}\+/, ''));
    });
    await showModal('文件使用的字型',
      names.size ? '<p>' + Array.from(names).sort().map(esc).join('<br>') + '</p>'
        : '<p>無法從文件讀出字型清單（可能已壓縮或加密）。</p>');
  },
  alignLeft: () => alignAnns('left'), alignCenter: () => alignAnns('center'),
  alignRight: () => alignAnns('right'), alignTop: () => alignAnns('top'),
  alignBottom: () => alignAnns('bottom'),
  distH: () => distributeAnns(true), distV: () => distributeAnns(false),
  rotateAnn: () => {
    const a = selectedAnn();
    if (!a) { status('請先選取註解'); return; }
    pushHistory();
    a.rotation = ((a.rotation || 0) + 15) % 360;
    if (a.points) {
      const b = annBBox(a), cx = b.x + b.w / 2, cy = b.y + b.h / 2;
      const rad = 15 * Math.PI / 180;
      a.points = a.points.map(p => {
        const dx = p[0] - cx, dy = p[1] - cy;
        return [cx + dx * Math.cos(rad) - dy * Math.sin(rad), cy + dx * Math.sin(rad) + dy * Math.cos(rad)];
      });
    }
    drawOverlay();
    status('註解已旋轉（圖片/形狀點位生效）');
  },
  flipAnn: () => {
    const a = selectedAnn();
    if (!a) { status('請先選取註解'); return; }
    pushHistory();
    const b = annBBox(a), cx = b.x + b.w / 2;
    if (a.points) a.points = a.points.map(p => [2 * cx - p[0], p[1]]);
    else if (a.rects) a.rects = a.rects.map(r => ({ ...r, x: 2 * cx - r.x - r.w }));
    drawOverlay();
    status('註解已水平翻轉');
  },
  replaceImage: async () => {
    const a = selectedAnn();
    if (!a || !['image', 'signature', 'stamp'].includes(a.type)) { status('請先選取一個圖片/簽名/圖章註解'); return; }
    const img = await window.api.openImage();
    if (!img) return;
    pushHistory();
    a.dataUrl = img.dataUrl;
    if (a.type === 'stamp') a.text = '';
    drawOverlay();
    status('圖片已替換');
  },
  extractImages: async () => {
    if (!needDoc()) return;
    const pg = curPage();
    if (pg.blank || pg.imageDataUrl) { status('本頁沒有內嵌圖片'); return; }
    status('擷取圖片中…');
    try {
      const page = await sources[pg.src].doc.getPage(pg.srcIndex + 1);
      const ops = await page.getOperatorList();
      const ids = [];
      ops.fnArray.forEach((fn, i) => {
        if (fn === pdfjsLib.OPS.paintImageXObject || fn === pdfjsLib.OPS.paintInlineImageXObject) {
          ids.push(ops.argsArray[i][0]);
        }
      });
      if (!ids.length) { status('本頁沒有內嵌圖片'); return; }
      const folder = await window.api.chooseFolder('選擇儲存圖片的資料夾');
      if (!folder) return;
      const files = [];
      for (let k = 0; k < ids.length; k++) {
        const img = await new Promise(res => {
          try { page.objs.get(ids[k], res); } catch (e) { res(null); }
        });
        if (!img || !img.width) continue;
        const canvas = document.createElement('canvas');
        canvas.width = img.width; canvas.height = img.height;
        const ctx = canvas.getContext('2d');
        const imageData = ctx.createImageData(img.width, img.height);
        const srcData = img.data;
        const kind = img.kind;
        for (let px = 0; px < img.width * img.height; px++) {
          if (kind === 3 || srcData.length === img.width * img.height * 4) {
            imageData.data.set(srcData.subarray(px * 4, px * 4 + 4), px * 4);
          } else if (srcData.length === img.width * img.height * 3) {
            imageData.data[px * 4] = srcData[px * 3];
            imageData.data[px * 4 + 1] = srcData[px * 3 + 1];
            imageData.data[px * 4 + 2] = srcData[px * 3 + 2];
            imageData.data[px * 4 + 3] = 255;
          } else {
            const v = srcData[px];
            imageData.data[px * 4] = imageData.data[px * 4 + 1] = imageData.data[px * 4 + 2] = v;
            imageData.data[px * 4 + 3] = 255;
          }
        }
        ctx.putImageData(imageData, 0, 0);
        files.push({ name: '第' + (current + 1) + '頁-圖片' + (k + 1) + '.png', bytes: dataUrlToBytes(canvas.toDataURL('image/png')) });
      }
      if (!files.length) { status('圖片擷取失敗（格式不支援）'); return; }
      const saved = await window.api.saveToFolder(folder, files);
      status('已擷取 ' + saved.length + ' 張圖片到 ' + folder);
    } catch (err) { status('擷取圖片失敗：' + err.message); }
  },

  /* 註解 */
  sign: signatureFlow,
  image: imageFlow,
  customStamp: async () => {
    const okPromise = showModal('自訂圖章',
      '<div class="row"><label>圖章文字</label><input id="cs-text" type="text" placeholder="如：{姓名} 已核准 {日期}"></div>' +
      '<p class="hint">可用占位符 {日期} {時間} {姓名}，蓋章時自動填入。姓名在「工具 → 偏好設定」設定。</p>' +
      '<div class="row"><label>或用圖片圖章</label><button id="cs-image" type="button">選擇圖片…</button></div>' +
      '<div class="hint" id="cs-list">' + (store.stamps || []).map((s, i) => (i + 1) + '. ' + esc(s.text || '圖片圖章')).join('<br>') + '</div>');
    let pickedImage = null;
    const imgBtn = $('#cs-image');
    if (imgBtn) imgBtn.addEventListener('click', async () => {
      const img = await window.api.openImage();
      if (img) { pickedImage = img.dataUrl; imgBtn.textContent = '已選圖片：' + img.name; }
    });
    const ok = await okPromise;
    if (!ok) return;
    if (pickedImage) {
      store.stamps = (store.stamps || []).concat([{ dataUrl: pickedImage }]);
      await window.api.storeSet({ stamps: store.stamps });
      refreshStampOptions();
      $('#opt-stamp').value = 'custom:' + (store.stamps.length - 1);
      setTool('stamp');
      status('圖片圖章已加入圖章庫，點頁面蓋章');
      return;
    }
    const text = $('#cs-text').value.trim();
    if (!text) { status('請輸入圖章文字，或用圖片圖章'); return; }
    store.stamps = (store.stamps || []).concat([{ text }]);
    await window.api.storeSet({ stamps: store.stamps });
    refreshStampOptions();
    $('#opt-stamp').value = 'custom:' + (store.stamps.length - 1);
    setTool('stamp');
    status('自訂圖章已加入圖章庫，點頁面蓋章');
  },
  calibrate: async () => {
    const ok = await showModal('校準測量比例',
      '<p class="hint">先用「距離」工具量一段已知長度，或直接輸入：圖面上 1 pt 等於實際多少單位。</p>' +
      '<div class="row"><label>1 pt =</label><input id="cal-value" type="number" step="0.001" value="0.353"></div>' +
      '<div class="row"><label>單位</label><input id="cal-unit" type="text" value="mm"></div>' +
      '<p class="hint">預設 1 pt ≈ 0.353 mm（實際尺寸）。工程圖請依比例尺換算，例如 1:50 圖面填 17.65 mm。</p>');
    if (!ok) return;
    measureScale = { unitPerPt: parseFloat($('#cal-value').value) || 0.353, unit: $('#cal-unit').value || 'mm' };
    status('測量比例已校準：1 pt = ' + measureScale.unitPerPt + ' ' + measureScale.unit);
  },
  annotExport: async () => {
    if (!needDoc()) return;
    const ok = await showModal('匯出註解',
      '<div class="row"><label>格式</label><select id="ae-fmt"><option value="json">JSON（可再匯入）</option><option value="xfdf">XFDF</option><option value="txt">文字清單 TXT</option></select></div>');
    if (!ok) return;
    const fmt = $('#ae-fmt').value;
    let content, name;
    if (fmt === 'json') {
      content = JSON.stringify({ app: 'pdf-editor-tw', version: 2, pages: pages.map(p => p.anns) }, null, 2);
      name = '註解.json';
    } else if (fmt === 'xfdf') {
      content = Core2.annotationsToXfdf(pages.map(p => p.anns));
      name = '註解.xfdf';
    } else {
      content = annotListText();
      name = '註解清單.txt';
    }
    const saved = await window.api.saveFile(new TextEncoder().encode(content), name);
    status(saved ? '註解已匯出：' + saved : '已取消');
  },
  annotImport: async () => {
    if (!needDoc()) return;
    const files = await window.api.openFiles({ title: '選擇註解 JSON 檔', filters: [{ name: 'JSON', extensions: ['json'] }] });
    if (!files.length) return;
    try {
      const data = JSON.parse(new TextDecoder().decode(files[0].bytes));
      if (!data.pages) throw new Error('格式不正確');
      pushHistory();
      let count = 0;
      data.pages.forEach((anns, pi) => {
        if (pi >= pages.length) return;
        (anns || []).forEach(a => { a.id = uid++; pages[pi].anns.push(a); count++; });
      });
      drawOverlay(); buildAnnotList(); buildFormPanel();
      status('已匯入 ' + count + ' 個註解');
    } catch (err) { status('匯入失敗：' + err.message); }
  },
  copyStyle: () => {
    const a = selectedAnn();
    if (!a) { status('請先選取註解'); return; }
    styleClipboard = { color: a.color, opacity: a.opacity, lineWidth: a.lineWidth, size: a.size, bold: a.bold, align: a.align, bg: a.bg, fill: a.fill || null, fillOpacity: a.fillOpacity, arrowStyle: a.arrowStyle };
    status('樣式已複製，選取其他註解後按「套用樣式」');
  },
  pasteStyle: () => {
    const a = selectedAnn();
    if (!a || !styleClipboard) { status('請先選取註解並複製樣式'); return; }
    pushHistory();
    Object.assign(a, JSON.parse(JSON.stringify(styleClipboard)));
    drawOverlay(); updateProps();
    status('樣式已套用');
  },
  autoLinks: async () => {
    if (!needDoc()) return;
    pushHistory();
    let count = 0;
    for (let i = 0; i < pages.length; i++) {
      const { text, items } = await pageText(pages[i]);
      const re = /(https?:\/\/[^\s]+|www\.[^\s]+)/g;
      let m;
      while ((m = re.exec(text)) !== null) {
        const hit = items.filter(it => it.end > m.index && it.start < m.index + m[0].length);
        if (!hit.length) continue;
        const rects = hit.map(itemRect);
        const x = Math.min(...rects.map(r => r.x)), y = Math.min(...rects.map(r => r.y));
        const w = Math.max(...rects.map(r => r.x + r.w)) - x;
        const h = Math.max(...rects.map(r => r.y + r.h)) - y;
        pages[i].anns.push({ id: uid++, type: 'link', x, y, w, h,
          url: m[0].startsWith('www.') ? 'https://' + m[0] : m[0] });
        count++;
      }
    }
    drawOverlay(); buildAnnotList();
    status(count ? '已建立 ' + count + ' 個網址連結，另存後可點' : '文件裡沒有找到網址');
  }
};
async function createFromImagesFrom(files) {
  const newPages = await imagesToPages(files);
  saveDocState();
  docs.push({ name: '圖片文件.pdf', sources: [], pages: newPages, current: 0, formValues: {},
    metadata: { title: '圖片文件', author: '' }, extras: freshExtras(), undoStack: [], redoStack: [], scale: 1.2 });
  activeDoc = -1;
  await switchDoc(docs.length - 1);
}
function markSelection(type) {
  if (!selection) { status('請先拖曳選取原文文字'); return; }
  const o = opts();
  const ann = { type, rects: selection.rects, color: type === 'highlight' ? '#ffee58' : o.color,
    lineWidth: o.lineWidth, opacity: o.opacity, text: selection.text.slice(0, 80) };
  const targetPage = selection.page;
  if (targetPage !== current) { goPage(targetPage); }
  pushHistory();
  ann.id = uid++;
  pages[targetPage].anns.push(ann);
  selectedId = ann.id;
  drawOverlay(); buildAnnotList(); updateProps();
  status('已標記選取文字');
}
function alignAnns(mode) {
  if (!pages.length) { status('請先開啟 PDF'); return; }
  const ids = multiSel.size ? Array.from(multiSel) : (selectedId != null ? [selectedId] : []);
  const anns = curPage().anns.filter(a => ids.includes(a.id));
  if (anns.length < 2) { status('請用 Shift 點選至少兩個註解再對齊'); return; }
  pushHistory();
  const boxes = anns.map(annBBox);
  const minX = Math.min(...boxes.map(b => b.x)), maxX = Math.max(...boxes.map(b => b.x + b.w));
  const minY = Math.min(...boxes.map(b => b.y)), maxY = Math.max(...boxes.map(b => b.y + b.h));
  anns.forEach((a, i) => {
    const b = boxes[i];
    let dx = 0, dy = 0;
    if (mode === 'left') dx = minX - b.x;
    if (mode === 'right') dx = maxX - (b.x + b.w);
    if (mode === 'center') dx = (minX + maxX) / 2 - (b.x + b.w / 2);
    if (mode === 'bottom') dy = minY - b.y;
    if (mode === 'top') dy = maxY - (b.y + b.h);
    translateAnn(a, dx, dy);
  });
  drawOverlay();
  status('已對齊 ' + anns.length + ' 個註解');
}
function distributeAnns(horizontal) {
  if (!pages.length) { status('請先開啟 PDF'); return; }
  const ids = Array.from(multiSel);
  const anns = curPage().anns.filter(a => ids.includes(a.id));
  if (anns.length < 3) { status('均分需要 Shift 選取至少三個註解'); return; }
  pushHistory();
  const withBox = anns.map(a => ({ a, b: annBBox(a) }))
    .sort((x, y) => horizontal ? x.b.x - y.b.x : x.b.y - y.b.y);
  const first = withBox[0].b, last = withBox[withBox.length - 1].b;
  const span = horizontal ? (last.x - first.x) : (last.y - first.y);
  withBox.forEach((item, i) => {
    const target = (horizontal ? first.x : first.y) + span * i / (withBox.length - 1);
    if (horizontal) translateAnn(item.a, target - item.b.x, 0);
    else translateAnn(item.a, 0, target - item.b.y);
  });
  drawOverlay();
  status('已均分');
}
function annotListText() {
  const lines = ['註解清單', '文件：' + (docs[activeDoc] ? docs[activeDoc].name : ''), ''];
  pages.forEach((pg, pi) => pg.anns.forEach(a => {
    lines.push('第 ' + (pi + 1) + ' 頁【' + (ANN_LABEL[a.type] || a.type) + '】' +
      (a.author ? '（' + a.author + '）' : '') + ' ' + (a.text || a.name || a.url || ''));
  }));
  return lines.join('\n');
}
function refreshStampOptions() {
  const sel = $('#opt-stamp');
  Array.from(sel.querySelectorAll('option[data-custom]')).forEach(o => o.remove());
  (store.stamps || []).forEach((s, i) => {
    const op = document.createElement('option');
    op.value = 'custom:' + i;
    op.dataset.custom = '1';
    op.textContent = '自訂：' + (s.text || '圖片圖章').slice(0, 16);
    sel.appendChild(op);
  });
}

Object.assign(actions, {
  /* 組織 */
  rotate: () => pageOp(() => { curPage().rot = ((curPage().rot || 0) + 90) % 360; }, '本頁已旋轉 90 度'),
  rotateRange: async () => {
    if (!needDoc()) return;
    const idx = await rangeModal('旋轉頁面範圍');
    if (!idx) return;
    pageOp(() => idx.forEach(i => { pages[i].rot = ((pages[i].rot || 0) + 90) % 360; }),
      '已旋轉 ' + idx.length + ' 頁');
  },
  blank: () => pageOp(() => {
    const vs = pageViewSize(curPage());
    pages.splice(current + 1, 0, { id: uid++, src: -1, srcIndex: -1, blank: true, w: vs.baseW, h: vs.baseH, rot: 0, anns: [] });
    current += 1;
  }, '已插入空白頁'),
  delpage: () => {
    if (pages.length <= 1) { status('只剩一頁，不能再刪'); return; }
    pageOp(() => pages.splice(current, 1), '已刪除本頁');
  },
  deleteRange: async () => {
    if (!needDoc()) return;
    const idx = await rangeModal('刪除頁面範圍');
    if (!idx || idx.length >= pages.length) { status('不能刪除全部頁面'); return; }
    pageOp(() => { pages = pages.filter((_, i) => !idx.includes(i)); }, '已刪除 ' + idx.length + ' 頁');
  },
  moveup: () => {
    if (current === 0) { status('已經是第一頁'); return; }
    pageOp(() => { [pages[current - 1], pages[current]] = [pages[current], pages[current - 1]]; current -= 1; }, '頁面已上移');
  },
  movedown: () => {
    if (current >= pages.length - 1) { status('已經是最後一頁'); return; }
    pageOp(() => { [pages[current + 1], pages[current]] = [pages[current], pages[current + 1]]; current += 1; }, '頁面已下移');
  },
  merge: async () => {
    const files = await window.api.openPdf(true);
    if (files.length) mergeDocuments(files);
  },
  insertFrom: async () => {
    if (!needDoc()) return;
    const ok = await showModal('插入其他檔案頁面',
      '<div class="row"><label>插入位置</label><select id="ins-pos"><option value="after">目前頁之後</option><option value="before">目前頁之前</option><option value="end">文件最後</option></select></div>');
    if (!ok) return;
    const pos = $('#ins-pos').value;
    const files = await window.api.openFiles({ title: '選擇要插入的檔案', multi: true,
      filters: [{ name: 'PDF/圖片', extensions: ['pdf', 'png', 'jpg', 'jpeg'] }] });
    if (!files.length) return;
    const at = pos === 'before' ? current : pos === 'after' ? current + 1 : pages.length;
    const pdfs = files.filter(f => /\.pdf$/i.test(f.name));
    const imgs = files.filter(f => /\.(png|jpe?g)$/i.test(f.name));
    if (pdfs.length) await mergeDocuments(pdfs, at);
    if (imgs.length) {
      pushHistory();
      pages.splice(at, 0, ...await imagesToPages(imgs));
      refreshAll();
    }
    status('頁面已插入');
  },
  replacePage: async () => {
    if (!needDoc()) return;
    const files = await window.api.openPdf(false);
    if (!files.length) return;
    const ok = await showModal('取代本頁',
      '<div class="row"><label>用來源第幾頁</label><input id="rp-page" type="number" value="1" min="1"></div>' +
      '<p class="hint">目前第 ' + (current + 1) + ' 頁內容會被取代，註解保留。</p>');
    if (!ok) return;
    pushHistory();
    const src = await loadSource(files[0].name, files[0].bytes, files[0].path);
    const srcIdx = sources.length;
    sources.push(src);
    formValues[srcIdx] = {};
    const pno = Math.max(0, Math.min(src.pageCount - 1, parseInt($('#rp-page').value, 10) - 1 || 0));
    const anns = curPage().anns;
    pages[current] = { id: uid++, src: srcIdx, srcIndex: pno, blank: false, rot: 0, anns };
    refreshAll();
    status('本頁已取代');
  },
  extract: async () => {
    if (!needDoc()) return;
    const idx = await rangeModal('擷取頁面範圍', '擷取的頁面另存成新 PDF，註解一併帶過去。');
    if (!idx) return;
    saveAs(idx, '擷取頁面.pdf');
  },
  splitRange: async () => {
    if (!needDoc()) return;
    const ok = await showModal('依範圍分割',
      '<div class="row"><label>每份頁數</label><input id="split-n" type="number" value="10" min="1"></div>' +
      '<p class="hint">把文件切成多份 PDF 存到選擇的資料夾。</p>');
    if (!ok) return;
    const n = Math.max(1, parseInt($('#split-n').value, 10) || 10);
    const folder = await window.api.chooseFolder('選擇分割輸出資料夾');
    if (!folder) return;
    const base = defaultSaveName('').replace(/\.pdf$/, '');
    const files = [];
    showProgress('分割中…');
    for (let i = 0; i < pages.length; i += n) {
      const idx = [];
      for (let k = i; k < Math.min(pages.length, i + n); k++) idx.push(k);
      files.push({ name: base + '-第' + (i + 1) + '-' + (i + idx.length) + '頁.pdf', bytes: await buildOutput(idx) });
      setProgress((i + idx.length) / pages.length, '已產生 ' + files.length + ' 份');
    }
    const saved = await window.api.saveToFolder(folder, files);
    hideProgress();
    status('已分割成 ' + saved.length + ' 份到 ' + folder);
  },
  splitBookmarks: async () => {
    if (!needDoc()) return;
    const bms = (extras.bookmarks || []).filter(b => (b.depth || 0) === 0);
    if (bms.length < 2) { status('需要至少兩個頂層書籤才能依書籤分割'); return; }
    const folder = await window.api.chooseFolder('選擇分割輸出資料夾');
    if (!folder) return;
    const files = [];
    showProgress('依書籤分割中…');
    for (let i = 0; i < bms.length; i++) {
      const from = bms[i].page;
      const to = i + 1 < bms.length ? bms[i + 1].page : pages.length;
      const idx = [];
      for (let k = from; k < to; k++) idx.push(k);
      if (!idx.length) continue;
      files.push({ name: String(i + 1).padStart(2, '0') + '-' + bms[i].title.replace(/[\\/:*?"<>|]/g, '_') + '.pdf',
        bytes: await buildOutput(idx) });
      setProgress((i + 1) / bms.length, bms[i].title);
    }
    const saved = await window.api.saveToFolder(folder, files);
    hideProgress();
    status('已依書籤分割成 ' + saved.length + ' 份');
  },
  cropRange: async () => {
    if (!needDoc()) return;
    const crop = curPage().crop;
    if (!crop) { status('請先用「裁切框選」在本頁框出裁切範圍'); return; }
    const idx = await rangeModal('裁切套用範圍');
    if (!idx) return;
    pageOp(() => idx.forEach(i => { pages[i].crop = { ...crop }; }),
      '裁切已套用到 ' + idx.length + ' 頁，另存時生效');
  },
  resizePages: async () => {
    if (!needDoc()) return;
    const ok = await showModal('調整頁面大小',
      '<div class="row"><label>縮放比例 %</label><input id="rs-pct" type="number" value="90" min="10" max="400"></div>' +
      '<div class="row"><label>套用範圍</label><input id="rs-range" type="text" value="1-' + pages.length + '"></div>');
    if (!ok) return;
    const pct = (parseFloat($('#rs-pct').value) || 100) / 100;
    const idx = Core2.parsePageRange($('#rs-range').value, pages.length);
    pageOp(() => idx.forEach(i => { pages[i].pageScale = pct; }),
      '已設定 ' + idx.length + ' 頁縮放為 ' + Math.round(pct * 100) + '%，另存時生效');
  },
  background: async () => {
    if (!needDoc()) return;
    const ok = await showModal('頁面背景',
      '<div class="row"><label>背景顏色</label><input id="bg-color" type="color" value="#fff8e1"></div>' +
      '<div class="row"><label>不透明度 %</label><input id="bg-op" type="number" value="35" min="5" max="100"></div>' +
      '<div class="row"><label>套用範圍</label><input id="bg-range" type="text" value="1-' + pages.length + '"></div>');
    if (!ok) return;
    const idx = Core2.parsePageRange($('#bg-range').value, pages.length);
    pageOp(() => idx.forEach(i => {
      pages[i].background = $('#bg-color').value;
      pages[i].backgroundOpacity = (parseInt($('#bg-op').value, 10) || 35) / 100;
    }), '背景已套用到 ' + idx.length + ' 頁，另存時生效');
  },
  transition: async () => {
    if (!needDoc()) return;
    const ok = await showModal('頁面轉場（簡報播放）',
      '<div class="row"><label>轉場效果</label><select id="tr-kind">' +
      '<option value="Fade">淡入淡出</option><option value="Wipe">擦除</option><option value="Dissolve">溶解</option>' +
      '<option value="Box">方框</option><option value="Blinds">百葉窗</option><option value="Cover">覆蓋</option></select></div>' +
      '<div class="row"><label>套用範圍</label><input id="tr-range" type="text" value="1-' + pages.length + '"></div>');
    if (!ok) return;
    const idx = Core2.parsePageRange($('#tr-range').value, pages.length);
    pageOp(() => idx.forEach(i => { pages[i].transition = $('#tr-kind').value; }),
      '轉場已套用到 ' + idx.length + ' 頁');
  },
  watermark: async () => {
    if (!needDoc()) return;
    const wm = extras.watermark || {};
    const ok = await showModal('浮水印',
      '<div class="row"><label>文字</label><input id="wm-text" type="text" value="' + escapeAttr(wm.text || '機密文件') + '"></div>' +
      '<div class="row"><label>字級</label><input id="wm-size" type="number" value="' + (wm.size || 54) + '"></div>' +
      '<div class="row"><label>顏色</label><input id="wm-color" type="color" value="' + (wm.color || '#888888') + '"></div>' +
      '<div class="row"><label>不透明度 %</label><input id="wm-op" type="number" value="' + Math.round((wm.opacity == null ? 0.18 : wm.opacity) * 100) + '"></div>' +
      '<div class="row"><label>旋轉角度</label><input id="wm-rot" type="number" value="' + (wm.rotation == null ? 45 : wm.rotation) + '"></div>' +
      '<div class="row"><label>平鋪重複</label><input id="wm-tile" type="checkbox" ' + (wm.tile ? 'checked' : '') + '></div>' +
      '<div class="row"><label>套用範圍</label><input id="wm-range" type="text" value="1-' + pages.length + '"></div>' +
      '<p class="hint">清空文字按確定可移除浮水印。</p>');
    if (!ok) return;
    pushHistory();
    const text = $('#wm-text').value.trim();
    const rangeIdx = Core2.parsePageRange($('#wm-range').value, pages.length);
    extras.watermark = text ? {
      text, size: parseInt($('#wm-size').value, 10) || 54, color: $('#wm-color').value,
      opacity: (parseInt($('#wm-op').value, 10) || 18) / 100,
      rotation: parseInt($('#wm-rot').value, 10) || 0, tile: $('#wm-tile').checked,
      range: rangeIdx.length ? [rangeIdx[0] + 1, rangeIdx[rangeIdx.length - 1] + 1] : null
    } : null;
    drawOverlay();
    status(text ? '浮水印已設定，另存時寫入' : '浮水印已移除');
  },
  headerFooter: async () => {
    if (!needDoc()) return;
    const hf = extras.headerFooter || {};
    const ok = await showModal('頁首頁尾與頁碼',
      '<p class="hint">可用 {page} 目前頁、{total} 總頁數、{date} 日期。例如「第 {page} 頁 / 共 {total} 頁」。</p>' +
      '<div class="row"><label>頁首左</label><input id="hf-hl" type="text" value="' + escapeAttr(hf.headerLeft || '') + '"></div>' +
      '<div class="row"><label>頁首中</label><input id="hf-hc" type="text" value="' + escapeAttr(hf.headerCenter || '') + '"></div>' +
      '<div class="row"><label>頁首右</label><input id="hf-hr" type="text" value="' + escapeAttr(hf.headerRight || '') + '"></div>' +
      '<div class="row"><label>頁尾左</label><input id="hf-fl" type="text" value="' + escapeAttr(hf.footerLeft || '') + '"></div>' +
      '<div class="row"><label>頁尾中</label><input id="hf-fc" type="text" value="' + escapeAttr(hf.footerCenter || '第 {page} 頁 / 共 {total} 頁') + '"></div>' +
      '<div class="row"><label>頁尾右</label><input id="hf-fr" type="text" value="' + escapeAttr(hf.footerRight || '') + '"></div>' +
      '<div class="row"><label>Bates 前綴</label><input id="hf-bates" type="text" value="' + escapeAttr(hf.batesPrefix || '') + '" placeholder="如 DOC-"></div>' +
      '<div class="row"><label>字級</label><input id="hf-size" type="number" value="' + (hf.size || 11) + '"></div>');
    if (!ok) return;
    pushHistory();
    extras.headerFooter = {
      headerLeft: $('#hf-hl').value, headerCenter: $('#hf-hc').value, headerRight: $('#hf-hr').value,
      footerLeft: $('#hf-fl').value, footerCenter: $('#hf-fc').value, footerRight: $('#hf-fr').value,
      batesPrefix: $('#hf-bates').value.trim(), batesStart: 1, pad: 6,
      size: parseInt($('#hf-size').value, 10) || 11, color: '#555555'
    };
    if (!Object.values(extras.headerFooter).some(v => typeof v === 'string' && v)) extras.headerFooter = null;
    drawOverlay();
    status('頁首頁尾已設定，另存時寫入');
  },
  addBookmark: async () => {
    if (!needDoc()) return;
    const ok = await showModal('新增書籤',
      '<div class="row"><label>書籤名稱</label><input id="bm-title" type="text" value="第 ' + (current + 1) + ' 頁"></div>' +
      '<div class="row"><label>層級</label><select id="bm-depth"><option value="0">第一層</option><option value="1">第二層</option><option value="2">第三層</option></select></div>');
    if (!ok) return;
    pushHistory();
    extras.bookmarks = extras.bookmarks || [];
    extras.bookmarks.push({ title: $('#bm-title').value || '書籤', page: current, depth: parseInt($('#bm-depth').value, 10) });
    extras.bookmarks.sort((a, b) => a.page - b.page);
    renderOutline();
    showSide('outline');
    status('書籤已新增，另存時寫入 PDF 大綱');
  },
  renameBookmark: async () => {
    const bm = (extras.bookmarks || [])[selectedBookmark];
    if (!bm) { status('請先在左側書籤清單點選一個書籤'); return; }
    const ok = await showModal('書籤改名', '<div class="row"><label>名稱</label><input id="bm-new" type="text" value="' + escapeAttr(bm.title) + '"></div>');
    if (!ok) return;
    pushHistory();
    bm.title = $('#bm-new').value;
    renderOutline();
  },
  deleteBookmark: () => {
    if (selectedBookmark < 0 || !(extras.bookmarks || [])[selectedBookmark]) { status('請先在左側書籤清單點選一個書籤'); return; }
    pushHistory();
    extras.bookmarks.splice(selectedBookmark, 1);
    selectedBookmark = -1;
    renderOutline();
    status('書籤已刪除');
  },

  /* 表單 */
  gotoform: () => showSide('form'),
  autoForm: async () => {
    if (!needDoc()) return;
    status('自動辨識表單中…');
    const candidates = [];
    for (let i = 0; i < pages.length; i++) {
      const { items } = await pageText(pages[i]);
      (window.V7Core ? window.V7Core.detectFormCandidatesV7(items, i, Core2.detectFormCandidates) : Core2.detectFormCandidates(items, i)).forEach(c => candidates.push(c));
    }
    if (!candidates.length) { status('沒有辨識到可能的表單欄位（底線/□/標籤）'); return; }
    const ok = await showModal('自動辨識表單',
      '<p>辨識到 ' + candidates.length + ' 個候選欄位：</p><p class="hint">' +
      candidates.slice(0, 30).map(c => '第' + (c.page + 1) + '頁 ' + esc(c.name) + '（' + c.reason + '）').join('<br>') +
      (candidates.length > 30 ? '<br>…' : '') + '</p><p>按確定全部建立為真表單欄位，之後可逐一調整。</p>');
    if (!ok) return;
    pushHistory();
    candidates.forEach(c => {
      pages[c.page].anns.push({ id: uid++, type: 'formfield', fieldType: c.fieldType,
        name: c.name, x: c.x, y: c.y, w: c.w, h: c.h, fontSize: 12, format: c.format || 'none' });
    });
    drawOverlay(); buildAnnotList(); buildFormPanel();
    status('已建立 ' + candidates.length + ' 個表單欄位');
  },
  resetForm: () => {
    if (!needDoc()) return;
    pushHistory();
    sources.forEach((src, i) => { formValues[i] = {}; src.fields.forEach(f => { formValues[i][f.name] = f.type === 'checkbox' ? false : ''; }); });
    extras.newFieldValues = {};
    buildFormPanel();
    status('表單已重設');
  },
  fieldRename: async () => {
    if (!needDoc()) return;
    const defs = allFieldDefs();
    if (!defs.length) { status('沒有新建欄位可改名'); return; }
    const names = Array.from(new Set(defs.map(d => d.name)));
    const ok = await showModal('欄位批次改名',
      '<p class="hint">每行一個「舊名稱=新名稱」。</p><textarea id="fr-text" rows="8">' +
      esc(names.map(n => n + '=' + n).join('\n')) + '</textarea>');
    if (!ok) return;
    pushHistory();
    const map = {};
    $('#fr-text').value.split('\n').forEach(line => {
      const [a, b] = line.split('=').map(s => (s || '').trim());
      if (a && b) map[a] = b;
    });
    pages.forEach(pg => pg.anns.forEach(a => {
      if (a.type === 'formfield' && map[a.name]) a.name = map[a.name];
    }));
    const newVals = {};
    Object.keys(extras.newFieldValues).forEach(k => { newVals[map[k] || k] = extras.newFieldValues[k]; });
    extras.newFieldValues = newVals;
    buildFormPanel(); drawOverlay();
    status('欄位已改名');
  },
  formExport: async () => {
    if (!needDoc()) return;
    const values = {};
    sources.forEach((src, i) => Object.assign(values, formValues[i] || {}));
    Object.assign(values, extras.newFieldValues);
    const ok = await showModal('匯出表單資料',
      '<div class="row"><label>格式</label><select id="fe-fmt"><option value="json">JSON</option><option value="xfdf">XFDF</option><option value="csv">CSV（試算表）</option></select></div>');
    if (!ok) return;
    const fmt = $('#fe-fmt').value;
    const content = fmt === 'json' ? JSON.stringify(values, null, 2) : fmt === 'csv' ? window.V7Core.formValuesToCsv(values) : Core2.formDataToXfdf(values);
    const saved = await window.api.saveFile(new TextEncoder().encode(content), '表單資料.' + fmt);
    status(saved ? '表單資料已匯出：' + saved : '已取消');
  },
  formImport: async () => {
    if (!needDoc()) return;
    const files = await window.api.openFiles({ title: '選擇表單資料檔',
      filters: [{ name: '表單資料', extensions: ['json', 'xfdf', 'xml', 'csv'] }] });
    if (!files.length) return;
    try {
      const text = new TextDecoder().decode(files[0].bytes);
      const values = files[0].name.endsWith('.json') ? JSON.parse(text) : files[0].name.endsWith('.csv') ? (window.V7Core.csvToFormRows(text)[0] || {}) : Core2.parseXfdf(text);
      pushHistory();
      let count = 0;
      Object.keys(values).forEach(name => {
        let placed = false;
        sources.forEach((src, i) => {
          if (src.fields.some(f => f.name === name)) { formValues[i][name] = values[name]; placed = true; }
        });
        if (!placed) extras.newFieldValues[name] = values[name];
        count++;
      });
      buildFormPanel();
      status('已匯入 ' + count + ' 個欄位值');
    } catch (err) { status('匯入失敗：' + err.message); }
  },

  batchFill: async () => {
    if (!needDoc()) return;
    const files = await window.api.openFiles({ title: '選擇批次填入 CSV（第一列為欄位名稱）',
      filters: [{ name: 'CSV', extensions: ['csv'] }] });
    if (!files || !files.length) return;
    const rows = window.V7Core.csvToFormRows(new TextDecoder().decode(files[0].bytes));
    if (!rows.length) { status('CSV 沒有資料列（第一列需為欄位名稱）'); return; }
    const ok = await showModal('批次填入表單',
      '<p>CSV 共 ' + rows.length + ' 筆資料、欄位：' + esc(Object.keys(rows[0]).join('、')) + '</p>' +
      '<div class="row"><label>套用第幾筆</label><input id="bf-row" type="number" value="1" min="1" max="' + rows.length + '"></div>' +
      '<p class="hint">選一筆套用到目前表單；其餘筆可逐筆重複此操作另存。</p>');
    if (!ok) return;
    const values = rows[Math.max(0, Math.min(rows.length - 1, (parseInt($('#bf-row').value, 10) || 1) - 1))];
    pushHistory();
    let count = 0;
    Object.keys(values).forEach(name => {
      let placed = false;
      sources.forEach((src, i) => {
        if (src.fields.some(f => f.name === name)) { formValues[i] = formValues[i] || {}; formValues[i][name] = values[name]; placed = true; }
      });
      if (!placed) extras.newFieldValues[name] = values[name];
      count++;
    });
    buildFormPanel();
    status('已批次填入 ' + count + ' 個欄位值');
  },

  /* 保護 */
  encrypt: async () => {
    if (!needDoc()) return;
    const polOpts = window.V8Core.PASSWORD_POLICIES.map(p =>
      '<option value="' + p.id + '">' + esc(p.name) + '</option>').join('');
    const ok = await showModal('密碼加密另存（AES-256）',
      '<div class="row"><label>密碼政策範本</label><select id="enc-policy">' + polOpts + '</select></div>' +
      '<div class="row"><label>開啟密碼</label><input id="enc-user" type="password"></div>' +
      '<div class="row"><label>權限密碼</label><input id="enc-owner" type="password" placeholder="留空同開啟密碼"></div>' +
      '<div class="row"><label>允許列印</label><input id="enc-print" type="checkbox" checked></div>' +
      '<div class="row"><label>允許修改</label><input id="enc-modify" type="checkbox"></div>' +
      '<div class="row"><label>允許複製文字</label><input id="enc-copy" type="checkbox"></div>' +
      '<div class="row"><label>允許註解</label><input id="enc-annot" type="checkbox" checked></div>' +
      '<p class="hint">請記好密碼，遺失無法復原。</p>');
    if (!ok) return;
    const userPassword = $('#enc-user').value;
    if (!userPassword) { status('請輸入開啟密碼'); return; }
    const polCheck = window.V8Core.validatePasswordPolicy(userPassword, $('#enc-policy').value);
    if (!polCheck.ok) { status('密碼不符合「' + polCheck.policy.name + '」：' + polCheck.errors.join('、')); return; }
    await saveAs(null, defaultSaveName('-加密'), null, bytes => window.api.encryptPdf(bytes, {
      userPassword, ownerPassword: $('#enc-owner').value || userPassword,
      permissions: { print: $('#enc-print').checked, modify: $('#enc-modify').checked,
        copy: $('#enc-copy').checked, annotate: $('#enc-annot').checked }
    }));
  },
  signDigital: async () => {
    if (!needDoc()) return;
    const ok = await showModal('數位簽章另存（自簽憑證）',
      '<div class="row"><label>簽署人姓名</label><input id="ds-name" type="text" value="' + escapeAttr(store.prefs.author || '') + '"></div>' +
      '<div class="row"><label>簽署原因</label><input id="ds-reason" type="text" value="核准文件"></div>' +
      '<div class="row"><label>地點</label><input id="ds-loc" type="text" value="台灣"></div>' +
      '<p class="hint">使用自簽憑證簽署：可驗證文件未被竄改，但憑證非第三方 CA 核發，閱讀器會顯示「簽署者身分未驗證」。</p>');
    if (!ok) return;
    await saveAs(null, defaultSaveName('-簽署'), null, bytes => window.api.signPdf(bytes, {
      name: $('#ds-name').value || '簽署人', reason: $('#ds-reason').value, location: $('#ds-loc').value
    }));
  },
  applyRedact: async () => {
    if (!needDoc()) return;
    const affected = pages.map((pg, i) => ({ pg, i })).filter(x => x.pg.anns.some(a => a.type === 'redact'));
    if (!affected.length) { status('請先用「標記遮蔽」框選要遮蔽的區域'); return; }
    const ok = await showModal('套用遮蔽（永久移除）',
      '<p>將把 ' + affected.length + ' 頁轉成圖片（200 dpi）並塗黑標記區，底層文字永久移除、無法復原。</p>' +
      '<p class="hint">這些頁的文字將不可搜尋（可再 OCR）。其他註解會保留在圖片上方。</p>');
    if (!ok) return;
    pushHistory();
    showProgress('套用遮蔽中…');
    for (let k = 0; k < affected.length; k++) {
      const { pg } = affected[k];
      const renderScale = 200 / 72;
      const { canvas, vs } = await renderPageToCanvas(pg, renderScale);
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#000';
      pg.anns.filter(a => a.type === 'redact').forEach(a => {
        // PDF 座標 → 圖片座標（未旋轉頁面；旋轉頁以檢視座標近似）
        const x = a.x * renderScale;
        const y = (vs.baseH - (a.y + a.h)) * renderScale;
        ctx.fillRect(x, y, a.w * renderScale, a.h * renderScale);
      });
      const keepAnns = pg.anns.filter(a => a.type !== 'redact');
      const idx = pages.indexOf(pg);
      pages[idx] = { id: pg.id, src: -1, srcIndex: -1, blank: false,
        imageDataUrl: canvas.toDataURL('image/png'), w: vs.baseW, h: vs.baseH, rot: 0, anns: keepAnns };
      setProgress((k + 1) / affected.length, '第 ' + (idx + 1) + ' 頁完成');
    }
    hideProgress();
    refreshAll(); buildAnnotList();
    status('遮蔽已套用，另存後遮蔽文字無法被擷取');
  },
  sanitize: async () => {
    if (!needDoc()) return;
    const ok = await showModal('文件清理另存',
      '<p>移除文件 metadata（標題/作者/關鍵字）、附件清單、開啟動作與 JavaScript，另存成乾淨副本。</p>');
    if (!ok) return;
    await saveAs(null, defaultSaveName('-清理'), { sanitize: true, attachments: [] });
  },
  flattenAll: async () => {
    if (!needDoc()) return;
    await saveAs(null, defaultSaveName('-扁平化'), { flattenForms: true });
    status('已扁平化另存（註解與表單固定在頁面上）');
  }
});

/* ---------- OCR ---------- */
let ocrOpts = { deskew: true, contrast: true, binarize: false, upscale: 1 };
async function ocrOptionsFlow() {
  const ok = await showModal('OCR 選項（開源 Tesseract，非商業 OCR 引擎）',
    '<div class="row"><label>自動去歪斜</label><input id="ocr-deskew" type="checkbox" ' + (ocrOpts.deskew ? 'checked' : '') + '></div>' +
    '<div class="row"><label>對比拉伸</label><input id="ocr-contrast" type="checkbox" ' + (ocrOpts.contrast ? 'checked' : '') + '></div>' +
    '<div class="row"><label>二值化（掃描件）</label><input id="ocr-bin" type="checkbox" ' + (ocrOpts.binarize ? 'checked' : '') + '></div>' +
    '<div class="row"><label>放大倍率</label><select id="ocr-up"><option value="1">1x（300dpi）</option><option value="1.5">1.5x</option><option value="2">2x（小字）</option></select></div>' +
    '<p class="hint">語言：繁體中文 + 英文。前處理在辨識前套用，座標會換算回原頁。</p>');
  if (!ok) return false;
  ocrOpts = { deskew: $('#ocr-deskew').checked, contrast: $('#ocr-contrast').checked,
    binarize: $('#ocr-bin').checked, upscale: parseFloat($('#ocr-up').value) || 1 };
  return true;
}
async function ocrPages(indices) {
  if (!needDoc()) return;
  if (!(await ocrOptionsFlow())) return;
  showProgress('OCR 文字辨識（繁體中文+英文）');
  setProgress(0, '啟動辨識引擎…');
  let cancelled = false;
  $('#progress-cancel').onclick = async () => {
    cancelled = true;
    try { await window.api.ocrCancel(); } catch (e) { /* ignore */ }
  };
  try {
    await window.api.ocrStart();
    pushHistory();
    for (let k = 0; k < indices.length; k++) {
      if (cancelled || progressCancelled) break;
      const i = indices[k];
      const pg = pages[i];
      setProgress(k / indices.length, '辨識第 ' + (i + 1) + ' 頁（' + (k + 1) + '/' + indices.length + '）…');
      const renderScale = 300 / 72;
      const { canvas, vs } = await renderPageToCanvas(pg, renderScale);
      let ocrCanvas = canvas, coordScale = renderScale, skewAngle = 0;
      if (window.V7Core) {
        try {
          const ctx0 = canvas.getContext('2d');
          const img = ctx0.getImageData(0, 0, canvas.width, canvas.height);
          const pre = window.V7Core.preprocessOcr(
            { data: img.data, w: canvas.width, h: canvas.height }, ocrOpts);
          skewAngle = pre.angle;
          ocrCanvas = document.createElement('canvas');
          ocrCanvas.width = pre.image.w; ocrCanvas.height = pre.image.h;
          ocrCanvas.getContext('2d').putImageData(
            new ImageData(pre.image.data, pre.image.w, pre.image.h), 0, 0);
          coordScale = renderScale * (pre.image.w / canvas.width);
        } catch (e) { /* 前處理失敗用原圖 */ }
      }
      const result = await window.api.ocrRecognize(ocrCanvas.toDataURL('image/png'));
      pg.ocrMeta = { angle: skewAngle, opts: { ...ocrOpts },
        lowConf: window.V7Core ? window.V7Core.lowConfidenceWords(result.words).length : 0,
        words: result.words || [] };
      const metaEl = $('#ocr-meta');
      if (metaEl) metaEl.textContent = '第 ' + (i + 1) + ' 頁：歪斜校正 ' + skewAngle.toFixed(1) +
        '°，低信心字 ' + pg.ocrMeta.lowConf + ' 個（可用「校正低信心字」逐一修正）';
      extras.ocrText[i] = result.text;
      pg.ocrWords = (result.words || []).map(w => ({
        text: w.text, confidence: w.confidence,
        x: w.bbox.x0 / coordScale,
        y: vs.baseH - w.bbox.y1 / coordScale,
        w: (w.bbox.x1 - w.bbox.x0) / coordScale,
        h: (w.bbox.y1 - w.bbox.y0) / coordScale
      }));
      if (i === current) $('#ocr-text').value = result.text;
    }
    hideProgress();
    showSide('ocr');
    if (extras.ocrText[current]) $('#ocr-text').value = extras.ocrText[current];
    status(cancelled ? 'OCR 已取消' : 'OCR 完成，另存後文字層可搜尋');
  } catch (err) {
    hideProgress();
    status('OCR 失敗：' + err.message);
  }
}

/* ---------- 文件比對 ---------- */
async function compareFlow() {
  if (!needDoc()) return;
  const files = await window.api.openPdf(false);
  if (!files.length) return;
  status('比對中…');
  try {
    const other = await loadSource(files[0].name, files[0].bytes, files[0].path);
    const textsA = [], textsB = [];
    for (let i = 0; i < pages.length; i++) textsA.push(await pageLines(pages[i]));
    for (let i = 0; i < other.pageCount; i++) {
      const pg = { src: -99, srcIndex: i, blank: false };
      const page = await other.doc.getPage(i + 1);
      const tc = await page.getTextContent();
      const items = tc.items.map(it => ({ str: it.str, transform: it.transform, width: it.width }));
      textsB.push(Core2.itemsToRows(items).map(r => r.join(' ')).join('\n'));
      void pg;
    }
    compareResults = Core2.compareDocuments(textsA, textsB);
    compareName = files[0].name;
    const box = $('#compare-results');
    box.innerHTML = '<p class="hint pad">與「' + esc(compareName) + '」比對：共 ' + compareResults.length + ' 處差異</p>';
    const label = { add: '新增', del: '刪除', mod: '修改' };
    compareResults.slice(0, 400).forEach(r => {
      const div = document.createElement('div');
      div.className = 'compare-item ' + r.type;
      div.innerHTML = '<b>第 ' + r.page + ' 頁【' + label[r.type] + '】</b> ';
      div.appendChild(document.createTextNode(r.text.slice(0, 70) + (r.type === 'mod' ? ' → ' + r.newText.slice(0, 70) : '')));
      div.addEventListener('click', async () => {
        await goPage(r.page - 1);
        const { items } = await pageText(curPage());
        const needle = r.text.slice(0, 12);
        const hit = items.filter(it => it.str.includes(needle.slice(0, 6)));
        if (hit.length) highlightItems(hit);
      });
      box.appendChild(div);
    });
    showSide('compare');
    status('比對完成：' + compareResults.length + ' 處差異');
  } catch (err) { status('比對失敗：' + err.message); }
}

Object.assign(actions, {
  /* 轉換 */
  ocr: () => ocrPages([current]),
  ocrRange: async () => {
    const idx = await rangeModal('OCR 頁面範圍', '辨識結果會加隱形文字層，另存後可搜尋複製。');
    if (idx) ocrPages(idx);
  },
  compare: compareFlow,
  exportImages: async () => {
    if (!needDoc()) return;
    const ok = await showModal('匯出頁面圖片',
      '<div class="row"><label>格式</label><select id="ei-fmt"><option value="png">PNG</option><option value="jpeg">JPG</option></select></div>' +
      '<div class="row"><label>解析度 dpi</label><input id="ei-dpi" type="number" value="200" min="72" max="400"></div>' +
      '<div class="row"><label>頁面範圍</label><input id="ei-range" type="text" value="1-' + pages.length + '"></div>' +
      '<div class="row"><label>JPG 品質</label><input id="ei-quality" type="number" value="92" min="40" max="100"></div>' +
      '<div class="row"><label>灰階</label><input id="ei-gray" type="checkbox"></div>');
    if (!ok) return;
    const idx = Core2.parsePageRange($('#ei-range').value, pages.length);
    const folder = await window.api.chooseFolder('選擇圖片輸出資料夾');
    if (!folder) return;
    const fmt = $('#ei-fmt').value;
    const dpi = parseInt($('#ei-dpi').value, 10) || 200;
    const files = [];
    showProgress('匯出圖片中…');
    const quality = Math.max(0.4, Math.min(1, (parseInt($('#ei-quality').value, 10) || 92) / 100));
    const gray = $('#ei-gray').checked;
    for (let k = 0; k < idx.length; k++) {
      const { canvas } = await renderPageToCanvas(pages[idx[k]], dpi / 72);
      if (gray && window.V7Core) {
        const cctx = canvas.getContext('2d');
        const img = cctx.getImageData(0, 0, canvas.width, canvas.height);
        const g = window.V7Core.toGray({ data: img.data, w: canvas.width, h: canvas.height });
        for (let i = 0; i < g.gray.length; i++) {
          img.data[i * 4] = g.gray[i]; img.data[i * 4 + 1] = g.gray[i]; img.data[i * 4 + 2] = g.gray[i];
        }
        cctx.putImageData(img, 0, 0);
      }
      files.push({ name: '第' + (idx[k] + 1) + '頁.' + (fmt === 'png' ? 'png' : 'jpg'),
        bytes: dataUrlToBytes(canvas.toDataURL('image/' + fmt, quality)) });
      setProgress((k + 1) / idx.length);
    }
    const saved = await window.api.saveToFolder(folder, files);
    hideProgress();
    status('已匯出 ' + saved.length + ' 張圖片到 ' + folder);
  },
  exportText: async () => {
    if (!needDoc()) return;
    const okMode = await showModal('匯出文字 TXT',
      '<div class="row"><label>模式</label><select id="et-mode"><option value="reading">閱讀順序（段落）</option><option value="layout">保留版面（表格對齊）</option><option value="plain">純文字逐行</option></select></div>' +
      '<div class="row"><label>頁面範圍</label><input id="et-range" type="text" value="1-' + pages.length + '"></div>');
    if (!okMode) return;
    const idx = Core2.parsePageRange($('#et-range').value, pages.length);
    if (!idx.length) return;
    const mode = $('#et-mode').value;
    let texts;
    if (mode === 'plain') texts = await extractAllText(idx);
    else {
      const blocks = await extractAllBlocks(idx);
      texts = blocks.map(b => window.V7Core.blocksToText(b, mode));
    }
    const content = texts.map((t, k) => '----- 第 ' + (idx[k] + 1) + ' 頁 -----\n' + t).join('\n\n');
    const saved = await window.api.saveFile(new TextEncoder().encode(content), defaultSaveName('').replace(/\.pdf$/, '.txt'));
    status(saved ? '文字已匯出：' + saved : '已取消');
  },
  exportDocx: async () => {
    if (!needDoc()) return;
    const idx = await rangeModal('匯出 Word（.docx）', '版面分析匯出：標題樣式、條列、表格邊框。複雜欄位版面仍為近似。');
    if (!idx) return;
    status('產生 Word 中…');
    const blocks = await extractAllBlocks(idx);
    const bytes = await window.V7Core.buildDocxLayout(window.JSZip, blocks, metadata.title || '文件');
    const saved = await window.api.saveFile(bytes, defaultSaveName('').replace(/\.pdf$/, '.docx'));
    status(saved ? 'Word 已匯出：' + saved : '已取消');
  },
  exportXlsx: async () => {
    if (!needDoc()) return;
    const idx = await rangeModal('匯出 Excel（.xlsx）', '依文字位置分欄，每頁一張工作表。');
    if (!idx) return;
    status('產生 Excel 中…');
    const sheets = [];
    for (const i of idx) {
      const { items } = await pageText(pages[i]);
      sheets.push({ name: '第' + (i + 1) + '頁', rows: Core2.itemsToRows(items) });
    }
    const bytes = await Core2.buildXlsx(window.JSZip, sheets);
    const saved = await window.api.saveFile(bytes, defaultSaveName('').replace(/\.pdf$/, '.xlsx'));
    status(saved ? 'Excel 已匯出：' + saved : '已取消');
  },
  exportCsv: async () => {
    if (!needDoc()) return;
    const idx = await rangeModal('匯出 CSV', '依文字位置分欄。');
    if (!idx) return;
    const allRows = [];
    for (const i of idx) {
      const { items } = await pageText(pages[i]);
      Core2.itemsToRows(items).forEach(r => allRows.push(r));
    }
    const csv = '﻿' + Core2.rowsToCsv(allRows);
    const saved = await window.api.saveFile(new TextEncoder().encode(csv), defaultSaveName('').replace(/\.pdf$/, '.csv'));
    status(saved ? 'CSV 已匯出：' + saved : '已取消');
  },
  exportPptx: async () => {
    if (!needDoc()) return;
    const idx = await rangeModal('匯出 PowerPoint（.pptx）', '每頁一張投影片，標題與條列依版面分析。');
    if (!idx) return;
    status('產生 PowerPoint 中…');
    const blocks = await extractAllBlocks(idx);
    const texts = blocks.map(b => {
      const sl = window.V7Core.blocksToSlideLines(b);
      return [sl.title].concat(sl.lines).join('\n');
    });
    const bytes = await Core2.buildPptx(window.JSZip, texts, metadata.title || '文件');
    const saved = await window.api.saveFile(bytes, defaultSaveName('').replace(/\.pdf$/, '.pptx'));
    status(saved ? 'PowerPoint 已匯出：' + saved : '已取消');
  },
  exportHtml: async () => {
    if (!needDoc()) return;
    const idx = await rangeModal('匯出 HTML', '標題、條列、表格依版面分析產生。');
    if (!idx) return;
    const blocks = await extractAllBlocks(idx);
    const html = window.V7Core.pagesBlocksToHtml(blocks, metadata.title || '文件');
    const saved = await window.api.saveFile(new TextEncoder().encode(html), defaultSaveName('').replace(/\.pdf$/, '.html'));
    status(saved ? 'HTML 已匯出：' + saved : '已取消');
  },

  /* 工具 */
  batch: async () => {
    const files = await window.api.openPdf(true);
    if (!files.length) return;
    const ok = await showModal('批次處理（' + files.length + ' 份 PDF）',
      '<div class="row"><label>浮水印文字</label><input id="ba-wm" type="text" placeholder="留空不加"></div>' +
      '<div class="row"><label>加頁碼</label><input id="ba-page" type="checkbox" checked></div>' +
      '<div class="row"><label>旋轉</label><select id="ba-rot"><option value="0">不旋轉</option><option value="90">90°</option><option value="180">180°</option><option value="270">270°</option></select></div>' +
      '<div class="row"><label>最佳化</label><input id="ba-opt" type="checkbox"></div>');
    if (!ok) return;
    const folder = await window.api.chooseFolder('選擇批次輸出資料夾');
    if (!folder) return;
    if (!fontBytes) fontBytes = await window.api.readFont();
    const wmText = $('#ba-wm').value.trim();
    const results = [];
    showProgress('批次處理中…');
    for (let i = 0; i < files.length; i++) {
      try {
        const out = await window.ExportCore.batchTransform({
          PDFLib, fontkit: window.fontkit, fontBytes, bytes: files[i].bytes,
          watermark: wmText ? { text: wmText, size: 54, opacity: 0.18, rotation: 45 } : null,
          headerFooter: $('#ba-page').checked ? { footerCenter: '第 {page} 頁 / 共 {total} 頁', size: 11 } : null,
          rotate: parseInt($('#ba-rot').value, 10) || 0,
          optimize: $('#ba-opt').checked
        });
        await window.api.saveToFolder(folder, [{ name: files[i].name.replace(/\.pdf$/i, '') + '-處理後.pdf', bytes: out }]);
        results.push('✓ ' + files[i].name);
      } catch (err) {
        results.push('✗ ' + files[i].name + '：' + err.message);
      }
      setProgress((i + 1) / files.length, files[i].name);
    }
    hideProgress();
    await showModal('批次處理結果', '<p>' + results.map(esc).join('<br>') + '</p><p class="hint">輸出資料夾：' + esc(folder) + '</p>');
    status('批次處理完成');
  },
  barcode: async () => {
    if (!needDoc()) return;
    const ok = await showModal('加入條碼/QR Code',
      '<div class="row"><label>格式</label><select id="bc-format">' +
      '<option value="qr">QR Code</option><option value="code128">Code 128</option>' +
      '<option value="ean13">EAN-13</option><option value="ean8">EAN-8</option>' +
      '<option value="upca">UPC-A</option><option value="code39">Code 39</option>' +
      '<option value="itf">ITF (2 of 5)</option></select></div>' +
      '<div class="row"><label>內容</label><input id="bc-text" type="text" placeholder="網址、文字或數字"></div>' +
      '<div class="row"><label>寬度 mm</label><input id="bc-w" type="number" value="40" min="10" max="180"></div>' +
      '<div class="row"><label>高度 mm</label><input id="bc-h" type="number" value="40" min="10" max="180"></div>' +
      '<div class="row"><label><input id="bc-show" type="checkbox" checked> 顯示文字（線性條碼）</label></div>' +
      '<p class="hint">EAN-13/8、UPC-A 輸入少一位數字會自動算檢查碼；Code 128 限 ASCII；Code 39 限大寫英數與 - . $ / + %；ITF 限數字。加入後可拖曳移動、拉角縮放。</p>');
    if (!ok) return;
    const format = $('#bc-format').value;
    const text = $('#bc-text').value.trim();
    if (!text) { status('請輸入條碼內容'); return; }
    let encBc = null;
    try { encBc = await window.Engine.encodeBarcodeAsync(format, text); }
    catch (e) { status('條碼內容不合法：' + e.message); return; }
    const w = Math.max(28, (parseFloat($('#bc-w').value) || 40) * 72 / 25.4);
    const h = Math.max(28, (parseFloat($('#bc-h').value) || 40) * 72 / 25.4);
    const vs = pageViewSize(curPage());
    addAnn({ type: 'barcode', format, text: (encBc && encBc.text) || text,
      modules: encBc && encBc.kind === 'linear' ? encBc.modules : undefined,
      x: Math.max(20, (vs.baseW - w) / 2), y: Math.max(20, (vs.baseH - h) / 2),
      w, h, showText: $('#bc-show').checked });
    setTool('select');
    status('條碼已加入本頁中央，可拖曳移動、拉角縮放（編碼引擎：' + (encBc && encBc.backend === 'rust' ? 'Rust 核心' : 'JS') + '）');
  },
  printNup: async () => {
    if (!needDoc()) return;
    const ok = await showModal('多頁合一（N-up）',
      '<div class="row"><label>排列</label><select id="nup-kind"><option value="2x1">2 合 1（橫式）</option><option value="2x2">4 合 1</option><option value="3x3">9 合 1</option></select></div>');
    if (!ok) return;
    const [cols, rows] = $('#nup-kind').value.split('x').map(Number);
    const bytes = await buildOutput(null);
    const out = await window.ExportCore.imposePdf({ PDFLib, bytes, cols, rows, sheetW: cols >= rows ? 842 : 595, sheetH: cols >= rows ? 595 : 842 });
    const saved = await window.api.savePdf(out, defaultSaveName('-Nup'));
    status(saved ? 'N-up 已儲存：' + saved : '已取消');
  },
  printBooklet: async () => {
    if (!needDoc()) return;
    const bytes = await buildOutput(null);
    const out = await window.ExportCore.imposePdf({ PDFLib, bytes, cols: 2, rows: 1,
      sheetW: 842, sheetH: 595, order: window.ExportCore.bookletOrder(pages.length) });
    const saved = await window.api.savePdf(out, defaultSaveName('-小冊子'));
    status(saved ? '小冊子拼版已儲存（雙面列印短邊翻頁後對折）：' + saved : '已取消');
  },
  printPoster: async () => {
    if (!needDoc()) return;
    const ok = await showModal('海報分割',
      '<div class="row"><label>分割</label><select id="poster-kind"><option value="2x2">2×2（4 張拼一張）</option><option value="3x3">3×3（9 張）</option></select></div>' +
      '<p class="hint">把目前頁放大分割成多張 A4，列印後拼接。</p>');
    if (!ok) return;
    const [cols, rows] = $('#poster-kind').value.split('x').map(Number);
    const { canvas } = await renderPageToCanvas(curPage(), 300 / 72);
    const folder = await window.api.chooseFolder('選擇海報圖片輸出資料夾');
    if (!folder) return;
    const files = [];
    const tw = Math.floor(canvas.width / cols), th = Math.floor(canvas.height / rows);
    for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
      const tile = document.createElement('canvas');
      tile.width = tw; tile.height = th;
      tile.getContext('2d').drawImage(canvas, c * tw, r * th, tw, th, 0, 0, tw, th);
      files.push({ name: '海報-列' + (r + 1) + '-行' + (c + 1) + '.png', bytes: dataUrlToBytes(tile.toDataURL('image/png')) });
    }
    const saved = await window.api.saveToFolder(folder, files);
    status('海報已分割成 ' + saved.length + ' 張圖片');
  },
  jsConsole: async () => {
    const ok = await showModal('JavaScript 主控台（受限子集）',
      '<p class="hint">可用物件：doc.numPages、doc.page、doc.title、app.alert(msg)、console.log。無法存取檔案系統。</p>' +
      '<textarea id="js-code" rows="6">console.log("頁數：" + doc.numPages);</textarea>' +
      '<div id="js-out" class="hint"></div>', '執行');
    if (!ok) return;
    const docApi = { numPages: pages.length, page: current + 1, title: metadata.title };
    try {
      const logs = window.V8Core.evalDocScript($('#js-code').value, docApi);
      await showModal('執行結果', '<p>' + esc(logs.join('\n') || '（無輸出）') + '</p>');
    } catch (err) {
      await showModal('執行錯誤', '<p>' + esc(err.message) + '</p>');
    }
  },
  calculator: async () => {
    const ok = await showModal('計算機',
      '<div class="row"><label>算式</label><input id="calc-expr" type="text" placeholder="如 (1200+350)*1.05"></div>' +
      '<div id="calc-out" style="font-size:20px"></div>', '計算');
    if (!ok) return;
    const expr = $('#calc-expr').value;
    if (!/^[0-9+\-*/().\s%]+$/.test(expr)) { status('算式只能包含數字和 + - * / ( )'); return; }
    try {
      const val = window.V8Core.evalArithmetic(expr);
      await showModal('計算結果', '<p style="font-size:22px">' + esc(expr) + ' = ' + esc(String(val)) + '</p>');
    } catch (err) { status('計算錯誤：' + err.message); }
  },
  prefs: async () => {
    const ok = await showModal('偏好設定',
      '<div class="row"><label>您的姓名</label><input id="pref-author" type="text" value="' + escapeAttr(store.prefs.author || '') + '" placeholder="用於圖章 {姓名} 與註解作者"></div>' +
      '<div class="row"><label>深色模式</label><input id="pref-dark" type="checkbox" ' + (store.prefs.dark ? 'checked' : '') + '></div>');
    if (!ok) return;
    store.prefs.author = $('#pref-author').value.trim();
    store.prefs.dark = $('#pref-dark').checked;
    document.body.classList.toggle('dark', store.prefs.dark);
    await window.api.storeSet({ prefs: store.prefs });
    status('偏好設定已儲存');
  },
  about: async () => {
    await showModal('關於繁中 PDF 編輯器 v12.1',
      '<p>原創開發的離線 PDF 編輯器，繁體中文介面。</p>' +
      '<p class="hint">完整功能對照表請看 ZIP 裡的「功能對照表.txt」，逐項標示已完成／部分完成／未完成。' +
      'OCR 使用開源 Tesseract（繁中+英文），準確率可能低於商業引擎。AI 助理依需求不做。</p>');
  }
});

/* ---------- UI 綁定 ---------- */
function showSide(name) {
  $$('#side-tabs button, #side-tabs2 button').forEach(b => b.classList.toggle('active', b.dataset.side === name));
  $$('.side-pane').forEach(p => p.classList.toggle('active', p.id === 'side-' + name));
  if (name === 'annots') buildAnnotList();
  if (name === 'attach') buildAttachPanel();
}
function bindUI() {
  $$('.tab').forEach(tab => tab.addEventListener('click', () => {
    $$('.tab').forEach(t => t.classList.toggle('active', t === tab));
    $$('.panel').forEach(p => p.classList.toggle('active', p.dataset.panel === tab.dataset.tab));
  }));
  $$('#side-tabs button, #side-tabs2 button').forEach(b => b.addEventListener('click', () => showSide(b.dataset.side)));
  $$('.tool').forEach(b => b.addEventListener('click', () => setTool(b.dataset.tool)));
  /* v12 形狀樣式：粗細/填滿透明度滑桿與數值互相同步，填滿關閉時停用填滿色/透明度 */
  const syncStylePair = (rangeSel, numSel) => {
    const r = $(rangeSel), n = $(numSel);
    if (!r || !n) return;
    r.addEventListener('input', () => { n.value = r.value; });
    n.addEventListener('input', () => { r.value = n.value; });
  };
  syncStylePair('#opt-linewidth-range', '#opt-linewidth');
  syncStylePair('#opt-fill-opacity', '#opt-fill-opacity-num');
  const syncFillEnabled = () => {
    const on = $('#opt-fill-on') && $('#opt-fill-on').checked;
    ['#opt-fill-color', '#opt-fill-opacity', '#opt-fill-opacity-num'].forEach(sel => {
      const el = $(sel); if (el) el.disabled = !on;
    });
  };
  if ($('#opt-fill-on')) $('#opt-fill-on').addEventListener('change', syncFillEnabled);
  syncFillEnabled();
  setTool(tool); // 啟動預設工具擇一高亮，狀態列一致
  bindAltOverlay(); // 雙頁右頁/分割區直接編輯
  document.addEventListener('click', e => {
    const btn = e.target.closest('[data-act]');
    if (!btn) return;
    const fn = actions[btn.dataset.act];
    if (fn) Promise.resolve(fn()).catch(err => { console.error(err); status('發生錯誤：' + err.message); });
  });
  $('#page-input').addEventListener('change', e => goPage(parseInt(e.target.value, 10) - 1));
  $('#search-input').addEventListener('keydown', e => { if (e.key === 'Enter') doSearch(); });
  $('#btn-replace-one').addEventListener('click', () => replaceMatches(false));
  $('#btn-replace-all').addEventListener('click', () => replaceMatches(true));
  $('#btn-annots-txt').addEventListener('click', async () => {
    const saved = await window.api.saveFile(new TextEncoder().encode(annotListText()), '註解清單.txt');
    status(saved ? '已匯出：' + saved : '已取消');
  });
  $('#btn-ocr-copy').addEventListener('click', async () => {
    await window.api.clipboardText($('#ocr-text').value);
    status('OCR 文字已複製');
  });
  const ocrCorrectBtn = $('#btn-ocr-correct');
  if (ocrCorrectBtn) ocrCorrectBtn.addEventListener('click', async () => {
    const pg = pages[current];
    const words = (pg && pg.ocrMeta && pg.ocrMeta.words) || [];
    const low = window.V7Core ? window.V7Core.lowConfidenceWords(words).slice(0, 30) : [];
    if (!low.length) { status('本頁沒有低信心 OCR 字（或尚未 OCR）'); return; }
    const ok = await showModal('OCR 校正（低信心字）',
      '<p class="hint">每行「原字=修正」，信心值越低越可能辨識錯誤。</p>' +
      '<textarea id="ocr-fix" rows="12">' +
      esc(low.map(w => w.text + '=' + w.text + '  # 信心 ' + Math.round(w.confidence)).join('\n')) + '</textarea>');
    if (!ok) return;
    const corrections = {};
    $('#ocr-fix').value.split('\n').forEach(line => {
      const clean = line.replace(/\s*#.*$/, '');
      const eq = clean.indexOf('=');
      if (eq > 0) { const a = clean.slice(0, eq).trim(), b = clean.slice(eq + 1).trim(); if (a && a !== b) corrections[a] = b; }
    });
    if (!Object.keys(corrections).length) { status('沒有要套用的修正'); return; }
    pushHistory();
    extras.ocrText[current] = window.V7Core.applyOcrCorrections(extras.ocrText[current] || '', corrections);
    if (pg.ocrWords) pg.ocrWords.forEach(w => { if (corrections[w.text]) w.text = corrections[w.text]; });
    $('#ocr-text').value = extras.ocrText[current];
    status('已套用 ' + Object.keys(corrections).length + ' 處 OCR 校正，另存後文字層更新');
  });
  $('#btn-compare-export').addEventListener('click', async () => {
    if (!compareResults.length) { status('尚無比對結果'); return; }
    const report = Core2.diffReportText(compareResults, docs[activeDoc].name, compareName);
    const saved = await window.api.saveFile(new TextEncoder().encode(report), '文件比對報告.txt');
    status(saved ? '比對報告已匯出：' + saved : '已取消');
  });
  $('#btn-add-attach').addEventListener('click', async () => {
    if (!needDoc()) return;
    const files = await window.api.openFiles({ title: '選擇附件檔案', multi: true });
    if (!files.length) return;
    pushHistory();
    files.forEach(f => extras.attachments.push({ name: f.name, bytes: f.bytes }));
    buildAttachPanel();
    status('附件已加入，另存時嵌入 PDF');
  });
  $('#recent-select').addEventListener('change', async e => {
    const r = (store.recent || [])[parseInt(e.target.value, 10)];
    if (!r) return;
    const f = await window.api.readFilePath(r.path);
    if (f) openDocument(f.name, f.bytes, f.path, true);
    else status('找不到檔案：' + r.path);
    e.target.value = '';
  });
  $('#progress-cancel').addEventListener('click', () => { progressCancelled = true; });
  if (window.api.onOcrProgress) {
    window.api.onOcrProgress(p => {
      const fill = $('#progress-fill');
      if (!$('#progress-back').hidden && fill) {
        const base = parseFloat(fill.style.width) || 0;
        void base;
        $('#progress-msg').textContent = '辨識中 ' + Math.round(p * 100) + '%';
      }
    });
  }

  document.addEventListener('keydown', e => {
    const tag = (e.target.tagName || '').toLowerCase();
    const typing = tag === 'input' || tag === 'textarea' || tag === 'select';
    if ((e.ctrlKey || e.metaKey) && !typing) {
      const k = e.key.toLowerCase();
      if (k === 'o') { e.preventDefault(); openFlow(false); }
      else if (k === 's') { e.preventDefault(); if (e.shiftKey) actions.saveAs(); else actions.save(); }
      else if (k === 'f') { e.preventDefault(); showSide('search'); $('#search-input').focus(); }
      else if (k === 'z') { e.preventDefault(); undo(); }
      else if (k === 'y') { e.preventDefault(); redo(); }
      else if (k === 'c' && selection) { e.preventDefault(); actions.copySel(); }
      else if (k === 'a' && pages.length && ['select', 'textsel', 'highlight', 'underline', 'strikethrough'].includes(tool)) {
        e.preventDefault(); selectAllText();
      }
      return;
    }
    if (typing) return;
    if (e.key === 'Enter' && polyPoints) { e.preventDefault(); finishPoly(); }
    else if (e.key === 'PageDown') { e.preventDefault(); goPage(current + 1); }
    else if (e.key === 'PageUp') { e.preventDefault(); goPage(current - 1); }
    else if (e.key === '+' || e.key === '=') setScale(scale * 1.2);
    else if (e.key === '-') setScale(scale / 1.2);
    else if (e.key === 'Delete' || e.key === 'Backspace') deleteSelected();
    else if (e.key === 'Escape') {
      pendingPlace = null; selectedId = null; multiSel.clear();
      polyPoints = null; draftAnn = null;
      clearTextSelection();
      drawOverlay(); updateProps();
    }
  });

  document.addEventListener('dragover', e => { e.preventDefault(); document.body.classList.add('dragover'); });
  document.addEventListener('dragleave', () => document.body.classList.remove('dragover'));
  document.addEventListener('drop', async e => {
    e.preventDefault();
    document.body.classList.remove('dragover');
    const files = Array.from(e.dataTransfer.files);
    const pdfs = files.filter(f => /\.pdf$/i.test(f.name));
    const imgs = files.filter(f => /\.(png|jpe?g)$/i.test(f.name));
    if (pdfs.length) {
      for (const f of pdfs) {
        await openDocument(f.name, new Uint8Array(await f.arrayBuffer()), null, docs.length > 0);
      }
    } else if (imgs.length) {
      const loaded = [];
      for (const f of imgs) loaded.push({ name: f.name, bytes: new Uint8Array(await f.arrayBuffer()) });
      await createFromImagesFrom(loaded);
    }
  });
  // 連結點擊（選取工具點連結框開啟）
  $('#overlay').addEventListener('click', e => {
    if ((tool !== 'select' && tool !== 'editannot') || !pages.length) return;
    const [vx, vy] = overlayPos(e);
    const [px, py] = viewToPdf(vx, vy);
    const hit = hitTest(px, py);
    if (hit && hit.type === 'link' && e.ctrlKey) {
      if (hit.url) window.api.openExternal(hit.url);
      else if (hit.targetPage != null) goPage(hit.targetPage);
    }
  });
}

/* ---------- 初始化 ---------- */
async function init() {
  bindUI();
  bindOverlay();
  try {
    store = Object.assign(store, await window.api.storeGet());
    store.stamps = store.stamps || [];
    store.recent = store.recent || [];
    store.prefs = store.prefs || { author: '', dark: false };
    store.dict = store.dict || [];
  } catch (e) { /* ignore */ }
  if (store.prefs.dark) document.body.classList.add('dark');
  syncToolHighlight(tool);
  refreshStampOptions();
  renderRecent();
  status('請開啟一份 PDF，或把 PDF 拖進視窗');
  // v3：命令列 --open / 檔案關聯傳入的檔案
  try {
    const pending = window.api.pendingOpen ? await window.api.pendingOpen() : null;
    if (pending) {
      await openDocument(pending.name, pending.bytes, pending.path, false);
      if (pending.page > 1) goPage(pending.page - 1);
    }
  } catch (e) { /* ignore */ }
}
/* v3 橋接：app3.js 透過此介面存取文件狀態與既有功能 */
window.AppBridge = {
  get pages() { return pages; }, get sources() { return sources; },
  get current() { return current; }, get extras() { return extras; },
  get metadata() { return metadata; }, get formValues() { return formValues; },
  get store() { return store; }, get scale() { return scale; },
  get docs() { return docs; }, get activeDoc() { return activeDoc; },
  status, showModal, needDoc, goPage, setScale, buildOutput, saveAs, fitWidth, fitPage,
  openDocument, pushHistory, buildAnnotList, buildFormPanel, renderPage,
  drawOverlay, esc, escapeAttr, defaultSaveName,
  getFontBytes: async () => { if (!fontBytes) fontBytes = await window.api.readFont(); return fontBytes; },
  addAnn, setTool, refreshAll, buildThumbs, renderOutline,
  setCurrent: (i) => { current = i; },
  get tool() { return tool; },
  get selectedId() { return selectedId; },
  set selectedId(v) { selectedId = v; },
  get multiSel() { return multiSel; },
  get actions() { return actions; },
  deleteSelected, updateProps,
  pageText, pdfToView, viewToPdf, getTextLines, buildTextLines, clearTextSelection, selectAllText,
  get selection() { return selection; },
  get curDims() { return curDims; },
  newId: () => uid++,
  saveDocState, switchDoc, renderDocTabs, buildThumbs, buildFormPanel, buildAttachPanel,
  updateProps, showSide, renderPageToCanvas, pageViewSize, loadImage,
  get selectedBookmark() { return selectedBookmark; },
  set selectedBookmark(v) { selectedBookmark = v; },
  setScaleValue: (v) => { scale = v; fitMode = null; },
  restoreView, fitW: fitWidth, fitP: fitPage,
  setExtrasBookmarks: (bms) => { extras.bookmarks = bms; },
  loadSource, markDirty, showProgress, setProgress, hideProgress,
  get viewMode() { return viewMode; },
  setViewMode, secondPageIndex,
  get splitPage() { return splitPage; },
  opts, addAnnToPage: (ann, i) => addAnn(ann, i),
  altCreateAnn, altClickAnn, drawAnnsToCanvas, viewToPdfAlt, hitTestPage,
  editTextAt, createFieldFlow, textModal, stampText, annBBox, translateAnn,
  get pendingPlace() { return pendingPlace; },
  get splitOrient() { return splitOrient; },
  get coverAlone() { return coverAlone; }
};
init();
