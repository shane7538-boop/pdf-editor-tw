/* 文字編輯浮動工具列背景色/透明 + 翻譯取代清單逐項排版（wang 回報）。
   執行：xvfb-run -a npx electron --no-sandbox test/ui-text-bg-list-test.js */
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('fs'); const path = require('path');
const L = require('@cantoo/pdf-lib');
const ROOT = path.join(__dirname, '..');
app.commandLine.appendSwitch('no-sandbox'); app.disableHardwareAcceleration();
const FIXTURE = path.join(ROOT, '.tmp', 'text-bg-list-fixture.pdf');
async function makeFixture() {
  fs.mkdirSync(path.dirname(FIXTURE), { recursive: true });
  const doc = await L.PDFDocument.create();
  const font = await doc.embedFont(L.StandardFonts.Helvetica);
  const p = doc.addPage([595, 842]);
  p.drawText('Preflight Checklist', { x: 60, y: 760, size: 18, font });
  p.drawText('1. Check the battery level before takeoff', { x: 60, y: 700, size: 12, font });
  p.drawText('2. Inspect propellers for any damage', { x: 60, y: 682, size: 12, font });
  p.drawText('3. Calibrate the compass outdoors', { x: 60, y: 664, size: 12, font });
  fs.writeFileSync(FIXTURE, await doc.save());
}
let store = { prefs: { llmEngine: 'ollama', llmOllamaModel: 'test-model' } };
const DICT = [
  [/Preflight/, '飛行前檢查清單'],
  [/battery/, '1. 起飛前檢查電池電量'],
  [/propellers/, '2. 檢查螺旋槳是否有損壞'],
  [/compass/, '3. 在戶外校準指南針']
];
ipcMain.handle('read-file-path', async (_e, p) => fs.existsSync(p)
  ? { name: 'list.pdf', path: p, bytes: new Uint8Array(fs.readFileSync(p)) } : null);
ipcMain.handle('store-get', async () => store);
ipcMain.handle('store-set', async (_e, d) => { store = Object.assign({}, store, d); return store; });
ipcMain.handle('read-font', async () => new Uint8Array(fs.readFileSync(path.join(ROOT, 'assets/NotoSansTC-Regular.otf'))));
ipcMain.handle('read-icc', async () => new Uint8Array(fs.readFileSync(path.join(ROOT, 'assets/sRGB.icc'))));
ipcMain.handle('clipboard-write-text', async () => true);
ipcMain.handle('clipboard-write-image', async () => true);
ipcMain.handle('pending-open', async () => null);
ipcMain.handle('app-version', async () => 'test');
ipcMain.handle('save-file', async (_e, b, n) => '/tmp/' + n);
ipcMain.handle('save-pdf', async (_e, b, n) => '/tmp/' + n);
ipcMain.handle('rust-engine', async () => null);
ipcMain.handle('ocr-start', async () => true);
ipcMain.handle('ocr-cancel', async () => true);
ipcMain.handle('ocr-recognize', async () => ({ text: '', words: [] }));
ipcMain.handle('llm-chat', async (_e, req) => {
  const user = req.messages[req.messages.length - 1].content;
  const translations = [];
  for (const m of user.matchAll(/\[(p\d+b\d+(?:s\d+)?)\]\n([^\n]+)/g)) {
    const hit = DICT.find(([re]) => re.test(m[2]));
    translations.push({ id: m[1], text: hit ? hit[1] : '譯文：' + m[2] });
  }
  return { text: JSON.stringify({ translations }), backend: 'js' };
});
ipcMain.handle('llm-test', async () => ({ ok: true, reply: '正常', backend: 'js' }));
ipcMain.handle('model-status', async () => ({ dir: '/tmp', inference: { running: false },
  llamaServer: { found: false }, ollama: { running: false, models: [] }, llamaRuntime: {} }));
ipcMain.handle('model-list', async () => ({ dir: '/tmp', recommended: [], models: [] }));
for (const ch of ['open-pdf','open-files','open-external','encrypt-pdf','sign-pdf',
  'clipboard-read','office-to-pdf','scanner-list','scanner-scan','verify-signatures',
  'tsa-request','open-app-folder','watch-folder-start','watch-folder-stop',
  'check-update','print-pdf','open-image','choose-folder','save-to-folder',
  'save-overwrite','url-to-pdf','html-to-pdf','email-document','web-search'])
  ipcMain.handle(ch, async () => null);
