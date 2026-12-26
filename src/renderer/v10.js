/* 繁中 PDF 編輯器 v10 介面層：AI 分頁（文件總結/翻譯）、AI 結果面板、
   引擎狀態列。LLM 兩引擎：本機 Ollama / OpenAI 相容 API，設定在
   偏好設定「AI / LLM」分類。傳輸：Tauri 版走 Rust 後端 invoke，
   Electron 版走主程序 IPC（window.api.llmChat 介面相同，見 bridge.js）。
   純邏輯（分段/提示/合併）在 src/llm-core.js。 */
const B = window.AppBridge;
const Llm = window.LlmCore;
const $ = (s) => document.querySelector(s);
const esc = (s) => B.esc(s);
const VC_REDIST_URL = (Llm && Llm.VC_REDIST_URL) ||
  'https://aka.ms/vs/17/release/vc_redist.x64.exe';
/* 錯誤正規化：Tauri invoke 以純字串 reject 時直接讀 message 會變
   undefined——一律經 LlmCore.normalizeError 還原真因。 */
function errText(e, fallback) {
  if (Llm && Llm.normalizeError) return Llm.normalizeError(e, fallback);
  if (typeof e === 'string' && e.trim()) return e.trim();
  if (e && typeof e.message === 'string' && e.message.trim()) return e.message.trim();
  return fallback || '未知錯誤（後端沒有回傳錯誤細節）';
}
function needsVcHelp(e) {
  if (Llm && Llm.isMissingVcRuntime && Llm.isMissingVcRuntime(e)) return true;
  return /stderr 為空|沒有輸出任何訊息/.test(errText(e, ''));
}
function showAiVcHelp(show) {
  const el = $('#ai-vc-help');
  if (el) el.hidden = !show;
}
let lastAiErrorDetailText = '';
function showAiErrorDetail(err, modelName) {
  lastAiErrorDetailText = [
    '【繁中 PDF 編輯器 錯誤詳情】',
    '時間：' + new Date().toISOString(),
    '執行環境：' + (window.__APP_RUNTIME__ === 'tauri' ? 'Tauri' : 'Electron'),
    '項目：llama.cpp 啟動失敗',
    '模型：' + (modelName || ''),
    '錯誤：' + ((Llm && Llm.llamaStartErrorText) ? Llm.llamaStartErrorText(err) : errText(err))
  ].join('\n');
  const box = $('#ai-error-box'), pre = $('#ai-error-detail');
  if (pre) pre.textContent = lastAiErrorDetailText;
  if (box) box.hidden = false;
}
function setAiCurrentModel(name, state) {
  const nameEl = $('#ai-current-model'), badge = $('#ai-current-badge'),
    dot = $('#ai-llama-dot');
  if (nameEl) nameEl.textContent = name || '尚未啟動任何模型';
  if (badge) {
    badge.textContent = state === 'running' ? '使用中'
      : state === 'starting' ? '啟動中' : '未啟動';
    badge.className = 'mm-badge mm-badge-' + (state || 'idle');
  }
  if (dot) dot.className = 'mm-dot mm-dot-' + (state || 'idle');
  /* 上方一行狀態條與模型頁籤共用同一狀態來源，永遠一致 */
  const sDot = $('#ai-strip-dot'), sText = $('#ai-strip-text'), sBadge = $('#ai-strip-badge');
  if (sDot) sDot.className = 'mm-dot mm-dot-' + (state || 'idle');
  if (sText) sText.textContent = name ? '目前模型：' + name : '目前模型：尚未啟動';
  if (sText) sText.title = sText.textContent;
  if (sBadge) {
    sBadge.textContent = state === 'running' ? '使用中'
      : state === 'starting' ? '啟動中' : '未啟動';
    sBadge.className = 'mm-badge mm-badge-' + (state || 'idle');
  }
}

function llmConfig() {
  return Llm.normalizeConfig(B.store.prefs || {});
}
function engineDescription(cfg) {
  if (cfg.engine === 'api') return 'OpenAI 相容 API（' + (cfg.apiModel || '未填模型') + '）';
  if (cfg.engine === 'llama') return '內建 llama.cpp（' + (cfg.llamaModel || '未選模型') + '）';
  return '本機 Ollama（' + (cfg.ollamaModel || '未填模型') + '）';
}

