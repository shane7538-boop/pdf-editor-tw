/* 文件頁籤「+」開新空白檔/開啟舊檔＋文字編輯透明背景不與原文重疊
   （wang 2026-12-26 12:49、12:53 截圖）。
   執行：xvfb-run -a npx electron --no-sandbox test/ui-tab-plus-text-overlap-test.js */
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('fs'); const path = require('path');
const L = require('@cantoo/pdf-lib');
const ROOT = path.join(__dirname, '..');
app.commandLine.appendSwitch('no-sandbox'); app.disableHardwareAcceleration();
const FIXTURE = path.join(ROOT, '.tmp', 'tab-plus-fixture.pdf');
async function makeFixture() {
  fs.mkdirSync(path.dirname(FIXTURE), { recursive: true });
  const doc = await L.PDFDocument.create();
  const font = await doc.embedFont(L.StandardFonts.Helvetica);
  const p = doc.addPage([595, 842]);
  p.drawText('Original line for editing overlap test', { x: 60, y: 760, size: 14, font });
  fs.writeFileSync(FIXTURE, await doc.save());
}
let store = { prefs: {} };
let openPdfQueue = [];
ipcMain.handle('read-file-path', async (_e, p) => fs.existsSync(p)
  ? { name: 'fixture.pdf', path: p, bytes: new Uint8Array(fs.readFileSync(p)) } : null);
ipcMain.handle('open-pdf', async () => openPdfQueue.shift() || null);
ipcMain.handle('store-get', async () => store);
ipcMain.handle('store-set', async (_e, d) => { store = Object.assign({}, store, d); return store; });
ipcMain.handle('read-font', async () => new Uint8Array(fs.readFileSync(path.join(ROOT, 'assets/NotoSansTC-Regular.otf'))));
ipcMain.handle('read-icc', async () => new Uint8Array(fs.readFileSync(path.join(ROOT, 'assets/sRGB.icc'))));
ipcMain.handle('pending-open', async () => null);
ipcMain.handle('app-version', async () => 'test');
ipcMain.handle('rust-engine', async () => null);
for (const ch of ['open-files','open-external','encrypt-pdf','sign-pdf','clipboard-read',
  'clipboard-write-text','clipboard-write-image','office-to-pdf','scanner-list','scanner-scan',
  'verify-signatures','tsa-request','open-app-folder','watch-folder-start','watch-folder-stop',
  'check-update','print-pdf','open-image','choose-folder','save-to-folder','save-file','save-pdf',
  'save-overwrite','url-to-pdf','html-to-pdf','email-document','web-search','ocr-start',
  'ocr-cancel','ocr-recognize','llm-chat','llm-test','model-status','model-list'])
  ipcMain.handle(ch, async () => null);
