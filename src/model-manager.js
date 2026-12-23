/* 繁中 PDF 編輯器 v11：本機模型管理器（Electron 主程序 / Node 測試共用）。
   功能：
     - HuggingFace 公開 API 搜尋 GGUF 模型、列 repo 內 GGUF 檔案與大小
     - 下載（進度/速度/取消/Range 斷點續傳 .part 檔）、gated 模型帶 HF token
     - 偵測並啟動 llama-server（llama.cpp，OpenAI 相容 /v1，預設 port 8080）
       或偵測本機 Ollama（預設 localhost:11434）pull/run 模型
     - 啟動後回傳要寫入偏好設定的 llm* 欄位，總結/翻譯直接可用
   Tauri 版由 Rust 後端（src-tauri/core-lib/src/models.rs）同規格實作，
   前端經 bridge.js 對映，介面相同。
   HF token 只存本機偏好設定、只放 Authorization 標頭，不寫 log、
   不出現在錯誤訊息（redactToken 保底遮罩）。
   純函式（解析/格式化/路徑檢查）與可注入 fetchImpl/spawnImpl 的傳輸層
   分開，方便 test/v11-model-test.js 以 mock HTTP server 驗證。 */
'use strict';
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const crypto = require('crypto');
const zlib = require('zlib');
const net = require('net');

const HF_DEFAULT_BASE = 'https://huggingface.co';
const LLAMA_DEFAULT_PORT = 8080;
const OLLAMA_DEFAULT_URL = 'http://localhost:11434';

/* v12：llama-server 內建打包。官方 llama.cpp Windows CPU x64 固定版本
   二進位隨程式散布（vendor/llama.cpp/，Electron extraResources /
   Tauri bundle.resources 打包到 llama.cpp/），使用者下載 GGUF 後
   一鍵啟動，不需安裝 Ollama/llama.cpp。取得/驗證腳本
   scripts/fetch-llama-server.js（下載官方 zip、驗 SHA-256、只留
   llama-server.exe + import 相依 DLL + ggml-cpu-* CPU backend +
   授權檔，共 23 檔 51,704,093 bytes，zip 內約 19.9 MB；
   NOTICE-llama.cpp.txt 含 MIT 全文，LICENSE-LLVM-OpenMP 隨附）。
   v11.1 的一鍵下載保留為內建檔缺失時的備援（解到
   <模型資料夾>/runtime/llama.cpp-<版本>/）。
   版本/URL/雜湊於 2026-12-23 實際下載核實：大小與 SHA-256 相符，
   逐檔 PE x86-64 檢查通過（真實 Windows 執行仍待實機驗證）。
   偵測順序：使用者指定 > 內建 > 一鍵下載 runtime > PATH。 */
const LLAMA_RUNTIME = {
  version: 'b13642',
  assetName: 'llama-b13642-bin-win-cpu-x64.zip',
  url: 'https://github.com/ggml-org/llama.cpp/releases/download/b13642/llama-b13642-bin-win-cpu-x64.zip',
  sha256: 'fc193cab4a3bc2b927936e15d541736d66e7b29946ce5e64304bf9ea42aaafb6',
  sizeBytes: 27765248,
  license: 'MIT',
  source: 'https://github.com/ggml-org/llama.cpp'
};
function llamaRuntimeDir(modelDir) {
  return path.join(String(modelDir || ''), 'runtime', 'llama.cpp-' + LLAMA_RUNTIME.version);
}
function llamaRuntimeServerPath(modelDir) {
  return path.join(llamaRuntimeDir(modelDir), 'llama-server.exe');
}
/* 內建 llama-server 目錄候選（依序）：呼叫端傳入 bundledDir
   （Electron main 依 app.isPackaged 算 resourcesPath/llama.cpp 或
   開發期 vendor/llama.cpp；Tauri Rust 後端傳 resource_dir/llama.cpp）、
   環境變數 PDF_EDITOR_LLAMA_DIR、開發期相對本檔的 vendor/llama.cpp、
   打包後 process.resourcesPath/llama.cpp（Electron 主程序才有）。 */
function bundledLlamaDirs(opts) {
  opts = opts || {};
  const dirs = [];
  const env = opts.env || process.env;
  if (env && env.PDF_EDITOR_LLAMA_DIR) dirs.push(String(env.PDF_EDITOR_LLAMA_DIR));
  if ('bundledDir' in opts) {
    /* 呼叫端明確指定（含空字串=停用內建，測試隔離用）就只用它 */
    if (opts.bundledDir) dirs.push(String(opts.bundledDir));
    return dirs;
  }
  dirs.push(path.join(__dirname, '..', 'vendor', 'llama.cpp'));
  if (process.resourcesPath)
    dirs.push(path.join(process.resourcesPath, 'llama.cpp'));
  return dirs;
}
function bundledLlamaServerPath(opts) {
  const exists = (opts && opts.existsSync) || fs.existsSync;
  for (const d of bundledLlamaDirs(opts)) {
    const p = path.join(d, 'llama-server.exe');
    if (exists(p)) return p;
  }
  return '';
}
function llamaRuntimeInfo(modelDir, opts) {
  const dir = modelDir ? llamaRuntimeDir(modelDir) : '';
  const serverPath = modelDir ? llamaRuntimeServerPath(modelDir) : '';
  const downloaded = !!(serverPath && fs.existsSync(serverPath));
  const bundledPath = bundledLlamaServerPath(opts);
  return Object.assign({}, LLAMA_RUNTIME, {
    runtimeDir: dir,
    /* path/installed 供既有 UI 顯示：內建優先，其次一鍵下載 */
    path: bundledPath || serverPath,
    installed: !!(bundledPath || downloaded),
    bundled: !!bundledPath,
    bundledPath,
    downloadedPath: downloaded ? serverPath : ''
  });
}

/* 推薦清單（repo id / 檔名寫死；大小為約略值，實際以下載前
   即時抓取的檔案大小與授權為準）。ramGb = 建議系統記憶體。 */
