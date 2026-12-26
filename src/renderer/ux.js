/* 繁中 PDF 編輯器 v3 - 全工具 UX 操作方式對齊（比照參考編輯器工作流程）
   選取控制點（八點縮放/旋轉/端點/頂點）、右鍵選單、方向鍵微移、Ctrl+拖曳複製、
   Ctrl+滾輪縮放、手形平移、縮放工具、編輯物件（既有圖片）、縮圖多選、搜尋 Enter 下一筆。 */
(function () {
  'use strict';
  const B = new Proxy({}, { get: (_, k) => window.AppBridge ? window.AppBridge[k] : undefined, set: (_, k, v) => { if (window.AppBridge) window.AppBridge[k] = v; return true; } });
  const $ = s => document.querySelector(s);
  const $$ = s => Array.from(document.querySelectorAll(s));

  /* ---------- 游標形狀 + 狀態列提示 ---------- */
  const CURSORS = {
    select: 'default', editannot: 'default', hand: 'grab', zoomtool: 'zoom-in', textsel: 'text', edittext: 'text',
    text: 'text', typewriter: 'text', cover: 'text', highlight: 'text', underline: 'text',
    strikeout: 'text', editobjects: 'default', formfield: 'crosshair', measure: 'crosshair',
    measureArea: 'crosshair', perimeter: 'crosshair'
  };
  const HINTS = {
    select: '選取工具：點物件選取，拖曳移動，控制點縮放，右鍵選單，方向鍵微移，Ctrl+拖曳複製',
    editannot: '編輯註解工具：點選註解編輯，拖曳移動，控制點縮放，右鍵選單，屬性面板調整',
    hand: '手形：拖曳平移頁面',
    zoomtool: '縮放：框選放大，Alt+點選縮小',
    editobjects: '編輯物件：點頁面既有圖片選取，拖曳移動/拉角縮放/旋轉，右鍵取代或擷取',
    edittext: '編輯文字：移到文字上框出區塊，點一下原地編輯',
    text: '新增文字：點空白處直接打字，或拖曳框出寬度',
    formfield: '表單欄位：拖曳畫出欄位範圍即建立',
    highlight: '螢光筆：拖曳經過文字即標記', underline: '底線：拖曳經過文字即標記', strikethrough: '刪除線：拖曳經過文字即標記', textsel: '選取文字：拖曳流動選取，雙擊選詞，三擊選行，Ctrl+A 全頁'
  };
  document.addEventListener('click', e => {
    const btn = e.target.closest('[data-tool]');
    if (!btn) return;
    const t = btn.dataset.tool;
    const ov = $('#overlay');
    if (ov) ov.style.cursor = CURSORS[t] || 'crosshair';
    if (HINTS[t]) B.status(HINTS[t]);
  });

  /* ---------- 選取控制點 ---------- */
  // 注意：註解的 points 是 [x, y] 陣列（app.js/export-core 一致），不是 {x, y} 物件
  const ptX = p => Array.isArray(p) ? p[0] : p.x;
  const ptY = p => Array.isArray(p) ? p[1] : p.y;
  function bbox(a) {
    if (a.rects && a.rects.length) {
      const xs = a.rects.flatMap(r => [r.x, r.x + r.w]);
      const ys = a.rects.flatMap(r => [r.y, r.y + r.h]);
      return { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
    }
    if (a.points && a.points.length && a.type !== 'cloud') {
      const xs = a.points.map(ptX), ys = a.points.map(ptY);
      const b = { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
      if (a.type === 'callout' && a.x != null)
        return { x: a.x, y: a.y, w: a.w || 100, h: a.h || 40 }; // 只框文字框，不含引線目標
      return b;
    }
    if (a.x1 != null) return { x: Math.min(a.x1, a.x2), y: Math.min(a.y1, a.y2), w: Math.abs(a.x2 - a.x1), h: Math.abs(a.y2 - a.y1) };
    if ((a.type === 'text' || a.type === 'typewriter') && a.yTop != null) {
      const lines = String(a.text || '').split('\n').length;
      const h = lines * (a.size || 16) * (a.lineSpacing || 1.35);
      return { x: a.x || 0, y: a.yTop - h, w: a.w || 300, h };
    }
    return { x: a.x || 0, y: a.y != null ? a.y : (a.yTop || 0) - (a.h || 30), w: a.w || 100, h: a.h || 30 };
  }
  // 與 app.js translateAnn 相同的平移語意
  function translate(a, dx, dy) {
    if (a.rects) a.rects = a.rects.map(r => ({ ...r, x: r.x + dx, y: r.y + dy }));
    if (a.points) a.points = a.points.map(p => [ptX(p) + dx, ptY(p) + dy]);
    if (a.x != null && (!(a.points && a.type !== 'callout') || a.type === 'cloud')) a.x += dx;
    if (a.type === 'text' || a.type === 'typewriter') { if (a.yTop != null) a.yTop += dy; }
    else if (a.y != null && (!(a.points && a.type !== 'callout') || a.type === 'cloud')) a.y += dy;
    if (a.x1 != null) { a.x1 += dx; a.x2 += dx; a.y1 += dy; a.y2 += dy; }
  }
  function duplicate(a, dx, dy) {
    const c = JSON.parse(JSON.stringify(a));
    c.id = Date.now() + Math.random();
    translate(c, dx, dy);
    return c;
  }
  function selectedAnn() {
    if (!window.AppBridge) return null;
    const p = B.pages && B.pages[B.current];
    if (!p || B.selectedId == null) return null;
    return (p.anns || []).find(a => a.id === B.selectedId) || null;
  }
  let handleLayer = null;
  let lastHandleKey = null, lastHandleAnn = null;
  function ensureLayer() {
    if (handleLayer && document.body.contains(handleLayer)) return handleLayer;
    handleLayer = document.createElement('div');
    handleLayer.id = 'ux-handles';
    handleLayer.style.cssText = 'position:absolute;inset:0;pointer-events:none;z-index:30;';
    const holder = $('#page-holder');
    if (holder) { holder.style.position = 'relative'; holder.appendChild(handleLayer); }
    return handleLayer;
  }
  function drawHandles() {
    const layer = ensureLayer();
    const a = selectedAnn();
    if (!a || !['select','editobjects','editannot','callout'].includes(B.tool)) {
      if (layer.innerHTML) layer.innerHTML = '';
      lastHandleKey = null; lastHandleAnn = null;
      return;
    }
    const bb = bbox(a);
    /* 定時重畫只在狀態真的變了才重建控制點：每 400ms 無條件重建會在
       拖曳/懸停中把手換掉。物件身分也入 key，Undo 還原出新物件時
       控制點閉包才不會指到舊物件。 */
    const dims = B.curDims || {};
    const key = [a.id, a.type, B.tool, B.current, B.scale, B.viewMode,
      dims.w, dims.h, dims.rot, bb.x, bb.y, bb.w, bb.h,
      a.points ? a.points.length : 0].join('|');
    if (key === lastHandleKey && a === lastHandleAnn && layer.children.length) return;
    lastHandleKey = key; lastHandleAnn = a;
    layer.innerHTML = '';
    const tl = B.pdfToView(bb.x, bb.y + bb.h);
    const br = B.pdfToView(bb.x + bb.w, bb.y);
    const box = document.createElement('div');
    box.style.cssText = `position:absolute;left:${tl[0]}px;top:${tl[1]}px;width:${br[0] - tl[0]}px;height:${br[1] - tl[1]}px;border:1.5px solid #1565c0;pointer-events:none;`;
    layer.appendChild(box);
    const pts = [];
    // 端點/頂點把手（points 為 [x, y] 陣列）
    if ((a.type === 'line' || a.type === 'arrow') && a.points && a.points.length >= 2) {
      pts.push({ kind: 'vertex', i: 0, x: ptX(a.points[0]), y: ptY(a.points[0]) },
               { kind: 'vertex', i: 1, x: ptX(a.points[1]), y: ptY(a.points[1]) });
    } else if (a.x1 != null) pts.push({ kind: 'end1', x: a.x1, y: a.y1 }, { kind: 'end2', x: a.x2, y: a.y2 });
    else if (a.points && a.points.length && a.points.length <= 40 &&
             !['callout', 'cloud'].includes(a.type) && a.w == null) {
      a.points.forEach((p, i) => pts.push({ kind: 'vertex', i, x: ptX(p), y: ptY(p) }));
    } else {
      const cx = bb.x + bb.w / 2, cy = bb.y + bb.h / 2;
      [[bb.x, bb.y + bb.h, 'nw'], [cx, bb.y + bb.h, 'n'], [bb.x + bb.w, bb.y + bb.h, 'ne'],
       [bb.x, cy, 'w'], [bb.x + bb.w, cy, 'e'],
       [bb.x, bb.y, 'sw'], [cx, bb.y, 's'], [bb.x + bb.w, bb.y, 'se']]
        .forEach(([x, y, dir]) => pts.push({ kind: 'resize', dir, x, y }));
      pts.push({ kind: 'rotate', x: cx, y: bb.y + bb.h + 24 / B.scale });
    }
    pts.forEach(pt => {
      const v = B.pdfToView(pt.x, pt.y);
      const h = document.createElement('div');
      const isRot = pt.kind === 'rotate';
      h.style.cssText = `position:absolute;left:${v[0] - 5}px;top:${v[1] - 5}px;width:10px;height:10px;background:${isRot ? '#ff9800' : '#fff'};border:1.5px solid #1565c0;border-radius:${isRot ? '50%' : '2px'};pointer-events:auto;cursor:${isRot ? 'grab' : ({n:'ns-resize',s:'ns-resize',e:'ew-resize',w:'ew-resize',ne:'nesw-resize',sw:'nesw-resize',nw:'nwse-resize',se:'nwse-resize'}[pt.dir] || 'nwse-resize')};z-index:31;`;
      h.title = isRot ? '拖曳旋轉' : '拖曳調整大小（上下左右/四角）';
      h.dataset.handleDir = pt.dir || pt.kind;
      h.addEventListener('pointerdown', e => startHandleDrag(e, a, pt, bb));
      layer.appendChild(h);
    });
  }
  function startHandleDrag(e, a, pt, bb0) {
    e.preventDefault(); e.stopPropagation();
    const orig = JSON.parse(JSON.stringify(a));
    const ratio = bb0.h ? bb0.w / bb0.h : 1;
    let historyPushed = false; // 真的拖動了才寫歷史，點一下控制點不污染 Undo
    const move = ev => {
      const rect = $('#overlay').getBoundingClientRect();
      const pv = B.viewToPdf(ev.clientX - rect.left, ev.clientY - rect.top);
      const p = { x: pv[0], y: pv[1] };
      if (!historyPushed) {
        if (Math.hypot(p.x - pt.x, p.y - pt.y) < 0.5) return;
        B.pushHistory(); // 此時 a 尚未被本次拖曳修改，快照即拖動前狀態
        historyPushed = true;
      }
      if (pt.kind === 'end1') { a.x1 = p.x; a.y1 = p.y; }
      else if (pt.kind === 'end2') { a.x2 = p.x; a.y2 = p.y; }
      else if (pt.kind === 'vertex') { a.points[pt.i] = [p.x, p.y]; }
      else if (pt.kind === 'rotate') {
        const c = bbox(orig);
        const ang = Math.atan2(p.y - (c.y + c.h / 2), p.x - (c.x + c.w / 2)) * 180 / Math.PI - 90;
        a.rotation = Math.round(ang / (ev.shiftKey ? 15 : 1)) * (ev.shiftKey ? 15 : 1);
      } else if (pt.kind === 'resize') {
        let { x, y, w, h } = bbox(orig);
        if (pt.dir.includes('e')) w = Math.max(8, p.x - x);
        if (pt.dir.includes('w')) { const nx = Math.min(p.x, x + w - 8); w = w + (x - nx); x = nx; }
        if (pt.dir.includes('n')) h = Math.max(8, p.y - y);
        if (pt.dir.includes('s')) { const ny = Math.min(p.y, y + h - 8); h = h + (y - ny); y = ny; }
        if (ev.shiftKey && pt.dir.length === 2) {
          /* Shift+角點等比例：以對角為錨，寬決定高（或高決定寬，取變化大者） */
          const ob = bbox(orig);
          const anchorX = pt.dir.includes('e') ? ob.x : ob.x + ob.w;
          const anchorY = pt.dir.includes('n') ? ob.y : ob.y + ob.h;
          if (Math.abs(w - ob.w) >= Math.abs(h - ob.h) * ratio) h = w / ratio;
          else w = h * ratio;
          w = Math.max(8, w); h = Math.max(8, h);
          x = pt.dir.includes('e') ? anchorX : anchorX - w;
          y = pt.dir.includes('n') ? anchorY : anchorY - h;
        }
        if (a.points && a.points.length && !['callout', 'cloud'].includes(a.type) && orig.w == null) {
          const ob = bbox(orig);
          a.points = orig.points.map(q => [
            x + (ptX(q) - ob.x) * (ob.w ? w / ob.w : 1),
            y + (ptY(q) - ob.y) * (ob.h ? h / ob.h : 1)
          ]);
        } else {
          a.x = x; a.y = y; a.w = w; a.h = h;
          if (a.yTop != null) a.yTop = y + h;
          if (a.type === 'cloud' && a.points && a.points.length) a.points = [[x, y]];
          // callout 只改註解框，目標點 points[0] 不動
        }
      }
      B.drawOverlay(); drawHandles();
    };
    const up = () => {
      document.removeEventListener('pointermove', move);
      document.removeEventListener('pointerup', up);
      B.drawOverlay(); drawHandles(); B.updateProps();
    };
    document.addEventListener('pointermove', move);
    document.addEventListener('pointerup', up);
  }
  setInterval(drawHandles, 400);
  document.addEventListener('pointerup', () => setTimeout(drawHandles, 30));

  /* ---------- 右鍵選單 ---------- */
  let menu = null;
  function closeMenu() { if (menu) { menu.remove(); menu = null; } }
  function showMenu(x, y, items) {
    closeMenu();
    menu = document.createElement('div');
    menu.className = 'ux-menu';
    menu.style.cssText = `position:fixed;left:${x}px;top:${y}px;z-index:999;background:var(--panel,#fff);color:inherit;border:1px solid #888;border-radius:6px;box-shadow:0 4px 16px rgba(0,0,0,.3);padding:4px 0;min-width:170px;font-size:13px;`;
    const fillMenu = (box, list) => list.forEach(it => {
      if (it === '-') { const hr = document.createElement('hr'); hr.style.margin = '4px 0'; box.appendChild(hr); return; }
      const d = document.createElement('div');
      d.className = 'ux-menu-item';
      d.textContent = it.label + (it.children ? '　▸' : '');
      d.style.cssText = 'padding:6px 14px;cursor:pointer;white-space:nowrap;position:relative;';
      d.addEventListener('mouseenter', () => {
        d.style.background = 'rgba(21,101,192,.15)';
        box.querySelectorAll(':scope > .ux-menu-item > .ux-submenu').forEach(sub => {
          if (sub.parentElement !== d) sub.remove();
        });
        if (it.children && !d.querySelector('.ux-submenu')) {
          const sub = document.createElement('div');
          sub.className = 'ux-submenu';
          sub.style.cssText = 'position:absolute;left:100%;top:-5px;z-index:1000;background:var(--panel,#fff);color:inherit;border:1px solid #888;border-radius:6px;box-shadow:0 4px 16px rgba(0,0,0,.3);padding:4px 0;min-width:190px;';
          fillMenu(sub, it.children);
          d.appendChild(sub);
          const r = sub.getBoundingClientRect();
          if (r.right > innerWidth) { sub.style.left = 'auto'; sub.style.right = '100%'; }
          if (r.bottom > innerHeight) sub.style.top = (innerHeight - r.bottom - 8) + 'px';
        }
      });
      d.addEventListener('mouseleave', () => d.style.background = '');
      d.addEventListener('click', e => {
        if (it.children) { e.stopPropagation(); d.dispatchEvent(new MouseEvent('mouseenter')); return; }
        closeMenu(); it.fn();
      });
      box.appendChild(d);
    });
    fillMenu(menu, items);
    document.body.appendChild(menu);
    const r = menu.getBoundingClientRect();
    if (r.right > innerWidth) menu.style.left = (innerWidth - r.width - 8) + 'px';
    if (r.bottom > innerHeight) menu.style.top = (innerHeight - r.height - 8) + 'px';
  }
  document.addEventListener('click', closeMenu);
  const TEXT_ANN = ['text','typewriter','textblock','cover','callout','note','stamp','placeholder','proof'];
  function annMenuItems(a, editCtx) {
    // #92 逐功能補齊：以註解實際所在頁為準（雙頁右頁/連續捲動不再複製到目前頁）
    const pageIdx = editCtx && editCtx.pageIdx != null ? editCtx.pageIdx
      : (B.pages || []).findIndex(pg => (pg.anns || []).includes(a));
    const page = B.pages && B.pages[pageIdx >= 0 ? pageIdx : B.current];
    const redraw = () => { B.drawOverlay();
      if (window.ScrollView) window.ScrollView.refreshAnns(); drawHandles(); };
    const moveZ = dir => () => {
      if (!page) return;
      B.pushHistory();
      const i = page.anns.indexOf(a);
      if (i < 0) return;
      page.anns.splice(i, 1);
      if (dir === 'top') page.anns.push(a);
      else if (dir === 'bottom') page.anns.unshift(a);
      else if (dir === 'up') page.anns.splice(Math.min(page.anns.length, i + 1), 0, a);
      else page.anns.splice(Math.max(0, i - 1), 0, a);
      redraw(); B.buildAnnotList();
    };
    const focusProp = id => () => { B.updateProps();
      const el = document.getElementById(id);
      if (el) { el.focus(); if (el.select) el.select(); } };
    const items = [
      ...(TEXT_ANN.includes(a.type)
        ? [{ label: '編輯文字', fn: () => B.inlineEditAnn &&
            B.inlineEditAnn(pageIdx >= 0 ? pageIdx : B.current, a, editCtx || {}) }, '-']
        : []),
      { label: '複製', fn: () => { if (!page) return; B.pushHistory();
          const c = duplicate(a, 14, -14); page.anns.push(c);
          B.selectedId = c.id; B.multiSel.clear(); B.multiSel.add(c.id);
          redraw(); B.buildAnnotList(); B.updateProps(); } },
      ...((a.dataUrl && a.w > 0 && a.h > 0)
        ? [{ label: '複製圖片（保留大小）',
             fn: () => B.actions.copyImage && B.actions.copyImage() }] : []),
      { label: '刪除', fn: () => B.deleteSelected() },
      { label: '屬性（右側面板）', fn: () => B.updateProps() },
      '-',
      { label: '複製樣式', fn: () => B.actions.copyStyle && B.actions.copyStyle() },
      { label: '套用樣式', fn: () => B.actions.pasteStyle && B.actions.pasteStyle() },
      ...((a.points || ['image','signature','imageedit','stamp'].includes(a.type))
        ? [{ label: '旋轉 15°', fn: () => B.actions.rotateAnn && B.actions.rotateAnn() }] : []),
      ...((a.points || a.rects)
        ? [{ label: '水平翻轉', fn: () => B.actions.flipAnn && B.actions.flipAnn() }] : []),
      '-',
      { label: '移到最上層', fn: moveZ('top') },
      { label: '上移一層', fn: moveZ('up') },
      { label: '下移一層', fn: moveZ('down') },
      { label: '移到最下層', fn: moveZ('bottom') }
    ];
    if (a.type === 'callout')
      items.push('-',
        { label: '箭頭樣式…', fn: focusProp('prop-arrow-style') },
        { label: '箭頭大小…', fn: focusProp('prop-arrow-size-num') },
        { label: '引線線型…', fn: focusProp('prop-leader-style') },
        { label: '標註樣式庫…', fn: () => B.actions.calloutStyles && B.actions.calloutStyles() });
    if (a.type === 'arrow')
      items.push('-',
        { label: '箭頭樣式…', fn: focusProp('prop-arrow-style') },
        { label: '箭頭大小…', fn: focusProp('prop-arrow-size-num') });
    if (a.type === 'link') {
      items.push('-',
        a.url
          ? { label: '開啟連結', fn: () => window.api.openExternal(a.url) }
          : { label: '跳到第 ' + ((a.targetPage || 0) + 1) + ' 頁',
              fn: () => B.goPage(a.targetPage || 0) },
        { label: '編輯連結目標', fn: focusProp(a.url ? 'prop-url' : 'prop-targetpage') });
    }
    if (a.type === 'attachment')
      items.push('-', { label: '另存附件…', fn: async () => {
          if (!a.fileDataUrl) { B.status('此附件無可另存資料'); return; }
          const bytes = Uint8Array.from(atob(a.fileDataUrl.split(',')[1]),
            c => c.charCodeAt(0));
          await window.api.saveFile(bytes, a.fileName || '附件');
        } });
    if (a.type === 'barcode')
      items.push('-', { label: '編輯條碼內容', fn: focusProp('prop-text') });
    if (a.type === 'formfield')
      items.push('-', { label: '編輯欄位屬性', fn: focusProp('prop-fname') });
    if (a.type === 'measure')
      items.push('-', { label: '編輯測量標籤', fn: focusProp('prop-text') });
    if (['image','imageedit','signature','stamp'].includes(a.type)) {
      items.push('-',
        ...(a.dataUrl && window.ImageEditor
          ? [{ label: '編輯圖片…', fn: () => window.ImageEditor.open(a, redraw) }] : []),
        { label: '取代圖片…', fn: async () => {
            const f = await window.api.openImage();
            if (!f) return;
            B.pushHistory();
            a.dataUrl = f.dataUrl;
            if (a.type === 'stamp') a.text = '';
            redraw();
          } },
        { label: '擷取/另存圖片…', fn: async () => {
            if (!a.dataUrl) { B.status('此圖片無可擷取資料'); return; }
            const bytes = Uint8Array.from(atob(a.dataUrl.split(',')[1]), c => c.charCodeAt(0));
            await window.api.saveFile(bytes, '擷取圖片.png');
          } },
        { label: '裁切（縮小顯示範圍）', fn: () => { B.pushHistory(); a.w *= 0.8; a.h *= 0.8; redraw(); B.status('已裁切顯示範圍，可用控制點再調整'); } });
    }
    return items;
  }
  document.addEventListener('contextmenu', e => {
    const thumb = e.target.closest('.thumb');
    const thumbPane = e.target.closest('#side-thumbs');
    const bm = e.target.closest('#outline-list li, .outline-item');
    const annItem = e.target.closest('#annot-list li, .annot-item');
    /* 縮圖右鍵新增：空白頁（選尺寸）/插入圖片/插入 PDF，插在該頁之後；
       右鍵點窗格空白處（截圖情境）以前跳系統選單，現在同樣給選單、插在文件最後 */
    const insertItems = (after, where) => [
      { label: '新增空白頁（' + where + '）', children: [
        { label: '與此頁相同', fn: () => B.actions.blank && B.actions.blank(after, 'same') },
        ...((window.V8Core && window.V8Core.PAGE_SIZES) || []).map(z =>
          ({ label: z.label, fn: () => B.actions.blank && B.actions.blank(after, z.kind) })),
        { label: '自訂尺寸…', fn: () => B.actions.blank && B.actions.blank(after, 'custom') }
      ] },
      { label: '插入圖片為新頁面（' + where + '）…',
        fn: () => B.actions.insertImageAt && B.actions.insertImageAt(after) },
      { label: '插入 PDF（' + where + '）…',
        fn: () => B.actions.insertPdfAt && B.actions.insertPdfAt(after) }
    ];
    if (thumbPane && !thumb && !e.target.closest('.thumb-tools')) {
      e.preventDefault();
      if (!B.pages || !B.pages.length) { B.status('請先開啟或建立 PDF'); return; }
      showMenu(e.clientX, e.clientY, insertItems(B.pages.length - 1, '文件最後'));
      return;
    }
    if (thumb) {
      e.preventDefault();
      const idx = $$('.thumb').indexOf(thumb);
      B.goPage(idx);
      showMenu(e.clientX, e.clientY, [
        ...insertItems(idx, '在此頁後'),
        '-',
        { label: '複製此頁', fn: () => B.actions.v6DupPage && B.actions.v6DupPage() },
        { label: '旋轉此頁', fn: () => B.actions.rotate && B.actions.rotate() },
        { label: '刪除此頁', fn: () => B.actions.delpage && B.actions.delpage() },
        { label: '擷取頁面…', fn: () => B.actions.extract && B.actions.extract() },
        { label: '取代頁面…', fn: () => B.actions.replacePage && B.actions.replacePage() },
        '-',
        { label: '交換頁面…', fn: () => B.actions.v6SwapPages && B.actions.v6SwapPages() },
        { label: '反轉頁序…', fn: () => B.actions.v6ReversePages && B.actions.v6ReversePages() },
        { label: '正規化尺寸…', fn: () => B.actions.v6Normalize && B.actions.v6Normalize() },
        { label: '光柵化此頁…', fn: () => B.actions.v6Rasterize && B.actions.v6Rasterize() },
        { label: '找重複頁…', fn: () => B.actions.v6FindDup && B.actions.v6FindDup() }
      ]);
      return;
    }
    if (bm) {
      e.preventDefault();
      const bmIdx = bm.dataset && bm.dataset.bmIndex != null ? parseInt(bm.dataset.bmIndex, 10) : -1;
      if (bmIdx >= 0 && B.selectedBookmark !== undefined) B.selectedBookmark = bmIdx;
      showMenu(e.clientX, e.clientY, [
        { label: '新增書籤', fn: () => B.actions.addBookmark && B.actions.addBookmark() },
        { label: '書籤改名', fn: () => B.actions.renameBookmark && B.actions.renameBookmark() },
        { label: '刪除書籤', fn: () => B.actions.deleteBookmark && B.actions.deleteBookmark() },
        '-',
        { label: '由標題產生書籤…', fn: () => B.actions.v6BmFromHeadings && B.actions.v6BmFromHeadings() },
        { label: '尋找取代標題…', fn: () => B.actions.v6BmFindReplace && B.actions.v6BmFindReplace() },
        { label: '展開/收合全部', fn: () => B.actions.v6BmExpand && B.actions.v6BmExpand() },
        { label: '驗證書籤…', fn: () => B.actions.v6BmValidate && B.actions.v6BmValidate() },
        { label: '匯出書籤…', fn: () => B.actions.v6BmExport && B.actions.v6BmExport() }
      ]);
      return;
    }
    if (annItem) {
      e.preventDefault();
      const a = selectedAnn();
      if (a) showMenu(e.clientX, e.clientY, annMenuItems(a));
      return;
    }
    const scrollHolder = e.target.closest && e.target.closest('#scroll-view .scroll-page, .split-cont-page');
    if (e.target.id === 'overlay' || e.target.id === 'overlay2' || scrollHolder) {
      e.preventDefault();
      const rect = e.target.getBoundingClientRect();
      const isAlt = e.target.id === 'overlay2' || !!scrollHolder;
      const pageIdx = e.target.id === 'overlay2' ? B.secondPageIndex()
        : scrollHolder ? Number(scrollHolder.dataset.idx || B.current) : B.current;
      const holder = scrollHolder || (e.target.id === 'overlay2' ? $('#page-holder2') : $('#page-holder'));
      const scaleVal = scrollHolder && scrollHolder.closest('#scroll-view') && window.ScrollView ? window.ScrollView.getScale() : B.scale;
      const pv = isAlt && B.viewToPdfAlt
        ? B.viewToPdfAlt(e.clientX - rect.left, e.clientY - rect.top, B.pages[pageIdx], scaleVal)
        : B.viewToPdf(e.clientX - rect.left, e.clientY - rect.top);
    const p = { x: pv[0], y: pv[1] };
      const page = B.pages && B.pages[pageIdx];
      const sel = B.selection;
      const selSeg = sel && (sel.pageRects && sel.pageRects.length
        ? sel.pageRects.find(s => s.page === pageIdx)
        : (sel.page === pageIdx ? sel : null));
      if (selSeg &&
          selSeg.rects.some(r => p.x >= r.x - 2 && p.x <= r.x + r.w + 2 && p.y >= r.y - 2 && p.y <= r.y + r.h + 2)) {
        showMenu(e.clientX, e.clientY, [
          { label: '複製選取文字', fn: () => B.actions.copySel && B.actions.copySel() },
          '-',
          { label: '螢光筆標記', fn: () => B.actions.hlSel && B.actions.hlSel() },
          { label: '底線標記', fn: () => B.actions.ulSel && B.actions.ulSel() },
          { label: '刪除線標記', fn: () => B.actions.stSel && B.actions.stSel() },
          { label: '對選取文字加註解', fn: () => B.actions.noteSel && B.actions.noteSel() },
          { label: '加入書籤', fn: () => B.actions.addBookmarkFromSelection && B.actions.addBookmarkFromSelection({ page: pageIdx, y: p.y }) },
          { label: '翻譯選取文字', fn: () => B.actions.v10TranslateSelection && B.actions.v10TranslateSelection() },
          '-',
          { label: '全選本頁文字', fn: () => B.selectAllText && B.selectAllText() }
        ]);
        return;
      }
      const hit = page && (page.anns || []).slice().reverse().find(a => {
        const bb = bbox(a);
        return p.x >= bb.x - 4 && p.x <= bb.x + bb.w + 4 && p.y >= bb.y - 4 && p.y <= bb.y + bb.h + 4;
      });
      if (hit) {
        B.selectedId = hit.id; B.multiSel.clear(); B.multiSel.add(hit.id);
        B.drawOverlay(); B.updateProps(); drawHandles();
        showMenu(e.clientX, e.clientY, annMenuItems(hit,
          { pageIdx, holder, scaleVal, clientX: e.clientX, clientY: e.clientY,
            onCommit: () => { B.drawOverlay();
              if (window.ScrollView) window.ScrollView.refreshAnns(); } }));
      } else {
        showMenu(e.clientX, e.clientY, [
          { label: '貼上（圖片/文字）', fn: () => B.actions.pasteClipboard && B.actions.pasteClipboard(pageIdx, p.x, p.y) },
          { label: '貼上註解', fn: () => B.actions.pasteAnn && B.actions.pasteAnn() },
          { label: '加入書籤', fn: () => B.actions.addBookmarkFromSelection && B.actions.addBookmarkFromSelection({ page: pageIdx, y: p.y }) },
          { label: '翻譯本頁', fn: () => B.actions.v10TranslatePage && B.actions.v10TranslatePage() },
          { label: '全選註解', fn: () => B.actions.selectAllAnns && B.actions.selectAllAnns() },
          '-',
          { label: '符合頁面', fn: () => B.actions.fitPage && B.actions.fitPage() },
          { label: '實際大小', fn: () => B.actions.actualSize && B.actions.actualSize() },
          { label: '連續捲動', fn: () => { if (window.__scrollModeCtl) window.__scrollModeCtl.enter(); } }
        ]);
      }
    }
  });

  /* ---------- 鍵盤：方向鍵微移 / Esc / Ctrl+D ---------- */
  document.addEventListener('keydown', e => {
    const tag = (e.target.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'textarea' || tag === 'select' || e.target.isContentEditable) return;
    if (!$('#modal-back').hidden) return;
    const a = selectedAnn();
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'v') { e.preventDefault(); if (B.actions.pasteClipboard) B.actions.pasteClipboard(); return; }
    if (e.key === 'Escape') {
      if (B.tool !== 'select') B.setTool('select');
      B.selectedId = null; B.multiSel.clear();
      if (B.clearTextSelection) B.clearTextSelection();
      B.drawOverlay(); drawHandles();
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'd' && a) {
      e.preventDefault();
      const copyItem = annMenuItems(a).find(it => it.label === '複製');
      if (copyItem) copyItem.fn();
      return;
    }
    if (a && e.key.startsWith('Arrow')) {
      e.preventDefault();
      const step = e.shiftKey ? 10 : 1;
      const dx = e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0;
      const dy = e.key === 'ArrowUp' ? step : e.key === 'ArrowDown' ? -step : 0;
      const page = B.pages && B.pages[B.current];
      B.pushHistory();
      (page.anns || []).filter(x => B.multiSel.has(x.id) || x.id === a.id)
        .forEach(x => translate(x, dx, dy));
      B.drawOverlay(); drawHandles();
    }
  });

  /* ---------- Ctrl+拖曳複製 / 手形平移 / 縮放工具 / 編輯物件 ---------- */
  let panDrag = null, zoomDrag = null;
  // 物件拖曳（Ctrl+拖曳複製、編輯物件按住直接拖共用）：
  // 移動超過門檻才真正開始；複製與移動是同一個 Undo 步驟；點一下不複製、不寫歷史
  let objDrag = null;
  function pdfPoint(e) {
    const rect = $('#overlay').getBoundingClientRect();
    const pv = B.viewToPdf(e.clientX - rect.left, e.clientY - rect.top);
    return { x: pv[0], y: pv[1] };
  }
  function hitAnn(e) {
    const p = pdfPoint(e);
    const page = B.pages && B.pages[B.current];
    if (!page) return null;
    return (page.anns || []).slice().reverse().find(a => {
      const bb = bbox(a);
      return p.x >= bb.x - 4 && p.x <= bb.x + bb.w + 4 && p.y >= bb.y - 4 && p.y <= bb.y + bb.h + 4;
    }) || null;
  }
  document.addEventListener('pointerdown', e => {
    if (e.button !== 0) return;
    if (e.target.id !== 'overlay') return;
    if (B.tool === 'hand') {
      panDrag = { x: e.clientX, y: e.clientY, sl: $('#viewer-wrap').scrollLeft, st: $('#viewer-wrap').scrollTop };
      $('#overlay').style.cursor = 'grabbing';
      e.preventDefault(); e.stopPropagation();
      return;
    }
    if (B.tool === 'zoomtool') {
      e.preventDefault(); e.stopPropagation();
      if (e.altKey) { B.setScale(B.scale / 1.4, { anchorClient: [e.clientX, e.clientY] }); return; }
      zoomDrag = { x: e.clientX, y: e.clientY };
      return;
    }
    if (B.tool === 'editobjects' || B.tool === 'editimage') {
      e.preventDefault(); e.stopPropagation();
      const pending = { startX: e.clientX, startY: e.clientY, startPdf: pdfPoint(e), down: true };
      const onUp = () => { pending.down = false; document.removeEventListener('pointerup', onUp); };
      document.addEventListener('pointerup', onUp);
      editObjectAt(e, pending, B.tool === 'editimage');
      return;
    }
    if ((B.tool === 'select' || B.tool === 'editannot') && (e.ctrlKey || e.metaKey)) {
      const hit = hitAnn(e);
      if (!hit) return; // Ctrl+點空白：交給一般選取邏輯（取消選取），不複製
      e.preventDefault(); e.stopPropagation();
      const page = B.pages[B.current];
      const group = (B.multiSel.size > 1 && B.multiSel.has(hit.id))
        ? page.anns.filter(a => B.multiSel.has(a.id)) : [hit];
      B.selectedId = hit.id;
      if (group.length === 1) { B.multiSel.clear(); B.multiSel.add(hit.id); }
      B.drawOverlay(); B.updateProps(); drawHandles();
      objDrag = { startX: e.clientX, startY: e.clientY, lastPdf: pdfPoint(e),
        copyFrom: group, targets: null, started: false, historyPushed: false };
    }
  }, true);
  document.addEventListener('pointermove', e => {
    if (panDrag) {
      $('#viewer-wrap').scrollLeft = panDrag.sl - (e.clientX - panDrag.x);
      $('#viewer-wrap').scrollTop = panDrag.st - (e.clientY - panDrag.y);
    }
    if (objDrag) {
      if (!objDrag.started) {
        if (Math.hypot(e.clientX - objDrag.startX, e.clientY - objDrag.startY) < 4) return;
        objDrag.started = true;
        if (objDrag.copyFrom) {
          B.pushHistory();
          const page = B.pages[B.current];
          objDrag.targets = objDrag.copyFrom.map(a => duplicate(a, 0, 0));
          objDrag.targets.forEach(c => page.anns.push(c));
          B.selectedId = objDrag.targets[objDrag.targets.length - 1].id;
          B.multiSel.clear();
          objDrag.targets.forEach(c => B.multiSel.add(c.id));
          B.buildAnnotList();
          B.status('已複製物件，拖曳到想要的位置放開');
        } else if (!objDrag.historyPushed) {
          B.pushHistory();
          objDrag.historyPushed = true;
        }
      }
      const p = pdfPoint(e);
      const dx = p.x - objDrag.lastPdf.x, dy = p.y - objDrag.lastPdf.y;
      if (dx || dy) {
        (objDrag.targets || []).forEach(a => translate(a, dx, dy));
        objDrag.lastPdf = p;
        B.drawOverlay(); if (objDrag.onMove) objDrag.onMove(); drawHandles();
      }
    }
  });
  document.addEventListener('pointerup', e => {
    if (objDrag) {
      const wasStarted = objDrag.started;
      objDrag = null;
      if (wasStarted) { B.drawOverlay(); drawHandles(); B.updateProps(); }
    }
    if (panDrag) { panDrag = null; $('#overlay').style.cursor = 'grab'; }
    if (zoomDrag) {
      const w = Math.abs(e.clientX - zoomDrag.x);
      const h = Math.abs(e.clientY - zoomDrag.y);
      const wrap = $('#viewer-wrap');
      const anchorClient = [(e.clientX + zoomDrag.x) / 2, (e.clientY + zoomDrag.y) / 2];
      if (w > 30 && h > 20) {
        const factor = Math.min(wrap.clientWidth / w, wrap.clientHeight / h) * 0.95;
        B.setScale(B.scale * Math.max(1.05, factor), { anchorClient });
      } else if (w > 30) {
        B.setScale(B.scale * Math.max(1.2, wrap.clientWidth / w), { anchorClient });
      } else {
        B.setScale(B.scale * 1.4, { anchorClient: [e.clientX, e.clientY] });
      }
      zoomDrag = null;
    }
  });
  /* 滾輪：Ctrl+滾輪縮放（錨點=滑鼠）；plain 滾輪先捲動頁面內容，
     捲到底/頂（或頁面整頁可見無可捲）再滾就翻上下頁（單頁/雙頁/分割）。
     連續捲動模式有自己的捲動容器，不在此翻頁。 */
  let wheelAcc = 0, wheelAccDir = 0, wheelAccAt = 0, wheelTurnAt = 0;
  /* 連續/分割 Ctrl+滾輪 capture 先攔：只縮放目前模式，絕不跳單頁，
     也避免 WebView 把 Ctrl+滾輪當瀏覽器頁面縮放。stopPropagation 防重複縮放。 */
  document.addEventListener('wheel', e => {
    if (!(e.ctrlKey || e.metaKey) || !e.target.closest) return;
    const inScroll = e.target.closest('#scroll-view');
    const inSplit = e.target.closest('#split-pane') || e.target.closest('.split-cont');
    if (!inScroll && !inSplit) return;
    e.preventDefault(); e.stopPropagation();
    const dy = e.deltaMode === 1 ? e.deltaY * 33 : e.deltaY;
    const factor = Math.max(0.5, Math.min(2, Math.exp(-dy * 0.0011)));
    if (inScroll && window.ScrollView) window.ScrollView.zoomBy(factor);
    else if (inSplit && B.setScale) B.setScale(B.scale * factor,
      { clientX: e.clientX, clientY: e.clientY });
  }, { passive: false, capture: true });
  document.addEventListener('wheel', e => {
    if (!e.target.closest || !e.target.closest('#viewer-wrap')) return;
    if (e.target.closest('#scroll-view')) return; // 連續捲動自行處理（capture 攔截見下）
    if (e.target.closest('#split-pane') || e.target.closest('.split-cont')) return; // 分割/分割連續自行捲動
    const dy = e.deltaMode === 1 ? e.deltaY * 33 : (e.deltaMode === 2 ? e.deltaY * 400 : e.deltaY);
    if (e.ctrlKey || e.metaKey) {
      if (!e.target.closest('#viewer')) return;
      e.preventDefault();
      const smooth = !(B.store && B.store.prefs && B.store.prefs.smoothZoom === false);
      const factor = smooth
        ? Math.max(0.5, Math.min(2, Math.exp(-dy * 0.0011)))
        : (dy < 0 ? 1.25 : 1 / 1.25); // 非平滑：固定級距
      B.setScale(B.scale * factor, { wheelFactor: factor, clientX: e.clientX, clientY: e.clientY });
      return;
    }
    if (!B.pages || !B.pages.length || Math.abs(dy) < 1) return;
    if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) return; // 水平滾輪交給原生水平捲動
    const wrap = B.viewMode === 'split' ? $('#viewer') : $('#viewer-wrap');
    const maxTop = Math.max(0, wrap.scrollHeight - wrap.clientHeight);
    const dir = dy > 0 ? 1 : -1;
    const atEdge = dir > 0 ? wrap.scrollTop >= maxTop - 2 : wrap.scrollTop <= 2;
    if (!atEdge) { wheelAcc = 0; return; } // 內容還可捲：原生捲動
    const now = Date.now();
    if (now - wheelTurnAt < 500) { e.preventDefault(); return; } // 翻頁後冷卻，避免一串 tick 跳多頁
    if (wheelAccDir !== dir || now - wheelAccAt > 450) { wheelAcc = 0; wheelAccDir = dir; }
    wheelAccAt = now;
    wheelAcc += Math.abs(dy);
    e.preventDefault();
    if (wheelAcc < 50) return; // 觸控板小量累積到門檻才翻，避免誤觸
    wheelAcc = 0;
    const step = B.viewMode === 'two' ? 2 : 1;
    const target = B.current + dir * step;
    if (target < 0 || target >= B.pages.length) {
      B.status(dir > 0 ? '已是最後一頁' : '已是第一頁');
      return;
    }
    wheelTurnAt = now;
    Promise.resolve(B.goPage(target)).then(() => {
      if (dir < 0) {
        // 往上翻：落在上一頁底部接續閱讀（等 fit 重算後再定位）
        setTimeout(() => {
          if (B.current === target) wrap.scrollTop = Math.max(0, wrap.scrollHeight - wrap.clientHeight);
        }, 140);
      }
    });
  }, { passive: false });

  /* ---------- 編輯物件：偵測既有圖片 ---------- */
  async function pageImages(pageIdx) {
    const pg = B.pages[pageIdx == null ? B.current : pageIdx];
    if (!pg || pg.blank || pg.imageDataUrl || !B.sources[pg.src]) return [];
    const src = B.sources[pg.src];
    const page = await src.doc.getPage(pg.srcIndex + 1);
    const ops = await page.getOperatorList();
    const OPS = window.pdfjsLib.OPS;
    let ctm = [1, 0, 0, 1, 0, 0];
    const stack = [];
    const mul = (m, n) => [
      m[0] * n[0] + m[1] * n[2], m[0] * n[1] + m[1] * n[3],
      m[2] * n[0] + m[3] * n[2], m[2] * n[1] + m[3] * n[3],
      m[4] * n[0] + m[5] * n[2] + n[4], m[4] * n[1] + m[5] * n[3] + n[5]
    ];
    const imgs = [];
    for (let i = 0; i < ops.fnArray.length; i++) {
      const fn = ops.fnArray[i], args = ops.argsArray[i];
      if (fn === OPS.save) stack.push(ctm.slice());
      else if (fn === OPS.restore) ctm = stack.pop() || ctm;
      else if (fn === OPS.transform) ctm = mul(args, ctm);
      else if (fn === OPS.paintImageXObject || fn === OPS.paintInlineImageXObject || fn === OPS.paintImageMaskXObject) {
        const corners = [[0, 0], [1, 0], [0, 1], [1, 1]].map(([x, y]) => [
          ctm[0] * x + ctm[2] * y + ctm[4], ctm[1] * x + ctm[3] * y + ctm[5]
        ]);
        const xs = corners.map(c => c[0]), ys = corners.map(c => c[1]);
        imgs.push({
          name: args[0],
          x: Math.min(...xs), y: Math.min(...ys),
          w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys),
          page
        });
      }
    }
    return imgs;
  }
  async function extractImageDataUrl(page, name) {
    return new Promise(resolve => {
      let done = false;
      const finish = v => { if (!done) { done = true; resolve(v); } };
      setTimeout(() => finish(null), 3000);
      try {
        const store = (page.commonObjs && page.commonObjs.has(name))
          ? page.commonObjs : page.objs;
        store.get(name, img => {
          try {
            if (!img || !img.width) return finish(null);
            const c = document.createElement('canvas');
            c.width = img.width; c.height = img.height;
            const ctx = c.getContext('2d');
            if (img.bitmap) ctx.drawImage(img.bitmap, 0, 0);
            else if (img.data) {
              const id = ctx.createImageData(img.width, img.height);
              const ch = img.data.length / (img.width * img.height);
              for (let i = 0, j = 0; i < img.data.length; i += ch, j += 4) {
                id.data[j] = img.data[i];
                id.data[j + 1] = ch > 1 ? img.data[i + 1] : img.data[i];
                id.data[j + 2] = ch > 2 ? img.data[i + 2] : img.data[i];
                id.data[j + 3] = ch > 3 ? img.data[i + 3] : 255;
              }
              ctx.putImageData(id, 0, 0);
            } else return finish(null);
            finish(c.toDataURL('image/png'));
          } catch (err) { finish(null); }
        });
      } catch (err) { finish(null); }
    });
  }
  async function editObjectAtPage(pageIdx, px, py, opts) {
    opts = opts || {};
    if (!B.pages.length) { B.status('請先開啟 PDF'); return null; }
    const page = B.pages[pageIdx];
    if (!page) return null;
    const redraw = () => { if (opts.onCommit) opts.onCommit(); else B.drawOverlay(); };
    const armDrag = (ann, historyPushed) => {
      if (opts.pending && opts.pending.down) {
        objDrag = { startX: opts.pending.startX, startY: opts.pending.startY,
          lastPdf: opts.pending.startPdf, copyFrom: null, targets: [ann],
          started: false, historyPushed,
          onMove: opts.onCommit || null };
      }
    };
    const existing = (page.anns || []).slice().reverse().find(a =>
      (a.type === 'imageedit' || a.type === 'image') &&
      px >= a.x && px <= a.x + a.w && py >= a.y && py <= a.y + a.h);
    if (existing) {
      B.selectedId = existing.id; B.multiSel.clear(); B.multiSel.add(existing.id);
      B.setTool('select'); redraw(); B.updateProps(); drawHandles();
      B.status('已選取第 ' + (pageIdx + 1) + ' 頁圖片：拖曳移動、拉角縮放（Shift 等比例）、橘色把手旋轉、右鍵更多功能');
      if (opts.openEditor && window.ImageEditor) {
        window.ImageEditor.open(existing, opts.onCommit);
        return { ann: existing, created: false };
      }
      armDrag(existing, false);
      return { ann: existing, created: false };
    }
    B.status('偵測第 ' + (pageIdx + 1) + ' 頁圖片中…');
    const imgs = await pageImages(pageIdx);
    const hit = imgs.slice().reverse().find(im =>
      px >= im.x && px <= im.x + im.w && py >= im.y && py <= im.y + im.h);
    if (!hit) {
      B.status('第 ' + (pageIdx + 1) + ' 頁此處沒有圖片物件（本頁共 ' + imgs.length + ' 張圖片）');
      return null;
    }
    const dataUrl = await extractImageDataUrl(hit.page, hit.name);
    B.pushHistory();
    const ann = {
      id: Date.now() + Math.random(), type: 'imageedit',
      x: hit.x, y: hit.y, w: hit.w, h: hit.h,
      orig: { x: hit.x, y: hit.y, w: hit.w, h: hit.h },
      dataUrl, opacity: 1, rotation: 0
    };
    page.anns.push(ann);
    B.selectedId = ann.id; B.multiSel.clear(); B.multiSel.add(ann.id);
    B.setTool('select');
    redraw(); B.updateProps(); drawHandles();
    B.status(dataUrl
      ? '已選取第 ' + (pageIdx + 1) + ' 頁既有圖片：拖曳移動、拉角縮放、旋轉、右鍵取代/擷取/刪除（匯出時底層替換原圖）'
      : '已選取第 ' + (pageIdx + 1) + ' 頁圖片位置（無法擷取像素，可右鍵取代圖片或刪除）');
    if (opts.openEditor && window.ImageEditor) {
      window.ImageEditor.open(ann, opts.onCommit);
      return { ann, created: true };
    }
    armDrag(ann, true);
    return { ann, created: true };
  }
  async function editObjectAt(e, pending, openEditor) {
    const p = pdfPoint(e);
    return editObjectAtPage(B.current, p.x, p.y, { pending, openEditor });
  }

  /* ---------- 縮圖多選 ---------- */
  const thumbSel = new Set();
  document.addEventListener('click', e => {
    const thumb = e.target.closest('.thumb');
    if (!thumb || !(e.ctrlKey || e.metaKey || e.shiftKey)) return;
    e.preventDefault(); e.stopPropagation();
    const idx = $$('.thumb').indexOf(thumb);
    if (thumbSel.has(idx)) { thumbSel.delete(idx); thumb.style.outline = ''; }
    else { thumbSel.add(idx); thumb.style.outline = '3px solid #1565c0'; }
    B.status('已多選 ' + thumbSel.size + ' 頁（右鍵可批次操作目前頁）');
  }, true);

  /* ---------- 搜尋 Enter 下一筆 / Shift+Enter 上一筆 ---------- */
  let searchIdx = -1;
  document.addEventListener('keydown', e => {
    if (e.target.id !== 'search-input' || e.key !== 'Enter') return;
    const items = $$('#search-results .search-hit, #search-results li');
    if (!items.length) return;
    e.preventDefault();
    searchIdx = e.shiftKey
      ? (searchIdx - 1 + items.length) % items.length
      : (searchIdx + 1) % items.length;
    items.forEach((el, i) => el.style.background = i === searchIdx ? 'rgba(255,213,79,.6)' : '');
    items[searchIdx].click();
    items[searchIdx].scrollIntoView({ block: 'nearest' });
    B.status('搜尋結果 ' + (searchIdx + 1) + ' / ' + items.length);
  });

  /* ---------- 雙擊註解編輯屬性 ---------- */
  document.addEventListener('dblclick', e => {
    const scrollHolder = e.target.closest && e.target.closest('#scroll-view .scroll-page');
    if (e.target.id !== 'overlay' && e.target.id !== 'overlay2' && !scrollHolder) return;
    const pageIdx = e.target.id === 'overlay2' ? B.secondPageIndex()
      : scrollHolder ? Number(scrollHolder.dataset.idx || B.current) : B.current;
    const holder = scrollHolder || (e.target.id === 'overlay2' ? $('#page-holder2') : $('#page-holder'));
    const scaleVal = scrollHolder && window.ScrollView ? window.ScrollView.getScale() : B.scale;
    const rect = e.target.getBoundingClientRect();
    const pv = (e.target.id === 'overlay2' || scrollHolder) && B.viewToPdfAlt
      ? B.viewToPdfAlt(e.clientX - rect.left, e.clientY - rect.top, B.pages[pageIdx], scaleVal)
      : B.viewToPdf(e.clientX - rect.left, e.clientY - rect.top);
    const page = B.pages && B.pages[pageIdx];
    const hit = page && (page.anns || []).slice().reverse().find(a => {
      if (!TEXT_ANN.includes(a.type)) return false;
      const bb = bbox(a);
      return pv[0] >= bb.x - 4 && pv[0] <= bb.x + bb.w + 4 &&
             pv[1] >= bb.y - 4 && pv[1] <= bb.y + bb.h + 4;
    });
    if (hit && B.inlineEditAnn) {
      B.selectedId = hit.id;
      B.inlineEditAnn(pageIdx, hit, { holder, scaleVal,
        clientX: e.clientX, clientY: e.clientY,
        onCommit: () => { B.drawOverlay();
          if (window.ScrollView) window.ScrollView.refreshAnns(); } });
      return;
    }
    const a = selectedAnn();
    if (a) { B.updateProps(); B.status('在右側屬性面板編輯此物件，修改即時預覽'); }
  });

  window.UxLayer = { drawHandles, showMenu, pageImages, editObjectAtPage };
})();
