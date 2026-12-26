/* #55 AI Agent 操作 PDF（第一期＋第二期翻譯取代）：下指令 → 模型產生 JSON 計畫 →
   白名單驗證（agent-core.js）→ 預覽逐項勾選 → 整批執行。
   整批只 pushHistory 一次（一次 Ctrl+Z 全復原）；任一項失敗 rollback。
   動作：唯讀查詢、搜尋、跳頁、便箋/文字註解、螢光標記、書籤。 */
const B = window.AppBridge;
const Core = window.AgentCore;
const $ = (s) => document.querySelector(s);
const esc = (s) => B.esc(s);

const host = $('#ai-tab-agent') || $('#ai-pane-body');
const trHost = $('#ai-tab-translate') || host;
let plan = null; // {summary, actions}
let busy = false;
if (host) {
  const box = document.createElement('div');
  box.id = 'ai-agent-box';
  box.innerHTML =
    '<h3 class="ai-panel-title">AI Agent 操作 PDF</h3>' +
    '<p class="hint" id="ai-agent-doc">目前文件：（未開啟）</p>' +
    '<p class="hint">用一句話叫 AI 操作文件：它先產生動作清單給你預覽勾選，' +
    '確認後才執行；整批可用一次 Ctrl+Z 復原。' +
    '例：「把提到『保固』的地方螢光標記，並在第 3 頁加書籤『保固條款』」、' +
    '「搜尋 Skydio 並跳到第一處」、「在第 1 頁加便箋：待確認金額」。</p>' +
    '<textarea id="ai-agent-input" rows="3" style="width:100%" ' +
    'placeholder="輸入指令，例如：把『警告』螢光標記，每章加書籤"></textarea>' +
    '<div class="row" style="flex-wrap:wrap;gap:6px">' +
    '<button id="ai-agent-plan">產生動作清單</button>' +
    '<button id="ai-agent-run" disabled>執行勾選項目</button></div>' +
    '<div id="ai-agent-preview"></div>' +
    '<p class="hint" id="ai-agent-status"></p>' +
    '<div id="ai-agent-log" class="ai-log" style="white-space:pre-wrap"></div>';
  host.appendChild(box);
  const trBox = document.createElement('div');
  trBox.id = 'ai-tr-box';
  trBox.innerHTML =
    '<h3 class="ai-panel-title">翻譯取代原文</h3>' +
    '<p class="hint">把 PDF 逐段翻成下方所選語言（預設繁體中文台灣用語）並原地取代：' +
    '先產生譯文預覽，逐段勾選（譯文可直接修改）後才套用；' +
    '套用整批可用一次 Ctrl+Z 復原，存檔時舊原文自檔案底層真移除。' +
    '掃描件無文字層無法定位取代，請先 OCR。也可以在上方指令打「把整份文件翻譯成繁體中文並取代原文」。</p>' +
    '<div class="ai-tr-controls">' +
    '<label class="ai-tr-field"><span>範圍</span><select id="ai-tr-scope">' +
    '<option value="selection">選取文字</option>' +
    '<option value="page" selected>目前頁</option>' +
    '<option value="range">頁面範圍</option>' +
    '<option value="doc">整份文件</option></select></label>' +
    '<input id="ai-tr-range" type="text" placeholder="如 1-3,5" style="width:90px" hidden>' +
    '<label class="ai-tr-field"><span>譯成</span><select id="ai-tr-lang">' +
    /* #152：與總結/翻譯、AI 對話共用同一份語言清單（含俄文），不再各寫一份 */
    window.LlmCore.LANGUAGES.map(([code, label]) =>
      '<option value="' + code + '"' + (code === 'zh-TW' ? ' selected' : '') +
      '>' + esc(label) + '</option>').join('') +
    '</select></label></div>' +
    '<div class="ai-tr-actions">' +
    '<button id="ai-tr-plan">產生翻譯預覽</button>' +
    '<button id="ai-tr-cancel" disabled>取消</button>' +
    '<button id="ai-tr-run" disabled>執行勾選取代</button></div>' +
    '<div id="ai-tr-progress" hidden><div style="height:8px;background:#ddd;border-radius:4px">' +
    '<div id="ai-tr-bar" style="height:8px;width:0;background:#1976d2;border-radius:4px"></div></div></div>' +
    '<p class="hint" id="ai-tr-status"></p>' +
    '<div id="ai-tr-preview"></div>' +
    '<div id="ai-tr-log" class="ai-log" style="white-space:pre-wrap"></div>';
  trHost.appendChild(trBox);
}
function setStatus(m) { const el = $('#ai-agent-status'); if (el) el.textContent = m || ''; }
/* 歷史依文件分開（wang：跨文件混在一起）：計畫/紀錄/翻譯預覽/輸入
   每份文件一組，換文件自動保存舊組、載入新組，並標示所屬文件。 */
