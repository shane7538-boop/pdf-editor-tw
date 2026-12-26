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
const { spawn, execFile } = require('child_process');
const crypto = require('crypto');
const zlib = require('zlib');
const net = require('net');
const os = require('os');
const LlmCore = require('./llm-core.js');

const HF_DEFAULT_BASE = 'https://huggingface.co';
const LLAMA_DEFAULT_PORT = 8080;
const OLLAMA_DEFAULT_URL = 'http://localhost:11434';

/* v12：llama-server 內建打包。官方 llama.cpp Windows Vulkan x64 固定版本
   二進位隨程式散布（vendor/llama.cpp/，Electron extraResources /
   Tauri bundle.resources 打包到 llama.cpp/），使用者下載 GGUF 後
   一鍵啟動，不需安裝 Ollama/llama.cpp，也不用另外下載 GPU 版（#98）。
   取得/驗證腳本 scripts/fetch-llama-server.js（下載官方 zip、驗
   SHA-256、只留 llama-server.exe + import 相依 DLL + ggml-cpu-*
   CPU backend + ggml-vulkan.dll GPU backend + 授權檔，共 24 檔
   60,215,581 bytes；NOTICE-llama.cpp.txt 含 MIT 全文，
   LICENSE-LLVM-OpenMP 隨附）。Vulkan 包與 CPU 包核心檔案逐檔相同，
   只多 ggml-vulkan.dll（zip 內約 2.5 MB），單包 CPU+GPU 都內建。
   v11.1 的一鍵下載保留為內建檔缺失時的備援（解到
   <模型資料夾>/runtime/llama.cpp-<版本>/）。
   版本/URL/雜湊於 2026-12-23 實際下載核實：大小與 SHA-256 相符，
   逐檔 PE x86-64 檢查通過（真實 Windows 執行仍待實機驗證）。
   偵測順序：使用者指定 > 內建 > 一鍵下載 runtime > PATH。 */
const LLAMA_RUNTIME = {
  version: 'b13642', variant: 'cpu+vulkan',
  assetName: 'llama-b13642-bin-win-vulkan-x64.zip',
  url: 'https://github.com/ggml-org/llama.cpp/releases/download/b13642/llama-b13642-bin-win-vulkan-x64.zip',
  sha256: 'bc28e0f0d391e16449a807cea6ff3ab49b036aaab85c621f5e629d81a30db3b8',
  sizeBytes: 31158122,
  license: 'MIT',
  source: 'https://github.com/ggml-org/llama.cpp'
};
/* GPU 版：官方 Vulkan x64 包（NVIDIA/AMD/Intel 通用；CUDA 包需另配
   cudart DLL，故選 Vulkan）。#98 起內建包就是此包（CPU+GPU），
   此常數保留供內建檔缺失時一鍵下載備援（runtime/...-vulkan/）。
   大小/SHA-256 於 2026-12-24 實際下載核實。 */
const LLAMA_RUNTIME_VULKAN = {
  version: 'b13642', variant: 'vulkan',
  assetName: 'llama-b13642-bin-win-vulkan-x64.zip',
  url: 'https://github.com/ggml-org/llama.cpp/releases/download/b13642/llama-b13642-bin-win-vulkan-x64.zip',
  sha256: 'bc28e0f0d391e16449a807cea6ff3ab49b036aaab85c621f5e629d81a30db3b8',
  sizeBytes: 31158122, license: 'MIT',
  source: 'https://github.com/ggml-org/llama.cpp'
};
function runtimeSpec(variant) {
  return variant === 'vulkan' ? LLAMA_RUNTIME_VULKAN : LLAMA_RUNTIME;
}
function llamaRuntimeDir(modelDir, variant) {
  return path.join(String(modelDir || ''), 'runtime',
    'llama.cpp-' + LLAMA_RUNTIME.version + (variant === 'vulkan' ? '-vulkan' : ''));
}
function llamaRuntimeServerPath(modelDir, variant) {
  return path.join(llamaRuntimeDir(modelDir, variant), 'llama-server.exe');
}
/* llama-server 相依檔案齊全性（b13642 官方包 import 表核對：
   exe -> llama-server-impl -> llama-common/mtmd/llama/ggml/ggml-base，
   ggml-cpu-* backend 執行期載入，libomp 為 OpenMP runtime）。
   啟動前自我檢查，缺檔明確報哪個檔，不要等載入器丟 0xC0000135。 */
const LLAMA_CORE_FILES = ['llama-server-impl.dll', 'llama-common.dll',
  'llama.dll', 'mtmd.dll', 'ggml.dll', 'ggml-base.dll', 'libomp.dll'];
function checkLlamaServerFiles(serverPath, opts) {
  opts = opts || {};
  const dir = path.dirname(String(serverPath || ''));
  const missing = [], empty = [];
  const required = LLAMA_CORE_FILES.concat(
    opts.requireVulkan ? ['ggml-vulkan.dll'] : []);
  for (const name of required) {
    const fp = path.join(dir, name);
    try {
      const st = fs.statSync(fp);
      if (!st.size) empty.push(name);
    } catch (e) { missing.push(name); }
  }
  let cpuBackends = [];
  try {
    cpuBackends = fs.readdirSync(dir)
      .filter(n => /^ggml-cpu-.*\.dll$/i.test(n));
  } catch (e) { /* 目錄不存在，上面已報缺檔 */ }
  if (!cpuBackends.length)
    missing.push('ggml-cpu-*.dll（CPU backend，至少需一個）');
  return { ok: !missing.length && !empty.length, dir, missing, empty, cpuBackends };
}
function llamaFilesError(check, serverPath) {
  const parts = [];
  if (check.missing.length) parts.push('缺少檔案：' + check.missing.join('、'));
  if (check.empty.length) parts.push('檔案大小為 0（損壞）：' + check.empty.join('、'));
  const err = new Error('llama-server 檔案不齊全，無法啟動（' + parts.join('；') +
    '）。目錄：' + check.dir + '。這通常是安裝/解壓不完整，或防毒軟體隔離了 DLL。' +
    '請在模型管理按「一鍵下載 llama-server」重新取得完整檔案，或重新安裝本程式後再試。');
  err.code = 'llama-files-missing';
  err.missingFiles = check.missing.concat(check.empty);
  err.serverPath = serverPath;
  return err;
}

