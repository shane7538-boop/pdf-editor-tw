/* UI v6 測試：模擬真實滑鼠/鍵盤操作書籤批次、頁面進階、專用窗格、工作階段/復原。
   執行：xvfb-run -a npx electron --no-sandbox test/ui-v6-test.js
   環境變數：UI_DPR=1.25/1.5；V6_SCREENSHOT=1 另存 1920x1080 截圖。 */
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const TEST_PDF = process.env.TEST_PDF || path.join(__dirname, 'fixtures', 'sample.pdf');
app.commandLine.appendSwitch('no-sandbox');
app.disableHardwareAcceleration();
if (process.env.UI_DPR) app.commandLine.appendSwitch('force-device-scale-factor', process.env.UI_DPR);

let store = {};
let savedFiles = [];
ipcMain.handle('read-file-path', async (_e, p) => fs.existsSync(p)
  ? { name: path.basename(p), path: p, bytes: new Uint8Array(fs.readFileSync(p)) } : null);
ipcMain.handle('store-get', async () => store);
ipcMain.handle('store-set', async (_e, d) => { store = Object.assign({}, store, d); return store; });
ipcMain.handle('read-font', async () => new Uint8Array(fs.readFileSync(path.join(ROOT, 'assets/NotoSansTC-Regular.otf'))));
ipcMain.handle('clipboard-write-text', async () => true);
ipcMain.handle('clipboard-write-image', async () => true);
ipcMain.handle('pending-open', async () => null);
ipcMain.handle('app-version', async () => '6.0.0-test');
ipcMain.handle('save-file', async (_e, bytes, name) => { savedFiles.push({ name, size: bytes.length }); return '/tmp/' + name; });
ipcMain.handle('save-pdf', async (_e, bytes, name) => { savedFiles.push({ name, size: bytes.length }); return '/tmp/' + name; });
for (const ch of ['open-pdf', 'open-files', 'choose-folder', 'save-to-folder', 'open-external',
  'url-to-pdf', 'encrypt-pdf', 'sign-pdf', 'clipboard-read', 'office-to-pdf', 'scanner-list',
  'scanner-scan', 'verify-signatures', 'tsa-request', 'open-app-folder', 'watch-folder-start',
  'watch-folder-stop', 'read-icc', 'check-update', 'print-pdf', 'open-image']) {
  ipcMain.handle(ch, async () => null);
}

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok: !!ok });
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? ' — ' + detail : ''));
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

