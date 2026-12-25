/* #134 AI 智能書籤 UI：空面板按鈕→選項→mock AI 產生→預覽勾選改名→
   套用附加→一次復原→存檔重開大綱。真實點擊事件。
   執行：xvfb-run -a npx electron --no-sandbox test/ui-ai-bookmark-test.js */
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('fs'); const path = require('path');
const ROOT = path.join(__dirname, '..');
app.commandLine.appendSwitch('no-sandbox'); app.disableHardwareAcceleration();
let store = { prefs: {
  llmEngine: 'api', llmApiBaseUrl: 'https://example.invalid/v1',
  llmApiKey: 'test-key', llmApiModel: 'mock-model', llmStream: false } };
ipcMain.handle('read-file-path', async (_e, p) => fs.existsSync(p)
  ? { name: path.basename(p), path: p, bytes: new Uint8Array(fs.readFileSync(p)) } : null);
ipcMain.handle('store-get', async () => store);
ipcMain.handle('store-set', async (_e, d) => { store = Object.assign({}, store, d); return store; });
ipcMain.handle('read-font', async () =>
  new Uint8Array(fs.readFileSync(path.join(ROOT, 'assets/NotoSansTC-Regular.otf'))));
ipcMain.handle('read-icc', async () =>
  new Uint8Array(fs.readFileSync(path.join(ROOT, 'assets/sRGB.icc'))));
ipcMain.handle('pending-open', async () => null);
ipcMain.handle('app-version', async () => 'test');
let llmCalls = 0;
ipcMain.handle('llm-chat', async () => {
  llmCalls++;
  return { text: JSON.stringify({ bookmarks: [
    { title: 'Chapter 1 General', page: 1, depth: 0 },
    { title: '1.1 Scope', page: 1, depth: 1 },
    { title: 'Chapter 2 Operation', page: 2, depth: 0 },
    { title: '2.1 Power On', page: 2, depth: 1 },
    { title: 'Fake Heading', page: 2, depth: 0 }] }),
    backend: 'mock' };
});
for (const ch of ['open-pdf', 'open-files', 'save-file', 'save-pdf',
  'clipboard-read', 'clipboard-write-text', 'clipboard-write-image',
  'rust-engine', 'llm-test', 'print-pdf', 'check-update'])
  ipcMain.handle(ch, async () => null);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const results = [];
const check = (n, ok, d) => { results.push(ok);
  console.log((ok ? 'PASS ' : 'FAIL ') + n + (d ? ' — ' + d : '')); };

