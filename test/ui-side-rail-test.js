/* 左側選單自訂（wang 2026-12-26）：點一個只亮一個、更多、勾選顯示、
   拖曳排序、推到最上/最下、設定保存（真實滑鼠點擊）。
   執行：xvfb-run -a npx electron --no-sandbox test/ui-side-rail-test.js */
const { app, BrowserWindow } = require('electron');
const path = require('path');
app.commandLine.appendSwitch('no-sandbox'); app.disableHardwareAcceleration();
let pass = 0, fail = 0;
const ok = (c, n) => { if (c) { pass++; console.log('  ok', n); } else { fail++; console.log('  FAIL', n); } };
const sleep = ms => new Promise(r => setTimeout(r, ms));
app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: 1280, height: 900, show: false, webPreferences: { nodeIntegration: false, contextIsolation: true } });
  await win.loadFile(path.join(__dirname, '..', 'src/renderer/index.html'));
  await sleep(1800);
  const ev = s => win.webContents.executeJavaScript(s);
  await ev(`localStorage.removeItem('sideRailCustom'); location.reload(); true`);
  await sleep(1800);
  const click = async sel => {
    const r = await ev(`(()=>{const e=document.querySelector(${JSON.stringify(sel)});if(!e)return null;e.scrollIntoView({block:'center'});const b=e.getBoundingClientRect();return{x:b.left+b.width/2,y:b.top+b.height/2}})()`);
    if (!r) { ok(false, '找不到 ' + sel); return; }
    await sleep(120);
    const r2 = await ev(`(()=>{const e=document.querySelector(${JSON.stringify(sel)});const b=e.getBoundingClientRect();return{x:b.left+b.width/2,y:b.top+b.height/2}})()`);
    win.webContents.sendInputEvent({ type: 'mouseDown', x: r2.x, y: r2.y, button: 'left', clickCount: 1 });
    win.webContents.sendInputEvent({ type: 'mouseUp', x: r2.x, y: r2.y, button: 'left', clickCount: 1 });
    await sleep(300);
  };
  // 點附件只亮附件、只開附件面板
  await click('#side-tabs button[data-side="attach"]');
  ok(await ev(`document.querySelectorAll('#side-tabs button.active').length===1 &&
    document.querySelector('#side-tabs button.active').dataset.side==='attach'`), '點附件只亮一個');
  ok(await ev(`document.getElementById('side-attach').classList.contains('active') &&
    !document.getElementById('side-layers').classList.contains('active') &&
    document.querySelectorAll('.side-pane.active').length===1`), '面板只顯示附件');
  ok(await ev(`document.getElementById('pane-title').textContent===document.querySelector('#side-tabs button[data-side="attach"] span').textContent.trim()`), '標題為附件');
  // 點圖層只亮圖層
  await click('#side-tabs button[data-side="layers"]');
  ok(await ev(`document.querySelectorAll('#side-tabs button.active').length===1 &&
    document.querySelector('#side-tabs button.active').dataset.side==='layers' &&
    document.getElementById('side-layers').classList.contains('active')`), '點圖層只亮圖層、只開圖層面板');
  // 選單變短：不常用收進更多
  ok(await ev(`document.getElementById('rail-more').style.display!=='none' &&
    document.querySelector('#side-tabs button[data-side="ocr"]').style.display==='none'`), '不常用收進更多');
  await click('#rail-more');
  ok(await ev(`!document.getElementById('rail-more-menu').hidden &&
    !!document.querySelector('[data-rail-more="ocr"]')`), '點更多彈出全部隱藏功能');
  await click('[data-rail-more="ocr"]');
  ok(await ev(`document.getElementById('side-ocr').classList.contains('active')`), '更多裡點 OCR 開 OCR 面板');
  // 設定：勾選顯示、置頂、置底
  await click('#rail-settings');
  ok(await ev(`!!document.getElementById('rail-settings-box') &&
    document.querySelectorAll('.rail-set-row').length>=16`), '開啟左側選單設定');
  await click('[data-rail-row="ocr"] .rail-set-label');
  ok(await ev(`document.querySelector('#side-tabs button[data-side="ocr"]').style.display!=='none'`), '勾選 OCR 後左邊顯示');
  await click('[data-rail-row="search"]');
  await click('#rail-set-top');
  ok(await ev(`window.__sideRail.getState().order[0]==='search' &&
    document.querySelector('#side-tabs button[data-side]').dataset.side==='search'`), '推到最上面');
  await click('#rail-set-bottom');
  ok(await ev(`window.__sideRail.getState().order.slice(-1)[0]==='search'`), '推到最下面');
  // 拖曳排序（HTML5 drag 事件序列）
  ok(await ev(`(()=>{const list=document.getElementById('rail-set-list');
    const rows=[...list.querySelectorAll('.rail-set-row')];
    const first=rows[0], third=rows[2];
    first.dispatchEvent(new DragEvent('dragstart',{bubbles:true}));
    const r=third.getBoundingClientRect();
    third.dispatchEvent(new DragEvent('dragover',{bubbles:true,clientY:r.bottom-1}));
    first.dispatchEvent(new DragEvent('dragend',{bubbles:true}));
    return list.querySelector('.rail-set-row').dataset.railRow!==first.dataset.railRow;})()`), '拖曳排序改變順序');
  // 往上/往下移一格
  await click('[data-rail-row="search"]');
  const idx0 = await ev(`window.__sideRail.getState().order.indexOf('search')`);
  await click('#rail-set-up');
  ok(await ev(`window.__sideRail.getState().order.indexOf('search')`) === idx0 - 1, '往上移一格');
  await click('#rail-set-down');
  ok(await ev(`window.__sideRail.getState().order.indexOf('search')`) === idx0, '往下移一格');
  // 指標拖曳 ≡ 把手
  ok(await ev(`(()=>{const list=document.getElementById('rail-set-list');
    const rows=[...list.querySelectorAll('.rail-set-row')];
    const first=rows[0], third=rows[2];
    const h=first.querySelector('.rail-set-drag');
    h.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true}));
    const r=third.getBoundingClientRect();
    document.dispatchEvent(new PointerEvent('pointermove',{bubbles:true,clientY:r.bottom-1}));
    document.dispatchEvent(new PointerEvent('pointerup',{bubbles:true}));
    return list.querySelector('.rail-set-row').dataset.railRow!==first.dataset.railRow;})()`), '指標拖曳把手排序');
  await click('#rail-set-done');
  ok(await ev(`!document.getElementById('rail-settings-box') &&
    !!localStorage.getItem('sideRailCustom')`), '完成關閉且設定已保存');
  // 重開保存
  const before = await ev(`window.__sideRail.getState().order.join(',')`);
  await ev(`location.reload(); true`);
  await sleep(1800);
  ok(await ev(`window.__sideRail.getState().order.join(',')`) === before, '重開順序還在');
  ok(await ev(`document.querySelector('#side-tabs button[data-side="ocr"]').style.display!=='none'`), '重開顯示勾選還在');
  // 恢復預設
  await click('#rail-settings');
  await click('#rail-set-reset');
  ok(await ev(`document.querySelector('#side-tabs button[data-side="ocr"]').style.display==='none'`), '恢復預設收回更多');
  await click('#rail-set-done');
  console.log(`side-rail ${pass} pass ${fail} fail`);
  app.exit(fail ? 1 : 0);
});
