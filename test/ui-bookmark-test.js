/* #66 書籤層級 UI：拖曳成子書籤、Tab 縮排、展開/收合、工具列。
   執行：xvfb-run -a npx electron --no-sandbox test/ui-bookmark-test.js */
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('fs'); const path = require('path');
const ROOT = path.join(__dirname, '..');
app.commandLine.appendSwitch('no-sandbox'); app.disableHardwareAcceleration();
let store = {};
ipcMain.handle('read-file-path', async (_e, p) => fs.existsSync(p) ? { name: path.basename(p), path: p, bytes: new Uint8Array(fs.readFileSync(p)) } : null);
ipcMain.handle('store-get', async () => store);
ipcMain.handle('store-set', async (_e, d) => { store = Object.assign({}, store, d); return store; });
ipcMain.handle('read-font', async () => new Uint8Array(fs.readFileSync(path.join(ROOT, 'assets/NotoSansTC-Regular.otf'))));
ipcMain.handle('read-icc', async () => new Uint8Array(fs.readFileSync(path.join(ROOT, 'assets/sRGB.icc'))));
ipcMain.handle('pending-open', async () => null);
ipcMain.handle('app-version', async () => 'test');
for (const ch of ['open-pdf','open-files','save-file','save-pdf','clipboard-read','clipboard-write-text',
  'clipboard-write-image','rust-engine','llm-chat','llm-test','print-pdf','check-update'])
  ipcMain.handle(ch, async () => null);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const results = [];
const check = (n, ok, d) => { results.push(ok); console.log((ok ? 'PASS ' : 'FAIL ') + n + (d ? ' — ' + d : '')); };

