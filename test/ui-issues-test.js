/* UI Issues 測試：#7/#8/#11/#12/#14/#15/#16 真實輸入（sendInputEvent）驗證。
   執行：xvfb-run -a npx electron --no-sandbox test/ui-issues-test.js */
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const TEST_PDF = process.env.TEST_PDF || path.join(__dirname, 'fixtures', 'sample.pdf');
app.commandLine.appendSwitch('no-sandbox');
app.disableHardwareAcceleration();
let store = {};
const saved = []; const overwritten = [];
ipcMain.handle('read-file-path', async (_e, p) => fs.existsSync(p)
  ? { name: path.basename(p), path: p, bytes: new Uint8Array(fs.readFileSync(p)) } : null);
ipcMain.handle('store-get', async () => store);
ipcMain.handle('store-set', async (_e, d) => { store = Object.assign({}, store, d); return store; });
ipcMain.handle('read-font', async () => new Uint8Array(fs.readFileSync(path.join(ROOT, 'assets/NotoSansTC-Regular.otf'))));
ipcMain.handle('clipboard-write-text', async () => true);
ipcMain.handle('clipboard-write-image', async () => true);
ipcMain.handle('pending-open', async () => null);
ipcMain.handle('app-version', async () => '12.0.0-test');
ipcMain.handle('save-file', async (_e, bytes, name) => { saved.push(name); return '/tmp/' + name; });
ipcMain.handle('save-pdf', async (_e, bytes, name) => { saved.push(name); return '/tmp/' + name; });
ipcMain.handle('save-overwrite', async (_e, p, bytes, backup) => { overwritten.push(p); return { path: p, backup: backup ? '/tmp/backup.pdf' : null }; });
ipcMain.handle('backup-file', async () => '/tmp/backup.pdf');
for (const ch of ['open-pdf','open-files','choose-folder','save-to-folder','open-external',
  'url-to-pdf','encrypt-pdf','sign-pdf','clipboard-read','office-to-pdf','scanner-list',
  'scanner-scan','verify-signatures','tsa-request','open-app-folder','watch-folder-start',
  'watch-folder-stop','read-icc','check-update','print-pdf','open-image','ocr-start',
  'ocr-cancel','ocr-recognize','rust-engine','email-document','model-search','model-files',
  'model-start','model-stop','model-status','llm-chat','watch-folder-poll']) {
  try { ipcMain.handle(ch, async () => null); } catch (e) { /* dup */ }
}
const results = [];
function check(name, ok, detail) {
  results.push({ name, ok: !!ok });
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? ' — ' + detail : ''));
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