/* server 目錄是否有 GPU backend DLL（Vulkan 或 CUDA） */
function serverHasGpuBackend(serverPath) {
  try {
    const dir = path.dirname(String(serverPath || ''));
    return fs.readdirSync(dir).some(n => /^ggml-(vulkan|cuda)/i.test(n));
  } catch (e) { return false; }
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
    path: bundledPath || (downloaded ? serverPath : ''),
    installed: !!(bundledPath || downloaded),
    bundled: !!bundledPath,
    bundledPath,
    downloaded,
    downloadedPath: downloaded ? serverPath : '',
    expectedPath: serverPath,
    vulkan: (() => {
      const vp = modelDir ? llamaRuntimeServerPath(modelDir, 'vulkan') : '';
      const exists = !!(vp && fs.existsSync(vp));
      const bundledGpu = !!(bundledPath && serverHasGpuBackend(bundledPath));
      return Object.assign({}, LLAMA_RUNTIME_VULKAN, {
        runtimeDir: modelDir ? llamaRuntimeDir(modelDir, 'vulkan') : '',
        /* #98：GPU 版已內建，installed 以內建為準，不要求另外下載 */
        bundled: bundledGpu,
        path: bundledGpu ? bundledPath : (exists ? vp : ''),
        expectedPath: vp,
        downloaded: exists,
        installed: !!(bundledGpu || (exists && serverHasGpuBackend(vp)))
      });
    })(),
    bundledHasGpu: bundledPath ? serverHasGpuBackend(bundledPath) : false
  });
}

/* 推薦清單（repo id / 檔名寫死；大小為約略值，實際以下載前
   即時抓取的檔案大小與授權為準）。ramGb = 建議系統記憶體。 */
