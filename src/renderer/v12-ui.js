/* 繁中 PDF 編輯器 v12 介面層：Ribbon 顯示設定。
   圖示大小（小/中/大/特大快捷鈕 + 圖示 80–160% / 文字 80–140% 雙滑桿）
   與文字顯示（圖示+文字/僅圖示/僅文字）：
   - 偏好設定「工具列/版面」分類（ribbonIconSize / ribbonIconScale /
     ribbonTextScale / ribbonLabelMode）
   - Ribbon 上按右鍵的選單（快捷鈕勾選目前值、滑桿即時調整）
   兩處共用同一套用函式，立即生效並持久化到 store.prefs。
   舊 prefs 相容：只有 ribbonIconSize（small/medium/large）而無百分比時，
   依快捷鈕預設換算百分比並回寫；百分比與大小名稱不一致時以百分比為準
   （名稱自動變 custom「自訂」）。預設仍為 medium=100%/100%，不放大一級，
   避免升級後版面無預警變大；想要更大可用「特大」140%/115%。
   純介面行為，不碰文件資料與後端。 */
(function () {
  'use strict';
  var ICON_SIZES = ['small', 'medium', 'large', 'xlarge', 'custom'];
  var PRESET_SIZES = ['small', 'medium', 'large', 'xlarge'];
  var PRESETS = {
    small: { ribbonIconScale: 80, ribbonTextScale: 90 },
    medium: { ribbonIconScale: 100, ribbonTextScale: 100 },
    large: { ribbonIconScale: 125, ribbonTextScale: 110 },
    xlarge: { ribbonIconScale: 140, ribbonTextScale: 115 }
  };
  var SCALE_RANGE = { ribbonIconScale: [80, 160], ribbonTextScale: [80, 140] };
  var LABEL_MODES = ['iconText', 'iconOnly', 'textOnly'];
  var ICON_LABEL = { small: '小', medium: '中', large: '大', xlarge: '特大', custom: '自訂' };
  var MODE_LABEL = { iconText: '圖示+文字', iconOnly: '僅圖示', textOnly: '僅文字' };
  var current = { ribbonIconSize: 'medium', ribbonLabelMode: 'iconText',
    ribbonIconScale: 100, ribbonTextScale: 100 };

  function clampScale(v, key, fallback) {
    v = parseFloat(v);
    if (!isFinite(v)) return fallback;
    var r = SCALE_RANGE[key];
    return Math.round(Math.min(r[1], Math.max(r[0], v)));
  }
  function hasScale(p, key) {
    return p[key] !== undefined && p[key] !== null && p[key] !== '' &&
      isFinite(parseFloat(p[key]));
  }
  function presetFor(iconScale, textScale) {
    for (var i = 0; i < PRESET_SIZES.length; i++) {
      var s = PRESET_SIZES[i];
      if (PRESETS[s].ribbonIconScale === iconScale &&
          PRESETS[s].ribbonTextScale === textScale) return s;
    }
    return 'custom';
  }
  /* 正規化：分辨這次是「改大小名稱」還是「改百分比」，避免舊 prefs 經
     mergePrefs 補上預設 100% 後，把使用者原本的 large 蓋回 medium。
     - 只改名稱（百分比未變）→ 套該預設百分比（custom 則保留百分比）
     - 只改百分比（名稱未變）→ 名稱依百分比重算（對不上預設=custom）
     - 兩者都改 → 以較具體的百分比為準，名稱依百分比重算
     - 都沒改 → 維持現況 */
  function normalize(p, prev) {
    p = p || {};
    prev = prev || current;
    var size = ICON_SIZES.indexOf(p.ribbonIconSize) >= 0
      ? p.ribbonIconSize : prev.ribbonIconSize;
    var iconScale = hasScale(p, 'ribbonIconScale')
      ? clampScale(p.ribbonIconScale, 'ribbonIconScale', prev.ribbonIconScale)
      : prev.ribbonIconScale;
    var textScale = hasScale(p, 'ribbonTextScale')
      ? clampScale(p.ribbonTextScale, 'ribbonTextScale', prev.ribbonTextScale)
      : prev.ribbonTextScale;
    var sizeChanged = size !== prev.ribbonIconSize;
    var scaleChanged = iconScale !== prev.ribbonIconScale ||
      textScale !== prev.ribbonTextScale;
    if (sizeChanged && !scaleChanged && PRESETS[size]) {
      iconScale = PRESETS[size].ribbonIconScale;
      textScale = PRESETS[size].ribbonTextScale;
    } else if (scaleChanged) {
      size = presetFor(iconScale, textScale);
    }
    return {
      ribbonIconSize: size,
      ribbonLabelMode: LABEL_MODES.indexOf(p.ribbonLabelMode) >= 0
        ? p.ribbonLabelMode : prev.ribbonLabelMode,
      ribbonIconScale: iconScale,
      ribbonTextScale: textScale
    };
  }
  function apply(p, opts) {
    opts = opts || {};
    current = normalize(Object.assign({}, current, p || {}), current);
    var b = document.body;
    ICON_SIZES.forEach(function (s) {
      b.classList.toggle('ribbon-icon-' + s, current.ribbonIconSize === s);
    });
    b.classList.toggle('ribbon-label-icon-text', current.ribbonLabelMode === 'iconText');
    b.classList.toggle('ribbon-label-icon-only', current.ribbonLabelMode === 'iconOnly');
    b.classList.toggle('ribbon-label-text-only', current.ribbonLabelMode === 'textOnly');
    b.dataset.ribbonIconSize = current.ribbonIconSize;
    b.dataset.ribbonLabelMode = current.ribbonLabelMode;
    b.dataset.ribbonIconScale = String(current.ribbonIconScale);
    b.dataset.ribbonTextScale = String(current.ribbonTextScale);
    if (b.style && b.style.setProperty) {
      b.style.setProperty('--rb-icon-scale', String(current.ribbonIconScale / 100));
      b.style.setProperty('--rb-text-scale', String(current.ribbonTextScale / 100));
    }
    /* applyPrefs 傳入的正是 store.prefs 本人時，把換算/夾限後的百分比
       回寫記憶體，避免偏好設定表單讀到舊值（mergePrefs 補的 100%）再存回去。 */
    try {
      var B = window.AppBridge;
      if (p && B && B.store && B.store.prefs === p) {
        p.ribbonIconSize = current.ribbonIconSize;
        p.ribbonIconScale = current.ribbonIconScale;
        p.ribbonTextScale = current.ribbonTextScale;
      }
    } catch (e) { /* ignore */ }
    syncPrefsForm();
    if (menu && !menu.hidden) syncMenu();
    if (opts.persist) persist();
    if (opts.announce && window.AppBridge && window.AppBridge.status) {
      window.AppBridge.status('功能區顯示：圖示' + ICON_LABEL[current.ribbonIconSize] +
        '（圖示 ' + current.ribbonIconScale + '%、文字 ' + current.ribbonTextScale +
        '%）、' + MODE_LABEL[current.ribbonLabelMode]);
    }
    return Object.assign({}, current);
  }
  /* 偏好設定表單若開著，同步欄位（正在輸入的欄位不覆寫，避免打字被夾限打斷） */
  function syncPrefsForm() {
    if (!document.querySelector) return;
    ['ribbonIconSize', 'ribbonIconScale', 'ribbonTextScale', 'ribbonLabelMode']
      .forEach(function (k) {
        var el = document.querySelector('#pref-' + k);
        if (el && document.activeElement !== el &&
            String(el.value) !== String(current[k])) el.value = current[k];
      });
  }
  function persist() {
    try {
      var B = window.AppBridge;
      if (B && B.store) {
        B.store.prefs = B.store.prefs || {};
        B.store.prefs.ribbonIconSize = current.ribbonIconSize;
        B.store.prefs.ribbonIconScale = current.ribbonIconScale;
        B.store.prefs.ribbonTextScale = current.ribbonTextScale;
        B.store.prefs.ribbonLabelMode = current.ribbonLabelMode;
        if (window.api && window.api.storeSet) {
          var r = window.api.storeSet({ prefs: B.store.prefs });
          if (r && r.catch) r.catch(function () { /* 存檔失敗不擋介面 */ });
        }
        return;
      }
    } catch (e) { /* 落到 localStorage 備援 */ }
    try {
      localStorage.setItem('ribbonDisplay', JSON.stringify(current));
    } catch (e) { /* ignore */ }
  }
  var persistTimer = null;
  function persistSoon() {
    if (persistTimer) clearTimeout(persistTimer);
    persistTimer = setTimeout(function () { persistTimer = null; persist(); }, 300);
  }
  function applyFromPrefs() {
    var B = window.AppBridge;
    if (B && B.store && B.store.prefs &&
        (B.store.prefs.ribbonIconSize || B.store.prefs.ribbonLabelMode ||
         B.store.prefs.ribbonIconScale || B.store.prefs.ribbonTextScale)) {
      /* 舊 prefs 無百分比：換算後立即回寫持久化，完成遷移 */
      var migrate = !hasScale(B.store.prefs, 'ribbonIconScale') ||
        !hasScale(B.store.prefs, 'ribbonTextScale');
      apply(B.store.prefs, { persist: migrate });
      return true;
    }
    return false;
  }

  /* ---------- Ribbon 右鍵選單 ---------- */
  var menu = null;
  function buildMenu() {
    if (menu) return menu;
    menu = document.createElement('div');
    menu.id = 'ribbon-ctx-menu';
    menu.hidden = true;
    menu.setAttribute('role', 'menu');
    menu.setAttribute('aria-label', '功能區顯示設定');
    document.body.appendChild(menu);
    return menu;
  }
  function sliderHtml(key, label) {
    var r = SCALE_RANGE[key];
    return '<div class="rcm-slider"><label for="rcm-' + key + '">' + label +
      ' <span data-rcm-val="' + key + '">' + current[key] + '%</span></label>' +
      '<input id="rcm-' + key + '" type="range" min="' + r[0] + '" max="' + r[1] +
      '" step="1" value="' + current[key] + '" data-rcm-scale="' + key +
      '" aria-label="' + label + '大小百分比"></div>';
  }
  function renderMenu() {
    var m = buildMenu();
    var item = function (kind, value, label) {
      var on = kind === 'icon'
        ? current.ribbonIconSize === value
        : current.ribbonLabelMode === value;
      return '<button type="button" role="menuitemradio" aria-checked="' + on +
        '" data-rcm-kind="' + kind + '" data-rcm-value="' + value + '">' +
        '<span class="rcm-check">' + (on ? '✓' : '') + '</span>' + label + '</button>';
    };
    m.innerHTML =
      '<div class="rcm-head">圖示大小</div>' +
      PRESET_SIZES.map(function (s) {
        return item('icon', s, ICON_LABEL[s] + '（圖示 ' +
          PRESETS[s].ribbonIconScale + '%、文字 ' + PRESETS[s].ribbonTextScale + '%）');
      }).join('') +
      sliderHtml('ribbonIconScale', '圖示') +
      sliderHtml('ribbonTextScale', '文字') +
      '<div class="rcm-sep"></div><div class="rcm-head">文字顯示</div>' +
      LABEL_MODES.map(function (s) { return item('label', s, MODE_LABEL[s]); }).join('') +
      '<div class="rcm-sep"></div>' +
      '<button type="button" data-rcm-kind="prefs"><span class="rcm-check"></span>偏好設定…</button>';
    m.querySelectorAll('button[data-rcm-kind]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var kind = btn.dataset.rcmKind, value = btn.dataset.rcmValue;
        if (kind === 'icon') {
          /* 快捷鈕不關選單：可連續比較大小、再用滑桿微調，點外面或 Esc 關閉 */
          apply({ ribbonIconSize: value }, { persist: true, announce: true });
        } else if (kind === 'label') {
          hideMenu();
          apply({ ribbonLabelMode: value }, { persist: true, announce: true });
        } else if (kind === 'prefs') {
          hideMenu();
          if (window.AppBridge && window.AppBridge.actions &&
              window.AppBridge.actions.prefs) window.AppBridge.actions.prefs();
        }
      });
    });
    m.querySelectorAll('input[data-rcm-scale]').forEach(function (input) {
      var key = input.dataset.rcmScale;
      input.addEventListener('input', function () {
        var p = {}; p[key] = input.value;
        apply(p); /* 即時生效（CSS var），不重繪選單以免打斷拖曳 */
        persistSoon();
      });
      input.addEventListener('change', function () {
        if (persistTimer) { clearTimeout(persistTimer); persistTimer = null; }
        apply({}, { persist: true, announce: true });
      });
    });
  }
  /* 選單開著時把勾選/滑桿位置/百分比同步到 current（不重繪 DOM） */
  function syncMenu() {
    if (!menu || !menu.querySelectorAll) return;
    menu.querySelectorAll('button[data-rcm-kind="icon"]').forEach(function (btn) {
      var on = current.ribbonIconSize === btn.dataset.rcmValue;
      btn.setAttribute('aria-checked', String(on));
      var chk = btn.querySelector ? btn.querySelector('.rcm-check') : null;
      if (chk) chk.textContent = on ? '✓' : '';
    });
    menu.querySelectorAll('input[data-rcm-scale]').forEach(function (input) {
      var key = input.dataset.rcmScale;
      if (String(input.value) !== String(current[key])) input.value = current[key];
    });
    menu.querySelectorAll('[data-rcm-val]').forEach(function (span) {
      span.textContent = current[span.dataset.rcmVal] + '%';
    });
  }
  function showMenu(x, y) {
    renderMenu();
    var m = buildMenu();
    m.hidden = false;
    var r = m.getBoundingClientRect();
    m.style.left = Math.max(4, Math.min(x, window.innerWidth - r.width - 4)) + 'px';
    m.style.top = Math.max(4, Math.min(y, window.innerHeight - r.height - 4)) + 'px';
  }
  function hideMenu() { if (menu) menu.hidden = true; }

  document.addEventListener('contextmenu', function (e) {
    if (!e.target.closest) return;
    if (!e.target.closest('#ribbon .panel, #ribbon #tabs')) return;
    if (e.target.closest('input, textarea, select')) return;
    e.preventDefault();
    showMenu(e.clientX, e.clientY);
  });
  document.addEventListener('pointerdown', function (e) {
    if (menu && !menu.hidden && !e.target.closest('#ribbon-ctx-menu')) hideMenu();
  }, true);
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') hideMenu();
  });

  /* 啟動：先套預設，再等 app init 讀完 store 後套用已存設定；
     v8 偏好設定 applyPrefs 也會呼叫 RibbonDisplay.apply。 */
  apply(current);
  var tries = 0;
  var timer = setInterval(function () {
    tries++;
    if (applyFromPrefs() || tries > 40) clearInterval(timer);
  }, 150);


  /* ribbon 溢出「更多」按鈕：面板比視窗寬時出現，點擊橫捲，所有功能可達 */
  var moreBtn = document.createElement('button');
  moreBtn.id = 'ribbon-more';
  moreBtn.type = 'button';
  moreBtn.title = '更多功能（向右捲動功能區）';
  moreBtn.textContent = '›';
  moreBtn.hidden = true;
  var ribbon = document.querySelector('#ribbon');
  if (ribbon) ribbon.appendChild(moreBtn);
  function activePanel() { return document.querySelector('.panel.active'); }
  function fitRibbon() {
    var p = activePanel(); if (!p) return;
    // 依實際溢出逐級收納（不只看視窗寬）：縮圖示/標籤/控制格直到放得下
    for (var lvl = 0; lvl <= 3; lvl++) {
      document.body.classList.remove('rb-fit-1','rb-fit-2','rb-fit-3');
      if (lvl) document.body.classList.add('rb-fit-' + lvl);
      if (p.scrollWidth <= p.clientWidth + 4) break;
    }
  }
  function syncMore() {
    fitRibbon();
    var p = activePanel();
    if (!p) { moreBtn.hidden = true; return; }
    var overflow = p.scrollWidth > p.clientWidth + 4;
    var atEnd = p.scrollLeft + p.clientWidth >= p.scrollWidth - 4;
    moreBtn.hidden = !overflow || atEnd;
    moreBtn.textContent = '›';
  }
  moreBtn.addEventListener('click', function () {
    var p = activePanel();
    if (p) p.scrollBy({ left: Math.max(240, p.clientWidth * 0.6), behavior: 'smooth' });
    setTimeout(syncMore, 350);
  });
  document.addEventListener('click', function (e) {
    if (e.target.closest && e.target.closest('#tabs .tab')) setTimeout(syncMore, 60);
  });
  document.querySelectorAll('.panel').forEach(function (p) {
    p.addEventListener('scroll', syncMore);
  });
  window.addEventListener('resize', syncMore);
  setInterval(syncMore, 800);
  syncMore();
  window.RibbonOverflow = { sync: syncMore, fit: fitRibbon };

  window.RibbonDisplay = {
    apply: apply,
    applyFromPrefs: applyFromPrefs,
    get: function () { return Object.assign({}, current); },
    showMenu: showMenu,
    hideMenu: hideMenu,
    ICON_SIZES: ICON_SIZES.slice(),
    LABEL_MODES: LABEL_MODES.slice(),
    PRESETS: JSON.parse(JSON.stringify(PRESETS)),
    SCALE_RANGE: JSON.parse(JSON.stringify(SCALE_RANGE)),
    normalize: normalize,
    clampScale: clampScale
  };
})();
