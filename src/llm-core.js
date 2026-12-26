/* 繁中 PDF 編輯器 v10：LLM 共用核心規格（純邏輯，不碰 DOM/網路）。
   兩種引擎：
     api    = OpenAI 相容 API（使用者自填 base URL / 金鑰 / 模型名）
     ollama = 本機 Ollama 相容端點（預設 http://localhost:11434）
   實際 HTTP 傳輸由呼叫端注入 chatFn：
     Electron 版走主程序 IPC（src/llm-node.js，fetch + 串流）
     Tauri 版走 Rust 後端 command（src-tauri/core-lib，同規格實作）
   金鑰只存在本機設定檔；本檔任何錯誤訊息都不含金鑰（redactKey 保底）。 */
(function (global) {
  'use strict';

  var LANGUAGES = [
    ['zh-TW', '繁體中文（台灣用語）'],
    ['zh-CN', '簡體中文'],
    ['en', '英文'],
    ['ja', '日文'],
    ['ko', '韓文'],
    ['vi', '越南文'],
    ['th', '泰文'],
    ['id', '印尼文'],
    ['fr', '法文'],
    ['de', '德文'],
    ['es', '西班牙文'],
    ['ru', '俄文']
  ];
  function languageLabel(code) {
    for (var i = 0; i < LANGUAGES.length; i++)
      if (LANGUAGES[i][0] === code) return LANGUAGES[i][1];
    return code || '繁體中文（台灣用語）';
  }

  var DEFAULTS = {
    engine: 'ollama',
    apiBaseUrl: 'https://api.openai.com/v1',
    apiKey: '',
    apiModel: '',
    ollamaUrl: 'http://localhost:11434',
    ollamaModel: '',
    llamaUrl: 'http://localhost:8080/v1',
    llamaModel: '',
    targetLang: 'zh-TW',
    chatLang: 'zh-TW',
    chunkChars: 6000,
    stream: true,
    reasoningEffort: '',
    maxTokens: 0
  };

  /* 從偏好設定（llm* 欄位）或同名物件正規化出設定。 */
  function normalizeConfig(prefs) {
    prefs = prefs || {};
    var get = function (k, prefKey) {
      var v = prefs[prefKey] !== undefined ? prefs[prefKey] : prefs[k];
      return v === undefined || v === null ? DEFAULTS[k] : v;
    };
    var cfg = {
      engine: ['api','llama'].indexOf(get('engine', 'llmEngine')) >= 0 ? get('engine', 'llmEngine') : 'ollama',
      apiBaseUrl: String(get('apiBaseUrl', 'llmApiBaseUrl') || '').trim().replace(/\/+$/, ''),
      apiKey: String(get('apiKey', 'llmApiKey') || '').trim(),
      apiModel: String(get('apiModel', 'llmApiModel') || '').trim(),
      ollamaUrl: String(get('ollamaUrl', 'llmOllamaUrl') || '').trim().replace(/\/+$/, ''),
      ollamaModel: String(get('ollamaModel', 'llmOllamaModel') || '').trim(),
      llamaUrl: String(get('llamaUrl', 'llmLlamaUrl') || '').trim().replace(/\/+$/, ''),
      llamaModel: String(get('llamaModel', 'llmLlamaModel') || '').trim(),
      targetLang: String(get('targetLang', 'llmTargetLang') || 'zh-TW'),
      chatLang: String(get('chatLang', 'llmChatLang') || 'zh-TW'),
      chunkChars: Math.max(1000, Math.min(60000,
        parseInt(get('chunkChars', 'llmChunkChars'), 10) || DEFAULTS.chunkChars)),
      stream: get('stream', 'llmStream') !== false,
      /* #138 結構化任務（翻譯/Agent）可指定低思考強度：部分模型
         chat template 預設 xhigh 思考，整批翻譯會長時間無輸出；
         空字串=不送參數（一般對話維持模型預設）。 */
      reasoningEffort: ['none','low','medium','high','xhigh'].indexOf(
        String(get('reasoningEffort', 'llmReasoningEffort') || '').toLowerCase()) >= 0
        ? String(get('reasoningEffort', 'llmReasoningEffort')).toLowerCase() : '',
      maxTokens: Math.max(0, Math.min(32768,
        parseInt(get('maxTokens', 'llmMaxTokens'), 10) || 0))
    };
    return cfg;
  }

  /* 回傳中文錯誤字串；設定完整回 null。 */
  function validateConfig(cfg) {
    if (cfg.engine === 'api') {
      if (!cfg.apiBaseUrl) return '尚未填 API base URL。請到「偏好設定 → AI / LLM」填寫（例如 https://api.openai.com/v1）。';
      if (!/^https?:\/\//i.test(cfg.apiBaseUrl)) return 'API base URL 格式不對，需以 http:// 或 https:// 開頭。';
      if (!cfg.apiModel) return '尚未填 API 模型名。請到「偏好設定 → AI / LLM」填寫服務商提供的模型名稱。';
      var host = '';
      try { host = new URL(cfg.apiBaseUrl).hostname.toLowerCase(); } catch (e) { /* 格式已驗 */ }
      var loopback = host === 'localhost' || host === '127.0.0.1' || host === '::1';
      if (cfg.apiKey && /^http:\/\//i.test(cfg.apiBaseUrl) && !loopback)
        return 'API 金鑰不可經明文 HTTP 傳送到非本機端點，請改用 https://。';
      if (!cfg.apiKey && !loopback)
        return '尚未填 API 金鑰。請到「偏好設定 → AI / LLM」填寫（金鑰只存本機設定檔）。';
    } else if (cfg.engine === 'llama') {
      if (!cfg.llamaModel) return '尚未選擇 llama.cpp 模型。請在 AI 面板選內建 llama.cpp，下載 GGUF 模型後按「啟動」；還沒下載請先到模型管理下載。';
      if (!cfg.llamaUrl || !/^https?:\/\//i.test(cfg.llamaUrl)) return 'llama.cpp 端點網址格式不對（預設 http://localhost:8080/v1）。請在 AI 面板重新啟動 llama-server。';
    } else {
      if (!cfg.ollamaUrl) return '尚未填本機 Ollama 端點網址（預設 http://localhost:11434）。';
      if (!/^https?:\/\//i.test(cfg.ollamaUrl)) return 'Ollama 端點網址格式不對，需以 http:// 或 https:// 開頭。';
      if (!cfg.ollamaModel) return '尚未填 Ollama 模型名。請先在本機執行 ollama pull <模型名> 下載模型，再到「偏好設定 → AI / LLM」填模型名。';
    }
    return null;
  }

  function chatEndpoint(cfg) {
    if (cfg.engine === 'api') return cfg.apiBaseUrl + '/chat/completions';
    if (cfg.engine === 'llama') return cfg.llamaUrl + '/chat/completions';
    return cfg.ollamaUrl + '/api/chat';
  }
  function modelName(cfg) {
    return cfg.engine === 'api' ? cfg.apiModel : cfg.engine === 'llama' ? cfg.llamaModel : cfg.ollamaModel;
  }
  function buildChatBody(cfg, messages, stream) {
    var body = { model: modelName(cfg), messages: messages, stream: !!stream };
    /* #138 審查：max_tokens 也只送內建 llama.cpp。雲端 API 規格不一
       （部分新模型拒收 max_tokens、改用 max_completion_tokens，
       推理模型還會把思考 token 算進上限而截斷/回空），原本能用的
       雲端模型不能因本機防卡死參數被弄壞；雲端維持不送、由服務商預設。 */
    if (cfg.maxTokens > 0 && cfg.engine === 'llama')
      body.max_tokens = cfg.maxTokens;
    /* #138 只對內建 llama.cpp 送思考強度（雲端 API 參數規格不一，
       不亂送）：reasoning_effort 給支援該欄位的 template，
       chat_template_kwargs.enable_thinking 給 Qwen 類 template，
       兩者並送、互不衝突，未用到的變數 template 會忽略。 */
    if (cfg.engine === 'llama' && cfg.reasoningEffort) {
      body.reasoning_effort = cfg.reasoningEffort;
      body.chat_template_kwargs = { reasoning_effort: cfg.reasoningEffort };
      if (cfg.reasoningEffort === 'none' || cfg.reasoningEffort === 'low')
        body.chat_template_kwargs.enable_thinking = false;
    }
    return body;
  }

  /* 非串流回應解析：api -> choices[0].message.content；
     ollama -> message.content。解析不到回空字串。 */
  function parseChatResponse(engine, json) {
    if (!json || typeof json !== 'object') return '';
    if (engine === 'api' || engine === 'llama') {
      var c = json.choices && json.choices[0];
      if (c && c.message && typeof c.message.content === 'string') return c.message.content;
      if (c && typeof c.text === 'string') return c.text;
      return '';
    }
    if (json.message && typeof json.message.content === 'string') return json.message.content;
    if (typeof json.response === 'string') return json.response;
    return '';
  }

  /* 串流解析器：api 為 SSE（data: {...} / data: [DONE]），
     ollama 為 NDJSON（每行一個 JSON）。push 任意切塊字串，
     onDelta(deltaText) 逐段回呼；end() 回傳完整文字。 */
  function createStreamParser(engine, onDelta) {
    var buf = '', full = '';
    function emit(t) { if (t) { full += t; if (onDelta) onDelta(t); } }
    function handleLine(line) {
      line = line.trim();
      if (!line) return;
      if (engine === 'api' || engine === 'llama') {
        if (line.indexOf('data:') !== 0) return;
        var data = line.slice(5).trim();
        if (data === '[DONE]') return;
        var json;
        try { json = JSON.parse(data); } catch (e) { return; }
        var c = json.choices && json.choices[0];
        if (c && c.delta && typeof c.delta.content === 'string') emit(c.delta.content);
        else if (c && c.message && typeof c.message.content === 'string') emit(c.message.content);
      } else {
        var j;
        try { j = JSON.parse(line); } catch (e) { return; }
        if (j.message && typeof j.message.content === 'string') emit(j.message.content);
        else if (typeof j.response === 'string') emit(j.response);
      }
    }
    return {
      push: function (chunk) {
        buf += String(chunk || '');
        var idx;
        while ((idx = buf.indexOf('\n')) >= 0) {
          handleLine(buf.slice(0, idx));
          buf = buf.slice(idx + 1);
        }
      },
      end: function () { if (buf.trim()) handleLine(buf); buf = ''; return full; },
      text: function () { return full; }
    };
  }

  /* 段落感知分段：先以空行分段落累積，單段過長再以句號/換行硬切，
     保證每段 <= maxChars（除非單一無標點長串，仍硬切）。 */
  function chunkText(text, maxChars) {
    var max = Math.max(200, maxChars || DEFAULTS.chunkChars);
    var paras = String(text || '').replace(/\r\n/g, '\n').split(/\n{2,}/)
      .map(function (p) { return p.trim(); }).filter(Boolean);
    var chunks = [], cur = '';
    function flush() { if (cur.trim()) chunks.push(cur.trim()); cur = ''; }
    function addLong(p) {
      while (p.length > max) {
        var cut = -1;
        var window = p.slice(0, max);
        ['。', '！', '？', '. ', '\n', '；', ';'].forEach(function (sep) {
          var i = window.lastIndexOf(sep);
          if (i > cut) cut = i + sep.length;
        });
        if (cut < max * 0.4) cut = max;
        chunks.push(p.slice(0, cut).trim());
        p = p.slice(cut).trim();
      }
      if (p) cur = cur ? cur + '\n\n' + p : p;
    }
    paras.forEach(function (p) {
      if (p.length > max) { flush(); addLong(p); return; }
      if (cur && cur.length + 2 + p.length > max) flush();
      cur = cur ? cur + '\n\n' + p : p;
    });
    flush();
    return chunks;
  }

  function summarizeMessages(chunk, index, total, langCode) {
    var lang = languageLabel(langCode);
    var part = total > 1 ? '（這是文件第 ' + (index + 1) + ' / ' + total + ' 段，先只總結這一段）' : '';
    return [
      { role: 'system', content: '你是文件總結助理。請用' + lang + '寫出條理清楚的總結：先一句話主旨，再條列重點（每點一行，以「・」開頭），保留重要數字、日期、名稱與結論，不要加入原文沒有的資訊，不要寫開場白。' },
      { role: 'user', content: '請總結以下文件內容' + part + '：\n\n' + chunk }
    ];
  }
  function mergeSummaryMessages(partials, langCode) {
    var lang = languageLabel(langCode);
    return [
      { role: 'system', content: '你是文件總結助理。以下是同一份文件分段總結的結果，請用' + lang + '合併成一份完整總結：先一句話主旨，再條列重點（每點一行，以「・」開頭），去除重複，保留重要數字、日期、名稱與結論，不要寫開場白。' },
      { role: 'user', content: partials.map(function (p, i) {
        return '【第 ' + (i + 1) + ' 段總結】\n' + p;
      }).join('\n\n') }
    ];
  }
  function translateMessages(chunk, langCode) {
    var lang = languageLabel(langCode);
    return [
      { role: 'system', content: '你是專業翻譯。把使用者提供的文字翻譯成' + lang + '。保留原本的段落結構與換行（段落之間空一行），專有名詞、型號、數字與單位保持正確，不要加註解、不要寫開場白，只輸出譯文。' },
      { role: 'user', content: chunk }
    ];
  }

  /* chatFn(messages, {onDelta}) -> Promise<{text, backend}> 或直接回字串。
     onProgress({stage, index, total, message}) 進度回呼。 */
  function normalizeChatResult(r) {
    if (typeof r === 'string') return { text: r, backend: null };
    return { text: String((r && r.text) || ''), backend: (r && r.backend) || null };
  }

  async function summarize(text, cfg, chatFn, onProgress, onDelta) {
    var chunks = chunkText(text, cfg.chunkChars);
    if (!chunks.length) throw new Error('沒有可總結的文字（此文件/頁面可能沒有文字層，掃描檔請先做 OCR）。');
    var backend = null;
    var call = async function (messages, stage, index, total) {
      if (onProgress) onProgress({ stage: stage, index: index, total: total,
        message: stage === 'merge' ? '合併各段總結中…' :
          '總結第 ' + (index + 1) + ' / ' + total + ' 段…' });
      var r = normalizeChatResult(await chatFn(messages, { onDelta: onDelta }));
      if (r.backend) backend = r.backend;
      if (!r.text.trim()) throw new Error('模型沒有回傳內容，請確認模型名正確或換一個模型再試。');
      return r.text.trim();
    };
    if (chunks.length === 1) {
      var single = await call(summarizeMessages(chunks[0], 0, 1, cfg.targetLang), 'summarize', 0, 1);
      return { text: single, chunks: 1, backend: backend };
    }
    var partials = [];
    for (var i = 0; i < chunks.length; i++)
      partials.push(await call(summarizeMessages(chunks[i], i, chunks.length, cfg.targetLang),
        'summarize', i, chunks.length));
    /* 合併輸入太長時再分組逐層合併（最多 3 層，避免無限迴圈） */
    var level = 0;
    while (partials.length > 1 && level < 3) {
      var joined = partials.join('\n\n');
      if (joined.length <= cfg.chunkChars * 1.5 || partials.length === 2 && level === 2) {
        var merged = await call(mergeSummaryMessages(partials, cfg.targetLang), 'merge', 0, 1);
        return { text: merged, chunks: chunks.length, backend: backend };
      }
      var groups = [], cur = [];
      var curLen = 0;
      partials.forEach(function (p) {
        if (cur.length && curLen + p.length > cfg.chunkChars) { groups.push(cur); cur = []; curLen = 0; }
        cur.push(p); curLen += p.length;
      });
      if (cur.length) groups.push(cur);
      var next = [];
      for (var g = 0; g < groups.length; g++)
        next.push(groups[g].length === 1 ? groups[g][0]
          : await call(mergeSummaryMessages(groups[g], cfg.targetLang), 'merge', g, groups.length));
      partials = next; level++;
    }
    return { text: partials.join('\n\n'), chunks: chunks.length, backend: backend };
  }

  async function translate(text, cfg, chatFn, onProgress, onDelta) {
    var chunks = chunkText(text, cfg.chunkChars);
    if (!chunks.length) throw new Error('沒有可翻譯的文字（請先選取文字，或此頁沒有文字層，掃描檔請先做 OCR）。');
    var out = [], backend = null;
    for (var i = 0; i < chunks.length; i++) {
      if (onProgress) onProgress({ stage: 'translate', index: i, total: chunks.length,
        message: '翻譯第 ' + (i + 1) + ' / ' + chunks.length + ' 段…' });
      var r = normalizeChatResult(await chatFn(
        translateMessages(chunks[i], cfg.targetLang), { onDelta: onDelta }));
      if (r.backend) backend = r.backend;
      if (!r.text.trim()) throw new Error('模型沒有回傳譯文，請確認模型名正確或換一個模型再試。');
      out.push(r.text.trim());
    }
    return { text: out.join('\n\n'), chunks: chunks.length, backend: backend };
  }

  /* 金鑰保底遮罩：任何要顯示/記錄的字串先過這裡。 */
  function redactKey(text, apiKey) {
    var s = String(text == null ? '' : text);
    if (apiKey && apiKey.length >= 4) s = s.split(apiKey).join('***');
    return s.replace(/(Bearer\s+)[A-Za-z0-9._\-]{8,}/g, '$1***')
            .replace(/(sk-[A-Za-z0-9_\-]{8,})/g, '***');
  }

  /* ---------- 錯誤正規化（永遠不顯示 undefined） ----------
     錯誤形狀來源不一：Electron IPC reject Error（message 帶
     "Error invoking remote method 'x': Error: " 前綴）、Tauri invoke
     reject 純字串、Rust/Node 物件 {message|error|stderr|exitCode|code}、
     甚至 null/undefined。任何形狀都要還原成看得懂的真因文字。 */
  var VC_REDIST_URL = 'https://aka.ms/vs/17/release/vc_redist.x64.exe';
  var VC_MISSING_EXIT_CODES = [-1073741515, 3221225781]; /* 0xC0000135 STATUS_DLL_NOT_FOUND */

  function formatExitCode(code) {
    var n = typeof code === 'number' ? code : parseInt(code, 10);
    if (!isFinite(n)) return String(code);
    var hex = (n >>> 0).toString(16).toUpperCase();
    while (hex.length < 8) hex = '0' + hex;
    return n + '（0x' + hex + '）';
  }
  function cleanErrorText(s) {
    var t = String(s == null ? '' : s).trim();
    /* Electron IPC 包裝前綴不是真因，剝掉 */
    t = t.replace(/^Error invoking remote method '[^']*':\s*(Error:\s*)?/i, '');
    t = t.replace(/^Error:\s*/i, '');
    if (/^(undefined|null|\[object Object\])$/i.test(t)) return '';
    /* 訊息中夾帶的 undefined 一律換成看得懂的說法，介面永遠不顯示它 */
    t = t.replace(/\bundefined\b/g, '（後端未提供細節）');
    return t.trim();
  }
  /* normalizeError(err, fallback) -> 非空字串，永遠不含單獨的 undefined。
     exit code / signal / stderr / code 一併併入，讓真因看得見。 */
  function normalizeError(err, fallback, _depth) {
    if ((_depth || 0) > 4) return cleanErrorText(fallback) || '未知錯誤（後端沒有回傳錯誤細節）';
    var fb = cleanErrorText(fallback) || '未知錯誤（後端沒有回傳錯誤細節）';
    if (err == null) return fb;
    if (typeof err === 'string') return cleanErrorText(err) || fb;
    if (typeof err === 'number' || typeof err === 'boolean')
      return cleanErrorText(err) || fb;
    if (typeof err === 'object') {
      var parts = [];
      var main = cleanErrorText(err.message) || cleanErrorText(err.error) ||
        cleanErrorText(err.reason) || cleanErrorText(err.detail) ||
        cleanErrorText(err.stderr) || cleanErrorText(err.stdout);
      if (!main && err.error && typeof err.error === 'object')
        main = normalizeError(err.error, '', (_depth || 0) + 1);
      if (!main && err.cause && err.cause !== err)
        main = normalizeError(err.cause, '', (_depth || 0) + 1);
      if (main) parts.push(main);
      var exitCode = err.exitCode !== undefined ? err.exitCode
        : err.exit_code !== undefined ? err.exit_code : err.statusCode;
      if (exitCode !== undefined && exitCode !== null &&
          parts.join(' ').indexOf(String(exitCode)) < 0)
        parts.push('exit code ' + formatExitCode(exitCode));
      if (err.signal) parts.push('signal ' + err.signal);
      if (err.code && typeof err.code === 'string' &&
          parts.join(' ').indexOf(err.code) < 0)
        parts.push('錯誤碼 ' + err.code);
      var stderr = cleanErrorText(err.stderr);
      if (stderr && main && main.indexOf(stderr) < 0)
        parts.push('stderr：' + stderr.slice(-800));
      var joined = parts.join('；').trim();
      return joined || fb;
    }
    return fb;
  }
  /* 是否為缺 Microsoft VC++ runtime：Windows 載入器缺 DLL 的
     0xC0000135、或訊息明確指出 MSVCP140/VCRUNTIME140 等 DLL 缺失。
     後端固定附的「若提示缺 …」提醒句不算證據，先剝掉再判斷，
     避免每次啟動失敗都誤報缺 VC++。 */
  function isMissingVcRuntime(err) {
    var text = normalizeError(err, '');
    if (!text) return false;
    for (var i = 0; i < VC_MISSING_EXIT_CODES.length; i++)
      if (text.indexOf(String(VC_MISSING_EXIT_CODES[i])) >= 0) return true;
    if (/0xC0000135/i.test(text)) return true;
    if (/vc-runtime-missing|缺\s*(Microsoft\s*)?VC\+\+|缺少\s*(Microsoft\s*)?VC\+\+/i.test(text))
      return true;
    var stripped = text.replace(/若提示缺[^。]*。?/g, '');
    return /(缺|缺少|找不到|無法載入|載入失敗|cannot load|failed to load|not found|missing)[^\n]{0,60}(MSVCP140|VCRUNTIME140|VCOMP140|api-ms-win-crt)/i.test(stripped) ||
      /(MSVCP140|VCRUNTIME140|VCOMP140|api-ms-win-crt)[^\n]{0,60}(缺|找不到|無法載入|not found|missing|cannot load)/i.test(stripped);
  }
  /* llama 啟動失敗的完整說明（純文字版；介面另渲染可點連結）。
     缺 VC++ 時附官方下載連結與「安裝後重啟程式」指示。 */
  /* Windows exit code 解讀（負數為 NTSTATUS）：幫使用者/回報者看懂真因。 */
  var EXIT_CODE_MEANINGS = {
    '-1073741515': '找不到 DLL（STATUS_DLL_NOT_FOUND）：常見是缺 Microsoft VC++ ' +
      'runtime（x64 版），也可能是程式內建 DLL 遺失或被防毒軟體隔離',
    '-1073741701': 'DLL/執行檔架構不符或檔案損壞（STATUS_INVALID_IMAGE_FORMAT，' +
      '例如 x86/x64 混用）',
    '-1073741795': 'CPU 不支援該程式使用的指令（STATUS_ILLEGAL_INSTRUCTION，' +
      '可能是 ggml-cpu variant 與 CPU 不符）',
    '-1073741819': '程式存取違規崩潰（STATUS_ACCESS_VIOLATION，常見於 GPU/' +
      'Vulkan 驅動或模型檔損壞）',
    '-1073741502': 'DLL 初始化失敗（STATUS_DLL_INIT_FAILED，常見於驅動/' +
      'runtime 版本不符）'
  };
  function exitCodeMeaning(code) {
    return EXIT_CODE_MEANINGS[String(code)] || '';
  }
  function llamaStartErrorText(err) {
    var text = normalizeError(err, 'llama-server 啟動失敗（後端沒有回傳錯誤細節）');
    /* 後端只給十進位 exit code 時補十六進位與解讀 */
    var m = text.match(/exit(?: code)?\s+(-\d+)/);
    if (m && text.indexOf('0x') < 0) {
      var hex = formatExitCode(parseInt(m[1], 10));
      text = text.replace(m[0], 'exit code ' + hex);
    }
    if (m) {
      var meaning = exitCodeMeaning(m[1]);
      if (meaning && text.indexOf(meaning.slice(0, 12)) < 0)
        text += '。exit code 解讀：' + meaning + '。';
    }
    if (isMissingVcRuntime(err) || isMissingVcRuntime(text)) {
      if (text.indexOf(VC_REDIST_URL) < 0)
        text += '若尚未安裝，請下載安裝官方 Microsoft Visual C++ 2015-2022 ' +
          'x64 Redistributable（' + VC_REDIST_URL +
          '），安裝完成後重啟本程式再試；若已安裝 x64 版仍失敗，' +
          '請看上方缺檔檢查結果（內建 DLL 可能遺失/被隔離），' +
          '或按「複製錯誤詳情」回報。';
    }
    return text;
  }

  /* 把傳輸層錯誤翻成清楚的中文說明（含 Ollama 安裝指引）。 */
  function friendlyError(cfg, err) {
    var raw = redactKey(normalizeError(err, ''), cfg && cfg.apiKey);
    var status = err && err.status;
    /* #138 逾時要明說，不要誤報成連不上：模型可能還在載入、
       思考太久，或太大跑不動（例如 30B 模型塞不進顯存改走 CPU）。 */
    if ((err && err.code === 'llm-timeout') ||
        /timed out|timeout|逾時/i.test(raw))
      return '模型逾時沒有回完（已等超過上限）。可能原因：模型還在載入、' +
        '思考太久，或模型太大（顯存不足改走 CPU 會非常慢）。' +
        '請縮小翻譯範圍、換小一點的模型，或確認模型狀態顯示就緒後再試。' +
        '原始錯誤：' + raw;
    if (cfg && cfg.engine === 'ollama') {
      if (/ECONNREFUSED|fetch failed|Failed to fetch|NetworkError|連不上|connection refused/i.test(raw) || status === 0)
        return '連不上本機 Ollama（' + cfg.ollamaUrl + '）。請確認：1) 已安裝 Ollama（https://ollama.com 下載）；' +
          '2) Ollama 正在執行（Windows 工作列圖示，或終端機執行 ollama serve）；' +
          '3) 已下載模型（ollama pull ' + (cfg.ollamaModel || '<模型名>') + '）；' +
          '4) 偏好設定裡的端點網址正確。原始錯誤：' + raw;
      if (status === 404)
        return 'Ollama 回應 404：模型「' + cfg.ollamaModel + '」可能尚未下載，請先執行 ollama pull ' +
          cfg.ollamaModel + '，或確認模型名拼寫。原始訊息：' + raw;
    } else if (cfg && cfg.engine === 'llama') {
      if (/ECONNREFUSED|fetch failed|Failed to fetch|NetworkError|連不上|connection refused/i.test(raw) || status === 0)
        return '連不上內建 llama.cpp（' + cfg.llamaUrl + '）。llama-server 可能還沒啟動或已停止：請在 AI 面板選好已下載模型後按「啟動 llama.cpp」，等狀態顯示就緒再試。若啟動失敗提示缺 DLL，請下載安裝 Microsoft VC++ 2015-2022 x64 Redistributable（' + VC_REDIST_URL + '），安裝後重啟本程式再試。原始錯誤：' + raw;
      if (status === 404)
        return 'llama.cpp 回應 404：模型「' + cfg.llamaModel + '」可能與目前啟動的模型不同，請在 AI 面板重新啟動該模型。原始訊息：' + raw;
    } else if (cfg && cfg.engine === 'api') {
      if (status === 401 || status === 403)
        return 'API 驗證失敗（HTTP ' + status + '）：請確認 API 金鑰正確、未過期，且該金鑰有使用模型「' +
          cfg.apiModel + '」的權限。原始訊息：' + raw;
      if (status === 404)
        return 'API 回應 404：請確認 base URL（' + cfg.apiBaseUrl + '）與模型名「' + cfg.apiModel +
          '」正確（base URL 通常以 /v1 結尾）。原始訊息：' + raw;
      if (status === 429)
        return 'API 回應 429（請求太頻繁或額度用完）：請稍後再試，或檢查服務商額度。原始訊息：' + raw;
      if (/ECONNREFUSED|fetch failed|Failed to fetch|NetworkError|ENOTFOUND|ETIMEDOUT/i.test(raw))
        return '連不上 API 服務（' + cfg.apiBaseUrl + '）：請確認網路連線與 base URL 正確。原始錯誤：' + raw;
    }
    if (status) return 'LLM 服務回應錯誤（HTTP ' + status + '）：' + raw;
    return raw || 'LLM 呼叫失敗（未知錯誤）。';
  }

  /* ---------- #28 AI 對話歷史上限與中止判準 ----------
     策略（常數在此，renderer 儲存與送出共用同一套）：
     - system 訊息由 buildChatMessages 每次重組，永遠保留、不計入上限；
     - user/assistant 歷史最多保留最近 CHAT_HISTORY_MAX_MESSAGES 則
       且總字元數不超過 CHAT_HISTORY_MAX_CHARS，超過從最舊的開始丟棄；
     - 丟棄後若開頭剩孤兒 assistant（其 user 已被丟棄）一併丟棄，
       但最後一則（目前問題）永遠保留；
     - 送出時（truncateOversize）若保留的內容仍超字元上限（例如單則
       問題本身超長），由最舊保留訊息起截斷並加註明，確保送出量有界；
       儲存時不截斷內容，只丟棄舊訊息，畫面紀錄不被改寫。 */
  var CHAT_HISTORY_MAX_MESSAGES = 30;
  var CHAT_HISTORY_MAX_CHARS = 16000;
  var CHAT_ABORTED_CODE = 'chat-aborted';
  function chatAbortedError() {
    var e = new Error('已停止生成（' + CHAT_ABORTED_CODE + '）');
    e.name = 'AbortError';
    e.code = CHAT_ABORTED_CODE;
    return e;
  }
  function isChatAbortedError(err) {
    if (!err) return false;
    if (err.code === CHAT_ABORTED_CODE || err.name === 'AbortError') return true;
    var s = typeof err === 'string' ? err : String(err.message || err || '');
    return s.indexOf(CHAT_ABORTED_CODE) >= 0;
  }
  /* trimChatHistory(history, opts) -> {history, dropped, truncated, chars}
     opts: {maxMessages, maxChars, truncateOversize}。回新陣列，不改原陣列。 */
  function trimChatHistory(history, opts) {
    opts = opts || {};
    var maxMessages = Math.max(1, opts.maxMessages || CHAT_HISTORY_MAX_MESSAGES);
    var maxChars = Math.max(200, opts.maxChars || CHAT_HISTORY_MAX_CHARS);
    var kept = (history || []).filter(function (m) {
      return m && (m.role === 'user' || m.role === 'assistant') &&
        typeof m.content === 'string' && m.content.trim();
    }).map(function (m) { return { role: m.role, content: m.content }; });
    var validCount = kept.length;
    var chars = function () {
      return kept.reduce(function (n, m) { return n + m.content.length; }, 0);
    };
    while (kept.length > 1 &&
        (kept.length > maxMessages || chars() > maxChars))
      kept.shift();
    while (kept.length > 1 && kept[0].role === 'assistant') kept.shift();
    var truncated = false;
    if (opts.truncateOversize && chars() > maxChars) {
      var note = '\n…（歷史過長已截斷）';
      for (var i = 0; i < kept.length && chars() > maxChars; i++) {
        var over = chars() - maxChars;
        var cutTo = Math.max(0, kept[i].content.length - over - note.length);
        kept[i] = { role: kept[i].role,
          content: kept[i].content.slice(0, cutTo) + note };
        truncated = true;
      }
    }
    return { history: kept, dropped: validCount - kept.length,
      truncated: truncated, chars: chars() };
  }

  /* AI 對話：組多輪 messages。history=[{role,content}...]，
     contextText 為文件上下文（可空），過長截斷並在 system 註明。
     歷史依上方上限截斷（保留 system 與最近訊息），回傳
     historyDropped/historyTruncated 供介面誠實提示。 */
  function buildChatMessages(history, contextText, langCode, maxContextChars) {
    var lang = languageLabel(langCode);
    var max = Math.max(1000, maxContextChars || 12000);
    var ctx = String(contextText || '').trim();
    var truncated = ctx.length > max;
    if (truncated) ctx = ctx.slice(0, max);
    var system = '你是文件助理，請用' + lang + '回答。回答要根據對話與提供的文件內容；' +
      '文件沒有的資訊要明說不知道，不要編造。';
    if (ctx) system += '下方【文件內容】就是使用者目前開啟的文件（可能含 OCR 辨識文字），' +
      '直接根據它回答，不要要求使用者再提供文件。';
    if (ctx) system += '\n\n【文件內容' + (truncated ? '（過長已截斷）' : '') + '】\n' + ctx;
    var trimmed = trimChatHistory(history, { truncateOversize: true });
    if (trimmed.dropped > 0)
      system += '\n（對話歷史已達上限，僅保留最近 ' + trimmed.history.length +
        ' 則，更早的 ' + trimmed.dropped + ' 則未送出。）';
    var msgs = [{ role: 'system', content: system }];
    trimmed.history.forEach(function (m) { msgs.push(m); });
    return { messages: msgs, truncated: truncated, contextChars: ctx.length,
      historyDropped: trimmed.dropped,
      historyTruncated: trimmed.truncated,
      historyChars: trimmed.chars };
  }

  /* #72 視覺看圖：模型名是否多模態（與 model-manager 同判準） */
  function isVisionModelName(name) {
    return /gemma[-_ ]?[34]|llava|qwen[^ ]*vl|vision|minicpm[-_ ]?v|moondream|pixtral|internvl|smolvlm|[-_]e[24]b[-_]|gpt-4o|gpt-4\.1|gpt-5|claude|gemini/i
      .test(String(name || ''));
  }
  /* 把頁面圖片掛到最後一則 user 訊息：api/llama 用 OpenAI 多模態
     content 陣列（image_url data URI）；ollama 用 images 欄位（純 base64）。
     images=[dataUrl...]，回新陣列不改原 messages。 */
  function attachImages(messages, images, engine) {
    var imgs = (images || []).filter(function (s) {
      return typeof s === 'string' && s.indexOf('data:image/') === 0;
    });
    if (!imgs.length) return messages;
    var out = (messages || []).map(function (m) {
      return Object.assign({}, m);
    });
    for (var i = out.length - 1; i >= 0; i--) {
      if (out[i].role !== 'user') continue;
      if (engine === 'ollama') {
        out[i].images = imgs.map(function (s) {
          return s.replace(/^data:image\/[^;]+;base64,/, '');
        });
      } else {
        var parts = [{ type: 'text', text: String(out[i].content || '') }];
        imgs.forEach(function (s) {
          parts.push({ type: 'image_url', image_url: { url: s } });
        });
        out[i].content = parts;
      }
      break;
    }
    return out;
  }
  /* #72 文字層+版面座標：每行前綴 [x左% y上%]（頁面左上為原點，
     百分比），讓模型分辨欄位/表格位置。lines=[{text,x0,baseline}]，
     座標為 PDF pt（原點左下）。無座標時退回純文字。 */
  function layoutLinesText(lines, pageW, pageH) {
    var rows = (lines || []).filter(function (l) {
      return l && String(l.text || '').trim();
    });
    if (!pageW || !pageH || !rows.length ||
        typeof rows[0].x0 !== 'number' || typeof rows[0].baseline !== 'number')
      return rows.map(function (l) { return l.text; }).join('\n');
    var body = rows.map(function (l) {
      var x = Math.max(0, Math.min(100, Math.round(l.x0 / pageW * 100)));
      var y = Math.max(0, Math.min(100,
        Math.round((pageH - l.baseline) / pageH * 100)));
      return '[x' + x + '% y' + y + '%] ' + l.text;
    }).join('\n');
    return '（每行開頭 [x% y%] 為該行在頁面的位置，左上為原點，' +
      '可用來分辨欄位與表格對應關係）\n' + body;
  }


  /* #96 整份文件檢索：長文件不可只截斷前段（85 頁手冊問後段內容時
     AI 只看到目錄）。先以問題關鍵字（含中英同義詞）掃全份文件，
     把命中頁段落＋頁碼送進上下文；找不到誠實註明搜尋關鍵字。 */
  var SYNONYMS = [
    ['螺旋槳','propeller','propellers','props'],['更換','replace','replacement','remove','install','installation'],
    ['電池','battery','batteries'],['充電','charge','charging','charger'],['馬達','motor','motors'],
    ['遙控','controller','remote'],['相機','camera'],['熱成像','thermal'],['避障','obstacle avoidance','obstacle'],
    ['起飛','takeoff','take off','launch'],['降落','landing','land'],['返航','return to home','rth','return'],
    ['校準','calibrate','calibration'],['維護','maintenance'],['清潔','clean','cleaning'],
    ['韌體','firmware'],['更新','update','upgrade'],['記憶卡','sd card','microsd','storage'],
    ['儲存','storage','save'],['防水','water','waterproof','rain'],['風速','wind'],
    ['夜間','night','low light'],['追蹤','tracking','track','shadow'],['任務','mission','missions'],
    ['地圖','map','mapping'],['設定','settings','setup','configure'],['故障','troubleshooting','error','fault'],
    ['警告','warning','caution'],['安全','safety'],['槳葉','blade','blades'],['雲台','gimbal'],
    ['天線','antenna'],['訊號','signal'],['圖傳','video transmission','downlink'],
    ['高度','altitude','height'],['速度','speed','velocity'],['距離','distance','range'],
    ['溫度','temperature'],['重量','weight'],['尺寸','dimensions','size'],['規格','specifications','specs'],
    ['保固','warranty'],['維修','repair','service'],['拆卸','remove','disassemble'],
    ['安裝','install','installation','mount'],['檢查','inspect','inspection','check'],
    ['飛行','flight','fly','flying'],['無人機','drone','aircraft','vehicle'],
    ['地面站','ground station','controller'],['軟體','software','app'],['掃描','scan','scanning'],
    ['建模','3d scan','modeling'],['燈光','light','lights','beacon'],['喇叭','speaker'],
    ['麥克風','microphone'],['感測器','sensor','sensors'],['定位','gps','positioning'],
    ['指南針','compass'],['氣壓','barometer'],['陀螺儀','gyroscope','imu']
  ];
  function expandQueryTerms(question) {
    var q = String(question || '').toLowerCase();
    var terms = [];
    var add = function (t) { t = String(t || '').toLowerCase().trim();
      if (t && terms.indexOf(t) < 0) terms.push(t); };
    SYNONYMS.forEach(function (group) {
      var hit = group.some(function (w) { return q.indexOf(w.toLowerCase()) >= 0; });
      if (hit) group.forEach(add);
    });
    (q.match(/[a-z][a-z0-9_-]{2,}/g) || []).forEach(function (w) {
      if (!/^(the|and|for|how|what|where|when|which|with|from|this|that|page|please)$/.test(w)) add(w);
    });
    var zh = q.replace(/[^一-鿿]/g, '');
    var stop = '要如何怎麼哪個頁面看的了嗎呢請問什麼是這那在有沒有可以去到與和或及之於為以把被讓從對中上下裡外前後時會能應該需要想知道告訴我你他她它我們你們他們';
    for (var i = 0; i + 1 < zh.length; i++) {
      var bi = zh.slice(i, i + 2);
      if (stop.indexOf(bi[0]) < 0 && stop.indexOf(bi[1]) < 0) add(bi);
    }
    return terms;
  }
  function scorePageText(text, terms) {
    var low = String(text || '').toLowerCase();
    var score = 0, hits = [];
    (terms || []).forEach(function (t) {
      var idx = 0, count = 0;
      while (count < 8) {
        var at = low.indexOf(t, idx);
        if (at < 0) break;
        count++; idx = at + Math.max(1, t.length);
      }
      if (count) { hits.push(t); score += count * (t.length >= 4 ? 3 : t.length === 3 ? 2 : 1); }
    });
    return { score: score, hits: hits };
  }
  function snippetAround(text, terms, budget) {
    var s = String(text || '');
    if (s.length <= budget) return s;
    var low = s.toLowerCase(), best = -1;
    (terms || []).forEach(function (t) {
      var at = low.indexOf(t);
      if (at >= 0 && (best < 0 || at < best)) best = at;
    });
    if (best < 0) return s.slice(0, budget);
    var start = Math.max(0, best - Math.floor(budget * 0.35));
    var out = s.slice(start, start + budget);
    return (start > 0 ? '…（前略）\n' : '') + out +
      (start + budget < s.length ? '\n…（後略）' : '');
  }
  /* pageTexts=[{page:0-based,text}]；budget 字元上限。
     回 {text, hitPages:[1-based], terms, retrieved:bool} */
  function buildRetrievalContext(pageTexts, question, budget, docName) {
    var pages = (pageTexts || []).filter(function (p) { return p && String(p.text || '').trim(); });
    var max = Math.max(2000, budget || 12000);
    var terms = expandQueryTerms(question);
    var total = pages.reduce(function (n, p) { return n + p.text.length; }, 0);
    var header = docName ? '文件名稱：' + docName + '\n' : '';
    if (total <= max) {
      return { text: header + pages.map(function (p) {
          return '【第 ' + (p.page + 1) + ' 頁】\n' + p.text; }).join('\n\n'),
        hitPages: pages.map(function (p) { return p.page + 1; }),
        terms: terms, retrieved: false };
    }
    var scored = pages.map(function (p) {
      var r = scorePageText(p.text, terms);
      return { page: p.page, text: p.text, score: r.score, hits: r.hits };
    }).filter(function (p) { return p.score > 0; })
      .sort(function (a, b) { return b.score - a.score || a.page - b.page; });
    if (!scored.length) {
      var head = pages.slice(0, 3).map(function (p) {
        return '【第 ' + (p.page + 1) + ' 頁】\n' + snippetAround(p.text, terms, 1200);
      }).join('\n\n');
      return { text: header + '（整份文件共 ' + pages.length + ' 頁有文字，已用關鍵字「' +
          terms.join('、') + '」搜尋全份文件，沒有命中段落。以下僅附文件開頭供參考；' +
          '回答時必須誠實說明搜尋過這些關鍵字但未找到，不要只看目錄猜測。）\n\n' + head,
        hitPages: [], terms: terms, retrieved: true };
    }
    var picked = [], used = 0;
    for (var i = 0; i < scored.length && picked.length < 12; i++) {
      var per = Math.max(900, Math.floor(max / Math.min(6, scored.length)));
      var snip = snippetAround(scored[i].text, terms, per);
      if (used + snip.length > max && picked.length) continue;
      picked.push({ page: scored[i].page, text: snip, hits: scored[i].hits });
      used += snip.length;
      if (used >= max) break;
    }
    picked.sort(function (a, b) { return a.page - b.page; });
    var hitPages = picked.map(function (p) { return p.page + 1; });
    var text = header + '（整份文件共 ' + pages.length + ' 頁有文字，過長無法全送；' +
      '已用關鍵字「' + terms.join('、') + '」搜尋全份文件，' +
      '以下為最相關的命中頁段落：第 ' + hitPages.join('、') + ' 頁。' +
      '回答必須標明依據頁碼；若段落不足以回答，誠實說明已搜尋關鍵字與命中頁。）\n\n' +
      picked.map(function (p) {
        return '【第 ' + (p.page + 1) + ' 頁】（命中：' + p.hits.join('、') + '）\n' + p.text;
      }).join('\n\n');
    return { text: text, hitPages: hitPages, terms: terms, retrieved: true };
  }

  var api = {
    LANGUAGES: LANGUAGES, languageLabel: languageLabel, DEFAULTS: DEFAULTS,
    normalizeConfig: normalizeConfig, validateConfig: validateConfig,
    chatEndpoint: chatEndpoint, modelName: modelName, buildChatBody: buildChatBody,
    parseChatResponse: parseChatResponse, createStreamParser: createStreamParser,
    chunkText: chunkText, summarizeMessages: summarizeMessages,
    mergeSummaryMessages: mergeSummaryMessages, translateMessages: translateMessages,
    summarize: summarize, translate: translate,
    buildChatMessages: buildChatMessages,
    CHAT_HISTORY_MAX_MESSAGES: CHAT_HISTORY_MAX_MESSAGES,
    CHAT_HISTORY_MAX_CHARS: CHAT_HISTORY_MAX_CHARS,
    CHAT_ABORTED_CODE: CHAT_ABORTED_CODE,
    trimChatHistory: trimChatHistory,
    chatAbortedError: chatAbortedError,
    isChatAbortedError: isChatAbortedError,
    isVisionModelName: isVisionModelName, attachImages: attachImages,
    layoutLinesText: layoutLinesText,
    expandQueryTerms: expandQueryTerms, scorePageText: scorePageText,
    buildRetrievalContext: buildRetrievalContext,
    redactKey: redactKey, friendlyError: friendlyError,
    VC_REDIST_URL: VC_REDIST_URL, formatExitCode: formatExitCode,
    normalizeError: normalizeError, isMissingVcRuntime: isMissingVcRuntime,
    llamaStartErrorText: llamaStartErrorText, exitCodeMeaning: exitCodeMeaning
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.LlmCore = api;
})(typeof window !== 'undefined' ? window : globalThis);