const RECOMMENDED = [
  {
    repoId: 'Qwen/Qwen2.5-1.5B-Instruct-GGUF',
    fileName: 'qwen2.5-1.5b-instruct-q4_k_m.gguf',
    label: 'Qwen2.5 1.5B Instruct（Q4_K_M）',
    sizeBytesApprox: 1.0e9, ramGb: 4, license: 'apache-2.0',
    ollamaModel: 'qwen2.5:1.5b',
    note: '最輕量，舊電腦也能跑；總結品質普通，適合先試流程。'
  },
  {
    repoId: 'Qwen/Qwen2.5-3B-Instruct-GGUF',
    fileName: 'qwen2.5-3b-instruct-q4_k_m.gguf',
    label: 'Qwen2.5 3B Instruct（Q4_K_M）',
    sizeBytesApprox: 2.0e9, ramGb: 8, license: 'qwen-research',
    ollamaModel: 'qwen2.5:3b',
    note: '速度與品質平衡，繁中表現不錯；授權為 Qwen Research（非商用條款，下載前請確認）。'
  },
  {
    repoId: 'bartowski/Qwen2.5-7B-Instruct-GGUF',
    fileName: 'Qwen2.5-7B-Instruct-Q4_K_M.gguf',
    label: 'Qwen2.5 7B Instruct（Q4_K_M）',
    sizeBytesApprox: 4.7e9, ramGb: 16, license: 'apache-2.0',
    ollamaModel: 'qwen2.5:7b',
    note: '推薦主力：繁中總結/翻譯品質明顯較好；8GB 記憶體可跑但較慢。'
  },
  {
    repoId: 'bartowski/Phi-3.5-mini-instruct-GGUF',
    fileName: 'Phi-3.5-mini-instruct-Q4_K_M.gguf',
    label: 'Phi-3.5 mini Instruct（Q4_K_M）',
    sizeBytesApprox: 2.4e9, ramGb: 8, license: 'mit',
    ollamaModel: 'phi3.5',
    note: 'MIT 授權、英文推理強；繁中略遜 Qwen 系列。'
  }
];

/* ---------- 純函式 ---------- */

function formatBytes(n) {
  if (n === null || n === undefined || !isFinite(n) || n < 0) return '未知大小';
  if (n < 1024) return n + ' B';
  const units = ['KB', 'MB', 'GB', 'TB'];
  let v = n / 1024, i = 0;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return (v >= 100 ? v.toFixed(0) : v.toFixed(1)) + ' ' + units[i];
}

function quantOf(fileName) {
  const m = String(fileName || '').match(
    /(IQ\d_[A-Z]+|Q\d(?:_[A-Z0-9]+)+|Q\d|F16|F32|BF16)/i);
  return m ? m[1].toUpperCase() : '';
}

function licenseOf(model) {
  if (!model || typeof model !== 'object') return '';
  const cd = model.cardData;
  if (cd && cd.license) return Array.isArray(cd.license) ? cd.license.join(', ') : String(cd.license);
  if (Array.isArray(model.tags)) {
    const t = model.tags.find(x => typeof x === 'string' && x.startsWith('license:'));
    if (t) return t.slice('license:'.length);
  }
  return '';
}

/* 搜尋結果正規化：[{id, downloads, likes, license, gated, pipelineTag, lastModified}] */
function parseSearchResults(json) {
  if (!Array.isArray(json)) return [];
  return json.filter(m => m && m.id).map(m => ({
    id: String(m.id),
    downloads: Number(m.downloads) || 0,
    likes: Number(m.likes) || 0,
    license: licenseOf(m),
    gated: m.gated || false,
    pipelineTag: m.pipeline_tag || '',
    lastModified: m.lastModified || ''
  }));
}

/* repo 詳細資料正規化：只留 GGUF 檔，依大小由小到大。 */
function parseModelFiles(json) {
  const siblings = (json && Array.isArray(json.siblings)) ? json.siblings : [];
  const files = siblings
    .filter(s => s && typeof s.rfilename === 'string' && /\.gguf$/i.test(s.rfilename))
    .map(s => ({
      name: s.rfilename,
      size: (typeof s.size === 'number') ? s.size : null,
      quant: quantOf(s.rfilename)
    }))
    .sort((a, b) => (a.size || 0) - (b.size || 0));
  return {
    id: json && json.id ? String(json.id) : '',
    license: licenseOf(json),
    gated: (json && json.gated) || false,
    downloads: Number(json && json.downloads) || 0,
    likes: Number(json && json.likes) || 0,
    files
  };
}

const SORTS = ['downloads', 'likes', 'lastModified'];
function buildSearchUrl(apiBase, opts) {
  opts = opts || {};
  const base = String(apiBase || HF_DEFAULT_BASE).replace(/\/+$/, '');
  const sort = SORTS.includes(opts.sort) ? opts.sort : 'downloads';
  const limit = Math.max(1, Math.min(100, parseInt(opts.limit, 10) || 20));
  const q = new URLSearchParams({
    search: String(opts.search || ''),
    filter: 'gguf',
    sort,
    direction: '-1',
    limit: String(limit),
    full: 'true' /* 需要 cardData.license */
  });
  return base + '/api/models?' + q.toString();
}

function buildFilesUrl(apiBase, repoId) {
  const base = String(apiBase || HF_DEFAULT_BASE).replace(/\/+$/, '');
  return base + '/api/models/' + encodeRepoId(repoId) + '?blobs=true';
}

function buildResolveUrl(apiBase, repoId, fileName) {
  const base = String(apiBase || HF_DEFAULT_BASE).replace(/\/+$/, '');
  return base + '/' + encodeRepoId(repoId) + '/resolve/main/' +
    String(fileName).split('/').map(encodeURIComponent).join('/');
}

function encodeRepoId(repoId) {
  return String(repoId).split('/').map(encodeURIComponent).join('/');
}

/* repo id / 檔名安全檢查（擋路徑穿越；檔名允許子資料夾）。 */
function validRepoId(repoId) {
  return /^[A-Za-z0-9][A-Za-z0-9._-]*\/[A-Za-z0-9][A-Za-z0-9._-]*$/.test(String(repoId || ''));
}
function validFileName(fileName) {
  const s = String(fileName || '');
  if (!s || s.includes('\\') || s.startsWith('/') || /^[A-Za-z]:/.test(s)) return false;
  return s.split('/').every(seg => seg && seg !== '.' && seg !== '..') &&
    /\.gguf$/i.test(s);
}

/* 本機存放路徑：<模型資料夾>/<owner>__<repo>/<檔名>，避免不同 repo 同名相撞。
   v12.1：Tauri 舊版誤用單底線資料夾（owner_repo），清單還原 repo 失敗、
   續傳按鈕無作用。統一雙底線；舊單底線資料夾已有 .part/完成檔時沿用該路徑續傳。 */