const RECOMMENDED = [
  {
    repoId: 'unsloth/gemma-4-E2B-it-GGUF',
    fileName: 'gemma-4-E2B-it-Q3_K_M.gguf',
    label: 'gemma-4-E2B（Q3_K_M）★ 優先推薦',
    sizeBytesApprox: 2.4e9, ramGb: 8, license: 'apache-2.0',
    ollamaModel: '',
    note: '優先推薦主力：夠用、速度與品質平衡，繁中總結/翻譯好用；可自行勾選下載 mmproj 視覺與 MTP 加速輔助檔（MTP 優先，DFlash 為備選，二選一即可）。'
  },
  {
    repoId: 'unsloth/gemma-4-26B-A4B-it-GGUF',
    fileName: 'gemma-4-26B-A4B-it-UD-Q3_K_M.gguf',
    label: 'gemma-4-26B-A4B（UD-Q3_K_M）高品質',
    sizeBytesApprox: 11.9e9, ramGb: 24, license: 'apache-2.0',
    ollamaModel: '',
    note: '高品質選項：檔案與記憶體需求大，適合顯存/記憶體充足的電腦；一般使用先選上方 gemma-4-E2B 即可。輔助檔同樣自行勾選，MTP 優先、DFlash 備選。'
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
  /* 主模型在舊單底線資料夾時，補下載 mmproj 也必須放同一資料夾，
     不能因 mmproj 本身不存在就改放新雙底線資料夾（啟動配對找不到）。 */
  if (legacy !== dest && !fs.existsSync(dest) && !fs.existsSync(dest + '.part') &&
      (fs.existsSync(legacy) || fs.existsSync(legacy + '.part') ||
       fs.existsSync(path.dirname(legacy))))
    return legacy;
  return dest;
}
/* 補下載指定資料夾：只接受該 repo 的新/舊資料夾名，避免任意路徑寫入。 */
function destDirPath(destDir, repoId, fileName) {
  if (!destDir) return '';
  const folder = path.basename(String(destDir).replace(/[\\/]+$/, ''));
  if (folder !== repoFolderName(repoId) && folder !== legacyRepoFolderName(repoId))
    throw new Error('補下載資料夾與主模型資料夾不一致，已取消下載。');
  return path.join(String(destDir), path.basename(String(fileName)));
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
      LlmCore.normalizeError(e), opts.token));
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
  const dest = destDirPath(opts.destDir, repoId, fileName) ||
    localModelPath(dir, repoId, fileName);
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
      throw new Error(redactToken('下載連線失敗：' + LlmCore.normalizeError(e), opts.token));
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
    let outError = null;
    out.on('error', e => { outError = e; });
    try {
      for await (const chunk of res.body) {
        if (controller.signal.aborted) throw cancelledError(id);
        if (outError) throw outError;
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        state.received += buf.length;
        if (!out.write(buf)) await new Promise((resolve, reject) => {
          out.once('drain', resolve);
          out.once('error', reject);
        });
        emitProgress(false);
      }
    } catch (e) {
      /* 取消/中斷：先等已寫入資料落盤再丟錯，直接 destroy 會讓
         pending write 以 ERR_STREAM_DESTROYED 未處理事件崩潰整個程序。 */
      await new Promise(resolve => {
        if (out.destroyed || out.closed) return resolve();
        out.once('close', resolve);
        out.end();
      });
      if (controller.signal.aborted || (e && e.code === 'cancelled'))
        throw cancelledError(id);
      throw new Error(redactToken('下載中斷（已保留 .part 檔，可續傳）：' +
        LlmCore.normalizeError(e), opts.token));
    }
    await new Promise((resolve, reject) => {
      out.end(err => (err || outError) ? reject(err || outError) : resolve());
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

function isMmproj(name) { return /(^|[/\\_-])mmproj([/_.-]|$)/i.test(String(name || '')); }
function isDflash(name) { return /(^|[/\\_-])dflash\d*([/_.-]|$)/i.test(String(name || '')); }
function isMtpAux(name) {
  const n = String(name || '').toLowerCase();
  const base = n.split(/[\\/]/).pop();
  return /(^|[/\\_-])mtp([/_.-]|$)/.test(n) &&
    (/^mtp[/_-]/.test(base) || n.includes('/mtp/') || /mtp[-_]draft|draft[-_]mtp/.test(n));
}
function isLora(name) { return /(^|[/\\_-])(lora|adapter)([/_.-]|$)/i.test(String(name || '')); }
function hasBuiltinMtp(name) {
  return !isAuxModel(name) && /(^|[/\\_-])mtp([/_.-]|$)/i.test(String(name || ''));
}
function isAuxModel(name) { return isMmproj(name) || isDflash(name) || isMtpAux(name) || isLora(name); }
function quantTagOf(name) {
  const q = String(name || '').toUpperCase();
  const m = q.match(/Q4_K_M|Q8_0|Q6_K|Q5_K_M|Q4_K_S|IQ2_[A-Z]+|IQ3_[A-Z]+|BF16|F16|NVFP4/);
  return m ? m[0] : '';
}
/* 加速輔助檔配對檢查：必須與主模型同家族/版本，檔案不能太小（殘檔/不適用）。
   例：Muse-Glimmer-1.5-30B 只能配 dflash-Muse-Glimmer-1.5-30B-*，
   gemma4-E2B 只能配含 gemma4-e2b 的加速檔；其他家族一律不適用。 */
const AUX_MIN_BYTES = 50 * 1024 * 1024;
function familyKey(name) {
  return String(name || '').split(/[\\/]/).pop().toLowerCase()
    .replace(/\.gguf$/i, '')
    .replace(/(^|[-_])(dflash\d*|mtp|mmproj|draft|lora|adapter)(?=[-_]|$)/g, '$1')
    .replace(/[-_](ud-)?(iq\d+(_[a-z]+)?|q\d+(_k(_[msl])?|_\d)?|bf16|f16|f32|nvfp4)(?=[-_.]|$)/gi, '')
    .replace(/[-_]+/g, '-').replace(/^-|-$/g, '');
}
function auxApplicable(auxName, mainName, size) {
  if (isAuxModel(mainName)) return { ok: false, reason: '主模型本身是輔助檔' };
  if (size != null && size > 0 && size < AUX_MIN_BYTES)
    return { ok: false, reason: '加速輔助檔太小（' + formatBytes(size) + '），疑似殘檔或不適用' };
  const mk = familyKey(mainName), ak = familyKey(auxName);
  /* 包含判斷加長度下限，避免家族鍵太短（如 "m"）誤配異家族加速檔 */
  const containsOk = Math.min(mk.length, ak.length) >= 4 &&
    (ak.includes(mk) || mk.includes(ak));
  if (!mk || !ak || !(ak === mk || containsOk))
    return { ok: false, reason: '加速檔與主模型家族/版本不對應（' + ak + ' ≠ ' + mk + '）' };
  return { ok: true, reason: '' };
}
function classifyAux(files, mainName) {
  const applicable = [], inapplicable = [];
  for (const f of files || []) {
    if (!isAuxModel(f.name) || isLora(f.name) || !/\.gguf$/i.test(f.name)) continue;
    const r = auxApplicable(f.name, mainName, f.size);
    (r.ok ? applicable : inapplicable).push(Object.assign({}, f, { reason: r.reason }));
  }
  return { applicable, inapplicable };
}
/* 刪除不適用加速檔（僅限主模型同資料夾與 dflash/mtp 子資料夾內 .gguf） */
function pruneInapplicableAux(modelPath) {
  const dir = path.dirname(String(modelPath));
  const mainName = path.basename(String(modelPath));
  const removed = [], kept = [];
  let otherMains = [];
  try { otherMains = fs.readdirSync(dir).filter(n => /\.gguf$/i.test(n) && !isAuxModel(n) && n !== mainName); } catch (e) {}
  const scan = (d, prefix) => {
    let names = []; try { names = fs.readdirSync(d); } catch (e) { return; }
    for (const n of names) {
      const full = path.join(d, n);
      let st; try { st = fs.statSync(full); } catch (e) { continue; }
      if (st.isDirectory() && /^(dflash|mtp)$/i.test(n) && !prefix) { scan(full, n + '/'); continue; }
      if (!st.isFile() || !isAuxModel(n) || isMmproj(n) || isLora(n) || !/\.gguf$/i.test(n)) continue;
      const r = auxApplicable(n, mainName, st.size);
      if (r.ok) { kept.push(prefix + n); continue; }
      /* 同資料夾其他主模型適用的加速檔不刪，只刪太小殘檔與無主模型對應者 */
      if (st.size >= AUX_MIN_BYTES && otherMains.some(m => auxApplicable(n, m, st.size).ok)) { kept.push(prefix + n); continue; }
      try { fs.unlinkSync(full); removed.push({ name: prefix + n, reason: r.reason }); } catch (e) {}
    }
  };
  scan(dir, '');
  return { removed, kept };
}
function pickAux(files, mainName, testFn, preferRe) {
  if (isAuxModel(mainName)) return null;
  const cands = (files || []).filter(f => testFn(f.name) && /\.gguf$/i.test(f.name) &&
    (isMmproj(f.name) || auxApplicable(f.name, mainName, f.size).ok));
  if (!cands.length) return null;
  const mq = quantTagOf(mainName);
  const score = f => (mq && quantTagOf(f.name) === mq ? 100 : 0) +
    (preferRe && preferRe.test(f.name) ? 50 : 0) +
    (String(f.name).includes('/') ? 0 : 10);
  return cands.slice().sort((a,b)=>score(b)-score(a)||(b.size||0)-(a.size||0))[0];
}
/* 從 repo 檔案清單找與主模型配對的 mmproj：同 repo 內 mmproj*.gguf，
   優先 f16/bf16，其次任一；找不到回 null（視覺不可用，須明確提示）。 */
function findMmprojPair(files, mainName) {
  return pickAux(files, mainName, isMmproj, /f16|bf16/i);
}
function findDflashPair(files, mainName) {
  return pickAux(files, mainName, isDflash, /q4_k_m/i);
}
function siblingAux(modelPath, testFn, preferRe) {
  try {
    const dir = path.dirname(String(modelPath));
    const names = fs.readdirSync(dir)
      .filter(n => testFn(n) && /\.gguf$/i.test(n))
      .map(n => ({ name: n, path: path.join(dir, n),
        size: (() => { try { return fs.statSync(path.join(dir,n)).size; } catch(e){ return 0; } })() }));
    /* dflash/ 子資料夾內的重複檔也找（手動下載放子資料夾時） */
    for (const sub of ['dflash', 'mtp']) {
      try {
        for (const n of fs.readdirSync(path.join(dir, sub))) {
          if (testFn(n) && /\.gguf$/i.test(n))
            names.push({ name: sub + '/' + n, path: path.join(dir, sub, n), size: (() => { try { return fs.statSync(path.join(dir, sub, n)).size; } catch(e){ return 0; } })() });
        }
      } catch (e) { /* 無子資料夾 */ }
    }
    const hit = pickAux(names, path.basename(String(modelPath)), testFn, preferRe);
    return hit ? hit.path : null;
  } catch (e) { return null; }
}
function siblingMmproj(modelPath) { return siblingAux(modelPath, isMmproj, /f16|bf16/i); }
function siblingDflash(modelPath) { return siblingAux(modelPath, isDflash, /q4_k_m/i); }
function siblingMtp(modelPath) { return siblingAux(modelPath, isMtpAux, /q4_k_m/i); }
function findMtpPair(files, mainName) { return pickAux(files, mainName, isMtpAux, /q4_k_m/i); }
/* deviceOpts: {device:'cpu'|'gpu', gpuIndex, gpuLayers} 已由
   resolveDevice 驗證；此處再白名單化，避免任意參數注入。
   CPU: --n-gpu-layers 0；GPU: --device Vulkan<idx> --n-gpu-layers <n> */
function buildLlamaArgs(modelPath, port, mmprojPath, deviceOpts, draftPath, loraPath) {
  return buildLlamaArgsWithNotes(modelPath, port, mmprojPath, deviceOpts, draftPath, loraPath).args;
}
/* 同 buildLlamaArgs，另回傳略過不適用輔助檔的說明（啟動訊息明說）。
   #138：挑選了但與主模型家族不對應/太小的加速檔直接略過，
   不讓它弄壞啟動；適用但載入仍失敗時由 startLlama 退回停用重啟。 */
function buildLlamaArgsWithNotes(modelPath, port, mmprojPath, deviceOpts, draftPath, loraPath) {
  const notes = [];
  const args = ['--model', String(modelPath), '--host', '127.0.0.1',
    '--port', String(parseInt(port, 10) || LLAMA_DEFAULT_PORT)];
  /* 視覺/加速模型由使用者自行挑選，不自動配對：未選（null/false）就不帶入 */
  const mm = (typeof mmprojPath === 'string' && mmprojPath) ? mmprojPath : '';
  if (mm && !isAuxModel(modelPath)) {
    if (isMmproj(mm) && /\.gguf$/i.test(mm)) args.push('--mmproj', String(mm));
    else notes.push('已略過挑選的視覺檔（不是 mmproj GGUF）：' + path.basename(mm));
  }
  /* draftPath=false 明確停用（啟動失敗退回時用）。 */
  let draft = (typeof draftPath === 'string' && draftPath && draftPath !== '__builtin__') ? draftPath : '';
  if (draft && !isAuxModel(modelPath)) {
    const size = (() => { try { return fs.statSync(draft).size; } catch (e) { return null; } })();
    const applicable = (isDflash(draft) || isMtpAux(draft)) && /\.gguf$/i.test(draft)
      ? auxApplicable(path.basename(draft), path.basename(String(modelPath)), size)
      : { ok: false, reason: '不是 dflash/mtp GGUF' };
    if (!applicable.ok) {
      notes.push('已略過不適用的加速檔 ' + path.basename(draft) +
        '（' + applicable.reason + '），改為不用加速啟動');
      draft = '';
    }
  }
  if (!isAuxModel(modelPath) && draft) {
    args.push('--model-draft', String(draft),
      '--spec-type', isMtpAux(draft) ? 'draft-mtp' : 'draft-dflash',
      '--spec-draft-n-max', '15',
      '--spec-draft-ngl', deviceOpts && deviceOpts.device === 'gpu' ? '999' : '0');
  } else if (!isAuxModel(modelPath) && draftPath === '__builtin__' && hasBuiltinMtp(modelPath)) {
    /* 內建 MTP head：不需輔助檔，啟動自動啟用推測解碼 */
    args.push('--spec-type', 'draft-mtp', '--spec-draft-n-max', '15');
  }
  /* LoRA 由使用者自行挑選：未選（null/false/空）就不套用，不自動配對。
     明確選了就帶入 --lora；與主模型不相容導致載入失敗時，
     startLlama 退回不用 LoRA 重啟並明說。 */
  const lora = (typeof loraPath === 'string' && loraPath) ? loraPath : '';
  if (lora && !isAuxModel(modelPath)) {
    if (isLora(lora) && /\.gguf$/i.test(lora)) args.push('--lora', String(lora));
    else notes.push('已略過挑選的 LoRA 檔（不是 LoRA GGUF）：' + path.basename(lora));
  }
  const d = deviceOpts || {};
  if (d.device === 'gpu') {
    const idx = Math.max(0, Math.min(15, parseInt(d.gpuIndex, 10) || 0));
    let layers = parseInt(d.gpuLayers, 10);
    if (!(layers >= 0 && layers <= 999)) layers = 999;
    args.push('--device', 'Vulkan' + idx, '--n-gpu-layers', String(layers));
  } else if (d.device === 'cpu') {
    args.push('--n-gpu-layers', '0');
  }
  return { args, notes };
}

/* ---------- GPU 偵測與裝置解析 ----------
   Windows: 名稱取 Win32_VideoController，VRAM 優先讀登錄檔
   HardwareInformation.qwMemorySize（64 位元）；AdapterRAM 是 uint32，
   超過 4GB 會截斷（RTX 5070 Ti 16GB 誤顯示 4GB），僅作備援。
   解析函式獨立供測試。Vulkan 裝置序號以偵測清單順序對映（多數機器
   與 Vulkan 列舉一致；不一致時使用者可在清單改選）。 */
const GPU_DETECT_SCRIPT = "$cls='HKLM:\SYSTEM\CurrentControlSet\Control\Class\{4d36e968-e325-11ce-bfc1-08002be10318}'; $regs=@(Get-ChildItem $cls -ErrorAction SilentlyContinue | ForEach-Object { Get-ItemProperty $_.PSPath -ErrorAction SilentlyContinue }); Get-CimInstance Win32_VideoController | ForEach-Object { $n=$_.Name; $qw=($regs | Where-Object { $_.DriverDesc -eq $n } | Select-Object -First 1).'HardwareInformation.qwMemorySize'; $v=if($qw -gt 0){[uint64]$qw}else{[uint64]$_.AdapterRAM}; $n+'|'+$v }";
function parseGpuList(text) {
  const out = [];
  for (const line of String(text || '').split(/\r?\n/)) {
    const t = line.trim(); if (!t) continue;
    const parts = t.split('|').map(x => x.trim());
    const name = parts[0]; if (!name) continue;
    if (/microsoft basic|remote display|virtual/i.test(name)) continue;
    const vram = parseInt(parts[1], 10);
    out.push({ index: out.length, name,
      vramBytes: vram > 0 ? vram : null, device: 'Vulkan' + out.length });
  }
  return out;
}
/* 電腦資訊只偵測一次存下來（記憶體+家目錄檔案），不要重複偵測彈視窗 */
let _hwCache = null;
function hwCacheFile() { return path.join(os.homedir(), '.pdf-editor-tw-hardware.json'); }
function loadHwCache() {
  if (_hwCache) return _hwCache;
  try { _hwCache = JSON.parse(fs.readFileSync(hwCacheFile(), 'utf8')); } catch (e) { _hwCache = {}; }
  return _hwCache;
}
function saveHwCache(patch) {
  _hwCache = Object.assign(loadHwCache(), patch);
  try { fs.writeFileSync(hwCacheFile(), JSON.stringify(_hwCache)); } catch (e) {}
  return _hwCache;
}
function detectGpus(opts) {
  opts = opts || {};
  if (opts.gpus) return Promise.resolve(opts.gpus);
  if (!opts.execFileImpl && loadHwCache().gpus) return Promise.resolve(loadHwCache().gpus);
  const platform = opts.platform || process.platform;
  const run = opts.execFileImpl || execFile;
  if (platform !== 'win32') return Promise.resolve([]);
  const script = GPU_DETECT_SCRIPT;
  return new Promise(resolve => {
    try {
      run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script],
        { timeout: 8000, windowsHide: true }, (err, stdout) => {
          const g = err ? [] : parseGpuList(stdout); if (!opts.execFileImpl) saveHwCache({ gpus: g }); resolve(g);
        });
    } catch (e) { resolve([]); }
  });
}
/* prefs: deviceMode auto|cpu|gpu（預設 auto=有 GPU 用 GPU）、
   gpuIndex、gpuLayers。回 {device,gpuIndex,gpuLayers,gpuName,note} */
