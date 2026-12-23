/* 繁中 PDF 編輯器 v9 介面層：校對工具、自由螢光、混色模式入口、
   寄送 Email、ICC 色彩管理、自訂快捷鍵、順序/標籤/3D/拼字窗格。
   純邏輯在 src/v9-core.js。圖示沿用既有原創 SVG。 */
const B = window.AppBridge;
const V9 = window.V9Core;
const $ = (s) => document.querySelector(s);
const esc = (s) => B.esc(s);

function rbBtn(act, icon, label, title, tool) {
  return '<button class="rb-sm' + (tool ? ' tool' : '') + '"' +
    (tool ? ' data-tool="' + tool + '"' : ' data-act="' + act + '"') +
    ' title="' + esc(title || label) + '"><svg class="ic" aria-hidden="true"><use href="#' +
    icon + '"/></svg><span class="rb-label">' + esc(label) + '</span></button>';
}
function addGroup(panel, label, innerHtml) {
  const p = document.querySelector('.panel[data-panel="' + panel + '"]');
  if (!p) return null;
  const g = document.createElement('div');
  g.className = 'group v9-group';
  g.innerHTML = '<div class="group-body">' + innerHtml + '</div><div class="glabel">' +
    esc(label) + '</div>';
  p.appendChild(g);
  g.querySelectorAll('.tool').forEach(b =>
    b.addEventListener('click', () => B.setTool(b.dataset.tool)));
  return g;
}

/* ---------- Ribbon 入口 ---------- */
addGroup('comment', '校對工具',
  '<div class="rb-col">' +
  rbBtn(null, 'i-typewriter', '插入文字', '校對：插入文字（點插入位置）', 'proofInsert') +
  rbBtn(null, 'i-edittext', '取代文字', '校對：取代文字（拖曳框選原文）', 'proofReplace') +
  rbBtn(null, 'i-trash', '刪除文字', '校對：刪除文字（拖曳框選）', 'proofDelete') +
  '</div><div class="rb-col">' +
  rbBtn(null, 'i-check', '修正文字', '校對：修正文字（拖曳框選）', 'proofCorrect') +
  rbBtn(null, 'i-hl', '自由螢光', '自由螢光（自由拖曳塗抹，不限選字）', 'freehighlight') +
  '</div>');
addGroup('review', '窗格',
  '<div class="rb-col">' +
  rbBtn('v9SpellPane', 'i-spell', '拼字窗格', '拼字檢查窗格') +
  rbBtn('v9OrderPane', 'i-list', '順序窗格', '閱讀順序窗格') +
  rbBtn('v9TagsPane', 'i-tag', '標籤窗格', '標籤（無障礙結構）窗格') +
  '</div><div class="rb-col">' +
  rbBtn('v9Model3dPane', 'i-cube', '3D 模型樹', '3D 模型樹窗格') +
  '</div>');
addGroup('share', '寄送',
  '<div class="rb-col">' +
  rbBtn('v9Email', 'i-email', '寄送 Email', '以系統郵件程式寄送目前文件') +
  rbBtn('portfolioPrint', 'i-print', '作品集列印', '封面＋PDF 附件合併成列印用 PDF') +
  '</div>');
addGroup('convert', '色彩',
  '<div class="rb-col">' +
  rbBtn('v9Icc', 'i-palette', 'ICC 色彩管理', 'ICC 設定檔/輸出意圖管理') +
  '</div>');
addGroup('view', '初始檢視',
  '<div class="rb-col">' +
  rbBtn('initialView', 'i-present', '初始檢視', '文件開啟頁面/縮放/窗格（ViewerPreferences）') +
  rbBtn('articleThreads', 'i-threads', '文章串', '檢視/建立文章串（Threads）') +
  '</div>');
addGroup('help', '自訂',
  '<div class="rb-col">' +
  rbBtn('v9Shortcuts', 'i-keyboard', '自訂快捷鍵', '重新指派快捷鍵') +
  '</div>');

