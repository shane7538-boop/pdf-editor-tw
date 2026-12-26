/* 繁中 PDF 編輯器 v8 介面層：偏好設定中心（37 類，含 AI / LLM）、動作編輯器/精靈、
   內容物件樹 + 原有向量形狀底層編輯、多文件搜尋、原地覆寫儲存、
   取代字型、條碼/圖片表單欄位。純邏輯在 src/v8-core.js。 */
/* i18n 動態載入（index.html 過大無法經 connector 更新時亦可運作） */
if (!window.I18n) {
  const loadI18n = (src) => new Promise((res) => { const sc = document.createElement('script'); sc.src = src; sc.onload = res; sc.onerror = res; document.head.appendChild(sc); });
  loadI18n('../i18n-core.js').then(() => loadI18n('i18n.js')).then(() => { try { applyPrefs(); } catch (e) {} });
}
const B = window.AppBridge;
const V8 = window.V8Core;
const $ = (s) => document.querySelector(s);
const esc = (s) => B.esc(s);

function prefs() {
  B.store.prefs = V8.mergePrefs(B.store.prefs || {});
  return B.store.prefs;
}
async function savePrefs() {
  await window.api.storeSet({ prefs: B.store.prefs });
}
function applyPrefs(startup) {
  const p = prefs();
  document.body.classList.toggle('dark', !!p.dark);
  if (B.syncThemeButtons) B.syncThemeButtons(); /* #147 按鈕啟用狀態跟著偏好 */
  const setVal = (id, v) => { const el = $(id); if (el && v != null) el.value = v; };
  const setChk = (id, v) => { const el = $(id); if (el) el.checked = !!v; };
  setVal('#opt-color', p.defaultColor);
  setVal('#opt-size', p.defaultFontSize);
  setVal('#opt-linewidth', p.defaultLineWidth);
  setVal('#opt-opacity', p.defaultOpacity);
  setChk('#search-case', p.searchCase);
  setChk('#search-word', p.searchWord);
  setChk('#search-regex', p.searchRegex);
  setChk('#opt-flatten', p.flattenOnSave);
  if (p.accentColor) {
    document.documentElement.style.setProperty('--accent', p.accentColor);
    // 強調底上的文字色依亮度自動選，保證對比（淺藍底用深色字、深藍底用白字）
    const m = /^#([0-9a-f]{6})$/i.exec(p.accentColor);
    if (m) {
      const rgb = [0, 2, 4].map(i => parseInt(m[1].slice(i, i + 2), 16) / 255)
        .map(c => (c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)));
      const lum = 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
      document.documentElement.style.setProperty('--on-accent',
        lum > 0.1833 ? '#000000' : '#ffffff'); // 任一強調色皆 ≥4.5:1
    }
  }
  if (window.RibbonDisplay) window.RibbonDisplay.apply(p);
  if (window.I18n) window.I18n.apply(p);
  if (window.__syncLangQuick) window.__syncLangQuick(p.uiLanguage || 'system');
  const stampSel = $('#opt-stamp');
  if (stampSel && p.stampDefault && Array.from(stampSel.options).some(o => o.value === p.stampDefault))
    stampSel.value = p.stampDefault;
  if (B.syncStampLabel) B.syncStampLabel(); /* #150 格狀按鈕顯示目前圖章 */
  if (B.renderFormLayer) B.renderFormLayer();
  if (startup && p.ribbonCollapsed) document.body.classList.add('ribbon-collapsed');
  if (Array.isArray(B.store.recent) && p.recentCount > 0)
    B.store.recent = B.store.recent.slice(0, p.recentCount);
  if (B.syncV3Prefs) B.syncV3Prefs(p); // 版面/TSA/更新網址同步到 v3 鏡像並即時套用版面
  if (window.V6Layer && window.V6Layer.rescheduleRecovery)
    window.V6Layer.rescheduleRecovery(); // autosaveRecovery 秒數即時生效
  return p;
}

/* 右上語言切換鈕（設定旁，國旗）：內建 SVG 國旗，不依賴 emoji（Windows 不顯示國旗 emoji） */
(function initLangQuick() {
  const btn = document.querySelector('#ui-lang-quick');
  const menu = document.querySelector('#ui-lang-menu');
  if (!btn || !menu) return;
  const FLAGS = {
    system: '<svg class="flag-ic" viewBox="0 0 24 18" aria-hidden="true"><circle cx="12" cy="9" r="7" fill="none" stroke="#4a90d9" stroke-width="1.6"/><ellipse cx="12" cy="9" rx="3.2" ry="7" fill="none" stroke="#4a90d9" stroke-width="1.2"/><path d="M5.4 6h13.2M5.4 12h13.2" stroke="#4a90d9" stroke-width="1.2"/></svg>',
    'zh-Hant': '<svg class="flag-ic" viewBox="0 0 24 18" aria-hidden="true"><rect width="24" height="18" fill="#fe0000"/><rect width="12" height="9" fill="#000095"/><g stroke="#fff" stroke-width="1.1"><path d="M6 1.2v6.6M2.7 4.5h6.6M3.7 2.2l4.6 4.6M8.3 2.2L3.7 6.8"/></g><circle cx="6" cy="4.5" r="1.9" fill="#fff"/></svg>',
    en: '<svg class="flag-ic" viewBox="0 0 24 18" aria-hidden="true"><rect width="24" height="18" fill="#fff"/><g fill="#b22234"><rect width="24" height="2.6"/><rect y="5.2" width="24" height="2.6"/><rect y="10.4" width="24" height="2.6"/><rect y="15.6" width="24" height="2.4"/></g><rect width="11" height="9.5" fill="#3c3b6e"/><g fill="#fff"><circle cx="2.2" cy="2" r=".8"/><circle cx="5.5" cy="2" r=".8"/><circle cx="8.8" cy="2" r=".8"/><circle cx="3.8" cy="4.6" r=".8"/><circle cx="7.2" cy="4.6" r=".8"/><circle cx="2.2" cy="7.2" r=".8"/><circle cx="5.5" cy="7.2" r=".8"/><circle cx="8.8" cy="7.2" r=".8"/></g></svg>',
    ru: '<svg class="flag-ic" viewBox="0 0 24 18" aria-hidden="true"><rect width="24" height="6" fill="#fff"/><rect y="6" width="24" height="6" fill="#0039a6"/><rect y="12" width="24" height="6" fill="#d52b1e"/></svg>',
  };
  const LANGS = [['system', '跟隨系統'], ['zh-Hant', '繁體中文'], ['en', 'English'], ['ru', 'Русский']];
  let current = prefs().uiLanguage || 'system';
  function label(v) { const f = LANGS.find(l => l[0] === v); return f ? f[1] : v; }
  function sync(v) {
    current = FLAGS[v] ? v : 'system';
    btn.innerHTML = FLAGS[current] + '<span>' + label(current) + '</span><span aria-hidden="true">▾</span>';
    btn.value = current;
    menu.querySelectorAll('[data-lang]').forEach(el =>
      el.setAttribute('aria-selected', el.dataset.lang === current ? 'true' : 'false'));
  }
  menu.innerHTML = LANGS.map(([v, t]) =>
    '<button type="button" role="option" data-lang="' + v + '">' + FLAGS[v] + '<span>' + t + '</span></button>').join('');
  window.__syncLangQuick = sync;
  sync(current);
  function close() { menu.hidden = true; btn.setAttribute('aria-expanded', 'false'); }
  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    menu.hidden = !menu.hidden;
    btn.setAttribute('aria-expanded', menu.hidden ? 'false' : 'true');
  });
  document.addEventListener('click', (e) => { if (!menu.contains(e.target)) close(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(); });
  menu.addEventListener('click', async (e) => {
    const item = e.target.closest('[data-lang]');
    if (!item) return;
    close();
    B.store.prefs = Object.assign({}, prefs(), { uiLanguage: item.dataset.lang });
    await savePrefs();
    applyPrefs();
    const prefSel = document.querySelector('#pref-uiLanguage');
    if (prefSel) prefSel.value = item.dataset.lang;
    B.status('偏好設定已即時套用並保存');
  });
})();

