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
    ['es', '西班牙文']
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
    targetLang: 'zh-TW',
    chunkChars: 6000,
    stream: true
  };

  /* 從偏好設定（llm* 欄位）或同名物件正規化出設定。 */
  function normalizeConfig(prefs) {
    prefs = prefs || {};
    var get = function (k, prefKey) {
      var v = prefs[prefKey] !== undefined ? prefs[prefKey] : prefs[k];
      return v === undefined || v === null ? DEFAULTS[k] : v;
    };
    var cfg = {
      engine: get('engine', 'llmEngine') === 'api' ? 'api' : 'ollama',
      apiBaseUrl: String(get('apiBaseUrl', 'llmApiBaseUrl') || '').trim().replace(/\/+$/, ''),
      apiKey: String(get('apiKey', 'llmApiKey') || '').trim(),
      apiModel: String(get('apiModel', 'llmApiModel') || '').trim(),
      ollamaUrl: String(get('ollamaUrl', 'llmOllamaUrl') || '').trim().replace(/\/+$/, ''),
      ollamaModel: String(get('ollamaModel', 'llmOllamaModel') || '').trim(),
      targetLang: String(get('targetLang', 'llmTargetLang') || 'zh-TW'),
      chunkChars: Math.max(1000, Math.min(60000,
        parseInt(get('chunkChars', 'llmChunkChars'), 10) || DEFAULTS.chunkChars)),
      stream: get('stream', 'llmStream') !== false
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
    } else {
      if (!cfg.ollamaUrl) return '尚未填本機 Ollama 端點網址（預設 http://localhost:11434）。';
      if (!/^https?:\/\//i.test(cfg.ollamaUrl)) return 'Ollama 端點網址格式不對，需以 http:// 或 https:// 開頭。';
      if (!cfg.ollamaModel) return '尚未填 Ollama 模型名。請先在本機執行 ollama pull <模型名> 下載模型，再到「偏好設定 → AI / LLM」填模型名。';
    }
    return null;
  }

  function chatEndpoint(cfg) {
    return cfg.engine === 'api'
      ? cfg.apiBaseUrl + '/chat/completions'
      : cfg.ollamaUrl + '/api/chat';
  }
  function modelName(cfg) {
    return cfg.engine === 'api' ? cfg.apiModel : cfg.ollamaModel;
  }
  function buildChatBody(cfg, messages, stream) {
    return { model: modelName(cfg), messages: messages, stream: !!stream };
  }

  /* 非串流回應解析：api -> choices[0].message.content；
     ollama -> message.content。解析不到回空字串。 */
  function parseChatResponse(engine, json) {
    if (!json || typeof json !== 'object') return '';
    if (engine === 'api') {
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
      if (engine === 'api') {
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

  /* 把傳輸層錯誤翻成清楚的中文說明（含 Ollama 安裝指引）。 */
  function friendlyError(cfg, err) {
    var raw = redactKey(err && err.message ? err.message : String(err || ''), cfg && cfg.apiKey);
    var status = err && err.status;
    if (cfg && cfg.engine === 'ollama') {
      if (/ECONNREFUSED|fetch failed|Failed to fetch|NetworkError|連不上|connection refused/i.test(raw) || status === 0)
        return '連不上本機 Ollama（' + cfg.ollamaUrl + '）。請確認：1) 已安裝 Ollama（https://ollama.com 下載）；' +
          '2) Ollama 正在執行（Windows 工作列圖示，或終端機執行 ollama serve）；' +
          '3) 已下載模型（ollama pull ' + (cfg.ollamaModel || '<模型名>') + '）；' +
          '4) 偏好設定裡的端點網址正確。原始錯誤：' + raw;
      if (status === 404)
        return 'Ollama 回應 404：模型「' + cfg.ollamaModel + '」可能尚未下載，請先執行 ollama pull ' +
          cfg.ollamaModel + '，或確認模型名拼寫。原始訊息：' + raw;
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

  /* AI 對話：組多輪 messages。history=[{role,content}...]，
     contextText 為文件上下文（可空），過長截斷並在 system 註明。 */
  function buildChatMessages(history, contextText, langCode, maxContextChars) {
    var lang = languageLabel(langCode);
    var max = Math.max(1000, maxContextChars || 12000);
    var ctx = String(contextText || '').trim();
    var truncated = ctx.length > max;
    if (truncated) ctx = ctx.slice(0, max);
    var system = '你是文件助理，請用' + lang + '回答。回答要根據對話與提供的文件內容；' +
      '文件沒有的資訊要明說不知道，不要編造。';
    if (ctx) system += '\n\n【文件內容' + (truncated ? '（過長已截斷）' : '') + '】\n' + ctx;
    var msgs = [{ role: 'system', content: system }];
    (history || []).forEach(function (m) {
      if (m && (m.role === 'user' || m.role === 'assistant') &&
          typeof m.content === 'string' && m.content.trim())
        msgs.push({ role: m.role, content: m.content });
    });
    return { messages: msgs, truncated: truncated, contextChars: ctx.length };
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
    redactKey: redactKey, friendlyError: friendlyError
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.LlmCore = api;
})(typeof window !== 'undefined' ? window : globalThis);
