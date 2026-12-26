const { app, BrowserWindow, dialog, ipcMain, shell, clipboard, nativeImage } = require('electron');
const fs = require('fs');
const path = require('path');
const os = require('os');

let win = null;
function createWindow() {
  win = new BrowserWindow({
    width: 1500, height: 950, minWidth: 1024, minHeight: 640,
    title: 'PWD-Editor v12.10.12',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });
  // 主視窗只載入本機介面：攔截導航與新視窗，避免遠端頁繼承 preload 權限
  win.webContents.on('will-navigate', (e, url) => {
    if (!url.startsWith('file://')) e.preventDefault();
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
}
/* v3 命令列：--merge/--watermark/--pagenumbers/--rotate/--macro/--convert 直接執行後結束；
   --open 檔案 --page N 則開啟視窗並跳頁；直接傳入 .pdf 路徑（檔案關聯/傳送到）也會開啟 */
let pendingOpen = null;
const cliArgs = process.argv.slice(app.isPackaged ? 1 : 2);
const cliCommands = ['--merge', '--watermark', '--pagenumbers', '--rotate', '--macro', '--convert', '--help'];
if (cliArgs.some(a => cliCommands.includes(a))) {
  app.whenReady().then(async () => {
    let code = 1;
    try { code = await require('./cli.js').runCli(cliArgs, { log: m => console.log(m) }); }
    catch (e) { console.error('命令列執行失敗：' + e.message); }
    app.exit(code);
  });
} else {
  const openIdx = cliArgs.indexOf('--open');
  const pageIdx = cliArgs.indexOf('--page');
  const pdfArg = cliArgs.find(a => /\.pdf$/i.test(a));
  const target = openIdx >= 0 ? cliArgs[openIdx + 1] : pdfArg;
  if (target && fs.existsSync(target)) {
    pendingOpen = { path: target, page: pageIdx >= 0 ? parseInt(cliArgs[pageIdx + 1], 10) || 1 : 1 };
  }
  app.whenReady().then(createWindow);
}
app.on('window-all-closed', () => {
  /* v11：關閉程式時一併停止本機推論（llama-server 子程序/Ollama 卸載） */
  try { require('./model-manager.js').defaultInference.stop(); } catch (e) { /* ignore */ }
  app.quit();
});
/* v12：結束前同步殺掉內建 llama-server 子程序，避免變孤兒佔埠/記憶體 */
app.on('before-quit', () => {
  try { require('./model-manager.js').defaultInference.killSync(); } catch (e) { /* ignore */ }
});
process.on('exit', () => {
  try { require('./model-manager.js').defaultInference.killSync(); } catch (e) { /* ignore */ }
});
app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });

function readFiles(paths) {
  return paths.map(p => ({ name: path.basename(p), path: p, bytes: new Uint8Array(fs.readFileSync(p)) }));
}
ipcMain.handle('open-pdf', async (_e, multi) => {
  const r = await dialog.showOpenDialog(win, {
    title: '開啟 PDF', properties: multi ? ['openFile', 'multiSelections'] : ['openFile'],
    filters: [{ name: 'PDF 檔案', extensions: ['pdf'] }]
  });
  return r.canceled ? [] : readFiles(r.filePaths);
});
ipcMain.handle('open-files', async (_e, opts) => {
  opts = opts || {};
  const r = await dialog.showOpenDialog(win, {
    title: opts.title || '開啟檔案',
    properties: opts.multi ? ['openFile', 'multiSelections'] : ['openFile'],
    filters: opts.filters || [{ name: '所有檔案', extensions: ['*'] }]
  });
  return r.canceled ? [] : readFiles(r.filePaths);
});
ipcMain.handle('read-file-path', async (_e, p) => {
  if (!fs.existsSync(p)) return null;
  return { name: path.basename(p), path: p, bytes: new Uint8Array(fs.readFileSync(p)) };
});
ipcMain.handle('open-image', async () => {
  const r = await dialog.showOpenDialog(win, {
    title: '插入圖片', properties: ['openFile'],
    filters: [{ name: '圖片', extensions: ['png', 'jpg', 'jpeg', 'gif', 'bmp', 'webp'] }]
  });
  if (r.canceled) return null;
  const p = r.filePaths[0];
  const ext = path.extname(p).toLowerCase().replace('.', '');
  const mime = ext === 'jpg' ? 'image/jpeg' : 'image/' + ext;
  return { name: path.basename(p), path: p, dataUrl: 'data:' + mime + ';base64,' + fs.readFileSync(p).toString('base64') };
});
async function saveDialog(bytes, defaultName, ext) {
  const r = await dialog.showSaveDialog(win, {
    title: '另存新檔', defaultPath: defaultName || '文件.pdf',
    filters: [{ name: ext.toUpperCase() + ' 檔案', extensions: [ext] }, { name: '所有檔案', extensions: ['*'] }]
  });
  if (r.canceled) return null;
  fs.writeFileSync(r.filePath, Buffer.from(bytes));
  return r.filePath;
}
ipcMain.handle('save-pdf', async (_e, bytes, defaultName) => saveDialog(bytes, defaultName, 'pdf'));
ipcMain.handle('save-file', async (_e, bytes, defaultName) => {
  const ext = (String(defaultName || '').split('.').pop() || 'bin').toLowerCase();
  return saveDialog(bytes, defaultName, ext);
});
/* v8 原地覆寫儲存：先備份 .bak，再寫暫存檔後 rename 原子取代。
   只允許覆寫既有 .pdf 路徑；失敗時原檔不動。 */
