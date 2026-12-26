/* 原地文字編輯（比照參考編輯器文字編輯 工作流程）
   - 編輯文字工具：滑鼠移過即時框出文字區塊，點一下原地編輯（游標、選取、換行重排）
   - 新增文字工具：點空白處直接打字，或拖曳框出範圍
   - 浮動工具列：字型/字級/粗斜底線/顏色/背景色（可透明）/邊框（開關/顏色/線寬）/對齊/行距，所有文字路徑一致，區塊可拖曳移動與調整寬度 */
const B = window.AppBridge;
const Core3 = window.Core3;
const $ = (s) => document.querySelector(s);

let blocks = [];
let blocksPage = -1;
let blocksPageObj = null;
let hoverBox = null;
let editor = null; // {el, toolbar, ann|null, block, pageIdx}

async function ensureBlocks(pageIdx) {
  const idx = pageIdx == null ? B.current : pageIdx;
  const pg = B.pages[idx];
  if (!pg || pg.blank || pg.imageDataUrl) {
    blocks = []; blocksPage = idx; blocksPageObj = pg || null; return blocks;
  }
  // 以頁面物件本身判快取：換文件後頁碼相同也不能沿用舊文件的區塊
  if (blocksPageObj === pg && blocks.length) return blocks;
  const { items } = await B.pageText(pg);
  blocks = Core3.groupTextBlocks(items);
  blocksPage = idx;
  blocksPageObj = pg;
  return blocks;
}
function annRect(a) {
  if ((a.type === 'text' || a.type === 'typewriter') && a.yTop != null) {
    const lines = String(a.text || '').split('\n').length;
    const h = Math.max((a.size || 16) * 1.4, lines * (a.size || 16) * (a.lineSpacing || a.lineHeight || 1.35));
    return { x: a.x || 0, y: a.yTop - h, w: a.w || 320, h };
  }
  return { x: a.x || 0, y: a.y || 0, w: a.w || 320, h: a.h || (a.size || 14) * 1.4 };
}
function blockAt(px, py, pageIdx) {
  // 已編輯過的區塊優先
  const pg = B.pages[pageIdx == null ? B.current : pageIdx];
  const ann = (pg.anns || []).filter(a => ['textblock', 'cover', 'text', 'typewriter'].includes(a.type))
    .slice().reverse().find(a => {
      const b = annRect(a);
      return px >= b.x - 4 && px <= b.x + b.w + 4 && py >= b.y - 4 && py <= b.y + b.h + 4;
    });
  if (ann) { const b = annRect(ann);
    return { ann, x: b.x, y: b.y, w: b.w, h: b.h, text: ann.text,
      fontSize: ann.size, lineHeight: ann.lineSpacing || ann.lineHeight || 1.3,
      bold: ann.bold, italic: ann.italic, eraseRect: ann.eraseRect }; }
  return blocks.find(b => px >= b.x - 4 && px <= b.x + b.w + 4 &&
    py >= b.y - 3 && py <= b.y + b.h + 3) || null;
}
function viewRect(x, y, w, h, toView) {
  const conv = toView || B.pdfToView;
  const c1 = conv(x, y + h);
  const c2 = conv(x + w, y);
  return { left: Math.min(c1[0], c2[0]), top: Math.min(c1[1], c2[1]),
    width: Math.abs(c2[0] - c1[0]), height: Math.abs(c2[1] - c1[1]) };
}
function showHover(block) {
  hideHover();
  if (!block) return;
  const r = viewRect(block.x, block.y, block.w, block.h);
  hoverBox = document.createElement('div');
  hoverBox.className = 'te-hover';
  hoverBox.style.left = (r.left - 3) + 'px';
  hoverBox.style.top = (r.top - 3) + 'px';
  hoverBox.style.width = (r.width + 6) + 'px';
  hoverBox.style.height = (r.height + 6) + 'px';
  $('#page-holder').appendChild(hoverBox);
}
function hideHover() { if (hoverBox) { hoverBox.remove(); hoverBox = null; } }