/* ---------- 左窗格（順序/標籤/3D/拼字） ---------- */
const PANES = [
  ['order', '順序', 'i-list', '閱讀順序窗格'],
  ['tags', '標籤', 'i-tag', '標籤窗格'],
  ['model3d', '3D', 'i-cube', '3D 模型樹窗格'],
  ['spell', '拼字', 'i-spell', '拼字檢查窗格']
];
const rail = $('#side-tabs');
const sideBody = $('#side-body');
PANES.forEach(([name, label, icon, title]) => {
  const btn = document.createElement('button');
  btn.dataset.side = name;
  btn.title = title;
  btn.innerHTML = '<svg class="ic ic-rail" aria-hidden="true"><use href="#' + icon +
    '"/></svg><span>' + label + '</span>';
  btn.addEventListener('click', () => { B.showSide(name); refreshPane(name); });
  rail.appendChild(btn);
  const pane = document.createElement('div');
  pane.id = 'side-' + name;
  pane.className = 'side-pane';
  pane.innerHTML = '<div class="pad" id="' + name + '-pane-body">' +
    '<p class="hint">開啟 PDF 後顯示。</p></div>';
  sideBody.appendChild(pane);
});
function openPane(name) {
  document.querySelector('#sidebar').classList.remove('pane-collapsed');
  B.showSide(name);
  const titles = { order: '順序', tags: '標籤', model3d: '3D 模型樹', spell: '拼字檢查' };
  $('#pane-title').textContent = titles[name] || name;
  refreshPane(name);
}
function refreshPane(name) {
  if (name === 'order') buildOrderPane();
  else if (name === 'tags') buildTagsPane();
  else if (name === 'model3d') buildModel3dPane();
  else if (name === 'spell') buildSpellPane();
}

/* ---------- 校對工具 / 自由螢光（overlay 拖曳） ---------- */
let v9Drag = null;
function overlayPdfPos(e) {
  const r = $('#overlay').getBoundingClientRect();
  return B.viewToPdf(e.clientX - r.left, e.clientY - r.top);
}
function toolOpts() {
  return {
    color: $('#opt-color').value,
    size: parseInt($('#opt-size').value, 10) || 14,
    lineWidth: parseInt($('#opt-linewidth').value, 10) || 2,
    opacity: (parseInt($('#opt-opacity').value, 10) || 100) / 100
  };
}
$('#overlay').addEventListener('pointerdown', (e) => {
  const t = B.tool;
  if (!B.pages.length || e.button !== 0) return;
  if (!['proofInsert', 'proofReplace', 'proofDelete', 'proofCorrect', 'freehighlight'].includes(t)) return;
  e.stopPropagation(); e.preventDefault();
  const [px, py] = overlayPdfPos(e);
  v9Drag = { tool: t, start: [px, py], points: [[px, py]] };
  $('#overlay').setPointerCapture(e.pointerId);
}, true);
$('#overlay').addEventListener('pointermove', (e) => {
  if (!v9Drag) return;
  const [px, py] = overlayPdfPos(e);
  const last = v9Drag.points[v9Drag.points.length - 1];
  if (Math.hypot(px - last[0], py - last[1]) > 2) v9Drag.points.push([px, py]);
  v9Drag.end = [px, py];
}, true);
$('#overlay').addEventListener('pointerup', async (e) => {
  if (!v9Drag) return;
  const d = v9Drag; v9Drag = null;
  const o = toolOpts();
  const [x0, y0] = d.start;
  const [x1, y1] = d.end || d.start;
  const rect = { x: Math.min(x0, x1), y: Math.min(y0, y1),
    w: Math.max(8, Math.abs(x1 - x0)), h: Math.max(10, Math.abs(y1 - y0)) };
  if (d.tool === 'freehighlight') {
    if (d.points.length < 2) { B.status('自由螢光：按住拖曳塗抹要標記的區域'); return; }
    B.addAnn({ type: 'freehighlight', points: d.points,
      color: o.color === '#d32f2f' ? '#ffee58' : o.color,
      lineWidth: Math.max(8, o.lineWidth * 6), opacity: o.opacity,
      blendMode: 'Multiply' });
    B.status('已加自由螢光（混色：色彩增值，可在屬性面板改）');
    return;
  }
  const sub = { proofInsert: 'insert', proofReplace: 'replace',
    proofDelete: 'delete', proofCorrect: 'correct' }[d.tool];
  let text = '';
  if (sub !== 'delete') {
    const titles = { insert: '校對：插入文字', replace: '校對：取代文字', correct: '校對：修正文字' };
    const ok = await B.showModal(titles[sub],
      '<div class="row"><label>' + (sub === 'insert' ? '要插入的文字' : '改成') +
      '</label><input id="v9-proof-text" type="text" placeholder="輸入文字"></div>' +
      '<p class="hint">標記會寫在頁面上，另存時一併輸出；原文不會被改動。</p>');
    if (!ok) return;
    text = $('#v9-proof-text').value.trim();
    if (!text) { B.status('未輸入文字，已取消校對標記'); return; }
  }
  B.addAnn(Object.assign({ type: 'proof', proofType: sub, text,
    color: '#c62828', size: o.size, lineWidth: o.lineWidth, opacity: o.opacity },
    sub === 'insert' ? { x: x0, y: y0, w: 10, h: 12 } : rect));
  B.status('已加' + V9.proofLabel(sub) + '標記');
}, true);

