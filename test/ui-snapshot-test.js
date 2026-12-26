/* 快照/剪貼簿下拉效果（#62）UI 實測。
   執行：xvfb-run -a npx electron --no-sandbox test/ui-snapshot-test.js */
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
app.commandLine.appendSwitch('no-sandbox');
app.disableHardwareAcceleration();
let store = {}, clipText = null, clipImage = null, clipRead = { hasImage: false, imageDataUrl: null, text: '' };
ipcMain.handle('store-get', async () => store);
ipcMain.handle('store-set', async (_e, d) => { store = Object.assign({}, store, d); return store; });
ipcMain.handle('read-font', async () => new Uint8Array(fs.readFileSync(path.join(ROOT, 'assets/NotoSansTC-Regular.otf'))));
ipcMain.handle('read-icc', async () => new Uint8Array(fs.readFileSync(path.join(ROOT, 'assets/sRGB.icc'))));
for (const ch of ['open-pdf','open-files','open-external','save-pdf','save-file','choose-folder',
  'encrypt-pdf','sign-pdf',
  'office-to-pdf','scanner-list','scanner-scan','verify-signatures','tsa-request','pending-open',
  'app-version','read-file-path','open-image','save-overwrite','save-to-folder','email-document',
  'url-to-pdf','html-to-pdf','ocr-start','ocr-recognize','ocr-cancel','check-update',
  'open-app-folder','watch-folder-start','watch-folder-stop','rust-engine','llm-chat','llm-test',
  'model-search','model-files','model-download','model-cancel','model-list','model-start',
  'model-stop','model-status','model-runtime-install','list-printers','print-html','print-pdf'])
  ipcMain.handle(ch, async () => null);
