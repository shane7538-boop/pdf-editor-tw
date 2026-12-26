/* 列印對話框 UI 實測（#58）：印表機清單、預覽、範圍、送印參數。
   執行：xvfb-run -a npx electron --no-sandbox test/ui-print-test.js */
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
app.commandLine.appendSwitch('no-sandbox');
app.disableHardwareAcceleration();
let store = {}, printed = null, printHtmlCount = 0, savedPrintPdf = null;
ipcMain.handle('store-get', async () => store);
ipcMain.handle('store-set', async (_e, d) => { store = Object.assign({}, store, d); return store; });
ipcMain.handle('read-font', async () => new Uint8Array(fs.readFileSync(path.join(ROOT, 'assets/NotoSansTC-Regular.otf'))));
ipcMain.handle('read-icc', async () => new Uint8Array(fs.readFileSync(path.join(ROOT, 'assets/sRGB.icc'))));
ipcMain.handle('list-printers', async () => [
  { name: '測試印表機 A', displayName: '測試印表機 A', isDefault: true, status: 0 },
  { name: '測試印表機 B', displayName: '測試印表機 B', isDefault: false, status: 0 },
  { name: 'Microsoft Print to PDF', displayName: 'Microsoft Print to PDF', isDefault: false, status: 0 }]);
ipcMain.handle('print-html', async (_e, opts) => { printed = opts; printHtmlCount++; return true; });
ipcMain.handle('save-pdf', async (_e, bytes, name) => {
  savedPrintPdf = { name, head: Buffer.from(bytes).subarray(0, 4).toString(), len: bytes.length };
  return 'C:\\Users\\test\\' + name;
});
ipcMain.handle('print-pdf', async () => true);
for (const ch of ['open-pdf','open-files','open-external','save-file','choose-folder',
  'clipboard-read','clipboard-write-text','clipboard-write-image','encrypt-pdf','sign-pdf',
  'office-to-pdf','scanner-list','scanner-scan','verify-signatures','tsa-request','pending-open',
  'app-version','read-file-path','open-image','save-overwrite','save-to-folder','email-document',
  'url-to-pdf','html-to-pdf','ocr-start','ocr-recognize','ocr-cancel','check-update',
  'open-app-folder','watch-folder-start','watch-folder-stop','rust-engine','llm-chat','llm-test',
  'model-search','model-files','model-download','model-cancel','model-list','model-start',
  'model-stop','model-status','model-runtime-install'])
  ipcMain.handle(ch, async () => null);
