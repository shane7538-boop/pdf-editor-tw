/* 圖示/文字大小升級測試：快捷鈕（小/中/大/特大）+ 雙滑桿百分比
   （圖示 80–160%、文字 80–140%）、舊 prefs 相容、持久化、CSS var。
   純邏輯 + 假 DOM 跑 src/renderer/v12-ui.js，不需 Electron/node_modules。
   執行：node test/icon-scale-test.js */
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const V8 = require('../src/v8-core.js');
const ROOT = path.join(__dirname, '..');
const v12src = fs.readFileSync(path.join(ROOT, 'src/renderer/v12-ui.js'), 'utf8');
const css = fs.readFileSync(path.join(ROOT, 'src/renderer/styles.css'), 'utf8');

let pass = 0, fail = 0;
const check = (n, ok, d) => {
  ok ? pass++ : fail++;
  console.log((ok ? 'PASS ' : 'FAIL ') + n + (d ? ' — ' + d : ''));
};
const sleep = ms => new Promise(r => setTimeout(r, ms));

/* ---------- 假 DOM ---------- */
function makeEl() {
  const el = {
    children: [], dataset: {}, style: {}, hidden: false, value: '',
    textContent: '', attrs: {}, handlers: {},
    classList: {
      _s: new Set(),
      toggle(c, on) { on ? this._s.add(c) : this._s.delete(c); },
      add(c) { this._s.add(c); }, remove(c) { this._s.delete(c); },
      contains(c) { return this._s.has(c); }
    },
    setAttribute(k, v) { this.attrs[k] = v; },
    addEventListener(t, fn) { (this.handlers[t] = this.handlers[t] || []).push(fn); },
    appendChild(c) { this.children.push(c); return c; },
    getBoundingClientRect() { return { width: 260, height: 420 }; },
    fire(t) { (this.handlers[t] || []).forEach(fn => fn({ target: this })); }
  };
  el.style.setProperty = (k, v) => { el.style[k] = v; };
  return el;
}
/* 選單元素：由 innerHTML 解析出按鈕/滑桿/百分比標籤供模擬操作 */
function makeMenuEl() {
  const el = makeEl();
  let html = '';
  Object.defineProperty(el, 'innerHTML', {
    get() { return html; },
    set(v) {
      html = v;
      el._buttons = [...v.matchAll(/<button[^>]*data-rcm-kind="([^"]+)"(?: data-rcm-value="([^"]+)")?[^>]*>/g)]
        .map(m => {
          const b = makeEl();
          b.dataset = { rcmKind: m[1], rcmValue: m[2] };
          b._check = { textContent: '' };
          b.querySelector = () => b._check;
          return b;
        });
      el._inputs = [...v.matchAll(/<input[^>]*>/g)].map(m => {
        const i = makeEl();
        const attr = n => (m[0].match(new RegExp(n + '="([^"]*)"')) || [])[1];
        i.id = attr('id'); i.min = attr('min'); i.max = attr('max');
        i.step = attr('step'); i.value = attr('value');
        i.dataset = { rcmScale: attr('data-rcm-scale') };
        return i;
      });
      el._vals = [...v.matchAll(/data-rcm-val="([^"]+)">([^<]*)</g)].map(m => {
        const s = makeEl();
        s.dataset = { rcmVal: m[1] }; s.textContent = m[2];
        return s;
      });
    }
  });
  el.querySelectorAll = sel => {
    if (sel.includes('button') && sel.includes('"icon"'))
      return el._buttons.filter(b => b.dataset.rcmKind === 'icon');
    if (sel.includes('button')) return el._buttons;
    if (sel.includes('input')) return el._inputs;
    if (sel.includes('data-rcm-val')) return el._vals;
    return [];
  };
  return el;
}
function makeEnv(prefs, prefEls) {
  const body = makeEl();
  const saved = [], statuses = [];
  let menuEl = null;
  const document = {
    body, activeElement: null,
    addEventListener() {},
    createElement(tag) {
      const el = tag === 'div' ? makeMenuEl() : makeEl();
      if (tag === 'div') menuEl = el;
      return el;
    },
    querySelector(sel) {
      if (sel === '#ribbon') return makeEl();
      return (prefEls && prefEls[sel]) || null;
    },
    querySelectorAll() { return []; }
  };
  const window = {
    innerWidth: 1280, innerHeight: 860,
    addEventListener() {},
    AppBridge: {
      store: { prefs: prefs || {} },
      status: m => statuses.push(m)
    },
    api: { storeSet: o => { saved.push(JSON.parse(JSON.stringify(o))); return Promise.resolve(); } }
  };
  const sandbox = {
    window, document, console,
    localStorage: { setItem() {}, getItem: () => null },
    setInterval: () => 1, clearInterval() {}, setTimeout, clearTimeout
  };
  vm.runInNewContext(v12src, sandbox);
  return { RD: window.RibbonDisplay, window, body, saved, statuses,
    get menu() { return menuEl; } };
}