app.whenReady().then(async () => {
  const shot = process.env.V6_SCREENSHOT === '1';
  const win = new BrowserWindow({
    width: shot ? 1920 : 1500, height: shot ? 1080 : 950, show: true,
    webPreferences: { preload: path.join(ROOT, 'src/preload.js'), contextIsolation: true, nodeIntegration: false }
  });
  const consoleErrors = [];
  win.webContents.on('console-message', (_e, level, message) => {
    if (level >= 3) consoleErrors.push(message);
  });
  await win.loadFile(path.join(ROOT, 'src/renderer/index.html'));
  const wc = win.webContents;
  const ev = code => wc.executeJavaScript(code, true);
  async function waitFor(code, timeout = 15000) {
    const t0 = Date.now();
    while (Date.now() - t0 < timeout) {
      if (await ev(code)) return true;
      await sleep(120);
    }
    return false;
  }
  const mouse = (type, x, y, extra = {}) =>
    wc.sendInputEvent(Object.assign({ type, x: Math.round(x), y: Math.round(y), button: 'left', clickCount: 1 }, extra));
  async function click(x, y, extra = {}) {
    mouse('mouseDown', x, y, extra); await sleep(70); mouse('mouseUp', x, y, extra); await sleep(380);
  }
  async function clickSel(sel) {
    const c = await ev(`(() => { const el = document.querySelector(${JSON.stringify(sel)});
      if (!el) return null; el.scrollIntoView({inline:'center',block:'nearest'});
      const r = el.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    if (!c) throw new Error('找不到元素 ' + sel);
    await sleep(120);
    const c2 = await ev(`(() => { const el = document.querySelector(${JSON.stringify(sel)});
      const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    await click(c2.x, c2.y);
  }
  async function modalOk(setupCode) {
    check('對話框開啟', await waitFor(`!document.querySelector('#modal-back').hidden`));
    if (setupCode) await ev(setupCode);
    await sleep(150);
    await clickSel('#modal-ok');
    await waitFor(`document.querySelector('#modal-back').hidden`);
    await sleep(300);
  }

  try {
    check('AppBridge/V6Layer 載入', await waitFor('!!window.AppBridge && !!window.V6Layer'));
    await ev(`(async () => {
      const f = await window.api.readFilePath(${JSON.stringify(TEST_PDF)});
      await window.AppBridge.openDocument(f.name, f.bytes, f.path, false);
    })()`);
    check('開啟測試檔 2 頁', await waitFor('window.AppBridge.pages.length === 2'));
    await sleep(600);

    /* 書籤批次：每 1 頁建書籤 → 加前綴 → 驗證 */
    await clickSel('.tab[data-tab="bookmarks"]');
    await clickSel('.panel[data-panel="bookmarks"] [data-act="v6BmEveryN"]');
    await modalOk(`document.querySelector('#v6-bmn-n').value = '1';
      document.querySelector('#v6-bmn-mode').value = 'replace';`);
    check('每 N 頁建書籤', await ev('window.AppBridge.extras.bookmarks.length') === 2);
    await clickSel('.panel[data-panel="bookmarks"] [data-act="v6BmPrefixSuffix"]');
    await modalOk(`document.querySelector('#v6-bmps-pre').value = '章節 ';`);
    check('書籤加前綴', (await ev('window.AppBridge.extras.bookmarks[0].title')).startsWith('章節 '));
    await clickSel('.panel[data-panel="bookmarks"] [data-act="v6BmValidate"]');
    const validateText = await ev(`document.querySelector('#modal-body').textContent`);
    check('驗證書籤正常', validateText.includes('全部正常'), validateText.trim().slice(0, 40));
    await clickSel('#modal-ok');
    await clickSel('.panel[data-panel="bookmarks"] [data-act="v6BmExport"]');
    await modalOk();
    check('匯出書籤檔案', savedFiles.some(f => /書籤\.txt$/.test(f.name)), JSON.stringify(savedFiles));

    /* 頁面進階：複製 → 交換 → 正規化 → 找重複並刪除 */
    await clickSel('.tab[data-tab="organize"]');
    await clickSel('.panel[data-panel="organize"] [data-act="v6DupPage"]');
    check('複製頁面 2→3', await ev('window.AppBridge.pages.length') === 3);
    await clickSel('.panel[data-panel="organize"] [data-act="v6SwapPages"]');
    await modalOk(`document.querySelector('#v6-swap-a').value = '1';
      document.querySelector('#v6-swap-b').value = '3';`);
    check('交換頁面後目前頁', await ev('window.AppBridge.current') === 2);
    await clickSel('.panel[data-panel="organize"] [data-act="v6Normalize"]');
    await modalOk();
    check('正規化 targetSize', await ev(`window.AppBridge.pages.every(p => p.targetSize && p.targetSize.w === 595)`) === true);
    await clickSel('.panel[data-panel="organize"] [data-act="v6FindDup"]');
    await waitFor(`!document.querySelector('#modal-back').hidden`);
    const dupText = await ev(`document.querySelector('#modal-body').textContent`);
    check('找重複頁有結果', /重複|沒有找到/.test(dupText), dupText.trim().slice(0, 60));
    if (dupText.includes('刪除重複頁')) {
      await ev(`document.querySelector('#v6-dup-del').checked = true`);
    }
    await clickSel('#modal-ok');
    await sleep(400);
    const pagesAfterDup = await ev('window.AppBridge.pages.length');
    check('刪除重複頁後頁數減少', pagesAfterDup < 3, 'pages=' + pagesAfterDup);

    /* 專用窗格逐一切換 */
    for (const pane of ['signatures', 'destinations', 'content', 'stamps', 'styles', 'history', 'links']) {
      await clickSel(`#side-tabs button[data-side="${pane}"]`);
      await sleep(500);
      const active = await ev(`document.querySelector('#side-${pane}').classList.contains('active')`);
      const bodyText = await ev(`document.querySelector('#side-${pane}').textContent.trim().length`);
      check('窗格 ' + pane, active && bodyText > 0, 'len=' + bodyText);
    }
    /* 歷史：翻頁後有記錄 */
    await ev('window.AppBridge.goPage(0)');
    await sleep(400);
    await clickSel('#side-tabs button[data-side="history"]');
    await sleep(300);
    check('歷史窗格有記錄', (await ev(`document.querySelectorAll('#history-pane-body .pane-row').length`)) > 0);

    /* 工作階段：儲存 → 還原（多開一份） */
    await clickSel('.tab[data-tab="view"]');
    await clickSel('.panel[data-panel="view"] [data-act="v6SessionSave"]');
    await modalOk(`document.querySelector('#v6-sess-name').value = '測試工作階段';`);
    check('工作階段已儲存', Array.isArray(store.v6sessions) && store.v6sessions.length === 1,
      JSON.stringify(store.v6sessions && store.v6sessions[0].docs));
    const docsBefore = await ev('window.AppBridge.docs.length');
    await clickSel('.panel[data-panel="view"] [data-act="v6SessionRestore"]');
    await modalOk();
    await sleep(800);
    check('工作階段還原開啟文件', (await ev('window.AppBridge.docs.length')) > docsBefore);

    /* 文件復原：自動保存後模擬異常結束提示 */
    await ev('window.V6Layer.autosaveRecovery()');
    await sleep(300);
    check('復原狀態已自動保存', !!(store.v6recovery && store.v6recovery.crashed));
    await ev('window.V6Layer.checkRecovery(); true');
    await waitFor(`!document.querySelector('#modal-back').hidden`);
    const recText = await ev(`document.querySelector('#modal-body').textContent`);
    check('復原提示出現', recText.includes('異常結束'), recText.trim().slice(0, 50));
    await clickSel('#modal-cancel');
    await sleep(300);

    /* 書籤右鍵選單（切回第一份文件，書籤在那裡） */
    await ev('window.AppBridge.switchDoc(0)');
    await sleep(500);
    await clickSel('#side-tabs button[data-side="outline"]');
    await sleep(300);
    const bmCount = await ev(`document.querySelectorAll('.outline-item').length`);
    if (bmCount > 0) {
      const c = await ev(`(() => { const r = document.querySelector('.outline-item').getBoundingClientRect();
        return { x: r.left + 40, y: r.top + r.height / 2 }; })()`);
      mouse('mouseDown', c.x, c.y, { button: 'right' });
      await sleep(80);
      mouse('mouseUp', c.x, c.y, { button: 'right' });
      await sleep(400);
      const menuText = await ev(`(document.querySelector('.ctx-menu') || document.body).textContent`);
      check('書籤右鍵選單含批次工具', menuText.includes('由標題產生書籤'));
      await click(700, 500);
    } else {
      check('書籤右鍵選單含批次工具', false, '無書籤項目');
    }

    if (shot) {
      await clickSel('.tab[data-tab="bookmarks"]');
      await sleep(500);
      const img = await win.webContents.capturePage();
      fs.writeFileSync(path.join(ROOT, 'v6-ui-screenshot.png'), img.toPNG());
      console.log('screenshot saved');
    }
    check('console 零錯誤', consoleErrors.length === 0, consoleErrors.join(' | ').slice(0, 300));
  } catch (e) {
    check('測試流程完成', false, e.message);
    console.error(e);
  }
  const pass = results.filter(r => r.ok).length;
  console.log('\nv6 UI 測試結果：' + pass + '/' + results.length + ' 通過');
  app.exit(pass === results.length ? 0 : 1);
});
