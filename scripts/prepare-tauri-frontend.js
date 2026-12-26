/* v10 Tauri 前端組裝：把既有 Electron renderer（src/renderer/）原樣複製到
   dist-tauri/，只改寫相對路徑（../../node_modules -> node_modules、
   ../<core>.js -> lib/<core>.js），介面與操作方式完全不變。
   用法：node scripts/prepare-tauri-frontend.js（tauri.conf.json 的
   beforeBuildCommand / beforeDevCommand 會自動執行）。 */
'use strict';
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
require('./materialize-icons.js'); /* CI fresh clone 還原 icon.png/icon.ico */
const out = path.join(root, 'dist-tauri');

function copyFile(src, dest) {
  if (!fs.existsSync(src)) throw new Error('缺少前端檔案：' + src);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(src, dest);
}
function copyDir(src, dest) {
  if (!fs.existsSync(src)) throw new Error('缺少前端目錄：' + src);
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name);
    const d = path.join(dest, entry.name);
    if (entry.isDirectory()) copyDir(s, d);
    else if (entry.isFile()) fs.copyFileSync(s, d);
  }
}

fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });

/* renderer 本體（index.html / styles.css / *.js） */
const rendererDir = path.join(root, 'src', 'renderer');
for (const name of fs.readdirSync(rendererDir)) {
  const src = path.join(rendererDir, name);
  if (!fs.statSync(src).isFile()) continue;
  if (name.endsWith('.html') || name.endsWith('.js')) {
    let text = fs.readFileSync(src, 'utf8');
    /* v12.9.1 緊急修復：module import 必須是 ./vendor-libs/，
       裸路徑 vendor-libs/ 會讓 app.js 整支載入失敗、首頁卡片全無反應 */
    text = text.split('../../node_modules/').join(name.endsWith('.html') ? 'vendor-libs/' : './vendor-libs/');
    text = text.split("'node_modules/").join("'vendor-libs/");
    text = text.replace(/\.\.\/([a-z0-9\-]+\.js)/g, 'lib/$1');
    fs.writeFileSync(path.join(out, name), text);
  } else {
    fs.copyFileSync(src, path.join(out, name));
  }
}

/* src/ 共用核心（renderer 以 <script src="../x.js"> 載入者） */
const coreFiles = ['content-rewrite.js', 'barcode.js', 'v8-core.js', 'v9-core.js',
  'llm-core.js', 'image-core.js', 'engine.js', 'export-core.js', 'core2.js', 'core3.js',
  'v6-core.js', 'v7-core.js', 'dxf-core.js', 'print-core.js', 'callout-core.js', 'stamp-core.js', 'search-core.js', 'agent-core.js', 'ai-bookmark-core.js', 'i18n-core.js'];
for (const name of coreFiles)
  copyFile(path.join(root, 'src', name), path.join(out, 'lib', name));

/* node_modules 中 renderer 直接載入的檔案（與 package.json build.files 對齊子集） */
const nmFiles = [
  '@cantoo/pdf-lib/dist/pdf-lib.min.js',
  '@cantoo/fontkit/dist/fontkit.umd.min.js',
  'jszip/dist/jszip.min.js',
  'qrcode-generator/dist/qrcode.js',
  'pdfjs-dist/build/pdf.min.mjs',
  'pdfjs-dist/build/pdf.worker.min.mjs',
  /* v12 全功能：數位簽章（forge PKCS#7）與 OCR 內建 WASM 引擎
     （系統無 Tesseract CLI 時使用；語言資料用 best_int 小型版，
      core 只打包 LSTM 變體，OEM 1 專用） */
  'node-forge/dist/forge.min.js',
  'tesseract.js/dist/tesseract.min.js',
  'tesseract.js/dist/worker.min.js',
  'tesseract.js-core/tesseract-core-lstm.wasm.js',
  'tesseract.js-core/tesseract-core-simd-lstm.wasm.js',
  'tesseract.js-core/tesseract-core-relaxedsimd-lstm.wasm.js'
];
for (const rel of nmFiles)
  copyFile(path.join(root, 'node_modules', rel), path.join(out, 'vendor-libs', rel));
copyDir(path.join(root, 'node_modules', 'pdfjs-dist', 'cmaps'),
  path.join(out, 'vendor-libs', 'pdfjs-dist', 'cmaps'));
copyDir(path.join(root, 'node_modules', 'pdfjs-dist', 'standard_fonts'),
  path.join(out, 'vendor-libs', 'pdfjs-dist', 'standard_fonts'));

/* OCR 語言資料（best_int）：bridge 以 langPath 目錄讀取
   <lang>.traineddata.gz，平放於 @tesseract.js-data/ 下 */
for (const lang of ['chi_tra', 'eng']) {
  copyFile(
    path.join(root, 'node_modules', '@tesseract.js-data', lang,
      '4.0.0_best_int', lang + '.traineddata.gz'),
    path.join(out, 'vendor-libs', '@tesseract.js-data', lang + '.traineddata.gz'));
}

/* 字型 / ICC（bridge.js 以 fetch('assets/...') 讀取） */
copyFile(path.join(root, 'assets', 'NotoSansTC-Regular.otf'),
  path.join(out, 'assets', 'NotoSansTC-Regular.otf'));
