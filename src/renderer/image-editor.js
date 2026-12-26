/* 繁中 PDF 編輯器 v11 - 完整圖片編輯器（全螢幕 overlay）
   入口：window.ImageEditor.open(ann) 編輯既有圖片註解（image/imageedit/
   signature，套用時寫回 ann.dataUrl 並依像素尺寸比例調整 ann.w/h）；
   window.ImageEditor.openNew(dataUrl, onApply) 編輯任意圖片，套用時以
   onApply(dataUrl, {width, height, ratioX, ratioY}) 回傳。
   屬性面板出現圖片註解時自動注入「圖片編輯器」按鈕，並註冊
   AppBridge.actions.imageEditor。純像素運算在 src/image-core.js。
   本檔為一般 script（非 module），載入時 AppBridge 可能尚未就緒，
   一律透過 proxy 延遲取用。 */
(function () {
  'use strict';
  var B = new Proxy({}, {
    get: function (_, k) { return window.AppBridge ? window.AppBridge[k] : undefined; },
    set: function (_, k, v) { if (window.AppBridge) window.AppBridge[k] = v; return true; }
  });
  var Core = function () { return window.ImageCore; };
  function $(s, root) { return (root || document).querySelector(s); }

  var TOOLS = [
    ['crop', '裁切', '在圖片上拖曳框出要保留的範圍，再按「套用裁切」（或按 Enter）'],
    ['bg', '點選去背', '點一下要去除的背景顏色，整張圖同色像素變透明；可拖容差滑桿即時調整'],
    ['magic', '魔術棒', '點一下背景，只去除與點選處相連的同色區域（容差滑桿控制範圍）'],
    ['brush', '畫筆', '按住拖曳直接在圖片上繪製'],
    ['arrow', '箭頭', '拖曳畫出箭頭標示'],
    ['rect', '矩形', '拖曳畫出矩形框標示'],
    ['ellipse', '橢圓', '拖曳畫出橢圓框標示'],
    ['highlight', '螢光標示', '拖曳框出半透明螢光標示範圍'],
    ['text', '標註文字', '先在右側輸入文字，再點圖片位置放上文字'],
    ['callout', '標註', '先點目標位置，再拖出文字框（右側選樣式與文字）'],
    ['image', '圖片調整', '縮放大小、旋轉翻轉、亮度對比、濾鏡']
  ];

  var S = {
    built: false, open: false, ann: null, onApply: null,
    origW: 0, origH: 0, tool: 'crop', dirty: false,
    undoStack: [], redoStack: [], session: null,
    cropRect: null, drag: null, viewScale: 1, fitMode: true, calloutStyle: '紅色', calloutTarget: null,
    els: {}
  };

  /* ---------------- DOM 建立 ---------------- */
  function buildDom() {
    if (S.built) return;
    S.built = true;
    var root = document.createElement('div');
    root.id = 'ie-root';
    root.hidden = true;
    root.innerHTML =
      '<div id="ie-head">' +
        '<strong>圖片編輯器</strong><span id="ie-size" class="hint"></span>' +
        '<span class="ie-spacer"></span>' +
        '<button id="ie-undo" title="復原 (Ctrl+Z)">復原</button>' +
        '<button id="ie-redo" title="重做 (Ctrl+Y)">重做</button>' +
        '<button id="ie-zoom-out" title="縮小檢視（Ctrl+滾輪）">－</button>' +
        '<span id="ie-zoom-label">100%</span>' +
        '<button id="ie-zoom-in" title="放大檢視（Ctrl+滾輪）">＋</button>' +
        '<button id="ie-zoom-fit">適合視窗</button>' +
        '<button id="ie-zoom-actual">實際大小</button>' +
        '<button id="ie-save">另存圖片</button>' +
        '<button id="ie-cancel">取消</button>' +
        '<button id="ie-apply" class="primary">套用</button>' +
      '</div>' +
      '<div id="ie-main">' +
        '<div id="ie-tools">' +
          TOOLS.map(function (t) {
            return '<button class="ie-tool" data-tool="' + t[0] + '">' + t[1] + '</button>';
          }).join('') +
        '</div>' +
        '<div id="ie-stage"><div id="ie-wrap">' +
          '<canvas id="ie-canvas"></canvas><canvas id="ie-preview"></canvas>' +
        '</div></div>' +
        '<div id="ie-panel">' +
          '<section data-tools="crop"><h4>裁切</h4>' +
            '<div class="row"><button id="ie-crop-apply" disabled>套用裁切</button>' +
            '<button id="ie-crop-clear" disabled>清除框選</button></div>' +
            '<p class="hint" id="ie-crop-info">用左側「裁切」工具拖曳框選。</p></section>' +
          '<section data-tools="crop image"><h4>縮放大小</h4>' +
            '<div class="row"><label>寬（像素）</label><input id="ie-rw" type="number" min="1" max="20000"></div>' +
            '<div class="row"><label>高（像素）</label><input id="ie-rh" type="number" min="1" max="20000"></div>' +
            '<div class="row"><label>百分比</label><input id="ie-rpct" type="number" min="1" max="1000" value="100"><span>%</span></div>' +
            '<div class="row"><label>鎖定比例</label><input id="ie-rlock" type="checkbox" checked>' +
            '<button id="ie-resize-apply">套用縮放</button></div></section>' +
          '<section data-tools="bg magic image"><h4>背景透明</h4>' +
            '<div class="row"><label>容差</label><input id="ie-tol" type="range" min="0" max="200" value="32">' +
            '<span id="ie-tol-val">32</span></div>' +
            '<div class="row"><label>去背顏色</label><span id="ie-bg-swatch"></span><span id="ie-bg-hex" class="hint">尚未點選</span></div>' +
            '<div class="row"><label>整體不透明度</label><input id="ie-opacity" type="range" min="0" max="100" value="100">' +
            '<span id="ie-opacity-val">100%</span></div>' +
            '<p class="hint">點選去背／魔術棒在左側工具；不透明度/亮度等隨選即時生效（放開滑桿即確定）。</p></section>' +
          '<section data-tools="brush arrow rect ellipse highlight text callout"><h4 id="ie-mark-title">畫筆與標示</h4>' +
            '<div class="row" data-row="color"><label>顏色</label><input id="ie-color" type="color" value="#d32f2f"></div>' +
            '<div class="row" data-row="size"><label>粗細</label><input id="ie-brush-size" type="range" min="0.5" max="120" step="0.5" value="6">' +
            '<input id="ie-brush-size-num" type="number" min="0.5" max="300" step="0.5" value="6" title="粗細數值（可自訂，像素）"></div>' +
            '<div class="row" data-row="opacity"><label>不透明度</label><input id="ie-brush-opacity" type="range" min="0" max="100" value="100">' +
            '<span id="ie-brush-opacity-val">100%</span></div>' +
            '<div class="row" data-row="arrow"><label>箭頭樣式</label><select id="ie-arrow-style" title="箭頭樣式">' +
            '<option value="none">無箭頭</option><option value="solid" selected>實心三角</option>' +
            '<option value="hollow">空心三角</option><option value="open">開放箭頭</option>' +
            '<option value="dot">圓點</option><option value="diamond">菱形</option>' +
            '<option value="double">雙向箭頭</option><option value="curved">彎曲箭頭</option>' +
            '<option value="thick">粗箭頭</option></select></div>' +
            '<div class="row" data-row="arrowsize"><label>箭頭大小</label>' +
            '<input id="ie-arrow-size" type="number" min="0.4" max="3" step="0.1" value="1" title="箭頭大小倍率"></div>' +
            '<div class="row" data-row="leader"><label>引線線型</label>' +
            '<select id="ie-leader-style" title="引線線型">' +
            '<option value="solid">實線</option><option value="dashed">虛線</option>' +
            '<option value="dotted">點線</option></select></div>' +
            '<div class="row" data-row="leader"><label>引線形狀</label>' +
            '<select id="ie-leader-shape" title="引線直線或折線">' +
            '<option value="elbow">折線</option><option value="straight">直線</option></select></div>' +
            '<div class="row" data-row="fill"><label>填滿</label><input id="ie-fill-on" type="checkbox" title="圓圈/方框填滿開關">' +
            '<input id="ie-fill-color" type="color" value="#ffee58" title="填滿色"></div>' +
            '<div class="row" data-row="fillop"><label>填滿透明</label><input id="ie-fill-opacity" type="range" min="0" max="100" value="50">' +
            '<input id="ie-fill-opacity-num" type="number" min="0" max="100" value="50" title="填滿不透明度 %（可自訂）"></div>' +
            '<p class="hint" data-row="fillhint">填滿套用到矩形/橢圓（及空心、粗箭頭內部）；粗細滑桿與數值可互相同步自訂。</p></section>' +
          '<section data-tools="text callout"><h4>標註文字</h4>' +
            '<div class="row"><input id="ie-text" type="text" placeholder="輸入文字後點圖片位置" style="flex:1;min-width:0"></div>' +
            '<div class="row"><label>字型</label><select id="ie-text-font">' +
            '<option value="\"Microsoft JhengHei\",\"Noto Sans TC\",sans-serif">微軟正黑體</option>' +
            '<option value="\"DFKai-SB\",\"BiauKai\",serif">標楷體</option>' +
            '<option value="\"PMingLiU\",\"MingLiU\",serif">新細明體</option>' +
            '<option value="sans-serif">無襯線</option><option value="serif">襯線</option>' +
            '<option value="monospace">等寬</option></select></div>' +
            '<div class="row"><label>字級</label><input id="ie-text-size" type="number" min="8" max="400" value="36"><span>像素</span>' +
            '<label class="chk"><input id="ie-text-bold" type="checkbox" checked> 粗體</label>' +
            '<label class="chk"><input id="ie-text-italic" type="checkbox"> 斜體</label></div></section>' +
          '<section data-tools="callout"><h4>標註樣式</h4><div id="ie-callout-styles" class="callout-style-grid"></div>' +
            '<p class="hint">點選樣式即用；先點目標、再拖出文字框，文字用上方「標註文字」。</p></section>' +
          '<section data-tools="crop image"><h4>旋轉與翻轉</h4>' +
            '<div class="row wrap"><button id="ie-rot-left">左轉 90°</button>' +
            '<button id="ie-rot-right">右轉 90°</button></div>' +
            '<div class="row"><label>任意角度</label><input id="ie-angle" type="number" min="-360" max="360" value="15"><span>°</span>' +
            '<button id="ie-rot-apply">旋轉</button></div>' +
            '<div class="row wrap"><button id="ie-flip-h">水平翻轉</button>' +
            '<button id="ie-flip-v">垂直翻轉</button></div></section>' +
          '<section data-tools="image"><h4>調整（即時預覽）</h4>' +
            '<div class="row"><label>亮度</label><input id="ie-bright" type="range" min="-100" max="100" value="0"><span id="ie-bright-val">0</span></div>' +
            '<div class="row"><label>對比</label><input id="ie-contrast" type="range" min="-100" max="100" value="0"><span id="ie-contrast-val">0</span></div>' +
            '<div class="row"><label>飽和度</label><input id="ie-sat" type="range" min="-100" max="100" value="0"><span id="ie-sat-val">0</span></div>' +
            '<div class="row wrap"><button id="ie-adjust-apply">套用調整</button>' +
            '<button id="ie-adjust-reset">重設調整</button></div></section>' +
          '<section data-tools="image"><h4>濾鏡</h4>' +
            '<div class="row wrap"><button id="ie-f-gray">灰階</button>' +
            '<button id="ie-f-invert">反相</button>' +
            '<button id="ie-f-blur">模糊</button>' +
            '<button id="ie-f-sharpen">銳化</button></div></section>' +
        '</div>' +
      '</div>' +
      '<div id="ie-foot"><span id="ie-hint"></span></div>';
    document.body.appendChild(root);
    var ids = ['ie-root', 'ie-size', 'ie-undo', 'ie-redo', 'ie-zoom-out', 'ie-zoom-in',
      'ie-zoom-label', 'ie-zoom-fit', 'ie-zoom-actual', 'ie-save', 'ie-cancel', 'ie-apply',
      'ie-stage', 'ie-wrap', 'ie-canvas', 'ie-preview', 'ie-crop-apply', 'ie-crop-clear',
      'ie-crop-info', 'ie-rw', 'ie-rh', 'ie-rpct', 'ie-rlock', 'ie-resize-apply',
      'ie-tol', 'ie-tol-val', 'ie-bg-swatch', 'ie-bg-hex', 'ie-opacity', 'ie-opacity-val',
      'ie-color', 'ie-brush-size', 'ie-brush-size-num', 'ie-brush-opacity',
      'ie-arrow-style', 'ie-arrow-size', 'ie-leader-style', 'ie-fill-on', 'ie-fill-color', 'ie-fill-opacity', 'ie-fill-opacity-num',
      'ie-brush-opacity-val', 'ie-text', 'ie-text-size', 'ie-text-font', 'ie-text-bold', 'ie-text-italic', 'ie-callout-styles', 'ie-mark-title', 'ie-rot-left', 'ie-rot-right',
      'ie-angle', 'ie-rot-apply', 'ie-flip-h', 'ie-flip-v', 'ie-bright', 'ie-bright-val',
      'ie-contrast', 'ie-contrast-val', 'ie-sat', 'ie-sat-val', 'ie-adjust-apply',
      'ie-adjust-reset', 'ie-f-gray', 'ie-f-invert', 'ie-f-blur', 'ie-f-sharpen', 'ie-hint'];
    ids.forEach(function (id) { S.els[id] = document.getElementById(id); });
    bindEvents();
  }

  function el(id) { return S.els[id]; }
  function canvas() { return el('ie-canvas'); }
  function ctx() { return canvas().getContext('2d'); }
  function setHint(msg) { if (el('ie-hint')) el('ie-hint').textContent = msg || ''; }
  function status(msg) { setHint(msg); if (B.status) B.status(msg); }

  /* ---------------- 開啟 / 關閉 ---------------- */
  function open(ann, onCommit) {
    if (!ann || !ann.dataUrl) {
      if (B.status) B.status('此圖片沒有可編輯的像素資料，無法開啟圖片編輯器');
      return false;
    }
    return start(ann.dataUrl, ann, null, onCommit || null);
  }
  function openNew(dataUrl, onApply) {
    if (!dataUrl) return false;
    return start(dataUrl, null, onApply || null);
  }
  function selectedImageAnn() {
    try {
      if (!B.pages || B.selectedId == null) return null;
      var ann = null;
      B.pages.forEach(function (page) {
        var f = (page.anns || []).find(function (a) { return a.id === B.selectedId; });
        if (f) ann = f;
      });
      return ann && ['image', 'imageedit', 'signature'].indexOf(ann.type) >= 0 ? ann : null;
    } catch (e) { return null; }
  }
  function openSelected() {
    var ann = selectedImageAnn();
    if (!ann) { if (B.status) B.status('請先選取一張圖片，再開啟圖片編輯器'); return false; }
    return open(ann);
  }
  function start(dataUrl, ann, onApply, onCommit) {
    buildDom();
    var img = new Image();
    img.onload = function () {
      S.ann = ann; S.onApply = onApply; S.onCommit = onCommit || null; S.open = true; S.dirty = false;
      S.undoStack = []; S.redoStack = []; S.session = null; S.cropRect = null;
      S.fitMode = true;
      var c = canvas();
      c.width = img.naturalWidth; c.height = img.naturalHeight;
      ctx().clearRect(0, 0, c.width, c.height);
      ctx().drawImage(img, 0, 0);
      S.origW = c.width; S.origH = c.height;
      resetAdjustSliders();
      el('ie-tol').value = 32; el('ie-tol-val').textContent = '32';
      el('ie-bg-hex').textContent = '尚未點選';
      el('ie-bg-swatch').style.background = 'transparent';
      el('ie-root').hidden = false;
      setTool('crop');
      afterSizeChange();
      updateUndoBtns();
      requestAnimationFrame(function () { fitView(); });
      setHint('圖片編輯器：' + c.width + '×' + c.height +
        ' 像素。編輯後按右上「套用」寫回文件（輸出 PNG 以保留透明）。');
    };
    img.onerror = function () {
      if (B.status) B.status('圖片載入失敗，無法開啟圖片編輯器');
    };
    img.src = dataUrl;
    return true;
  }
  function close(force) {
    if (!S.open) return;
    if (!force && S.dirty && typeof confirm === 'function' &&
        !confirm('圖片已修改但尚未套用，確定要放棄這些修改嗎？')) return;
    S.open = false; S.ann = null; S.onApply = null; S.onCommit = null; S.session = null;
    S.cropRect = null; S.drag = null;
    if (el('ie-root')) el('ie-root').hidden = true;
  }

  /* ---------------- 歷史（編輯器內復原/重做） ---------------- */
  function snapshot() {
    var c = canvas();
    return { w: c.width, h: c.height, img: ctx().getImageData(0, 0, c.width, c.height) };
  }
  function restoreSnap(snap) {
    var c = canvas();
    c.width = snap.w; c.height = snap.h;
    ctx().putImageData(snap.img, 0, 0);
    S.cropRect = null;
    clearPreview();
    afterSizeChange();
  }
  function pushUndo() {
    S.undoStack.push(snapshot());
    if (S.undoStack.length > 25) S.undoStack.shift();
    S.redoStack = [];
    S.dirty = true;
    updateUndoBtns();
  }
  function undo() {
    finalizeSession();
    if (!S.undoStack.length) return;
    S.redoStack.push(snapshot());
    restoreSnap(S.undoStack.pop());
    updateUndoBtns();
    setHint('已復原');
  }
  function redo() {
    finalizeSession();
    if (!S.redoStack.length) return;
    S.undoStack.push(snapshot());
    restoreSnap(S.redoStack.pop());
    updateUndoBtns();
    setHint('已重做');
  }
  function updateUndoBtns() {
    if (!S.built) return;
    el('ie-undo').disabled = !S.undoStack.length;
    el('ie-redo').disabled = !S.redoStack.length;
  }

  /* ---------------- 即時預覽 session（調整 / 點選去背） ----------------
     session 開始時把編輯前狀態推入 undo，預覽一律由 base 重新計算，
     所以滑桿來回拖不會累積誤差。做其他操作前先 finalize（保留畫面）。 */
  function finalizeSession() {
    if (!S.session) return;
    var kind = S.session.kind;
    S.session = null;
    if (kind === 'adjust') resetAdjustSliders();
  }
  function resetAdjustSliders() {
    if (!S.built) return;
    el('ie-bright').value = 0; el('ie-bright-val').textContent = '0';
    el('ie-contrast').value = 0; el('ie-contrast-val').textContent = '0';
    el('ie-sat').value = 0; el('ie-sat-val').textContent = '0';
    el('ie-opacity').value = 100; el('ie-opacity-val').textContent = '100%';
  }
  function startSession(kind) {
    if (S.session && S.session.kind === kind) return S.session;
    finalizeSession();
    pushUndo();
    S.session = { kind: kind, base: snapshot().img, rgb: null };
    return S.session;
  }
  function previewAdjust() {
    var s = startSession('adjust');
    var copy = new ImageData(new Uint8ClampedArray(s.base.data), s.base.width, s.base.height);
    Core().adjustPixels(copy.data, {
      brightness: +el('ie-bright').value,
      contrast: +el('ie-contrast').value,
      saturation: +el('ie-sat').value,
      opacity: +el('ie-opacity').value / 100
    });
    ctx().putImageData(copy, 0, 0);
  }
  function resetAdjust() {
    if (S.session && S.session.kind === 'adjust') {
      ctx().putImageData(S.session.base, 0, 0);
      S.session = null;
      S.undoStack.pop(); // 撤掉 session 開始時推入的那一步
      updateUndoBtns();
    }
    resetAdjustSliders();
    setHint('調整已重設');
  }
  function previewBgRemove() {
    var s = S.session;
    if (!s || s.kind !== 'bg' || !s.rgb) return;
    var copy = new ImageData(new Uint8ClampedArray(s.base.data), s.base.width, s.base.height);
    var removed = Core().removeBackground(copy.data, copy.width, copy.height,
      s.rgb, +el('ie-tol').value);
    ctx().putImageData(copy, 0, 0);
    setHint('點選去背：已去除 ' + removed + ' 個像素（容差 ' + el('ie-tol').value +
      '），拖容差滑桿可即時調整，做其他操作即確定。');
  }

  /* ---------------- 尺寸 / 檢視 ---------------- */
  function afterSizeChange() {
    var c = canvas(), p = el('ie-preview');
    p.width = c.width; p.height = c.height;
    el('ie-size').textContent = c.width + '×' + c.height + ' 像素' +
      (S.origW && (c.width !== S.origW || c.height !== S.origH)
        ? '（原始 ' + S.origW + '×' + S.origH + '）' : '');
    el('ie-rw').value = c.width;
    el('ie-rh').value = c.height;
    el('ie-rpct').value = 100;
    updateCropUi();
    if (S.fitMode) fitView(); else applyViewScale();
  }
  function applyViewScale() {
    var c = canvas(), p = el('ie-preview');
    var w = Math.max(1, Math.round(c.width * S.viewScale));
    var h = Math.max(1, Math.round(c.height * S.viewScale));
    c.style.width = w + 'px'; c.style.height = h + 'px';
    p.style.width = w + 'px'; p.style.height = h + 'px';
    el('ie-zoom-label').textContent = Math.round(S.viewScale * 100) + '%';
  }
  function fitView() {
    var stage = el('ie-stage'), c = canvas();
    if (!stage || !c.width) return;
    var availW = Math.max(50, stage.clientWidth - 32);
    var availH = Math.max(50, stage.clientHeight - 32);
    S.viewScale = Math.min(availW / c.width, availH / c.height, 8);
    S.fitMode = true;
    applyViewScale();
  }
  function setViewScale(s) {
    S.viewScale = Math.max(0.02, Math.min(16, s));
    S.fitMode = false;
    applyViewScale();
  }
  function replaceCanvas(newCanvas) {
    var c = canvas();
    c.width = newCanvas.width; c.height = newCanvas.height;
    ctx().clearRect(0, 0, c.width, c.height);
    ctx().drawImage(newCanvas, 0, 0);
    S.cropRect = null;
    clearPreview();
    afterSizeChange();
  }
  function makeCanvas(w, h) {
    var c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(w)); c.height = Math.max(1, Math.round(h));
    return c;
  }

  /* ---------------- 工具切換 ---------------- */
  function setTool(tool) {
    S.tool = tool;
    S.cropRect = null;
    clearPreview();
    updateCropUi();
    Array.prototype.forEach.call(document.querySelectorAll('.ie-tool'), function (b) {
      b.classList.toggle('active', b.dataset.tool === tool);
    });
    // #59 右側面板依工具顯示，不全攤開
    Array.prototype.forEach.call(document.querySelectorAll('#ie-panel section'), function (sec) {
      var tools = (sec.dataset.tools || '').split(' ');
      sec.hidden = tools.indexOf(tool) < 0;
    });
    var rowMap = {
      brush: ['color', 'size', 'opacity'],
      arrow: ['color', 'size', 'opacity', 'arrow', 'arrowsize', 'fill', 'fillop', 'fillhint'],
      rect: ['color', 'size', 'opacity', 'fill', 'fillop', 'fillhint'],
      ellipse: ['color', 'size', 'opacity', 'fill', 'fillop', 'fillhint'],
      highlight: ['color', 'opacity'],
      text: ['color', 'opacity'],
      callout: ['color', 'size', 'opacity', 'arrow', 'arrowsize', 'leader']
    };
    var rows = rowMap[tool] || [];
    Array.prototype.forEach.call(document.querySelectorAll('#ie-panel [data-row]'), function (r) {
      r.hidden = rows.indexOf(r.dataset.row) < 0;
    });
    var titles = { brush: '畫筆', arrow: '箭頭', rect: '矩形', ellipse: '橢圓',
      highlight: '螢光標示', text: '文字顏色', callout: '標註線條' };
    if (el('ie-mark-title')) el('ie-mark-title').textContent = titles[tool] || '畫筆與標示';
    var found = TOOLS.find(function (t) { return t[0] === tool; });
    if (found) setHint(found[1] + '：' + found[2]);
    canvas().style.cursor =
      tool === 'brush' ? 'crosshair' :
      (tool === 'bg' || tool === 'magic' || tool === 'text') ? 'pointer' : 'crosshair';
  }

  /* ---------------- 裁切 / 縮放 / 旋轉 / 翻轉 / 濾鏡 ---------------- */
  function updateCropUi() {
    if (!S.built) return;
    var has = !!S.cropRect;
    el('ie-crop-apply').disabled = !has;
    el('ie-crop-clear').disabled = !has;
    el('ie-crop-info').textContent = has
      ? '框選範圍 ' + Math.round(S.cropRect.w) + '×' + Math.round(S.cropRect.h) +
        ' 像素，按「套用裁切」或 Enter。'
      : '用左側「裁切」工具拖曳框選。';
  }
  function drawCropPreview() {
    var p = el('ie-preview'), pc = p.getContext('2d');
    pc.clearRect(0, 0, p.width, p.height);
    if (!S.cropRect) return;
    var r = S.cropRect;
    pc.fillStyle = 'rgba(0,0,0,0.45)';
    pc.fillRect(0, 0, p.width, p.height);
    pc.clearRect(r.x, r.y, r.w, r.h);
    pc.strokeStyle = '#2f6fed';
    pc.lineWidth = Math.max(1, 1.5 / S.viewScale);
    pc.setLineDash([6 / S.viewScale, 4 / S.viewScale]);
    pc.strokeRect(r.x, r.y, r.w, r.h);
    pc.setLineDash([]);
  }
  function applyCrop() {
    if (!S.cropRect) return;
    finalizeSession();
    var r = {
      x: Math.max(0, Math.round(S.cropRect.x)), y: Math.max(0, Math.round(S.cropRect.y)),
      w: Math.round(S.cropRect.w), h: Math.round(S.cropRect.h)
    };
    r.w = Math.min(r.w, canvas().width - r.x);
    r.h = Math.min(r.h, canvas().height - r.y);
    if (r.w < 1 || r.h < 1) { setHint('裁切範圍太小'); return; }
    pushUndo();
    var out = makeCanvas(r.w, r.h);
    out.getContext('2d').drawImage(canvas(), r.x, r.y, r.w, r.h, 0, 0, r.w, r.h);
    replaceCanvas(out);
    setHint('已裁切為 ' + r.w + '×' + r.h + ' 像素');
  }
  function applyResize() {
    var w = Math.max(1, Math.min(20000, Math.round(+el('ie-rw').value || canvas().width)));
    var h = Math.max(1, Math.min(20000, Math.round(+el('ie-rh').value || canvas().height)));
    if (w === canvas().width && h === canvas().height) { setHint('尺寸未變更'); return; }
    finalizeSession();
    pushUndo();
    var out = makeCanvas(w, h);
    var oc = out.getContext('2d');
    oc.imageSmoothingEnabled = true;
    oc.imageSmoothingQuality = 'high';
    oc.drawImage(canvas(), 0, 0, w, h);
    replaceCanvas(out);
    setHint('已縮放為 ' + w + '×' + h + ' 像素');
  }
  function rotate(deg) {
    if (!deg) return;
    finalizeSession();
    pushUndo();
    var c = canvas();
    var rad = deg * Math.PI / 180;
    var cos = Math.abs(Math.cos(rad)), sin = Math.abs(Math.sin(rad));
    var out = makeCanvas(c.width * cos + c.height * sin, c.width * sin + c.height * cos);
    var oc = out.getContext('2d');
    oc.translate(out.width / 2, out.height / 2);
    oc.rotate(rad);
    oc.drawImage(c, -c.width / 2, -c.height / 2);
    replaceCanvas(out);
    setHint('已旋轉 ' + deg + '°，尺寸 ' + out.width + '×' + out.height);
  }
  function flip(horizontal) {
    finalizeSession();
    pushUndo();
    var c = canvas();
    var out = makeCanvas(c.width, c.height);
    var oc = out.getContext('2d');
    oc.translate(horizontal ? c.width : 0, horizontal ? 0 : c.height);
    oc.scale(horizontal ? -1 : 1, horizontal ? 1 : -1);
    oc.drawImage(c, 0, 0);
    replaceCanvas(out);
    setHint(horizontal ? '已水平翻轉' : '已垂直翻轉');
  }
  function filterOp(name) {
    finalizeSession();
    pushUndo();
    var c = canvas();
    var img = ctx().getImageData(0, 0, c.width, c.height);
    if (name === 'gray') Core().adjustPixels(img.data, { grayscale: true });
    else if (name === 'invert') Core().adjustPixels(img.data, { invert: true });
    else if (name === 'blur') Core().convolve(img.data, c.width, c.height, Core().KERNELS.gaussian);
    else if (name === 'sharpen') Core().convolve(img.data, c.width, c.height, Core().KERNELS.sharpen);
    ctx().putImageData(img, 0, 0);
    setHint('已套用' + ({ gray: '灰階', invert: '反相', blur: '模糊', sharpen: '銳化' })[name]);
  }

  /* ---------------- 繪圖（畫筆 / 標示 / 文字） ---------------- */
  function clearPreview() {
    if (!S.built) return;
    var p = el('ie-preview');
    p.getContext('2d').clearRect(0, 0, p.width, p.height);
  }
  function lineWidthVal() {
    var v = parseFloat(el('ie-brush-size-num') ? el('ie-brush-size-num').value
      : el('ie-brush-size').value);
    return Math.max(0.5, Math.min(300, v || 6));
  }
  function fillStyle() {
    return {
      on: !!(el('ie-fill-on') && el('ie-fill-on').checked),
      color: el('ie-fill-color') ? el('ie-fill-color').value : '#ffee58',
      opacity: Math.max(0, Math.min(100,
        parseFloat(el('ie-fill-opacity-num') ? el('ie-fill-opacity-num').value : 50) || 0)) / 100
    };
  }
  function markStyle(c) {
    c.strokeStyle = el('ie-color').value;
    c.fillStyle = el('ie-color').value;
    c.lineWidth = lineWidthVal();
    c.globalAlpha = +el('ie-brush-opacity').value / 100;
    c.lineCap = 'round';
    c.lineJoin = 'round';
  }
  function arrowHead(c, tipX, tipY, ang, style) {
    if (style === 'none') return;
    var sizeMul = window.CalloutCore && window.CalloutCore.clampArrowSize
      ? window.CalloutCore.clampArrowSize(el('ie-arrow-size') ? el('ie-arrow-size').value : 1) : 1;
    var head = Math.max(12, lineWidthVal() * 3.5) * sizeMul *
      (style === 'thick' ? 1.45 : 1);
    if (style === 'dot' || style === 'diamond') {
      var r = Math.max(4, head * 0.42);
      var cx = tipX - Math.cos(ang) * r, cy = tipY - Math.sin(ang) * r;
      c.beginPath();
      if (style === 'dot') { c.arc(cx, cy, r, 0, Math.PI * 2); c.fill(); }
      else {
        var ux = Math.cos(ang), uy = Math.sin(ang), nx = -uy, ny = ux;
        var pts = [[tipX, tipY], [cx + nx * r * 0.75, cy + ny * r * 0.75],
          [tipX - ux * head, tipY - uy * head],
          [cx - nx * r * 0.75, cy - ny * r * 0.75]];
        pts.forEach(function (q, i) { i ? c.lineTo(q[0], q[1]) : c.moveTo(q[0], q[1]); });
        c.closePath(); c.fill(); c.stroke();
      }
      return;
    }
    var p1x = tipX - head * Math.cos(ang - Math.PI / 6);
    var p1y = tipY - head * Math.sin(ang - Math.PI / 6);
    var p2x = tipX - head * Math.cos(ang + Math.PI / 6);
    var p2y = tipY - head * Math.sin(ang + Math.PI / 6);
    var f = fillStyle();
    if (style === 'open') {
      c.beginPath();
      c.moveTo(p1x, p1y); c.lineTo(tipX, tipY); c.lineTo(p2x, p2y);
      c.stroke();
      return;
    }
    c.beginPath();
    c.moveTo(tipX, tipY); c.lineTo(p1x, p1y); c.lineTo(p2x, p2y);
    c.closePath();
    if (style === 'hollow') {
      if (f.on) {
        var oldA = c.globalAlpha, oldF = c.fillStyle;
        c.fillStyle = f.color;
        c.globalAlpha = oldA * f.opacity;
        c.fill();
        c.globalAlpha = oldA; c.fillStyle = oldF;
      }
      c.stroke();
    } else c.fill();
  }
  function drawShape(c, tool, x0, y0, x1, y1) {
    markStyle(c);
    var f = fillStyle();
    var baseAlpha = c.globalAlpha;
    var fillPath = function () {
      if (!f.on) return;
      var oldF = c.fillStyle;
      c.fillStyle = f.color;
      c.globalAlpha = baseAlpha * f.opacity;
      c.fill();
      c.globalAlpha = baseAlpha; c.fillStyle = oldF;
    };
    if (tool === 'rect') {
      c.beginPath();
      c.rect(Math.min(x0, x1), Math.min(y0, y1), Math.abs(x1 - x0), Math.abs(y1 - y0));
      fillPath();
      c.stroke();
    } else if (tool === 'ellipse') {
      c.beginPath();
      c.ellipse((x0 + x1) / 2, (y0 + y1) / 2,
        Math.abs(x1 - x0) / 2, Math.abs(y1 - y0) / 2, 0, 0, Math.PI * 2);
      fillPath();
      c.stroke();
    } else if (tool === 'highlight') {
      c.globalAlpha = (+el('ie-brush-opacity').value / 100) * 0.35;
      c.fillRect(Math.min(x0, x1), Math.min(y0, y1), Math.abs(x1 - x0), Math.abs(y1 - y0));
    } else if (tool === 'arrow') {
      var style = el('ie-arrow-style') ? el('ie-arrow-style').value : 'solid';
      var ang = Math.atan2(y1 - y0, x1 - x0);
      var len = Math.hypot(x1 - x0, y1 - y0) || 1;
      if (style === 'thick') {
        var headLen = Math.min(len * 0.45, Math.max(24, lineWidthVal() * 6));
        var hw = Math.max(12, lineWidthVal() * 2.6);
        var sw = hw * 0.42;
        var ux = Math.cos(ang), uy = Math.sin(ang), nx = -uy, ny = ux;
        var bx = x1 - ux * headLen, by = y1 - uy * headLen;
        var pts = [
          [x0 + nx * sw, y0 + ny * sw], [bx + nx * sw, by + ny * sw],
          [bx + nx * hw, by + ny * hw], [x1, y1],
          [bx - nx * hw, by - ny * hw], [bx - nx * sw, by - ny * sw],
          [x0 - nx * sw, y0 - ny * sw]
        ];
        c.beginPath();
        pts.forEach(function (q, i) { i ? c.lineTo(q[0], q[1]) : c.moveTo(q[0], q[1]); });
        c.closePath();
        if (f.on) {
          var oldF2 = c.fillStyle;
          c.fillStyle = f.color;
          c.globalAlpha = baseAlpha * Math.max(f.opacity, 0.85);
          c.fill();
          c.globalAlpha = baseAlpha; c.fillStyle = oldF2;
        } else c.fill();
        c.stroke();
      } else if (style === 'curved') {
        var mx = (x0 + x1) / 2, my = (y0 + y1) / 2;
        var bend = len * 0.28;
        var cxp = mx - Math.sin(ang) * bend, cyp = my + Math.cos(ang) * bend;
        c.beginPath();
        c.moveTo(x0, y0);
        c.quadraticCurveTo(cxp, cyp, x1, y1);
        c.stroke();
        arrowHead(c, x1, y1, Math.atan2(y1 - cyp, x1 - cxp), 'solid');
      } else {
        c.beginPath();
        c.moveTo(x0, y0); c.lineTo(x1, y1); c.stroke();
        arrowHead(c, x1, y1, ang, style);
        if (style === 'double') arrowHead(c, x0, y0, ang + Math.PI, 'solid');
      }
    }
    c.globalAlpha = 1;
  }
  function placeText(x, y) {
    var text = el('ie-text').value.trim();
    if (!text) {
      setHint('請先在右側「標註文字」輸入文字，再點圖片位置');
      el('ie-text').focus();
      return;
    }
    finalizeSession();
    pushUndo();
    var c = ctx();
    var size = Math.max(8, +el('ie-text-size').value || 36);
    c.font = (el('ie-text-italic').checked ? 'italic ' : '') +
      (el('ie-text-bold').checked ? 'bold ' : '') + size + 'px ' + el('ie-text-font').value;
    c.fillStyle = el('ie-color').value;
    c.globalAlpha = +el('ie-brush-opacity').value / 100;
    c.textBaseline = 'top';
    text.split('\n').forEach(function (line, i) {
      c.fillText(line, x, y + i * size * 1.3);
    });
    c.globalAlpha = 1;
    setHint('已放上標註文字');
  }

  function drawCallout(c, target, box) {
    var CC = window.CalloutCore;
    var st = CC ? CC.styleByName(S.calloutStyle) : { color: '#d32f2f' };
    var col = el('ie-color').value || st.color;
    c.save();
    c.strokeStyle = col; c.fillStyle = col;
    c.lineWidth = lineWidthVal();
    c.globalAlpha = +el('ie-brush-opacity').value / 100;
    c.lineCap = 'round'; c.lineJoin = 'round';
    if (CC) {
      var lp = CC.leaderPoints(target, box, el('ie-leader-shape') ? el('ie-leader-shape').value : 'elbow');
      var leaderStyle = el('ie-leader-style') ? el('ie-leader-style').value : 'solid';
      c.save();
      if (leaderStyle === 'dashed') c.setLineDash([9, 6]);
      else if (leaderStyle === 'dotted') c.setLineDash([2, 6]);
      c.beginPath();
      if (el('ie-arrow-style') && el('ie-arrow-style').value === 'curved') {
        c.moveTo(lp[0][0], lp[0][1]);
        c.quadraticCurveTo(lp[1][0], lp[lp.length-1][1], lp[lp.length-1][0], lp[lp.length-1][1]);
      } else lp.forEach(function (q, i) { i ? c.lineTo(q[0], q[1]) : c.moveTo(q[0], q[1]); });
      c.stroke();
      c.restore();
      var astyle = el('ie-arrow-style') ? el('ie-arrow-style').value : 'solid';
      var ang = Math.atan2(lp[0][1] - lp[1][1], lp[0][0] - lp[1][0]);
      arrowHead(c, target[0], target[1], ang,
        ['curved', 'double'].indexOf(astyle) >= 0 ? 'solid' : astyle);
      if (astyle === 'double') {
        var ang2 = Math.atan2(lp[lp.length-1][1] - lp[lp.length-2][1], lp[lp.length-1][0] - lp[lp.length-2][0]);
        arrowHead(c, lp[lp.length-1][0], lp[lp.length-1][1], ang2, 'solid');
      }
    }
    var pts = CC && CC.shapePoints ? CC.shapePoints(box.x, box.y, box.w, box.h, st.shape || (st.cloud ? 'cloud' : 'rect'))
      : [[box.x, box.y], [box.x + box.w, box.y], [box.x + box.w, box.y + box.h], [box.x, box.y + box.h]];
    c.beginPath();
    pts.forEach(function (q, i) { i ? c.lineTo(q[0], q[1]) : c.moveTo(q[0], q[1]); });
    c.closePath();
    c.fillStyle = st.fill || '#ffffff';
    c.globalAlpha = (+el('ie-brush-opacity').value / 100) * (st.fill ? 0.9 : 1);
    c.fill();
    c.globalAlpha = +el('ie-brush-opacity').value / 100;
    c.strokeStyle = col;
    if (st.borderStyle === 'dotted') c.setLineDash([2, 6]);
    else if (st.dashed) c.setLineDash([8, 6]);
    c.lineWidth = Math.max(1, (c.lineWidth || 3) * (st.lineWidthMul || 1));
    c.stroke();
    if (st.borderStyle === 'double' && CC && CC.shapePoints) {
      var inner = CC.shapePoints(box.x + 5, box.y + 5, box.w - 10, box.h - 10, st.shape || 'rect');
      c.beginPath(); inner.forEach(function (q, i) { i ? c.lineTo(q[0], q[1]) : c.moveTo(q[0], q[1]); });
      c.closePath(); c.stroke();
    }
    c.setLineDash([]);
    var text = el('ie-text').value.trim() || '標註文字';
    var size = Math.max(8, +el('ie-text-size').value || 36);
    c.font = (el('ie-text-italic').checked ? 'italic ' : '') +
      (el('ie-text-bold').checked ? 'bold ' : '') + size + 'px ' + el('ie-text-font').value;
    c.fillStyle = st.textColor || (st.fill ? '#ffffff' : col);
    c.textBaseline = 'top';
    text.split('\n').forEach(function (line, i) {
      c.fillText(line, box.x + 10, box.y + 8 + i * size * 1.3, Math.max(10, box.w - 20));
    });
    c.restore();
  }

  /* ---------------- 指標操作 ---------------- */
  function imagePos(e) {
    var c = canvas();
    var r = c.getBoundingClientRect();
    return {
      x: (e.clientX - r.left) * c.width / r.width,
      y: (e.clientY - r.top) * c.height / r.height
    };
  }
  function sampleColor(x, y) {
    var c = canvas();
    var px = Math.max(0, Math.min(c.width - 1, Math.floor(x)));
    var py = Math.max(0, Math.min(c.height - 1, Math.floor(y)));
    var d = ctx().getImageData(px, py, 1, 1).data;
    return [d[0], d[1], d[2]];
  }
  function hexOf(rgb) {
    return '#' + rgb.map(function (v) {
      return ('0' + v.toString(16)).slice(-2);
    }).join('');
  }
  function onPointerDown(e) {
    if (!S.open || e.button !== 0) return;
    e.preventDefault();
    canvas().setPointerCapture(e.pointerId);
    var p = imagePos(e);
    if (S.tool === 'bg') {
      finalizeSession();
      var rgb = sampleColor(p.x, p.y);
      var s = startSession('bg');
      s.rgb = rgb;
      el('ie-bg-swatch').style.background = hexOf(rgb);
      el('ie-bg-hex').textContent = hexOf(rgb);
      previewBgRemove();
      return;
    }
    if (S.tool === 'magic') {
      finalizeSession();
      pushUndo();
      var c = canvas();
      var img = ctx().getImageData(0, 0, c.width, c.height);
      var removed = Core().floodRemove(img.data, c.width, c.height,
        p.x, p.y, +el('ie-tol').value);
      if (removed > 0) {
        ctx().putImageData(img, 0, 0);
        setHint('魔術棒：已去除相連區域 ' + removed + ' 個像素');
      } else {
        S.undoStack.pop(); updateUndoBtns();
        setHint('魔術棒：此處沒有可去除的像素（可能已透明）');
      }
      return;
    }
    if (S.tool === 'text') { placeText(p.x, p.y); return; }
    if (S.tool === 'callout') {
      if (!S.calloutTarget) {
        S.calloutTarget = [p.x, p.y];
        setHint('標註：已點目標，現在拖出文字框');
        return;
      }
      S.drag = { tool: 'callout', x0: p.x, y0: p.y, lastX: p.x, lastY: p.y };
      finalizeSession();
      return;
    }
    if (S.tool === 'image') return;
    S.drag = { tool: S.tool, x0: p.x, y0: p.y, lastX: p.x, lastY: p.y };
    if (S.tool === 'brush') {
      finalizeSession();
      pushUndo();
      var bc = ctx();
      markStyle(bc);
      bc.beginPath();
      bc.moveTo(p.x, p.y); bc.lineTo(p.x + 0.01, p.y + 0.01); bc.stroke();
      bc.globalAlpha = 1;
    } else if (['arrow', 'rect', 'ellipse', 'highlight'].indexOf(S.tool) >= 0) {
      finalizeSession();
    }
  }
  function onPointerMove(e) {
    if (!S.drag) return;
    var p = imagePos(e);
    var d = S.drag;
    if (d.tool === 'brush') {
      var bc = ctx();
      markStyle(bc);
      bc.beginPath();
      bc.moveTo(d.lastX, d.lastY); bc.lineTo(p.x, p.y); bc.stroke();
      bc.globalAlpha = 1;
    } else if (d.tool === 'crop') {
      var c = canvas();
      var x = Math.max(0, Math.min(d.x0, p.x)), y = Math.max(0, Math.min(d.y0, p.y));
      S.cropRect = {
        x: x, y: y,
        w: Math.min(c.width, Math.max(d.x0, p.x)) - x,
        h: Math.min(c.height, Math.max(d.y0, p.y)) - y
      };
      drawCropPreview();
      updateCropUi();
    } else if (d.tool === 'callout') {
      clearPreview();
      drawCallout(el('ie-preview').getContext('2d'), S.calloutTarget, {
        x: Math.min(d.x0, p.x), y: Math.min(d.y0, p.y),
        w: Math.abs(p.x - d.x0), h: Math.abs(p.y - d.y0) });
    } else {
      clearPreview();
      drawShape(el('ie-preview').getContext('2d'), d.tool, d.x0, d.y0, p.x, p.y);
    }
    d.lastX = p.x; d.lastY = p.y;
  }
  function onPointerUp(e) {
    if (!S.drag) return;
    var d = S.drag;
    S.drag = null;
    var p = imagePos(e);
    if (d.tool === 'callout') {
      clearPreview();
      var box = { x: Math.min(d.x0, p.x), y: Math.min(d.y0, p.y),
        w: Math.abs(p.x - d.x0), h: Math.abs(p.y - d.y0) };
      if (box.w > 30 && box.h > 20) {
        pushUndo();
        drawCallout(ctx(), S.calloutTarget, box);
        setHint('已畫入標註（' + S.calloutStyle + '）');
      } else setHint('文字框太小，請拖大一點');
      S.calloutTarget = null;
    } else if (['arrow', 'rect', 'ellipse', 'highlight'].indexOf(d.tool) >= 0) {
      clearPreview();
      if (Math.abs(p.x - d.x0) > 2 || Math.abs(p.y - d.y0) > 2) {
        pushUndo();
        drawShape(ctx(), d.tool, d.x0, d.y0, p.x, p.y);
        setHint('已畫上標示');
      }
    } else if (d.tool === 'crop') {
      if (!S.cropRect || S.cropRect.w < 3 || S.cropRect.h < 3) {
        S.cropRect = null; clearPreview();
      }
      updateCropUi();
    }
  }

  /* ---------------- 另存 / 套用 ---------------- */
  function dataUrlToBytes(dataUrl) {
    var b64 = String(dataUrl).split(',')[1] || '';
    var bin = atob(b64), out = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  async function saveImage() {
    finalizeSession();
    var dataUrl = canvas().toDataURL('image/png');
    var bytes = dataUrlToBytes(dataUrl);
    try {
      if (window.api && window.api.saveFile) {
        var saved = await window.api.saveFile(bytes, '編輯後圖片.png');
        setHint(saved ? '已另存圖片：' + saved : '已取消另存圖片');
        return;
      }
      throw new Error('no api');
    } catch (err) {
      var a = document.createElement('a');
      a.href = dataUrl;
      a.download = '編輯後圖片.png';
      a.click();
      setHint('已下載編輯後圖片.png');
    }
  }
  function apply() {
    finalizeSession();
    var c = canvas();
    var dataUrl = c.toDataURL('image/png');
    var ratioX = S.origW ? c.width / S.origW : 1;
    var ratioY = S.origH ? c.height / S.origH : 1;
    if (S.ann) {
      var ann = S.ann;
      if (B.pushHistory) B.pushHistory();
      ann.dataUrl = dataUrl;
      ann.w = Math.max(1, (ann.w || c.width * 0.75) * ratioX);
      ann.h = Math.max(1, (ann.h || c.height * 0.75) * ratioY);
      if (B.drawOverlay) B.drawOverlay();
      if (S.onCommit) S.onCommit();
      if (B.updateProps) B.updateProps();
      status('已套用編輯後圖片（' + c.width + '×' + c.height + ' 像素，PNG）');
    } else if (S.onApply) {
      S.onApply(dataUrl, { width: c.width, height: c.height, ratioX: ratioX, ratioY: ratioY });
      status('已套用編輯後圖片（' + c.width + '×' + c.height + ' 像素，PNG）');
    }
    close(true);
  }

  /* ---------------- 事件綁定 ---------------- */
  function bindEvents() {
    if (window.CalloutCore && el('ie-callout-styles')) {
      el('ie-callout-styles').innerHTML = window.CalloutCore.STYLES.map(function (st) {
        return '<button type="button" class="callout-style-btn" data-style="' + st.name + '">' +
          '<span class="cs-box cs-' + (st.shape || 'rect') + (st.borderStyle === 'dotted' ? ' cs-dotted' : st.dashed ? ' cs-dashed' : '') + (st.borderStyle === 'double' ? ' cs-double' : '') +
          '" style="border-color:' + st.color + ';background:' + (st.fill || '#fff') +
          ';color:' + (st.textColor || (st.fill ? '#fff' : st.color)) + ';border-width:' + (st.lineWidthMul > 1.5 ? 4 : 2) + 'px">T</span>' +
          '<span class="cs-name">' + st.name + '</span></button>';
      }).join('');
      Array.prototype.forEach.call(el('ie-callout-styles').querySelectorAll('.callout-style-btn'),
        function (btn) {
          btn.addEventListener('click', function () {
            S.calloutStyle = btn.dataset.style;
            var st = window.CalloutCore.styleByName(S.calloutStyle);
            el('ie-color').value = st.color;
            setHint('標註樣式：' + st.name + '，先點目標、再拖出文字框');
          });
        });
    }
    Array.prototype.forEach.call(document.querySelectorAll('.ie-tool'), function (b) {
      b.addEventListener('click', function () { setTool(b.dataset.tool); });
    });
    var c = canvas();
    c.addEventListener('pointerdown', onPointerDown);
    c.addEventListener('pointermove', onPointerMove);
    c.addEventListener('pointerup', onPointerUp);
    c.addEventListener('pointercancel', function () { S.drag = null; clearPreview(); });
    c.addEventListener('dblclick', function () { if (S.tool === 'crop') applyCrop(); });

    el('ie-undo').addEventListener('click', undo);
    el('ie-redo').addEventListener('click', redo);
    el('ie-cancel').addEventListener('click', function () { close(false); });
    el('ie-apply').addEventListener('click', apply);
    el('ie-save').addEventListener('click', saveImage);
    el('ie-zoom-in').addEventListener('click', function () { setViewScale(S.viewScale * 1.25); });
    el('ie-zoom-out').addEventListener('click', function () { setViewScale(S.viewScale / 1.25); });
    el('ie-zoom-fit').addEventListener('click', fitView);
    el('ie-zoom-actual').addEventListener('click', function () { setViewScale(1); });
    // Ctrl+滾輪放大/縮小圖片：以游標位置為錨點，該點不漂移；一般滾輪照常捲動
    el('ie-stage').addEventListener('wheel', function (e) {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      var stage = el('ie-stage'), c = canvas();
      var before = c.getBoundingClientRect();
      if (!before.width || !before.height) return;
      var delta = e.deltaY;
      if (e.deltaMode === 1) delta *= 16;
      else if (e.deltaMode === 2) delta *= stage.clientHeight || 600;
      var factor = Math.max(0.5, Math.min(2, Math.exp(-delta * 0.0015)));
      if (factor === 1) return;
      var fx = (e.clientX - before.left) / before.width;
      var fy = (e.clientY - before.top) / before.height;
      setViewScale(S.viewScale * factor);
      var after = c.getBoundingClientRect();
      stage.scrollLeft += after.left - (e.clientX - fx * after.width);
      stage.scrollTop += after.top - (e.clientY - fy * after.height);
    }, { passive: false });

    el('ie-crop-apply').addEventListener('click', applyCrop);
    el('ie-crop-clear').addEventListener('click', function () {
      S.cropRect = null; clearPreview(); updateCropUi();
    });

    // 縮放：寬/高/百分比互相同步，鎖定比例時連動
    el('ie-rw').addEventListener('input', function () {
      var w = +el('ie-rw').value;
      if (w > 0) {
        el('ie-rpct').value = Math.round(w / canvas().width * 100);
        if (el('ie-rlock').checked) {
          el('ie-rh').value = Math.max(1, Math.round(w * canvas().height / canvas().width));
        }
      }
    });
    el('ie-rh').addEventListener('input', function () {
      var h = +el('ie-rh').value;
      if (h > 0) {
        el('ie-rpct').value = Math.round(h / canvas().height * 100);
        if (el('ie-rlock').checked) {
          el('ie-rw').value = Math.max(1, Math.round(h * canvas().width / canvas().height));
        }
      }
    });
    el('ie-rpct').addEventListener('input', function () {
      var pct = +el('ie-rpct').value;
      if (pct > 0) {
        el('ie-rw').value = Math.max(1, Math.round(canvas().width * pct / 100));
        el('ie-rh').value = Math.max(1, Math.round(canvas().height * pct / 100));
      }
    });
    el('ie-resize-apply').addEventListener('click', applyResize);

    el('ie-tol').addEventListener('input', function () {
      el('ie-tol-val').textContent = el('ie-tol').value;
      previewBgRemove();
    });
    el('ie-opacity').addEventListener('input', function () {
      el('ie-opacity-val').textContent = el('ie-opacity').value + '%';
      previewAdjust();
    });
    el('ie-brush-size').addEventListener('input', function () {
      el('ie-brush-size-num').value = el('ie-brush-size').value;
    });
    el('ie-brush-size-num').addEventListener('input', function () {
      el('ie-brush-size').value = Math.min(120, lineWidthVal());
    });
    el('ie-fill-opacity').addEventListener('input', function () {
      el('ie-fill-opacity-num').value = el('ie-fill-opacity').value;
    });
    el('ie-fill-opacity-num').addEventListener('input', function () {
      el('ie-fill-opacity').value = el('ie-fill-opacity-num').value;
    });
    var syncFillEnabled = function () {
      var on = el('ie-fill-on').checked;
      ['ie-fill-color', 'ie-fill-opacity', 'ie-fill-opacity-num'].forEach(function (id) {
        el(id).disabled = !on;
      });
    };
    el('ie-fill-on').addEventListener('change', syncFillEnabled);
    syncFillEnabled();
    el('ie-brush-opacity').addEventListener('input', function () {
      el('ie-brush-opacity-val').textContent = el('ie-brush-opacity').value + '%';
    });

    el('ie-rot-left').addEventListener('click', function () { rotate(-90); });
    el('ie-rot-right').addEventListener('click', function () { rotate(90); });
    el('ie-rot-apply').addEventListener('click', function () {
      rotate(Math.max(-360, Math.min(360, +el('ie-angle').value || 0)));
    });
    el('ie-flip-h').addEventListener('click', function () { flip(true); });
    el('ie-flip-v').addEventListener('click', function () { flip(false); });

    [['ie-bright', 'ie-bright-val'], ['ie-contrast', 'ie-contrast-val'],
     ['ie-sat', 'ie-sat-val']].forEach(function (pair) {
      el(pair[0]).addEventListener('input', function () {
        el(pair[1]).textContent = el(pair[0]).value;
        previewAdjust();
      });
    });
    ['ie-opacity','ie-bright','ie-contrast','ie-sat'].forEach(function (id) {
      el(id).addEventListener('change', function () {
        if (S.session && S.session.kind === 'adjust') { finalizeSession(); setHint('調整已即時生效'); }
      });
    });
    el('ie-adjust-apply').addEventListener('click', function () {
      if (S.session && S.session.kind === 'adjust') {
        finalizeSession();
        setHint('調整已套用');
      } else setHint('目前沒有待套用的調整（拖滑桿即時預覽）');
    });
    el('ie-adjust-reset').addEventListener('click', resetAdjust);

    el('ie-f-gray').addEventListener('click', function () { filterOp('gray'); });
    el('ie-f-invert').addEventListener('click', function () { filterOp('invert'); });
    el('ie-f-blur').addEventListener('click', function () { filterOp('blur'); });
    el('ie-f-sharpen').addEventListener('click', function () { filterOp('sharpen'); });

    document.addEventListener('keydown', function (e) {
      if (!S.open) return;
      var tag = e.target && e.target.tagName;
      var typing = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(false); return; }
      if (typing) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault(); e.stopPropagation();
        if (e.shiftKey) redo(); else undo();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
        e.preventDefault(); e.stopPropagation(); redo();
      } else if (e.key === 'Enter' && S.tool === 'crop' && S.cropRect) {
        e.preventDefault(); applyCrop();
      }
    }, true);
    window.addEventListener('resize', function () {
      if (S.open && S.fitMode) fitView();
    });
  }

  /* ---------------- 入口注入：屬性面板按鈕 + actions ---------------- */
  function injectPropsButton() {
    var body = document.getElementById('props-body');
    if (!body || document.getElementById('ie-open-btn')) return;
    if (!selectedImageAnn()) return;
    var row = document.createElement('div');
    row.className = 'row';
    row.innerHTML = '<button id="ie-open-btn" class="primary" style="flex:1">' +
      '開啟圖片編輯器</button>';
    body.insertBefore(row, body.firstChild);
    document.getElementById('ie-open-btn').addEventListener('click', openSelected);
  }
  function watchProps() {
    var body = document.getElementById('props-body');
    if (!body) { setTimeout(watchProps, 300); return; }
    new MutationObserver(function () { injectPropsButton(); })
      .observe(body, { childList: true });
    injectPropsButton();
  }
  watchProps();

  // AppBridge 由 app.js（module）稍後建立，輪詢註冊 actions.imageEditor
  var tries = 0;
  var timer = setInterval(function () {
    tries++;
    if (window.AppBridge && window.AppBridge.actions) {
      if (!window.AppBridge.actions.imageEditor) {
        window.AppBridge.actions.imageEditor = openSelected;
      }
      clearInterval(timer);
    } else if (tries > 150) clearInterval(timer);
  }, 200);

  window.ImageEditor = {
    open: open,
    openNew: openNew,
    openSelected: openSelected,
    close: function () { close(false); },
    isOpen: function () { return S.open; }
  };
})();
