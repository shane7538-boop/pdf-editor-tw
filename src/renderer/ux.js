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
      if (a.type === 'callout' && a.x != null) {
        return { x: Math.min(b.x, a.x), y: Math.min(b.y, a.y),
          w: Math.max(b.x + b.w, a.x + a.w) - Math.min(b.x, a.x),
          h: Math.max(b.y + b.h, a.y + a.h) - Math.min(b.y, a.y) };
      }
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
    layer.innerHTML = '';
    const a = selectedAnn();
    if (!a || B.tool !== 'select' && B.tool !== 'editobjects') return;
    const bb = bbox(a);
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
      h.style.cssText = `position:absolute;left:${v[0] - 5}px;top:${v[1] - 5}px;width:10px;height:10px;background:${isRot ? '#ff9800' : '#fff'};border:1.5px solid #1565c0;border-radius:${isRot ? '50%' : '2px'};pointer-events:auto;cursor:${isRot ? 'grab' : 'nwse-resize'};z-index:31;`;
      h.title = isRot ? '拖曳旋轉' : '拖曳調整';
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
        if (ev.shiftKey && pt.dir.length === 2) h = w / ratio;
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
    items.forEach(it => {
      if (it === '-') { const hr = document.createElement('hr'); hr.style.margin = '4px 0'; menu.appendChild(hr); return; }
      const d = document.createElement('div');
      d.textContent = it.label;
      d.style.cssText = 'padding:6px 14px;cursor:pointer;white-space:nowrap;';
      d.addEventListener('mouseenter', () => d.style.background = 'rgba(21,101,192,.15)');
      d.addEventListener('mouseleave', () => d.style.background = '');
      d.addEventListener('click', () => { closeMenu(); it.fn(); });
      menu.appendChild(d);
    });
    document.body.appendChild(menu);
    const r = menu.getBoundingClientRect();
    if (r.right > innerWidth) menu.style.left = (innerWidth - r.width - 8) + 'px';
    if (r.bottom > innerHeight) menu.style.top = (innerHeight - r.height - 8) + 'px';
  }
  document.addEventListener('click', closeMenu);
  function annMenuItems(a) {
    const page = B.pages && B.pages[B.current];
    const moveZ = dir => () => {
      B.pushHistory();
      const i = page.anns.indexOf(a);
      page.anns.splice(i, 1);
      if (dir === 'top') page.anns.push(a);
      else if (dir === 'bottom') page.anns.unshift(a);
      else if (dir === 'up') page.anns.splice(Math.min(page.anns.length, i + 1), 0, a);
      else page.anns.splice(Math.max(0, i - 1), 0, a);
      B.drawOverlay();
    };
    const items = [
      { label: '複製', fn: () => { B.pushHistory(); const c = duplicate(a, 14, -14); page.anns.push(c); B.selectedId = c.id; B.multiSel.clear(); B.multiSel.add(c.id); B.drawOverlay(); B.buildAnnotList(); } },
      { label: '刪除', fn: () => B.deleteSelected() },
      { label: '屬性（右側面板）', fn: () => B.updateProps() },
      '-',
      { label: '移到最上層', fn: moveZ('top') },
      { label: '上移一層', fn: moveZ('up') },
      { label: '下移一層', fn: moveZ('down') },
      { label: '移到最下層', fn: moveZ('bottom') }
    ];
    if (a.type === 'image' || a.type === 'imageedit' || a.type === 'signature') {
      items.push('-',
        { label: '取代圖片…', fn: async () => {
            const f = await window.api.openImage();
            if (!f) return;
            B.pushHistory();
            a.dataUrl = f.dataUrl; // openImage 回傳 dataUrl（舊寫法用不存在的 f.base64/f.mime）
            B.drawOverlay();
          } },
        { label: '擷取/另存圖片…', fn: async () => {
            if (!a.dataUrl) { B.status('此圖片無可擷取資料'); return; }
            const bytes = Uint8Array.from(atob(a.dataUrl.split(',')[1]), c => c.charCodeAt(0));
            await window.api.saveFile(bytes, '擷取圖片.png'); // saveFile(bytes, defaultName)
          } },
        { label: '裁切（縮小顯示範圍）', fn: () => { B.pushHistory(); a.w *= 0.8; a.h *= 0.8; B.drawOverlay(); drawHandles(); B.status('已裁切顯示範圍，可用控制點再調整'); } });
    }
    return items;
  }
  document.addEventListener('contextmenu', e => {
    const thumb = e.target.closest('.thumb');
    const bm = e.target.closest('#outline-list li, .outline-item');
    const annItem = e.target.closest('#annot-list li, .annot-item');
    if (thumb) {
      e.preventDefault();
      const idx = $$('.thumb').indexOf(thumb);
      B.goPage(idx);
      showMenu(e.clientX, e.clientY, [
        { label: '複製此頁', fn: () => B.actions.v6DupPage && B.actions.v6DupPage() },
        { label: '旋轉此頁', fn: () => B.actions.rotate && B.actions.rotate() },
        { label: '刪除此頁', fn: () => B.actions.delpage && B.actions.delpage() },
        { label: '擷取頁面…', fn: () => B.actions.extract && B.actions.extract() },
        { label: '在此後插入空白頁', fn: () => B.actions.blank && B.actions.blank() },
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
    if (e.target.id === 'overlay') {
      e.preventDefault();
      const rect = e.target.getBoundingClientRect();
      const pv = B.viewToPdf(e.clientX - rect.left, e.clientY - rect.top);
    const p = { x: pv[0], y: pv[1] };
      const page = B.pages && B.pages[B.current];
      const sel = B.selection;
      if (sel && sel.page === B.current &&
          sel.rects.some(r => p.x >= r.x - 2 && p.x <= r.x + r.w + 2 && p.y >= r.y - 2 && p.y <= r.y + r.h + 2)) {
        showMenu(e.clientX, e.clientY, [
          { label: '複製選取文字', fn: () => B.actions.copySel && B.actions.copySel() },
          '-',
          { label: '螢光筆標記', fn: () => B.actions.hlSel && B.actions.hlSel() },
          { label: '底線標記', fn: () => B.actions.ulSel && B.actions.ulSel() },
          { label: '刪除線標記', fn: () => B.actions.stSel && B.actions.stSel() },
          { label: '對選取文字加註解', fn: () => B.actions.noteSel && B.actions.noteSel() },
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
        showMenu(e.clientX, e.clientY, annMenuItems(hit));
      } else {
        showMenu(e.clientX, e.clientY, [
          { label: '貼上註解', fn: () => B.actions.pasteAnn && B.actions.pasteAnn() },
          { label: '全選註解', fn: () => B.actions.selectAllAnns && B.actions.selectAllAnns() },
          '-',
          { label: '符合頁面', fn: () => B.actions.fitPage && B.actions.fitPage() },
          { label: '實際大小', fn: () => B.actions.actualSize && B.actions.actualSize() },
          { label: '連續捲動', fn: () => { const b = $('#btn-scroll'); if (b) b.click(); } }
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
    if (e.key === 'Escape') {
      if (B.tool !== 'select') B.setTool('select');
      B.selectedId = null; B.multiSel.clear();
      if (B.clearTextSelection) B.clearTextSelection();
      B.drawOverlay(); drawHandles();
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'd' && a) {
      e.preventDefault();
      annMenuItems(a)[0].fn();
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
    if (B.tool === 'editobjects') {
      e.preventDefault(); e.stopPropagation();
      const pending = { startX: e.clientX, startY: e.clientY, startPdf: pdfPoint(e), down: true };
      const onUp = () => { pending.down = false; document.removeEventListener('pointerup', onUp); };
      document.addEventListener('pointerup', onUp);
      editObjectAt(e, pending);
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
        B.drawOverlay(); drawHandles();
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
  document.addEventListener('wheel', e => {
    if (!e.target.closest || !e.target.closest('#viewer-wrap')) return;
    if (e.target.closest('#scroll-view')) return; // 連續捲動自行處理
    if (e.target.closest('#split-pane')) return; // 分割區自行捲動/翻頁
    const dy = e.deltaMode === 1 ? e.deltaY * 33 : (e.deltaMode === 2 ? e.deltaY * 400 : e.deltaY);
    if (e.ctrlKey || e.metaKey) {
      if (!e.target.closest('#viewer')) return;
      e.preventDefault();
      const factor = Math.max(0.5, Math.min(2, Math.exp(-dy * 0.0011)));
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
  async function pageImages() {
    const src = B.sources[B.pages[B.current].src];
    const page = await src.doc.getPage(B.pages[B.current].srcIndex + 1);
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
      try {
        page.objs.get(name, img => {
          try {
            if (!img || !img.width) return resolve(null);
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
            } else return resolve(null);
            resolve(c.toDataURL('image/png'));
          } catch (err) { resolve(null); }
        });
      } catch (err) { resolve(null); }
    });
  }
  async function editObjectAt(e, pending) {
    if (!B.pages.length) { B.status('請先開啟 PDF'); return; }
    const p = pdfPoint(e);
    // 滑鼠還按著就接續拖曳：按住圖片直接拖，一次完成選取+移動（比照參考編輯器）
    const armDrag = (ann, historyPushed) => {
      if (pending && pending.down) {
        objDrag = { startX: pending.startX, startY: pending.startY, lastPdf: pending.startPdf,
          copyFrom: null, targets: [ann], started: false, historyPushed };
      }
    };
    // 先看已建立的 imageedit/image 註解
    const page = B.pages && B.pages[B.current];
    const existing = (page.anns || []).slice().reverse().find(a =>
      (a.type === 'imageedit' || a.type === 'image') &&
      p.x >= a.x && p.x <= a.x + a.w && p.y >= a.y && p.y <= a.y + a.h);
    if (existing) {
      B.selectedId = existing.id; B.multiSel.clear(); B.multiSel.add(existing.id);
      B.setTool('select'); B.drawOverlay(); B.updateProps(); drawHandles();
      B.status('已選取圖片：拖曳移動、拉角縮放（Shift 等比例）、橘色把手旋轉、右鍵更多功能');
      armDrag(existing, false);
      return;
    }
    B.status('偵測頁面圖片中…');
    const imgs = await pageImages();
    const hit = imgs.slice().reverse().find(im => p.x >= im.x && p.x <= im.x + im.w && p.y >= im.y && p.y <= im.y + im.h);
    if (!hit) { B.status('此處沒有圖片物件（本頁共 ' + imgs.length + ' 張圖片）'); return; }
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
    B.drawOverlay(); B.updateProps(); drawHandles();
    B.status(dataUrl
      ? '已選取既有圖片：拖曳移動、拉角縮放、旋轉、右鍵取代/擷取/刪除（匯出時底層替換原圖）'
      : '已選取圖片位置（無法擷取像素，可右鍵取代圖片或刪除）');
    armDrag(ann, true); // 建立已寫歷史，拖移併入同一步 Undo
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
    if (e.target.id !== 'overlay') return;
    const a = selectedAnn();
    if (a) { B.updateProps(); B.status('在右側屬性面板編輯此物件，修改即時預覽'); }
  });

  window.UxLayer = { drawHandles, showMenu, pageImages };
})();