function repoFolderName(repoId) {
  return String(repoId).replace(/[\\/:*?"<>|]/g, '__');
}
function legacyRepoFolderName(repoId) {
  return String(repoId).replace(/[\\/:*?"<>|]/g, '_');
}
function decodeRepoFolder(folder) {
  const f = String(folder || '');
  let repoId = '';
  if (f.includes('__')) repoId = f.replace('__', '/');
  else if (f.includes('_')) repoId = f.replace('_', '/'); // 舊單底線格式
  return validRepoId(repoId) ? repoId : '';
}
function localModelPath(dir, repoId, fileName) {
  const base = path.basename(String(fileName));
  const dest = path.join(dir, repoFolderName(repoId), base);
  const legacy = path.join(dir, legacyRepoFolderName(repoId), base);
  if (legacy !== dest && !fs.existsSync(dest) && !fs.existsSync(dest + '.part') &&
      (fs.existsSync(legacy) || fs.existsSync(legacy + '.part')))
    return legacy;
  return dest;
}
function writeModelSidecar(dest, repoId, fileName) {
  try {
    fs.writeFileSync(path.join(path.dirname(dest), '.model.json'),
      JSON.stringify({ repoId, fileName }));
  } catch (e) { /* sidecar 失敗不擋下載，清單可用資料夾名還原 */ }
}
function readModelSidecar(folder) {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(folder, '.model.json'), 'utf8'));
    return validRepoId(j.repoId) ? j.repoId : '';
  } catch (e) { return ''; }
}

function redactToken(text, token) {
  let s = String(text == null ? '' : text);
  if (token && token.length >= 4) s = s.split(token).join('***');
  return s.replace(/(Bearer\s+)[A-Za-z0-9._\-]{8,}/g, '$1***')
          .replace(/\bhf_[A-Za-z0-9]{8,}\b/g, '***');
}

function authHeaders(token, extra) {
  const h = Object.assign({}, extra || {});
  if (token) h.Authorization = 'Bearer ' + token;
  return h;
}

function httpError(status, what, token, bodyText) {
  let msg;
  if (status === 401 || status === 403) {
    msg = what + '失敗（HTTP ' + status + '）：此模型可能為 gated（需先在 HuggingFace ' +
      '模型頁同意授權條款），或 HF token 無效/權限不足。請在模型管理面板填入 HF token ' +
      '（HuggingFace 網站 Settings → Access Tokens 建立，只存本機），並確認已同意該模型授權。';
  } else if (status === 404) {
    msg = what + '失敗（HTTP 404）：找不到該模型或檔案，請確認 repo id / 檔名正確。';
  } else if (status === 429) {
    msg = what + '失敗（HTTP 429）：請求太頻繁，請稍後再試（填 HF token 可提高額度）。';
  } else {
    msg = what + '失敗（HTTP ' + status + '）' +
      (bodyText ? '：' + String(bodyText).slice(0, 300) : '');
  }
  const err = new Error(redactToken(msg, token));
  err.status = status;
  return err;
}

/* ---------- HuggingFace API ---------- */

async function hfGetJson(url, opts) {
  opts = opts || {};
  const fetchImpl = opts.fetchImpl || globalThis.fetch;
  if (!fetchImpl) throw new Error('此環境沒有 fetch，無法連線 HuggingFace。');
  let res;
  try {
    res = await fetchImpl(url, {
      headers: authHeaders(opts.token, { Accept: 'application/json' }),
      signal: AbortSignal.timeout(opts.timeoutMs || 30000)
    });
  } catch (e) {
    throw new Error(redactToken(
      '連不上 HuggingFace（' + url.split('?')[0] + '）：請確認網路連線。原始錯誤：' +
      (e && e.message ? e.message : e), opts.token));
  }
  if (!res.ok) {
    let body = '';
    try { body = await res.text(); } catch (e) { /* ignore */ }
    throw httpError(res.status, 'HuggingFace 查詢', opts.token, body);
  }
  return res.json();
}

async function hfSearch(opts) {
  opts = opts || {};
  const json = await hfGetJson(buildSearchUrl(opts.apiBase, opts), opts);
  return parseSearchResults(json);
}

async function hfFiles(opts) {
  opts = opts || {};
  if (!validRepoId(opts.repoId))
    throw new Error('repo id 格式不對（應為 owner/name）：' + opts.repoId);
  const json = await hfGetJson(buildFilesUrl(opts.apiBase, opts.repoId), opts);
  return parseModelFiles(json);
}

/* ---------- 下載（進度/速度/取消/Range 續傳） ---------- */

const activeDownloads = new Map(); /* id -> {controller, repoId, fileName, received, total} */
let downloadSeq = 0;

function cancelDownload(id) {
  const d = activeDownloads.get(id);
  if (!d) return false;
  d.controller.abort();
  return true;
}
function listActiveDownloads() {
  return Array.from(activeDownloads.entries()).map(([id, d]) => ({
    id, repoId: d.repoId, fileName: d.fileName,
    received: d.received, total: d.total
  }));
}

/* downloadModel({repoId, fileName, dir, token, apiBase, fetchImpl,
     onProgress, id}) -> {path, size, resumedFrom, alreadyComplete?}
   onProgress({id, received, total, percent, speedBps, resumedFrom})
   取消：cancelDownload(id)，promise 以 err.code='cancelled' reject，
   .part 檔保留，下次同檔下載自動 Range 續傳。 */
async function downloadModel(opts) {
  opts = opts || {};
  const { repoId, fileName, dir } = opts;
  if (!validRepoId(repoId)) throw new Error('repo id 格式不對（應為 owner/name）：' + repoId);
  if (!validFileName(fileName)) throw new Error('檔案名稱不合法（需為 .gguf 相對路徑）：' + fileName);
  if (!dir) throw new Error('尚未指定模型資料夾。');
  const fetchImpl = opts.fetchImpl || globalThis.fetch;
  if (!fetchImpl) throw new Error('此環境沒有 fetch，無法下載模型。');
  const id = opts.id || ('dl-' + (++downloadSeq));
  const dest = localModelPath(dir, repoId, fileName);
  const part = dest + '.part';
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  writeModelSidecar(dest, repoId, fileName);

  let resumedFrom = 0;
  try { resumedFrom = fs.statSync(part).size; } catch (e) { resumedFrom = 0; }
  if (!resumedFrom && fs.existsSync(dest)) {
    return { id, path: dest, size: fs.statSync(dest).size, resumedFrom: 0, alreadyComplete: true };
  }

  const controller = new AbortController();
  const state = { controller, repoId, fileName, received: resumedFrom, total: null };
  activeDownloads.set(id, state);
  const startedAt = Date.now();
  let lastProgressAt = 0, lastSampleAt = startedAt, lastSampleBytes = resumedFrom, speedBps = 0;
  const emitProgress = (force) => {
    if (!opts.onProgress) return;
    const now = Date.now();
    if (!force && now - lastProgressAt < 100) return;
    lastProgressAt = now;
    if (now - lastSampleAt >= 500) {
      speedBps = Math.round((state.received - lastSampleBytes) * 1000 / (now - lastSampleAt));
      lastSampleAt = now; lastSampleBytes = state.received;
    }
    opts.onProgress({
      id, repoId, fileName,
      received: state.received,
      total: state.total,
      percent: state.total ? Math.min(100, state.received * 100 / state.total) : null,
      speedBps, resumedFrom
    });
  };

  try {
    const headers = authHeaders(opts.token);
    if (resumedFrom > 0) headers.Range = 'bytes=' + resumedFrom + '-';
    let res;
    try {
      res = await fetchImpl(buildResolveUrl(opts.apiBase, repoId, fileName),
        { headers, signal: controller.signal, redirect: 'follow' });
    } catch (e) {
      if (controller.signal.aborted) throw cancelledError(id);
      throw new Error(redactToken('下載連線失敗：' + (e && e.message ? e.message : e), opts.token));
    }

    if (res.status === 416 && resumedFrom > 0) {
      /* Range 超出檔案大小：.part 已是完整檔案，直接轉正。 */
      fs.renameSync(part, dest);
      state.received = resumedFrom; state.total = resumedFrom;
      emitProgress(true);
      return { id, path: dest, size: resumedFrom, resumedFrom, alreadyComplete: true };
    }
    if (!res.ok) {
      let body = '';
      try { body = await res.text(); } catch (e) { /* ignore */ }
      throw httpError(res.status, '模型下載', opts.token, body);
    }

    const append = res.status === 206 && resumedFrom > 0;
    if (!append) { resumedFrom = 0; state.received = 0; }
    const contentRange = res.headers && res.headers.get && res.headers.get('content-range');
    const rangeTotal = contentRange && /\/(\d+)\s*$/.exec(contentRange);
    const contentLength = res.headers && res.headers.get &&
      parseInt(res.headers.get('content-length'), 10);
    state.total = rangeTotal ? parseInt(rangeTotal[1], 10)
      : (contentLength > 0 ? contentLength + (append ? resumedFrom : 0) : null);

    const out = fs.createWriteStream(part, { flags: append ? 'a' : 'w' });
    try {
      for await (const chunk of res.body) {
        if (controller.signal.aborted) throw cancelledError(id);
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        state.received += buf.length;
        if (!out.write(buf)) await new Promise(r => out.once('drain', r));
        emitProgress(false);
      }
    } catch (e) {
      out.destroy();
      if (controller.signal.aborted || (e && e.code === 'cancelled'))
        throw cancelledError(id);
      throw new Error(redactToken('下載中斷（已保留 .part 檔，可續傳）：' +
        (e && e.message ? e.message : e), opts.token));
    }
    await new Promise((resolve, reject) => {
      out.end(err => err ? reject(err) : resolve());
    });

    const finalSize = fs.statSync(part).size;
    if (state.total && finalSize !== state.total) {
      throw new Error('下載大小不符（收到 ' + formatBytes(finalSize) + '，應為 ' +
        formatBytes(state.total) + '），已保留 .part 檔，請再按一次下載續傳。');
    }
    fs.renameSync(part, dest);
    state.received = finalSize;
    emitProgress(true);
    return { id, path: dest, size: finalSize, resumedFrom };
  } finally {
    activeDownloads.delete(id);
  }
}

function buildLlamaArgs(modelPath, port) {
  /* 不接受 renderer 傳入的 extraArgs，避免任意命令列參數注入 */
  return ['--model', String(modelPath), '--host', '127.0.0.1',
    '--port', String(parseInt(port, 10) || LLAMA_DEFAULT_PORT)];
}
function cancelledError(id) {
  const err = new Error('下載已取消（.part 檔保留，下次下載會自動續傳）。');
  err.code = 'cancelled';
  err.downloadId = id;
  return err;
}

/* 已下載模型列表：掃模型資料夾一層（repo 子資料夾）+ 頂層 .gguf，
   .gguf.part 標記為未完成。 */
function listLocalModels(dir) {
  const out = [];
  if (!dir || !fs.existsSync(dir)) return out;
  const scan = (folder, repoFolder) => {
    const repoId = repoFolder ? (readModelSidecar(folder) || decodeRepoFolder(repoFolder)) : '';
    let entries;
    try { entries = fs.readdirSync(folder, { withFileTypes: true }); }
    catch (e) { return; }
    for (const e of entries) {
      const p = path.join(folder, e.name);
      if (e.isDirectory() && !repoFolder) { scan(p, e.name); continue; }
      if (!e.isFile()) continue;
      if (/\.gguf$/i.test(e.name)) {
        out.push({ name: e.name, path: p, repoFolder: repoFolder || '',
          size: fs.statSync(p).size, partial: false, partSize: 0, repoId });
      } else if (/\.gguf\.part$/i.test(e.name)) {
        out.push({ name: e.name.replace(/\.part$/i, ''), path: p.replace(/\.part$/i, ''),
          repoFolder: repoFolder || '', size: 0, partial: true,
          partSize: fs.statSync(p).size, repoId });
      }
    }
  };
  scan(dir, '');
  /* 同檔已有完整版時不重複列 .part */
  const complete = new Set(out.filter(m => !m.partial).map(m => m.path));
  return out.filter(m => !m.partial || !complete.has(m.path))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/* ---------- llama-server 偵測 ---------- */

function detectLlamaServer(opts) {
  opts = opts || {};
  const exists = opts.existsSync || fs.existsSync;
  if (opts.explicitPath) {
    // 只接受 llama-server 執行檔，避免匯入設定/惡意 IPC 啟動任意程式
    if (!/^llama-server(\.exe)?$/i.test(path.basename(String(opts.explicitPath))))
      return { found: false, path: opts.explicitPath, source: '使用者指定（檔名不是 llama-server）' };
    return exists(opts.explicitPath)
      ? { found: true, path: opts.explicitPath, source: '使用者指定' }
      : { found: false, path: opts.explicitPath, source: '使用者指定（檔案不存在）' };
  }
  const names = (opts.platform || process.platform) === 'win32'
    ? ['llama-server.exe', 'llama-server'] : ['llama-server'];
  /* v12：內建二進位優先（零安裝、版本固定、已驗雜湊） */
  const bundledPath = bundledLlamaServerPath(opts);
  if (bundledPath) {
    return { found: true, path: bundledPath, bundled: true,
      source: '本程式內建（llama.cpp ' + LLAMA_RUNTIME.version + '）' };
  }
  /* v11.1：一鍵下載的 runtime 優先於 PATH（版本固定、已驗雜湊） */
  if (opts.dir && exists(llamaRuntimeServerPath(opts.dir))) {
    return { found: true, path: llamaRuntimeServerPath(opts.dir),
      source: '本程式一鍵下載（llama.cpp ' + LLAMA_RUNTIME.version + '）' };
  }
  const dirs = [];
  if (opts.runtimeDir) dirs.push(opts.runtimeDir);
  if (Array.isArray(opts.extraDirs)) dirs.push(...opts.extraDirs);
  const pathEnv = (opts.env || process.env).PATH || '';
  dirs.push(...pathEnv.split(path.delimiter).filter(Boolean));
  for (const d of dirs) {
    for (const n of names) {
      const p = path.join(d, n);
      if (exists(p)) return { found: true, path: p,
        source: (opts.dir && d === llamaRuntimeDir(opts.dir))
          ? '本程式一鍵下載（llama.cpp ' + LLAMA_RUNTIME.version + '）' : 'PATH' };
    }
  }
  return { found: false, path: '', source: '' };
}


/* ---------- v11.1 llama-server 一鍵下載/解壓 ---------- */

/* 只解出需要的檔案：llama-server.exe、全部相依 DLL、授權檔。
   其餘工具 exe（llama-cli/bench/quantize 等）不解，避免多佔空間。 */
function isRuntimeEntry(name) {
  const base = String(name || '').split('/').pop();
  if (!base || base !== String(name || '').replace(/\/$/, '')) return false;
  return base === 'llama-server.exe' || /\.dll$/i.test(base) ||
    /^LICENSE/i.test(base);
}

/* 最小 ZIP 解壓（中央目錄解析 + zlib inflate；stored/deflate）。
   不引入新相依；路徑穿越與非白名單檔案一律跳過/報錯。 */
function extractRuntimeZip(zipPath, destDir) {
  const buf = fs.readFileSync(zipPath);
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65536); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('下載檔不是有效的 ZIP（找不到中央目錄），請重新下載。');
  const count = buf.readUInt16LE(eocd + 10);
  let off = buf.readUInt32LE(eocd + 16);
  const extracted = [];
  fs.mkdirSync(destDir, { recursive: true });
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(off) !== 0x02014b50)
      throw new Error('ZIP 中央目錄損壞，請重新下載 llama-server。');
    const method = buf.readUInt16LE(off + 10);
    const compSize = buf.readUInt32LE(off + 20);
    const nameLen = buf.readUInt16LE(off + 28);
    const extraLen = buf.readUInt16LE(off + 30);
    const commentLen = buf.readUInt16LE(off + 32);
    const localOff = buf.readUInt32LE(off + 42);
    const name = buf.toString('utf8', off + 46, off + 46 + nameLen);
    off += 46 + nameLen + extraLen + commentLen;
    if (!isRuntimeEntry(name)) continue;
    if (buf.readUInt32LE(localOff) !== 0x04034b50)
      throw new Error('ZIP 本機檔頭損壞（' + name + '），請重新下載 llama-server。');
    const lNameLen = buf.readUInt16LE(localOff + 26);
    const lExtraLen = buf.readUInt16LE(localOff + 28);
    const dataStart = localOff + 30 + lNameLen + lExtraLen;
    const comp = buf.subarray(dataStart, dataStart + compSize);
    let data;
    if (method === 0) data = Buffer.from(comp);
    else if (method === 8) data = zlib.inflateRawSync(comp);
    else throw new Error('ZIP 使用不支援的壓縮方式（' + method + '，' + name + '）。');
    const dest = path.join(destDir, path.basename(name));
    fs.writeFileSync(dest, data);
    extracted.push(path.basename(name));
  }
  if (!extracted.includes('llama-server.exe'))
    throw new Error('官方 ZIP 內找不到 llama-server.exe，已停止安裝，請回報此問題。');
  return extracted.sort();
}

