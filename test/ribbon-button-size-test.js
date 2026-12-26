/* #148 功能區逐顆圖示/文字大小回歸測試：
   鍵唯一（面板:識別:序號、同功能跨分頁各調各的）、保存/還原、
   跟隨全域（調過的不受全域影響）、極端值夾限與不裁切 CSS、
   右鍵選單（雙滑桿/快捷/跟隨/連動/恢復/同群組/分割箭頭分流）、
   匯入清理與還原預設清除。假 DOM 跑 src/renderer/v12-ui.js。
   執行：node test/ribbon-button-size-test.js */
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const V8 = require('../src/v8-core.js');
const ROOT = path.join(__dirname, '..');
const v12src = fs.readFileSync(path.join(ROOT, 'src/renderer/v12-ui.js'), 'utf8');
const css = fs.readFileSync(path.join(ROOT, 'src/renderer/styles.css'), 'utf8');
const indexHtml = fs.readFileSync(path.join(ROOT, 'src/renderer/index.html'), 'utf8');

let pass = 0, fail = 0;
const check = (n, ok, d) => {
  ok ? pass++ : fail++;
  console.log((ok ? 'PASS ' : 'FAIL ') + n + (d ? ' — ' + d : ''));
};
const sleep = ms => new Promise(r => setTimeout(r, ms));

