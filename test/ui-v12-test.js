/* v12 UI 回歸測試（模擬真實輸入：滑鼠移動/按下/拖曳/放開、滾輪 tick、鍵盤）：
   2. Ribbon 全分頁按鈕文字不截斷/不重疊（大/小按鈕、群組標籤）
   3. 工具高亮唯一（選取 vs 編輯註解）、狀態列一致
   4. Ribbon 顯示設定（圖示小/中/大、圖示+文字/僅圖示/僅文字）右鍵選單+偏好設定+持久化
   5. 圖片編輯器箭頭 6 形式、粗細滑桿+數值、填滿開關/色/透明度；註解形狀對齊
   + 工作區裁切矩陣（縮放模式×窗格×視窗寬）、單頁滾輪翻頁、
     檢視模式（單頁/連續/雙頁+封面/分割左右上下+拖分割線）、
     各模式直接編輯（點哪頁改哪頁）+ 存檔重開。
   執行：xvfb-run -a npx electron --no-sandbox test/ui-v12-test.js
   環境：UI_DPR=1|1.25|1.5（預設 1.5，比照使用者 1920/150%） */
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('fs');
const path = require('path');
const L = require('@cantoo/pdf-lib');
const ROOT = path.join(__dirname, '..');
app.commandLine.appendSwitch('no-sandbox');
app.disableHardwareAcceleration();
const DPR = process.env.UI_DPR || '1.5';
app.commandLine.appendSwitch('force-device-scale-factor', DPR);

const FIXTURE = '/tmp/v12-fixture.pdf';
const PNG_1PX = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==';
async function makeFixture() {
  const doc = await L.PDFDocument.create();
  for (let p = 0; p < 6; p++) {
    const page = doc.addPage([612, 792]);
    page.drawRectangle({ x: 2, y: 2, width: 608, height: 788, borderColor: L.rgb(0, 0, 0), borderWidth: 3 });
    page.drawText('LEFT-EDGE page ' + (p + 1), { x: 12, y: 752, size: 16 });
    page.drawText('RIGHT-EDGE', { x: 492, y: 752, size: 16 });
    page.drawText('Editable line alpha ' + (p + 1), { x: 60, y: 700, size: 18 });
    page.drawText('Editable line beta ' + (p + 1), { x: 60, y: 660, size: 18 });
    page.drawText('Bottom line ' + (p + 1), { x: 60, y: 40, size: 16 });
  }
  fs.writeFileSync(FIXTURE, await doc.save());
}
let store = {};
let savedPdf = null;
ipcMain.handle('read-file-path', async (_e, p) => fs.existsSync(p)
  ? { name: path.basename(p), path: p, bytes: new Uint8Array(fs.readFileSync(p)) } : null);
ipcMain.handle('store-get', async () => store);
ipcMain.handle('store-set', async (_e, d) => { store = Object.assign({}, store, d); return store; });
ipcMain.handle('read-font', async () => new Uint8Array(fs.readFileSync(path.join(ROOT, 'assets/NotoSansTC-Regular.otf'))));
ipcMain.handle('read-icc', async () => new Uint8Array(fs.readFileSync(path.join(ROOT, 'assets/sRGB.icc'))));
ipcMain.handle('clipboard-write-text', async () => true);
ipcMain.handle('clipboard-write-image', async () => true);
ipcMain.handle('clipboard-read', async () => ({ hasImage: false, imageDataUrl: null, text: '' }));
ipcMain.handle('pending-open', async () => null);
ipcMain.handle('app-version', async () => '12-test');
ipcMain.handle('save-file', async (_e, b, n) => '/tmp/' + n);
ipcMain.handle('save-pdf', async (_e, b, n) => {
  savedPdf = Buffer.from(b);
  fs.writeFileSync('/tmp/v12-saved.pdf', savedPdf);
  return '/tmp/' + n;
});
ipcMain.handle('open-image', async () => ({ name: 'px.png', path: '/tmp/px.png', dataUrl: PNG_1PX }));
ipcMain.handle('email-document', async () => '/tmp/x.pdf');
ipcMain.handle('rust-engine', async () => null);
ipcMain.handle('llm-chat', async () => ({ text: 'mock', backend: 'mock' }));
ipcMain.handle('llm-test', async () => ({ ok: true }));
for (const ch of ['open-pdf', 'open-files', 'open-external', 'encrypt-pdf', 'sign-pdf',
  'office-to-pdf', 'scanner-list', 'scanner-scan', 'verify-signatures', 'tsa-request',
  'open-app-folder', 'watch-folder-start', 'watch-folder-stop', 'check-update',
  'print-pdf', 'choose-folder', 'save-to-folder', 'save-overwrite', 'ocr-start',
  'ocr-cancel', 'ocr-recognize', 'url-to-pdf', 'html-to-pdf', 'decrypt-pdf'])
  ipcMain.handle(ch, async () => null);

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok: !!ok });
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? ' — ' + detail : ''));
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