const results = [];
const check = (n, ok, d) => { results.push(ok); console.log((ok ? 'PASS ' : 'FAIL ') + n + (d ? ' — ' + d : '')); };
const sleep = ms => new Promise(r => setTimeout(r, ms));
app.whenReady().then(async () => {
  await makeFixture();
  const win = new BrowserWindow({ width: 1500, height: 950, show: true,
    webPreferences: { preload: path.join(ROOT, 'src/preload.js'),
      contextIsolation: true, nodeIntegration: false } });
  const errs = [];
  win.webContents.on('console-message', (_e, lv, m) => { if (lv >= 3) errs.push(m); });
  await win.loadFile(path.join(ROOT, 'src/renderer/index.html'));
  const wc = win.webContents, ev = c => wc.executeJavaScript(c, true);
  async function waitFor(c, t = 25000) { const t0 = Date.now();
    while (Date.now() - t0 < t) { try { if (await ev(c)) return true; } catch (e) {} await sleep(150); }
    return false; }
  try {
    check('載入', await waitFor('!!window.AppBridge && !!window.AgentUI && !!window.TextEdit'));
    await ev(`(async()=>{const f=await window.api.readFilePath(${JSON.stringify(FIXTURE)});
      await window.AppBridge.openDocument(f.name,f.bytes,f.path,false);})()`);
    check('文件開啟', await waitFor('window.AppBridge.pages.length===1'));
    await sleep(500);
    /* 翻譯取代清單逐項 */
    await ev(`window.AppBridge.actions.aiAgent();
      document.querySelector('#ai-tr-scope').value='page';
      document.querySelector('#ai-tr-plan').click()`);
    check('清單逐項預覽（標題+3項=4段）', await waitFor(
      `document.querySelectorAll('.ai-tr-pick').length===4`),
      await ev(`document.querySelector('#ai-tr-status').textContent + ' picks=' +
        document.querySelectorAll('.ai-tr-pick').length`));
    await ev(`document.querySelector('#ai-tr-run').click()`);
    check('套用完成', await waitFor(
      `document.querySelector('#ai-tr-status').textContent.includes('已取代 4 段')`),
      await ev(`document.querySelector('#ai-tr-status').textContent`));
    const anns = await ev(`window.AppBridge.pages[0].anns
      .filter(a=>a.type==='textblock'&&a.translatedByAgent)
      .map(a=>({text:a.text,x:a.x,y:a.y,w:a.w,h:a.h,size:a.size,lh:a.lineHeight}))
      .sort((a,b)=>b.y-a.y)`);
    check('逐項 textblock 4 個', anns.length === 4, JSON.stringify(anns));
    const items = anns.slice(1);
    check('清單項保留原 x/字級/行距', items.every(a =>
      Math.abs(a.x - 60) < 2 && a.size <= 12 && a.size >= 9 &&
      Math.abs(a.lh - 1.5) < 0.01), JSON.stringify(items));
    check('清單項 y 對應原位置不重疊',
      items.length === 3 &&
      Math.abs((items[0].y + items[0].h) - 712) < 3 &&
      items[0].y >= items[1].y + items[1].h - 1 &&
      items[1].y >= items[2].y + items[2].h - 1,
      JSON.stringify(items.map(a => [Math.round(a.y), Math.round(a.y + a.h)])));
    check('清單編號保留', items.every((a, i) => a.text.startsWith((i + 1) + '.')),
      JSON.stringify(items.map(a => a.text)));
    /* 浮動工具列背景色/透明（編輯既有文字區塊） */
    await ev(`window.AppBridge.inlineEditAnn(0,
      window.AppBridge.pages[0].anns.find(a=>a.text.includes('電池')), {})`);
    await sleep(400);
    check('浮動工具列有背景色+透明', await ev(
      `!!document.querySelector('.te-toolbar .te-bg') &&
       !!document.querySelector('.te-toolbar .te-bg-none')`));
    const bgNow = await ev(`(()=>{const i=document.querySelector('.te-bg');
      i.value='#ffee58'; i.dispatchEvent(new Event('input',{bubbles:true}));
      return getComputedStyle(document.querySelector('.te-wrap')).backgroundColor;})()`);
    check('選背景色隨選即時', bgNow === 'rgb(255, 238, 88)', bgNow);
    const bgNone = await ev(`(()=>{document.querySelector('.te-bg-none').click();
      return {bg:getComputedStyle(document.querySelector('.te-wrap')).backgroundColor,
        active:document.querySelector('.te-bg-none').classList.contains('active')};})()`);
    // 編輯期間不透明遮蓋原文防雙影（wang 12:53），透明只影響存檔 bg
    check('透明背景隨選即時（編輯中遮蓋不透）', bgNone.bg !== 'rgba(0, 0, 0, 0)' && bgNone.active,
      JSON.stringify(bgNone));
    await ev(`(()=>{const i=document.querySelector('.te-bg');
      i.value='#c8e6c9'; i.dispatchEvent(new Event('input',{bubbles:true}));
      document.querySelector('.te-done').click();})()`);
    await sleep(400);
    check('背景色寫入 ann', await ev(
      `window.AppBridge.pages[0].anns.find(a=>a.text.includes('電池')).bg==='#c8e6c9'`));
    /* 打字機/文字框一致：新增文字預設透明、可改色 */
    await ev(`window.AppBridge.inlineNewText(0, 60, 500, {})`);
    await sleep(400);
    const newBg = await ev(`(()=>{const el=document.querySelector('.te-editor');
      el.innerText='新增文字背景測試';
      const before=getComputedStyle(document.querySelector('.te-wrap')).backgroundColor;
      const i=document.querySelector('.te-bg');
      i.value='#bbdefb'; i.dispatchEvent(new Event('input',{bubbles:true}));
      const after=getComputedStyle(document.querySelector('.te-wrap')).backgroundColor;
      document.querySelector('.te-done').click();
      return {before, after};})()`);
    await sleep(400);
    check('新增文字預設透明→改背景色即時',
      newBg.before === 'rgba(0, 0, 0, 0)' && newBg.after === 'rgb(187, 222, 251)',
      JSON.stringify(newBg));
    check('新增文字背景寫入 ann', await ev(
      `window.AppBridge.pages[0].anns.some(a=>a.text.includes('新增文字')&&a.bg==='#bbdefb')`));
    /* 覆蓋改字一致：透明背景 */
    await ev(`window.AppBridge.inlineCoverAt(0, {x:60,y:690,w:300,h:16}, {})`);
    await sleep(600);
    const coverBg = await ev(`(()=>{const has=!!document.querySelector('.te-editor');
      if(!has) return {has};
      document.querySelector('.te-bg-none').click();
      const bg=getComputedStyle(document.querySelector('.te-wrap')).backgroundColor;
      document.querySelector('.te-done').click();
      return {has,bg};})()`);
    await sleep(400);
    check('覆蓋改字可透明背景（編輯中遮蓋不透）', coverBg.has && coverBg.bg !== 'rgba(0, 0, 0, 0)',
      JSON.stringify(coverBg));
    /* 存檔重開：譯文保留、舊英文真移除、背景色矩形在內容流 */
    const out = await ev(`(async()=>{
      const bytes = await window.AppBridge.buildOutput();
      const raw = new TextDecoder('latin1').decode(bytes);
      await window.AppBridge.openDocument('輸出.pdf', bytes, null, false);
      const t = await window.AppBridge.pageText(window.AppBridge.pages[0]);
      return {text:t.text, len:bytes.length};
    })()`);
    check('存檔重開含清單譯文、舊英文真移除',
      out.text.includes('電池') && out.text.includes('螺旋槳') &&
      !out.text.includes('battery') && !out.text.includes('propellers'),
      JSON.stringify(out.text.slice(0, 200)));
    check('console error 0', errs.length === 0, errs.join('; ').slice(0, 200));
  } catch (e) { check('例外', false, e.message); }
  const fail = results.filter(r => !r).length;
  console.log(fail ? `FAIL ${fail}/${results.length}` : `ALL PASS ${results.length}/${results.length}`);
  app.exit(fail ? 1 : 0);
});