/* ---------- AI 結果面板（左窗格） ---------- */
const rail = $('#side-tabs');
const sideBody = $('#side-body');
const aiRailBtn = document.createElement('button');
aiRailBtn.dataset.side = 'ai';
aiRailBtn.title = 'AI 結果面板（總結/翻譯）';
aiRailBtn.innerHTML = '<svg class="ic ic-rail" aria-hidden="true"><use href="#i-ai"/></svg><span>AI</span>';
aiRailBtn.addEventListener('click', () => openAiPane());
rail.appendChild(aiRailBtn);
const aiPane = document.createElement('div');
aiPane.id = 'side-ai';
aiPane.className = 'side-pane';
aiPane.innerHTML =
  '<div class="pad" id="ai-pane-body">' +
  /* wang 2026-12-25：模型狀態整塊改成頁籤，上方只留一行狀態條，
     其餘頁籤（總結/對話/Agent/翻譯取代）拿回全高顯示面積。 */
  '<div id="ai-status-strip">' +
  '<span class="mm-dot mm-dot-idle" id="ai-strip-dot" aria-hidden="true"></span>' +
  '<span id="ai-strip-text" title="目前模型：尚未啟動">目前模型：尚未啟動</span>' +
  '<span class="mm-badge mm-badge-idle" id="ai-strip-badge">未啟動</span>' +
  '<button type="button" id="ai-strip-open" title="開啟模型狀態頁籤（選引擎/模型、啟動/停止）">模型狀態 ›</button></div>' +
  '<div class="ai-tabs" role="tablist" aria-label="AI 結果功能">' +
  '<button type="button" role="tab" id="ai-tabbtn-model" data-ai-tab="model" aria-selected="false" aria-controls="ai-tab-model" class="ai-tab" tabindex="-1">模型狀態</button>' +
  '<button type="button" role="tab" id="ai-tabbtn-summary" data-ai-tab="summary" aria-selected="true" aria-controls="ai-tab-summary" class="ai-tab active">總結／翻譯</button>' +
  '<button type="button" role="tab" id="ai-tabbtn-chat" data-ai-tab="chat" aria-selected="false" aria-controls="ai-tab-chat" class="ai-tab" tabindex="-1">AI 對話</button>' +
  '<button type="button" role="tab" id="ai-tabbtn-agent" data-ai-tab="agent" aria-selected="false" aria-controls="ai-tab-agent" class="ai-tab" tabindex="-1">AI Agent</button>' +
  '<button type="button" role="tab" id="ai-tabbtn-translate" data-ai-tab="translate" aria-selected="false" aria-controls="ai-tab-translate" class="ai-tab" tabindex="-1">翻譯取代</button>' +
  '</div>' +
  '<section class="ai-tab-panel" role="tabpanel" id="ai-tab-model" aria-labelledby="ai-tabbtn-model" hidden>' +
  '<div id="ai-fixed-head">' +
  '<p class="hint ai-current-doc" id="ai-current-doc">目前文件：（未開啟）</p>' +
  '<div class="row"><label>AI 引擎</label><select id="ai-engine">' +
  '<option value="llama">內建 llama.cpp（本機 GGUF 模型）</option>' +
  '<option value="ollama">本機 Ollama</option>' +
  '<option value="api">OpenAI 相容 API</option></select></div>' +
  '<div id="ai-llama-box">' +
  '<div class="mm-status-card ai-llama-card" id="ai-llama-card">' +
  '<div class="mm-status-head"><span class="mm-dot mm-dot-idle" id="ai-llama-dot" aria-hidden="true"></span>' +
  '<div class="mm-status-current"><span class="hint">目前模型</span>' +
  '<b id="ai-current-model">尚未啟動任何模型</b></div>' +
  '<span class="mm-badge mm-badge-idle" id="ai-current-badge">未啟動</span></div>' +
  '<p class="hint" id="ai-llama-relation">下方選單是「已下載、準備啟動」的模型；' +
  '按「啟動 llama.cpp」成功後，才會成為目前模型（使用中）。</p></div>' +
  '<div class="row"><label>llama.cpp 模型</label>' +
  '<select id="ai-llama-model" style="flex:1;min-width:0"></select></div>' +
  '<div class="row" style="flex-wrap:wrap;gap:6px">' +
  '<button id="ai-llama-start">啟動 llama.cpp</button>' +
  '<button id="ai-llama-stop">停止</button></div>' +
  '<p class="hint" id="ai-llama-status"></p>' +
  '<div class="mm-vc-help" id="ai-vc-help" hidden>' +
  '<b>缺少 Microsoft VC++ runtime？</b>' +
  '<span>llama-server 需要 VC++ 2015-2022 x64 Redistributable 才能啟動。</span>' +
  '<a id="ai-vc-link" class="mm-vc-link" href="' + VC_REDIST_URL + '">' +
  '下載 Microsoft VC++ 2015-2022 x64 Redistributable（官方）</a>' +
  '<span>下載安裝完成後，請<b>重啟本程式</b>，再重新啟動模型。</span></div>' +
  '<div id="ai-error-box" class="mm-error-box" hidden>' +
  '<div class="mm-progress-head"><b>啟動失敗詳情</b>' +
  '<button id="ai-copy-error">複製錯誤詳情</button></div>' +
  '<pre id="ai-error-detail"></pre>' +
  '<p class="hint">把這段貼上回報，能直接看出真因（不含金鑰）。</p></div></div>' +
  '<p class="hint" id="ai-privacy"></p></div></section>' +
  '<section class="ai-tab-panel" role="tabpanel" id="ai-tab-summary" aria-labelledby="ai-tabbtn-summary">' +
  '<div class="row"><label>翻譯目標語言</label><select id="ai-lang">' +
  Llm.LANGUAGES.map(([code, label]) =>
    '<option value="' + code + '">' + esc(label) + '</option>').join('') +
  '</select></div>' +
  '<p class="hint" id="ai-progress"></p>' +
  '<textarea id="ai-result" rows="9" style="width:100%;height:42vh;min-height:180px" ' +
  'placeholder="AI 總結/翻譯結果會顯示在這裡（可直接編輯後再複製或存檔）"></textarea>' +
  '<div class="row" style="flex-wrap:wrap;gap:6px">' +
  '<button id="ai-copy">複製結果</button>' +
  '<button id="ai-to-note">存成註解</button>' +
  '<button id="ai-to-txt">存成新文件（.txt）</button>' +
  '</div>' +
  '<p class="hint">存成新文件為純文字 .txt（保留段落）；需要 PDF 時可把 .txt 拖回視窗轉換，或存成註解後另存 PDF。</p>' +
  '<p class="empty-state" id="ai-result-empty">尚無結果：先在 AI 分頁按「總結文件」或「翻譯本頁」，結果會出現在這裡。</p></section>' +
  '<section class="ai-tab-panel" role="tabpanel" id="ai-tab-chat" aria-labelledby="ai-tabbtn-chat" hidden>' +
  '<h3 class="ai-panel-title">AI 對話</h3>' +
  '<p class="hint" id="ai-chat-doc">目前文件：（未開啟）</p>' +
  '<label class="row" style="gap:6px"><input type="checkbox" id="ai-chat-ctx" checked>' +
  '<span>帶入文件內容作上下文</span></label>' +
  '<label class="row" style="gap:6px"><input type="checkbox" id="ai-vision" checked>' +
  '<span>視覺看圖（頁面轉圖片給多模態模型看版面/表格/圖章；無視覺模型自動退回文字/OCR）</span></label>' +
  '<label class="row" style="gap:6px"><input type="checkbox" id="ai-web-search">' +
  '<span>上網搜尋（即時查證，附來源引用；查詢字詞會送到搜尋服務）</span></label>' +
  '<div class="row"><label>上下文範圍</label><select id="ai-chat-scope">' +
  '<option value="page">目前頁</option><option value="selection">選取文字</option>' +
  '<option value="doc">整份文件（相關段落檢索）</option></select></div>' +
  '<div class="row"><label>回覆語言</label><select id="ai-chat-lang">' +
  Llm.LANGUAGES.map(([code, label]) =>
    '<option value="' + code + '">' + esc(label) + '</option>').join('') +
  '</select></div>' +
  '<div id="ai-chat-log" style="border:1px solid var(--border);border-radius:8px;' +
  'padding:8px;min-height:140px;max-height:52vh;overflow:auto;white-space:pre-wrap"></div>' +
  '<textarea id="ai-chat-input" rows="3" style="width:100%" ' +
  'placeholder="輸入問題，Enter 送出（Shift+Enter 換行）。例如：這頁的重點是什麼？"></textarea>' +
  '<div class="row" style="flex-wrap:wrap;gap:6px">' +
  '<button id="ai-chat-send">送出</button>' +
  '<button id="ai-chat-stop" disabled>停止生成</button>' +
  '<button id="ai-chat-clear">清除對話</button>' +
  '<button id="ai-chat-copy">複製回覆</button></div>' +
  '<p class="hint" id="ai-chat-status" role="status" aria-live="polite"></p></section>' +
  '<section class="ai-tab-panel" role="tabpanel" id="ai-tab-agent" aria-labelledby="ai-tabbtn-agent" hidden></section>' +
  '<section class="ai-tab-panel" role="tabpanel" id="ai-tab-translate" aria-labelledby="ai-tabbtn-translate" hidden></section>' +
  '</div>';
