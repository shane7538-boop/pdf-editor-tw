/* #55 第二期：AI Agent 翻譯取代原文（預覽勾選/原地取代/整批 undo/存檔真移除）。
   執行：xvfb-run -a npx electron --no-sandbox test/ui-agent-translate-test.js */
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('fs'); const path = require('path');
const L = require('@cantoo/pdf-lib');
const ROOT = path.join(__dirname, '..');
app.commandLine.appendSwitch('no-sandbox'); app.disableHardwareAcceleration();
const FIXTURE = path.join(ROOT, '.tmp', 'agent-translate-fixture.pdf');
async function makeFixture() {
  fs.mkdirSync(path.dirname(FIXTURE), { recursive: true });
  const doc = await L.PDFDocument.create();
  const font = await doc.embedFont(L.StandardFonts.Helvetica);
  const p1 = doc.addPage([595, 842]);
  p1.drawText('Safety Guidelines', { x: 60, y: 760, size: 20, font });
  // 警告框：淺橘底 + 橘框線（wang 截圖底色被白底蓋掉）
  p1.drawRectangle({ x: 50, y: 685, width: 420, height: 34,
    color: L.rgb(1, 0.95, 0.88), borderColor: L.rgb(0.95, 0.55, 0.1), borderWidth: 1.5 });
  // 表格線（底色保留不得遮線）
  p1.drawLine({ start: { x: 50, y: 680 }, end: { x: 470, y: 680 }, thickness: 1 });
  p1.drawText('Warning: read the safety guide before flight.', { x: 60, y: 700, size: 13, font });
  p1.drawText('12345', { x: 60, y: 660, size: 13, font });
  const p2 = doc.addPage([595, 842]);
  p2.drawText('Warranty terms apply to this product.', { x: 60, y: 700, size: 13, font });
  fs.writeFileSync(FIXTURE, await doc.save());
}
let store = { prefs: { llmEngine: 'ollama', llmOllamaModel: 'test-model' } };
let llmCalls = [];
const DICT = [
  [/Safety Guidelines/, '安全指南'],
  [/Warning/, '警告：飛行前請閱讀安全指南。'],
  [/Warranty/, '本產品適用保固條款。']
];
ipcMain.handle('read-file-path', async (_e, p) => fs.existsSync(p)
  ? { name: 'manual.pdf', path: p, bytes: new Uint8Array(fs.readFileSync(p)) } : null);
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
/* 小模型模擬（wang 回報一直未知段落 id 整批失敗）：第一次回垃圾，
   之後 id 自創序號 1..N、夾重複與未知 id，預覽仍須產生。 */