/* ---------- 寄送 Email ---------- */
async function emailDoc() {
  if (!B.needDoc()) return;
  const defName = V9.emailFileName(B.defaultSaveName(''));
  const ok = await B.showModal('寄送 Email',
    '<div class="row"><label>收件者</label><input id="v9-mail-to" type="text" placeholder="name@example.com"></div>' +
    '<div class="row"><label>主旨</label><input id="v9-mail-subject" type="text" value="' +
    B.escapeAttr(defName.replace(/\.pdf$/i, '')) + '"></div>' +
    '<div class="row"><label>內文</label><textarea id="v9-mail-body" rows="4">附件為目前文件，請查收。</textarea></div>' +
    '<p class="hint">會開啟系統預設郵件程式並帶入收件者/主旨/內文；附件檔會顯示在檔案總管，' +
    '請把檔案拖入郵件（mailto 無法自動夾帶附件，這是系統限制）。</p>', '開啟郵件程式');
  if (!ok) return;
  B.status('產生附件 PDF 中…');
  try {
    const bytes = await B.buildOutput(null);
    const mailto = V9.buildMailto({ to: $('#v9-mail-to').value,
      subject: $('#v9-mail-subject').value, body: $('#v9-mail-body').value });
    const file = await window.api.emailDocument({ bytes, name: defName, mailto });
    B.status('已開啟郵件程式；附件檔在：' + file + '（請拖入郵件）');
  } catch (err) { B.status('寄送準備失敗：' + err.message); }
}

