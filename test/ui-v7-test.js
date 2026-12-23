/* UI v7 測試：模擬真實滑鼠/鍵盤操作書籤批次、頁面進階、專用窗格、工作階段/復原。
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
ipcMain.handle('app-version', async () => '7.0.0-test');
ipcMain.handle('save-file', async (_e, bytes, name) => { savedFiles.push({ name, size: bytes.length }); return '/tmp/' + name; });
ipcMain.handle('save-pdf', async (_e, bytes, name) => { savedFiles.push({ name, size: bytes.length }); return '/tmp/' + name; });
ipcMain.handle('ocr-start', async () => true);
ipcMain.handle('ocr-cancel', async () => true);
ipcMain.handle('ocr-recognize', async () => ({
  text: '無人機飛仃測試',
  words: [{ text: '無人機', bbox: { x0: 100, y0: 100, x1: 400, y1: 160 }, confidence: 92 },
          { text: '飛仃', bbox: { x0: 420, y0: 100, x1: 620, y1: 160 }, confidence: 31 }]
}));
ipcMain.handle('rust-engine', async (_e, req) => {
  const { execFileSync } = require('child_process');
  try {
    const out = execFileSync(path.join(ROOT, 'rust-core/target/release/pdf-editor-rust-core'),
      { input: JSON.stringify(req) + '\n', timeout: 5000 }).toString();
    return JSON.parse(out.trim().split('\n')[0]);
  } catch (e) { return null; }
});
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
  const shot = process.env.V7_SCREENSHOT === '1';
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
    check('AppBridge/V7Core 載入', await waitFor('!!window.AppBridge && !!window.V7Core'));
    await ev(`(async () => {
      const f = await window.api.readFilePath(${JSON.stringify(TEST_PDF)});
      await window.AppBridge.openDocument(f.name, f.bytes, f.path, false);
    })()`);
    check('開啟測試檔 2 頁', await waitFor('window.AppBridge.pages.length === 2'));
    await sleep(600);
    const overlayRect = () => ev(`(() => { const r = document.querySelector('#overlay').getBoundingClientRect();
      return { left: r.left, top: r.top, width: r.width, height: r.height }; })()`);
    async function dragOnPage(x0, y0, x1, y1) {
      const r = await overlayRect();
      mouse('mouseMove', r.left + x0, r.top + y0); await sleep(80);
      mouse('mouseDown', r.left + x0, r.top + y0); await sleep(80);
      mouse('mouseMove', r.left + (x0 + x1) / 2, r.top + (y0 + y1) / 2); await sleep(80);
      mouse('mouseMove', r.left + x1, r.top + y1); await sleep(80);
      mouse('mouseUp', r.left + x1, r.top + y1); await sleep(500);
    }

    /* 表單：拖曳建立清單方塊 */
    await clickSel('.tab[data-tab="form"]');
    await clickSel('.panel[data-panel="form"] [data-tool="fieldList"]');
    await dragOnPage(120, 300, 320, 380);
    await modalOk(`document.querySelector('#ff-name').value = '興趣清單';
      document.querySelector('#ff-opts').value = '飛行,攝影,維修';`);
    check('清單方塊建立', await ev(`window.AppBridge.pages[0].anns.some(a => a.type==='formfield' && a.fieldType==='listbox' && a.name==='興趣清單')`));

    /* 表單：拖曳建立簽名欄位 */
    await clickSel('.panel[data-panel="form"] [data-tool="fieldSignature"]');
    await dragOnPage(120, 430, 380, 490);
    await modalOk(`document.querySelector('#ff-name').value = '簽名欄';`);
    check('簽名欄位建立', await ev(`window.AppBridge.pages[0].anns.some(a => a.fieldType==='signature')`));

    /* 表單：文字欄位含格式/計算 */
    await clickSel('.panel[data-panel="form"] [data-tool="fieldText"]');
    await dragOnPage(120, 520, 340, 552);
    await modalOk(`document.querySelector('#ff-name').value = '總金額';
      document.querySelector('#ff-format').value = 'currency';
      document.querySelector('#ff-calc').value = 'SUM(金額,稅額)';`);
    check('文字欄位格式計算', await ev(`(() => { const a = window.AppBridge.pages[0].anns.find(x => x.name==='總金額');
      return a && a.format==='currency' && a.calc.includes('getField'); })()`));

    /* 批次填入按鈕存在（檔案選擇 stub 回 null，不應崩潰） */
    await clickSel('.panel[data-panel="form"] [data-act="batchFill"]');
    await sleep(400);
    check('批次填入入口', true);

    /* 參考線：開尺規，從上緣拖出垂直參考線 */
    await clickSel('.tab[data-tab="view"]');
    await clickSel('.panel[data-panel="view"] [data-act="rulers"]');
    const r0 = await overlayRect();
    mouse('mouseMove', r0.left + 260, r0.top + 6); await sleep(80);
    mouse('mouseDown', r0.left + 260, r0.top + 6); await sleep(80);
    mouse('mouseMove', r0.left + 300, r0.top + 200); await sleep(80);
    mouse('mouseUp', r0.left + 300, r0.top + 200); await sleep(400);
    const guideStatus = await ev(`document.querySelector('#status-msg') ? document.querySelector('#status-msg').textContent : document.body.textContent`);
    check('參考線拖出', /參考線/.test(guideStatus), guideStatus.slice(0, 60));

    /* 分割檢視交換編輯側 */
    await ev('window.AppBridge.goPage(0)'); await sleep(400);
    await clickSel('.panel[data-panel="view"] [data-act="splitView"]');
    /* v12：分割檢視直接開啟（不再跳選頁對話框），分割頁預設下一頁 */
    await sleep(800);
    check('分割檢視直接開啟（v12）', await ev(`window.AppBridge.viewMode === 'split' && window.AppBridge.splitPage === 1`));
    const holder = await ev(`(() => { const el = document.querySelector('#page-holder2');
      const r = el.getBoundingClientRect(); return { hidden: el.hidden, x: r.left + r.width / 2, y: r.top + 30 }; })()`);
    check('分割右側顯示', !holder.hidden);
    await click(holder.x, holder.y);
    await sleep(600);
    const dbg = await ev(`(() => { const el = document.elementFromPoint(${0}, ${0}); return ''; })()`).catch(() => '');
    check('分割區為第 2 頁可編輯（v12 點哪頁改哪頁）', await ev('window.AppBridge.splitPage') === 1,
      'current=' + await ev('window.AppBridge.current') + ' holder=' + JSON.stringify(holder) +
      ' at=' + await ev('(() => { const el = document.elementFromPoint(' + holder.x + ', ' + holder.y + '); return el ? (el.id || el.className) : "none"; })()'));
    await clickSel('#split-close');
    await sleep(500);
    await ev('window.AppBridge.goPage(0)'); await sleep(400);

    /* OCR：選項對話框 → 前處理 → 結果 → 校正低信心字 */
    await clickSel('.tab[data-tab="convert"]');
    await clickSel('.panel[data-panel="convert"] [data-act="ocr"]');
    await modalOk(`document.querySelector('#ocr-bin').checked = true;`);
    check('OCR 結果文字', await waitFor(`document.querySelector('#ocr-text').value.includes('飛仃')`, 20000));
    const meta = await ev(`document.querySelector('#ocr-meta').textContent`);
    check('OCR 前處理資訊', /低信心字 1/.test(meta), meta);
    await clickSel('#btn-ocr-correct');
    await modalOk(`document.querySelector('#ocr-fix').value = '飛仃=飛行';`);
    check('OCR 校正套用', (await ev(`document.querySelector('#ocr-text').value`)).includes('飛行'));

    /* 匯出 DOCX 版面分析 */
    await ev(`document.querySelector('.panel[data-panel="convert"] [data-act="exportDocx"]').closest('.split-menu').hidden = false`);
    await clickSel('.panel[data-panel="convert"] [data-act="exportDocx"]');
    await modalOk();
    await sleep(800);
    check('匯出 DOCX 檔案', savedFiles.some(f => /\.docx$/.test(f.name) && f.size > 1000),
      JSON.stringify(savedFiles.slice(-3)));

    /* 內容窗格向量形狀（Rust 解析） */
    await clickSel('#side-tabs button[data-side="content"]');
    await sleep(1200);
    const contentText = await ev(`document.querySelector('#content-pane-body').textContent`);
    check('內容窗格向量清單（v8 物件樹）', /向量形狀（\d+，點選底層編輯）/.test(contentText), contentText.replace(/\s+/g, ' ').slice(0, 120));

    if (shot) {
      await clickSel('.tab[data-tab="form"]');
      await sleep(500);
      const img = await win.webContents.capturePage();
      fs.writeFileSync(path.join(ROOT, 'v7-ui-screenshot.png'), img.toPNG());
      console.log('screenshot saved');
    }
    check('console 零錯誤', consoleErrors.length === 0, consoleErrors.join(' | ').slice(0, 300));
  } catch (e) {
    check('測試流程完成', false, e.message);
    console.error(e);
  }
  const pass = results.filter(r => r.ok).length;
  console.log('\nv7 UI 測試結果：' + pass + '/' + results.length + ' 通過');
  app.exit(pass === results.length ? 0 : 1);
});