function normText(t) {
  return String(t || '').replace(/\u00a0/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
}
function commitEditor(save) {
  if (!editor) return;
  const ed = editor;
  editor = null;
  const text = normText(ed.el.innerText);
  ed.wrap.remove();
  if (ed.coverEl) ed.coverEl.remove();
  ed.toolbar.remove();
  if (!save) { B.drawOverlay(); return; }
  const pg = B.pages[ed.pageIdx];
  if (!pg) return;
  // 完全沒改（文字/樣式/位置/寬度都沒動）：不產生覆蓋區塊、不寫歷史，
  // 文件保持未修改狀態（比照參考編輯器 點入看一眼再離開不算編輯）
  const rectMoved = Math.abs(ed.currentRect.left - ed.origRect.left) > 0.5 ||
    Math.abs(ed.currentRect.top - ed.origRect.top) > 0.5 ||
    Math.abs(ed.currentRect.width - ed.origRect.width) > 0.5;
  if (text === ed.origText && !rectMoved &&
      JSON.stringify(ed.style) === ed.origStyle) {
    B.drawOverlay();
    return;
  }
  if (!ed.ann && !text && !ed.cover) { B.drawOverlay(); return; } // 新增文字沒打字：什麼都不做
  B.pushHistory();
  const rect = ed.currentRect; // view px
  const toPdf = ed.toPdf || B.viewToPdf;
  const [px1, py1] = toPdf(rect.left, rect.top + rect.height);
  const [px2, py2] = toPdf(rect.left + rect.width, rect.top);
  const data = {
    // 再編輯既有便籤/標註/文字框保留原類型與樣式，不變成新 textblock 疊上
    type: ed.ann && ed.ann.type !== 'cover' ? ed.ann.type : 'textblock',
    x: Math.min(px1, px2), y: Math.min(py1, py2),
    w: Math.abs(px2 - px1), h: Math.abs(py2 - py1),
    text, size: ed.style.size, color: ed.style.color,
    bold: ed.style.bold, italic: ed.style.italic, underline: ed.style.underline,
    align: ed.style.align, lineHeight: ed.style.lineHeight,
    fontFamily: ed.style.fontFamily, cover: ed.cover,
    lineSpacing: ed.style.lineHeight,
    bg: ed.style.bg, // 浮動工具列背景色/透明，隨選即時、存檔保留
    preserveBackground: !!(ed.preserveBackground && !ed.bgTouched),
    coverRects: (ed.preserveBackground && !ed.bgTouched) ? ed.coverRects : null,
    borderColor: ed.style.borderColor, // null/'none'=無邊框，hex=邊框色
    lineWidth: ed.style.borderWidth,
    opacity: ed.ann ? ed.ann.opacity : undefined,
    yTop: Math.min(py1, py2) + Math.abs(py2 - py1),
    // 原文位置獨立記錄：區塊被拖移/縮放後，存檔仍要擦掉原文處（#53），
    // 不能只擦新位置，否則新舊文字同時存在
    eraseRect: ed.cover === false ? undefined
      : (ed.origEraseRect || { x: Math.min(px1, px2) - 2, y: Math.min(py1, py2) - 2,
          w: Math.abs(px2 - px1) + 4, h: Math.abs(py2 - py1) + 4 })
  };
  if (ed.ann && ed.ann.type === 'callout') {
    data.fill = ed.style.bg === 'transparent' ? null : ed.style.bg;
    data.arrowStyle = ed.style.arrowStyle;
    data.arrowSize = ed.style.arrowSize;
    data.leaderStyle = ed.style.leaderStyle;
  }
  if (ed.ann) {
    if (!text && ed.cover === false) {
      // 自己新增的文字框清空 = 刪掉它
      pg.anns = pg.anns.filter(a => a.id !== ed.ann.id);
      B.status('文字區塊已刪除');
    } else {
      // 覆蓋原文的區塊清空 = 原文被遮掉（刪除生效），保留空區塊
      Object.assign(ed.ann, data);
      B.status(text ? '文字已更新（另存時舊字真移除）' : '原文區塊已刪除（另存時舊字真移除）');
    }
  } else if (text || ed.cover) {
    // 原文區塊被清空也要建立空的遮蓋區塊，否則「刪掉這段字」毫無作用
    pg.anns.push(Object.assign({ id: B.newId() }, data));
    B.status(text ? '文字區塊已編輯（另存時舊字真移除）' : '原文區塊已刪除（另存時舊字真移除）');
  }
  B.buildAnnotList();
  B.drawOverlay();
  if (ed.onCommit) ed.onCommit(ed.pageIdx);
}

function openEditor(block, opts) {
  opts = opts || {};
  commitEditor(true);
  hideHover();
  const pageIdx = opts.pageIdx == null ? B.current : opts.pageIdx;
  const pg = B.pages[pageIdx];
  const annType = block.ann && block.ann.type;
  const bgApplicable = true; // #90 所有編輯文字路徑都要有背景/邊框
  const coverEdit = opts.cover !== false && !(block.ann && block.ann.cover === false) &&
    !(annType === 'text' || annType === 'typewriter');
  const style = {
    size: (block.ann && block.ann.size) || Math.round((block.fontSize || 14) * 10) / 10,
    color: (block.ann && block.ann.color) || '#000000',
    bold: block.ann ? !!block.ann.bold : !!block.bold,
    italic: block.ann ? !!block.ann.italic : !!block.italic,
    underline: !!(block.ann && block.ann.underline),
    align: (block.ann && block.ann.align) || 'left',
    lineHeight: block.lineHeight || 1.3,
    fontFamily: (block.ann && block.ann.fontFamily) || 'sans',
    // 背景：既有值優先；編輯/覆蓋原文預設白底遮舊字，新增文字/打字機預設透明
    bg: (block.ann && block.ann.bg) ||
      (annType === 'note' ? '#fff59d'
        : annType === 'callout' ? ((block.ann && block.ann.fill) || 'transparent')
        : coverEdit ? '#ffffff' : 'transparent'),
    borderColor: block.ann && block.ann.borderColor !== undefined
      ? block.ann.borderColor
      : annType === 'note' ? '#d9b310'
      : ['callout', 'stamp', 'placeholder', 'proof'].includes(annType)
        ? ((block.ann && block.ann.color) || '#d32f2f') : null,
    borderWidth: (block.ann && block.ann.lineWidth) ||
      (annType === 'stamp' ? 2.5 : annType === 'callout' ? 2 : 1),
    arrowStyle: (block.ann && block.ann.arrowStyle) || 'solid',
    arrowSize: (block.ann && block.ann.arrowSize) || 1,
    leaderStyle: (block.ann && block.ann.leaderStyle) || 'solid'
  };
  const r = viewRect(block.x, block.y, block.w, Math.max(block.h, style.size * 1.4), opts.toView);
  const wrap = document.createElement('div');
  wrap.className = 'te-wrap';
  wrap.style.left = r.left + 'px';
  wrap.style.top = r.top + 'px';
  wrap.style.width = Math.max(80, r.width) + 'px';
  wrap.style.minHeight = r.height + 'px';
  const el = document.createElement('div');
  el.className = 'te-editor';
  el.contentEditable = 'true';
  el.spellcheck = false;
  el.innerText = block.text || '';
  const moveHandle = document.createElement('div');
  moveHandle.className = 'te-move';
  moveHandle.title = '拖曳移動區塊';
  moveHandle.textContent = '⠿';
  const resizeHandle = document.createElement('div');
  resizeHandle.className = 'te-resize';
  resizeHandle.title = '拖曳調整寬度';
  wrap.appendChild(moveHandle);
  wrap.appendChild(el);
  wrap.appendChild(resizeHandle);
  const holderEl = opts.holder || $('#page-holder');
  /* 編輯期間遮住底下原文/既有文字框，避免透明背景時新舊文字雙影重疊
     （wang 12:53）。遮蓋只在編輯期間顯示，不改使用者選的背景色：
     存檔仍照 style.bg（透明就是透明）。遮蓋固定在原位置，
     編輯框被拖移後原處仍遮住（預覽舊字被擦掉）。 */
  const hideUnderlying = coverEdit || !!(block.ann && normText(block.text || ''));
  let coverEl = null;
  if (hideUnderlying) {
    coverEl = document.createElement('div');
    coverEl.className = 'te-edit-cover';
    coverEl.style.left = (r.left - 2) + 'px';
    coverEl.style.top = (r.top - 2) + 'px';
    coverEl.style.width = (Math.max(80, r.width) + 4) + 'px';
    coverEl.style.height = (r.height + 4) + 'px';
    coverEl.style.background = /^#[0-9a-f]{6}$/i.test(style.bg || '') ? style.bg : '#ffffff';
    holderEl.appendChild(coverEl);
  }
  holderEl.appendChild(wrap);

  const toolbar = document.createElement('div');
  toolbar.className = 'te-toolbar';
  toolbar.innerHTML =
    '<select class="te-font"><option value="sans">微軟正黑體</option>' +
    '<option value="serif">新細明體</option><option value="kai">標楷體</option></select>' +
    '<input class="te-size" type="number" min="6" max="96" title="字級">' +
    '<button type="button" class="te-b" title="粗體"><b>B</b></button>' +
    '<button type="button" class="te-i" title="斜體"><i>I</i></button>' +
    '<button type="button" class="te-u" title="底線"><u>U</u></button>' +
    '<input class="te-color" type="color" title="文字顏色">' +
    '<label class="te-bg-label" title="背景色">背景</label>' +
    '<input class="te-bg" type="color" title="背景色（隨選即時生效）">' +
    '<button type="button" class="te-bg-none" title="透明背景（無背景色）">透明</button>' +
    '<label class="te-border-label" title="邊框"><input class="te-border-on" type="checkbox">邊框</label>' +
    '<input class="te-border" type="color" title="邊框顏色（隨選即時生效）">' +
    '<input class="te-border-w" type="number" min="0.5" max="20" step="0.5" title="邊框線寬">' +
    '<button type="button" class="te-al" title="靠左" aria-label="靠左">' +
    '<svg class="ic ic-sm" aria-hidden="true"><use href="#i-alignL"/></svg></button>' +
    '<button type="button" class="te-ac" title="置中" aria-label="置中">' +
    '<svg class="ic ic-sm" aria-hidden="true"><use href="#i-alignC"/></svg></button>' +
    '<button type="button" class="te-ar" title="靠右" aria-label="靠右">' +
    '<svg class="ic ic-sm" aria-hidden="true"><use href="#i-alignR"/></svg></button>' +
    '<select class="te-lh" title="行距"><option value="1.15">行距 1.15</option>' +
    '<option value="1.3">行距 1.3</option><option value="1.5">行距 1.5</option>' +
    '<option value="1.8">行距 1.8</option></select>' +
    (annType === 'callout'
      ? '<label class="te-arrow-label" title="箭頭樣式">箭頭</label>' +
        '<select class="te-arrow-style" title="箭頭樣式（隨選即時生效）">' +
        (window.CalloutCore ? window.CalloutCore.ARROW_STYLES : [])
          .map(st => '<option value="' + st.value + '">' + st.label + '</option>').join('') +
        '</select>' +
        '<input class="te-arrow-size" type="number" min="0.4" max="3" step="0.1" title="箭頭大小倍率">' +
        '<select class="te-leader-style" title="引線線型（隨選即時生效）">' +
        (window.CalloutCore ? window.CalloutCore.LEADER_STYLES : [])
          .map(st => '<option value="' + st.value + '">' + st.label + '</option>').join('') +
        '</select>'
      : '') +
    '<button type="button" class="te-del" title="刪除整個區塊">🗑</button>' +
    '<button type="button" class="te-done primary" title="完成（Esc）">✓ 完成</button>';
  document.body.appendChild(toolbar);

  const coverOrig = coverEdit;
  editor = { el, wrap, toolbar, coverEl, hideUnderlying,
    coverBg: coverEl ? coverEl.style.background : null,
    ann: block.ann || null, pageIdx,
    scaleVal: opts.scaleVal || null, toPdf: opts.toPdf || null, onCommit: opts.onCommit || null,
    style, cover: coverOrig, currentRect: r,
    origEraseRect: !coverOrig ? null
      : (block.eraseRect || (block.ann && block.ann.eraseRect) ||
         { x: block.x - 2, y: block.y - 2, w: block.w + 4, h: block.h + 4 }),
    preserveBackground: coverOrig && !(block.ann && block.ann.bg && !block.ann.preserveBackground),
    coverRects: (block.ann && block.ann.coverRects) ||
      ((block.lines && block.lines.length) ? block.lines.map(l => ({
        x: l.x - 0.5, y: l.y - (l.size || style.size) * 0.22,
        w: l.w + 1, h: (l.size || style.size) * 1.22 })) : null),
    bgTouched: false,
    origText: normText(block.text || ''), origStyle: JSON.stringify(style),
    origRect: { left: r.left, top: r.top, width: Math.max(80, r.width) } };
  const applyStyle = () => {
    const s = editor.scaleVal || B.scale;
    el.style.fontSize = (style.size * s) + 'px';
    el.style.lineHeight = String(style.lineHeight);
    el.style.color = style.color;
    el.style.fontWeight = style.bold ? '700' : '400';
    el.style.fontStyle = style.italic ? 'italic' : 'normal';
    el.style.textDecoration = style.underline ? 'underline' : 'none';
    el.style.textAlign = style.align;
    el.style.fontFamily = style.fontFamily === 'serif'
      ? '"PMingLiU","Noto Serif TC",serif'
      : style.fontFamily === 'kai' ? '"DFKai-SB","KaiTi",serif'
      : '"Microsoft JhengHei","Noto Sans TC",sans-serif';
    toolbar.querySelector('.te-b').classList.toggle('active', style.bold);
    toolbar.querySelector('.te-i').classList.toggle('active', style.italic);
    toolbar.querySelector('.te-u').classList.toggle('active', style.underline);
    toolbar.querySelector('.te-al').classList.toggle('active', style.align === 'left');
    toolbar.querySelector('.te-ac').classList.toggle('active', style.align === 'center');
    toolbar.querySelector('.te-ar').classList.toggle('active', style.align === 'right');
    ['.te-al', '.te-ac', '.te-ar'].forEach(sel => {
      const b = toolbar.querySelector(sel);
      if (b) b.setAttribute('aria-pressed', b.classList.contains('active') ? 'true' : 'false');
    });
    wrap.style.background = style.bg === 'transparent'
      ? (editor.hideUnderlying ? (editor.coverBg || '#ffffff') : 'transparent')
      : (style.bg || '#fff');
    if (editor.coverEl && /^#[0-9a-f]{6}$/i.test(style.bg || '')) {
      editor.coverBg = style.bg;
      editor.coverEl.style.background = style.bg;
    }
    const hasBorder = /^#[0-9a-f]{6}$/i.test(style.borderColor || '');
    wrap.style.border = hasBorder
      ? Math.max(0.5, style.borderWidth || 1) + 'px solid ' + style.borderColor
      : '2px dashed rgba(47,111,237,.55)'; // 無邊框時虛線只標示編輯範圍，不存入文件
    const bOn = toolbar.querySelector('.te-border-on');
    if (bOn) bOn.checked = hasBorder;
    const bIn = toolbar.querySelector('.te-border');
    if (bIn && hasBorder) bIn.value = style.borderColor;
    const bW = toolbar.querySelector('.te-border-w');
    if (bW) bW.value = style.borderWidth || 1;
    const bgNone = toolbar.querySelector('.te-bg-none');
    if (bgNone) bgNone.classList.toggle('active', style.bg === 'transparent');
    const bgInput = toolbar.querySelector('.te-bg');
    if (bgInput && /^#[0-9a-f]{6}$/i.test(style.bg || '')) bgInput.value = style.bg;
    positionToolbar();
  };
  const positionToolbar = () => {
    const wr = wrap.getBoundingClientRect();
    toolbar.style.left = Math.max(8, Math.min(wr.left, window.innerWidth - toolbar.offsetWidth - 8)) + 'px';
    toolbar.style.top = Math.max(8, wr.top - 46) + 'px';
    editor.currentRect = { left: parseFloat(wrap.style.left), top: parseFloat(wrap.style.top),
      width: wrap.offsetWidth, height: Math.max(wrap.offsetHeight, r.height) };
  };
  /* 編輯/覆蓋原文底色取樣：警告框/表格/圖片上編字不再整塊白底遮圖；
     使用者手動改背景色後以使用者選擇為準（bgTouched）。 */
  if (editor.preserveBackground && !(block.ann && block.ann.bg) && B.renderPageToCanvas) {
    const edRef = editor;
    B.renderPageToCanvas(B.pages[pageIdx], 1).then(({ canvas }) => {
      if (editor !== edRef || edRef.bgTouched) return;
      const ctx = canvas.getContext('2d'), H = canvas.height;
      const x0 = Math.max(0, Math.floor(block.x)), x1 = Math.min(canvas.width - 1, Math.ceil(block.x + block.w));
      const y0 = Math.max(0, Math.floor(H - (block.y + block.h))), y1 = Math.min(H - 1, Math.ceil(H - block.y));
      if (x1 <= x0 || y1 <= y0) return;
      const data = ctx.getImageData(x0, y0, x1 - x0 + 1, y1 - y0 + 1).data;
      const W = x1 - x0 + 1, counts = new Map();
      for (let yy = 0; yy <= y1 - y0; yy += 2) for (let xx = 0; xx < W; xx += 2) {
        const i = (yy * W + xx) * 4, r = data[i], g = data[i + 1], b = data[i + 2];
        if (r < 40 && g < 40 && b < 40) continue;
        const key = [r, g, b].map(v => Math.round(v / 8) * 8).join(',');
        counts.set(key, (counts.get(key) || 0) + 1);
      }
      let best = null, bestN = 0;
      counts.forEach((n, key) => { if (n > bestN) { bestN = n; best = key; } });
      if (!best) return;
      style.bg = '#' + best.split(',').map(v =>
        Math.min(255, Number(v)).toString(16).padStart(2, '0')).join('');
      edRef.origStyle = JSON.stringify(style);
      applyStyle();
    }).catch(() => {});
  }
  toolbar.querySelector('.te-font').value = style.fontFamily;
  toolbar.querySelector('.te-size').value = style.size;
  toolbar.querySelector('.te-color').value = style.color;
  toolbar.querySelector('.te-bg').value = /^#[0-9a-f]{6}$/i.test(style.bg || '') ? style.bg : '#fff59d';
  toolbar.querySelector('.te-border').value =
    /^#[0-9a-f]{6}$/i.test(style.borderColor || '') ? style.borderColor : '#333333';
  void bgApplicable;
  toolbar.querySelector('.te-lh').value = String(style.lineHeight);
  toolbar.querySelector('.te-font').addEventListener('change', e => { style.fontFamily = e.target.value; applyStyle(); el.focus(); });
  toolbar.querySelector('.te-size').addEventListener('input', e => { style.size = parseInt(e.target.value, 10) || style.size; applyStyle(); });
  toolbar.querySelector('.te-color').addEventListener('input', e => { style.color = e.target.value; applyStyle(); });
  toolbar.querySelector('.te-bg').addEventListener('input', e => { style.bg = e.target.value; editor.bgTouched = true; applyStyle(); });
  toolbar.querySelector('.te-bg-none').addEventListener('click', () => { style.bg = 'transparent'; editor.bgTouched = true; applyStyle(); el.focus(); });
  toolbar.querySelector('.te-border-on').addEventListener('change', e => {
    style.borderColor = e.target.checked
      ? toolbar.querySelector('.te-border').value : 'none';
    applyStyle(); el.focus();
  });
  toolbar.querySelector('.te-border').addEventListener('input', e => {
    style.borderColor = e.target.value; applyStyle();
  });
  toolbar.querySelector('.te-border-w').addEventListener('input', e => {
    style.borderWidth = Math.max(0.5, Math.min(20, parseFloat(e.target.value) || 1));
    if (!/^#[0-9a-f]{6}$/i.test(style.borderColor || ''))
      style.borderColor = toolbar.querySelector('.te-border').value;
    applyStyle();
  });
  toolbar.querySelector('.te-lh').addEventListener('change', e => { style.lineHeight = parseFloat(e.target.value); applyStyle(); el.focus(); });
  if (annType === 'callout') {
    const asEl = toolbar.querySelector('.te-arrow-style');
    const azEl = toolbar.querySelector('.te-arrow-size');
    const lsEl = toolbar.querySelector('.te-leader-style');
    if (asEl) asEl.value = style.arrowStyle;
    if (azEl) azEl.value = style.arrowSize;
    if (lsEl) lsEl.value = style.leaderStyle;
    const applyArrowNow = () => {
      style.arrowStyle = asEl.value;
      style.arrowSize = window.CalloutCore
        ? window.CalloutCore.clampArrowSize(azEl.value) : (parseFloat(azEl.value) || 1);
      style.leaderStyle = lsEl.value;
      /* 隨選即時：直接寫回標註並重繪引線，不等完成按鈕 */
      if (editor.ann) {
        editor.ann.arrowStyle = style.arrowStyle;
        editor.ann.arrowSize = style.arrowSize;
        editor.ann.leaderStyle = style.leaderStyle;
        B.drawOverlay();
        if (editor.onCommit) editor.onCommit(editor.pageIdx);
        if (B.updateProps) B.updateProps();
      }
    };
    [asEl, azEl, lsEl].forEach(x => { if (x) {
      x.addEventListener('change', applyArrowNow);
      x.addEventListener('input', applyArrowNow);
    } });
  }
  toolbar.querySelector('.te-b').addEventListener('click', () => { style.bold = !style.bold; applyStyle(); el.focus(); });
  toolbar.querySelector('.te-i').addEventListener('click', () => { style.italic = !style.italic; applyStyle(); el.focus(); });
  toolbar.querySelector('.te-u').addEventListener('click', () => { style.underline = !style.underline; applyStyle(); el.focus(); });
  toolbar.querySelector('.te-al').addEventListener('click', () => { style.align = 'left'; applyStyle(); el.focus(); });
  toolbar.querySelector('.te-ac').addEventListener('click', () => { style.align = 'center'; applyStyle(); el.focus(); });
  toolbar.querySelector('.te-ar').addEventListener('click', () => { style.align = 'right'; applyStyle(); el.focus(); });
  toolbar.querySelector('.te-del').addEventListener('click', () => {
    el.innerText = '';
    commitEditor(true);
  });
  toolbar.querySelector('.te-done').addEventListener('click', () => commitEditor(true));
  toolbar.addEventListener('pointerdown', e => e.stopPropagation());

  // 拖曳移動 / 調寬
  const dragify = (handle, mode) => {
    handle.addEventListener('pointerdown', (e) => {
      e.preventDefault(); e.stopPropagation();
      const startX = e.clientX, startY = e.clientY;
      const orig = { left: parseFloat(wrap.style.left), top: parseFloat(wrap.style.top), width: wrap.offsetWidth };
      const move = (ev) => {
        if (mode === 'move') {
          wrap.style.left = (orig.left + ev.clientX - startX) + 'px';
          wrap.style.top = (orig.top + ev.clientY - startY) + 'px';
        } else {
          wrap.style.width = Math.max(60, orig.width + ev.clientX - startX) + 'px';
        }
        positionToolbar();
      };
      const up = () => {
        document.removeEventListener('pointermove', move);
        document.removeEventListener('pointerup', up);
        positionToolbar();
      };
      document.addEventListener('pointermove', move);
      document.addEventListener('pointerup', up);
    });
  };
  dragify(moveHandle, 'move');
  dragify(resizeHandle, 'resize');

  el.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Escape') { e.preventDefault(); commitEditor(true); }
  });
  el.addEventListener('input', positionToolbar);
  applyStyle();
  el.focus();
  // 游標落在點選位置（比照參考編輯器 點哪裡就從哪裡改），不是跳回開頭
  const sel = window.getSelection();
  let placed = false;
  if (sel && opts.clientX != null && document.caretRangeFromPoint) {
    try {
      const range = document.caretRangeFromPoint(opts.clientX, opts.clientY);
      if (range && el.contains(range.startContainer)) {
        sel.removeAllRanges();
        sel.addRange(range);
        placed = true;
      }
    } catch (e) { /* ignore */ }
  }
  if (!placed && sel && el.firstChild) {
    try { sel.collapse(el.firstChild, 0); } catch (e) { /* ignore */ }
  }
  B.status('原地編輯中：直接打字修改，文字自動換行；Esc 或點外面完成');
  void pg;
}

/* 各檢視模式共用原地編輯入口（#71）：連續/雙頁/分割傳入該頁 holder 與座標轉換，
   不再跳「編輯原文」視窗。 */
async function openInlineAt(o) {
  const pg = B.pages[o.pageIdx];
  if (!pg || pg.blank || pg.imageDataUrl) { B.status('此頁沒有原文文字'); return false; }
  await ensureBlocks(o.pageIdx);
  const block = blockAt(o.px, o.py, o.pageIdx);
  if (!block) { B.status('這裡沒有文字區塊；要用「文字框」工具在空白處新增文字'); return false; }
  openEditor(block, { cover: true, pageIdx: o.pageIdx, holder: o.holder,
    scaleVal: o.scaleVal, toView: o.toView, toPdf: o.toPdf, onCommit: o.onCommit,
    clientX: o.clientX, clientY: o.clientY });
  return true;
}
/* 覆蓋改字原地編輯：框選範圍內原文預填、直接改，commit 成 textblock
   （白底真的蓋掉舊字，存檔真刪除），不再跳對話框、新舊不疊。 */
async function openInlineCover(o) {
  const pg = B.pages[o.pageIdx];
  const rect = o.rect;
  let text = '', size = o.size || 14, bold = false, italic = false;
  let hitLines = [];
  if (pg && !pg.blank && !pg.imageDataUrl) {
    const blks = await ensureBlocks(o.pageIdx);
    blks.forEach(b => (b.lines || []).forEach(l => {
      const cx = l.x + l.w / 2, cy = l.y + l.size / 2;
      if (cx >= rect.x - 2 && cx <= rect.x + rect.w + 2 &&
          cy >= rect.y - 2 && cy <= rect.y + rect.h + 2) hitLines.push(l);
    }));
    hitLines.sort((a, b) => b.y - a.y || a.x - b.x);
    if (hitLines.length) {
      text = hitLines.map(l => l.text).join('\n');
      size = Math.round(hitLines[0].size * 10) / 10;
      bold = hitLines.every(l => l.bold);
      italic = hitLines.every(l => l.italic);
    }
  }
  // 覆蓋範圍已有編輯/翻譯區塊：預填該區塊文字並改它本身，
  // 不可從原文層預填，否則舊英文復活、新舊疊字
  let existAnn = null, bestOverlap = 0;
  (pg && pg.anns || []).filter(a =>
    ['textblock', 'cover', 'text', 'typewriter'].includes(a.type)).forEach(a => {
    const b = annRect(a);
    const ov = Math.max(0, Math.min(b.x + b.w, rect.x + rect.w) - Math.max(b.x, rect.x)) *
      Math.max(0, Math.min(b.y + b.h, rect.y + rect.h) - Math.max(b.y, rect.y));
    if (ov > bestOverlap) { bestOverlap = ov; existAnn = a; }
  });
  if (existAnn && bestOverlap > rect.w * rect.h * 0.3) {
    text = existAnn.text || text;
    size = existAnn.size || size;
    bold = !!existAnn.bold; italic = !!existAnn.italic;
  } else existAnn = null;
  const block = { ann: existAnn || undefined, lines: hitLines.length ? hitLines : null,
    x: rect.x, y: rect.y, w: Math.max(rect.w, 60),
    h: Math.max(rect.h, size * 1.4), text, fontSize: size,
    lineHeight: (existAnn && (existAnn.lineSpacing || existAnn.lineHeight)) || 1.3,
    bold, italic,
    eraseRect: (existAnn && existAnn.eraseRect) ||
      { x: rect.x - 2, y: rect.y - 2, w: rect.w + 4, h: rect.h + 4 } };
  openEditor(block, { cover: true, pageIdx: o.pageIdx, holder: o.holder,
    scaleVal: o.scaleVal, toView: o.toView, toPdf: o.toPdf, onCommit: o.onCommit });
  B.status('覆蓋改字：直接在原地改字，Esc 或點外面完成，舊字會被蓋掉');
  return true;
}
/* 右鍵/雙擊再編輯同一段：開啟既有文字註解的原地編輯器，不新增輸入框 */
function openInlineAnn(o) {
  const a = o.ann;
  if (!a) return false;
  const b = annRect(a);
  const block = { ann: a, x: b.x, y: b.y, w: b.w, h: b.h, text: a.text || '',
    fontSize: a.size || 14, lineHeight: a.lineSpacing || a.lineHeight || 1.3,
    bold: a.bold, italic: a.italic, eraseRect: a.eraseRect };
  openEditor(block, { cover: a.type === 'textblock' || a.type === 'cover',
    pageIdx: o.pageIdx, holder: o.holder, scaleVal: o.scaleVal,
    toView: o.toView, toPdf: o.toPdf, onCommit: o.onCommit,
    clientX: o.clientX, clientY: o.clientY });
  return true;
}
function openInlineNew(o) {
  const size = o.size || 16;
  const block = { x: o.px, y: o.py - size * 1.4, w: o.widthPt || 320,
    h: size * 1.4, text: '', fontSize: size, lineHeight: 1.3 };
  openEditor(block, { cover: false, pageIdx: o.pageIdx, holder: o.holder,
    scaleVal: o.scaleVal, toView: o.toView, toPdf: o.toPdf, onCommit: o.onCommit });
  return true;
}

/* ---------- 攔截 overlay 事件 ---------- */
const overlay = $('#overlay');
let textDrag = null;

overlay.addEventListener('pointermove', async (e) => {
  if (B.tool !== 'edittext' || editor || !B.pages.length) { hideHover(); return; }
  await ensureBlocks();
  const rect = overlay.getBoundingClientRect();
  const [px, py] = B.viewToPdf(e.clientX - rect.left, e.clientY - rect.top);
  showHover(blockAt(px, py));
}, true);
overlay.addEventListener('pointerleave', hideHover, true);

overlay.addEventListener('pointerdown', async (e) => {
  const tool = B.tool;
  if (tool !== 'edittext') { // text/typewriter 由 app.js inlineNewText 接手，避免重複
    // 不可在此 commit：app.js handler 先開編輯器，本 handler 隨後 commit 會立刻關掉
    return;
  }
  if (!B.pages.length) return;
  e.stopPropagation();
  e.preventDefault();
  const rect = overlay.getBoundingClientRect();
  const vx = e.clientX - rect.left, vy = e.clientY - rect.top;
  const [px, py] = B.viewToPdf(vx, vy);
  if (tool === 'edittext') {
    await ensureBlocks();
    const block = blockAt(px, py);
    if (block) openEditor(block, { cover: true, clientX: e.clientX, clientY: e.clientY });
    else B.status('這裡沒有文字區塊；要用「文字框」工具在空白處新增文字');
    return;
  }
  // 新增文字：拖曳決定寬度，放開後原地打字
  textDrag = { vx, vy, px, py, tool };
}, true);
overlay.addEventListener('pointerup', (e) => {
  if (!textDrag) return;
  e.stopPropagation();
  const rect = overlay.getBoundingClientRect();
  const vx2 = e.clientX - rect.left;
  const dragW = Math.abs(vx2 - textDrag.vx);
  const size = parseInt($('#opt-size').value, 10) || 16;
  const widthPt = dragW > 30 ? dragW / B.scale : 320;
  const block = {
    x: textDrag.px, y: textDrag.py - size * 1.4, w: widthPt, h: size * 1.4,
    text: '', fontSize: size, lineHeight: 1.3
  };
  textDrag = null;
  openEditor(block, { cover: false });
}, true);

// 換頁/換工具時清快取與結束編輯
document.addEventListener('click', (e) => {
  const toolBtn = e.target.closest('[data-tool]');
  if (toolBtn) {
    if (editor && toolBtn.dataset.tool !== 'edittext') commitEditor(true);
    if (toolBtn.dataset.tool === 'edittext') {
      blocksPage = -1;
      ensureBlocks().then(() => {
        B.status('編輯文字：滑鼠移到文字上會框出區塊，點一下直接原地修改');
      });
    } else hideHover();
  }
  if (e.target.closest('[data-act="prev"], [data-act="next"]')) {
    commitEditor(true);
    blocksPage = -1;
    hideHover();
  }
}, true);
document.addEventListener('pointerdown', (e) => {
  if (editor && !editor.wrap.contains(e.target) && !editor.toolbar.contains(e.target)) {
    commitEditor(true);
  }
}, true);

window.TextEdit = { ensureBlocks, blockAt, openEditor, commitEditor, openInlineAt, openInlineNew, openInlineCover, openInlineAnn, annRect,
  get editor() { return editor; },
  get blocks() { return blocks; } };