app.whenReady().then(async () => {
  const L = require('@cantoo/pdf-lib');
  const doc = await L.PDFDocument.create();
  for (let i = 0; i < 4; i++) doc.addPage([595, 842]);
  fs.writeFileSync('/tmp/bm-fixture.pdf', await doc.save());
  const win = new BrowserWindow({ width: 1400, height: 900, show: true,
    webPreferences: { preload: path.join(ROOT, 'src/preload.js'), contextIsolation: true, nodeIntegration: false } });
  const errs = []; win.webContents.on('console-message', (_e, lv, m) => { if (lv >= 3) errs.push(m); });
  await win.loadFile(path.join(ROOT, 'src/renderer/index.html'));
  const js = s => win.webContents.executeJavaScript(s);
  await sleep(1500);
  await js(`(async()=>{const f=await window.api.readFilePath('/tmp/bm-fixture.pdf');
    await window.AppBridge.openDocument(f.name,f.bytes,f.path,false);
    window.AppBridge.extras.bookmarks=[
      {title:'第一章',page:0,depth:0},{title:'1.1',page:1,depth:1},
      {title:'第二章',page:2,depth:0},{title:'第三章',page:3,depth:0}];
    window.AppBridge.renderOutline();})()`);
  await sleep(400);
  check('工具列存在', await js(`!!document.querySelector('.bm-toolbar [data-bm="indent"]')`));
  check('縮排顯示', await js(`document.querySelector('[data-bm-index="1"]').style.paddingLeft==='26px'`));
  // 拖曳第三章到第一章中間 = 成為子書籤
  await js(`(()=>{const from=document.querySelector('[data-bm-index="3"]');
    const to=document.querySelector('[data-bm-index="0"]');
    const dt=new DataTransfer();
    from.dispatchEvent(new DragEvent('dragstart',{bubbles:true,dataTransfer:dt}));
    const r=to.getBoundingClientRect();
    to.dispatchEvent(new DragEvent('drop',{bubbles:true,dataTransfer:dt,clientY:r.top+r.height/2}));})()`);
  await sleep(300);
  let bms = await js(`window.AppBridge.extras.bookmarks.map(b=>b.title+':'+b.depth)`);
  check('拖曳成為子書籤', bms.includes('第三章:1'), bms.join(','));
  // 收合第一章後子書籤隱藏
  await js(`document.querySelector('[data-bm-index="0"] .bm-toggle').click()`);
  await sleep(200);
  check('收合隱藏子層', await js(`!document.querySelector('[data-bm-index="1"]')`));
  await js(`document.querySelector('[data-bm-index="0"] .bm-toggle').click()`);
  await sleep(200);
  check('展開顯示子層', await js(`!!document.querySelector('[data-bm-index="1"]')`));
  // Tab 縮排第二章
  const idx = await js(`window.AppBridge.extras.bookmarks.findIndex(b=>b.title==='第二章')`);
  await js(`(()=>{const el=document.querySelector('[data-bm-index="${idx}"]');el.focus();
    el.dispatchEvent(new KeyboardEvent('keydown',{key:'Tab',bubbles:true,cancelable:true}));})()`);
  await sleep(300);
  bms = await js(`window.AppBridge.extras.bookmarks.map(b=>b.title+':'+b.depth)`);
  check('Tab 縮排', bms.some(x => x === '第二章:1'), bms.join(','));
  // 複選：Ctrl 點選第二、三章後一起降層，再一起刪除
  await js(`window.AppBridge.extras.bookmarks=[{title:'A',page:0,depth:0},{title:'B',page:1,depth:0},{title:'C',page:2,depth:0},{title:'D',page:3,depth:0}];window.AppBridge.renderOutline();document.querySelector('[data-bm-index="1"]').click();`);
  await sleep(200);
  await js(`document.querySelector('[data-bm-index="2"]').dispatchEvent(new MouseEvent('click',{bubbles:true,ctrlKey:true}));`);
  await sleep(200);
  check('Ctrl複選2個', await js(`window.AppBridge.selectedBookmarks.length===2 && document.querySelectorAll('.bm-check:checked').length===2`));
  await js(`document.querySelector('[data-bm="indent"]').click()`);
  await sleep(200);
  bms = await js(`window.AppBridge.extras.bookmarks.map(b=>b.title+':'+b.depth)`);
  check('複選一起降層', bms.join(',')==='A:0,B:1,C:1,D:0', bms.join(','));
  await js(`document.querySelector('[data-bm="outdent"]').click()`);
  await sleep(200);
  bms = await js(`window.AppBridge.extras.bookmarks.map(b=>b.title+':'+b.depth)`);
  check('複選一起升層', bms.join(',')==='A:0,B:0,C:0,D:0', bms.join(','));
  // Shift 範圍選取 B-D，拖到 A 成子書籤
  await js(`document.querySelector('[data-bm-index="1"]').click()`);
  await sleep(200);
  await js(`document.querySelector('[data-bm-index="3"]').dispatchEvent(new MouseEvent('click',{bubbles:true,shiftKey:true}))`);
  await sleep(200);
  check('Shift範圍複選3個', await js(`window.AppBridge.selectedBookmarks.length===3`));
  await js(`(()=>{const from=document.querySelector('[data-bm-index="1"]');const to=document.querySelector('[data-bm-index="0"]');const dt=new DataTransfer();
    from.dispatchEvent(new DragEvent('dragstart',{bubbles:true,dataTransfer:dt}));const r=to.getBoundingClientRect();
    to.dispatchEvent(new DragEvent('drop',{bubbles:true,dataTransfer:dt,clientY:r.top+r.height/2}));})()`);
  await sleep(200);
  bms = await js(`window.AppBridge.extras.bookmarks.map(b=>b.title+':'+b.depth)`);
  check('複選一起拖曳成子層', bms.join(',')==='A:0,B:1,C:1,D:1', bms.join(','));
  await js(`document.querySelector('[data-bm="delete"]').click()`);
  await sleep(200);
  bms = await js(`window.AppBridge.extras.bookmarks.map(b=>b.title)`);
  check('複選一起刪除', bms.join(',')==='A', bms.join(','));
  // 截圖情境：降層父書籤時，子層與孫層整棵子樹一起降；升層亦然且不誤傷後續同層。
  await js(`window.AppBridge.extras.bookmarks=[
    {title:'Safety',page:0,depth:0},{title:'Flying Safely',page:0,depth:0},
    {title:'Preflight',page:0,depth:1},{title:'Checklist',page:0,depth:2},
    {title:'Environment',page:0,depth:0},{title:'Warnings',page:0,depth:0}];
    window.AppBridge.renderOutline();document.querySelector('[data-bm-index="1"]').click();`);
  await sleep(200);
  await js(`document.querySelector('[data-bm="indent"]').click()`);
  await sleep(200);
  bms = await js(`window.AppBridge.extras.bookmarks.map(b=>b.title+':'+b.depth)`);
  check('降層整棵子樹跟著降', bms.join(',')==='Safety:0,Flying Safely:1,Preflight:2,Checklist:3,Environment:0,Warnings:0', bms.join(','));
  await js(`document.querySelector('[data-bm="outdent"]').click()`);
  await sleep(200);
  bms = await js(`window.AppBridge.extras.bookmarks.map(b=>b.title+':'+b.depth)`);
  check('升層整棵子樹跟著升且不誤傷同層', bms.join(',')==='Safety:0,Flying Safely:0,Preflight:1,Checklist:2,Environment:0,Warnings:0', bms.join(','));
  // 截圖情境：Safety 下四個同層，Flying 升層後其餘三個留在 Safety 下
  await js(`window.AppBridge.extras.bookmarks=[
    {title:'Safety',page:0,depth:0},{title:'Flying Safely',page:0,depth:1},
    {title:'Preflight',page:0,depth:1},{title:'Environment',page:0,depth:1},
    {title:'Warnings',page:0,depth:1}];
    window.AppBridge.renderOutline();document.querySelector('[data-bm-index="1"]').click();`);
  await sleep(200);
  await js(`document.querySelector('[data-bm="outdent"]').click()`);
  await sleep(200);
  bms = await js(`window.AppBridge.extras.bookmarks.map(b=>b.title+':'+b.depth)`);
  check('截圖升層不誤掛後續同層', bms.join(',')==='Safety:0,Preflight:1,Environment:1,Warnings:1,Flying Safely:0', bms.join(','));
  await js(`document.querySelector('[data-side="outline"]').click()`); await sleep(300);
  // 拖曳父書籤 B 到 D 後面：B1/B2 整棵跟著；再往左拖 Flying 升層
  await js(`window.AppBridge.extras.bookmarks=[
    {title:'A',page:0,depth:0},{title:'B',page:0,depth:0},{title:'B1',page:0,depth:1},
    {title:'B2',page:0,depth:1},{title:'C',page:0,depth:0},{title:'D',page:0,depth:0}];
    window.AppBridge.renderOutline();`);
  await sleep(200);
  await js(`(()=>{const from=document.querySelector('[data-bm-index="1"]');const to=document.querySelector('[data-bm-index="5"]');
    const dt=new DataTransfer();const fr=from.getBoundingClientRect(),r=to.getBoundingClientRect();
    from.dispatchEvent(new DragEvent('dragstart',{bubbles:true,dataTransfer:dt,clientX:fr.left+60,clientY:fr.top+5}));
    to.dispatchEvent(new DragEvent('drop',{bubbles:true,dataTransfer:dt,clientX:fr.left+60,clientY:r.bottom-2}));})()`);
  await sleep(200);
  bms = await js(`window.AppBridge.extras.bookmarks.map(b=>b.title+':'+b.depth)`);
  check('拖曳父書籤整棵改順序', bms.join(',')==='A:0,C:0,D:0,B:0,B1:1,B2:1', bms.join(','));
  await js(`window.AppBridge.extras.bookmarks=[
    {title:'Safety',page:0,depth:0},{title:'Flying Safely',page:0,depth:1},
    {title:'Preflight',page:0,depth:1},{title:'Environment',page:0,depth:1},
    {title:'Warnings',page:0,depth:1}];
    window.AppBridge.renderOutline();`);
  await sleep(200);
  await js(`(()=>{const from=document.querySelector('[data-bm-index="1"]');const to=document.querySelector('[data-bm-index="2"]');
    const dt=new DataTransfer();const fr=from.getBoundingClientRect(),r=to.getBoundingClientRect();
    from.dispatchEvent(new DragEvent('dragstart',{bubbles:true,dataTransfer:dt,clientX:fr.left+80,clientY:fr.top+5}));
    to.dispatchEvent(new DragEvent('drop',{bubbles:true,dataTransfer:dt,clientX:fr.left+80-48,clientY:r.bottom-2}));})()`);
  await sleep(200);
  bms = await js(`window.AppBridge.extras.bookmarks.map(b=>b.title+':'+b.depth)`);
  check('往左拖曳升層不誤掛兄弟', bms.join(',')==='Safety:0,Preflight:1,Environment:1,Warnings:1,Flying Safely:0', bms.join(','));
  // #118 原地左右拖曳改層級：放回自己身上生效、拖曳中顯示層級指示
  await js(`window.AppBridge.extras.bookmarks=[
    {title:'A',page:0,depth:0},{title:'B',page:0,depth:0},{title:'B1',page:0,depth:1},
    {title:'C',page:0,depth:0}];
    window.AppBridge.renderOutline();`);
  await sleep(200);
  const hint = await js(`(()=>{const from=document.querySelector('[data-bm-index="1"]');
    const dt=new DataTransfer();const fr=from.getBoundingClientRect();
    from.dispatchEvent(new DragEvent('dragstart',{bubbles:true,dataTransfer:dt,clientX:fr.left+60,clientY:fr.top+5}));
    from.dispatchEvent(new DragEvent('dragover',{bubbles:true,dataTransfer:dt,clientX:fr.left+84,clientY:fr.top+fr.height/2}));
    return {depth:from.dataset.bmDropDepth||null,
      indent:from.style.getPropertyValue('--bm-drop-indent'),
      status:document.querySelector('#status-msg').textContent};})()`);
  check('拖曳中顯示層級指示', hint.depth === '1' && hint.indent === '26px' && hint.status.includes('第 2 層'),
    JSON.stringify(hint));
  await js(`(()=>{const from=document.querySelector('[data-bm-index="1"]');
    const dt=new DataTransfer();const fr=from.getBoundingClientRect();
    from.dispatchEvent(new DragEvent('dragstart',{bubbles:true,dataTransfer:dt,clientX:fr.left+60,clientY:fr.top+5}));
    from.dispatchEvent(new DragEvent('drop',{bubbles:true,dataTransfer:dt,clientX:fr.left+84,clientY:fr.top+fr.height/2}));})()`);
  await sleep(200);
  bms = await js(`window.AppBridge.extras.bookmarks.map(b=>b.title+':'+b.depth)`);
  check('原地右拖降層整棵', bms.join(',')==='A:0,B:1,B1:2,C:0', bms.join(','));
  await js(`(()=>{const from=document.querySelector('[data-bm-index="1"]');
    const dt=new DataTransfer();const fr=from.getBoundingClientRect();
    from.dispatchEvent(new DragEvent('dragstart',{bubbles:true,dataTransfer:dt,clientX:fr.left+84,clientY:fr.top+5}));
    from.dispatchEvent(new DragEvent('drop',{bubbles:true,dataTransfer:dt,clientX:fr.left+60,clientY:fr.top+fr.height/2}));})()`);
  await sleep(200);
  bms = await js(`window.AppBridge.extras.bookmarks.map(b=>b.title+':'+b.depth)`);
  check('原地左拖升層整棵', bms.join(',')==='A:0,B:0,B1:1,C:0', bms.join(','));
  // 第一個書籤原地右拖：不合法整批不動
  await js(`(()=>{const from=document.querySelector('[data-bm-index="0"]');
    const dt=new DataTransfer();const fr=from.getBoundingClientRect();
    from.dispatchEvent(new DragEvent('dragstart',{bubbles:true,dataTransfer:dt,clientX:fr.left+60,clientY:fr.top+5}));
    from.dispatchEvent(new DragEvent('drop',{bubbles:true,dataTransfer:dt,clientX:fr.left+84,clientY:fr.top+fr.height/2}));})()`);
  await sleep(200);
  bms = await js(`window.AppBridge.extras.bookmarks.map(b=>b.title+':'+b.depth)`);
  check('第一個書籤右拖不合法不動', bms.join(',')==='A:0,B:0,B1:1,C:0', bms.join(','));
  // 複選一起原地右拖改層級
  await js(`window.AppBridge.extras.bookmarks=[
    {title:'A',page:0,depth:0},{title:'B',page:0,depth:0},
    {title:'C',page:0,depth:0},{title:'D',page:0,depth:0}];
    window.AppBridge.renderOutline();document.querySelector('[data-bm-index="1"]').click();`);
  await sleep(200);
  await js(`document.querySelector('[data-bm-index="2"]').dispatchEvent(new MouseEvent('click',{bubbles:true,ctrlKey:true}));`);
  await sleep(200);
  await js(`(()=>{const from=document.querySelector('[data-bm-index="1"]');
    const dt=new DataTransfer();const fr=from.getBoundingClientRect();
    from.dispatchEvent(new DragEvent('dragstart',{bubbles:true,dataTransfer:dt,clientX:fr.left+60,clientY:fr.top+5}));
    from.dispatchEvent(new DragEvent('drop',{bubbles:true,dataTransfer:dt,clientX:fr.left+84,clientY:fr.top+fr.height/2}));})()`);
  await sleep(200);
  bms = await js(`window.AppBridge.extras.bookmarks.map(b=>b.title+':'+b.depth)`);
  check('複選一起原地右拖降層', bms.join(',')==='A:0,B:1,C:1,D:0', bms.join(','));
  // 拖到面板空白處左拖升層
  await js(`document.querySelector('[data-bm-index="1"]').click()`);
  await sleep(200);
  await js(`(()=>{const from=document.querySelector('[data-bm-index="1"]');
    const box=document.querySelector('#side-outline');
    const dt=new DataTransfer();const fr=from.getBoundingClientRect();
    from.dispatchEvent(new DragEvent('dragstart',{bubbles:true,dataTransfer:dt,clientX:fr.left+84,clientY:fr.top+5}));
    box.dispatchEvent(new DragEvent('drop',{bubbles:true,dataTransfer:dt,clientX:fr.left+60,clientY:fr.bottom+80}));})()`);
  await sleep(200);
  bms = await js(`window.AppBridge.extras.bookmarks.map(b=>b.title+':'+b.depth)`);
  check('拖到空白處左拖升層', bms.join(',')==='A:0,C:1,B:0,D:0', bms.join(','));
  // 一鍵全選：含收合隱藏的子書籤；再按一次取消全選；Ctrl+A 亦全選
  await js(`window.AppBridge.extras.bookmarks=[
    {title:'A',page:0,depth:0,collapsed:true},{title:'A1',page:0,depth:1},
    {title:'A2',page:0,depth:1},{title:'B',page:0,depth:0}];
    window.AppBridge.renderOutline();`);
  await sleep(200);
  check('全選按鈕存在', await js(`['全選','Select All','Выбрать всё'].includes(document.querySelector('[data-bm="select-all"]').textContent)`),
    await js(`document.querySelector('[data-bm="select-all"]')?.textContent + ' sel=' + window.AppBridge.selectedBookmarks.length`));
  const clickBmBtn = async () => {
    const r = await js(`(()=>{const b=document.querySelector('[data-bm="select-all"]');b.scrollIntoView();const x=b.getBoundingClientRect();return {x:Math.round(x.left+x.width/2),y:Math.round(x.top+x.height/2)};})()`);
    win.webContents.sendInputEvent({ type: 'mouseDown', x: r.x, y: r.y, button: 'left', clickCount: 1 });
    win.webContents.sendInputEvent({ type: 'mouseUp', x: r.x, y: r.y, button: 'left', clickCount: 1 });
    await sleep(250);
  };
  await clickBmBtn();
  check('一鍵全選含收合子書籤', await js(`window.AppBridge.selectedBookmarks.length===4 && document.querySelector('.bm-count').textContent.includes('4') && ['取消全選','Deselect All','Снять выделение'].includes(document.querySelector('[data-bm="select-all"]').textContent)`));
  await clickBmBtn();
  check('取消全選', await js(`window.AppBridge.selectedBookmarks.length===0 && ['全選','Select All','Выбрать всё'].includes(document.querySelector('[data-bm="select-all"]').textContent)`));
  await js(`(()=>{const el=document.querySelector('[data-bm-index="0"]');el.focus();
    el.dispatchEvent(new KeyboardEvent('keydown',{key:'a',ctrlKey:true,bubbles:true,cancelable:true}));})()`);
  await sleep(200);
  check('Ctrl+A 全選', await js(`window.AppBridge.selectedBookmarks.length===4`));
  await js(`document.querySelector('[data-bm="delete"]').click()`);
  await sleep(200);
  check('全選後批次刪除', await js(`window.AppBridge.extras.bookmarks.length===0`));
  check('console error 0', errs.length === 0, errs[0] || '');
  const ok = results.every(Boolean);
  console.log('ui-bookmark: ' + (ok ? 'PASS' : 'FAIL') + ' ' + results.filter(Boolean).length + '/' + results.length);
  app.exit(ok ? 0 : 1);
});