sideBody.appendChild(aiPane);
/* AI 結果 5 頁籤（模型狀態＋原 4 頁籤，排兩行）：切換只隱藏面板，內容/捲動/歷史都保留 */
let aiTabCurrent = 'summary';
const aiTabScroll = {};
function showAiTab(name) {
  const tabs = ['model', 'summary', 'chat', 'agent', 'translate'];
  if (!tabs.includes(name)) name = 'summary';
  aiTabScroll[aiTabCurrent] = aiPane.scrollTop;
  aiTabCurrent = name;
  document.querySelectorAll('[data-ai-tab]').forEach(btn => {
    const on = btn.dataset.aiTab === name;
    btn.classList.toggle('active', on);
    btn.setAttribute('aria-selected', on ? 'true' : 'false');
    btn.tabIndex = on ? 0 : -1;
  });
  tabs.forEach(t => {
    const panel = document.getElementById('ai-tab-' + t);
    if (panel) panel.hidden = t !== name;
  });
  aiPane.scrollTop = aiTabScroll[name] || 0;
}
document.querySelectorAll('[data-ai-tab]').forEach((btn, i, all) => {
  btn.addEventListener('click', () => showAiTab(btn.dataset.aiTab));
  btn.addEventListener('keydown', e => {
    if (!['ArrowRight', 'ArrowLeft', 'ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return;
    e.preventDefault();
    /* 兩行排版：第一行 3 個、第二行 2 個，上下鍵跳到另一行對應位置 */
    let n = e.key === 'Home' ? 0 : e.key === 'End' ? all.length - 1
      : e.key === 'ArrowDown' ? Math.min(i + 3, all.length - 1)
      : e.key === 'ArrowUp' ? Math.max(i - 3, 0)
      : (i + (e.key === 'ArrowRight' ? 1 : -1) + all.length) % all.length;
    showAiTab(all[n].dataset.aiTab);
    all[n].focus();
  });
});

$('#ai-strip-open').addEventListener('click', () => {
  showAiTab('model');
  const b = $('#ai-tabbtn-model'); if (b) b.focus();
});
let lastAiTitle = 'AI 結果';
function refreshPrivacyNote() {
  const cfg = llmConfig();
  const el = $('#ai-privacy');
  if (el) el.textContent = cfg.engine === 'api'
    ? '隱私提示：目前引擎為 OpenAI 相容 API，總結/翻譯時文件內容會送到你填的服務（' +
      (cfg.apiBaseUrl || '未填') + '）。機密文件請改用內建 llama.cpp 或本機 Ollama。'
    : cfg.engine === 'llama'
      ? '目前引擎為內建 llama.cpp，文件內容只在本機處理、不會外傳。'
      : '目前引擎為本機 Ollama，文件內容只在本機處理、不會外傳。';
  const eng = $('#ai-engine'); if (eng) eng.value = cfg.engine;
  const box = $('#ai-llama-box'); if (box) box.style.display = cfg.engine === 'llama' ? '' : 'none';
  if (cfg.engine !== 'llama') {
    const sText = $('#ai-strip-text'), sBadge = $('#ai-strip-badge'), sDot = $('#ai-strip-dot');
    if (sText) { sText.textContent = 'AI 引擎：' + engineDescription(cfg); sText.title = sText.textContent; }
    if (sBadge) { sBadge.textContent = '外部引擎'; sBadge.className = 'mm-badge mm-badge-idle'; }
    if (sDot) sDot.className = 'mm-dot mm-dot-idle';
  }
  const lang = $('#ai-lang');
  if (lang) lang.value = cfg.targetLang;
  const chatLang = $('#ai-chat-lang');
  if (chatLang) chatLang.value = cfg.chatLang || 'zh-TW';
}
function openAiPane() {
  if (B.disarmDrawingTool) B.disarmDrawingTool(); // #95 AI 功能解除繪圖工具
  document.querySelector('#sidebar').classList.remove('pane-collapsed');
  B.showSide('ai');
  $('#pane-title').textContent = 'AI 結果';
  refreshPrivacyNote();
  if (llmConfig().engine === 'llama') refreshLlamaBox();
}
function setProgress(msg) {
  const el = $('#ai-progress');
  if (el) {
    el.textContent = msg || '';
    el.classList.toggle('is-loading', /中|產生|辨識|搜尋/.test(msg || ''));
  }
  if (msg) B.status(msg);
}
function setResult(text, title) {
  lastAiTitle = title || 'AI 結果';
  const ta = $('#ai-result');
  if (ta) ta.value = text;
  const empty = $('#ai-result-empty');
  if (empty) empty.hidden = !!(text && text.trim());
  showAiTab('summary');
}
function resultText() {
  const ta = $('#ai-result');
  return ta ? ta.value.trim() : '';
}

$('#ai-copy').addEventListener('click', async () => {
  const t = resultText();
  if (!t) { B.status('AI 結果是空的，先做一次總結或翻譯'); return; }
  await window.api.clipboardText(t);
  B.status('已複製 AI 結果（' + t.length + ' 字）到剪貼簿');
});
$('#ai-to-note').addEventListener('click', () => {
  const t = resultText();
  if (!t) { B.status('AI 結果是空的，先做一次總結或翻譯'); return; }
  if (!B.needDoc()) return;
  B.addAnn({ type: 'note', text: lastAiTitle + '\n' + t,
    x: 48, y: 640, w: 320, h: 160, size: 12, color: '#7e57c2' });
  B.status('AI 結果已存成本頁註解（便利貼），另存 PDF 時一併輸出');
});
$('#ai-to-txt').addEventListener('click', async () => {
  const t = resultText();
  if (!t) { B.status('AI 結果是空的，先做一次總結或翻譯'); return; }
  const name = (B.defaultSaveName('') || '文件').replace(/\.pdf$/i, '') +
    '-' + lastAiTitle.replace(/[\\/:*?"<>|\s]/g, '') + '.txt';
  const saved = await window.api.saveFile(new TextEncoder().encode(t), name);
  B.status(saved ? 'AI 結果已存成新文件：' + saved : '已取消存檔');
});
async function savePrefs() {
  B.store.prefs = B.store.prefs || {};
  await window.api.storeSet({ prefs: B.store.prefs });
}
let llamaModels = [];
async function refreshLlamaBox() {
  const sel = $('#ai-llama-model'), st = $('#ai-llama-status');
  if (!sel || !window.api.modelList) return;
  try {
    const list = await window.api.modelList({ dir: (B.store.prefs || {}).modelDir || '' });
    llamaModels = (list.models || list || []).filter(m => !m.partial && !/(^|[/_-])(mmproj|dflash\d*|lora|adapter|imatrix|tokenizer|vocab)([/_.-]|$)/i.test(m.name) && !/^mtp[-_]/i.test(m.name));
    sel.innerHTML = llamaModels.length
      ? llamaModels.map((m, i) => '<option value="' + i + '">' + esc(m.name) + '</option>').join('')
      : '<option value="">（尚無已下載模型）</option>';
    const cur = (B.store.prefs || {}).llmLlamaModel;
    const idx = llamaModels.findIndex(m => m.name === cur);
    if (idx >= 0) sel.value = String(idx);
    const s = await window.api.modelStatus({ serverPath: (B.store.prefs || {}).llamaServerPath || '' });
    const inf = s.inference || {};
    applyInferenceStatus(inf);
  } catch (e) { if (st) st.textContent = 'llama.cpp 狀態讀取失敗：' + errText(e); }
}
/* 模型啟動狀態單一來源（wang 截圖兩處不一致）：後端 inference 是唯一真相，
   模型管理或 AI 面板任一處啟動/停止都廣播事件，兩處即時同步同一狀態。 */
function applyInferenceStatus(inf) {
  inf = inf || {};
  const sel = $('#ai-llama-model'), st = $('#ai-llama-status'), rel = $('#ai-llama-relation');
  if (inf.running && inf.kind === 'llama') {
    setAiCurrentModel(inf.model, 'running');
    const idx = llamaModels.findIndex(m => m.name === inf.model);
    if (sel && idx >= 0) sel.value = String(idx);
    if (rel) rel.textContent = '目前模型使用中，總結/翻譯/對話都用它。要換模型，先在選單選已下載模型再按「啟動 llama.cpp」。';
    if (st) st.textContent = 'llama.cpp 就緒：' + inf.model + '（http://localhost:' + (inf.port || 8080) + '/v1），總結/翻譯/對話可直接使用。';
  } else {
    setAiCurrentModel('', 'idle');
    if (rel) rel.textContent = llamaModels.length
      ? '下方選單是「已下載、準備啟動」的模型（目前選：' +
        (llamaModels[Number(sel && sel.value)] ? llamaModels[Number(sel.value)].name : '—') +
        '）；按「啟動 llama.cpp」成功後，才會成為目前模型（使用中）。'
      : '尚無已下載模型：到模型管理下載後，這裡就能選模型啟動。';
    if (st) st.textContent = llamaModels.length
      ? 'llama.cpp 尚未啟動：選好模型按「啟動 llama.cpp」，等就緒後即可總結/翻譯/對話。'
      : '尚無已下載 GGUF 模型：到上方 AI 功能列「AI 面板」群組的模型管理搜尋/下載模型後回來啟動。';
  }
}
window.addEventListener('model-inference-changed', (e) => {
  applyInferenceStatus(e.detail || {});
  refreshPrivacyNote();
});
$('#ai-llama-model').addEventListener('change', () => {
  const m = llamaModels[Number($('#ai-llama-model').value)];
  const rel = $('#ai-llama-relation');
  if (rel && m) rel.textContent = '已選待啟動模型（已下載）：' + m.name +
    '。按「啟動 llama.cpp」成功後，才會成為目前模型（使用中）。';
});
/* VC++ 連結走既有 openExternal bridge（Electron shell.openExternal /
   Tauri opener），preventDefault 避免 WebView 內導航吞掉點擊。 */
$('#ai-vc-link').addEventListener('click', async (ev) => {
  ev.preventDefault();
  try {
    await window.api.openExternal(VC_REDIST_URL);
    B.status('已開啟官方 VC++ 下載頁：下載安裝後請重啟本程式，再重新啟動模型。');
  } catch (e) {
    B.status('無法自動開啟下載連結（' + errText(e) + '），請手動開啟：' + VC_REDIST_URL);
  }
});
$('#ai-copy-error').addEventListener('click', async () => {
  if (!lastAiErrorDetailText) { B.status('目前沒有錯誤詳情可複製'); return; }
  try {
    await window.api.clipboardText(lastAiErrorDetailText);
    B.status('錯誤詳情已複製，貼上即可回報（不含金鑰）');
  } catch (e) {
    B.status('複製失敗（' + errText(e) + '），請手動選取錯誤詳情文字複製');
  }
});
$('#ai-engine').addEventListener('change', async (e) => {
  B.store.prefs = B.store.prefs || {};
  B.store.prefs.llmEngine = e.target.value;
  await savePrefs(); refreshPrivacyNote();
  if (e.target.value === 'llama') refreshLlamaBox();
  B.status('AI 引擎：' + engineDescription(llmConfig()));
});
$('#ai-llama-start').addEventListener('click', async () => {
  const st = $('#ai-llama-status');
  const m = llamaModels[Number($('#ai-llama-model').value)];
  if (!m) { if (st) st.textContent = '尚無已下載模型，請先到上方 AI 功能列「AI 面板」群組的模型管理下載 GGUF 模型。'; return; }
  if (st) st.textContent = '啟動 llama.cpp 載入 ' + m.name + ' 中（大模型可能需數十秒）…';
  setAiCurrentModel(m.name, 'starting');
  try {
    let auxChoice = {};
    try { auxChoice = JSON.parse(localStorage.getItem('auxChoice:' + m.path) || '{}'); } catch (e) {}
    const r = await window.api.modelStart({ kind: 'llama', modelPath: m.path,
      dir: (B.store.prefs || {}).modelDir || '',
      serverPath: (B.store.prefs || {}).llamaServerPath || '',
      port: (B.store.prefs || {}).llamaPort || 8080,
      mmprojPath: auxChoice.mmprojPath || '',
      draftPath: auxChoice.draftPath || '',
      loraPath: auxChoice.loraPath || '' });
    B.store.prefs = B.store.prefs || {};
    Object.assign(B.store.prefs, r.llmPrefs || { llmEngine: 'llama',
      llmLlamaUrl: 'http://localhost:' + (r.port || 8080) + '/v1', llmLlamaModel: m.name });
    await savePrefs(); refreshPrivacyNote(); await refreshLlamaBox();
    window.dispatchEvent(new CustomEvent('model-inference-changed',
      { detail: { running: true, kind: 'llama', model: m.name, port: r.port || 8080 } }));
    showAiVcHelp(false);
    B.status('內建 llama.cpp 已就緒：' + m.name);
  } catch (e) {
    /* 啟動失敗也要廣播實際狀態（成功/停止都有廣播，舊版唯獨失敗
       只改本面板，其他處如模型管理下方狀態會留舊模型）。先向後端
       查真相再廣播：舊模型若還活著就照實顯示，查不到才視為未啟動。
       廣播會觸發 applyInferenceStatus 改寫狀態文字，故失敗訊息放後面。 */
    let inf = { running: false };
    try {
      const s = await window.api.modelStatus({
        serverPath: (B.store.prefs || {}).llamaServerPath || '' });
      if (s && s.inference) inf = s.inference;
    } catch (_e) { /* 查不到就以未啟動廣播，與舊版 idle 顯示一致 */ }
    window.dispatchEvent(new CustomEvent('model-inference-changed',
      { detail: inf }));
    showAiVcHelp(needsVcHelp(e));
    showAiErrorDetail(e, m.name);
    showAiTab('model'); /* 錯誤詳情在模型頁籤裡，自動切過去才看得到 */
    if (st) st.textContent = 'llama.cpp 啟動失敗：' +
      ((Llm && Llm.llamaStartErrorText) ? Llm.llamaStartErrorText(e) : errText(e));
  }
});
$('#ai-llama-stop').addEventListener('click', async () => {
  try { await window.api.modelStop(); } catch (e) { /* ignore */ }
  showAiVcHelp(false);
  await refreshLlamaBox();
  window.dispatchEvent(new CustomEvent('model-inference-changed', { detail: { running: false } }));
  B.status('llama.cpp 已停止');
});
$('#ai-lang').addEventListener('change', async (e) => {
  B.store.prefs = B.store.prefs || {};
  B.store.prefs.llmTargetLang = e.target.value;
  await window.api.storeSet({ prefs: B.store.prefs });
  B.status('AI 翻譯目標語言：' + Llm.languageLabel(e.target.value));
});
$('#ai-chat-lang').addEventListener('change', async (e) => {
  B.store.prefs = B.store.prefs || {};
  B.store.prefs.llmChatLang = e.target.value;
  await window.api.storeSet({ prefs: B.store.prefs });
  B.status('AI 對話回覆語言：' + Llm.languageLabel(e.target.value));
});

/* ---------- LLM 呼叫（串流 delta 路由） ---------- */
let deltaSeq = 0;
const deltaHandlers = new Map();
if (window.api && window.api.onLlmDelta) {
  window.api.onLlmDelta(({ id, delta }) => {
    const fn = deltaHandlers.get(id);
    if (fn) fn(delta);
  });
}
/* #28 opts.signal（renderer AbortSignal）中止時，經 llmChatCancel 通知
   後端（Electron 主程序 AbortController / Tauri Rust 取消旗標）真正
   中止 HTTP 請求並關閉連線；後端回 {aborted:true} 或 signal 已中止時
   拋 chat-aborted，讓呼叫端保留已生成內容、不當一般失敗處理。 */
async function chatFn(cfg, messages, opts) {
  opts = opts || {};
  if (opts.signal && opts.signal.aborted) throw Llm.chatAbortedError();
  const id = 'llm-' + (++deltaSeq);
  if (opts.onDelta) deltaHandlers.set(id, (delta) => {
    if (opts.signal && opts.signal.aborted) return;
    opts.onDelta(delta);
  });
  /* #138 審查：無輸出時取消要真停。後端（尤其 Rust 阻塞式讀取）
     在收到下一個位元組前可能還沒回來，只通知後端取消會讓介面
     一直等到逾時；這裡同時 race 中止訊號，按取消立即結束等待，
     並通知後端關閉連線（後端回來的遲到結果直接丟棄）。 */
  let rejectAborted = null;
  const abortedPromise = new Promise((_, reject) => { rejectAborted = reject; });
  const onAbort = () => {
    deltaHandlers.delete(id);
    if (window.api && window.api.llmChatCancel)
      Promise.resolve(window.api.llmChatCancel(id)).catch(() => {});
    rejectAborted(Llm.chatAbortedError());
  };
  if (opts.signal) opts.signal.addEventListener('abort', onAbort, { once: true });
  try {
    /* 設定以 llm* 欄位傳給後端正規化；金鑰只經 IPC/invoke 到本機後端，
       再由後端放進 Authorization 標頭，不進 log。 */
    const r = await Promise.race([window.api.llmChat({
      id,
      config: {
        llmEngine: cfg.engine, llmApiBaseUrl: cfg.apiBaseUrl,
        llmApiKey: cfg.apiKey, llmApiModel: cfg.apiModel,
        llmOllamaUrl: cfg.ollamaUrl, llmOllamaModel: cfg.ollamaModel,
        llmLlamaUrl: cfg.llamaUrl, llmLlamaModel: cfg.llamaModel,
        llmTargetLang: cfg.targetLang, llmChunkChars: cfg.chunkChars,
        llmStream: cfg.stream,
        llmReasoningEffort: cfg.reasoningEffort || '',
        llmMaxTokens: cfg.maxTokens || 0
      },
      messages
    }), abortedPromise]);
    if ((r && r.aborted) || (opts.signal && opts.signal.aborted))
      throw Llm.chatAbortedError();
    return { text: r.text, backend: r.backend };
  } catch (e) {
    if ((opts.signal && opts.signal.aborted) || Llm.isChatAbortedError(e))
      throw Llm.chatAbortedError();
    throw e;
  } finally {
    if (opts.signal) opts.signal.removeEventListener('abort', onAbort);
    deltaHandlers.delete(id);
  }
}

/* ---------- 文字擷取 ---------- */
/* #72：掃描件無文字層時上下文不可空白送出——先用已 OCR 快取，
   沒有就自動 OCR 該頁（上限 10 頁避免整份掃描檔卡住），結果快取回
   extras.ocrText 供後續對話/搜尋重用。回傳 {text, ocrPages, scannedPages, note}。 */
const AI_OCR_PAGE_LIMIT = 10;
async function ocrPageForAi(i, onStatus) {
  const prefs = B.store.prefs || {};
  if (onStatus) onStatus('第 ' + (i + 1) + ' 頁沒有文字層（掃描件），自動 OCR 辨識中…');
  await window.api.ocrStart(prefs.ocrLang || 'chi_tra+eng');
  const dpi = Math.max(150, Math.min(300, prefs.ocrDpi || 300));
  const { canvas } = await B.renderPageToCanvas(B.pages[i], dpi / 72);
  const result = await window.api.ocrRecognize(canvas.toDataURL('image/png'));
  const text = ((result && result.text) || '').trim();
  if (text) {
    B.extras.ocrText = B.extras.ocrText || {};
    B.extras.ocrText[i] = text;
  }
  return text;
}
async function pagesTextInfo(from, to, onStatus) {
  const parts = [], pageTexts = [];
  let ocrPages = 0, scannedPages = 0, skipped = 0;
  const docName = (B.docs[B.activeDoc] && B.docs[B.activeDoc].name) ||
    (B.metadata && B.metadata.title) || '';
  for (let i = from; i <= to; i++) {
    const lines = await B.getTextLines(B.pages[i]).catch(() => []);
    /* #72 文字層帶版面座標，模型可分辨欄位/表格對應 */
    const vs = B.pageViewSize ? B.pageViewSize(B.pages[i]) : null;
    let text = Llm.layoutLinesText(lines, vs && vs.w, vs && vs.h).trim();
    const plainLen = lines.map(l => l.text).join('').trim().length;
    if (plainLen < 20) { text = ''; 
      scannedPages++;
      const cached = B.extras.ocrText && B.extras.ocrText[i];
      if (cached && cached.trim().length >= 20) { text = cached.trim(); ocrPages++; }
      else if (ocrPages < AI_OCR_PAGE_LIMIT) {
        try { text = await ocrPageForAi(i, onStatus); if (text) ocrPages++; }
        catch (e) { text = ''; }
      } else skipped++;
    }
    if (text) { parts.push('【第 ' + (i + 1) + ' 頁】\n' + text); pageTexts.push({ page: i, text }); }
  }
  const header = docName ? '文件名稱：' + docName + '\n' : '';
  const note = ocrPages
    ? '（其中 ' + ocrPages + ' 頁為掃描件，已自動 OCR 帶入）'
    : scannedPages && !parts.length
      ? '（掃描件 OCR 未取得文字）' : '';
  return { text: header + parts.join('\n\n'), pageTexts, docName,
    ocrPages, scannedPages, skipped, note };
}
async function pagesText(from, to, onStatus) {
  return (await pagesTextInfo(from, to, onStatus)).text;
}
function parseRange(input, total) {
  const m = String(input || '').trim().match(/^(\d+)\s*(?:[-–~]\s*(\d+))?$/);
  if (!m) return null;
  let a = parseInt(m[1], 10), b = m[2] ? parseInt(m[2], 10) : a;
  if (a > b) [a, b] = [b, a];
  a = Math.max(1, Math.min(total, a));
  b = Math.max(1, Math.min(total, b));
  return [a - 1, b - 1];
}

/* ---------- 執行總結/翻譯 ---------- */
let aiBusy = false;
async function runAi(kind, scopeLabel, getText) {
  if (aiBusy) { B.status('AI 正在處理中，請等目前這次完成'); return; }
  if (!B.needDoc()) return;
  const cfg = llmConfig();
  const langSel = $('#ai-lang');
  if (langSel && langSel.value) cfg.targetLang = langSel.value;
  const invalid = Llm.validateConfig(cfg);
  openAiPane();
  if (invalid) {
    setResult('', kind === 'summarize' ? 'AI 總結' : 'AI 翻譯');
    setProgress(invalid);
    return;
  }
  aiBusy = true;
  const title = (kind === 'summarize' ? 'AI 總結' : 'AI 翻譯') + '（' + scopeLabel + '）';
  try {
    setProgress('擷取文字中…');
    const text = await getText((m) => setProgress(m));
    if (!text || !text.trim())
      throw new Error('沒有可處理的文字：此範圍沒有文字層，自動 OCR 也未辨識出文字，請確認頁面清晰或先手動 OCR。');
    setResult('', title);
    let streamed = '';
    const onDelta = cfg.stream ? (delta) => {
      streamed += delta;
      const ta = $('#ai-result');
      if (ta) { ta.value = streamed; ta.scrollTop = ta.scrollHeight; }
    } : null;
    const onProgress = (p) => {
      setProgress(p.message + '（' + engineDescription(cfg) + '）');
      if (p.stage !== 'merge' && p.index > 0) streamed = '';
    };
    const fn = (messages, opts) => chatFn(cfg, messages, opts);
    let searchNote = '';
    if (kind === 'summarize' && $('#ai-web-search') && $('#ai-web-search').checked) {
      const query = text.split('\n').find(l => l.trim().length > 4) || scopeLabel;
      const search = await webSearchOrNote(query.slice(0, 120), null);
      if (Array.isArray(search) && search.length)
        searchNote = window.SearchCore.citationFooter(search);
      else if (search && search.error)
        searchNote = '\n\n（上網搜尋失敗：' + search.error + '，總結未經網路查證）';
      if (searchNote) setProgress('已上網搜尋比對，來源附在總結下方。');
    }
    const r = kind === 'summarize'
      ? await Llm.summarize(text, cfg, fn, onProgress, onDelta)
      : await Llm.translate(text, cfg, fn, onProgress, onDelta);
    setResult(r.text + searchNote, title);
    updateEngineLabel(r.backend);
    setProgress('完成：' + title + '，共 ' + r.chunks + ' 段，引擎 ' +
      engineDescription(cfg) + '，傳輸 ' +
      (r.backend === 'rust' ? 'Rust 後端' : 'JS（Electron 主程序）') + '。');
  } catch (e) {
    setProgress('AI 處理失敗：' + Llm.redactKey(errText(e), cfg.apiKey));
  } finally {
    aiBusy = false;
  }
}

/* ---------- AI 對話（v12.1） ---------- */
/* 對話歷史依文件分開（wang：跨文件混在一起）：換文件自動切換該文件歷史 */
const chatDocHistories = new Map();
let chatHistory = [];
let chatDocKey = null;
function loadChatDoc(key, name) {
  chatDocKey = key || null;
  chatHistory = (key && chatDocHistories.get(key)) || [];
  if (key) chatDocHistories.set(key, chatHistory);
  const label = $('#ai-chat-doc');
  if (label) label.textContent = '目前文件：' + (name || '（未開啟）') +
    '（對話歷史依文件分開）';
  renderChatLog();
}
window.addEventListener('pdf-doc-changed', (e) => {
  loadChatDoc(e.detail && e.detail.docId, e.detail && e.detail.name);
});
let chatBusy = false, chatStopFlag = false;
let chatAbortController = null;
/* #28 儲存的對話歷史同樣有上限（llm-core 常數：最近 30 則／16000 字，
   從最舊丟棄、不改寫保留內容）；就地修剪保持文件歷史陣列參照不變。
   回傳丟棄則數供狀態列提示。 */
function trimStoredChatHistory(hist) {
  const trimmed = Llm.trimChatHistory(hist);
  if (trimmed.dropped > 0)
    hist.splice(0, hist.length, ...trimmed.history);
  return trimmed.dropped;
}
function renderChatLog(streamingText) {
  const log = $('#ai-chat-log');
  if (!log) return;
  const lines = chatHistory.map(m =>
    (m.role === 'user' ? '你：' : 'AI：') + m.content);
  if (streamingText !== undefined) lines.push('AI：' + streamingText);
  log.textContent = lines.length ? lines.join('\n\n')
    : '尚無對話。勾選上下文後可直接問文件內容。';
  log.scrollTop = log.scrollHeight;
}
async function chatContextText(question, budget) {
  if (!$('#ai-chat-ctx').checked) return { text: '', note: '' };
  const scope = $('#ai-chat-scope').value;
  if (scope === 'selection') {
    if (!B.selection || !B.selection.text) throw new Error('尚未選取文字，請先拖曳選取，或改選「目前頁」。');
    return { text: B.selection.text, note: '' };
  }
  if (!B.needDoc()) return { text: '', note: '' };
  const info = scope === 'doc'
    ? await pagesTextInfo(0, B.pages.length - 1,
        (m) => { $('#ai-chat-status').textContent = m; })
    : await pagesTextInfo(B.current, B.current,
        (m) => { $('#ai-chat-status').textContent = m; });
  if (!info.text.replace(/^文件名稱：.*$/m, '').trim())
    throw new Error('已開啟的文件沒有文字層，自動 OCR 也未辨識出文字，' +
      'AI 無法讀取內容。請確認頁面清晰，或先用 OCR 功能辨識後再問。');
  if (scope === 'doc' && info.pageTexts && info.pageTexts.length) {
    // #96 整份文件：相關性檢索，不截斷前段；命中頁供狀態列與視覺看圖
    const r = Llm.buildRetrievalContext(info.pageTexts, question || '',
      Math.max(4000, (budget || 12000) - 800), info.docName);
    return { text: r.text, note: (info.note || '') +
        (r.retrieved
          ? '（整份檢索關鍵字：' + r.terms.join('、') + '；命中第 ' +
            (r.hitPages.length ? r.hitPages.join('、') : '無') + ' 頁）'
          : '（整份文件全文送入）'),
      hitPages: r.hitPages, terms: r.terms, retrieved: r.retrieved };
  }
  return info;
}
/* #72 視覺看圖：判斷目前引擎/模型能否看圖。
   api：模型名像多模態才送圖；ollama 同；llama：多模態模型且
   mmproj 已配對（同資料夾）才送圖，缺 mmproj 提示補下載並退回 OCR。
   回 {ok, note}。 */
async function visionCapability(cfg) {
  if (cfg.engine === 'api')
    return Llm.isVisionModelName(cfg.apiModel)
      ? { ok: true, note: '' }
      : { ok: false, note: '目前 API 模型「' + (cfg.apiModel || '未填') +
          '」看起來不是多模態，已退回文字/OCR 上下文；換視覺模型（如 gpt-4o、gemini）即可看圖。' };
  if (cfg.engine === 'ollama')
    return Llm.isVisionModelName(cfg.ollamaModel)
      ? { ok: true, note: '' }
      : { ok: false, note: '目前 Ollama 模型「' + (cfg.ollamaModel || '未填') +
          '」不是視覺模型，已退回文字/OCR；可 ollama pull llava 等視覺模型後再問。' };
  /* llama */
  const name = cfg.llamaModel || '';
  if (!Llm.isVisionModelName(name))
    return { ok: false, note: '目前 llama.cpp 模型「' + (name || '未選') +
      '」不是多模態，已退回文字/OCR；到模型管理下載視覺模型（系統會標註建議下載的 mmproj，下載後自行挑選）即可看圖。' };
  try {
    const list = await window.api.modelList({ dir: (B.store.prefs || {}).modelDir || '' });
    const models = list.models || list || [];
    const main = models.find(m => m.name === name);
    const dirOf = p => String(p || '').replace(/\\/g, '/').replace(/\/[^/]*$/, '');
    const paired = main && models.find(m => /mmproj/i.test(m.name) && !m.partial &&
      ((main.repoFolder && m.repoFolder === main.repoFolder) ||
       (main.path && m.path && dirOf(m.path) === dirOf(main.path))));
    if (!paired)
      return { ok: false, note: '多模態模型缺視覺 mmproj，無法看圖，已退回文字/OCR。' +
        '請到 AI 設定「AI / LLM」模型管理按「補下載視覺 mmproj」，下載後重新啟動模型。' };
    return { ok: true, note: '' };
  } catch (e) {
    return { ok: false, note: '視覺 mmproj 狀態檢查失敗（' + errText(e) + '），已退回文字/OCR。' };
  }
}
/* 頁面轉圖（JPEG，寬上限 1280px 控制傳輸量）。scope=page 只目前頁；
   doc 最多 3 頁（目前頁優先，其餘由第一頁起）。 */
async function visionPageImages(scope, hitPages) {
  const hits = (hitPages || []).map(p => p - 1).filter(i => i >= 0 && i < B.pages.length);
  let idxs = scope === 'doc'
    ? [...new Set([...hits, B.current, 0, 1, 2])].filter(i => i < B.pages.length).slice(0, 3)
    : [B.current];
  const imgs = [];
  for (const i of idxs) {
    const vs = B.pageViewSize(B.pages[i]);
    const scale = Math.min(200 / 72, 1280 / Math.max(1, vs.w));
    const { canvas } = await B.renderPageToCanvas(B.pages[i], scale);
    imgs.push(canvas.toDataURL('image/jpeg', 0.82));
  }
  return imgs;
}
async function webSearchOrNote(query, statusEl) {
  if (!$('#ai-web-search') || !$('#ai-web-search').checked) return null;
  const p = B.store.prefs || {};
  if (statusEl) statusEl.textContent = '上網搜尋中：「' + query.slice(0, 60) + '」…';
  try {
    const r = await window.api.webSearch({ query,
      apiUrl: p.searchApiUrl || '', apiKey: p.searchApiKey || '' });
    return r.results || [];
  } catch (e) {
    if (statusEl) statusEl.textContent = '上網搜尋失敗（' + errText(e) +
      '），以下回覆未經網路查證。';
    return { error: errText(e) };
  }
}
async function sendChat() {
  if (chatBusy) return;
  const input = $('#ai-chat-input');
  const q = input.value.trim();
  if (!q) return;
  const cfg = llmConfig();
  const invalid = Llm.validateConfig(cfg);
  const statusEl = $('#ai-chat-status');
  if (invalid) { statusEl.textContent = invalid; return; }
  chatBusy = true; chatStopFlag = false;
  chatAbortController = new AbortController();
  const abortSignal = chatAbortController.signal;
  const throwIfStopped = () => {
    if (chatStopFlag || abortSignal.aborted) throw Llm.chatAbortedError();
  };
  const hist = chatHistory; // 回覆寫回發問文件，換文件不串話
  const isCurrentHist = () => chatHistory === hist;
  $('#ai-chat-send').disabled = true;
  $('#ai-chat-stop').disabled = false;
  input.value = '';
  hist.push({ role: 'user', content: q });
  let historyDropped = trimStoredChatHistory(hist);
  if (isCurrentHist()) renderChatLog('');
  let streamed = '';
  try {
    const ctxInfo = await chatContextText(q, Math.max(4000, cfg.chunkChars * 2)); const ctx = ctxInfo.text;
    throwIfStopped();
    const search = await webSearchOrNote(q, statusEl);
    throwIfStopped();
    const searchCtx = Array.isArray(search) && search.length
      ? window.SearchCore.searchContext(search) : '';
    const chatLangSel = $('#ai-chat-lang');
    const built = Llm.buildChatMessages(hist,
      [searchCtx, ctx].filter(Boolean).join('\n\n'),
      (chatLangSel && chatLangSel.value) || cfg.chatLang || 'zh-TW',
      Math.max(4000, cfg.chunkChars * 2));
    /* #72 視覺看圖 */
    let visionNote = '', messages = built.messages;
    const scope = $('#ai-chat-scope').value;
    if ($('#ai-vision') && $('#ai-vision').checked &&
        $('#ai-chat-ctx').checked && scope !== 'selection' && B.pages.length) {
      const cap = await visionCapability(cfg);
      if (cap.ok) {
        try {
          statusEl.textContent = '頁面轉圖片給視覺模型看圖中…';
          const imgs = await visionPageImages(scope, ctxInfo.hitPages);
          messages = Llm.attachImages(built.messages, imgs, cfg.engine);
          visionNote = '（已附 ' + imgs.length + ' 頁圖片給視覺模型）';
        } catch (e) {
          visionNote = '（頁面轉圖失敗：' + errText(e) + '，退回文字/OCR）';
        }
      } else visionNote = '（' + cap.note + '）';
    }
    throwIfStopped();
    historyDropped += built.historyDropped || 0;
    const historyNote = historyDropped
      ? '（對話歷史已達上限，僅保留最近 ' + Llm.CHAT_HISTORY_MAX_MESSAGES +
        ' 則，已移除最舊 ' + historyDropped + ' 則）' : '';
    statusEl.textContent = '生成中（' + engineDescription(cfg) + '）' +
      (built.contextChars ? '，上下文 ' + built.contextChars + ' 字' +
        (built.truncated ? '（已截斷）' : '') + (ctxInfo.note || '') : '，未帶文件上下文') +
      visionNote + historyNote + '…';
    const onDelta = cfg.stream ? (delta) => {
      if (chatStopFlag || abortSignal.aborted) return;
      streamed += delta;
      if (isCurrentHist()) renderChatLog(streamed);
    } : null;
    let r;
    try {
      r = await chatFn(cfg, messages, { onDelta, signal: abortSignal });
    } catch (e) {
      /* 使用者停止：不走視覺退回重送，交外層保留已生成內容 */
      if (Llm.isChatAbortedError(e) || messages === built.messages) throw e;
      /* 視覺送圖被模型拒絕：退回純文字重送一次，不讓對話直接失敗 */
      statusEl.textContent = '視覺模型拒絕圖片（' + errText(e) +
        '），退回文字/OCR 重新送出…';
      streamed = '';
      r = await chatFn(cfg, built.messages, { onDelta, signal: abortSignal });
      visionNote = '（視覺看圖失敗，已退回文字/OCR）';
    }
    const reply = (r.text || streamed).trim();
    hist.push({ role: 'assistant',
      content: (search && search.error
          ? '（上網搜尋失敗：' + search.error + '，以下未經網路查證）\n' : '') +
        reply + (Array.isArray(search) && search.length
          ? window.SearchCore.citationFooter(search) : '') });
    historyDropped += trimStoredChatHistory(hist);
    if (isCurrentHist()) renderChatLog();
    statusEl.textContent =
      '完成（' + engineDescription(cfg) + '）' + (ctxInfo.note || '') + visionNote +
      (historyDropped
        ? '（對話歷史已達上限，僅保留最近 ' + Llm.CHAT_HISTORY_MAX_MESSAGES +
          ' 則，已移除最舊 ' + historyDropped + ' 則）' : '') + '。';
    updateEngineLabel(r.backend);
  } catch (e) {
    if (Llm.isChatAbortedError(e) || chatStopFlag) {
      /* 停止生成：請求已真正中止，保留已生成內容，UI 由 finally 復原 */
      hist.push({ role: 'assistant',
        content: (streamed.trim() ? streamed.trim() + '\n' : '') + '（已停止生成）' });
      trimStoredChatHistory(hist);
      if (isCurrentHist()) renderChatLog();
      statusEl.textContent = '已停止生成（請求已中止）。';
    } else {
      hist.push({ role: 'assistant',
        content: '（失敗：' + Llm.redactKey(errText(e), cfg.apiKey) + '）' });
      trimStoredChatHistory(hist);
      if (isCurrentHist()) renderChatLog();
      statusEl.textContent = '對話失敗，請確認引擎設定與模型是否已啟動。';
    }
  } finally {
    chatBusy = false;
    chatStopFlag = false;
    chatAbortController = null;
    $('#ai-chat-send').disabled = false;
    $('#ai-chat-stop').disabled = true;
  }
}
$('#ai-chat-send').addEventListener('click', sendChat);
$('#ai-chat-stop').addEventListener('click', () => {
  if (!chatBusy || chatStopFlag) return;
  chatStopFlag = true;
  $('#ai-chat-stop').disabled = true;
  $('#ai-chat-status').textContent = '停止中…（正在中止請求，已生成的內容會保留）';
  /* #28 真正中止：abort 經 chatFn 通知後端關閉 HTTP 連線 */
  if (chatAbortController) chatAbortController.abort();
});
$('#ai-chat-clear').addEventListener('click', () => {
  chatHistory.length = 0;
  renderChatLog();
  $('#ai-chat-status').textContent = '對話已清除。';
});
$('#ai-chat-copy').addEventListener('click', async () => {
  const last = [...chatHistory].reverse().find(m => m.role === 'assistant');
  if (!last) { B.status('尚無 AI 回覆可複製'); return; }
  await window.api.clipboardText(last.content);
  B.status('已複製 AI 回覆到剪貼簿');
});
$('#ai-chat-input').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendChat(); }
});
loadChatDoc(B.activeDocId, B.activeDocName);

/* ---------- 引擎狀態列 ---------- */
function updateEngineLabel(backend) {
  const el = $('#engine-label');
  if (!el) return;
  const runtime = window.__APP_RUNTIME__ === 'tauri' ? 'Tauri' : 'Electron';
  el.textContent = '引擎：' + runtime +
    (backend === 'rust' ? ' + Rust 後端'
      : backend === 'js' ? ' + JS 傳輸' : '');
}
async function refreshEngineLabel() {
  const el = $('#engine-label');
  if (!el) return;
  if (window.__APP_RUNTIME__ === 'tauri') {
    updateEngineLabel('rust');
    return;
  }
  let rustOk = false;
  try {
    const r = window.Engine && await window.Engine.rustPing();
    rustOk = !!(r && r.ok);
  } catch (e) { /* sidecar 不可用，走 JS */ }
  el.textContent = '引擎：Electron' + (rustOk ? ' + Rust 核心' : ' + JS');
}

window.addEventListener('text-selection-finished', (e) => {
  if (!window.__aiTranslatePending) return;
  const text = e.detail && e.detail.text;
  if (!text || !text.trim()) return;
  window.__aiTranslatePending = false;
  runAi('translate', '選取文字', async () => text);
});
/* ---------- 註冊動作 ---------- */
Object.assign(B.actions, {
  v10SummarizeDoc: () => runAi('summarize', '整份文件',
    (st) => pagesText(0, B.pages.length - 1, st)),
  v10SummarizeRange: async () => {
    if (!B.needDoc()) return;
    const ok = await B.showModal('AI 總結頁面範圍',
      '<div class="row"><label>頁面範圍</label>' +
      '<input id="v10-range" type="text" placeholder="例如 1-5 或 3" value="' +
      (B.current + 1) + '"></div>' +
      '<p class="hint">共 ' + B.pages.length + ' 頁；長範圍會自動分段總結再合併。</p>',
      '開始總結');
    if (!ok) return;
    const range = parseRange($('#v10-range').value, B.pages.length);
    if (!range) { B.status('頁面範圍格式不對，請輸入例如 1-5'); return; }
    runAi('summarize', '第 ' + (range[0] + 1) + '–' + (range[1] + 1) + ' 頁',
      (st) => pagesText(range[0], range[1], st));
  },
  v10TranslateSelection: () => {
    if (!B.selection || !B.selection.text) {
      // #95 根因：舊版只提示不切工具，標註工具殘留，拖曳選字變新增標註框。
      // 現在切到選取文字工具，選完自動翻譯。
      openAiPane(); showAiTab('summary');
      window.__aiTranslatePending = true;
      if (B.setTool) B.setTool('textsel');
      setProgress('請在文件上拖曳選取要翻譯的文字，選完會自動翻譯。');
      B.status('翻譯選取文字：請拖曳選取文字，選完自動翻譯（不會新增標註）');
      return;
    }
    window.__aiTranslatePending = false;
    const sel = B.selection.text;
    runAi('translate', '選取文字', async () => sel);
  },
  v10TranslatePage: () => runAi('translate', '第 ' + (B.current + 1) + ' 頁',
    (st) => pagesText(B.current, B.current, st)),
  v10TranslateDoc: () => {
    if (window.AgentUI && window.AgentUI.translateWholeDocReplace)
      return window.AgentUI.translateWholeDocReplace();
    openAiPane(); showAiTab('translate');
  },
  v10AiPanel: () => openAiPane(),
  /* wang 2026-12-26：AI 面板 5 頁籤也加到上方功能列，點擊開面板並切該頁籤 */
  v10AiTabModel: () => { openAiPane(); showAiTab('model'); },
  v10AiTabSummary: () => { openAiPane(); showAiTab('summary'); },
  v10AiTabChat: () => { openAiPane(); showAiTab('chat'); },
  v10AiTabAgent: () => {
    openAiPane(); showAiTab('agent');
    const input = document.getElementById('ai-agent-input');
    if (input) { input.scrollIntoView(); input.focus(); }
  },
  v10AiTabTranslate: () => { openAiPane(); showAiTab('translate'); },
  /* wang 2026-12-26：偏好設定紅框「模型管理」也加到 AI 面板，不必進偏好設定 */
  v10ModelManager: () => {
    if (window.ModelManagerUI && window.ModelManagerUI.openPanel)
      return window.ModelManagerUI.openPanel();
    B.status('模型管理尚未載入，請稍候再試。');
  },
  v10AiSettings: async () => {
    if (B.actions.prefs) await B.actions.prefs('ai');
    refreshPrivacyNote();
    refreshEngineLabel();
  },
  v10AiTest: async () => {
    const cfg = llmConfig();
    openAiPane();
    const invalid = Llm.validateConfig(cfg);
    if (invalid) { setProgress(invalid); return; }
    setProgress('測試連線中（' + engineDescription(cfg) + '）…');
    try {
      const r = await window.api.llmTest({
        llmEngine: cfg.engine, llmApiBaseUrl: cfg.apiBaseUrl,
        llmApiKey: cfg.apiKey, llmApiModel: cfg.apiModel,
        llmOllamaUrl: cfg.ollamaUrl, llmOllamaModel: cfg.ollamaModel,
        llmLlamaUrl: cfg.llamaUrl, llmLlamaModel: cfg.llamaModel
      });
      updateEngineLabel(r.backend);
      setProgress('連線正常：' + engineDescription(cfg) + ' 回覆「' + r.reply +
        '」（傳輸 ' + (r.backend === 'rust' ? 'Rust 後端' : 'JS') + '）');
    } catch (e) {
      setProgress('連線失敗：' + Llm.redactKey(errText(e), cfg.apiKey));
    }
  }
});

refreshPrivacyNote();
window.addEventListener('pdf-doc-changed', (e) => {
  const el = $('#ai-current-doc');
  if (el) el.textContent = '目前文件：' +
    ((e.detail && e.detail.name) || '（未開啟）') + '（歷史依文件分開）';
});
setTimeout(refreshEngineLabel, 600);
window.V10UI = { openAiPane, runAi, llmConfig, chatFn, refreshEngineLabel, sendChat, showAiTab,
  get chatHistory() { return chatHistory; }, pagesTextInfo,
  _test: { errText, needsVcHelp, VC_REDIST_URL, showAiVcHelp } };
