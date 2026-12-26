/* wang 2026-12-25：AI 模型狀態整塊改成頁籤、頁籤排兩行 UI 實測。
   上方只留一行狀態條，其餘頁籤全高；啟動失敗自動切模型頁籤看錯誤。
   執行：xvfb-run -a npx electron --no-sandbox test/ui-ai-model-tab-test.js */
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
app.commandLine.appendSwitch('no-sandbox');
app.disableHardwareAcceleration();
let pass = 0, fail = 0;
const ok = (c, n) => { if (c) { pass++; console.log('  ok', n); } else { fail++; console.log('  FAIL', n); } };
const sleep = ms => new Promise(r => setTimeout(r, ms));
let store = { prefs: { llmEngine: 'llama', llmLlamaModel: 'model-a.gguf' } };
const models = [{ name: 'model-a.gguf', partial: false, path: 'C:\\models\\model-a.gguf' }];
ipcMain.handle('store-get', async () => store);
ipcMain.handle('store-set', async (_e, d) => { store = Object.assign({}, store, d); return store; });
ipcMain.handle('read-font', async () => new Uint8Array(fs.readFileSync(path.join(ROOT, 'assets/NotoSansTC-Regular.otf'))));
ipcMain.handle('read-icc', async () => new Uint8Array(fs.readFileSync(path.join(ROOT, 'assets/sRGB.icc'))));
for (const ch of ['open-pdf','open-files','save-pdf','save-file','choose-folder','encrypt-pdf',
  'sign-pdf','office-to-pdf','scanner-list','scanner-scan','verify-signatures','tsa-request',
  'pending-open','app-version','read-file-path','open-image','save-overwrite','save-to-folder',
  'email-document','url-to-pdf','html-to-pdf','ocr-start','ocr-recognize','ocr-cancel',
  'check-update','open-app-folder','watch-folder-start','watch-folder-stop','rust-engine',
  'llm-chat','llm-test','model-cancel','model-stop','model-delete','model-runtime-install',
  'list-printers','print-html','print-pdf','clipboard-read','clipboard-write-image',
  'model-search','open-external','open-folder','clipboard-write-text','model-download',
  'model-files'])
  ipcMain.handle(ch, async () => null);
ipcMain.handle('model-list', async () => ({ dir: 'C:\\models', models, recommended: [] }));
/* 真後端啟動前先停舊模型，啟動失敗後 inference 為未啟動；
   mock 照此狀態變化，失敗廣播查到的真相才與斷言一致。 */
let inference = { running: true, kind: 'llama', model: 'model-a.gguf', port: 8080 };
ipcMain.handle('model-status', async () => ({ dir: 'C:\\models',
  inference,
  llamaServer: { found: true, filesOk: true }, ollama: { running: false, models: [] }, gpus: [] }));
ipcMain.handle('model-start', async () => {
  inference = { running: false };
  throw 'llama-server 已結束（exit 1）';
});