let pass = 0, fail = 0;
const ok = (c, n) => { if (c) { pass++; console.log('  ok', n); } else { fail++; console.log('  FAIL', n); } };
const sleep = ms => new Promise(r => setTimeout(r, ms));
app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: 1600, height: 972, show: false,
    webPreferences: { preload: path.join(ROOT, 'src/preload.js'), contextIsolation: true } });
  const errors = [];
  win.webContents.on('console-message', (_e, level, msg) => { if (level >= 3) errors.push(msg); });
  await win.loadFile(path.join(ROOT, 'src/renderer/index.html'));
  await sleep(1500);
  const js = s => win.webContents.executeJavaScript(s);
  const { PDFDocument, rgb } = require('pdf-lib');
  const doc = await PDFDocument.create();
  for (let i = 0; i < 3; i++) { const pg = doc.addPage([595, 842]);
    pg.drawRectangle({ x: 0, y: 0, width: 595, height: 842, color: rgb(1, 0, 0) });
    pg.drawText('Page ' + (i + 1), { x: 50, y: 750, size: 20 }); }
  const bytes = await doc.save();
  await js(`window.__fixture = new Uint8Array(${JSON.stringify(Array.from(bytes))})`);
  await js(`window.AppBridge.openDocument('print.pdf', window.__fixture, null, false)`);
  await sleep(1000);
  // 點列印（快速存取或檔案頁籤）；先清上次執行記住的列印視窗大小，
  // 否則起始寬度受 localStorage 殘留影響，拖曳拉伸斷言不 deterministic
  //（拖曳下限 720px 是刻意 clamp，起始 780 時拖 -160 只會到 720）。
  await js(`localStorage.removeItem('printModalSize')`);
  const clicked = await js(`(()=>{const b=document.querySelector('[data-act="print"]');if(b){b.click();return true}return false})()`);
  ok(clicked, '點列印按鈕');
  await sleep(1200);
  const info = await js(`(()=>{const q=id=>document.getElementById(id);return {
    printer:q('pr-printer')?q('pr-printer').value:null,
    options:q('pr-printer')?q('pr-printer').options.length:0,
    paper:q('pr-paper-label')?q('pr-paper-label').textContent:'',
    scale:q('pr-scale-label')?q('pr-scale-label').textContent:'',
    nav:q('pr-nav-label')?q('pr-nav-label').textContent:'',
    range:q('pr-range-info')?q('pr-range-info').textContent:'',
    wide:document.getElementById('modal').classList.contains('modal-wide')}})()`);
  ok(info.printer === '測試印表機 A' && info.options === 3, '印表機下拉含系統清單預設選取');
  ok(/210 x 297/.test(info.paper), '預覽紙張 mm ' + info.paper);
  ok(/縮放：\d+%/.test(info.scale), '預覽縮放% ' + info.scale);
  ok(/紙張 1 \/ 3/.test(info.nav), '頁碼導覽 ' + info.nav);
  ok(info.wide, '寬版對話框');
  // 「多頁」只在「每張多頁」模式啟用，其他縮放類型停用
  const nupStates = await js(`(async()=>{const t=document.getElementById('pr-type');
    const n=document.getElementById('pr-nup');const out={fit:n.disabled};
    t.value='nup';t.dispatchEvent(new Event('change'));
    await new Promise(r=>setTimeout(r,400));out.nup=n.disabled;
    t.value='fit';t.dispatchEvent(new Event('change'));
    await new Promise(r=>setTimeout(r,400));out.backFit=n.disabled;return out})()`);
  ok(nupStates.fit && !nupStates.nup && nupStates.backFit,
    '多頁僅每張多頁模式啟用 ' + JSON.stringify(nupStates));
  // 「自定義」範圍輸入框只在選自定義時啟用
  const customStates = await js(`(async()=>{const c=document.getElementById('pr-custom');
    const out={all:c.disabled};
    document.querySelector('#pr-range-seg button[data-v="custom"]').click();
    await new Promise(r=>setTimeout(r,400));out.custom=c.disabled;
    document.querySelector('#pr-range-seg button[data-v="all"]').click();
    await new Promise(r=>setTimeout(r,400));out.backAll=c.disabled;return out})()`);
  ok(customStates.all && !customStates.custom && customStates.backAll,
    '自定義範圍僅自定義啟用 ' + JSON.stringify(customStates));
  // 灰階預覽即時 + 新增黑白：紅色區塊灰階後 R=G=B，黑白後只剩 0/255
  const grayBw = await js(`(async()=>{const scan=()=>{const c=document.getElementById('pr-canvas');
      const d=c.getContext('2d').getImageData(0,0,c.width,c.height).data;
      let red=0,grayish=0,nonBw=0,black=0;
      for(let i=0;i<d.length;i+=16){const r=d[i],g=d[i+1],b=d[i+2];
        if(r>180&&g<90&&b<90)red++;
        if(r>40&&r<200&&Math.abs(r-g)<=2&&Math.abs(g-b)<=2)grayish++;
        if(!((r===0||r===255)&&r===g&&g===b))nonBw++;
        if(r===0&&g===0&&b===0)black++;}
      return {red,grayish,nonBw,black}};
    const out={color:scan()};
    for(let k=0;k<20&&out.color.red<=50;k++){
      await new Promise(r=>setTimeout(r,300));out.color=scan();}
    const gr=document.getElementById('pr-gray');gr.checked=true;
    gr.dispatchEvent(new Event('change'));
    await new Promise(r=>setTimeout(r,700));out.gray=scan();
    for(let k=0;k<20&&out.gray.grayish<=1000;k++){
      await new Promise(r=>setTimeout(r,300));out.gray=scan();}
    const bw=document.getElementById('pr-bw');bw.checked=true;
    bw.dispatchEvent(new Event('change'));
    await new Promise(r=>setTimeout(r,700));out.bw=scan();
    for(let k=0;k<20&&out.bw.black<=1000;k++){
      await new Promise(r=>setTimeout(r,300));out.bw=scan();}
    gr.checked=false;bw.checked=false;
    gr.dispatchEvent(new Event('change'));
    await new Promise(r=>setTimeout(r,700));out.back=scan();
    for(let k=0;k<20&&out.back.red<=50;k++){
      await new Promise(r=>setTimeout(r,300));out.back=scan();}return out})()`);
  ok(grayBw.color.red > 50 && grayBw.gray.red === 0 && grayBw.gray.grayish > 50,
    '灰階預覽即時 ' + JSON.stringify(grayBw));
  ok(grayBw.bw.nonBw === 0 && grayBw.bw.black > 1000 && grayBw.back.red > 50,
    '黑白預覽即時二值化+取消回復彩色 ' + JSON.stringify(grayBw.bw));
  // 自定義範圍 1,3 + 選印表機 B + 雙面長邊
  await js(`(()=>{document.querySelector('#pr-range-seg button[data-v="custom"]').click();
    const c=document.getElementById('pr-custom');c.value='1,3';c.dispatchEvent(new Event('input'));
    document.getElementById('pr-printer').value='測試印表機 B';
    document.getElementById('pr-duplex').value='long';})()`);
  await sleep(600);
  const nav2 = await js(`document.getElementById('pr-nav-label').textContent`);
  ok(/紙張 1 \/ 2/.test(nav2), '自定義範圍更新預覽 ' + nav2);
  // #106 小冊子預覽：自動橫向、提示、無關控制停用、空白頁標示
  await js(`(()=>{document.querySelector('#pr-range-seg button[data-v="all"]').click();
    const t=document.getElementById('pr-type');t.value='booklet';
    t.dispatchEvent(new Event('change'));})()`);
  await sleep(800);
  const bk = await js(`(()=>({paper:document.getElementById('pr-paper-label').textContent,
    scale:document.getElementById('pr-scale-label').textContent,
    nav:document.getElementById('pr-nav-label').textContent,
    hint:!document.getElementById('pr-booklet-hint').hidden,
    zoomDis:document.getElementById('pr-zoom').disabled,
    nupDis:document.getElementById('pr-nup').disabled,
    cw:document.getElementById('pr-canvas').width,
    ch:document.getElementById('pr-canvas').height}))()`);
  ok(/297 x 210/.test(bk.paper) && /小冊子/.test(bk.paper), '小冊子預覽橫向紙 ' + bk.paper);
  ok(bk.cw > bk.ch, '小冊子預覽畫布橫向 ' + bk.cw + 'x' + bk.ch);
  ok(bk.hint && bk.zoomDis && bk.nupDis, '小冊子提示+縮放/多頁停用');
  ok(/空白頁/.test(bk.nav), '小冊子首張空白頁標示 ' + bk.nav);
  // #143 方向選橫向（自動旋轉維持預設勾選）預覽必須變橫式紙；直向/自動回復直式
  const orientStates = await js(`(async()=>{const t=document.getElementById('pr-type');
    const n=document.getElementById('pr-nup');const o=document.getElementById('pr-orient');
    const out={autoRotate:document.getElementById('pr-autorotate').checked};
    const snap=()=>({paper:document.getElementById('pr-paper-label').textContent,
      cw:document.getElementById('pr-canvas').width,
      ch:document.getElementById('pr-canvas').height});
    t.value='nup';n.value='2x1';o.value='landscape';
    o.dispatchEvent(new Event('change'));
    await new Promise(r=>setTimeout(r,700));out.landscape=snap();
    o.value='portrait';o.dispatchEvent(new Event('change'));
    await new Promise(r=>setTimeout(r,700));out.portrait=snap();
    o.value='auto';o.dispatchEvent(new Event('change'));
    await new Promise(r=>setTimeout(r,700));out.auto=snap();return out})()`);
  ok(orientStates.autoRotate && /297 x 210/.test(orientStates.landscape.paper) &&
    orientStates.landscape.cw > orientStates.landscape.ch,
    '#143 橫向預覽橫式紙 ' + JSON.stringify(orientStates.landscape));
  ok(/210 x 297/.test(orientStates.portrait.paper) &&
    orientStates.portrait.ch > orientStates.portrait.cw &&
    /210 x 297/.test(orientStates.auto.paper),
    '#143 直向/自動預覽直式紙 ' + JSON.stringify(orientStates));
  // #141 預覽區真實滑鼠滾輪換頁；左欄滾輪只捲設定、不換頁
  await js(`(()=>{const t=document.getElementById('pr-type');t.value='fit';
    t.dispatchEvent(new Event('change'));})()`);
  await sleep(700);
  // sendInputEvent 滾輪注入在 xvfb 下約延遲 1 秒才送達，輪詢等頁碼變化
  const wheelAt = async (pt, deltaY, expectRe) => {
    win.webContents.sendInputEvent({ type: 'mouseMove', x: Math.round(pt.x), y: Math.round(pt.y) });
    await sleep(100);
    win.webContents.sendInputEvent({ type: 'mouseWheel', x: Math.round(pt.x), y: Math.round(pt.y),
      deltaX: 0, deltaY, canScroll: true });
    let nav = '';
    for (let i = 0; i < 30; i++) {
      await sleep(200);
      nav = await js(`document.getElementById('pr-nav-label').textContent`);
      if (expectRe && expectRe.test(nav)) break;
      if (!expectRe && i >= 7) break; // 不換頁的情況等足延遲再判定
    }
    return nav;
  };
  const previewPt = await js(`(()=>{const r=document.querySelector('.print-preview')
    .getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2}})()`);
  const navWheel1 = await wheelAt(previewPt, -240, /紙張 2 \/ 3/);
  ok(/紙張 2 \/ 3/.test(navWheel1), '#141 預覽滾輪向下換下一張 ' + navWheel1);
  const navWheel2 = await wheelAt(previewPt, -240, /紙張 3 \/ 3/);
  const navWheelEnd = await wheelAt(previewPt, -240);
  ok(/紙張 3 \/ 3/.test(navWheel2) && /紙張 3 \/ 3/.test(navWheelEnd),
    '#141 滾到底停在最後一張不繞回 ' + navWheel2 + ' / ' + navWheelEnd);
  const navWheelUp = await wheelAt(previewPt, 240, /紙張 2 \/ 3/);
  ok(/紙張 2 \/ 3/.test(navWheelUp), '#141 預覽滾輪向上換上一張 ' + navWheelUp);
  const settingsPt = await js(`(()=>{const r=document.querySelector('.print-settings')
    .getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+80}})()`);
  const navSettingsWheel = await wheelAt(settingsPt, -240);
  ok(/紙張 2 \/ 3/.test(navSettingsWheel),
    '#141 左欄滾輪不換頁 ' + navSettingsWheel);
  await js(`(()=>{document.querySelector('.print-settings').scrollTop=0;
    const t=document.getElementById('pr-type');t.value='booklet';
    t.dispatchEvent(new Event('change'));})()`);
  await sleep(700);
  // #106 列印視窗拉大：左欄維持初始寬度不佔一半，預覽紙張跟著放大置中，
  // 下方導覽列跟紙張同寬置中（wang 2026-12-25 截圖 97a44079）
  const measure = () => js(`(()=>{const m=document.getElementById('modal');
    const s=document.querySelector('.print-settings').getBoundingClientRect();
    const p=document.querySelector('.print-preview').getBoundingClientRect();
    const sh=document.getElementById('pr-sheet').getBoundingClientRect();
    const nv=document.querySelector('.pr-nav').getBoundingClientRect();
    const c=document.getElementById('pr-canvas');
    return {mw:m.offsetWidth,mh:m.offsetHeight,sw:s.width,pw:p.width,
      cw:c.width,ch:c.height,sheetW:sh.width,navW:nv.width,
      centerDiff:Math.abs((sh.left+sh.right)/2-(p.left+p.right)/2),
      navCenterDiff:Math.abs((nv.left+nv.right)/2-(sh.left+sh.right)/2),
      x:m.getBoundingClientRect().right-3,y:m.getBoundingClientRect().bottom-3}})()`);
  const dragCorner = async (from, dx, dy) => {
    win.webContents.sendInputEvent({ type: 'mouseDown', x: Math.round(from.x), y: Math.round(from.y), button: 'left', clickCount: 1 });
    win.webContents.sendInputEvent({ type: 'mouseMove', x: Math.round(from.x) + dx, y: Math.round(from.y) + dy });
    await sleep(300);
    win.webContents.sendInputEvent({ type: 'mouseUp', x: Math.round(from.x) + dx, y: Math.round(from.y) + dy, button: 'left' });
    await sleep(700);
  };
  const before = await measure();
  await dragCorner(before, 300, 60);
  const big = await measure();
  ok(big.mw > before.mw + 150, '列印視窗拉大 ' + before.mw + ' -> ' + big.mw);
  ok(Math.abs(big.sw - before.sw) <= 3 && big.sw < big.mw * 0.45,
    '拉大後左欄維持初始寬度不佔一半 ' + Math.round(before.sw) + ' -> ' + Math.round(big.sw) +
    ' / 視窗 ' + big.mw);
  ok(big.pw > before.pw + 150 && big.cw > before.cw + 60 && big.ch > before.ch + 60,
    '拉大後預覽紙張跟著放大 ' + before.cw + 'x' + before.ch + ' -> ' + big.cw + 'x' + big.ch);
  ok(big.centerDiff <= 3, '拉大後紙張在預覽區置中 偏差 ' + big.centerDiff.toFixed(1));
  ok(Math.abs(big.navW - big.sheetW) <= 3 && big.navCenterDiff <= 3,
    '下方導覽列跟紙張同寬置中 nav ' + Math.round(big.navW) + ' sheet ' + Math.round(big.sheetW));
  // #106 列印視窗真實滑鼠拖右下角縮小到比初始還小 + 記住大小：
  // 左欄依比例一起縮，不再維持 520px
  const rect = big;
  await dragCorner(rect, -480, -180);
  const resized = await js(`(()=>{const m=document.getElementById('modal');
    return {w:m.offsetWidth,h:m.offsetHeight,
      sw:document.querySelector('.print-settings').getBoundingClientRect().width,
      saved:JSON.parse(localStorage.getItem('printModalSize')||'null'),
      cw:document.getElementById('pr-canvas').width}})()`);
  ok(resized.w < rect.mw - 200 && resized.h < rect.mh - 60,
    '列印視窗拖曳拉伸 ' + rect.mw + 'x' + rect.mh + ' -> ' + resized.w + 'x' + resized.h);
  ok(resized.w < before.mw && resized.sw < before.sw - 60 &&
     Math.abs(resized.sw / resized.w - before.sw / before.mw) < 0.06,
    '縮到比初始還小時左欄依比例縮 ' + Math.round(before.sw) + '/' + before.mw +
    ' -> ' + Math.round(resized.sw) + '/' + resized.w);
  ok(resized.saved && Math.abs(resized.saved.w - resized.w) <= 2, '列印視窗大小已記住');
  // #142 縮小後：左欄捲到底看得到最後一項（黑白列印）、右預覽紙張與
  // 下方頁碼列完整在對話框內、取消/列印按鈕不遮擋內容
  const smallCheck = () => js(`(async()=>{const s=document.querySelector('.print-settings');
    s.scrollTop=s.scrollHeight;
    await new Promise(r=>setTimeout(r,300));
    const m=document.getElementById('modal').getBoundingClientRect();
    const body=document.getElementById('modal-body').getBoundingClientRect();
    const layout=document.querySelector('.print-layout').getBoundingClientRect();
    const sr=s.getBoundingClientRect();
    const last=document.getElementById('pr-bw').getBoundingClientRect();
    const sheet=document.getElementById('pr-sheet').getBoundingClientRect();
    const nav=document.querySelector('.pr-nav').getBoundingClientRect();
    const btns=document.getElementById('modal-btns').getBoundingClientRect();
    const inside=(r,box)=>r.top>=box.top-1&&r.bottom<=box.bottom+1&&
      r.left>=box.left-1&&r.right<=box.right+1;
    return {scrollTop:s.scrollTop,scrollHeight:s.scrollHeight,clientHeight:s.clientHeight,
      lastVisible:last.top>=sr.top-1&&last.bottom<=sr.bottom+1&&
        last.bottom<=body.bottom+1,
      layoutH:layout.height,bodyH:body.height,
      sheetInside:inside(sheet,m),navInside:inside(nav,m),
      btnsBelow:btns.top>=layout.bottom-1,
      modal:{w:m.width,h:m.height}}})()`);
  const small = await smallCheck();
  ok(small.lastVisible && small.scrollHeight > small.clientHeight,
    '#142 縮小後左欄捲到底看得到最後一項 ' + JSON.stringify(small));
  ok(small.sheetInside && small.navInside && small.btnsBelow &&
    small.layoutH <= small.bodyH + 1,
    '#142 縮小後預覽/頁碼列不被截、按鈕不遮擋 ' + JSON.stringify(small));
  // #142 視窗本身再縮窄縮矮（觸發上下排版）同樣要可達
  win.setSize(820, 640);
  await sleep(900);
  const narrow = await smallCheck();
  ok(narrow.lastVisible && narrow.sheetInside && narrow.navInside && narrow.btnsBelow,
    '#142 窄矮視窗左欄可捲到底+預覽完整 ' + JSON.stringify(narrow));
  win.setSize(1600, 972);
  await sleep(900);
  await js(`document.querySelector('.print-settings').scrollTop=0`);
  await js(`(()=>{const t=document.getElementById('pr-type');t.value='fit';
    const o=document.getElementById('pr-orient');o.value='landscape';
    o.dispatchEvent(new Event('change'));
    document.querySelector('#pr-range-seg button[data-v="custom"]').click();})()`);
  await sleep(500);
  await js(`document.getElementById('modal-ok').click()`);
  await sleep(2500);
  ok(printed && printed.printer === '測試印表機 B' && printed.duplex === 'long',
    '送印指定印表機+雙面 ' + JSON.stringify(printed && { p: printed.printer, d: printed.duplex }));
  ok(printed && (printed.html.match(/<img/g) || []).length === 2, '送印 2 張紙圖像');
  ok(printed && printed.landscape === true && printed.pageSize &&
    printed.pageSize.width > printed.pageSize.height &&
    /@page\{size:297mm 210mm/.test(printed.html),
    '#143 實際送印同為橫向 ' + JSON.stringify(printed &&
      { landscape: printed.landscape, pageSize: printed.pageSize }));
  // 列印成 PDF（Microsoft Print to PDF）：直接存拼版 PDF，不送驅動、不 undefined
  await js(`document.querySelector('[data-act="print"]').click()`);
  await sleep(1200);
  await js(`document.getElementById('pr-printer').value='Microsoft Print to PDF'`);
  await js(`document.getElementById('modal-ok').click()`);
  await sleep(2500);
  const pdfStatus = await js(`document.getElementById('status-msg').textContent`);
  ok(savedPrintPdf && savedPrintPdf.head === '%PDF' && /\.pdf$/i.test(savedPrintPdf.name),
    '列印成 PDF 存出 PDF 檔 ' + JSON.stringify(savedPrintPdf));
  ok(printHtmlCount === 1, '列印成 PDF 不送印表機驅動');
  ok(/已列印成 PDF/.test(pdfStatus) && !/undefined/.test(pdfStatus),
    '列印成 PDF 狀態正常 ' + pdfStatus);
  ok(errors.length === 0, 'console error 0' + (errors[0] ? ' ' + errors[0] : ''));
  console.log(`ui-print-test: ${pass} pass, ${fail} fail`);
  app.exit(fail ? 1 : 0);
});