/* ---------- ICC 色彩管理 ---------- */
async function iccDialog() {
  if (!B.needDoc()) return;
  let current = [];
  try {
    const src = B.sources[B.pages[B.current].src];
    if (src && src.bytes) {
      const doc = await PDFLib.PDFDocument.load(src.bytes, { ignoreEncryption: true });
      current = V9.readOutputIntents(doc, PDFLib);
    }
  } catch (e) { /* 讀不到顯示無 */ }
  const pending = B.extras.icc;
  const curHtml = current.length
    ? current.map(c => esc(c.identifier || c.subtype) + (c.hasProfile ? '（含設定檔）' : '')).join('<br>')
    : '（文件目前沒有輸出意圖）';
  const ok = await B.showModal('ICC 色彩管理',
    '<h4>目前文件輸出意圖</h4><p>' + curHtml + '</p>' +
    (pending ? '<p>已排定另存時嵌入：<b>' + esc(pending.name) + '</b>（意圖 ' +
      esc(pending.intent) + '）</p>' : '') +
    '<h4>嵌入設定檔（另存時寫入 OutputIntent）</h4>' +
    '<div class="row"><label>設定檔</label><select id="v9-icc-source">' +
    '<option value="srgb">內建 sRGB IEC61966-2.1</option>' +
    '<option value="file">選擇 .icc/.icm 檔案…</option>' +
    '<option value="none">移除（不嵌入）</option></select></div>' +
    '<div class="row"><label>轉換意圖</label><select id="v9-icc-intent">' +
    V9.ICC_INTENTS.map(([v, t]) => '<option value="' + v + '">' + t + '</option>').join('') +
    '</select></div>' +
    '<p class="hint">嵌入的是輸出意圖（DestOutputProfile），供閱讀器/印刷流程做色彩管理；' +
    '不會逐物件把顏色轉換到目標色域（完整色彩轉換引擎未做，誠實標示）。</p>', '套用');
  if (!ok) return;
  const source = $('#v9-icc-source').value;
  const intent = $('#v9-icc-intent').value;
  if (source === 'none') {
    B.extras.icc = null;
    B.status('已取消 ICC 嵌入排定');
    return;
  }
  let bytes, name;
  if (source === 'srgb') {
    bytes = await window.api.readIcc();
    name = 'sRGB IEC61966-2.1';
  } else {
    const files = await window.api.openFiles({ title: '選擇 ICC 設定檔',
      filters: [{ name: 'ICC 設定檔', extensions: ['icc', 'icm'] }] });
    if (!files.length) return;
    bytes = files[0].bytes;
    name = files[0].name;
  }
  const info = V9.parseIccProfile(bytes);
  if (!info.ok) { B.status('ICC 檔案無效：' + info.error); return; }
  B.extras.icc = { bytes, name: info.description || name, intent, subtype: 'GTS_PDFX' };
  B.markDirty();
  B.status('已排定嵌入 ICC：' + B.extras.icc.name + '（' + info.colorSpace +
    '，另存時寫入輸出意圖）');
}