app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: 1400, height: 950, show: true,
    webPreferences: { preload: path.join(ROOT, 'src/preload.js'), contextIsolation: true } });
  const errors = [];
  win.webContents.on('console-message', (_e, level, msg) => { if (level >= 3) errors.push(msg); });
  await win.loadFile(path.join(ROOT, 'src/renderer/index.html'));
  await sleep(1500);
  const js = s => win.webContents.executeJavaScript(s);
  await js('window.V10UI.openAiPane();0');
  await sleep(900);

  const lay = await js(`(()=>{const btns=[...document.querySelectorAll('[data-ai-tab]')];
    return {labels:btns.map(b=>b.textContent.trim()),
      tops:btns.map(b=>Math.round(b.getBoundingClientRect().top)),
      widths:btns.map(b=>Math.round(b.getBoundingClientRect().width)),
      modelHidden:document.getElementById('ai-tab-model').hidden,
      summaryHidden:document.getElementById('ai-tab-summary').hidden,
      strip:document.getElementById('ai-strip-text').textContent,
      stripBadge:document.getElementById('ai-strip-badge').textContent,
      stripH:Math.round(document.getElementById('ai-status-strip').getBoundingClientRect().height),
      fixedInModel:!!document.querySelector('#ai-tab-model #ai-fixed-head'),
      startInModel:!!document.querySelector('#ai-tab-model #ai-llama-start')};})()`);
  ok(JSON.stringify(lay.labels) === JSON.stringify(['模型狀態','總結／翻譯','AI 對話','AI Agent','翻譯取代']),
    '5 頁籤含模型狀態：' + lay.labels.join('/'));
  ok(lay.tops[0] === lay.tops[1] && lay.tops[1] === lay.tops[2] &&
     lay.tops[3] === lay.tops[4] && lay.tops[3] > lay.tops[0],
    '頁籤排兩行（3+2）：tops=' + lay.tops.join(','));
  ok(lay.widths[3] > lay.widths[0] && lay.widths[4] > lay.widths[0],
    '第二行兩頁籤較寬排滿：widths=' + lay.widths.join(','));
  ok(lay.modelHidden && !lay.summaryHidden, '預設總結頁籤，模型狀態收起不佔上方');
  ok(lay.strip.includes('model-a.gguf') && lay.stripBadge === '使用中' && lay.stripH <= 48,
    '上方只留一行狀態條：' + lay.strip + '/' + lay.stripBadge + ' h=' + lay.stripH);
  ok(lay.fixedInModel && lay.startInModel, '紅框整塊（引擎/模型/啟動停止）在模型頁籤內');

  await js(`document.querySelector('[data-ai-tab="chat"]').click()`);
  await sleep(300);
  const chat = await js(`({chatHidden:document.getElementById('ai-tab-chat').hidden,
    logMax:getComputedStyle(document.getElementById('ai-chat-log')).maxHeight,
    stripVisible:document.getElementById('ai-status-strip').getBoundingClientRect().height>0})`);
  ok(!chat.chatHidden && chat.stripVisible, 'AI 對話頁籤顯示、狀態條仍一行可見');
  ok(parseInt(chat.logMax) >= 400, '對話回答區加高 max-height=' + chat.logMax);

  await js(`document.getElementById('ai-strip-open').click()`);
  await sleep(300);
  const model = await js(`({hidden:document.getElementById('ai-tab-model').hidden,
    startVisible:document.getElementById('ai-llama-start').getBoundingClientRect().height>0,
    engineVisible:document.getElementById('ai-engine').getBoundingClientRect().height>0,
    current:document.getElementById('ai-current-model').textContent})`);
  ok(!model.hidden && model.startVisible && model.engineVisible && model.current === 'model-a.gguf',
    '點狀態條進模型頁籤，引擎/啟動/目前模型都看得到');

  /* 鍵盤上下鍵在兩行間移動 */
  await js(`document.getElementById('ai-tabbtn-model').focus();
    document.getElementById('ai-tabbtn-model').dispatchEvent(
      new KeyboardEvent('keydown',{key:'ArrowDown',bubbles:true}))`);
  await sleep(200);
  ok(await js(`!document.getElementById('ai-tab-agent').hidden`),
    'ArrowDown 從第一行跳第二行 AI Agent');

  /* 啟動失敗自動切回模型頁籤看錯誤 */
  await js(`document.querySelector('[data-ai-tab="translate"]').click()`);
  await sleep(200);
  await js(`document.getElementById('ai-llama-start').click()`);
  await sleep(900);
  const err = await js(`({modelHidden:document.getElementById('ai-tab-model').hidden,
    errHidden:document.getElementById('ai-error-box').hidden,
    status:document.getElementById('ai-llama-status').textContent,
    stripBadge:document.getElementById('ai-strip-badge').textContent})`);
  ok(!err.modelHidden && !err.errHidden && err.status.includes('啟動失敗'),
    '啟動失敗自動切模型頁籤顯示錯誤：' + err.status.slice(0, 60));
  ok(err.stripBadge === '未啟動', '狀態條同步未啟動（單一狀態來源）');

  ok(errors.length === 0, 'console error 0' + (errors.length ? '：' + errors[0] : ''));
  console.log(`\nui-ai-model-tab: ${pass} PASS, ${fail} FAIL`);
  app.exit(fail ? 1 : 0);
});