const results = [];
const check = (n, ok, d) => { results.push(ok); console.log((ok ? 'PASS ' : 'FAIL ') + n + (d ? ' — ' + d : '')); };
const sleep = ms => new Promise(r => setTimeout(r, ms));
app.whenReady().then(async () => {
  await makeFixture();
  const win = new BrowserWindow({ width: 1400, height: 900, show: true,
    webPreferences: { preload: path.join(ROOT, 'src/preload.js'),
      contextIsolation: true, nodeIntegration: false } });
  const errs = [];
  win.webContents.on('console-message', (_e, lv, m) => { if (lv >= 3) errs.push(m); });
  await win.loadFile(path.join(ROOT, 'src/renderer/index.html'));
  const wc = win.webContents, ev = c => wc.executeJavaScript(c, true);
  async function waitFor(c, t = 25000) { const t0 = Date.now();
    while (Date.now() - t0 < t) { try { if (await ev(c)) return true; } catch (e) {} await sleep(150); }
    return false; }
  async function realClick(sel) {
    const pt = await ev(`(()=>{const el=document.querySelector(${JSON.stringify(sel)});
      if(!el) return null; const r=el.getBoundingClientRect();
      return {x:Math.round(r.left+r.width/2),y:Math.round(r.top+r.height/2)};})()`);
    if (!pt) return false;
    wc.sendInputEvent({ type: 'mouseDown', x: pt.x, y: pt.y, button: 'left', clickCount: 1 });
    await sleep(60);
    wc.sendInputEvent({ type: 'mouseUp', x: pt.x, y: pt.y, button: 'left', clickCount: 1 });
    await sleep(250);
    return true;
  }
  try {
    check('載入', await waitFor('!!window.AppBridge && !!window.TextEdit'));
    check('頁籤列有 + 按鈕（無文件也看得到）', await ev(
      `(()=>{const b=document.querySelector('#doctab-new');
        return !!b && b.textContent.trim()==='+' && b.offsetParent!==null;})()`));
    await ev(`(async()=>{const f=await window.api.readFilePath(${JSON.stringify(FIXTURE)});
      await window.AppBridge.openDocument(f.name,f.bytes,f.path,false);})()`);
    check('文件開啟', await waitFor('window.AppBridge.pages.length===1'));
    await sleep(600);

    /* 文字編輯重疊：編輯原文→選透明背景，編輯框仍不透明遮住原文，
       存檔的 bg 仍是 transparent */
    await ev(`window.AppBridge.inlineEditAt(0, 80, 765, {})`);
    await sleep(500);
    const ov = await ev(`(()=>{document.querySelector('.te-bg-none').click();
      const wrap=document.querySelector('.te-wrap');
      const cover=document.querySelector('.te-edit-cover');
      return {wrapBg:getComputedStyle(wrap).backgroundColor,
        cover:!!cover, coverBg:cover?getComputedStyle(cover).backgroundColor:null,
        active:document.querySelector('.te-bg-none').classList.contains('active')};})()`);
    check('透明背景編輯中不透出原文（遮蓋層+不透明編輯框）',
      ov.cover && ov.wrapBg !== 'rgba(0, 0, 0, 0)' &&
      ov.coverBg !== 'rgba(0, 0, 0, 0)' && ov.active, JSON.stringify(ov));
    await ev(`(()=>{document.querySelector('.te-editor').innerText='Edited line';
      document.querySelector('.te-done').click();})()`);
    await sleep(400);
    check('完成後遮蓋層移除、ann bg 仍透明', await ev(
      `!document.querySelector('.te-edit-cover') &&
       window.AppBridge.pages[0].anns.some(a=>a.type==='textblock'&&a.bg==='transparent')`));
    /* 再編輯既有 textblock（透明）同樣不雙影 */
    await ev(`window.AppBridge.inlineEditAnn(0,
      window.AppBridge.pages[0].anns.find(a=>a.type==='textblock'), {})`);
    await sleep(400);
    check('再編輯既有文字框有遮蓋層', await ev(
      `!!document.querySelector('.te-edit-cover') &&
       getComputedStyle(document.querySelector('.te-wrap')).backgroundColor!=='rgba(0, 0, 0, 0)'`));
    await ev(`document.querySelector('.te-done').click()`);
    await sleep(300);

    /* 頁籤 + 選單 */
    check('點 + 開選單', await realClick('#doctab-new') && await ev(
      `!document.querySelector('#doctab-new-menu').hidden &&
       document.querySelectorAll('#doctab-new-menu button').length===2`));
    const docsBefore = await ev(`window.AppBridge.docs.length`);
    await realClick('[data-doctab-new="blank"]');
    check('選新空白檔跳尺寸對話框', await waitFor(
      `!document.querySelector('#modal-back').hidden`));
    await realClick('#modal-ok');
    check('新空白檔開新頁籤、不關舊文件', await waitFor(
      `window.AppBridge.docs.length===${docsBefore + 1}`),
      await ev(`window.AppBridge.docs.map(d=>d.name).join(',')`));

    openPdfQueue = [[{ name: 'fixture.pdf', path: FIXTURE,
      bytes: new Uint8Array(fs.readFileSync(FIXTURE)) }]];
    await realClick('#doctab-new');
    await realClick('[data-doctab-new="open"]');
    check('開啟舊檔開新頁籤', await waitFor(
      `window.AppBridge.docs.length===${docsBefore + 2}`),
      await ev(`window.AppBridge.docs.map(d=>d.name).join(',')`));

    openPdfQueue = [[]];
    await realClick('#doctab-new');
    await realClick('[data-doctab-new="open"]');
    await sleep(500);
    check('開啟舊檔取消不建空頁籤', await ev(
      `window.AppBridge.docs.length===${docsBefore + 2}`));
    check('console error 0', errs.length === 0, errs.join(' | '));
  } catch (e) {
    check('例外', false, String(e && e.stack || e));
  }
  const pass = results.filter(Boolean).length;
  console.log(`\n${pass}/${results.length} passed`);
  app.exit(pass === results.length ? 0 : 1);
});