(async () => {
  /* ---------- v8-core 偏好設定定義 ---------- */
  const toolbar = V8.PREF_CATEGORIES.find(c => c.id === 'toolbar');
  const byKey = Object.fromEntries(toolbar.settings.map(s => [s.key, s]));
  check('toolbar 有 ribbonIconScale number 預設100',
    byKey.ribbonIconScale && byKey.ribbonIconScale.type === 'number' &&
    byKey.ribbonIconScale.def === 100);
  check('toolbar 有 ribbonTextScale number 預設100',
    byKey.ribbonTextScale && byKey.ribbonTextScale.type === 'number' &&
    byKey.ribbonTextScale.def === 100);
  check('ribbonIconSize 選項含特大/自訂且預設仍 medium',
    byKey.ribbonIconSize.def === 'medium' &&
    byKey.ribbonIconSize.options.map(o => o[0]).join() ===
      'small,medium,large,xlarge,custom');
  const mergedOld = V8.mergePrefs({ ribbonIconSize: 'large' });
  check('mergePrefs 舊 prefs 補百分比預設100（待 v12 換算）',
    mergedOld.ribbonIconScale === 100 && mergedOld.ribbonTextScale === 100);
  const mergedNew = V8.mergePrefs({ ribbonIconSize: 'custom', ribbonIconScale: 145, ribbonTextScale: 120 });
  check('mergePrefs 保留已存百分比',
    mergedNew.ribbonIconScale === 145 && mergedNew.ribbonTextScale === 120);

  /* ---------- 預設與舊 prefs 相容 ---------- */
  let env = makeEnv({});
  let d = env.RD.get();
  check('預設 medium 100/100（#148 基準放大一級 36/18/12.5）',
    d.ribbonIconSize === 'medium' && d.ribbonIconScale === 100 && d.ribbonTextScale === 100,
    JSON.stringify(d));
  check('預設 CSS var 寫入 body inline',
    env.body.style['--rb-icon-scale'] === '1' && env.body.style['--rb-text-scale'] === '1');

  env = makeEnv({ ribbonIconSize: 'large', ribbonLabelMode: 'iconOnly' });
  check('舊 prefs（只有 large）applyFromPrefs 成功', env.RD.applyFromPrefs() === true);
  d = env.RD.get();
  check('舊 large（無百分比）換算新預設 133.3/112 且模式保留',
    d.ribbonIconScale === 133.3 && d.ribbonTextScale === 112 && d.ribbonLabelMode === 'iconOnly',
    JSON.stringify(d));
  check('舊 prefs 遷移回寫持久化',
    env.saved.length > 0 &&
    env.saved[env.saved.length - 1].prefs.ribbonIconScale === 133.3 &&
    env.saved[env.saved.length - 1].prefs.ribbonTextScale === 112,
    JSON.stringify(env.saved));

  /* #148 舊預設遷移：存了舊大 125/110 → 新大 133.3/112（48/24/14px） */
  env = makeEnv({ ribbonIconSize: 'large', ribbonIconScale: 125, ribbonTextScale: 110 });
  env.RD.applyFromPrefs();
  d = env.RD.get();
  check('舊大 125/110 遷移新大 133.3/112 且名稱保留 large',
    d.ribbonIconSize === 'large' && d.ribbonIconScale === 133.3 &&
    d.ribbonTextScale === 112, JSON.stringify(d));
  check('舊大遷移回寫持久化',
    env.saved[env.saved.length - 1].prefs.ribbonIconScale === 133.3);
  env = makeEnv({ ribbonIconSize: 'custom', ribbonIconScale: 125, ribbonTextScale: 110 });
  env.RD.applyFromPrefs();
  d = env.RD.get();
  check('自訂 125/110 不被遷移（使用者自訂百分比保留）',
    d.ribbonIconSize === 'custom' && d.ribbonIconScale === 125 &&
    d.ribbonTextScale === 110, JSON.stringify(d));
  env = makeEnv({ ribbonIconSize: 'xlarge', ribbonIconScale: 140, ribbonTextScale: 115 });
  env.RD.applyFromPrefs();
  d = env.RD.get();
  check('舊特大 140/115 遷移新特大 150/120',
    d.ribbonIconSize === 'xlarge' && d.ribbonIconScale === 150 &&
    d.ribbonTextScale === 120, JSON.stringify(d));

  /* applyPrefs 路徑：mergePrefs 已補 100/100，仍須認出舊 small */
  env = makeEnv({});
  const prefsObj = V8.mergePrefs({ ribbonIconSize: 'small' });
  env.window.AppBridge.store.prefs = prefsObj;
  env.RD.apply(prefsObj);
  d = env.RD.get();
  check('applyPrefs 舊 small 不被預設100蓋掉（80/90）',
    d.ribbonIconSize === 'small' && d.ribbonIconScale === 80 && d.ribbonTextScale === 90,
    JSON.stringify(d));
  check('換算結果回寫 store.prefs 記憶體（表單不讀舊值）',
    prefsObj.ribbonIconScale === 80 && prefsObj.ribbonTextScale === 90);

  /* ---------- 快捷鈕預設與夾限 ---------- */
  env = makeEnv({});
  env.RD.apply({ ribbonIconSize: 'xlarge' }, { persist: true });
  d = env.RD.get();
  check('特大 = 150/120（54/27/15px）', d.ribbonIconScale === 150 && d.ribbonTextScale === 120, JSON.stringify(d));
  check('特大 CSS var 1.5/1.2 + class + dataset',
    env.body.style['--rb-icon-scale'] === '1.5' &&
    env.body.style['--rb-text-scale'] === '1.2' &&
    env.body.classList.contains('ribbon-icon-xlarge') &&
    env.body.dataset.ribbonIconScale === '150');
  check('特大持久化含四欄位',
    env.saved[env.saved.length - 1].prefs.ribbonIconSize === 'xlarge' &&
    env.saved[env.saved.length - 1].prefs.ribbonIconScale === 150);

  env.RD.apply({ ribbonIconScale: 999, ribbonTextScale: 1 });
  d = env.RD.get();
  check('百分比夾限 圖示≤160 文字≥80 且變自訂',
    d.ribbonIconScale === 160 && d.ribbonTextScale === 80 && d.ribbonIconSize === 'custom',
    JSON.stringify(d));
  env.RD.apply({ ribbonIconScale: 10, ribbonTextScale: 999 });
  d = env.RD.get();
  check('百分比夾限 圖示≥80 文字≤140',
    d.ribbonIconScale === 80 && d.ribbonTextScale === 140, JSON.stringify(d));
  env.RD.apply({ ribbonIconScale: 'abc' });
  check('非數字百分比忽略保留現值', env.RD.get().ribbonIconScale === 80);
  env.RD.apply({ ribbonIconScale: '133.3', ribbonTextScale: 112 });
  d = env.RD.get();
  check('百分比剛好等於預設時名稱自動對應 large（48/24/14px）',
    d.ribbonIconSize === 'large' && d.ribbonIconScale === 133.3, JSON.stringify(d));
  check('normalize 壞值保留 prev',
    env.RD.normalize({ ribbonIconSize: 'bogus', ribbonLabelMode: 'bogus' },
      { ribbonIconSize: 'medium', ribbonLabelMode: 'iconText', ribbonIconScale: 100, ribbonTextScale: 100 })
      .ribbonIconSize === 'medium');
  check('PRESETS/SCALE_RANGE 暴露正確',
    env.RD.PRESETS.xlarge.ribbonIconScale === 150 &&
    env.RD.PRESETS.large.ribbonIconScale === 133.3 &&
    env.RD.SCALE_RANGE.ribbonIconScale.join() === '80,160' &&
    env.RD.SCALE_RANGE.ribbonTextScale.join() === '80,140');

  /* ---------- 偏好設定表單改值（applyPrefs 模擬） ---------- */
  env = makeEnv({});
  env.RD.apply({ ribbonIconSize: 'large' });
  let p2 = V8.mergePrefs({ ribbonIconSize: 'large', ribbonIconScale: 150, ribbonTextScale: 110 });
  env.window.AppBridge.store.prefs = p2;
  env.RD.apply(p2);
  d = env.RD.get();
  check('偏好設定改圖示百分比150生效變自訂',
    d.ribbonIconScale === 150 && d.ribbonIconSize === 'custom', JSON.stringify(d));
  p2 = Object.assign({}, p2, { ribbonIconSize: 'medium' }); /* 下拉改中、百分比欄位仍150 */
  env.window.AppBridge.store.prefs = p2;
  env.RD.apply(p2);
  d = env.RD.get();
  check('偏好設定改下拉為中套預設100/100並回寫欄位值',
    d.ribbonIconSize === 'medium' && d.ribbonIconScale === 100 && p2.ribbonIconScale === 100,
    JSON.stringify(d));

  /* 偏好設定表單欄位同步（未聚焦才覆寫） */
  const prefEls = {
    '#pref-ribbonIconSize': { value: 'medium' },
    '#pref-ribbonIconScale': { value: '100' },
    '#pref-ribbonTextScale': { value: '100' },
    '#pref-ribbonLabelMode': { value: 'iconText' }
  };
  env = makeEnv({}, prefEls);
  env.RD.apply({ ribbonIconSize: 'xlarge' });
  check('apply 同步偏好設定表單欄位',
    prefEls['#pref-ribbonIconSize'].value === 'xlarge' &&
    String(prefEls['#pref-ribbonIconScale'].value) === '150' &&
    String(prefEls['#pref-ribbonTextScale'].value) === '120');

  /* ---------- 右鍵選單：滑桿 + 快捷鈕 ---------- */
  env = makeEnv({});
  env.RD.showMenu(10, 10);
  const menu = env.menu;
  check('右鍵選單開啟且含特大快捷鈕',
    menu.hidden === false && menu.innerHTML.includes('特大') &&
    menu.innerHTML.includes('data-rcm-value="xlarge"'));
  const iconSlider = menu._inputs.find(i => i.dataset.rcmScale === 'ribbonIconScale');
  const textSlider = menu._inputs.find(i => i.dataset.rcmScale === 'ribbonTextScale');
  check('圖示滑桿 80–160 step1 值100',
    iconSlider && iconSlider.min === '80' && iconSlider.max === '160' &&
    iconSlider.step === '1' && iconSlider.value === '100');
  check('文字滑桿 80–140 step1 值100',
    textSlider && textSlider.min === '80' && textSlider.max === '140' &&
    textSlider.step === '1' && textSlider.value === '100');

  iconSlider.value = '145';
  iconSlider.fire('input');
  d = env.RD.get();
  check('拖圖示滑桿即時生效（145% 自訂、選單不關）',
    d.ribbonIconScale === 145 && d.ribbonIconSize === 'custom' &&
    env.body.style['--rb-icon-scale'] === '1.45' && menu.hidden === false,
    JSON.stringify(d));
  check('滑桿百分比標籤同步 145%',
    menu._vals.find(s => s.dataset.rcmVal === 'ribbonIconScale').textContent === '145%');
  await sleep(400); /* debounce 300ms */
  check('滑桿拖曳 debounce 後持久化',
    env.saved.length > 0 &&
    env.saved[env.saved.length - 1].prefs.ribbonIconScale === 145,
    JSON.stringify(env.saved));

  textSlider.value = '120';
  textSlider.fire('input');
  textSlider.fire('change');
  d = env.RD.get();
  check('文字滑桿放開立即持久化+狀態列宣布',
    d.ribbonTextScale === 120 &&
    env.saved[env.saved.length - 1].prefs.ribbonTextScale === 120 &&
    env.statuses.some(m => m.includes('145%') && m.includes('120%')),
    env.statuses.join('|'));

  const xlargeBtn = menu._buttons.find(b => b.dataset.rcmValue === 'xlarge');
  xlargeBtn.fire('click');
  d = env.RD.get();
  check('點特大快捷鈕 150/120 且選單保持開啟',
    d.ribbonIconSize === 'xlarge' && d.ribbonIconScale === 150 &&
    d.ribbonTextScale === 120 && menu.hidden === false, JSON.stringify(d));
  check('快捷鈕同步滑桿位置與勾選',
    String(iconSlider.value) === '150' && String(textSlider.value) === '120' &&
    xlargeBtn._check.textContent === '✓' && xlargeBtn.attrs['aria-checked'] === 'true');
  menu._buttons.find(b => b.dataset.rcmValue === 'iconOnly').fire('click');
  check('點僅圖示關選單並生效',
    menu.hidden === true && env.RD.get().ribbonLabelMode === 'iconOnly');

  /* ---------- styles.css CSS var 套用 ---------- */
  check('CSS 大/小圖示與標籤由百分比推導（#148 基準 36/18/12.5）',
    css.includes('--rb-icon-lg:calc(36px*var(--rb-icon-scale))') &&
    css.includes('--rb-icon-sm:calc(18px*var(--rb-icon-scale))') &&
    css.includes('--rb-label-size:calc(12.5px*var(--rb-text-scale))'));
  check('CSS 特大/大 class 備援 1.5/1.2 與 1.333/1.12',
    css.includes('body.ribbon-icon-xlarge{--rb-icon-scale:1.5;--rb-text-scale:1.2}') &&
    css.includes('body.ribbon-icon-large{--rb-icon-scale:1.333;--rb-text-scale:1.12}'));
  check('CSS rb-fit 公式係數保留（中27/22.5/20.25、大48/46.5/41.25）',
    css.includes('max(var(--rb-icon-scale,1)*.75,var(--rb-icon-scale,1)*2 - 1.25)') &&
    css.includes('max(var(--rb-icon-scale,1)*.625,var(--rb-icon-scale,1)*2 - 1.375)') &&
    css.includes('max(var(--rb-icon-scale,1)*.5625,var(--rb-icon-scale,1)*1.75 - 1.1875)'));
  check('CSS 無舊固定大圖示覆寫（滑桿不被蓋掉）',
    !css.includes('body.ribbon-icon-large.rb-fit-') &&
    !/--rb-icon-lg:40px/.test(css));
  check('CSS 右鍵選單滑桿樣式存在', css.includes('#ribbon-ctx-menu .rcm-slider'));

  /* 偏好設定圖示須為齒輪，不得與淺色模式太陽混淆（wang 2026-12-26） */
  const html = fs.readFileSync(path.join(ROOT, 'src/renderer/index.html'), 'utf8');
  const sym = id => (html.match(new RegExp('<symbol id="' + id + '"[^>]*>(.*?)</symbol>')) || [])[1] || '';
  check('偏好設定圖示是齒輪（封閉齒形路徑+中心圓）',
    /<path d="M[\d. ]+L/.test(sym('i-prefs')) && sym('i-prefs').includes('Z') &&
    sym('i-prefs').includes('<circle cx="12" cy="12" r="3"'));
  check('偏好設定圖示不是太陽光芒、與淺色模式圖示不同',
    !sym('i-prefs').includes('M12 2.8v3') && sym('i-prefs') !== sym('i-light') &&
    sym('i-light').includes('M12 2v2'));

  console.log('\nicon-scale-test: ' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
