/* 偏好設定左欄鍵盤上下選取 UI 測試
   執行：xvfb-run -a npx electron --no-sandbox test/ui-pref-sidebar-keyboard-test.js */
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('fs'); const path = require('path');
const ROOT = path.join(__dirname, '..');
app.commandLine.appendSwitch('no-sandbox'); app.disableHardwareAcceleration();
let store = {};
ipcMain.handle('store-get', async () => store);
ipcMain.handle('store-set', async (_e, d) => { store = Object.assign({}, store, d); return store; });
ipcMain.handle('read-font', async () => new Uint8Array(fs.readFileSync(path.join(ROOT, 'assets/NotoSansTC-Regular.otf'))));
ipcMain.handle('read-icc', async () => new Uint8Array(fs.readFileSync(path.join(ROOT, 'assets/sRGB.icc'))));
ipcMain.handle('pending-open', async () => null);
ipcMain.handle('app-version', async () => 'test');
for (const ch of ['open-pdf','open-files','save-file','save-pdf','read-file-path','clipboard-read',
  'clipboard-write-text','clipboard-write-image','rust-engine','llm-chat','llm-test','print-pdf','check-update'])
  ipcMain.handle(ch, async () => null);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const results = [];
const check = (n, ok, d) => { results.push(ok); console.log((ok ? 'PASS ' : 'FAIL ') + n + (d ? ' — ' + d : '')); };
app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: 1200, height: 850, show: true,
    webPreferences: { preload: path.join(ROOT, 'src/preload.js'), contextIsolation: true, nodeIntegration: false } });
  const errs = []; win.webContents.on('console-message', (_e, lv, m) => { if (lv >= 3) errs.push(m); });
  await win.loadFile(path.join(ROOT, 'src/renderer/index.html'));
  const js = s => win.webContents.executeJavaScript(s);
  const key = async k => { win.webContents.sendInputEvent({ type: 'keyDown', keyCode: k });
    win.webContents.sendInputEvent({ type: 'keyUp', keyCode: k }); await sleep(120); };
  await sleep(1500);
  await js(`void window.V8Layer.openPrefs('general')`); await sleep(400);
  await js(`document.querySelector('.v8-pref-cat.active').focus()`);
  const cats = await js(`[...document.querySelectorAll('.v8-pref-cat')].map(b=>b.dataset.cat)`);
  check('左欄可聚焦', await js(`document.activeElement.classList.contains('v8-pref-cat')`));
  await key('Down');
  check('↓ 移到下一分類並切右側', await js(`document.activeElement.dataset.cat`) === cats[1] &&
    await js(`!document.querySelector('.v8-pref-page[data-page="${cats[1]}"]').hidden`));
  check('aria-selected 同步', await js(`document.activeElement.getAttribute('aria-selected')`) === 'true');
  await key('Down'); await key('Up');
  check('↑ 回上一分類', await js(`document.activeElement.dataset.cat`) === cats[1]);
  await key('End');
  check('End 到最後並捲動可見', await js(`document.activeElement.dataset.cat`) === cats[cats.length - 1] &&
    await js(`(()=>{const b=document.activeElement.getBoundingClientRect(),
      c=document.querySelector('.v8-prefs-cats').getBoundingClientRect();
      return b.top>=c.top-1 && b.bottom<=c.bottom+1;})()`));
  await key('Home');
  check('Home 回第一個', await js(`document.activeElement.dataset.cat`) === cats[0]);
  await key('Up');
  check('第一個按↑不跳走', await js(`document.activeElement.dataset.cat`) === cats[0]);
  check('roving tabindex 只有一個 0', await js(
    `[...document.querySelectorAll('.v8-pref-cat')].filter(b=>b.tabIndex===0).length`) === 1);
  check('console error 0', errs.length === 0, errs.join(' | ').slice(0, 300));
  const pass = results.filter(Boolean).length;
  console.log(`\nui-pref-sidebar-keyboard: ${pass}/${results.length}`);
  app.exit(pass === results.length ? 0 : 1);
});