app.whenReady().then(async () => {
  const L = require('@cantoo/pdf-lib');
  const doc = await L.PDFDocument.create();
  const font = await doc.embedFont(L.StandardFonts.HelveticaBold);
  const body = await doc.embedFont(L.StandardFonts.Helvetica);
  const p1 = doc.addPage([595, 842]);
  p1.drawText('Chapter 1 General', { x: 60, y: 760, size: 20, font });
  p1.drawText('This document describes the general rules and safety notes for all users.',
    { x: 60, y: 720, size: 11, font: body });
  p1.drawText('1.1 Scope', { x: 60, y: 680, size: 14, font });
  p1.drawText('The scope covers setup, operation and maintenance of the device.',
    { x: 60, y: 650, size: 11, font: body });
  const p2 = doc.addPage([595, 842]);
  p2.drawText('Chapter 2 Operation', { x: 60, y: 760, size: 20, font });
  p2.drawText('Follow these steps to operate the device safely every day.',
    { x: 60, y: 720, size: 11, font: body });
  p2.drawText('2.1 Power On', { x: 60, y: 680, size: 14, font });
  p2.drawText('Press the power button and wait for the ready light to turn green.',
    { x: 60, y: 650, size: 11, font: body });
  fs.writeFileSync('/tmp/aibm-fixture.pdf', await doc.save());

  const win = new BrowserWindow({ width: 1400, height: 900, show: true,
    webPreferences: { preload: path.join(ROOT, 'src/preload.js'),
      contextIsolation: true, nodeIntegration: false } });
  const errs = [];
  win.webContents.on('console-message', (_e, lv, m) => { if (lv >= 3) errs.push(m); });
  await win.loadFile(path.join(ROOT, 'src/renderer/index.html'));
  const js = s => win.webContents.executeJavaScript(s);
  const waitFor = async (expr, ms = 8000) => {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) {
      if (await js(expr)) return true;
      await sleep(150);
    }
    return false;
  };
  try {
    await sleep(1500);
    await js(`(async()=>{const f=await window.api.readFilePath('/tmp/aibm-fixture.pdf');
      await window.AppBridge.openDocument(f.name,f.bytes,f.path,false);
      window.AppBridge.extras.bookmarks=[];
      window.AppBridge.renderOutline();
      window.AppBridge.showSide('outline');})()`);
    await sleep(400);
    check('空書籤面板有 AI 按鈕',
      await js(`!!document.querySelector('#side-outline .aibm-btn')`));
    check('功能區有 AI 智能書籤按鈕',
      await js(`!!document.querySelector('[data-act="aiSmartBookmarks"]')`));

    await js(`document.querySelector('#side-outline .aibm-btn').click()`);
    check('選項對話框出現（深度/附加預設）', await waitFor(
      `!!document.querySelector('#aibm-depth-mode') &&
       document.querySelector('#aibm-depth-mode').value==='section' &&
       document.querySelector('#aibm-mode').value==='append'`));
    check('雲端隱私提示顯示', await js(
      `document.querySelector('#modal-body').textContent.includes('隱私提示')`));
    await js(`document.querySelector('#modal-ok').click()`);
    check('預覽出現五項', await waitFor(
      `document.querySelectorAll('.aibm-pick').length===5`),
      'llmCalls=' + llmCalls);
    check('未核對項預設不勾', await js(
      `!document.querySelector('.aibm-pick[data-i="4"]').checked &&
       document.querySelector('#modal-body').textContent.includes('未核對')`));
    check('核對到預設勾選', await js(
      `document.querySelector('.aibm-pick[data-i="0"]').checked`));
    /* 改名第一項、取消勾選 2.1 */
    await js(`document.querySelector('.aibm-title[data-i="0"]').value='Chapter 1 Overview';
      document.querySelector('.aibm-pick[data-i="3"]').click();`);
    await js(`document.querySelector('#modal-ok').click()`);
    await sleep(400);
    let bms = await js(
      `window.AppBridge.extras.bookmarks.map(b=>b.title+':'+b.page+':'+b.depth)`);
    check('套用附加三筆（改名生效、未勾不入）',
      bms.join(',') === 'Chapter 1 Overview:0:0,1.1 Scope:0:1,Chapter 2 Operation:1:0',
      bms.join(','));
    check('套用後面板工具列仍有 AI 按鈕',
      await js(`!!document.querySelector('#side-outline .bm-toolbar .aibm-btn')`));

    /* 一次復原整批退回 */
    await js(`document.dispatchEvent(new KeyboardEvent('keydown',
      {key:'z',ctrlKey:true,bubbles:true}))`);
    await sleep(400);
    check('一次復原整批退回', await js(
      `window.AppBridge.extras.bookmarks.length===0`));
    await js(`document.dispatchEvent(new KeyboardEvent('keydown',
      {key:'y',ctrlKey:true,bubbles:true}))`);
    await sleep(400);
    check('重做整批回來', await js(
      `window.AppBridge.extras.bookmarks.length===3`));

    /* 存檔重開：大綱真的寫入 PDF */
    const reopened = await js(`(async()=>{
      const bytes = await window.AppBridge.buildOutput();
      await window.AppBridge.openDocument('輸出.pdf', bytes, null, false);
      return window.AppBridge.extras.bookmarks.map(b=>b.title+':'+b.page+':'+b.depth);
    })()`);
    check('存檔重開大綱保留', reopened.join(',') ===
      'Chapter 1 Overview:0:0,1.1 Scope:0:1,Chapter 2 Operation:1:0',
      reopened.join(','));
    check('console error 0', errs.length === 0, errs.join('; ').slice(0, 200));
  } catch (e) { check('例外', false, e.message); }
  const fail = results.filter(r => !r).length;
  console.log((results.length - fail) + '/' + results.length);
  app.exit(fail ? 1 : 0);
});
