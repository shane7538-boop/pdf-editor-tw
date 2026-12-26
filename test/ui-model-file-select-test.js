/* 模型選檔主輔分開（截圖 0a360275 回歸）UI 實測。
   mmproj/dflash/mtp 輔助檔不可選、不標推薦/品質較好；
   下載主模型自動配對輔助檔。
   執行：xvfb-run -a npx electron --no-sandbox test/ui-model-file-select-test.js */
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
app.commandLine.appendSwitch('no-sandbox');
app.disableHardwareAcceleration();
let store = { prefs: { uiLanguage: 'zh-Hant' } }; /* 固定繁中，避免系統語系英文時中文比對失敗 */
ipcMain.handle('store-get', async () => store);
ipcMain.handle('store-set', async (_e, d) => { store = Object.assign({}, store, d); return store; });
ipcMain.handle('read-font', async () => new Uint8Array(fs.readFileSync(path.join(ROOT, 'assets/NotoSansTC-Regular.otf'))));
ipcMain.handle('read-icc', async () => new Uint8Array(fs.readFileSync(path.join(ROOT, 'assets/sRGB.icc'))));
for (const ch of ['open-pdf','open-files','open-external','save-pdf','save-file','choose-folder',
  'encrypt-pdf','sign-pdf','office-to-pdf','scanner-list','scanner-scan','verify-signatures',
  'tsa-request','pending-open','app-version','read-file-path','open-image','save-overwrite',
  'save-to-folder','email-document','url-to-pdf','html-to-pdf','ocr-start','ocr-recognize',
  'ocr-cancel','check-update','open-app-folder','watch-folder-start','watch-folder-stop',
  'rust-engine','llm-chat','llm-test','model-cancel','model-start','model-stop',
  'model-runtime-install','list-printers','print-html','print-pdf','clipboard-read',
  'clipboard-write-text','clipboard-write-image'])
  ipcMain.handle(ch, async () => null);
const FILES = [
  { name: 'mmproj-Muse-Glimmer-1.5-30B-Q4_K_M.gguf', size: 1500000000 },
  { name: 'dflash-Muse-Glimmer-1.5-30B-Q4_K_M.gguf', size: 1800000000 },
  { name: 'dflash/dflash-Muse-Glimmer-1.5-30B-Q8_0.gguf', size: 2800000000 },
  { name: 'mmproj-Muse-Glimmer-1.5-30B-Q8_0.gguf', size: 1900000000 },
  { name: 'dflash-Muse-Glimmer-1.5-30B-Q8_0.gguf', size: 2800000000 },
  { name: 'mtp-Muse-Glimmer-1.5-30B-Q4_K_M.gguf', size: 900000000 },
  { name: 'Muse-Glimmer-1.5-30B-UD-IQ2_XXS.gguf', size: 10000000000 },
  { name: 'Muse-Glimmer-1.5-30B-Q4_K_M.gguf', size: 17000000000 },
  { name: 'Muse-Glimmer-1.5-30B-MTP-Q8_0.gguf', size: 30000000000 },
  { name: 'Muse-Glimmer-1.5-30B-LoRA.gguf', size: 8200000 }];
let models = [];
const downloads = [];
const deleteCalls = [];
ipcMain.handle('model-delete', async (_e, o) => {
  deleteCalls.push(o);
  models = models.filter(m => m.path !== o.path);
  return { deleted: [o.path] };
});
ipcMain.handle('model-list', async () => ({ dir: 'C:\\models', models, recommended: [] }));
ipcMain.handle('model-status', async () => ({ dir: 'C:\\models', llamaServer: { found: true }, ollama: { ok: false } }));
ipcMain.handle('model-search', async () => [{ id: 'unsloth/Muse-Glimmer-1.5-30B-GGUF',
  downloads: 100, likes: 10, license: 'apache-2.0' }]);
ipcMain.handle('model-files', async () => ({ id: 'unsloth/Muse-Glimmer-1.5-30B-GGUF',
  license: 'apache-2.0', files: FILES }));
