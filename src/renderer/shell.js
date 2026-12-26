/* 繁中 PDF 編輯器 v4 介面殼層：檔案後台（Backstage）、快速啟動（Quick Launch）、
   分割按鈕選單、左窗格圖示列、情境分頁（手工具/格式）、文件分頁右鍵選單、
   頁面導覽列與參考快捷鍵。只做介面行為，功能仍走 app.js/app3.js 既有 handler。 */
(function () {
  'use strict';
  const $ = (s) => document.querySelector(s);
  const $$ = (s) => Array.from(document.querySelectorAll(s));
  const B = () => window.AppBridge;
  window.addEventListener('unhandledrejection', (e) => {
    const m = e.reason && e.reason.message ? e.reason.message : String(e.reason || '');
    if (m && B()) B().status('操作未完成：' + m);
  });
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  /* ---------- 檔案後台 ---------- */
  const backstage = $('#backstage');
  function populateRecent() {
    const list = $('#bs-recent-list');
    const recent = (B() && B().store && B().store.recent) || [];
    if (!recent.length) {
      list.innerHTML = '<p class="hint">尚無最近開啟的檔案。按左邊「開啟」選一份 PDF。</p>';
      return;
    }
    list.innerHTML = '';
    recent.forEach((r, i) => {
      const div = document.createElement('div');
      div.className = 'bs-recent-item';
      div.innerHTML = '<svg class="ic ic-sm" aria-hidden="true"><use href="#i-textdoc"/></svg>' +
        '<span>' + esc(r.name) + '</span><small>' + esc(r.path || '') + '</small>';
      div.addEventListener('click', () => {
        const sel = $('#recent-select');
        sel.value = String(i);
        sel.dispatchEvent(new Event('change', { bubbles: true }));
        closeBackstage();
      });
      list.appendChild(div);
    });
  }
  function openBackstage() { populateRecent(); backstage.hidden = false; }
  function closeBackstage() { backstage.hidden = true; }
  document.addEventListener('click', (e) => {
    if (e.target.closest('.tab-file')) {
      e.preventDefault(); e.stopPropagation();
      openBackstage();
    }
  }, true);
  $('#bs-back').addEventListener('click', closeBackstage);
  $('#bs-exit').addEventListener('click', () => window.close());
  $$('#bs-nav .bs-item[data-bs]').forEach((b) => b.addEventListener('click', () => {
    $$('#bs-nav .bs-item').forEach((x) => x.classList.toggle('active', x === b));
    $$('.bs-page').forEach((p) => p.classList.toggle('active', p.dataset.bsPage === b.dataset.bs));
    if (b.dataset.bs === 'recent') populateRecent();
  }));
  backstage.addEventListener('click', (e) => {
    if (e.target.closest('[data-act]')) setTimeout(closeBackstage, 60);
  });

  /* ---------- Ribbon 收合 ---------- */
  function toggleCollapse(force) {
    document.body.classList.toggle('ribbon-collapsed', force);
  }
  $('#ribbon-collapse').addEventListener('click', () => toggleCollapse());
  $$('.tab:not(.tab-file)').forEach((t) => {
    t.addEventListener('dblclick', () => toggleCollapse());
    t.addEventListener('click', () => {
      if (document.body.classList.contains('ribbon-collapsed')) toggleCollapse(false);
    });
  });

  /* ---------- 分割按鈕選單 ----------
     wang 定案：下拉箭頭本身不需要功能，只顯示下拉選單；
     主按鈕直接啟用該工具/功能（編輯文字等一點就生效），箭頭只開/關選單。 */
  function closeSplitMenus() {
    $$('.split-menu').forEach((m) => { m.hidden = true; });
    $$('.split-arrow').forEach((a) => a.setAttribute('aria-expanded', 'false'));
  }
  function toggleSplitMenu(split) {
    const menu = split.querySelector('.split-menu');
    if (!menu) return;
    const wasHidden = menu.hidden;
    closeSplitMenus();
    if (wasHidden) {
      const r = split.getBoundingClientRect();
      menu.style.position = 'fixed';
      menu.style.left = Math.max(4, Math.min(r.left, window.innerWidth - 230)) + 'px';
      menu.style.top = (r.bottom + 2) + 'px';
      menu.hidden = false;
      const arrow = split.querySelector('.split-arrow');
      if (arrow) arrow.setAttribute('aria-expanded', 'true');
    }
  }
  $$('.split').forEach((split) => {
    const arrow = split.querySelector('.split-arrow');
    if (arrow) {
      arrow.setAttribute('aria-haspopup', 'true');
      arrow.setAttribute('aria-expanded', 'false');
      arrow.addEventListener('click', (e) => {
        e.preventDefault(); e.stopPropagation();
        toggleSplitMenu(split);
      });
    }
  });
  document.addEventListener('click', (e) => {
    if (!e.target.closest('.split')) closeSplitMenus();
    else if (e.target.closest('.split-item')) closeSplitMenus();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    const open = $$('.split-menu').find((m) => !m.hidden);
    if (!open) return;
    closeSplitMenus();
    const arrow = open.closest('.split') && open.closest('.split').querySelector('.split-arrow');
    if (arrow) arrow.focus();
  });

  /* ---------- 左窗格：圖示列/標題/釘選/收合/拖曳寬度 ---------- */
  const sidebar = $('#sidebar');
  const PANE_TITLES = { outline: '書籤', thumbs: '縮圖', annots: '註解', attach: '附件', layers: '圖層',
    search: '搜尋', form: '表單欄位', ocr: 'OCR 結果', compare: '比對結果',
    signatures: '簽章', destinations: '目的地', content: '內容', stamps: '圖章調色盤',
    styles: '註解樣式', history: '歷史', links: '連結' };
  let panePinned = true;
  function expandPane() { sidebar.classList.remove('pane-collapsed'); }
  function showPane(name) {
    expandPane();
    const btn = $('#side-tabs button[data-side="' + name + '"]');
    if (btn) btn.click();
    $('#pane-title').textContent = PANE_TITLES[name] || name;
  }
  $$('#side-tabs button').forEach((b) => b.addEventListener('click', () => {
    expandPane();
    const label = b.querySelector('span') ? b.querySelector('span').textContent : '';
    $('#pane-title').textContent = PANE_TITLES[b.dataset.side] || label;
  }));
  $('#pane-close').addEventListener('click', () => sidebar.classList.add('pane-collapsed'));
  $('#pane-pin').addEventListener('click', (e) => {
    panePinned = !panePinned;
    e.currentTarget.classList.toggle('active', panePinned);
    if (B()) B().status(panePinned ? '窗格已釘選' : '窗格未釘選：點文件區會自動收合');
  });
  $('#pane-pin').classList.add('active');
  $('#viewer-wrap').addEventListener('mousedown', () => {
    if (!panePinned) sidebar.classList.add('pane-collapsed');
  });
  $$('[data-pane]').forEach((b) => b.addEventListener('click', () => showPane(b.dataset.pane)));
  const openFind = () => {
    showPane('search');
    setTimeout(() => $('#search-input').focus(), 30);
  };
  const ribbonFind = $('#ribbon-find');
  if (ribbonFind) ribbonFind.addEventListener('click', openFind);

  function dragResize(handle, onMove) {
    handle.addEventListener('mousedown', (e) => {
      e.preventDefault();
      const move = (ev) => onMove(ev);
      const up = () => {
        document.removeEventListener('mousemove', move);
        document.removeEventListener('mouseup', up);
      };
      document.addEventListener('mousemove', move);
      document.addEventListener('mouseup', up);
    });
  }
  dragResize($('#side-resize'), (ev) => {
    const w = Math.max(170, Math.min(540, ev.clientX - sidebar.getBoundingClientRect().left - 56));
    sidebar.style.setProperty('--side-w', w + 'px');
  });
  dragResize($('#props-resize'), (ev) => {
    const props = $('#props');
    const w = Math.max(300, Math.min(560, props.getBoundingClientRect().right - ev.clientX));
    props.style.width = w + 'px';
  });
  $('#props-close').addEventListener('click', () => { $('#props').hidden = true; });
  $('#rail-props').addEventListener('click', () => {
    if (B() && B().selectedId != null) B().updateProps();
    else if (B()) B().status('先用「選取」點一個註解或欄位，屬性窗格會顯示在右側');
  });

  /* ---------- 情境分頁（手工具/格式）+ 格式控制同步 ---------- */
  const fmtPairs = [['fmt-color', 'opt-color'], ['fmt-size', 'opt-size'],
    ['fmt-linewidth', 'opt-linewidth'], ['fmt-linewidth-range', 'opt-linewidth-range'],
    ['fmt-opacity', 'opt-opacity'], ['fmt-fill-on', 'opt-fill-on'],
    ['fmt-fill-color', 'opt-fill-color'], ['fmt-fill-opacity', 'opt-fill-opacity'],
    ['fmt-fill-opacity-num', 'opt-fill-opacity-num'],
    ['fmt-arrow-style', 'opt-arrow-style']];
  const copyCtl = (from, to) => {
    if (from.type === 'checkbox') to.checked = from.checked;
    else to.value = from.value;
  };
  const syncFmtFill = () => {
    const on = document.getElementById('fmt-fill-on');
    ['fmt-fill-color', 'fmt-fill-opacity', 'fmt-fill-opacity-num'].forEach((id) => {
      const el = document.getElementById(id);
      if (el && on) el.disabled = !on.checked;
    });
  };
  fmtPairs.forEach(([f, o]) => {
    const fe = document.getElementById(f), oe = document.getElementById(o);
    if (!fe || !oe) return;
    fe.addEventListener('input', () => {
      copyCtl(fe, oe);
      oe.dispatchEvent(new Event('input', { bubbles: true }));
      oe.dispatchEvent(new Event('change', { bubbles: true }));
      syncFmtFill();
    });
    fe.addEventListener('change', () => { copyCtl(fe, oe); syncFmtFill(); });
    oe.addEventListener('input', () => { copyCtl(oe, fe); });
    oe.addEventListener('change', () => { copyCtl(oe, fe); });
  });
  /* 格式面板內滑桿/數值互相同步（fmt-linewidth 與 fmt-fill-opacity） */
  [['fmt-linewidth-range', 'fmt-linewidth'],
   ['fmt-fill-opacity', 'fmt-fill-opacity-num']].forEach(([r, n]) => {
    const re = document.getElementById(r), ne = document.getElementById(n);
    if (!re || !ne) return;
    re.addEventListener('input', () => { ne.value = re.value; });
    ne.addEventListener('input', () => { re.value = ne.value; });
  });
  syncFmtFill();
  let ctxShown = false;
  setInterval(() => {
    const b = B();
    if (!b) return;
    const hasSel = b.selectedId != null && b.pages && b.pages.length > 0;
    if (hasSel === ctxShown) return;
    ctxShown = hasSel;
    $$('.tab.ctx').forEach((t) => { t.hidden = !hasSel; });
    if (hasSel) {
      fmtPairs.forEach(([f, o]) => {
        const fe = document.getElementById(f), oe = document.getElementById(o);
        if (fe && oe) copyCtl(oe, fe);
      });
      syncFmtFill();
    } else {
      const active = $('.tab.active');
      if (active && active.classList.contains('ctx')) {
        const home = $('.tab[data-tab="home"]');
        if (home) home.click();
      }
    }
  }, 250);

  /* ---------- 快速啟動（Quick Launch） ---------- */
  const qlInput = $('#ql-input'), qlList = $('#ql-list');
  const TAB_LABEL = {};
  $$('.tab').forEach((t) => { TAB_LABEL[t.dataset.tab] = t.textContent.trim(); });
  const qlIndex = [];
  $$('.panel button[data-act], .panel button[data-tool], .panel .split-item').forEach((btn) => {
    const labelEl = btn.querySelector('.rb-label') || btn.querySelector('span');
    const label = labelEl ? labelEl.textContent.trim() : '';
    if (!label) return;
    const panel = btn.closest('.panel');
    qlIndex.push({ label, tab: panel ? (TAB_LABEL[panel.dataset.panel] || '') : '', btn });
  });
  let qlSel = 0, qlItems = [];
  function qlRender() {
    const q = qlInput.value.trim();
    if (!q) { qlList.hidden = true; qlItems = []; return; }
    const seen = new Set();
    qlItems = qlIndex.filter((it) => {
      if (!it.label.includes(q) || seen.has(it.label)) return false;
      seen.add(it.label); return true;
    }).slice(0, 12);
    qlSel = 0;
    if (!qlItems.length) {
      qlList.innerHTML = '<div class="hint pad">找不到「' + esc(q) + '」命令</div>';
    } else {
      qlList.innerHTML = qlItems.map((it, i) =>
        '<button class="ql-item' + (i === qlSel ? ' sel' : '') + '" data-ql="' + i + '">' +
        '<span>' + esc(it.label) + '</span><span class="ql-tab">' + esc(it.tab) + '</span></button>').join('');
      $$('#ql-list .ql-item').forEach((el) => el.addEventListener('click', () => qlRun(+el.dataset.ql)));
    }
    qlList.hidden = false;
  }
  function qlRun(i) {
    const it = qlItems[i];
    if (!it) return;
    qlList.hidden = true;
    qlInput.value = '';
    const panel = it.btn.closest('.panel');
    if (panel && !panel.classList.contains('active')) {
      const tab = $('.tab[data-tab="' + panel.dataset.panel + '"]');
      if (tab && !tab.hidden) tab.click();
      toggleCollapse(false);
    }
    it.btn.click();
    if (B()) B().status('快速啟動：' + it.label);
  }
  qlInput.addEventListener('input', qlRender);
  qlInput.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!qlItems.length) return;
      qlSel = (qlSel + (e.key === 'ArrowDown' ? 1 : -1) + qlItems.length) % qlItems.length;
      $$('#ql-list .ql-item').forEach((el, i) => el.classList.toggle('sel', i === qlSel));
    } else if (e.key === 'Enter') {
      e.preventDefault(); qlRun(qlSel);
    } else if (e.key === 'Escape') {
      qlList.hidden = true; qlInput.value = ''; qlInput.blur();
    }
  });
  document.addEventListener('click', (e) => {
    if (!e.target.closest('#quick-launch')) qlList.hidden = true;
  });

  /* ---------- 文件分頁右鍵選單 ---------- */
  const ctxMenu = $('#ctx-menu');
  function hideCtx() { ctxMenu.hidden = true; }
  document.addEventListener('click', (e) => { if (!e.target.closest('#ctx-menu')) hideCtx(); });
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  async function closeOtherTabs(keepIdx) {
    for (let guard = 0; guard < 30; guard++) {
      const tabs = $$('#doctabs .doctab');
      if (tabs.length <= 1) break;
      const idx = tabs.findIndex((t, i) => i !== keepIdx);
      if (idx < 0) break;
      const x = tabs[idx].querySelector('.x');
      if (!x) break;
      x.click();
      for (let w = 0; w < 40 && $('#modal-back').hidden; w++) await sleep(50);
      if (!$('#modal-back').hidden) $('#modal-ok').click();
      await sleep(120);
      if (idx < keepIdx) keepIdx--;
    }
  }
  $('#doctabs').addEventListener('contextmenu', (e) => {
    const tab = e.target.closest('.doctab');
    if (!tab) return;
    e.preventDefault();
    const tabs = $$('#doctabs .doctab');
    const idx = tabs.indexOf(tab);
    const b = B();
    const doc = b && b.docs ? b.docs[idx] : null;
    ctxMenu.innerHTML =
      '<button data-ctx="close">關閉</button>' +
      '<button data-ctx="closeOthers">關閉其他分頁</button>' +
      '<button data-ctx="copyPath">複製檔案路徑</button>' +
      '<button data-ctx="saveAs">另存新檔</button>';
    ctxMenu.style.left = Math.min(e.clientX, window.innerWidth - 210) + 'px';
    ctxMenu.style.top = e.clientY + 'px';
    ctxMenu.hidden = false;
    ctxMenu.querySelectorAll('button').forEach((btn) => btn.addEventListener('click', async () => {
      hideCtx();
      if (btn.dataset.ctx === 'close') {
        const x = tab.querySelector('.x'); if (x) x.click();
      } else if (btn.dataset.ctx === 'closeOthers') {
        await closeOtherTabs(idx);
      } else if (btn.dataset.ctx === 'copyPath') {
        const docPath = doc && (doc.path || (doc.sources && doc.sources[0] && doc.sources[0].path));
        if (docPath) {
          if (window.api && window.api.clipboardText) await window.api.clipboardText(docPath);
          else if (navigator.clipboard) await navigator.clipboard.writeText(docPath);
          if (b) b.status('已複製路徑：' + docPath);
        } else if (b) b.status('這份文件沒有檔案路徑（新建/拖放開啟）');
      } else if (btn.dataset.ctx === 'saveAs') {
        tab.click();
        if (window.AppBridge.actions.saveAs) window.AppBridge.actions.saveAs();
      }
    }));
  });

  /* ---------- 頁面導覽列：首/末頁、縮放滑桿 ---------- */
  $('#btn-first').addEventListener('click', () => { if (B()) B().goPage(0); });
  $('#btn-last').addEventListener('click', () => {
    if (B() && B().pages.length) B().goPage(B().pages.length - 1);
  });
  const slider = $('#zoom-slider');
  slider.addEventListener('input', () => { if (B()) B().setScale(+slider.value / 100); });
  const zoomLabel = $('#zoom-label');
  new MutationObserver(() => {
    const pct = parseInt(zoomLabel.textContent, 10);
    if (Number.isFinite(pct) && document.activeElement !== slider) {
      slider.value = String(Math.max(10, Math.min(400, pct)));
    }
  }).observe(zoomLabel, { childList: true, characterData: true, subtree: true });

  /* ---------- 首頁縮放下拉（125% 樣式） ---------- */
  const homeZoom = $('#home-zoom');
  if (homeZoom) {
    homeZoom.addEventListener('change', () => {
      if (B()) B().setScale(+homeZoom.value / 100);
    });
    new MutationObserver(() => {
      const pct = parseInt(zoomLabel.textContent, 10);
      if (!Number.isFinite(pct) || document.activeElement === homeZoom) return;
      const opt = Array.from(homeZoom.options).find((o) => +o.value === pct);
      if (opt) homeZoom.value = opt.value;
      else {
        let custom = homeZoom.querySelector('option[data-custom]');
        if (!custom) {
          custom = document.createElement('option');
          custom.dataset.custom = '1';
          homeZoom.appendChild(custom);
        }
        custom.value = String(pct);
        custom.textContent = pct + '%';
        homeZoom.value = String(pct);
      }
    }).observe(zoomLabel, { childList: true, characterData: true, subtree: true });
  }

  /* #64 啟動自動檢查更新（預設關；需填更新網址） */
  setTimeout(async () => {
    try {
      const b = B(); const p = b && b.store && b.store.prefs;
      if (!p || !p.updateAutoCheck || !p.updateUrl) return;
      const info = await window.api.checkUpdate(p.updateUrl);
      const ver = (document.title.match(/v([0-9.]+)/) || [])[1] || '0.0.0';
      if (info && info.version && info.version !== ver)
        b.status('有新版本 ' + info.version + '（目前 ' + ver + '），可到幫助 → 檢查更新下載');
    } catch (e) { /* 離線忽略 */ }
  }, 4000);

  /* ---------- 參考快捷鍵 ---------- */
  document.addEventListener('keydown', (e) => {
    if (!backstage.hidden && e.key === 'Escape') {
      e.preventDefault(); e.stopPropagation(); closeBackstage(); return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key === '.') {
      e.preventDefault();
      qlInput.focus();
      qlInput.select();
      return;
    }
    if (e.altKey && !e.ctrlKey && !e.metaKey && /^[a-zA-Z]$/.test(e.key) &&
        !(B() && B().store && B().store.prefs && B().store.prefs.altAccessKeys === false)) {
      const letter = e.key.toUpperCase();
      const cands = $$('.tab[data-access="' + letter + '"]').filter((t) => !t.hidden);
      if (cands.length) {
        e.preventDefault();
        const activeIdx = cands.findIndex((t) => t.classList.contains('active'));
        const next = cands[(activeIdx + 1) % cands.length];
        next.click();
        return;
      }
    }
    const tag = (e.target.tagName || '').toLowerCase();
    const typing = tag === 'input' || tag === 'textarea' || tag === 'select' ||
      e.target.isContentEditable || (e.target.closest && e.target.closest('.te-editor'));
    if (typing) return;
    if (!$('#modal-back').hidden) return;
    const b = B();
    const clickAct = (act) => {
      const btn = document.querySelector('.panel [data-act="' + act + '"]') ||
        document.querySelector('[data-act="' + act + '"]');
      if (btn) btn.click();
    };
    if (e.key === 'F11') { e.preventDefault(); clickAct('fullscreen'); return; }
    if (e.key === 'F3') {
      e.preventDefault();
      showPane('search');
      const si = $('#search-input');
      if (si.value.trim()) si.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      else si.focus();
      return;
    }
    if (!(e.ctrlKey || e.metaKey)) return;
    const k = e.key.toLowerCase();
    const paneKeys = { b: 'outline', t: 'thumbs', m: 'annots', i: 'form', l: 'attach' };
    if (paneKeys[k] && !e.shiftKey) { e.preventDefault(); showPane(paneKeys[k]); }
    else if (k === '0') { e.preventDefault(); clickAct('fitP'); }
    else if (k === '1') { e.preventDefault(); clickAct('actualSize'); }
    else if (k === 'n' && e.shiftKey) {
      e.preventDefault();
      const pi = $('#page-input'); pi.focus(); pi.select();
    } else if (k === 'w') {
      e.preventDefault();
      const x = $('#doctabs .doctab.active .x');
      if (x) x.click();
    } else if (k === 'tab') {
      e.preventDefault();
      const tabs = $$('#doctabs .doctab');
      if (tabs.length > 1) {
        const cur = tabs.findIndex((t) => t.classList.contains('active'));
        const next = (cur + (e.shiftKey ? -1 : 1) + tabs.length) % tabs.length;
        tabs[next].click();
      }
    } else if (k === 'k') { e.preventDefault(); clickAct('prefs'); }
    else if (k === 'd') {
      if (!b || b.selectedId == null) { e.preventDefault(); clickAct('props'); }
    } else if (k === 'p') { e.preventDefault(); clickAct('print'); }
    else if (k === 'q') { e.preventDefault(); window.close(); }
  }, true);
})();
