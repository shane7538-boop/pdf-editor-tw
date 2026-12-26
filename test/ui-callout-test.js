/* 圖片編輯器面板切換（#59）+ 標註 callout（#60）UI 實測。
   執行：xvfb-run -a npx electron --no-sandbox test/ui-callout-test.js */
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
app.commandLine.appendSwitch('no-sandbox');
app.disableHardwareAcceleration();
let store = {};
ipcMain.handle('store-get', async () => store);
ipcMain.handle('store-set', async (_e, d) => { store = Object.assign({}, store, d); return store; });
ipcMain.handle('read-font', async () => new Uint8Array(fs.readFileSync(path.join(ROOT, 'assets/NotoSansTC-Regular.otf'))));
ipcMain.handle('read-icc', async () => new Uint8Array(fs.readFileSync(path.join(ROOT, 'assets/sRGB.icc'))));
for (const ch of ['open-pdf','open-files','open-external','save-pdf','save-file','choose-folder',
  'clipboard-read','clipboard-write-text','clipboard-write-image','encrypt-pdf','sign-pdf',
  'office-to-pdf','scanner-list','scanner-scan','verify-signatures','tsa-request','pending-open',
  'app-version','read-file-path','open-image','save-overwrite','save-to-folder','email-document',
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
  await sleep(1500);
  const js = s => win.webContents.executeJavaScript(s);

  /* ---- #59 圖片編輯器面板依工具切換 ---- */
  await js(`(()=>{const c=document.createElement('canvas');c.width=800;c.height=600;
    const x=c.getContext('2d');x.fillStyle='#fff';x.fillRect(0,0,800,600);
    x.fillStyle='#888';x.fillRect(300,200,200,200);
    window.ImageEditor.openNew(c.toDataURL('image/png'),()=>{});})()`);
  await sleep(800);
  const visible = () => js(`(()=>Array.from(document.querySelectorAll('#ie-panel section'))
    .filter(s=>!s.hidden).map(s=>s.querySelector('h4').textContent))()`);
  const rowsVisible = () => js(`(()=>Array.from(document.querySelectorAll('#ie-panel [data-row]'))
    .filter(r=>!r.hidden).map(r=>r.dataset.row))()`);
  const clickTool = t => js(`document.querySelector('.ie-tool[data-tool="${t}"]').click()`);
  await clickTool('arrow'); await sleep(200);
  let v = await visible(), r = await rowsVisible();
  ok(v.length === 1 && v[0] === '箭頭', '箭頭工具只顯示箭頭面板 ' + v.join('/'));
  ok(r.includes('arrow') && r.includes('size') && r.includes('color'), '箭頭面板含樣式/粗細/顏色');
  await clickTool('brush'); await sleep(200);
  v = await visible(); r = await rowsVisible();
  ok(v[0] === '畫筆' && !r.includes('arrow') && !r.includes('fill'), '畫筆面板無箭頭/填滿列');
  await clickTool('rect'); await sleep(200);
  r = await rowsVisible();
  ok(r.includes('fill') && !r.includes('arrow'), '矩形面板含填滿、無箭頭列');
  await clickTool('text'); await sleep(200);
  v = await visible();
  const fontOk = await js(`!!(document.getElementById('ie-text-font') &&
    document.getElementById('ie-text-bold') && document.getElementById('ie-text-italic'))`);
  ok(v.includes('標註文字') && fontOk, '文字面板含字型/粗斜體 ' + v.join('/'));
  await clickTool('crop'); await sleep(200);
  v = await visible();
  ok(v.includes('裁切') && !v.includes('畫筆與標示'), '裁切面板不攤開標示 ' + v.join('/'));
  await clickTool('image'); await sleep(200);
  v = await visible();
  ok(v.some(t => t.includes('調整')) && v.includes('濾鏡'), '圖片調整面板 ' + v.join('/'));

  /* ---- #60 圖片編輯標註畫入 ---- */
  await clickTool('callout'); await sleep(200);
  const styleCount = await js(`document.querySelectorAll('#ie-callout-styles .callout-style-btn').length`);
  ok(styleCount === 42, '圖片標註樣式庫 42 種');
  // 右側選單自適應：標註/文字工具面板都不橫向溢出、樣式格不被遮蔽
  const panelFit = () => js(`(()=>{const p=document.getElementById('ie-panel');
    const pr=p.getBoundingClientRect();
    const btns=[...document.querySelectorAll('#ie-callout-styles .callout-style-btn')];
    return {sw:p.scrollWidth,cw:p.clientWidth,
      btnsIn:btns.every(b=>{const r=b.getBoundingClientRect();
        return r.left>=pr.left-1&&r.right<=pr.right+1})}})()`);
  let pf = await panelFit();
  ok(pf.sw <= pf.cw + 1 && pf.btnsIn, '標註面板無橫向捲軸、樣式格完整顯示 ' + JSON.stringify(pf));
  await clickTool('text'); await sleep(200);
  pf = await panelFit();
  ok(pf.sw <= pf.cw + 1, '文字面板無橫向捲軸 ' + JSON.stringify(pf));
  await clickTool('callout'); await sleep(200);
  // Ctrl+滾輪放大/縮小圖片，一般滾輪不縮放
  const zoomLabel = () => js(`document.getElementById('ie-zoom-label').textContent`);
  const wheelZoom = (ctrl, dy) => js(`(()=>{const s=document.getElementById('ie-stage');
    const r=document.getElementById('ie-canvas').getBoundingClientRect();
    s.dispatchEvent(new WheelEvent('wheel',{bubbles:true,cancelable:true,
      ctrlKey:${ctrl},deltaY:${dy},
      clientX:r.left+r.width/2,clientY:r.top+r.height/2}))})()`);
  const z0 = await zoomLabel();
  await wheelZoom(false, -240); await sleep(150);
  ok(await zoomLabel() === z0, '一般滾輪不縮放圖片 ' + z0);
  await wheelZoom(true, -240); await sleep(150);
  const zIn = await zoomLabel();
  ok(parseInt(zIn) > parseInt(z0), 'Ctrl+滾輪向上放大 ' + z0 + '->' + zIn);
  await wheelZoom(true, 240); await sleep(150);
  const zOut = await zoomLabel();
  ok(parseInt(zOut) < parseInt(zIn), 'Ctrl+滾輪向下縮小 ' + zIn + '->' + zOut);
  await js(`(()=>{document.querySelector('#ie-callout-styles [data-style="藍色雲"]').click();
    document.getElementById('ie-text').value='檢查這裡';
    document.getElementById('ie-text-size').value=32;})()`);
  await js(`(()=>{const c=document.getElementById('ie-canvas');const r=c.getBoundingClientRect();
    const ev=(type,x,y)=>c.dispatchEvent(new PointerEvent(type,{bubbles:true,button:0,pointerId:1,
      clientX:r.left+x*r.width/c.width,clientY:r.top+y*r.height/c.height}));
    ev('pointerdown',400,300);ev('pointerup',400,300);
    ev('pointerdown',520,120);ev('pointermove',720,220);ev('pointerup',720,220);})()`);
  await sleep(400);
  const px = await js(`(()=>{const c=document.getElementById('ie-canvas');
    const d=c.getContext('2d').getImageData(620,170,1,1).data;return [d[0],d[1],d[2]]})()`);
  ok(px[2] > 150 && px[0] < 100, '藍色雲標註已畫入圖 ' + px.join(','));
  const undoOn = await js(`!document.getElementById('ie-undo').disabled`);
  ok(undoOn, '標註可復原');
  await js(`window.confirm=()=>true;document.getElementById('ie-cancel').click()`);
  await sleep(300);

  /* ---- #60 PDF 標註樣式庫 + 註解 ---- */
  const { PDFDocument } = require('pdf-lib');
  const doc = await PDFDocument.create();
  const pg = doc.addPage([595, 842]); pg.drawText('Page 1', { x: 50, y: 750, size: 20 });
  const bytes = await doc.save();
  await js(`window.__fixture = new Uint8Array(${JSON.stringify(Array.from(bytes))})`);
  await js(`window.AppBridge.openDocument('callout.pdf', window.__fixture, null, false)`);
  await sleep(1000);
  await js(`document.querySelector('[data-act="calloutStyles"]').click()`);
  await sleep(500);
  const gridCount = await js(`document.querySelectorAll('#modal-body .callout-style-btn').length`);
  ok(gridCount === 42, 'PDF 標註樣式庫 42 種');
  const selW = await js(`(()=>{const a=document.getElementById('callout-lib-arrow'),l=document.getElementById('callout-lib-leader');
    return {aw:a.getBoundingClientRect().width,lw:l.getBoundingClientRect().width,av:a.options[a.selectedIndex].text}})()`);
  ok(selW.aw>120 && selW.lw>120, '箭頭/引線下拉不擠壓截斷 '+JSON.stringify(selW));
  await js(`document.querySelector('#modal-body .callout-style-btn[data-style="紫色雲"]').click()`);
  await sleep(400);
  const toolNow = await js(`window.AppBridge.tool`);
  ok(toolNow === 'callout', '點選樣式即切到標註工具');
  // 模擬 overlay：點目標 -> 拖框 -> 文字 modal
  const rect = await js(`(()=>{const r=document.getElementById('overlay').getBoundingClientRect();
    return {l:r.left,t:r.top,w:r.width,h:r.height}})()`);
  const mouse = (type, fx, fy) => win.webContents.sendInputEvent({
    type, x: Math.round(rect.l + fx * rect.w), y: Math.round(rect.t + fy * rect.h),
    button: 'left', clickCount: 1 });
  mouse('mouseDown', 0.35, 0.25); await sleep(200);
  mouse('mouseMove', 0.6, 0.15); await sleep(150);
  mouse('mouseUp', 0.7, 0.1);
  await sleep(600);
  const modalText = await js(`(()=>{const t=document.querySelector('.te-editor');
    if(t){t.innerText='紫色雲標註';t.dispatchEvent(new Event('input',{bubbles:true}));}return !!t})()`);
  ok(modalText, '拖框後原地文字輸入');
  await js(`document.querySelector('.te-done').click()`);
  await sleep(600);
  const ann = await js(`(()=>{const a=window.AppBridge.pages[0].anns.find(x=>x.type==='callout');
    return a?{style:a.styleName,cloud:a.cloud,fill:a.fill,text:a.text,pts:a.points}:null})()`);
  ok(ann && ann.style === '紫色雲' && ann.cloud && ann.text === '紫色雲標註',
    'PDF 標註註解建立 ' + JSON.stringify(ann));
  // 屬性面板改樣式即時生效
  await js(`(()=>{const a=window.AppBridge.pages[0].anns.find(x=>x.type==='callout');
    window.AppBridge.selectedId=a.id;window.AppBridge.updateProps();})()`);
  await sleep(300);
  await js(`(()=>{const sel=document.getElementById('prop-callout-style');
    sel.value='黑色虛線';sel.dispatchEvent(new Event('change'));})()`);
  await sleep(300);
  const ann2 = await js(`(()=>{const a=window.AppBridge.pages[0].anns.find(x=>x.type==='callout');
    return {style:a.styleName,dashed:a.dashed,cloud:a.cloud}})()`);
  ok(ann2.style === '黑色虛線' && ann2.dashed && !ann2.cloud, '屬性面板換樣式即時生效');
  // 另存 PDF 含標註內容（buildOutput 不報錯且變大）
  const outLen = await js(`window.AppBridge.buildOutput(null).then(b=>b.length)`);
  ok(outLen > bytes.length, '另存 PDF 含標註 ' + outLen + ' > ' + bytes.length);
  // 引線形狀直線/折線隨選即時
  await js(`(()=>{const sel=document.getElementById('prop-leader-shape');sel.value='straight';sel.dispatchEvent(new Event('change',{bubbles:true}));})()`);
  await sleep(300);
  ok(await js(`window.AppBridge.pages[0].anns.find(x=>x.type==='callout').leaderShape==='straight'`),'引線可選直線');
  await js(`(()=>{const sel=document.getElementById('prop-leader-shape');sel.value='elbow';sel.dispatchEvent(new Event('change',{bubbles:true}));})()`);
  await sleep(200);
  ok(await js(`window.AppBridge.pages[0].anns.find(x=>x.type==='callout').leaderShape==='elbow'`),'引線可選折線');
  // 標註框八向控制點：只框文字框，拖右/上/左/下邊改大小，目標點不動
  await js(`window.AppBridge.setTool('callout');window.UxLayer.drawHandles();`);
  await sleep(300);
  const dirs = await js(`[...document.querySelectorAll('#ux-handles [data-handle-dir]')].map(h=>h.dataset.handleDir)`);
  ok(['n','s','e','w','ne','nw','se','sw'].every(d=>dirs.includes(d)),'標註框上下左右四角控制點 '+dirs.join(','));
  const before = await js(`(()=>{const a=window.AppBridge.pages[0].anns.find(x=>x.type==='callout');return{x:a.x,y:a.y,w:a.w,h:a.h,pt:a.points[0]}})()`);
  for (const [dir,dx,dy] of [['e',40,0],['n',0,-30],['w',-25,0],['s',0,35]]) {
    await js(`(()=>{const h=document.querySelector('#ux-handles [data-handle-dir="${dir}"]');const r=h.getBoundingClientRect();
      h.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,button:0,pointerId:9,clientX:r.left+5,clientY:r.top+5}));
      document.dispatchEvent(new PointerEvent('pointermove',{bubbles:true,button:0,pointerId:9,clientX:r.left+5+${dx},clientY:r.top+5+${dy}}));
      document.dispatchEvent(new PointerEvent('pointerup',{bubbles:true,button:0,pointerId:9,clientX:r.left+5+${dx},clientY:r.top+5+${dy}}));})()`);
    await sleep(250);
  }
  const after = await js(`(()=>{const a=window.AppBridge.pages[0].anns.find(x=>x.type==='callout');return{x:a.x,y:a.y,w:a.w,h:a.h,pt:a.points[0]}})()`);
  ok(after.w>before.w+20 && after.h>before.h+20 && after.x<before.x && after.y<before.y,
    '四邊拖曳改標註框大小 '+JSON.stringify({before,after}));
  ok(JSON.stringify(after.pt)===JSON.stringify(before.pt),'調整框大小不移動箭頭目標點');
  ok(errors.length === 0, 'console error 0' + (errors[0] ? ' ' + errors[0] : ''));
  console.log(`ui-callout-test: ${pass} pass, ${fail} fail`);
  app.exit(fail ? 1 : 0);
});