ipcMain.handle('clipboard-read', async () => clipRead);
ipcMain.handle('clipboard-write-text', async (_e, t) => { clipText = t; return true; });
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

  const { PDFDocument } = require('pdf-lib');
  const doc = await PDFDocument.create();
  const pg = doc.addPage([595, 842]);
  pg.drawText('Hello Snapshot World', { x: 50, y: 750, size: 24 });
  const bytes = await doc.save();
  await js(`window.__f = new Uint8Array(${JSON.stringify(Array.from(bytes))})`);
  await js(`window.AppBridge.openDocument('snap.pdf', window.__f, null, false)`);
  await sleep(1000);
  // 合併後只剩一組快照下拉
  // 以 data-act/data-tool 計數，不用顯示文字（介面語言跟隨系統時文字會變英文）
  const splits = await js(`(()=>{const items=Array.from(document.querySelectorAll('[data-panel=home] .split-item'));
    return {copy:items.filter(b=>b.dataset.act==='copySel').length,
      clip:items.filter(b=>b.dataset.act==='v3Clipboard').length,
      snap:items.filter(b=>b.dataset.tool==='snapshot'||b.dataset.act==='snapshotPage').length}})()`);
  ok(splits.copy === 1 && splits.clip === 1 && splits.snap === 2,
    '下拉合併成一組 ' + JSON.stringify(splits));
  // 複製選取文字：無選取 -> 切文字選取工具+提示；有選取 -> 剪貼簿收到文字
  await js(`document.querySelector('.split-item[data-act="copySel"]').click()`);
  await sleep(300);
  let toolNow = await js(`window.AppBridge.tool`);
  ok(toolNow === 'textsel', '無選取時切到選取文字工具');
  await js(`window.AppBridge.setTool('textsel')`);
  // 用真實滑鼠拖選文字
  const rect = await js(`(()=>{const r=document.getElementById('overlay').getBoundingClientRect();
    return {l:r.left,t:r.top,w:r.width,h:r.height}})()`);
  const mouse = (type, fx, fy) => win.webContents.sendInputEvent({ type,
    x: Math.round(rect.l + fx * rect.w), y: Math.round(rect.t + fy * rect.h),
    button: 'left', clickCount: 1 });
  mouse('mouseDown', 0.08, 0.09); await sleep(200);
  mouse('mouseMove', 0.45, 0.09); await sleep(200);
  mouse('mouseUp', 0.45, 0.09); await sleep(500);
  const sel = await js(`window.AppBridge.selection ? window.AppBridge.selection.text : ''`);
  ok(sel.length > 0, '拖曳選到文字：' + sel);
  await js(`document.querySelector('.split-item[data-act="copySel"]').click()`);
  await sleep(400);
  ok(clipText === sel && clipText.length > 0, '複製選取文字進剪貼簿：' + clipText);
  // 從剪貼簿建立：空 -> 提示 modal；有文字 -> 新文件
  await js(`document.querySelector('.split-item[data-act="v3Clipboard"]').click()`);
  await sleep(600);
  let modalShown = await js(`!document.getElementById('modal-back').hidden`);
  ok(modalShown, '剪貼簿空時跳提示（不靜默）');
  await js(`document.getElementById('modal-ok').click()`);
  await sleep(300);
  clipRead = { hasImage: false, imageDataUrl: null, text: '剪貼簿測試文字\n第二行' };
  const tabsBefore = await js(`document.querySelectorAll('#doctabs .doctab').length`);
  await js(`document.querySelector('.split-item[data-act="v3Clipboard"]').click()`);
  await sleep(1500);
  const tabsAfter = await js(`document.querySelectorAll('#doctabs .doctab').length`);
  const docname = await js(`document.getElementById('docname').textContent`);
  ok(tabsAfter === tabsBefore + 1 && /剪貼簿/.test(docname),
    '從剪貼簿建立新 PDF ' + docname);
  // 框選快照：切工具 -> 拖框 -> 剪貼簿收到 PNG
  await js(`document.querySelector('.split-item[data-tool="snapshot"]').click()`);
  await sleep(300);
  toolNow = await js(`window.AppBridge.tool`);
  ok(toolNow === 'snapshot', '框選快照切工具');
  const rect2 = await js(`(()=>{const r=document.getElementById('overlay').getBoundingClientRect();
    return {l:r.left,t:r.top,w:r.width,h:r.height}})()`);
  const mouse2 = (type, fx, fy) => win.webContents.sendInputEvent({ type,
    x: Math.round(rect2.l + fx * rect2.w), y: Math.round(rect2.t + fy * rect2.h),
    button: 'left', clickCount: 1 });
  mouse2('mouseDown', 0.1, 0.08); await sleep(200);
  mouse2('mouseMove', 0.5, 0.2); await sleep(200);
  mouse2('mouseUp', 0.5, 0.2); await sleep(1200);
  ok(!!clipImage && clipImage.startsWith('data:image/png'), '快照 PNG 進剪貼簿');
  // 固定 2 倍解析度：框選 0.4*595 x 0.12*842 pt -> 約 476x202 px，不隨縮放放大裁切
  const pngBuf = Buffer.from(clipImage.split(',')[1], 'base64');
  const pngW = pngBuf.readUInt32BE(16), pngH = pngBuf.readUInt32BE(20);
  ok(Math.abs(pngW - 476) <= 6 && Math.abs(pngH - 202) <= 6,
    '快照尺寸固定2倍 ' + pngW + 'x' + pngH);
  // 雲朵邊框平滑小弧而非鋸齒：相鄰取樣點步距小、無尖銳 alternate bump
  const cloudStep = await js(`(()=>{const pts=window.CalloutCore.cloudPoints(0,0,200,100,7);
    let m=0; for(let i=1;i<pts.length;i++) m=Math.max(m,Math.hypot(pts[i][0]-pts[i-1][0],pts[i][1]-pts[i-1][1]));
    return {n:pts.length,maxStep:m}})()`);
  ok(cloudStep.n > 60 && cloudStep.maxStep < 5, '雲朵平滑弧取樣 ' + JSON.stringify(cloudStep));
  ok(await js(`document.getElementById('modal-back').hidden`),
    '框選快照完不跳儲存對話框');
  // 情境1（wang 實機）：框選快照貼回維持框選實際尺寸，不變小
  // 框選約 238x101 pt（476x202 px / 2 倍），貼上應約同尺寸
  clipRead = { hasImage: true, imageDataUrl: clipImage, text: '' };
  await js(`window.AppBridge.actions.pasteClipboard()`);
  await sleep(800);
  const framedPaste = await js(`(() => {
    const pg = window.AppBridge.pages[window.AppBridge.current];
    const a = pg.anns.filter(x => x.type === 'image').pop();
    return a ? { w: a.w, h: a.h } : null; })()`);
  ok(framedPaste && Math.abs(framedPaste.w - pngW / 2) <= 3 &&
     Math.abs(framedPaste.h - pngH / 2) <= 3,
    '框選快照貼上維持原尺寸 ' + JSON.stringify(framedPaste));
  // 情境2（wang 實機）：Windows 擷取圖（外部像素）以 96dpi 換算，不變大
  // 400x200 px -> 300x150 pt（舊版像素當 pt 且上限 320，會變成 320x160）
  const extImg = await js(`(() => { const c = document.createElement('canvas');
    c.width = 400; c.height = 200; const x = c.getContext('2d');
    x.fillStyle = '#36c'; x.fillRect(0, 0, 400, 200); return c.toDataURL('image/png'); })()`);
  clipRead = { hasImage: true, imageDataUrl: extImg, text: '' };
  await js(`window.AppBridge.actions.pasteClipboard()`);
  await sleep(800);
  const extPaste = await js(`(() => {
    const pg = window.AppBridge.pages[window.AppBridge.current];
    const a = pg.anns.filter(x => x.type === 'image').pop();
    return a ? { id: a.id, w: a.w, h: a.h } : null; })()`);
  ok(extPaste && Math.abs(extPaste.w - 300) <= 1 && Math.abs(extPaste.h - 150) <= 1,
    '外部擷取圖貼上 96dpi 換算不變大 ' + JSON.stringify(extPaste));
  // 情境3（wang 實機）：調整大小後複製，貼出維持調整後尺寸，不變回原始
  await js(`(() => { const pg = window.AppBridge.pages[window.AppBridge.current];
    const a = pg.anns.filter(x => x.type === 'image').pop();
    a.w = 180; a.h = 90; window.AppBridge.selectedId = a.id; })()`);
  clipImage = null;
  await js(`window.AppBridge.actions.copyImage()`);
  await sleep(600);
  ok(!!clipImage && clipImage.startsWith('data:image/png'), '調整後圖片複製進剪貼簿');
  clipRead = { hasImage: true, imageDataUrl: clipImage, text: '' };
  await js(`window.AppBridge.actions.pasteClipboard()`);
  await sleep(800);
  const copyPaste = await js(`(() => {
    const pg = window.AppBridge.pages[window.AppBridge.current];
    const a = pg.anns.filter(x => x.type === 'image').pop();
    return a ? { w: a.w, h: a.h } : null; })()`);
  ok(copyPaste && Math.abs(copyPaste.w - 180) <= 1 && Math.abs(copyPaste.h - 90) <= 1,
    '複製貼上保留調整後尺寸 ' + JSON.stringify(copyPaste));
  // 整頁快照：選單項目 -> 剪貼簿收到整頁 PNG（尺寸為頁面 2 倍）
  clipImage = null;
  // 真實滑鼠：開快照下拉 -> 點整頁快照（wang 實機回報沒作用，勿只用程式化 click）
  const arrowR = await js(`(()=>{const b=document.querySelector('[data-panel=home] .split-arrow');
    const r=b.getBoundingClientRect(); return {x:r.left+r.width/2,y:r.top+r.height/2}})()`);
  win.webContents.sendInputEvent({type:'mouseDown',x:Math.round(arrowR.x),y:Math.round(arrowR.y),button:'left',clickCount:1});
  win.webContents.sendInputEvent({type:'mouseUp',x:Math.round(arrowR.x),y:Math.round(arrowR.y),button:'left',clickCount:1});
  await sleep(500);
  const itemR = await js(`(()=>{const b=document.querySelector('.split-item[data-act="snapshotPage"]');
    const r=b.getBoundingClientRect(); return {x:r.left+r.width/2,y:r.top+r.height/2,
      hidden:b.closest('.split-menu').hidden}})()`);
  ok(!itemR.hidden, '快照下拉選單開啟');
  win.webContents.sendInputEvent({type:'mouseDown',x:Math.round(itemR.x),y:Math.round(itemR.y),button:'left',clickCount:1});
  win.webContents.sendInputEvent({type:'mouseUp',x:Math.round(itemR.x),y:Math.round(itemR.y),button:'left',clickCount:1});
  await sleep(1500);
  const snapStatus = await js(`document.getElementById('status-msg').textContent`);
  ok(/(整頁.*快照已複製|Snapshot.*Copy|快照已複製)/.test(snapStatus), '整頁快照狀態列回報成功：' + snapStatus);
  ok(!!clipImage && clipImage.startsWith('data:image/png'), '整頁快照 PNG 進剪貼簿');
  ok(await js(`document.getElementById('modal-back').hidden`),
    '整頁快照完不跳儲存對話框');
  // 整頁快照貼回頁面：完整落在頁面內不裁切
  clipRead = { hasImage: true, imageDataUrl: clipImage, text: '' };
  await js(`window.AppBridge.actions.pasteClipboard()`);
  await sleep(800);
  const pasted = await js(`(() => {
    const pg = window.AppBridge.pages[window.AppBridge.current];
    const a = pg.anns.filter(x => x.type === 'image').pop();
    return a ? { x: a.x, y: a.y, w: a.w, h: a.h } : null; })()`);
  ok(pasted && pasted.x >= 0 && pasted.y >= 0 &&
     pasted.x + pasted.w <= 596 && pasted.y + pasted.h <= 843 &&
     Math.abs(pasted.w - 595) <= 2 && Math.abs(pasted.h - 842) <= 2,
    '整頁快照貼上維持整頁原尺寸不裁切 ' + JSON.stringify(pasted));
  // 放大檢視貼上整頁快照：維持原尺寸（文件內完整不裁切），
  // 不為了塞進可見區而縮小（wang 實機：快照貼上尺寸被改變）
  await js(`window.AppBridge.setScale(3)`);
  await sleep(1000);
  await js(`window.AppBridge.actions.pasteClipboard()`);
  await sleep(800);
  const zoomPaste = await js(`(() => {
    const pg = window.AppBridge.pages[window.AppBridge.current];
    const a = pg.anns.filter(x => x.type === 'image').pop();
    const wrap = document.getElementById('viewer-wrap').getBoundingClientRect();
    const s = window.AppBridge.scale;
    return a ? { w: a.w, h: a.h, pxW: a.w * s, pxH: a.h * s, wrapW: wrap.width, wrapH: wrap.height } : null; })()`);
  ok(zoomPaste && Math.abs(zoomPaste.w - 595) <= 2 && Math.abs(zoomPaste.h - 842) <= 2,
    '放大檢視貼上維持原尺寸不縮小 ' + JSON.stringify(zoomPaste));
  // 空白文件與快照（wang 實機：建立空白文件後快照失敗）：
  // 快照工具啟用中建立空白檔，工具不可被靜默解除，拖曳仍是快照不是選字
  await js(`window.AppBridge.setTool('snapshot')`);
  await sleep(300);
  const blankP = js(`window.AppBridge.actions.createBlank()`);
  await sleep(600);
  ok(await js(`!document.getElementById('modal-back').hidden`), '建立空白檔跳尺寸對話框');
  await js(`document.getElementById('modal-ok').click()`);
  await sleep(1200);
  const blankState = await js(`({tool: window.AppBridge.tool,
    docname: document.getElementById('docname').textContent,
    blank: !!window.AppBridge.pages[0].blank, src: window.AppBridge.pages[0].src})`);
  ok(blankState.blank && blankState.src === -1 && /空白文件/.test(blankState.docname),
    '空白文件已建立 ' + JSON.stringify(blankState));
  ok(blankState.tool === 'snapshot', '建立空白檔後快照工具保留（不被解除）');
  clipImage = null;
  const rect3 = await js(`(()=>{const r=document.getElementById('overlay').getBoundingClientRect();
    return {l:r.left,t:r.top,w:r.width,h:r.height}})()`);
  const mouse3 = (type, fx, fy) => win.webContents.sendInputEvent({ type,
    x: Math.round(rect3.l + fx * rect3.w), y: Math.round(rect3.t + fy * rect3.h),
    button: 'left', clickCount: 1 });
  mouse3('mouseDown', 0.1, 0.1); await sleep(200);
  mouse3('mouseMove', 0.5, 0.3); await sleep(200);
  mouse3('mouseUp', 0.5, 0.3); await sleep(1200);
  ok(!!clipImage && clipImage.startsWith('data:image/png'), '空白文件框選快照進剪貼簿');
  clipImage = null;
  await js(`window.AppBridge.actions.snapshotPage()`);
  await sleep(1000);
  ok(!!clipImage && /(整頁.*快照已複製|Snapshot.*Copy|快照已複製)/.test(await js(`document.getElementById('status-msg').textContent`)),
    '空白文件整頁快照成功');
  // 貼上截圖後縮圖同步（wang 實機：主畫面有圖、左側縮圖仍空白）：
  // 縮圖舊版只畫底頁不畫註解層，貼上後也沒人觸發刷新。
  await js(`(()=>{document.querySelectorAll('.side-pane').forEach(e=>e.classList.toggle('active',e.id==='side-thumbs'));
    window.AppBridge.buildThumbs();})()`);
  await sleep(800);
  const thumbDark = () => js(`(()=>{const c=document.querySelector('.thumb canvas');
    if(!c||!c.width) return -1; const d=c.getContext('2d').getImageData(0,0,c.width,c.height).data;
    let n=0; for(let i=0;i<d.length;i+=4){ if(d[i]<200||d[i+1]<200||d[i+2]<200) n++; } return n;})()`);
  const thumbBlack = () => js(`(()=>{const c=document.querySelector('.thumb canvas');
    if(!c||!c.width) return -1; const d=c.getContext('2d').getImageData(0,0,c.width,c.height).data;
    let n=0; for(let i=0;i<d.length;i+=4){ n+=d[i]; } return n;})()`);
  const blankDark = await thumbDark();
  ok(blankDark >= 0 && blankDark < 50, '貼上前空白頁縮圖近乎全白 dark=' + blankDark);
  const colorPng = await js(`(()=>{const c=document.createElement('canvas');c.width=400;c.height=300;
    const x=c.getContext('2d');x.fillStyle='#1565c0';x.fillRect(0,0,400,300);
    x.fillStyle='#fff';x.font='bold 48px sans-serif';x.fillText('THUMB',40,160);
    return c.toDataURL('image/png');})()`);
  clipRead = { hasImage: true, imageDataUrl: colorPng, text: '' };
  await js(`window.AppBridge.actions.pasteClipboard()`);
  await sleep(1200);
  const pastedDark = await thumbDark();
  ok(pastedDark > 1000, '貼上截圖後縮圖立即顯示內容 dark=' + pastedDark);
  // 貼上文字（另一種改頁操作）縮圖也要同步變化（黑字落在藍圖上，
  // 以近黑像素計數，藍圖本身不算近黑）
  const blackBefore = await thumbBlack();
  clipRead = { hasImage: false, imageDataUrl: null, text: '縮圖同步測試文字' };
  await js(`window.AppBridge.actions.pasteClipboard()`);
  await sleep(1200);
  const blackAfter = await thumbBlack();
  const annTypes = await js(`window.AppBridge.pages[window.AppBridge.current].anns.map(a=>a.type).join(',')`);
  ok(blackAfter < blackBefore - 200, '貼上文字後縮圖同步 sumR ' + blackBefore + '->' + blackAfter + ' anns=' + annTypes);
  // 切到別的文件再切回來，縮圖內容仍在
  const tabCount = await js(`document.querySelectorAll('#doctabs .doctab').length`);
  await js(`document.querySelectorAll('#doctabs .doctab')[0].click()`);
  await sleep(800);
  await js(`document.querySelectorAll('#doctabs .doctab')[${tabCount - 1}].click()`);
  await sleep(1000);
  const backDark = await thumbDark();
  ok(backDark > 1000, '切頁回來縮圖仍有內容 dark=' + backDark);
  const workflowBlankP = js(`window.AppBridge.actions.createBlank()`);
  await sleep(600);
  await js(`document.getElementById('modal-ok').click()`);
  await sleep(1000);
  // wang 完整工作流：空白頁貼電腦截圖 -> 加註解 -> 快照 -> 貼上。
  // 四色截圖四角＋洋紅註解框做像素斷言，合成倍率錯誤時會放大裁切而失敗。
  await js(`window.AppBridge.setScale(1)`);
  await sleep(800);
  const externalShot = await js(`(() => {
    const c = document.createElement('canvas'); c.width = 1000; c.height = 500;
    const x = c.getContext('2d');
    x.fillStyle = '#ff0000'; x.fillRect(0, 0, 500, 250);
    x.fillStyle = '#00c800'; x.fillRect(500, 0, 500, 250);
    x.fillStyle = '#0000ff'; x.fillRect(0, 250, 500, 250);
    x.fillStyle = '#ffff00'; x.fillRect(500, 250, 500, 250);
    return c.toDataURL('image/png');
  })()`);
  clipRead = { hasImage: true, imageDataUrl: externalShot, text: '' };
  await js(`window.AppBridge.actions.pasteClipboard()`);
  await sleep(800);
  const workflowPaste = await js(`(() => {
    const pg = window.AppBridge.pages[window.AppBridge.current];
    const a = pg.anns.filter(x => x.type === 'image').pop();
    if (!a) return null;
    Object.assign(a, { x: 50, y: 492, w: 495, h: 250 });
    window.AppBridge.addAnn({ type: 'rect', x: 70, y: 512, w: 455, h: 210,
      color: '#ff00ff', lineWidth: 6, opacity: 1, fill: null, fillOpacity: 0 });
    window.AppBridge.addAnn({ type: 'text', text: '註解', x: 85, yTop: 730,
      w: 160, size: 28, color: '#000000', bg: null });
    window.AppBridge.drawOverlay();
    return { x: a.x, y: a.y, w: a.w, h: a.h };
  })()`);
  ok(workflowPaste && workflowPaste.w === 495, '空白頁貼上外部截圖並加註解');
  await sleep(500);
  const sampleSnapshot = async (dataUrl, points) => js(`(async () => {
    const img = await window.AppBridge.loadImage(${JSON.stringify(dataUrl)});
    const c = document.createElement('canvas');
    c.width = img.naturalWidth; c.height = img.naturalHeight;
    const x = c.getContext('2d'); x.drawImage(img, 0, 0);
    const pts = ${JSON.stringify(points)};
    return { w: c.width, h: c.height, px: pts.map(([px, py]) =>
      Array.from(x.getImageData(px, py, 1, 1).data.slice(0, 3))) };
  })()`);
  const nearColor = (px, rgb) => px && rgb.every((v, i) => Math.abs(px[i] - v) < 45);
  // 框選快照（真實滑鼠）：PDF 座標約 x40..555、y482..752
  clipImage = null;
  await js(`window.AppBridge.setTool('snapshot')`);
  await sleep(300);
  const rect4 = await js(`(()=>{const r=document.getElementById('overlay').getBoundingClientRect();
    return {l:r.left,t:r.top,w:r.width,h:r.height}})()`);
  const mouse4 = (type, fx, fy) => win.webContents.sendInputEvent({ type,
    x: Math.round(rect4.l + fx * rect4.w), y: Math.round(rect4.t + fy * rect4.h),
    button: 'left', clickCount: 1 });
  mouse4('mouseDown', 40 / 595, 90 / 842); await sleep(200);
  mouse4('mouseMove', 555 / 595, 360 / 842); await sleep(200);
  mouse4('mouseUp', 555 / 595, 360 / 842); await sleep(1200);
  ok(!!clipImage, '空白頁截圖加註解後框選快照進剪貼簿');
  const rectClip = clipImage;
  const rectSnap = clipImage && await sampleSnapshot(clipImage,
    [[40, 40], [990, 40], [40, 500], [990, 500], [60, 270]]);
  ok(rectSnap && Math.abs(rectSnap.w - 1030) <= 6 && Math.abs(rectSnap.h - 540) <= 6 &&
     nearColor(rectSnap.px[0], [255, 0, 0]) && nearColor(rectSnap.px[1], [0, 200, 0]) &&
     nearColor(rectSnap.px[2], [0, 0, 255]) && nearColor(rectSnap.px[3], [255, 255, 0]) &&
     nearColor(rectSnap.px[4], [255, 0, 255]),
    '框選快照四角與註解完整不裁切 ' + JSON.stringify(rectSnap));
  // 整頁快照同樣檢查四角與註解
  clipImage = null;
  await js(`window.AppBridge.actions.snapshotPage()`);
  await sleep(1200);
  const wholeSnap = clipImage && await sampleSnapshot(clipImage,
    [[120, 220], [1070, 220], [120, 680], [1070, 680], [140, 450]]);
  ok(wholeSnap && wholeSnap.w === 1190 && wholeSnap.h === 1684 &&
     nearColor(wholeSnap.px[0], [255, 0, 0]) && nearColor(wholeSnap.px[1], [0, 200, 0]) &&
     nearColor(wholeSnap.px[2], [0, 0, 255]) && nearColor(wholeSnap.px[3], [255, 255, 0]) &&
     nearColor(wholeSnap.px[4], [255, 0, 255]),
    '整頁快照四角與註解完整不裁切 ' + JSON.stringify(wholeSnap));
  // 快照貼到新空白文件：完整落在頁面內、比例正確，且不被任意縮到 320pt
  const wholeClip = rectClip;
  const blank2P = js(`window.AppBridge.actions.createBlank()`);
  await sleep(600);
  await js(`document.getElementById('modal-ok').click()`);
  await sleep(1000);
  clipRead = { hasImage: true, imageDataUrl: wholeClip, text: '' };
  await js(`window.AppBridge.actions.pasteClipboard()`);
  await sleep(800);
  const repasted = await js(`(() => {
    const pg = window.AppBridge.pages[window.AppBridge.current];
    const a = pg.anns.filter(x => x.type === 'image').pop();
    return a ? { x: a.x, y: a.y, w: a.w, h: a.h, pw: pg.w, ph: pg.h } : null; })()`);
  ok(repasted && repasted.x >= 0 && repasted.y >= 0 &&
     repasted.x + repasted.w <= repasted.pw + 1 &&
     repasted.y + repasted.h <= repasted.ph + 1 &&
     Math.abs(repasted.w / repasted.h - 515 / 270) < 0.02 && repasted.w > 400,
    '快照貼上新空白頁完整且尺寸正確 ' + JSON.stringify(repasted));
  // 切回原 PDF 再快照：空白檔的空 sources 不可污染原文件
  await js(`document.querySelectorAll('#doctabs .doctab')[0].click()`);
  await sleep(1000);
  clipImage = null;
  await js(`window.AppBridge.actions.snapshotPage()`);
  await sleep(1000);
  ok(!!clipImage && /(整頁.*快照已複製|Snapshot.*Copy|快照已複製)/.test(await js(`document.getElementById('status-msg').textContent`)),
    '切回原文件整頁快照成功');
  ok(errors.length === 0, 'console error 0' + (errors[0] ? ' ' + errors[0] : ''));
  console.log(`ui-snapshot-test: ${pass} pass, ${fail} fail`);
  app.exit(fail ? 1 : 0);
});