const agentDocStates = new Map();
let agentDocKey = null;
function blankAgentState() {
  return { plan: null, log: '', input: '', status: '',
    trItems: null, trStatus: '', trLog: '', planPicks: null, trPicks: null, trTexts: null };
}
function saveAgentDocState() {
  if (!agentDocKey) return;
  const st = agentDocStates.get(agentDocKey) || blankAgentState();
  st.plan = plan;
  st.log = ($('#ai-agent-log') || {}).textContent || '';
  st.input = ($('#ai-agent-input') || {}).value || '';
  st.status = ($('#ai-agent-status') || {}).textContent || '';
  st.trItems = trItems;
  st.trStatus = ($('#ai-tr-status') || {}).textContent || '';
  st.trLog = ($('#ai-tr-log') || {}).textContent || '';
  st.planPicks = [...document.querySelectorAll('.ai-agent-pick')].map(c => c.checked);
  st.trPicks = [...document.querySelectorAll('.ai-tr-pick')].map(c => c.checked);
  st.trTexts = [...document.querySelectorAll('.ai-tr-text')].map(t => t.value);
  agentDocStates.set(agentDocKey, st);
}
function loadAgentDocState(key, name) {
  agentDocKey = key || null;
  const st = (key && agentDocStates.get(key)) || blankAgentState();
  plan = st.plan; trItems = st.trItems;
  const label = $('#ai-agent-doc');
  if (label) label.textContent = '目前文件：' + (name || '（未開啟）') +
    '（AI Agent 歷史依文件分開）';
  const logEl = $('#ai-agent-log'); if (logEl) logEl.textContent = st.log || '';
  const input = $('#ai-agent-input'); if (input) input.value = st.input || '';
  setStatus(st.status || '');
  renderPreview();
  if (st.planPicks) [...document.querySelectorAll('.ai-agent-pick')]
    .forEach((c, i) => { if (st.planPicks[i] != null) c.checked = st.planPicks[i]; });
  renderTrPreview();
  if (st.trPicks) [...document.querySelectorAll('.ai-tr-pick')]
    .forEach((c, i) => { if (st.trPicks[i] != null) c.checked = st.trPicks[i]; });
  if (st.trTexts) [...document.querySelectorAll('.ai-tr-text')]
    .forEach((t, i) => { if (st.trTexts[i] != null) t.value = st.trTexts[i]; });
  trStatus(st.trStatus || '');
  const trLogEl = $('#ai-tr-log'); if (trLogEl) trLogEl.textContent = st.trLog || '';
}
window.addEventListener('pdf-doc-changed', (e) => {
  saveAgentDocState();
  loadAgentDocState(e.detail && e.detail.docId, e.detail && e.detail.name);
});
function log(m, docKey) {
  if (docKey && docKey !== agentDocKey) {
    const st = agentDocStates.get(docKey) || blankAgentState();
    st.log += (st.log ? '\n' : '') + m;
    agentDocStates.set(docKey, st);
    return;
  }
  const el = $('#ai-agent-log');
  if (el) el.textContent += (el.textContent ? '\n' : '') + m;
}
function errText(e) {
  let m = '';
  if (window.LlmCore && window.LlmCore.normalizeError) m = window.LlmCore.normalizeError(e, '');
  else if (typeof e === 'string') m = e;
  else if (e && e.message) m = e.message;
  m = String(m || '').trim();
  if (!m || m === 'undefined' || m === 'null')
    return '模型沒有回應或回覆格式不正確。請確認模型已啟動（使用中）後再試一次，或換大一點的模型、把指令寫得更具體。';
  return m;
}
function logTranslate(m) {
  const el = $('#ai-tr-log');
  if (el) el.textContent += (el.textContent ? '\n' : '') + m;
}
/* #138 結構化任務（翻譯/Agent 計畫）一律低思考強度＋串流＋可中止：
   部分模型 chat template 預設 xhigh 思考（如 Muse-Glimmer-1.5），
   舊版 stream:false 又不送 reasoning_effort，整批翻譯長時間零輸出，
   畫面看起來像卡死；取消也只是旗標，要等整批翻完。現在經
   V10UI.chatFn 串流（onDelta 心跳）並傳 signal，按取消即經
   llmChatCancel 真正中止後端請求（#28 機制）。 */
