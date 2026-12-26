/* 左側選單自訂（wang 2026-12-26）：點一個只亮一個、常用留左邊、
   不常用收進「更多」、設定可勾選顯示/隱藏、拖曳排序、推到最上/最下。
   設定存 localStorage，重開還在。 */
(function () {
  'use strict';
  var KEY = 'sideRailCustom';
  var rail = document.getElementById('side-tabs');
  if (!rail) return;
  var buttons = Array.prototype.slice.call(rail.querySelectorAll('button[data-side]'));
  if (!buttons.length) return;
  var byKey = {};
  buttons.forEach(function (b) {
    b.dataset.railKey = b.dataset.side;
    byKey[b.dataset.side] = b;
  });
  var defaultOrder = buttons.map(function (b) { return b.dataset.side; });
  /* 預設只顯示常用，其餘收進「更多」讓選單變短 */
  var DEFAULT_VISIBLE = ['outline', 'thumbs', 'annots', 'attach', 'search', 'layers', 'form', 'ai'];
  function load() {
    try {
      var raw = JSON.parse(localStorage.getItem(KEY) || 'null');
      if (raw && Array.isArray(raw.order)) return raw;
    } catch (e) { /* ignore */ }
    return { order: defaultOrder.slice(), hidden: defaultOrder.filter(function (k) { return DEFAULT_VISIBLE.indexOf(k) < 0; }) };
  }
  var state = load();
  /* 補齊新功能、移除已不存在的 */
  defaultOrder.forEach(function (k) { if (state.order.indexOf(k) < 0) state.order.push(k); });
  state.order = state.order.filter(function (k) { return byKey[k]; });
  state.hidden = (state.hidden || []).filter(function (k) { return byKey[k]; });
  function save() {
    try { localStorage.setItem(KEY, JSON.stringify(state)); } catch (e) { /* ignore */ }
  }
  function labelOf(b) {
    var sp = b.querySelector('span');
    return sp ? sp.textContent.trim() : b.dataset.side;
  }

  /* 「更多」與「設定」按鈕 */
  var moreBtn = document.createElement('button');
  moreBtn.id = 'rail-more';
  moreBtn.type = 'button';
  moreBtn.title = '更多功能';
  moreBtn.innerHTML = '<svg class="ic ic-rail" aria-hidden="true"><use href="#i-chevD"/></svg><span>更多</span>';
  var settingsBtn = document.createElement('button');
  settingsBtn.id = 'rail-settings';
  settingsBtn.type = 'button';
  settingsBtn.title = '左側選單設定（右鍵左側選單也可開啟）';
  settingsBtn.innerHTML = '<span>設定</span>';

  var moreMenu = document.createElement('div');
  moreMenu.id = 'rail-more-menu';
  moreMenu.hidden = true;
  document.body.appendChild(moreMenu);

  function apply() {
    state.order.forEach(function (k) { rail.appendChild(byKey[k]); });
    rail.appendChild(moreBtn);
    var docOptions = document.getElementById('doc-options');
    if (docOptions && !settingsBtn.parentNode) docOptions.appendChild(settingsBtn);
    var hiddenCount = 0;
    state.order.forEach(function (k) {
      var hide = state.hidden.indexOf(k) >= 0;
      byKey[k].style.display = hide ? 'none' : '';
      if (hide) hiddenCount++;
    });
    moreBtn.style.display = hiddenCount ? '' : 'none';
    buildMoreMenu();
  }
  function buildMoreMenu() {
    moreMenu.innerHTML = '';
    state.order.forEach(function (k) {
      if (state.hidden.indexOf(k) < 0) return;
      var item = document.createElement('button');
      item.type = 'button';
      item.className = 'rail-more-item';
      item.dataset.railMore = k;
      item.textContent = labelOf(byKey[k]);
      item.addEventListener('click', function () {
        moreMenu.hidden = true;
        byKey[k].click();
      });
      moreMenu.appendChild(item);
    });
    var sep = document.createElement('button');
    sep.type = 'button';
    sep.className = 'rail-more-item rail-more-settings';
    sep.textContent = '左側選單設定…';
    sep.addEventListener('click', function () { moreMenu.hidden = true; openSettings(); });
    moreMenu.appendChild(sep);
  }
  moreBtn.addEventListener('click', function (e) {
    e.stopPropagation();
    var r = moreBtn.getBoundingClientRect();
    moreMenu.style.left = (r.right + 4) + 'px';
    moreMenu.style.top = Math.max(4, Math.min(r.top, window.innerHeight - moreMenu.offsetHeight - 8)) + 'px';
    moreMenu.hidden = !moreMenu.hidden;
    if (!moreMenu.hidden) {
      moreMenu.style.top = Math.max(4, Math.min(r.top, window.innerHeight - moreMenu.offsetHeight - 8)) + 'px';
    }
  });
  document.addEventListener('click', function (e) {
    if (!moreMenu.hidden && !moreMenu.contains(e.target)) moreMenu.hidden = true;
  });
  settingsBtn.addEventListener('click', openSettings);
  rail.addEventListener('contextmenu', function (e) {
    e.preventDefault();
    openSettings();
  });

  /* 設定對話框 */
  var overlay = null;
  function openSettings() {
    closeSettings();
    overlay = document.createElement('div');
    overlay.id = 'rail-settings-overlay';
    var selected = null;
    var rowsHtml = state.order.map(function (k) {
      var shown = state.hidden.indexOf(k) < 0;
      return '<div class="rail-set-row" draggable="true" data-rail-row="' + k + '">' +
        '<span class="rail-set-drag" title="拖曳調整順序">≡</span>' +
        '<label class="rail-set-label"><input type="checkbox" data-rail-show="' + k + '"' + (shown ? ' checked' : '') + '> ' +
        labelOf(byKey[k]) + '</label>' +
        '<span class="rail-set-state">' + (shown ? '顯示' : '隱藏') + '</span></div>';
    }).join('');
    overlay.innerHTML =
      '<div id="rail-settings-box" role="dialog" aria-label="左側選單設定">' +
      '<h3>左側選單設定</h3>' +
      '<p class="hint">勾選要顯示的，拖曳 ≡ 調整順序；點選一列後可用下方按鍵往上/往下移一格，或推到最上/最下。沒勾選的收進「更多」。</p>' +
      '<div id="rail-set-list">' + rowsHtml + '</div>' +
      '<div class="rail-set-actions">' +
      '<button type="button" id="rail-set-up">往上</button>' +
      '<button type="button" id="rail-set-down">往下</button>' +
      '<button type="button" id="rail-set-top">推到最上面</button>' +
      '<button type="button" id="rail-set-bottom">推到最下面</button>' +
      '<span class="rail-set-spacer"></span>' +
      '<button type="button" id="rail-set-reset">恢復預設</button>' +
      '<button type="button" id="rail-set-done" class="primary">完成</button>' +
      '</div>' +
      '<p class="hint">設定會記住，重開程式還在。</p></div>';
    document.body.appendChild(overlay);
    var list = overlay.querySelector('#rail-set-list');
    function syncFromDom() {
      state.order = Array.prototype.map.call(list.querySelectorAll('[data-rail-row]'),
        function (r) { return r.dataset.railRow; });
      state.hidden = Array.prototype.filter.call(list.querySelectorAll('[data-rail-show]'),
        function (c) { return !c.checked; }).map(function (c) { return c.dataset.railShow; });
      list.querySelectorAll('.rail-set-row').forEach(function (r) {
        var cb = r.querySelector('[data-rail-show]');
        r.querySelector('.rail-set-state').textContent = cb.checked ? '顯示' : '隱藏';
        r.classList.toggle('rail-set-hidden', !cb.checked);
      });
      save(); apply();
    }
    list.querySelectorAll('.rail-set-row').forEach(function (r) {
      if (state.hidden.indexOf(r.dataset.railRow) >= 0) r.classList.add('rail-set-hidden');
      r.addEventListener('click', function () {
        list.querySelectorAll('.rail-set-row').forEach(function (x) { x.classList.remove('rail-set-selected'); });
        r.classList.add('rail-set-selected');
        selected = r;
      });
      r.addEventListener('dragstart', function (e) {
        r.classList.add('rail-set-dragging');
        if (e.dataTransfer) {
          e.dataTransfer.effectAllowed = 'move';
          try { e.dataTransfer.setData('text/plain', r.dataset.railRow); } catch (err) { /* WebView2 需要 setData 才允許拖曳，否則禁止游標 */ }
        }
      });
      /* 指標拖曳（≡ 把手）：不依賴 HTML5 drag，WebView2 也能拖 */
      var handle = r.querySelector('.rail-set-drag');
      handle.addEventListener('pointerdown', function (e) {
        e.preventDefault();
        r.classList.add('rail-set-dragging');
        function onMove(ev) {
          var rows = Array.prototype.slice.call(list.querySelectorAll('.rail-set-row'));
          for (var i = 0; i < rows.length; i++) {
            if (rows[i] === r) continue;
            var rect = rows[i].getBoundingClientRect();
            if (ev.clientY >= rect.top && ev.clientY <= rect.bottom) {
              var after = (ev.clientY - rect.top) > rect.height / 2;
              list.insertBefore(r, after ? rows[i].nextSibling : rows[i]);
              break;
            }
          }
        }
        function onUp() {
          document.removeEventListener('pointermove', onMove);
          document.removeEventListener('pointerup', onUp);
          r.classList.remove('rail-set-dragging');
          syncFromDom();
        }
        document.addEventListener('pointermove', onMove);
        document.addEventListener('pointerup', onUp);
      });
      r.addEventListener('dragend', function () {
        r.classList.remove('rail-set-dragging');
        syncFromDom();
      });
      r.addEventListener('dragover', function (e) {
        e.preventDefault();
        if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
        var dragging = list.querySelector('.rail-set-dragging');
        if (!dragging || dragging === r) return;
        var rect = r.getBoundingClientRect();
        var after = (e.clientY - rect.top) > rect.height / 2;
        list.insertBefore(dragging, after ? r.nextSibling : r);
      });
    });
    list.addEventListener('change', syncFromDom);
    overlay.querySelector('#rail-set-up').addEventListener('click', function () {
      if (!selected || !selected.previousElementSibling) return;
      list.insertBefore(selected, selected.previousElementSibling);
      syncFromDom();
    });
    overlay.querySelector('#rail-set-down').addEventListener('click', function () {
      if (!selected || !selected.nextElementSibling) return;
      list.insertBefore(selected.nextElementSibling, selected);
      syncFromDom();
    });
    overlay.querySelector('#rail-set-top').addEventListener('click', function () {
      if (!selected) return;
      list.insertBefore(selected, list.firstChild);
      syncFromDom();
    });
    overlay.querySelector('#rail-set-bottom').addEventListener('click', function () {
      if (!selected) return;
      list.appendChild(selected);
      syncFromDom();
    });
    overlay.querySelector('#rail-set-reset').addEventListener('click', function () {
      state = { order: defaultOrder.slice(), hidden: defaultOrder.filter(function (k) { return DEFAULT_VISIBLE.indexOf(k) < 0; }) };
      save(); apply(); openSettings();
    });
    overlay.querySelector('#rail-set-done').addEventListener('click', closeSettings);
    overlay.addEventListener('mousedown', function (e) { if (e.target === overlay) closeSettings(); });
  }
  function closeSettings() {
    if (overlay) { overlay.remove(); overlay = null; }
  }
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') { closeSettings(); moreMenu.hidden = true; }
  });

  buttons.forEach(function (b) {
    b.addEventListener('click', function () {
      var t = document.getElementById('pane-title');
      if (t && ['ai', 'order', 'tags', 'model3d', 'spell'].indexOf(b.dataset.side) < 0) t.textContent = labelOf(b);
    });
  });
  apply();
  window.__sideRail = { openSettings: openSettings, getState: function () { return JSON.parse(JSON.stringify(state)); } };
})();