copyFile(path.join(root, 'assets', 'sRGB.icc'),
  path.join(out, 'assets', 'sRGB.icc'));

/* 驗證 index.html 引用的每個 script 都存在，缺檔直接失敗不假裝 */
const html = fs.readFileSync(path.join(out, 'index.html'), 'utf8');
const missing = [];
for (const m of html.matchAll(/<script[^>]+src="([^"]+)"/g)) {
  if (!fs.existsSync(path.join(out, m[1]))) missing.push(m[1]);
}
if (missing.length) throw new Error('dist-tauri 缺少 script：' + missing.join(', '));
/* #154 回歸 gate：動態載入的 lib/*.js（例如 v8.js 載入 lib/i18n-core.js）
   不在 index.html script 標籤裡，漏複製會靜默 404、功能無聲失效。
   掃描 dist 頂層與 lib/ 內所有 js/html 引用的 lib/*.js，缺檔直接失敗。 */
const libMissing = new Set();
function scanLibRefs(rel) {
  const t = fs.readFileSync(path.join(out, rel), 'utf8');
  for (const m of t.matchAll(/['"(=]\s*(lib\/[a-z0-9-]+\.js)/g)) {
    if (!fs.existsSync(path.join(out, m[1]))) libMissing.add(m[1] + '（引自 ' + rel + '）');
  }
}
for (const name of fs.readdirSync(out)) {
  if (/\.(js|html)$/.test(name) && name !== 'acad-ts.min.js') scanLibRefs(name);
}
for (const name of fs.readdirSync(path.join(out, 'lib'))) {
  if (/\.js$/.test(name)) scanLibRefs(path.join('lib', name));
}
if (libMissing.size)
  throw new Error('dist-tauri 缺少 lib 引用檔案：' + [...libMissing].join(', '));
/* 打包驗證（啟動 gate）：dist 不得殘留 node_modules 路徑或裸 import
   （v12.9.0 裸 vendor-libs import 導致 app.js 整支載入失敗、開不了檔；
   單/雙引號、靜態 from、side-effect import、動態 import() 都要攔，
   頂層與 lib/ 都查；acad-ts.min.js 為第三方 bundle 除外）。
   版號字串必須與 package.json 一致，舊前端混入直接失敗。 */
const pkgVersion = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;
/* specifier 只允許模組路徑字元，避免誤判字串裡的 from" type=" 之類文字 */
const bareImport = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)['"](?!\/|\.\/|\.\.\/|https?:|data:|blob:)[A-Za-z0-9@][\w@./-]*['"]/;
function checkFrontendFile(rel) {
  const t = fs.readFileSync(path.join(out, rel), 'utf8');
  if (t.includes('node_modules/')) throw new Error('dist-tauri/' + rel + ' 殘留 node_modules 路徑');
  const m = t.match(bareImport);
  if (m) throw new Error('dist-tauri/' + rel + ' 裸 import ' + m[0] + '（module 載入會失敗，須改 ./ 相對路徑）');
}
for (const name of fs.readdirSync(out)) {
  if (/\.(js|html)$/.test(name) && name !== 'acad-ts.min.js') checkFrontendFile(name);
}
for (const name of fs.readdirSync(path.join(out, 'lib'))) {
  if (/\.js$/.test(name)) checkFrontendFile(path.join('lib', name));
}
for (const name of ['index.html', 'app.js']) {
  const t = fs.readFileSync(path.join(out, name), 'utf8');
  if (!t.includes('v' + pkgVersion))
    throw new Error('dist-tauri/' + name + ' 版號字串不是 v' + pkgVersion + '（舊前端？請確認 src/renderer 已更新）');
  const stale = [...t.matchAll(/(?:PWD-Editor|繁中 PDF 編輯器) v(\d+\.\d+\.\d+)/g)].map(m => m[1])
    .filter(v => v !== pkgVersion);
  if (stale.length)
    throw new Error('dist-tauri/' + name + ' 殘留舊版號字串 v' + stale[0] + '（應為 v' + pkgVersion + '）');
}
/* llama.cpp 資產：不在 dist-tauri 內，由 tauri.conf.json bundle.resources
   把 vendor/llama.cpp 打包為 llama.cpp；對照遺失直接失敗，
   資產未取得只警告（fresh clone 先跑 fetch 腳本），不擋前端組裝。 */
const tauriConf = JSON.parse(fs.readFileSync(
  path.join(root, 'src-tauri', 'tauri.conf.json'), 'utf8'));
if (!tauriConf.bundle || !tauriConf.bundle.resources ||
    tauriConf.bundle.resources['../vendor/llama.cpp'] !== 'llama.cpp')
  throw new Error('src-tauri/tauri.conf.json 缺少 bundle.resources llama.cpp 對照');
const llamaExe = path.join(root, 'vendor', 'llama.cpp', 'llama-server.exe');
if (!fs.existsSync(llamaExe))
  console.warn('警告：vendor/llama.cpp/llama-server.exe 不存在，打包前請先跑 node scripts/fetch-llama-server.js');
console.log('Tauri 前端已組裝到 dist-tauri/（v' + pkgVersion +
  '，script 與 lib 引用全部存在、無裸 import/node_modules 殘留）');