async function llmReply(messages, opts) {
  opts = opts || {};
  const baseCfg = window.V10UI.llmConfig();
  /* #138 審查：低思考強度/輸出上限是本機 llama.cpp 防卡死參數，
     只對 llama 引擎設定；雲端 API/Ollama 維持原本不送，避免
     max_tokens 被部分雲端模型拒收或截斷原本能用的翻譯。 */
  const cfg = Object.assign({}, baseCfg, {
    reasoningEffort: baseCfg.engine === 'llama' ? 'low' : '',
    stream: true,
    maxTokens: baseCfg.engine === 'llama' ? (opts.maxTokens || 4096) : 0
  });
  const invalid = window.LlmCore.validateConfig(cfg);
  if (invalid) throw new Error(invalid);
  if (window.V10UI.chatFn) {
    const r = await window.V10UI.chatFn(cfg, messages,
      { signal: opts.signal, onDelta: opts.onDelta });
    return (r && r.text) || '';
  }
  /* 無 V10UI.chatFn 的 fallback 路徑同樣要真取消：通知後端中止
     該 id 的請求，並 race 中止訊號，不等無輸出的請求自己回來。 */
  const reqId = 'agent-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8);
  let rejectAborted = null;
  const abortedPromise = new Promise((_, reject) => { rejectAborted = reject; });
  const onAbort = () => {
    if (window.api && window.api.llmChatCancel)
      Promise.resolve(window.api.llmChatCancel(reqId)).catch(() => {});
    rejectAborted(window.LlmCore.chatAbortedError());
  };
  if (opts.signal) {
    if (opts.signal.aborted) throw window.LlmCore.chatAbortedError();
    opts.signal.addEventListener('abort', onAbort, { once: true });
  }
  let r;
  try {
    r = await Promise.race([window.api.llmChat({
    id: reqId,
    config: {
      llmEngine: cfg.engine, llmApiBaseUrl: cfg.apiBaseUrl,
      llmApiKey: cfg.apiKey, llmApiModel: cfg.apiModel,
      llmOllamaUrl: cfg.ollamaUrl, llmOllamaModel: cfg.ollamaModel,
      llmLlamaUrl: cfg.llamaUrl, llmLlamaModel: cfg.llamaModel,
      llmTargetLang: cfg.targetLang, llmChunkChars: cfg.chunkChars,
      llmStream: true, llmReasoningEffort: cfg.reasoningEffort,
      llmMaxTokens: cfg.maxTokens
    },
    messages
    }), abortedPromise]);
  } finally {
    if (opts.signal) opts.signal.removeEventListener('abort', onAbort);
  }
  if (!r) throw new Error('模型沒有回應');
  if (r.aborted) throw window.LlmCore.chatAbortedError();
  return typeof r === 'string' ? r : (r.text || r.content || '');
}
async function makePlan() {
  if (busy || !B.needDoc()) return;
  const instruction = $('#ai-agent-input').value.trim();
  if (!instruction) { setStatus('先輸入指令'); return; }
  if (/翻譯|翻成|譯成/.test(instruction) &&
      /(取代|改成|換成|繁體|繁中|中文|原地)/.test(instruction)) {
    if (window.V10UI && window.V10UI.showAiTab) window.V10UI.showAiTab('translate');
    const scopeEl = $('#ai-tr-scope');
    if (scopeEl) scopeEl.value = /整份|全部|全文件/.test(instruction) ? 'doc'
      : /選取/.test(instruction) ? 'selection' : 'page';
    setStatus('改走「翻譯取代原文」：產生譯文預覽中…');
    return makeTranslatePreview();
  }
  busy = true; plan = null; renderPreview();
  const docKey0 = agentDocKey;
  try {
    setStatus('讀取文件內容並產生動作清單中…');
    const info = await window.V10UI.pagesTextInfo(0, B.pages.length - 1,
      (m) => setStatus(m)).catch(() => ({ text: '' }));
    const docName = (B.docs[B.activeDoc] && B.docs[B.activeDoc].name) || '';
    let messages = Core.buildMessages(instruction, {
      name: docName, pageCount: B.pages.length, currentPage: B.current + 1,
      context: (info.text || '').slice(0, 12000)
    });
    let lastErr = null;
    for (let attempt = 0; attempt < 3; attempt++) { // 驗證失敗自動修復，最多 2 次
      const reply = await llmReply(messages);
      try {
        const v = Core.validatePlan(Core.parsePlan(reply),
          { pageCount: B.pages.length });
        if (v.ok) { plan = v; break; }
        lastErr = v.errors;
        messages = Core.repairMessages(messages, reply, v.errors);
        setStatus('計畫未通過驗證，自動要求模型修正（' + (attempt + 1) + '/2）…');
      } catch (e) {
        lastErr = [errText(e)];
        messages = Core.repairMessages(messages, reply, lastErr);
        setStatus('回覆不是有效 JSON，自動要求模型修正（' + (attempt + 1) + '/2）…');
      }
    }
    if (!plan) {
      const local = Core.localPlan && Core.localPlan(instruction, B.pages.length);
      if (local) { plan = Core.validatePlan(local, { pageCount: B.pages.length }); }
      if (!plan || !plan.ok) throw new Error('模型回覆格式不正確（' +
        ((lastErr || []).join('；') || '沒有可用計畫') +
        '）。請把指令寫得更具體，或換大一點的模型再試一次。');
    }
    if (docKey0 !== agentDocKey) { // 產生期間換了文件：存回原文件，不串到新文件
      const st = agentDocStates.get(docKey0) || blankAgentState();
      st.plan = plan; st.status = '動作清單已產生，勾選要執行的再按「執行勾選項目」。';
      agentDocStates.set(docKey0, st);
      plan = (agentDocStates.get(agentDocKey) || blankAgentState()).plan;
      renderPreview();
      return;
    }
    renderPreview();
    setStatus('共 ' + plan.actions.length + ' 項動作，勾選要執行的再按「執行勾選項目」。');
  } catch (e) {
    const local = Core.localPlan && Core.localPlan(instruction, B.pages.length);
    if (local) {
      plan = Core.validatePlan(local, { pageCount: B.pages.length });
      renderPreview();
      setStatus('模型回覆異常（' + errText(e) + '），已用本機規則產生清單，勾選後按「執行勾選項目」。');
    } else setStatus('產生清單失敗：' + errText(e));
  } finally { busy = false; }
}
function renderPreview() {
  const el = $('#ai-agent-preview');
  const run = $('#ai-agent-run');
  if (!el) return;
  if (!plan) { el.innerHTML = ''; if (run) run.disabled = true; return; }
  /* 預覽即正規化：階層不跳級、名稱壓空白（與 agent-core 同規則） */
  let prevBmDepth = -1;
  plan.actions.forEach(a => {
    if (a.action !== 'add_bookmark') return;
    a.title = String(a.title || '').replace(/\s+/g, ' ').trim();
    a.depth = Math.max(0, Math.min(a.depth || 0, prevBmDepth + 1));
    prevBmDepth = a.depth;
  });
  el.innerHTML = (plan.summary
      ? '<p class="hint">' + esc(plan.summary) + '</p>' : '') +
    plan.actions.map((a, i) => {
      if (a.action === 'add_bookmark') {
        /* AI 書籤預覽（wang）：名稱/頁數/階層逐項顯示、子層縮排，
           且可直接修改，執行前再驗證正規化，所見即所得。 */
        const depth = a.depth || 0;
        const opts = [0, 1, 2, 3, 4, 5].map(d =>
          '<option value="' + d + '"' + (d === depth ? ' selected' : '') +
          '>第 ' + (d + 1) + ' 層</option>').join('');
        return '<div class="row ai-bm-row" data-i="' + i +
          '" style="gap:6px;align-items:center;flex-wrap:wrap;margin-left:' +
          (depth * 18) + 'px">' +
          '<input type="checkbox" class="ai-agent-pick" data-i="' + i + '" checked>' +
          '<span aria-hidden="true">' + (depth ? '└' : '🔖') + '</span>' +
          '<label>書籤名稱 <input type="text" class="ai-bm-title" data-i="' + i +
          '" value="' + esc(a.title) + '" style="width:150px"></label>' +
          '<label>第 <input type="number" class="ai-bm-page" data-i="' + i +
          '" value="' + a.page + '" min="1" max="' + B.pages.length +
          '" style="width:64px"> 頁</label>' +
          '<label>階層 <select class="ai-bm-depth" data-i="' + i + '">' +
          opts + '</select></label></div>';
      }
      return '<label class="row" style="gap:6px;align-items:flex-start">' +
        '<input type="checkbox" class="ai-agent-pick" data-i="' + i + '" checked>' +
        '<span>' + esc(Core.describeAction(a)) +
        (Core.ACTIONS[a.action].mutating ? '' : '（唯讀）') + '</span></label>';
    }).join('');
  if (run) run.disabled = false;
}
/* ---- 執行器 ---- */
async function findHits(query, pageIdx) {
  const hits = [];
  const from = pageIdx == null ? 0 : pageIdx;
  const to = pageIdx == null ? B.pages.length - 1 : pageIdx;
  for (let i = from; i <= to; i++) {
    const pg = B.pages[i];
    if (!pg || pg.blank || pg.imageDataUrl) continue;
    const { text, items } = await B.pageText(pg);
    let at = 0;
    for (;;) {
      const idx = text.toLowerCase().indexOf(query.toLowerCase(), at);
      if (idx < 0) break;
      const its = items.filter(it => it.end > idx && it.start < idx + query.length);
      if (its.length) hits.push({ page: i, items: its });
      at = idx + Math.max(1, query.length);
      if (hits.length >= 300) return hits;
    }
  }
  return hits;
}
function itemRect(it) {
  const h = it.height || Math.abs(it.transform[3]) || 10;
  return { x: it.transform[4], y: it.transform[5] - h * 0.2, w: it.width, h: h * 1.2 };
}
async function execAction(a) {
  switch (a.action) {
    case 'query': {
      const i = a.page ? a.page - 1 : B.current;
      const { text } = await B.pageText(B.pages[i]);
      return '第 ' + (i + 1) + ' 頁內容節錄：' +
        (text.trim().slice(0, 300) || '（無文字層）');
    }
    case 'search': {
      const hits = await findHits(a.query, null);
      if (!hits.length) return '搜尋「' + a.query + '」：找不到';
      await B.goPage(hits[0].page);
      const si = $('#search-input'); if (si) si.value = a.query;
      return '搜尋「' + a.query + '」：共 ' + hits.length +
        ' 處（第 ' + [...new Set(hits.map(h => h.page + 1))].join('、') +
        ' 頁），已跳到第一處';
    }
    case 'goto_page':
      await B.goPage(a.page - 1);
      return '已跳到第 ' + a.page + ' 頁';
    case 'add_note':
      B.addAnnNoHistory({ type: 'note', text: a.text,
        x: a.x == null ? 48 : a.x, y: a.y == null ? 640 : a.y,
        w: 320, h: 160, size: 12, color: a.color || '#7e57c2' }, a.page - 1);
      return '第 ' + a.page + ' 頁已加便箋';
    case 'add_annotation':
      B.addAnnNoHistory({ type: 'text', text: a.text,
        x: a.x == null ? 48 : a.x, y: a.y == null ? 700 : a.y,
        w: 320, size: 12, color: a.color || '#d32f2f' }, a.page - 1);
      return '第 ' + a.page + ' 頁已加文字註解';
    case 'add_highlight': {
      const hits = await findHits(a.query, a.page ? a.page - 1 : null);
      if (!hits.length)
        throw new Error('找不到「' + a.query + '」，無法螢光標記');
      const byPage = {};
      hits.forEach(h => { (byPage[h.page] = byPage[h.page] || [])
        .push(...h.items.map(itemRect)); });
      Object.keys(byPage).forEach(p => {
        const rects = byPage[p];
        const x = Math.min(...rects.map(r => r.x)), y = Math.min(...rects.map(r => r.y));
        B.addAnnNoHistory({ type: 'highlight', x, y,
          w: Math.max(...rects.map(r => r.x + r.w)) - x,
          h: Math.max(...rects.map(r => r.y + r.h)) - y,
          rects, color: a.color || '#ffee58', opacity: 0.45 }, Number(p));
      });
      return '已螢光標記「' + a.query + '」共 ' + hits.length + ' 處';
    }
    case 'add_bookmark': {
      B.extras.bookmarks = B.extras.bookmarks || [];
      const bm = { title: a.title, page: a.page - 1, depth: a.depth || 0 };
      /* 插入到第一個頁碼更大的既有書籤前：同頁父→子順序保留，
         不用全域 sort 打亂階層（子書籤不會跑到父書籤前面）。 */
      let at = B.extras.bookmarks.findIndex(b => b.page > bm.page);
      if (at < 0) at = B.extras.bookmarks.length;
      B.extras.bookmarks.splice(at, 0, bm);
      B.renderOutline();
      return '已加書籤「' + a.title + '」（第 ' + a.page + ' 頁，第 ' +
        ((a.depth || 0) + 1) + ' 層）';
    }
    default:
      throw new Error('未知動作：' + a.action);
  }
}
async function runPlan() {
  if (busy || !plan || !B.needDoc()) return;
  let picks = [...document.querySelectorAll('.ai-agent-pick')]
    .filter(c => c.checked).map(c => {
      const i = Number(c.dataset.i);
      const a = { ...plan.actions[i] };
      if (a.action === 'add_bookmark') { // 預覽可修正名稱/頁數/階層
        const t = document.querySelector('.ai-bm-title[data-i="' + i + '"]');
        const p = document.querySelector('.ai-bm-page[data-i="' + i + '"]');
        const d = document.querySelector('.ai-bm-depth[data-i="' + i + '"]');
        if (t) a.title = t.value;
        if (p) a.page = Number(p.value);
        if (d) a.depth = Number(d.value);
      }
      return a;
    });
  if (!picks.length) { setStatus('沒有勾選任何項目'); return; }
  const v = Core.validatePlan({ actions: picks }, { pageCount: B.pages.length });
  if (!v.ok) {
    setStatus('預覽內容有誤，請修正：' + v.errors.join('；'));
    return;
  }
  picks = v.actions; // 階層正規化後執行（取消勾選父層也不留孤兒階層）
  busy = true;
  const docKey0 = agentDocKey;
  const mutating = picks.some(a => Core.ACTIONS[a.action].mutating);
  const before = mutating ? B.snapshotState() : null;
  if (mutating) B.pushHistory(); // 整批一次 undo
  try {
    for (const a of picks) log('✓ ' + await execAction(a), docKey0);
    B.drawOverlay(); B.buildAnnotList();
    setStatus('完成 ' + picks.length + ' 項' +
      (mutating ? '；不滿意按一次 Ctrl+Z 整批復原。' : '。'));
    plan = null; renderPreview();
  } catch (e) {
    if (before) B.restoreState(before); // 失敗 rollback，不留半套
    log('✗ 執行失敗，已整批回復：' + errText(e), docKey0);
    setStatus('執行失敗，已回復到執行前狀態：' + errText(e));
  } finally { busy = false; }
}