/* ---------- 自訂快捷鍵 ---------- */
function shortcutMap() {
  return V9.resolveShortcuts(B.store.shortcuts || {});
}
async function shortcutsDialog() {
  const saved = Object.assign({}, B.store.shortcuts || {});
  const rows = V9.SHORTCUT_COMMANDS.map(c => {
    const combo = V9.normalizeCombo(saved[c.id] != null ? saved[c.id] : c.def);
    return '<div class="row"><label>' + esc(c.label) + '</label>' +
      '<input id="v9-sc-' + c.id + '" type="text" readonly value="' + esc(combo) +
      '" placeholder="點此後按組合鍵" title="點欄位後直接按要指派的組合鍵；Delete 清除">' +
      '<button type="button" data-sc-reset="' + c.id + '">預設</button></div>';
  }).join('');
  const okPromise = B.showModal('自訂快捷鍵',
    '<p class="hint">點欄位後直接按組合鍵（需含 Ctrl/Alt 或 F 鍵）；Delete 清除。' +
    '衝突會即時提示，儲存時若仍衝突會拒絕。</p>' + rows +
    '<p class="hint" id="v9-sc-msg"></p>', '儲存');
  V9.SHORTCUT_COMMANDS.forEach(c => {
    const input = $('#v9-sc-' + c.id);
    input.addEventListener('keydown', (e) => {
      e.preventDefault(); e.stopPropagation();
      if (e.key === 'Delete' || e.key === 'Backspace') { input.value = ''; return; }
      const combo = V9.comboFromEvent(e);
      if (!combo) return;
      if (!V9.isBindableCombo(combo)) {
        $('#v9-sc-msg').textContent = '「' + combo + '」不可指派（需含 Ctrl/Alt 或為 F 鍵/翻頁鍵）';
        return;
      }
      input.value = combo;
      const draft = {};
      V9.SHORTCUT_COMMANDS.forEach(cc => { draft[cc.id] = $('#v9-sc-' + cc.id).value; });
      const conflict = V9.findShortcutConflict(draft, c.id, combo);
      $('#v9-sc-msg').textContent = conflict
        ? '衝突：「' + combo + '」已指派給「' +
          (V9.SHORTCUT_COMMANDS.find(x => x.id === conflict) || {}).label + '」'
        : '';
    });
  });
  document.querySelectorAll('[data-sc-reset]').forEach(btn => {
    btn.addEventListener('click', () => {
      const c = V9.SHORTCUT_COMMANDS.find(x => x.id === btn.dataset.scReset);
      $('#v9-sc-' + c.id).value = c.def;
    });
  });
  const ok = await okPromise;
  if (!ok) return;
  const draft = {};
  V9.SHORTCUT_COMMANDS.forEach(c => { draft[c.id] = $('#v9-sc-' + c.id).value; });
  const resolved = V9.resolveShortcuts(draft);
  if (resolved.conflicts.length) {
    B.status('快捷鍵有衝突（' + resolved.conflicts.map(c => c.combo).join('、') + '），未儲存');
    return;
  }
  B.store.shortcuts = draft;
  await window.api.storeSet({ shortcuts: draft });
  B.status('自訂快捷鍵已儲存並生效');
}
const SHORTCUT_RUN = {
  open: () => B.actions.open && B.actions.open(),
  save: () => B.actions.save && B.actions.save(),
  saveAs: () => B.actions.saveAs && B.actions.saveAs(),
  print: () => B.actions.print && B.actions.print(),
  undo: () => B.actions.undo && B.actions.undo(),
  redo: () => B.actions.redo && B.actions.redo(),
  find: () => { B.showSide('search'); const i = $('#search-input'); if (i) i.focus(); },
  prefs: () => B.actions.prefs && B.actions.prefs(),
  zoomIn: () => B.setScale(Math.min(8, B.scale * 1.2)),
  zoomOut: () => B.setScale(Math.max(0.1, B.scale / 1.2)),
  nextPage: () => B.goPage(Math.min(B.pages.length - 1, B.current + 1)),
  prevPage: () => B.goPage(Math.max(0, B.current - 1)),
  toolHand: () => B.setTool('hand'),
  toolSelect: () => B.setTool('select'),
  toolHighlight: () => B.setTool('highlight'),
  emailDoc: () => emailDoc(),
  spellPane: () => openPane('spell')
};
document.addEventListener('keydown', (e) => {
  const tag = (e.target && e.target.tagName) || '';
  if (['INPUT', 'TEXTAREA', 'SELECT'].includes(tag)) return;
  if (!$('#modal-back').hidden) return;
  const combo = V9.comboFromEvent(e);
  if (!combo) return;
  const { map, byCombo } = shortcutMap();
  const id = byCombo[combo];
  if (id && SHORTCUT_RUN[id]) {
    // 只有自訂過（與預設不同）才攔截，避免干擾既有快捷鍵行為
    const def = (V9.SHORTCUT_COMMANDS.find(c => c.id === id) || {}).def;
    if (map[id] !== def) {
      e.preventDefault(); e.stopPropagation();
      SHORTCUT_RUN[id]();
    }
    return;
  }
  // 已被改綁走的預設組合：攔下避免舊行為觸發
  const reboundAway = V9.SHORTCUT_COMMANDS.some(c =>
    c.def === combo && map[c.id] !== c.def);
  if (reboundAway && /^(Ctrl|Alt|Meta)\+/.test(combo)) {
    e.preventDefault(); e.stopPropagation();
  }
}, true);

