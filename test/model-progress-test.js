/* #138 本機模型翻譯整份文件無進度：低思考強度參數、輸出上限、
   逾時揭露、傳輸層逾時碼。執行：node test/model-progress-test.js */
'use strict';
const Llm = require('../src/llm-core.js');
const LlmNode = require('../src/llm-node.js');
let pass = 0, fail = 0;
const check = (n, ok, d) => { ok ? pass++ : fail++;
  console.log((ok ? 'PASS ' : 'FAIL ') + n + (d ? ' — ' + d : '')); };

(async () => {
  /* llama + low：reasoning_effort 與 chat_template_kwargs 並送，
     enable_thinking=false（Glimmer 預設 xhigh / Qwen 類 template） */
  const llama = Llm.normalizeConfig({ llmEngine: 'llama',
    llmLlamaModel: 'Muse-Glimmer-1.5-30B-INT4-Q4_K.gguf',
    llmReasoningEffort: 'low', llmMaxTokens: 2048 });
  const body = Llm.buildChatBody(llama, [{ role: 'user', content: 'hi' }], true);
  check('llama 送 reasoning_effort=low', body.reasoning_effort === 'low');
  check('llama 送 chat_template_kwargs',
    body.chat_template_kwargs.reasoning_effort === 'low' &&
    body.chat_template_kwargs.enable_thinking === false);
  check('llama 送 max_tokens 上限', body.max_tokens === 2048);
  check('串流開啟（心跳來源）', body.stream === true);

  /* 一般對話不指定：不送思考參數，維持模型預設 */
  const plain = Llm.normalizeConfig({ llmEngine: 'llama', llmLlamaModel: 'm' });
  const plainBody = Llm.buildChatBody(plain, [], true);
  check('未指定不送 reasoning 參數',
    !('reasoning_effort' in plainBody) && !('chat_template_kwargs' in plainBody) &&
    !('max_tokens' in plainBody));

  /* 雲端 API / Ollama 不亂送 llama 專屬參數 */
  const api = Llm.normalizeConfig({ llmEngine: 'api', llmApiModel: 'm',
    llmApiKey: 'k', llmReasoningEffort: 'low', llmMaxTokens: 100 });
  const apiBody = Llm.buildChatBody(api, [], true);
  /* #138 審查：雲端不送 max_tokens（部分新模型拒收/推理模型截斷），
     原本能用的雲端模型維持不送、由服務商預設 */
  check('api 不送 chat_template_kwargs/reasoning/max_tokens',
    !('chat_template_kwargs' in apiBody) &&
    !('reasoning_effort' in apiBody) && !('max_tokens' in apiBody));
  const ollama = Llm.normalizeConfig({ llmEngine: 'ollama',
    llmOllamaModel: 'm', llmReasoningEffort: 'low', llmMaxTokens: 100 });
  const ollamaBody = Llm.buildChatBody(ollama, [], true);
  check('ollama 不送 reasoning/max_tokens',
    !('reasoning_effort' in ollamaBody) && !('max_tokens' in ollamaBody));

  /* 白名單：亂填的值不送出 */
  const bad = Llm.normalizeConfig({ llmEngine: 'llama', llmLlamaModel: 'm',
    llmReasoningEffort: 'ultra; rm', llmMaxTokens: 999999 });
  check('reasoningEffort 白名單', bad.reasoningEffort === '');
  check('maxTokens 有上限', bad.maxTokens === 32768);

  /* 逾時錯誤明說，不誤報連不上 */
  const timeoutMsg = Llm.friendlyError(llama,
    Object.assign(new Error('request timed out after 300s'),
      { code: 'llm-timeout' }));
  check('逾時訊息明說模型逾時', timeoutMsg.includes('模型逾時沒有回完') &&
    timeoutMsg.includes('換小一點的模型'), timeoutMsg.slice(0, 60));

  /* 傳輸層：逾時真的中止 fetch 且錯誤碼為 llm-timeout
     （與使用者停止 chat-aborted 區分） */
  let fetchAborted = false;
  const hangingFetch = (url, opts) => new Promise((resolve, reject) => {
    opts.signal.addEventListener('abort', () => {
      fetchAborted = true;
      const e = new Error('The operation was aborted');
      e.name = 'AbortError';
      reject(e);
    });
  });
  let caught = null;
  try {
    await LlmNode.chat(llama, [{ role: 'user', content: 'hi' }],
      { fetchImpl: hangingFetch, timeoutMs: 50 });
  } catch (e) { caught = e; }
  check('逾時中止 fetch 連線', fetchAborted);
  check('逾時錯誤碼 llm-timeout 非使用者停止',
    caught && caught.code === 'llm-timeout' &&
    caught.message.includes('模型逾時'), caught && caught.message.slice(0, 60));

  /* 使用者停止仍是 chat-aborted（不被逾時邏輯誤報） */
  const ctl = new AbortController();
  const p = LlmNode.chat(llama, [{ role: 'user', content: 'hi' }],
    { fetchImpl: hangingFetch, timeoutMs: 60000, signal: ctl.signal })
    .catch(e => e);
  setTimeout(() => ctl.abort(), 20);
  const aborted = await p;
  check('使用者停止仍回 chat-aborted',
    Llm.isChatAbortedError(aborted) && aborted.code === 'chat-aborted');

  console.log(fail ? `FAIL ${fail}/${pass + fail}` : `ALL PASS ${pass}/${pass}`);
  process.exit(fail ? 1 : 0);
})();