function resolveDevice(opts, gpus) {
  opts = opts || {}; gpus = gpus || [];
  const mode = ['auto', 'cpu', 'gpu'].includes(opts.deviceMode) ? opts.deviceMode : 'auto';
  let layers = parseInt(opts.gpuLayers, 10);
  if (!(layers >= 0 && layers <= 999)) layers = 999;
  if (mode === 'cpu')
    return { device: 'cpu', gpuIndex: 0, gpuLayers: 0, gpuName: '', note: 'CPU 執行' };
  if (!gpus.length)
    return { device: 'cpu', gpuIndex: 0, gpuLayers: 0, gpuName: '',
      note: mode === 'gpu' ? '未偵測到 GPU，改用 CPU 執行' : '未偵測到 GPU，用 CPU 執行' };
  let idx = parseInt(opts.gpuIndex, 10);
  if (!(idx >= 0 && idx < gpus.length)) idx = 0;
  return { device: 'gpu', gpuIndex: idx, gpuLayers: layers,
    gpuName: gpus[idx].name, note: 'GPU 執行：' + gpus[idx].name };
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

/* 刪除模型檔：auxOnly=true 只刪使用者選到的單一輔助檔（視覺/加速/LoRA），
   不連主模型或其他輔助檔一起刪；auxOnly=false 刪主模型與同資料夾輔助檔。
   路徑必須在模型資料夾內，auxOnly 只接受輔助檔 GGUF，避免誤刪主模型。 */
function deleteModelFiles(opts) {
  opts = opts || {};
  const dir = path.resolve(String(opts.dir || ''));
  const target = path.resolve(String(opts.path || ''));
  if (!opts.dir || !opts.path || target === dir ||
      !target.startsWith(dir + path.sep))
    throw new Error('拒絕刪除模型資料夾外的檔案');
  if (opts.auxOnly) {
    if (!isAuxModel(path.basename(target)) || !/\.gguf$/i.test(target))
      throw new Error('拒絕刪除：不是視覺/加速/LoRA 輔助檔');
    fs.rmSync(target, { force: true });
    return [target];
  }
  const deleted = [];
  const parent = path.dirname(target);
  let names = [];
  try { names = fs.readdirSync(parent); } catch (e) {}
  for (const n of names) {
    const p = path.join(parent, n);
    if (p === target || isAuxModel(n) || n.endsWith('.part') || n === '.model.json') {
      fs.rmSync(p, { force: true });
      deleted.push(p);
    }
  }
  if (!deleted.includes(target)) {
    fs.rmSync(target, { force: true });
    deleted.push(target);
  }
  return deleted;
}

/* ---------- llama-server 偵測 ---------- */

function detectLlamaServerInner(opts) {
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
      source: '本程式內建（llama.cpp ' + LLAMA_RUNTIME.version + '，CPU+GPU）' };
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


function detectLlamaServer(opts) {
  const r = detectLlamaServerInner(opts);
  /* 狀態查詢就先告訴 UI 缺哪些 DLL（真實檔案系統才檢查，mock existsSync 跳過） */
  if (r.found && process.platform === 'win32' &&
      /\.exe$/i.test(String(r.path || '')) && !(opts && opts.existsSync)) {
    try {
      const check = checkLlamaServerFiles(r.path);
      r.filesOk = check.ok;
      r.missingFiles = check.missing.concat(check.empty);
    } catch (e) { /* 檢查失敗不影響偵測結果 */ }
  }
  return r;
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

function runtimeNoticeText(spec) {
  spec = spec || LLAMA_RUNTIME;
  return [
    'llama-server 來源與授權',
    '======================',
    '來源：llama.cpp 官方 GitHub Releases（' + LLAMA_RUNTIME.source + '）',
    '版本：' + spec.version + '（Windows ' + (spec.variant === 'vulkan' ? 'Vulkan GPU' : 'CPU') + ' x64）',
    '下載檔：' + spec.assetName,
    '下載 URL：' + spec.url,
    'SHA-256：' + spec.sha256,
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
  const variant = opts.variant === 'vulkan' ? 'vulkan' : 'cpu';
  const spec = runtimeSpec(variant);
  /* 已內建就不用下載（#98 內建含 GPU）；舊 CPU-only 內建不能冒充 vulkan */
  const bundledPath = bundledLlamaServerPath(opts);
  if (bundledPath && (variant === 'cpu' || serverHasGpuBackend(bundledPath))) {
    return { path: bundledPath, runtimeDir: path.dirname(bundledPath),
      version: spec.version, variant, extracted: [],
      alreadyInstalled: true, bundled: true };
  }
  if (!opts.dir) throw new Error('尚未指定模型資料夾，無法安裝 llama-server。');
  const runtimeDir = llamaRuntimeDir(opts.dir, variant);
  const serverPath = llamaRuntimeServerPath(opts.dir, variant);
  if (fs.existsSync(serverPath) &&
      (variant === 'cpu' || serverHasGpuBackend(serverPath))) {
    return { path: serverPath, runtimeDir, version: spec.version, variant,
      extracted: [], alreadyInstalled: true };
  }
  const fetchImpl = opts.fetchImpl || globalThis.fetch;
  if (!fetchImpl) throw new Error('此環境沒有 fetch，無法下載 llama-server。');
  const url = opts.url || spec.url;
  const expectedSha = String(opts.sha256 || spec.sha256).toLowerCase();
  const id = opts.id || ('runtime-' + (++downloadSeq));
  const zipPart = path.join(opts.dir, 'runtime', spec.assetName + '.part');
  fs.mkdirSync(path.dirname(zipPart), { recursive: true });
  const controller = new AbortController();
  const state = { controller, repoId: 'llama.cpp', fileName: spec.assetName,
    received: 0, total: opts.sizeBytes || spec.sizeBytes };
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
        '）：請確認網路連線後再按一次。原始錯誤：' + LlmCore.normalizeError(e));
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
    let outError = null;
    out.on('error', e => { outError = e; });
    try {
      for await (const chunk of res.body) {
        if (controller.signal.aborted) throw new Error('llama-server 下載已取消。');
        if (outError) throw outError;
        const b = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        hash.update(b);
        state.received += b.length;
        if (!out.write(b)) await new Promise((resolve, reject) => {
          out.once('drain', resolve);
          out.once('error', reject);
        });
        emit(false);
      }
    } catch (e) {
      await new Promise(resolve => {
        if (out.destroyed || out.closed) return resolve();
        out.once('close', resolve);
        out.end();
      });
      try { fs.unlinkSync(zipPart); } catch (err) { /* ignore */ }
      if (controller.signal.aborted) throw new Error('llama-server 下載已取消。');
      throw new Error('下載 llama-server 中斷：' + LlmCore.normalizeError(e) +
        '。請確認網路後再按一次下載。');
    }
    await new Promise((resolve, reject) =>
      out.end(err => (err || outError) ? reject(err || outError) : resolve()));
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
      fs.writeFileSync(path.join(staging, 'llama.cpp-NOTICE.txt'), runtimeNoticeText(spec));
    } catch (e) {
      fs.rmSync(staging, { recursive: true, force: true });
      throw new Error('解壓 llama-server 失敗：' + LlmCore.normalizeError(e));
    } finally {
      try { fs.unlinkSync(zipPart); } catch (e) { /* ignore */ }
    }
    fs.rmSync(runtimeDir, { recursive: true, force: true });
    fs.renameSync(staging, runtimeDir);
    return { path: serverPath, runtimeDir, version: spec.version, variant,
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


/* llama-server 子程序結束/啟動錯誤 -> 看得懂的真因（exit code 含十六進位、
   signal、stderr 末段）。缺 VC++ runtime（0xC0000135 / 缺 MSVCP140 等 DLL）
   時明確標示並附官方下載連結；介面端據此顯示可點連結。
   exited: {kind:'exit', code, signal} 或 {kind:'error', error} */
function describeLlamaExit(exited, logTail, context) {
  const tail = String(logTail || '').trim().slice(-800);
  let text, exitCode = null, vcMissing = false;
  if (exited && exited.kind === 'error') {
    const e = exited.error;
    text = 'llama-server 程序啟動失敗：' + LlmCore.normalizeError(e);
    if (e && e.code === 'ENOENT')
      text += '。找不到 llama-server 執行檔（檔案可能遺失或被防毒隔離），' +
        '請在模型管理按「一鍵下載 llama-server」重新取得後再啟動。';
    if (e && (e.code === 'EACCES' || e.code === 'EPERM'))
      text += '。沒有執行權限（' + e.code + '）：檔案可能被防毒軟體封鎖，' +
        '或位於唯讀/受保護目錄。請把程式移到一般資料夾、將 llama-server.exe ' +
        '加入防毒允許清單後再試。';
    vcMissing = LlmCore.isMissingVcRuntime(e);
  } else {
    exitCode = exited ? exited.code : null;
    const signal = exited && exited.signal;
    text = 'llama-server 已結束（' +
      (exitCode !== null && exitCode !== undefined
        ? 'exit code ' + LlmCore.formatExitCode(exitCode)
        : 'exit code 未知') +
      (signal ? '，signal ' + signal : '') + '）。';
    text += tail
      ? 'llama-server 輸出（末段）：' + tail + '。'
      : 'llama-server 沒有輸出任何訊息（stderr 為空）。';
    vcMissing = LlmCore.isMissingVcRuntime({ exitCode }) ||
      LlmCore.isMissingVcRuntime(tail);
    if (!vcMissing && !tail)
      text += '程序在載入階段就結束、且沒有輸出，常見原因是缺少系統 DLL' +
        '（例如 Microsoft VC++ runtime）；可先下載安裝官方 VC++ ' +
        '2015-2022 x64 Redistributable（' + LlmCore.VC_REDIST_URL +
        '），安裝後重啟本程式再試。若仍失敗，請確認模型檔完整、記憶體足夠。';
  }
  const meaning = LlmCore.exitCodeMeaning &&
    LlmCore.exitCodeMeaning(exitCode);
  if (meaning) text += 'exit code 解讀：' + meaning + '。';
  if (vcMissing)
    text += '若尚未安裝 Microsoft VC++ runtime，請下載安裝官方 ' +
      'Microsoft Visual C++ 2015-2022 x64 Redistributable（' +
      LlmCore.VC_REDIST_URL + '），安裝完成後重啟本程式再試；' +
      '若已安裝 x64 版仍失敗，缺的可能是程式內建 DLL（見上方缺檔檢查）' +
      '或 GPU 驅動的 vulkan-1.dll，請按「複製錯誤詳情」回報。';
  if (context) {
    const ctx = [];
    if (context.serverPath) ctx.push('llama-server：' + context.serverPath);
    if (context.modelPath) ctx.push('模型：' + context.modelPath);
    if (context.args) ctx.push('啟動參數：' + context.args.join(' '));
    if (context.cwd) ctx.push('工作目錄：' + context.cwd);
    if (context.device) ctx.push('執行裝置：' + context.device);
    if (ctx.length) text += '【錯誤詳情】' + ctx.join('；') + '。';
  }
  const err = new Error(text);
  err.exitCode = exitCode;
  err.logTail = tail;
  if (context) err.context = context;
  if (vcMissing) err.code = 'vc-runtime-missing';
  return err;
}

/* 電腦規格（推薦模型依 RAM/GPU 顯存/CPU/磁碟判定用） */
function systemSpecs(dir) {
  if (loadHwCache().system) return loadHwCache().system;
  let diskFree = null, diskTotal = null;
  try {
    const st = fs.statfsSync(dir && fs.existsSync(dir) ? dir : os.homedir());
    diskFree = st.bavail * st.bsize;
    diskTotal = st.blocks * st.bsize;
  } catch (e) { /* 磁碟查詢失敗標未知，不擋推薦 */ }
  const cpus = os.cpus() || [];
  const spec = {
    ramTotalBytes: os.totalmem(), ramFreeBytes: os.freemem(),
    cpuModel: cpus.length ? cpus[0].model.trim() : '',
    cpuCores: cpus.length, diskFreeBytes: diskFree, diskTotalBytes: diskTotal
  };
  saveHwCache({ system: spec });
  return spec;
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
        llmEngine: 'llama',
        llmLlamaUrl: 'http://localhost:' + s.port + '/v1',
        llmLlamaModel: s.model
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

  async function startLlamaOnce(opts) {
    const modelPath = String(opts.modelPath || '');
    if (!modelPath || !fs.existsSync(modelPath))
      throw new Error('找不到模型檔：' + (modelPath || '（未指定）') + '，請先下載模型。');
    /* 同模型已在跑：直接回現況（埠以實際為準，不因 UI 預設 8080 重啟） */
    const gpus = await detectGpus(opts);
    const dev = resolveDevice(opts, gpus);
    if (state && state.kind === 'llama' && state.modelPath === modelPath &&
        state.device === dev.device &&
        (dev.device !== 'gpu' || (state.gpuIndex === dev.gpuIndex &&
          state.gpuLayers === dev.gpuLayers)) &&
        !(opts.strictPort && parseInt(opts.port, 10) &&
          state.port !== parseInt(opts.port, 10)))
      return Object.assign(status(), { llmPrefs: llmPrefsFor(state) });
    const detected = detectLlamaServer({
      explicitPath: opts.serverPath, extraDirs: opts.extraDirs,
      dir: opts.dir, bundledDir: opts.bundledDir
    });
    if (!detected.found) {
      throw new Error('找不到 llama-server（內建檔案可能遺失）。' +
        '請在模型管理面板按「一鍵下載 llama-server」（從 llama.cpp 官方下載，約 30 MB，CPU+GPU），' +
        '或手動指定路徑，也可以改用 Ollama 啟動。');
    }
    /* GPU 執行需要含 Vulkan/CUDA backend 的 server：#98 內建已含，
       直接用內建；使用者自選舊 CPU-only server 時改用已下載 Vulkan
       runtime，都沒有就明確報錯，不假裝 GPU。 */
    let serverPath = detected.path, serverSource = detected.source || '';
    if (dev.device === 'gpu' && !serverHasGpuBackend(serverPath)) {
      const vp = opts.dir ? llamaRuntimeServerPath(opts.dir, 'vulkan') : '';
      if (vp && fs.existsSync(vp) && serverHasGpuBackend(vp)) {
        serverPath = vp;
        serverSource = '本程式一鍵下載 Vulkan GPU 版（llama.cpp ' +
          LLAMA_RUNTIME_VULKAN.version + '）';
      } else {
        const err = new Error('已選 GPU 執行（' + dev.gpuName + '），但目前的 ' +
          'llama-server 是 CPU 版（無 Vulkan/CUDA 後端）。GPU 版已內建於' +
          '本程式，請清除進階設定自選的舊路徑後再啟動，或把執行裝置改為 CPU。');
        err.code = 'gpu-runtime-missing';
        err.device = 'gpu';
        throw err;
      }
    }
    /* 啟動前檔案齊全性自我檢查（Windows exe 才檢查 DLL 清單；
       缺檔明確報哪個檔，不等載入器丟 0xC0000135 才猜）。
       檢查不過不停止目前執行中的推論。 */
    if (/\.exe$/i.test(serverPath)) {
      /* DLL 清單是 Windows 專屬：只在 win32 強制（Linux mock exe 不擋） */
      if (process.platform === 'win32' || opts.strictFiles) {
        const check = checkLlamaServerFiles(serverPath,
          { requireVulkan: dev.device === 'gpu' });
        if (!check.ok) {
          const err = llamaFilesError(check, serverPath);
          err.device = dev.device;
          throw err;
        }
      }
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
      const built = buildLlamaArgsWithNotes(modelPath, port, opts.noMmproj ? false : (opts.mmprojPath || null), dev, opts.noDflash ? false : (opts.draftPath || null), opts.noLora ? false : (opts.loraPath || null));
      const args = built.args;
      const usedMmproj = args.includes('--mmproj');
      const usedDflash = args.includes('--model-draft') || args.includes('draft-mtp');
      const usedLora = args.includes('--lora');
      const auxName = flag => { const i = args.indexOf(flag); return i >= 0 ? path.basename(args[i+1]) : ''; };
      const errContext = { serverPath, modelPath, args,
        cwd: path.dirname(serverPath),
        device: dev.device === 'gpu' ? 'GPU（' + dev.gpuName + '，Vulkan' +
          dev.gpuIndex + '，gpu-layers ' + dev.gpuLayers + '）' : 'CPU' };
      childLogTail = '';
      let exited = null;
      /* cwd 設在 server 目錄：同目錄 DLL 與 ggml-cpu-* backend 載入最穩 */
      try {
        child = spawnImpl(serverPath, args,
          { windowsHide: true, cwd: path.dirname(serverPath) });
      } catch (e) {
        const err = describeLlamaExit({ kind: 'error', error: e }, '', errContext);
        err.device = dev.device; err.usedMmproj = usedMmproj; err.usedDflash = usedDflash; err.usedLora = usedLora;
        err.startFailureKind = 'spawn-error';
        throw err;
      }
      const thisChild = child;
      const onData = (d) => {
        childLogTail = (childLogTail + d.toString('utf8')).slice(-4000);
      };
      if (child.stdout) child.stdout.on('data', onData);
      if (child.stderr) child.stderr.on('data', onData);
      child.on('error', (e) => {
        exited = exited || { kind: 'error', error: e };
      });
      child.on('exit', (code, signal) => {
        exited = exited || { kind: 'exit', code, signal: signal || null };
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
          serverPath, serverSource,
          bundled: !!detected.bundled && serverPath === detected.path,
          device: dev.device, gpuIndex: dev.gpuIndex,
          gpuLayers: dev.gpuLayers, gpuName: dev.gpuName,
          deviceNote: dev.note +
            (usedMmproj ? '；輔助檔・視覺 mmproj 已配對（' + auxName('--mmproj') + '）' : '') +
            (usedDflash ? '；輔助檔・' + (isMtpAux(auxName('--model-draft')) ? 'MTP' : 'DFlash') + ' 加速已配對（' + auxName('--model-draft') + '）' : '') +
            (usedLora ? '；輔助檔・LoRA 已套用（' + auxName('--lora') + '）' : '') +
            (built.notes.length ? '；' + built.notes.join('；') : ''),
          mmproj: auxName('--mmproj'), dflash: auxName('--model-draft'), lora: auxName('--lora'),
          specType: auxName('--spec-type'),
          pid: thisChild.pid || null,
          startedAt: new Date().toISOString()
        };
        return Object.assign(status(), { llmPrefs: llmPrefsFor(state) });
      }
      /* exit 事件可能比 stderr 最後一塊早到，稍等讓輸出收齊再報真因 */
      if (exited) await new Promise(r => setTimeout(r, 200));
      const logTail = childLogTail.trim().slice(-800) || '（無）';
      if (exited) {
        child = null;
        lastError = describeLlamaExit(exited, childLogTail, errContext);
        lastError.device = dev.device;
        lastError.usedMmproj = usedMmproj; lastError.usedDflash = usedDflash; lastError.usedLora = usedLora;
        /* #138 退回判斷依據：程序結束（exit）才退回輔助檔；
           spawn 錯誤（error）拿掉輔助檔也沒用，不退回。 */
        lastError.startFailureKind =
          exited.kind === 'exit' ? 'exit' : 'spawn-error';
        /* 埠被搶走（競態）才換埠重試；模型/記憶體等錯誤直接回報 */
        if (attempt < maxAttempts && isPortInUseLog(childLogTail)) {
          port = await findFreePort(0);
          continue;
        }
        throw lastError;
      }
      await stop();
      const timeoutErr = new Error('llama-server 啟動逾時（模型載入太久或記憶體不足）。輸出（末段）：' +
        logTail + '【錯誤詳情】llama-server：' + serverPath + '；模型：' + modelPath +
        '；啟動參數：' + args.join(' ') + '；工作目錄：' + path.dirname(serverPath) + '。');
      timeoutErr.device = dev.device;
      timeoutErr.usedMmproj = usedMmproj; timeoutErr.usedDflash = usedDflash; timeoutErr.usedLora = usedLora;
      timeoutErr.startFailureKind = 'timeout';
      timeoutErr.logTail = childLogTail;
      throw timeoutErr;
    }
    throw lastError || new Error('llama-server 啟動失敗（找不到可用 port）。');
  }

  /* 自動修復退回：帶了加速/視覺檔且程序結束或啟動逾時（含無輸出
     崩潰/無輸出逾時）-> 不用加速/純文字重試一次，不看輸出文字關鍵字
     （#138：無輸出時錯誤訊息不含關鍵字，靠關鍵字會漏退回；與 Rust
     版 aux_fallback_for 同規格）。自動裝置模式下 GPU/Vulkan 啟動
     失敗 -> CPU 重試。使用者明確選 GPU 時不擅自退回，誠實報錯。
     退回成功會在 deviceNote 明說，不假裝 GPU/視覺可用。 */
  async function startLlama(opts) {
    let cur = Object.assign({}, opts);
    const notes = [];
    for (let attempt = 0; attempt < 6; attempt++) {
      try {
        const r = await startLlamaOnce(cur);
        if (notes.length) {
          r.fallbackNotes = notes;
          r.deviceNote = (r.deviceNote ? r.deviceNote + '；' : '') + notes.join('；');
          if (state) state.deviceNote = r.deviceNote;
        }
        return r;
      } catch (e) {
        const text = (e && e.message) || '';
        const exitedOrTimedOut = e &&
          (e.startFailureKind === 'exit' || e.startFailureKind === 'timeout');
        if (!cur.noDflash && e && e.usedDflash && exitedOrTimedOut) {
          notes.push('DFlash/MTP 加速輔助檔載入失敗，已自動改為不用加速啟動' +
            '（主模型正常使用，請確認 dflash 與主模型版本對應）');
          cur = Object.assign({}, cur, { noDflash: true });
          continue;
        }
        if (!cur.noLora && e && e.usedLora && exitedOrTimedOut) {
          notes.push('LoRA 載入失敗，已自動改為不用 LoRA 啟動' +
            '（主模型正常使用，請確認 LoRA 與主模型家族/版本對應）');
          cur = Object.assign({}, cur, { noLora: true });
          continue;
        }
        if (!cur.noMmproj && e && e.usedMmproj && exitedOrTimedOut) {
          notes.push('視覺 mmproj 載入失敗，已自動改以純文字模式啟動' +
            '（視覺功能不可用，請補下載相容的 mmproj）');
          cur = Object.assign({}, cur, { noMmproj: true });
          continue;
        }
        const mode = cur.deviceMode || 'auto';
        if (mode === 'auto' && e && e.device === 'gpu' && !cur.forceCpu) {
          notes.push('GPU（Vulkan）啟動失敗，已自動改用 CPU 啟動' +
            '（原錯誤：' + text.split('。')[0] + '）');
          cur = Object.assign({}, cur, { deviceMode: 'cpu', forceCpu: true });
          continue;
        }
        if (notes.length && e)
          e.message = text + '（已嘗試自動退回：' + notes.join('；') + '）';
        throw e;
      }
    }
    throw new Error('llama-server 啟動失敗（自動退回重試後仍失敗）。');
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
      throw new Error('Ollama 載入模型失敗：' + LlmCore.normalizeError(e));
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
    const [ollama, gpus] = await Promise.all([
      probeOllama({ ollamaUrl: opts.ollamaUrl, fetchImpl }),
      detectGpus(opts)
    ]);
    return {
      inference: status(),
      llamaServer: detectLlamaServer({ explicitPath: opts.serverPath, extraDirs: opts.extraDirs, dir: opts.dir, bundledDir: opts.bundledDir }),
      llamaRuntime: llamaRuntimeInfo(opts.dir, opts),
      ollama, gpus,
      system: opts.system || systemSpecs(opts.dir),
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
  validRepoId, validFileName, localModelPath, destDirPath, decodeRepoFolder, redactToken,
  hfSearch, hfFiles, downloadModel, cancelDownload, listActiveDownloads,
  listLocalModels, detectLlamaServer, probeOllama, ollamaPull,
  LLAMA_RUNTIME, LLAMA_RUNTIME_VULKAN, runtimeSpec, serverHasGpuBackend,
  parseGpuList, detectGpus, resolveDevice, GPU_DETECT_SCRIPT,
  llamaRuntimeDir, llamaRuntimeServerPath, llamaRuntimeInfo,
  bundledLlamaDirs, bundledLlamaServerPath, findFreePort, isPortInUseLog,
  installLlamaRuntime, extractRuntimeZip, isRuntimeEntry, buildLlamaArgs, buildLlamaArgsWithNotes,
  isMmproj, isDflash, isMtpAux, isLora, hasBuiltinMtp, isAuxModel, deleteModelFiles, findMmprojPair, findDflashPair, findMtpPair, siblingMmproj, siblingDflash, siblingMtp, familyKey, auxApplicable, classifyAux, pruneInapplicableAux, AUX_MIN_BYTES,
  createInferenceManager, defaultInference, describeLlamaExit, systemSpecs,
  LLAMA_CORE_FILES, checkLlamaServerFiles, llamaFilesError,
  VC_REDIST_URL: LlmCore.VC_REDIST_URL
};