/* ---- 第二期：翻譯取代原文 ---- */
let trItems = null; // [{id,page,x,y,w,h,fontSize,lineHeight,orig,translated}]
let trCancel = false;
let trAbort = null; // #138 進行中翻譯請求的 AbortController
function trStatus(m) { const el = $('#ai-tr-status'); if (el) el.textContent = m || ''; }
function trProgress(done, total) {
  const wrap = $('#ai-tr-progress'), bar = $('#ai-tr-bar');
  if (!wrap || !bar) return;
  wrap.hidden = !total;
  bar.style.width = total ? Math.round(done / total * 100) + '%' : '0';
}
function parseRangeInput(v, pageCount) {
  const out = [];
  String(v || '').split(',').forEach(part => {
    const m = part.trim().match(/^(\d+)\s*-\s*(\d*)$/);
    if (m) {
      const a = Number(m[1]), b = m[2] ? Number(m[2]) : pageCount;
      for (let i = a; i <= Math.min(b, pageCount); i++) if (i >= 1) out.push(i - 1);
    } else if (/^\d+$/.test(part.trim())) {
      const i = Number(part.trim());
      if (i >= 1 && i <= pageCount) out.push(i - 1);
    }
  });
  return [...new Set(out)].sort((a, b) => a - b);
}
async function collectSegments(scope, targetLang) {
  let pageIdxs;
  if (scope === 'doc') pageIdxs = B.pages.map((_, i) => i);
  else if (scope === 'range') {
    pageIdxs = parseRangeInput($('#ai-tr-range').value, B.pages.length);
    if (!pageIdxs.length) throw new Error('頁面範圍格式錯誤，請填如 1-3,5');
  } else if (scope === 'selection') {
    if (!B.selection || !B.selection.text)
      throw new Error('請先在頁面上拖曳選取要翻譯的文字');
    pageIdxs = B.selection.pages && B.selection.pages.length
      ? B.selection.pages : [B.selection.page]; // 跨頁選取涵蓋每一頁
  } else pageIdxs = [B.current];
  const segs = [];
  let noTextPages = 0;
  for (const pi of pageIdxs) {
    const pg = B.pages[pi];
    if (!pg || pg.blank || pg.imageDataUrl) { noTextPages++; continue; }
    const { items } = await B.pageText(pg);
    if (!items.length) { noTextPages++; continue; }
    let blocks = window.Core3.groupTextBlocks(items);
    if (scope === 'selection') {
      const seg = B.selection.pageRects && B.selection.pageRects.length
        ? B.selection.pageRects.find(s => s.page === pi) : null;
      const rects = seg ? seg.rects : (B.selection.rects || []);
      const hit = blocks.filter(b => rects.some(r =>
        b.x < r.x + r.w && b.x + b.w > r.x && b.y < r.y + r.h && b.y + b.h > r.y));
      if (hit.length) blocks = hit;
      else if (rects.length) {
        const x = Math.min(...rects.map(r => r.x)), y = Math.min(...rects.map(r => r.y));
        blocks = [{ x, y, w: Math.max(...rects.map(r => r.x + r.w)) - x,
          h: Math.max(...rects.map(r => r.y + r.h)) - y,
          fontSize: Math.max(9, rects[0].h * 0.8), lineHeight: 1.3,
          text: seg ? seg.text : B.selection.text }];
      }
    }
    blocks.forEach((b, bi) => {
      // 清單逐項拆段：每項對應原位置/欄寬/字級/行距，不擠成一段
      const parts = Core.splitTranslateBlock ? Core.splitTranslateBlock(b) : null;
      const units = parts || [{ x: b.x, y: b.y, w: b.w, h: b.h,
        lines: (b.lines || []).map(l => ({ x: l.x, y: l.y, w: l.w, size: l.size })),
        fontSize: b.fontSize || 12, lineHeight: b.lineHeight || 1.3,
        bold: !!b.bold, italic: !!b.italic,
        text: String(b.text || '').replace(/\s*\n\s*/g, ' ').trim() }];
      units.forEach((u, ui) => {
        const text = Core.cleanTranslateText ? Core.cleanTranslateText(u.text) : String(u.text || '').trim();
        /* 依目前目標語言篩選：切換語言後重新產生預覽會重新篩選，
           不沿用上一個目標語言的判斷（選俄文時中文段落也要翻） */
        if (!Core.isTranslatable(text, targetLang)) return;
        /* 標題欄寬：原文短標題寬度不足放譯文（擠壓斷字），向右擴到
           同高其他區塊/頁邊前；一般段落維持原欄寬不侵入圖片欄 */
        const pageW = pg.w || 612;
        let rightLimit = pageW - 36;
        blocks.forEach(o => {
          if (o === b) return;
          const overlapY = Math.min(o.y + o.h, u.y + u.h) - Math.max(o.y, u.y);
          if (overlapY > 2 && o.x > u.x + u.w) rightLimit = Math.min(rightLimit, o.x - 12);
        });
        /* 只擴真正大字標題；時刻表等單行列不擴寬壓到圖示/鄰欄（wang 截圖重疊） */
        const isHeading = (u.fontSize || 12) >= 13;
        if (isHeading && u.w < 300)
          u.w = Math.max(u.w, Math.min(rightLimit - u.x, Math.max(300, u.w * 2.4)));
        /* #193 短標題（如「詳細資訊」字級未達標題門檻）譯俄文變長被
           小框截斷：單行短中文段落向右擴到鄰欄/頁邊前；時刻表長列
           不符合短段條件，維持不擴寬不壓圖示。 */
        const hanCount = (text.match(/[\u3400-\u9fff]/g) || []).length;
        if (!isHeading && hanCount >= 1 && hanCount <= 8 &&
            text.length <= 12 && u.w < 220)
          u.w = Math.max(u.w, Math.min(rightLimit - u.x, Math.max(220, u.w * 3)));
        segs.push({ id: 'p' + (pi + 1) + 'b' + bi + (parts ? 's' + ui : ''), page: pi,
          x: u.x, y: u.y, w: u.w, h: u.h, lines: u.lines || null,
          fontSize: u.fontSize || 12, lineHeight: u.lineHeight || 1.3,
          bold: !!u.bold, italic: !!u.italic,
          text, orig: text });
      });
    });
  }
  return { segs, noTextPages, pageCount: pageIdxs.length };
}
function renderTrPreview() {
  const el = $('#ai-tr-preview'), run = $('#ai-tr-run');
  if (!el) return;
  if (!trItems || !trItems.length) {
    el.innerHTML = ''; if (run) run.disabled = true; return;
  }
  let html = '<div class="row" style="gap:6px">' +
    '<button id="ai-tr-all">全選</button><button id="ai-tr-none">全不選</button>' +
    '<span class="hint">共 ' + trItems.length + ' 段，譯文可直接修改</span></div>';
  let lastPage = -1;
  trItems.forEach((it, i) => {
    if (it.page !== lastPage) {
      lastPage = it.page;
      html += '<h4 style="margin:8px 0 4px">第 ' + (it.page + 1) + ' 頁</h4>';
    }
    html += '<label class="row" style="gap:6px;align-items:flex-start">' +
      '<input type="checkbox" class="ai-tr-pick" data-i="' + i + '"' +
      (it.failed ? '' : ' checked') + '>' +
      '<span style="flex:1"><span class="hint">' + esc(it.orig) + '</span>' +
      (it.failed
        ? '<br><span class="hint">⚠ ' + esc(it.failReason || '這段沒翻好') +
          '，可手填譯文後勾選</span>'
        : '') + '<br>' +
      '<textarea class="ai-tr-text" data-i="' + i + '" rows="2" style="width:100%">' +
      esc(it.translated) + '</textarea></span></label>';
  });
  el.innerHTML = html;
  const setAll = (v) => document.querySelectorAll('.ai-tr-pick')
    .forEach(c => { c.checked = v; });
  $('#ai-tr-all').addEventListener('click', () => setAll(true));
  $('#ai-tr-none').addEventListener('click', () => setAll(false));
  if (run) run.disabled = false;
}
async function makeTranslatePreview() {
  if (busy || !B.needDoc()) return;
  busy = true; trCancel = false; trItems = null; renderTrPreview();
  trAbort = new AbortController();
  const docKey0 = agentDocKey;
  const cancelBtn = $('#ai-tr-cancel');
  if (cancelBtn) cancelBtn.disabled = false;
  const done = [];
  const failedSegs = [];
  let totalSegs = 0, noTextPages = 0;
  let segOrder = new Map(); // 原文順序（成功/中斷保留預覽共用）
  /* #138 心跳：串流 delta 與每秒計時都更新狀態列，模型思考/載入
     期間也看得出已等多久、收到多少字，不再無限期看似沒在動。 */
  const hb = { batchStart: 0, chars: 0, lastDeltaAt: 0, timer: null };
  const paintHeartbeat = () => {
    if (!hb.batchStart) return;
    const waited = Math.round((Date.now() - hb.batchStart) / 1000);
    const silent = Math.round((Date.now() -
      (hb.lastDeltaAt || hb.batchStart)) / 1000);
    let m = '翻譯中… ' + (done.length + failedSegs.length) + ' / ' +
      totalSegs + ' 段｜這批已等 ' + waited + ' 秒，已收到 ' +
      hb.chars + ' 字（可按取消）';
    if (silent >= 45)
      m += '；模型已 ' + silent + ' 秒沒有輸出（可能還在載入或思考太久，' +
        '或模型太大跑不動），可按取消後縮小範圍或換小一點的模型';
    trStatus(m);
  };
  try {
    const scope = $('#ai-tr-scope').value;
    /* 選單 value 為語言代碼（與其他兩處一致）；提示詞用語言名稱 */
    const langCode = $('#ai-tr-lang').value;
    const lang = window.LlmCore.languageLabel(langCode);
    trStatus('收集原文段落中…');
    const collected = await collectSegments(scope, langCode);
    const segs = collected.segs;
    noTextPages = collected.noTextPages;
    if (!segs.length)
      throw new Error(Core.emptyTranslateMessage(langCode, noTextPages));
    totalSegs = segs.length;
    segOrder = new Map(segs.map((x, i) => [x.id, i]));
    /* 小模型容錯：先整批送，格式跑掉/漏段就自動拆小（半批→逐段）
       重送，成功的段落先收下；最後仍失敗的段落也進預覽（未勾選、
       標明原因）。#138 但傳輸層錯誤（逾時/連不上/HTTP 錯誤）不再
       重送拆小——舊版把 5 分鐘逾時乘上重試與拆批，放大成數小時
       無聲卡住且錯誤永遠不顯示；現在立刻停下並揭露真因。 */
    const chunks = Core.chunkSegments(segs, 2400, 12);
    trProgress(0, segs.length);
    hb.timer = setInterval(paintHeartbeat, 1000);
    /* #138 審查：已翻好的段落即時入袋（依 id 去重）。舊版等整批
       跑完才收，傳輸錯誤發生在重送/拆批途中時，這批先前已翻好的
       段落會跟著錯誤一起消失。 */
    const doneIds = new Set();
    const collectDone = (batch, got) => {
      batch.forEach(seg => {
        if (got[seg.id] && !doneIds.has(seg.id)) {
          doneIds.add(seg.id);
          done.push({ ...seg, translated: got[seg.id] });
        }
      });
    };
    async function translateBatch(batch, depth) {
      if (trCancel || !batch.length) return;
      let got = {}, pending = batch, lastErr = null, lastRejected = {};
      for (let attempt = 0; attempt < 2 && pending.length; attempt++) {
        if (trCancel) break;
        hb.batchStart = Date.now(); hb.chars = 0; hb.lastDeltaAt = 0;
        paintHeartbeat();
        const srcChars = pending.reduce((n, x) => n + x.text.length, 0);
        /* 傳輸錯誤直接往外拋（不重試、不拆批）；只有回覆格式
           問題才走下面的容錯重送。 */
        const reply = await llmReply(
          Core.buildTranslateMessages(pending, lang, { strict: attempt > 0 }), {
            signal: trAbort.signal,
            maxTokens: Math.max(1024, Math.min(8192, srcChars * 2 + 512)),
            onDelta: (d) => {
              hb.chars += d.length; hb.lastDeltaAt = Date.now();
              paintHeartbeat();
            }
          });
        try {
          const r = Core.parseTranslations(reply, pending, langCode);
          Object.assign(got, r.translations); Object.assign(lastRejected, r.rejected || {});
          collectDone(batch, got); // 先收下，之後傳輸錯誤也不遺失
          pending = pending.filter(x => r.missing.includes(x.id));
          if (pending.length && attempt === 0)
            trStatus('模型漏譯/殘留原文 ' + pending.length +
              ' 段，自動以嚴格提示重送…');
        } catch (e) {
          lastErr = e;
          if (attempt === 0 && batch.length === 1)
            trStatus('這段格式跑掉，自動再送一次…');
        }
      }
      hb.batchStart = 0;
      collectDone(batch, got);
      trProgress(Math.min(done.length + failedSegs.length, totalSegs),
        totalSegs);
      const rest = batch.filter(seg => !got[seg.id]);
      if (!rest.length || trCancel) return;
      if (rest.length > 1) {
        trStatus('有 ' + rest.length + ' 段沒翻好，自動拆小逐段重送…');
        const mid = Math.ceil(rest.length / 2);
        await translateBatch(rest.slice(0, mid), depth + 1);
        await translateBatch(rest.slice(mid), depth + 1);
      } else {
        failedSegs.push({ ...rest[0], translated: '', failed: true,
          failReason: lastRejected[rest[0].id]
            ? lastRejected[rest[0].id] + '，已自動嚴格重送仍失敗'
            : lastErr
              ? '模型回覆格式跑掉，已自動逐段重送仍失敗'
              : '模型一直漏譯這段，已自動逐段重送仍失敗' });
        trProgress(Math.min(done.length + failedSegs.length, totalSegs),
          totalSegs);
      }
    }
    for (const chunk of chunks) {
      if (trCancel) break;
      await translateBatch(chunk, 0);
    }
    done.sort((a, b) => segOrder.get(a.id) - segOrder.get(b.id));
    failedSegs.forEach(seg => done.push(seg));
    if (docKey0 !== agentDocKey) { // 翻譯期間換文件：預覽存回原文件
      const st = agentDocStates.get(docKey0) || blankAgentState();
      st.trItems = done;
      st.trStatus = '翻譯完成共 ' + done.filter(d => !d.failed).length +
        ' 段。逐段勾選、需要可改譯文，再按「執行勾選取代」。';
      agentDocStates.set(docKey0, st);
      trItems = (agentDocStates.get(agentDocKey) || blankAgentState()).trItems;
      renderTrPreview();
      return;
    }
    trItems = done;
    renderTrPreview();
    const okCount = done.filter(d => !d.failed).length;
    trStatus(trCancel
      ? '已取消翻譯；已完成 ' + okCount + ' 段可預覽套用，其餘未處理。'
      : '翻譯完成共 ' + okCount + ' 段' +
        (failedSegs.length
          ? '，另有 ' + failedSegs.length +
            ' 段模型翻不好（預覽中未勾選，可手填譯文後勾選，或換大一點的模型重跑）'
          : '') +
        (noTextPages ? '（' + noTextPages + ' 頁無文字層略過）' : '') +
        '。逐段勾選、需要可改譯文，再按「執行勾選取代」。');
  } catch (e) {
    /* #138 取消/逾時/傳輸錯誤：已完成的段落保留預覽，錯誤明說，
       不再整批消失或無聲重送。 */
    const aborted = trCancel ||
      (window.LlmCore && window.LlmCore.isChatAbortedError(e));
    /* 已翻段落依原文順序保留（含先前標記失敗的段落）；翻譯途中
       換了文件也要存回原文件，不能只在同一文件時才保留。 */
    const kept = done.concat(failedSegs);
    kept.sort((a, b) => (segOrder.get(a.id) ?? 0) - (segOrder.get(b.id) ?? 0));
    if (kept.length && docKey0 !== agentDocKey) {
      const st = agentDocStates.get(docKey0) || blankAgentState();
      st.trItems = kept;
      st.trStatus = '翻譯中斷，已完成 ' + done.length +
        ' 段保留在預覽，可先套用。';
      agentDocStates.set(docKey0, st);
    } else if (kept.length) {
      trItems = kept;
      renderTrPreview();
    }
    trStatus(aborted
      ? '已取消翻譯；已完成 ' + done.length + ' 段可預覽套用，其餘未處理。'
      : '翻譯停下了：' + errText(e) +
        (done.length ? '已完成 ' + done.length + ' 段保留在預覽，可先套用。' : ''));
  } finally {
    if (hb.timer) clearInterval(hb.timer);
    busy = false; trProgress(0, 0); trAbort = null;
    if (cancelBtn) cancelBtn.disabled = true;
  }
}
function overlaps(a, b) {
  const ix = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const iy = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  return ix > 0 && iy > 0 && ix * iy > 0.5 * Math.min(a.w * a.h, b.w * b.h);
}