ipcMain.handle('model-download', async (_e, o) => {
  downloads.push(o.fileName);
  models = models.concat([{ name: o.fileName.split('/').pop(),
    repoFolder: 'unsloth__Muse-Glimmer-1.5-30B-GGUF', size: 1000, partial: false,
    path: 'C:\\models\\unsloth__Muse-Glimmer-1.5-30B-GGUF\\' + o.fileName.split('/').pop() }]);
  return { path: 'C:\\models\\unsloth__Muse-Glimmer-1.5-30B-GGUF\\' + o.fileName, size: 1000 };
});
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
  const cls = await js(`(()=>{const T=window.ModelManagerUI._test;return {
    dflash:T.classifyModelFile('dflash-Muse-Glimmer-1.5-30B-Q8_0.gguf'),
    mtpAux:T.classifyModelFile('mtp-Muse-Glimmer-1.5-30B-Q4_K_M.gguf'),
    mtpMain:T.classifyModelFile('Muse-Glimmer-1.5-30B-MTP-Q8_0.gguf'),
    builtin:T.hasBuiltinMtp('Muse-Glimmer-1.5-30B-MTP-Q8_0.gguf'),
    note:T.modelFileNote({name:'dflash-Muse-Glimmer-1.5-30B-Q8_0.gguf'}),
    pair:T.pickAuxPair(${JSON.stringify(FILES)},'Muse-Glimmer-1.5-30B-Q4_K_M.gguf','dflash').name}})()`);
  ok(cls.dflash.kind === 'aux' && cls.mtpAux.kind === 'aux' && cls.mtpMain.kind === 'main'
    && cls.builtin, '分類 dflash/mtp 輔助、MTP 主模型 ' + JSON.stringify(cls));
  ok(/不能單獨/.test(cls.note) && /不代表主模型品質/.test(cls.note)
    && !/^推薦/.test(cls.note), 'dflash 說明不誤導品質');
  ok(cls.pair === 'dflash-Muse-Glimmer-1.5-30B-Q4_K_M.gguf', '配對同量化頂層 dflash');
  await js(`window.ModelManagerUI.openPanel();0`);
  await sleep(1000);
  await js(`document.getElementById('mm-search').value='glimmer';
    document.getElementById('mm-search-btn').click();0`);
  await sleep(800);
  await js(`document.querySelector('[data-result]').click();0`);
  await sleep(800);
  const st = await js(`(()=>{const box=document.getElementById('mm-files');
    const opts=[...box.querySelectorAll('.mm-file-opt')];
    const checked=box.querySelector('input[name="mm-file-radio"]:checked');
    return {text:box.textContent,
      order:opts.map(o=>o.querySelector('b').textContent),
      disabled:opts.map(o=>o.querySelector('input').disabled),
      checkedName:checked?checked.closest('.mm-file-opt').querySelector('b').textContent:''}})()`);
  ok(st.text.includes('主模型（可獨立下載啟動）') && st.text.includes('輔助檔案（自行勾選要下載的'),
    '主輔分組標題');
  ok(st.order[0].includes('UD-IQ2') && st.order[2].includes('MTP-Q8')
    && st.order[3].startsWith('mmproj'), '主模型排在輔助檔前 ' + st.order.join(','));
  ok(st.disabled.every(d=>!d),
    '主模型 radio 與輔助檔 checkbox 都可自行勾選');
  ok(st.text.includes('Muse-Glimmer-1.5-30B-LoRA.gguf') &&
     st.text.includes('不會自動套用') && !st.text.includes('LoRA.gguf（8.2 MB，太小'),
    'LoRA 可勾選且不誤標太小/不自動套用');
  ok(st.checkedName === 'Muse-Glimmer-1.5-30B-Q4_K_M.gguf',
    '預設選推薦主模型 Q4_K_M（非第一個輔助檔）' + st.checkedName);
  ok(st.text.includes('量化怎麼選') && st.text.includes('不代表主模型品質'),
    '量化白話說明');
  ok(!/dflash[^\n]*\n推薦/.test(st.text) && !st.text.includes('品質較好，檔案較大'),
    '輔助檔不再標推薦/品質較好');
  await js(`document.getElementById('mm-file-download').click();0`);
  await sleep(800);
  const modal = await js(`document.getElementById('modal-body').innerText`);
  ok(modal.includes('自行挑選要下載的輔助檔') && modal.includes('mmproj-Muse')
    && modal.includes('dflash-Muse') && modal.includes('mtp-Muse')
    && modal.includes('LoRA') && modal.includes('不會自動套用'),
    '下載確認列出可挑選輔助檔含 LoRA（不自動配對/套用）');
  await js(`document.querySelectorAll('[data-aux-dl]').forEach(cb=>{
    const t=cb.closest('label').textContent;
    if (t.includes('Q4_K_M') || t.includes('LoRA.gguf')) {
      cb.checked=true; cb.dispatchEvent(new Event('change',{bubbles:true})); }});0`);
  await js(`document.getElementById('modal-ok').click();0`);
  await sleep(2500);
  ok(JSON.stringify(downloads) === JSON.stringify([
    'Muse-Glimmer-1.5-30B-Q4_K_M.gguf',
    'mmproj-Muse-Glimmer-1.5-30B-Q4_K_M.gguf',
    'dflash-Muse-Glimmer-1.5-30B-Q4_K_M.gguf',
    'mtp-Muse-Glimmer-1.5-30B-Q4_K_M.gguf',
    'Muse-Glimmer-1.5-30B-LoRA.gguf']),
    '主模型+勾選的 mmproj+dflash+mtp+LoRA 下載 ' + downloads.join(','));
  const local = await js(`document.getElementById('mm-local').innerText`);
  ok(local.includes('輔助檔可用') && local.includes('輔助檔')
    && local.includes('自行挑選，不自動套用') && local.includes('刪除模型')
    && local.includes('補下載輔助檔（視覺/加速/LoRA）') && local.includes('啟動'),
    '新排版：輔助檔可用小標籤＋輔助檔區＋底部補下載/刪除模型/啟動');
  await js(`document.querySelector('[data-mm-tab="mine"]').click();0`);
  await sleep(300);
  const layout = await js(`(()=>{const box=document.getElementById('mm-local');
    const rows=[...box.querySelectorAll('.mm-aux-row')];
    const rects=rows.map(r=>{const sel=r.querySelector('select');
      const del=r.querySelector('[data-delete-aux]');
      const lab=r.querySelector('.mm-aux-label');
      return {selX:Math.round(sel.getBoundingClientRect().x),
        selW:Math.round(sel.getBoundingClientRect().width),
        delX:Math.round(del.getBoundingClientRect().x),
        labX:Math.round(lab.getBoundingClientRect().x)};});
    const title=box.querySelector('.mm-card-title b');
    const foot=box.querySelector('.mm-card-foot');
    return {rows:rows.length, rects,
      titleOneLine:title.getBoundingClientRect().height<30,
      footHasStart:!!foot.querySelector('[data-start]'),
      footHasDelete:!!foot.querySelector('[data-delete-model]'),
      footHasSupplement:!!foot.querySelector('[data-mmproj]')};})()`);
  ok(layout.rows===3 && layout.titleOneLine && layout.footHasStart &&
     layout.footHasDelete && layout.footHasSupplement &&
     layout.rects[0].selW>200 && layout.rects.every(r=>r.selX===layout.rects[0].selX &&
       r.selW===layout.rects[0].selW && r.delX===layout.rects[0].delX &&
       r.labX===layout.rects[0].labX),
    '新排版三列對齊（標籤/下拉/刪除同 x 同寬）、名稱一整行、底部按鈕齊 ' +
    JSON.stringify(layout));
  const auxUi = await js(`(()=>{const box=document.getElementById('mm-local');
    const btns=[...box.querySelectorAll('[data-delete-aux]')];
    return {kinds:btns.map(b=>b.dataset.auxKind),
      disabled:btns.map(b=>b.disabled),
      hasLoraSelect:!!box.querySelector('[data-aux-lora]'),
      loraOptions:[...box.querySelectorAll('[data-aux-lora] option')].map(o=>o.textContent)};})()`);
  ok(auxUi.hasLoraSelect && auxUi.loraOptions.some(t=>t.includes('LoRA.gguf')) &&
     JSON.stringify(auxUi.kinds)===JSON.stringify(['vision','accel','lora']) &&
     auxUi.disabled.every(Boolean),
    '視覺/加速/LoRA 選單後都有刪除鈕，未選時停用 ' + JSON.stringify(auxUi));
  ok(local.includes('LoRA 模型') &&
     auxUi.loraOptions.some(t=>t.includes('★ 建議・') && t.includes('LoRA.gguf')) &&
     local.includes('★ 建議使用 LoRA 模型：Muse-Glimmer-1.5-30B-LoRA.gguf') &&
     local.includes('自行挑選，不自動套用'),
    'LoRA 列比照視覺/加速：標籤 LoRA 模型、★ 建議選項與 ★ 說明列');
  await js(`(()=>{const sel=document.querySelector('[data-aux-lora]');
    sel.selectedIndex=[...sel.options].findIndex(o=>o.textContent.includes('LoRA.gguf'));
    sel.dispatchEvent(new Event('change',{bubbles:true}));})();0`);
  const loraDeleteEnabled = await js(
    `!document.querySelector('[data-delete-aux][data-aux-kind="lora"]').disabled`);
  ok(loraDeleteEnabled, '選了 LoRA 後刪除鈕啟用');
  await js(`window.confirm=()=>true;
    document.querySelector('[data-delete-aux][data-aux-kind="lora"]').click();0`);
  await sleep(800);
  ok(deleteCalls.length===1 && deleteCalls[0].auxOnly===true &&
     deleteCalls[0].path.endsWith('Muse-Glimmer-1.5-30B-LoRA.gguf'),
    'LoRA 刪除只送單檔 auxOnly ' + JSON.stringify(deleteCalls));
  const afterDelete = await js(`(()=>{const sel=document.querySelector('[data-aux-lora]');
    const box=document.getElementById('mm-local');
    return {value:sel.value, options:[...sel.options].map(o=>o.textContent),
      text:box.innerText,
      deleteDisabled:box.querySelector('[data-delete-aux][data-aux-kind="lora"]').disabled};})()`);
  ok(afterDelete.value==='' && !afterDelete.options.some(t=>t.includes('LoRA.gguf')),
    '刪除後 LoRA 選項消失且選擇清除');
  ok(afterDelete.text.includes('LoRA 模型') &&
     afterDelete.text.includes('尚無已下載的 LoRA') &&
     afterDelete.options.length===1 && afterDelete.options[0].includes('不使用') &&
     afterDelete.deleteDisabled,
    '無 LoRA 時 LoRA 列仍顯示（不使用＋刪除停用＋說明），不整列消失');
  ok(!local.includes('dflash-Muse-Glimmer-1.5-30B-Q4_K_M.gguf\n'),
    '輔助檔不當主模型列出');
  ok(errors.length === 0, 'console error 0' + (errors[0] ? ' ' + errors[0] : ''));
  console.log(`ui-model-file-select-test: ${pass} pass, ${fail} fail`);
  app.exit(fail ? 1 : 0);
});
