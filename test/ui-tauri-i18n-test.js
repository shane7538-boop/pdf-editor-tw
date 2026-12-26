/* #154 回歸：以 dist-tauri 組裝後前端跑語言切換（Tauri mock bridge）。
   Electron 直接載 src/renderer 找得到 ../i18n-core.js，測不出 Tauri
   打包漏複製 lib/i18n-core.js；本測試載 dist-tauri，漏檔即紅燈。
   執行：xvfb-run -a npx electron --no-sandbox test/ui-tauri-i18n-test.js */
'use strict';
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('fs'); const path = require('path'); const os = require('os');
const { spawnSync } = require('child_process');
const ROOT = path.join(__dirname, '..');
app.commandLine.appendSwitch('no-sandbox'); app.disableHardwareAcceleration();

const prep = spawnSync('node', ['scripts/prepare-tauri-frontend.js'],
  { cwd: ROOT, encoding: 'utf8' });
if (prep.status !== 0) {
  console.error('prepare-tauri-frontend 失敗', prep.stderr || prep.stdout);
  process.exit(1);
}
if (!fs.existsSync(path.join(ROOT, 'dist-tauri/lib/i18n-core.js'))) {
  console.error('FAIL dist-tauri/lib/i18n-core.js 不存在（#154 打包漏檔）');
  process.exit(1);
}

let store = {};
ipcMain.handle('mock-invoke', async (_e, cmd, args) => {
  args = args || {};
  switch (cmd) {
    case 'store_get': return store;
    case 'store_set': store = Object.assign({}, store, args.data); return store;
    case 'pending_open': return null;
    case 'app_version': return 'test';
    case 'read_asset_base64': {
      const bytes = fs.readFileSync(path.join(ROOT, 'assets', args.name));
      return { name: args.name, path: args.name, base64: bytes.toString('base64') };
    }
    case 'model_list': return { dir: '/tmp/models', models: [], recommended: [] };
    case 'model_status':
      return { dir: '/tmp/models', llamaServer: null, ollama: { running: false }, inference: null };
    case 'ocr_status': return { cli: false, path: null, langs: [], hasChiTra: false, hasEng: false };
    case 'hf_search': return { results: [] };
    case 'hf_files': return { files: [] };
    case 'list_dir': return [];
    case 'list_printers': return [];
    default: return null;
  }
});
const sleep = ms => new Promise(r => setTimeout(r, ms));
const results = [];
const check = (n, ok, d) => { results.push(!!ok); console.log((ok ? 'PASS ' : 'FAIL ') + n + (d ? ' — ' + d : '')); };

app.whenReady().then(async () => {
  const preloadPath = path.join(os.tmpdir(), 'tauri-i18n-mock-preload.js');
  fs.writeFileSync(preloadPath, `
    const { ipcRenderer } = require('electron');
    window.__TAURI__ = { core: {
      invoke: (cmd, args) => ipcRenderer.invoke('mock-invoke', cmd, args || {}),
      Channel: class { constructor() { this.onmessage = null; } }
    } };
  `);
  const win = new BrowserWindow({ width: 1400, height: 900, show: true,
    webPreferences: { preload: preloadPath, contextIsolation: false, nodeIntegration: false } });
  const errs = []; win.webContents.on('console-message', (_e, lv, m) => { if (lv >= 3) errs.push(m); });
  await win.loadFile(path.join(ROOT, 'dist-tauri/index.html'));
  const js = s => win.webContents.executeJavaScript(s);
  await sleep(2000);
  check('runtime 為 tauri', await js(`window.__APP_RUNTIME__ === 'tauri'`));
  check('I18nCore 已載入（dist lib/i18n-core.js）', await js(`!!window.I18nCore`),
    await js(`String(!!window.I18nCore)`));
  check('I18n 已建立', await js(`!!window.I18n`));
  check('右上語言鈕在設定旁且含國旗', await js(`(()=>{const q=document.querySelector('#ui-lang-quick');return !!q && q.nextElementSibling && q.nextElementSibling.dataset.act==='prefs' && q.textContent.includes('🇹🇼') && q.textContent.includes('🇺🇸') && q.textContent.includes('🇷🇺');})()`));
  await js(`(()=>{const q=document.querySelector('#ui-lang-quick');q.value='en';q.dispatchEvent(new Event('change',{bubbles:true}));})()`);
  await sleep(700);
  check('語言鈕切英文後分頁英文', await js(`document.querySelector('#tabs').textContent.includes('File')`));
  check('語言鈕偏好已保存', store.prefs && store.prefs.uiLanguage === 'en');
  await js(`void window.V8Layer.openPrefs('language')`);
  await sleep(500);
  check('偏好對話框開啟', await js(`!!document.querySelector('#pref-uiLanguage')`));
  check('偏好語言與語言鈕同步', await js(`document.querySelector('#pref-uiLanguage').value`) === 'en');
  const setLang = async v => {
    await js(`(()=>{const s=document.querySelector('#pref-uiLanguage');s.value=${JSON.stringify(v)};
      s.dispatchEvent(new Event('change',{bubbles:true}));})()`);
    await sleep(700);
  };
  await setLang('en');
  check('切英文後對話框標題英文',
    await js(`document.querySelector('#modal-title').textContent`) === 'Preferences',
    await js(`document.querySelector('#modal-title').textContent`));
  check('切英文後語言頁英文',
    await js(`/Interface language/.test(document.querySelector('#modal').textContent)`));
  check('切英文後分類英文',
    await js(`/Page Display/.test(document.querySelector('#modal').textContent) && /General/.test(document.querySelector('#modal').textContent)`));
  check('切英文後分頁英文', await js(`document.querySelector('#tabs').textContent.includes('File')`));
  check('語言偏好已保存', store.prefs && store.prefs.uiLanguage === 'en');
  await setLang('ru');
  check('切俄文後對話框俄文',
    await js(`document.querySelector('#modal-title').textContent`) === 'Параметры',
    await js(`document.querySelector('#modal-title').textContent`));
  await setLang('zh-Hant');
  check('切回繁中還原',
    await js(`document.querySelector('#modal-title').textContent`) === '偏好設定');
  check('console error 0', errs.length === 0, errs.join(' | ').slice(0, 300));
  const failed = results.filter(r => !r).length;
  console.log(`ui-tauri-i18n-test: ${results.length - failed} passed, ${failed} failed`);
  app.exit(failed ? 1 : 0);
}).catch(e => { console.error('ui-tauri-i18n-test 例外:', e); app.exit(1); });
