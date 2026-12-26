/* Batch C 介面四件回歸（#137/#139/#144/#145）UI 實測。
   #137 模型面板未開時，下方推論狀態仍隨切換事件更新（不留舊模型）
   #139 最佳化另存兩入口（快速工具列＋檔案選單）點擊立即有回饋並跳流程
   #144 平移縮放預覽隨換頁更新（含註解/翻譯內容），點縮圖跳位
   #145 放大鏡與快照/其他滑鼠工具互斥，切換清覆蓋層
   執行：xvfb-run -a npx electron --no-sandbox test/ui-batch-c-test.js */
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
app.commandLine.appendSwitch('no-sandbox');
app.disableHardwareAcceleration();
let store = { prefs: {} };
let savedPdf = null;
ipcMain.handle('store-get', async () => store);
ipcMain.handle('store-set', async (_e, d) => { store = Object.assign({}, store, d); return store; });
ipcMain.handle('read-font', async () => new Uint8Array(fs.readFileSync(path.join(ROOT, 'assets/NotoSansTC-Regular.otf'))));
ipcMain.handle('read-icc', async () => new Uint8Array(fs.readFileSync(path.join(ROOT, 'assets/sRGB.icc'))));
ipcMain.handle('save-pdf', async (_e, b, n) => { savedPdf = { name: n, len: b.length }; return '/tmp/' + n; });
ipcMain.handle('save-file', async (_e, b, n) => '/tmp/' + n);
ipcMain.handle('clipboard-read', async () => ({ hasImage: false, imageDataUrl: null, text: '' }));
ipcMain.handle('clipboard-write-text', async () => true);
ipcMain.handle('clipboard-write-image', async () => true);
for (const ch of ['open-pdf', 'open-files', 'open-external', 'encrypt-pdf', 'sign-pdf',
  'office-to-pdf', 'scanner-list', 'scanner-scan', 'verify-signatures', 'tsa-request',
  'open-app-folder', 'watch-folder-start', 'watch-folder-stop', 'check-update', 'print-pdf',
  'open-image', 'choose-folder', 'save-to-folder', 'save-overwrite', 'ocr-start',
  'ocr-cancel', 'ocr-recognize', 'url-to-pdf', 'html-to-pdf', 'pending-open', 'app-version',
  'read-file-path', 'email-document', 'rust-engine', 'llm-chat', 'llm-test', 'model-search',
  'model-files', 'model-download', 'model-cancel', 'model-stop',
  'model-runtime-install', 'list-printers', 'print-html'])
  ipcMain.handle(ch, async () => null);
/* 模型啟動失敗廣播測試用：清單有一顆模型、啟動必失敗、後端真相未啟動 */
ipcMain.handle('model-list', async () => ({ dir: '/tmp', recommended: [],
  models: [{ name: 'fail-model.gguf', path: '/tmp/fail-model.gguf', partial: false }] }));
ipcMain.handle('model-status', async () => ({ dir: '/tmp',
  inference: { running: false }, llamaServer: { found: true },
  ollama: { running: false, models: [] }, llamaRuntime: {}, gpus: [] }));
