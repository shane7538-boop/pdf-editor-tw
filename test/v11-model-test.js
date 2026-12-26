/* v11 模型管理器測試：HuggingFace 搜尋/檔案列表解析、下載進度/
   Range 斷點續傳/取消、gated token、llama-server 啟動（mock spawn +
   mock OpenAI 相容端點串接 llm-core 總結）、Ollama probe/pull/run 串接。
   全部走本機 mock HTTP server，不連外網、不下載真模型。 */
const assert = require('assert');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');
const MM = require('../src/model-manager.js');
const Llm = require('../src/llm-core.js');
const LlmNode = require('../src/llm-node.js');

let passed = 0;
function ok(cond, name) { assert(cond, name); passed++; console.log('ok -', name); }

const TOKEN = 'hf_testtoken1234567890';
const MODEL_BYTES = Buffer.alloc(200 * 1024);
for (let i = 0; i < MODEL_BYTES.length; i++) MODEL_BYTES[i] = i % 251;

function startServer(handler) {
  return new Promise(resolve => {
    const requests = [];
    const server = http.createServer((req, res) => {
      let body = '';
      req.on('data', d => { body += d; });
      req.on('end', () => {
        requests.push({ method: req.method, url: req.url, headers: req.headers, body });
        handler(req, res, body);
      });
    });
    server.listen(0, '127.0.0.1', () =>
      resolve({ server, requests, base: 'http://127.0.0.1:' + server.address().port }));
  });
}
function freePort() {
  return new Promise(resolve => {
    const s = http.createServer();
    s.listen(0, '127.0.0.1', () => {
      const p = s.address().port;
      s.close(() => resolve(p));
    });
  });
}
function jsonRes(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) });
  res.end(body);
}

