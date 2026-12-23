/* UI 自動化測試 v3.2：核心編輯操作的真實輸入模擬（滑鼠/拖曳/鍵盤事件序列）。
   涵蓋：文字區塊原地編輯、圖片選取/拖移/控制點/方向鍵/Ctrl+拖曳複製、
   線條與框註解建立與移動、Undo/Redo、不同縮放倍率下選字與編輯對位。
   執行：xvfb-run -a npx electron --no-sandbox test/ui-core-edit-test.js
   環境變數：UI_DPR=1.5 模擬高 DPI；UI_REPORT_ONLY=1 只印結果不以失敗結束。 */
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const TEST_PDF = process.env.TEST_PDF || path.join(__dirname, 'fixtures', 'sample.pdf');
const REPORT_ONLY = process.env.UI_REPORT_ONLY === '1';
app.commandLine.appendSwitch('no-sandbox');
app.disableHardwareAcceleration();
if (process.env.UI_DPR) app.commandLine.appendSwitch('force-device-scale-factor', process.env.UI_DPR);

let clipboardText = '';
ipcMain.handle('read-file-path', async (_e, p) => fs.existsSync(p)
  ? { name: path.basename(p), path: p, bytes: new Uint8Array(fs.readFileSync(p)) } : null);
ipcMain.handle('store-get', async () => ({}));
ipcMain.handle('store-set', async (_e, d) => d);
ipcMain.handle('read-font', async () => new Uint8Array(fs.readFileSync(path.join(ROOT, 'assets/NotoSansTC-Regular.otf'))));
ipcMain.handle('clipboard-write-text', async (_e, t) => { clipboardText = String(t || ''); return true; });
ipcMain.handle('clipboard-write-image', async () => true);
ipcMain.handle('pending-open', async () => null);
ipcMain.handle('app-version', async () => '3.2.0-test');
for (const ch of ['open-pdf','open-files','open-image','save-pdf','save-file','choose-folder',
  'save-to-folder','print-pdf','open-external','url-to-pdf','encrypt-pdf','sign-pdf',
  'clipboard-read','office-to-pdf','scanner-list','scanner-scan','verify-signatures',
  'tsa-request','open-app-folder','watch-folder-start','watch-folder-stop','read-icc','check-update']) {
  ipcMain.handle(ch, async () => null);
}

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok: !!ok, detail });
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? ' — ' + detail : ''));
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: 1400, height: 900, show: true,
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
    mouse('mouseDown', x, y, extra); await sleep(70); mouse('mouseUp', x, y, extra); await sleep(350);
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
    if (keyCode === 'Enter') wc.sendInputEvent({ type: 'char', keyCode: '\r' }); // 真實鍵盤 Enter 含 char 事件
    wc.sendInputEvent({ type: 'keyUp', keyCode, modifiers });
    await sleep(180);
  }
  async function typeText(s) {
    for (const ch of s) {
      wc.sendInputEvent({ type: 'char', keyCode: ch });
      await sleep(45);
    }
    await sleep(200);
  }
  const pdfClient = (x, y) => ev(`(() => {
    const r = document.querySelector('#overlay').getBoundingClientRect();
    const v = window.AppBridge.pdfToView(${x}, ${y});
    return { x: r.left + v[0], y: r.top + v[1] };
  })()`);
  const anns = () => ev(`window.AppBridge.pages[window.AppBridge.current].anns
    .map(a => JSON.parse(JSON.stringify(a, (k, v) => k === 'dataUrl' ? (v ? 'data:' + v.length : v) : v)))`);
  const annOf = async type => (await anns()).filter(a => a.type === type);
  async function fresh(scale = 1) {
    await ev(`(async () => {
      const f = await window.api.readFilePath(${JSON.stringify(TEST_PDF)});
      await window.AppBridge.openDocument(f.name, f.bytes, f.path, false);
    })()`);
    await waitFor('window.AppBridge.pages.length === 2');
    await ev(`window.AppBridge.setScale(${scale})`);
    await sleep(700);
    await ev(`document.querySelector('#viewer-wrap').scrollTop = 0;
              document.querySelector('#viewer-wrap').scrollLeft = 0;`);
    await sleep(150);
  }
  async function scrollPdfToCenter(x, y) {
    const p = await pdfClient(x, y);
    await ev(`(() => { const w = document.querySelector('#viewer-wrap');
      w.scrollTop += ${p.y} - 430; w.scrollLeft += ${p.x} - 700; })()`);
    await sleep(250);
  }

  try {
    check('AppBridge 載入', await waitFor('!!window.AppBridge'));

    /* ============ A. 文字區塊原地編輯 ============ */
    // A1 點入區塊但不改字、Esc 結束：不應產生覆蓋區塊（文件不應被改動）
    await fresh(1);
    await ev(`window.AppBridge.setTool('edittext')`);
    let pt = await pdfClient(200, 705);
    await click(pt.x, pt.y);
    check('A1 點文字區塊開啟原地編輯', await waitFor(`!!document.querySelector('.te-editor')`, 5000));
    await key('Escape');
    await sleep(300);
    let tb = await annOf('textblock');
    check('A1 未改字 Esc 不產生覆蓋區塊', tb.length === 0, 'textblock=' + tb.length);
    // 未改動時 Ctrl+Z 不應有東西可復原出變化（anns 仍為空即可）
    await ev('document.body.focus()');
    await key('z', ['control']);
    tb = await annOf('textblock');
    check('A1 未改字後 Undo 無副作用', tb.length === 0, 'textblock=' + tb.length);

    // A2 游標應落在點選位置附近（點行中打字，字應插在行中而非開頭）
    await fresh(1);
    await ev(`window.AppBridge.setTool('edittext')`);
    pt = await pdfClient(50 + 10 * 13, 705); // 第一行約第 10 字處
    await click(pt.x, pt.y);
    await waitFor(`!!document.querySelector('.te-editor')`, 5000);
    await typeText('Z');
    await key('Escape');
    await sleep(300);
    tb = await annOf('textblock');
    const zIdx = tb.length ? tb[0].text.indexOf('Z') : -1;
    check('A2 點行中打字插在點選位置附近', tb.length === 1 && zIdx >= 4 && zIdx <= 22,
      'Z位置=' + zIdx + ' text=' + JSON.stringify(tb.length ? tb[0].text.slice(0, 30) : ''));

    // A3 全選重打 + Enter 換行 + Backspace + 點外面結束；Undo/Redo
    await fresh(1);
    await ev(`window.AppBridge.setTool('edittext')`);
    pt = await pdfClient(200, 705);
    await click(pt.x, pt.y);
    await waitFor(`!!document.querySelector('.te-editor')`, 5000);
    await key('a', ['control']);
    await typeText('Hello');
    await key('Enter');
    await typeText('World!');
    await key('Backspace');
    const outside = await pdfClient(520, 180); // 空白處點外面結束編輯
    await click(outside.x, outside.y);
    await sleep(300);
    tb = await annOf('textblock');
    check('A3 打字/Enter換行/Backspace/點外結束', tb.length === 1 && tb[0].text === 'Hello\nWorld',
      JSON.stringify(tb.length ? tb[0].text : null));
    await ev('document.body.focus()');
    await key('z', ['control']);
    tb = await annOf('textblock');
    check('A3 Undo 移除文字編輯', tb.length === 0, 'textblock=' + tb.length);
    await key('y', ['control']);
    tb = await annOf('textblock');
    check('A3 Redo 還原文字編輯', tb.length === 1 && tb[0].text === 'Hello\nWorld',
      JSON.stringify(tb.length ? tb[0].text : null));

    // A4 清空原文區塊（全選刪除）應真的把原文遮掉，而不是毫無作用
    await fresh(1);
    await ev(`window.AppBridge.setTool('edittext')`);
    pt = await pdfClient(200, 705);
    await click(pt.x, pt.y);
    await waitFor(`!!document.querySelector('.te-editor')`, 5000);
    await key('a', ['control']);
    await key('Backspace');
    await key('Escape');
    await sleep(300);
    tb = await annOf('textblock');
    check('A4 清空原文區塊產生遮蓋（刪除生效）',
      tb.length === 1 && tb[0].text === '' && tb[0].cover !== false,
      JSON.stringify(tb.map(a => ({ text: a.text, cover: a.cover }))));

    // A5 編輯後存檔（buildOutput）重開，新文字在輸出檔裡
    await fresh(1);
    await ev(`window.AppBridge.setTool('edittext')`);
    pt = await pdfClient(200, 705);
    await click(pt.x, pt.y);
    await waitFor(`!!document.querySelector('.te-editor')`, 5000);
    await key('a', ['control']);
    await typeText('UNIQUEEDIT123');
    await key('Escape');
    await sleep(300);
    const reopenedText = await ev(`(async () => {
      const bytes = await window.AppBridge.buildOutput();
      await window.AppBridge.openDocument('輸出.pdf', bytes, null, false);
      const pg = window.AppBridge.pages[0];
      const t = await window.AppBridge.pageText(pg);
      return t.text;
    })()`);
    check('A5 存檔重開含新文字', reopenedText.includes('UNIQUEEDIT123'),
      'len=' + reopenedText.length);

    /* ============ B. 圖片物件 ============ */
    await fresh(1);
    const imgs = await ev(`window.UxLayer.pageImages().then(list => list.map(i => ({ x: i.x, y: i.y, w: i.w, h: i.h })))`);
    check('B0 偵測頁面既有圖片', imgs.length >= 1, JSON.stringify(imgs[0] || null));
    const im = imgs[0];
    await scrollPdfToCenter(im.x + im.w / 2, im.y + im.h / 2);
    await ev(`window.AppBridge.setTool('editobjects')`);
    pt = await pdfClient(im.x + im.w / 2, im.y + im.h / 2);
    await click(pt.x, pt.y);
    await sleep(500);
    let ie = await annOf('imageedit');
    check('B1 點圖片選取', ie.length === 1, 'imageedit=' + ie.length);
    let orig = { ...ie[0] };

    // B1b 編輯物件工具按住圖片直接拖（不放開）應一次完成選取+移動
    await ev(`window.AppBridge.setTool('editobjects')`);
    pt = await pdfClient(orig.x + orig.w / 2, orig.y + orig.h / 2);
    await drag(pt.x, pt.y, pt.x + 30, pt.y + 20, 10);
    ie = await annOf('imageedit');
    check('B1b 編輯物件按住直接拖移圖片',
      ie.length === 1 && ie[0].x > orig.x + 15 && ie[0].y < orig.y - 8,
      `x ${orig.x.toFixed(0)}->${ie[0] ? ie[0].x.toFixed(0) : '?'} y ${orig.y.toFixed(0)}->${ie[0] ? ie[0].y.toFixed(0) : '?'}`);
    orig = { ...ie[0] };

    // B2 控制點（右下 SE）拖曳縮放
    let se = await pdfClient(orig.x + orig.w, orig.y);
    await drag(se.x, se.y, se.x + 50, se.y + 40, 10);
    ie = await annOf('imageedit');
    check('B2 SE 控制點拖曳放大圖片',
      ie.length === 1 && ie[0].w > orig.w + 30 && ie[0].h > orig.h + 15,
      `w ${orig.w.toFixed(0)}->${ie[0] ? ie[0].w.toFixed(0) : '?'} h ${orig.h.toFixed(0)}->${ie[0] ? ie[0].h.toFixed(0) : '?'}`);
    const afterResize = { ...ie[0] };

    // B3 方向鍵微移 + Shift 大步
    await ev('document.body.focus()');
    await key('Right'); await key('Right'); await key('Right');
    await key('Down', ['shift']);
    ie = await annOf('imageedit');
    check('B3 方向鍵微移圖片（3pt + Shift 10pt）',
      ie.length === 1 && Math.abs(ie[0].x - afterResize.x - 3) < 0.6 &&
      Math.abs(ie[0].y - afterResize.y + 10) < 0.6,
      `dx=${ie[0] ? (ie[0].x - afterResize.x).toFixed(1) : '?'} dy=${ie[0] ? (ie[0].y - afterResize.y).toFixed(1) : '?'}`);

    // B4 Ctrl+點空白處（不拖曳）不應複製
    const empty = await pdfClient(520, 470);
    await click(empty.x, empty.y, { modifiers: ['control'] });
    ie = await annOf('imageedit');
    check('B4 Ctrl+點空白不複製圖片', ie.length === 1, 'imageedit=' + ie.length);

    // B5 Ctrl+拖曳複製：原圖不動、複本跟著拖；一次 Undo 應整步還原
    ie = await annOf('imageedit');
    const beforeCopy = { ...ie[0] };
    // 重新選取圖片（B4 點空白可能已取消選取）
    await ev(`window.AppBridge.setTool('select')`);
    pt = await pdfClient(beforeCopy.x + beforeCopy.w / 2, beforeCopy.y + beforeCopy.h / 2);
    await click(pt.x, pt.y);
    await drag(pt.x, pt.y, pt.x + 70, pt.y + 45, 10, { modifiers: ['control'] });
    ie = await annOf('imageedit');
    const origStill = ie.find(a => Math.abs(a.x - beforeCopy.x) < 1 && Math.abs(a.y - beforeCopy.y) < 1);
    const copyMoved = ie.find(a => a !== origStill && a.x > beforeCopy.x + 40);
    check('B5 Ctrl+拖曳複製圖片（原圖不動）', ie.length === 2 && !!origStill && !!copyMoved,
      'count=' + ie.length + ' xs=' + ie.map(a => a.x.toFixed(0)).join(','));
    await ev('document.body.focus()');
    await key('z', ['control']);
    ie = await annOf('imageedit');
    check('B5 一次 Undo 還原 Ctrl+拖曳複製', ie.length === 1, 'imageedit=' + ie.length);
    await key('y', ['control']);
    ie = await annOf('imageedit');
    check('B5 Redo 還原複本', ie.length === 2, 'imageedit=' + ie.length);

    /* ============ C. 線條 / 框註解 ============ */
    await fresh(1);
    await ev(`window.AppBridge.setTool('line')`);
    let p1 = await pdfClient(80, 400), p2 = await pdfClient(300, 400);
    await drag(p1.x, p1.y, p2.x, p2.y, 10);
    let lines = await annOf('line');
    check('C1 拖曳建立線條', lines.length === 1, JSON.stringify(lines[0] ? lines[0].points : null));

    await ev(`window.AppBridge.setTool('select')`);
    pt = await pdfClient(190, 400);
    await click(pt.x, pt.y);
    const selId = await ev('window.AppBridge.selectedId');
    check('C2 點線條選取', selId != null, 'selectedId=' + selId);
    await sleep(600); // 控制點由 interval 繪製
    const handleInfo = await ev(`(() => {
      const layer = document.querySelector('#ux-handles');
      if (!layer) return { count: 0, finite: 0 };
      const kids = Array.from(layer.children);
      const finite = kids.filter(k => /^-?[0-9.]+px$/.test(k.style.left) && /^-?[0-9.]+px$/.test(k.style.top)).length;
      return { count: kids.length, finite,
        styles: kids.map(k => k.style.left + ',' + k.style.top).slice(0, 4) };
    })()`);
    check('C2 線條控制點位置有效（非 NaN）',
      handleInfo.count >= 2 && handleInfo.finite === handleInfo.count,
      JSON.stringify(handleInfo));

    // C3 方向鍵移動線條
    await ev('document.body.focus()');
    await key('Right'); await key('Up');
    lines = await annOf('line');
    check('C3 方向鍵移動線條',
      lines.length === 1 && Math.abs(lines[0].points[0][0] - 81) < 0.6 &&
      Math.abs(lines[0].points[0][1] - 401) < 0.6,
      JSON.stringify(lines[0] ? lines[0].points : null));

    // C4 拖曳線條端點控制點
    await sleep(600);
    const endPt = await pdfClient(lines[0].points[1][0], lines[0].points[1][1]);
    const endTarget = await pdfClient(350, 450);
    await drag(endPt.x, endPt.y, endTarget.x, endTarget.y, 10);
    lines = await annOf('line');
    check('C4 拖曳端點改變線條終點',
      lines.length === 1 && Math.abs(lines[0].points[0][0] - 81) < 3 &&
      Math.abs(lines[0].points[1][0] - 350) < 6 &&
      Math.abs(lines[0].points[1][1] - 450) < 6,
      JSON.stringify(lines[0] ? lines[0].points : null));

    // C5 Ctrl+D 複製線條應錯開位置（不是完全重疊）
    await ev('document.body.focus()');
    await key('d', ['control']);
    lines = await annOf('line');
    const offsetOk = lines.length === 2 &&
      (Math.abs(lines[1].points[0][0] - lines[0].points[0][0]) > 5 ||
       Math.abs(lines[1].points[0][1] - lines[0].points[0][1]) > 5);
    check('C5 Ctrl+D 複製線條錯開位置', offsetOk,
      JSON.stringify(lines.map(l => l.points[0])));
    await key('z', ['control']);
    lines = await annOf('line');
    check('C5 Undo 移除複製線條', lines.length === 1, 'lines=' + lines.length);
    await key('y', ['control']);
    lines = await annOf('line');
    check('C5 Redo 還原複製線條', lines.length === 2, 'lines=' + lines.length);

    // C6 框註解：拖曳建立、拖移、控制點縮放、Undo/Redo
    await fresh(1);
    await ev(`window.AppBridge.setTool('rect')`);
    p1 = await pdfClient(100, 500); p2 = await pdfClient(280, 420);
    await drag(p1.x, p1.y, p2.x, p2.y, 10);
    let rects = await annOf('rect');
    check('C6 拖曳建立矩形框', rects.length === 1 && rects[0].w > 150 && rects[0].h > 60,
      JSON.stringify(rects[0] || null));
    await ev(`window.AppBridge.setTool('select')`);
    pt = await pdfClient(190, 460);
    await drag(pt.x, pt.y, pt.x + 40, pt.y - 30, 10); // 向右上拖（client y 減 = pdf y 增）
    rects = await annOf('rect');
    check('C6 拖移矩形框', rects.length === 1 && rects[0].x > 130 && rects[0].y > 440,
      JSON.stringify(rects[0] ? { x: rects[0].x.toFixed(0), y: rects[0].y.toFixed(0) } : null));
    const rectMoved = { ...rects[0] };
    await ev('document.body.focus()');
    await key('z', ['control']);
    rects = await annOf('rect');
    check('C6 Undo 還原框位置', rects.length === 1 && Math.abs(rects[0].x - 100) < 3,
      'x=' + (rects[0] ? rects[0].x.toFixed(0) : '?'));
    await key('y', ['control']);
    rects = await annOf('rect');
    check('C6 Redo 還原拖移', rects.length === 1 && Math.abs(rects[0].x - rectMoved.x) < 3,
      'x=' + (rects[0] ? rects[0].x.toFixed(0) : '?'));
    // SE 控制點縮放（先重新點選，Undo/Redo 後選取會清除）
    pt = await pdfClient(rects[0].x + rects[0].w / 2, rects[0].y + rects[0].h / 2);
    await click(pt.x, pt.y);
    await sleep(600);
    se = await pdfClient(rects[0].x + rects[0].w, rects[0].y);
    await drag(se.x, se.y, se.x + 45, se.y + 35, 10);
    rects = await annOf('rect');
    check('C6 SE 控制點縮放矩形框',
      rects.length === 1 && rects[0].w > rectMoved.w + 25 && rects[0].h > rectMoved.h + 15,
      `w ${rectMoved.w.toFixed(0)}->${rects[0] ? rects[0].w.toFixed(0) : '?'} h ${rectMoved.h.toFixed(0)}->${rects[0] ? rects[0].h.toFixed(0) : '?'}`);

    /* ============ D. 縮放後選字/編輯對位 ============ */
    // D1 放大 250% 選字
    await fresh(2.5);
    await scrollPdfToCenter(200, 625);
    await ev(`window.AppBridge.setTool('textsel')`);
    p1 = await pdfClient(50, 625); p2 = await pdfClient(50 + 11 * 13, 625);
    await drag(p1.x, p1.y, p2.x, p2.y, 12);
    clipboardText = '';
    await key('c', ['control']);
    check('D1 250% 拖曳選字正確', clipboardText.includes('金額範例') && clipboardText.includes('新台幣'),
      JSON.stringify(clipboardText));

    // D2 縮小 60% 編輯文字，編輯框與區塊對位、存回座標不漂移
    await fresh(0.6);
    await ev(`window.AppBridge.setTool('edittext')`);
    pt = await pdfClient(200, 705);
    await click(pt.x, pt.y);
    await waitFor(`!!document.querySelector('.te-editor')`, 5000);
    const wrapRect = await ev(`(() => { const r = document.querySelector('.te-wrap').getBoundingClientRect();
      return { left: r.left, top: r.top, width: r.width }; })()`);
    const blockPt = await pdfClient(50, 713); // 區塊左上約略（x=50, 第一行頂）
    check('D2 60% 編輯框左緣對位區塊 (<25px)',
      Math.abs(wrapRect.left - blockPt.x) < 25,
      `wrapLeft=${wrapRect.left.toFixed(0)} blockX=${blockPt.x.toFixed(0)} wrapW=${wrapRect.width.toFixed(0)}`);
    await key('a', ['control']);
    await typeText('SMALLZOOM');
    await key('Escape');
    await sleep(300);
    tb = await annOf('textblock');
    check('D2 60% 編輯存回座標不漂移',
      tb.length === 1 && Math.abs(tb[0].x - 50) < 8 && tb[0].y > 580 && tb[0].y < 660,
      JSON.stringify(tb[0] ? { x: tb[0].x.toFixed(0), y: tb[0].y.toFixed(0), w: tb[0].w.toFixed(0) } : null));

    // D3 編輯中途 Ctrl+滾輪縮放，結束編輯後區塊座標不應跑掉
    await fresh(1);
    await ev(`window.AppBridge.setTool('edittext')`);
    pt = await pdfClient(200, 705);
    await click(pt.x, pt.y);
    await waitFor(`!!document.querySelector('.te-editor')`, 5000);
    await key('a', ['control']);
    await typeText('ZOOMEDIT');
    wc.sendInputEvent({ type: 'mouseWheel', x: Math.round(pt.x), y: Math.round(pt.y), deltaY: 240, modifiers: ['control'] });
    await sleep(1000);
    const scaleAfterWheel = await ev('window.AppBridge.scale');
    await key('Escape');
    await sleep(400);
    tb = await annOf('textblock');
    check('D3 編輯中縮放後區塊座標不跑掉',
      tb.length === 1 && Math.abs(tb[0].x - 50) < 10 && tb[0].y > 580 && tb[0].y < 660 && tb[0].w > 200,
      `scale=${scaleAfterWheel.toFixed(2)} ` +
      JSON.stringify(tb[0] ? { x: tb[0].x.toFixed(0), y: tb[0].y.toFixed(0), w: tb[0].w.toFixed(0) } : null));

    check('console 零錯誤', consoleErrors.length === 0, consoleErrors.slice(0, 3).join(' | '));
  } catch (err) {
    check('測試流程未拋例外', false,
      (err && err.stack ? err.stack.split('\n').slice(0, 3).join(' ') : String(err)) +
      ' console=' + consoleErrors.slice(0, 3).join(' | '));
  }

  const failed = results.filter(r => !r.ok);
  console.log(`\n核心編輯 UI 測試結果：${results.length - failed.length}/${results.length} 通過` +
    (failed.length ? '，失敗：' + failed.map(f => f.name).join('、') : ''));
  app.exit(REPORT_ONLY ? 0 : (failed.length ? 1 : 0));
});
