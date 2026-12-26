/* 批次 D UI 實測：#147 深色/淺色模式上下排＋啟用狀態＋重開保留（存 prefs）、
   #149 標註框按鈕跳格狀樣式預覽並套用標註、#150 圖章下拉改格狀預覽（保留分類）。
   執行：xvfb-run -a npx electron --no-sandbox test/ui-batch-d-test.js */
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
app.commandLine.appendSwitch('no-sandbox');
app.disableHardwareAcceleration();
/* 模擬重開程式：上次存了深色模式＋一顆自訂圖章，啟動應還原 */
let store = { prefs: { dark: true, author: '測試員' }, stamps: [{ text: '核准專用' }] };
ipcMain.handle('store-get', async () => store);
ipcMain.handle('store-set', async (_e, d) => { store = Object.assign({}, store, d); return store; });
ipcMain.handle('read-font', async () => new Uint8Array(fs.readFileSync(path.join(ROOT, 'assets/NotoSansTC-Regular.otf'))));
ipcMain.handle('read-icc', async () => new Uint8Array(fs.readFileSync(path.join(ROOT, 'assets/sRGB.icc'))));
/* 自訂圖章「選擇圖片」回歸測試用：回傳一張 1x1 PNG，證明按鈕事件有綁上 */
ipcMain.handle('open-image', async () => ({
  dataUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII=',
  name: 'reentry-test.png' }));
for (const ch of ['open-pdf','open-files','open-external','save-pdf','save-file','choose-folder',
  'clipboard-read','clipboard-write-text','clipboard-write-image','encrypt-pdf','sign-pdf',
  'office-to-pdf','scanner-list','scanner-scan','verify-signatures','tsa-request','pending-open',
  'app-version','read-file-path','save-overwrite','save-to-folder','email-document',
  'url-to-pdf','html-to-pdf','ocr-start','ocr-recognize','ocr-cancel','check-update',
  'open-app-folder','watch-folder-start','watch-folder-stop','rust-engine','llm-chat','llm-test',
  'model-search','model-files','model-download','model-cancel','model-list','model-start',
  'model-stop','model-status','model-runtime-install','list-printers','print-html','print-pdf'])
  ipcMain.handle(ch, async () => null);