/* ---------- 假 DOM（小型樹 + selector 子集） ---------- */
function matchesSimple(el, sel) {
  sel = sel.trim();
  const parts = sel.split(/\s+/);
  const last = parts[parts.length - 1];
  const matchOne = (e, s) => {
    if (!e) return false;
    const attr = s.match(/\[([a-z-]+)(?:="([^"]*)")?\]/);
    if (attr) {
      const v = e.attrs[attr[1]];
      if (v === undefined) return false;
      if (attr[2] !== undefined && String(v) !== attr[2]) return false;
      s = s.replace(attr[0], '');
      if (!s) return true;
    }
    if (s.startsWith('#')) return e.id === s.slice(1);
    if (s.startsWith('.'))
      return s.slice(1).split('.').every(c => e._classes.has(c));
    if (s.includes('.')) {
      const [tag, ...cls] = s.split('.');
      return e.tag === tag && cls.every(c => e._classes.has(c));
    }
    return e.tag === s;
  };
  if (!matchOne(el, last)) return false;
  let anc = el.parent;
  for (let i = parts.length - 2; i >= 0; i--) {
    while (anc && !matchOne(anc, parts[i])) anc = anc.parent;
    if (!anc) return false;
    anc = anc.parent;
  }
  return true;
}
function matches(el, sel) {
  return sel.split(',').some(s => matchesSimple(el, s));
}
function makeEl(tag, classes, attrs) {
  const el = {
    tag: tag || 'div', _classes: new Set(classes || []),
    attrs: attrs || {}, dataset: {}, style: {}, children: [],
    parent: null, hidden: false, value: '', textContent: '',
    handlers: {}, scrollWidth: 800, clientWidth: 1000, scrollLeft: 0,
    classList: null,
    setAttribute(k, v) { this.attrs[k] = v; },
    getAttribute(k) { return this.attrs[k]; },
    addEventListener(t, fn) { (this.handlers[t] = this.handlers[t] || []).push(fn); },
    appendChild(c) { c.parent = this; this.children.push(c); return c; },
    getBoundingClientRect() { return { width: 300, height: 600, left: 10, bottom: 120 }; },
    closest(sel) {
      let e = this;
      while (e) { if (matches(e, sel)) return e; e = e.parent; }
      return null;
    },
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; },
    querySelectorAll(sel) {
      const out = [];
      const walk = e => e.children.forEach(c => {
        if (matches(c, sel)) out.push(c);
        walk(c);
      });
      walk(this);
      return out;
    },
    fire(t, ev) {
      (this.handlers[t] || []).forEach(fn =>
        fn(Object.assign({ target: this, preventDefault() {} }, ev || {})));
    }
  };
  el.classList = {
    toggle(c, on) { on ? el._classes.add(c) : el._classes.delete(c); },
    add(c) { el._classes.add(c); },
    remove(c) { el._classes.delete(c); },
    contains(c) { return el._classes.has(c); }
  };
  el.style.setProperty = (k, v) => { el.style[k] = v; };
  el.style.removeProperty = k => { delete el.style[k]; };
  if (attrs && attrs.id) el.id = attrs.id;
  return el;
}
function makeButton(kind, ident, name) {
  const b = makeEl('button', ['rb-' + kind]);
  if (ident.tool) b.dataset.tool = ident.tool;
  if (ident.act) b.dataset.act = ident.act;
  if (ident.pane) b.dataset.pane = ident.pane;
  const lab = makeEl('span', ['rb-label']);
  lab.textContent = name;
  b.appendChild(lab);
  b._name = name;
  return b;
}
/* 選單元素：由 innerHTML 解析按鈕/輸入/標籤供模擬操作 */
function makeMenuEl() {
  const el = makeEl('div');
  let html = '';
  const camel = s => s.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
  Object.defineProperty(el, 'innerHTML', {
    get() { return html; },
    set(v) {
      html = v;
      el._buttons = [...v.matchAll(/<button[^>]*>/g)].map(m => {
        const b = makeEl('button');
        for (const a of m[0].matchAll(/(data-[a-z-]+)="([^"]*)"/g)) {
          b.attrs[a[1]] = a[2];
          b.dataset[camel(a[1].slice(5))] = a[2];
        }
        b._check = { textContent: '' };
        b.querySelector = () => b._check;
        return b;
      });
      el._inputs = [...v.matchAll(/<input[^>]*>/g)].map(m => {
        const i = makeEl('input');
        const attr = n => (m[0].match(new RegExp(n + '="([^"]*)"')) || [])[1];
        i.id = attr('id'); i.min = attr('min'); i.max = attr('max');
        i.step = attr('step'); i.value = attr('value') || '';
        i.type = attr('type');
        i.checked = /\bchecked\b/.test(m[0]);
        i.disabled = /\bdisabled\b/.test(m[0]);
        for (const a of m[0].matchAll(/(data-[a-z-]+)(?:="([^"]*)")?/g)) {
          i.attrs[a[1]] = a[2] === undefined ? '' : a[2];
          i.dataset[camel(a[1].slice(5))] = a[2];
        }
        return i;
      });
      el._vals = [...v.matchAll(/data-(rcm-[a-z-]*val)="([^"]+)">([^<]*)</g)]
        .map(m => {
          const s = makeEl('span');
          s.attrs['data-' + m[1]] = m[2];
          s.dataset[camel(m[1])] = m[2];
          s.textContent = m[3];
          return s;
        });
    }
  });
  el.querySelectorAll = sel => {
    if (sel.startsWith('button'))
      return el._buttons.filter(b => matches(b, sel));
    if (sel.startsWith('input'))
      return el._inputs.filter(i => matches(i, sel));
    return el._vals.filter(s => matches(s, sel));
  };
  return el;
}
function makeEnv(prefs) {
  const body = makeEl('body');
  const ribbon = makeEl('div', [], { id: 'ribbon' });
  const tabs = makeEl('div', [], { id: 'tabs' });
  ribbon.appendChild(tabs);
  const qaBtn = makeEl('button', ['qa-btn']); /* 快速存取列：不在面板內 */
  ribbon.appendChild(qaBtn);
  const panels = {};
  const mkPanel = name => {
    const p = makeEl('div', ['panel'], { 'data-panel': name });
    p.dataset.panel = name;
    ribbon.appendChild(p);
    panels[name] = p;
    return p;
  };
  const mkGroup = panel => {
    const g = makeEl('div', ['group']);
    panel.appendChild(g);
    return g;
  };
  const home = mkPanel('home'); home._classes.add('active');
  const comment = mkPanel('comment');
  const g1 = mkGroup(home);
  const btnSelect = makeButton('lg', { tool: 'select' }, '選取工具');
  const split = makeEl('div', ['split']);
  const btnEdit = makeButton('lg', { tool: 'edittext' }, '編輯文字');
  const arrow = makeEl('button', ['split-arrow']);
  split.appendChild(btnEdit); split.appendChild(arrow);
  const btnFind = makeButton('sm', { act: 'searchReplace' }, '尋找');
  g1.appendChild(btnSelect); g1.appendChild(split); g1.appendChild(btnFind);
  const g2 = mkGroup(home);
  const btnSelect2 = makeButton('lg', { tool: 'select' }, '選取工具二');
  g2.appendChild(btnSelect2);
  const g3 = mkGroup(comment);
  const btnSelectC = makeButton('lg', { tool: 'select' }, '選取工具');
  const btnHl = makeButton('sm', { tool: 'highlight' }, '螢光標示');
  g3.appendChild(btnSelectC); g3.appendChild(btnHl);
  const allBtns = [btnSelect, btnEdit, btnFind, btnSelect2, btnSelectC, btnHl];

  const saved = [], statuses = [], docHandlers = {};
  let menuEl = null;
  const document = {
    body, activeElement: null,
    addEventListener(t, fn) { (docHandlers[t] = docHandlers[t] || []).push(fn); },
    createElement(tag) {
      const el = tag === 'div' ? makeMenuEl() : makeEl(tag);
      if (tag === 'div') menuEl = el;
      return el;
    },
    querySelector(sel) {
      if (sel === '#ribbon') return ribbon;
      if (sel === '.panel.active') return home;
      const m = sel.match(/\[data-rb-key="([^"]+)"\]/);
      if (m) return allBtns.find(b => b.dataset.rbKey === m[1]) || null;
      return null;
    },
    querySelectorAll(sel) {
      if (sel.includes('.rb-lg')) return allBtns.slice();
      if (sel === '.panel') return [home, comment];
      return [];
    }
  };
  const window = {
    innerWidth: 1280, innerHeight: 900,
    addEventListener() {},
    AppBridge: {
      store: { prefs: prefs || {} },
      status: m => statuses.push(m),
      actions: {}
    },
    api: {
      storeSet: o => {
        saved.push(JSON.parse(JSON.stringify(o)));
        return Promise.resolve();
      }
    }
  };
  const sandbox = {
    window, document, console,
    localStorage: { setItem() {}, getItem: () => null },
    setInterval: () => 1, clearInterval() {}, setTimeout, clearTimeout
  };
  vm.runInNewContext(v12src, sandbox);
  return {
    RD: window.RibbonDisplay, window, document, body, saved, statuses,
    docHandlers, panels, groups: { g1, g2, g3 }, qaBtn, arrow, home,
    btns: { btnSelect, btnEdit, btnFind, btnSelect2, btnSelectC, btnHl },
    allBtns,
    get menu() { return menuEl; },
    fireDoc(t, ev) {
      (docHandlers[t] || []).forEach(fn => fn(ev));
    }
  };
}
const ctxEvent = target => ({
  target, clientX: 100, clientY: 100, prevented: false,
  preventDefault() { this.prevented = true; }
});