function runtimeNoticeText() {
  return [
    'llama-server 來源與授權',
    '======================',
    '來源：llama.cpp 官方 GitHub Releases（' + LLAMA_RUNTIME.source + '）',
    '版本：' + LLAMA_RUNTIME.version + '（Windows CPU x64）',
    '下載檔：' + LLAMA_RUNTIME.assetName,
    '下載 URL：' + LLAMA_RUNTIME.url,
    'SHA-256：' + LLAMA_RUNTIME.sha256,
    '授權：MIT License（Copyright (c) 2023-2026 The ggml authors）',
    '本目錄只保留 llama-server.exe 與相依 DLL；官方包內的',
    'LICENSE-LLVM-OpenMP 一併保留。MIT 全文見：',
    LLAMA_RUNTIME.source + '/blob/' + LLAMA_RUNTIME.version + '/LICENSE',
    ''
  ].join('\n');
}

/* installLlamaRuntime({dir, id, fetchImpl, onProgress, url, sha256, sizeBytes})
   url/sha256 覆寫僅供測試 mock；正式路徑固定用 LLAMA_RUNTIME。
   onProgress({kind:'llama-runtime', id, received, total, percent, speedBps})
   取消：cancelDownload(id)。回傳 {path, runtimeDir, version, extracted, alreadyInstalled?} */