/* ---------- 順序窗格 ---------- */
let orderBlocksCache = [];
async function buildOrderPane() {
  const box = $('#order-pane-body');
  if (!B.pages.length) { box.innerHTML = '<p class="hint">開啟 PDF 後顯示閱讀順序。</p>'; return; }
  box.innerHTML = '<p class="hint">分析本頁閱讀順序中…</p>';
  const pg = B.pages[B.current];
  const lines = await B.getTextLines(pg).catch(() => []);
  const mapped = lines.map(l => ({ text: l.text, x: l.x0, y: l.baseline,
    w: l.x1 - l.x0, h: l.h, size: l.h }));
  orderBlocksCache = V9.readingOrderBlocks(mapped, pg.w || 595);
  if (!orderBlocksCache.length) {
    box.innerHTML = '<p class="hint">本頁沒有可分析的文字（可能是掃描頁，先 OCR）。</p>';
    return;
  }
  box.innerHTML = '<p class="hint">第 ' + (B.current + 1) + ' 頁閱讀順序（推估，雙欄先左後右）。' +
    '點項目跳到該區塊；↑↓ 調整順序後可套用到標籤樹。</p>' +
    orderBlocksCache.map((b, i) =>
      '<div class="annot-item" data-order="' + i + '"><b>' + (i + 1) + '. ' + b.kind +
      '</b> ' + esc(b.preview) +
      '<span style="float:right"><button data-order-up="' + i + '">↑</button>' +
      '<button data-order-down="' + i + '">↓</button></span></div>').join('') +
    '<div class="row"><button id="v9-order-apply">以此順序建立標籤樹（另存時寫入）</button></div>';
  box.querySelectorAll('[data-order]').forEach(el => {
    el.addEventListener('click', (e) => {
      if (e.target.closest('button')) return;
      const b = orderBlocksCache[+el.dataset.order];
      B.status('順序 ' + (b.order) + '：' + b.preview);
    });
  });
  const swap = (i, j) => {
    if (j < 0 || j >= orderBlocksCache.length) return;
    [orderBlocksCache[i], orderBlocksCache[j]] = [orderBlocksCache[j], orderBlocksCache[i]];
    orderBlocksCache.forEach((b, k) => { b.order = k + 1; });
    buildOrderPaneKeep();
  };
  box.querySelectorAll('[data-order-up]').forEach(btn =>
    btn.addEventListener('click', () => swap(+btn.dataset.orderUp, +btn.dataset.orderUp - 1)));
  box.querySelectorAll('[data-order-down]').forEach(btn =>
    btn.addEventListener('click', () => swap(+btn.dataset.orderDown, +btn.dataset.orderDown + 1)));
  $('#v9-order-apply').addEventListener('click', () => applyTagsFromOrder());
}
function buildOrderPaneKeep() {
  const box = $('#order-pane-body');
  box.innerHTML = '<p class="hint">第 ' + (B.current + 1) + ' 頁閱讀順序（已調整）。</p>' +
    orderBlocksCache.map((b, i) =>
      '<div class="annot-item" data-order="' + i + '"><b>' + (i + 1) + '. ' + b.kind +
      '</b> ' + esc(b.preview) +
      '<span style="float:right"><button data-order-up="' + i + '">↑</button>' +
      '<button data-order-down="' + i + '">↓</button></span></div>').join('') +
    '<div class="row"><button id="v9-order-apply">以此順序建立標籤樹（另存時寫入）</button></div>';
  const swap = (i, j) => {
    if (j < 0 || j >= orderBlocksCache.length) return;
    [orderBlocksCache[i], orderBlocksCache[j]] = [orderBlocksCache[j], orderBlocksCache[i]];
    orderBlocksCache.forEach((b, k) => { b.order = k + 1; });
    buildOrderPaneKeep();
  };
  box.querySelectorAll('[data-order-up]').forEach(btn =>
    btn.addEventListener('click', () => swap(+btn.dataset.orderUp, +btn.dataset.orderUp - 1)));
  box.querySelectorAll('[data-order-down]').forEach(btn =>
    btn.addEventListener('click', () => swap(+btn.dataset.orderDown, +btn.dataset.orderDown + 1)));
  $('#v9-order-apply').addEventListener('click', () => applyTagsFromOrder());
}
async function collectAllPagesBlocks() {
  const all = [];
  for (let i = 0; i < B.pages.length; i++) {
    const pg = B.pages[i];
    const lines = await B.getTextLines(pg).catch(() => []);
    const mapped = lines.map(l => ({ text: l.text, x: l.x0, y: l.baseline,
      w: l.x1 - l.x0, h: l.h, size: l.h }));
    all.push(i === B.current && orderBlocksCache.length
      ? orderBlocksCache : V9.readingOrderBlocks(mapped, pg.w || 595));
  }
  return all;
}
async function applyTagsFromOrder() {
  if (!B.needDoc()) return;
  B.status('建立標籤樹中…');
  const pagesBlocks = await collectAllPagesBlocks();
  const total = pagesBlocks.reduce((n, b) => n + b.length, 0);
  if (!total) { B.status('沒有可建立標籤的文字區塊'); return; }
  B.extras.tags = { pagesBlocks, lang: 'zh-Hant' };
  B.markDirty();
  B.status('已排定建立標籤樹（' + total + ' 個元素，另存時寫入；無 MCID 對應，非完整 PDF/UA）');
}

