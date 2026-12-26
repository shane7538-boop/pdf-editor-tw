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
let calloutStyleName = '紅色'; // #60 標註樣式庫目前選取
let calloutArrowStyle = 'solid'; // #94 標註箭頭樣式預設（樣式庫/屬性同步）
let calloutArrowSize = 1;
let calloutLeaderStyle = 'solid';
let calloutLeaderShape = 'elbow';
let fontBytes = null, pendingPlace = null, curViewport = null, curDims = null, renderToken = 0, uid = 1;
let store = { stamps: [], recent: [], prefs: { author: '', dark: false }, dict: [] };
let viewMode = 'single'; // single | two | scroll | split（#82 單一狀態來源，連續不再記成 single）
let viewModeGen = 0; // 模式世代：非同步開檔/渲染完成時不得覆寫使用者剛切的模式
let splitPage = 1, loupeOn = false, rulersOn = false;
let splitOrient = 'row', splitRatio = 0.5, coverAlone = false;
let splitContinuous = false; // #107 分割+連續：兩區各自連續捲動 // v12 分割方向/比例、雙頁封面單獨
let guides = { v: [], h: [] }; // v7 可拖曳參考線（PDF 座標）
let guideDrag = null;
let pageRenderTask = null;
let selection = null;    // {text, rects:[{x,y,w,h}], page}
let compareResults = [], compareName = '';
let styleClipboard = null, measureScale = null; // {unitPerPt, unit}
let selectedBookmark = -1;
let selectedBookmarks = new Set();
let bookmarkAnchor = -1;
let bookmarkDrag = null; // {x, depth} 拖曳起點，左右位移決定升/降層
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
    arrowStyle: $('#opt-arrow-style') ? $('#opt-arrow-style').value : 'solid',
    arrowSize: calloutArrowSize, leaderStyle: calloutLeaderStyle, leaderShape: calloutLeaderShape
  };
}
function esc(s) { return Core2.esc(s); }
/* 箭頭形式四路徑統一：opt/fmt/prop/ie 任一改了同步彼此、
   即時套用選取箭頭、新畫箭頭讀 opt 最新值。 */
let arrowStyleSyncing = false;
function setArrowStyle(v, applySelected) {
  if (!v || arrowStyleSyncing) return;
  arrowStyleSyncing = true;
  ['opt-arrow-style', 'fmt-arrow-style', 'prop-arrow-style', 'ie-arrow-style'].forEach(id => {
    const el = document.getElementById(id);
    if (el && el.value !== v) el.value = v;
  });
  arrowStyleSyncing = false;
  calloutArrowStyle = v;
  if (applySelected !== false) {
    /* #36 多選/各模式：選取集合內所有箭頭即時寫入並重繪
       （單頁 overlay、雙頁/分割 overlay2、連續捲動各頁 overlay） */
    const ids = new Set(typeof multiSel !== 'undefined' ? multiSel : []);
    if (typeof selectedId !== 'undefined' && selectedId != null) ids.add(selectedId);
    const arrows = [];
    if (typeof pages !== 'undefined')
      for (const pg of pages)
        for (const a of (pg.anns || []))
          if (ids.has(a.id) && ['arrow', 'callout'].includes(a.type) && a.arrowStyle !== v) arrows.push(a);
    if (arrows.length) {
      pushHistory();
      arrows.forEach(a => { a.arrowStyle = v; });
      drawOverlay();
      if (typeof viewMode !== 'undefined' && viewMode !== 'single' &&
          typeof drawAltOverlay === 'function') drawAltOverlay();
      if (window.ScrollView && window.ScrollView.refreshAnns) window.ScrollView.refreshAnns();
      if (typeof buildAnnotList === 'function') buildAnnotList();
      if (window.UxLayer && window.UxLayer.drawHandles) window.UxLayer.drawHandles();
      status('箭頭形式已改為：' + v);
    }
  }
}
window.__setArrowStyle = setArrowStyle;
document.addEventListener('change', e => {
  if (['opt-arrow-style', 'fmt-arrow-style', 'prop-arrow-style', 'ie-arrow-style'].includes(e.target.id))
    setArrowStyle(e.target.value);
});
/* 屬性隨選即時生效：格式列/選項列任一控制改變，立刻寫入選取註解 */
document.addEventListener('input', e => {
  const id = e.target.id || '';
  if (!/^(opt|fmt)-/.test(id) || id.includes('arrow')) return;
  if (typeof selectedAnn !== 'function') return;
  const a = selectedAnn(); if (!a) return;
  const o = opts();
  a.color = o.color; a.opacity = o.opacity; a.lineWidth = o.lineWidth;
  if (['rect','ellipse','polygon','cloud','arrow'].includes(a.type)) {
    a.fill = o.fill; a.fillOpacity = o.fillOpacity;
  }
  if (a.size != null || ['text','typewriter','callout','note'].includes(a.type)) a.size = o.size;
  drawOverlay();
  if (typeof viewMode !== 'undefined' && viewMode !== 'single' && typeof drawAltOverlay === 'function') drawAltOverlay();
  if (window.ScrollView && window.ScrollView.refreshAnns) window.ScrollView.refreshAnns();
});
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
function markClean() { docDirty = false; const el = $('#docname'); if (el) el.textContent = el.textContent.replace(/ \*$/, ''); }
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
  if (window.ScrollView) window.ScrollView.exit();
  saveDocState();
  activeDoc = i;
  const d = docs[i];
  sources = d.sources; pages = d.pages; current = d.current; formValues = d.formValues;
  metadata = d.metadata; extras = d.extras; undoStack = d.undoStack; redoStack = d.redoStack;
  scale = d.scale || 1.2;
  selectedId = null; multiSel.clear(); selection = null; selectedBookmark = -1; selectedBookmarks.clear(); bookmarkAnchor = -1;
  if (typeof disarmDrawingTool === 'function') disarmDrawingTool();
  $('#docname').textContent = d.name + '（' + pages.length + ' 頁）';
  $('#welcome').hidden = true; $('#viewer').hidden = false;
  renderDocTabs(); buildFormPanel(); buildAnnotList(); renderOutline(); buildAttachPanel();
  refreshAll(); updateProps();
  if (fitMode) refitIfFitMode(); // 換文件後維持符合寬度/頁面，避免舊倍率裁切
  if (!d._docId) d._docId = 'doc-' + (uid++);
  window.dispatchEvent(new CustomEvent('pdf-doc-changed',
    { detail: { docId: d._docId, name: d.name, index: activeDoc } }));
  status('已切換到 ' + d.name);
}
/* #61 關閉文件：最後一份關閉回初始畫面（歡迎+最近文件），狀態全清理 */
function showWelcome() {
  if (window.ScrollView) window.ScrollView.exit();
  const sv = document.getElementById('scroll-view');
  if (sv) sv.remove();
  setViewMode('single');
  $('#welcome').hidden = false;
  $('#viewer').hidden = true;
  $('#docname').textContent = '';
  $('#page-input').value = 1;
  $('#page-total').textContent = '0';
  if (typeof renderRecent === 'function') renderRecent();
  window.dispatchEvent(new CustomEvent('pdf-doc-changed',
    { detail: { docId: null, name: '', index: -1 } }));
  status('已關閉文件');
}
async function closeDoc(i) {
  if (i == null) i = activeDoc;
  if (i < 0 || !docs[i]) { showWelcome(); return false; }
  const name = docs[i].name;
  const ok = await showModal('關閉文件', '<p>確定關閉「' + esc(name) + '」？未儲存的修改會遺失。</p>');
  if (!ok) return false;
  const wasActive = i === activeDoc;
  docs.splice(i, 1);
  if (!docs.length) {
    activeDoc = -1; sources = []; pages = []; current = 0;
    undoStack = []; redoStack = []; extras = freshExtras(); formValues = {}; metadata = {};
    selectedId = null; multiSel.clear(); selection = null; selectedBookmark = -1; selectedBookmarks.clear(); bookmarkAnchor = -1;
    docDirty = false; draftAnn = null; drag = null;
    renderDocTabs(); buildThumbs(); buildFormPanel(); buildAnnotList();
    renderOutline(); updateProps();
    $('#attach-list').innerHTML = '<p class="hint">尚無附件</p>';
    $('#layer-list').innerHTML = '<p class="hint">此文件沒有圖層</p>';
    showWelcome();
    return true;
  }
  if (wasActive) {
    activeDoc = -1;
    await switchDoc(Math.min(i, docs.length - 1));
  } else {
    if (i < activeDoc) activeDoc--;
    renderDocTabs();
  }
  status('已關閉「' + name + '」');
  return true;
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
      await closeDoc(i);
    });
    div.appendChild(span); div.appendChild(x);
    div.addEventListener('click', () => switchDoc(i));
    box.appendChild(div);
  });
}
/* 文件頁籤列「+」：開新空白檔或開啟舊檔，都在新頁籤、不關目前文件（wang 12:49）。
   開啟舊檔取消選擇不建空頁籤（openFlow 本來就如此）。 */