async function installLlamaRuntime(opts) {
  opts = opts || {};
  /* v12：已內建就不用下載（UI 的一鍵下載按鈕直接回成功） */
  const bundledPath = bundledLlamaServerPath(opts);
  if (bundledPath) {
    return { path: bundledPath, runtimeDir: path.dirname(bundledPath),
      version: LLAMA_RUNTIME.version, extracted: [],
      alreadyInstalled: true, bundled: true };
  }
  if (!opts.dir) throw new Error('尚未指定模型資料夾，無法安裝 llama-server。');
  const runtimeDir = llamaRuntimeDir(opts.dir);
  const serverPath = llamaRuntimeServerPath(opts.dir);
  if (fs.existsSync(serverPath)) {
    return { path: serverPath, runtimeDir, version: LLAMA_RUNTIME.version,
      extracted: [], alreadyInstalled: true };
  }
  const fetchImpl = opts.fetchImpl || globalThis.fetch;
  if (!fetchImpl) throw new Error('此環境沒有 fetch，無法下載 llama-server。');
  const url = opts.url || LLAMA_RUNTIME.url;
  const expectedSha = String(opts.sha256 || LLAMA_RUNTIME.sha256).toLowerCase();
  const id = opts.id || ('runtime-' + (++downloadSeq));
  const zipPart = path.join(opts.dir, 'runtime', LLAMA_RUNTIME.assetName + '.part');
  fs.mkdirSync(path.dirname(zipPart), { recursive: true });
  const controller = new AbortController();
  const state = { controller, repoId: 'llama.cpp', fileName: LLAMA_RUNTIME.assetName,
    received: 0, total: opts.sizeBytes || LLAMA_RUNTIME.sizeBytes };
  activeDownloads.set(id, state);
  const startedAt = Date.now();
  let lastProgressAt = 0, lastSampleAt = startedAt, lastSampleBytes = 0, speedBps = 0;
  const emit = (force) => {
    if (!opts.onProgress) return;
    const now = Date.now();
    if (!force && now - lastProgressAt < 100) return;
    lastProgressAt = now;
    if (now - lastSampleAt >= 500) {
      speedBps = Math.round((state.received - lastSampleBytes) * 1000 / (now - lastSampleAt));
      lastSampleAt = now; lastSampleBytes = state.received;
    }
    opts.onProgress({ kind: 'llama-runtime', id,
      received: state.received, total: state.total,
      percent: state.total ? Math.min(100, state.received * 100 / state.total) : null,
      speedBps, resumedFrom: 0 });
  };
  try {
    let res;
    try {
      res = await fetchImpl(url, { signal: controller.signal, redirect: 'follow' });
    } catch (e) {
      if (controller.signal.aborted)
        throw new Error('llama-server 下載已取消。');
      throw new Error('下載 llama-server 連線失敗（官方來源 ' + LLAMA_RUNTIME.source +
        '）：請確認網路連線後再按一次。原始錯誤：' + (e && e.message ? e.message : e));
    }
    if (!res.ok) {
      throw new Error('下載 llama-server 失敗（HTTP ' + res.status + '）：官方檔案可能暫時無法取得，' +
        '請稍後再試，或改用 Ollama / 手動指定 llama-server 路徑。');
    }
    const len = res.headers && res.headers.get &&
      parseInt(res.headers.get('content-length'), 10);
    if (len > 0) state.total = len;
    const hash = crypto.createHash('sha256');
    const out = fs.createWriteStream(zipPart, { flags: 'w' });
    try {
      for await (const chunk of res.body) {
        if (controller.signal.aborted) throw new Error('llama-server 下載已取消。');
        const b = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        hash.update(b);
        state.received += b.length;
        if (!out.write(b)) await new Promise(r => out.once('drain', r));
        emit(false);
      }
    } catch (e) {
      out.destroy();
      try { fs.unlinkSync(zipPart); } catch (err) { /* ignore */ }
      if (controller.signal.aborted) throw new Error('llama-server 下載已取消。');
      throw new Error('下載 llama-server 中斷：' + (e && e.message ? e.message : e) +
        '。請確認網路後再按一次下載。');
    }
    await new Promise((resolve, reject) => out.end(err => err ? reject(err) : resolve()));
    const actualSha = hash.digest('hex');
    if (actualSha !== expectedSha) {
      try { fs.unlinkSync(zipPart); } catch (e) { /* ignore */ }
      throw new Error('llama-server 下載檔 SHA-256 不符（預期 ' + expectedSha +
        '，實際 ' + actualSha + '），已刪除下載檔，請重新下載；若仍不符請勿使用。');
    }
    emit(true);
    /* 先解到暫存目錄，成功才換到正式目錄，避免半套 DLL 被誤用 */
    const staging = runtimeDir + '.staging';
    fs.rmSync(staging, { recursive: true, force: true });
    let extracted;
    try {
      extracted = extractRuntimeZip(zipPart, staging);
      fs.writeFileSync(path.join(staging, 'llama.cpp-NOTICE.txt'), runtimeNoticeText());
    } catch (e) {
      fs.rmSync(staging, { recursive: true, force: true });
      throw new Error('解壓 llama-server 失敗：' + (e && e.message ? e.message : e));
    } finally {
      try { fs.unlinkSync(zipPart); } catch (e) { /* ignore */ }
    }
    fs.rmSync(runtimeDir, { recursive: true, force: true });
    fs.renameSync(staging, runtimeDir);
    return { path: serverPath, runtimeDir, version: LLAMA_RUNTIME.version,
      url, sha256: actualSha, extracted, alreadyInstalled: false };
  } finally {
    activeDownloads.delete(id);
  }
}

