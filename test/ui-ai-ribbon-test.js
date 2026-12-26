/* AI 功能列頁籤入口（wang 2026-12-26）UI 實測：上方 AI 功能列 5 頁籤入口＋模型管理入口。
   執行：xvfb-run -a npx electron --no-sandbox test/ui-ai-ribbon-test.js */
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
app.commandLine.appendSwitch('no-sandbox');
app.disableHardwareAcceleration();
let store = {}, clipImage = null, clipRead = { hasImage: false, imageDataUrl: null, text: '' };
ipcMain.handle('store-get', async () => store);
ipcMain.handle('store-set', async (_e, d) => { store = Object.assign({}, store, d); return store; });
ipcMain.handle('read-font', async () => new Uint8Array(fs.readFileSync(path.join(ROOT, 'assets/NotoSansTC-Regular.otf'))));
ipcMain.handle('read-icc', async () => new Uint8Array(fs.readFileSync(path.join(ROOT, 'assets/sRGB.icc'))));
for (const ch of ['open-pdf','open-files','open-external','save-pdf','save-file','choose-folder',
  'encrypt-pdf','sign-pdf','office-to-pdf','scanner-list','scanner-scan','verify-signatures',
  'tsa-request','pending-open','app-version','read-file-path','open-image','save-overwrite',
  'save-to-folder','email-document','url-to-pdf','html-to-pdf','ocr-start','ocr-recognize',
  'ocr-cancel','check-update','open-app-folder','watch-folder-start','watch-folder-stop',
  'rust-engine','llm-chat','llm-test','model-search','model-files','model-download',
  'model-cancel','model-list','model-start','model-stop','model-status',
  'model-runtime-install','list-printers','print-html','print-pdf','decrypt-pdf'])
  ipcMain.handle(ch, async () => null);
ipcMain.handle('clipboard-read', async () => clipRead);
ipcMain.handle('clipboard-write-text', async () => true);
ipcMain.handle('clipboard-write-image', async (_e, d) => { clipImage = d; return true; });
let pass = 0, fail = 0;
const ok = (c, n) => { if (c) { pass++; console.log('  ok', n); } else { fail++; console.log('  FAIL', n); } };
const sleep = ms => new Promise(r => setTimeout(r, ms));
app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: 1600, height: 972, show: true,
    webPreferences: { preload: path.join(ROOT, 'src/preload.js'), contextIsolation: true } });
  const errors = [];
  win.webContents.on('console-message', (_e, level, msg) => { if (level >= 3) errors.push(msg); });
  await win.loadFile(path.join(ROOT, 'src/renderer/index.html'));
  await sleep(1500);
  const js = s => win.webContents.executeJavaScript(s);
  const clickAt = async (sel) => {
    const r = await js(`(()=>{const b=document.querySelector(${JSON.stringify(sel)});
      if(!b) return null; const q=b.getBoundingClientRect();
      return {x:q.left+q.width/2,y:q.top+q.height/2,w:q.width,h:q.height}})()`);
    if (!r || !r.w) return false;
    win.webContents.sendInputEvent({ type: 'mouseDown', x: Math.round(r.x), y: Math.round(r.y), button: 'left', clickCount: 1 });
    win.webContents.sendInputEvent({ type: 'mouseUp', x: Math.round(r.x), y: Math.round(r.y), button: 'left', clickCount: 1 });
    await sleep(600);
    return true;
  };

  const { PDFDocument } = require('pdf-lib');
  const doc = await PDFDocument.create();
  doc.addPage([595, 842]).drawText('Hello AI Ribbon', { x: 50, y: 750, size: 24 });
  const bytes = await doc.save();
  await js(`window.__f = new Uint8Array(${JSON.stringify(Array.from(bytes))})`);
  await js(`window.AppBridge.openDocument('ai-ribbon.pdf', window.__f, null, false)`);
  await sleep(1000);

  /* ---- AI 功能列 5 頁籤入口 ---- */
  // 切到 AI 分頁（真實滑鼠點分頁籤）
  const tabClicked = await clickAt('[data-panel-tab="ai"], .ribbon-tab[data-panel="ai"], [data-ribbon="ai"]');
  if (!tabClicked) {
    // 後備：找文字為 AI 的分頁籤
    await js(`(()=>{const t=[...document.querySelectorAll('button')].find(b=>/^AI/.test(b.textContent.trim())&&b.closest('#ribbon-tabs,.ribbon-tabs,#tabs')); if(t)t.click(); return !!t})()`);
    await sleep(500);
  }
  const aiPanelVisible = await js(`(()=>{const p=document.querySelector('[data-panel="ai"]');
    return !!p && p.offsetParent!==null})()`);
  ok(aiPanelVisible, 'AI 功能列面板可見');
  // 預填內容，切換不得遺失
  await js(`window.V10UI.openAiPane(); document.getElementById('ai-result').value='保留測試內容';
    document.getElementById('ai-chat-input').value='保留問題'; true`);
  await sleep(400);
  const tabs = [
    ['v10AiTabModel', 'model'], ['v10AiTabSummary', 'summary'], ['v10AiTabChat', 'chat'],
    ['v10AiTabAgent', 'agent'], ['v10AiTabTranslate', 'translate']];
  for (const [act, name] of tabs) {
    const sel = `[data-panel="ai"] [data-act="${act}"]`;
    const exists = await js(`!!document.querySelector(${JSON.stringify(sel)})`);
    ok(exists, 'AI 功能列有 ' + name + ' 入口（' + act + '）');
    if (!exists) continue;
    await clickAt(sel);
    await sleep(500);
    const state = await js(`(()=>{const pane=document.getElementById('side-ai');
      const panel=document.getElementById('ai-tab-${name}');
      const btn=document.getElementById('ai-tabbtn-${name}');
      return {paneHidden: pane ? pane.hidden : null,
        panelHidden: panel ? panel.hidden : null,
        selected: btn ? btn.getAttribute('aria-selected') : null}})()`);
    ok(state.panelHidden === false && state.selected === 'true',
      '點功能列切到 ' + name + ' 頁籤 ' + JSON.stringify(state));
  }
  /* wang 2026-12-26：模型管理也加到 AI 面板群組 */
  const mmSel = '[data-panel="ai"] [data-act="v10ModelManager"]';
  ok(await js(`!!document.querySelector(${JSON.stringify(mmSel)})`), 'AI 面板群組有模型管理入口');
  await clickAt(mmSel);
  await sleep(900);
  const mm = await js(`(()=>{const b=document.getElementById('mm-back');
    const tabs=[...document.querySelectorAll('[data-mm-tab]')].map(x=>x.dataset.mmTab);
    return {hidden: b ? b.hidden : null, tabs}})()`);
  ok(mm.hidden === false, '點模型管理開啟模型管理面板 ' + JSON.stringify(mm));
  ok(['status','mine','recommend','search'].every(x=>mm.tabs.includes(x)),
    '模型管理頁籤齊全 ' + JSON.stringify(mm.tabs));
  await clickAt('#mm-close');
  await sleep(400);
  ok(await js(`document.getElementById('mm-back').hidden`) === true, '模型管理可關閉');
  const kept = await js(`({r:document.getElementById('ai-result').value,
    q:document.getElementById('ai-chat-input').value})`);
  ok(kept.r === '保留測試內容' && kept.q === '保留問題', '切換頁籤內容保留');
  ok(errors.length === 0, 'console error 0' + (errors[0] ? ' ' + errors[0] : ''));
  console.log(`ui-ai-ribbon-test: ${pass} pass, ${fail} fail`);
  app.exit(fail ? 1 : 0);
});
