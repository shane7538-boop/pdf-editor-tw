/* #28 regression：AI 對話「停止生成」真正中止 HTTP 請求＋對話歷史上限。
   - 真實本機 HTTP server（llama SSE）：串流中 abort，server 必須看到
     連線關閉，client 拋 chat-aborted，停止後不再累積 delta。
   - mock fetch（API）：signal 確實傳給 fetch；預先 abort 不發請求；
     非串流等待中 abort 也中止。
   - 歷史上限：保留 system＋最近 30 則／16000 字，從最舊丟棄，
     孤兒 assistant 一併丟棄，單則超長送出時截斷有界。 */
const assert = require('assert');
const fs = require('fs');
const http = require('http');
const path = require('path');
const Llm = require('../src/llm-core.js');
const LlmNode = require('../src/llm-node.js');

let passed = 0;
function ok(cond, name) { assert(cond, name); passed++; console.log('ok -', name); }
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

(async () => {
  /* ---------- 歷史上限（llm-core） ---------- */
  ok(Llm.CHAT_HISTORY_MAX_MESSAGES === 30 && Llm.CHAT_HISTORY_MAX_CHARS === 16000,
    '歷史上限常數明確：最近 30 則／16000 字');
  const hist100 = Array.from({ length: 100 }, (_, i) => ({
    role: i % 2 ? 'assistant' : 'user', content: '訊息' + i
  }));
  const built = Llm.buildChatMessages(hist100, '文件內容', 'zh-TW');
  ok(built.messages[0].role === 'system' &&
     built.messages[0].content.includes('文件內容'),
    'system（含文件上下文）永遠保留');
  ok(built.messages.length === 31 && built.historyDropped === 70,
    '100 則歷史只送最近 30 則，丟棄 70 則');
  ok(built.messages[1].content === '訊息70' &&
     built.messages[built.messages.length - 1].content === '訊息99',
    '保留的是最近訊息且順序正確');
  ok(built.messages[0].content.includes('歷史已達上限'),
    'system 註明歷史已截斷（不假裝記得全部）');

  /* 字元上限：每則 4000 字，總量壓到 16000 以內 */
  const longHist = Array.from({ length: 10 }, (_, i) => ({
    role: i % 2 ? 'assistant' : 'user', content: ('字' + i).repeat(2000)
  }));
  const trimmedLong = Llm.trimChatHistory(longHist, { truncateOversize: true });
  ok(trimmedLong.chars <= Llm.CHAT_HISTORY_MAX_CHARS && trimmedLong.dropped > 0,
    '字元上限生效：保留 ' + trimmedLong.history.length + ' 則共 ' +
    trimmedLong.chars + ' 字');
  ok(trimmedLong.history[trimmedLong.history.length - 1].content ===
     longHist[longHist.length - 1].content,
    '字元截斷保留最後一則完整內容');

  /* 孤兒 assistant：丟棄後開頭不能是沒有問題的回答 */
  const orphan = Llm.trimChatHistory([
    { role: 'user', content: '舊問題' },
    { role: 'assistant', content: '舊回答' },
    { role: 'user', content: '新問題' },
    { role: 'assistant', content: '新回答' }
  ], { maxMessages: 3 });
  ok(orphan.history.length === 2 && orphan.history[0].content === '新問題',
    '丟棄後孤兒 assistant 一併丟棄');

  /* 單則超長：送出截斷有界；儲存修剪不改寫內容 */
  const huge = [{ role: 'user', content: '問'.repeat(50000) }];
  const hugeBuilt = Llm.buildChatMessages(huge, '', 'zh-TW');
  ok(hugeBuilt.historyChars <= Llm.CHAT_HISTORY_MAX_CHARS &&
     hugeBuilt.historyTruncated === true &&
     hugeBuilt.messages[1].content.includes('歷史過長已截斷'),
    '單則超長送出時截斷至上限並註明');
  const hugeStored = Llm.trimChatHistory(huge);
  ok(hugeStored.history[0].content.length === 50000,
    '儲存修剪不改寫保留訊息內容');

  /* 未達上限不動 */
  const small = Llm.buildChatMessages(
    [{ role: 'user', content: '你好' }], '', 'zh-TW');
  ok(small.historyDropped === 0 && small.messages.length === 2,
    '未達上限歷史完整送出');

  /* ---------- 真實 server：llama SSE 串流中 abort ---------- */
  let serverSawClose = false;
  let serverFinished = false;
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', d => { body += d; });
    req.on('end', () => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write('data: ' + JSON.stringify(
        { choices: [{ delta: { content: '第一段' } }] }) + '\n\n');
      const timer = setInterval(() => {
        res.write('data: ' + JSON.stringify(
          { choices: [{ delta: { content: '後續' } }] }) + '\n\n');
      }, 30);
      res.on('close', () => {
        clearInterval(timer);
        if (!serverFinished) serverSawClose = true;
      });
      setTimeout(() => {
        serverFinished = true;
        clearInterval(timer);
        try { res.end('data: [DONE]\n\n'); } catch (e) { /* 已斷線 */ }
      }, 5000).unref();
    });
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const llamaCfg = Llm.normalizeConfig({
    llmEngine: 'llama',
    llmLlamaUrl: 'http://127.0.0.1:' + server.address().port + '/v1',
    llmLlamaModel: 'test-model'
  });
  const controller = new AbortController();
  const deltas = [];
  const started = Date.now();
  let abortErr = null;
  try {
    await LlmNode.chat(llamaCfg, [{ role: 'user', content: 'hi' }], {
      signal: controller.signal,
      onDelta: (d) => { deltas.push(d); controller.abort(); }
    });
  } catch (e) { abortErr = e; }
  const elapsed = Date.now() - started;
  await sleep(150);
  ok(abortErr && Llm.isChatAbortedError(abortErr) &&
     abortErr.code === 'chat-aborted',
    '串流中停止拋 chat-aborted（與一般失敗區分）');
  ok(deltas.join('') === '第一段', '停止後不再累積 delta：' + deltas.join(''));
  ok(elapsed < 3000, '停止後立即結束，不等後端跑完（' + elapsed + 'ms）');
  ok(serverSawClose && !serverFinished,
    'server 看到連線被關閉（請求確實中止，後端停止生成）');
  server.closeAllConnections && server.closeAllConnections();
  await new Promise(r => server.close(r));

  /* ---------- mock fetch（API）：signal 傳遞與預先中止 ---------- */
  const apiCfg = Llm.normalizeConfig({
    llmEngine: 'api', llmApiBaseUrl: 'http://127.0.0.1:9/v1',
    llmApiKey: 'test-key', llmApiModel: 'test-model'
  });
  let fetchCalls = 0;
  let seenSignal = null;
  const preAborted = new AbortController();
  preAborted.abort();
  let preErr = null;
  try {
    await LlmNode.chat(apiCfg, [{ role: 'user', content: 'hi' }], {
      signal: preAborted.signal,
      fetchImpl: async () => { fetchCalls++; throw new Error('不應被呼叫'); }
    });
  } catch (e) { preErr = e; }
  ok(fetchCalls === 0 && Llm.isChatAbortedError(preErr),
    '預先停止時完全不發 HTTP 請求');

  /* 串流 body 等待中 abort：mock body 依 signal 拋 AbortError，
     如同真實 fetch；驗證 signal 有傳入且停止後 delta 不再累積 */
  const streamController = new AbortController();
  const streamDeltas = [];
  let streamErr = null;
  const mockFetch = async (url, init) => {
    fetchCalls++;
    seenSignal = init.signal;
    const enc = new TextEncoder();
    async function* body() {
      yield enc.encode('data: ' + JSON.stringify(
        { choices: [{ delta: { content: '甲' } }] }) + '\n\n');
      await new Promise((resolve, reject) => {
        init.signal.addEventListener('abort', () => {
          const e = new Error('aborted'); e.name = 'AbortError';
          reject(e);
        }, { once: true });
      });
      yield enc.encode('data: ' + JSON.stringify(
        { choices: [{ delta: { content: '乙' } }] }) + '\n\n');
    }
    return {
      ok: true, status: 200,
      headers: { get: () => 'text/event-stream' },
      body: body()
    };
  };
  try {
    await LlmNode.chat(apiCfg, [{ role: 'user', content: 'hi' }], {
      signal: streamController.signal,
      fetchImpl: mockFetch,
      onDelta: (d) => { streamDeltas.push(d); streamController.abort(); }
    });
  } catch (e) { streamErr = e; }
  ok(seenSignal && typeof seenSignal.addEventListener === 'function' &&
     seenSignal.aborted === true,
    'AbortSignal 確實傳給 fetch 且已觸發');
  ok(Llm.isChatAbortedError(streamErr) && streamDeltas.join('') === '甲',
    'mock 串流停止後不再累積 delta');

  /* 非串流等待回應中 abort */
  const plainCfg = Llm.normalizeConfig({
    llmEngine: 'ollama', llmOllamaUrl: 'http://127.0.0.1:9',
    llmOllamaModel: 'test-model', llmStream: false
  });
  const plainController = new AbortController();
  let plainErr = null;
  const plainPromise = LlmNode.chat(plainCfg,
    [{ role: 'user', content: 'hi' }], {
      signal: plainController.signal,
      fetchImpl: (url, init) => new Promise((resolve, reject) => {
        init.signal.addEventListener('abort', () => {
          const e = new Error('aborted'); e.name = 'AbortError';
          reject(e);
        }, { once: true });
      })
    }).catch(e => { plainErr = e; });
  await sleep(20);
  plainController.abort();
  await plainPromise;
  ok(Llm.isChatAbortedError(plainErr), '非串流等待中停止也中止請求');

  /* 逾時不可誤報為使用者停止 */
  let timeoutErr = null;
  try {
    await LlmNode.chat(plainCfg, [{ role: 'user', content: 'hi' }], {
      timeoutMs: 30,
      fetchImpl: (url, init) => new Promise((resolve, reject) => {
        init.signal.addEventListener('abort', () => {
          const e = new Error('aborted'); e.name = 'AbortError';
          reject(e);
        }, { once: true });
      })
    });
  } catch (e) { timeoutErr = e; }
  ok(timeoutErr && !Llm.isChatAbortedError(timeoutErr),
    '逾時不誤報為使用者停止生成');

  /* 串流中逾時不可誤報為使用者停止（回歸）：逾時與使用者停止共用
     內部 AbortController，串流 body 因逾時中止同樣拋 AbortError；
     catch 必須先判 abortedByUser，逾時走一般失敗而非 chat-aborted。
     使用者 signal 全程未 abort，證明不是使用者按了停止。 */
  const streamTimeoutController = new AbortController();
  const streamTimeoutDeltas = [];
  let streamTimeoutErr = null;
  const streamTimeoutFetch = async (url, init) => {
    const enc = new TextEncoder();
    async function* body() {
      yield enc.encode('data: ' + JSON.stringify(
        { choices: [{ delta: { content: '甲' } }] }) + '\n\n');
      await new Promise((resolve, reject) => {
        init.signal.addEventListener('abort', () => {
          const e = new Error('aborted'); e.name = 'AbortError';
          reject(e);
        }, { once: true });
      });
      yield enc.encode('data: ' + JSON.stringify(
        { choices: [{ delta: { content: '乙' } }] }) + '\n\n');
    }
    return {
      ok: true, status: 200,
      headers: { get: () => 'text/event-stream' },
      body: body()
    };
  };
  try {
    await LlmNode.chat(apiCfg, [{ role: 'user', content: 'hi' }], {
      signal: streamTimeoutController.signal,
      timeoutMs: 30,
      fetchImpl: streamTimeoutFetch,
      onDelta: (d) => { streamTimeoutDeltas.push(d); }
    });
  } catch (e) { streamTimeoutErr = e; }
  ok(streamTimeoutErr && !Llm.isChatAbortedError(streamTimeoutErr) &&
     streamTimeoutErr.code !== 'chat-aborted' &&
     streamTimeoutController.signal.aborted === false,
    '串流中逾時不誤報為使用者停止生成（非 chat-aborted）');
  ok(streamTimeoutDeltas.join('') === '甲',
    '串流逾時前已收到 delta 保留、逾時後不再累積');

  /* ---------- 接線檢查（renderer/main/preload/bridge/Rust） ---------- */
  const root = path.join(__dirname, '..');
  const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
  const v10 = read('src/renderer/v10.js');
  ok(v10.includes('chatAbortController.abort()') &&
     v10.includes('llmChatCancel') &&
     v10.includes('trimStoredChatHistory'),
    'renderer 停止按鈕 abort＋通知後端＋歷史儲存上限');
  ok(read('src/main.js').includes("ipcMain.handle('llm-chat-cancel'") &&
     read('src/main.js').includes('llmChatControllers'),
    'Electron 主程序以 AbortController 中止 fetch');
  ok(read('src/preload.js').includes('llmChatCancel') &&
     read('src/renderer/bridge.js').includes('llm_chat_cancel'),
    'preload 與 Tauri bridge 都有取消通道');
  ok(read('src-tauri/src/commands.rs').includes('llm_chat_cancel') &&
     read('src-tauri/src/lib.rs').includes('commands::llm_chat_cancel') &&
     read('src-tauri/core-lib/src/llm.rs').includes('chat_cancellable'),
    'Tauri Rust 後端取消旗標＋command 已註冊');

  console.log('\n#28 AI 中止/歷史上限測試通過 ' + passed + ' 項');
})().catch(e => { console.error(e); process.exit(1); });