(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'v11-model-test-'));
  const modelsDir = path.join(tmp, 'models');

  /* ---------- 純函式解析 ---------- */
  const parsed = MM.parseSearchResults([
    { id: 'Qwen/Qwen2.5-7B-Instruct-GGUF', downloads: 123456, likes: 789,
      gated: false, pipeline_tag: 'text-generation',
      cardData: { license: 'apache-2.0' }, tags: ['gguf'] },
    { id: 'meta-llama/Llama-3.1-8B-Instruct-GGUF', downloads: 999, likes: 10,
      gated: 'manual', tags: ['gguf', 'license:llama3.1'] },
    { downloads: 1 }
  ]);
  ok(parsed.length === 2 && parsed[0].license === 'apache-2.0' &&
     parsed[0].downloads === 123456 && parsed[0].likes === 789,
    '搜尋解析：名稱/下載量/讚數/cardData 授權');
  ok(parsed[1].gated === 'manual' && parsed[1].license === 'llama3.1',
    '搜尋解析：gated + tags 授權 fallback');
  const files = MM.parseModelFiles({
    id: 'Qwen/Qwen2.5-7B-Instruct-GGUF', gated: false,
    cardData: { license: 'apache-2.0' },
    siblings: [
      { rfilename: 'README.md', size: 100 },
      { rfilename: 'qwen2.5-7b-instruct-q8_0.gguf', size: 8100000000 },
      { rfilename: 'qwen2.5-7b-instruct-q4_k_m.gguf', size: 4683074240 },
      { rfilename: 'config.json', size: 200 }
    ]
  });
  ok(files.files.length === 2 && files.files[0].quant === 'Q4_K_M' &&
     files.files[0].size === 4683074240 && files.license === 'apache-2.0',
    '檔案列表解析：只留 GGUF、量化標籤、大小排序');
  ok(MM.formatBytes(4683074240) === '4.4 GB' && MM.formatBytes(500) === '500 B',
    'formatBytes');
  ok(MM.validRepoId('Qwen/Qwen2.5-7B-Instruct-GGUF') &&
     !MM.validRepoId('../etc/passwd') && !MM.validRepoId('noslash'),
    'repo id 安全檢查');
  ok(MM.validFileName('a/b-q4_k_m.gguf') && !MM.validFileName('../x.gguf') &&
     !MM.validFileName('x.bin') && !MM.validFileName('/abs/x.gguf'),
    '檔名安全檢查');
  ok(MM.RECOMMENDED.length >= 1 && MM.RECOMMENDED.length <= 4 &&
     MM.RECOMMENDED.every(r => MM.validRepoId(r.repoId) && MM.validFileName(r.fileName) &&
       r.sizeBytesApprox > 0 && r.ramGb > 0 && r.license),
    '推薦清單 repo/檔名/大小/記憶體/授權齊全');
  ok(/gemma-4-E2B/.test(MM.RECOMMENDED[0].label) &&
     MM.RECOMMENDED[0].fileName === 'gemma-4-E2B-it-Q3_K_M.gguf' &&
     !MM.RECOMMENDED.some(r => /qwen|phi/i.test(r.label + r.repoId)),
    '推薦清單 gemma-4-E2B 優先、無舊 Qwen/Phi 推薦');
  ok(!MM.redactToken('token is ' + TOKEN, TOKEN).includes(TOKEN),
    'HF token 遮罩');

  /* ---------- mock HuggingFace ---------- */
  let slowDrip = false;
  const hf = await startServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    if (url.pathname === '/api/models') {
      return jsonRes(res, 200, [{
        id: 'Qwen/Qwen2.5-7B-Instruct-GGUF', downloads: 123456, likes: 789,
        gated: false, pipeline_tag: 'text-generation',
        cardData: { license: 'apache-2.0' }, tags: ['gguf']
      }]);
    }
    if (url.pathname === '/api/models/Qwen/Qwen2.5-7B-Instruct-GGUF') {
      return jsonRes(res, 200, {
        id: 'Qwen/Qwen2.5-7B-Instruct-GGUF', gated: false, downloads: 123456, likes: 789,
        cardData: { license: 'apache-2.0' },
        siblings: [
          { rfilename: 'README.md', size: 10 },
          { rfilename: 'qwen2.5-7b-instruct-q4_k_m.gguf', size: MODEL_BYTES.length }
        ]
      });
    }
    if (url.pathname === '/api/models/gated/Model-GGUF') {
      return jsonRes(res, 200, {
        id: 'gated/Model-GGUF', gated: 'manual', cardData: { license: 'other' },
        siblings: [{ rfilename: 'model-q4_k_m.gguf', size: MODEL_BYTES.length }]
      });
    }
    if (/\/resolve\/main\//.test(url.pathname)) {
      if (url.pathname.startsWith('/gated/') &&
          req.headers.authorization !== 'Bearer ' + TOKEN) {
        return jsonRes(res, 401, { error: 'gated' });
      }
      const range = req.headers.range;
      let start = 0;
      if (range && !url.searchParams.has('ignoreRange')) {
        start = parseInt(range.replace('bytes=', '').split('-')[0], 10) || 0;
        if (start >= MODEL_BYTES.length) {
          res.writeHead(416, { 'Content-Range': 'bytes */' + MODEL_BYTES.length });
          return res.end();
        }
        res.writeHead(206, {
          'Content-Length': MODEL_BYTES.length - start,
          'Content-Range': 'bytes ' + start + '-' + (MODEL_BYTES.length - 1) +
            '/' + MODEL_BYTES.length
        });
      } else {
        res.writeHead(200, { 'Content-Length': MODEL_BYTES.length });
      }
      const slice = MODEL_BYTES.subarray(start);
      if (!slowDrip) return res.end(slice);
      let off = 0;
      const timer = setInterval(() => {
        if (res.destroyed) { clearInterval(timer); return; }
        const chunk = slice.subarray(off, off + 10 * 1024);
        off += chunk.length;
        if (chunk.length === 0) { clearInterval(timer); res.end(); return; }
        res.write(chunk);
      }, 30);
      res.on('close', () => clearInterval(timer));
      return;
    }
    jsonRes(res, 404, { error: 'not found' });
  });

  const found = await MM.hfSearch({ search: 'qwen2.5', sort: 'downloads', token: TOKEN, apiBase: hf.base });
  const searchReq = hf.requests[hf.requests.length - 1];
  const sq = new URL(searchReq.url, 'http://x').searchParams;
  ok(found.length === 1 && found[0].id === 'Qwen/Qwen2.5-7B-Instruct-GGUF',
    'hfSearch 回傳解析結果');
  ok(sq.get('search') === 'qwen2.5' && sq.get('filter') === 'gguf' &&
     sq.get('sort') === 'downloads' && sq.get('direction') === '-1' &&
     sq.get('limit') === '20',
    'hfSearch 查詢參數（filter=gguf/sort/direction/limit）');
  ok(searchReq.headers.authorization === 'Bearer ' + TOKEN,
    'hfSearch 帶 Authorization token');

  const detail = await MM.hfFiles({ repoId: 'Qwen/Qwen2.5-7B-Instruct-GGUF', apiBase: hf.base });
  const filesReq = hf.requests[hf.requests.length - 1];
  ok(detail.files.length === 1 && detail.files[0].size === MODEL_BYTES.length,
    'hfFiles 列 GGUF 檔名與大小');
  ok(new URL(filesReq.url, 'http://x').searchParams.get('blobs') === 'true',
    'hfFiles 帶 blobs=true');

  /* ---------- 下載：完整 + 進度 ---------- */
  const progress = [];
  const dl = await MM.downloadModel({
    repoId: 'Qwen/Qwen2.5-7B-Instruct-GGUF',
    fileName: 'qwen2.5-7b-instruct-q4_k_m.gguf',
    dir: modelsDir, apiBase: hf.base,
    onProgress: p => progress.push(p)
  });
  ok(fs.readFileSync(dl.path).equals(MODEL_BYTES), '下載完整檔案內容正確');
  ok(dl.path.includes('Qwen__Qwen2.5-7B-Instruct-GGUF'), '存入 repo 子資料夾');
  ok(progress.length > 0 && progress[progress.length - 1].percent === 100 &&
     progress[progress.length - 1].total === MODEL_BYTES.length,
    '下載進度回報到 100%');
  ok(!fs.existsSync(dl.path + '.part'), '完成後 .part 轉正消失');
  const again = await MM.downloadModel({
    repoId: 'Qwen/Qwen2.5-7B-Instruct-GGUF',
    fileName: 'qwen2.5-7b-instruct-q4_k_m.gguf', dir: modelsDir, apiBase: hf.base
  });
  ok(again.alreadyComplete === true, '已下載不重複下載');

  /* ---------- 下載：Range 續傳 ---------- */
  const resumeDir = path.join(tmp, 'resume');
  const dest2 = MM.localModelPath(resumeDir, 'Qwen/Qwen2.5-7B-Instruct-GGUF',
    'qwen2.5-7b-instruct-q4_k_m.gguf');
  fs.mkdirSync(path.dirname(dest2), { recursive: true });
  const half = Math.floor(MODEL_BYTES.length / 2);
  fs.writeFileSync(dest2 + '.part', MODEL_BYTES.subarray(0, half));
  const reqBefore = hf.requests.length;
  const resumed = await MM.downloadModel({
    repoId: 'Qwen/Qwen2.5-7B-Instruct-GGUF',
    fileName: 'qwen2.5-7b-instruct-q4_k_m.gguf', dir: resumeDir, apiBase: hf.base
  });
  const rangeReq = hf.requests.slice(reqBefore).find(r => /resolve/.test(r.url));
  ok(rangeReq && rangeReq.headers.range === 'bytes=' + half + '-',
    '續傳送 Range: bytes=' + half + '-');
  ok(resumed.resumedFrom === half && fs.readFileSync(resumed.path).equals(MODEL_BYTES),
    'Range 續傳完成且內容正確');

  /* 伺服器忽略 Range 回 200：從頭重下不拼錯 */
  const ignoreDir = path.join(tmp, 'ignore');
  const dest3 = MM.localModelPath(ignoreDir, 'Qwen/Qwen2.5-7B-Instruct-GGUF',
    'qwen2.5-7b-instruct-q4_k_m.gguf');
  fs.mkdirSync(path.dirname(dest3), { recursive: true });
  fs.writeFileSync(dest3 + '.part', Buffer.alloc(half, 0xee)); /* 假的舊資料 */
  /* apiBase 帶 query 無法用；改以 fetchImpl 包裝加 ignoreRange */
  const ignoringFetch = (url, init) => fetch(url + '?ignoreRange=1', init);
  const redone = await MM.downloadModel({
    repoId: 'Qwen/Qwen2.5-7B-Instruct-GGUF',
    fileName: 'qwen2.5-7b-instruct-q4_k_m.gguf', dir: ignoreDir,
    apiBase: hf.base, fetchImpl: ignoringFetch
  });
  ok(redone.resumedFrom === 0 && fs.readFileSync(redone.path).equals(MODEL_BYTES),
    '伺服器回 200 時截斷重下、內容正確');

  /* ---------- 下載：取消後續傳 ---------- */
  slowDrip = true;
  const cancelDir = path.join(tmp, 'cancel');
  let sawProgress = false;
  const dlPromise = MM.downloadModel({
    id: 'dl-test-cancel',
    repoId: 'Qwen/Qwen2.5-7B-Instruct-GGUF',
    fileName: 'qwen2.5-7b-instruct-q4_k_m.gguf', dir: cancelDir, apiBase: hf.base,
    onProgress: p => { if (p.received > 0) sawProgress = true; }
  });
  await new Promise(r => setTimeout(r, 180));
  ok(MM.listActiveDownloads().some(d => d.id === 'dl-test-cancel'), '下載中可列出');
  ok(MM.cancelDownload('dl-test-cancel') === true, '取消下載');
  let cancelErr = null;
  try { await dlPromise; } catch (e) { cancelErr = e; }
  ok(cancelErr && cancelErr.code === 'cancelled' && sawProgress, '取消以 cancelled reject');
  const partPath = MM.localModelPath(cancelDir, 'Qwen/Qwen2.5-7B-Instruct-GGUF',
    'qwen2.5-7b-instruct-q4_k_m.gguf') + '.part';
  ok(fs.existsSync(partPath) && fs.statSync(partPath).size > 0 &&
     fs.statSync(partPath).size < MODEL_BYTES.length, '取消保留 .part 部分檔案');
  slowDrip = false;
  const finished = await MM.downloadModel({
    repoId: 'Qwen/Qwen2.5-7B-Instruct-GGUF',
    fileName: 'qwen2.5-7b-instruct-q4_k_m.gguf', dir: cancelDir, apiBase: hf.base
  });
  ok(finished.resumedFrom > 0 && fs.readFileSync(finished.path).equals(MODEL_BYTES),
    '取消後再下載自動續傳完成');

  /* ---------- gated / token ---------- */
  let gatedErr = null;
  try {
    await MM.downloadModel({ repoId: 'gated/Model-GGUF', fileName: 'model-q4_k_m.gguf',
      dir: path.join(tmp, 'gated'), apiBase: hf.base });
  } catch (e) { gatedErr = e; }
  ok(gatedErr && gatedErr.status === 401 && /gated/.test(gatedErr.message) &&
     /token/.test(gatedErr.message), 'gated 無 token 回清楚中文錯誤');
  const gatedOk = await MM.downloadModel({ repoId: 'gated/Model-GGUF',
    fileName: 'model-q4_k_m.gguf', dir: path.join(tmp, 'gated'),
    apiBase: hf.base, token: TOKEN });
  ok(fs.readFileSync(gatedOk.path).equals(MODEL_BYTES), 'gated 帶 token 下載成功');

  /* ---------- 本機列表 ---------- */
  const listed = MM.listLocalModels(modelsDir);
  ok(listed.length === 1 && !listed[0].partial && listed[0].size === MODEL_BYTES.length,
    'listLocalModels 列完整模型');
  const partialDir = path.join(tmp, 'partial');
  const pd = MM.localModelPath(partialDir, 'a/B', 'x-q4_k_m.gguf');
  fs.mkdirSync(path.dirname(pd), { recursive: true });
  fs.writeFileSync(pd + '.part', Buffer.alloc(1234));
  const partials = MM.listLocalModels(partialDir);
  ok(partials.length === 1 && partials[0].partial && partials[0].partSize === 1234,
    'listLocalModels 標記未完成 .part');
  ok(MM.listLocalModels(path.join(tmp, 'no-such')).length === 0, '資料夾不存在回空清單');

  /* ---------- llama-server 偵測 ---------- */
  const binDir = path.join(tmp, 'bin');
  fs.mkdirSync(binDir, { recursive: true });
  fs.writeFileSync(path.join(binDir, 'llama-server'), '#!/bin/sh\n');
  const detected = MM.detectLlamaServer({ env: { PATH: binDir }, platform: 'linux', bundledDir: '' });
  ok(detected.found && detected.path === path.join(binDir, 'llama-server'),
    'PATH 偵測 llama-server');
  ok(!MM.detectLlamaServer({ explicitPath: path.join(tmp, 'nope') }).found,
    '指定路徑不存在回 found=false');
  ok(!MM.detectLlamaServer({ env: { PATH: tmp }, platform: 'linux', bundledDir: '' }).found,
    'PATH 無 llama-server 回 found=false');

  /* ---------- llama-server 啟動 + 推論串接 ---------- */
  const llamaPort = await freePort();
  let llamaServer = null;
  const fakeSpawn = (cmd, args) => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.pid = 4242;
    child.spawnArgs = args;
    llamaServer = http.createServer((req, res) => {
      let body = '';
      req.on('data', d => { body += d; });
      req.on('end', () => {
        if (req.url === '/health') return jsonRes(res, 200, { status: 'ok' });
        if (req.url === '/v1/models') return jsonRes(res, 200, { data: [{ id: 'local' }] });
        if (req.url === '/v1/chat/completions') {
          const j = JSON.parse(body);
          assert(j.messages && j.messages.length >= 2);
          return jsonRes(res, 200, {
            choices: [{ message: { role: 'assistant', content: '主旨：本機模型總結成功。' } }]
          });
        }
        jsonRes(res, 404, {});
      });
    });
    llamaServer.listen(llamaPort, '127.0.0.1');
    child.kill = () => {
      if (llamaServer) llamaServer.close();
      setImmediate(() => child.emit('exit', 0));
      return true;
    };
    fakeSpawn.lastChild = child;
    return child;
  };
  const mgr = MM.createInferenceManager({ spawnImpl: fakeSpawn });
  const started = await mgr.start({
    kind: 'llama', modelPath: dl.path,
    serverPath: path.join(binDir, 'llama-server'),
    port: llamaPort, pollMs: 50, healthTimeoutMs: 10000
  });
  ok(started.running && started.kind === 'llama' && started.port === llamaPort,
    'llama-server 啟動並通過 health 檢查');
  ok(fakeSpawn.lastChild.spawnArgs.includes('--model') &&
     fakeSpawn.lastChild.spawnArgs.includes(dl.path) &&
     fakeSpawn.lastChild.spawnArgs.includes(String(llamaPort)),
    '以 --model/--port 啟動');
  ok(started.llmPrefs.llmEngine === 'llama' &&
     started.llmPrefs.llmLlamaUrl === 'http://localhost:' + llamaPort + '/v1' &&
     started.llmPrefs.llmLlamaModel === 'qwen2.5-7b-instruct-q4_k_m.gguf',
    '啟動後 llmPrefs 切到本機 /v1 端點');
  const cfg = Llm.normalizeConfig(Object.assign({ llmStream: false }, started.llmPrefs));
  ok(Llm.validateConfig(cfg) === null, '本機端點設定通過 validateConfig（免金鑰）');
  const summary = await Llm.summarize('這是一份測試文件，內容關於本機模型。', cfg,
    (messages, opts) => LlmNode.chat(cfg, messages, opts));
  ok(summary.text.includes('本機模型總結成功'), '總結經本機端點串接成功');
  const stopped = await mgr.stop();
  ok(!stopped.running && !mgr.status().running, '停止 llama-server');

  /* llama-server 不存在時清楚錯誤 */
  const mgr2 = MM.createInferenceManager({ spawnImpl: fakeSpawn });
  let noServerErr = null;
  try {
    await mgr2.start({ kind: 'llama', modelPath: dl.path,
      serverPath: path.join(tmp, 'no-llama-server'), port: llamaPort });
  } catch (e) { noServerErr = e; }
  ok(noServerErr && /llama-server/.test(noServerErr.message), '找不到 llama-server 回清楚錯誤');

  /* ---------- Ollama probe/pull/run 串接 ---------- */
  let ollamaHasModel = false;
  const ollamaReqs = [];
  const ollama = await startServer((req, res, body) => {
    ollamaReqs.push({ method: req.method, url: req.url, body });
    if (req.url === '/api/tags')
      return jsonRes(res, 200, { models: ollamaHasModel ? [{ name: 'qwen2.5:7b' }] : [] });
    if (req.url === '/api/pull') {
      ollamaHasModel = true;
      const lines = [
        JSON.stringify({ status: 'pulling manifest' }),
        JSON.stringify({ status: 'downloading', completed: 50, total: 100 }),
        JSON.stringify({ status: 'success' })
      ].join('\n') + '\n';
      res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
      return res.end(lines);
    }
    if (req.url === '/api/generate') return jsonRes(res, 200, { done: true });
    if (req.url === '/api/chat')
      return jsonRes(res, 200, { message: { role: 'assistant', content: 'Ollama 譯文' }, done: true });
    jsonRes(res, 404, {});
  });
  const probe = await MM.probeOllama({ ollamaUrl: ollama.base });
  ok(probe.running && probe.models.length === 0, 'probeOllama 偵測執行中');
  const mgr3 = MM.createInferenceManager();
  const pullProgress = [];
  const ollamaStarted = await mgr3.start({
    kind: 'ollama', ollamaModel: 'qwen2.5:7b', ollamaUrl: ollama.base,
    onProgress: p => pullProgress.push(p)
  });
  ok(ollamaReqs.some(r => r.url === '/api/pull'), '模型不存在時自動 pull');
  ok(pullProgress.some(p => p.percent === 50), 'pull 進度回報');
  ok(ollamaReqs.some(r => r.url === '/api/generate' && /keep_alive/.test(r.body)),
    'pull 後載入模型（generate keep_alive）');
  ok(ollamaStarted.llmPrefs.llmEngine === 'ollama' &&
     ollamaStarted.llmPrefs.llmOllamaUrl === ollama.base &&
     ollamaStarted.llmPrefs.llmOllamaModel === 'qwen2.5:7b',
    'Ollama 啟動後 llmPrefs 切換');
  const ocfg = Llm.normalizeConfig(Object.assign({ llmStream: false }, ollamaStarted.llmPrefs));
  const translated = await Llm.translate('Hello world', ocfg,
    (messages, opts) => LlmNode.chat(ocfg, messages, opts));
  ok(translated.text === 'Ollama 譯文', '翻譯經 Ollama 端點串接成功');
  await mgr3.stop();
  ok(ollamaReqs.some(r => r.url === '/api/generate' && /"keep_alive":0/.test(r.body)),
    '停止時卸載 Ollama 模型');

  const deadPort = await freePort();
  const mgr4 = MM.createInferenceManager();
  let ollamaErr = null;
  try {
    await mgr4.start({ kind: 'ollama', ollamaModel: 'qwen2.5:7b',
      ollamaUrl: 'http://127.0.0.1:' + deadPort });
  } catch (e) { ollamaErr = e; }
  ok(ollamaErr && /Ollama/.test(ollamaErr.message) && /ollama serve/.test(ollamaErr.message),
    'Ollama 未執行回安裝/啟動指引');

  const full = await mgr.fullStatus({ ollamaUrl: ollama.base,
    serverPath: path.join(binDir, 'llama-server') });
  ok(full.ollama.running && full.llamaServer.found && !full.inference.running,
    'fullStatus 綜合狀態');

  /* ---------- 接線靜態檢查 ---------- */
  const root = path.join(__dirname, '..');
  const read = rel => fs.readFileSync(path.join(root, rel), 'utf8');
  ok(read('src/renderer/index.html').includes('<script type="module" src="model-manager.js"></script>'),
    'index.html 載入 model-manager.js');
  for (const name of ['hfSearch', 'hfFiles', 'modelDownload', 'modelCancel',
    'modelList', 'modelStart', 'modelStop', 'modelStatus', 'onModelDownloadProgress']) {
    ok(read('src/preload.js').includes(name), 'preload api ' + name);
    ok(read('src/renderer/bridge.js').includes(name), 'bridge 對映 ' + name);
  }
  for (const ch of ['model-search', 'model-files', 'model-download', 'model-cancel',
    'model-list', 'model-start', 'model-stop', 'model-status'])
    ok(read('src/main.js').includes("'" + ch + "'"), 'main IPC ' + ch);
  const commands = read('src-tauri/src/commands.rs');
  const lib = read('src-tauri/src/lib.rs');
  for (const name of ['hf_search', 'hf_files', 'model_download', 'model_cancel',
    'model_list', 'model_start', 'model_stop', 'model_status']) {
    ok(commands.includes('pub fn ' + name) || commands.includes('pub async fn ' + name),
      'Tauri command ' + name);
    ok(lib.includes('commands::' + name), 'lib.rs 註冊 ' + name);
  }
  ok(read('ENGINE.md').includes('llama.cpp'), 'ENGINE.md 含 llama.cpp 評估');

  hf.server.close();
  ollama.server.close();
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log('\nv11 模型管理器測試通過 ' + passed + ' 項');
})().catch(e => { console.error(e); process.exit(1); });