let llmCallNo = 0;
let hangResolve = null, cancelCalls = 0;
const HANG_FLAG = path.join(ROOT, '.tmp', 'hang-llm');
const FAIL_FLAG = path.join(ROOT, '.tmp', 'fail-llm');
let failCallNo = 0;
ipcMain.handle('llm-chat-cancel', async () => {
  cancelCalls++;
  /* #138 審查：模擬後端無輸出阻塞、取消通知後仍不回來；
     前端必須自己結束等待（race 中止），不能等後端。 */
  return true;
});
ipcMain.handle('llm-chat', async (_e, req) => {
  llmCalls.push(req);
  llmCallNo++;
  if (fs.existsSync(HANG_FLAG))
    return new Promise(res => { hangResolve = res; });
  if (fs.existsSync(FAIL_FLAG)) {
    /* #138 審查：第一次只翻好 1 段（漏段重送），重送時傳輸錯誤；
       已翻好的 1 段必須保留在預覽，不能跟著錯誤消失。 */
    failCallNo++;
    if (failCallNo === 1) {
      const user = req.messages[req.messages.length - 1].content;
      const m = [...user.matchAll(/\[(p\d+b\d+)\]\n([^\n]+)/g)][0];
      return { text: JSON.stringify({ translations: [
        { id: m[1], text: '安全指南' }] }), backend: 'js' };
    }
    throw new Error('連不上模型服務（模擬傳輸錯誤）');
  }
  if (llmCallNo === 1)
    return { text: '好的，這是翻譯結果，希望對您有幫助！', backend: 'js' };
  const user = req.messages[req.messages.length - 1].content;
  const translations = [];
  let n = 0;
  for (const m of user.matchAll(/\[(p\d+b\d+)\]\n([^\n]+)/g)) {
    const hit = DICT.find(([re]) => re.test(m[2]));
    translations.push({ id: String(++n),
      text: hit ? hit[1] : '譯文：' + m[2] });
  }
  if (translations.length) {
    translations.push({ id: 'segment-99', text: '多餘的一段' });
    translations.push({ id: '1', text: '重複的一段' });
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
const check = (n, ok, d) => { results.push(ok); console.log((ok?'PASS ':'FAIL ')+n+(d?' — '+d:'')); };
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
    while (Date.now() - t0 < t) { try { if (await ev(c)) return true; } catch(e){} await sleep(150); }
    return false; }
  try {
    check('載入', await waitFor('!!window.AppBridge && !!window.AgentUI'));
    await ev(`(async()=>{const f=await window.api.readFilePath(${JSON.stringify(FIXTURE)});
      await window.AppBridge.openDocument(f.name,f.bytes,f.path,false);})()`);
    check('文件開啟', await waitFor('window.AppBridge.pages.length===2'));
    await sleep(500);
    // 整份文件範圍產生預覽
    await ev(`window.AppBridge.actions.aiAgent();
      document.querySelector('#ai-tr-scope').value='doc';
      document.querySelector('#ai-tr-plan').click()`);
    check('預覽段落（數字段略過）', await waitFor(
      `document.querySelectorAll('.ai-tr-pick').length===3`),
      await ev(`document.querySelector('#ai-tr-status').textContent`));
    check('預覽含原文與譯文', await ev(
      `document.querySelector('#ai-tr-preview').textContent.includes('Safety Guidelines') &&
       [...document.querySelectorAll('.ai-tr-text')].some(t=>t.value==='安全指南')`));
    check('模型收到台灣用語指示', llmCalls.length > 0 &&
      llmCalls[0].messages[0].content.includes('台灣'));
    /* 本測試引擎為 ollama：本機 llama 專屬參數不得外送
       （雲端 API 同理，見 model-progress-test）；串流仍開啟。 */
    check('#138 非 llama 引擎不送低思考/輸出上限、串流開啟',
      llmCalls.length > 0 &&
      llmCalls[0].config.llmReasoningEffort === '' &&
      llmCalls[0].config.llmStream === true &&
      llmCalls[0].config.llmMaxTokens === 0,
      JSON.stringify(llmCalls[0] && llmCalls[0].config));
    // #74：套用前停在第 2 頁+捲動位置，套用後不得亂跳頁
    await ev(`window.AppBridge.actions.next()`);
    await sleep(600);
    await ev(`const w=document.querySelector('#viewer-wrap'); if(w) w.scrollTop=120;`);
    const beforeView = await ev(`({current:window.AppBridge.current,
      scroll:document.querySelector('#viewer-wrap')?.scrollTop||0})`);
    // 取消勾選保固段、修改一段譯文後套用
    await ev(`[...document.querySelectorAll('.ai-tr-pick')].forEach((c,i)=>{
        const ta=document.querySelector('.ai-tr-text[data-i="'+i+'"]');
        if (ta.value.includes('保固')) c.checked=false;
        if (ta.value==='安全指南') ta.value='安全須知';
      });
      document.querySelector('#ai-tr-run').click()`);
    check('套用完成', await waitFor(
      `document.querySelector('#ai-tr-status').textContent.includes('已取代 2 段')`),
      await ev(`document.querySelector('#ai-tr-status').textContent`));
    await sleep(500);
    const afterView = await ev(`({current:window.AppBridge.current,
      scroll:document.querySelector('#viewer-wrap')?.scrollTop||0})`);
    check('#74 取代完成停留原頁', afterView.current === beforeView.current,
      JSON.stringify({beforeView, afterView}));
    check('#74 取代完成停留原捲動位置',
      Math.abs(afterView.scroll - beforeView.scroll) <= 2,
      JSON.stringify({beforeView, afterView}));
    check('譯文 textblock 原地寫入', await ev(
      `window.AppBridge.pages[0].anns.some(a=>a.type==='textblock'&&a.text==='安全須知'&&a.translatedByAgent&&a.eraseRect)`));
    const warnAnn = await ev(`(()=>{const a=window.AppBridge.pages[0].anns.find(a=>a.type==='textblock'&&a.text.includes('警告'));
      return a?{bg:a.bg,preserve:!!a.preserveBackground,erase:a.eraseRect,w:a.w,h:a.h}:null})()`);
    check('警告框譯文底色取樣保留（非白底）', !!warnAnn && warnAnn.preserve &&
      warnAnn.bg && warnAnn.bg !== '#ffffff' && warnAnn.bg !== 'transparent',
      JSON.stringify(warnAnn));
    const cover = await ev(`(()=>{const a=window.AppBridge.pages[0].anns.find(a=>a.type==='textblock'&&a.text.includes('警告'));
      return a?{rects:a.coverRects,erase:a.eraseRect}:null})()`);
    check('白底逐行貼合文字不遮分隔線', !!cover && cover.rects && cover.rects.length>=1 &&
      cover.rects.every(r=>r.h<=20 && r.w<=cover.erase.w),
      JSON.stringify(cover));
    check('eraseRect 緊貼不外擴蓋框線', !!warnAnn &&
      warnAnn.erase.w <= warnAnn.w + 2.1 && warnAnn.erase.h <= warnAnn.h + 2.1,
      JSON.stringify(warnAnn));
    const headAnn = await ev(`(()=>{const a=window.AppBridge.pages[0].anns.find(a=>a.type==='textblock'&&a.text==='安全須知');
      return a?{w:a.w,bold:!!a.bold,lh:a.lineHeight}:null})()`);
    check('標題欄寬擴展+粗體+行距', !!headAnn && headAnn.w>=300 && headAnn.bold && headAnn.lh>=1.28,
      JSON.stringify(headAnn));
    check('翻譯紀錄在翻譯取代頁籤不在 Agent', await ev(
      `document.querySelector('#ai-tr-log').textContent.includes('翻譯取代') &&
       !document.querySelector('#ai-agent-log').textContent.includes('翻譯取代')`));
    check('未勾選段未取代', await ev(
      `!window.AppBridge.pages[1].anns.some(a=>a.type==='textblock')`));
    // 存檔真移除：輸出 PDF 不含舊英文明文、且可重開
    // 一次 undo 整批復原
    await ev(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'z',ctrlKey:true,bubbles:true}))`);
    await sleep(400);
    check('一次 undo 整批復原', await ev(
      `!window.AppBridge.pages[0].anns.some(a=>a.type==='textblock'&&a.translatedByAgent)`));
    await ev(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'y',ctrlKey:true,bubbles:true}))`);
    await sleep(400);
    check('redo 整批回來', await ev(
      `window.AppBridge.pages[0].anns.some(a=>a.type==='textblock'&&a.translatedByAgent)`));
    const outText = await ev(`(async()=>{
      const bytes = await window.AppBridge.buildOutput();
      await window.AppBridge.openDocument('輸出.pdf', bytes, null, false);
      const t = await window.AppBridge.pageText(window.AppBridge.pages[0]);
      return t.text;
    })()`);
    check('存檔重開含譯文、舊英文真移除',
      outText.includes('安全須知') && !outText.includes('Safety Guidelines') &&
      !outText.includes('Warning'),
      JSON.stringify(outText.slice(0, 160)));
    // 指令路由：打「翻譯取代」走第二期（目前頁）
    await ev(`(async()=>{const f=await window.api.readFilePath(${JSON.stringify(FIXTURE)});
      await window.AppBridge.openDocument(f.name,f.bytes,f.path,false);})()`);
    await sleep(500);
    await ev(`document.querySelector('#ai-agent-input').value='把這頁翻譯成繁體中文並取代原文';
      document.querySelector('#ai-agent-plan').click()`);
    check('指令路由到翻譯預覽', await waitFor(
      `document.querySelectorAll('.ai-tr-pick').length===2`),
      await ev(`document.querySelector('#ai-tr-status').textContent`));
    await ev(`window.AppBridge.selectAllText().then(()=>{
      document.querySelector('#ai-tr-scope').value='selection';
      document.querySelector('#ai-tr-plan').click();
    })`);
    check('選取範圍翻譯預覽', await waitFor(
      `document.querySelectorAll('.ai-tr-pick').length>=2`),
      await ev(`document.querySelector('#ai-tr-status').textContent`));
    // #138 模型無輸出時有心跳、取消真中止（不等整批翻完）
    fs.mkdirSync(path.dirname(HANG_FLAG), { recursive: true });
    fs.writeFileSync(HANG_FLAG, '1');
    await ev(`document.querySelector('#ai-tr-scope').value='doc';
      document.querySelector('#ai-tr-plan').click()`);
    check('#138 無輸出時狀態列有心跳（已等秒數）', await waitFor(
      `document.querySelector('#ai-tr-status').textContent.includes('這批已等')`),
      await ev(`document.querySelector('#ai-tr-status').textContent`));
    await ev(`document.querySelector('#ai-tr-cancel').click()`);
    check('#138 取消真中止後端請求', await waitFor(
      `document.querySelector('#ai-tr-status').textContent.includes('已取消翻譯')`),
      await ev(`document.querySelector('#ai-tr-status').textContent`));
    check('#138 取消有通知後端 llm-chat-cancel', cancelCalls > 0,
      'cancelCalls=' + cancelCalls);
    fs.rmSync(HANG_FLAG, { force: true });
    if (hangResolve) { const r = hangResolve; hangResolve = null;
      r({ text: '', backend: 'js', aborted: true }); }
    // #138 審查：傳輸錯誤保留已翻段落
    fs.writeFileSync(FAIL_FLAG, '1'); failCallNo = 0;
    await ev(`(async()=>{const f=await window.api.readFilePath(${JSON.stringify(FIXTURE)});
      await window.AppBridge.openDocument(f.name,f.bytes,f.path,false);})()`);
    await sleep(500);
    await ev(`document.querySelector('#ai-tr-scope').value='doc';
      document.querySelector('#ai-tr-plan').click()`);
    check('#138 傳輸錯誤保留已翻 1 段預覽', await waitFor(
      `document.querySelectorAll('.ai-tr-pick').length===1 &&
       document.querySelector('#ai-tr-status').textContent.includes('保留在預覽')`),
      await ev(`document.querySelector('#ai-tr-status').textContent`));
    check('#138 保留段譯文正確', await ev(
      `document.querySelector('.ai-tr-text').value==='安全指南'`));
    fs.rmSync(FAIL_FLAG, { force: true });
    // wang：翻譯整份按鈕直接執行整份翻譯取代（不只預覽）
    await ev(`(async()=>{const f=await window.api.readFilePath(${JSON.stringify(FIXTURE)});
      await window.AppBridge.openDocument(f.name,f.bytes,f.path,false);})()`);
    await sleep(500);
    await ev(`window.AppBridge.actions.v10TranslateDoc()`);
    check('翻譯整份直接取代整份文件', await waitFor(
      `document.querySelector('#ai-tr-status').textContent.includes('已取代 3 段') &&
       window.AppBridge.pages[1].anns.some(a=>a.type==='textblock'&&a.translatedByAgent)`),
      await ev(`document.querySelector('#ai-tr-status').textContent`));
    check('console error 0', errs.length === 0, errs.join('; ').slice(0,200));
  } catch (e) { check('例外', false, e.message); }
  const fail = results.filter(r => !r).length;
  console.log(fail ? `FAIL ${fail}/${results.length}` : `ALL PASS ${results.length}/${results.length}`);
  app.exit(fail ? 1 : 0);
});