let pass = 0, fail = 0;
const ok = (c, n) => { if (c) { pass++; console.log('  ok', n); } else { fail++; console.log('  FAIL', n); } };
const sleep = ms => new Promise(r => setTimeout(r, ms));
app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: 1600, height: 972, show: true,
    webPreferences: { preload: path.join(ROOT, 'src/preload.js'), contextIsolation: true } });
  const errors = [];
  win.webContents.on('console-message', (_e, level, msg) => { if (level >= 3) errors.push(msg); });
  await win.loadFile(path.join(ROOT, 'src/renderer/index.html'));
  await sleep(1800); /* 含 v8 applyPrefs(800ms) 還原偏好 */
  const js = s => win.webContents.executeJavaScript(s);
  const clickReal = async (sel) => {
    const r = await js(`(()=>{const e=document.querySelector(${JSON.stringify(sel)});
      if(!e) return null; e.scrollIntoView({block:'center',inline:'center'});
      const b=e.getBoundingClientRect(); return {x:b.x+b.width/2,y:b.y+b.height/2,w:b.width,h:b.height};})()`);
    if (!r || !r.w) throw new Error('找不到可點元素 ' + sel + ' ' + JSON.stringify(r));
    await sleep(120);
    win.webContents.sendInputEvent({ type: 'mouseDown', x: Math.round(r.x), y: Math.round(r.y), button: 'left', clickCount: 1 });
    win.webContents.sendInputEvent({ type: 'mouseUp', x: Math.round(r.x), y: Math.round(r.y), button: 'left', clickCount: 1 });
    await sleep(350);
  };

  const { PDFDocument } = require('pdf-lib');
  const doc = await PDFDocument.create();
  const pg = doc.addPage([595, 842]); pg.drawText('Page 1', { x: 50, y: 750, size: 20 });
  const bytes = await doc.save();
  await js(`window.__fixture = new Uint8Array(${JSON.stringify(Array.from(bytes))})`);
  await js(`window.AppBridge.openDocument('batch-d.pdf', window.__fixture, null, false)`);
  await sleep(1000);

  /* ---- #147 重開保留＋上下排＋啟用狀態 ---- */
  const theme0 = await js(`(()=>({dark:document.body.classList.contains('dark'),
    dActive:document.getElementById('btn-dark').classList.contains('active'),
    lActive:document.getElementById('btn-light').classList.contains('active'),
    dPressed:document.getElementById('btn-dark').getAttribute('aria-pressed'),
    lPressed:document.getElementById('btn-light').getAttribute('aria-pressed')}))()`);
  ok(theme0.dark && theme0.dActive && !theme0.lActive && theme0.dPressed === 'true' && theme0.lPressed === 'false',
    '#147 重開還原深色且深色按鈕啟用 ' + JSON.stringify(theme0));
  await clickReal('.tab[data-tab="view"]');
  const stack = await js(`(()=>{const d=document.getElementById('btn-dark').getBoundingClientRect();
    const l=document.getElementById('btn-light').getBoundingClientRect();
    return {dTop:d.top,dBottom:d.bottom,lTop:l.top,dx:d.x,lx:l.x};})()`);
  ok(stack.dBottom <= stack.lTop + 1 && Math.abs(stack.dx - stack.lx) < 2,
    '#147 深色在上、淺色在下同欄 ' + JSON.stringify(stack));
  const fit = await js(`(()=>{const l=document.getElementById('btn-light').getBoundingClientRect();
    const panel=document.querySelector('.panel[data-panel="view"]').getBoundingClientRect();
    return {lBottom:l.bottom,panelBottom:panel.bottom};})()`);
  ok(fit.lBottom <= fit.panelBottom + 1, '#147 淺色按鈕不被功能區裁切 ' + JSON.stringify(fit));
  if (process.env.BATCH_D_SHOT) { await sleep(300);
    fs.writeFileSync(process.env.BATCH_D_SHOT, (await win.webContents.capturePage()).toPNG()); }
  await clickReal('#btn-light');
  const theme1 = await js(`(()=>({dark:document.body.classList.contains('dark'),
    dActive:document.getElementById('btn-dark').classList.contains('active'),
    lActive:document.getElementById('btn-light').classList.contains('active')}))()`);
  ok(!theme1.dark && !theme1.dActive && theme1.lActive && store.prefs.dark === false,
    '#147 點淺色切淺色、啟用狀態互換、已存 prefs ' + JSON.stringify(theme1));
  await clickReal('#btn-dark');
  ok(await js(`document.body.classList.contains('dark')`) && store.prefs.dark === true,
    '#147 點深色切深色並存 prefs');
  await clickReal('#btn-dark');
  ok(await js(`document.body.classList.contains('dark')`),
    '#147 已深色再點深色不切回淺色（明確選擇，非切換）');
  await clickReal('#btn-light');

  /* ---- #149 標註框按鈕跳格狀預覽 ---- */
  await clickReal('.tab[data-tab="comment"]');
  await clickReal('#btn-callout');
  await sleep(400);
  const calloutGrid = await js(`(()=>({modal:!document.getElementById('modal-back').hidden,
    title:document.getElementById('modal-title').textContent,
    cards:document.querySelectorAll('#modal-body .callout-style-btn').length,
    previews:document.querySelectorAll('#modal-body .cs-box').length,
    active:document.querySelectorAll('#modal-body .callout-style-btn.active').length}))()`);
  ok(calloutGrid.modal && calloutGrid.title === '標註樣式庫' && calloutGrid.cards === 42 &&
     calloutGrid.previews === 42 && calloutGrid.active === 1,
    '#149 點標註框跳格狀預覽 42 種、目前樣式有標示 ' + JSON.stringify(calloutGrid));
  await clickReal('#modal-body .callout-style-btn[data-style="紫色雲"]');
  await sleep(300);
  const afterPick = await js(`(()=>({modal:!document.getElementById('modal-back').hidden,
    tool:window.AppBridge.tool, style:window.AppBridge.calloutStyleName}))()`);
  ok(!afterPick.modal && afterPick.tool === 'callout' && afterPick.style === '紫色雲',
    '#149 點選樣式關閉預覽並切標註工具 ' + JSON.stringify(afterPick));
  const rect = await js(`(()=>{const r=document.getElementById('overlay').getBoundingClientRect();
    return {l:r.left,t:r.top,w:r.width,h:r.height}})()`);
  const mouse = (type, fx, fy) => win.webContents.sendInputEvent({
    type, x: Math.round(rect.l + fx * rect.w), y: Math.round(rect.t + fy * rect.h),
    button: 'left', clickCount: 1 });
  mouse('mouseDown', 0.35, 0.25); await sleep(200);
  mouse('mouseMove', 0.6, 0.15); await sleep(150);
  mouse('mouseUp', 0.7, 0.1);
  await sleep(600);
  const typed = await js(`(()=>{const t=document.querySelector('.te-editor');
    if(t){t.innerText='格狀選的標註';t.dispatchEvent(new Event('input',{bubbles:true}));}return !!t})()`);
  ok(typed, '#149 拖框後原地文字輸入');
  await js(`document.querySelector('.te-done').click()`);
  await sleep(500);
  const ann = await js(`(()=>{const a=window.AppBridge.pages[0].anns.find(x=>x.type==='callout');
    return a?{style:a.styleName,cloud:a.cloud,text:a.text}:null})()`);
  ok(ann && ann.style === '紫色雲' && ann.cloud && ann.text === '格狀選的標註',
    '#149 頁面標註套用所選樣式 ' + JSON.stringify(ann));

  /* ---- #150 圖章下拉改格狀預覽（保留分類） ---- */
  const stampCtl = await js(`(()=>{const sel=document.getElementById('opt-stamp');
    return {selHidden:sel.hidden, selVisible:sel.offsetParent!==null,
      label:document.getElementById('stamp-current-label').textContent,
      btn:!!document.getElementById('btn-stamp-grid')};})()`);
  ok(stampCtl.selHidden && !stampCtl.selVisible && stampCtl.btn && stampCtl.label === '已核准',
    '#150 文字下拉已改格狀按鈕並顯示目前圖章 ' + JSON.stringify(stampCtl));
  await clickReal('#btn-stamp-grid');
  await sleep(400);
  const stampGrid = await js(`(()=>({modal:!document.getElementById('modal-back').hidden,
    title:document.getElementById('modal-title').textContent,
    cats:[...document.querySelectorAll('#modal-body .stamp-cat')].map(e=>e.textContent),
    cards:document.querySelectorAll('#modal-body .stamp-card').length,
    previews:document.querySelectorAll('#modal-body .stamp-preview').length,
    active:[...document.querySelectorAll('#modal-body .stamp-card.active')].map(e=>e.dataset.stampPick)}))()`);
  ok(stampGrid.modal && stampGrid.title === '圖章樣式庫' && stampGrid.cards === 30 &&
     stampGrid.previews === 30 && stampGrid.active.length === 1 && stampGrid.active[0] === 'approved' &&
     stampGrid.cats.length === 6 && stampGrid.cats.includes('核准與審閱') &&
     stampGrid.cats.includes('動態圖章') && stampGrid.cats.includes('自訂圖章'),
    '#150 跳格狀預覽 29 內建+1 自訂、保留 5 分類+自訂、目前圖章標示 ' + JSON.stringify(stampGrid));
  if (process.env.BATCH_D_STAMP_SHOT) { await sleep(300);
    fs.writeFileSync(process.env.BATCH_D_STAMP_SHOT, (await win.webContents.capturePage()).toPNG()); }
  await clickReal('#modal-body [data-stamp-pick="urgent"]');
  await sleep(300);
  const stampPick = await js(`(()=>({modal:!document.getElementById('modal-back').hidden,
    value:document.getElementById('opt-stamp').value,
    label:document.getElementById('stamp-current-label').textContent,
    tool:window.AppBridge.tool}))()`);
  ok(!stampPick.modal && stampPick.value === 'urgent' && stampPick.label === '急件' && stampPick.tool === 'stamp',
    '#150 點選急件章關閉預覽、按鈕顯示急件、切蓋章工具 ' + JSON.stringify(stampPick));
  const orect = await js(`(()=>{const r=document.getElementById('overlay').getBoundingClientRect();
    return {x:r.x+320,y:r.y+320}})()`);
  win.webContents.sendInputEvent({ type: 'mouseDown', x: Math.round(orect.x), y: Math.round(orect.y), button: 'left', clickCount: 1 });
  win.webContents.sendInputEvent({ type: 'mouseUp', x: Math.round(orect.x), y: Math.round(orect.y), button: 'left', clickCount: 1 });
  await sleep(500);
  const stampAnn = await js(`(()=>{const a=window.AppBridge.pages[0].anns.find(x=>x.type==='stamp');
    return a?{text:a.text,shape:a.shape,w:a.w}:null})()`);
  ok(stampAnn && stampAnn.text === '急件' && stampAnn.shape === 'circle' && stampAnn.w === 84,
    '#150 點頁面蓋下所選急件章 ' + JSON.stringify(stampAnn));
  /* 再開格狀：啟用標示跟著目前圖章走 */
  await clickReal('#btn-stamp-grid');
  await sleep(300);
  const active2 = await js(`[...document.querySelectorAll('#modal-body .stamp-card.active')].map(e=>e.dataset.stampPick)`);
  ok(active2.length === 1 && active2[0] === 'urgent', '#150 重開格狀啟用標示為急件 ' + JSON.stringify(active2));
  await js(`document.getElementById('modal-cancel').click()`);
  await sleep(200);

  /* ---- #156 審查重入回歸：格狀視窗重複觸發/排隊顯示時卡片不可變死按鈕 ----
     舊寫法在 showModal 回傳後立刻綁卡片事件：視窗排隊時綁到舊視窗元素，
     真正顯示的新卡片沒事件（點了沒反應），且會再跳出第二個一樣的視窗。 */
  const modalState = () => js(`(()=>({open:!document.getElementById('modal-back').hidden,
    title:document.getElementById('modal-title').textContent}))()`);
  /* 1) 標註格狀開啟中重複觸發兩次：點卡片後關閉，且不再跳第二個 */
  await clickReal('#btn-callout');
  await sleep(300);
  await js(`(()=>{window.AppBridge.actions.calloutStyles();window.AppBridge.actions.calloutStyles();})()`);
  await sleep(200);
  await clickReal('#modal-body .callout-style-btn[data-style="藍色"]');
  await sleep(700);
  const re1 = await modalState();
  const style1 = await js(`window.AppBridge.calloutStyleName`);
  ok(!re1.open && style1 === '藍色',
    '#156 標註格狀重複觸發：點卡片有效、關閉後不重跳 ' + JSON.stringify({ ...re1, style1 }));
  /* 2) 圖章格狀排在其他視窗後面（開啟中重複觸發）：輪到它顯示時卡片可點 */
  await js(`(()=>{window.__plainP = window.AppBridge.showModal('排隊測試', '<p>先開的視窗</p>');
    window.AppBridge.actions.stampGrid(); window.AppBridge.actions.stampGrid();})()`);
  await sleep(300);
  const queued = await modalState();
  ok(queued.open && queued.title === '排隊測試', '#156 圖章格狀先排隊不搶視窗 ' + JSON.stringify(queued));
  await clickReal('#modal-ok');
  await sleep(500);
  const re2 = await modalState();
  ok(re2.open && re2.title === '圖章樣式庫', '#156 前一視窗關閉後圖章格狀顯示 ' + JSON.stringify(re2));
  await clickReal('#modal-body [data-stamp-pick="approved"]');
  await sleep(700);
  const re2b = await modalState();
  const stampVal = await js(`document.getElementById('opt-stamp').value`);
  ok(!re2b.open && stampVal === 'approved',
    '#156 排隊顯示的圖章卡片可點、關閉後不重跳 ' + JSON.stringify({ ...re2b, stampVal }));
  /* 3) 標註格狀排在其他視窗後面：卡片與箭頭控制項都可操作 */
  await js(`(()=>{window.__plainP2 = window.AppBridge.showModal('排隊測試2', '<p>先開的視窗</p>');
    window.AppBridge.actions.calloutStyles();})()`);
  await sleep(300);
  await clickReal('#modal-ok');
  await sleep(500);
  const re3 = await modalState();
  const arrowCtl = await js(`!!document.getElementById('callout-lib-arrow')`);
  ok(re3.open && re3.title === '標註樣式庫' && arrowCtl,
    '#156 前一視窗關閉後標註格狀顯示 ' + JSON.stringify({ ...re3, arrowCtl }));
  await clickReal('#modal-body .callout-style-btn[data-style="綠色"]');
  await sleep(700);
  const re3b = await modalState();
  const style3 = await js(`window.AppBridge.calloutStyleName`);
  ok(!re3b.open && style3 === '綠色',
    '#156 排隊顯示的標註卡片可點、關閉後不重跳 ' + JSON.stringify({ ...re3b, style3 }));
  /* 4) 圖章格狀點「＋自訂圖章」跳轉：自訂視窗的「選擇圖片」按鈕可點 */
  const stampsBefore = (store.stamps || []).length;
  await clickReal('#btn-stamp-grid');
  await sleep(300);
  await clickReal('#stamp-grid-custom');
  await sleep(600);
  const re4 = await modalState();
  ok(re4.open && re4.title === '自訂圖章', '#156 格狀跳自訂圖章視窗 ' + JSON.stringify(re4));
  await clickReal('#cs-image');
  await sleep(400);
  const csBtnText = await js(`document.getElementById('cs-image').textContent`);
  ok(csBtnText.includes('reentry-test.png'),
    '#156 自訂圖章選擇圖片按鈕有反應 ' + JSON.stringify(csBtnText));
  await clickReal('#modal-ok');
  await sleep(600);
  const re4b = await modalState();
  ok(!re4b.open && (store.stamps || []).length === stampsBefore + 1,
    '#156 圖片圖章已加入圖章庫 ' + JSON.stringify({ ...re4b, stamps: (store.stamps || []).length }));

  ok(errors.length === 0, 'console error 0' + (errors[0] ? ' ' + errors[0] : ''));
  console.log(`\nui-batch-d-test: ${pass} pass, ${fail} fail`);
  app.exit(fail ? 1 : 0);
});