/* ---------- 推論啟動/停止（llama-server / Ollama） ---------- */

async function probeOk(url, fetchImpl, timeoutMs) {
  try {
    const res = await fetchImpl(url, { signal: AbortSignal.timeout(timeoutMs || 2000) });
    return res.ok;
  } catch (e) { return false; }
}

async function probeOllama(opts) {
  opts = opts || {};
  const fetchImpl = opts.fetchImpl || globalThis.fetch;
  const url = String(opts.ollamaUrl || OLLAMA_DEFAULT_URL).replace(/\/+$/, '');
  try {
    const res = await fetchImpl(url + '/api/tags',
      { signal: AbortSignal.timeout(opts.timeoutMs || 3000) });
    if (!res.ok) return { running: false, url, models: [] };
    const json = await res.json();
    const models = (Array.isArray(json.models) ? json.models : [])
      .map(m => m && m.name).filter(Boolean);
    return { running: true, url, models };
  } catch (e) {
    return { running: false, url, models: [] };
  }
}

/* Ollama pull：NDJSON 串流進度。onProgress({status, completed, total, percent}) */
async function ollamaPull(opts) {
  opts = opts || {};
  const fetchImpl = opts.fetchImpl || globalThis.fetch;
  const url = String(opts.ollamaUrl || OLLAMA_DEFAULT_URL).replace(/\/+$/, '');
  const id = opts.id || ('pull-' + (++downloadSeq));
  const controller = new AbortController();
  activeDownloads.set(id, { controller, repoId: 'ollama', fileName: opts.model, received: 0, total: null });
  try {
    let res;
    try {
      res = await fetchImpl(url + '/api/pull', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: opts.model, stream: true }),
        signal: controller.signal
      });
    } catch (e) {
      if (controller.signal.aborted) throw cancelledError(id);
      throw new Error('連不上本機 Ollama（' + url + '），無法 pull 模型。請確認 Ollama 已安裝並正在執行。');
    }
    if (!res.ok) throw httpError(res.status, 'Ollama pull', '');
    const decoder = new TextDecoder();
    let buf = '';
    const handleLine = (line) => {
      line = line.trim();
      if (!line) return;
      let j;
      try { j = JSON.parse(line); } catch (e) { return; }
      if (j.error) throw new Error('Ollama pull 失敗：' + j.error);
      if (opts.onProgress) opts.onProgress({
        id, status: j.status || '',
        completed: j.completed || 0, total: j.total || null,
        percent: j.total ? Math.min(100, (j.completed || 0) * 100 / j.total) : null
      });
    };
    for await (const chunk of res.body) {
      if (controller.signal.aborted) throw cancelledError(id);
      buf += decoder.decode(chunk, { stream: true });
      let idx;
      while ((idx = buf.indexOf('\n')) >= 0) {
        handleLine(buf.slice(0, idx));
        buf = buf.slice(idx + 1);
      }
    }
    if (buf.trim()) handleLine(buf);
    return { id, model: opts.model };
  } finally {
    activeDownloads.delete(id);
  }
}

