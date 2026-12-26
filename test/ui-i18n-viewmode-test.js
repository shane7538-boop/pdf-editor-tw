/* 語言切換完整套用 + 預設檢視模式即時生效 UI 測試。
   執行：xvfb-run -a npx electron --no-sandbox test/ui-i18n-viewmode-test.js */
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('fs'); const path = require('path'); const os = require('os');
const ROOT = path.join(__dirname, '..');
app.commandLine.appendSwitch('no-sandbox'); app.disableHardwareAcceleration();
let store = {};
ipcMain.handle('read-file-path', async (_e, p) => fs.existsSync(p) ? { name: path.basename(p), path: p, bytes: new Uint8Array(fs.readFileSync(p)) } : null);
ipcMain.handle('store-get', async () => store);
ipcMain.handle('store-set', async (_e, d) => { store = Object.assign({}, store, d); return store; });
ipcMain.handle('read-font', async () => new Uint8Array(fs.readFileSync(path.join(ROOT, 'assets/NotoSansTC-Regular.otf'))));
ipcMain.handle('read-icc', async () => new Uint8Array(fs.readFileSync(path.join(ROOT, 'assets/sRGB.icc'))));
ipcMain.handle('pending-open', async () => null);
ipcMain.handle('app-version', async () => 'test');
for (const ch of ['open-pdf','open-files','save-file','save-pdf','clipboard-read','clipboard-write-text',
  'clipboard-write-image','rust-engine','llm-chat','llm-test','print-pdf','check-update'])
  ipcMain.handle(ch, async () => null);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const results = [];
const check = (n, ok, d) => { results.push(ok); console.log((ok ? 'PASS ' : 'FAIL ') + n + (d ? ' — ' + d : '')); };

app.whenReady().then(async () => {
  const L = require('@cantoo/pdf-lib');
  const doc = await L.PDFDocument.create();
  for (let i = 0; i < 4; i++) doc.addPage([595, 842]);
  const fixture = path.join(os.tmpdir(), 'i18n-viewmode-fixture.pdf');
  fs.writeFileSync(fixture, await doc.save());
  const win = new BrowserWindow({ width: 1400, height: 900, show: true,
    webPreferences: { preload: path.join(ROOT, 'src/preload.js'), contextIsolation: true, nodeIntegration: false } });
  const errs = []; win.webContents.on('console-message', (_e, lv, m) => { if (lv >= 3) errs.push(m); });
  await win.loadFile(path.join(ROOT, 'src/renderer/index.html'));
  const js = s => win.webContents.executeJavaScript(s);
  await sleep(1500); 
  await js(`(async()=>{const f=await window.api.readFilePath(${JSON.stringify(fixture)});
    await window.AppBridge.openDocument(f.name,f.bytes,f.path,false);})()`);
  await sleep(400); // 開偏好設定 → 語言頁，選 English
  await js(`void window.V8Layer.openPrefs('language')`);
  await sleep(400);
  check('偏好對話框開啟', await js(`!!document.querySelector('#pref-uiLanguage')`));
  await js(`(()=>{const s=document.querySelector('#pref-uiLanguage');s.value='en';
    s.dispatchEvent(new Event('change',{bubbles:true}));})()`);
  await sleep(600);
  const enText = await js(`document.querySelector('#modal').textContent`);
  check('切英文後對話框標題英文', await js(`document.querySelector('#modal-title').textContent`) === 'Preferences');
  check('切英文後語言頁英文', /Interface language/.test(enText), enText.slice(0, 200));
  check('切英文後分類英文', /Page Display/.test(enText) && /General/.test(enText));
  check('切英文後分頁英文', await js(`document.querySelector('#tabs').textContent.includes('File')`));
  check('語言偏好已保存', store.prefs && store.prefs.uiLanguage === 'en');
  // 顯示模式：頁面顯示頁選雙頁 → 目前文件立即雙頁
  await js(`document.querySelector('.v8-pref-cat[data-cat="pageDisplay"]')?.click()`);
  await sleep(200);
  const hasView = await js(`!!document.querySelector('#pref-defaultView')`);
  check('預設檢視模式選項存在', hasView);
  await js(`(()=>{const s=document.querySelector('#pref-defaultView');s.value='two';
    s.dispatchEvent(new Event('change',{bubbles:true}));})()`);
  await sleep(500);
  check('選雙頁立即生效', await js(`window.AppBridge.viewMode`) === 'two',
    await js(`window.AppBridge.viewMode`));
  await js(`(()=>{const s=document.querySelector('#pref-defaultView');s.value='scroll';
    s.dispatchEvent(new Event('change',{bubbles:true}));})()`);
  await sleep(700);
  check('選連續捲動立即生效', await js(`window.AppBridge.viewMode`) === 'scroll',
    await js(`window.AppBridge.viewMode`));
  await js(`(()=>{const s=document.querySelector('#pref-defaultView');s.value='single';
    s.dispatchEvent(new Event('change',{bubbles:true}));})()`);
  await sleep(500);
  check('選單頁立即生效', await js(`window.AppBridge.viewMode`) === 'single');
  // 切俄文再切回繁中
  await js(`document.querySelector('.v8-pref-cat[data-cat="language"]').click()`);
  await sleep(200);
  await js(`(()=>{const s=document.querySelector('#pref-uiLanguage');s.value='ru';
    s.dispatchEvent(new Event('change',{bubbles:true}));})()`);
  await sleep(600);
  check('切俄文後對話框俄文', await js(`document.querySelector('#modal-title').textContent`) === 'Параметры',
    await js(`document.querySelector('#modal-title').textContent`));
  await js(`(()=>{const s=document.querySelector('#pref-uiLanguage');s.value='zh-Hant';
    s.dispatchEvent(new Event('change',{bubbles:true}));})()`);
  await sleep(600);
  check('切回繁中還原', await js(`document.querySelector('#modal-title').textContent`) === '偏好設定');
  check('console error 0', errs.length === 0, errs.join(' | ').slice(0, 300));
  const failed = results.filter(r => !r).length;
  console.log(`ui-i18n-viewmode-test: ${results.length - failed} passed, ${failed} failed`);
  app.exit(failed ? 1 : 0);
});