/* ---------- 偏好設定中心 ---------- */
/* #64：偏好已逐項接線或移除，無未接線項目（保留機制供未來誠實標示） */
const UNWIRED_PREFS = new Set([]);
function prefInputHtml(s, val) {
  if (UNWIRED_PREFS.has(s.key)) s = Object.assign({}, s, { label: s.label + '（尚未接線，改了暫無效果）' });
  const id = 'pref-' + s.key;
  const eng = s.engine ? ' data-engine="' + esc(s.engine) + '"' : '';
  if (s.type === 'checkbox')
    return '<div class="row"' + eng + '><label>' + esc(s.label) + '</label>' +
      '<input id="' + id + '" type="checkbox"' + (val ? ' checked' : '') + '></div>';
  if (s.type === 'select')
    return '<div class="row"' + eng + '><label>' + esc(s.label) + '</label><select id="' + id + '">' +
      s.options.map(o => '<option value="' + esc(o[0]) + '"' +
        (String(val) === String(o[0]) ? ' selected' : '') + '>' + esc(o[1]) + '</option>').join('') +
      '</select></div>';
  const type = s.type === 'color' ? 'color' : s.type === 'number' ? 'number' : s.type === 'password' ? 'password' : 'text';
  return '<div class="row"' + eng + '><label>' + esc(s.label) + '</label>' +
    '<input id="' + id + '" type="' + type + '" value="' + B.escapeAttr(val == null ? '' : val) + '"></div>';
}
function prefSettingsHtml(c, p) {
  if (!c.settings.length) return '<p class="hint">此類別目前沒有可調整的設定。</p>';
  if (!c.settings.some(s => s.group))
    return c.settings.map(s => prefInputHtml(s, p[s.key])).join('');
  const groups = [];
  c.settings.forEach(s => {
    const g = s.group || '其他';
    if (!groups.includes(g)) groups.push(g);
  });
  let html = groups.map(g =>
    '<fieldset class="pref-group"><legend>' + esc(g) + '</legend>' +
    c.settings.filter(s => (s.group || '其他') === g)
      .map(s => prefInputHtml(s, p[s.key])).join('') + '</fieldset>').join('');
  if (c.id === 'ai')
    html += '<fieldset class="pref-group"><legend>本機模型</legend>' +
      '<div id="mm-prefs-slot"></div></fieldset>';
  return html;
}
function syncAiEngineRows() {
  const sel = document.querySelector('#pref-llmEngine');
  if (!sel) return;
  document.querySelectorAll('.v8-pref-page[data-page="ai"] .row[data-engine]')
    .forEach(row => {
      row.classList.toggle('pref-engine-hidden', row.dataset.engine !== sel.value);
    });
}
async function openPrefs(initialCat) {
  if (B.disarmDrawingTool) B.disarmDrawingTool(); // #95 偏好設定解除繪圖工具
  const p = prefs();
  const cats = V8.PREF_CATEGORIES;
  const initIdx = Math.max(0, cats.findIndex(c => c.id === initialCat));
  const body =
    '<div class="v8-prefs">' +
    '<div class="v8-prefs-cats" role="listbox" aria-label="偏好設定分類">' +
    '<input id="v8-prefs-search" type="search" placeholder="搜尋設定…" aria-label="搜尋設定" style="margin:0 0 8px;width:100%">' +
    '<p class="hint empty-state" id="v8-prefs-nomatch" hidden>找不到符合的設定，換個關鍵字試試。</p>' +
    cats.map((c, i) => '<button type="button" role="option" aria-selected="' +
      (i === initIdx) + '" tabindex="' + (i === initIdx ? '0' : '-1') +
      '" class="v8-pref-cat' + (i === initIdx ? ' active' : '') +
      '" data-cat="' + c.id + '">' + esc(c.name) +
      (c.settings.length ? '' : ' <small>（無設定）</small>') + '</button>').join('') +
    '</div><div class="v8-prefs-main">' +
    cats.map((c, i) => '<section class="v8-pref-page" data-page="' + c.id + '"' +
      (i === initIdx ? '' : ' hidden') + '><h4>' + esc(c.name) + '</h4>' +
      prefSettingsHtml(c, p) +
      (c.note ? '<p class="hint">' + esc(c.note) + '</p>' : '') +
      '</section>').join('') +
    '<hr><div class="row">' +
    '<button type="button" id="v8-prefs-export">匯出設定 JSON</button>' +
    '<button type="button" id="v8-prefs-import">匯入設定 JSON</button>' +
    '<button type="button" id="v8-prefs-reset">還原預設值</button>' +
    '<button type="button" id="v8-prefs-clear-rb"><span>清除所有按鈕的個別大小</span>' +
    '<span id="v8-prefs-clear-rb-n"></span></button></div>' +
    '<p class="hint">共 ' + cats.length + ' 類、' +
    cats.reduce((n, c) => n + c.settings.length, 0) +
    ' 項設定；標「無設定」的類別為誠實標記（離線定位或尚未實作），不是假按鈕。</p>' +
    '</div></div>';
  const okPromise = B.showModal('偏好設定', body, '儲存');
  syncAiEngineRows();
  const engSel = $('#pref-llmEngine');
  if (engSel) engSel.addEventListener('change', syncAiEngineRows);
  const prefSearch = $('#v8-prefs-search');
  if (prefSearch) prefSearch.addEventListener('input', () => {
    const q = prefSearch.value.trim().toLowerCase();
    let any = false;
    document.querySelectorAll('.v8-pref-cat').forEach(btn => {
      const page = document.querySelector(
        '.v8-pref-page[data-page="' + btn.dataset.cat + '"]');
      const hit = !q || btn.textContent.toLowerCase().includes(q) ||
        (page && page.textContent.toLowerCase().includes(q));
      btn.hidden = !hit;
      if (hit) any = true;
      if (page && q) page.querySelectorAll('.row').forEach(row => {
        row.hidden = !row.textContent.toLowerCase().includes(q) &&
          !btn.textContent.toLowerCase().includes(q);
      });
      else if (page) page.querySelectorAll('.row').forEach(row => { row.hidden = false; });
    });
    const nm = $('#v8-prefs-nomatch');
    if (nm) nm.hidden = any;
    if (q) { // 跳到第一個符合分類
      const first = document.querySelector('.v8-pref-cat:not([hidden])');
      if (first) first.click();
    }
  });
  const selectPrefCat = (btn, focus) => {
    if (!btn || btn.hidden) return;
    document.querySelectorAll('.v8-pref-cat').forEach(b => {
      const on = b === btn;
      b.classList.toggle('active', on);
      b.setAttribute('aria-selected', String(on));
      b.tabIndex = on ? 0 : -1;
    });
    document.querySelectorAll('.v8-pref-page').forEach(pg =>
      pg.hidden = pg.dataset.page !== btn.dataset.cat);
    btn.scrollIntoView({ block: 'nearest' });
    if (focus) btn.focus({ preventScroll: true });
  };
  document.querySelectorAll('.v8-pref-cat').forEach(btn => {
    btn.addEventListener('click', () => selectPrefCat(btn, false));
    btn.addEventListener('keydown', e => {
      const visible = [...document.querySelectorAll('.v8-pref-cat:not([hidden])')];
      const i = visible.indexOf(btn);
      let target = null;
      if (e.key === 'ArrowDown') target = visible[Math.min(i + 1, visible.length - 1)];
      else if (e.key === 'ArrowUp') target = visible[Math.max(i - 1, 0)];
      else if (e.key === 'Home') target = visible[0];
      else if (e.key === 'End') target = visible[visible.length - 1];
      else if (e.key === 'Enter' || e.key === ' ') target = btn;
      else return;
      e.preventDefault();
      selectPrefCat(target, true);
    });
  });
  if (prefSearch) prefSearch.addEventListener('keydown', e => {
    if (e.key !== 'ArrowDown') return;
    const first = document.querySelector('.v8-pref-cat.active:not([hidden])') ||
      document.querySelector('.v8-pref-cat:not([hidden])');
    if (first) { e.preventDefault(); selectPrefCat(first, true); }
  });
  const readForm = () => {
    const out = Object.assign({}, prefs());
    cats.forEach(c => c.settings.forEach(s => {
      const el = $('#pref-' + s.key);
      if (!el) return;
      out[s.key] = s.type === 'checkbox' ? el.checked
        : s.type === 'number' ? (parseFloat(el.value) || 0) : el.value;
    }));
    return out;
  };
  // 隨選即時生效：改任一項立即套用+持久化，不必等按「儲存」
  document.querySelectorAll('.v8-prefs-main input[id^="pref-"], .v8-prefs-main select[id^="pref-"]')
    .forEach(el => {
      const onChange = async () => {
        B.store.prefs = readForm();
        await savePrefs();
        applyPrefs();
        if (el.id === 'pref-defaultZoom' && B.pages.length && B.store.prefs.defaultZoom)
          B.setScale(Math.max(0.1, B.store.prefs.defaultZoom / 100));
        // 預設檢視模式隨選即時套用到目前文件（單頁/雙頁/連續捲動），不必重開文件
        if (el.id === 'pref-defaultView' && B.pages.length && B.setViewMode)
          B.setViewMode(B.store.prefs.defaultView);
        B.status('偏好設定已即時套用並保存');
      };
      el.addEventListener('change', onChange);
      if (el.type === 'text' || el.type === 'password' || el.type === 'number')
        el.addEventListener('input', onChange);
    });
  const exp = $('#v8-prefs-export');
  if (exp) exp.addEventListener('click', async () => {
    const exportPrefs = readForm();
    V8.SENSITIVE_PREF_KEYS.forEach(k => delete exportPrefs[k]); /* 金鑰/token/本機路徑不進匯出檔 */
    const data = JSON.stringify({ app: 'pdf-editor-tw', kind: 'settings', version: 10,
      prefs: exportPrefs }, null, 2);
    const saved = await window.api.saveFile(new TextEncoder().encode(data), 'pdf-editor-tw-設定.json');
    B.status(saved ? '設定已匯出：' + saved : '已取消匯出');
  });
  const imp = $('#v8-prefs-import');
  if (imp) imp.addEventListener('click', async () => {
    const files = await window.api.openFiles({ title: '選擇設定 JSON',
      filters: [{ name: 'JSON', extensions: ['json'] }] });
    if (!files.length) return;
    try {
      const obj = JSON.parse(new TextDecoder().decode(files[0].bytes));
      B.store.prefs = V8.sanitizeImportedPrefs(obj.prefs || obj, B.store.prefs);
      await savePrefs(); applyPrefs();
      B.status('設定已匯入並套用，重新開啟偏好設定查看');
    } catch (e) { B.status('設定匯入失敗：' + e.message); }
  });
  const clearRb = $('#v8-prefs-clear-rb');
  const syncClearRb = () => {
    const n = window.RibbonDisplay
      ? Object.keys(window.RibbonDisplay.buttonSizes()).length
      : Object.keys(prefs().ribbonButtonSizes || {}).length;
    const el = $('#v8-prefs-clear-rb-n');
    if (el) el.textContent = '（已設定 ' + n + ' 顆）';
    if (clearRb) clearRb.disabled = !n;
  };
  syncClearRb();
  if (clearRb) clearRb.addEventListener('click', async () => {
    if (!confirm('確定清除所有按鈕的個別大小，全部恢復跟隨全域設定嗎？')) return;
    if (window.RibbonDisplay) window.RibbonDisplay.clearAllButtonSizes();
    else { delete B.store.prefs.ribbonButtonSizes; await savePrefs(); }
    syncClearRb();
  });
  const rst = $('#v8-prefs-reset');
  if (rst) rst.addEventListener('click', async () => {
    B.store.prefs = V8.prefDefaults();
    await savePrefs(); applyPrefs();
    B.status('已還原預設值，重新開啟偏好設定查看');
  });
  const ok = await okPromise;
  if (!ok) return;
  B.store.prefs = readForm();
  await savePrefs();
  applyPrefs();
  if (B.pages.length && B.store.prefs.defaultZoom)
    B.setScale(Math.max(0.1, B.store.prefs.defaultZoom / 100));
  B.status('偏好設定已儲存並套用');
}