(async () => {
  /* ---------- 靜態 HTML：鍵唯一 ---------- */
  const keys = [];
  for (const part of indexHtml.split('data-panel="').slice(1)) {
    const panel = part.split('"')[0];
    const seen = {};
    for (const m of part.matchAll(
      /<button class="[^"]*\brb-(?:lg|sm)\b[^"]*"([^>]*)>/g)) {
      const a = n => (m[1].match(new RegExp(n + '="([^"]*)"')) || [])[1];
      const kind = a('data-tool') ? 'tool' : a('data-act') ? 'act'
        : a('data-pane') ? 'pane' : a('id') ? 'id' : null;
      const val = a('data-tool') || a('data-act') || a('data-pane') || a('id');
      const base = panel + ':' + kind + ':' + val;
      seen[base] = (seen[base] || 0) + 1;
      keys.push(base + '#' + seen[base]);
      if (!kind) keys.push('NO-IDENT:' + panel);
    }
  }
  check('index.html 功能區按鈕 >=230 顆且鍵全唯一、都有識別',
    keys.length >= 230 && new Set(keys).size === keys.length &&
    !keys.some(k => k.startsWith('NO-IDENT')),
    keys.length + ' 顆');

  /* ---------- 鍵產生：跨分頁各調各的、同面板同名序號 ---------- */
  let env = makeEnv({});
  let RD = env.RD;
  check('鍵=面板:識別:序號',
    env.btns.btnSelect.dataset.rbKey === 'home:tool:select#1' &&
    env.btns.btnFind.dataset.rbKey === 'home:act:searchReplace#1',
    env.btns.btnSelect.dataset.rbKey);
  check('同功能跨分頁鍵不同（各調各的）',
    env.btns.btnSelectC.dataset.rbKey === 'comment:tool:select#1');
  check('同面板同名靠序號分開',
    env.btns.btnSelect2.dataset.rbKey === 'home:tool:select#2');
  check('掃描鍵全唯一',
    new Set(env.allBtns.map(b => b.dataset.rbKey)).size === env.allBtns.length);

  /* ---------- 全域預設放大一級 ---------- */
  let g = RD.globalButtonSize('lg');
  check('中（預設）大按鈕 36/12.5px', g.icon === 36 && g.label === 12.5,
    JSON.stringify(g));
  g = RD.globalButtonSize('sm');
  check('中（預設）小按鈕 18/13.5px', g.icon === 18 && g.label === 13.5,
    JSON.stringify(g));
  RD.apply({ ribbonIconSize: 'large' });
  g = RD.globalButtonSize('lg');
  check('大全域大按鈕 48/14px', Math.abs(g.icon - 48) < 0.1 && g.label === 14,
    JSON.stringify(g));
  g = RD.globalButtonSize('sm');
  check('大全域小按鈕 24/15px', Math.abs(g.icon - 24) < 0.1 && g.label === 15,
    JSON.stringify(g));
  RD.apply({ ribbonIconSize: 'medium' });

  /* ---------- 逐顆設定/保存/跟隨全域 ---------- */
  RD.setButtonSize('home:tool:select#1', 'lg', 48, 14,
    { persist: true, announce: true, name: '選取工具' });
  check('逐顆設定套用 CSS var + class + 標記',
    env.btns.btnSelect.style['--rb-btn-icon'] === '48px' &&
    env.btns.btnSelect.style['--rb-btn-label'] === '14px' &&
    env.btns.btnSelect._classes.has('rb-custom-size') &&
    env.btns.btnSelect.dataset.rbCustom === '1');
  check('逐顆設定持久化到 prefs.ribbonButtonSizes',
    env.saved[env.saved.length - 1].prefs.ribbonButtonSizes
      ['home:tool:select#1'].icon === 48);
  check('同功能另一分頁不受影響',
    !env.btns.btnSelectC._classes.has('rb-custom-size') &&
    !RD.buttonSizes()['comment:tool:select#1']);
  RD.apply({ ribbonIconSize: 'small' });
  check('調過的按鈕不受全域切換影響（仍 48px）',
    RD.effectiveBtnSize('home:tool:select#1', 'lg').icon === 48 &&
    env.btns.btnSelect.style['--rb-btn-icon'] === '48px');
  check('沒調過的跟隨全域（小=28.8px）',
    Math.abs(RD.effectiveBtnSize('home:tool:edittext#1', 'lg').icon - 28.8) < 0.1);
  RD.apply({ ribbonIconSize: 'medium' });
  RD.clearButtonSize('home:tool:select#1', { announce: true, name: '選取工具' });
  check('恢復這顆→跟隨全域（CSS var 移除）',
    !RD.buttonSizes()['home:tool:select#1'] &&
    env.btns.btnSelect.style['--rb-btn-icon'] === undefined &&
    !env.btns.btnSelect._classes.has('rb-custom-size') &&
    env.statuses.some(m => m.includes('跟隨全域')));

  /* ---------- 極端值夾限 ---------- */
  let s = RD.setButtonSize('home:tool:select#1', 'lg', 999, 999, { persist: true });
  check('大按鈕極端值夾到圖示56/文字18', s.icon === 56 && s.label === 18,
    JSON.stringify(s));
  s = RD.setButtonSize('home:act:searchReplace#1', 'sm', 999, 1, { persist: true });
  check('小按鈕極端值夾到圖示32/文字10', s.icon === 32 && s.label === 10,
    JSON.stringify(s));
  s = RD.setButtonSize('home:tool:edittext#1', 'lg', 1, 1, { persist: true });
  check('大按鈕下限圖示20/文字10', s.icon === 20 && s.label === 10);
  check('CSS 逐顆極端值不裁切（寬上限120/標籤112/小按鈕列高依內容）',
    css.includes('.rb-lg.rb-custom-size{font-size:var(--rb-btn-label)') &&
    css.includes('max-width:max(120px,calc(var(--rb-btn-icon) + 64px))') &&
    css.includes('.rb-lg.rb-custom-size .rb-label{max-width:112px}') &&
    css.includes('.rb-sm.rb-custom-size{font-size:var(--rb-btn-label);height:auto;') &&
    css.includes('min-height:calc(var(--rb-btn-icon) + 6px)'));
  check('CSS 逐顆按鈕不參與 rb-fit 藏標籤、面板高度依內容',
    css.includes('body.rb-fit-2 .panel .rb-sm.rb-custom-size .rb-label{display:inline}') &&
    css.includes('body.rb-fit-3 .panel .rb-lg.rb-custom-size .rb-label{display:-webkit-box}') &&
    css.includes('.panel{height:auto;min-height:calc(var(--rb-panel-h) + 9px)}'));
  check('CSS 不加小圓點標記（無 rb-custom 角標樣式）',
    !/rb-custom-size::(before|after)/.test(css));

  /* ---------- 保存/還原（含未知鍵、壞值） ---------- */
  const savedPrefs = JSON.parse(JSON.stringify(
    env.saved[env.saved.length - 1].prefs));
  env = makeEnv(savedPrefs);
  RD = env.RD;
  check('重開還原逐顆設定', RD.applyFromPrefs() === true &&
    env.btns.btnSelect.style['--rb-btn-icon'] === '56px' &&
    env.btns.btnFind.style['--rb-btn-icon'] === '32px');
  env = makeEnv({
    ribbonIconSize: 'medium', ribbonIconScale: 100, ribbonTextScale: 100,
    ribbonButtonSizes: {
      'home:tool:select#1': { icon: 999, label: 'x' },
      'home:tool:edittext#1': { icon: 44, label: 14 },
      'gone:tool:old#1': { icon: 40, label: 14 },
      'bad key!!': { icon: 40, label: 14 },
      'comment:tool:highlight#1': 'nope'
    }
  });
  RD = env.RD;
  RD.applyFromPrefs();
  const bs = RD.buttonSizes();
  check('還原時壞值丟棄、未知鍵保留不生效、正常值套用',
    !bs['home:tool:select#1'] && bs['home:tool:edittext#1'].icon === 44 &&
    bs['gone:tool:old#1'].icon === 40 && !bs['bad key!!'] &&
    !bs['comment:tool:highlight#1'] &&
    env.btns.btnEdit.style['--rb-btn-icon'] === '44px',
    JSON.stringify(bs));
  check('v8 mergePrefs/匯入清理逐顆設定（夾限+丟壞鍵）',
    V8.mergePrefs({ ribbonButtonSizes: {
      'home:tool:select#1': { icon: 999, label: 99 } } })
      .ribbonButtonSizes['home:tool:select#1'].icon === 56 &&
    Object.keys(V8.sanitizeImportedPrefs({ ribbonButtonSizes: {
      'bad key': { icon: 1, label: 1 },
      'home:act:x#1': { icon: 30, label: 12 } } }, {})
      .ribbonButtonSizes).join() === 'home:act:x#1');

  /* ---------- 右鍵選單分流 ---------- */
  env = makeEnv({});
  RD = env.RD;
  let ev = ctxEvent(env.btns.btnEdit);
  env.fireDoc('contextmenu', ev);
  let menu = env.menu;
  check('右鍵按鈕開逐顆選單（名稱/雙滑桿/快捷/跟隨/連動/恢復/同群組）',
    ev.prevented && menu.hidden === false &&
    menu.innerHTML.includes('這顆按鈕') && menu.innerHTML.includes('編輯文字') &&
    menu.innerHTML.includes('data-rcm-btn="icon"') &&
    menu.innerHTML.includes('data-rcm-btn-preset="xlarge"') &&
    menu.innerHTML.includes('跟隨全域設定') &&
    menu.innerHTML.includes('連動圖示與文字') &&
    menu.innerHTML.includes('恢復這顆預設') &&
    menu.innerHTML.includes('套用到同群組全部按鈕') &&
    menu.innerHTML.includes('全域設定'));
  let iconSlider = menu._inputs.find(i => i.attrs['data-rcm-btn'] === 'icon');
  let labelSlider = menu._inputs.find(i => i.attrs['data-rcm-btn'] === 'label');
  check('大按鈕滑桿範圍 圖示20–56 step2 / 文字10–18 step0.5，初始=全域36/12.5',
    iconSlider.min === '20' && iconSlider.max === '56' &&
    iconSlider.step === '2' && iconSlider.value === '36' &&
    labelSlider.min === '10' && labelSlider.max === '18' &&
    labelSlider.step === '0.5' && labelSlider.value === '12.5');
  let follow = menu._inputs.find(i => 'data-rcm-follow' in i.attrs);
  let link = menu._inputs.find(i => 'data-rcm-link' in i.attrs);
  check('跟隨全域預設勾選、連動預設關', follow.checked === true && link.checked === false);

  iconSlider.value = '48';
  iconSlider.fire('input');
  check('拖圖示滑桿即時預覽且文字不跟（分開調）',
    env.btns.btnEdit.style['--rb-btn-icon'] === '48px' &&
    RD.buttonSizes()['home:tool:edittext#1'].label === 12.5 &&
    menu.hidden === false);
  check('拖曳後跟隨全域自動取消勾選',
    menu._inputs.find(i => 'data-rcm-follow' in i.attrs).checked === false);
  await sleep(400);
  check('拖曳 debounce 後保存',
    env.saved[env.saved.length - 1].prefs.ribbonButtonSizes
      ['home:tool:edittext#1'].icon === 48);
  labelSlider.value = '16';
  labelSlider.fire('input');
  labelSlider.fire('change');
  check('文字滑桿放開保存+狀態列宣布',
    RD.buttonSizes()['home:tool:edittext#1'].label === 16 &&
    env.statuses.some(m => m.includes('編輯文字') && m.includes('48px')));
  check('已個別設定標記只在選單標題（按鈕本身無記號）',
    env.menu.innerHTML.includes('已個別設定'));

  /* 快捷鈕 */
  env.menu._buttons.find(b => b.dataset.rcmBtnPreset === 'medium').fire('click');
  check('快捷「中」一鍵 36/12.5',
    RD.buttonSizes()['home:tool:edittext#1'].icon === 36 &&
    RD.buttonSizes()['home:tool:edittext#1'].label === 12.5);
  env.menu._buttons.find(b => b.dataset.rcmBtnPreset === 'xlarge').fire('click');
  check('快捷「特大」一鍵 56/16',
    RD.buttonSizes()['home:tool:edittext#1'].icon === 56 &&
    RD.buttonSizes()['home:tool:edittext#1'].label === 16);

  /* 連動 */
  env.menu._inputs.find(i => 'data-rcm-link' in i.attrs).checked = true;
  env.menu._inputs.find(i => 'data-rcm-link' in i.attrs).fire('change');
  iconSlider = env.menu._inputs.find(i => i.attrs['data-rcm-btn'] === 'icon');
  iconSlider.value = '28'; /* 56→28 半，文字 16→8 夾到 10 */
  iconSlider.fire('input');
  check('連動開：拖圖示文字等比例跟（夾限10）',
    RD.buttonSizes()['home:tool:edittext#1'].icon === 28 &&
    RD.buttonSizes()['home:tool:edittext#1'].label === 10,
    JSON.stringify(RD.buttonSizes()['home:tool:edittext#1']));
  env.menu._inputs.find(i => 'data-rcm-link' in i.attrs).checked = false;
  env.menu._inputs.find(i => 'data-rcm-link' in i.attrs).fire('change');

  /* 套用到同群組（比例換算：大28/36 → 小 14、文字 10→11） */
  env.menu._buttons.find(b => b.dataset.rcmKind === 'btn-group').fire('click');
  check('套用到同群組全部（大/小比例換算）',
    RD.buttonSizes()['home:tool:select#1'].icon === 28 &&
    RD.buttonSizes()['home:act:searchReplace#1'].icon === 14 &&
    RD.buttonSizes()['home:act:searchReplace#1'].label === 11,
    JSON.stringify(RD.buttonSizes()));
  check('同群組外按鈕不受影響', !RD.buttonSizes()['home:tool:select#2']);

  /* 恢復這顆 */
  env.menu._buttons.find(b => b.dataset.rcmKind === 'btn-reset').fire('click');
  check('選單「恢復這顆預設」清除該顆',
    !RD.buttonSizes()['home:tool:edittext#1'] &&
    !!RD.buttonSizes()['home:tool:select#1']);

  /* 跟隨全域勾選清除 */
  ev = ctxEvent(env.btns.btnSelect);
  env.fireDoc('contextmenu', ev);
  follow = env.menu._inputs.find(i => 'data-rcm-follow' in i.attrs);
  check('已調過的按鈕跟隨全域未勾選', follow.checked === false);
  follow.checked = true;
  follow.fire('change');
  check('勾選跟隨全域清除逐顆設定', !RD.buttonSizes()['home:tool:select#1']);

  /* 分割箭頭→主按鈕；面板空白→全域；快速存取列不攔截 */
  ev = ctxEvent(env.arrow);
  env.fireDoc('contextmenu', ev);
  check('右鍵分割箭頭調整所屬主按鈕',
    env.menu.innerHTML.includes('編輯文字') &&
    env.menu.innerHTML.includes('這顆按鈕'));
  ev = ctxEvent(env.home);
  env.fireDoc('contextmenu', ev);
  check('右鍵面板空白只有全域選單',
    env.menu.hidden === false && !env.menu.innerHTML.includes('這顆按鈕') &&
    env.menu.innerHTML.includes('圖示大小'));
  RD.hideMenu();
  ev = ctxEvent(env.qaBtn);
  env.fireDoc('contextmenu', ev);
  check('快速存取列右鍵不攔截（不做逐顆）',
    !ev.prevented && env.menu.hidden === true);

  /* 小按鈕滑桿範圍 + 文字模式停用滑桿 */
  ev = ctxEvent(env.btns.btnHl);
  env.fireDoc('contextmenu', ev);
  iconSlider = env.menu._inputs.find(i => i.attrs['data-rcm-btn'] === 'icon');
  check('小按鈕圖示滑桿 12–32 step1 初始18',
    iconSlider.min === '12' && iconSlider.max === '32' &&
    iconSlider.step === '1' && iconSlider.value === '18');
  RD.apply({ ribbonLabelMode: 'iconOnly' });
  ev = ctxEvent(env.btns.btnHl);
  env.fireDoc('contextmenu', ev);
  check('僅圖示模式文字滑桿停用並註明',
    env.menu._inputs.find(i => i.attrs['data-rcm-btn'] === 'label').disabled &&
    env.menu.innerHTML.includes('僅圖示模式'));
  RD.apply({ ribbonLabelMode: 'textOnly' });
  ev = ctxEvent(env.btns.btnHl);
  env.fireDoc('contextmenu', ev);
  check('僅文字模式圖示滑桿停用並註明',
    env.menu._inputs.find(i => i.attrs['data-rcm-btn'] === 'icon').disabled &&
    env.menu.innerHTML.includes('僅文字模式'));
  RD.apply({ ribbonLabelMode: 'iconText' });

  /* Shift+F10 鍵盤開選單 */
  env.document.activeElement = env.btns.btnSelect;
  let prevented = false;
  env.fireDoc('keydown', { key: 'F10', shiftKey: true,
    preventDefault() { prevented = true; } });
  check('Shift+F10 開逐顆選單',
    prevented && env.menu.hidden === false &&
    env.menu.innerHTML.includes('選取工具'));

  /* ---------- 清除全部 / 還原預設值 ---------- */
  RD.setButtonSize('home:tool:select#1', 'lg', 48, 14, { persist: true });
  RD.setButtonSize('comment:tool:highlight#1', 'sm', 24, 15, { persist: true });
  const n = RD.clearAllButtonSizes();
  check('清除全部逐顆（回傳顆數、保存空表、樣式移除）',
    n === 3 && Object.keys(RD.buttonSizes()).length === 0 &&
    Object.keys(env.saved[env.saved.length - 1].prefs.ribbonButtonSizes)
      .length === 0 &&
    env.btns.btnSelect.style['--rb-btn-icon'] === undefined,
    'n=' + n);
  RD.setButtonSize('home:tool:select#1', 'lg', 48, 14, { persist: true });
  env.window.AppBridge.store.prefs = V8.prefDefaults();
  RD.apply(env.window.AppBridge.store.prefs);
  check('還原預設值（完整 prefs 無逐顆欄位）一併清除，不寫回舊值',
    Object.keys(RD.buttonSizes()).length === 0 &&
    env.btns.btnSelect.style['--rb-btn-icon'] === undefined &&
    Object.keys(env.window.AppBridge.store.prefs.ribbonButtonSizes).length === 0);

  /* 動態注入按鈕補標鍵 */
  const dyn = makeButton('lg', { act: 'v8ActionWizard' }, '動作編輯器');
  dyn.parent = env.groups.g3;
  env.allBtns.push(dyn);
  RD.setButtonSize('comment:act:v8ActionWizard#1', 'lg', 44, 14,
    { persist: true });
  RD.scanButtons(true);
  check('動態注入按鈕掃描補鍵並套用已存設定',
    dyn.dataset.rbKey === 'comment:act:v8ActionWizard#1' &&
    dyn.style['--rb-btn-icon'] === '44px');

  console.log('\nribbon-button-size-test: ' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