/* ---------- 埠管理（v12） ----------
   findFreePort(preferred)：preferred 可綁就用它；被佔用/不合法時
   改綁 127.0.0.1:0 由 OS 配空閒埠。strict=true 時被佔用直接 throw
   （使用者明確要求固定埠）。注意綁定檢查與子程序真正 bind 之間
   有競態，startLlama 另有「子程序因埠被佔用早退就換埠重試」。 */
function tryBindPort(port) {
  return new Promise(resolve => {
    const srv = net.createServer();
    srv.once('error', () => resolve(null));
    srv.listen(port, '127.0.0.1', () => {
      const actual = srv.address().port;
      srv.close(() => resolve(actual));
    });
  });
}
async function findFreePort(preferred, opts) {
  opts = opts || {};
  const want = parseInt(preferred, 10);
  if (want >= 1024 && want <= 65535) {
    const got = await tryBindPort(want);
    if (got === want) return want;
    if (opts.strict) {
      const err = new Error('port ' + want + ' 已被其他服務佔用，' +
        '請先關閉它，或改用自動選埠。');
      err.code = 'port-in-use';
      throw err;
    }
  } else if (opts.strict && preferred !== undefined && preferred !== null &&
             preferred !== 0 && preferred !== 'auto') {
    throw new Error('port 不合法（需 1024-65535）：' + preferred);
  }
  const auto = await tryBindPort(0);
  if (!auto) throw new Error('找不到可用的本機 port，無法啟動 llama-server。');
  return auto;
}
function isPortInUseLog(text) {
  return /address already in use|failed to bind|bind.*(fail|error)|EADDRINUSE|無法.*綁定/i
    .test(String(text || ''));
}

/* 推論狀態機（單例供主程序用；測試以 factory 建獨立實例）。
   state: {kind:'llama'|'ollama', model, modelPath, port, baseUrl, pid, startedAt} */
