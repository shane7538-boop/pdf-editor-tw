/* UI 自動化測試：模擬真實滑鼠/滾輪/鍵盤操作，驗證頁面縮放錨點與流動選取文字。
   執行：xvfb-run -a npx electron test/ui-zoom-selection-test.js
   環境變數：UI_DPR=1.5 模擬高 DPI；UI_REPORT_ONLY=1 只印量測不以失敗結束（重現用）。 */
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const TEST_PDF = process.env.TEST_PDF || path.join(__dirname, 'fixtures', 'sample.pdf');
const MANUAL_PDF = process.env.MANUAL_PDF || '';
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
ipcMain.handle('app-version', async () => '3.1.0-test');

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
  async function drag(x1, y1, x2, y2, steps = 12) {
    mouse('mouseDown', x1, y1);
    for (let i = 1; i <= steps; i++) {
      mouse('mouseMove', x1 + (x2 - x1) * i / steps, y1 + (y2 - y1) * i / steps, { buttons: 1 });
      await sleep(25);
    }
    mouse('mouseUp', x2, y2);
    await sleep(250);
  }
  async function key(keyCode, modifiers = []) {
    wc.sendInputEvent({ type: 'keyDown', keyCode, modifiers });
    wc.sendInputEvent({ type: 'keyUp', keyCode, modifiers });
    await sleep(150);
  }
  // pdf 座標 -> 視窗 client 座標
  const pdfClient = (x, y) => ev(`(() => {
    const r = document.querySelector('#overlay').getBoundingClientRect();
    const v = window.AppBridge.pdfToView(${x}, ${y});
    return { x: r.left + v[0], y: r.top + v[1], vx: v[0], vy: v[1] };
  })()`);
  const state = () => ev(`(() => {
    const B = window.AppBridge;
    const c = document.querySelector('#page-canvas');
    const wrap = document.querySelector('#viewer-wrap');
    return {
      scale: B.scale, label: document.querySelector('#zoom-label').textContent,
      pages: B.pages.length, current: B.current, dpr: window.devicePixelRatio,
      canvasW: c.width, cssW: c.clientWidth,
      scrollLeft: wrap.scrollLeft, scrollTop: wrap.scrollTop,
      selBoxes: document.querySelectorAll('#search-layer .sel-box, #search-layer .search-box').length,
      selection: B.selection ? { text: B.selection.text, rects: B.selection.rects, page: B.selection.page } : null,
      anns: B.pages.length ? B.pages[B.current].anns.map(a => a.type) : [],
      status: document.querySelector('#status-msg').textContent
    };
  })()`);

  try {
    check('AppBridge 載入', await waitFor('!!window.AppBridge'));
    await ev(`(async () => {
      const f = await window.api.readFilePath(${JSON.stringify(TEST_PDF)});
      await window.AppBridge.openDocument(f.name, f.bytes, f.path, false);
    })()`);
    check('開啟測試檔 2 頁', await waitFor('window.AppBridge.pages.length === 2 && document.querySelector("#page-canvas").clientWidth > 100'));
    await sleep(600);

    /* ---------- A. 縮放 ---------- */
    await ev('window.AppBridge.setScale(1)');
    await sleep(700);
    let s = await state();
    check('setScale(1) 標籤 100%', s.label === '100%', 'label=' + s.label);
    check('canvas 解析度符合 DPR', Math.abs(s.canvasW / s.cssW - s.dpr) < 0.05,
      `canvasW=${s.canvasW} cssW=${s.cssW} dpr=${s.dpr}`);

    // Ctrl+滾輪錨點：滑鼠下的 pdf 點縮放後應留在原 client 位置
    const anchorPdf = { x: 200, y: 650 };
    const before = await pdfClient(anchorPdf.x, anchorPdf.y);
    wc.sendInputEvent({ type: 'mouseWheel', x: Math.round(before.x), y: Math.round(before.y), deltaY: 120, modifiers: ['control'] });
    await sleep(900);
    const after = await pdfClient(anchorPdf.x, anchorPdf.y);
    s = await state();
    const anchorErr = Math.hypot(after.x - before.x, after.y - before.y);
    check('Ctrl+滾輪放大 scale 上升', s.scale > 1.03, 'scale=' + s.scale.toFixed(3));
    check('Ctrl+滾輪錨點不跳走 (<4px)', anchorErr < 4, `誤差=${anchorErr.toFixed(1)}px before=(${before.x.toFixed(0)},${before.y.toFixed(0)}) after=(${after.x.toFixed(0)},${after.y.toFixed(0)})`);
    check('縮放標籤與 scale 一致', s.label === Math.round(s.scale * 100) + '%', s.label);

    // 連續快速滾輪 10 次：不競態、scale 單調、錨點仍穩
    const b2 = await pdfClient(anchorPdf.x, anchorPdf.y);
    const scale0 = s.scale;
    for (let i = 0; i < 10; i++) {
      wc.sendInputEvent({ type: 'mouseWheel', x: Math.round(b2.x), y: Math.round(b2.y), deltaY: 100, modifiers: ['control'] });
      await sleep(30);
    }
    await sleep(1200);
    const a2 = await pdfClient(anchorPdf.x, anchorPdf.y);
    s = await state();
    check('連續滾輪 10 次 scale 明顯放大', s.scale > scale0 * 1.5, `${scale0.toFixed(2)} -> ${s.scale.toFixed(2)}`);
    check('連續滾輪後錨點誤差 <6px', Math.hypot(a2.x - b2.x, a2.y - b2.y) < 6,
      `誤差=${Math.hypot(a2.x - b2.x, a2.y - b2.y).toFixed(1)}px`);

    // Ctrl+滾輪縮小方向
    const scaleBig = s.scale;
    for (let i = 0; i < 6; i++) {
      wc.sendInputEvent({ type: 'mouseWheel', x: Math.round(a2.x), y: Math.round(a2.y), deltaY: -100, modifiers: ['control'] });
      await sleep(30);
    }
    await sleep(1000);
    s = await state();
    check('Ctrl+滾輪向下縮小', s.scale < scaleBig * 0.85, `${scaleBig.toFixed(2)} -> ${s.scale.toFixed(2)}`);

    // 縮放按鈕（真實點擊狀態列 + / -）
    const btn = sel => ev(`(() => { const r = document.querySelector('${sel}').getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    let p = await btn('footer [data-act="zoomIn"]');
    const sBeforeBtn = s.scale;
    mouse('mouseDown', p.x, p.y); await sleep(60); mouse('mouseUp', p.x, p.y);
    await sleep(800);
    s = await state();
    check('＋ 按鈕放大', s.scale > sBeforeBtn * 1.1, `${sBeforeBtn.toFixed(2)} -> ${s.scale.toFixed(2)}`);
    p = await btn('footer [data-act="fitW"]');
    mouse('mouseDown', p.x, p.y); await sleep(60); mouse('mouseUp', p.x, p.y);
    await sleep(800);
    s = await state();
    const wrapW = await ev('document.querySelector("#viewer-wrap").clientWidth');
    check('符合寬度：頁寬接近視窗寬', Math.abs(s.cssW - (wrapW - 70)) < 30, `cssW=${s.cssW} wrapW=${wrapW}`);
    p = await btn('footer [data-act="fitP"]');
    mouse('mouseDown', p.x, p.y); await sleep(60); mouse('mouseUp', p.x, p.y);
    await sleep(800);
    s = await state();
    const wrapH = await ev('document.querySelector("#viewer-wrap").clientHeight');
    const cssH = await ev('document.querySelector("#page-canvas").clientHeight');
    check('符合頁面：整頁可見', cssH <= wrapH - 30 && s.cssW <= wrapW - 40, `css=${s.cssW}x${cssH} wrap=${wrapW}x${wrapH}`);

    // 鍵盤 + / -
    await ev('document.body.focus()');
    const sk = (await state()).scale;
    await key('=');
    await sleep(700);
    s = await state();
    check('鍵盤 + 放大', s.scale > sk * 1.1, `${sk.toFixed(2)} -> ${s.scale.toFixed(2)}`);

    /* ---------- B. 流動選取文字 ---------- */
    await ev('window.AppBridge.setScale(1.2)');
    await sleep(800);
    await ev(`document.querySelector('#viewer-wrap').scrollTop = 0; document.querySelector('#viewer-wrap').scrollLeft = 0;`);
    await sleep(200);
    await ev(`window.AppBridge.setTool('textsel')`);
    // 第一行 y=700 自第 5 字後拖到第二行 y=680 第 10 字後（跨行流動選取）
    const selStart = await pdfClient(50 + 5 * 13, 700 + 5);
    const selEnd = await pdfClient(50 + 10 * 13, 680 + 5);
    await drag(selStart.x, selStart.y, selEnd.x, selEnd.y, 16);
    s = await state();
    check('拖曳產生選取高亮', s.selBoxes >= 2, 'boxes=' + s.selBoxes + ' status=' + s.status);
    clipboardText = '';
    await key('c', ['control']);
    await sleep(300);
    check('跨行流動選取複製內容正確',
      clipboardText.includes('文字」點下面這段') && clipboardText.includes('看文字會不會在區塊內') &&
      !clipboardText.includes('請用') && clipboardText.includes('\n'),
      JSON.stringify(clipboardText));
    check('中文選取不亂加空格', !/[\u4e00-\u9fff] [\u4e00-\u9fff]/.test(clipboardText), JSON.stringify(clipboardText.slice(0, 30)));

    // 高亮與文字對齊：第一個 sel-box 左緣應接近選取起點
    const boxPos = await ev(`(() => {
      const layer = document.querySelector('#search-layer').getBoundingClientRect();
      const b = document.querySelector('#search-layer .sel-box, #search-layer .search-box');
      if (!b) return null;
      const r = b.getBoundingClientRect();
      return { left: r.left - layer.left, top: r.top - layer.top, w: r.width, h: r.height };
    })()`);
    const startView = await pdfClient(50 + 5 * 13, 700);
    const overlayRect = await ev(`(() => { const r = document.querySelector('#overlay').getBoundingClientRect();
      return { left: r.left, top: r.top }; })()`);
    check('高亮左緣貼合選取起點 (<4px)',
      boxPos && Math.abs(boxPos.left - (startView.x - overlayRect.left)) < 4,
      boxPos ? `boxLeft=${boxPos.left.toFixed(1)} expect=${(startView.x - overlayRect.left).toFixed(1)}` : '無高亮框');

    // 選取後縮放：高亮不消失、不錯位
    const selTextBefore = clipboardText;
    await ev('window.AppBridge.setScale(1.8)');
    await sleep(900);
    s = await state();
    check('縮放後選取高亮仍在', s.selBoxes >= 2, 'boxes=' + s.selBoxes);
    clipboardText = '';
    await key('c', ['control']);
    await sleep(300);
    check('縮放後複製內容不變', clipboardText === selTextBefore, JSON.stringify(clipboardText.slice(0, 40)));

    // Esc 取消選取
    await key('Escape');
    await sleep(300);
    s = await state();
    check('Esc 取消選取高亮', s.selBoxes === 0, 'boxes=' + s.selBoxes);

    // 雙擊選詞（金額範例行 y=620，「新台幣」約 x=50+5*13..）
    await ev('window.AppBridge.setScale(1.2)');
    await sleep(800);
    await ev(`document.querySelector('#viewer-wrap').scrollTop = 0;`);
    await sleep(200);
    const wordPt = await pdfClient(50 + 6 * 13, 620 + 5);
    mouse('mouseDown', wordPt.x, wordPt.y, { clickCount: 2 });
    mouse('mouseUp', wordPt.x, wordPt.y, { clickCount: 2 });
    await sleep(400);
    clipboardText = '';
    await key('c', ['control']);
    await sleep(300);
    check('雙擊選詞', /新台幣|金額|範例/.test(clipboardText) && clipboardText.length <= 8,
      JSON.stringify(clipboardText));

    // Ctrl+A 全頁選取
    await key('a', ['control']);
    await sleep(400);
    clipboardText = '';
    await key('c', ['control']);
    await sleep(300);
    check('Ctrl+A 全頁選取', clipboardText.includes('測試檔') && clipboardText.includes('金額範例') &&
      clipboardText.indexOf('測試檔') < clipboardText.indexOf('金額範例'),
      'len=' + clipboardText.length);
    await key('Escape');

    // 螢光筆拖曳流動選字標記
    await ev(`window.AppBridge.setTool('highlight')`);
    const hlStart = await pdfClient(50, 650 + 5);
    const hlEnd = await pdfClient(50 + 12 * 13, 650 + 5);
    await drag(hlStart.x, hlStart.y, hlEnd.x, hlEnd.y, 12);
    s = await state();
    check('螢光筆拖曳選字建立標記', s.anns.includes('highlight'), 'anns=' + s.anns.join(','));

    /* ---------- C. 基本操作回歸 ---------- */
    await ev(`window.AppBridge.setTool('select')`);
    p = await btn('footer [data-act="next"]');
    mouse('mouseDown', p.x, p.y); await sleep(60); mouse('mouseUp', p.x, p.y);
    await sleep(800);
    s = await state();
    check('下一頁按鈕翻頁', s.current === 1, 'current=' + s.current);
    p = await btn('footer [data-act="prev"]');
    mouse('mouseDown', p.x, p.y); await sleep(60); mouse('mouseUp', p.x, p.y);
    await sleep(800);
    s = await state();
    check('上一頁按鈕翻回', s.current === 0, 'current=' + s.current);

    // 畫線（line 工具拖曳）
    await ev(`window.AppBridge.setTool('line')`);
    const l1 = await pdfClient(80, 400), l2 = await pdfClient(300, 400);
    await drag(l1.x, l1.y, l2.x, l2.y, 8);
    s = await state();
    check('畫線工具建立線條', s.anns.includes('line'), 'anns=' + s.anns.join(','));

    // 另存輸出（buildOutput，不經對話框）
    const outLen = await ev('(async () => { const b = await window.AppBridge.buildOutput(); return b ? b.length : 0; })()');
    check('另存輸出 PDF 產生成功', outLen > 5000, 'bytes=' + outLen);


    /* ---------- C2. 更多真實操作 ---------- */
    // 實際大小 + 縮放工具框選放大 / Alt 縮小
    await ev('window.AppBridge.actions.actualSize()');
    await sleep(800);
    s = await state();
    check('實際大小 100%', Math.abs(s.scale - 1) < 0.01, 'scale=' + s.scale);
    await ev(`window.AppBridge.setTool('zoomtool')`);
    const z1 = await pdfClient(50, 760), z2 = await pdfClient(350, 600);
    await drag(z1.x, z1.y, z2.x, z2.y, 8);
    await sleep(600);
    s = await state();
    check('縮放工具框選放大', s.scale > 1.4, 'scale=' + s.scale.toFixed(2));
    const zc = await pdfClient(200, 680);
    mouse('mouseDown', zc.x, zc.y, { modifiers: ['alt'] });
    await sleep(60);
    mouse('mouseUp', zc.x, zc.y, { modifiers: ['alt'] });
    await sleep(700);
    const sAlt = await state();
    check('縮放工具 Alt+點選縮小', sAlt.scale < s.scale * 0.85, `${s.scale.toFixed(2)} -> ${sAlt.scale.toFixed(2)}`);

    // 三擊選行
    await ev('window.AppBridge.setScale(1.2)');
    await sleep(800);
    await ev(`document.querySelector('#viewer-wrap').scrollTop = 0;`);
    await sleep(200);
    await ev(`window.AppBridge.setTool('textsel')`);
    const linePt = await pdfClient(200, 650 + 5);
    for (let cc = 1; cc <= 3; cc++) {
      mouse('mouseDown', linePt.x, linePt.y, { clickCount: cc });
      await sleep(50);
      mouse('mouseUp', linePt.x, linePt.y, { clickCount: cc });
      await sleep(120);
    }
    await sleep(400);
    clipboardText = '';
    await key('c', ['control']);
    await sleep(300);
    check('三擊選整行', clipboardText.includes('第二段') && !clipboardText.includes('金額'),
      JSON.stringify(clipboardText));

    // 右鍵選單（選取文字上）
    mouse('mouseDown', linePt.x, linePt.y, { button: 'right' });
    await sleep(60);
    mouse('mouseUp', linePt.x, linePt.y, { button: 'right' });
    await sleep(400);
    const menuText = await ev(`(() => { const m = document.querySelector('.ux-menu'); return m ? m.textContent : ''; })()`);
    check('選取文字右鍵選單', menuText.includes('複製選取文字') && menuText.includes('螢光筆'),
      menuText.slice(0, 60));
    await key('Escape');
    await ev(`document.querySelector('#overlay').dispatchEvent(new MouseEvent('click', { bubbles: true }))`);

    // 底線工具拖曳選字
    await ev(`window.AppBridge.setTool('underline')`);
    const u1 = await pdfClient(50, 620 + 5), u2 = await pdfClient(50 + 10 * 13, 620 + 5);
    await drag(u1.x, u1.y, u2.x, u2.y, 10);
    s = await state();
    check('底線工具拖曳選字建立標記', s.anns.includes('underline'), 'anns=' + s.anns.join(','));

    // 搜尋跳轉
    await key('f', ['control']);
    await sleep(300);
    await ev(`(() => { const i = document.querySelector('#search-input');
      i.value = '金額'; i.focus(); })()`);
    await key('Enter');
    await sleep(1200);
    const hitCount = await ev(`document.querySelectorAll('#search-results .search-hit').length`);
    check('搜尋找到結果', hitCount >= 1, 'hits=' + hitCount);
    if (hitCount) {
      const hitPt = await ev(`(() => { const r = document.querySelector('#search-results .search-hit').getBoundingClientRect();
        return { x: r.left + 30, y: r.top + r.height / 2 }; })()`);
      mouse('mouseDown', hitPt.x, hitPt.y); await sleep(60); mouse('mouseUp', hitPt.x, hitPt.y);
      await sleep(800);
      s = await state();
      check('搜尋結果點選跳轉並高亮', s.selBoxes >= 1, 'boxes=' + s.selBoxes);
    }

    // 編輯文字：點區塊原地打字
    await ev(`window.AppBridge.setTool('edittext')`);
    await sleep(300);
    const tePt = await pdfClient(200, 700 + 5);
    mouse('mouseDown', tePt.x, tePt.y); await sleep(60); mouse('mouseUp', tePt.x, tePt.y);
    const editorOpen = await waitFor(`!!document.querySelector('.te-editor')`, 5000);
    check('編輯文字點區塊開啟原地編輯', editorOpen);
    if (editorOpen) {
      await ev(`(() => { const ed = document.querySelector('.te-editor'); ed.focus();
        document.execCommand('selectAll', false, null); })()`);
      wc.sendInputEvent({ type: 'char', keyCode: 'X' });
      await sleep(300);
      const edText = await ev(`document.querySelector('.te-editor') ? document.querySelector('.te-editor').innerText : ''`);
      check('原地編輯可打字', edText.includes('X'), JSON.stringify(edText.slice(0, 30)));
      await key('Escape');
      await sleep(400);
    }

    // 圖片選取拖曳（編輯物件）
    const imgs = await ev(`window.UxLayer.pageImages().then(list => list.map(i => ({ x: i.x, y: i.y, w: i.w, h: i.h })))`);
    check('偵測頁面既有圖片', imgs.length >= 1, 'images=' + imgs.length);
    if (imgs.length) {
      await ev(`window.AppBridge.setTool('editobjects')`);
      const im = imgs[0];
      let imPt = await pdfClient(im.x + im.w / 2, im.y + im.h / 2);
      await ev('document.querySelector("#viewer-wrap").scrollTop += ' + (imPt.y - 420) + ';');
      await sleep(300);
      imPt = await pdfClient(im.x + im.w / 2, im.y + im.h / 2);
      mouse('mouseDown', imPt.x, imPt.y); await sleep(60); mouse('mouseUp', imPt.x, imPt.y);
      await sleep(800);
      const annBefore = await ev(`(() => { const a = window.AppBridge.pages[window.AppBridge.current].anns
        .find(a => a.type === 'imageedit'); return a ? { x: a.x, y: a.y } : null; })()`);
      check('點圖片選取為編輯物件', !!annBefore, JSON.stringify(annBefore));
      if (annBefore) {
        await drag(imPt.x, imPt.y, imPt.x + 40, imPt.y + 25, 8);
        const annAfter = await ev(`(() => { const a = window.AppBridge.pages[window.AppBridge.current].anns
          .find(a => a.type === 'imageedit'); return a ? { x: a.x, y: a.y } : null; })()`);
        check('圖片拖曳移動', annAfter && Math.abs(annAfter.x - annBefore.x) > 10,
          `${JSON.stringify(annBefore)} -> ${JSON.stringify(annAfter)}`);
      }
    }

    // 連續捲動 Ctrl+滾輪縮放
    await ev(`document.querySelector('#btn-scroll').click()`);
    await sleep(1200);
    const scrollLabel0 = await ev(`document.querySelector('#scroll-zoom-label') ? document.querySelector('#scroll-zoom-label').textContent : ''`);
    const svPt = await ev(`(() => { const w = document.querySelector('#viewer-wrap').getBoundingClientRect();
      return { x: w.left + w.width / 2, y: w.top + Math.min(300, w.height / 2) }; })()`);
    wc.sendInputEvent({ type: 'mouseMove', x: Math.round(svPt.x), y: Math.round(svPt.y) });
    await sleep(100);
    wc.sendInputEvent({ type: 'mouseWheel', x: Math.round(svPt.x), y: Math.round(svPt.y), deltaY: 240, canScroll: true, modifiers: ['control'] });
    await sleep(800);
    const scrollLabel1 = await ev(`document.querySelector('#scroll-zoom-label') ? document.querySelector('#scroll-zoom-label').textContent : ''`);
    const svTarget = await ev('(() => { const el = document.elementFromPoint(' +
      Math.round(svPt.x) + ', ' + Math.round(svPt.y) + ');' +
      " return el ? el.tagName + '#' + el.id + '.' + el.className : 'none'; })()");
    check('連續捲動 Ctrl+滾輪縮放', scrollLabel0 && scrollLabel1 && scrollLabel1 !== scrollLabel0,
      scrollLabel0 + ' -> ' + scrollLabel1 + ' target=' + svTarget + ' pt=' + JSON.stringify(svPt));
    await ev(`document.querySelector('#btn-scroll').click()`);
    await sleep(600);

    // 旋轉頁選字
    await ev('window.AppBridge.actions.rotate()');
    await sleep(900);
    await ev(`window.AppBridge.setTool('textsel')`);
    const r1 = await pdfClient(60, 700 + 5), r2 = await pdfClient(300, 680 + 5);
    await drag(r1.x, r1.y, r2.x, r2.y, 12);
    clipboardText = '';
    await key('c', ['control']);
    await sleep(300);
    check('旋轉頁仍可選字', clipboardText.length > 3, JSON.stringify(clipboardText.slice(0, 40)));
    await ev('window.AppBridge.actions.rotate(); window.AppBridge.actions.rotate(); window.AppBridge.actions.rotate()');
    await sleep(900);

    /* ---------- 大文件：88 頁手冊縮放與選字 ---------- */
    if (fs.existsSync(MANUAL_PDF)) {
      const t0 = Date.now();
      await ev(`(async () => {
        const f = await window.api.readFilePath(${JSON.stringify(MANUAL_PDF)});
        await window.AppBridge.openDocument(f.name, f.bytes, f.path, true);
      })()`);
      check('開啟 X2D 手冊 88 頁', await waitFor('window.AppBridge.pages.length === 88', 30000),
        '耗時 ' + (Date.now() - t0) + 'ms');
      await sleep(800);
      await ev('window.AppBridge.goPage(10)');
      await sleep(1000);
      const mp = await pdfClient(250, 400);
      const t1 = Date.now();
      for (let i = 0; i < 8; i++) {
        wc.sendInputEvent({ type: 'mouseWheel', x: Math.round(mp.x), y: Math.round(mp.y), deltaY: 100, modifiers: ['control'] });
        await sleep(30);
      }
      await sleep(1500);
      s = await state();
      check('手冊連續滾輪縮放完成', s.scale > 1.4, `scale=${s.scale.toFixed(2)} 耗時=${Date.now() - t1}ms`);
    }

    check('console 零錯誤', consoleErrors.length === 0, consoleErrors.slice(0, 3).join(' | '));
  } catch (err) {
    check('測試流程未拋例外', false, (err && err.stack ? err.stack.split('\n')[0] : String(err)) + ' console=' + consoleErrors.slice(0,3).join(' | '));
  }

  const failed = results.filter(r => !r.ok);
  console.log(`\nUI 測試結果：${results.length - failed.length}/${results.length} 通過` +
    (failed.length ? '，失敗：' + failed.map(f => f.name).join('、') : ''));
  app.exit(REPORT_ONLY ? 0 : (failed.length ? 1 : 0));
});