app.whenReady().then(async () => {
  await makeFixture();
  const win = new BrowserWindow({ width: 1280, height: 860, show: true,
    webPreferences: { preload: path.join(ROOT, 'src/preload.js'), contextIsolation: true, nodeIntegration: false } });
  const errors = [];
  win.webContents.on('console-message', (_e, lv, m) => { if (lv >= 3) errors.push(m); });
  const wc = win.webContents;
  const js = s => wc.executeJavaScript(s);
  async function waitFor(expr, ms) {
    const t0 = Date.now();
    while (Date.now() - t0 < (ms || 9000)) {
      try { if (await js(expr)) return true; } catch (e) { /* retry */ }
      await sleep(70);
    }
    return false;
  }
  const mouse = (type, x, y, extra) => wc.sendInputEvent(Object.assign(
    { type, x: Math.round(x), y: Math.round(y), button: 'left', clickCount: 1 }, extra || {}));
  async function clickXY(x, y, button) {
    mouse('mouseMove', x, y);
    wc.sendInputEvent({ type: 'mouseDown', x: Math.round(x), y: Math.round(y), button: button || 'left', clickCount: 1 });
    wc.sendInputEvent({ type: 'mouseUp', x: Math.round(x), y: Math.round(y), button: button || 'left', clickCount: 1 });
    await sleep(320);
  }
  async function centerOf(sel) {
    return js(`(() => { const el = document.querySelector(${JSON.stringify(sel)});
      if (!el) return null; const r = el.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2,
        left: r.left, right: r.right, top: r.top, bottom: r.bottom, w: r.width, h: r.height }; })()`);
  }
  async function clickSel(sel) {
    const pt = await centerOf(sel);
    if (!pt) return false;
    await clickXY(pt.x, pt.y);
    return true;
  }
  async function dragXY(x0, y0, x1, y1, steps) {
    mouse('mouseMove', x0, y0);
    mouse('mouseDown', x0, y0);
    const n = steps || 8;
    for (let i = 1; i <= n; i++) {
      mouse('mouseMove', x0 + (x1 - x0) * i / n, y0 + (y1 - y0) * i / n);
      await sleep(30);
    }
    mouse('mouseUp', x1, y1);
    await sleep(420);
  }
  /* web deltaY>0 為向下滾；Electron sendInputEvent deltaY 符號相反 */
  async function wheel(x, y, ticks, dir, ctrl, interval) {
    for (let i = 0; i < ticks; i++) {
      wc.sendInputEvent({ type: 'mouseMove', x: Math.round(x), y: Math.round(y) });
      wc.sendInputEvent({ type: 'mouseWheel', x: Math.round(x), y: Math.round(y),
        deltaY: -dir * 100, modifiers: ctrl ? ['control'] : [] });
      await sleep(interval == null ? 45 : interval);
    }
    await sleep(650);
  }
  async function typeText(text) {
    for (const ch of text) { wc.sendInputEvent({ type: 'char', keyCode: ch }); await sleep(25); }
  }
  async function modalFill(text) {
    await waitFor(`!document.querySelector('#modal-back').hidden`, 5000);
    if (text) {
      await js(`(() => { const t = document.querySelector('#modal-text');
        if (t) { t.focus(); t.value = ''; } })()`);
      await typeText(text);
    }
    await clickSel('#modal-ok');
    await sleep(350);
  }

  await win.loadFile(path.join(ROOT, 'src/renderer/index.html'));
  check('app 載入 (DPR=' + DPR + ')', await waitFor('!!window.AppBridge && !!window.RibbonDisplay'));
  await sleep(900);

  /* ===== 3. 工具高亮唯一 ===== */
  let toolState = await js(`(() => ({
    visibleActive: [...document.querySelectorAll('.panel.active .tool.active')]
      .map(b => b.textContent.trim() + '/' + b.dataset.tool),
    tool: window.AppBridge.tool,
    toolLabel: document.querySelector('#tool-label').textContent }))()`);
  check('啟動預設只高亮選取工具', toolState.visibleActive.length === 1 &&
    toolState.visibleActive[0].includes('選取工具'), JSON.stringify(toolState));
  await clickSel('.panel.active [data-tool="editannot"]');
  toolState = await js(`(() => ({
    visibleActive: [...document.querySelectorAll('.panel.active .tool.active')]
      .map(b => b.textContent.trim() + '/' + b.dataset.tool),
    tool: window.AppBridge.tool,
    status: document.querySelector('#status-msg').textContent,
    toolLabel: document.querySelector('#tool-label').textContent }))()`);
  check('點編輯註解工具：只亮它、狀態列一致',
    toolState.visibleActive.length === 1 && toolState.tool === 'editannot' &&
    toolState.status.includes('編輯註解') && toolState.toolLabel.includes('編輯註解'),
    JSON.stringify(toolState));
  await clickSel('.panel.active [data-tool="select"]');
  toolState = await js(`(() => ({
    n: document.querySelectorAll('.panel.active .tool.active').length,
    tool: window.AppBridge.tool }))()`);
  check('切回選取工具仍唯一高亮', toolState.n === 1 && toolState.tool === 'select',
    JSON.stringify(toolState));

  /* ===== 2. 全分頁標籤不截斷/不重疊（多視窗寬） ===== */
  const labelScan = () => js(`(() => {
    const bad = [];
    document.querySelectorAll('.panel.active .rb-label, .panel.active .glabel').forEach(l => {
      if (l.offsetParent === null) return;
      if (l.scrollWidth > l.clientWidth + 1 || l.scrollHeight > l.clientHeight + 1)
        bad.push(l.textContent.trim() + ' ' + l.scrollWidth + 'x' + l.scrollHeight +
          '>' + l.clientWidth + 'x' + l.clientHeight);
      const btn = l.closest('button');
      if (btn) {
        const lr = l.getBoundingClientRect(), br = btn.getBoundingClientRect();
        if (lr.left < br.left - 1 || lr.right > br.right + 1 ||
            lr.top < br.top - 1 || lr.bottom > br.bottom + 1)
          bad.push(l.textContent.trim() + ' 超出按鈕');
      }
    });
    const btns = [...document.querySelectorAll('.panel.active .rb-lg, .panel.active .rb-sm')]
      .filter(b => b.offsetParent !== null);
    for (let i = 0; i < btns.length; i++) for (let j = i + 1; j < btns.length; j++) {
      const a = btns[i].getBoundingClientRect(), b = btns[j].getBoundingClientRect();
      const ox = Math.min(a.right, b.right) - Math.max(a.left, b.left);
      const oy = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
      if (ox > 1 && oy > 1)
        bad.push('重疊:' + btns[i].textContent.trim() + '/' + btns[j].textContent.trim());
    }
    return bad;
  })()`);
  const tabs = await js(`[...document.querySelectorAll('.tab[data-tab]')]
    .filter(t => !t.hidden && t.dataset.tab !== 'file' && !t.classList.contains('ctx'))
    .map(t => t.dataset.tab)`);
  for (const W of [1920, 1366, 1280]) {
    win.setSize(W, 860);
    await sleep(350);
    let allBad = [];
    for (const tab of tabs) {
      await js(`document.querySelector('.tab[data-tab="${tab}"]').click()`);
      await sleep(140);
      const bad = await labelScan();
      if (bad.length) allBad.push(tab + ': ' + bad.slice(0, 3).join('、'));
    }
    check('全分頁標籤不截斷/不重疊 W=' + W + ' DPR=' + DPR, allBad.length === 0,
      allBad.slice(0, 4).join(' | ') || (tabs.length + ' 分頁全過'));
  }
  win.setSize(1280, 860);
  await js(`document.querySelector('.tab[data-tab="home"]').click()`);
  await sleep(300);

  /* ===== 4. Ribbon 顯示設定：右鍵選單 ===== */
  let pt = await centerOf('.panel.active');
  await clickXY(pt.x, pt.y, 'right');
  let menuOk = await js(`!document.querySelector('#ribbon-ctx-menu').hidden`);
  check('Ribbon 右鍵選單開啟', menuOk);
  await clickSel('#ribbon-ctx-menu [data-rcm-kind="icon"][data-rcm-value="large"]');
  let disp = await js(`(() => ({ d: window.RibbonDisplay.get(),
    icon: document.querySelector('.panel.active .rb-lg .ic').getBoundingClientRect().width }))()`);
  check('右鍵選單圖示大立即生效', disp.d.ribbonIconSize === 'large' && disp.icon >= 38,
    JSON.stringify(disp));
  pt = await centerOf('.panel.active');
  await clickXY(pt.x, pt.y, 'right');
  await clickSel('#ribbon-ctx-menu [data-rcm-kind="label"][data-rcm-value="iconOnly"]');
  disp = await js(`(() => ({ d: window.RibbonDisplay.get(),
    labelDisplay: getComputedStyle(document.querySelector('.panel.active .rb-lg .rb-label')).display }))()`);
  check('僅圖示模式', disp.d.ribbonLabelMode === 'iconOnly' && disp.labelDisplay === 'none',
    JSON.stringify(disp));
  let badIconOnly = [];
  for (const tab of tabs) {
    await js(`document.querySelector('.tab[data-tab="${tab}"]').click()`);
    await sleep(100);
    badIconOnly = badIconOnly.concat(await labelScan());
  }
  check('大圖示+僅圖示全分頁不重疊', badIconOnly.length === 0, badIconOnly.slice(0, 3).join(' | '));
  await js(`window.RibbonDisplay.apply({ribbonIconSize:'small',ribbonLabelMode:'textOnly'},{persist:true})`);
  await sleep(140);
  disp = await js(`(() => ({ d: window.RibbonDisplay.get(),
    iconDisplay: getComputedStyle(document.querySelector('.panel.active .rb-lg .ic')).display,
    labelDisplay: getComputedStyle(document.querySelector('.panel.active .rb-lg .rb-label')).display }))()`);
  check('小圖示+僅文字模式', disp.iconDisplay === 'none' && disp.labelDisplay !== 'none',
    JSON.stringify(disp));
  check('顯示設定已持久化到 store',
    store.prefs && store.prefs.ribbonIconSize === 'small' &&
    store.prefs.ribbonLabelMode === 'textOnly', JSON.stringify(store.prefs || {}));
  /* 偏好設定對話框改回中/圖示+文字 */
  await js(`window.AppBridge.actions.prefs(); true`);
  await waitFor(`!!document.querySelector('#pref-ribbonIconSize')`, 5000);
  await js(`(() => {
    document.querySelector('.v8-pref-cat[data-cat="toolbar"]').click();
    document.querySelector('#pref-ribbonIconSize').value = 'medium';
    document.querySelector('#pref-ribbonLabelMode').value = 'iconText';
  })()`);
  await clickSel('#modal-ok');
  await sleep(400);
  disp = await js(`window.RibbonDisplay.get()`);
  check('偏好設定改顯示立即生效', disp.ribbonIconSize === 'medium' &&
    disp.ribbonLabelMode === 'iconText', JSON.stringify(disp));
  /* 重載後還原持久化設定 */
  await js(`window.RibbonDisplay.apply({ribbonIconSize:'large',ribbonLabelMode:'iconOnly'},{persist:true})`);
  await sleep(140);
  await win.loadFile(path.join(ROOT, 'src/renderer/index.html'));
  await waitFor('!!window.AppBridge && !!window.RibbonDisplay');
  await sleep(1400);
  disp = await js(`window.RibbonDisplay.get()`);
  check('重載後還原顯示設定', disp.ribbonIconSize === 'large' &&
    disp.ribbonLabelMode === 'iconOnly', JSON.stringify(disp));
  await js(`window.RibbonDisplay.apply({ribbonIconSize:'medium',ribbonLabelMode:'iconText'},{persist:true})`);
  await sleep(140);

  /* ===== 4b. #148 逐顆大小：右鍵單顆按鈕 ===== */
  win.setSize(1920, 900);
  await sleep(350);
  await js(`document.querySelector('.tab[data-tab="home"]').click()`);
  await sleep(200);
  pt = await centerOf('.panel.active .rb-lg[data-tool="edittext"]');
  await clickXY(pt.x, pt.y, 'right');
  let btnMenu = await js(`(() => { const m = document.querySelector('#ribbon-ctx-menu');
    return { hidden: m.hidden, text: m.textContent,
      iconMin: document.querySelector('[data-rcm-btn="icon"]').min,
      iconMax: document.querySelector('[data-rcm-btn="icon"]').max,
      follow: document.querySelector('[data-rcm-follow]').checked }; })()`);
  check('#148 右鍵單顆開逐顆選單（名稱/滑桿20–56/跟隨全域勾選）',
    !btnMenu.hidden &&
    (btnMenu.text.includes('這顆按鈕') || btnMenu.text.includes('This button')) &&
    (btnMenu.text.includes('編輯文字') || btnMenu.text.includes('Edit Text')) &&
    btnMenu.iconMin === '20' &&
    btnMenu.iconMax === '56' && btnMenu.follow === true,
    JSON.stringify(btnMenu).slice(0, 200));
  await clickSel('#ribbon-ctx-menu [data-rcm-btn-preset="large"]');
  disp = await js(`(() => {
    const b = document.querySelector('.panel.active .rb-lg[data-tool="edittext"]');
    const other = document.querySelector('.panel.active .rb-lg[data-tool="select"]');
    return { icon: b.querySelector('.ic').getBoundingClientRect().width,
      otherIcon: other.querySelector('.ic').getBoundingClientRect().width,
      sizes: window.RibbonDisplay.buttonSizes() }; })()`);
  check('#148 快捷大只放大這顆（48px、鄰居維持中36px）',
    Math.abs(disp.icon - 48) < 1.5 && Math.abs(disp.otherIcon - 36) < 1.5,
    JSON.stringify(disp));
  check('#148 逐顆設定持久化到 store',
    store.prefs && store.prefs.ribbonButtonSizes &&
    store.prefs.ribbonButtonSizes['home:tool:edittext#1'].icon === 48,
    JSON.stringify(store.prefs && store.prefs.ribbonButtonSizes));
  /* 極端值 56/18 不裁切標籤 */
  await js(`window.RibbonDisplay.setButtonSize('home:tool:edittext#1','lg',56,18,{persist:true})`);
  await sleep(250);
  const badExtreme = await labelScan();
  check('#148 極端值圖示56/文字18 標籤不截斷不重疊',
    badExtreme.length === 0, badExtreme.slice(0, 3).join(' | '));
  pt = await centerOf('.panel.active .rb-lg[data-tool="edittext"]');
  await clickXY(pt.x, pt.y, 'right');
  await clickSel('#ribbon-ctx-menu [data-rcm-kind="btn-reset"]');
  disp = await js(`(() => {
    const b = document.querySelector('.panel.active .rb-lg[data-tool="edittext"]');
    return { icon: b.querySelector('.ic').getBoundingClientRect().width,
      sizes: window.RibbonDisplay.buttonSizes() }; })()`);
  check('#148 恢復這顆預設回跟隨全域（36px）',
    Math.abs(disp.icon - 36) < 1.5 &&
    !disp.sizes['home:tool:edittext#1'], JSON.stringify(disp));
  await js(`window.RibbonDisplay.hideMenu()`);
  win.setSize(1280, 860);
  await sleep(300);

  /* ===== 開文件 + 工作區裁切矩陣 ===== */
  await js(`(async () => { const f = await window.api.readFilePath(${JSON.stringify(FIXTURE)});
    await window.AppBridge.openDocument(f.name, f.bytes, f.path, false); })()`);
  check('文件開啟', await waitFor('window.AppBridge.pages.length === 6'));
  await sleep(800);
  const measure = () => js(`(() => {
    const w = document.querySelector('#viewer-wrap'), h = document.querySelector('#page-holder');
    const wr = w.getBoundingClientRect(), hr = h.getBoundingClientRect();
    return { innerW: innerWidth, scale: window.AppBridge.scale,
      wrapL: wr.left, wrapR: wr.right, wrapCW: w.clientWidth, wrapSW: w.scrollWidth,
      sl: w.scrollLeft, holdL: hr.left, holdR: hr.right, holdW: hr.width,
      holdT: hr.top, holdB: hr.bottom, wrapT: wr.top, wrapB: wr.bottom };
  })()`);
  const reachable = async (label, fit) => {
    await js(`document.querySelector('#viewer-wrap').scrollLeft = 0`);
    await sleep(70);
    let m = await measure();
    const leftOk = m.holdL >= m.wrapL - 1;
    const wrapOk = m.wrapR <= m.innerW + 1 && m.wrapL >= 0;
    let rightOk = m.holdR <= m.wrapR + 1;
    if (!rightOk) {
      await js(`document.querySelector('#viewer-wrap').scrollLeft = 1e9`);
      await sleep(110);
      m = await measure();
      rightOk = m.holdR <= m.wrapR + 1 && m.wrapSW > m.wrapCW;
      await js(`document.querySelector('#viewer-wrap').scrollLeft = 0`);
    }
    const ok = leftOk && rightOk && wrapOk && (!fit || (m.holdW <= m.wrapCW + 1));
    if (!ok) console.log('  [裁切] ' + label + ' ' + JSON.stringify(m));
    return ok;
  };
  for (const W of [1920, 1366, 1280]) {
    win.setSize(W, 860);
    await sleep(400);
    for (const pane of ['thumbs', 'search', 'closed']) {
      if (pane === 'closed') await clickSel('#pane-close');
      else await clickSel('#side-tabs button[data-side="' + pane + '"]');
      await sleep(350);
      const modes = [
        ['fitW', `window.AppBridge.actions.fitW()`, true],
        ['fitP', `window.AppBridge.actions.fitP()`, true],
        ['actual', `window.AppBridge.setScale(1)`, false],
        ['custom200', `window.AppBridge.setScale(2)`, false]
      ];
      for (const [name, expr, fit] of modes) {
        await js(expr);
        await sleep(420);
        check('裁切矩陣 W=' + W + ' pane=' + pane + ' ' + name,
          await reachable(W + '/' + pane + '/' + name, fit));
      }
    }
  }
  win.setSize(1280, 860);
  await clickSel('#side-tabs button[data-side="thumbs"]');
  await sleep(400);

  /* Ctrl+滾輪往返不裁切 */
  await js(`window.AppBridge.actions.fitW()`);
  await sleep(500);
  pt = await centerOf('#viewer-wrap');
  const scale0 = await js('window.AppBridge.scale');
  await wheel(pt.x, pt.y, 8, -1, true); // 放大
  const scaleIn = await js('window.AppBridge.scale');
  check('Ctrl+滾輪放大', scaleIn > scale0 * 1.5, scale0.toFixed(2) + '->' + scaleIn.toFixed(2));
  check('放大後右緣可捲到達', await reachable('ctrl-zoom-in', false));
  await wheel(pt.x, pt.y, 8, 1, true); // 縮回
  await sleep(400);
  check('Ctrl+滾輪縮回不裁切', await reachable('ctrl-zoom-out', false));

  /* ===== 單頁滾輪翻頁 ===== */
  await js(`window.AppBridge.goPage(0)`);
  await sleep(500);
  await js(`window.AppBridge.actions.fitP()`);
  await sleep(600);
  pt = await centerOf('#overlay');
  await wheel(pt.x, pt.y, 5, 1, false);
  let cur = await js('window.AppBridge.current');
  check('單頁滾輪下翻一頁（連續 tick 不跳多頁）', cur === 1, 'current=' + cur);
  await sleep(500);
  pt = await centerOf('#overlay');
  await wheel(pt.x, pt.y, 20, 1, false, 5);
  cur = await js('window.AppBridge.current');
  check('快速連滾 20 tick 只翻一頁', cur === 2, 'current=' + cur);
  await sleep(500);
  pt = await centerOf('#overlay');
  await wheel(pt.x, pt.y, 5, -1, false);
  cur = await js('window.AppBridge.current');
  const pageInput = await js(`document.querySelector('#page-input').value`);
  check('滾輪上翻回上一頁、頁碼同步', cur === 1 && pageInput === '2',
    'current=' + cur + ' input=' + pageInput);
  const scaleBefore = await js('window.AppBridge.scale');
  pt = await centerOf('#overlay');
  await wheel(pt.x, pt.y, 3, -1, true);
  cur = await js('window.AppBridge.current');
  const scaleAfter = await js('window.AppBridge.scale');
  check('Ctrl+滾輪縮放不翻頁', cur === 1 && scaleAfter > scaleBefore,
    'current=' + cur + ' scale ' + scaleBefore.toFixed(2) + '->' + scaleAfter.toFixed(2));

  /* ===== 檢視模式：雙頁 ===== */
  await js(`window.AppBridge.goPage(0)`);
  await sleep(500);
  await js(`document.querySelector('.tab[data-tab="view"]').click()`);
  await sleep(140);
  await clickSel('#btn-twopage');
  await sleep(700);
  let vm = await js(`(() => { const h2 = document.querySelector('#page-holder2');
    const w = document.querySelector('#viewer-wrap').getBoundingClientRect();
    const r1 = document.querySelector('#page-holder').getBoundingClientRect();
    const r2 = h2.getBoundingClientRect();
    return { mode: window.AppBridge.viewMode, second: window.AppBridge.secondPageIndex(),
      h2hidden: h2.hidden, r1L: r1.left, r1R: r1.right, r2L: r2.left, r2R: r2.right,
      wrapL: w.left, wrapR: w.right }; })()`);
  check('雙頁檢視真的兩頁並排完整可見', vm.mode === 'two' && vm.second === 1 &&
    !vm.h2hidden && vm.r1L >= vm.wrapL - 1 && vm.r2R <= vm.wrapR + 1 &&
    vm.r2L >= vm.r1R - 1, JSON.stringify(vm));
  /* 雙頁編輯右頁 */
  await js(`document.querySelector('.tab[data-tab="comment"]').click()`);
  await sleep(140);
  await js(`window.AppBridge.setTool('rect')`);
  let ov2 = await centerOf('#overlay2');
  await dragXY(ov2.left + 40, ov2.top + 60, ov2.left + 140, ov2.top + 130);
  let anns = await js(`window.AppBridge.pages.map(p => p.anns.map(a => a.type))`);
  cur = await js('window.AppBridge.current');
  check('雙頁右頁拖矩形改在右頁、主頁不變',
    anns[1].includes('rect') && cur === 0, JSON.stringify(anns) + ' cur=' + cur);
  /* 雙頁滾輪跨頁 */
  await js(`window.AppBridge.actions.fitP()`);
  await sleep(600);
  pt = await centerOf('#viewer-wrap');
  await wheel(pt.x, pt.y, 5, 1, false);
  cur = await js('window.AppBridge.current');
  check('雙頁滾輪跨兩頁', cur === 2, 'current=' + cur);
  /* 封面單獨 */
  await js(`window.AppBridge.goPage(0)`);
  await sleep(500);
  await js(`document.querySelector('.tab[data-tab="view"]').click()`);
  await sleep(200);
  await clickSel('#btn-cover-alone');
  await sleep(600);
  vm = await js(`(() => ({ cover: window.AppBridge.coverAlone,
    second: window.AppBridge.secondPageIndex(),
    h2hidden: document.querySelector('#page-holder2').hidden }))()`);
  check('封面單獨：第 1 頁單獨顯示', vm.cover && vm.second === -1 && vm.h2hidden,
    JSON.stringify(vm));
  await js(`window.AppBridge.goPage(1)`);
  await sleep(600);
  vm = await js(`(() => ({ second: window.AppBridge.secondPageIndex(),
    h2hidden: document.querySelector('#page-holder2').hidden }))()`);
  check('封面單獨後 2、3 頁並排', vm.second === 2 && !vm.h2hidden, JSON.stringify(vm));
  await clickSel('#btn-cover-alone'); // 關閉
  await clickSel('#btn-singlepage'); // 回單頁（四模式分開按鈕）
  await sleep(600);
  check('回單頁', await js(`window.AppBridge.viewMode`) === 'single');

  /* ===== 分割檢視 ===== */
  await js(`window.AppBridge.goPage(0)`);
  await sleep(500);
  await clickSel('#btn-split');
  await sleep(800);
  vm = await js(`(() => { const pane = document.querySelector('#split-pane');
    const h2 = document.querySelector('#page-holder2');
    return { mode: window.AppBridge.viewMode, splitPage: window.AppBridge.splitPage,
      paneHidden: pane.hidden, h2InSplit: !!document.querySelector('#split-scroll #page-holder2'),
      orient: window.AppBridge.splitOrient }; })()`);
  check('分割檢視開啟（左右、分割區獨立）', vm.mode === 'split' && vm.splitPage === 1 &&
    !vm.paneHidden && vm.h2InSplit, JSON.stringify(vm));
  /* 分割區編輯 */
  await js(`window.AppBridge.setTool('ellipse')`);
  ov2 = await centerOf('#overlay2');
  await dragXY(ov2.left + 50, ov2.top + 70, ov2.left + 150, ov2.top + 140);
  anns = await js(`window.AppBridge.pages.map(p => p.anns.map(a => a.type))`);
  check('分割區拖橢圓改在分割頁', anns[1].includes('ellipse'), JSON.stringify(anns));
  /* 分割線拖曳 */
  const ratioBefore = await js(`document.querySelector('#viewer').getBoundingClientRect().width /
    document.querySelector('#viewer-wrap').getBoundingClientRect().width`);
  const div = await centerOf('#split-divider');
  await dragXY(div.x, div.y, div.x + 140, div.y, 10);
  const ratioAfter = await js(`document.querySelector('#viewer').getBoundingClientRect().width /
    document.querySelector('#viewer-wrap').getBoundingClientRect().width`);
  check('分割線可拖曳調整比例', ratioAfter > ratioBefore + 0.05,
    ratioBefore.toFixed(2) + '->' + ratioAfter.toFixed(2));
  /* 分割方向上下 */
  await clickSel('#split-orient-btn');
  await sleep(700);
  vm = await js(`(() => ({ orient: window.AppBridge.splitOrient,
    col: document.querySelector('#viewer-wrap').classList.contains('split-col') }))()`);
  check('分割切換上下', vm.orient === 'col' && vm.col, JSON.stringify(vm));
  await clickSel('#split-orient-btn');
  await sleep(700);
  /* 分割區滾輪翻分割頁、不動主區 */
  await js(`window.AppBridge.setTool('select')`);
  const spBefore = await js('window.AppBridge.splitPage');
  const ss = await centerOf('#split-scroll');
  await wheel(ss.x, ss.y, 12, 1, false, 20);
  vm = await js(`(() => ({ splitPage: window.AppBridge.splitPage,
    current: window.AppBridge.current }))()`);
  check('分割區滾輪只翻分割頁', vm.splitPage === spBefore + 1 && vm.current === 0,
    JSON.stringify(vm));
  await clickSel('#split-close');
  await sleep(600);
  check('結束分割回單頁', await js(`window.AppBridge.viewMode`) === 'single');

  /* ===== 連續捲動直接編輯 ===== */
  await js(`window.AppBridge.goPage(0)`);
  await sleep(500);
  await js(`document.querySelector('.tab[data-tab="view"]').click()`);
  await sleep(200);
  await clickSel('#btn-scroll');
  await sleep(1000);
  let scrollOk = await js(`!!document.querySelector('#scroll-view')`);
  check('連續捲動開啟', scrollOk);
  const scrollPageCenter = async (idx) => {
    await js(`(() => { const sv = document.querySelector('#scroll-view');
      const first = document.querySelector('.scroll-page');
      const ph = first ? first.offsetHeight + 16 : 800;
      sv.scrollTop = Math.max(0, ${idx} * ph - 40);
      sv.dispatchEvent(new Event('scroll')); })()`);
    await sleep(450);
    return js(`(() => {
    const holders = [...document.querySelectorAll('.scroll-page')];
    const h = holders.find(x => x.querySelector('.scroll-pnum').textContent.includes('第 ${idx + 1} /'));
    if (!h) return null;
    const sv = document.querySelector('#scroll-view');
    let r0 = h.querySelector('canvas.ann').getBoundingClientRect();
    sv.scrollTop += r0.top - sv.getBoundingClientRect().top - 8;
    const r = h.querySelector('canvas.ann').getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2,
      left: r.left, right: r.right, top: r.top, bottom: r.bottom, w: r.width, h: r.height };
  })()`);
  };
  await js(`window.AppBridge.setTool('rect')`);
  let sp = await scrollPageCenter(2);
  await sleep(400);
  sp = await scrollPageCenter(2);
  await dragXY(sp.left + 50, sp.top + 80, sp.left + 160, sp.top + 150);
  anns = await js(`window.AppBridge.pages.map(p => p.anns.map(a => a.type))`);
  check('連續捲動第 3 頁拖矩形改在第 3 頁', anns[2].includes('rect'),
    JSON.stringify(anns));
  /* 連續捲動文字工具 */
  await js(`window.AppBridge.setTool('text')`);
  sp = await scrollPageCenter(1);
  await sleep(400);
  sp = await scrollPageCenter(1);
  await clickXY(sp.left + 80, sp.top + 200);
  await modalFill('SCROLLTEXT');
  anns = await js(`window.AppBridge.pages.map(p => p.anns.map(a => a.type + ':' + (a.text || '')))`);
  check('連續捲動文字工具改在點的頁', anns[1].some(t => t.includes('SCROLLTEXT')),
    JSON.stringify(anns));
  /* 連續捲動表單欄位 */
  await js(`window.AppBridge.setTool('fieldText')`);
  sp = await scrollPageCenter(3);
  await sleep(400);
  sp = await scrollPageCenter(3);
  await dragXY(sp.left + 60, sp.top + 220, sp.left + 220, sp.top + 260);
  await modalFill(null);
  anns = await js(`window.AppBridge.pages.map(p => p.anns.map(a => a.type))`);
  check('連續捲動表單欄位改在點的頁', anns[3].includes('formfield'),
    JSON.stringify(anns));
  /* 連續捲動圖片放置 */
  await js(`window.AppBridge.actions.image()`);
  await sleep(600);
  sp = await scrollPageCenter(4);
  await sleep(400);
  sp = await scrollPageCenter(4);
  await clickXY(sp.left + 120, sp.top + 160);
  anns = await js(`window.AppBridge.pages.map(p => p.anns.map(a => a.type))`);
  check('連續捲動圖片放置改在點的頁', anns[4].includes('image'), JSON.stringify(anns));
  /* 連續捲動選取移動第 3 頁矩形 */
  await js(`window.AppBridge.setTool('select')`);
  const rectBefore = await js(`(() => { const a = window.AppBridge.pages[2].anns.find(x => x.type === 'rect');
    return a ? { x: a.x, y: a.y } : null; })()`);
  sp = await scrollPageCenter(2);
  await sleep(400);
  sp = await scrollPageCenter(2);
  await dragXY(sp.left + 100, sp.top + 110, sp.left + 150, sp.top + 150);
  const rectAfter = await js(`(() => { const a = window.AppBridge.pages[2].anns.find(x => x.type === 'rect');
    return a ? { x: a.x, y: a.y } : null; })()`);
  check('連續捲動選取拖曳移動註解', rectBefore && rectAfter &&
    Math.abs(rectAfter.x - rectBefore.x) > 5, JSON.stringify({ rectBefore, rectAfter }));
  /* 連續捲動滾輪捲動+頁碼同步 */
  const sv = await centerOf('#scroll-view');
  await wheel(sv.x, sv.y, 6, 1, false);
  await sleep(600);
  const scrollState = await js(`(() => ({ current: window.AppBridge.current,
    input: document.querySelector('#page-input').value,
    st: document.querySelector('#scroll-view').scrollTop }))()`);
  check('連續捲動滾輪捲動、頁碼同步', scrollState.st > 0 &&
    String(scrollState.current + 1) === scrollState.input, JSON.stringify(scrollState));
  await js(`window.AppBridge.actions.fitW()`);
  await sleep(600);
  const fitScroll = await js(`window.ScrollView ? window.ScrollView.getScale() : 0`);
  check('連續捲動符合寬度作用在捲動倍率', fitScroll > 0.5 && fitScroll < 2,
    'scrollScale=' + fitScroll);
  await clickSel('#scroll-exit');
  await sleep(700);
  check('結束連續捲動回單頁編輯', await js(`!document.querySelector('#scroll-view')`));

  /* ===== 註解形狀粗細/填滿/箭頭（單頁） ===== */
  await js(`window.AppBridge.goPage(0)`);
  await sleep(500);
  await js(`document.querySelector('.tab[data-tab="comment"]').click()`);
  await sleep(140);
  await js(`(() => {
    const set = (id, v) => { const el = document.querySelector(id);
      el.value = v; el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true })); };
    set('#opt-linewidth', '7.5');
    document.querySelector('#opt-fill-on').checked = true;
    document.querySelector('#opt-fill-on').dispatchEvent(new Event('change', { bubbles: true }));
    set('#opt-fill-color', '#00ff00');
    set('#opt-fill-opacity-num', '40');
    set('#opt-arrow-style', 'double');
  })()`);
  await sleep(140);
  const syncState = await js(`(() => ({
    range: document.querySelector('#opt-linewidth-range').value,
    fillRange: document.querySelector('#opt-fill-opacity').value,
    fillDisabled: document.querySelector('#opt-fill-color').disabled }))()`);
  check('粗細/填滿透明數值同步滑桿', syncState.range === '7.5' &&
    syncState.fillRange === '40' && !syncState.fillDisabled, JSON.stringify(syncState));
  await js(`window.AppBridge.setTool('ellipse')`);
  pt = await centerOf('#overlay');
  await dragXY(pt.left + 200, pt.top + 300, pt.left + 330, pt.top + 390);
  let shape = await js(`(() => { const a = window.AppBridge.pages[0].anns
    .filter(x => x.type === 'ellipse').pop();
    return a ? { lw: a.lineWidth, fill: a.fill, fo: a.fillOpacity } : null; })()`);
  check('註解橢圓粗細/填滿/透明寫入', shape && shape.lw === 7.5 &&
    shape.fill === '#00ff00' && Math.abs(shape.fo - 0.4) < 0.01, JSON.stringify(shape) + ' anns=' + JSON.stringify(await js(`window.AppBridge.pages.map(p=>p.anns.map(a=>a.type))`)) + ' cur=' + await js('window.AppBridge.current'));
  await js(`window.AppBridge.setTool('arrow')`);
  pt = await centerOf('#overlay');
  await dragXY(pt.left + 200, pt.top + 450, pt.left + 360, pt.top + 450);
  shape = await js(`(() => { const a = window.AppBridge.pages[0].anns
    .filter(x => x.type === 'arrow').pop();
    return a ? { style: a.arrowStyle, lw: a.lineWidth } : null; })()`);
  check('註解箭頭形式寫入', shape && shape.style === 'double' && shape.lw === 7.5,
    JSON.stringify(shape));

  /* ===== 圖片編輯器 ===== */
  /* 用大圖開啟（canvas 產生 400x300 白圖） */
  await js(`(() => { const c = document.createElement('canvas');
    c.width = 400; c.height = 300; const x = c.getContext('2d');
    x.fillStyle = '#ffffff'; x.fillRect(0, 0, 400, 300);
    window.__ieResult = null;
    window.ImageEditor.openNew(c.toDataURL('image/png'),
      (url) => { window.__ieResult = url; }); })()`);
  await waitFor(`!document.querySelector('#ie-root').hidden`);
  await sleep(600);
  const ieControls = await js(`(() => ({
    styles: [...document.querySelectorAll('#ie-arrow-style option')].map(o => o.value),
    hasNum: !!document.querySelector('#ie-brush-size-num'),
    hasFill: !!document.querySelector('#ie-fill-on') &&
      !!document.querySelector('#ie-fill-color') &&
      !!document.querySelector('#ie-fill-opacity-num') }))()`);
  check('圖片編輯器箭頭形式>=5+粗細數值+填滿控制',
    ieControls.styles.length >= 5 && ieControls.hasNum && ieControls.hasFill,
    JSON.stringify(ieControls));
  const ieCanvas = () => centerOf('#ie-canvas');
  const ieSet = (tool, style, size, fill, color) => js(`(() => {
    document.querySelector('.ie-tool[data-tool="${tool}"]').click();
    const set = (id, v) => { const el = document.querySelector(id);
      el.value = v; el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true })); };
    if (${JSON.stringify(style)}) set('#ie-arrow-style', ${JSON.stringify(style)});
    set('#ie-color', ${JSON.stringify(color || '#ff0000')});
    set('#ie-brush-size-num', ${JSON.stringify(String(size))});
    const f = document.querySelector('#ie-fill-on');
    f.checked = ${fill ? 'true' : 'false'};
    f.dispatchEvent(new Event('change', { bubbles: true }));
    set('#ie-fill-color', '#0000ff');
    set('#ie-fill-opacity-num', '50');
  })()`);
  const iePixel = (fx, fy) => js(`(() => { const c = document.querySelector('#ie-canvas');
    const d = c.getContext('2d').getImageData(
      Math.floor(c.width * ${fx}), Math.floor(c.height * ${fy}), 1, 1).data;
    return [d[0], d[1], d[2], d[3]]; })()`);
  /* 實心箭頭 + 粗細數值同步 */
  await ieSet('arrow', 'solid', 10, false);
  let sync = await js(`document.querySelector('#ie-brush-size').value`);
  check('圖片粗細數值同步滑桿', sync === '10', 'slider=' + sync);
  let ic = await ieCanvas();
  await dragXY(ic.left + ic.w * 0.15, ic.top + ic.h * 0.5,
    ic.left + ic.w * 0.85, ic.top + ic.h * 0.5);
  let px = await iePixel(0.5, 0.5);
  check('實心箭頭畫上（紅色箭身）', px[0] > 200 && px[1] < 80, JSON.stringify(px));
  /* 填滿橢圓：中心應為藍色半透明混合 */
  await ieSet('ellipse', null, 4, true);
  ic = await ieCanvas();
  await dragXY(ic.left + ic.w * 0.3, ic.top + ic.h * 0.25,
    ic.left + ic.w * 0.7, ic.top + ic.h * 0.75);
  px = await iePixel(0.5, 0.5);
  check('填滿橢圓中心有填滿色', px[2] > 90, JSON.stringify(px));
  /* 其餘箭頭形式逐一畫（不例外、畫布有變化）。
     #29 flaky 根因：舊版五種形式同色畫在幾乎同一條對角線上（起點還用
     Math.random），最後畫的 open 箭身/箭頭幾乎被先前 thick 等同色箭頭
     蓋住，實際只新增十幾~數百像素；又以 toDataURL().length（PNG 壓縮後
     長度）判有無變化——該長度不單調，畫完可變小甚至剛好不變，於是偶發
     誤報。繪圖本身在 pointerup 同步完成（image-editor.js onPointerUp），
     不是時序問題。修法：每種形式用不同顏色+錯開的平行車道（座標固定、
     不用隨機），並以實際像素差計數判定，waitFor 輪詢到像素差達門檻
     為止（條件等待，非加長 sleep）。 */
  const ieArrowLanes = [
    ['hollow', '#ff0000', 0.08, 0.62],
    ['double', '#009900', 0.15, 0.69],
    ['curved', '#0000ff', 0.22, 0.76],
    ['thick', '#ff00ff', 0.29, 0.83],
    ['open', '#00aaaa', 0.36, 0.90]
  ];
  for (const [style, color, y0, y1] of ieArrowLanes) {
    await ieSet('arrow', style, 6, style === 'hollow', color);
    await js(`(() => { const c = document.querySelector('#ie-canvas');
      window.__ieBefore = c.getContext('2d')
        .getImageData(0, 0, c.width, c.height).data.slice();
      window.__ieDiff = () => { const d = c.getContext('2d')
          .getImageData(0, 0, c.width, c.height).data;
        const b = window.__ieBefore; let n = 0;
        for (let i = 0; i < d.length; i += 4)
          if (Math.abs(d[i] - b[i]) > 16 || Math.abs(d[i + 1] - b[i + 1]) > 16 ||
              Math.abs(d[i + 2] - b[i + 2]) > 16) n++;
        return n; }; })()`);
    ic = await ieCanvas();
    await dragXY(ic.left + ic.w * 0.1, ic.top + ic.h * y0,
      ic.left + ic.w * 0.9, ic.top + ic.h * y1);
    const drawn = await waitFor('window.__ieDiff() > 100', 3000);
    check('箭頭形式 ' + style + ' 可畫', drawn,
      'changedPixels=' + await js('window.__ieDiff()'));
  }
  await clickSel('#ie-apply');
  await sleep(500);
  check('圖片編輯器套用回傳', await js(`!!window.__ieResult`));

  /* ===== 存檔重開驗證各模式編輯 ===== */
  await js(`window.__saveP = window.AppBridge.saveAs(); true`);
  for (let i = 0; i < 20; i++) { await sleep(400);
    const modal = await js(`!document.querySelector('#modal-back').hidden`);
    if (modal) await js(`document.querySelector('#modal-ok').click()`);
    if (savedPdf) break; }
  await sleep(800);
  check('存檔產生 PDF', !!savedPdf && savedPdf.length > 1000,
    savedPdf ? savedPdf.length + ' bytes' : 'none');
  if (savedPdf) {
    const doc = await L.PDFDocument.load(savedPdf);
    check('重開頁數正確', doc.getPageCount() === 6, String(doc.getPageCount()));
    const text = savedPdf.toString('latin1');
    check('存檔含表單欄位', text.includes('/AcroForm') || text.includes('欄位') ||
      doc.getForm().getFields().length >= 1,
      'fields=' + doc.getForm().getFields().length);
    await js(`(async () => { const f = await window.api.readFilePath('/tmp/v12-saved.pdf');
      await window.AppBridge.openDocument(f.name, f.bytes, f.path, true); })()`);
    await sleep(1000);
    check('重開存檔文件可開啟', await js('window.AppBridge.pages.length') === 6);
  }

  /* ===== 健檢：切分頁/工具/錯誤處理 ===== */
  await js(`window.AppBridge.setTool('hand')`);
  await sleep(200);
  const handState = await js(`(() => ({ tool: window.AppBridge.tool,
    n: document.querySelectorAll('.panel.active .tool.active').length }))()`);
  check('工具切換 hand 唯一高亮', handState.tool === 'hand' && handState.n <= 1,
    JSON.stringify(handState));
  let corruptOk = await js(`(async () => {
    const before = window.AppBridge.pages.length;
    await window.AppBridge.openDocument('bad.pdf',
      new Uint8Array([1, 2, 3, 4, 5]), null, true);
    return { before, after: window.AppBridge.pages.length,
      status: document.querySelector('#status-msg').textContent };
  })()`);
  check('損壞檔案錯誤處理不崩潰', corruptOk.after >= 1 &&
    /失敗|損壞|不是 PDF/.test(corruptOk.status), JSON.stringify(corruptOk));
  /* 文件分頁切換與關閉 */
  const docTabs = await js(`document.querySelectorAll('.doctab').length`);
  if (docTabs >= 2) {
    await js(`document.querySelectorAll('.doctab')[0].click()`);
    await sleep(700);
    check('文件分頁可切換', await js('window.AppBridge.pages.length') === 6);
    await js(`document.querySelectorAll('.doctab')[1].querySelector('.x').click()`);
    await modalFill(null);
    await sleep(500);
    check('文件分頁可關閉', await js(`document.querySelectorAll('.doctab').length`) === docTabs - 1);
  }
  const realErrors = errors.filter(e => !/檔案損壞或不是 PDF/.test(e));
  check('console 零錯誤（損壞檔預期錯誤除外）', realErrors.length === 0, realErrors.slice(0, 3).join(' | '));

  const failed = results.filter(r => !r.ok);
  console.log('\nv12 UI 測試結果：' + (results.length - failed.length) + '/' +
    results.length + ' 通過 (DPR=' + DPR + ')' +
    (failed.length ? '，失敗：' + failed.map(f => f.name).join('、') : ''));
  app.exit(failed.length ? 1 : 0);
});