function createInferenceManager(deps) {
  deps = deps || {};
  const fetchImpl = deps.fetchImpl || globalThis.fetch;
  const spawnImpl = deps.spawnImpl || spawn;
  let state = null;
  let child = null;
  let childLogTail = '';

  function status() {
    if (!state) return { running: false };
    return Object.assign({ running: true }, state);
  }

  function llmPrefsFor(s) {
    if (s.kind === 'llama') {
      return {
        llmEngine: 'api',
        llmApiBaseUrl: 'http://localhost:' + s.port + '/v1',
        llmApiModel: s.model
        /* 不清 llmApiKey：localhost 端點不需要金鑰，保留使用者雲端金鑰設定 */
      };
    }
    return {
      llmEngine: 'ollama',
      llmOllamaUrl: s.baseUrl,
      llmOllamaModel: s.model
    };
  }

  async function stop() {
    const prev = state;
    state = null;
    if (child) {
      const c = child; child = null;
      try { c.kill('SIGTERM'); } catch (e) { /* ignore */ }
      await Promise.race([
        new Promise(r => c.once('exit', r)),
        new Promise(r => setTimeout(r, 3000))
      ]);
      try { c.kill('SIGKILL'); } catch (e) { /* ignore */ }
      await Promise.race([
        new Promise(r => c.once('exit', r)),
        new Promise(r => setTimeout(r, 1000))
      ]);
    } else if (prev && prev.kind === 'ollama') {
      /* 卸載 Ollama 模型釋放記憶體（失敗忽略，Ollama 本身繼續跑） */
      try {
        await fetchImpl(prev.baseUrl + '/api/generate', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ model: prev.model, keep_alive: 0 }),
          signal: AbortSignal.timeout(5000)
        });
      } catch (e) { /* ignore */ }
    }
    return { running: false, stopped: prev ? prev.kind : null };
  }

  /* 程式結束時同步清理子程序（before-quit / process exit 用，
     不等 async stop，避免 llama-server 變孤兒佔埠/記憶體）。 */
  function killSync() {
    state = null;
    if (child) {
      const c = child; child = null;
      try { c.kill('SIGKILL'); } catch (e) { /* ignore */ }
      return true;
    }
    return false;
  }

  /* start({kind:'llama', modelPath, serverPath, bundledDir, port,
       strictPort, healthTimeoutMs})
     port 省略/0/'auto' = 自動選空閒埠；給定 port 被佔用時自動改埠
     （strictPort=true 才報錯）。實際埠回在 status.port / llmPrefs。
     start({kind:'ollama', ollamaModel, ollamaUrl, onProgress})
     -> status + llmPrefs（前端寫入偏好設定後總結/翻譯直接可用） */
  async function start(opts) {
    opts = opts || {};
    if (opts.kind === 'ollama') return startOllama(opts);
    return startLlama(opts);
  }

  async function startLlama(opts) {
    const modelPath = String(opts.modelPath || '');
    if (!modelPath || !fs.existsSync(modelPath))
      throw new Error('找不到模型檔：' + (modelPath || '（未指定）') + '，請先下載模型。');
    /* 同模型已在跑：直接回現況（埠以實際為準，不因 UI 預設 8080 重啟） */
    if (state && state.kind === 'llama' && state.modelPath === modelPath &&
        !(opts.strictPort && parseInt(opts.port, 10) &&
          state.port !== parseInt(opts.port, 10)))
      return Object.assign(status(), { llmPrefs: llmPrefsFor(state) });
    const detected = detectLlamaServer({
      explicitPath: opts.serverPath, extraDirs: opts.extraDirs,
      dir: opts.dir, bundledDir: opts.bundledDir
    });
    if (!detected.found) {
      throw new Error('找不到 llama-server（內建檔案可能遺失）。' +
        '請在模型管理面板按「一鍵下載 llama-server」（從 llama.cpp 官方下載，約 27 MB），' +
        '或手動指定路徑，也可以改用 Ollama 啟動。');
    }
    await stop();
    const preferred = (opts.port === undefined || opts.port === null)
      ? LLAMA_DEFAULT_PORT : opts.port;
    let port = await findFreePort(preferred, { strict: !!opts.strictPort });
    const maxAttempts = opts.strictPort ? 1 : 3;
    let lastError = null;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const baseUrl = 'http://127.0.0.1:' + port;
      /* 埠上已有別的服務回應（findFreePort 後的競態/strict 情況）：
         非 strict 就換空閒埠，不誤連到別人的服務。 */
      if (await probeOk(baseUrl + '/health', fetchImpl, 500) ||
          await probeOk(baseUrl + '/v1/models', fetchImpl, 500)) {
        if (opts.strictPort)
          throw new Error('port ' + port + ' 已有其他服務在跑，請先關閉它，或換一個 port 再啟動。');
        port = await findFreePort(0);
        continue;
      }
      const args = buildLlamaArgs(modelPath, port);
      childLogTail = '';
      let exited = null;
      /* cwd 設在 server 目錄：同目錄 DLL 與 ggml-cpu-* backend 載入最穩 */
      child = spawnImpl(detected.path, args,
        { windowsHide: true, cwd: path.dirname(detected.path) });
      const thisChild = child;
      const onData = (d) => {
        childLogTail = (childLogTail + d.toString('utf8')).slice(-4000);
      };
      if (child.stdout) child.stdout.on('data', onData);
      if (child.stderr) child.stderr.on('data', onData);
      child.on('error', (e) => { exited = exited || ('啟動失敗：' + e.message); });
      child.on('exit', (code) => {
        exited = exited || ('llama-server 已結束（exit ' + code + '）');
        if (child === thisChild) { child = null; state = null; }
      });
      const deadline = Date.now() + (opts.healthTimeoutMs || 180000);
      let healthy = false;
      while (Date.now() < deadline) {
        if (exited) break;
        /* /health 載入中回 503、就緒回 200；/v1/models 為備援探測 */
        if (await probeOk(baseUrl + '/health', fetchImpl, 1500) ||
            await probeOk(baseUrl + '/v1/models', fetchImpl, 1500)) {
          healthy = true;
          break;
        }
        await new Promise(r => setTimeout(r, opts.pollMs || 500));
      }
      if (healthy) {
        state = {
          kind: 'llama',
          model: path.basename(modelPath),
          modelPath, port, baseUrl,
          serverPath: detected.path,
          serverSource: detected.source || '',
          bundled: !!detected.bundled,
          pid: thisChild.pid || null,
          startedAt: new Date().toISOString()
        };
        return Object.assign(status(), { llmPrefs: llmPrefsFor(state) });
      }
      const logTail = childLogTail.trim().slice(-800) || '（無）';
      if (exited) {
        child = null;
        lastError = new Error(exited + '。llama-server 輸出（末段）：' + logTail +
          '。若提示缺 MSVCP140.dll / VCRUNTIME140.dll，請安裝 Microsoft ' +
          'Visual C++ 2015-2022 x64 Redistributable 後再試。');
        /* 埠被搶走（競態）才換埠重試；模型/記憶體等錯誤直接回報 */
        if (attempt < maxAttempts && isPortInUseLog(childLogTail)) {
          port = await findFreePort(0);
          continue;
        }
        throw lastError;
      }
      await stop();
      throw new Error('llama-server 啟動逾時（模型載入太久或記憶體不足）。輸出（末段）：' +
        logTail);
    }
    throw lastError || new Error('llama-server 啟動失敗（找不到可用 port）。');
  }

  async function startOllama(opts) {
    const url = String(opts.ollamaUrl || OLLAMA_DEFAULT_URL).replace(/\/+$/, '');
    const model = String(opts.ollamaModel || '').trim();
    if (!model) throw new Error('尚未填 Ollama 模型名（例如 qwen2.5:7b）。');
    if (state && state.kind === 'ollama' && state.model === model && state.baseUrl === url)
      return Object.assign(status(), { llmPrefs: llmPrefsFor(state) });
    const probe = await probeOllama({ ollamaUrl: url, fetchImpl });
    if (!probe.running) {
      throw new Error('連不上本機 Ollama（' + url + '）。請確認：1) 已安裝 Ollama' +
        '（https://ollama.com 下載）；2) Ollama 正在執行（Windows 工作列圖示，或終端機 ollama serve）；' +
        '3) 端點網址正確。也可以改用 llama-server 啟動已下載的 GGUF 模型。');
    }
    await stop();
    const has = probe.models.some(m => m === model || m === model + ':latest' ||
      m.split(':')[0] === model);
    if (!has) {
      await ollamaPull({ ollamaUrl: url, model, fetchImpl, onProgress: opts.onProgress, id: opts.id });
    }
    /* 載入模型到記憶體（空 prompt），之後總結/翻譯不用等冷啟動 */
    try {
      const res = await fetchImpl(url + '/api/generate', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model, prompt: '', stream: false, keep_alive: '30m' }),
        signal: AbortSignal.timeout(opts.loadTimeoutMs || 300000)
      });
      if (!res.ok) throw httpError(res.status, 'Ollama 載入模型', '');
    } catch (e) {
      if (e && e.status) throw e;
      throw new Error('Ollama 載入模型失敗：' + (e && e.message ? e.message : e));
    }
    state = {
      kind: 'ollama', model, modelPath: '', port: null, baseUrl: url,
      serverPath: '', pid: null, startedAt: new Date().toISOString()
    };
    return Object.assign(status(), { llmPrefs: llmPrefsFor(state) });
  }

  /* 綜合狀態：目前推論 + llama-server 偵測 + Ollama 偵測。 */
  async function fullStatus(opts) {
    opts = opts || {};
    const [ollama] = await Promise.all([
      probeOllama({ ollamaUrl: opts.ollamaUrl, fetchImpl })
    ]);
    return {
      inference: status(),
      llamaServer: detectLlamaServer({ explicitPath: opts.serverPath, extraDirs: opts.extraDirs, dir: opts.dir, bundledDir: opts.bundledDir }),
      llamaRuntime: llamaRuntimeInfo(opts.dir, opts),
      ollama,
      downloads: listActiveDownloads()
    };
  }

  return { start, stop, killSync, status, fullStatus, llmPrefsFor };
}

const defaultInference = createInferenceManager();

module.exports = {
  HF_DEFAULT_BASE, LLAMA_DEFAULT_PORT, OLLAMA_DEFAULT_URL, RECOMMENDED,
  formatBytes, quantOf, licenseOf, parseSearchResults, parseModelFiles,
  buildSearchUrl, buildFilesUrl, buildResolveUrl,
  validRepoId, validFileName, localModelPath, decodeRepoFolder, redactToken,
  hfSearch, hfFiles, downloadModel, cancelDownload, listActiveDownloads,
  listLocalModels, detectLlamaServer, probeOllama, ollamaPull,
  LLAMA_RUNTIME, llamaRuntimeDir, llamaRuntimeServerPath, llamaRuntimeInfo,
  bundledLlamaDirs, bundledLlamaServerPath, findFreePort, isPortInUseLog,
  installLlamaRuntime, extractRuntimeZip, isRuntimeEntry, buildLlamaArgs,
  createInferenceManager, defaultInference
};