/* #74 翻譯取代完成後停留原頁/原捲動：addAnn 逐段選取會開屬性面板，
   面板開關改變工作區寬度觸發 refit，頁面因此亂跳。執行前記錄，
   完成後（含 refit 延遲）還原頁碼、選取與各捲動容器位置。 */
function captureViewState() {
  const grab = sel => { const el = document.querySelector(sel);
    return el ? { left: el.scrollLeft, top: el.scrollTop } : null; };
  return { current: B.current, selectedId: B.selectedId,
    wrap: grab('#viewer-wrap'), viewer: grab('#viewer'),
    split: grab('#split-scroll'), scroll: grab('#scroll-view') };
}
function restoreViewState(v) {
  if (!v) return;
  const apply = () => {
    if (B.setCurrent) B.setCurrent(v.current);
    const input = document.querySelector('#page-input');
    if (input) input.value = v.current + 1;
    B.selectedId = v.selectedId;
    if (B.multiSel) { B.multiSel.clear();
      if (v.selectedId != null) B.multiSel.add(v.selectedId); }
    const put = (sel, pos) => { const el = document.querySelector(sel);
      if (el && pos) { el.scrollLeft = pos.left; el.scrollTop = pos.top; } };
    put('#viewer-wrap', v.wrap); put('#viewer', v.viewer);
    put('#split-scroll', v.split); put('#scroll-view', v.scroll);
    if (window.ScrollView && window.ScrollView.refreshAnns)
      window.ScrollView.refreshAnns();
    B.drawOverlay(); B.updateProps();
  };
  apply();
  requestAnimationFrame(() => requestAnimationFrame(apply));
  setTimeout(apply, 180); // refit timer(60ms) 之後再還原一次
}