/* ---------- 動作編輯器 / 精靈 ---------- */
function savedActions() {
  if (!Array.isArray(B.store.actions8)) B.store.actions8 = [];
  return B.store.actions8;
}
async function persistActions() {
  await window.api.storeSet({ actions8: B.store.actions8 });
}
function stepLabel(step) {
  const t = V8.actionType(step.type);
  const detail = Object.keys(step.options || {})
    .map(k => k + '=' + step.options[k]).join('、');
  return (t ? t.label : step.type) + (detail ? '（' + detail + '）' : '');
}
async function transformBytes(bytes, steps, fileName) {
  const fontBytes = await B.getFontBytes();
  let out = bytes;
  const skipped = [];
  for (const step of steps) {
    const t = V8.actionType(step.type);
    if (!t || !t.batch) { skipped.push(step.type); continue; }
    const o = step.options || {};
    const opts = { PDFLib, fontkit: window.fontkit, fontBytes, bytes: out,
      fileName, author: prefs().author, title: B.metadata.title };
    if (step.type === 'watermark')
      opts.watermark = { text: o.text || '機密', size: 54,
        opacity: parseFloat(o.opacity) || 0.18, rotation: parseFloat(o.rotation) || 45 };
    if (step.type === 'pagenumbers')
      opts.headerFooter = { footerCenter: o.template || '第 {page} 頁 / 共 {total} 頁' };
    if (step.type === 'headerfooter')
      opts.headerFooter = { headerCenter: o.header || '', footerCenter: o.footer || '' };
    if (step.type === 'rotate') opts.rotate = parseInt(o.angle, 10) || 90;
    if (step.type === 'optimize') opts.optimize = true;
    if (step.type === 'metadata')
      opts.metadata = { title: o.title || '', author: o.author || '' };
    out = await window.ExportCore.batchTransform(opts);
  }
  return { bytes: out, skipped };
}
async function runActionOnCurrent(action) {
  if (!B.needDoc()) return;
  const p = prefs();
  let bytes = null;
  const needBytes = action.steps.some(s => {
    const t = V8.actionType(s.type); return t && t.batch;
  });
  if (needBytes) bytes = await B.buildOutput();
  const handlers = {
    watermark: async () => {}, pagenumbers: async () => {},
    headerfooter: async () => {}, rotate: async () => {},
    optimize: async () => {}, metadata: async () => {},
    gotoPage: async (step) => B.goPage((parseInt(step.options.page, 10) || 1) - 1),
    alert: async (step) => B.showModal('動作訊息',
      '<p>' + esc(V8.expandMacroVars(step.options.message || '', {
        author: p.author, page: B.current + 1, total: B.pages.length })) + '</p>'),
    javascript: async (step) => {
      const docApi = { numPages: B.pages.length, page: B.current + 1, title: B.metadata.title };
      const logs = V8.evalDocScript(step.options.code || '', docApi);
      if (logs.length) B.status('動作 JS：' + logs.join('；'));
    },
    resetForm: async () => { if (B.actions.resetForm) await B.actions.resetForm(); },
    setLayer: async (step) => {
      const src = B.sources[0];
      if (!src || !src.doc.getOptionalContentConfig) throw new Error('此文件沒有圖層');
      const cfg = await src.doc.getOptionalContentConfig();
      const groups = cfg.getGroups ? cfg.getGroups() : {};
      const id = Object.keys(groups).find(k =>
        (groups[k].name || k) === step.options.name);
      if (!id) throw new Error('找不到圖層：' + step.options.name);
      cfg.setVisibility(id, step.options.visible !== '0');
      B.renderPage();
    },
    openLink: async (step) => {
      if (/^https?:\/\//.test(step.options.url || ''))
        await window.api.openExternal(step.options.url);
      else throw new Error('連結必須是 http/https');
    }
  };
  const results = await V8.runActionSteps(action, handlers, {});
  const failed = results.find(r => !r.ok);
  if (failed) { B.status('動作在「' + failed.step + '」失敗：' + failed.error); return; }
  if (needBytes) {
    const name = (B.docs[B.activeDoc] || {}).name || '文件.pdf';
    const r = await transformBytes(bytes, action.steps, name);
    const saved = await window.api.savePdf(r.bytes,
      name.replace(/\.pdf$/i, '') + '-' + action.name + '.pdf');
    B.status(saved ? '動作「' + action.name + '」完成，已儲存：' + saved : '已取消儲存');
  } else {
    B.status('動作「' + action.name + '」完成（' + results.length + ' 步）');
  }
}
async function runActionBatch(action) {
  const files = await window.api.openPdf(true);
  if (!files.length) return;
  const folder = await window.api.chooseFolder('選擇動作輸出資料夾');
  if (!folder) return;
  B.showProgress('動作批次套用中');
  const outFiles = [], errors = [];
  for (let i = 0; i < files.length; i++) {
    B.setProgress(i / files.length, files[i].name + '（' + (i + 1) + '/' + files.length + '）');
    try {
      const r = await transformBytes(files[i].bytes, action.steps, files[i].name);
      outFiles.push({ name: files[i].name.replace(/\.pdf$/i, '') + '-' + action.name + '.pdf',
        bytes: r.bytes });
      if (r.skipped.length)
        errors.push(files[i].name + '：非批次步驟已略過（' + r.skipped.join('、') + '）');
    } catch (e) { errors.push(files[i].name + '：' + e.message); }
  }
  B.setProgress(1, '寫入輸出資料夾…');
  if (outFiles.length) await window.api.saveToFolder(folder, outFiles);
  B.hideProgress();
  await B.showModal('動作批次結果',
    '<p>成功 ' + outFiles.length + ' / ' + files.length + ' 份，輸出：' + esc(folder) + '</p>' +
    (errors.length ? '<p>' + errors.map(esc).join('<br>') + '</p>' : ''));
  B.status('動作「' + action.name + '」批次完成：' + outFiles.length + '/' + files.length);
}
async function openActionWizard() {
  let draft = { name: '', steps: [] };
  const listHtml = () => savedActions().length
    ? savedActions().map((a, i) =>
      '<div class="row"><span style="flex:1">▶ ' + esc(a.name) + '（' + a.steps.length + ' 步）</span>' +
      '<button type="button" class="v8-act-run" data-i="' + i + '">套用到目前文件</button>' +
      '<button type="button" class="v8-act-batch" data-i="' + i + '">批次多檔</button>' +
      '<button type="button" class="v8-act-edit" data-i="' + i + '">編輯</button>' +
      '<button type="button" class="v8-act-del" data-i="' + i + '">刪除</button></div>').join('')
    : '<p class="hint">尚無已儲存動作。在下方建立：加步驟、命名、儲存，之後可套用到目前文件或批次多檔。</p>';
  const body =
    '<div id="v8-act-list">' + listHtml() + '</div><hr>' +
    '<h4>建立/編輯動作</h4>' +
    '<div class="row"><label>動作名稱</label><input id="v8-act-name" type="text" placeholder="如：機密浮水印+頁碼"></div>' +
    '<div class="row"><label>加入步驟</label><select id="v8-act-type">' +
    V8.ACTION_TYPES.map(t => '<option value="' + t.type + '">' + esc(t.label) +
      (t.batch ? '' : '（文件內）') + '</option>').join('') + '</select>' +
    '<button type="button" id="v8-act-add">加入</button></div>' +
    '<div id="v8-act-fields"></div>' +
    '<div id="v8-act-steps"><p class="hint">尚無步驟。</p></div>' +
    '<div class="row"><button type="button" id="v8-act-export">匯出動作 JSON</button>' +
    '<button type="button" id="v8-act-import">匯入動作 JSON</button></div>' +
    '<p class="hint">步驟依序執行；文字可用巨集變數 {file} {date} {page} {total} {author} 等。' +
    '標「文件內」的步驟批次多檔時會略過並在結果中說明。</p>';
  const okPromise = B.showModal('動作編輯器（精靈）', body, '儲存動作');
  const renderFields = () => {
    const t = V8.actionType($('#v8-act-type').value);
    $('#v8-act-fields').innerHTML = (t.fields || []).map(f =>
      '<div class="row"><label>' + esc(f.label) + '</label>' +
      '<input class="v8-act-field" data-key="' + f.key + '" type="text" value="' +
      B.escapeAttr(f.def) + '"></div>').join('');
  };
  const renderSteps = () => {
    $('#v8-act-steps').innerHTML = draft.steps.length
      ? draft.steps.map((s, i) =>
        '<div class="row"><span style="flex:1">' + (i + 1) + '. ' + esc(stepLabel(s)) + '</span>' +
        '<button type="button" class="v8-step-up" data-i="' + i + '">↑</button>' +
        '<button type="button" class="v8-step-del" data-i="' + i + '">刪除</button></div>').join('')
      : '<p class="hint">尚無步驟。</p>';
    document.querySelectorAll('.v8-step-del').forEach(b =>
      b.addEventListener('click', () => { draft.steps.splice(+b.dataset.i, 1); renderSteps(); }));
    document.querySelectorAll('.v8-step-up').forEach(b =>
      b.addEventListener('click', () => {
        const i = +b.dataset.i;
        if (i > 0) { [draft.steps[i - 1], draft.steps[i]] = [draft.steps[i], draft.steps[i - 1]]; }
        renderSteps();
      }));
  };
  const bindList = () => {
    /* 執行/批次前先關精靈，否則結果對話框會排在精靈後面看不到 */
    const closeWizard = () => {
      const c = document.querySelector('#modal-cancel');
      if (c) c.click();
    };
    document.querySelectorAll('.v8-act-run').forEach(b =>
      b.addEventListener('click', () => {
        const a = savedActions()[+b.dataset.i]; closeWizard();
        setTimeout(() => runActionOnCurrent(a), 60);
      }));
    document.querySelectorAll('.v8-act-batch').forEach(b =>
      b.addEventListener('click', () => {
        const a = savedActions()[+b.dataset.i]; closeWizard();
        setTimeout(() => runActionBatch(a), 60);
      }));
    document.querySelectorAll('.v8-act-edit').forEach(b =>
      b.addEventListener('click', () => {
        draft = JSON.parse(JSON.stringify(savedActions()[+b.dataset.i]));
        $('#v8-act-name').value = draft.name;
        renderSteps();
        B.status('已載入動作「' + draft.name + '」到編輯區，修改後按儲存動作');
      }));
    document.querySelectorAll('.v8-act-del').forEach(b =>
      b.addEventListener('click', async () => {
        savedActions().splice(+b.dataset.i, 1);
        await persistActions();
        $('#v8-act-list').innerHTML = listHtml();
        bindList();
        B.status('動作已刪除');
      }));
  };
  renderFields(); renderSteps(); bindList();
  $('#v8-act-type').addEventListener('change', renderFields);
  $('#v8-act-add').addEventListener('click', () => {
    const options = {};
    document.querySelectorAll('.v8-act-field').forEach(el => { options[el.dataset.key] = el.value; });
    draft.steps.push({ type: $('#v8-act-type').value, options });
    renderSteps();
  });
  $('#v8-act-export').addEventListener('click', async () => {
    draft.name = $('#v8-act-name').value.trim();
    const err = V8.validateAction(draft);
    if (err) { B.status(err); return; }
    const saved = await window.api.saveFile(
      new TextEncoder().encode(V8.serializeAction(draft)), draft.name + '.action.json');
    B.status(saved ? '動作已匯出：' + saved : '已取消匯出');
  });
  $('#v8-act-import').addEventListener('click', async () => {
    const files = await window.api.openFiles({ title: '選擇動作 JSON',
      filters: [{ name: 'JSON', extensions: ['json'] }] });
    if (!files.length) return;
    try {
      draft = V8.parseAction(new TextDecoder().decode(files[0].bytes));
      $('#v8-act-name').value = draft.name;
      renderSteps();
      B.status('動作已匯入到編輯區，按儲存動作保存');
    } catch (e) { B.status('動作匯入失敗：' + e.message); }
  });
  const ok = await okPromise;
  if (!ok) return;
  draft.name = $('#v8-act-name').value.trim();
  const err = V8.validateAction(draft);
  if (err) { B.status(err); return; }
  const list = savedActions();
  const exist = list.findIndex(a => a.name === draft.name);
  if (exist >= 0) list[exist] = draft; else list.push(draft);
  await persistActions();
  B.status('動作「' + draft.name + '」已儲存（' + draft.steps.length + ' 步）');
}

/* ---------- 內容物件樹 + 向量底層編輯 ---------- */
async function pageContentString(pg) {
  const src = B.sources[pg.src];
  if (!src || !src.bytes) return '';
  const doc = await PDFLib.PDFDocument.load(src.bytes, { ignoreEncryption: true });
  const page = doc.getPage(pg.srcIndex);
  const contents = page.node.Contents();
  if (!contents) return '';
  const streams = [];
  const collect = (obj) => {
    const looked = doc.context.lookup(obj);
    if (!looked) return;
    if (looked instanceof PDFLib.PDFArray) {
      for (let i = 0; i < looked.size(); i++) collect(looked.get(i));
    } else if (looked instanceof PDFLib.PDFRawStream) {
      try {
        const bytes = PDFLib.decodePDFRawStream(looked).decode();
        let str = '';
        for (let i = 0; i < bytes.length; i += 8192)
          str += String.fromCharCode.apply(null, bytes.subarray(i, i + 8192));
        streams.push(str);
      } catch (e) { /* ignore */ }
    }
  };
  collect(contents);
  return streams.join('\n');
}
const KIND_LABEL = { line: '直線', rect: '矩形', polygon: '多邊形',
  polyline: '折線', curve: '曲線/橢圓', path: '路徑' };
async function buildContentTreePane() {
  const box = $('#content-pane-body');
  if (!box) return;
  if (!B.pages.length) { box.innerHTML = '<p class="hint">開啟 PDF 後列出本頁物件樹。</p>'; return; }
  const pg = B.pages[B.current];
  let tree = { textOps: 0, images: [], clips: 0, shapes: [] };
  if (!pg.blank && !pg.imageDataUrl) {
    try {
      const content = await pageContentString(pg);
      const limit = (prefs().contentStreamLimitMB || 4) * 1024 * 1024;
      tree = V8.buildContentTree(content.slice(0, limit));
    } catch (e) { /* ignore */ }
  }
  const edits = pg.vectorEdits || [];
  const editedIdx = new Set(edits.map(e => e.index));
  const shapeRows = tree.shapes.slice(0, 120).map(sh =>
    '<div class="pane-row v8-shape-row" data-shape="' + sh.index + '" style="padding-left:22px">' +
    esc(KIND_LABEL[sh.kind] || sh.kind) + ' ' + (sh.index + 1) + '（' + esc(sh.paint) +
    (sh.closed ? '・封閉' : '') + '・' + Math.round(sh.bbox[2]) + '×' +
    Math.round(sh.bbox[3]) + 'pt' + (editedIdx.has(sh.index) ? '・已編輯' : '') + '）</div>').join('');
  const annRows = (pg.anns || []).map(a =>
    '<div class="pane-row" data-content-ann="' + a.id + '" style="padding-left:22px">' +
    esc(a.type) + (a.text ? '：' + esc(String(a.text).slice(0, 30)) : '') + '</div>').join('');
  box.innerHTML =
    '<h4>第 ' + (B.current + 1) + ' 頁物件樹</h4>' +
    '<div class="pane-row">▸ 文字（' + tree.textOps + ' 個文字運算子）</div>' +
    '<div class="pane-row">▸ 圖片/XObject（' + tree.images.length + '）' +
      (tree.images.length ? '<br><small style="padding-left:14px">' +
        tree.images.slice(0, 20).map(esc).join('、') + '</small>' : '') + '</div>' +
    '<div class="pane-row">▾ 向量形狀（' + tree.shapes.length + '，點選底層編輯）</div>' +
    (shapeRows || '<p class="hint" style="padding-left:22px">本頁內容串流沒有向量路徑。</p>') +
    '<div class="pane-row">▸ 裁切路徑（' + tree.clips + '）</div>' +
    '<div class="pane-row">▾ 註解/編輯物件（' + (pg.anns || []).length + '）</div>' +
    (annRows || '<p class="hint" style="padding-left:22px">本頁尚無註解物件。</p>') +
    '<div id="v8-shape-editor"></div>' +
    '<p class="hint">向量編輯直接改寫頁面內容串流（另存時生效）：直線/矩形/多邊形/折線/' +
    '曲線路徑可刪除、改色、改線寬、移動、改端點。限制：表單物件（Form XObject）內的' +
    '圖形不在頁面串流、無法在此編輯；含裁切/虛線/混色的路徑改寫後不保留該效果。</p>';
  box.querySelectorAll('[data-content-ann]').forEach(el =>
    el.addEventListener('click', () => {
      B.selectedId = parseInt(el.dataset.contentAnn, 10);
      B.multiSel.clear(); B.multiSel.add(B.selectedId);
      B.drawOverlay(); B.updateProps();
    }));
  box.querySelectorAll('.v8-shape-row').forEach(el =>
    el.addEventListener('click', () => {
      const sh = tree.shapes[parseInt(el.dataset.shape, 10)];
      if (sh) renderShapeEditor(pg, sh);
    }));
}
function renderShapeEditor(pg, sh) {
  const box = $('#v8-shape-editor');
  if (!box) return;
  const existing = (pg.vectorEdits || []).find(e => e.index === sh.index) || {};
  const endPts = [];
  sh.segments.forEach(seg => {
    if (seg.op === 'm' || seg.op === 'l') endPts.push(seg.pts[0]);
    if (seg.op === 're') seg.pts.forEach(p => endPts.push(p));
  });
  box.innerHTML =
    '<h4>編輯向量' + esc(KIND_LABEL[sh.kind] || sh.kind) + ' ' + (sh.index + 1) + '</h4>' +
    '<div class="row"><label>描邊色</label><input id="v8-sh-stroke" type="color" value="' +
      esc(existing.stroke || V8.rgbArrToHex(sh.stroke)) + '">' +
    '<label>填色</label><input id="v8-sh-fill" type="color" value="' +
      esc(existing.fill || V8.rgbArrToHex(sh.fill)) + '"></div>' +
    '<div class="row"><label>線寬</label><input id="v8-sh-lw" type="number" step="0.5" value="' +
      (existing.lineWidth != null ? existing.lineWidth : sh.lineWidth) + '"></div>' +
    '<div class="row"><label>移動 dx</label><input id="v8-sh-dx" type="number" value="' +
      (existing.dx || 0) + '"><label>dy</label><input id="v8-sh-dy" type="number" value="' +
      (existing.dy || 0) + '"></div>' +
    (endPts.length && endPts.length <= 12
      ? '<p class="hint">端點座標（PDF pt）：</p>' + endPts.map((p, i) =>
        '<div class="row"><label>點 ' + (i + 1) + '</label>' +
        '<input class="v8-sh-px" type="number" step="1" value="' + Math.round(p[0]) + '">' +
        '<input class="v8-sh-py" type="number" step="1" value="' + Math.round(p[1]) + '"></div>').join('')
      : '') +
    '<div class="row"><button type="button" id="v8-sh-apply">套用編輯</button>' +
    '<button type="button" id="v8-sh-delete">刪除此形狀</button>' +
    '<button type="button" id="v8-sh-clear">取消編輯</button></div>' +
    '<p class="hint">套用後另存新檔即寫入內容串流；原圖形會被改寫，不是疊加註解。</p>';
  const setEdit = (edit) => {
    B.pushHistory();
    pg.vectorEdits = (pg.vectorEdits || []).filter(e => e.index !== sh.index);
    if (edit) pg.vectorEdits.push(Object.assign({ index: sh.index }, edit));
    B.markDirty();
    buildContentTreePane();
  };
  $('#v8-sh-apply').addEventListener('click', () => {
    const px = [...document.querySelectorAll('.v8-sh-px')];
    const py = [...document.querySelectorAll('.v8-sh-py')];
    const points = px.length
      ? px.map((el, i) => [parseFloat(el.value) || 0, parseFloat(py[i].value) || 0])
      : null;
    const edit = {
      stroke: $('#v8-sh-stroke').value,
      fill: $('#v8-sh-fill').value,
      lineWidth: parseFloat($('#v8-sh-lw').value) || sh.lineWidth,
      dx: parseFloat($('#v8-sh-dx').value) || 0,
      dy: parseFloat($('#v8-sh-dy').value) || 0
    };
    if (points) edit.points = points;
    setEdit(edit);
    B.status('向量形狀 ' + (sh.index + 1) + ' 編輯已套用，另存時寫入內容串流');
  });
  $('#v8-sh-delete').addEventListener('click', () => {
    setEdit({ delete: true });
    B.status('向量形狀 ' + (sh.index + 1) + ' 已標記刪除，另存時自內容串流移除');
  });
  $('#v8-sh-clear').addEventListener('click', () => {
    setEdit(null);
    B.status('已取消向量形狀 ' + (sh.index + 1) + ' 的編輯');
  });
}

/* ---------- 多文件搜尋 ---------- */
async function multiDocSearch() {
  const p = prefs();
  const ok = await B.showModal('多文件搜尋',
    '<div class="row"><label>搜尋文字</label><input id="v8-ms-q" type="text"></div>' +
    '<div class="row"><label><input id="v8-ms-case" type="checkbox"' +
      (p.searchCase ? ' checked' : '') + '> 區分大小寫</label>' +
    '<label><input id="v8-ms-word" type="checkbox"' +
      (p.searchWord ? ' checked' : '') + '> 全字比對</label>' +
    '<label><input id="v8-ms-re" type="checkbox"' +
      (p.searchRegex ? ' checked' : '') + '> 正則表達式</label></div>' +
    '<p class="hint">按確定後選擇多份 PDF，逐檔逐頁搜尋並列出結果（點結果開啟該檔跳頁）。</p>',
    '選擇檔案搜尋');
  if (!ok) return;
  const query = $('#v8-ms-q').value;
  if (!query) { B.status('請輸入搜尋文字'); return; }
  const opts = { caseSensitive: $('#v8-ms-case').checked,
    wholeWord: $('#v8-ms-word').checked, regex: $('#v8-ms-re').checked, limit: 200 };
  const files = await window.api.openPdf(true);
  if (!files.length) return;
  B.showProgress('多文件搜尋中');
  const allHits = [], errors = [];
  for (let fi = 0; fi < files.length; fi++) {
    B.setProgress(fi / files.length, files[fi].name);
    try {
      const src = await B.loadSource(files[fi].name, files[fi].bytes, files[fi].path);
      const pagesText = [];
      for (let i = 0; i < src.pageCount; i++) {
        const page = await src.doc.getPage(i + 1);
        const tc = await page.getTextContent();
        pagesText.push(tc.items.map(it => it.str).join(' '));
      }
      const hits = V8.searchInPages(pagesText, query, opts);
      hits.forEach(h => {
        if (h.error) errors.push(files[fi].name + '：' + h.error);
        else allHits.push(Object.assign({ file: files[fi] }, h));
      });
    } catch (e) { errors.push(files[fi].name + '：' + e.message); }
  }
  B.hideProgress();
  const rows = allHits.slice(0, 300).map((h, i) =>
    '<div class="pane-row v8-ms-hit" data-i="' + i + '">' + esc(h.file.name) +
    '　第 ' + (h.page + 1) + ' 頁　<small>' + esc(h.context) + '</small></div>').join('');
  const okPromise = B.showModal('多文件搜尋結果（' + allHits.length + ' 處）',
    (rows || '<p>找不到「' + esc(query) + '」。</p>') +
    (errors.length ? '<p class="hint">' + errors.map(esc).join('<br>') + '</p>' : ''), '關閉');
  document.querySelectorAll('.v8-ms-hit').forEach(el =>
    el.addEventListener('click', async () => {
      const h = allHits[parseInt(el.dataset.i, 10)];
      await B.openDocument(h.file.name, h.file.bytes, h.file.path, true);
      B.goPage(h.page);
    }));
  await okPromise;
  B.status('多文件搜尋完成：' + files.length + ' 檔共 ' + allHits.length + ' 處');
}

/* ---------- 原地覆寫儲存 ---------- */
async function saveOverwrite() {
  if (!B.needDoc()) return;
  const src = B.sources[0];
  if (!src || !src.path) {
    B.status('這份文件不是從檔案開啟（無原路徑），改用另存新檔');
    return B.saveAs(null);
  }
  const p = prefs();
  // #7：Ctrl+S 直接原地儲存不跳確認（主流習慣）；偏好可開啟確認
  if (p.confirmOnOverwrite) {
    const ok = await B.showModal('原地覆寫儲存',
      '<p>將把目前編輯結果直接寫回原檔案：</p><p><code>' + esc(src.path) + '</code></p>' +
      '<p class="hint">' + (p.backupOnOverwrite
        ? '覆寫前會先備份為原檔名 + ' + esc(p.backupSuffix || '.bak') + '，寫入採暫存檔原子取代。'
        : '偏好設定已關閉自動備份，覆寫後無法還原。') + '</p>', '覆寫儲存');
    if (!ok) return;
  }
  try {
    B.status('產生 PDF 中…');
    const bytes = await B.buildOutput();
    const r = await window.api.saveOverwrite(src.path, bytes, !!p.backupOnOverwrite);
    // 不把 src.bytes 換成烘焙結果：anns/formValues 仍在，換了下次存檔會重複套用（#7）
    if (B.markClean) B.markClean();
    B.status('已儲存：' + r.path + (r.backup ? '（備份：' + r.backup + '）' : ''));
  } catch (e) {
    B.status('覆寫儲存失敗（原檔未動）：' + e.message);
  }
}

/* ---------- 取代字型 ---------- */
async function replaceFont() {
  if (!B.needDoc()) return;
  const names = new Set();
  B.sources.forEach(src => {
    const text = new TextDecoder('latin1').decode(src.bytes);
    const re = /\/BaseFont\s*\/([A-Za-z0-9+\-_,]+)/g;
    let m;
    while ((m = re.exec(text)) !== null) names.add(m[1].replace(/^[A-Z]{6}\+/, ''));
  });
  if (!names.size) { B.status('讀不到文件字型清單（可能已壓縮或加密）'); return; }
  const ok = await B.showModal('取代文件字型',
    '<div class="row"><label>原字型</label><select id="v8-rf-from">' +
    [...names].sort().map(n => '<option>' + esc(n) + '</option>').join('') + '</select></div>' +
    '<div class="row"><label>取代為</label><select id="v8-rf-to">' +
    '<option>Helvetica</option><option>Helvetica-Bold</option><option>Times-Roman</option>' +
    '<option>Times-Bold</option><option>Courier</option><option>Courier-Bold</option>' +
    '</select></div>' +
    '<p class="hint">改寫字型字典的 BaseFont 參照並移除內嵌字型描述，另存新檔生效。' +
    '注意：原字型若為子集/自訂編碼，取代後字形對應可能改變，建議先另存副本確認；' +
    '繁中內嵌字型取代為西文字型會缺字，請謹慎。</p>', '取代並另存');
  if (!ok) return;
  const from = $('#v8-rf-from').value, to = $('#v8-rf-to').value;
  try {
    const bytes = await B.buildOutput();
    const doc = await PDFLib.PDFDocument.load(bytes, { ignoreEncryption: true });
    let changed = 0;
    const seen = new Set();
    const visit = (obj) => {
      const looked = doc.context.lookup(obj);
      if (!looked || typeof looked !== 'object' || seen.has(looked)) return;
      seen.add(looked);
      if (looked instanceof PDFLib.PDFDict) {
        const bf = looked.lookup(PDFLib.PDFName.of('BaseFont'));
        if (bf && bf.toString().replace(/^\//, '').replace(/^[A-Z]{6}\+/, '') === from) {
          looked.set(PDFLib.PDFName.of('BaseFont'), PDFLib.PDFName.of(to));
          looked.set(PDFLib.PDFName.of('Subtype'), PDFLib.PDFName.of('Type1'));
          looked.delete(PDFLib.PDFName.of('FontDescriptor'));
          looked.delete(PDFLib.PDFName.of('DescendantFonts'));
          changed++;
        }
        looked.entries().forEach(e => visit(e[1]));
      } else if (looked instanceof PDFLib.PDFArray) {
        for (let i = 0; i < looked.size(); i++) visit(looked.get(i));
      }
    };
    doc.getPages().forEach(page => visit(page.node));
    if (!changed) { B.status('輸出文件中找不到字型 ' + from + '（可能已子集化改名）'); return; }
    const out = await doc.save();
    const saved = await window.api.savePdf(out, B.defaultSaveName('-字型取代'));
    B.status(saved ? '已取代 ' + changed + ' 處字型參照（' + from + ' → ' + to + '）：' + saved
      : '已取消儲存');
  } catch (e) { B.status('取代字型失敗：' + e.message); }
}

/* ---------- 條碼/圖片表單欄位 ---------- */
async function addSpecialField(kind) {
  if (!B.needDoc()) return;
  const pg = B.pages[B.current];
  if (kind === 'barcode') {
    const ok = await B.showModal('新增條碼欄位',
      '<div class="row"><label>欄位名稱</label><input id="v8-bf-name" type="text" value="條碼欄位"></div>' +
      '<div class="row"><label>格式</label><select id="v8-bf-fmt">' +
      '<option value="code128">Code 128</option><option value="ean13">EAN-13</option>' +
      '<option value="ean8">EAN-8</option><option value="upca">UPC-A</option>' +
      '<option value="code39">Code 39</option><option value="itf">ITF (2 of 5)</option>' +
      '<option value="qr">QR Code</option></select></div>' +
      '<div class="row"><label>欄位值</label><input id="v8-bf-val" type="text" value="ABC123456"></div>' +
      '<p class="hint">建立真 AcroForm 文字欄位並把條碼外觀繪入頁面；值變更後需重新產生外觀。</p>',
      '加入本頁');
    if (!ok) return;
    B.addAnn({ type: 'formfield', fieldType: 'barcode',
      name: $('#v8-bf-name').value.trim() || '條碼欄位',
      barcodeFormat: $('#v8-bf-fmt').value,
      defaultValue: $('#v8-bf-val').value,
      x: 72, y: Math.max(72, (pg.h || 842) - 180), w: 220, h: 56 });
    B.status('條碼欄位已加入本頁，可拖曳移動；另存後為真欄位+條碼外觀');
  } else {
    const img = await window.api.openImage();
    if (!img) return;
    const ok = await B.showModal('新增圖片欄位',
      '<div class="row"><label>欄位名稱</label><input id="v8-if-name" type="text" value="圖片欄位"></div>' +
      '<p class="hint">建立按鈕型圖片欄位，圖片繪入欄位範圍；其他閱讀器可點選更換（依其支援）。</p>',
      '加入本頁');
    if (!ok) return;
    B.addAnn({ type: 'formfield', fieldType: 'image',
      name: $('#v8-if-name').value.trim() || '圖片欄位',
      dataUrl: img.dataUrl,
      x: 72, y: Math.max(72, (pg.h || 842) - 260), w: 180, h: 140 });
    B.status('圖片欄位已加入本頁，可拖曳移動；另存後為真欄位+圖片');
  }
}

const v8actions = {
  prefs: openPrefs,
  v8ActionWizard: openActionWizard,
  v8MultiSearch: multiDocSearch,
  v8SaveOverwrite: saveOverwrite,
  v8ReplaceFont: replaceFont,
  v8BarcodeField: () => addSpecialField('barcode'),
  v8ImageField: () => addSpecialField('image'),
  v8ContentTree: async () => { B.showSide('content'); await buildContentTreePane(); }
};
Object.assign(B.actions, v8actions);
/* 注意：不要再加自己的 data-act click listener，app.js 已統一分派，
   重複加會讓每個動作執行兩次（v8 UI 測試抓到）。 */
/* 內容窗格改用物件樹（覆蓋 v6 的清單版） */
document.querySelectorAll('#side-tabs button[data-side="content"]').forEach(btn => {
  btn.addEventListener('click', () => {
    buildContentTreePane().catch(e => B.status('內容窗格載入失敗：' + e.message));
  });
});
/* 啟動套用偏好（等 app init 讀完 store） */
setTimeout(() => { try { applyPrefs(true); } catch (e) { /* ignore */ } }, 800);

/* ---------- v8 功能區按鈕注入 ---------- */
function injectV8Buttons() {
  const mkGroup = (panelName, label, buttons) => {
    const panel = document.querySelector('[data-panel="' + panelName + '"]');
    if (!panel || panel.querySelector('[data-v8-group="' + label + '"]')) return;
    const g = document.createElement('div');
    g.className = 'group'; g.dataset.v8Group = label;
    g.innerHTML = '<div class="group-body">' + buttons.map(b =>
      '<button class="rb-lg" data-act="' + b[0] + '" title="' + b[2] + '">' +
      '<svg class="ic" aria-hidden="true"><use href="#' + b[3] + '"/></svg>' +
      '<span class="rb-label">' + b[1] + '</span></button>').join('') +
      '</div><div class="glabel">' + label + '</div>';
    panel.appendChild(g);
  };
  mkGroup('review', '動作與搜尋', [
    ['v8ActionWizard', '動作編輯器', '建立/執行多步驟動作，批次套用到多檔', 'i-macro'],
    ['v8MultiSearch', '多文件搜尋', '一次搜尋多份 PDF', 'i-search'],
    ['v8ReplaceFont', '取代字型', '批次取代文件字型參照', 'i-fonts']
  ]);
  mkGroup('form', '特殊欄位', [
    ['v8BarcodeField', '條碼欄位', '新增條碼表單欄位', 'i-fieldText'],
    ['v8ImageField', '圖片欄位', '新增圖片表單欄位', 'i-image']
  ]);
  mkGroup('share', '儲存', [
    ['v8SaveOverwrite', '覆寫儲存', '原地儲存原檔案（自動備份 .bak，Ctrl+S；另存新檔 Ctrl+Shift+S）', 'i-save']
  ]);
}
injectV8Buttons();
/* Ctrl+S/Ctrl+Shift+S 統一由 app.js 處理（#7，避免雙重觸發） */

window.V8Layer = { actions: v8actions, applyPrefs, buildContentTreePane, openPrefs,
  openActionWizard, runActionBatch, transformBytes };