/* ---------- 標籤窗格 ---------- */
async function buildTagsPane() {
  const box = $('#tags-pane-body');
  if (!B.pages.length) { box.innerHTML = '<p class="hint">開啟 PDF 後顯示標籤樹。</p>'; return; }
  box.innerHTML = '<p class="hint">讀取標籤樹中…</p>';
  let tree = null;
  try {
    const src = B.sources[B.pages[B.current].src];
    if (src && src.bytes) {
      const doc = await PDFLib.PDFDocument.load(src.bytes, { ignoreEncryption: true });
      tree = V9.readStructTree(doc, PDFLib);
    }
  } catch (e) { /* ignore */ }
  const render = (node, depth) => {
    if (!node) return '';
    const label = node.type + (node.title ? '：' + node.title : '') +
      (node.alt ? '（' + node.alt.slice(0, 40) + '）' : '') +
      (node.page >= 0 ? '　第 ' + (node.page + 1) + ' 頁' : '');
    return '<div class="annot-item" style="margin-left:' + (depth * 14) + 'px"' +
      (node.page >= 0 ? ' data-tag-page="' + node.page + '"' : '') + '>' +
      esc(label) + '</div>' +
      (node.children || []).map(c => render(c, depth + 1)).join('');
  };
  box.innerHTML =
    (tree ? render(tree, 0)
      : '<p class="hint">這份文件沒有標籤樹（未標記）。可用下方按鈕依閱讀順序建立基本標籤樹。</p>') +
    '<div class="row"><button id="v9-tags-build">依閱讀順序建立標籤樹</button></div>' +
    '<p class="hint">基本標籤樹含 Document/H/P 元素與頁面參照、MarkInfo 與語言；' +
    '無 MCID 標記內容對應，不是完整 PDF/UA（誠實標示）。</p>';
  box.querySelectorAll('[data-tag-page]').forEach(el =>
    el.addEventListener('click', () => B.goPage(+el.dataset.tagPage)));
  $('#v9-tags-build').addEventListener('click', () => applyTagsFromOrder());
}

/* ---------- 3D 模型樹窗格 ---------- */
async function buildModel3dPane() {
  const box = $('#model3d-pane-body');
  if (!B.pages.length) { box.innerHTML = '<p class="hint">開啟 PDF 後列出 3D 內容。</p>'; return; }
  box.innerHTML = '<p class="hint">掃描 3D 內容中…</p>';
  let result = { models: [], views: [], annots: [] };
  try {
    const src = B.sources[B.pages[B.current].src];
    if (src && src.bytes) {
      const doc = await PDFLib.PDFDocument.load(src.bytes, { ignoreEncryption: true });
      result = V9.scan3D(doc, PDFLib);
    }
  } catch (e) { /* ignore */ }
  const attached = (B.extras.attachments || [])
    .filter(a => /\.(stl|obj|u3d|prc)$/i.test(a.name || ''))
    .map(a => ({ page: -1, format: a.name.split('.').pop().toUpperCase(),
      source: '附件：' + a.name }));
  const models = result.models.concat(attached);
  if (!models.length && !result.annots.length) {
    box.innerHTML = '<p class="hint">這份文件沒有 3D 註解或嵌入的 3D 模型檔。</p>' +
      '<p class="hint">可用「註解 → 多媒體附件」嵌入 .stl/.obj/.u3d 模型檔，之後會列在這裡。</p>';
    return;
  }
  box.innerHTML =
    '<h4>模型</h4>' + (models.map(m =>
      '<div class="annot-item"' + (m.page >= 0 ? ' data-3d-page="' + m.page + '"' : '') +
      '><b>' + esc(m.format) + '</b> ' + esc(m.source) +
      (m.page >= 0 ? '（第 ' + (m.page + 1) + ' 頁）' : '') + '</div>').join('') ||
      '<p class="hint">無</p>') +
    '<h4>檢視</h4>' + (result.views.map(v =>
      '<div class="annot-item" data-3d-page="' + v.page + '">' + esc(v.name) +
      '（第 ' + (v.page + 1) + ' 頁）</div>').join('') || '<p class="hint">無具名檢視</p>') +
    '<h4>3D 註解</h4>' + (result.annots.map(a =>
      '<div class="annot-item" data-3d-page="' + a.page + '">' + esc(a.name) +
      '（第 ' + (a.page + 1) + ' 頁）</div>').join('') || '<p class="hint">無</p>') +
    '<p class="hint">本程式不做 3D 即時渲染；模型檔可由附件窗格取出，用外部檢視器開啟。</p>';
  box.querySelectorAll('[data-3d-page]').forEach(el =>
    el.addEventListener('click', () => B.goPage(+el.dataset['3dPage'])));
}

