/* UI 殼層測試 v4：模擬真實滑鼠/鍵盤，驗證 參考編輯器 v11 版面殼層。
   涵蓋：13 分頁順序與切換、檔案後台、ribbon 收合、分割選單、窗格圖示列/收合/拖曳寬度、
   快速啟動、狀態列頁面導覽/縮放滑桿、文件分頁切換/右鍵選單/Ctrl+Tab/Ctrl+W、
   情境分頁（註解/圖片/表單欄位）、參考快捷鍵、按鈕盤點（對照 v3.2 142 act / 37 tool）。
   執行：xvfb-run -a npx electron --no-sandbox test/ui-shell-test.js
   環境變數：UI_DPR=1.25/1.5；SHELL_SCREENSHOT=1 另存 1920x1080 截圖到專案根目錄。 */
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const TEST_PDF = process.env.TEST_PDF || path.join(__dirname, 'fixtures', 'sample.pdf');
const REPORT_ONLY = process.env.UI_REPORT_ONLY === '1';
app.commandLine.appendSwitch('no-sandbox');
app.disableHardwareAcceleration();
if (process.env.UI_DPR) app.commandLine.appendSwitch('force-device-scale-factor', process.env.UI_DPR);

const V32_ACTS = ["about", "actualSize", "addBookmark", "alignBottom", "alignCenter", "alignLeft", "alignRight", "alignTop", "annotExport", "annotImport", "applyRedact", "autoForm", "autoLinks", "background", "batch", "blank", "calculator", "calibrate", "combine", "compare", "copySel", "copyStyle", "createImages", "createText", "createWeb", "cropRange", "customStamp", "dark", "delann", "deleteBookmark", "deleteRange", "delpage", "distH", "distV", "duplicate", "encrypt", "exportCsv", "exportDocx", "exportHtml", "exportImages", "exportPptx", "exportText", "exportXlsx", "extract", "extractImages", "fieldRename", "fitP", "fitW", "flattenAll", "flipAnn", "fonts", "formExport", "formImport", "fullscreen", "gotoform", "headerFooter", "hlSel", "image", "imagesToPdf", "insertFrom", "jsConsole", "loupe", "merge", "movedown", "moveup", "next", "noteSel", "ocr", "ocrRange", "open", "openTab", "optimizeInfo", "pasteStyle", "portfolio", "prefs", "prev", "print", "printBooklet", "printNup", "printPoster", "props", "readAloud", "readStop", "redo", "renameBookmark", "replaceImage", "replacePage", "resetForm", "resizePages", "rotate", "rotateAnn", "rotateRange", "rulers", "sanitize", "save", "saveOptimized", "searchReplace", "sign", "signDigital", "spell", "splitBookmarks", "splitRange", "splitView", "stSel", "transition", "twoPage", "ulSel", "undo", "v3A11y", "v3CliHelp", "v3Clipboard", "v3FdfExport", "v3FdfImport", "v3Grayscale", "v3Labels", "v3Layout", "v3Macro", "v3Markdown", "v3Media", "v3Office", "v3Overlay", "v3PanZoom", "v3PdfA", "v3PdfX", "v3Preflight", "v3Present", "v3Scanner", "v3SendTo", "v3Submit", "v3TabOrder", "v3Threads", "v3Toc", "v3Tsa", "v3Update", "v3VerifySig", "v3Voice", "v3Watch", "v3XfdfImport", "watermark", "zoomIn", "zoomOut"];
const V32_TOOLS = ["arrow", "attachann", "callout", "cloud", "cover", "crop", "editobjects", "edittext", "ellipse", "fieldButton", "fieldCheck", "fieldDropdown", "fieldRadio", "fieldText", "freehand", "hand", "highlight", "line", "link", "measureArea", "measureDist", "measurePerim", "note", "placeholder", "polygon", "polyline", "rect", "redact", "select", "snapshot", "stamp", "strikethrough", "text", "textsel", "typewriter", "underline", "zoomtool"];

let clipboardText = '';
ipcMain.handle('read-file-path', async (_e, p) => fs.existsSync(p)
  ? { name: path.basename(p), path: p, bytes: new Uint8Array(fs.readFileSync(p)) } : null);
ipcMain.handle('store-get', async () => ({}));
ipcMain.handle('store-set', async (_e, d) => d);
ipcMain.handle('read-font', async () => new Uint8Array(fs.readFileSync(path.join(ROOT, 'assets/NotoSansTC-Regular.otf'))));
ipcMain.handle('clipboard-write-text', async (_e, t) => { clipboardText = String(t || ''); return true; });
ipcMain.handle('clipboard-write-image', async () => true);
ipcMain.handle('pending-open', async () => null);
ipcMain.handle('app-version', async () => '5.0.0-test');
let printBytes = null;
ipcMain.handle('print-pdf', async (_e, b) => { printBytes = b; return true; });
/* 列印對話框（#58 改版後）：開啟時先 list-printers 填印表機下拉，
   預設「列印為圖像」送印走 print-html（非舊版 print-pdf）。
   缺 stub 時 list-printers 被 app.js catch 成空清單、print-html 則會讓送印失敗，
   且舊測試用的 input[name=pr-range] 已改為 #pr-range-seg 按鈕，流程在此中斷。 */
ipcMain.handle('list-printers', async () => [
  { name: '測試印表機 A', displayName: '測試印表機 A', isDefault: true, status: 0 },
  { name: '測試印表機 B', displayName: '測試印表機 B', isDefault: false, status: 0 }]);