ipcMain.handle('save-overwrite', async (_e, filePath, bytes, makeBackup) => {
  if (!filePath || !/\.pdf$/i.test(filePath)) throw new Error('原地覆寫只支援既有 PDF 路徑');
  if (!fs.existsSync(filePath)) throw new Error('原檔案不存在：' + filePath);
  const backup = makeBackup === false ? null : filePath + '.bak';
  if (backup) fs.copyFileSync(filePath, backup);
  const tmp = filePath + '.tmp-' + Date.now();
  try {
    fs.writeFileSync(tmp, Buffer.from(bytes));
    fs.renameSync(tmp, filePath);
  } catch (err) {
    try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch (e) { /* ignore */ }
    throw err;
  }
  return { path: filePath, backup };
});
ipcMain.handle('choose-folder', async (_e, title) => {
  const r = await dialog.showOpenDialog(win, { title: title || '選擇資料夾', properties: ['openDirectory', 'createDirectory'] });
  return r.canceled ? null : r.filePaths[0];
});
ipcMain.handle('save-to-folder', async (_e, folder, files) => {
  const saved = [];
  for (const f of files) {
    const safe = String(f.name).replace(/[\\/:*?"<>|]/g, '_');
    const p = path.join(folder, safe);
    fs.writeFileSync(p, Buffer.from(f.bytes));
    saved.push(p);
  }
  return saved;
});
ipcMain.handle('web-search', async (_e, opts) => {
  const { searchWeb } = require('./web-search.js');
  return searchWeb(opts && opts.query, opts || {});
});
ipcMain.handle('list-printers', async () => {
  const win = BrowserWindow.getAllWindows()[0];
  if (!win) return [];
  const printers = await win.webContents.getPrintersAsync();
  return printers.map(p => ({ name: p.name, displayName: p.displayName || p.name,
    isDefault: !!p.isDefault, status: p.status }));
});
/* 程式內列印（#58）：隱藏視窗載入列印 HTML，silent 指定印表機，不跳外部程式 */
ipcMain.handle('print-html', async (_e, opts) => {
  opts = opts || {};
  const w = new BrowserWindow({ show: false, webPreferences: { sandbox: true } });
  try {
    await w.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(opts.html || ''));
    await new Promise(r => setTimeout(r, 350));
    const result = await new Promise(resolve => {
      w.webContents.print({
        silent: true,
        deviceName: opts.printer || undefined,
        copies: Math.max(1, Math.min(99, opts.copies || 1)),
        duplexMode: opts.duplex === 'long' ? 'longEdge'
          : opts.duplex === 'short' ? 'shortEdge' : 'simplex',
        landscape: !!opts.landscape,
        pageSize: opts.pageSize || 'A4',
        printBackground: true,
        margins: { marginType: 'none' }
      }, (success, failureReason) => resolve({ success, failureReason }));
    });
    if (!result.success) throw new Error(result.failureReason || '列印失敗');
    return true;
  } finally { w.destroy(); }
});
ipcMain.handle('print-pdf', async (_e, bytes, opts) => {
  const tmp = path.join(os.tmpdir(), 'pdf-editor-tw-print-' + Date.now() + '.pdf');
  fs.writeFileSync(tmp, Buffer.from(bytes));
  const err = await shell.openPath(tmp);
  return err || tmp;
});
/* 寄送 Email：把目前文件寫成暫存附件檔，開啟系統預設郵件程式（mailto
   帶收件者/主旨/內文），並在檔案總管顯示附件檔供拖入郵件。
   限制：mailto 無法自動夾帶附件（需 MAPI/Outlook COM），故以顯示檔案替代。 */
ipcMain.handle('email-document', async (_e, opts) => {
  opts = opts || {};
  const safe = String(opts.name || '文件.pdf').replace(/[\\/:*?"<>|]/g, '_');
  const dir = path.join(os.tmpdir(), 'pdf-editor-tw-email');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, safe.endsWith('.pdf') ? safe : safe + '.pdf');
  fs.writeFileSync(file, Buffer.from(opts.bytes || []));
  if (opts.mailto && /^mailto:/i.test(String(opts.mailto))) await shell.openExternal(String(opts.mailto));
  shell.showItemInFolder(file);
  return file;
});
ipcMain.handle('read-font', async () =>
  new Uint8Array(fs.readFileSync(path.join(__dirname, '..', 'assets', 'NotoSansTC-Regular.otf'))));
ipcMain.handle('open-external', async (_e, url) => {
  // 只允許 http/https/mailto，避免惡意 PDF 連結喚起本機 protocol handler
  if (!/^(https?|mailto):/i.test(String(url || ''))) throw new Error('不允許開啟此連結類型');
  await shell.openExternal(String(url));
  return true;
});
ipcMain.handle('clipboard-write-text', async (_e, text) => { clipboard.writeText(String(text || '')); return true; });
ipcMain.handle('clipboard-write-image', async (_e, dataUrl) => {
  clipboard.writeImage(nativeImage.createFromDataURL(dataUrl));
  return true;
});
function storePath() { return path.join(app.getPath('userData'), 'pdf-editor-tw-store.json'); }
function readStore() {
  try { return JSON.parse(fs.readFileSync(storePath(), 'utf8')); } catch (e) { return {}; }
}
ipcMain.handle('store-get', async () => readStore());
ipcMain.handle('store-set', async (_e, data) => {
  const merged = Object.assign({}, readStore(), data);
  fs.writeFileSync(storePath(), JSON.stringify(merged, null, 2));
  return merged;
});
ipcMain.handle('url-to-pdf', async (_e, url) => {
  if (!/^https?:\/\//i.test(String(url || ''))) throw new Error('只支援 http/https 網址');
  const w = new BrowserWindow({ show: false, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } });
  try {
    await w.loadURL(url);
    await new Promise(r => setTimeout(r, 1200));
    return new Uint8Array(await w.webContents.printToPDF({ printBackground: true, pageSize: 'A4' }));
  } finally { w.destroy(); }
});
ipcMain.handle('html-to-pdf', async (_e, html) => {
  const w = new BrowserWindow({ show: false, webPreferences: { sandbox: true } });
  try {
    await w.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
    return new Uint8Array(await w.webContents.printToPDF({ printBackground: true, pageSize: 'A4' }));
  } finally { w.destroy(); }
});
let ocrWorker = null, ocrCancelled = false, ocrLang = '';
ipcMain.handle('ocr-start', async (_e, lang) => {
  ocrCancelled = false;
  const want = String(lang || 'chi_tra+eng');
  if (ocrWorker && ocrLang !== want) {
    try { await ocrWorker.terminate(); } catch (e) { /* ignore */ }
    ocrWorker = null;
  }
  ocrLang = want;
  if (!ocrWorker) {
    const ocr = require('./ocr.js');
    ocrWorker = await ocr.createOcrWorker(progress => {
      if (win && !win.isDestroyed()) win.webContents.send('ocr-progress', progress);
    }, app.getPath('userData'), ocrLang);
  }
  return true;
});
ipcMain.handle('ocr-recognize', async (_e, dataUrl) => {
  if (ocrCancelled) throw new Error('已取消');
  if (!ocrWorker) throw new Error('OCR 尚未啟動');
  return require('./ocr.js').recognize(ocrWorker, dataUrl);
});
ipcMain.handle('ocr-cancel', async () => {
  ocrCancelled = true;
  if (ocrWorker) { try { await ocrWorker.terminate(); } catch (e) { /* ignore */ } ocrWorker = null; }
  return true;
});
ipcMain.handle('encrypt-pdf', async (_e, bytes, opts) =>
  require('./protect.js').encryptPdf(new Uint8Array(bytes), opts));
ipcMain.handle('sign-pdf', async (_e, bytes, opts) =>
  require('./protect.js').signPdfBytes(new Uint8Array(bytes), opts));

/* ---------- v3 主程序功能 ---------- */
ipcMain.handle('pending-open', async () => {
  if (!pendingOpen) return null;
  const f = readFiles([pendingOpen.path])[0];
  return { name: f.name, path: f.path, bytes: f.bytes, page: pendingOpen.page };
});
/* v6 Rust 核心 sidecar：stdin/stdout JSON 一行一請求；任何失敗回 null，
   renderer 端 Engine 自動 fallback JS，不影響功能。 */
let rustProc = null, rustQueue = [], rustBuf = '';
function rustExePath() {
  const cands = app.isPackaged
    ? [path.join(process.resourcesPath, 'rust-core.exe')]
    : [path.join(__dirname, '..', 'rust-core', 'dist', 'pdf-editor-rust-core.exe'),
       path.join(__dirname, '..', 'rust-core', 'target', 'release', 'pdf-editor-rust-core')];
  return cands.find(c => fs.existsSync(c)) || null;
}
function rustRequest(req) {
  return new Promise(resolve => {
    const exe = rustExePath();
    if (!exe) return resolve(null);
    try {
      if (!rustProc) {
        rustProc = require('child_process').spawn(exe, [], { windowsHide: true });
        rustProc.stdout.on('data', d => {
          rustBuf += d.toString('utf8');
          let i;
          while ((i = rustBuf.indexOf('\n')) >= 0) {
            const line = rustBuf.slice(0, i); rustBuf = rustBuf.slice(i + 1);
            const entry = rustQueue.shift();
            if (entry) { try { entry.cb(JSON.parse(line)); } catch (e) { entry.cb(null); } }
          }
        });
        rustProc.on('error', () => { rustProc = null; rustQueue.splice(0).forEach(en => en.cb(null)); });
        rustProc.on('exit', () => { rustProc = null; rustQueue.splice(0).forEach(en => en.cb(null)); });
      }
      const entry = { cb: null, timer: null };
      entry.timer = setTimeout(() => {
        // 逾時要把回呼移出佇列，否則下一筆回應會被吃掉、之後整體錯位
        const i = rustQueue.indexOf(entry);
        if (i >= 0) rustQueue.splice(i, 1);
        resolve(null);
      }, 3000);
      entry.cb = v => { clearTimeout(entry.timer); resolve(v); };
      rustQueue.push(entry);
      rustProc.stdin.write(JSON.stringify(req) + '\n', err => {
        if (err) {
          const i = rustQueue.indexOf(entry);
          if (i >= 0) rustQueue.splice(i, 1);
          clearTimeout(entry.timer);
          resolve(null);
        }
      });
    } catch (e) { resolve(null); }
  });
}
ipcMain.handle('rust-engine', async (_e, req) => rustRequest(req || { op: 'ping' }));
/* v10 LLM（Electron fallback 版傳輸）：設定由 renderer 偏好設定傳入，
   金鑰只用於 Authorization 標頭，不寫 log、不回傳 renderer 以外之處。
   Tauri 版改走 Rust 後端 command（src-tauri），規格相同。 */
/* #28 進行中的 LLM 請求：id -> AbortController。renderer 按「停止生成」
   經 llm-chat-cancel 真正中止主程序的 fetch（連線關閉，後端停止生成），
   不再只是丟棄後續 delta。中止回 {aborted:true} 而非 throw，避免 IPC
   把錯誤碼洗掉；renderer 再轉成 chat-aborted 與一般失敗區分。 */
const llmChatControllers = new Map();
ipcMain.handle('llm-chat', async (e, req) => {
  const LlmCore = require('./llm-core.js');
  const LlmNode = require('./llm-node.js');
  const cfg = LlmCore.normalizeConfig((req && req.config) || {});
  const id = req && req.id;
  const controller = new AbortController();
  if (id) llmChatControllers.set(id, controller);
  try {
    const r = await LlmNode.chat(cfg, (req && req.messages) || [], {
      signal: controller.signal,
      onDelta: (delta) => {
        if (controller.signal.aborted) return;
        if (id && win && !win.isDestroyed())
          win.webContents.send('llm-delta', { id, delta });
      }
    });
    return { text: r.text, backend: 'js' };
  } catch (err) {
    if (LlmCore.isChatAbortedError(err))
      return { text: '', backend: 'js', aborted: true };
    throw err;
  } finally {
    if (id && llmChatControllers.get(id) === controller)
      llmChatControllers.delete(id);
  }
});
ipcMain.handle('llm-chat-cancel', async (_e, id) => {
  const controller = id && llmChatControllers.get(id);
  if (!controller) return false;
  controller.abort();
  return true;
});
ipcMain.handle('llm-test', async (_e, config) => {
  const LlmCore = require('./llm-core.js');
  const LlmNode = require('./llm-node.js');
  const cfg = LlmCore.normalizeConfig(config || {});
  return LlmNode.testConnection(cfg);
});
ipcMain.handle('app-version', async () => app.getVersion());
ipcMain.handle('read-icc', async () =>
  new Uint8Array(fs.readFileSync(path.join(__dirname, '..', 'assets', 'sRGB.icc'))));
ipcMain.handle('check-update', async (_e, url) => {
  // 僅在使用者按「檢查更新」時連網，讀取使用者自訂的 JSON 網址（限 http/https）
  if (!/^https?:\/\//i.test(String(url || ''))) throw new Error('更新網址只支援 http/https');
  const res = await fetch(url, { signal: AbortSignal.timeout(10000) });
  if (!res.ok) throw new Error('更新伺服器回應 ' + res.status);
  return res.json();
});
ipcMain.handle('clipboard-read', async () => {
  const img = clipboard.readImage();
  return {
    hasImage: !img.isEmpty(),
    imageDataUrl: img.isEmpty() ? null : img.toDataURL(),
    text: clipboard.readText() || ''
  };
});
async function htmlToPdfBytes(html) {
  const w = new BrowserWindow({ show: false, webPreferences: { sandbox: true } });
  try {
    await w.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
    await new Promise(r => setTimeout(r, 300));
    return new Uint8Array(await w.webContents.printToPDF({ printBackground: true, pageSize: 'A4' }));
  } finally { w.destroy(); }
}
ipcMain.handle('office-to-pdf', async (_e, name, bytes) => {
  const office = require('./office.js');
  const { html, title } = await office.officeFileToHtml(name, Buffer.from(bytes));
  return { bytes: await htmlToPdfBytes(html), title: title || name.replace(/\.[^.]+$/, '') };
});
ipcMain.handle('scanner-list', async () => require('./scanner.js').listScanners());
ipcMain.handle('scanner-scan', async (_e, opts) => {
  const r = await require('./scanner.js').scanPage(opts || {});
  return { name: path.basename(r.path), bytes: new Uint8Array(r.bytes) };
});
ipcMain.handle('verify-signatures', async (_e, bytes) =>
  require('./protect3.js').verifySignatures(new Uint8Array(bytes)));
ipcMain.handle('tsa-request', async (_e, url, hashHex) => {
  const r = await require('./protect3.js').requestTimestamp(url, hashHex);
  return { status: r.status, granted: r.granted, genTime: r.genTime,
    tokenBytes: r.tokenBytes ? new Uint8Array(r.tokenBytes) : null };
});
/* 開啟指定資料夾（llama.cpp 存放位置等）：只開資料夾本身，
   傳入檔案路徑時開其所在資料夾，絕不執行檔案。 */
ipcMain.handle('open-folder', async (_e, target) => {
  const t = String(target || '');
  if (!t || !fs.existsSync(t)) throw new Error('資料夾不存在：' + (t || '（未指定）'));
  const dir = fs.statSync(t).isDirectory() ? t : path.dirname(t);
  const err = await shell.openPath(dir);
  if (err) throw new Error('開啟資料夾失敗：' + err);
  return dir;
});
ipcMain.handle('open-app-folder', async () => {
  const dir = app.isPackaged ? path.dirname(app.getPath('exe')) : path.join(__dirname, '..');
  await shell.openPath(dir);
  return dir;
});

/* 監看資料夾：放入圖片/文字/Office 檔自動轉 PDF 到「已轉換」子資料夾 */
let watchState = null;
async function convertDroppedFile(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  const base = path.basename(filePath, ext);
  const outDir = path.join(path.dirname(filePath), '已轉換');
  fs.mkdirSync(outDir, { recursive: true });
  const outPath = path.join(outDir, base + '.pdf');
  const data = fs.readFileSync(filePath);
  if (['.png', '.jpg', '.jpeg'].includes(ext)) {
    const { PDFDocument } = require('@cantoo/pdf-lib');
    const doc = await PDFDocument.create();
    const img = ext === '.png' ? await doc.embedPng(data) : await doc.embedJpg(data);
    const w = 595, h = Math.min(1684, Math.round(595 * img.height / img.width));
    const page = doc.addPage([w, h]);
    page.drawImage(img, { x: 0, y: 0, width: w, height: h });
    fs.writeFileSync(outPath, await doc.save());
  } else if (['.docx', '.xlsx', '.csv', '.pptx', '.md', '.txt'].includes(ext)) {
    const office = require('./office.js');
    const { html } = await office.officeFileToHtml(path.basename(filePath), data);
    fs.writeFileSync(outPath, await htmlToPdfBytes(html));
  } else {
    return null;
  }
  return outPath;
}
ipcMain.handle('watch-folder-start', async (_e, folder) => {
  if (watchState) { watchState.watcher.close(); watchState = null; }
  const seen = new Set();
  const watcher = fs.watch(folder, async (_event, filename) => {
    if (!filename || seen.has(filename)) return;
    const fp = path.join(folder, filename);
    if (!fs.existsSync(fp) || fs.statSync(fp).isDirectory()) return;
    seen.add(filename);
    setTimeout(async () => {
      try {
        const out = await convertDroppedFile(fp);
        if (out && win && !win.isDestroyed()) {
          win.webContents.send('watch-converted', { input: fp, output: out });
        }
      } catch (err) {
        if (win && !win.isDestroyed()) {
          win.webContents.send('watch-converted', { input: fp, error: err.message });
        }
      } finally { seen.delete(filename); }
    }, 800);
  });
  watchState = { watcher, folder };
  return folder;
});
ipcMain.handle('watch-folder-stop', async () => {
  if (watchState) { watchState.watcher.close(); watchState = null; }
  return true;
});

/* ---------- v11 本機模型管理器（HuggingFace / llama-server / Ollama） ----------
   邏輯在 src/model-manager.js；Tauri 版走 Rust commands 同規格。
   HF token 由 renderer 偏好設定傳入，只放 Authorization 標頭，不寫 log。
   模型資料夾預設 app data/models，可由偏好設定 modelDir 改路徑。 */
/* v12 內建 llama-server 目錄：打包後在 resources/llama.cpp
   （electron-builder extraResources），開發期用 vendor/llama.cpp。 */
function bundledLlamaDir() {
  return app.isPackaged
    ? path.join(process.resourcesPath, 'llama.cpp')
    : path.join(__dirname, '..', 'vendor', 'llama.cpp');
}
function modelDirOf(opts) {
  const dir = (opts && opts.dir) || path.join(app.getPath('userData'), 'models');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}
function sendModelProgress(p) {
  if (win && !win.isDestroyed()) win.webContents.send('model-download-progress', p);
}
// IPC 層不接受 renderer 指定 apiBase，避免 HF token 被送往任意 host
ipcMain.handle('model-search', async (_e, opts) => {
  opts = Object.assign({}, opts); delete opts.apiBase;
  return require('./model-manager.js').hfSearch(opts);
});
ipcMain.handle('model-files', async (_e, opts) => {
  opts = Object.assign({}, opts); delete opts.apiBase;
  return require('./model-manager.js').hfFiles(opts);
});
ipcMain.handle('model-download', async (_e, opts) => {
  opts = opts || {};
  const MM = require('./model-manager.js');
  return MM.downloadModel({
    id: opts.id, repoId: opts.repoId, fileName: opts.fileName, destDir: opts.destDir || '',
    dir: modelDirOf(opts), token: opts.token || '',
    onProgress: p => sendModelProgress(Object.assign({ kind: 'download' }, p))
  });
});
ipcMain.handle('model-cancel', async (_e, id) =>
  require('./model-manager.js').cancelDownload(id));
ipcMain.handle('model-list', async (_e, opts) => {
  const MM = require('./model-manager.js');
  const dir = modelDirOf(opts || {});
  return { dir, models: MM.listLocalModels(dir), recommended: MM.RECOMMENDED };
});
ipcMain.handle('model-runtime-install', async (_e, opts) => {
  opts = opts || {};
  const MM = require('./model-manager.js');
  return MM.installLlamaRuntime({
    id: opts.id, variant: opts.variant === 'vulkan' ? 'vulkan' : 'cpu',
    dir: modelDirOf(opts), bundledDir: bundledLlamaDir(),
    onProgress: p => sendModelProgress(p)
  });
});
ipcMain.handle('model-start', async (_e, opts) => {
  opts = opts || {};
  const MM = require('./model-manager.js');
  return MM.defaultInference.start(Object.assign({}, opts, {
    dir: modelDirOf(opts), bundledDir: bundledLlamaDir(),
    onProgress: p => sendModelProgress(Object.assign({ kind: 'ollama-pull' }, p))
  }));
});
ipcMain.handle('model-stop', async () =>
  require('./model-manager.js').defaultInference.stop());
ipcMain.handle('model-delete', async (_e, opts) => {
  const fs = require('fs'); const path = require('path');
  const dir = path.resolve(modelDirOf(opts || {}));
  const target = path.resolve(String((opts || {}).path || ''));
  if (!target.startsWith(dir + path.sep)) throw new Error('拒絕刪除模型資料夾外的檔案');
  await require('./model-manager.js').defaultInference.stop().catch(() => {});
  const deleted = [];
  for (const n of fs.readdirSync(path.dirname(target))) {
    const p = path.join(path.dirname(target), n);
    if (p === target || /(mmproj|dflash|^mtp[-_])/i.test(n) || n.endsWith('.part') || n === '.model.json') {
      fs.rmSync(p, { force: true }); deleted.push(p);
    }
  }
  return { deleted };
});
ipcMain.handle('model-status', async (_e, opts) => {
  const MM = require('./model-manager.js');
  const status = await MM.defaultInference.fullStatus(Object.assign({}, opts || {},
    { dir: modelDirOf(opts || {}), bundledDir: bundledLlamaDir() }));
  return Object.assign(status, { dir: modelDirOf(opts || {}) });
});