/* ---------- 拼字檢查窗格 ---------- */
async function buildSpellPane() {
  const box = $('#spell-pane-body');
  if (!B.pages.length) { box.innerHTML = '<p class="hint">開啟 PDF 後檢查拼字。</p>'; return; }
  box.innerHTML = '<p class="hint">拼字檢查中…</p>';
  const texts = [];
  const limit = Math.min(B.pages.length, 60);
  for (let i = 0; i < limit; i++) {
    const lines = await B.getTextLines(B.pages[i]).catch(() => []);
    texts.push(lines.map(l => l.text).join('\n'));
  }
  const items = V9.spellPaneItems(texts, window.Core2.spellCheck, B.store.dict || []);
  if (!items.length) {
    box.innerHTML = '<p class="hint">沒有發現疑似拼錯的英文單字（檢查前 ' + limit + ' 頁）。</p>' +
      '<p class="hint">中文不做字典檢查（無中文詞庫，誠實標示）。</p>';
    return;
  }
  box.innerHTML = '<p class="hint">疑似拼錯（英文常用字表，檢查前 ' + limit +
    ' 頁）。點項目跳到該頁；「加入字典」後不再提醒。中文不做字典檢查。</p>' +
    items.slice(0, 120).map((it, i) =>
      '<div class="annot-item" data-spell="' + i + '"><b>' + esc(it.word) + '</b> ×' +
      it.count + '（第 ' + (it.page + 1) + ' 頁）' +
      '<span style="float:right"><button data-spell-dict="' + i + '">加入字典</button></span></div>'
    ).join('');
  box.querySelectorAll('[data-spell]').forEach(el => {
    el.addEventListener('click', async (e) => {
      if (e.target.closest('button')) return;
      const it = items[+el.dataset.spell];
      await B.goPage(it.page);
      B.showSide('search');
      $('#search-input').value = it.word;
      $('#search-input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
  });
  box.querySelectorAll('[data-spell-dict]').forEach(btn => {
    btn.addEventListener('click', async () => {
      const it = items[+btn.dataset.spellDict];
      B.store.dict = Array.from(new Set((B.store.dict || []).concat([it.word.toLowerCase()])));
      await window.api.storeSet({ dict: B.store.dict });
      B.status('「' + it.word + '」已加入個人字典');
      buildSpellPane();
    });
  });
}

/* ---------- 註冊動作 ---------- */
Object.assign(B.actions, {
  v9Email: emailDoc,
  v9Icc: iccDialog,
  v9Shortcuts: shortcutsDialog,
  v9SpellPane: () => openPane('spell'),
  v9OrderPane: () => openPane('order'),
  v9TagsPane: () => openPane('tags'),
  v9Model3dPane: () => openPane('model3d')
});
window.V9UI = { openPane, emailDoc, iccDialog, shortcutsDialog, shortcutMap };
