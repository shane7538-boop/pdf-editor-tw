/* 繁中 PDF 編輯器 v10：LLM HTTP 傳輸（Electron 主程序 / Node 測試共用）。
   Tauri 版由 Rust 後端（src-tauri/core-lib/src/llm.rs）同規格實作，
   前端經 invoke 呼叫；本檔是 Electron fallback 版傳輸層。
   金鑰只放在 Authorization 標頭送往使用者填的服務，不寫 log、
   不出現在錯誤訊息（llm-core redactKey 保底遮罩）。
   #28：opts.signal（AbortSignal）真正中止 HTTP 請求——signal 傳給
   fetch，串流讀取迴圈每段檢查，中止後不再回呼 delta，並以
   code='chat-aborted' 的 AbortError 拋出，讓呼叫端與一般失敗區分。
   逾時與外部中止共用同一個內部 AbortController。 */
'use strict';
const LlmCore = require('./llm-core.js');

/* chat(cfg, messages, {onDelta, fetchImpl, timeoutMs, signal})
   -> {text, backend:'js'}；失敗 throw Error（.status 為 HTTP 狀態碼，
   message 已翻成中文說明）；外部 signal 中止時 throw AbortError
   （code='chat-aborted'），且請求確實被 fetch 中止、連線關閉。
   cfg 需先經 LlmCore.normalizeConfig。 */
async function chat(cfg, messages, opts) {
  opts = opts || {};
  const invalid = LlmCore.validateConfig(cfg);
  if (invalid) throw new Error(invalid);
  const fetchImpl = opts.fetchImpl || globalThis.fetch;
  if (!fetchImpl) throw new Error('此環境沒有 fetch，無法呼叫 LLM 服務。');
  const external = opts.signal || null;
  if (external && external.aborted) throw LlmCore.chatAbortedError();
  const url = LlmCore.chatEndpoint(cfg);
  const headers = { 'Content-Type': 'application/json' };
  if (cfg.engine === 'api' && cfg.apiKey)
    headers.Authorization = 'Bearer ' + cfg.apiKey;
  const timeoutMs = opts.timeoutMs || 300000;
  /* 內部 controller 合併「外部中止」與「逾時」；abortedByUser 區分兩者，
     逾時仍走原本的連不上/逾時說明，使用者停止則回 chat-aborted。 */
  const controller = new AbortController();
  let abortedByUser = false;
  const onExternalAbort = () => { abortedByUser = true; controller.abort(); };
  if (external) external.addEventListener('abort', onExternalAbort, { once: true });
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; controller.abort(); }, timeoutMs);
  const throwIfAborted = () => {
    if (abortedByUser || (external && external.aborted))
      throw LlmCore.chatAbortedError();
  };
  const mapError = (e) => {
    if (abortedByUser || (external && external.aborted) ||
        LlmCore.isChatAbortedError(e) && abortedByUser)
      return LlmCore.chatAbortedError();
    const err = new Error(LlmCore.friendlyError(cfg,
      timedOut ? Object.assign(new Error('request timed out after ' +
        Math.round(timeoutMs / 1000) + 's'), { code: 'llm-timeout' }) : e));
    if (timedOut) err.code = 'llm-timeout';
    err.cause = e;
    return err;
  };
  try {
    let res;
    try {
      res = await fetchImpl(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(LlmCore.buildChatBody(cfg, messages, cfg.stream)),
        signal: controller.signal
      });
    } catch (e) { throw mapError(e); }
    throwIfAborted();
    if (!res.ok) {
      let bodyText = '';
      try { bodyText = await res.text(); } catch (e) { throwIfAborted(); /* ignore */ }
      throwIfAborted();
      let detail = bodyText.slice(0, 500);
      try {
        const j = JSON.parse(bodyText);
        detail = (j.error && (j.error.message || j.error)) || j.message || detail;
      } catch (e) { /* 非 JSON 錯誤內容，原樣截斷顯示 */ }
      const raw = new Error(String(detail || res.statusText || ''));
      raw.status = res.status;
      const err = new Error(LlmCore.friendlyError(cfg, raw));
      err.status = res.status;
      throw err;
    }
    const contentType = (res.headers && res.headers.get &&
      res.headers.get('content-type')) || '';
    const wantStream = cfg.stream && res.body &&
      !/application\/json/.test(contentType);
    if (wantStream) {
      /* 中止後 parser 不再 emit：onDelta 包一層檢查，迴圈每段也檢查；
         fetch 的 signal 中止會讓 body 迭代拋 AbortError 並關閉連線，
         後端（API/llama/Ollama）收到斷線即停止生成。 */
      const parser = LlmCore.createStreamParser(cfg.engine, (delta) => {
        if (abortedByUser || (external && external.aborted)) return;
        if (opts.onDelta) opts.onDelta(delta);
      });
      const decoder = new TextDecoder();
      try {
        for await (const chunk of res.body) {
          throwIfAborted();
          parser.push(decoder.decode(chunk, { stream: true }));
          throwIfAborted();
        }
        parser.push(decoder.decode());
      } catch (e) {
        /* 先判使用者停止：逾時與使用者停止共用內部 controller，串流
           body 因逾時被中止時同樣拋 AbortError，不能只看錯誤型別，
           否則逾時會誤報為使用者停止生成（chat-aborted）。 */
        if (abortedByUser || (external && external.aborted))
          throw LlmCore.chatAbortedError();
        throw mapError(e);
      }
      throwIfAborted();
      return { text: parser.end(), backend: 'js' };
    }
    let json;
    try { json = await res.json(); }
    catch (e) {
      throwIfAborted();
      if (controller.signal.aborted) throw mapError(e);
      /* 服務回了非 JSON（例如串流格式但標頭沒寫）：當串流文字再解析一次 */
      throw new Error('LLM 服務回應格式無法解析（非 JSON），請確認 base URL / 端點指向相容的 chat 介面。');
    }
    throwIfAborted();
    const text = LlmCore.parseChatResponse(cfg.engine, json);
    if (opts.onDelta && text) opts.onDelta(text);
    return { text, backend: 'js' };
  } finally {
    clearTimeout(timer);
    if (external) external.removeEventListener('abort', onExternalAbort);
  }
}

/* 連線測試：送一句短訊息確認引擎/模型可用。 */
async function testConnection(cfg, opts) {
  const r = await chat(cfg,
    [{ role: 'user', content: '請只回覆兩個字：正常' }],
    Object.assign({}, opts, { timeoutMs: (opts && opts.timeoutMs) || 60000 }));
  return { ok: true, reply: r.text.trim().slice(0, 100), backend: r.backend };
}

module.exports = { chat, testConnection };