ipcMain.handle('model-start', async () => { throw new Error('測試啟動失敗'); });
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
  const realClick = async (sel) => {
    const r = await js(`(()=>{const el=document.querySelector(${JSON.stringify(sel)});
      if(!el) return null; const b=el.getBoundingClientRect();
      return {x:b.left+b.width/2,y:b.top+b.height/2,w:b.width,h:b.height}})()`);
    if (!r || !r.w) return false;
    win.webContents.sendInputEvent({ type: 'mouseDown', x: Math.round(r.x), y: Math.round(r.y), button: 'left', clickCount: 1 });
    await sleep(60);
    win.webContents.sendInputEvent({ type: 'mouseUp', x: Math.round(r.x), y: Math.round(r.y), button: 'left', clickCount: 1 });
    return true;
  };

  /* 三頁不同顏色，預覽像素可分辨目前頁 */
  const { PDFDocument, rgb } = require('pdf-lib');
  const doc = await PDFDocument.create();
  const colors = [[1, 0, 0], [0, 0.7, 0], [0, 0, 1]];
  for (let i = 0; i < 3; i++) {
    const pg = doc.addPage([595, 842]);
    pg.drawRectangle({ x: 0, y: 0, width: 595, height: 842, color: rgb(...colors[i]) });
    pg.drawText('Page ' + (i + 1), { x: 50, y: 750, size: 24, color: rgb(1, 1, 1) });
  }
  const bytes = await doc.save();
  await js(`window.__f = new Uint8Array(${JSON.stringify(Array.from(bytes))})`);
  await js(`window.AppBridge.openDocument('batch-c.pdf', window.__f, null, false)`);
  await sleep(1200);
  ok(await js(`window.AppBridge.pages.length`) === 3, '開啟三頁文件');

  /* ---------- #137 模型顯示一致 ---------- */
  await js(`(()=>{const el=document.querySelector('#mm-pane-status');
    if(el) el.textContent='本機推論執行中：llama-server（old-model.gguf）';})()`);
  const mmHidden = await js(`(()=>{const p=document.querySelector('#mm-back');
    return !p || p.hidden;})()`);
  ok(mmHidden, '#137 前提：模型管理面板未開啟');
  await js(`window.dispatchEvent(new CustomEvent('model-inference-changed',
    {detail:{running:true,kind:'llama',model:'new-model.gguf',port:8080}}))`);
  await sleep(200);
  let pane = await js(`(document.querySelector('#mm-pane-status')||{}).textContent||''`);
  ok(pane.includes('new-model.gguf') && !pane.includes('old-model'),
    '#137 面板未開切換後下方顯示新模型：' + pane);
  await js(`window.dispatchEvent(new CustomEvent('model-inference-changed',
    {detail:{running:false}}))`);
  await sleep(200);
  pane = await js(`(document.querySelector('#mm-pane-status')||{}).textContent||''`);
  ok(!pane.includes('new-model') && !pane.includes('執行中'),
    '#137 停止後下方狀態清空：' + JSON.stringify(pane));

  /* ---------- #139 最佳化另存兩入口 ---------- */
  for (const [name, sel] of [
    ['快速工具列', '.qa-btn[data-act="saveOptimized"]'],
    ['檔案選單', '#backstage .bs-item[data-act="saveOptimized"]']]) {
    if (name === '檔案選單') {
      await realClick('.tab-file');
      await sleep(400);
      ok(await js(`!document.querySelector('#backstage').hidden`), '#139 檔案選單已開啟');
    }
    await js(`document.querySelector('#status-msg').textContent='（測試哨兵）'`);
    /* 記錄進度條實際寬度序列：setProgress 吃 0~1 比例，傳 5/55/100
       會變 500%/5500%/10000%（PR #158 blocking），寬度斷言要抓到。 */
    await js(`(()=>{window.__progWidths=[];
      if(window.__progObs) window.__progObs.disconnect();
      const fill=document.querySelector('#progress-fill');
      window.__progObs=new MutationObserver(()=>{
        window.__progWidths.push(fill.style.width);});
      window.__progObs.observe(fill,{attributes:true,attributeFilter:['style']});
    })()`);
    const clicked = await realClick(sel);
    ok(clicked, '#139 ' + name + '入口可點');
    /* 立即回饋：不等產生完，狀態列或進度框必須先有反應 */
    await sleep(80);
    const fb = await js(`({status:document.querySelector('#status-msg').textContent,
      progress:!document.querySelector('#progress-back').hidden,
      modal:!document.querySelector('#modal-back').hidden})`);
    ok(fb.status.includes('最佳化') || fb.progress,
      '#139 ' + name + '點擊立即有回饋 ' + JSON.stringify(fb));
    let modal = false;
    for (let i = 0; i < 40 && !modal; i++) {
      await sleep(250);
      modal = await js(`!document.querySelector('#modal-back').hidden &&
        document.querySelector('#modal-title').textContent.includes('最佳化')`);
    }
    ok(modal, '#139 ' + name + '跳出最佳化另存流程');
    const widths = await js(`window.__progWidths`);
    ok(widths.includes('5%') && widths.includes('55%') &&
      widths.every(w => parseFloat(w) <= 100),
      '#139 ' + name + '進度寬度為 5%→55%→≤100%：' + widths.join(','));
    if (modal) {
      const body = await js(`document.querySelector('#modal-body').textContent`);
      ok(/一般另存/.test(body) && /最佳化後/.test(body),
        '#139 ' + name + '顯示大小比較：' + body.replace(/\s+/g, ' ').slice(0, 60));
      await realClick('#modal-ok');
      await sleep(600);
      ok(!!savedPdf && /最佳化/.test(savedPdf.name) && savedPdf.len > 0,
        '#139 ' + name + '按確定真的儲存 ' + JSON.stringify(savedPdf));
      savedPdf = null;
    }
    await js(`(()=>{const b=document.querySelector('#backstage'); if(b) b.hidden=true;})()`);
    await sleep(200);
  }

  /* ---------- #144 平移縮放預覽隨換頁 ---------- */
  const pzPixel = () => js(`(()=>{const c=document.querySelector('#pz-canvas');
    if(!c) return null; const d=c.getContext('2d').getImageData(
      Math.floor(c.width/2),Math.floor(c.height/2),1,1).data;
    return [d[0],d[1],d[2]];})()`);
  await js(`window.AppBridge.goPage(0)`);
  await sleep(600);
  await js(`document.querySelector('[data-act="v3PanZoom"]').click()`);
  await sleep(1200);
  ok(await js(`!!document.querySelector('#panzoom')`), '#144 平移縮放面板開啟');
  let px = await pzPixel();
  ok(px && px[0] > 180 && px[1] < 90, '#144 預覽為第1頁（紅）' + JSON.stringify(px));
  await js(`window.AppBridge.goPage(1)`);
  await sleep(1200);
  px = await pzPixel();
  ok(px && px[1] > 120 && px[0] < 90, '#144 換到第2頁預覽跟著變（綠）' + JSON.stringify(px));
  const pzHead = await js(`(document.querySelector('#panzoom .pz-head')||{}).textContent||''`);
  ok(/第\s*2\s*頁/.test(pzHead), '#144 面板標示目前頁：' + pzHead.trim());
  /* 註解/翻譯內容也要進預覽：第3頁加白色覆蓋註解後換過去，中心應變白而非藍 */
  await js(`window.AppBridge.addAnnNoHistory(
    {type:'cover',x:150,y:300,w:300,h:250,text:'',size:12,color:'#000000',bg:'#ffffff'},2)`);
  await js(`window.AppBridge.goPage(2)`);
  await sleep(1200);
  px = await pzPixel();
  ok(px && px[0] > 200 && px[1] > 200 && px[2] > 200,
    '#144 預覽含註解內容（白覆蓋）' + JSON.stringify(px));
  /* 點縮圖跳位：點預覽右下，捲動位置應移動且倍率放大 */
  const beforeScroll = await js(`(()=>{const w=document.querySelector('#viewer-wrap');
    return {l:w.scrollLeft,t:w.scrollTop,scale:window.AppBridge.scale}})()`);
  const pzRect = await js(`(()=>{const r=document.querySelector('#pz-canvas').getBoundingClientRect();
    return {l:r.left,t:r.top,w:r.width,h:r.height}})()`);
  win.webContents.sendInputEvent({ type: 'mouseDown',
    x: Math.round(pzRect.l + pzRect.w * 0.85), y: Math.round(pzRect.t + pzRect.h * 0.85),
    button: 'left', clickCount: 1 });
  await sleep(60);
  win.webContents.sendInputEvent({ type: 'mouseUp',
    x: Math.round(pzRect.l + pzRect.w * 0.85), y: Math.round(pzRect.t + pzRect.h * 0.85),
    button: 'left', clickCount: 1 });
  await sleep(900);
  const afterScroll = await js(`(()=>{const w=document.querySelector('#viewer-wrap');
    return {l:w.scrollLeft,t:w.scrollTop,scale:window.AppBridge.scale}})()`);
  ok(afterScroll.scale >= 2 && (afterScroll.l !== beforeScroll.l || afterScroll.t !== beforeScroll.t),
    '#144 點縮圖放大並跳位 ' + JSON.stringify({ beforeScroll, afterScroll }));
  await js(`document.querySelector('#pz-close').click()`);
  await sleep(300);
  ok(await js(`!document.querySelector('#panzoom')`), '#144 面板可關閉');

  /* ---------- #145 放大鏡/快照/其他工具互斥 ---------- */
  const toolState = () => js(`({tool:window.AppBridge.tool,
    loupeBtn:document.querySelector('#btn-loupe').classList.contains('active'),
    loupeShown:!document.querySelector('#loupe').hidden,
    snapActive:[...document.querySelectorAll('.tool[data-tool="snapshot"]')]
      .some(b=>b.classList.contains('active'))})`);
  await realClick('.tab[data-tab="view"]');
  await sleep(400);
  /* 先選快照，再開放大鏡：快照必須解除 */
  await js(`window.AppBridge.setTool('snapshot')`);
  await sleep(200);
  let ts = await toolState();
  ok(ts.tool === 'snapshot' && ts.snapActive, '#145 前提：快照工具啟用');
  await realClick('#btn-loupe');
  await sleep(300);
  ts = await toolState();
  ok(ts.loupeBtn && ts.tool !== 'snapshot' && !ts.snapActive,
    '#145 開放大鏡自動解除快照 ' + JSON.stringify(ts));
  /* 放大鏡開著選快照：放大鏡必須關、圓圈清除 */
  await js(`(()=>{const l=document.querySelector('#loupe'); l.hidden=false;})()`);
  await realClick('.panel[data-panel="view"] .tool[data-tool="snapshot"]');
  await sleep(300);
  ts = await toolState();
  ok(ts.tool === 'snapshot' && !ts.loupeBtn && !ts.loupeShown,
    '#145 選快照自動關放大鏡並清圓圈 ' + JSON.stringify(ts));
  /* 其他滑鼠工具（手形/矩形/選取文字）同樣解除放大鏡 */
  for (const t of ['hand', 'rect', 'textsel', 'zoomtool']) {
    await realClick('#btn-loupe');
    await sleep(250);
    ts = await toolState();
    ok(ts.loupeBtn, '#145 放大鏡可再開啟（切 ' + t + ' 前）');
    await js(`window.AppBridge.setTool(${JSON.stringify(t)})`);
    await sleep(200);
    ts = await toolState();
    ok(ts.tool === t && !ts.loupeBtn && !ts.loupeShown,
      '#145 切到 ' + t + ' 自動關放大鏡 ' + JSON.stringify(ts));
  }
  /* 再按一次放大鏡關閉，回到安全工具 */
  await realClick('#btn-loupe');
  await sleep(250);
  await realClick('#btn-loupe');
  await sleep(250);
  ts = await toolState();
  ok(!ts.loupeBtn && !ts.loupeShown && ts.tool === 'select',
    '#145 再按放大鏡關閉回選取工具 ' + JSON.stringify(ts));

  /* ---------- 模型啟動失敗廣播狀態刷新（非 blocking 順手修） ---------- */
  await js(`window.V10UI.openAiPane();0`);
  await sleep(600);
  await realClick('#ai-strip-open');
  await sleep(300);
  await js(`(()=>{const e=document.querySelector('#ai-engine');
    e.value='llama'; e.dispatchEvent(new Event('change',{bubbles:true}));})()`);
  await sleep(600);
  const selText = await js(`document.querySelector('#ai-llama-model').textContent`);
  ok(selText.includes('fail-model.gguf'), '啟動失敗測試前提：模型清單已載入 ' + selText);
  /* 下方狀態先塞舊模型，啟動失敗後必須被廣播刷新清掉，不留舊狀態 */
  await js(`(()=>{const el=document.querySelector('#mm-pane-status');
    if(el) el.textContent='本機推論執行中：llama-server（old-model.gguf）';})()`);
  const startClicked = await realClick('#ai-llama-start');
  ok(startClicked, '啟動失敗測試：啟動按鈕可點');
  await sleep(900);
  const failState = await js(`({pane:(document.querySelector('#mm-pane-status')||{}).textContent||'',
    status:document.querySelector('#ai-llama-status').textContent,
    badge:document.querySelector('#ai-strip-badge').textContent})`);
  ok(!failState.pane.includes('old-model') && !failState.pane.includes('執行中'),
    '啟動失敗廣播刷新，下方不留舊模型：' + JSON.stringify(failState.pane));
  ok(failState.status.includes('啟動失敗') && failState.badge === '未啟動',
    '啟動失敗訊息與狀態條一致：' + failState.status.slice(0, 50) + '/' + failState.badge);

  ok(errors.length === 0, '無 console error' + (errors.length ? '：' + errors[0].slice(0, 160) : ''));
  console.log(`ui-batch-c: ${pass} passed, ${fail} failed`);
  app.exit(fail ? 1 : 0);
});