async function runTranslateReplace() {
  if (busy || !trItems || !B.needDoc()) return;
  const picks = [...document.querySelectorAll('.ai-tr-pick')]
    .filter(c => c.checked).map(c => {
      const i = Number(c.dataset.i);
      const ta = document.querySelector('.ai-tr-text[data-i="' + i + '"]');
      return { ...trItems[i], translated: Core.cleanTranslateText(ta ? ta.value : trItems[i].translated) };
    });
  if (!picks.length) { trStatus('沒有勾選任何段落'); return; }
  if (picks.some(p => !p.translated)) { trStatus('有勾選段落的譯文是空的，請填寫或取消勾選'); return; }
  /* #193 執行前再驗殘留：預覽手改/舊預覽若仍含中文（目標非中文/
     非日文），不執行、不計入已取代，請改好或取消勾選那幾段。 */
  const runLang = ($('#ai-tr-lang') || {}).value || '';
  const residual = picks.filter(p =>
    !Core.validateTranslation(p.orig || '', p.translated, runLang).ok &&
    /殘留/.test(Core.validateTranslation(p.orig || '', p.translated, runLang).reason));
  if (residual.length) {
    trStatus('有 ' + residual.length + ' 段譯文仍殘留中文（例如「' +
      residual[0].translated.slice(0, 40) +
      '」），未執行取代。請在預覽改掉中文或取消勾選那幾段，再按執行。');
    return;
  }
  busy = true;
  const viewBefore = captureViewState();
  const before = B.snapshotState();
  B.pushHistory(); // 整批一次 undo
  try {
    const byPage = {};
    picks.forEach(p => { (byPage[p.page] = byPage[p.page] || []).push(p); });
    Object.keys(byPage).forEach(pi => {
      const pg = B.pages[Number(pi)];
      // 同位置舊的編輯區塊先移除，避免新舊譯文疊在一起
      pg.anns = (pg.anns || []).filter(a =>
        !(a.type === 'textblock' && byPage[pi].some(p => overlaps(a, p))));
    });
    // 底色保留（wang 截圖：警告框淺橘底被譯文白底蓋掉、表格線被遮）：
    // 取樣原文區塊底色，畫面以取樣色遮舊字；存檔真刪除成功後不畫底色矩形，
    // 原警告框/表格底色與框線原樣保留。eraseRect 緊貼文字，不外擴蓋框線。
    const bgByPage = {};
    for (const pi of Object.keys(byPage)) {
      try {
        const { canvas } = await B.renderPageToCanvas(B.pages[Number(pi)], 1);
        bgByPage[pi] = canvas;
      } catch (e) { bgByPage[pi] = null; }
    }
    const sampleBg = (p) => {
      const canvas = bgByPage[p.page];
      if (!canvas) return 'transparent';
      const ctx = canvas.getContext('2d');
      const H = canvas.height;
      const counts = new Map();
      const x0 = Math.max(0, Math.floor(p.x)), x1 = Math.min(canvas.width - 1, Math.ceil(p.x + p.w));
      const y0 = Math.max(0, Math.floor(H - (p.y + p.h))), y1 = Math.min(H - 1, Math.ceil(H - p.y));
      if (x1 <= x0 || y1 <= y0) return 'transparent';
      let data;
      try { data = ctx.getImageData(x0, y0, x1 - x0 + 1, y1 - y0 + 1).data; }
      catch (e) { return 'transparent'; }
      const W = x1 - x0 + 1;
      for (let yy = 0; yy <= y1 - y0; yy += 2) for (let xx = 0; xx < W; xx += 2) {
        const i = (yy * W + xx) * 4;
        const r = data[i], g = data[i + 1], b = data[i + 2];
        if (r < 40 && g < 40 && b < 40) continue; // 文字筆畫不算底色
        const key = [r, g, b].map(v => Math.round(v / 8) * 8).join(',');
        counts.set(key, (counts.get(key) || 0) + 1);
      }
      let best = null, bestN = 0;
      counts.forEach((n, key) => { if (n > bestN) { bestN = n; best = key; } });
      if (!best) return 'transparent';
      const [r, g, b] = best.split(',').map(Number);
      if (r > 248 && g > 248 && b > 248) return '#ffffff'; // 白底逐行緊貼遮舊字，存檔真刪除後不畫
      return '#' + [r, g, b].map(v => Math.min(255, v).toString(16).padStart(2, '0')).join('');
    };
    picks.forEach(p => {
      B.addAnnNoHistory({ type: 'textblock',
        x: p.x, y: p.y, w: p.w, h: p.h, text: p.translated,
        size: Core.fitFontSize(p.fontSize, p.translated, p.w, p.h, p.lineHeight),
        color: '#000000', align: 'left', lineHeight: Math.min(1.5, Math.max(1.28, p.lineHeight || 1.35)),
        lineSpacing: Math.min(1.5, Math.max(1.28, p.lineHeight || 1.35)),
        /* #151 譯文不繼承斜體：中文無斜體字面，存檔以剪切矩陣模擬
           會讓字形歪斜（畫面正常、重開才歪）；粗體維持層級感。 */
        bold: !!p.bold || (p.fontSize || 0) >= 15, italic: false,
        fontFamily: 'sans', cover: true,
        bg: sampleBg(p), preserveBackground: true,
        /* 白底貼合文字：逐行緊貼遮蓋，不用整塊框（遮分隔線/表格線/框線） */
        coverRects: (p.lines && p.lines.length)
          ? p.lines.map(l => ({ x: l.x - 0.5, y: l.y - (l.size || p.fontSize) * 0.22,
              w: l.w + 1, h: (l.size || p.fontSize) * 1.22 }))
          : null,
        eraseRect: { x: p.x - 1, y: p.y - 1, w: p.w + 2, h: p.h + 2 },
        origText: p.orig, translatedByAgent: true }, p.page);
    });
    B.drawOverlay(); B.buildAnnotList();
    trStatus('已取代 ' + picks.length + ' 段。存檔時舊英文真移除；' +
      '不滿意按一次 Ctrl+Z 整批復原。');
    logTranslate('✓ 翻譯取代 ' + picks.length + ' 段（第 ' +
      [...new Set(picks.map(p => p.page + 1))].join('、') + ' 頁）');
    trItems = null; renderTrPreview();
    restoreViewState(viewBefore); // #74 停留原頁/原捲動
  } catch (e) {
    B.restoreState(before);
    restoreViewState(viewBefore);
    trStatus('取代失敗，已整批回復：' + errText(e));
  } finally { busy = false; }
}