function bindDocTabNew() {
  const btn = $('#doctab-new'), menu = $('#doctab-new-menu');
  if (!btn || !menu || btn.dataset.bound) return;
  btn.dataset.bound = '1';
  const close = () => { menu.hidden = true; btn.setAttribute('aria-expanded', 'false'); };
  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    if (!menu.hidden) { close(); return; }
    const bar = $('#doctab-bar').getBoundingClientRect();
    const br = btn.getBoundingClientRect();
    menu.style.left = Math.max(4, Math.min(br.left - bar.left,
      bar.width - 180)) + 'px';
    menu.hidden = false;
    btn.setAttribute('aria-expanded', 'true');
    const first = menu.querySelector('button');
    if (first) first.focus();
  });
  menu.addEventListener('click', async (e) => {
    const item = e.target.closest('[data-doctab-new]');
    if (!item) return;
    e.stopPropagation();
    close();
    if (item.dataset.doctabNew === 'blank') await createBlankDocument();
    else await openFlow(true);
  });
  document.addEventListener('pointerdown', (e) => {
    if (!menu.hidden && !menu.contains(e.target) && e.target !== btn) close();
  }, true);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !menu.hidden) { close(); btn.focus(); }
  }, true);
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
  let openGen = viewModeGen;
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
      d.metadata.title = (md.info && md.info.Title) ||
        ((!store.prefs || store.prefs.a11yTitleFromFile !== false)
          ? name.replace(/\.pdf$/i, '') : '');
      d.metadata.author = (md.info && md.info.Author) || '';
      d.metadata.subject = (md.info && md.info.Subject) || '';
      d.metadata.keywords = (md.info && md.info.Keywords) || '';
    } catch (e) { /* ignore */ }
    // 書籤初始化（可編輯）
    d.extras.bookmarks = await outlineToBookmarks(src);
    const genBeforeSwitch = viewModeGen;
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
    /* switchDoc 內部離開連續捲動會 bump viewModeGen，那不是使用者切模式，
       不得因此擋掉預設檢視模式（顯示模式沒修正的真因之一）。 */
    if (genBeforeSwitch === openGen) openGen = viewModeGen;
    // #9 偏好接線：預設檢視模式 + 預設縮放（0=符合寬度）
    const prefs = store.prefs || {};
    // 使用者在開檔非同步期間已切模式（例如雙頁→連續），預設檢視不得把他打回單頁
    if (viewModeGen === openGen) {
      if (prefs.defaultView === 'two' && pages.length > 1 && viewMode !== 'two') setViewMode('two');
      else if (prefs.defaultView === 'scroll' && viewMode !== 'scroll') setViewMode('scroll');
      else if (prefs.defaultView === 'single' && viewMode !== 'single') setViewMode('single');
    }
    if (prefs.defaultZoom > 0) setScale(Math.max(0.1, prefs.defaultZoom / 100));
    else {
      fitWidth();
      // v12.1：開檔時窗格/捲軸/WebView2 視窗尺寸可能尚未定案，
      // 版面穩定後再 fit 一次並歸零捲動，避免一打開就裁切。
      requestAnimationFrame(() => requestAnimationFrame(() => { if (fitMode === 'width') fitWidth(); }));
      setTimeout(() => { if (fitMode === 'width') fitWidth(); }, 160);
    }
    // defaultView=scroll 已在上方以 setViewMode('scroll') 處理（舊 ScrollMode 不存在）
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
      let page = 0, y = null;
      try {
        let dest = item.dest;
        if (typeof dest === 'string') dest = await src.doc.getDestination(dest);
        if (dest) {
          page = await src.doc.getPageIndex(dest[0]);
          if (dest[1] && dest[1].name === 'XYZ' && typeof dest[3] === 'number') y = dest[3];
        }
      } catch (e) { /* ignore */ }
      out.push(y != null ? { title: item.title, page, depth, y } : { title: item.title, page, depth });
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
  /* 空白文件頁 src=-1、sources 為空；若頁面旗標遺失（還原/舊狀態）
     也不可去讀 sources[-1] 讓快照/渲染整批拋錯靜默失敗（wang 實機：
     建立空白文件後快照失敗）。無來源的頁一律當空白頁尺寸處理。 */
  const srcDims = (!pg.blank && !pg.imageDataUrl && sources[pg.src])
    ? sources[pg.src].dims[pg.srcIndex] : null;
  const d = srcDims || { w: pg.w || 595, h: pg.h || 842, rot: 0 };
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
  const dpr = Math.min(window.devicePixelRatio || 1, (store.prefs && store.prefs.renderScaleCap) || 3);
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
  if (pg.blank || (!pg.imageDataUrl && !sources[pg.src])) {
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
    // #11 根因：ctx 已 setTransform(dpr) 畫底/快照，pdf.js render 又以
    // transform 參數乘上 dpr（其 reset 不清 transform）→ 內容被放大 dpr 倍，
    // DPR>1（Windows 125/150%）時右/下被 canvas 裁掉。render 前歸零。
    ctx.setTransform(1, 0, 0, 1, 0, 0);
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
  const selSeg = selection && (selection.pageRects && selection.pageRects.length
    ? selection.pageRects.find(s => s.page === current)
    : (selection.page === current ? selection : null));
  if (selSeg) highlightRects(selSeg.rects, 'sel-box');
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
  holder.dataset.idx = String(idx);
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
  } else if (!pg.blank && sources[pg.src]) {
    const page = await sources[pg.src].doc.getPage(pg.srcIndex + 1);
    if (mySeq !== secondRenderSeq) return;
    if (scale !== scaleUsed) { renderSecondPage(); return; }
    const vp = page.getViewport({ scale: scaleUsed, rotation: vs.rot });
    if (secondRenderTask) { try { secondRenderTask.cancel(); } catch (e) { /* ignore */ } }
    ctx.setTransform(1, 0, 0, 1, 0, 0); // 同主頁：避免 DPR 雙重縮放裁切
    secondRenderTask = page.render({ canvasContext: ctx, viewport: vp, transform: [dpr, 0, 0, dpr, 0, 0] });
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
    scheduleThumbRefresh(pageIdx); // 雙頁/分割/連續捲動改的頁也要同步縮圖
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
function pdfToViewAlt(x, y, pg, scaleVal) {
  const vs = pageViewSize(pg), s = scaleVal;
  if (vs.rot === 90) return [y * s, x * s];
  if (vs.rot === 180) return [(vs.baseW - x) * s, y * s];
  if (vs.rot === 270) return [(vs.baseH - y) * s, (vs.baseW - x) * s];
  return [x * s, (vs.baseH - y) * s];
}
/* #71 各模式原地文字編輯：ctx={holder,scaleVal,clientX,clientY,onCommit}，
   無 ctx 時用單頁 holder。永遠不跳窗。 */
async function inlineEditAt(pageIdx, px, py, ctx) {
  ctx = ctx || {};
  if (!window.TextEdit) { status('文字編輯器尚未載入'); return false; }
  const pg = pages[pageIdx];
  const sv = ctx.scaleVal || scale;
  return window.TextEdit.openInlineAt({ pageIdx, px, py,
    holder: ctx.holder || $('#page-holder'), scaleVal: sv,
    toView: (x, y) => pdfToViewAlt(x, y, pg, sv),
    toPdf: (vx, vy) => viewToPdfAlt(vx, vy, pg, sv),
    clientX: ctx.clientX, clientY: ctx.clientY, onCommit: ctx.onCommit });
}
function inlineNewText(pageIdx, px, py, ctx) {
  ctx = ctx || {};
  if (!window.TextEdit) { status('文字編輯器尚未載入'); return false; }
  const pg = pages[pageIdx];
  const sv = ctx.scaleVal || scale;
  const o = opts();
  return window.TextEdit.openInlineNew({ pageIdx, px, py, size: o.size,
    holder: ctx.holder || $('#page-holder'), scaleVal: sv,
    toView: (x, y) => pdfToViewAlt(x, y, pg, sv),
    toPdf: (vx, vy) => viewToPdfAlt(vx, vy, pg, sv),
    onCommit: ctx.onCommit });
}
async function inlineCoverAt(pageIdx, rect, ctx) {
  ctx = ctx || {};
  if (!window.TextEdit) { status('文字編輯器尚未載入'); return false; }
  const pg = pages[pageIdx];
  const sv = ctx.scaleVal || scale;
  return window.TextEdit.openInlineCover({ pageIdx, rect, size: opts().size,
    holder: ctx.holder || $('#page-holder'), scaleVal: sv,
    toView: (x, y) => pdfToViewAlt(x, y, pg, sv),
    toPdf: (vx, vy) => viewToPdfAlt(vx, vy, pg, sv),
    onCommit: ctx.onCommit });
}
function inlineEditAnn(pageIdx, ann, ctx) {
  ctx = ctx || {};
  if (!window.TextEdit) { status('文字編輯器尚未載入'); return false; }
  const pg = pages[pageIdx];
  const sv = ctx.scaleVal || scale;
  return window.TextEdit.openInlineAnn({ pageIdx, ann,
    holder: ctx.holder || $('#page-holder'), scaleVal: sv,
    toView: (x, y) => pdfToViewAlt(x, y, pg, sv),
    toPdf: (vx, vy) => viewToPdfAlt(vx, vy, pg, sv),
    clientX: ctx.clientX, clientY: ctx.clientY, onCommit: ctx.onCommit });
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
/* #91 箭頭標註：只認文字框本身（不含引線目標到框之間的空白），
   點既有框原地編輯、點空白才新增，避免疊新框。 */
function hitCalloutBox(pageIdx, px, py) {
  const anns = (pages[pageIdx] && pages[pageIdx].anns) || [];
  for (let i = anns.length - 1; i >= 0; i--) {
    const a = anns[i];
    if (a.type !== 'callout' || a.x == null || a.y == null) continue;
    if (px >= a.x - 4 && px <= a.x + (a.w || 0) + 4 &&
        py >= a.y - 4 && py <= a.y + (a.h || 0) + 4) return a;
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
      // 原地編輯不跳窗；commit 成 textblock 真蓋/真刪舊字
      await inlineCoverAt(pageIdx, data.rect, data.ctx);
      return null;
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
  if (kind === 'callout') {
    // #91 連續/雙頁/分割空白新增：與單頁同一流程（先點目標、拖出文字框、原地打字）
    const cst = window.CalloutCore.styleByName(calloutStyleName);
    const created = addAnn({ type: 'callout', points: [data.target], ...data.rect,
      text: '標註文字', color: cst.color, fill: cst.fill, cloud: cst.cloud,
      dashed: cst.dashed, shape: cst.shape, borderStyle: cst.borderStyle, lineWidthMul: cst.lineWidthMul, textColor: cst.textColor, styleName: cst.name, lineWidth: o.lineWidth, size: 12,
      arrowStyle: calloutArrowStyle, arrowSize: calloutArrowSize,
      leaderStyle: calloutLeaderStyle, leaderShape: calloutLeaderShape }, pageIdx);
    inlineEditAnn(pageIdx, created, data.ctx || {});
    return created;
  }
  return null;
}
async function altClickAnn(pageIdx, px, py, ctx) {
  const o = opts();
  if (pendingPlace) {
    const fitP = clampPlacedInPage(pendingPlace.w, pendingPlace.h, pageDimsOf(pageIdx), px, py);
    const ann = addAnn({ type: pendingPlace.type, dataUrl: pendingPlace.dataUrl, ...fitP }, pageIdx);
    pendingPlace = null;
    selectPlacedImage(ann);
    status('已放上第 ' + (pageIdx + 1) + ' 頁：拖曳移動，拉四角/四邊控制點調整大小（Shift+角點等比例）');
    return ann;
  }
  if (tool === 'text' || tool === 'typewriter') {
    inlineNewText(pageIdx, px, py, ctx); // #71 原地打字，不跳窗
    return null;
  } else if (tool === 'note') {
    const ann = addAnn({ type: 'note', text: '', x: px, y: py - 100, w: 175, h: 100,
      size: 12, color: '#d9b310', bg: '#fff59d' }, pageIdx);
    selectedId = ann.id; drawOverlay();
    if (!store.prefs || store.prefs.notePopup !== false)
      inlineEditAnn(pageIdx, ann, ctx); // 原地打字，不跳窗（偏好 notePopup 可關）
    else status('便利貼已新增（偏好設定為不自動開啟內容，雙擊或右鍵編輯）');
    return ann;
  } else if (tool === 'stamp') {
    const st = stampText();
    return addAnn(stampAnnFields(st, px, py, o.opacity), pageIdx);
  } else if (tool === 'placeholder') {
    return addAnn({ type: 'placeholder', text: '請在此簽名',
      x: px - 90, y: py - 25, w: 180, h: 50, size: 12, color: '#2f6fed' }, pageIdx);
  } else if (tool === 'edittext') {
    await inlineEditAt(pageIdx, px, py, ctx); // #71 原地編輯，不跳窗
  }
  return null;
}
const ALT_DRAG_TOOLS = ['rect', 'ellipse', 'cloud', 'cover', 'redact', 'link', 'callout',
  'highlight', 'underline', 'strikethrough', 'line', 'arrow', 'freehand',
  'fieldText', 'fieldCheck', 'fieldDropdown', 'fieldRadio', 'fieldButton',
  'fieldList', 'fieldSignature', 'snapshot', 'crop'];
function bindPageOverlay(ov, getIdx, holderFn, redrawFn, scrollerFn) {
  if (!ov || ov.dataset.bound) return;
  ov.dataset.bound = '1';
  let drag = null;
  const pos = (e) => {
    const idx = getIdx();
    const r = ov.getBoundingClientRect();
    const vx = e.clientX - r.left, vy = e.clientY - r.top;
    const [px, py] = viewToPdfAlt(vx, vy, pages[idx], scale);
    return { idx, vx, vy, px, py };
  };
  ov.addEventListener('pointerdown', async (e) => {
    if (e.button !== 0 || !pages.length) return;
    const idx = getIdx();
    if (idx < 0) return;
    e.preventDefault(); e.stopPropagation();
    try { ov.setPointerCapture(e.pointerId); } catch (err) { /* 合成事件無 active pointer */ }
    const { px, py } = pos(e);
    if (tool === 'hand') {
      const scroller = scrollerFn();
      drag = { kind: 'pan', x: e.clientX, y: e.clientY,
        sl: scroller.scrollLeft, st: scroller.scrollTop, scroller };
      return;
    }
    if (tool === 'zoomtool') { setScale(scale * (e.altKey ? 1 / 1.4 : 1.4)); return; }
    if (tool === 'editobjects' || tool === 'editimage') {
      const wasTool = tool;
      let down = true;
      const onUp = () => { down = false; document.removeEventListener('pointerup', onUp); };
      document.addEventListener('pointerup', onUp);
      const res = window.UxLayer && window.UxLayer.editObjectAtPage
        ? await window.UxLayer.editObjectAtPage(idx, px, py,
            { openEditor: wasTool === 'editimage', onCommit: () => redrawFn() })
        : null;
      redrawFn(); updateProps();
      if (res && res.ann && wasTool === 'editobjects' && down) {
        if (!res.created) pushHistory();
        drag = { kind: 'move', ann: res.ann, last: [px, py], moved: false, idx,
          ownsHistory: !res.created };
      }
      return;
    }
    if (pendingPlace || ['text', 'typewriter', 'note', 'stamp', 'placeholder', 'edittext'].includes(tool)) {
      await altClickAnn(idx, px, py, { holder: holderFn(), scaleVal: scale,
        clientX: e.clientX, clientY: e.clientY, onCommit: () => redrawFn() });
      redrawFn();
      return;
    }
    if (tool === 'textsel' || tool === 'select') {
      // 與主頁一致：選擇工具點到註解=選註解，沒點到=拖曳選文字。
      // 舊版右頁/分割區 select 只選註解，wang 實機選不到字（連續同病見 app3）。
      if (tool === 'select') {
        const hit = hitTestPage(idx, px, py);
        selectedId = hit ? hit.id : null;
        multiSel.clear();
        if (hit) {
          pushHistory();
          drag = { kind: 'move', ann: hit, last: [px, py], moved: false, idx, ownsHistory: true };
          redrawFn(); updateProps();
          status('已選取第 ' + (idx + 1) + ' 頁註解，可拖曳移動、右側改屬性');
          return;
        }
        redrawFn(); updateProps();
      }
      // 先同步建立 drag，文字載入期間的 move/up 不遺失（快速拖曳競態）
      drag = { kind: 'textsel', idx, lines: null, anchor: null,
        start: [px, py], last: [px, py], ready: false, finished: false };
      const d = drag;
      status('選取文字：拖曳選取第 ' + (idx + 1) + ' 頁文字，放開後右鍵可加入書籤');
      const lines = await getTextLines(pages[idx]).catch(() => []);
      d.lines = lines;
      d.anchor = caretFromPoint(lines, d.start[0], d.start[1]);
      d.ready = true;
      if (d.anchor) setTextSelection(selectionFromCarets(
        lines, d.anchor, caretFromPoint(lines, d.last[0], d.last[1]), idx), true);
      if (d.finished && selection && selection.text)
        status('已選取「' + selection.text.slice(0, 30) + '」，右鍵可加入書籤');
      return;
    }
    if (tool === 'editannot') {
      const hit = hitTestPage(idx, px, py);
      selectedId = hit ? hit.id : null;
      multiSel.clear();
      if (hit) { pushHistory(); drag = { kind: 'move', ann: hit, last: [px, py], moved: false, idx, ownsHistory: true }; }
      redrawFn(); updateProps();
      if (hit) status('已選取第 ' + (idx + 1) + ' 頁註解，可拖曳移動、右側改屬性');
      return;
    }
    if (tool === 'callout') {
      const hit = hitCalloutBox(idx, px, py);
      if (hit) { // #91 點既有標註原地編輯，不新增
        selectedId = hit.id; multiSel.clear(); redrawFn(); updateProps();
        inlineEditAnn(idx, hit, { holder: holderFn(), scaleVal: scale,
          clientX: e.clientX, clientY: e.clientY, onCommit: () => redrawFn() });
        return;
      }
      status('標註（' + calloutStyleName + '）：先點了目標位置，現在拖曳畫出文字框');
    }
    if (ALT_DRAG_TOOLS.includes(tool)) {
      drag = { kind: 'draw', tool, idx, start: [px, py], points: [[px, py]] };
    }
  });
  ov.addEventListener('pointermove', (e) => {
    if (!drag) return;
    if (drag.kind === 'pan') {
      drag.scroller.scrollLeft = drag.sl - (e.clientX - drag.x);
      drag.scroller.scrollTop = drag.st - (e.clientY - drag.y);
      return;
    }
    const { px, py } = pos(e);
    const o = opts();
    if (drag.kind === 'textsel') {
      drag.last = [px, py];
      if (drag.ready && drag.anchor) {
        const caret = caretFromPoint(drag.lines, px, py);
        if (caret) setTextSelection(
          selectionFromCarets(drag.lines, drag.anchor, caret, drag.idx), true);
      }
      return;
    }
    if (drag.kind === 'callout-leader') {
      drag.ann.points[0] = [px, py]; drag.moved = true; drawOverlay();
    } else if (drag.kind === 'move') {
      const dx = px - drag.last[0], dy = py - drag.last[1];
      if (dx || dy) {
        translateAnn(drag.ann, dx, dy);
        drag.last = [px, py]; drag.moved = true;
        redrawFn();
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
      else if (drag.tool === 'callout') {
        const cst = window.CalloutCore.styleByName(calloutStyleName);
        altDraft = { type: 'callout', points: [drag.start], ...r, text: '標註文字',
          color: cst.color, fill: cst.fill, cloud: cst.cloud, dashed: cst.dashed,
          styleName: cst.name, lineWidth: o.lineWidth, size: 12,
          arrowStyle: calloutArrowStyle, arrowSize: calloutArrowSize,
          leaderStyle: calloutLeaderStyle, leaderShape: calloutLeaderShape };
      }
      else if (drag.tool.startsWith('field'))
        altDraft = { type: 'formfield', fieldType: 'text', name: '欄位', ...r };
      else
        altDraft = { type: drag.tool === 'highlight' || drag.tool === 'underline' ||
            drag.tool === 'strikethrough' ? drag.tool : drag.tool,
          ...r, rects: [r], color: drag.tool === 'highlight' ? '#ffee58' : o.color,
          lineWidth: o.lineWidth, opacity: o.opacity, fill: o.fill, fillOpacity: o.fillOpacity };
      redrawFn();
    }
  });
  ov.addEventListener('pointerup', async (e) => {
    if (!drag) return;
    const d = drag; drag = null;
    const { px, py } = pos(e);
    if (d.kind === 'move') {
      if (!d.moved && d.ownsHistory !== false) undoStack.pop();
      redrawFn(); updateProps();
      return;
    }
    if (d.kind === 'textsel') {
      d.last = [px, py]; d.finished = true;
      if (d.ready && d.anchor) setTextSelection(selectionFromCarets(
        d.lines, d.anchor, caretFromPoint(d.lines, px, py), d.idx), true);
      if (selection && selection.text)
        status('已選取「' + selection.text.slice(0, 30) + '」，右鍵可加入書籤');
      return;
    }
    if (d.kind !== 'draw') return;
    altDraft = null;
    const r = rectFromDrag(d.start, [px, py]);
    if (d.tool === 'crop') {
      pushHistory();
      pages[d.idx].crop = { x: r.x, y: r.y, w: r.w, h: r.h };
      status('已設定第 ' + (d.idx + 1) + ' 頁裁切框，另存時生效');
      redrawFn();
      return;
    }
    if (d.tool === 'snapshot') { status('快照請在主區頁面框選'); redrawFn(); return; }
    if ((d.tool === 'line' || d.tool === 'arrow'))
      await altCreateAnn(d.idx, d.tool, { points: [d.start, [px, py]] });
    else if (d.tool === 'freehand')
      await altCreateAnn(d.idx, 'freehand', { points: d.points });
    else if (d.tool === 'callout') {
      if (r.w < 30 || r.h < 20) status('註解框太小，請拖大一點');
      else await altCreateAnn(d.idx, 'callout', { target: d.start, rect: r,
        ctx: { holder: holderFn(), scaleVal: scale, onCommit: () => redrawFn() } });
    }
    else if (r.w >= 4 && r.h >= 4)
      await altCreateAnn(d.idx, d.tool, { rect: r, ctx: { holder: holderFn(), scaleVal: scale, onCommit: () => redrawFn() } });
    redrawFn();
  });
}
function bindAltOverlay() {
  bindPageOverlay($('#overlay2'), () => secondPageIndex(), () => $('#page-holder2'),
    () => drawAltOverlay(),
    () => viewMode === 'split' ? $('#split-scroll') : $('#viewer-wrap'));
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
    } else if (['text', 'typewriter', 'textblock', 'cover', 'note', 'callout', 'stamp', 'placeholder', 'proof'].includes(a.type) && (a.text || a.type === 'cover' || a.type === 'textblock')) {
      const bg2 = a.type === 'callout' ? (a.bg || a.fill) : a.bg;
      if (bg2 && bg2 !== 'transparent') {
        ctx.fillStyle = bg2;
        if (a.type === 'textblock' && a.preserveBackground && a.eraseRect) {
          // 翻譯取代取樣底色：逐行緊貼遮蓋，不遮分隔線/表格線/警告框線
          (a.coverRects && a.coverRects.length ? a.coverRects : [a.eraseRect])
            .forEach(r => ctx.fillRect(X(r.x), Y(r.y + r.h), r.w * k, r.h * k));
        } else {
          if (a.type === 'textblock' && a.cover !== false && a.eraseRect)
            ctx.fillRect(X(a.eraseRect.x), Y(a.eraseRect.y + a.eraseRect.h),
              a.eraseRect.w * k, a.eraseRect.h * k);
          ctx.fillRect(X(a.x - 2), Y((a.yTop != null ? a.yTop : a.y + (a.h || 0)) + 3),
            ((a.w || 300) + 4) * k, ((a.h || (a.size || 14) * 1.4) + 6) * k);
        }
      } else if (a.type === 'textblock' && a.cover !== false && !a.bg) {
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(X(a.x - 2), Y(a.y + a.h + 3), (a.w + 4) * k, (a.h + 6) * k);
      }
      if (/^#[0-9a-f]{6}$/i.test(a.borderColor || '')) {
        ctx.strokeStyle = a.borderColor;
        ctx.lineWidth = Math.max(0.5, (a.lineWidth || 1) * k);
        ctx.strokeRect(X(a.x - 2), Y((a.yTop != null ? a.yTop : a.y + (a.h || 0)) + 3),
          ((a.w || 300) + 4) * k, ((a.h || (a.size || 14) * 1.4) + 6) * k);
      }
      ctx.fillStyle = a.color || '#000';
      ctx.font = (a.italic ? 'italic ' : '') + (a.bold ? 'bold ' : '') +
        ((a.size || 14) * k) + 'px "Noto Sans TC", sans-serif';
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
  } else if (!pg.blank && sources[pg.src]) {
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
  if (store.prefs && store.prefs.showGrid) drawGrid(ctx);
  if (rulersOn) drawRulers(ctx);
  drawGuides(ctx);
  drawWatermarkPreview(ctx);
  const anns = curPage().anns.concat(draftAnn ? [draftAnn] : []);
  for (const a of anns) drawAnn(ctx, a);
  /* 貼上/新增/刪除/移動/編輯文字/翻譯取代/復原等改頁操作最後都會
     走到 drawOverlay：內容簽名有變才排程刷新縮圖（去抖動）。 */
  scheduleThumbRefresh(current);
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

function drawGrid(ctx) { // #64 showGrid 偏好：36pt 格線
  if (!curDims) return;
  ctx.save(); ctx.strokeStyle = 'rgba(90,140,220,.35)'; ctx.lineWidth = 1;
  ctx.beginPath();
  for (let x = 36; x < curDims.w; x += 36) { const a = pdfToView(x, 0), b = pdfToView(x, curDims.h); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); }
  for (let y = 36; y < curDims.h; y += 36) { const a = pdfToView(0, y), b = pdfToView(curDims.w, y); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); }
  ctx.stroke(); ctx.restore();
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
  if (store.prefs.snapGuides === false) return;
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
  if (a.dashed && ['rect','ellipse','polygon','polyline','cloud','line','arrow','freehand'].includes(a.type))
    ctx.setLineDash([7 * scale, 5 * scale]); // #92 虛線（匯出同步分段繪製）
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
    ctx.font = (rich.italic ? 'italic ' : '') + (rich.bold ? 'bold ' : '') + (size * scale) + 'px ' + (rich.fontFamily || '"Microsoft JhengHei","Noto Sans TC",sans-serif');
    const lines = maxW ? wrapCanvas(ctx, text, maxW * scale) : String(text || '').split('\n');
    // 打字機無固定寬度也要畫背景/邊框：以最長行寬為準
    const bgW = maxW ? maxW * scale
      : Math.max(0, ...lines.map(ln => ctx.measureText(ln).width));
    if (rich.bg && rich.bg !== 'transparent' && bgW) { ctx.fillStyle = rich.bg; ctx.fillRect(-3, -3, bgW + 6, lines.length * size * (rich.lineSpacing || 1.35) * scale + 6); ctx.fillStyle = color; }
    if (rich.borderColor && bgW) { ctx.strokeStyle = rich.borderColor;
      ctx.lineWidth = Math.max(0.5, (rich.borderWidth || 1) * scale);
      ctx.strokeRect(-3, -3, bgW + 6, lines.length * size * (rich.lineSpacing || 1.35) * scale + 6); }
    lines.forEach((ln, i) => {
      let lx = 0;
      if (maxW && rich.align === 'center') lx = Math.max(0, (maxW * scale - ctx.measureText(ln).width) / 2);
      if (maxW && rich.align === 'right') lx = Math.max(0, maxW * scale - ctx.measureText(ln).width);
      ctx.fillText(ln, lx, i * size * (rich.lineSpacing || 1.35) * scale);
      if (rich.underline && ln) { // #92 底線畫面與匯出一致
        const uy = i * size * (rich.lineSpacing || 1.35) * scale + size * scale * 1.08;
        ctx.strokeStyle = color; ctx.lineWidth = Math.max(0.7, size * scale * 0.06);
        ctx.beginPath(); ctx.moveTo(lx, uy);
        ctx.lineTo(lx + ctx.measureText(ln).width, uy); ctx.stroke();
      }
    });
    ctx.restore();
  };
  const lineSeg = (p, q) => {
    const v0 = pdfToView(p[0], p[1]), v1 = pdfToView(q[0], q[1]);
    ctx.beginPath(); ctx.moveTo(v0[0], v0[1]); ctx.lineTo(v1[0], v1[1]); ctx.stroke();
  };
  const fillAlpha = a.fillOpacity == null ? 0.5 : a.fillOpacity;
  const arrowHead = (tip, ang, style) => {
    if (style === 'none') return;
    const sizeMul = window.CalloutCore && window.CalloutCore.clampArrowSize
      ? window.CalloutCore.clampArrowSize(a.arrowSize) : 1;
    const head = (12 + (a.lineWidth || 2) * 3) * scale * sizeMul *
      (style === 'thick' ? 1.45 : 1);
    if (style === 'dot' || style === 'diamond') {
      const r = Math.max(3 * scale, head * 0.42);
      const cx = tip[0] - Math.cos(ang) * r, cy = tip[1] - Math.sin(ang) * r;
      ctx.beginPath();
      if (style === 'dot') {
        ctx.arc(cx, cy, r, 0, Math.PI * 2); ctx.fill();
      } else {
        const ux = Math.cos(ang), uy = Math.sin(ang), nx = -uy, ny = ux;
        const pts = [tip, [cx + nx * r * 0.75, cy + ny * r * 0.75],
          [tip[0] - ux * head, tip[1] - uy * head],
          [cx - nx * r * 0.75, cy - ny * r * 0.75]];
        pts.forEach((q, i) => i ? ctx.lineTo(q[0], q[1]) : ctx.moveTo(q[0], q[1]));
        ctx.closePath(); ctx.fill(); ctx.stroke();
      }
      return;
    }
    const p1 = [tip[0] - head * Math.cos(ang - Math.PI / 6),
                tip[1] - head * Math.sin(ang - Math.PI / 6)];
    const p2 = [tip[0] - head * Math.cos(ang + Math.PI / 6),
                tip[1] - head * Math.sin(ang + Math.PI / 6)];
    if (style === 'open') {
      ctx.beginPath();
      ctx.moveTo(p1[0], p1[1]); ctx.lineTo(tip[0], tip[1]); ctx.lineTo(p2[0], p2[1]);
      ctx.stroke();
      return;
    }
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
    } else ctx.fill();
  };
  switch (a.type) {
    case 'text': case 'typewriter':
      textAt(a.text, a.x, a.yTop, a.size || 16, a.color || '#000', a.type === 'typewriter' ? 0 : a.w,
        { bold: a.bold, italic: a.italic, underline: a.underline, align: a.align,
          fontFamily: a.fontFamily,
          lineSpacing: a.lineSpacing || a.lineHeight, bg: a.bg,
          borderColor: a.borderColor, borderWidth: a.lineWidth });
      break;
    case 'textblock': {
      if (a.bg !== 'transparent' && (a.cover !== false || a.bg)) {
        ctx.fillStyle = a.bg || '#ffffff';
        if (a.preserveBackground && a.eraseRect) {
          (a.coverRects && a.coverRects.length ? a.coverRects : [a.eraseRect])
            .forEach(r => { const [ex, ey] = pdfToView(r.x, r.y + r.h);
              ctx.fillRect(ex, ey, r.w * scale, r.h * scale); });
        } else {
          if (a.cover !== false && a.eraseRect) { // 區塊拖移後原文處也要遮住（#53）
            const [ex, ey] = pdfToView(a.eraseRect.x, a.eraseRect.y + a.eraseRect.h);
            ctx.fillRect(ex, ey, a.eraseRect.w * scale, a.eraseRect.h * scale);
          }
          const [cx, cy] = pdfToView(a.x - 2, a.y + a.h + 3);
          ctx.fillRect(cx, cy, (a.w + 4) * scale, (a.h + 6) * scale);
        }
      }
      if (/^#[0-9a-f]{6}$/i.test(a.borderColor || '')) { ctx.strokeStyle = a.borderColor;
        ctx.lineWidth = Math.max(0.5, (a.lineWidth || 1) * scale);
        const [bx, by] = pdfToView(a.x - 2, a.y + a.h + 3);
        ctx.strokeRect(bx, by, (a.w + 4) * scale, (a.h + 6) * scale); }
      textAt(a.text, a.x, a.y + a.h - (a.size || 14) * 0.25, a.size || 14, a.color || '#000', a.w,
        { bold: a.bold, italic: a.italic, underline: a.underline, align: a.align,
          fontFamily: a.fontFamily,
          lineSpacing: a.lineSpacing || a.lineHeight });
      break;
    }
    case 'cover':
      if (a.preserveBackground && a.coverRects && a.coverRects.length) {
        ctx.fillStyle = a.bg && a.bg !== 'transparent' ? a.bg : '#fff';
        a.coverRects.forEach(r => { const [cx, cy] = pdfToView(r.x, r.y + r.h);
          ctx.fillRect(cx, cy, r.w * scale, r.h * scale); });
      } else if (a.bg !== 'transparent') { ctx.fillStyle = a.bg || '#fff'; poly(rectPts(), true, 1); }
      if (/^#[0-9a-f]{6}$/i.test(a.borderColor || '')) { ctx.strokeStyle = a.borderColor;
        ctx.lineWidth = Math.max(0.5, (a.lineWidth || 1) * scale); poly(rectPts(), false); }
      textAt(a.text, a.x + 2, a.y + a.h - 2, a.size || 14, a.color || '#000', a.w - 4,
        { bold: a.bold, italic: a.italic, underline: a.underline, align: a.align,
          fontFamily: a.fontFamily,
          lineSpacing: a.lineSpacing || a.lineHeight });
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
      // 雲朵邊框用平滑小弧（與標註雲朵共用 cloudPoints），不要直線鋸齒：
      // 放大檢視時舊版 alternate bump 會變成巨大尖銳鋸齒（wang 截圖 ae017295）
      const cloudPts = window.CalloutCore
        ? window.CalloutCore.cloudPoints(a.x, a.y, a.w, a.h, 7) : rectPts();
      if (a.fill) { ctx.fillStyle = a.fill; poly(cloudPts, true, fillAlpha); ctx.fillStyle = a.color || '#d32f2f'; }
      ctx.lineJoin = 'round'; ctx.lineCap = 'round';
      poly(cloudPts, false);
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
      if (a.bg && a.bg !== 'transparent') { ctx.fillStyle = a.bg; poly(rectPts(), true, 1); }
      if (a.borderColor === 'none') ctx.strokeStyle = 'rgba(0,0,0,0)';
      else if (/^#[0-9a-f]{6}$/i.test(a.borderColor || '')) ctx.strokeStyle = a.borderColor;
      if (a.proofType === 'insert') {
        lineSeg([a.x - 5, a.y], [a.x, a.y + 10]); lineSeg([a.x, a.y + 10], [a.x + 5, a.y]);
      } else {
        poly(rectPts(), false);
        lineSeg([a.x, a.y + (a.h || 12) / 2], [a.x + (a.w || 40), a.y + (a.h || 12) / 2]);
      }
      if (mark) textAt(mark, a.x + 6, a.y + (a.h || 12) + (a.size || 12) + 2, a.size || 12, a.color || '#c62828', 260, { bg: a.bg === 'transparent' ? 'transparent' : (a.bg || '#ffffff') });
      break;
    }
    case 'note':
      if (a.bg !== 'transparent') { ctx.fillStyle = a.bg || '#fff59d'; poly(rectPts(), true, 1); }
      if (a.borderColor !== 'none') {
        ctx.strokeStyle = /^#[0-9a-f]{6}$/i.test(a.borderColor || '') ? a.borderColor : '#d9b310';
        ctx.lineWidth = Math.max(0.5, (a.lineWidth || 1) * scale); poly(rectPts(), false);
      }
      textAt(a.text, a.x + 6, a.y + a.h - 4, a.size || 12, a.textColor || (a.richText && a.richText.color) || '#333', a.w - 12,
        { bold: a.bold, italic: a.italic, underline: a.underline, align: a.align, fontFamily: a.fontFamily, lineSpacing: a.lineSpacing || a.lineHeight });
      break;
    case 'callout': {
      const st = window.CalloutCore ? window.CalloutCore.styleByName(a.styleName) : null;
      const col = a.color || (st && st.color) || '#d32f2f';
      ctx.strokeStyle = col; ctx.fillStyle = col;
      if (a.points && a.points[0] && window.CalloutCore) {
        const lp = window.CalloutCore.leaderPoints(a.points[0], a, a.leaderShape);
        const leaderStyle = window.CalloutCore.normalizeLeaderStyle(a.leaderStyle);
        ctx.save();
        ctx.lineWidth = Math.max(0.5, (a.lineWidth || 2) * scale);
        if (leaderStyle === 'dashed') ctx.setLineDash([7 * scale, 5 * scale]);
        else if (leaderStyle === 'dotted') ctx.setLineDash([1.5 * scale, 4 * scale]);
        if (window.CalloutCore.normalizeArrowStyle(a.arrowStyle, 'solid') === 'curved') {
          const vt = pdfToView(lp[0][0], lp[0][1]);
          const vb = pdfToView(lp[lp.length-1][0], lp[lp.length-1][1]);
          const vc = pdfToView(lp[1][0], lp[lp.length-1][1]);
          ctx.beginPath(); ctx.moveTo(vt[0], vt[1]);
          ctx.quadraticCurveTo(vc[0], vc[1], vb[0], vb[1]); ctx.stroke();
        } else for (let i = 1; i < lp.length; i++) lineSeg(lp[i - 1], lp[i]);
        ctx.restore();
        ctx.strokeStyle = col; ctx.fillStyle = col;
        ctx.lineWidth = Math.max(0.5, (a.lineWidth || 2) * scale);
        const astyle = window.CalloutCore.normalizeArrowStyle(a.arrowStyle, 'solid');
        const v0 = pdfToView(lp[0][0], lp[0][1]);
        const v1 = pdfToView(lp[1][0], lp[1][1]);
        const ang = Math.atan2(v0[1] - v1[1], v0[0] - v1[0]);
        arrowHead(v0, ang,
          ['curved', 'double'].includes(astyle) ? 'solid' : astyle);
        if (astyle === 'double') {
          const v2 = pdfToView(lp[lp.length-2][0], lp[lp.length-2][1]);
          const v3 = pdfToView(lp[lp.length-1][0], lp[lp.length-1][1]);
          arrowHead(v3, Math.atan2(v3[1] - v2[1], v3[0] - v2[0]), 'solid');
        }
      } else if (a.points && a.points[0]) lineSeg(a.points[0], [a.x, a.y + a.h / 2]);
      const fill = a.bg === 'transparent' ? null
        : a.bg ? a.bg : (a.fill !== undefined ? a.fill : (st && st.fill));
      const cloud = a.cloud !== undefined ? a.cloud : (st && st.cloud);
      const dashed = a.dashed !== undefined ? a.dashed : (st && st.dashed);
      const shape = a.shape || (cloud ? 'cloud' : (st && st.shape) || 'rect');
      const borderPts = window.CalloutCore
        ? window.CalloutCore.shapePoints(a.x, a.y, a.w, a.h, shape) : rectPts();
      if (fill) { ctx.fillStyle = fill; poly(borderPts, true, 0.85); }
      else if (a.bg !== 'transparent') { ctx.fillStyle = '#ffffff'; poly(borderPts, true, 1); }
      if (a.borderColor !== 'none') {
        ctx.strokeStyle = /^#[0-9a-f]{6}$/i.test(a.borderColor || '') ? a.borderColor : col;
        ctx.lineWidth = Math.max(0.5, (a.lineWidth || 2) * (a.lineWidthMul || (st && st.lineWidthMul) || 1) * scale);
        const bs = a.borderStyle || (dashed ? 'dashed' : 'solid');
        if (bs === 'dashed') ctx.setLineDash([6, 4]);
        else if (bs === 'dotted') ctx.setLineDash([1.5, 4]);
        poly(borderPts, false);
        ctx.setLineDash([]);
        if (bs === 'double' && window.CalloutCore)
          poly(window.CalloutCore.shapePoints(a.x + 3, a.y + 3, a.w - 6, a.h - 6, shape), false);
      }
      textAt(a.text, a.x + 8, a.y + a.h - 6, a.size || 12,
        a.textColor || (st && st.textColor) || (fill ? '#ffffff' : col), a.w - 16,
        { bold: a.bold, italic: a.italic, underline: a.underline, align: a.align,
          lineSpacing: a.lineSpacing || a.lineHeight, fontFamily: a.fontFamily });
      break;
    }
    case 'stamp': {
      if (a.dataUrl) { drawImageAnn(ctx, a, rotRad); break; }
      const stampShape = (inset) => {
        const pts = [];
        const x0 = a.x + inset, y0 = a.y + inset, w0 = a.w - inset * 2, h0 = a.h - inset * 2;
        if (a.shape === 'oval' || a.shape === 'circle') {
          for (let i = 0; i <= 40; i++) {
            const t = i / 40 * Math.PI * 2;
            pts.push([x0 + w0 / 2 + Math.cos(t) * w0 / 2, y0 + h0 / 2 + Math.sin(t) * h0 / 2]);
          }
        } else if (a.shape === 'rounded') {
          const r = Math.min(12, w0 / 4, h0 / 3);
          [[x0 + r, y0], [x0 + w0 - r, y0], [x0 + w0, y0 + r], [x0 + w0, y0 + h0 - r],
           [x0 + w0 - r, y0 + h0], [x0 + r, y0 + h0], [x0, y0 + h0 - r], [x0, y0 + r]]
            .forEach(pt => pts.push(pt));
        } else return rectPts();
        return pts;
      };
      if (a.bg && a.bg !== 'transparent') { ctx.fillStyle = a.bg; poly(stampShape(0), true, 1); }
      if (a.borderColor !== 'none') {
        ctx.strokeStyle = /^#[0-9a-f]{6}$/i.test(a.borderColor || '') ? a.borderColor : (a.color || '#d32f2f');
        ctx.lineWidth = Math.max(0.5, (a.lineWidth || 2.5) * scale);
        if (a.borderStyle === 'dashed') ctx.setLineDash([7 * scale, 5 * scale]);
        poly(stampShape(0), false);
        ctx.setLineDash([]);
        if (a.borderStyle === 'double' || !a.borderStyle) {
          ctx.lineWidth = Math.max(0.5, 0.9 * scale);
          poly(stampShape(3.5), false);
        }
      }
      const lines = String(a.text || '').split('\n');
      const size = a.size || 18;
      const v = pdfToView(a.x + a.w / 2, a.y + a.h / 2);
      ctx.save(); ctx.translate(v[0], v[1]); ctx.rotate(rotRad);
      ctx.fillStyle = a.color || '#d32f2f'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.font = (a.italic ? 'italic ' : '') + (a.bold === false ? '' : 'bold ') + (size * scale) + 'px ' + (a.fontFamily || '"Microsoft JhengHei","Noto Sans TC",sans-serif');
      lines.forEach((ln, i) => ctx.fillText(ln, 0, (i - (lines.length - 1) / 2) * size * 1.25 * scale));
      ctx.restore();
      break;
    }
    case 'placeholder':
      if (a.bg && a.bg !== 'transparent') { ctx.fillStyle = a.bg; poly(rectPts(), true, 1); }
      if (a.borderColor !== 'none') {
        ctx.setLineDash([6, 4]);
        ctx.strokeStyle = /^#[0-9a-f]{6}$/i.test(a.borderColor || '') ? a.borderColor : (a.color || '#2f6fed');
        ctx.lineWidth = Math.max(0.5, (a.lineWidth || 1) * scale);
        poly(rectPts(), false); ctx.setLineDash([]);
      }
      textAt(a.text || '請在此簽名', a.x + 6, a.y + a.h - 4, a.size || 12, a.textColor || a.color || '#2f6fed', a.w - 12,
        { bold: a.bold, italic: a.italic, underline: a.underline, align: a.align, fontFamily: a.fontFamily, lineSpacing: a.lineSpacing || a.lineHeight });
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
    if (a.flipH) { ctx.translate(a.w * scale, 0); ctx.scale(-1, 1); }
    ctx.drawImage(img, 0, 0, a.w * scale, a.h * scale);
    ctx.restore();
  }
}
function wrapCanvas(ctx, text, maxW) {
  const out = [];
  String(text || '').split('\n').forEach(para => {
    if (!para) { out.push(''); return; }
    // 英文單字不斷字：Latin 詞整體換行，CJK 逐字可斷
    const tokens = para.match(/[A-Za-z0-9][A-Za-z0-9._%+\/-]*|\s+|./g) || [];
    let line = '';
    const push = () => { out.push(line.replace(/\s+$/, '')); line = ''; };
    for (const tok of tokens) {
      if (/^\s+$/.test(tok)) { if (line && ctx.measureText(line + ' ').width <= maxW) line += ' '; continue; }
      if (ctx.measureText(line + tok).width <= maxW || !line) {
        if (!line && ctx.measureText(tok).width > maxW) {
          for (const ch of tok) {
            if (ctx.measureText(line + ch).width > maxW && line) push();
            line += ch;
          }
        } else line += tok;
      } else { push(); line = tok; }
    }
    if (line || !out.length) out.push(line.replace(/\s+$/, ''));
  });
  return out;
}

/* ---------- 縮圖 ---------- */
let thumbObserver = null;
let thumbSize = 140;
function setThumbSize(px) {
  thumbSize = Math.max(60, Math.min(320, Math.round(px)));
  store.prefs = store.prefs || {}; store.prefs.thumbSize = thumbSize;
  window.api.storeSet({ prefs: store.prefs });
  buildThumbs();
  status('縮圖大小：' + thumbSize + 'px');
}
function buildThumbs() {
  const box = $('#side-thumbs');
  if (store.prefs && store.prefs.thumbSize) thumbSize = store.prefs.thumbSize;
  box.innerHTML = '<div class="thumb-tools" style="display:flex;gap:4px;align-items:center;padding:6px;position:sticky;top:0;background:var(--surface,#fff);z-index:2">' +
    '<button id="thumb-smaller" title="縮小縮圖">−</button>' +
    '<input id="thumb-size" type="range" min="60" max="320" step="10" value="' + thumbSize + '" style="flex:1;min-width:0" title="縮圖大小（Ctrl+滾輪也可）">' +
    '<button id="thumb-bigger" title="放大縮圖">+</button>' +
    '<button id="thumb-rot-ccw" title="目前頁逆時針旋轉 90 度">↺</button>' +
    '<button id="thumb-rot-cw" title="目前頁順時針旋轉 90 度">↻</button></div>';
  box.querySelector('#thumb-smaller').addEventListener('click', () => setThumbSize(thumbSize - 20));
  box.querySelector('#thumb-bigger').addEventListener('click', () => setThumbSize(thumbSize + 20));
  box.querySelector('#thumb-size').addEventListener('input', e => setThumbSize(Number(e.target.value)));
  box.querySelector('#thumb-rot-cw').addEventListener('click', () => actions.rotate());
  box.querySelector('#thumb-rot-ccw').addEventListener('click', () => actions.rotateCCW());
  if (!box.dataset.wheelBound) {
    box.dataset.wheelBound = '1';
    box.addEventListener('wheel', e => {
      if (!e.ctrlKey) return;
      e.preventDefault();
      setThumbSize(thumbSize + (e.deltaY < 0 ? 20 : -20));
    }, { passive: false });
  }
  if (thumbObserver) thumbObserver.disconnect();
  thumbObserver = new IntersectionObserver(entries => {
    entries.forEach(en => {
      if (en.isIntersecting) { renderThumb(en.target); thumbObserver.unobserve(en.target); }
    });
  }, { root: box, rootMargin: (Math.max(1, (store.prefs && store.prefs.thumbBatch) || 24) * 40) + 'px' });
  pages.forEach((pg, i) => {
    const div = document.createElement('div');
    div.className = 'thumb' + (i === current ? ' current' : '');
    div.draggable = true;
    div.dataset.index = i;
    div.innerHTML = '<canvas width="' + thumbSize + '" height="180"></canvas><div class="pnum">第 ' + (i + 1) + ' 頁</div>';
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
    thumbSigs.set(i, thumbAnnSig(pg));
    thumbObserver.observe(div);
  });
}
async function renderThumb(div) {
  const i = parseInt(div.dataset.index, 10);
  const pg = pages[i];
  if (!pg) return;
  /* 同一縮圖可能被連續刷新（貼上後又刪除/移動）：只讓最後一次
     渲染落地，舊的非同步渲染完成較晚不可覆蓋新內容。 */
  const seq = (div._thumbSeq = (div._thumbSeq || 0) + 1);
  const canvas = div.querySelector('canvas');
  const vs = pageViewSize(pg);
  const s = thumbSize / vs.w;
  canvas.width = thumbSize; canvas.height = Math.max(30, Math.round(vs.h * s));
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
  try {
    if (pg.imageDataUrl) {
      const img = await loadImage(pg.imageDataUrl);
      if (seq !== div._thumbSeq) return;
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    } else if (!pg.blank && sources[pg.src]) {
      const page = await sources[pg.src].doc.getPage(pg.srcIndex + 1);
      if (seq !== div._thumbSeq) return;
      const vp = page.getViewport({ scale: s, rotation: vs.rot });
      await page.render({ canvasContext: ctx, viewport: vp }).promise;
      if (seq !== div._thumbSeq) return;
    }
    /* 縮圖要跟主畫面一致：底頁之上再畫註解層。舊版只畫底頁，
       空白文件貼上截圖（圖片註解）後縮圖仍整片空白（wang 實機）；
       文字/圖章/標註/翻譯取代等編輯同理都不會出現在縮圖。 */
    const anns = pg.anns || [];
    if (anns.length) {
      await Promise.all(anns.filter(a => a.dataUrl)
        .map(a => loadImage(a.dataUrl).catch(() => null)));
      if (seq !== div._thumbSeq) return;
      const saved = { scale, curDims, curViewport };
      scale = s;
      curDims = { w: vs.baseW, h: vs.baseH, rot: vs.rot };
      curViewport = null;
      try {
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        anns.forEach(a => drawAnn(ctx, a));
      } finally {
        scale = saved.scale; curDims = saved.curDims; curViewport = saved.curViewport;
      }
    }
  } catch (e) { /* ignore */ }
}
/* 頁面內容改動後刷新該頁縮圖（不重建整排，避免捲動位置跳掉）。
   簽名比對避免選取/重繪等無內容變化的 drawOverlay 反覆重渲染底頁。 */
const thumbSigs = new Map();
const thumbTimers = new Map();
function thumbAnnSig(pg) {
  return (pg.anns || []).map(a => [a.id, a.type, a.x, a.y, a.w, a.h, a.yTop,
    a.text || '', a.color || '', a.bg || '', a.size || '', a.opacity,
    a.rotation || 0, a.dataUrl ? a.dataUrl.length : 0,
    a.points ? a.points.flat().join(',') : '',
    a.rects ? a.rects.map(r => [r.x, r.y, r.w, r.h].join(',')).join(';') : '',
  ].join('|')).join('~');
}
function refreshThumb(i) {
  const div = document.querySelector('.thumb[data-index="' + i + '"]');
  if (div) renderThumb(div);
}
function scheduleThumbRefresh(i) {
  const pg = pages[i];
  if (!pg) return;
  const sig = thumbAnnSig(pg);
  if (thumbSigs.get(i) === sig) return;
  thumbSigs.set(i, sig);
  clearTimeout(thumbTimers.get(i));
  thumbTimers.set(i, setTimeout(() => refreshThumb(i), 200));
}

/* ---------- 書籤（可編輯） ---------- */
function applyBookmarkChange(result, msg) {
  if (!result || !result.changed) { status('書籤層級無法再調整'); return; }
  pushHistory();
  extras.bookmarks = result.bookmarks;
  if (result.index != null) selectedBookmark = result.index;
  if (result.indices) { selectedBookmarks = new Set(result.indices); selectedBookmark = result.indices[0] ?? -1; bookmarkAnchor = selectedBookmark; }
  markDirty(); renderOutline(); status(msg);
}
function renderOutline() {
  const box = $('#side-outline');
  box.innerHTML = '';
  const bms = extras.bookmarks || [];
  if (!bms.length) {
    box.innerHTML = '<p class="hint pad">這份文件沒有書籤。可用「組織 → 新增書籤」在目前頁新增。</p>';
    return;
  }
  // #66 層級工具列：縮排/取消縮排/展開收合（隨選立即生效）
  const bar = document.createElement('div');
  bar.className = 'bm-toolbar';
  const allSelected = bms.length > 0 && selectedBookmarks.size >= bms.length;
  bar.innerHTML = '<button type="button" data-bm="outdent" title="取消縮排（Shift+Tab）">⇤ 升層</button>' +
    '<button type="button" data-bm="indent" title="縮排為子書籤（Tab）">⇥ 降層</button>' +
    '<button type="button" data-bm="expand" title="全部展開">展開</button>' +
    '<button type="button" data-bm="collapse" title="全部收合">收合</button>' +
    '<button type="button" data-bm="delete" title="刪除已選書籤（Delete）">刪除</button>' +
    '<button type="button" data-bm="select-all" title="' + (allSelected ? '取消選取全部書籤' : '一鍵選取全部書籤（含收合的子書籤）') + '">' + (allSelected ? '取消全選' : '全選') + '</button>' +
    '<span class="hint bm-count"></span><span class="hint">Ctrl/Shift 複選，拖曳改順序/層級</span>';
  bar.addEventListener('click', e => {
    const act = e.target.dataset && e.target.dataset.bm; if (!act) return;
    if (act === 'select-all') {
      if (selectedBookmarks.size >= bms.length) {
        selectedBookmarks.clear(); selectedBookmark = -1; bookmarkAnchor = -1;
        renderOutline(); status('已取消全選書籤');
      } else {
        selectedBookmarks = new Set(bms.map((_, i) => i));
        selectedBookmark = 0; bookmarkAnchor = 0;
        renderOutline(); status('已全選 ' + bms.length + ' 個書籤');
      }
      return;
    }
    if (act === 'expand' || act === 'collapse') {
      bms.forEach(b => { b.collapsed = act === 'collapse'; }); renderOutline(); return;
    }
    const picked = selectedBookmarks.size ? [...selectedBookmarks] : (selectedBookmark >= 0 ? [selectedBookmark] : []);
    if (!picked.length) { status('請先點選書籤（Ctrl/Shift 可複選）'); return; }
    if (act === 'delete') { applyBookmarkChange(V6Core.bmDeleteMany(bms, picked), '已刪除 ' + picked.length + ' 個書籤'); return; }
    applyBookmarkChange(act === 'indent' ? V6Core.bmIndentMany(bms, picked)
      : V6Core.bmOutdentMany(bms, picked), picked.length + ' 個書籤已' + (act === 'indent' ? '降層' : '升層'));
  });
  bar.querySelector('.bm-count').textContent = selectedBookmarks.size ? '已選 ' + selectedBookmarks.size + ' 個' : '';
  box.appendChild(bar);
  // #118 原地左右拖曳改層級：位移每約 24px 一層，放回自己/子樹/面板空白處都生效，
  // 不必先拖到別的書籤上緣/下緣。拖曳中即時顯示目標層級指示線＋狀態文字。
  delete box.dataset.bmDropDepth; box.style.removeProperty('--bm-drop-indent');
  const dragSteps = e => {
    if (!bookmarkDrag || !isFinite(e.clientX) || !isFinite(bookmarkDrag.x)) return 0;
    return Math.round((e.clientX - bookmarkDrag.x) / 24);
  };
  const dragDepth = e => {
    const steps = dragSteps(e);
    return steps ? Math.max(0, bookmarkDrag.depth + steps) : null;
  };
  const clearDropHint = el => {
    delete el.dataset.bmDropDepth; el.style.removeProperty('--bm-drop-indent');
  };
  const showDropHint = (el, e) => {
    const dd = dragDepth(e);
    if (dd == null) {
      clearDropHint(el);
      if (bookmarkDrag && bookmarkDrag.shownDepth != null) { bookmarkDrag.shownDepth = null; status(''); }
      return null;
    }
    el.dataset.bmDropDepth = dd;
    el.style.setProperty('--bm-drop-indent', (10 + dd * 16) + 'px');
    if (bookmarkDrag.shownDepth !== dd) {
      bookmarkDrag.shownDepth = dd;
      status('將移到第 ' + (dd + 1) + ' 層（放開套用）');
    }
    return dd;
  };
  const parseDragFrom = e => {
    let from;
    try { from = JSON.parse(e.dataTransfer.getData('text/plain')); }
    catch (_) { from = [parseInt(e.dataTransfer.getData('text/plain'), 10)]; }
    if (!Array.isArray(from)) from = [from];
    return from.filter(n => isFinite(n));
  };
  const inDraggedSubtree = (from, i) =>
    from.some(f => i >= f && i < V6Core.bmSubtreeEnd(bms, f));
  const applyDragShift = (from, steps) => {
    if (!steps) { status('書籤層級未變更（往左拖升層、往右拖降層）'); return; }
    applyBookmarkChange(V6Core.bmShiftDepthMany(bms, from, steps),
      from.length + ' 個書籤已' + (steps > 0 ? '降' : '升') + Math.abs(steps) + ' 層');
  };
  // 面板空白處放開：只改層級、不改順序
  box.ondragover = e => {
    if (e.target !== box || !bookmarkDrag) return;
    e.preventDefault(); e.dataTransfer.dropEffect = 'move';
    showDropHint(box, e);
  };
  box.ondragleave = e => { if (e.target === box) clearDropHint(box); };
  box.ondrop = e => {
    if (e.target !== box) return;
    e.preventDefault();
    const from = parseDragFrom(e), steps = dragSteps(e);
    clearDropHint(box); bookmarkDrag = null;
    if (from.length) applyDragShift(from, steps);
  };
  let hideDepth = null;
  bms.forEach((bm, i) => {
    const depth = bm.depth || 0;
    if (hideDepth != null && depth > hideDepth) return;
    hideDepth = bm.collapsed ? depth : null;
    const hasKids = i + 1 < bms.length && (bms[i + 1].depth || 0) > depth;
    const div = document.createElement('div');
    div.className = 'outline-item' + (selectedBookmarks.has(i) || i === selectedBookmark ? ' selected' : '');
    div.setAttribute('aria-selected', selectedBookmarks.has(i) ? 'true' : 'false');
    div.dataset.bmIndex = i;
    div.tabIndex = 0;
    div.draggable = true;
    div.title = '拖曳：上下改順序、原地往左升層/往右降層（整棵子樹一起搬，放回自己或空白處也生效）；上緣=移到前面、中間=成為子書籤、下緣=移到後面；Tab/Shift+Tab 改層級';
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
    const check = document.createElement('input');
    check.type = 'checkbox'; check.className = 'bm-check'; check.checked = selectedBookmarks.has(i);
    check.title = '複選此書籤'; check.setAttribute('aria-label', '複選書籤 ' + bm.title);
    check.addEventListener('click', e => { e.stopPropagation();
      selectedBookmarks.has(i) ? selectedBookmarks.delete(i) : selectedBookmarks.add(i);
      selectedBookmark = i; bookmarkAnchor = i; renderOutline(); });
    div.appendChild(check);
    div.appendChild(toggle);
    div.appendChild(document.createTextNode(bm.title + '　（第 ' + (bm.page + 1) + ' 頁）' + (bm.actionUrl ? ' 🔗' : '')));
    div.addEventListener('click', async (e) => {
      if (e.ctrlKey || e.metaKey) {
        selectedBookmarks.has(i) ? selectedBookmarks.delete(i) : selectedBookmarks.add(i);
        selectedBookmark = i; bookmarkAnchor = i; renderOutline(); return;
      }
      if (e.shiftKey && bookmarkAnchor >= 0) {
        const [a,b] = [Math.min(bookmarkAnchor,i), Math.max(bookmarkAnchor,i)];
        selectedBookmarks = new Set(Array.from({length:b-a+1},(_,k)=>a+k));
        selectedBookmark = i; renderOutline(); return;
      }
      selectedBookmark = i; selectedBookmarks = new Set([i]); bookmarkAnchor = i; renderOutline();
      await goPage(bm.page);
      if (bm.zoom) setScale(bm.zoom);
      if (bm.y != null && viewMode === 'single') {
        const wrap = $('#viewer-wrap');
        const vy = pdfToView(0, bm.y)[1];
        if (wrap) wrap.scrollTop = Math.max(0, vy - 40);
      }
    });
    div.addEventListener('keydown', e => {
      if ((e.ctrlKey || e.metaKey) && (e.key === 'a' || e.key === 'A')) {
        e.preventDefault();
        selectedBookmarks = new Set(bms.map((_, k) => k));
        selectedBookmark = 0; bookmarkAnchor = 0;
        renderOutline(); status('已全選 ' + bms.length + ' 個書籤'); return;
      }
      if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault();
        const picked = selectedBookmarks.has(i) ? [...selectedBookmarks] : [i];
        applyBookmarkChange(V6Core.bmDeleteMany(bms, picked), '已刪除 ' + picked.length + ' 個書籤'); return;
      }
      if (e.key === 'Tab') {
        e.preventDefault(); selectedBookmark = i;
        const picked = selectedBookmarks.has(i) ? [...selectedBookmarks] : [i];
        applyBookmarkChange(e.shiftKey ? V6Core.bmOutdentMany(bms, picked) : V6Core.bmIndentMany(bms, picked),
          picked.length + ' 個書籤已' + (e.shiftKey ? '升層' : '降層'));
        const el = box.querySelector('[data-bm-index="' + selectedBookmark + '"]');
        if (el) el.focus();
      }
    });
    // #66 拖曳改順序與層級（整棵子樹一起搬；左右位移升/降層）
    // #118 原地左右拖（放回自己/子樹）＝只改層級；拖到別人中間＝成為子書籤優先。
    div.addEventListener('dragstart', e => {
      if (!selectedBookmarks.has(i)) { selectedBookmarks = new Set([i]); }
      selectedBookmark = i; bookmarkAnchor = i;
      bookmarkDrag = { x: e.clientX, depth: bm.depth || 0, shownDepth: null };
      e.dataTransfer.setData('text/plain', JSON.stringify([...selectedBookmarks]));
      e.dataTransfer.effectAllowed = 'move';
    });
    div.addEventListener('dragover', e => {
      e.preventDefault(); e.dataTransfer.dropEffect = 'move';
      const r = div.getBoundingClientRect(), y = (e.clientY - r.top) / r.height;
      const onSelf = bookmarkDrag && inDraggedSubtree([...selectedBookmarks], i);
      div.classList.toggle('bm-drop-before', !onSelf && y < 0.3);
      div.classList.toggle('bm-drop-child', !onSelf && y >= 0.3 && y <= 0.7);
      div.classList.toggle('bm-drop-after', !onSelf && y > 0.7);
      // 拖到別人中間是「成為子書籤」，不顯示左右位移的層級指示，避免誤導。
      if (!onSelf && y >= 0.3 && y <= 0.7) clearDropHint(div);
      else showDropHint(div, e);
    });
    div.addEventListener('dragleave', () => {
      div.classList.remove('bm-drop-before', 'bm-drop-child', 'bm-drop-after');
      clearDropHint(div);
    });
    div.addEventListener('dragend', () => {
      bookmarkDrag = null;
      box.querySelectorAll('[data-bm-drop-depth]').forEach(clearDropHint);
      clearDropHint(box);
    });
    div.addEventListener('drop', e => {
      e.preventDefault();
      const from = parseDragFrom(e);
      const r = div.getBoundingClientRect(), y = (e.clientY - r.top) / r.height;
      const where = y < 0.3 ? 'before' : (y > 0.7 ? 'after' : 'child');
      const steps = dragSteps(e);
      const desiredDepth = where === 'child' ? null : dragDepth(e);
      div.classList.remove('bm-drop-before', 'bm-drop-child', 'bm-drop-after');
      clearDropHint(div);
      bookmarkDrag = null;
      if (!from.length) return;
      if (inDraggedSubtree(from, i)) { applyDragShift(from, steps); return; }
      applyBookmarkChange(V6Core.bmMoveMany(bms, from, i, where, desiredDepth),
        from.length + ' 個書籤' + (where === 'child' ? '已成為子書籤'
          : desiredDepth != null ? '已移到第 ' + (desiredDepth + 1) + ' 層' : '順序已調整'));
    });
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
    let fontName = it.fontName || '';
    try { // 解析真實字型名（Calibri,Bold）供編輯保留粗斜體；未載入時保留內部名
      if (page.commonObjs && page.commonObjs.has(fontName)) {
        const f = page.commonObjs.get(fontName);
        if (f && f.name) fontName = f.name;
      }
    } catch (e) { /* ignore */ }
    return { str: it.str, start, end: start + it.str.length, transform: it.transform, width: it.width, height: it.height, fontName };
  });
  const data = { text, items };
  src.textCache.set(pg.srcIndex, data);
  const cacheCap = Math.max(1, (store.prefs && store.prefs.textCachePages) || 64);
  while (src.textCache.size > cacheCap)
    src.textCache.delete(src.textCache.keys().next().value);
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
      bg: '#ffffff', preserveBackground: true,
      coverRects: [{ x: r.x - 0.5, y: r.y - 0.5, w: r.w + 1, h: r.h + 1 }],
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
      input.className = 'form-widget' +
        ((!store.prefs || store.prefs.highlightFields !== false) ? ' form-widget-hl' : '');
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
  underline: '底線', strikethrough: '刪除線', note: '便利貼', callout: '標註', stamp: '圖章',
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
  // 屬性依類型顯示：不相關的不出現（出現卻沒作用=空包）
  const TEXT_TYPES = ['text','typewriter','textblock','cover','callout','note','stamp','placeholder','proof'];
  const isText = TEXT_TYPES.includes(a.type);
  const hasColor = !['image','signature','imageedit','attachment','redact','link','formfield'].includes(a.type);
  const hasOpacity = !['redact','link','formfield','attachment'].includes(a.type);
  const hasLw = isText || ['rect','ellipse','polygon','cloud','line','arrow','freehand','freehighlight','underline','strikethrough','measure'].includes(a.type);
  const hasSize = isText || isField;
  const bb0 = a.type === 'callout' ? { x: a.x, y: a.y, w: a.w, h: a.h } : annBBox(a); // 標註以文字框為準，不含引線
  /* #102 屬性面板重新設計（wang 確認設計圖後實作）：6 類分區
     文字區塊／形狀線條箭頭／圖片／便籤標註／表單欄位／螢光底線，
     標籤欄固定 76px 不擠壓不直排、控制項 minmax(0,1fr) 不裁切、
     數字兩欄並排、隨選即時生效無套用按鈕、面板最小寬 300px。
     所有控制項 id 與舊版相同，即時生效邏輯不變。 */
  const sec = t => '<div class="props-sec">' + t + '</div>';
  const prow = (label, inner) =>
    '<div class="row"><label>' + label + '</label><div class="props-ctl">' + inner + '</div></div>';
  const two = (x, y) => '<div class="props-two">' + x + y + '</div>';
  const chk = (id, label, on) =>
    '<label class="props-chk"><input id="' + id + '" type="checkbox" ' +
    (on ? 'checked' : '') + '>' + label + '</label>';
  const CATS = [
    [['text','typewriter','textblock','cover','stamp','placeholder','proof'], '文字區塊'],
    [['rect','ellipse','polygon','polyline','cloud','line','arrow','freehand','measure'], '形狀／線條／箭頭'],
    [['image','signature','imageedit'], '圖片'],
    [['note','callout'], '便籤／標註'],
    [['formfield'], '表單欄位'],
    [['highlight','underline','strikethrough','freehighlight'], '螢光／底線'],
  ];
  const cat = (CATS.find(([types]) => types.includes(a.type)) || [null, ANN_LABEL[a.type] || a.type])[1];
  const badge = document.querySelector('.props-badge');
  if (badge) badge.textContent = cat +
    (cat !== (ANN_LABEL[a.type] || a.type) ? '（' + (ANN_LABEL[a.type] || a.type) + '）' : '') +
    (isField ? '・' + (a.fieldType || 'text') : '');
  const geoRows = prow('位置 X / Y', two(
      '<input id="prop-geo-x" type="number" step="1" value="' + Math.round(bb0.x) + '" title="左下角 X（pt）">',
      '<input id="prop-geo-y" type="number" step="1" value="' + Math.round(bb0.y) + '" title="左下角 Y（pt）">')) +
    (a.type === 'attachment' ? '' : prow('寬 / 高', two(
      '<input id="prop-geo-w" type="number" step="1" min="1" value="' + Math.round(bb0.w) + '" title="寬（pt）">',
      '<input id="prop-geo-h" type="number" step="1" min="1" value="' + Math.round(bb0.h) + '" title="高（pt）">')));
  const contentRows =
    (a.text != null || ['text', 'typewriter', 'note', 'callout', 'cover', 'stamp', 'placeholder'].includes(a.type)
      ? prow('文字', '<textarea id="prop-text" rows="3">' + esc(a.text || '') + '</textarea>') : '') +
    (a.type === 'link'
      ? prow('網址', '<input id="prop-url" type="text" value="' + escapeAttr(a.url || '') + '">') +
        prow('或跳到頁碼', '<input id="prop-targetpage" type="number" min="1" value="' + ((a.targetPage || 0) + 1) + '" title="改此欄會清除網址，改為頁面連結">')
      : '') +
    (a.type === 'attachment'
      ? prow('附件檔名', '<span class="props-val">' + esc(a.fileName || a.text || '') + '</span>') : '') +
    (a.type === 'redact'
      ? '<p class="hint">遮蔽標記：用「保護 → 套用遮蔽」永久移除內容</p>' : '') +
    (a.type === 'barcode'
      ? prow('條碼格式', '<select id="prop-bc-format">' +
          [['qr','QR Code'],['code128','Code 128'],['ean13','EAN-13'],['ean8','EAN-8'],
           ['upca','UPC-A'],['code39','Code 39'],['itf','ITF (2 of 5)']]
            .map(([v,t]) => '<option value="' + v + '"' + ((a.format || 'qr') === v ? ' selected' : '') + '>' + t + '</option>').join('') +
          '</select>') +
        prow('顯示文字', chk('prop-bc-show', '顯示', a.showText !== false)) : '') +
    (a.type === 'measure' && a.points && a.points.length > 2
      ? prow('封閉區域', chk('prop-measure-closed', '封閉', a.closed)) : '');
  const fieldRows = !isField ? '' :
    prow('名稱', '<input id="prop-fname" type="text" value="' + escapeAttr(a.name) + '">') +
    prow('類型', '<span class="props-val">' + esc(a.fieldType || 'text') + '</span>') +
    prow('預設值', '<input id="prop-fdef" type="text" value="' + escapeAttr(a.defaultValue || '') + '">') +
    (a.fieldType === 'dropdown' ? prow('選項', '<input id="prop-fopts" type="text" value="' + escapeAttr((a.options || []).join(',')) + '" title="逗號分隔">') : '') +
    (a.fieldType === 'radiogroup' ? prow('選項值', '<input id="prop-foption" type="text" value="' + escapeAttr(a.option || '') + '">') : '') +
    prow('選項', '<div class="props-checks">' + chk('prop-freq', '必填', a.required) +
      chk('prop-fro', '唯讀', a.readOnly) + '</div>') +
    prow('計算公式', '<input id="prop-fcalc" type="text" placeholder="如 SUM(金額,稅額)" value="' + escapeAttr(a.calcExpr || '') + '">') +
    prow('驗證範圍', '<input id="prop-fval" type="text" placeholder="如 0-100 或 regex:^09\\d{8}$" value="' + escapeAttr(a.validateExpr || '') + '">') +
    prow('格式', '<select id="prop-fformat">' +
      [['none','無'],['number','數字（千分位）'],['currency','金額 NT$'],['percent','百分比'],['date','日期'],['phone','手機']].map(([v,t]) => '<option value="' + v + '"' + ((a.format || 'none') === v ? ' selected' : '') + '>' + t + '</option>').join('') + '</select>') +
    prow('提示文字', '<input id="prop-ftooltip" type="text" value="' + escapeAttr(a.tooltip || '') + '">') +
    prow('邊框 / 底色', two('<input id="prop-fborder" type="color" value="' + (a.borderColor || '#666666') + '" title="邊框色">',
      '<input id="prop-fbg" type="color" value="' + (a.bgColor || '#ffffff') + '" title="底色">')) +
    (a.fieldType === 'text'
      ? prow('進階', '<div class="props-checks">' + chk('prop-fpassword', '密碼欄位', a.password) +
          chk('prop-fcomb', '梳狀欄位', a.comb) + '</div>') +
        prow('最大字數', '<input id="prop-fmaxlen" type="number" min="0" value="' + (a.maxLength || 0) + '">') : '');
  const appearanceRows =
    (hasColor ? prow('顏色', '<input id="prop-color" type="color" value="' + (a.color || '#d32f2f') + '">') : '') +
    (hasOpacity ? prow('不透明度', two(
        '<input id="prop-opacity" type="range" min="10" max="100" value="' + Math.round((a.opacity == null ? 1 : a.opacity) * 100) + '">',
        '<input id="prop-opacity-num" type="number" min="10" max="100" value="' + Math.round((a.opacity == null ? 1 : a.opacity) * 100) + '" title="不透明度 %">')) +
      prow('混色模式', '<select id="prop-blend">' +
        (window.V9Core ? window.V9Core.BLEND_MODES : [['Normal','正常']]).map(([v,t]) => '<option value="' + v + '"' + ((a.blendMode || 'Normal') === v ? ' selected' : '') + '>' + t + '（' + v + '）</option>').join('') + '</select>') : '');
  const lineRows =
    (hasLw ? prow(isText ? '邊框線寬' : '線寬', two(
        '<input id="prop-lw-range" type="range" min="0.5" max="40" step="0.5" value="' + (a.lineWidth || 2) + '">',
        '<input id="prop-lw" type="number" min="0.5" max="60" step="0.5" value="' + (a.lineWidth || 2) + '" title="線寬數值（可自訂）">')) : '') +
    (['rect','ellipse','polygon','polyline','cloud','line','arrow','freehand'].includes(a.type)
      ? prow('線型', chk('prop-dashed', '虛線', a.dashed)) : '') +
    (['rect', 'ellipse', 'polygon', 'cloud', 'arrow'].includes(a.type)
      ? prow('填滿', '<div class="props-two props-fill">' + chk('prop-fill-on', '填滿', a.fill) +
          '<input id="prop-fill-color" type="color" value="' + (a.fill || '#ffee58') + '" title="填滿色"></div>') +
        prow('填滿透明', two(
          '<input id="prop-fill-opacity" type="range" min="0" max="100" value="' + Math.round((a.fillOpacity == null ? 0.5 : a.fillOpacity) * 100) + '">',
          '<input id="prop-fill-opacity-num" type="number" min="0" max="100" value="' + Math.round((a.fillOpacity == null ? 0.5 : a.fillOpacity) * 100) + '" title="填滿不透明度 %（可自訂）">'))
      : '');
  const arrowRows =
    (['arrow', 'callout'].includes(a.type)
      ? prow(a.type === 'arrow' ? '終點箭頭' : '箭頭樣式',
          '<select id="prop-arrow-style" title="箭頭樣式（隨選即時生效）">' +
          window.CalloutCore.ARROW_STYLES
            .map(st => '<option value="' + st.value + '"' +
              (window.CalloutCore.normalizeArrowStyle(a.arrowStyle,
                a.type === 'callout' ? 'solid' : 'open') === st.value
                ? ' selected' : '') + '>' + st.label + '</option>').join('') +
          '</select>') +
        prow('箭頭大小', two(
          '<input id="prop-arrow-size" type="range" min="0.4" max="3" step="0.1" value="' + window.CalloutCore.clampArrowSize(a.arrowSize) + '" title="箭頭大小（隨選即時生效）">',
          '<input id="prop-arrow-size-num" type="number" min="0.4" max="3" step="0.1" value="' + window.CalloutCore.clampArrowSize(a.arrowSize) + '" title="箭頭大小倍率">')) +
        (a.type === 'callout'
          ? prow('引線線型', '<select id="prop-leader-style" title="引線線型（隨選即時生效）">' +
              window.CalloutCore.LEADER_STYLES
                .map(st => '<option value="' + st.value + '"' +
                  (window.CalloutCore.normalizeLeaderStyle(a.leaderStyle) === st.value
                    ? ' selected' : '') + '>' + st.label + '</option>').join('') +
              '</select>') +
            prow('引線形狀', '<select id="prop-leader-shape" title="直線或折線（隨選即時生效）">' +
              window.CalloutCore.LEADER_SHAPES.map(st => '<option value="' + st.value + '"' +
                (window.CalloutCore.normalizeLeaderShape(a.leaderShape) === st.value ? ' selected' : '') +
                '>' + st.label + '</option>').join('') + '</select>')
          : '')
      : '') +
    (a.type === 'callout'
      ? prow('標註樣式', '<select id="prop-callout-style">' +
          window.CalloutCore.STYLES.map(st => '<option value="' + st.name + '"' +
            ((a.styleName || '紅色') === st.name ? ' selected' : '') + '>' + st.name + '</option>').join('') +
          '</select>')
      : '');
  const textRows = !isText && !hasSize ? '' :
    (isText ? prow('字型', '<select id="prop-font">' +
        [['"Microsoft JhengHei","Noto Sans TC",sans-serif', '微軟正黑體'],
         ['"DFKai-SB","BiauKai",serif', '標楷體'],
         ['"PMingLiU","MingLiU",serif', '新細明體'],
         ['sans-serif', '無襯線'], ['serif', '襯線'], ['monospace', '等寬']]
          .map(([v, t]) => '<option value="' + escapeAttr(v) + '"' +
            ((a.fontFamily || '') === v ? ' selected' : '') + '>' + t + '</option>').join('') +
        '</select>') +
      (['callout','note','placeholder'].includes(a.type)
        ? prow('文字色', '<input id="prop-textcolor" type="color" value="' +
            (/^#[0-9a-f]{6}$/i.test(a.textColor || (a.richText && a.richText.color) || '') ? (a.textColor || a.richText.color) : '#333333') + '">') : '')
      : '') +
    (hasSize ? prow('字級 / 行距', two(
        '<input id="prop-size" type="number" min="6" max="96" value="' + (a.size || a.fontSize || 14) + '" title="字級">',
        '<input id="prop-ls" type="number" step="0.1" min="1" max="3" value="' + (a.lineSpacing || a.lineHeight || 1.35) + '" title="行距">')) +
      prow('樣式', '<div class="props-checks">' + chk('prop-bold', '粗體', a.bold) +
        (isText ? chk('prop-italic', '斜體', a.italic) + chk('prop-underline', '底線', a.underline) : '') +
        '</div>') +
      prow('對齊', '<select id="prop-align">' +
        ['left', 'center', 'right'].map(v => '<option value="' + v + '"' + (a.align === v ? ' selected' : '') + '>' + ({ left: '靠左', center: '置中', right: '靠右' })[v] + '</option>').join('') +
      '</select>') : '') +
    (isText ? prow('背景', '<div class="props-two props-bgrow">' +
        '<input id="prop-bg" type="color" value="' + (/^#[0-9a-f]{6}$/i.test(a.bg || '') ? a.bg : '#fff59d') + '">' +
        '<button id="prop-bg-clear" title="透明背景（無背景色）">' +
        (a.bg === 'transparent' ? '目前：透明' : '透明背景') + '</button></div>') +
      prow('邊框', '<div class="props-two props-fill">' + chk('prop-border-on', '邊框',
          (/^[#][0-9a-f]{6}$/i.test(a.borderColor || '') ||
            (['callout','note','stamp','placeholder'].includes(a.type) && a.borderColor !== 'none'))) +
        '<input id="prop-border-color" type="color" value="' +
          (/^#[0-9a-f]{6}$/i.test(a.borderColor || '') ? a.borderColor
            : a.type === 'note' ? '#d9b310'
            : /^#[0-9a-f]{6}$/i.test(a.color || '') ? a.color : '#333333') + '" title="邊框色"></div>')
      : '');
  const imageRows = !['image','signature','imageedit'].includes(a.type) &&
      !(a.type === 'stamp' && a.dataUrl) ? '' :
    (a.dataUrl ? prow('預覽', '<span class="props-preview"><img alt="" src="' + a.dataUrl + '">' +
        '<span class="hint">' + Math.round(bb0.w) + ' × ' + Math.round(bb0.h) + ' pt</span></span>') : '') +
    prow('旋轉', two(
      '<input id="prop-rotation" type="number" step="5" value="' + (a.rotation || 0) + '" title="旋轉角度">',
      '<button id="prop-flip" title="水平翻轉">水平翻轉</button>'));
  const S = (title, rows) => rows ? sec(title) + rows : '';
  let sections;
  if (cat === '文字區塊')
    sections = S('內容', contentRows + textRows) + S('外觀', appearanceRows + lineRows);
  else if (cat === '形狀／線條／箭頭')
    sections = S('線條', lineRows) + S('箭頭', arrowRows) +
      S('內容', contentRows) + S('外觀', appearanceRows);
  else if (cat === '圖片')
    sections = S('圖片', imageRows + appearanceRows) + S('內容', contentRows + textRows);
  else if (cat === '便籤／標註')
    sections = S('內容', contentRows + textRows) +
      S(a.type === 'callout' ? '引線（標註）' : '引線', arrowRows) +
      S('外觀', appearanceRows + lineRows);
  else if (cat === '表單欄位')
    sections = S('欄位', fieldRows + textRows);
  else if (cat === '螢光／底線')
    sections = S('標記', appearanceRows + lineRows);
  else
    sections = S('內容', contentRows + fieldRows + textRows + imageRows) +
      S('外觀', appearanceRows + lineRows + arrowRows);
  body.innerHTML = sections + S('位置與尺寸', geoRows) +
    '<div class="props-foot"><span class="hint">隨選即時生效，不用按套用</span>' +
    '<button id="prop-delete">刪除</button></div>';
  if ($('#prop-callout-style')) {
    $('#prop-callout-style').addEventListener('change', e => {
      const st = window.CalloutCore.styleByName(e.target.value);
      pushHistory();
      a.styleName = st.name; a.color = st.color; a.fill = st.fill;
      a.cloud = st.cloud; a.dashed = st.dashed; a.shape = st.shape; a.borderStyle = st.borderStyle; a.lineWidthMul = st.lineWidthMul; a.textColor = st.textColor;
      drawOverlay(); updateProps();
      status('標註樣式已套用：' + st.name);
    });
  }
  let propHistoryPushed = false;
  const applyPropsNow = (e) => {
    if (!propHistoryPushed) { pushHistory(); propHistoryPushed = true; }
    if (e && e.target && e.target.id === 'prop-bg') a._bgTouched = true;
    if ($('#prop-text')) a.text = $('#prop-text').value;
    if ($('#prop-url')) a.url = $('#prop-url').value.trim();
    if ($('#prop-color')) a.color = $('#prop-color').value;
    if ($('#prop-opacity')) a.opacity = Math.max(10, Math.min(100,
      parseInt((e && e.target && e.target.id === 'prop-opacity-num'
        ? $('#prop-opacity-num') : $('#prop-opacity')).value, 10) || 100)) / 100;
    if ($('#prop-lw')) a.lineWidth = Math.max(0.5, Math.min(60, parseFloat(
      (e && e.target && e.target.id === 'prop-lw-range'
        ? $('#prop-lw-range') : $('#prop-lw')).value) || 2));
    if ($('#prop-border-on')) a.borderColor = $('#prop-border-on').checked ? $('#prop-border-color').value : 'none';
    if ($('#prop-italic')) a.italic = $('#prop-italic').checked;
    if ($('#prop-underline')) a.underline = $('#prop-underline').checked;
    if ($('#prop-fill-on')) {
      a.fill = $('#prop-fill-on').checked ? $('#prop-fill-color').value : null;
      a.fillOpacity = Math.max(0, Math.min(100,
        parseInt((e && e.target && e.target.id === 'prop-fill-opacity'
          ? $('#prop-fill-opacity') : $('#prop-fill-opacity-num')).value, 10) || 0)) / 100;
    }
    if ($('#prop-arrow-style')) { a.arrowStyle = $('#prop-arrow-style').value;
      calloutArrowStyle = a.arrowStyle; }
    if ($('#prop-arrow-size-num')) {
      const src = (e && e.target && e.target.id === 'prop-arrow-size')
        ? $('#prop-arrow-size') : $('#prop-arrow-size-num');
      a.arrowSize = window.CalloutCore.clampArrowSize(src.value);
      calloutArrowSize = a.arrowSize;
      $('#prop-arrow-size').value = a.arrowSize;
      $('#prop-arrow-size-num').value = a.arrowSize;
    }
    if ($('#prop-leader-style')) { a.leaderStyle = $('#prop-leader-style').value;
      calloutLeaderStyle = a.leaderStyle; }
    if ($('#prop-leader-shape')) { a.leaderShape = $('#prop-leader-shape').value;
      calloutLeaderShape = a.leaderShape; }
    if ($('#prop-dashed')) a.dashed = $('#prop-dashed').checked;
    if ($('#prop-font')) a.fontFamily = $('#prop-font').value;
    if (e && e.target && e.target.id === 'prop-textcolor') a.textColor = e.target.value;
    if (e && e.target && e.target.id === 'prop-rotation')
      a.rotation = ((parseFloat(e.target.value) || 0) % 360 + 360) % 360;
    if (e && e.target && e.target.id === 'prop-targetpage') {
      a.targetPage = Math.max(0, Math.min(pages.length - 1,
        (parseInt(e.target.value, 10) || 1) - 1));
      a.url = ''; if ($('#prop-url')) $('#prop-url').value = '';
    }
    if ($('#prop-measure-closed')) a.closed = $('#prop-measure-closed').checked;
    if (a.type === 'barcode' && $('#prop-bc-format')) {
      a.showText = $('#prop-bc-show').checked;
      try {
        const enc = window.BarcodeCore.encode($('#prop-bc-format').value, a.text || '');
        a.format = $('#prop-bc-format').value;
        a.modules = enc.kind === 'linear' ? enc.modules : undefined;
      } catch (err) { status('條碼內容不合法：' + err.message); }
    }
    if (e && e.target && /^prop-geo-/.test(e.target.id)) {
      // #92 位置/尺寸數值：以 bbox 為準平移/縮放點位與框
      const bb = a.type === 'callout' ? { x: a.x, y: a.y, w: a.w, h: a.h } : annBBox(a);
      const nx = parseFloat($('#prop-geo-x').value), ny = parseFloat($('#prop-geo-y').value);
      const nw = Math.max(1, parseFloat(($('#prop-geo-w') || {}).value) || bb.w);
      const nh = Math.max(1, parseFloat(($('#prop-geo-h') || {}).value) || bb.h);
      const sx = bb.w ? nw / bb.w : 1, sy = bb.h ? nh / bb.h : 1;
      const mapX = v => (isFinite(nx) ? nx : bb.x) + (v - bb.x) * sx;
      const mapY = v => (isFinite(ny) ? ny : bb.y) + (v - bb.y) * sy;
      if (a.points) a.points = a.points.map(q => [mapX(q[0]), mapY(q[1])]);
      if (a.rects) a.rects = a.rects.map(r => ({ x: mapX(r.x), y: mapY(r.y),
        w: r.w * sx, h: r.h * sy }));
      if (a.x != null && !(a.points && !['callout','cloud'].includes(a.type))) a.x = mapX(a.x);
      if (a.type === 'text' || a.type === 'typewriter') {
        if (isFinite(ny)) a.yTop = ny + bb.h * sy;
        if (a.w) a.w = nw;
      } else {
        if (a.y != null && !(a.points && !['callout','cloud'].includes(a.type))) a.y = mapY(a.y);
        if (a.w != null) a.w = a.w * sx;
        if (a.h != null) a.h = a.h * sy;
      }
      if (a.eraseRect) a.eraseRect = { x: mapX(a.eraseRect.x), y: mapY(a.eraseRect.y),
        w: a.eraseRect.w * sx, h: a.eraseRect.h * sy };
    }
    if ($('#prop-blend')) a.blendMode = $('#prop-blend').value;
    if ($('#prop-size')) { a.size = parseFloat($('#prop-size').value) || 14;
      if (isField) a.fontSize = a.size; }
    if ($('#prop-bold')) a.bold = $('#prop-bold').checked;
    if ($('#prop-align')) a.align = $('#prop-align').value;
    if ($('#prop-ls')) { // lineSpacing 與 lineHeight 同步（textblock 用後者，舊版只寫前者=行距空包）
      a.lineSpacing = parseFloat($('#prop-ls').value) || 1.35;
      a.lineHeight = a.lineSpacing;
    }
    if (a.type === 'note') { a.richText = Object.assign({}, a.richText,
      { bold: !!a.bold, italic: !!a.italic, size: a.size || 12,
        color: a.textColor || (a.richText && a.richText.color) || '#333333' }); }
    if (a._bgTouched && $('#prop-bg')) { a.bg = $('#prop-bg').value;
      if (a.type === 'callout') a.fill = a.bg;
      if (['rect','ellipse','polygon','cloud','arrow'].includes(a.type)) {
        a.fill = a.bg; if ($('#prop-fill-on')) $('#prop-fill-on').checked = true;
        if ($('#prop-fill-color')) $('#prop-fill-color').value = a.bg;
      } }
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
  };
  if ($('#prop-bg')) $('#prop-bg').addEventListener('input', () => { a._bgTouched = true; });
  body.querySelectorAll('input,select,textarea').forEach(el => {
    el.addEventListener('input', applyPropsNow);
    el.addEventListener('change', applyPropsNow);
  });
  const syncPair = (rangeId, numId) => {
    const r = $(rangeId), n = $(numId);
    if (!r || !n) return;
    r.addEventListener('input', () => { n.value = r.value; });
    n.addEventListener('input', () => { r.value = n.value; });
  };
  syncPair('#prop-opacity', '#prop-opacity-num');
  syncPair('#prop-lw-range', '#prop-lw');
  syncPair('#prop-fill-opacity', '#prop-fill-opacity-num');
  if ($('#prop-bg')) $('#prop-bg').addEventListener('input', () => { a._bgTouched = true; });
  if ($('#prop-bg-clear')) $('#prop-bg-clear').addEventListener('click', () => { pushHistory(); a.bg = 'transparent'; if (a.type === 'callout') a.fill = null; a._bgTouched = false; drawOverlay(); if (viewMode !== 'single') renderSecondPage(); updateProps(); });
  if ($('#prop-flip')) $('#prop-flip').addEventListener('click', () => {
    pushHistory();
    const b = annBBox(a), cx = b.x + b.w / 2;
    if (a.points) a.points = a.points.map(p => [2 * cx - p[0], p[1]]);
    else if (a.rects) a.rects = a.rects.map(r => ({ ...r, x: 2 * cx - r.x - r.w }));
    else a.flipH = !a.flipH;
    drawOverlay(); if (viewMode !== 'single') renderSecondPage();
    status('已水平翻轉');
  });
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
/* 第 4 參數可為 onShow 函數（視窗顯示後綁事件，#156）或 opts 物件
   { wide, resizable:{storageKey,minW,minH,defaultW,defaultH}, onShow }（#159）。 */
function showModal(title, bodyHTML, okText, optsOrOnShow) {
  const opts = typeof optsOrOnShow === 'function' ? { onShow: optsOrOnShow } : optsOrOnShow;
  if (!modalOpen) {
    modalOpen = true;
    const p = showModalNow(title, bodyHTML, okText, opts);
    modalQueue = p.then(() => { modalOpen = false; }, () => { modalOpen = false; });
    return p;
  }
  const run = () => { modalOpen = true; return showModalNow(title, bodyHTML, okText, opts); };
  const p = modalQueue.then(run, run);
  modalQueue = p.then(() => { modalOpen = false; }, () => { modalOpen = false; });
  return p;
}
function showModalNow(title, bodyHTML, okText, opts) {
  return new Promise(resolve => {
    const modal = $('#modal');
    let cleanupResize = null;
    if (opts && opts.wide) modal.classList.add('modal-wide');
    if (opts && opts.resizable)
      cleanupResize = setupModalResize(modal, opts.resizable);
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
      if (cleanupResize) cleanupResize();
      if (opts && opts.wide) modal.classList.remove('modal-wide');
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
    if (opts && opts.onShow) opts.onShow();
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
function addAnn(ann, pageIdx, opts) {
  if (!opts || !opts.noHistory) pushHistory(); // #55 整批執行只 push 一次
  ann.id = uid++;
  if (ann.author == null && (store.prefs.annotAuthor || store.prefs.author)) ann.author = store.prefs.annotAuthor || store.prefs.author;
  const pg = pageIdx == null ? curPage() : pages[pageIdx];
  pg.anns.push(ann);
  selectedId = ann.id;
  drawOverlay(); buildAnnotList(); updateProps();
  scheduleThumbRefresh(pageIdx == null ? current : pageIdx);
  if (ann.type === 'formfield') buildFormPanel();
  if (pageIdx != null && pageIdx !== current) renderSecondPage();
  return ann;
}
/* 貼上/放置圖片後現地選取：切到選取工具並立刻顯示八個調整大小控制點
   （共用 ux.js 的控制點機制）。不切工具時控制點不顯示，使用者會以為
   貼上的圖片無法調整大小（截圖 d93a72b4）。 */
function selectPlacedImage(ann) {
  if (!ann) return ann;
  selectedId = ann.id;
  multiSel.clear(); multiSel.add(ann.id);
  setTool('select');
  drawOverlay(); updateProps();
  if (window.UxLayer && window.UxLayer.drawHandles) window.UxLayer.drawHandles();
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
  if (sel.startsWith('custom:')) {
    const cs = (store.stamps || [])[parseInt(sel.slice(7), 10)];
    if (cs) {
      if (cs.dataUrl) return { dataUrl: cs.dataUrl, w: 150, h: 56 };
      return { text: fillPlaceholders(cs.text), size: cs.size || 16,
        color: '#c62828', shape: 'rect', borderStyle: 'double', w: 150, h: 56 };
    }
  }
  const st = window.StampCore ? window.StampCore.byId(sel) : null;
  if (st) {
    let text = fillPlaceholders(st.text);
    if (st.id === '__dyn__' && !(store.prefs && store.prefs.author))
      text = '已審閱\n' + fillPlaceholders('{日期}');
    return { text, size: st.size, color: st.color, shape: st.shape,
      borderStyle: st.border, w: st.w, h: st.h, stampId: st.id };
  }
  return { text: sel, size: 20, color: '#c62828', shape: 'rect',
    borderStyle: 'double', w: 150, h: 56 };
}
function stampAnnFields(st, px, py, opacity) {
  const w = st.w || 150, h = st.h || 56;
  return { type: 'stamp', text: st.text || '', dataUrl: st.dataUrl,
    x: px - w / 2, y: py - h / 2, w, h, size: st.size || 18,
    color: st.color || '#c62828', borderColor: st.color || '#c62828',
    shape: st.shape || 'rect', borderStyle: st.borderStyle || 'double',
    stampId: st.stampId || '', opacity };
}
function fillPlaceholders(text) {
  const d = new Date();
  return String(text || '')
    .replace(/\{日期\}/g, window.V8Core.formatStampDate((store.prefs && store.prefs.stampDateFormat) || 'YYYY-MM-DD', d))
    .replace(/\{單位\}/g, (store.prefs && store.prefs.organization) || '')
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
/* 跨頁選取（連續/雙頁連續拖曳跨頁）：文字依閱讀順序串接，
   page/rects 保留第一頁（舊消費者相容），pageRects 逐頁高亮/標記用。 */
async function selectionAcrossPages(startIdx, anchor, endIdx, endCaret) {
  if (!anchor || !endCaret || !pages[startIdx] || !pages[endIdx]) return null;
  if (startIdx === endIdx) {
    const lines = await getTextLines(pages[startIdx]).catch(() => []);
    return selectionFromCarets(lines, anchor, endCaret, startIdx);
  }
  const lo = Math.min(startIdx, endIdx), hi = Math.max(startIdx, endIdx);
  const loCaret = startIdx === lo ? anchor : endCaret;
  const hiCaret = startIdx === lo ? endCaret : anchor;
  const segs = [];
  for (let pi = lo; pi <= hi; pi++) {
    const pg = pages[pi];
    if (!pg || pg.blank || pg.imageDataUrl) continue;
    const lines = await getTextLines(pg).catch(() => []);
    if (!lines.length) continue;
    const last = lines[lines.length - 1];
    const from = pi === lo ? loCaret : { line: 0, char: 0 };
    const to = pi === hi ? hiCaret : { line: last.index, char: last.chars.length };
    const seg = selectionFromCarets(lines, from, to, pi);
    if (seg) segs.push(seg);
  }
  if (!segs.length) return null;
  if (segs.length === 1) return segs[0];
  return {
    text: segs.map(s => s.text).join('\n'),
    rects: segs[0].rects, page: segs[0].page,
    endPage: segs[segs.length - 1].page,
    pages: segs.map(s => s.page),
    pageRects: segs.map(s => ({ page: s.page, rects: s.rects, text: s.text })),
    start: segs[0].start, end: segs[segs.length - 1].end
  };
}
function drawContinuousSelection(sel) {
  document.querySelectorAll('.sel-box-continuous').forEach(el => el.remove());
  if (!sel || !sel.rects) return;
  const segs = sel.pageRects && sel.pageRects.length
    ? sel.pageRects : [{ page: sel.page, rects: sel.rects }];
  segs.forEach(seg => {
    const holders = document.querySelectorAll(
      '#scroll-view .scroll-page[data-idx="' + seg.page + '"], ' +
      '.split-cont-page[data-idx="' + seg.page + '"], ' +
      '#page-holder2[data-idx="' + seg.page + '"]');
    holders.forEach(holder => {
      const inScroll = !!holder.closest('#scroll-view');
      const sv = inScroll && window.ScrollView ? window.ScrollView.getScale() : scale;
      seg.rects.forEach(r => {
        const c1 = pdfToViewAlt(r.x, r.y + r.h, pages[seg.page], sv);
        const c2 = pdfToViewAlt(r.x + r.w, r.y, pages[seg.page], sv);
        const div = document.createElement('div');
        div.className = 'sel-box sel-box-continuous';
        div.style.left = Math.min(c1[0], c2[0]) + 'px';
        div.style.top = Math.min(c1[1], c2[1]) + 'px';
        div.style.width = Math.abs(c2[0] - c1[0]) + 'px';
        div.style.height = Math.max(4, Math.abs(c2[1] - c1[1])) + 'px';
        holder.appendChild(div);
      });
    });
  });
}
function setTextSelection(sel, silent) {
  selection = sel;
  if (sel) {
    // 主頁高亮只畫目前頁那一段（跨頁/他頁選取由 drawContinuousSelection 畫）
    const seg = sel.pageRects && sel.pageRects.length
      ? sel.pageRects.find(s => s.page === current)
      : (sel.page === current ? sel : null);
    if (seg) highlightRects(seg.rects, 'sel-box');
    else { lastHighlight = null; $('#search-layer').innerHTML = ''; }
    drawContinuousSelection(sel); // #108 連續/分割連續也要看得到選取
    if (!silent) status('已選取 ' + sel.text.length + ' 字' +
      (sel.pages && sel.pages.length > 1 ? '（跨 ' + sel.pages.length + ' 頁）' : '') +
      '，Ctrl+C 複製，右鍵可加入書籤/標記');
  } else {
    lastHighlight = null;
    $('#search-layer').innerHTML = '';
    drawContinuousSelection(null);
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
    window.dispatchEvent(new CustomEvent('text-selection-finished',
      { detail: { text: selection.text, page: selection.page } }));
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

async function editTextAt(px, py, pageIdx, ctx) {
  // #71：所有模式原地 inline 編輯，移除「編輯原文（整行）」跳窗
  const idx = pageIdx == null ? current : pageIdx;
  return inlineEditAt(idx, px, py, ctx);
}

function measureLabel(kind, points) {
  const dec = store.prefs && store.prefs.measureDecimals != null ? store.prefs.measureDecimals : 1;
  if (measureScale) { // 已校正比例尺：以校正單位為準
    const unit = measureScale.unit;
    if (kind === 'measureArea')
      return '面積 ' + Core2.measureArea(points, measureScale.unitPerPt).toFixed(dec) + ' ' + unit + '²';
    return (kind === 'measurePerim' ? '周長 ' : '距離 ') +
      Core2.measureDistance(points, measureScale.unitPerPt).toFixed(dec) + ' ' + unit;
  }
  const unit = (store.prefs && (store.prefs.measureUnit || store.prefs.units)) || 'pt'; // #64 units 與 measureUnit 同步
  const conv = window.V8Core.measureConvert;
  if (kind === 'measureArea')
    return '面積 ' + conv(Core2.measureArea(points, 1), unit, dec, true) + ' ' + unit + '²';
  return (kind === 'measurePerim' ? '周長 ' : '距離 ') +
    conv(Core2.measureDistance(points, 1), unit, dec, false) + ' ' + unit;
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
        try { ov.setPointerCapture(e.pointerId); } catch (err) { /* 合成事件無 active pointer */ } return;
      }
      if (gvy < 16) { guides.v.push(gpx); guideDrag = { axis: 'v', idx: guides.v.length - 1 }; drawOverlay(); status('已加垂直參考線，拖曳移動、拖出頁面刪除'); try { ov.setPointerCapture(e.pointerId); } catch (err) { /* 合成事件無 active pointer */ } return; }
      if (gvx < 16) { guides.h.push(gpy); guideDrag = { axis: 'h', idx: guides.h.length - 1 }; drawOverlay(); status('已加水平參考線，拖曳移動、拖出頁面刪除'); try { ov.setPointerCapture(e.pointerId); } catch (err) { /* 合成事件無 active pointer */ } return; }
    }
    if (e.button !== 0) return; // 右鍵交給右鍵選單，不清選取
    if (!pages.length) return;
    try { ov.setPointerCapture(e.pointerId); } catch (err) { /* 合成事件無 active pointer */ }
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
      const placedType = pendingPlace.type;
      const fitP = clampPlacedInPage(pendingPlace.w, pendingPlace.h, pageDimsOf(current), px, py);
      const ann = addAnn({ type: pendingPlace.type, dataUrl: pendingPlace.dataUrl, ...fitP });
      pendingPlace = null;
      selectPlacedImage(ann);
      status((placedType === 'signature' ? '簽名已放上' : '圖片已放上') +
        '：拖曳移動，拉四角/四邊控制點調整大小（Shift+角點等比例）');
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
        // #60 引線目標點可拖：點在 callout 箭頭端附近時拖引線
        const leaderAnn = curPage().anns.find(a => a.type === 'callout' && a.points && a.points[0] &&
          Math.hypot(a.points[0][0] - px, a.points[0][1] - py) < 12 / Math.max(scale, 0.5));
        if (leaderAnn) {
          selectedId = leaderAnn.id; pushHistory();
          drag = { kind: 'callout-leader', ann: leaderAnn, moved: false };
        } else if (hit) { pushHistory(); drag = { kind: 'move', ann: hit, last: [px, py], moved: false }; }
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
        // textedit.js overlay 原地編輯接手；此處再開會重複編輯器
        if (!window.TextEdit) await editTextAt(px, py, current, { clientX: e.clientX, clientY: e.clientY });
        break;
      case 'text': case 'typewriter':
        // 與連續/雙頁/分割一致：點下直接原地打字，不跳窗（舊拖曳定寬路徑實機不開編輯器）
        inlineNewText(current, px, py, { clientX: e.clientX, clientY: e.clientY });
        break;
      case 'note': {
        const ann = addAnn({ type: 'note', text: '', x: px, y: py - 100, w: 175, h: 100,
          size: 12, color: '#d9b310', bg: '#fff59d',
          richText: { bold: false, italic: false, color: '#333333', size: 12 } });
        selectedId = ann.id; drawOverlay();
        if (!store.prefs || store.prefs.notePopup !== false)
          inlineEditAnn(current, ann, { clientX: e.clientX, clientY: e.clientY });
        else status('便利貼已新增（偏好設定為不自動開啟內容，雙擊或右鍵編輯）');
        break;
      }
      case 'callout': {
        const hit = hitCalloutBox(current, px, py);
        if (hit) { // #91 點既有標註原地編輯，不新增疊框
          selectedId = hit.id; multiSel.clear(); drawOverlay(); updateProps();
          inlineEditAnn(current, hit, { clientX: e.clientX, clientY: e.clientY });
          break;
        }
        drag = { kind: 'callout-target', target: [px, py] };
        status('標註（' + calloutStyleName + '）：先點了目標位置，現在拖曳畫出文字框');
        break;
      }
      case 'stamp': {
        const st = stampText();
        addAnn(stampAnnFields(st, px, py, o.opacity));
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
    if (drag.kind === 'callout-leader') {
      drag.ann.points[0] = [px, py]; drag.moved = true; drawOverlay();
    } else if (drag.kind === 'move') {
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
      const cst = window.CalloutCore.styleByName(calloutStyleName);
      draftAnn = { type: 'callout', points: [drag.target], ...r, text: '標註文字',
        color: cst.color, fill: cst.fill, cloud: cst.cloud, dashed: cst.dashed,
        styleName: cst.name, lineWidth: o.lineWidth, size: 12,
        arrowStyle: calloutArrowStyle, arrowSize: calloutArrowSize,
        leaderStyle: calloutLeaderStyle, leaderShape: calloutLeaderShape };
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
    if (d.kind === 'move' || d.kind === 'callout-leader') {
      if (!d.moved && d.ownsHistory !== false) undoStack.pop();
      else if (d.kind === 'move') snapToGuides(d.ann);
      drawOverlay();
      return;
    }
    const ann = draftAnn; draftAnn = null;
    if (!ann) { drawOverlay(); return; }
    if (d.kind === 'callout-target') {
      if (ann.w < 30 || ann.h < 20) { drawOverlay(); status('註解框太小，請拖大一點'); return; }
      ann.size = 12;
      const created = addAnn(ann);
      drawOverlay();
      inlineEditAnn(current, created, {}); // 原地改標註文字，不跳窗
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
      drawOverlay();
      await inlineCoverAt(current, { x: ann.x, y: ann.y, w: ann.w, h: ann.h });
      return;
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
/* 程式內複製的圖片（快照/已調整大小的圖片）記住原始 PDF 尺寸（pt）：
   剪貼簿只剩像素、DPI 會遺失，貼回時若只用像素換算，
   快照（2 倍解析度）會變小、調整過的圖會變回原始大小（wang 實機）。
   貼上時像素尺寸吻合就用記住的 pt 尺寸，維持原大小。 */
let lastInternalImageCopy = null;
async function finishSnapshot(out, label, ptW, ptH) {
  // 快照完直接複製到剪貼簿，不跳儲存對話框（wang 2026-12-25）
  lastInternalImageCopy = { pxW: out.width, pxH: out.height,
    ptW: ptW || out.width / 2, ptH: ptH || out.height / 2 };
  const dataUrl = out.toDataURL('image/png');
  try {
    await window.api.clipboardImage(dataUrl);
    status(label + '快照已複製到剪貼簿，可直接貼上（Ctrl+V）');
  } catch (e) {
    // 剪貼簿寫入失敗不要靜默沒作用：改存 PNG 檔讓使用者至少拿到圖片
    try {
      const saved = await window.api.saveFile(dataUrlToBytes(dataUrl), '快照.png');
      status(saved ? '剪貼簿失敗，已改存圖片：' + saved
        : '快照複製到剪貼簿失敗：' + ((e && e.message) || String(e)));
    } catch (e2) {
      status('快照複製到剪貼簿失敗：' + ((e && e.message) || String(e)));
    }
  }
}
async function compositeAnns(canvas, pageIdx, renderScale) {
  const annCanvas = document.createElement('canvas');
  annCanvas.width = canvas.width; annCanvas.height = canvas.height;
  /* style 尺寸必須等於像素尺寸：drawAnnsToCanvas 會以
     canvas.width/style.width 推算 dpr，再乘上已含 renderScale 的座標。
     舊版 style 除以 renderScale 使 dpr=renderScale，註解與貼上圖片
     被雙重放大，空白頁快照只剩局部、其餘被裁切（wang 實機工作流）。 */
  annCanvas.style.width = canvas.width + 'px';
  annCanvas.style.height = canvas.height + 'px';
  // 圖片型註解先載入完成再合成，剛貼上就快照也不可缺圖
  const imageUrls = (pages[pageIdx] && pages[pageIdx].anns || [])
    .map(a => a && a.dataUrl).filter(Boolean);
  await Promise.all(imageUrls.map(u => loadImage(u).catch(() => null)));
  const keepSel = selectedId; selectedId = null; // 快照不畫選取框
  try { drawAnnsToCanvas(annCanvas, pageIdx, renderScale); }
  finally { selectedId = keepSel; }
  canvas.getContext('2d').drawImage(annCanvas, 0, 0);
  return canvas;
}
async function snapshotRect(rect) {
  try { await snapshotRectInner(rect); }
  catch (e) { status('框選快照失敗：' + ((e && e.message) || String(e))); }
}
async function snapshotRectInner(rect) {
  // 固定 2 倍解析度（與整頁快照一致），不要用目前縮放倍率：
  // 放大檢視時舊版 scale*2 會產出巨大圖片，貼上後看起來被放大裁切
  const renderScale = 2;
  const { canvas } = await renderPageToCanvas(curPage(), renderScale);
  await compositeAnns(canvas, current, renderScale);
  const ratio = renderScale / Math.max(scale, 0.01);
  const c1 = pdfToView(rect.x, rect.y + rect.h), c2 = pdfToView(rect.x + rect.w, rect.y);
  let sx = Math.min(c1[0], c2[0]) * ratio, sy = Math.min(c1[1], c2[1]) * ratio;
  let sw = Math.abs(c2[0] - c1[0]) * ratio, sh = Math.abs(c2[1] - c1[1]) * ratio;
  // 夾限到頁面範圍：框選超出頁面時不要讓 drawImage 拉伸/裁掉內容
  const cx0 = Math.max(0, sx), cy0 = Math.max(0, sy);
  const cx1 = Math.min(canvas.width, sx + sw), cy1 = Math.min(canvas.height, sy + sh);
  if (cx1 - cx0 < 1 || cy1 - cy0 < 1) { status('快照範圍不在頁面內'); return; }
  sx = cx0; sy = cy0; sw = cx1 - cx0; sh = cy1 - cy0;
  const out = document.createElement('canvas');
  out.width = Math.max(1, Math.round(sw)); out.height = Math.max(1, Math.round(sh));
  out.getContext('2d').drawImage(canvas, sx, sy, sw, sh, 0, 0, out.width, out.height);
  await finishSnapshot(out, '框選區域', sw / renderScale, sh / renderScale);
}
async function snapshotWholePage() {
  if (!needDoc()) return;
  try {
    const renderScale = 2; // 整頁固定 2 倍，含註解
    const { canvas } = await renderPageToCanvas(curPage(), renderScale);
    await compositeAnns(canvas, current, renderScale);
    await finishSnapshot(canvas, '整頁（第 ' + (current + 1) + ' 頁）',
      canvas.width / renderScale, canvas.height / renderScale);
  } catch (e) { status('整頁快照失敗：' + ((e && e.message) || String(e))); }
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
  if (viewMode === 'split' && splitContinuous) {
    scrollSplitContTo('main', current);
    $('#page-input').value = current + 1;
    window.dispatchEvent(new CustomEvent('pdf-nav', { detail: { page: current, doc: activeDoc } }));
    updateProps();
    return;
  }
  if (document.querySelector('#scroll-view') && window.ScrollView && window.ScrollView.goPage) {
    window.ScrollView.goPage(current); // 連續模式：捲到該頁，不渲染隱藏的單頁
    window.dispatchEvent(new CustomEvent('pdf-nav', { detail: { page: current, doc: activeDoc } }));
    const th = $$('.thumb')[current];
    if (th) { const box = $('#side-thumbs'); if (box) box.scrollTop = Math.max(0, th.offsetTop - box.clientHeight / 2); }
    $$('.thumb').forEach((t, j) => t.classList.toggle('current', j === current));
    updateProps();
    return;
  }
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
  if (viewMode === 'split' && splitContinuous) {
    fitMode = null;
    const old = scale;
    scale = clampScale(s);
    const boxes = [splitContContainer('main'), splitContContainer('side')];
    const tops = boxes.map(b => b ? b.scrollTop : 0);
    refreshSplitContinuous(true);
    boxes.forEach((b, i) => { if (b) b.scrollTop = tops[i] * (scale / old); });
    $('#zoom-label').textContent = Math.round(scale * 100) + '%';
    return;
  }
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
function fitWidth(opts) {
  if (!pages.length) return;
  if (viewMode === 'split' && splitContinuous) {
    fitMode = 'width';
    const vs0 = pageViewSize(curPage());
    const availW = Math.min($('#viewer').clientWidth || 600,
      ($('#split-scroll').clientWidth || 600));
    scale = clampScale((availW - 44) / vs0.w);
    refreshSplitContinuous(true);
    $('#zoom-label').textContent = Math.round(scale * 100) + '%';
    return;
  }
  if (document.querySelector('#scroll-view') && window.ScrollView) {
    fitMode = 'width'; // 連續模式也要記住，窗格/視窗變化時 ResizeObserver 才會重算（#11）
    const wrap = $('#viewer-wrap');
    const vs = pageViewSize(curPage());
    window.ScrollView.setScale((wrap.clientWidth - 44 - ((window.ScrollView.getColumns ? window.ScrollView.getColumns() : 1) - 1) * 18) / (vs.w * (window.ScrollView.getColumns ? window.ScrollView.getColumns() : 1)));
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
  const keep = opts && opts.preserveScroll
    ? { l: wrap.scrollLeft, t: wrap.scrollTop, s: scale } : null;
  scale = clampScale((avail.w - 44 - (across - 1) * 18) / (vs.w * across));
  renderPage();
  if (keep && keep.s) { // #74 refit 保留捲動位置（依倍率比例）
    wrap.scrollLeft = keep.l * (scale / keep.s);
    wrap.scrollTop = keep.t * (scale / keep.s);
  } else {
    wrap.scrollLeft = 0; wrap.scrollTop = 0;
    if (viewMode === 'split') { $('#viewer').scrollLeft = 0; $('#viewer').scrollTop = 0; }
    requestAnimationFrame(() => { // 捲軸出現造成版面微移後再歸零
      if (fitMode === 'width') { wrap.scrollLeft = 0; wrap.scrollTop = 0; }
    });
  }
}
function secondViewSize() {
  if (viewMode === 'single') return null;
  const idx = viewMode === 'two' ? current + 1 : splitPage;
  return idx >= 0 && idx < pages.length ? pageViewSize(pages[idx]) : null;
}
function fitPage(opts) {
  if (!pages.length) return;
  if (viewMode === 'split' && splitContinuous) {
    fitMode = 'page';
    const vs0 = pageViewSize(curPage());
    const availW = Math.min($('#viewer').clientWidth || 600,
      ($('#split-scroll').clientWidth || 600));
    const availH = Math.min($('#viewer').clientHeight || 600,
      ($('#split-scroll').clientHeight || 600));
    scale = clampScale(Math.min((availW - 44) / vs0.w, (availH - 70) / vs0.h));
    refreshSplitContinuous(true);
    $('#zoom-label').textContent = Math.round(scale * 100) + '%';
    return;
  }
  if (document.querySelector('#scroll-view') && window.ScrollView) {
    fitMode = 'page';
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
  const keep = opts && opts.preserveScroll
    ? { l: wrap.scrollLeft, t: wrap.scrollTop } : null;
  renderPage();
  if (keep) { wrap.scrollLeft = keep.l; wrap.scrollTop = keep.t; }
  else {
    wrap.scrollLeft = 0; wrap.scrollTop = 0;
    if (viewMode === 'split') { $('#viewer').scrollLeft = 0; $('#viewer').scrollTop = 0; }
  }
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
    // 編輯文字中版面微變（捲軸/屬性窗格）觸發 refit 不得把編輯器 commit 關掉；
    // 延後到編輯完成再 refit（wang：文字框點了編輯器立刻消失）
    if (window.TextEdit && window.TextEdit.editor) { refitIfFitMode(); return; }
    if (fitMode === 'width') fitWidth({ preserveScroll: true });
    else fitPage({ preserveScroll: true });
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
      '<button id="split-cont-btn" title="兩區各自連續捲動">連續瀏覽</button>' +
      '<button id="split-orient-btn" title="切換左右/上下分割">上下分割</button>' +
      '<button id="split-close" title="結束分割檢視">✕ 結束分割</button></div>' +
      '<div id="split-scroll"></div>';
    wrap.appendChild(divider);
    wrap.appendChild(pane);
    const setSplitPage = (i) => {
      if (!pages.length) return;
      splitPage = Math.max(0, Math.min(pages.length - 1, i));
      if (splitContinuous) scrollSplitContTo('side', splitPage);
      else renderSecondPage();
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
    pane.querySelector('#split-cont-btn').addEventListener('click', () => setViewMode('scroll'));
    pane.querySelector('#split-close').addEventListener('click', () => setViewMode('single'));
    /* 分割區滾輪：先捲動本區，到底/頂再滾翻分割區頁（不影響主區） */
    let sAcc = 0, sDir = 0, sAt = 0, sTurnAt = 0;
    pane.querySelector('#split-scroll').addEventListener('wheel', (e) => {
      if (splitContinuous && !(e.ctrlKey || e.metaKey)) return; // 連續：原生捲動逐頁滑過
      if (e.ctrlKey || e.metaKey) { // 分割區 Ctrl+滾輪只縮放，不跳模式
        e.preventDefault();
        const dy0 = e.deltaMode === 1 ? e.deltaY * 33 : e.deltaY;
        setScale(scale * Math.max(0.5, Math.min(2, Math.exp(-dy0 * 0.0011))),
          { clientX: e.clientX, clientY: e.clientY });
        return;
      }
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

/* #107 分割+連續：主區與分割區各一份連續清單，獨立捲動/頁碼，可直接編輯 */
let splitContObserver = null;
function splitContContainer(paneName) {
  return document.getElementById(paneName === 'main' ? 'split-main-cont' : 'split-side-cont');
}
function scrollSplitContTo(paneName, idx) {
  const box = splitContContainer(paneName);
  if (!box) return;
  const holder = box.querySelector('[data-idx="' + idx + '"]');
  if (holder) box.scrollTop = Math.max(0, holder.offsetTop - 12);
  const input = $('#split-page-input');
  if (input && paneName === 'side') input.value = idx + 1;
}
async function renderSplitContPage(holder) {
  const idx = Number(holder.dataset.idx);
  const pg = pages[idx];
  if (!pg || holder.dataset.rendered === String(scale)) return;
  holder.dataset.rendered = String(scale);
  const vs = pageViewSize(pg);
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const cssW = Math.round(vs.w * scale), cssH = Math.round(vs.h * scale);
  const canvas = holder.querySelector('canvas.page');
  const ann = holder.querySelector('canvas.ann');
  canvas.width = cssW * dpr; canvas.height = cssH * dpr;
  canvas.style.width = cssW + 'px'; canvas.style.height = cssH + 'px';
  ann.width = canvas.width; ann.height = canvas.height;
  ann.style.width = canvas.style.width; ann.style.height = canvas.style.height;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
  try {
    if (pg.imageDataUrl) {
      const img = await loadImage(pg.imageDataUrl);
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    } else if (!pg.blank && sources[pg.src]) {
      const page = await sources[pg.src].doc.getPage(pg.srcIndex + 1);
      const vp = page.getViewport({ scale: scale * dpr, rotation: vs.rot });
      await page.render({ canvasContext: ctx, viewport: vp }).promise;
    }
  } catch (e) { holder.dataset.rendered = ''; }
  drawAnnsToCanvas(ann, idx, scale);
}
function buildSplitContPane(paneName, parent) {
  let box = splitContContainer(paneName);
  if (!box) {
    box = document.createElement('div');
    box.id = paneName === 'main' ? 'split-main-cont' : 'split-side-cont';
    box.className = 'split-cont';
    box.dataset.pane = paneName;
    parent.appendChild(box);
    box.addEventListener('scroll', () => {
      if (!splitContinuous) return;
      let idx = 0;
      box.querySelectorAll('.split-cont-page').forEach(h => {
        if (h.offsetTop <= box.scrollTop + 90) idx = Number(h.dataset.idx);
      });
      if (paneName === 'main' && idx !== current) {
        current = idx; $('#page-input').value = idx + 1;
        $$('.thumb').forEach((t, j) => t.classList.toggle('current', j === idx));
      }
      if (paneName === 'side' && idx !== splitPage) {
        splitPage = idx;
        const input = $('#split-page-input'); if (input) input.value = idx + 1;
        const pnum = $('#pnum2');
        if (pnum) pnum.textContent = '分割區：第 ' + (idx + 1) + ' 頁（連續，可直接編輯）';
      }
    });
  }
  const keepTop = box.scrollTop;
  box.innerHTML = '';
  pages.forEach((pg, idx) => {
    const vs = pageViewSize(pg);
    const holder = document.createElement('div');
    holder.className = 'split-cont-page';
    holder.dataset.idx = String(idx);
    holder.dataset.pane = paneName;
    holder.style.width = Math.round(vs.w * scale) + 'px';
    holder.style.height = (Math.round(vs.h * scale) + 26) + 'px';
    holder.innerHTML = '<canvas class="page"></canvas><canvas class="ann"></canvas>' +
      '<div class="split-cont-pnum">第 ' + (idx + 1) + ' / ' + pages.length + ' 頁</div>';
    box.appendChild(holder);
    const ann = holder.querySelector('canvas.ann');
    bindPageOverlay(ann, () => idx, () => holder,
      () => drawAnnsToCanvas(ann, idx, scale, altDraft), () => box);
    holder.addEventListener('click', () => {
      if (paneName === 'main') { current = idx; $('#page-input').value = idx + 1; }
      else { splitPage = idx; const i2 = $('#split-page-input'); if (i2) i2.value = idx + 1; }
    });
    if (splitContObserver) splitContObserver.observe(holder);
    else renderSplitContPage(holder);
  });
  box.scrollTop = keepTop;
  return box;
}
function refreshSplitContinuous(preserve) {
  if (!splitContinuous || viewMode !== 'split') return;
  if (splitContObserver) splitContObserver.disconnect();
  splitContObserver = typeof IntersectionObserver !== 'undefined'
    ? new IntersectionObserver(entries => {
        entries.forEach(en => { if (en.isIntersecting) renderSplitContPage(en.target); });
      }, { rootMargin: '600px 0px' })
    : null;
  $('#page-holder').hidden = true;
  $('#page-holder2').hidden = true;
  const main = buildSplitContPane('main', $('#viewer'));
  const side = buildSplitContPane('side', $('#split-scroll'));
  main.hidden = false; side.hidden = false;
  if (!preserve) {
    scrollSplitContTo('main', current);
    scrollSplitContTo('side', splitPage);
  }
  const btn = $('#split-cont-btn');
  if (btn) btn.classList.toggle('active', splitContinuous);
}
function teardownSplitContinuous() {
  if (splitContObserver) { splitContObserver.disconnect(); splitContObserver = null; }
  ['split-main-cont', 'split-side-cont'].forEach(id => {
    const el = document.getElementById(id); if (el) el.hidden = true;
  });
  const holder = $('#page-holder'); if (holder) holder.hidden = false;
  const btn = $('#split-cont-btn'); if (btn) btn.classList.remove('active');
}
function setSplitContinuous(on) {
  splitContinuous = !!on;
  if (splitContinuous) {
    ensureSplitDom();
    $('#split-scroll').appendChild($('#page-holder2'));
    $('#split-pane').hidden = false;
    $('#split-divider').hidden = false;
    applySplitLayout();
    // 倍率以較窄的一區符合寬度，兩區都不裁切
    const vs = pageViewSize(curPage());
    const availW = Math.min($('#viewer').clientWidth || 600,
      ($('#split-scroll').clientWidth || 600));
    const fit = clampScale((availW - 44) / vs.w);
    if (scale > fit * 1.02) scale = fit;
    refreshSplitContinuous(false);
    status('分割＋連續瀏覽：主區第 ' + (current + 1) + ' 頁、分割區第 ' +
      (splitPage + 1) + ' 頁，兩區各自連續捲動');
  } else {
    teardownSplitContinuous();
    renderPage();
    status('分割檢視（連續關閉）：主區第 ' + (current + 1) +
      ' 頁，分割區第 ' + (splitPage + 1) + ' 頁');
  }
  syncViewModeButtons();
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
function syncViewModeButtons() {
  const map = { '#sb-single': viewMode === 'single',
    '#sb-scroll': viewMode === 'scroll' || (viewMode === 'split' && splitContinuous),
    '#sb-two': viewMode === 'two',
    '#sb-two-scroll': viewMode === 'two-scroll',
    '#sb-split': viewMode === 'split',
    '#btn-singlepage': viewMode === 'single',
    '#btn-scroll': viewMode === 'scroll' || (viewMode === 'split' && splitContinuous),
    '#btn-twopage': viewMode === 'two',
    '#btn-two-scroll': viewMode === 'two-scroll',
    '#btn-split': viewMode === 'split' };
  for (const [sel, on] of Object.entries(map)) {
    const b = $(sel); if (b) b.classList.toggle('active', on);
  }
}
function setViewMode(mode) {
  if (!['single', 'two', 'scroll', 'two-scroll', 'split'].includes(mode)) return;
  if (!pages.length && mode !== 'single') { status('請先開啟 PDF'); return; }
  if (mode === 'scroll' || mode === 'two-scroll') {
    if (viewMode === 'split') { setSplitContinuous(!splitContinuous); return; }
    if (viewMode === mode && document.querySelector('#scroll-view')) {
      syncViewModeButtons(); return;
    }
    if (window.__scrollModeCtl) window.__scrollModeCtl.enter(mode === 'two-scroll' ? 2 : 1);
    else status('連續捲動尚未載入，請稍候再試');
    status(mode === 'two-scroll' ? '雙頁連續瀏覽：兩頁一列連續捲動，可選字與編輯'
      : '單頁連續瀏覽：逐頁連續捲動，可選字與編輯');
    return;
  }
  const prev = viewMode;
  if (mode === 'split' && (prev === 'scroll' || prev === 'two-scroll')) splitContinuous = true; // 連續中按分割=分割+連續
  if (mode !== 'split' && splitContinuous) { splitContinuous = false; teardownSplitContinuous(); }
  viewMode = mode; viewModeGen++;
  if (prev === 'scroll' || prev === 'two-scroll' || document.querySelector('#scroll-view')) {
    // 先把目標模式寫入狀態再離開連續，exit 過程不得把狀態改回 single
    if (window.__scrollModeCtl) window.__scrollModeCtl.exit({ keepState: true });
    else if (window.ScrollView) window.ScrollView.exit({ keepState: true });
  }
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
  if (mode === 'split' && splitContinuous) { setSplitContinuous(true); return; }
  syncViewModeButtons();
  $('#btn-twopage').classList.toggle('active', mode === 'two');
  $('#btn-split').classList.toggle('active', mode === 'split');
  const coverBtn = $('#btn-cover-alone');
  if (coverBtn) coverBtn.classList.toggle('active', coverAlone);
  /* 倍率：切換模式保留目前倍率（wang：雙頁 103% 切連續/單頁被放大 206%），
     只有放不下新模式（雙頁並排/分割半寬）才縮到符合寬度，確保不裁切。 */
  resetZoomPadding();
  wrap.scrollLeft = 0; wrap.scrollTop = 0;
  const viewerEl = $('#viewer'); viewerEl.scrollLeft = 0; viewerEl.scrollTop = 0;
  const ss = $('#split-scroll'); if (ss) { ss.scrollLeft = 0; ss.scrollTop = 0; }
  if (pages.length) {
    const vs = pageViewSize(curPage());
    const across = pagesAcross();
    const avail = paneAvail();
    const fitScale = clampScale((avail.w - 44 - (across - 1) * 18) / (vs.w * across));
    if (scale <= fitScale * 1.02) {
      fitMode = Math.abs(scale - fitScale) / fitScale < 0.02 ? 'width' : null;
      renderPage();
    } else fitWidth();
  } else renderPage();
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
const TOOL_LABEL = { select: '選取工具', editannot: '編輯註解工具（點選註解編輯）', hand: '手形（拖曳平移）', zoomtool: '縮放（框選放大，Alt 縮小）', editobjects: '編輯所有內容物件（點頁面物件選取）', editimage: '編輯既有圖片（點頁面圖片開啟圖片編輯器）', textsel: '選取文字（拖曳流動選取，雙擊選詞）', edittext: '編輯文字（點文字區塊原地編輯）',
  typewriter: '打字機', text: '文字框', cover: '覆蓋改字（拖曳框選）', highlight: '螢光筆（拖曳選字標記）', underline: '底線（拖曳選字標記）', strikethrough: '刪除線（拖曳選字標記）', freehand: '手繪',
  rect: '矩形', ellipse: '橢圓', line: '直線', arrow: '箭頭', polygon: '多邊形（逐點點擊，雙擊完成）',
  polyline: '折線（逐點點擊，雙擊完成）', cloud: '雲朵（拖曳框選）', note: '便利貼', callout: '標註（先點目標再拖出文字框）',
  stamp: '蓋章', placeholder: '簽名提示框', attachann: '附件註解', link: '連結（拖曳框選）', redact: '標記遮蔽（拖曳框選）',
  snapshot: '快照（拖曳框選）', loupe: '放大鏡（滑鼠移到頁面上放大）', crop: '裁切（拖曳框選）', measureDist: '測量距離（點兩點，雙擊完成）',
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
  const lb = $('#btn-loupe');
  if (lb) lb.classList.toggle('active', t === 'loupe');
}
function setTool(t) {
  tool = t;
  polyPoints = null; draftAnn = null;
  /* #145 工具互斥：放大鏡是滑鼠工具之一，與快照/手形/繪圖等
     共用同一 tool 狀態。切到任何其他工具即關放大鏡並清圓圈；
     開放大鏡（setTool('loupe')）即解除先前工具與其草稿框。
     舊版 loupeOn 獨立開關，可與快照同時亮、框與圓同時存在。 */
  loupeOn = t === 'loupe';
  const loupeBtn = $('#btn-loupe');
  if (loupeBtn) {
    loupeBtn.classList.toggle('active', loupeOn);
    loupeBtn.setAttribute('aria-pressed', loupeOn ? 'true' : 'false');
  }
  if (!loupeOn) { const lp = $('#loupe'); if (lp) lp.hidden = true; }
  /* 工具狀態唯一：同一工具在多個面板/分割選單有入口時，每個面板
     只高亮第一個入口（分割選單項目不高亮），可見面板永遠只有一個高亮。
     舊 bug：選取工具與編輯註解工具同為 data-tool=select，兩顆同時亮。 */
  const seenPanels = new Set();
  $$('.tool').forEach(b => {
    let on = false;
    if (((b.dataset.tool === t) || (t === 'editimage' && b.dataset.act === 'image')) && !b.classList.contains('split-item')) {
      const panel = b.closest('.panel');
      const key = panel ? panel.dataset.panel : '';
      if (!seenPanels.has(key)) { seenPanels.add(key); on = true; }
    }
    b.classList.toggle('active', on);
    if (b.classList.contains('rb-lg') || b.classList.contains('rb-sm'))
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
  });
  if (t === 'highlight' && $('#opt-color').value === '#d32f2f') $('#opt-color').value = '#ffee58';
  $('#overlay').style.cursor = ({select:'default',editannot:'default',hand:'grab',zoomtool:'zoom-in',loupe:'zoom-in',textsel:'text',highlight:'text',underline:'text',strikethrough:'text',edittext:'text',text:'text',typewriter:'text',editobjects:'default',editimage:'pointer'})[t] || 'crosshair';
  const label = TOOL_LABEL[t] || t;
  const GUIDE = { editimage: '請點頁面上的既有圖片，會開啟圖片編輯器',
    editobjects: '請點頁面上的物件（圖片等）選取後拖曳/縮放/右鍵操作',
    select: '請點選物件/註解選取（Shift 多選）' };
  status('工具：' + label + (GUIDE[t] ? ' — ' + GUIDE[t] : ''));
  const tl = $('#tool-label');
  if (tl) { tl.textContent = '工具：' + label; tl.dataset.tool = t; }
  if (typeof renderFormLayer === 'function') renderFormLayer();
  if (t === 'highlight' && $('#opt-color').value === '#d32f2f')
    $('#opt-color').value = (store.prefs && store.prefs.highlightColor) || '#ffee58';
  drawOverlay();
}
/* #95 工具狀態殘留：切到 AI/搜尋/書籤/列印/偏好等非繪圖功能時，
   解除標註/箭頭/形狀等繪圖工具，避免回文件拖曳誤新增物件。
   選取/手形/選取文字/編輯註解是安全工具，保留。
   快照是唯讀複製、不新增物件，也保留：建立空白文件/切分頁/開 AI 面板
   若把快照工具靜默解除，使用者拖曳只會變選字，看起來像快照失敗
   （wang 實機：空白文件建立後快照失敗）。 */
const SAFE_TOOLS = ['select', 'editannot', 'hand', 'textsel', 'snapshot'];
function disarmDrawingTool(next) {
  if (!SAFE_TOOLS.includes(tool)) setTool(next || 'select');
  else if (next && tool !== next) setTool(next);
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
    optimize: !!(store.prefs && store.prefs.optimizeOnSave),
    embedSubset: !store.prefs || store.prefs.embedFonts !== false,
    docLanguage: (store.prefs && store.prefs.docLanguage) || '',
    organization: (store.prefs && store.prefs.organization) || '',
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
  const redactCount = pages.reduce((n, pg) => n + (pg.anns || []).filter(a => a.type === 'redact').length, 0);
  if (redactCount) {
    const okRedact = await showModal('⚠️ 遮蔽尚未套用，文字仍可被擷取',
      '<p>這份文件有 ' + redactCount + ' 個「標記遮蔽」黑框，但還沒有套用。</p>' +
      '<p><b>直接存檔的話，黑框下面的原文仍然存在，別人用複製/搜尋就能讀出來。</b></p>' +
      '<p>建議先按「取消存檔」，到「保護 → 套用遮蔽」永久移除後再存檔。</p>',
      '我了解風險，仍要存檔');
    if (!okRedact) { status('已取消存檔：請先套用遮蔽'); return null; }
  }
  if ((!store.prefs || store.prefs.warnCoverText !== false) && !coverWarned && pages.some(pg => (pg.anns || []).some(a => a.type === 'cover' || a.type === 'textblock'))) {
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
    if (saved && !onlyIndices) markClean();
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
/* 列印對話框（#58 重新設計）：左設定（印表機/份數/雙面/範圍/縮放/進階）
   右即時預覽（紙張 mm/縮放%/頁碼導覽）。在本程式內選印表機直接送印，
   不跳外部 PDF 程式。邏輯在 print-core.js。 */

/* 對話框自由拉伸（#106 列印、#159 AI 書籤預覽共用）：右/下/右下角拖曳，
   記住大小（storageKey 分開存，互不干擾）。opts 可給 minW/minH 與
   defaultW/defaultH（無記憶大小時的初始尺寸）。 */
function setupModalResize(modal, opts) {
  const o = opts || {};
  const minW = o.minW || 720, minH = o.minH || 520;
  const storageKey = o.storageKey || 'printModalSize';
  const onResize = o.onResize || null;
  modal.classList.add('modal-resizable');
  modal.style.setProperty('--modal-min-w', minW + 'px');
  modal.style.setProperty('--modal-min-h', minH + 'px');
  let sized = false;
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey) || 'null');
    if (saved && saved.w >= minW && saved.h >= minH) {
      modal.style.width = Math.min(saved.w, window.innerWidth * 0.98) + 'px';
      modal.style.height = Math.min(saved.h, window.innerHeight * 0.96) + 'px';
      sized = true;
    }
  } catch (e) { /* 忽略損壞的偏好 */ }
  if (!sized && (o.defaultW || o.defaultH)) {
    if (o.defaultW)
      modal.style.width = Math.max(Math.min(minW, window.innerWidth * 0.98),
        Math.min(o.defaultW, window.innerWidth * 0.98)) + 'px';
    if (o.defaultH)
      modal.style.height = Math.max(Math.min(minH, window.innerHeight * 0.96),
        Math.min(o.defaultH, window.innerHeight * 0.96)) + 'px';
  }
  const handles = ['e', 's', 'se'].map(dir => {
    const h = document.createElement('div');
    h.className = 'modal-resize-handle handle-' + dir;
    h.dataset.dir = dir;
    h.title = '拖曳調整視窗大小';
    modal.appendChild(h);
    return h;
  });
  let dragState = null, raf = 0;
  const schedule = () => {
    if (raf) return;
    raf = requestAnimationFrame(() => { raf = 0; if (onResize) onResize(); });
  };
  const onMove = e => {
    if (!dragState) return;
    const w = dragState.dir.includes('e')
      ? Math.max(Math.min(minW, window.innerWidth * 0.98),
          Math.min(window.innerWidth * 0.98, dragState.w + e.clientX - dragState.x))
      : dragState.w;
    const h = dragState.dir.includes('s')
      ? Math.max(Math.min(minH, window.innerHeight * 0.96),
          Math.min(window.innerHeight * 0.96, dragState.h + e.clientY - dragState.y))
      : dragState.h;
    modal.style.width = w + 'px';
    modal.style.height = h + 'px';
    schedule();
  };
  const onUp = () => {
    if (!dragState) return;
    dragState = null;
    document.removeEventListener('pointermove', onMove);
    document.removeEventListener('pointerup', onUp);
    try {
      localStorage.setItem(storageKey, JSON.stringify(
        { w: modal.offsetWidth, h: modal.offsetHeight }));
    } catch (e) { /* 儲存失敗不擋操作 */ }
    schedule();
  };
  handles.forEach(h => h.addEventListener('pointerdown', e => {
    e.preventDefault(); e.stopPropagation();
    dragState = { dir: h.dataset.dir, x: e.clientX, y: e.clientY,
      w: modal.offsetWidth, h: modal.offsetHeight };
    document.addEventListener('pointermove', onMove);
    document.addEventListener('pointerup', onUp);
  }));
  const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(schedule) : null;
  if (ro) ro.observe(modal);
  return () => {
    if (ro) ro.disconnect();
    if (raf) cancelAnimationFrame(raf);
    handles.forEach(h => h.remove());
    modal.classList.remove('modal-resizable');
    modal.style.width = ''; modal.style.height = '';
    modal.style.removeProperty('--modal-min-w');
    modal.style.removeProperty('--modal-min-h');
  };
}
/* 列印視窗拉伸（#106）：沿用共用機制，大小存 printModalSize */
function setupPrintModalResize(modal, onResize) {
  return setupModalResize(modal,
    { storageKey: 'printModalSize', minW: 720, minH: 520, onResize });
}
async function printDoc() {
  if (!pages.length) { status('請先開啟 PDF'); return; }
  let printers = [];
  try { printers = await window.api.listPrinters(); } catch (e) { printers = []; }
  const printerOpts = printers.length
    ? printers.map(p => '<option value="' + escapeAttr(p.name) + '"' +
        (p.isDefault ? ' selected' : '') + '>' + esc(p.displayName || p.name) +
        (p.isDefault ? '（預設）' : '') + '</option>').join('')
    : '<option value="">（找不到印表機，將用系統預設）</option>';
  const body =
    '<div class="print-layout"><div class="print-settings">' +
    '<fieldset><legend>印表機</legend>' +
    '<div class="row"><label>名稱</label><select id="pr-printer">' + printerOpts + '</select></div>' +
    '<div class="row"><label>份數</label><input id="pr-copies" type="number" value="' + (store.prefs.printCopies || 1) + '" min="1" max="99">' +
    '<label class="chk"><input id="pr-collate" type="checkbox" checked> 逐份列印</label></div>' +
    '<div class="row"><label>雙面列印</label><select id="pr-duplex">' +
    '<option value="none">單面</option><option value="long">雙面（長邊）</option>' +
    '<option value="short">雙面（短邊）</option></select></div></fieldset>' +
    '<fieldset><legend>頁面範圍</legend>' +
    '<div class="row seg" id="pr-range-seg">' +
    '<button type="button" data-v="all" class="on">全部</button>' +
    '<button type="button" data-v="current">當前：' + (current + 1) + '</button>' +
    '<button type="button" data-v="custom">自定義</button></div>' +
    '<div class="row"><label>自定義</label><input id="pr-custom" type="text" placeholder="如 1-3,5,8-"></div>' +
    '<div class="row"><label>子集合</label><select id="pr-subset"><option value="all">全部</option>' +
    '<option value="odd">奇數頁</option><option value="even">偶數頁</option></select>' +
    '<label class="chk"><input id="pr-reverse" type="checkbox"> 反向順序</label></div>' +
    '<p class="hint" id="pr-range-info"></p></fieldset>' +
    '<fieldset><legend>頁面排布與縮放</legend>' +
    '<div class="row"><label>縮放類型</label><select id="pr-type">' +
    '<option value="fit"' + ((store.prefs.printFit || 'fit') === 'fit' ? ' selected' : '') + '>符合印表機邊界</option>' +
    '<option value="none"' + (store.prefs.printFit === 'actual' ? ' selected' : '') + '>無（實際大小）</option>' +
    '<option value="shrink">拉遠（只縮小）</option><option value="custom">自定義</option>' +
    '<option value="tile">分塊（大圖切多張）</option><option value="nup">每張多頁</option>' +
    '<option value="booklet">小冊子</option></select></div>' +
    '<div class="row"><label>頁面縮放 %</label><input id="pr-zoom" type="number" value="100" min="10" max="400">' +
    '<label>多頁</label><select id="pr-nup"><option value="2x1">2 合 1</option>' +
    '<option value="2x2" selected>4 合 1</option><option value="3x3">9 合 1</option></select></div>' +
    '<div class="row"><label>紙張</label><select id="pr-paper">' +
    '<option value="a4">A4</option><option value="a3">A3</option><option value="a5">A5</option>' +
    '<option value="letter">Letter</option><option value="legal">Legal</option></select>' +
    '<label>方向</label><select id="pr-orient"><option value="auto">自動</option>' +
    '<option value="portrait">直向</option><option value="landscape">橫向</option></select></div>' +
    '<label class="chk"><input id="pr-autorotate" type="checkbox" checked> 自動旋轉</label>' +
    '<label class="chk"><input id="pr-center" type="checkbox" checked> 頁面自動置中</label>' +
    '<label class="chk"><input id="pr-nomargin" type="checkbox"> 忽略印表機邊距</label></fieldset>' +
    '<p class="hint" id="pr-booklet-hint" hidden>小冊子：自動用橫向紙左右拼兩頁，雙面請選「雙面（短邊）」，印好對折裝訂。縮放%與多頁設定不適用。</p>' +
    '<fieldset><legend>進階列印選項</legend>' +
    '<div class="row"><label>列印</label><select id="pr-content">' +
    '<option value="all">所有內容</option><option value="doc">文件（不含註解）</option></select></div>' +
    '<label class="chk"><input id="pr-asimage" type="checkbox" checked> 列印為圖像</label>' +
    '<label class="chk"><input id="pr-gray" type="checkbox"' + (store.prefs.printGrayscale ? ' checked' : '') + '> 灰階列印</label>' +
    '<label class="chk"><input id="pr-bw" type="checkbox"> 黑白列印</label></fieldset>' +
    '</div><div class="print-preview" title="滑鼠滾輪換頁">' +
    '<div class="pr-paper-label" id="pr-paper-label"></div>' +
    '<div class="pr-sheet" id="pr-sheet"><canvas id="pr-canvas"></canvas></div>' +
    '<div class="pr-nav"><button type="button" id="pr-prev">‹</button>' +
    '<span id="pr-nav-label"></span><button type="button" id="pr-next">›</button>' +
    '<span id="pr-scale-label"></span></div>' +
    '</div></div>';
  const modal = $('#modal');
  modal.classList.add('modal-wide');
  const okPromise = showModal('列印', body, '列印');
  const cleanupResize = setupPrintModalResize(modal, () => refreshPreview());
  let rangeKind = 'all', sheetIdx = 0, plan = null, previewSeq = 0;
  const pageSizes = pages.map(pg => { const vs = pageViewSize(pg); return { w: vs.w, h: vs.h }; });
  function readOpts() {
    const nup = ($('#pr-nup').value || '2x2').split('x').map(Number);
    return {
      total: pages.length, current, rangeKind,
      custom: $('#pr-custom').value, subset: $('#pr-subset').value,
      reverse: $('#pr-reverse').checked,
      copies: Math.max(1, Math.min(99, parseInt($('#pr-copies').value, 10) || 1)),
      collate: $('#pr-collate').checked,
      scaleType: $('#pr-type').value,
      zoom: parseFloat($('#pr-zoom').value) || 100,
      nupCols: nup[0], nupRows: nup[1],
      paper: $('#pr-paper').value, orient: $('#pr-orient').value,
      autoRotate: $('#pr-autorotate').checked,
      center: $('#pr-center').checked,
      ignoreMargins: $('#pr-nomargin').checked
    };
  }
  /* 灰階／黑白即時預覽與送印共用：灰階轉亮度，黑白再以門檻二值化 */
  function applyGrayBw(canvas, gray, bw) {
    if (!gray && !bw) return;
    const c = canvas.getContext('2d');
    const img = c.getImageData(0, 0, canvas.width, canvas.height);
    const d = img.data;
    for (let i = 0; i < d.length; i += 4) {
      const lum = Math.round(0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]);
      const v = bw ? (lum >= 160 ? 255 : 0) : lum;
      d[i] = d[i + 1] = d[i + 2] = v;
    }
    c.putImageData(img, 0, 0);
  }
  async function refreshPreview() {
    const seq = ++previewSeq;
    const opts = readOpts();
    plan = window.PrintCore.printPlan(opts, pageSizes);
    sheetIdx = Math.max(0, Math.min(sheetIdx, plan.sheets.length - 1));
    $('#pr-range-info').textContent = '共 ' + pages.length + ' 頁中已選取 ' +
      plan.indices.length + ' 頁，列印 ' + plan.sheets.length + ' 張紙';
    const booklet = opts.scaleType === 'booklet';
    $('#pr-zoom').disabled = booklet;
    /* 「多頁」（2合1/4合1…）只在「每張多頁」模式生效，其他縮放類型停用，
       免得選了 4 合 1 卻沒拼版、預覽也對不上 */
    $('#pr-nup').disabled = opts.scaleType !== 'nup';
    /* 「自定義」範圍輸入框只在範圍選自定義時啟用，選全部／當前時停用 */
    $('#pr-custom').disabled = rangeKind !== 'custom';
    const bh = $('#pr-booklet-hint'); if (bh) bh.hidden = !booklet;
    $('#pr-paper-label').textContent = '紙張：' + plan.sheet.name +
      ' (' + plan.sheet.mm[0] + ' x ' + plan.sheet.mm[1] + ' mm)' +
      (booklet ? '・小冊子左右拼版' : '');
    $('#pr-scale-label').textContent = '縮放：' + plan.scalePercent + '%';
    const sheet = plan.sheets[sheetIdx];
    $('#pr-nav-label').textContent = sheet
      ? '紙張 ' + (sheetIdx + 1) + ' / ' + plan.sheets.length +
        '（' + sheet.pages.map(i => i >= 0 ? '頁 ' + (i + 1) : '空白頁').join('｜') + '）'
      : '沒有頁面';
    const canvas = $('#pr-canvas');
    if (!canvas || !sheet) return;
    const previewBox = canvas.closest('.print-preview');
    /* 預覽跟著視窗大小：可用空間以預覽區實際大小為準（扣掉上方紙張標籤、
       下方導覽列與 padding），不再用固定 vh 上限卡住，拉大視窗紙張就放大 */
    const labelEl = $('#pr-paper-label'), navEl = canvas.closest('.print-preview')
      .querySelector('.pr-nav');
    const chromeH = (labelEl ? labelEl.offsetHeight + 8 : 0) +
      (navEl ? navEl.offsetHeight + 10 : 0) + 20;
    /* #142：下限不可大於實際可用空間，否則視窗縮小時紙張被算得比預覽區
       還大、底部頁碼列被截掉；紙張永遠縮到完整放進預覽區。 */
    const availW = Math.max(40, (previewBox ? previewBox.clientWidth : 440) - 20);
    const availH = Math.max(40, (previewBox && previewBox.clientHeight
      ? previewBox.clientHeight : window.innerHeight * 0.62) - chromeH);
    const W = Math.max(40, Math.floor(Math.min(availW, availH * plan.sheet.w / plan.sheet.h)));
    const H = Math.round(W * plan.sheet.h / plan.sheet.w);
    canvas.width = W; canvas.height = H;
    canvas.style.width = W + 'px'; canvas.style.height = H + 'px';
    /* 紙張標籤與下方導覽列跟紙張同寬置中，拉大視窗時一起跟著紙張走 */
    if (labelEl) labelEl.style.width = W + 'px';
    if (navEl) navEl.style.width = W + 'px';
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, W, H);
    ctx.strokeStyle = '#999'; ctx.setLineDash([4, 3]);
    const mg = Math.max(6, 18 * W / plan.sheet.w);
    ctx.strokeRect(mg, mg, W - mg * 2, H - mg * 2); ctx.setLineDash([]);
    if (opts.scaleType === 'booklet') {
      ctx.strokeStyle = '#c4c9d1'; ctx.beginPath();
      ctx.moveTo(W / 2, 0); ctx.lineTo(W / 2, H); ctx.stroke();
      ctx.fillStyle = '#8a919c'; ctx.font = '11px sans-serif'; ctx.textAlign = 'center';
      ctx.fillText('對折線', W / 2, 14);
    }
    const k = W / plan.sheet.w;
    for (let ci = 0; ci < sheet.pages.length; ci++) {
      const idx = sheet.pages[ci];
      if (idx < 0) {
        const cw = W / plan.cols, ch = H / plan.rows;
        const bx = (ci % plan.cols) * cw, by = Math.floor(ci / plan.cols) * ch;
        ctx.fillStyle = '#f3f4f6'; ctx.fillRect(bx + 8, by + 8, cw - 16, ch - 16);
        ctx.fillStyle = '#8a919c'; ctx.font = '13px sans-serif'; ctx.textAlign = 'center';
        ctx.fillText('空白頁', bx + cw / 2, by + ch / 2);
        continue;
      }
      const pg = pages[idx];
      const ps = pageSizes[idx];
      const cellW = plan.sheet.w / plan.cols, cellH = plan.sheet.h / plan.rows;
      const sc = window.PrintCore.scaleFor(opts, ps.w, ps.h, cellW, cellH);
      const dw = ps.w * sc * k, dh = ps.h * sc * k;
      const col = ci % plan.cols, row = Math.floor(ci / plan.cols);
      let dx = col * cellW * k + (opts.center ? (cellW * k - dw) / 2 : 18);
      let dy = row * cellH * k + (opts.center ? (cellH * k - dh) / 2 : 18);
      if (sheet.tile) {
        dx = 18 - (sheet.tile.index % sheet.tile.cols) * (cellW * k - 36);
        dy = 18 - Math.floor(sheet.tile.index / sheet.tile.cols) * (cellH * k - 36);
      }
      try {
        const { canvas: pc } = await renderPageToCanvas(pg, Math.max(0.3, dw / ps.w));
        if (seq !== previewSeq) return; /* 拉伸中舊尺寸的繪製不要蓋掉新尺寸 */
        ctx.save();
        ctx.beginPath(); ctx.rect(0, 0, W, H); ctx.clip();
        ctx.drawImage(pc, dx, dy, dw, dh);
        ctx.restore();
      } catch (e) { /* 預覽失敗留白 */ }
    }
    if (seq !== previewSeq) return;
    /* 灰階／黑白勾選即時反映在預覽紙張上 */
    applyGrayBw(canvas, $('#pr-gray').checked, $('#pr-bw').checked);
  }
  document.querySelectorAll('#pr-range-seg button').forEach(btn => {
    btn.addEventListener('click', () => {
      rangeKind = btn.dataset.v;
      document.querySelectorAll('#pr-range-seg button').forEach(b => b.classList.toggle('on', b === btn));
      sheetIdx = 0; refreshPreview();
    });
  });
  ['pr-custom','pr-subset','pr-reverse','pr-copies','pr-collate','pr-type','pr-zoom',
   'pr-nup','pr-paper','pr-orient','pr-autorotate','pr-center','pr-nomargin',
   'pr-gray','pr-bw'].forEach(id => {
    const el = document.getElementById(id);
    if (el) { el.addEventListener('change', refreshPreview); el.addEventListener('input', refreshPreview); }
  });
  $('#pr-prev').addEventListener('click', () => { sheetIdx--; refreshPreview(); });
  $('#pr-next').addEventListener('click', () => { sheetIdx++; refreshPreview(); });
  /* #141：預覽區滾輪換頁（向下下一張、向上上一張，到底停住不繞回）。
     只掛在右側預覽區，左側設定欄滾輪維持捲動設定、不換頁。
     觸控板小量 delta 累積到門檻才換一張，避免一次滑動跳很多張；
     Ctrl+滾輪（縮放手勢）不攔截。 */
  const previewEl = document.querySelector('.print-preview');
  if (previewEl) {
    let wheelAcc = 0, wheelIdle = 0, wheelTurnAt = 0;
    previewEl.addEventListener('wheel', e => {
      if (e.ctrlKey || !e.deltaY) return;
      e.preventDefault();
      if (Date.now() - wheelTurnAt < 250) return; // 換頁冷卻，觸控板一滑不跳多張
      const unit = e.deltaMode === 1 ? 16
        : e.deltaMode === 2 ? previewEl.clientHeight : 1;
      wheelAcc += e.deltaY * unit;
      clearTimeout(wheelIdle);
      wheelIdle = setTimeout(() => { wheelAcc = 0; }, 250);
      if (Math.abs(wheelAcc) < 50) return;
      const step = wheelAcc > 0 ? 1 : -1;
      wheelAcc = 0;
      const last = Math.max(0, (plan ? plan.sheets.length : 1) - 1);
      const next = Math.max(0, Math.min(last, sheetIdx + step));
      if (next !== sheetIdx) {
        sheetIdx = next; wheelTurnAt = Date.now(); refreshPreview();
      }
    }, { passive: false });
  }
  refreshPreview();
  const ok = await okPromise;
  cleanupResize();
  modal.classList.remove('modal-wide');
  if (!ok) return;
  const opts = readOpts();
  plan = window.PrintCore.printPlan(opts, pageSizes);
  if (!plan.indices.length) { status('列印範圍沒有頁面，請檢查自訂範圍'); return; }
  const printer = $('#pr-printer') ? $('#pr-printer').value : '';
  const duplex = $('#pr-duplex').value;
  const asImage = $('#pr-asimage').checked;
  const gray = $('#pr-gray').checked;
  const bw = $('#pr-bw').checked;
  const content = $('#pr-content').value;
  status('準備列印…');
  try {
    // 產生列印用 PDF（拼版/縮放/分塊），註解依內容選項
    const savedPages = pages;
    let bytes;
    if (content === 'doc') {
      const stripped = pages.map(pg => Object.assign({}, pg, { anns: [] }));
      bytes = await window.ExportCore.buildPdf({
        PDFLib, fontkit: window.fontkit, fontBytes: fontBytes || await window.api.readFont(),
        sources: sources.map(s => s.bytes), sourceFields: sources.map(s => s.fields),
        pages: stripped, formValues, metadata, onlyIndices: plan.order.filter(i => i >= 0)
      });
    } else {
      bytes = await buildOutput(plan.order.filter(i => i >= 0));
    }
    void savedPages;
    const type = opts.scaleType;
    if (type === 'nup' || type === 'booklet') {
      bytes = await window.ExportCore.imposePdf({ PDFLib, bytes,
        cols: plan.cols, rows: plan.rows, sheetW: plan.sheet.w, sheetH: plan.sheet.h,
        order: (() => { let n = 0; return plan.sheets.flatMap(sh =>
          sh.pages.map(i => i < 0 ? -1 : n++)); })() });
    } else if (type !== 'tile') {
      const zoom = type === 'custom' ? opts.zoom / 100
        : type === 'none' ? 1 : null;
      bytes = await window.ExportCore.imposePdf({ PDFLib, bytes, cols: 1, rows: 1,
        sheetW: plan.sheet.w, sheetH: plan.sheet.h, zoom });
    }
    /* PDF 虛擬印表機（Microsoft Print to PDF 等）：不要送給驅動程式，
       直接把拼版好的 PDF 跳存檔對話框存下來。舊路徑送圖像直印會失敗，
       且 Tauri 以字串 reject、前端讀 err.message 變成「undefined」。 */
    const virtualPdf = /(print\s+to\s+pdf|列印成\s*pdf|列印至\s*pdf|adobe\s+pdf|pdfcreator|pdf\s*虛擬印表機)/i.test(printer);
    if (virtualPdf && !gray && !bw) {
      const saved = await window.api.savePdf(bytes, defaultSaveName('-列印'));
      status(saved ? '已列印成 PDF：' + saved : '已取消列印成 PDF');
      return;
    }
    // 灰階／黑白走圖像路徑逐像素處理（預覽同效果）；未勾列印為圖像時也強制圖像路徑
    if (!asImage && !gray && !bw && window.__APP_RUNTIME__ !== 'tauri') {
      await window.api.printPdf(bytes, { printer, copies: 1, duplex });
      status('已送印' + (printer ? '到 ' + printer : '') + '（' + plan.sheets.length + ' 張紙）');
    } else {
      // Electron：每張紙渲染成圖像，silent 指定印表機列印
      const imgs = [];
      for (const sheet of plan.sheets) {
        const sheetCanvas = document.createElement('canvas');
        const dpiScale = 200 / 72;
        sheetCanvas.width = Math.round(plan.sheet.w * dpiScale);
        sheetCanvas.height = Math.round(plan.sheet.h * dpiScale);
        const sctx = sheetCanvas.getContext('2d');
        sctx.fillStyle = '#fff'; sctx.fillRect(0, 0, sheetCanvas.width, sheetCanvas.height);
        for (let ci = 0; ci < sheet.pages.length; ci++) {
          const idx = sheet.pages[ci];
          if (idx < 0) continue;
          const ps = pageSizes[idx];
          const cellW = plan.sheet.w / plan.cols, cellH = plan.sheet.h / plan.rows;
          const sc = window.PrintCore.scaleFor(opts, ps.w, ps.h, cellW, cellH);
          const { canvas: pc } = await renderPageToCanvas(pages[idx], sc * dpiScale);
          const col = ci % plan.cols, row = Math.floor(ci / plan.cols);
          let dx = col * cellW * dpiScale + (opts.center ? (cellW - ps.w * sc) / 2 * dpiScale : 0);
          let dy = row * cellH * dpiScale + (opts.center ? (cellH - ps.h * sc) / 2 * dpiScale : 0);
          if (sheet.tile) {
            dx = -(sheet.tile.index % sheet.tile.cols) * (cellW - 36) * dpiScale;
            dy = -Math.floor(sheet.tile.index / sheet.tile.cols) * (cellH - 36) * dpiScale;
          }
          if (gray) sctx.filter = 'grayscale(1)';
          sctx.drawImage(pc, dx, dy);
          sctx.filter = 'none';
        }
        applyGrayBw(sheetCanvas, gray, bw);
        imgs.push(sheetCanvas.toDataURL('image/png'));
      }
      const html = '<!DOCTYPE html><html><head><meta charset="utf-8"><style>' +
        '@page{size:' + plan.sheet.mm[0] + 'mm ' + plan.sheet.mm[1] + 'mm;margin:0}' +
        'body{margin:0}img{width:100vw;height:100vh;object-fit:contain;page-break-after:always}' +
        '</style></head><body>' + imgs.map(src => '<img src="' + src + '">').join('') + '</body></html>';
      if (virtualPdf) {
        /* 灰階／黑白列印成 PDF：把處理好的紙張圖像組回 PDF 存檔，效果與預覽一致 */
        const out = await PDFLib.PDFDocument.create();
        for (const src of imgs) {
          const png = await out.embedPng(Uint8Array.from(atob(src.split(',')[1]),
            ch => ch.charCodeAt(0)));
          const pg = out.addPage([plan.sheet.w, plan.sheet.h]);
          pg.drawImage(png, { x: 0, y: 0, width: plan.sheet.w, height: plan.sheet.h });
        }
        const saved = await window.api.savePdf(await out.save(), defaultSaveName('-列印'));
        status(saved ? '已列印成 PDF：' + saved : '已取消列印成 PDF');
        return;
      }
      if (window.__APP_RUNTIME__ === 'tauri') {
        // 圖像直印：不依賴預設 PDF 程式的 PrintTo（#58 實機無動作修正）
        status('送印中…（' + imgs.length + ' 張紙）');
        const res = await window.api.printImages(imgs, { printer, copies: 1, duplex,
          landscape: plan.sheet.landscape });
        status('已送印' + (printer ? '到 ' + printer : '') + '（' + plan.sheets.length + ' 張紙）');
        void res;
        return;
      }
      await window.api.printHtml({ html, printer, copies: 1, duplex,
        landscape: plan.sheet.landscape,
        pageSize: { width: Math.round(plan.sheet.mm[0] * 1000), height: Math.round(plan.sheet.mm[1] * 1000) } });
      status('已送印' + (printer ? '到 ' + printer : '') + '（' + plan.sheets.length + ' 張紙）');
    }
  } catch (err) {
    /* Tauri invoke 失敗以字串 reject（不是 Error），err.message 會是 undefined */
    const msg = (err && err.message) ? err.message : String(err || '未知錯誤');
    status('列印失敗：' + msg); alert('列印失敗：' + msg);
  }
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
    /* 外部圖片以 96 dpi 換算 PDF 尺寸（72pt/吋）：像素直接當 pt 會變大，
       寫死上限 320 又會把大圖縮小（wang 實機）。放上頁面時再夾限不超出頁邊。 */
    const w = el.naturalWidth * 72 / 96;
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
        cb.type = 'checkbox'; cb.checked = (!store.prefs || store.prefs.layerDefaultVisible !== false) && g.visible !== false;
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
  if (files.length) openDocument(files[0].name, files[0].bytes, files[0].path,
    newTab || store.prefs.openInNewTab !== false && docs.length > 0);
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
  if (!files || !files.length) return;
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
/* ---------- 頁面尺寸選擇（新建空白檔 / 新增空白頁共用） ---------- */
async function askPageSize(title, opts) {
  opts = opts || {};
  const sizes = (window.V8Core && window.V8Core.PAGE_SIZES) ||
    [{ kind: 'a4', label: 'A4（210×297mm）', w: 595, h: 842 }];
  const def = opts.defaultKind || (store.prefs && store.prefs.newPageSize) || 'a4';
  const options = sizes.map(z =>
    '<option value="' + z.kind + '"' + (z.kind === def ? ' selected' : '') + '>' + z.label + '</option>').join('') +
    (opts.allowSame ? '<option value="same"' + (def === 'same' ? ' selected' : '') + '>與目前頁相同</option>' : '') +
    '<option value="custom">自訂尺寸…</option>';
  const ok = await showModal(title,
    '<div class="row"><label>紙張尺寸</label><select id="ps-kind">' + options + '</select></div>' +
    '<div class="row"><label>方向</label><select id="ps-orient">' +
    '<option value="portrait">直向</option><option value="landscape">橫向</option></select></div>' +
    '<div class="row"><label>自訂寬（mm）</label><input id="ps-w" type="number" value="210" min="10" max="2000" step="1"></div>' +
    '<div class="row"><label>自訂高（mm）</label><input id="ps-h" type="number" value="297" min="10" max="2000" step="1"></div>' +
    (opts.askCount
      ? '<div class="row"><label>頁數</label><input id="ps-count" type="number" value="1" min="1" max="500" step="1"></div>' : '') +
    '<p class="hint">自訂寬高只在選「自訂尺寸」時使用（10–2000mm）。</p>');
  if (!ok) return null;
  const kind = $('#ps-kind').value;
  let w, h, label;
  if (kind === 'custom') {
    const mmW = Math.max(10, Math.min(2000, parseFloat($('#ps-w').value) || 210));
    const mmH = Math.max(10, Math.min(2000, parseFloat($('#ps-h').value) || 297));
    w = Math.round(mmW * 72 / 25.4); h = Math.round(mmH * 72 / 25.4);
    label = '自訂 ' + mmW + '×' + mmH + 'mm';
  } else if (kind === 'same' && pages.length) {
    const vs = pageViewSize(pages[Math.max(0, Math.min(pages.length - 1,
      opts.at != null ? opts.at : current))]);
    w = vs.baseW; h = vs.baseH; label = '與目前頁相同';
  } else {
    const z = sizes.find(x => x.kind === kind) || sizes[1] || sizes[0];
    w = z.w; h = z.h; label = z.label;
  }
  if ($('#ps-orient').value === 'landscape' && kind !== 'same' && w < h) { const t = w; w = h; h = t; }
  if ($('#ps-orient').value === 'portrait' && kind !== 'same' && kind !== 'custom' && w > h) { const t = w; w = h; h = t; }
  const count = opts.askCount
    ? Math.max(1, Math.min(500, parseInt($('#ps-count').value, 10) || 1)) : 1;
  return { w, h, label, count };
}
async function createBlankDocument() {
  const sz = await askPageSize('建立空白檔', { askCount: true });
  if (!sz) return;
  const newPages = Array.from({ length: sz.count }, () =>
    ({ id: uid++, src: -1, srcIndex: -1, blank: true, w: sz.w, h: sz.h, rot: 0, anns: [] }));
  saveDocState();
  docs.push({ name: '空白文件.pdf', sources: [], pages: newPages, current: 0,
    formValues: {}, metadata: { title: '空白文件', author: '' }, extras: freshExtras(),
    undoStack: [], redoStack: [], scale: 1.2 });
  activeDoc = -1;
  await switchDoc(docs.length - 1);
  fitWidth();
  status('已建立空白檔（' + sz.label + '，共 ' + sz.count + ' 頁），可直接加文字/標註，存檔時另存新檔');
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


/* CAD：DWG 函式庫（acad-ts，MIT）需要時才載入，避免拖慢啟動 */
let acadTsPromise = null;
function loadAcadTs() {
  if (window.AcadTs) return Promise.resolve(window.AcadTs);
  if (!acadTsPromise) acadTsPromise = new Promise((resolve, reject) => {
    const sc = document.createElement('script');
    sc.src = 'acad-ts.min.js';
    sc.onload = () => window.AcadTs ? resolve(window.AcadTs) : reject(new Error('DWG 函式庫載入失敗'));
    sc.onerror = () => reject(new Error('DWG 函式庫載入失敗'));
    document.head.appendChild(sc);
  });
  return acadTsPromise;
}

/* #147 深色/淺色模式：兩顆按鈕上下排，啟用狀態與 body.dark 同步，
   設定存 prefs.dark，重開程式由 init/applyPrefs 還原後再同步按鈕。 */
function syncThemeButtons() {
  const dark = document.body.classList.contains('dark');
  const d = $('#btn-dark'), l = $('#btn-light');
  if (d) { d.classList.toggle('active', dark); d.setAttribute('aria-pressed', dark ? 'true' : 'false'); }
  if (l) { l.classList.toggle('active', !dark); l.setAttribute('aria-pressed', !dark ? 'true' : 'false'); }
}
function setTheme(dark) {
  document.body.classList.toggle('dark', !!dark);
  store.prefs = store.prefs || {};
  store.prefs.dark = !!dark;
  syncThemeButtons();
  window.api.storeSet({ prefs: store.prefs });
  status(dark ? '深色模式' : '淺色模式');
}
/* #150 圖章格狀預覽：功能區下拉改按鈕跳格狀視窗（保留分類），
   #opt-stamp 隱藏 select 仍是選值唯一來源，蓋章/偏好/自訂圖章不變。 */
function stampPreviewHtml(st) {
  const radius = st.shape === 'oval' || st.shape === 'circle' ? '50%'
    : st.shape === 'rounded' ? '12px' : '3px';
  const border = st.border === 'dashed' ? '2.5px dashed ' + st.color
    : '2.5px solid ' + st.color;
  const inner = st.border === 'double'
    ? 'box-shadow:inset 0 0 0 3px var(--surface,#fff),inset 0 0 0 4.5px ' + st.color + ';' : '';
  const today = new Date().toISOString().slice(0, 10);
  const author = (store.prefs && store.prefs.author) || '姓名';
  const text = esc(String(st.text).replace('{日期}', today).replace('{姓名}', author)
    .replace('{時間}', '09:30')).split('\n').join('<br>');
  return '<span class="stamp-preview" style="border:' + border + ';border-radius:' + radius +
    ';color:' + st.color + ';' + inner + '">' + text + '</span>';
}
function syncStampLabel() {
  const sel = $('#opt-stamp'), label = $('#stamp-current-label');
  if (!sel || !label) return;
  const op = sel.options[sel.selectedIndex];
  label.textContent = op ? op.textContent : '已核准';
  const btn = $('#btn-stamp-grid');
  const origName = op && op.value && !String(op.value).startsWith('custom:') ? op.value : label.textContent;
  if (btn) btn.title = '圖章：' + origName + '（點此跳出格狀預覽，依分類點選）';
}
/* 格狀視窗重入防護（#156 審查）：同一個格狀視窗已開啟或排隊中時，
   重複觸發直接忽略，不再排第二個一樣的視窗；卡片事件改在 onShow
   （視窗真正顯示後）才綁，排在其他視窗後面顯示時卡片也不會變死按鈕。 */
let stampGridOpen = false;
let calloutGridOpen = false;
async function stampGridFlow() {
  if (stampGridOpen) return;
  stampGridOpen = true;
  try {
  const sel = $('#opt-stamp');
  const catalog = window.StampCore ? window.StampCore.STAMPS : [];
  const cats = window.StampCore ? window.StampCore.CATEGORIES : [];
  let html = '<p class="hint">共 ' + catalog.length + ' 種內建樣式，依用途分類；預覽的顏色、形狀與邊框就是蓋下去的樣子，點選後點頁面蓋章。</p>';
  cats.forEach(cat => {
    html += '<h5 class="stamp-cat">' + esc(cat) + '</h5><div class="stamp-grid">';
    catalog.filter(st => st.category === cat).forEach(st => {
      const on = sel && sel.value === st.id;
      html += '<button type="button" class="stamp-card' + (on ? ' active' : '') +
        '" data-stamp-pick="' + esc(st.id) + '" title="' + esc(st.label) +
        '" aria-pressed="' + (on ? 'true' : 'false') + '">' + stampPreviewHtml(st) +
        '<small>' + esc(st.label) + '</small></button>';
    });
    html += '</div>';
  });
  const customs = store.stamps || [];
  if (customs.length) {
    html += '<h5 class="stamp-cat">自訂圖章</h5><div class="stamp-grid">';
    customs.forEach((cs, i) => {
      const label = cs.text || '圖片圖章';
      const inner = cs.dataUrl
        ? '<img class="stamp-preview-img" src="' + escapeAttr(cs.dataUrl) + '" alt="">'
        : '<span class="stamp-preview" style="border:2.5px solid #c62828;border-radius:3px;color:#c62828">' +
          esc(label.slice(0, 12)) + '</span>';
      const on = sel && sel.value === 'custom:' + i;
      html += '<button type="button" class="stamp-card' + (on ? ' active' : '') +
        '" data-stamp-pick="custom:' + i + '" title="' + esc(label) +
        '" aria-pressed="' + (on ? 'true' : 'false') + '">' + inner +
        '<small>' + esc(label.slice(0, 16)) + '</small></button>';
    });
    html += '</div>';
  }
  html += '<div class="row"><button type="button" id="stamp-grid-custom">＋ 自訂圖章</button></div>';
  await showModal('圖章樣式庫', '<div class="stamp-lib">' + html + '</div>', '關閉', () => {
    document.querySelectorAll('#modal-body [data-stamp-pick]').forEach(el =>
      el.addEventListener('click', () => {
        if (sel) sel.value = el.dataset.stampPick;
        syncStampLabel();
        setTool('stamp');
        status('已選圖章：' + ($('#stamp-current-label') || {}).textContent + '，點頁面蓋章');
        const okBtn = $('#modal-ok'); if (okBtn) okBtn.click();
      }));
    const customBtn = $('#stamp-grid-custom');
    if (customBtn) customBtn.addEventListener('click', () => {
      const okBtn = $('#modal-ok'); if (okBtn) okBtn.click();
      if (actions.customStamp) actions.customStamp();
    });
  });
  } finally { stampGridOpen = false; }
}
async function calloutStylesFlow() {
  if (calloutGridOpen) return;
  calloutGridOpen = true;
  try {
  const grid = window.CalloutCore.STYLES.map(st =>
    '<button type="button" class="callout-style-btn' + (st.name === calloutStyleName ? ' active' : '') + '" data-style="' + st.name + '" title="' + st.name + '" aria-pressed="' + (st.name === calloutStyleName ? 'true' : 'false') + '">' +
    '<span class="cs-box cs-' + (st.shape || 'rect') + (st.borderStyle === 'dotted' ? ' cs-dotted' : st.dashed ? ' cs-dashed' : '') + (st.borderStyle === 'double' ? ' cs-double' : '') +
    '" style="border-color:' + st.color + ';background:' + (st.fill || '#fff') +
    ';color:' + (st.textColor || (st.fill ? '#fff' : st.color)) + ';border-width:' + (st.lineWidthMul > 1.5 ? 4 : 2) + 'px">T</span>' +
    '<span class="cs-name">' + st.name + '</span></button>').join('');
  const arrowOpts = window.CalloutCore.ARROW_STYLES.map(st =>
    '<option value="' + st.value + '"' +
    (calloutArrowStyle === st.value ? ' selected' : '') + '>' + st.label + '</option>').join('');
  const leaderShapeOpts = window.CalloutCore.LEADER_SHAPES.map(st => '<option value="' + st.value + '"' + (calloutLeaderShape === st.value ? ' selected' : '') + '>' + st.label + '</option>').join('');
  const leaderOpts = window.CalloutCore.LEADER_STYLES.map(st =>
    '<option value="' + st.value + '"' +
    (calloutLeaderStyle === st.value ? ' selected' : '') + '>' + st.label + '</option>').join('');
  await showModal('標註樣式庫', '<div class="callout-style-grid">' + grid + '</div>' +
    '<div class="callout-lib-controls">' +
    '<label class="clc-field"><span>箭頭樣式</span><select id="callout-lib-arrow">' + arrowOpts + '</select></label>' +
    '<label class="clc-field"><span>箭頭大小</span><input id="callout-lib-arrow-size" type="number" min="0.4" max="3" step="0.1" value="' + calloutArrowSize + '"></label>' +
     '<label class="clc-field"><span>引線線型</span><select id="callout-lib-leader">' + leaderOpts + '</select></label>' +
    '<label class="clc-field"><span>引線形狀</span><select id="callout-lib-leader-shape">' + leaderShapeOpts + '</select></label></div>' +
    '<p class="hint">點選樣式即用：之後在頁面上先點目標、再拖出文字框。已選取標註時直接套用到該標註；箭頭樣式/大小/引線隨選即時套用。</p>', '關閉', () => {
  const applyLibArrow = () => {
    calloutArrowStyle = $('#callout-lib-arrow').value;
    calloutArrowSize = window.CalloutCore.clampArrowSize($('#callout-lib-arrow-size').value);
    calloutLeaderStyle = $('#callout-lib-leader').value;
    calloutLeaderShape = $('#callout-lib-leader-shape').value;
    setArrowStyle(calloutArrowStyle, false);
    const sel = selectedAnn();
    if (sel && sel.type === 'callout') {
      pushHistory();
      sel.arrowStyle = calloutArrowStyle; sel.arrowSize = calloutArrowSize;
      sel.leaderStyle = calloutLeaderStyle; sel.leaderShape = calloutLeaderShape;
      drawOverlay(); updateProps();
      status('標註箭頭已更新：' + calloutArrowStyle);
    }
  };
  ['callout-lib-arrow', 'callout-lib-arrow-size', 'callout-lib-leader', 'callout-lib-leader-shape'].forEach(id => {
    const el = document.getElementById(id);
    if (el) { el.addEventListener('change', applyLibArrow);
      el.addEventListener('input', applyLibArrow); }
  });
  document.querySelectorAll('#modal-body .callout-style-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const st = window.CalloutCore.styleByName(btn.dataset.style);
      calloutStyleName = st.name;
      const sel = selectedAnn();
      if (sel && sel.type === 'callout') {
        pushHistory();
        sel.styleName = st.name; sel.color = st.color; sel.fill = st.fill;
        sel.cloud = st.cloud; sel.dashed = st.dashed; sel.shape = st.shape; sel.borderStyle = st.borderStyle; sel.lineWidthMul = st.lineWidthMul; sel.textColor = st.textColor;
        sel.arrowStyle = calloutArrowStyle; sel.arrowSize = calloutArrowSize;
        sel.leaderStyle = calloutLeaderStyle; sel.leaderShape = calloutLeaderShape;
        drawOverlay(); updateProps();
        status('已套用標註樣式：' + st.name);
      } else {
        setTool('callout');
        status('標註樣式：' + st.name + '，先點目標位置，再拖出文字框');
      }
      const okBtn = $('#modal-ok'); if (okBtn) okBtn.click();
    });
  });
  });
  } finally { calloutGridOpen = false; }
}
function pageDimsOf(pi) {
  const page = pages[pi];
  if (!page) return curDims || { w: 595, h: 842 };
  return (page.blank || page.imageDataUrl ? { w: page.w, h: page.h }
    : (sources[page.src] && sources[page.src].dims[page.srcIndex])) ||
    curDims || { w: 595, h: 842 };
}
/* 貼上圖片維持原尺寸（wang 實機：快照貼上變小、Windows 擷取圖變大）：
   - 程式內複製（快照/調整過的圖片）：用記住的 PDF 尺寸 pt，原大小貼回。
   - 外部圖片（Windows 擷取等）：像素以 96 dpi 換算 pt（72/96），
     不再像素直接當 pt（變大）、也不再寫死上限 320/80% 頁面（變小）。
   只有比整頁還大時才等比例縮到完整落在頁面內，不裁切；
   放大檢視時圖片可能超出可見區（文件內完整，可捲動/縮小檢視），
   不為了塞進畫面而改變尺寸。位置夾限不超出頁邊。 */
function fitImageInPage(nw, nh, dims, cx, cy, vis, ptSize) {
  nw = nw || 320; nh = nh || 240;
  const wantW = ptSize && ptSize.w > 0 ? ptSize.w : nw * 72 / 96;
  const wantH = ptSize && ptSize.h > 0 ? ptSize.h : nh * 72 / 96;
  const scaleF = Math.min(1, dims.w / wantW, dims.h / wantH);
  const w = Math.max(1, wantW * scaleF), h = Math.max(1, wantH * scaleF);
  let x = Math.max(0, Math.min(Math.max(0, dims.w - w), cx - w / 2));
  let y = Math.max(0, Math.min(Math.max(0, dims.h - h), cy - h / 2));
  if (vis && vis.w > w && vis.h > h) {
    x = Math.max(vis.x, Math.min(vis.x + vis.w - w, x));
    y = Math.max(vis.y, Math.min(vis.y + vis.h - h, y));
  }
  return { x, y, w, h };
}
function clampPlacedInPage(w, h, dims, cx, cy) {
  const scaleF = Math.min(1, dims.w / w, dims.h / h);
  const ww = w * scaleF, hh = h * scaleF;
  return { x: Math.max(0, Math.min(Math.max(0, dims.w - ww), cx - ww / 2)),
    y: Math.max(0, Math.min(Math.max(0, dims.h - hh), cy - hh / 2)), w: ww, h: hh };
}
/* 複製已調整大小的圖片到剪貼簿：以目前顯示尺寸（pt）2 倍解析度輸出，
   並記住 pt 尺寸，貼回時維持調整後的大小，不變回原始像素大小。 */
async function copySelectedImage() {
  const a = selectedAnn();
  if (!a || !a.dataUrl || !(a.w > 0) || !(a.h > 0)) {
    status('請先選取一張圖片再複製'); return false;
  }
  const ok = await new Promise(resolve => {
    const el = new Image();
    el.onload = async () => {
      const out = document.createElement('canvas');
      out.width = Math.max(1, Math.round(a.w * 2));
      out.height = Math.max(1, Math.round(a.h * 2));
      out.getContext('2d').drawImage(el, 0, 0, out.width, out.height);
      lastInternalImageCopy = { pxW: out.width, pxH: out.height, ptW: a.w, ptH: a.h };
      try { await window.api.clipboardImage(out.toDataURL('image/png')); resolve(true); }
      catch (e) { resolve(false); }
    };
    el.onerror = () => resolve(false);
    el.src = a.dataUrl;
  });
  status(ok ? '圖片已複製到剪貼簿，貼上時維持目前大小' : '圖片複製到剪貼簿失敗');
  return ok;
}
async function pasteClipboardAt(pageIdx, px, py) {
  if (!pages.length) { status('請先開啟 PDF'); return null; }
  const clip = await window.api.clipboardRead().catch(() => null);
  if (!clip || (!clip.imageDataUrl && !(clip.text || '').trim())) { status('剪貼簿是空的，請先複製圖片或文字'); return null; }
  const pi = pageIdx == null ? current : pageIdx;
  const page = pages[pi]; const dims = (page.blank || page.imageDataUrl ? { w: page.w, h: page.h } : (sources[page.src] && sources[page.src].dims[page.srcIndex])) || curDims || { w: 595, h: 842 };
  let cx = px == null ? dims.w / 2 : px, cy = py == null ? dims.h / 2 : py;
  let vis = null;
  if (pi === current) {
    /* 目前可見區（PDF 座標）：貼上尺寸與位置都夾在可見區內，
       放大檢視時圖片不超出畫面被裁切。 */
    const ov = $('#overlay'), wrap = $('#viewer-wrap');
    if (ov && wrap) {
      const r = ov.getBoundingClientRect(), wr = wrap.getBoundingClientRect();
      const l = Math.max(r.left, wr.left), rr = Math.min(r.right, wr.right);
      const t = Math.max(r.top, wr.top), bb = Math.min(r.bottom, wr.bottom);
      if (rr - l > 40 && bb - t > 40) {
        const p1 = viewToPdf(l - r.left, t - r.top);
        const p2 = viewToPdf(rr - r.left, bb - r.top);
        vis = { x: Math.min(p1[0], p2[0]), y: Math.min(p1[1], p2[1]),
          w: Math.abs(p2[0] - p1[0]), h: Math.abs(p2[1] - p1[1]) };
        if (px == null) {
          /* Ctrl+V 無指定位置：貼在目前可見區中心，不是頁面中心。 */
          cx = Math.max(0, Math.min(dims.w, vis.x + vis.w / 2));
          cy = Math.max(0, Math.min(dims.h, vis.y + vis.h / 2));
        }
      }
    }
  }
  if (clip.imageDataUrl) {
    const ann = await new Promise(resolve => {
      const el = new Image();
      el.onload = () => {
        const internal = lastInternalImageCopy &&
          el.naturalWidth === lastInternalImageCopy.pxW &&
          el.naturalHeight === lastInternalImageCopy.pxH
          ? { w: lastInternalImageCopy.ptW, h: lastInternalImageCopy.ptH } : null;
        const fit = fitImageInPage(el.naturalWidth, el.naturalHeight, dims, cx, cy, vis, internal);
        resolve(addAnn({ type: 'image', dataUrl: clip.imageDataUrl, ...fit }, pi));
      };
      el.onerror = () => resolve(null);
      el.src = clip.imageDataUrl;
    });
    if (ann) {
      selectPlacedImage(ann);
      status('已貼上圖片：拖曳移動，拉四角/四邊控制點調整大小（Shift+角點等比例）');
    }
    return ann;
  }
  const text = clip.text.trim();
  const ann = addAnn({ type: 'text', text, x: Math.max(36, cx - 150), yTop: cy + 40, w: 300, size: 14, color: '#000000', bg: null }, pi);
  status('已貼上文字，可拖曳移動、右鍵編輯');
  return ann;
}
let saveOptimizedRunning = false; /* #139 防重複點擊疊加產生 */
const actions = {
  calloutStyles: () => calloutStylesFlow(),
  stampGrid: () => stampGridFlow(),
  pasteClipboard: (pi, x, y) => pasteClipboardAt(pi, x, y),
  copyImage: () => copySelectedImage(),
  closeDoc: () => closeDoc(),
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
    /* #139：舊版先默默產生兩份 PDF 才跳窗，大文件要等很久，
       期間畫面毫無反應，看起來像按鈕壞掉（工具列與檔案選單
       兩入口共用此 handler，故一起無反應）。改為點擊立即
       顯示進度、先讓畫面畫出來再產生，失敗也跳窗講明。 */
    if (saveOptimizedRunning) { status('最佳化另存處理中，請稍候…'); return; }
    saveOptimizedRunning = true;
    status('最佳化另存：產生中…');
    showProgress('最佳化另存');
    setProgress(0.05, '產生一般版以比較大小…');
    try {
      await new Promise(r => setTimeout(r, 30)); /* 先繪出進度再吃 CPU */
      const normal = await buildOutput(null);
      if (progressCancelled) { status('最佳化另存已取消'); return; }
      setProgress(0.55, '產生最佳化版…');
      status('最佳化另存：產生最佳化版…');
      await new Promise(r => setTimeout(r, 30));
      const optimized = await buildOutput(null, { optimize: true });
      if (progressCancelled) { status('最佳化另存已取消'); return; }
      setProgress(1, '產生完成');
      hideProgress();
      const kb = b => (b.length / 1024).toFixed(0) + ' KB';
      const ok = await showModal('最佳化另存',
        '<p>一般另存：' + kb(normal) + '<br>最佳化後：' + kb(optimized) + '</p>' +
        '<p class="hint">最佳化使用物件串流壓縮並移除冗餘。按確定儲存最佳化版。</p>');
      if (!ok) { status('最佳化另存已取消'); return; }
      const saved = await window.api.savePdf(optimized, defaultSaveName('-最佳化'));
      status(saved ? '已儲存：' + saved : '已取消');
    } catch (err) {
      console.error(err);
      hideProgress();
      status('最佳化另存失敗：' + ((err && err.message) || err));
      await showModal('最佳化另存失敗',
        '<p>' + esc((err && err.message) || String(err)) + '</p>' +
        '<p class="hint">檔案尚未儲存。可以先用一般「另存新檔」，或把這段錯誤回報。</p>');
    } finally {
      hideProgress();
      saveOptimizedRunning = false;
    }
  },
  optimizeInfo: () => actions.saveOptimized(),
  print: () => { disarmDrawingTool(); return printDoc(); },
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
  createBlank: createBlankDocument,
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
  snapshotPage: () => snapshotWholePage(),
  copySel: async () => {
    if (!selection) {
      setTool('textsel');
      status('複製選取文字：請先在頁面上拖曳選取文字，再按一次複製（或 Ctrl+C）');
      return;
    }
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
      x: Math.min(r.x + r.w + 10, 400), y: r.y - 60, w: 190, h: 90, size: store.prefs.fieldFontSize || 12, color: '#d9b310' });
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
  /* #82 檢視模式明確切換（不 toggle）：點雙頁就是雙頁、點連續就是連續，
     重複點同一模式停在該模式，不跳回單頁。 */
  singlePage: () => setViewMode('single'),
  twoPage: () => setViewMode('two'),
  scrollPage: () => setViewMode('scroll'),
  twoScrollPage: () => setViewMode('two-scroll'),
  twoPageCover: () => {
    coverAlone = !coverAlone;
    const b = $('#btn-cover-alone');
    if (b) b.classList.toggle('active', coverAlone);
    if (viewMode === 'two') { if (fitMode) fitWidth(); else renderPage(); }
    if (viewMode === 'two-scroll' && window.ScrollView) window.ScrollView.setColumns(2);
    status('雙頁封面單獨顯示：' + (coverAlone ? '開（第 1 頁單獨，之後兩頁一組）' : '關'));
  },
  splitView: () => setViewMode('split'),
  splitOrient: () => {
    splitOrient = splitOrient === 'row' ? 'col' : 'row';
    if (viewMode !== 'split') { setViewMode('split'); return; }
    applySplitLayout();
    if (fitMode) fitWidth(); else renderPage();
    status('分割檢視：' + (splitOrient === 'row' ? '左右分割' : '上下分割'));
  },
  loupe: () => {
    /* #145：與其他滑鼠工具互斥（見 setTool），再按一次回選取工具 */
    if (tool === 'loupe') { setTool('select'); status('放大鏡已關閉'); }
    else { setTool('loupe'); status('放大鏡已開啟，滑鼠移到頁面上（其他工具已解除）'); }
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
    u.rate = window.V8Core ? window.V8Core.clampNum(store.prefs.readRate, 0.5, 2, 1) : 0.95;
    u.pitch = window.V8Core ? window.V8Core.clampNum(store.prefs.readPitch, 0.5, 2, 1) : 1;
    speechSynthesis.speak(u);
    status('朗讀中…');
  },
  readStop: () => { speechSynthesis.cancel(); status('已停止朗讀'); },
  dark: () => setTheme(true),
  light: () => setTheme(false),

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
    if (!a || !['image', 'imageedit', 'signature', 'stamp'].includes(a.type)) {
      setTool('editimage');
      await showModal('替換圖片', '<p>尚未選取圖片。已切換到「編輯既有圖片」工具：請先點頁面上的圖片選取它，再回來按「替換圖片」。</p>');
      status('替換圖片：請先點頁面圖片選取，再按替換圖片');
      return;
    }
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
    status('讀取頁面圖片清單中…');
    try {
      const page = await sources[pg.src].doc.getPage(pg.srcIndex + 1);
      const ops = await page.getOperatorList();
      const OPS = pdfjsLib.OPS;
      /* 不含 paintImageMaskXObject：那是圖片的透明遮罩，不是獨立圖片 */
      const paintFns = [OPS.paintImageXObject, OPS.paintInlineImageXObject,
        OPS.paintImageXObjectRepeat].filter(fn => fn != null);
      const refs = [], seenIds = new Set();
      ops.fnArray.forEach((fn, i) => {
        if (!paintFns.includes(fn)) return;
        const arg = (ops.argsArray[i] || [])[0];
        if (arg == null) return;
        /* inline image 的 arg 是圖片物件本身；XObject 是 id 字串（去重） */
        if (typeof arg === 'string') {
          if (seenIds.has(arg)) return;
          seenIds.add(arg);
        }
        refs.push(arg);
      });
      if (!refs.length) { status('本頁沒有內嵌圖片'); return; }
      const resolveImg = (ref) => new Promise(res => {
        if (ref && typeof ref === 'object') return res(ref);
        let done = false;
        const finish = v => { if (!done) { done = true; res(v || null); } };
        setTimeout(() => finish(null), 5000);
        try {
          const store = (page.commonObjs && page.commonObjs.has(ref))
            ? page.commonObjs : page.objs;
          store.get(ref, finish);
        } catch (e) { console.warn('擷取 get 例外', ref, e && e.message); finish(null); }
      });
      const items = [];
      let skipped = 0;
      for (let k = 0; k < refs.length; k++) {
        try {
          const img = await resolveImg(refs[k]);
          if (!img || !img.width || !img.height) { skipped++; console.warn('擷取略過：物件未解析', refs[k]); continue; }
          const canvas = document.createElement('canvas');
          canvas.width = img.width; canvas.height = img.height;
          const ctx = canvas.getContext('2d');
          /* pdf.js 在 Chromium 多回 ImageBitmap 且 data=null（#32 根因），
             必須先走 bitmap；沒有 bitmap 才讀像素資料 */
          if (img.bitmap) {
            ctx.drawImage(img.bitmap, 0, 0);
          } else if (img.data && img.data.length) {
            const srcData = img.data, total = img.width * img.height;
            const imageData = ctx.createImageData(img.width, img.height);
            if (img.kind === 1 && srcData.length < total) {
              /* GRAYSCALE_1BPP：每列 ceil(w/8) bytes 打包位元 */
              const rowBytes = Math.ceil(img.width / 8);
              for (let y = 0; y < img.height; y++)
                for (let x = 0; x < img.width; x++) {
                  const bit = (srcData[y * rowBytes + (x >> 3)] >> (7 - (x & 7))) & 1;
                  const v = bit ? 255 : 0, o = (y * img.width + x) * 4;
                  imageData.data[o] = imageData.data[o + 1] = imageData.data[o + 2] = v;
                  imageData.data[o + 3] = 255;
                }
            } else {
              const ch = Math.max(1, Math.round(srcData.length / total));
              for (let px = 0; px < total; px++) {
                const s = px * ch, o = px * 4;
                imageData.data[o] = srcData[s];
                imageData.data[o + 1] = ch > 1 ? srcData[s + 1] : srcData[s];
                imageData.data[o + 2] = ch > 2 ? srcData[s + 2] : srcData[s];
                imageData.data[o + 3] = ch > 3 ? srcData[s + 3] : 255;
              }
            }
            ctx.putImageData(imageData, 0, 0);
          } else { skipped++; console.warn('擷取略過：無 bitmap/data', img.width, img.height, img.kind); continue; }
          items.push({ canvas, w: img.width, h: img.height });
        } catch (e) { skipped++; console.warn('擷取略過：', e && e.message); }
      }
      if (!items.length) { status('圖片擷取失敗（格式不支援）'); return; }
      if (skipped) status('有 ' + skipped + ' 張圖片格式不支援已略過，其餘可擷取');
      /* 先列清單/縮圖與選項，確認後才選儲存資料夾；取消不跳資料夾 */
      const listHtml = items.map((it, i) =>
        '<label class="row" style="gap:8px;align-items:center">' +
        '<input type="checkbox" class="extract-pick" value="' + i + '" checked>' +
        '<img alt="" style="max-width:96px;max-height:64px;border:1px solid var(--border)" src="' +
        it.canvas.toDataURL('image/png') + '">' +
        '<span>圖片 ' + (i + 1) + '（' + it.w + '×' + it.h + '）</span></label>').join('');
      const ok = await showModal('擷取頁面圖片（第 ' + (current + 1) + ' 頁，共 ' + items.length + ' 張）',
        '<p class="hint">勾選要擷取的圖片，選格式後按「下一步：選擇儲存位置」。</p>' + listHtml +
        '<div class="row"><label>格式</label><select id="extract-format">' +
        '<option value="png">PNG</option><option value="jpg">JPG</option></select></div>',
        '下一步：選擇儲存位置');
      if (!ok) { status('已取消擷取'); return; }
      const picked = [...document.querySelectorAll('.extract-pick:checked')].map(el => Number(el.value));
      const fmtEl = document.querySelector('#extract-format');
      const fmt = fmtEl ? fmtEl.value : 'png';
      if (!picked.length) { status('未勾選任何圖片，已取消擷取'); return; }
      const folder = await window.api.chooseFolder('選擇儲存圖片的資料夾');
      if (!folder) { status('已取消選擇儲存位置'); return; }
      const files = picked.map(i => ({
        name: '第' + (current + 1) + '頁-圖片' + (i + 1) + '.' + fmt,
        bytes: dataUrlToBytes(items[i].canvas.toDataURL(fmt === 'jpg' ? 'image/jpeg' : 'image/png', 0.92))
      }));
      const saved = await window.api.saveToFolder(folder, files);
      status('已擷取 ' + ((saved && saved.length) || files.length) + ' 張圖片到 ' + folder);
    } catch (err) { status('擷取圖片失敗：' + ((err && err.message) || err || '未知錯誤')); }
  },

  /* 註解 */
  sign: signatureFlow,
  image: imageFlow,
  customStamp: async () => {
    let pickedImage = null;
    /* onShow 綁定：從圖章格狀視窗點「＋自訂圖章」進來時本視窗會排隊，
       立刻綁會綁不到 #cs-image（死按鈕），顯示後綁才正確（#156 審查同類）。 */
    const ok = await showModal('自訂圖章',
      '<div class="row"><label>圖章文字</label><input id="cs-text" type="text" placeholder="如：{姓名} 已核准 {日期}"></div>' +
      '<p class="hint">可用占位符 {日期} {時間} {姓名}，蓋章時自動填入。姓名在「工具 → 偏好設定」設定。</p>' +
      '<div class="row"><label>或用圖片圖章</label><button id="cs-image" type="button">選擇圖片…</button></div>' +
      '<div class="hint" id="cs-list">' + (store.stamps || []).map((s, i) => (i + 1) + '. ' + esc(s.text || '圖片圖章')).join('<br>') + '</div>',
      undefined, () => {
        const imgBtn = $('#cs-image');
        if (imgBtn) imgBtn.addEventListener('click', async () => {
          const img = await window.api.openImage();
          if (img) { pickedImage = img.dataUrl; imgBtn.textContent = '已選圖片：' + img.name; }
        });
      });
    if (!ok) return;
    if (pickedImage) {
      store.stamps = (store.stamps || []).concat([{ dataUrl: pickedImage }]);
      await window.api.storeSet({ stamps: store.stamps });
      refreshStampOptions();
      $('#opt-stamp').value = 'custom:' + (store.stamps.length - 1);
      syncStampLabel();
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
    syncStampLabel();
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
    styleClipboard = { color: a.color, opacity: a.opacity, lineWidth: a.lineWidth, size: a.size, bold: a.bold, align: a.align, bg: a.bg, fill: a.fill || null, fillOpacity: a.fillOpacity, arrowStyle: a.arrowStyle, arrowSize: a.arrowSize, leaderStyle: a.leaderStyle };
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
  // 跨頁選取逐頁各建一個標記（同一步 Undo），不只標第一頁
  const segs = selection.pageRects && selection.pageRects.length
    ? selection.pageRects : [{ page: selection.page, rects: selection.rects, text: selection.text }];
  if (segs[0].page !== current) { goPage(segs[0].page); }
  pushHistory();
  segs.forEach(seg => {
    const ann = { type, rects: seg.rects, color: type === 'highlight' ? '#ffee58' : o.color,
      lineWidth: o.lineWidth, opacity: o.opacity,
      text: (seg.text || selection.text).slice(0, 80), id: uid++ };
    pages[seg.page].anns.push(ann);
    selectedId = ann.id;
  });
  drawOverlay(); buildAnnotList(); updateProps();
  if (window.ScrollView) window.ScrollView.refreshAnns();
  status('已標記選取文字' + (segs.length > 1 ? '（跨 ' + segs.length + ' 頁）' : ''));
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
  if (!sel) return;
  const current = sel.value;
  sel.innerHTML = '';
  if (window.StampCore) {
    window.StampCore.CATEGORIES.forEach(cat => {
      const group = document.createElement('optgroup');
      group.label = cat;
      window.StampCore.STAMPS.filter(st => st.category === cat).forEach(st => {
        const op = document.createElement('option');
        op.value = st.id; op.textContent = st.label;
        group.appendChild(op);
      });
      sel.appendChild(group);
    });
  }
  (store.stamps || []).forEach((s, i) => {
    const op = document.createElement('option');
    op.value = 'custom:' + i;
    op.dataset.custom = '1';
    op.textContent = '自訂：' + (s.text || '圖片圖章').slice(0, 16);
    sel.appendChild(op);
  });
  const legacy = window.StampCore && window.StampCore.byId(current);
  sel.value = Array.from(sel.options).some(o => o.value === current)
    ? current : (legacy ? legacy.id : 'approved');
  syncStampLabel();
}

Object.assign(actions, {
  /* 組織 */
  rotate: () => pageOp(() => { curPage().rot = ((curPage().rot || 0) + 90) % 360; }, '本頁已順時針旋轉 90 度'),
  rotateCCW: () => pageOp(() => { curPage().rot = ((curPage().rot || 0) + 270) % 360; }, '本頁已逆時針旋轉 90 度'),
  rotateRange: async () => {
    if (!needDoc()) return;
    const idx = await rangeModal('旋轉頁面範圍');
    if (!idx) return;
    pageOp(() => idx.forEach(i => { pages[i].rot = ((pages[i].rot || 0) + 90) % 360; }),
      '已旋轉 ' + idx.length + ' 頁');
  },
  /* 新增空白頁：at=插在此頁之後（縮圖右鍵傳該頁，省略=目前頁）；
     kind 省略用偏好尺寸，'custom' 跳尺寸對話框，其餘為 PAGE_SIZES kind/'same' */
  blank: async (at, kind) => {
    if (!needDoc()) return;
    const after = at == null ? current : Math.max(0, Math.min(pages.length - 1, at));
    let sz;
    if (kind === 'custom') {
      sz = await askPageSize('新增空白頁', { allowSame: true, at: after, defaultKind: 'custom' });
      if (!sz) return;
    } else {
      const vs = pageViewSize(pages[after]);
      sz = window.V8Core.blankPageSize(kind || store.prefs.newPageSize, vs.baseW, vs.baseH);
    }
    pageOp(() => {
      pages.splice(after + 1, 0, { id: uid++, src: -1, srcIndex: -1, blank: true, w: sz.w, h: sz.h, rot: 0, anns: [] });
      current = after + 1;
    }, '已在第 ' + (after + 1) + ' 頁後插入空白頁');
  },
  insertImageAt: async (at) => {
    if (!needDoc()) return;
    const after = at == null ? current : Math.max(0, Math.min(pages.length - 1, at));
    const files = await window.api.openFiles({ title: '選擇圖片（可多選，每張一頁）', multi: true,
      filters: [{ name: '圖片', extensions: ['png', 'jpg', 'jpeg'] }] });
    if (!files || !files.length) return;
    const newPages = await imagesToPages(files);
    pushHistory();
    pages.splice(after + 1, 0, ...newPages);
    current = after + 1;
    refreshAll(); buildAnnotList(); updateProps();
    status('已在第 ' + (after + 1) + ' 頁後插入 ' + newPages.length + ' 張圖片頁面');
  },
  insertPdfAt: async (at) => {
    if (!needDoc()) return;
    const after = at == null ? current : Math.max(0, Math.min(pages.length - 1, at));
    const files = await window.api.openPdf(true);
    if (!files || !files.length) return;
    await mergeDocuments(files, after + 1);
    current = Math.min(pages.length - 1, after + 1);
    refreshAll();
    status('已在第 ' + (after + 1) + ' 頁後插入 PDF，目前共 ' + pages.length + ' 頁');
  },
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
    const bmZoom = window.V8Core.bookmarkZoomValue(store.prefs.bookmarkZoom, scale);
    extras.bookmarks.push(Object.assign({ title: $('#bm-title').value || '書籤', page: current,
      depth: parseInt($('#bm-depth').value, 10) }, bmZoom ? { zoom: bmZoom } : {}));
    extras.bookmarks.sort((a, b) => a.page - b.page);
    renderOutline();
    showSide('outline');
    status('書籤已新增，另存時寫入 PDF 大綱');
  },
  // #43 右鍵「加入書籤」：選取文字為標題（截斷 60 字）、指向選取頁與位置；無選取則第 N 頁
  addBookmarkFromSelection: (fallback) => {
    if (!needDoc()) return;
    const sel = selection && selection.text && selection.text.trim() ? selection : null;
    let title, page, y = null;
    if (sel) {
      title = sel.text.replace(/\s+/g, ' ').trim();
      if (title.length > 60) title = title.slice(0, 60) + '…';
      page = sel.page;
      if (sel.rects && sel.rects.length) y = sel.rects[0].y + sel.rects[0].h;
    } else {
      page = fallback && fallback.page != null ? fallback.page : current;
      if (fallback && fallback.y != null) y = fallback.y;
      title = '第 ' + (page + 1) + ' 頁';
    }
    pushHistory();
    extras.bookmarks = extras.bookmarks || [];
    const bm = y != null ? { title, page, depth: 0, y } : { title, page, depth: 0 };
    const bmZoom2 = window.V8Core.bookmarkZoomValue(store.prefs.bookmarkZoom, scale);
    if (bmZoom2) bm.zoom = bmZoom2;
    extras.bookmarks.push(bm);
    extras.bookmarks.sort((a, b) => (a.page - b.page) || ((b.y || 0) - (a.y || 0)));
    selectedBookmark = extras.bookmarks.indexOf(bm);
    renderOutline();
    showSide('outline');
    status('書籤已加入：「' + title + '」（第 ' + (page + 1) + ' 頁），另存時寫入 PDF 大綱');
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
    selectedBookmark = -1; selectedBookmarks.clear(); bookmarkAnchor = -1;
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
      algorithm: (store.prefs && store.prefs.encryptMethod) || 'AES-256',
      userPassword, ownerPassword: $('#enc-owner').value || userPassword,
      permissions: { print: $('#enc-print').checked, modify: $('#enc-modify').checked,
        copy: $('#enc-copy').checked, annotate: $('#enc-annot').checked }
    }));
  },
  signDigital: async () => {
    if (!needDoc()) return;
    const ok = await showModal('數位簽章另存（自簽憑證）',
      '<div class="row"><label>簽署人姓名</label><input id="ds-name" type="text" value="' + escapeAttr((store.prefs && (store.prefs.signerName || store.prefs.author)) || '') + '"></div>' +
      '<div class="row"><label>簽署原因</label><input id="ds-reason" type="text" value="核准文件"></div>' +
      '<div class="row"><label>地點</label><input id="ds-loc" type="text" value="台灣"></div>' +
      '<p class="hint">使用自簽憑證簽署：可驗證文件未被竄改，但憑證非第三方 CA 核發，閱讀器會顯示「簽署者身分未驗證」。</p>');
    if (!ok) return;
    store.prefs = store.prefs || {};
    store.prefs.signerName = $('#ds-name').value.trim(); // 記住簽署人，下次預填（偏好 signerName）
    try { await window.api.storeSet({ prefs: store.prefs }); } catch (e) { /* ignore */ }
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
let ocrOpts = { deskew: true, contrast: true, binarize: false, upscale: 1, prefInit: false };
async function ocrOptionsFlow() {
  if (!ocrOpts.prefInit) { // 首次以偏好設定為預設
    ocrOpts.prefInit = true;
    const pre = !store.prefs || store.prefs.ocrPreprocess !== false;
    ocrOpts.contrast = pre; ocrOpts.deskew = pre;
  }
  const ok = await showModal('OCR 選項（開源 Tesseract，非商業 OCR 引擎）',
    '<div class="row"><label>自動去歪斜</label><input id="ocr-deskew" type="checkbox" ' + (ocrOpts.deskew ? 'checked' : '') + '></div>' +
    '<div class="row"><label>對比拉伸</label><input id="ocr-contrast" type="checkbox" ' + (ocrOpts.contrast ? 'checked' : '') + '></div>' +
    '<div class="row"><label>二值化（掃描件）</label><input id="ocr-bin" type="checkbox" ' + (ocrOpts.binarize ? 'checked' : '') + '></div>' +
    '<div class="row"><label>放大倍率</label><select id="ocr-up"><option value="1">1x（300dpi）</option><option value="1.5">1.5x</option><option value="2">2x（小字）</option></select></div>' +
    '<p class="hint">語言與 DPI 依偏好設定（目前：' + esc((store.prefs && store.prefs.ocrLang) || 'chi_tra+eng') + ' / ' + ((store.prefs && store.prefs.ocrDpi) || 300) + ' DPI）。前處理在辨識前套用，座標會換算回原頁。</p>');
  if (!ok) return false;
  ocrOpts = { deskew: $('#ocr-deskew').checked, contrast: $('#ocr-contrast').checked,
    binarize: $('#ocr-bin').checked, upscale: parseFloat($('#ocr-up').value) || 1 };
  return true;
}
async function ocrPages(indices) {
  if (!needDoc()) return;
  if (!(await ocrOptionsFlow())) return;
  showProgress('OCR 文字辨識（' + ((store.prefs && store.prefs.ocrLang) || 'chi_tra+eng') + '）');
  setProgress(0, '啟動辨識引擎…');
  let cancelled = false;
  $('#progress-cancel').onclick = async () => {
    cancelled = true;
    try { await window.api.ocrCancel(); } catch (e) { /* ignore */ }
  };
  try {
    await window.api.ocrStart((store.prefs && store.prefs.ocrLang) || 'chi_tra+eng');
    pushHistory();
    for (let k = 0; k < indices.length; k++) {
      if (cancelled || progressCancelled) break;
      const i = indices[k];
      const pg = pages[i];
      setProgress(k / indices.length, '辨識第 ' + (i + 1) + ' 頁（' + (k + 1) + '/' + indices.length + '）…');
      const renderScale = Math.max(72, Math.min(600, (store.prefs && store.prefs.ocrDpi) || 300)) / 72;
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
  cadToPdf: async () => {
    const files = await window.api.openFiles({ title: '選擇 CAD 圖檔（DXF / DWG）', multi: false,
      filters: [{ name: 'CAD 圖檔', extensions: ['dxf', 'dwg'] }] });
    if (!files.length) return;
    const f = files[0];
    const ext = (f.name.split('.').pop() || '').toLowerCase();
    status('讀取 CAD 圖檔中：' + f.name);
    try {
      let parsed;
      if (ext === 'dwg') {
        const AcadTs = await loadAcadTs();
        parsed = window.DxfCore.dwgBytesToEntities(AcadTs, f.bytes);
      } else {
        parsed = window.DxfCore.parseDxf(new TextDecoder('utf-8').decode(f.bytes));
      }
      if (!parsed.entities.length) {
        await showModal('CAD 轉 PDF', '<p>這份圖檔沒有可轉換的圖元（可能只有不支援的物件，或圖面在圖紙空間）。</p>' +
          '<p class="hint">支援：線、多段線、圓、弧、橢圓、點、文字、圖塊插入；DWG 版本 ' + window.DxfCore.DWG_VERSIONS + '。</p>');
        status('CAD 轉 PDF：無可轉換圖元');
        return;
      }
      if (!fontBytes) { try { fontBytes = await window.api.readFont(); } catch (e) { /* ignore */ } }
      const bytes = await window.DxfCore.entitiesToPdf(window.PDFLib, parsed.entities,
        { title: f.name.replace(/\.(dxf|dwg)$/i, ''), fontBytes, fontkit: window.fontkit });
      await openDocument(f.name.replace(/\.(dxf|dwg)$/i, '.pdf'), bytes, null, true);
      const skipped = parsed.skipped ? Object.entries(parsed.skipped).map(([k, v]) => k + '×' + v).join('、') : '';
      status('已轉換 ' + f.name + '：' + parsed.entities.length + ' 個圖元' +
        (parsed.version ? '（DWG ' + parsed.version + '）' : '') +
        (skipped ? '；略過不支援物件：' + skipped : ''));
    } catch (err) {
      await showModal('CAD 轉 PDF 失敗', '<p>' + esc(err.message) + '</p>' +
        '<p class="hint">DWG 支援版本 ' + window.DxfCore.DWG_VERSIONS +
        '；較新版本、加密或損壞的圖檔可能無法讀取，可先在 CAD 軟體另存為 DXF 或較舊版 DWG 再試。</p>');
      status('CAD 轉 PDF 失敗：' + err.message);
    }
  },
  pdfToCad: async () => {
    if (!needDoc()) return;
    const ok = await showModal('PDF 轉 CAD（DXF / DWG）',
      '<div class="row"><label>輸出格式</label><select id="cad-fmt">' +
      '<option value="dxf">DXF（通用交換格式）</option><option value="dwg">DWG（R2018）</option></select></div>' +
      '<div class="row"><label>頁面範圍</label><input id="cad-range" type="text" value="1-' + pages.length + '"></div>' +
      '<p class="hint">抽取 PDF 向量路徑與文字，向量/文字分圖層、多頁上下排列。掃描圖（圖片）沒有向量，無法轉成可編輯線條。</p>');
    if (!ok) return;
    const fmt = $('#cad-fmt').value;
    const idx = Core2.parsePageRange($('#cad-range').value, pages.length);
    if (!idx.length) return;
    status('抽取向量中…');
    try {
      let entities = [], totalPaths = 0, totalImages = 0, yOffset = 0;
      for (const i of idx) {
        const pg = pages[i];
        if (pg.blank || pg.imageDataUrl) { totalImages++; continue; }
        const page = await sources[pg.src].doc.getPage(pg.srcIndex + 1);
        const vp = page.getViewport({ scale: 1 });
        const ops = await page.getOperatorList();
        const vec = window.DxfCore.extractPdfVectors(ops, pdfjsLib.OPS);
        totalPaths += vec.paths.length; totalImages += vec.images;
        const { items } = await pageText(pg);
        entities = entities.concat(window.DxfCore.pdfPageToEntities(vec, items, i, yOffset));
        yOffset -= (vp.height + 50);
      }
      if (!totalPaths) {
        await showModal('PDF 轉 CAD', '<p>選取頁面沒有向量路徑' +
          (totalImages ? '，只有圖片（掃描圖）' : '') +
          '，無法轉成可編輯的 CAD 線條。</p><p class="hint">掃描圖請先 OCR 或重新描圖；向量型 PDF（CAD 出圖、繪圖軟體匯出）才能轉換。</p>');
        status('PDF 轉 CAD：無向量，已取消');
        return;
      }
      let bytes;
      if (fmt === 'dwg') {
        const AcadTs = await loadAcadTs();
        bytes = window.DxfCore.entitiesToDwgBytes(AcadTs, entities);
      } else {
        bytes = new TextEncoder().encode(window.DxfCore.entitiesToDxf(entities));
      }
      const saved = await window.api.saveFile(bytes, defaultSaveName('').replace(/\.pdf$/, '.' + fmt));
      status(saved ? '已轉出 ' + fmt.toUpperCase() + '：' + entities.length + ' 個圖元（向量 ' + totalPaths + ' 條）→ ' + saved : '已取消');
    } catch (err) {
      status('PDF 轉 CAD 失敗：' + err.message);
    }
  },
  exportImages: async () => {
    if (!needDoc()) return;
    const ok = await showModal('匯出頁面圖片',
      '<div class="row"><label>格式</label><select id="ei-fmt"><option value="png"' + (store.prefs.exportFormat === 'jpeg' ? '' : ' selected') + '>PNG</option><option value="jpeg"' + (store.prefs.exportFormat === 'jpeg' ? ' selected' : '') + '>JPG</option></select></div>' +
      '<div class="row"><label>解析度 dpi</label><input id="ei-dpi" type="number" value="' + (store.prefs.exportDpi || 200) + '" min="72" max="400"></div>' +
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
    if (store.prefs && store.prefs.jsEnabled === false) {
      status('文件 JavaScript 已在偏好設定停用'); return;
    }
    const ok = await showModal('JavaScript 主控台（受限子集）',
      '<p class="hint">可用物件：doc.numPages、doc.page、doc.title、app.alert(msg)、console.log。無法存取檔案系統。</p>' +
      '<textarea id="js-code" rows="6">console.log("頁數：" + doc.numPages);</textarea>' +
      '<div id="js-out" class="hint"></div>', '執行');
    if (!ok) return;
    const docApi = { numPages: pages.length, page: current + 1, title: metadata.title };
    try {
      const logsAll = window.V8Core.evalDocScript($('#js-code').value, docApi);
      const logCap = Math.max(1, (store.prefs && store.prefs.jsConsoleLimit) || 200);
      const logs = logsAll.slice(0, logCap)
        .concat(logsAll.length > logCap ? ['…（輸出超過上限 ' + logCap + ' 行，已截斷）'] : []);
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
    disarmDrawingTool();
    const ok = await showModal('偏好設定',
      '<div class="row"><label>您的姓名</label><input id="pref-author" type="text" value="' + escapeAttr(store.prefs.author || '') + '" placeholder="用於圖章 {姓名} 與註解作者"></div>' +
      '<div class="row"><label>深色模式</label><input id="pref-dark" type="checkbox" ' + (store.prefs.dark ? 'checked' : '') + '></div>');
    if (!ok) return;
    store.prefs.author = $('#pref-author').value.trim();
    store.prefs.dark = $('#pref-dark').checked;
    document.body.classList.toggle('dark', store.prefs.dark);
    syncThemeButtons();
    await window.api.storeSet({ prefs: store.prefs });
    status('偏好設定已儲存');
  },
  about: async () => {
    await showModal('關於 PWD-Editor v12.10.25',
      '<p>PWD-Editor（PingtungWanDan PDF Editor），原創開發的離線 PDF 編輯器，繁體中文介面。</p>' +
      '<p class="hint">完整功能對照表請看 ZIP 裡的「功能對照表.txt」，逐項標示已完成／部分完成／未完成。' +
      'OCR 使用開源 Tesseract（繁中+英文），準確率可能低於商業引擎。AI 助理依需求不做。</p>');
  }
});

/* ---------- UI 綁定 ---------- */
function showSide(name) {
  if (['ai', 'search', 'outline'].includes(name)) disarmDrawingTool();
  $$('#side-tabs button, #side-tabs2 button').forEach(b => b.classList.toggle('active', b.dataset.side === name));
  $$('.side-pane').forEach(p => p.classList.toggle('active', p.id === 'side-' + name));
  if (name === 'annots') buildAnnotList();
  if (name === 'attach' || name === 'layers') buildAttachPanel();
}
function bindUI() {
  $$('.tab').forEach(tab => tab.addEventListener('click', () => {
    $$('.tab').forEach(t => t.classList.toggle('active', t === tab));
    $$('.panel').forEach(p => p.classList.toggle('active', p.dataset.panel === tab.dataset.tab));
  }));
  $$('#side-tabs button, #side-tabs2 button').forEach(b => b.addEventListener('click', () => showSide(b.dataset.side)));
  $$('.tool').forEach(b => b.addEventListener('click', () => {
    setTool(b.dataset.tool);
    /* #149 標註框按鈕：跳格狀樣式預覽，點選樣式後即以該樣式標註；
       直接關閉樣式庫則保留標註工具（原行為）。 */
    if (b.id === 'btn-callout') calloutStylesFlow();
  }));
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
    const warnMB = (store.prefs && store.prefs.attachWarnSize) || 0;
    const big = warnMB > 0 ? files.filter(f => (f.bytes ? f.bytes.length : 0) > warnMB * 1024 * 1024) : [];
    if (big.length) {
      const okBig = await showModal('附件過大警告',
        '<p>' + big.map(f => esc(f.name) + '（' + (f.bytes.length / 1048576).toFixed(1) + ' MB）').join('<br>') +
        '</p><p>超過偏好設定警告門檻 ' + warnMB + ' MB，仍要嵌入嗎？</p>');
      if (!okBig) return;
    }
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
      else if (k === 'c' && selectedAnn() && selectedAnn().dataUrl) {
        e.preventDefault(); copySelectedImage();
      }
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
  bindDocTabNew();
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
  syncThemeButtons();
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
  get activeDocId() { const d = docs[activeDoc];
    if (!d) return null; if (!d._docId) d._docId = 'doc-' + (uid++); return d._docId; },
  get activeDocName() { return docs[activeDoc] ? docs[activeDoc].name : ''; },
  status, showModal, needDoc, goPage, setScale, buildOutput, saveAs, fitWidth, fitPage,
  openDocument, pushHistory, buildAnnotList, buildFormPanel, renderPage,
  drawOverlay, esc, escapeAttr, defaultSaveName, renderFormLayer,
  getFontBytes: async () => { if (!fontBytes) fontBytes = await window.api.readFont(); return fontBytes; },
  addAnn, setTool, disarmDrawingTool, syncThemeButtons, syncStampLabel, refreshAll, buildThumbs, refreshThumb, renderOutline, closeDoc, showWelcome,
  setCurrent: (i) => { current = i; },
  get tool() { return tool; },
  get selectedId() { return selectedId; },
  set selectedId(v) { selectedId = v; },
  get multiSel() { return multiSel; },
  get undoStack() { return undoStack; },
  get actions() { return actions; },
  deleteSelected, updateProps, applyArrowStyle: (v) => setArrowStyle(v),
  pageText, pdfToView, viewToPdf, getTextLines, buildTextLines, clearTextSelection, selectAllText,
  caretFromPoint, selectionFromCarets, selectionAcrossPages, setTextSelection,
  get selection() { return selection; },
  get curDims() { return curDims; },
  newId: () => uid++,
  saveDocState, switchDoc, renderDocTabs, buildThumbs, buildFormPanel, buildAttachPanel,
  updateProps, showSide, renderPageToCanvas, pageViewSize, loadImage,
  get selectedBookmark() { return selectedBookmark; },
  set selectedBookmark(v) { selectedBookmark = v; },
  get selectedBookmarks() { return [...selectedBookmarks]; },
  setScaleValue: (v) => { scale = v; fitMode = null; },
  setFitMode: (v) => { fitMode = v; },
  get fitMode() { return fitMode; },
  restoreView, fitW: fitWidth, fitP: fitPage,
  setExtrasBookmarks: (bms) => { extras.bookmarks = bms; },
  loadSource, markDirty, markClean, showProgress, setProgress, hideProgress,
  get viewMode() { return viewMode; },
  setViewMode, syncViewModeButtons, secondPageIndex,
  // #82 連續模式狀態：進入即記 scroll（不再記 single），離開由呼叫端指定目標模式
  enterScrollModeState: (columns) => { viewMode = columns === 2 ? 'two-scroll' : 'scroll'; viewModeGen++;
    const pane = $('#split-pane');
    if (pane) { pane.hidden = true; const d = $('#split-divider'); if (d) d.hidden = true; }
    const h2 = $('#page-holder2'); if (h2) $('#viewer').appendChild(h2);
    applySplitLayout(); syncViewModeButtons(); },
  leaveScrollModeState: (nextMode) => {
    if (['single', 'two', 'scroll', 'two-scroll', 'split'].includes(nextMode)) { viewMode = nextMode; viewModeGen++; }
    syncViewModeButtons(); },
  get viewModeGen() { return viewModeGen; },
  get splitPage() { return splitPage; },
  get splitContinuous() { return splitContinuous; }, setSplitContinuous,
  get coverAlone() { return coverAlone; },
  opts, addAnnToPage: (ann, i) => addAnn(ann, i),
  addAnnNoHistory: (ann, i) => addAnn(ann, i, { noHistory: true }),
  snapshotState: () => snapshot(), restoreState: (j) => restore(j),
  altCreateAnn, altClickAnn, drawAnnsToCanvas, viewToPdfAlt, hitTestPage, hitCalloutBox,
  get calloutStyleName() { return calloutStyleName; },
  editTextAt, inlineEditAt, inlineNewText, inlineCoverAt, inlineEditAnn, pdfToViewAlt, createFieldFlow, textModal, stampText, annBBox, translateAnn,
  get pendingPlace() { return pendingPlace; },
  get splitOrient() { return splitOrient; },
  get coverAlone() { return coverAlone; }
};
init();