let printHtmlOpts = null;
ipcMain.handle('print-html', async (_e, opts) => { printHtmlOpts = opts; return true; });
ipcMain.handle('open-image', async () => ({ name: 'ocr-chinese.png', dataUrl: 'data:image/png;base64,' + fs.readFileSync(path.join(ROOT, 'test/fixtures/ocr-chinese.png')).toString('base64') }));
for (const ch of ['open-pdf','open-files','save-pdf','save-file','choose-folder',
  'save-to-folder','open-external','url-to-pdf','encrypt-pdf','sign-pdf',
  'clipboard-read','office-to-pdf','scanner-list','scanner-scan','verify-signatures',
  'tsa-request','open-app-folder','watch-folder-start','watch-folder-stop','read-icc','check-update',
  'rust-engine','web-search','email-document','save-overwrite','html-to-pdf','open-folder',
  'llm-chat','llm-test','model-search','model-files','model-download','model-cancel',
  'model-list','model-start','model-stop','model-delete','model-status','model-runtime-install',
  'ocr-start','ocr-recognize','ocr-cancel']) {
  ipcMain.handle(ch, async () => null);
}

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok: !!ok, detail });
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? ' — ' + detail : ''));
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

app.whenReady().then(async () => {
  const shot = process.env.SHELL_SCREENSHOT === '1';
  const win = new BrowserWindow({
    width: shot ? 1920 : 1500, height: shot ? 1080 : 950, show: true,
    webPreferences: { preload: path.join(ROOT, 'src/preload.js'), contextIsolation: true, nodeIntegration: false }
  });
  const consoleErrors = [];
  win.webContents.on('console-message', (_e, level, message) => {
    if (level >= 3) consoleErrors.push(message);
  });
  win.webContents.on('render-process-gone', (_e, d) => consoleErrors.push('render-process-gone ' + JSON.stringify(d)));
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
    mouse('mouseDown', x, y, extra); await sleep(70); mouse('mouseUp', x, y, extra); await sleep(320);
  }
  async function drag(x1, y1, x2, y2, steps = 12, extra = {}) {
    mouse('mouseDown', x1, y1, extra);
    for (let i = 1; i <= steps; i++) {
      mouse('mouseMove', x1 + (x2 - x1) * i / steps, y1 + (y2 - y1) * i / steps,
        Object.assign({ buttons: 1 }, extra));
      await sleep(25);
    }
    mouse('mouseUp', x2, y2, extra);
    await sleep(350);
  }
  async function key(keyCode, modifiers = []) {
    wc.sendInputEvent({ type: 'keyDown', keyCode, modifiers });
    if (keyCode === 'Enter') wc.sendInputEvent({ type: 'char', keyCode: '\r' });
    wc.sendInputEvent({ type: 'keyUp', keyCode, modifiers });
    await sleep(220);
  }
  const center = sel => ev(`(() => { const el = document.querySelector(${JSON.stringify(sel)});
    if (!el) return null; const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height }; })()`);
  async function clickSel(sel, extra = {}) {
    const c = await center(sel);
    if (!c) throw new Error('找不到元素 ' + sel);
    await click(c.x, c.y, extra);
    return c;
  }
  async function clickSplitArrow(panel, label) {
    const c = await ev(`(() => {
      const splits = Array.from(document.querySelectorAll('.panel[data-panel="${panel}"] .split'));
      const sp = splits.find(x => x.querySelector('.rb-label')?.textContent.trim() === ${JSON.stringify('LABEL')});
      if (!sp) return null;
      sp.scrollIntoView({ inline: 'center', block: 'nearest' });
      const r = sp.querySelector('.split-arrow').getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    })()`.replace('LABEL', label));
    if (!c) throw new Error('找不到下拉 ' + label);
    await click(c.x, c.y);
  }
  async function clickMenuItem(label) {
    const c = await ev(`(() => {
      const items = Array.from(document.querySelectorAll('.split-menu:not([hidden]) .split-item'));
      const it = items.find(x => x.textContent.trim() === ${JSON.stringify('LABEL')});
      if (!it) return null;
      const r = it.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    })()`.replace('LABEL', label));
    if (!c) throw new Error('找不到選單項目 ' + label);
    await click(c.x, c.y);
  }
  const pdfClient = (x, y) => ev(`(() => {
    const r = document.querySelector('#overlay').getBoundingClientRect();
    const v = window.AppBridge.pdfToView(${x}, ${y});
    return { x: r.left + v[0], y: r.top + v[1] };
  })()`);
  async function openDoc(newTab) {
    await ev(`(async () => {
      const f = await window.api.readFilePath(${JSON.stringify(TEST_PDF)});
      await window.AppBridge.openDocument(f.name, f.bytes, f.path, ${!!newTab});
    })()`);
    await waitFor('window.AppBridge.pages.length === 2');
    await sleep(600);
  }

  try {
    check('AppBridge 載入', await waitFor('!!window.AppBridge'));

    /* ===== 無文件：分頁順序/盤點 ===== */
    const tabLabels = await ev(`Array.from(document.querySelectorAll('#tabs .tab:not(.ctx)'))
      .map(t => t.textContent.trim())`);
    check('14 分頁標籤+快速鍵（wang 截圖 13 分頁 + v10 AI 分頁）', JSON.stringify(tabLabels) === JSON.stringify(
      ['檔案（F）','首頁（H）','視圖（V）','註解（C）','保護（P）','表單（F）','組織（O）','轉換（C）','分享（S）','重新檢視（R）','輔助功能（A）','書籤','幫助（H）','AI（I）']),
      tabLabels.join('/'));
    const inv = await ev(`(() => {
      const acts = new Set(), tools = new Set();
      document.querySelectorAll('[data-act]').forEach(b => acts.add(b.dataset.act));
      document.querySelectorAll('[data-tool]').forEach(b => tools.add(b.dataset.tool));
      return { acts: [...acts], tools: [...tools],
        actBtns: document.querySelectorAll('[data-act]').length,
        toolBtns: document.querySelectorAll('[data-tool]').length,
        emoji: /[\\u{1F300}-\\u{1FAFF}\\u{2600}-\\u{27BF}]/u.test(
          document.querySelector('#ribbon').textContent) };
    })()`);
    const missingActs = V32_ACTS.filter(a => !inv.acts.includes(a));
    const missingTools = V32_TOOLS.filter(t => !inv.tools.includes(t));
    check('按鈕盤點 data-act 全保留+v5 條碼+v6 25 項+v7 批次填入+v8 6 項+v9 7 項+v10 AI 8 項', missingActs.length === 0 && inv.acts.length >= 192 && inv.acts.includes('twoPageCover') && inv.acts.includes('splitOrient') && inv.acts.includes('barcode') && inv.acts.includes('v6BmFromHeadings') && inv.acts.includes('v8ActionWizard') && inv.acts.includes('v8SaveOverwrite') && inv.acts.includes('v9Email') && inv.acts.includes('v9Icc') && inv.acts.includes('v9Shortcuts') && inv.acts.includes('v10SummarizeDoc') && inv.acts.includes('v10TranslateSelection') && inv.acts.includes('v10AiTest') && inv.acts.includes('imageEditor') && inv.acts.includes('initialView') && inv.acts.includes('articleThreads') && inv.acts.includes('portfolioPrint'),
      'unique=' + inv.acts.length + ' buttons=' + inv.actBtns + ' missing=' + missingActs.join(','));
    check('按鈕盤點 data-tool 全保留+v7 清單/簽名欄位+v9 校對/自由螢光', missingTools.length === 0 && inv.tools.length >= 45 && inv.tools.includes('editannot') && inv.tools.includes('proofInsert') && inv.tools.includes('freehighlight'),
      'unique=' + inv.tools.length + ' buttons=' + inv.toolBtns + ' missing=' + missingTools.join(','));
    check('ribbon 無 emoji 圖示', !inv.emoji);
    check('情境分頁預設隱藏', await ev(`Array.from(document.querySelectorAll('.tab.ctx'))
      .every(t => t.hidden)`));

    const homeGroups = await ev(`Array.from(document.querySelectorAll(
      '.panel[data-panel="home"] .glabel')).map(g => g.textContent.trim())`);
    /* v4.1 依 wang 截圖首頁原有「頁面/傳送」群組；v12.4 功能選單重新分類（#57，
       見 docs-menu-inventory.md）刻意合併重複入口：頁面操作以組織頁籤為唯一入口、
       傳送留分享頁籤與快速存取，首頁不再重複。故期望更新為現行刻意設計，
       並在下一項斷言被移走的功能仍可達（不是空殼、不是遺失）。 */
    check('首頁群組順序（快照/縮放排版：尋找獨立群組）', JSON.stringify(homeGroups) === JSON.stringify(
      ['工具','尋找','快照','縮放','編輯','註解','圖章']), homeGroups.join('/'));
    check('快照/縮放排版：整頁快照大按鈕+縮放三顆標籤、無單頁/雙頁/連續', await ev(`(() => {
      const home = document.querySelector('.panel[data-panel="home"]');
      const zoomLabels = Array.from(home.querySelectorAll('.zoom-fit .rb-label'))
        .map(g => g.textContent.trim());
      const homeActs = Array.from(home.querySelectorAll('[data-act]')).map(b => b.dataset.act);
      const viewActs = Array.from(document.querySelectorAll(
        '.panel[data-panel="view"] [data-act]')).map(b => b.dataset.act);
      return !!home.querySelector('.rb-lg[data-act="snapshotPage"]') &&
        JSON.stringify(zoomLabels) === JSON.stringify(['適應頁面','適應寬度','實際大小']) &&
        !homeActs.includes('twoPage') && !homeActs.includes('scrollPage') &&
        viewActs.includes('twoPage') && viewActs.includes('scrollPage') &&
        !!document.querySelector('#sb-single') && !!document.querySelector('#sb-two') &&
        !!document.querySelector('#sb-scroll');
    })()`));
    check('頁面/傳送功能仍可達（組織頁面群組/分享傳送群組/快速存取傳送）', await ev(`(() => {
      const orgGroups = Array.from(document.querySelectorAll(
        '.panel[data-panel="organize"] .glabel')).map(g => g.textContent.trim());
      const shareGroups = Array.from(document.querySelectorAll(
        '.panel[data-panel="share"] .glabel')).map(g => g.textContent.trim());
      const orgActs = Array.from(document.querySelectorAll(
        '.panel[data-panel="organize"] [data-act]')).map(b => b.dataset.act);
      return orgGroups.includes('頁面') &&
        ['rotate','blank','delpage','merge','extract','insertFrom','splitRange']
          .every(a => orgActs.includes(a)) &&
        shareGroups.includes('傳送') &&
        !!document.querySelector('.panel[data-panel="share"] [data-act="v3SendTo"]') &&
        !!document.querySelector('#quick-access [data-act="v3SendTo"]');
    })()`));
    const editLabels = await ev(`Array.from(document.querySelectorAll(
      '.panel[data-panel="home"] .group:nth-child(5) .split .rb-lg .rb-label'))
      .map(g => g.textContent.trim())`);
    check('編輯群組：編輯文字/所有內容/文字元件/圖像/形狀/選擇',
      JSON.stringify(editLabels) === JSON.stringify(
        ['編輯文字','所有內容','文字元件','圖像','形狀','選擇']), editLabels.join('/'));
    check('圖像/形狀為大按鈕+下拉箭頭', await ev(`(() => {
      const splits = Array.from(document.querySelectorAll('.panel[data-panel="home"] .split'));
      const find = (label) => splits.find(sp =>
        sp.querySelector('.rb-label')?.textContent.trim() === label);
      return ['圖像','形狀'].every(label => {
        const sp = find(label);
        return sp && sp.querySelector('.rb-lg') && sp.querySelector('.split-arrow') &&
          sp.querySelectorAll('.split-item').length >= 4;
      });
    })()`));
    check('情境分頁標籤手工具/格式', await ev(
      `Array.from(document.querySelectorAll('.tab.ctx')).map(t => t.textContent.trim()).join('/') === '手工具/格式'`));
    check('快速啟動標籤 Ctrl+.', await ev(
      `document.querySelector('#ql-input').placeholder.includes('Ctrl+.')`));
    check('尋找/搜尋按鈕在分頁列右側', await ev(
      `!!document.querySelector('#ribbon-find') && !!document.querySelector('#ribbon-search') &&
       document.querySelector('#ribbon-search').textContent.includes('搜尋（O）')`));
    await key('.', ['control']);
    check('Ctrl+. 聚焦快速啟動', await ev(`document.activeElement.id === 'ql-input'`));
    await key('Escape');
    await ev(`document.querySelector('#ql-input').blur()`);
    await key('v', ['alt']);
    check('Alt+V 切到視圖分頁', await ev(
      `document.querySelector('.panel.active').dataset.panel === 'view'`));
    await key('h', ['alt']);
    check('Alt+H 切回首頁分頁', await ev(
      `document.querySelector('.panel.active').dataset.panel === 'home'`));
    await clickSel('#ribbon-search');
    check('搜尋按鈕開啟搜尋窗格', await ev(
      `document.querySelector('#side-search').classList.contains('active')`));

    /* ===== 分頁切換（真實點擊） ===== */
    let switchOk = true, switchDetail = '';
    for (const id of ['view','comment','protect','form','organize','convert','share',
                      'review','access','bookmarks','help','ai','home']) {
      await clickSel('.tab[data-tab="' + id + '"]');
      const ok = await ev(`document.querySelector('.panel.active')?.dataset.panel === '${id}' &&
        document.querySelector('.tab[data-tab="${id}"]').classList.contains('active')`);
      if (!ok) { switchOk = false; switchDetail += id + ' '; }
    }
    check('13 個功能分頁逐一點擊切換（含 AI）', switchOk, switchDetail || '全部面板正確啟用');

    /* ===== 檔案後台 ===== */
    await clickSel('.tab-file');
    check('點「檔案」開啟後台', await ev(`!document.querySelector('#backstage').hidden`));
    await clickSel('#bs-nav .bs-item[data-bs="create"]');
    check('後台切到「新建」頁', await ev(
      `document.querySelector('.bs-page[data-bs-page="create"]').classList.contains('active')`));
    await key('Escape');
    check('Esc 關閉後台', await ev(`document.querySelector('#backstage').hidden`));
    await clickSel('.tab-file');
    await clickSel('#bs-back');
    check('返回鈕關閉後台', await ev(`document.querySelector('#backstage').hidden`));

    /* ===== Ribbon 收合 ===== */
    await clickSel('#ribbon-collapse');
    check('收合鈕收合功能區', await ev(
      `document.body.classList.contains('ribbon-collapsed') &&
       getComputedStyle(document.querySelector('.panel.active')).display === 'none'`));
    await clickSel('.tab[data-tab="view"]');
    check('收合時點分頁展開並切換', await ev(
      `!document.body.classList.contains('ribbon-collapsed') &&
       document.querySelector('.panel.active').dataset.panel === 'view'`));
    const homeC = await center('.tab[data-tab="home"]');
    await click(homeC.x, homeC.y);
    mouse('mouseDown', homeC.x, homeC.y, { clickCount: 2 });
    mouse('mouseUp', homeC.x, homeC.y, { clickCount: 2 });
    await sleep(350);
    check('連點分頁收合功能區', await ev(`document.body.classList.contains('ribbon-collapsed')`));
    await clickSel('#ribbon-collapse');

    /* ===== 分割按鈕選單 ===== */
    await clickSel('.tab[data-tab="convert"]');
    await clickSel('.panel[data-panel="convert"] .split-arrow');
    check('分割按鈕開啟選單', await ev(
      `Array.from(document.querySelectorAll('.split-menu')).some(m => !m.hidden)`));
    await clickSel('.split-menu:not([hidden]) .split-item[data-act="createText"]');
    await sleep(400);
    check('分割選單項目可執行（建立文字對話框）', await ev(
      `!document.querySelector('#modal-back').hidden &&
       Array.from(document.querySelectorAll('.split-menu')).every(m => m.hidden)`));
    await clickSel('#modal-cancel');

    /* ===== 左窗格圖示列 ===== */
    const railCases = [['outline','side-outline'],['annots','side-annots'],['search','side-search'],
      ['form','side-form'],['ocr','side-ocr'],['compare','side-compare'],['attach','side-attach'],
      ['thumbs','side-thumbs']];
    let railOk = true, railDetail = '';
    for (const [side, paneId] of railCases) {
      await ev(`document.querySelectorAll('#side-tabs button[data-side="${side}"]')[0].scrollIntoView()`);
      await clickSel('#side-tabs button[data-side="' + side + '"]');
      const ok = await ev(`document.querySelector('#${paneId}').classList.contains('active')`);
      if (!ok) { railOk = false; railDetail += side + ' '; }
    }
    check('窗格圖示列逐一切換', railOk, railDetail || '8 個窗格正確');
    check('窗格標題同步', await ev(
      `document.querySelector('#pane-title').textContent === '縮圖'`));
    const w0 = await ev(`document.querySelector('#side-body').getBoundingClientRect().width`);
    const rz = await center('#side-resize');
    await drag(rz.x, rz.y, rz.x + 70, rz.y, 10);
    const w1 = await ev(`document.querySelector('#side-body').getBoundingClientRect().width`);
    check('拖曳窗格分隔線調整寬度', w1 > w0 + 40, Math.round(w0) + ' -> ' + Math.round(w1));
    await clickSel('#pane-close');
    check('關閉窗格只留圖示列', await ev(
      `document.querySelector('#sidebar').classList.contains('pane-collapsed') &&
       getComputedStyle(document.querySelector('#side-body')).display === 'none'`));
    await clickSel('#side-tabs button[data-side="thumbs"]');
    check('點圖示列重新展開窗格', await ev(
      `!document.querySelector('#sidebar').classList.contains('pane-collapsed')`));

    /* ===== 開啟文件：狀態列 ===== */
    await openDoc(false);
    check('文件分頁出現', await ev(`document.querySelectorAll('#doctabs .doctab').length === 1`));
    await ev(`window.AppBridge.setScale(1)`);
    await sleep(500);
    await clickSel('footer [data-act="next"]');
    check('狀態列下一頁', await ev(`window.AppBridge.current === 1 &&
      document.querySelector('#page-input').value === '2'`));
    await clickSel('#btn-first');
    check('狀態列第一頁', await ev(`window.AppBridge.current === 0`));
    await clickSel('#btn-last');
    check('狀態列最後一頁', await ev(`window.AppBridge.current === 1`));
    await clickSel('footer [data-act="prev"]');
    const pi = await center('#page-input');
    await click(pi.x, pi.y);
    await key('a', ['control']);
    wc.sendInputEvent({ type: 'char', keyCode: '2' });
    await key('Enter');
    check('頁碼框輸入跳頁', await ev(`window.AppBridge.current === 1`));
    await clickSel('#btn-first');
    const s0 = await ev(`window.AppBridge.scale`);
    const sl = await ev(`(() => { const r = document.querySelector('#zoom-slider').getBoundingClientRect();
      return { x: r.left + r.width * 0.72, y: r.top + r.height / 2 }; })()`);
    await click(sl.x, sl.y);
    await sleep(600);
    const s1 = await ev(`window.AppBridge.scale`);
    check('縮放滑桿拖曳/點選改變倍率', s1 > s0 + 0.3, s0.toFixed(2) + ' -> ' + s1.toFixed(2));
    await clickSel('footer [data-act="fitP"]');
    await sleep(500);
    check('狀態列符合頁面', await ev(`document.querySelector('#zoom-label').textContent.includes('%')`),
      await ev(`document.querySelector('#zoom-label').textContent`));

    /* ===== 圖像下拉：插入圖片→放置→拖曳→拉角縮放 ===== */
    await clickSel('.tab[data-tab="home"]');
    await ev(`window.AppBridge.setScale(1);
      document.querySelector('#viewer-wrap').scrollTop = 0;
      document.querySelector('#viewer-wrap').scrollLeft = 0;`);
    await sleep(600);
    await clickSplitArrow('home', '圖像');
    check('圖像下拉選單項目', await ev(`(() => {
      const t = document.querySelector('.split-menu:not([hidden])')?.textContent || '';
      return ['插入圖片','編輯既有圖片','擷取頁面圖片','替換圖片'].every(x => t.includes(x));
    })()`));
    await clickMenuItem('插入圖片');
    await sleep(500);
    let pt = await pdfClient(300, 300);
    await click(pt.x, pt.y);
    await sleep(400);
    const imgAnn = await ev(`(() => { const a = window.AppBridge.pages[0].anns
      .find(x => x.type === 'image'); return a ? { x: a.x, y: a.y, w: a.w, h: a.h } : null; })()`);
    check('圖像→插入圖片放置到頁面', !!imgAnn, JSON.stringify(imgAnn));
    if (imgAnn) {
      const c0 = await pdfClient(imgAnn.x + imgAnn.w / 2, imgAnn.y + imgAnn.h / 2);
      await drag(c0.x, c0.y, c0.x + 45, c0.y - 30, 12);
      const img2 = await ev(`(() => { const a = window.AppBridge.pages[0].anns
        .find(x => x.type === 'image'); return { x: a.x, y: a.y, w: a.w, h: a.h }; })()`);
      check('插入圖片可拖曳移動', Math.abs(img2.x - imgAnn.x) > 20, JSON.stringify(img2));
      const corner = await pdfClient(img2.x + img2.w, img2.y);
      await drag(corner.x, corner.y, corner.x + 50, corner.y + 30, 12);
      const img3 = await ev(`(() => { const a = window.AppBridge.pages[0].anns
        .find(x => x.type === 'image'); return { x: a.x, y: a.y, w: a.w, h: a.h }; })()`);
      check('插入圖片可拉角縮放', Math.abs(img3.w - img2.w) > 15,
        'w ' + Math.round(img2.w) + ' -> ' + Math.round(img3.w));
    }
    await key('Escape');

    /* ===== 形狀下拉：橢圓/箭頭→端點拖曳 ===== */
    await clickSplitArrow('home', '形狀');
    check('形狀下拉選單項目', await ev(`(() => {
      const t = document.querySelector('.split-menu:not([hidden])')?.textContent || '';
      return ['矩形','橢圓形','直線','箭頭','多邊形','折線','雲朵','手繪','編輯既有形狀註解']
        .every(x => t.includes(x));
    })()`));
    await clickMenuItem('橢圓形');
    check('形狀→橢圓形工具', await ev(`window.AppBridge.tool === 'ellipse'`));
    let q1 = await pdfClient(120, 560), q2 = await pdfClient(240, 500);
    await drag(q1.x, q1.y, q2.x, q2.y, 12);
    check('橢圓形註解建立', await ev(
      `window.AppBridge.pages[0].anns.some(a => a.type === 'ellipse')`));
    await clickSplitArrow('home', '形狀');
    await clickMenuItem('箭頭');
    q1 = await pdfClient(320, 560); q2 = await pdfClient(470, 500);
    await drag(q1.x, q1.y, q2.x, q2.y, 12);
    const arrow0 = await ev(`(() => { const a = window.AppBridge.pages[0].anns
      .find(x => x.type === 'arrow'); return a ? JSON.parse(JSON.stringify(a.points)) : null; })()`);
    check('箭頭註解建立', !!arrow0, JSON.stringify(arrow0));
    if (arrow0) {
      await ev(`window.AppBridge.setTool('select')`);
      const mid = await pdfClient((arrow0[0][0] + arrow0[1][0]) / 2, (arrow0[0][1] + arrow0[1][1]) / 2);
      await click(mid.x, mid.y);
      const end = await pdfClient(arrow0[1][0], arrow0[1][1]);
      await drag(end.x, end.y, end.x + 40, end.y - 35, 12);
      const arrow1 = await ev(`(() => { const a = window.AppBridge.pages[0].anns
        .find(x => x.type === 'arrow'); return JSON.parse(JSON.stringify(a.points)); })()`);
      check('箭頭端點可拖曳', Math.abs(arrow1[1][0] - arrow0[1][0]) > 15 ||
        Math.abs(arrow1[1][1] - arrow0[1][1]) > 15, JSON.stringify(arrow1));
    }
    await key('Escape');
    await ev(`window.AppBridge.setTool('select')`);

    /* ===== 快速啟動 ===== */
    await clickSel('#ql-input');
    for (const ch of '符合寬度') { wc.sendInputEvent({ type: 'char', keyCode: ch }); await sleep(60); }
    await sleep(350);
    check('快速啟動搜尋出命令', await ev(
      `!document.querySelector('#ql-list').hidden &&
       document.querySelector('#ql-list').textContent.includes('符合寬度')`));
    const beforeFitW = await ev(`window.AppBridge.scale`);
    await key('Enter');
    await sleep(600);
    check('快速啟動 Enter 執行命令', await ev(
      `document.querySelector('#status-msg').textContent.includes('快速啟動')`),
      'scale ' + beforeFitW.toFixed(2) + ' -> ' + (await ev(`window.AppBridge.scale`)).toFixed(2));
    await clickSel('#ql-input');
    for (const ch of '矩形') { wc.sendInputEvent({ type: 'char', keyCode: ch }); await sleep(60); }
    await sleep(350);
    await key('Enter');
    check('快速啟動切換工具（矩形）', await ev(`window.AppBridge.tool === 'rect'`));

    /* ===== 情境分頁：註解 ===== */
    await ev(`window.AppBridge.setScale(1)`);
    await sleep(600);
    await ev(`document.querySelector('#viewer-wrap').scrollTop = 0;
              document.querySelector('#viewer-wrap').scrollLeft = 0;`);
    await sleep(200);
    let p1 = await pdfClient(150, 500), p2 = await pdfClient(280, 430);
    await drag(p1.x, p1.y, p2.x, p2.y, 12);
    check('矩形註解建立', await ev(
      `window.AppBridge.pages[0].anns.some(a => a.type === 'rect')`));
    await clickSel('.tab[data-tab="home"]');
    await clickSel('.panel[data-panel="home"] [data-tool="select"]');
    const pc = await pdfClient(215, 465);
    await click(pc.x, pc.y);
    check('選取註解顯示情境分頁', await waitFor(
      `Array.from(document.querySelectorAll('.tab.ctx')).every(t => !t.hidden)`, 4000));
    check('選取註解顯示屬性窗格', await ev(`!document.querySelector('#props').hidden`));
    await clickSel('.tab[data-tab="format"]');
    check('格式情境分頁面板', await ev(
      `document.querySelector('.panel.active').dataset.panel === 'format'`));
    await ev(`(() => { const f = document.querySelector('#fmt-color');
      f.value = '#1565c0'; f.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    check('格式分頁顏色同步到註解樣式', await ev(
      `document.querySelector('#opt-color').value === '#1565c0'`));
    check('格式情境分頁含對齊工具', await ev(
      `!!document.querySelector('.panel[data-panel="format"] [data-act="alignLeft"]')`));
    await clickSel('#props-close');
    check('屬性窗格關閉鈕', await ev(`document.querySelector('#props').hidden`));
    await key('Escape');
    check('取消選取隱藏情境分頁', await waitFor(
      `Array.from(document.querySelectorAll('.tab.ctx')).every(t => t.hidden)`, 4000));

    /* ===== 情境分頁：圖片物件 ===== */
    await ev(`window.AppBridge.setTool('editobjects')`);
    const imgPt = await pdfClient(160, 390);
    await click(imgPt.x, imgPt.y);
    await sleep(500);
    const imgSel = await ev(`window.AppBridge.selectedId != null`);
    check('選取圖片顯示情境分頁', imgSel && await waitFor(
      `Array.from(document.querySelectorAll('.tab.ctx')).every(t => !t.hidden)`, 4000),
      'selectedId=' + await ev(`window.AppBridge.selectedId`));
    await key('Escape');
    await sleep(400);

    /* ===== 情境分頁：表單欄位 ===== */
    await clickSel('.tab[data-tab="form"]');
    await clickSel('.panel[data-panel="form"] [data-tool="fieldText"]');
    await ev(`document.querySelector('#viewer-wrap').scrollTop = 0;
              document.querySelector('#viewer-wrap').scrollLeft = 0;`);
    await sleep(200);
    p1 = await pdfClient(380, 640); p2 = await pdfClient(540, 612);
    await drag(p1.x, p1.y, p2.x, p2.y, 12);
    await waitFor(`!document.querySelector('#modal-back').hidden`, 5000);
    await clickSel('#modal-ok');
    await sleep(400);
    check('文字欄位建立', await ev(
      `window.AppBridge.pages[0].anns.some(a => a.type === 'formfield')`),
      await ev(`'tool=' + window.AppBridge.tool + ' anns=' +
        window.AppBridge.pages[0].anns.map(a => a.type).join(',') +
        ' modal=' + document.querySelector('#modal-back').hidden +
        ' status=' + document.querySelector('#status-msg').textContent`));
    await ev(`window.AppBridge.setTool('select')`);
    const fc = await pdfClient(460, 626);
    await click(fc.x, fc.y);
    check('選取表單欄位顯示情境分頁+屬性', await waitFor(
      `Array.from(document.querySelectorAll('.tab.ctx')).every(t => !t.hidden) &&
       !document.querySelector('#props').hidden`, 4000));
    await key('Escape');
    await sleep(400);

    /* ===== 參考快捷鍵 ===== */
    const shortcutCases = [['b','side-outline'],['t','side-thumbs'],['m','side-annots'],
      ['i','side-form'],['l','side-attach']];
    let scOk = true, scDetail = '';
    for (const [k, paneId] of shortcutCases) {
      await key(k, ['control']);
      const ok = await ev(`document.querySelector('#${paneId}').classList.contains('active')`);
      if (!ok) { scOk = false; scDetail += 'Ctrl+' + k.toUpperCase() + ' '; }
    }
    check('Ctrl+B/T/M/I/L 窗格快捷鍵', scOk, scDetail || '全部正確');
    await key('0', ['control']);
    await sleep(500);
    const fitScale = await ev(`window.AppBridge.scale`);
    await key('1', ['control']);
    await sleep(500);
    check('Ctrl+0 符合頁面 / Ctrl+1 實際大小',
      Math.abs((await ev(`window.AppBridge.scale`)) - 1) < 0.01,
      'fit=' + fitScale.toFixed(2));
    await key('N', ['control', 'shift']);
    check('Ctrl+Shift+N 聚焦頁碼框', await ev(
      `document.activeElement.id === 'page-input'`));
    await key('Escape');
    await ev(`document.querySelector('#page-input').blur()`);
    await key('F3');
    check('F3 開啟搜尋窗格', await ev(
      `document.querySelector('#side-search').classList.contains('active')`));

    /* ===== v5 條碼加入 ===== */
    await clickSel('.tab[data-tab="comment"]');
    await clickSel('.panel[data-panel="comment"] [data-act="barcode"]');
    await waitFor(`!document.querySelector('#modal-back').hidden`, 5000);
    await ev(`document.querySelector('#bc-text').value = 'https://example.com'`);
    await clickSel('#modal-ok');
    await sleep(400);
    check('條碼/QR 加入頁面', await ev(
      `window.AppBridge.pages[window.AppBridge.current].anns.some(a => a.type === 'barcode' && a.format === 'qr')`));

    /* ===== 列印對話框（#58 程式內列印） ===== */
    await ev(`document.querySelector('#quick-access [data-act="print"]').click()`);
    await waitFor(`!document.querySelector('#modal-back').hidden`, 5000);
    check('列印對話框欄位（印表機/份數/範圍/子集/縮放/紙張）', await ev(
      `['pr-printer','pr-copies','pr-collate','pr-custom','pr-subset','pr-reverse','pr-type','pr-zoom','pr-paper','pr-orient','pr-gray']
        .every(id => document.getElementById(id))`));
    check('印表機下拉由 list-printers 填入且預設選取', await ev(
      `document.querySelector('#pr-printer').value === '測試印表機 A' &&
       document.querySelector('#pr-printer').options.length === 2`));
    /* 自定義範圍第 1 頁、份數 2：份數由 printPlan 展開成 2 張紙，
       下游 print-html 的 copies 固定 1 避免重複乘份數。 */
    await ev(`document.querySelector('#pr-copies').value = '2';
      document.querySelector('#pr-range-seg button[data-v="custom"]').click();
      const c = document.querySelector('#pr-custom');
      c.value = '1'; c.dispatchEvent(new Event('input', { bubbles: true }));`);
    await sleep(400);
    await clickSel('#modal-ok');
    for (let i = 0; i < 100 && !printHtmlOpts && !printBytes; i++) await sleep(150);
    const printImgs = printHtmlOpts && printHtmlOpts.html
      ? (printHtmlOpts.html.match(/<img /g) || []).length : 0;
    check('列印送出（圖像路徑 print-html，1 頁 x 2 份 = 2 張）',
      !!printHtmlOpts && printImgs === 2 &&
        printHtmlOpts.printer === '測試印表機 A' && printHtmlOpts.copies === 1,
      printHtmlOpts ? 'imgs=' + printImgs + ' printer=' + printHtmlOpts.printer +
        ' copies=' + printHtmlOpts.copies + ' html=' + printHtmlOpts.html.length + ' chars'
        : 'printHtml=null printPdf=' + (printBytes ? printBytes.length + ' bytes' : 'null'));

    /* ===== 文件分頁：第二份/切換/右鍵/Ctrl+Tab/關閉 ===== */
    await openDoc(true);
    check('第二份文件分頁', await ev(`document.querySelectorAll('#doctabs .doctab').length === 2`));
    const tab0 = await ev(`(() => { const r = document.querySelectorAll('#doctabs .doctab')[0]
      .getBoundingClientRect(); return { x: r.left + 30, y: r.top + r.height / 2 }; })()`);
    await click(tab0.x, tab0.y);
    check('點文件分頁切換', await ev(`window.AppBridge.activeDoc === 0`));
    await key('Tab', ['control']);
    check('Ctrl+Tab 切換文件', await ev(`window.AppBridge.activeDoc === 1`));
    const tab1 = await ev(`(() => { const r = document.querySelectorAll('#doctabs .doctab')[1]
      .getBoundingClientRect(); return { x: r.left + 30, y: r.top + r.height / 2 }; })()`);
    mouse('mouseDown', tab1.x, tab1.y, { button: 'right' });
    mouse('mouseUp', tab1.x, tab1.y, { button: 'right' });
    await sleep(400);
    check('文件分頁右鍵選單', await ev(`!document.querySelector('#ctx-menu').hidden &&
      document.querySelector('#ctx-menu').textContent.includes('關閉其他分頁')`));
    await clickSel('#ctx-menu [data-ctx="copyPath"]');
    check('右鍵複製檔案路徑', clipboardText === TEST_PDF, clipboardText);
    mouse('mouseDown', tab1.x, tab1.y, { button: 'right' });
    mouse('mouseUp', tab1.x, tab1.y, { button: 'right' });
    await sleep(400);
    await clickSel('#ctx-menu [data-ctx="closeOthers"]');
    check('右鍵關閉其他分頁', await waitFor(
      `document.querySelectorAll('#doctabs .doctab').length === 1`, 8000));
    await key('w', ['control']);
    await sleep(500);
    check('Ctrl+W 關閉文件（確認對話框）', await ev(
      `!document.querySelector('#modal-back').hidden`));
    await clickSel('#modal-ok');
    check('關閉最後文件回歡迎頁', await waitFor(
      `!document.querySelector('#welcome').hidden &&
       document.querySelectorAll('#doctabs .doctab').length === 0`, 6000));

    /* ===== 截圖（選用） ===== */
    if (shot) {
      await openDoc(false);
      await ev(`window.AppBridge.setScale(1.1)`);
      await clickSel('#side-tabs button[data-side="thumbs"]');
      await clickSel('.tab[data-tab="home"]');
      await sleep(900);
      let img = await wc.capturePage();
      fs.writeFileSync(path.join(ROOT, 'v5-ui-screenshot.png'), img.toPNG());
      await clickSel('.tab-file');
      await clickSel('#bs-nav .bs-item[data-bs="recent"]');
      await sleep(600);
      img = await wc.capturePage();
      fs.writeFileSync(path.join(ROOT, 'v5-backstage-screenshot.png'), img.toPNG());
      check('截圖已存', fs.existsSync(path.join(ROOT, 'v5-ui-screenshot.png')));
    }

    check('console 零錯誤', consoleErrors.length === 0, consoleErrors.slice(0, 3).join(' | '));
  } catch (err) {
    check('測試流程未中斷', false, err.message);
    console.log(err.stack);
  }

  const passed = results.filter(r => r.ok).length;
  console.log('\n介面殼層 UI 測試結果：' + passed + '/' + results.length + ' 通過');
  app.exit(REPORT_ONLY || passed === results.length ? 0 : 1);
});