if (host) {
  loadAgentDocState(B.activeDocId, B.activeDocName);
  $('#ai-agent-plan').addEventListener('click', makePlan);
  $('#ai-agent-run').addEventListener('click', runPlan);
  $('#ai-tr-scope').addEventListener('change', (e) => {
    $('#ai-tr-range').hidden = e.target.value !== 'range';
  });
  $('#ai-tr-lang').addEventListener('change', (e) => {
    /* 切換目標語言：舊預覽是依上一個語言篩選/翻譯的，先清掉，
       重新產生時依新語言重新篩選段落，避免套用到舊語言譯文。 */
    if (trItems && trItems.length) {
      trItems = null; renderTrPreview();
      trStatus('已切換譯成' +
        window.LlmCore.languageLabel(e.target.value) +
        '，請重新按「產生翻譯預覽」（段落會依新語言重新篩選）。');
    }
  });
  $('#ai-tr-plan').addEventListener('click', makeTranslatePreview);
  $('#ai-tr-run').addEventListener('click', runTranslateReplace);
  $('#ai-tr-cancel').addEventListener('click', () => {
    trCancel = true;
    if (trAbort) trAbort.abort(); // #138 真中止，不等這批翻完
    trStatus('取消中…正在中止模型請求。');
  });
}
Object.assign(B.actions, {
  aiAgent: () => {
    window.V10UI.openAiPane();
    if (window.V10UI.showAiTab) window.V10UI.showAiTab('agent');
    const input = $('#ai-agent-input');
    if (input) { input.scrollIntoView(); input.focus(); }
  }
});
async function translateWholeDocReplace() {
  if (busy || !B.needDoc()) return;
  if (window.V10UI && window.V10UI.openAiPane) window.V10UI.openAiPane();
  if (window.V10UI && window.V10UI.showAiTab) window.V10UI.showAiTab('translate');
  const scopeEl = $('#ai-tr-scope'); if (scopeEl) scopeEl.value = 'doc';
  const rangeEl = $('#ai-tr-range'); if (rangeEl) rangeEl.hidden = true;
  trStatus('翻譯整份文件並取代原文中…');
  await makeTranslatePreview();
  if (!trItems || !trItems.some(d => !d.failed)) return;
  document.querySelectorAll('.ai-tr-pick').forEach((c,i)=>{ c.checked = !trItems[i].failed; });
  await runTranslateReplace();
}
window.AgentUI = { makePlan, runPlan, execAction, makeTranslatePreview,
  runTranslateReplace, translateWholeDocReplace, collectSegments, parseRangeInput,
  get trItems() { return trItems; },
  get plan() { return plan; }, setPlan: (p) => { plan = p; renderPreview(); },
  get docKey() { return agentDocKey; },
  get docStates() { return agentDocStates; } };