app.whenReady().then(async () => {
  // #8 表單 fixture：含文字欄位的 PDF
  const PDFLib = require('@cantoo/pdf-lib');
  const fdoc = await PDFLib.PDFDocument.create();
  const fpage = fdoc.addPage([595, 842]);
  const tf = fdoc.getForm().createTextField('姓名');
  tf.addToPage(fpage, { x: 72, y: 700, width: 200, height: 24 });
  const formPdf = '/tmp/ui-issues-form.pdf';
  fs.writeFileSync(formPdf, await fdoc.save());

  const win = new BrowserWindow({ width: 1500, height: 950, show: true,
    webPreferences: { preload: path.join(ROOT, 'src/preload.js'),
      contextIsolation: true, nodeIntegration: false } });
  const errors = [];
  win.webContents.on('console-message', (_e, level, msg) => { if (level >= 3) errors.push(msg); });
  await win.loadFile(path.join(ROOT, 'src/renderer/index.html'));
  const wc = win.webContents;
  const ev = code => wc.executeJavaScript(code, true);
  async function waitFor(code, timeout = 15000) {
    const t0 = Date.now();
    while (Date.now() - t0 < timeout) { if (await ev(code)) return true; await sleep(120); }
    return false;
  }
  const mouse = (type, x, y, extra = {}) =>
    wc.sendInputEvent(Object.assign({ type, x: Math.round(x), y: Math.round(y), button: 'left', clickCount: 1 }, extra));
  async function clickSel(sel) {
    const c = await ev(`(() => { const el = document.querySelector(${JSON.stringify(sel)});
      if (!el) return null; el.scrollIntoView({inline:'center',block:'nearest'});
      const r = el.getBoundingClientRect(); return {x:r.left+r.width/2,y:r.top+r.height/2}; })()`);
    if (!c) throw new Error('找不到 ' + sel);
    await sleep(150);
    const c2 = await ev(`(() => { const r = document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect();
      return {x:r.left+r.width/2,y:r.top+r.height/2}; })()`);
    mouse('mouseDown', c2.x, c2.y); await sleep(70); mouse('mouseUp', c2.x, c2.y); await sleep(450);
  }
  async function dragXY(x1, y1, x2, y2) {
    mouse('mouseDown', x1, y1); await sleep(80);
    for (let i = 1; i <= 5; i++) {
      mouse('mouseMove', x1 + (x2 - x1) * i / 5, y1 + (y2 - y1) * i / 5);
      await sleep(40);
    }
    mouse('mouseUp', x2, y2); await sleep(500);
  }
  async function key(k, mods) {
    wc.sendInputEvent({ type: 'keyDown', keyCode: k, modifiers: mods || [] });
    await sleep(60);
    wc.sendInputEvent({ type: 'keyUp', keyCode: k, modifiers: mods || [] });
    await sleep(500);
  }

  try {
    check('AppBridge 載入', await waitFor('!!window.AppBridge'));
    await ev(`(async () => { const f = await window.api.readFilePath(${JSON.stringify(TEST_PDF)});
      await window.AppBridge.openDocument(f.name, f.bytes, f.path, false); })()`);
    check('開啟 sample.pdf 2 頁', await waitFor('window.AppBridge.pages.length === 2'));
    await sleep(700);

    // #15 同面板 select 只亮一顆
    const activeSelect = await ev(`document.querySelectorAll('.panel[data-panel="home"] .tool.active[data-tool="select"]').length`);
    check('#15 選取工具只亮一顆', activeSelect === 1, 'active=' + activeSelect);

    // #14 ribbon 標籤不裁切（量測 scrollHeight vs clientHeight）
    const clipped = await ev(`(() => { let bad = 0;
      document.querySelectorAll('.panel.active .rb-lg .rb-label').forEach(el => {
        if (el.scrollHeight > el.clientHeight + 2) bad++; });
      return bad; })()`);
    check('#14 ribbon 標籤無垂直裁切', clipped === 0, 'clipped=' + clipped);

    // #11 符合頁面時滾輪切頁
    await ev('window.AppBridge.fitPage()'); await sleep(400);
    const wrap = await ev(`(() => { const r = document.querySelector('#viewer-wrap').getBoundingClientRect();
      return {x:r.left+r.width/2, y:r.top+r.height/2}; })()`);
    mouse('mouseMove', wrap.x, wrap.y); await sleep(100);
    wc.sendInputEvent({ type: 'mouseWheel', x: Math.round(wrap.x), y: Math.round(wrap.y), deltaY: -240, canScroll: true });
    await sleep(700);
    const pageAfterWheel = await ev('window.AppBridge.current');
    check('#11 滾輪切頁', pageAfterWheel === 1, 'current=' + pageAfterWheel);
    await ev('window.AppBridge.goPage(0)'); await sleep(400);

    // #12 雙頁：兩頁都在可視區
    await clickSel('.tab[data-tab="view"]');
    await clickSel('.panel[data-panel="view"] [data-act="twoPage"]');
    await sleep(600);
    const two = await ev(`(() => { const w = document.querySelector('#viewer-wrap').getBoundingClientRect();
      const h1 = document.querySelector('#page-holder').getBoundingClientRect();
      const h2 = document.querySelector('#page-holder2');
      const r2 = h2.getBoundingClientRect();
      return { mode: window.AppBridge.viewMode, h2hidden: h2.hidden,
        right: r2.right, wrapRight: w.right, left: h1.left, wrapLeft: w.left }; })()`);
    check('#12 雙頁兩頁可見', two.mode === 'two' && !two.h2hidden &&
      two.right <= two.wrapRight + 2 && two.left >= two.wrapLeft - 2, JSON.stringify(two));
    // #13 右頁 overlay 存在
    check('#13 右頁註解 overlay', await ev(`!!document.querySelector('#overlay2')`));
    await clickSel('.panel[data-panel="view"] [data-act="twoPage"]'); // 回單頁
    await sleep(400);

    // #16 圖示大小/文字模式（偏好套用函式路徑）
    const ribbon = await ev(`(() => {
      window.AppBridge.store.prefs.ribbonIconSize = 'large';
      window.AppBridge.store.prefs.ribbonLabelMode = 'iconOnly';
      return true; })()`);
    await ev(`window.RibbonDisplay.apply({ribbonIconSize:'large', ribbonLabelMode:'iconOnly'});`);
    await sleep(300);
    const labelDisplay = await ev(`getComputedStyle(document.querySelector('.panel.active .rb-lg .rb-label')).display`);
    check('#16 僅圖示模式隱藏標籤', labelDisplay === 'none', labelDisplay);
    await ev(`window.RibbonDisplay.apply({ribbonIconSize:'medium', ribbonLabelMode:'iconText'});`);

    // #7 Ctrl+Shift+S 另存（save-pdf 被呼叫）、Ctrl+S 原地（確認 modal 後 write-file-path）
    const savedBefore = saved.length;
    await key('S', ['control', 'shift']);
    await sleep(800);
    check('#7 Ctrl+Shift+S 另存', saved.length > savedBefore, saved.join(','));
    await key('S', ['control']);
    const modalShown = await waitFor(`!document.querySelector('#modal-back').hidden`, 4000);
    if (modalShown) await clickSel('#modal-ok');
    await sleep(800);
    check('#7 Ctrl+S 原地覆寫', overwritten.length > 0, overwritten.join(','));

    // #8 表單原地填寫
    await ev(`(async () => { const f = await window.api.readFilePath(${JSON.stringify(formPdf)});
      await window.AppBridge.openDocument(f.name, f.bytes, f.path, true); })()`);
    await sleep(900);
    const hasInput = await ev(`!!document.querySelector('#form-layer input, #form-layer textarea')`);
    check('#8 表單原地控件', hasInput);
    if (hasInput) {
      await clickSel('#form-layer input');
      wc.insertText('王小明'); await sleep(200);
      await key('Tab'); await sleep(500);
      const vals = await ev(`JSON.stringify(window.AppBridge.formValues)`);
      check('#8 原地輸入寫入 formValues', vals.includes('王小明'), vals);
    }
    // 箭頭形式下拉即時套用（實機回報：選了沒作用）：
    // A 已選取既有箭頭改形式，不按「套用屬性」外觀/資料即更新；
    // B 改形式後新畫箭頭套用同一形式（同步工具預設）。
    await ev(`(() => { const el = document.querySelector('#opt-arrow-style');
      el.value = 'solid';
      el.dispatchEvent(new Event('change', { bubbles: true })); })()`);
    await ev(`window.AppBridge.setTool('arrow')`);
    const ovR = await ev(`(() => { const r = document.querySelector('#overlay')
      .getBoundingClientRect(); return { left: r.left, top: r.top }; })()`);
    await dragXY(ovR.left + 150, ovR.top + 200, ovR.left + 350, ovR.top + 200);
    const arrow1 = await ev(`(() => { const a = window.AppBridge.pages[window.AppBridge.current]
      .anns.filter(x => x.type === 'arrow').pop();
      return a ? a.arrowStyle : null; })()`);
    check('箭頭新畫預設實心', arrow1 === 'solid', String(arrow1));
    const redPx = () => ev(`(() => { const c = document.querySelector('#overlay');
      const img = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
      let n = 0;
      for (let i = 0; i < img.length; i += 4)
        if (img[i] > 180 && img[i + 1] < 90 && img[i + 3] > 0) n++;
      return n; })()`);
    const pxBefore = await redPx();
    await ev(`(() => { const el = document.querySelector('#prop-arrow-style');
      el.value = 'double';
      el.dispatchEvent(new Event('change', { bubbles: true })); })()`);
    await sleep(400);
    const afterA = await ev(`(() => { const a = window.AppBridge.pages[window.AppBridge.current]
      .anns.filter(x => x.type === 'arrow').pop();
      return { style: a && a.arrowStyle,
        opt: document.querySelector('#opt-arrow-style').value }; })()`);
    const pxAfter = await redPx();
    check('A 屬性面板改箭頭形式即時套用（不按套用按鈕）',
      afterA.style === 'double' && pxAfter > pxBefore,
      JSON.stringify(afterA) + ' px ' + pxBefore + '->' + pxAfter);
    await dragXY(ovR.left + 150, ovR.top + 300, ovR.left + 350, ovR.top + 300);
    const arrow2 = await ev(`(() => { const a = window.AppBridge.pages[window.AppBridge.current]
      .anns.filter(x => x.type === 'arrow').pop();
      return a ? a.arrowStyle : null; })()`);
    check('B 改形式後新畫箭頭套用雙向', arrow2 === 'double' && afterA.opt === 'double',
      String(arrow2) + ' opt=' + afterA.opt);

    // 連續捲動 Ctrl+滾輪縮放（回歸：ui-zoom-selection 同項失敗）
    await ev(`document.querySelector('#btn-scroll').click()`);
    await sleep(1000);
    const lbl0 = await ev(`document.querySelector('#scroll-zoom-label')?.textContent || ''`);
    const svPt = await ev(`(() => { const r = document.querySelector('#scroll-view').getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + 300 }; })()`);
    mouse('mouseMove', svPt.x, svPt.y); await sleep(100);
    wc.sendInputEvent({ type: 'mouseWheel', x: Math.round(svPt.x), y: Math.round(svPt.y),
      deltaY: 240, canScroll: true, modifiers: ['control'] });
    await sleep(800);
    const lbl1 = await ev(`document.querySelector('#scroll-zoom-label')?.textContent || ''`);
    check('連續捲動 Ctrl+滾輪縮放', lbl0 && lbl1 && lbl0 !== lbl1, lbl0 + ' -> ' + lbl1);
    check('無 console error', errors.length === 0, errors.slice(0, 2).join(' | '));
  } catch (e) {
    check('測試流程', false, e.message);
  }
  const passed = results.filter(r => r.ok).length;
  console.log(`ui-issues-test: ${passed}/${results.length} passed`);
  app.exit(passed === results.length ? 0 : 1);
});
